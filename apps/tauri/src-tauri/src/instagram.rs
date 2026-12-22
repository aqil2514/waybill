//! Instagram Reels terjadwal lewat Worker Cloudflare milik pengguna sendiri (Fase 5).
//!
//! API resmi Instagram tidak punya jadwal (hanya "terbitkan sekarang"), jadi penjadwalannya dikerjakan
//! Worker (`apps/worker`): Waybill mengirim token Halaman dan tugas (video di R2, caption, jam rilis),
//! Worker menyiapkan unggahan beberapa menit sebelumnya dan menerbitkan tepat waktu, lalu menulis hasilnya
//! ke manifest.json. Alamat dan kunci Worker disimpan di Windows Credential Manager. Token Halaman
//! (`fb-page-<id>`) hanya dibaca di sini lalu dikirim ke Worker lewat HTTPS; tidak pernah ke tampilan atau log.

use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tauri::AppHandle;

use crate::facebook::page_token_name;
use crate::manifest;
use crate::prepare::Mp4Input;
use crate::r2::{R2Client, R2Config};
use crate::secrets;
use crate::sendlog::{self, Entry};
use crate::youtube_send::{now_epoch, wib_epoch};

pub const WORKER_URL: &str = "worker-url";
pub const WORKER_KEY: &str = "worker-key";
pub const PLATFORM: &str = "instagram-reels";

/// Worker menolak jadwal kurang dari 2 menit; diberi jarak supaya tidak ditolak di tepi batas.
const MIN_LEAD_SECS: i64 = 5 * 60;
const MAX_LEAD_SECS: i64 = 59 * 86_400;
const MAX_CAPTION_CHARS: usize = 2200;

// ---------- Fungsi murni (diuji) ----------

pub fn check_window(epoch: i64, now: i64) -> Result<(), String> {
    if epoch < now + MIN_LEAD_SECS {
        return Err("Jadwal Instagram harus lebih dari 5 menit dari sekarang.".into());
    }
    if epoch > now + MAX_LEAD_SECS {
        return Err("Worker hanya menerima jadwal kurang dari 60 hari ke depan.".into());
    }
    Ok(())
}

pub fn validate_caption(caption: &str) -> Result<(), String> {
    if caption.trim().is_empty() {
        return Err("Caption kosong.".into());
    }
    if caption.chars().count() > MAX_CAPTION_CHARS {
        return Err(format!("Caption Instagram maksimal {MAX_CAPTION_CHARS} karakter."));
    }
    Ok(())
}

pub fn ig_id_valid(id: &str) -> bool {
    !id.is_empty() && id.len() <= 30 && id.chars().all(|c| c.is_ascii_digit())
}

/// Kunci video di R2: folder (berakhiran "/") ditambah nama berkas MP4 polos.
pub fn video_key(folder: &str, file: &str) -> Result<String, String> {
    manifest::manifest_key(folder)?;
    let ok = !file.is_empty() && !file.contains('/') && !file.contains('\\') && !file.contains("..") && (file.to_lowercase().ends_with(".mp4") || file.to_lowercase().ends_with(".mov"));
    if !ok {
        return Err("Nama berkas video tidak valid.".into());
    }
    Ok(format!("{}{file}", folder.trim_start_matches('/')))
}

/// Alamat Worker harus https dan tanpa garis miring di belakang.
pub fn clean_url(raw: &str) -> Result<String, String> {
    let u = raw.trim().trim_end_matches('/');
    if !u.starts_with("https://") || u.len() < 12 || u.contains(char::is_whitespace) {
        return Err("Alamat Worker harus diawali https://".into());
    }
    Ok(u.to_string())
}

// ---------- Permintaan ke Worker ----------

fn worker() -> Result<(String, String), String> {
    let url = secrets::read(WORKER_URL)?.unwrap_or_default();
    let key = secrets::read(WORKER_KEY)?.unwrap_or_default();
    if url.trim().is_empty() || key.trim().is_empty() {
        return Err("Alamat dan kunci Worker belum diisi. Isi di Pengaturan, bagian Instagram (Worker).".into());
    }
    Ok((clean_url(&url)?, key.trim().to_string()))
}

async fn call(method: reqwest::Method, path: &str, body: Option<Value>) -> Result<Value, String> {
    let (url, key) = worker()?;
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(30))
        .build()
        .map_err(|e| format!("Gagal menyiapkan koneksi: {e}"))?;
    let mut req = client.request(method, format!("{url}{path}")).header("authorization", format!("Bearer {key}"));
    if let Some(b) = body {
        req = req.header("content-type", "application/json").body(b.to_string());
    }
    let response = req.send().await.map_err(|e| format!("Tidak bisa menghubungi Worker: {}", e.without_url()))?;
    let status = response.status();
    let text = response.text().await.map_err(|e| format!("Gagal membaca balasan Worker: {}", e.without_url()))?;
    if status.is_success() {
        return serde_json::from_str(&text).map_err(|_| "Balasan Worker tidak dikenali. Pastikan alamatnya benar.".to_string());
    }
    let galat = serde_json::from_str::<Value>(&text).ok().and_then(|v| v["galat"].as_str().map(str::to_string));
    Err(match (status.as_u16(), galat) {
        (401, _) => "Kunci Worker ditolak. Periksa kunci di Pengaturan.".to_string(),
        (_, Some(g)) => g,
        (code, None) => format!("Worker menjawab HTTP {code}. Pastikan alamatnya benar."),
    })
}

// ---------- Status dan token ----------

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkerAkun {
    pub ig_id: String,
    pub username: Option<String>,
    /// "ok" | "kedaluwarsa"
    pub status: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkerStatus {
    /// "belum" | "tersambung" | "galat"
    pub state: String,
    pub pesan: Option<String>,
    pub akun: Vec<WorkerAkun>,
}

/// Memeriksa alamat dan kunci Worker, dan daftar akun Instagram yang tokennya sudah ada di Worker.
#[tauri::command]
pub async fn worker_check() -> Result<WorkerStatus, String> {
    if worker().is_err() {
        return Ok(WorkerStatus { state: "belum".into(), pesan: None, akun: vec![] });
    }
    match call(reqwest::Method::GET, "/tokens", None).await {
        Ok(v) => {
            let akun = v
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|t| {
                    Some(WorkerAkun {
                        ig_id: t["igId"].as_str()?.to_string(),
                        username: t["username"].as_str().map(str::to_string),
                        status: t["status"].as_str().unwrap_or("ok").to_string(),
                    })
                })
                .collect();
            Ok(WorkerStatus { state: "tersambung".into(), pesan: None, akun })
        }
        Err(e) => Ok(WorkerStatus { state: "galat".into(), pesan: Some(e), akun: vec![] }),
    }
}

/// Kirim token Halaman (yang sudah tersimpan di komputer ini) ke Worker untuk akun Instagram yang terhubung.
/// Worker memeriksa token lebih dulu dan menyimpannya terenkripsi. Mengembalikan username Instagram.
#[tauri::command]
pub async fn instagram_sync(app: AppHandle, account_id: String, page_id: String, ig_id: String) -> Result<String, String> {
    let hasil = sync(&page_id, &ig_id).await;
    let entri = Entry::baru(&account_id, PLATFORM, "sambung", "ok");
    match &hasil {
        Ok(nama) => sendlog::catat(&app, entri.pesan(&format!("Token dikirim ke Worker untuk {nama}"))),
        Err(e) => sendlog::catat(&app, Entry { hasil: "gagal".into(), ..entri }.pesan(e)),
    }
    hasil
}

async fn sync(page_id: &str, ig_id: &str) -> Result<String, String> {
    if !ig_id_valid(ig_id) {
        return Err("ID akun Instagram tidak valid.".into());
    }
    let token = secrets::read(&page_token_name(page_id)?)?.ok_or_else(|| "Halaman Facebook ini belum tersambung. Sambungkan di Pengaturan.".to_string())?;
    let v = call(reqwest::Method::PUT, "/tokens", Some(json!({"igId": ig_id, "pageId": page_id, "token": token}))).await?;
    Ok(v["username"].as_str().unwrap_or("").to_string())
}

// ---------- Jadwalkan, lihat, batalkan ----------

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IgScheduleRequest {
    config: R2Config,
    account_id: String,
    ig_id: String,
    folder: String,
    mp4: Mp4Input,
    caption: String,
    /// "YYYY-MM-DD" dan "HH:MM", zona WIB.
    tanggal: String,
    jam: String,
    share_to_feed: bool,
    /// Waktu sekarang (ISO dengan zona) untuk dicatat di manifest.
    terjadwal_pada: String,
    ubah_tanggal: bool,
    ubah_jam: bool,
    jam_khusus: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IgScheduleResult {
    pub job_id: String,
    pub publish_at: String,
    pub manifest_tersimpan: bool,
    pub peringatan: Vec<String>,
}

#[tauri::command]
pub async fn instagram_schedule(app: AppHandle, request: IgScheduleRequest) -> Result<IgScheduleResult, String> {
    let akun = request.account_id.clone();
    let folder = request.folder.clone();
    sendlog::catat(&app, Entry::baru(&akun, PLATFORM, "mulai", "ok").folder(&folder));
    let hasil = schedule(&request).await;
    match &hasil {
        Ok(r) => {
            let (status, pesan) = if r.peringatan.is_empty() { ("ok", String::new()) } else { ("peringatan", r.peringatan.join(" | ")) };
            sendlog::catat(&app, Entry::baru(&akun, PLATFORM, "selesai", status).folder(&folder).video_id(&r.job_id).pesan(&pesan));
        }
        Err(e) => sendlog::catat(&app, Entry::baru(&akun, PLATFORM, "gagal", "gagal").tahap("menjadwalkan").folder(&folder).pesan(e)),
    }
    hasil
}

async fn schedule(req: &IgScheduleRequest) -> Result<IgScheduleResult, String> {
    validate_caption(&req.caption)?;
    if !ig_id_valid(&req.ig_id) {
        return Err("ID akun Instagram tidak valid.".into());
    }
    if req.terjadwal_pada.trim().is_empty() {
        return Err("Waktu pencatatan kosong.".into());
    }
    let epoch = wib_epoch(&req.tanggal, &req.jam)?;
    check_window(epoch, now_epoch())?;
    let publish_at = format!("{}T{}:00+07:00", req.tanggal, req.jam);
    let key = video_key(&req.folder, &req.mp4.file)?;

    let job = call(
        reqwest::Method::POST,
        "/jobs",
        Some(json!({
            "igId": req.ig_id,
            "folder": req.folder,
            "videoKey": key,
            "caption": req.caption,
            "shareToFeed": req.share_to_feed,
            "publishAt": publish_at,
        })),
    )
    .await?;
    let job_id = job["id"].as_str().ok_or("Worker tidak memberi ID tugas.")?.to_string();

    // Catat ke manifest sekarang, supaya video tidak dijadwalkan dua kali.
    let mut peringatan = Vec::new();
    let manifest_tersimpan = match write_manifest(req, &job_id).await {
        Ok(()) => true,
        Err(e) => {
            peringatan.push(format!("Tugas sudah ada di Worker (ID {job_id}) tetapi manifest gagal ditulis: {e}"));
            false
        }
    };
    Ok(IgScheduleResult { job_id, publish_at, manifest_tersimpan, peringatan })
}

async fn write_manifest(req: &IgScheduleRequest, job_id: &str) -> Result<(), String> {
    let key = manifest::manifest_key(&req.folder)?;
    let client = R2Client::new(&req.config)?;
    let current = client.get_text(&key).await?;
    let mut updated = manifest::apply_worker_job(&current, PLATFORM, &req.terjadwal_pada, job_id)?;
    if req.ubah_tanggal {
        updated = manifest::apply_release_date(&updated, Some(&req.tanggal))?;
    }
    if req.ubah_jam {
        updated = manifest::apply_platform_time(&updated, PLATFORM, req.jam_khusus.as_deref())?;
    }
    client.put_text(&key, updated, "application/json").await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IgJob {
    pub id: String,
    /// terjadwal | menyiapkan | diunggah | siap | menerbitkan | terbit | gagal
    pub state: String,
    pub publish_at: String,
    pub error: Option<String>,
    pub permalink: Option<String>,
    pub media_id: Option<String>,
}

fn parse_jobs(v: &Value) -> Vec<IgJob> {
    v.as_array()
        .into_iter()
        .flatten()
        .filter_map(|j| {
            Some(IgJob {
                id: j["id"].as_str()?.to_string(),
                state: j["state"].as_str()?.to_string(),
                publish_at: j["publishAt"].as_str().unwrap_or("").to_string(),
                error: j["error"].as_str().map(str::to_string),
                permalink: j["permalink"].as_str().map(str::to_string),
                media_id: j["mediaId"].as_str().map(str::to_string),
            })
        })
        .collect()
}

/// Tugas Instagram sebuah video (terbaru dulu).
#[tauri::command]
pub async fn instagram_jobs(folder: String) -> Result<Vec<IgJob>, String> {
    manifest::manifest_key(&folder)?;
    let query: String = url::form_urlencoded::byte_serialize(folder.as_bytes()).collect();
    let v = call(reqwest::Method::GET, &format!("/jobs?folder={query}"), None).await?;
    Ok(parse_jobs(&v))
}

/// Batalkan semua tugas video ini yang belum terbit (dan buang catatan tugas yang gagal). Reel yang
/// sudah terbit tidak disentuh. Mengembalikan jumlah tugas yang dibatalkan.
#[tauri::command]
pub async fn instagram_cancel(app: AppHandle, account_id: String, folder: String) -> Result<u32, String> {
    let hasil = cancel(&folder).await;
    let entri = Entry::baru(&account_id, PLATFORM, "batal", "ok").folder(&folder);
    match &hasil {
        Ok(n) => sendlog::catat(&app, entri.pesan(&format!("{n} tugas dibatalkan di Worker"))),
        Err(e) => sendlog::catat(&app, Entry { hasil: "gagal".into(), ..entri }.pesan(e)),
    }
    hasil
}

async fn cancel(folder: &str) -> Result<u32, String> {
    let jobs = instagram_jobs(folder.to_string()).await?;
    let mut n = 0;
    for j in jobs.iter().filter(|j| j.state != "terbit") {
        call(reqwest::Method::DELETE, &format!("/jobs/{}", j.id), None).await?;
        n += 1;
    }
    Ok(n)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn jendela_jadwal() {
        let now = 1_000_000;
        assert!(check_window(now + 120, now).is_err());
        assert!(check_window(now + MIN_LEAD_SECS, now).is_ok());
        assert!(check_window(now + 30 * 86_400, now).is_ok());
        assert!(check_window(now + 60 * 86_400, now).is_err());
        assert!(check_window(now - 5, now).is_err());
    }

    #[test]
    fn caption_dibatasi_2200_karakter() {
        assert!(validate_caption("Halo").is_ok());
        assert!(validate_caption("   ").is_err());
        assert!(validate_caption(&"a".repeat(2200)).is_ok());
        assert!(validate_caption(&"a".repeat(2201)).is_err());
        // dihitung per karakter, bukan per byte
        assert!(validate_caption(&"é".repeat(2200)).is_ok());
    }

    #[test]
    fn id_ig_hanya_angka() {
        assert!(ig_id_valid("17841446578145746"));
        assert!(!ig_id_valid(""));
        assert!(!ig_id_valid("12a"));
        assert!(!ig_id_valid("../x"));
    }

    #[test]
    fn kunci_video_aman() {
        assert_eq!(video_key("religi/lupa/", "lupa-v1.mp4").unwrap(), "religi/lupa/lupa-v1.mp4");
        assert!(video_key("religi/lupa", "a.mp4").is_err());
        assert!(video_key("religi/lupa/", "../a.mp4").is_err());
        assert!(video_key("religi/lupa/", "a/b.mp4").is_err());
        assert!(video_key("religi/lupa/", "a.txt").is_err());
        assert!(video_key("religi/../lupa/", "a.mp4").is_err());
    }

    #[test]
    fn alamat_worker_https() {
        assert_eq!(clean_url(" https://x.workers.dev/ ").unwrap(), "https://x.workers.dev");
        assert!(clean_url("http://x.workers.dev").is_err());
        assert!(clean_url("x.workers.dev").is_err());
        assert!(clean_url("https://a b.dev").is_err());
    }

    #[test]
    fn tugas_dibaca_dari_balasan_worker() {
        let v = json!([
            {"id": "a", "state": "terbit", "publishAt": "2026-12-22T04:28:22.257Z", "permalink": "https://www.instagram.com/reel/x/", "mediaId": "1", "error": null},
            {"id": "b", "state": "gagal", "publishAt": "2026-12-23T04:00:00.000Z", "error": "Perlu login ulang"},
            {"state": "tanpa-id"}
        ]);
        let jobs = parse_jobs(&v);
        assert_eq!(jobs.len(), 2);
        assert_eq!(jobs[0].permalink.as_deref(), Some("https://www.instagram.com/reel/x/"));
        assert_eq!(jobs[1].error.as_deref(), Some("Perlu login ulang"));
        assert!(parse_jobs(&json!({"galat": "x"})).is_empty());
    }
}
