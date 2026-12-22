//! F18: unggah terjadwal ke YouTube lewat API resmi.
//!
//! Urutan (sudah diuji dengan skrip pada 21 Des): siapkan MP4 (unduh dari R2 dan cek SHA256),
//! mulai sesi unggah resumable dengan metadata dan `publishAt`, kirim file per potongan,
//! catat ke manifest begitu video diterima, tunggu pemrosesan, pasang thumbnail, lalu baca ulang.
//!
//! Video selalu `private` karena `publishAt` hanya diterima untuk video privat; YouTube
//! menayangkannya sendiri pada jam rilis. Token tidak pernah dicatat atau dikirim ke tampilan.

use std::io::{Read, Seek, SeekFrom};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tauri::{AppHandle, ipc::Channel};

use crate::manifest;
use crate::prepare::{self, Mp4Input};
use crate::r2::{R2Client, R2Config};
use crate::scan::valid_date;
use crate::sendlog::{self, Entry};
use crate::youtube;

const UPLOAD_URL: &str = "https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status";
const VIDEOS_URL: &str = "https://www.googleapis.com/youtube/v3/videos";
const THUMBNAIL_URL: &str = "https://www.googleapis.com/upload/youtube/v3/thumbnails/set";
/// Kelipatan 256 KiB, syarat potongan unggah resumable.
const CHUNK: u64 = 8 * 1024 * 1024;
const MAX_RETRY: u32 = 5;
const PROCESS_POLL: Duration = Duration::from_secs(5);
const PROCESS_POLLS: u32 = 120;
/// Jadwal harus jelas di masa depan supaya YouTube tidak menolak atau langsung menayangkan.
const MIN_LEAD_SECS: i64 = 300;
const WIB_OFFSET_SECS: i64 = 7 * 3600;
pub const PLATFORM: &str = "youtube-shorts";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SendRequest {
    config: R2Config,
    download_dir: Option<String>,
    account_id: String,
    folder: String,
    mp4: Mp4Input,
    /// Nama berkas thumbnail di folder video di R2 (kalau ada).
    thumbnail: Option<String>,
    /// Thumbnail pilihan dari komputer; dipakai menggantikan yang di R2.
    thumbnail_path: Option<String>,
    pasang_thumbnail: bool,
    title: String,
    description: String,
    /// "YYYY-MM-DD" dan "HH:MM", zona WIB.
    tanggal: String,
    jam: String,
    synthetic_media: bool,
    made_for_kids: bool,
    category_id: String,
    /// Waktu sekarang (ISO dengan zona) untuk dicatat di manifest.
    terjadwal_pada: String,
    ubah_tanggal: bool,
    ubah_jam: bool,
    /// Jam khusus video untuk manifest; kosong = kembali ke jam bawaan akun.
    jam_khusus: Option<String>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Progress {
    /// "mengunduh" | "mengunggah" | "memproses" | "thumbnail" | "memeriksa"
    pub tahap: &'static str,
    pub persen: Option<u8>,
    pub pesan: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SendResult {
    pub video_id: String,
    pub url: String,
    pub publish_at: String,
    /// false kalau video sudah di YouTube tetapi manifest gagal ditulis.
    pub manifest_tersimpan: bool,
    pub peringatan: Vec<String>,
}

pub(crate) fn tell(channel: &Channel<Progress>, tahap: &'static str, persen: Option<u8>, pesan: Option<String>) {
    let _ = channel.send(Progress { tahap, persen, pesan });
}

// ---------- Validasi dan waktu ----------

pub fn validate_text(title: &str, description: &str) -> Result<(), String> {
    let title = title.trim();
    if title.is_empty() {
        return Err("Judul kosong.".into());
    }
    if title.chars().count() > 100 {
        return Err("Judul lebih dari 100 karakter.".into());
    }
    if title.contains(['<', '>']) || description.contains(['<', '>']) {
        return Err("YouTube tidak menerima tanda < dan > di judul atau deskripsi.".into());
    }
    if description.len() > 5000 {
        return Err("Deskripsi lebih dari 5000 byte.".into());
    }
    Ok(())
}

pub fn validate_category(id: &str) -> Result<(), String> {
    if !id.is_empty() && id.len() <= 3 && id.bytes().all(|b| b.is_ascii_digit()) {
        Ok(())
    } else {
        Err("Kategori tidak valid.".into())
    }
}

/// Hari sejak 1970-01-01 untuk tanggal kalender (algoritma days_from_civil).
fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = (if y >= 0 { y } else { y - 399 }) / 400;
    let yoe = y - era * 400;
    let mp = if m > 2 { m - 3 } else { m + 9 };
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146097 + doe - 719468
}

fn parse_hm(jam: &str) -> Result<(i64, i64), String> {
    let ok = jam.len() == 5 && jam.as_bytes()[2] == b':';
    if ok {
        if let (Ok(h), Ok(m)) = (jam[..2].parse::<i64>(), jam[3..].parse::<i64>()) {
            if h < 24 && m < 60 {
                return Ok((h, m));
            }
        }
    }
    Err("Format jam harus HH:MM.".into())
}

/// Detik epoch (UTC) untuk tanggal dan jam WIB.
pub fn wib_epoch(tanggal: &str, jam: &str) -> Result<i64, String> {
    if !valid_date(tanggal) {
        return Err("Format tanggal harus YYYY-MM-DD.".into());
    }
    let (h, m) = parse_hm(jam)?;
    let y: i64 = tanggal[..4].parse().map_err(|_| "Tanggal tidak valid.".to_string())?;
    let mo: i64 = tanggal[5..7].parse().map_err(|_| "Tanggal tidak valid.".to_string())?;
    let d: i64 = tanggal[8..10].parse().map_err(|_| "Tanggal tidak valid.".to_string())?;
    Ok(days_from_civil(y, mo, d) * 86400 + h * 3600 + m * 60 - WIB_OFFSET_SECS)
}

pub fn publish_at(tanggal: &str, jam: &str) -> Result<String, String> {
    wib_epoch(tanggal, jam)?;
    Ok(format!("{tanggal}T{jam}:00+07:00"))
}

pub fn check_future(epoch: i64, now: i64) -> Result<(), String> {
    if epoch >= now + MIN_LEAD_SECS {
        Ok(())
    } else {
        Err("Jadwal harus minimal 5 menit dari sekarang.".into())
    }
}

pub(crate) fn now_epoch() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0)
}

/// Epoch dari waktu RFC 3339 seperti "2027-12-21T12:00:00Z" atau "...+07:00" (pecahan detik diabaikan).
pub fn parse_rfc3339_epoch(s: &str) -> Option<i64> {
    let b = s.as_bytes();
    if s.len() < 20 || b[4] != b'-' || b[7] != b'-' || b[10] != b'T' || b[13] != b':' || b[16] != b':' {
        return None;
    }
    let y: i64 = s[0..4].parse().ok()?;
    let mo: i64 = s[5..7].parse().ok()?;
    let d: i64 = s[8..10].parse().ok()?;
    let h: i64 = s[11..13].parse().ok()?;
    let mi: i64 = s[14..16].parse().ok()?;
    let se: i64 = s[17..19].parse().ok()?;
    let mut rest = &s[19..];
    if rest.starts_with('.') {
        rest = rest[1..].trim_start_matches(|c: char| c.is_ascii_digit());
    }
    let offset = if rest == "Z" {
        0
    } else if rest.len() == 6 && (rest.starts_with('+') || rest.starts_with('-')) && rest.as_bytes()[3] == b':' {
        let oh: i64 = rest[1..3].parse().ok()?;
        let om: i64 = rest[4..6].parse().ok()?;
        let v = oh * 3600 + om * 60;
        if rest.starts_with('-') { -v } else { v }
    } else {
        return None;
    };
    Some(days_from_civil(y, mo, d) * 86400 + h * 3600 + mi * 60 + se - offset)
}

// ---------- Permintaan ke YouTube ----------

fn metadata(req: &SendRequest, publish_at: &str) -> Value {
    json!({
        "snippet": {
            "title": req.title.trim(),
            "description": req.description,
            "categoryId": req.category_id,
        },
        "status": {
            "privacyStatus": "private",
            "publishAt": publish_at,
            "selfDeclaredMadeForKids": req.made_for_kids,
            "containsSyntheticMedia": req.synthetic_media,
        }
    })
}

/// Pesan galat dari balasan YouTube, tanpa membawa token atau data lain.
fn api_error(status: u16, body: &str) -> String {
    let parsed: Value = serde_json::from_str(body).unwrap_or(Value::Null);
    let reason = parsed["error"]["errors"][0]["reason"].as_str().unwrap_or("");
    let message = parsed["error"]["message"].as_str().unwrap_or("");
    match reason {
        "quotaExceeded" => "Kuota harian YouTube API habis. Coba lagi besok.".to_string(),
        "uploadLimitExceeded" => "Batas unggah harian channel ini tercapai. Coba lagi nanti.".to_string(),
        "youtubeSignupRequired" => "Akun Google ini belum punya channel YouTube.".to_string(),
        "invalidPublishAt" => "YouTube menolak jadwal tayang. Pilih waktu yang lebih jauh.".to_string(),
        "forbidden" | "insufficientPermissions" => "YouTube menolak izin. Sambungkan ulang akun di Pengaturan.".to_string(),
        _ if !reason.is_empty() => format!("YouTube menolak (HTTP {status}): {reason}."),
        _ if !message.is_empty() => format!("YouTube menolak (HTTP {status}): {message}"),
        _ => format!("YouTube menolak permintaan (HTTP {status})."),
    }
}

/// "bytes=0-8388607" -> 8388608 (jumlah byte yang sudah diterima).
fn received_from_range(header: Option<&str>) -> u64 {
    header
        .and_then(|h| h.rsplit('-').next())
        .and_then(|n| n.trim().parse::<u64>().ok())
        .map(|last| last + 1)
        .unwrap_or(0)
}

pub fn thumbnail_mime(path: &str) -> Option<&'static str> {
    let lower = path.to_ascii_lowercase();
    if lower.ends_with(".jpg") || lower.ends_with(".jpeg") {
        Some("image/jpeg")
    } else if lower.ends_with(".png") {
        Some("image/png")
    } else {
        None
    }
}

fn upload_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(300))
        // Jawaban 308 di sini berarti "lanjutkan", bukan pengalihan.
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|e| format!("Gagal menyiapkan koneksi: {e}"))
}

async fn start_session(client: &reqwest::Client, token: &str, total: u64, meta: &Value) -> Result<String, String> {
    let response = client
        .post(UPLOAD_URL)
        .bearer_auth(token)
        .header("content-type", "application/json; charset=UTF-8")
        .header("x-upload-content-length", total.to_string())
        .header("x-upload-content-type", "video/mp4")
        .body(meta.to_string())
        .send()
        .await
        .map_err(|e| format!("Tidak bisa menghubungi YouTube: {e}"))?;
    let status = response.status();
    if !status.is_success() {
        let body = response.text().await.unwrap_or_default();
        return Err(api_error(status.as_u16(), &body));
    }
    response
        .headers()
        .get("location")
        .and_then(|v| v.to_str().ok())
        .map(str::to_string)
        .ok_or_else(|| "YouTube tidak memberi alamat sesi unggah.".to_string())
}

enum Outcome {
    /// Jumlah byte yang sudah diterima.
    More(u64),
    /// Unggahan selesai; isi balasan.
    Done(String),
}

enum UpErr {
    Retry(String),
    Fatal(String),
}

async fn put_range(client: &reqwest::Client, url: &str, data: Vec<u8>, content_range: String) -> Result<Outcome, UpErr> {
    let response = client
        .put(url)
        .header("content-range", content_range)
        .body(data)
        .send()
        .await
        .map_err(|e| UpErr::Retry(format!("Koneksi terputus: {e}")))?;
    let status = response.status().as_u16();
    match status {
        200 | 201 => Ok(Outcome::Done(response.text().await.unwrap_or_default())),
        308 => {
            let range = response.headers().get("range").and_then(|v| v.to_str().ok()).map(str::to_string);
            Ok(Outcome::More(received_from_range(range.as_deref())))
        }
        500 | 502 | 503 | 504 => Err(UpErr::Retry(format!("YouTube sedang bermasalah (HTTP {status})."))),
        404 | 410 => Err(UpErr::Fatal("Sesi unggah sudah kedaluwarsa. Coba kirim lagi dari awal.".into())),
        _ => {
            let body = response.text().await.unwrap_or_default();
            Err(UpErr::Fatal(api_error(status, &body)))
        }
    }
}

/// Mengirim berkas per potongan. Kalau putus di tengah, tanya YouTube sudah sampai mana lalu lanjutkan.
async fn upload_file(
    client: &reqwest::Client,
    session: &str,
    path: &str,
    total: u64,
    channel: &Channel<Progress>,
) -> Result<String, String> {
    let mut file = std::fs::File::open(path).map_err(|e| format!("Tidak bisa membuka MP4: {e}"))?;
    let mut offset = 0u64;
    loop {
        let end = (offset + CHUNK).min(total);
        let mut data = vec![0u8; (end - offset) as usize];
        file.seek(SeekFrom::Start(offset)).map_err(|e| format!("Gagal membaca MP4: {e}"))?;
        file.read_exact(&mut data).map_err(|e| format!("Gagal membaca MP4: {e}"))?;
        let range = format!("bytes {offset}-{}/{total}", end - 1);

        let mut attempt = 0u32;
        let mut last = put_range(client, session, data.clone(), range.clone()).await;
        let outcome = loop {
            match last {
                Ok(o) => break o,
                Err(UpErr::Fatal(e)) => return Err(e),
                Err(UpErr::Retry(e)) => {
                    attempt += 1;
                    if attempt > MAX_RETRY {
                        return Err(format!("Unggahan gagal setelah beberapa kali mencoba: {e}"));
                    }
                    tokio::time::sleep(Duration::from_secs(2u64.pow(attempt.min(4)))).await;
                    // Tanya posisi terakhir yang diterima, lalu lanjutkan dari sana.
                    last = put_range(client, session, Vec::new(), format!("bytes */{total}")).await;
                }
            }
        };
        match outcome {
            Outcome::Done(body) => {
                tell(channel, "mengunggah", Some(100), None);
                return Ok(body);
            }
            Outcome::More(next) => {
                if next >= total {
                    return Err("YouTube belum menyatakan unggahan selesai. Coba lagi.".into());
                }
                offset = next;
                tell(channel, "mengunggah", Some((offset * 100 / total) as u8), None);
            }
        }
    }
}

async fn get_video(client: &reqwest::Client, token: &str, id: &str) -> Result<Value, String> {
    let url = url::Url::parse_with_params(VIDEOS_URL, &[("part", "snippet,status,processingDetails"), ("id", id)])
        .map_err(|_| "Alamat permintaan tidak valid.".to_string())?;
    let response = client
        .get(url)
        .bearer_auth(token)
        .send()
        .await
        .map_err(|e| format!("Tidak bisa menghubungi YouTube: {e}"))?;
    let status = response.status();
    let body = response.text().await.map_err(|e| format!("Gagal membaca balasan YouTube: {e}"))?;
    if !status.is_success() {
        return Err(api_error(status.as_u16(), &body));
    }
    serde_json::from_str(&body).map_err(|_| "Balasan YouTube tidak dikenali.".to_string())
}

async fn set_thumbnail(client: &reqwest::Client, token: &str, id: &str, path: &str) -> Result<(), String> {
    let mime = thumbnail_mime(path).ok_or("Thumbnail harus JPG atau PNG.".to_string())?;
    let bytes = std::fs::read(path).map_err(|e| format!("Tidak bisa membaca thumbnail: {e}"))?;
    let url = url::Url::parse_with_params(THUMBNAIL_URL, &[("videoId", id), ("uploadType", "media")])
        .map_err(|_| "Alamat permintaan tidak valid.".to_string())?;
    let response = client
        .post(url)
        .bearer_auth(token)
        .header("content-type", mime)
        .body(bytes)
        .send()
        .await
        .map_err(|e| format!("Tidak bisa menghubungi YouTube: {e}"))?;
    let status = response.status();
    if status.is_success() {
        Ok(())
    } else {
        let body = response.text().await.unwrap_or_default();
        Err(api_error(status.as_u16(), &body))
    }
}

/// Catat unggahan ke manifest (status, via, id, url, dan tanggal atau jam kalau diubah di dialog).
async fn write_manifest(req: &SendRequest, video_id: &str, url: &str) -> Result<(), String> {
    let key = manifest::manifest_key(&req.folder)?;
    let client = R2Client::new(&req.config)?;
    let current = client.get_text(&key).await?;
    let mut updated = manifest::apply_api_upload(&current, PLATFORM, &req.terjadwal_pada, video_id, url)?;
    if req.ubah_tanggal {
        updated = manifest::apply_release_date(&updated, Some(&req.tanggal))?;
    }
    if req.ubah_jam {
        updated = manifest::apply_platform_time(&updated, PLATFORM, req.jam_khusus.as_deref())?;
    }
    client.put_text(&key, updated, "application/json").await
}

/// Pembungkus: mencatat mulai, selesai, atau gagal (beserta tahap terakhir) ke log kirim (F23).
#[tauri::command]
pub async fn youtube_send(app: AppHandle, request: SendRequest, on_progress: Channel<Progress>) -> Result<SendResult, String> {
    let req = request;
    let akun = req.account_id.clone();
    let folder = req.folder.clone();
    sendlog::catat(&app, Entry::baru(&akun, PLATFORM, "mulai", "ok").folder(&folder));

    let mut tahap: &'static str = "validasi";
    let hasil = kirim(&app, &req, &on_progress, &mut tahap).await;
    match &hasil {
        Ok(r) => {
            let (status, pesan) = if r.peringatan.is_empty() {
                ("ok", String::new())
            } else {
                ("peringatan", r.peringatan.join(" | "))
            };
            sendlog::catat(&app, Entry::baru(&akun, PLATFORM, "selesai", status).folder(&folder).video_id(&r.video_id).pesan(&pesan));
        }
        Err(e) => sendlog::catat(&app, Entry::baru(&akun, PLATFORM, "gagal", "gagal").tahap(tahap).folder(&folder).pesan(e)),
    }
    hasil
}

async fn kirim(app: &AppHandle, req: &SendRequest, on_progress: &Channel<Progress>, tahap: &mut &'static str) -> Result<SendResult, String> {
    validate_text(&req.title, &req.description)?;
    validate_category(&req.category_id)?;
    if req.terjadwal_pada.trim().is_empty() {
        return Err("Waktu pencatatan kosong.".into());
    }
    let epoch = wib_epoch(&req.tanggal, &req.jam)?;
    check_future(epoch, now_epoch())?;
    let publish_at = publish_at(&req.tanggal, &req.jam)?;

    // 1. Siapkan MP4 (dan thumbnail dari R2 kalau tidak ada pilihan lokal).
    *tahap = "mengunduh";
    tell(&on_progress, "mengunduh", None, Some("Mengunduh dan memeriksa video".into()));
    let remote_thumb = if req.thumbnail_path.is_some() || !req.pasang_thumbnail { None } else { req.thumbnail.as_deref() };
    let pkg = prepare::prepare(app, &req.config, req.download_dir.as_deref(), &req.account_id, &req.folder, &req.mp4, remote_thumb).await?;
    let thumb_path = if !req.pasang_thumbnail { None } else { req.thumbnail_path.clone().or(pkg.thumbnail_path.clone()) };

    // 2. Sesi unggah dan pengiriman file.
    *tahap = "mengunggah";
    let token = youtube::access_token(&req.account_id).await?;
    let total = std::fs::metadata(&pkg.mp4_path).map_err(|e| format!("MP4 tidak terbaca: {e}"))?.len();
    if total == 0 {
        return Err("MP4 kosong.".into());
    }
    let client = upload_client()?;
    tell(&on_progress, "mengunggah", Some(0), None);
    let session = start_session(&client, &token, total, &metadata(req, &publish_at)).await?;
    let body = upload_file(&client, &session, &pkg.mp4_path, total, &on_progress).await?;
    let video_id = serde_json::from_str::<Value>(&body)
        .ok()
        .and_then(|v| v["id"].as_str().map(str::to_string))
        .ok_or("YouTube menerima file tetapi tidak memberi ID video. Cek di YouTube Studio sebelum mengirim ulang.".to_string())?;
    let url = format!("https://www.youtube.com/shorts/{video_id}");
    sendlog::catat(app, Entry::baru(&req.account_id, PLATFORM, "diterima", "ok").tahap("mengunggah").folder(&req.folder).video_id(&video_id));

    // 3. Catat ke manifest sekarang, supaya video tidak terunggah dua kali kalau langkah berikutnya gagal.
    *tahap = "manifest";
    let mut peringatan = Vec::new();
    let manifest_tersimpan = match write_manifest(req, &video_id, &url).await {
        Ok(()) => true,
        Err(e) => {
            peringatan.push(format!("Video sudah di YouTube (ID {video_id}) tetapi manifest gagal ditulis: {e}"));
            false
        }
    };

    // 4. Tunggu pemrosesan; thumbnail baru bisa dipasang setelah selesai.
    *tahap = "memproses";
    let api = youtube::http()?;
    let token = youtube::access_token(&req.account_id).await.unwrap_or(token);
    let mut last: Option<Value> = None;
    let mut processed = false;
    for _ in 0..PROCESS_POLLS {
        tell(&on_progress, "memproses", None, None);
        match get_video(&api, &token, &video_id).await {
            Ok(v) => {
                let state = v["items"][0]["processingDetails"]["processingStatus"].as_str().unwrap_or("").to_string();
                last = Some(v);
                if state == "succeeded" {
                    processed = true;
                    break;
                }
                if state == "failed" || state == "terminated" {
                    peringatan.push("YouTube gagal memproses video ini. Cek di YouTube Studio.".into());
                    break;
                }
            }
            Err(e) => {
                peringatan.push(format!("Status pemrosesan tidak terbaca: {e}"));
                break;
            }
        }
        tokio::time::sleep(PROCESS_POLL).await;
    }
    if !processed && peringatan.iter().all(|p| !p.contains("memproses")) {
        peringatan.push("Pemrosesan belum selesai saat dicek. Thumbnail tidak dipasang; pasang di YouTube Studio.".into());
    }

    // 5. Thumbnail.
    *tahap = "thumbnail";
    if processed {
        if let Some(path) = thumb_path {
            tell(&on_progress, "thumbnail", None, None);
            if let Err(e) = set_thumbnail(&api, &token, &video_id, &path).await {
                peringatan.push(format!("Thumbnail gagal dipasang: {e}"));
            }
        }
    }

    // 6. Baca ulang untuk memastikan jadwal dan privasi tersimpan seperti yang diminta.
    *tahap = "memeriksa";
    tell(&on_progress, "memeriksa", None, None);
    let check = match get_video(&api, &token, &video_id).await {
        Ok(v) => Some(v),
        Err(_) => last,
    };
    match check {
        Some(v) => {
            let item = &v["items"][0];
            if item["status"]["privacyStatus"].as_str() != Some("private") {
                peringatan.push("Video tidak berstatus privat di YouTube; periksa di YouTube Studio.".into());
            }
            match item["status"]["publishAt"].as_str().and_then(parse_rfc3339_epoch) {
                Some(got) if got == epoch => {}
                Some(_) => peringatan.push("Jadwal tayang di YouTube berbeda dari yang diminta; periksa di YouTube Studio.".into()),
                None => peringatan.push("Jadwal tayang tidak terbaca dari YouTube; periksa di YouTube Studio.".into()),
            }
        }
        None => peringatan.push("Hasil akhir tidak bisa dibaca ulang dari YouTube.".into()),
    }

    Ok(SendResult { video_id, url, publish_at, manifest_tersimpan, peringatan })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn judul_dan_deskripsi_divalidasi() {
        assert!(validate_text("Judul biasa", "isi").is_ok());
        assert!(validate_text("  ", "x").is_err());
        assert!(validate_text(&"a".repeat(100), "x").is_ok());
        assert!(validate_text(&"a".repeat(101), "x").is_err());
        assert!(validate_text(&"é".repeat(100), "x").is_ok(), "dihitung per karakter, bukan byte");
        assert!(validate_text("a < b", "x").is_err());
        assert!(validate_text("ok", "a > b").is_err());
        assert!(validate_text("ok", &"a".repeat(5001)).is_err());
        assert!(validate_text("ok", &"a".repeat(5000)).is_ok());
    }

    #[test]
    fn kategori_harus_angka_pendek() {
        assert!(validate_category("22").is_ok());
        assert!(validate_category("").is_err());
        assert!(validate_category("2a").is_err());
        assert!(validate_category("1234").is_err());
    }

    #[test]
    fn epoch_wib_sesuai_nilai_yang_diketahui() {
        // 1970-01-01 07:00 WIB = epoch 0.
        assert_eq!(wib_epoch("1970-01-01", "07:00").unwrap(), 0);
        // 2027-12-21 19:00 WIB = 2027-12-21 12:00 UTC (nilai yang dikembalikan YouTube saat uji).
        assert_eq!(parse_rfc3339_epoch("2027-12-21T12:00:00Z"), wib_epoch("2027-12-21", "19:00").ok());
        assert_eq!(wib_epoch("2000-03-01", "00:00").unwrap(), 951_868_800 - 7 * 3600);
        assert!(wib_epoch("2026-13-01", "10:00").is_err());
        assert!(wib_epoch("2026-12-21", "24:00").is_err());
        assert!(wib_epoch("2026-12-21", "9:00").is_err());
    }

    #[test]
    fn rfc3339_dengan_zona_dan_pecahan_detik() {
        assert_eq!(parse_rfc3339_epoch("2027-12-21T19:00:00+07:00"), parse_rfc3339_epoch("2027-12-21T12:00:00Z"));
        assert_eq!(parse_rfc3339_epoch("2027-12-21T12:00:00.000Z"), parse_rfc3339_epoch("2027-12-21T12:00:00Z"));
        assert_eq!(parse_rfc3339_epoch("2027-12-21T05:00:00-07:00"), parse_rfc3339_epoch("2027-12-21T12:00:00Z"));
        assert!(parse_rfc3339_epoch("bukan waktu").is_none());
        assert!(parse_rfc3339_epoch("2027-12-21 12:00:00Z").is_none());
    }

    #[test]
    fn publish_at_berformat_wib() {
        assert_eq!(publish_at("2027-12-21", "19:00").unwrap(), "2027-12-21T19:00:00+07:00");
        assert!(publish_at("2027-12-21", "7pm").is_err());
    }

    #[test]
    fn jadwal_harus_di_masa_depan() {
        assert!(check_future(10_000, 10_000).is_err());
        assert!(check_future(10_000 + 299, 10_000).is_err());
        assert!(check_future(10_000 + 300, 10_000).is_ok());
    }

    #[test]
    fn posisi_unggahan_dibaca_dari_header_range() {
        assert_eq!(received_from_range(Some("bytes=0-8388607")), 8_388_608);
        assert_eq!(received_from_range(None), 0);
        assert_eq!(received_from_range(Some("aneh")), 0);
        assert_eq!(CHUNK % (256 * 1024), 0, "potongan harus kelipatan 256 KiB");
    }

    #[test]
    fn tipe_thumbnail_dari_ekstensi() {
        assert_eq!(thumbnail_mime("a/B.JPG"), Some("image/jpeg"));
        assert_eq!(thumbnail_mime("x.jpeg"), Some("image/jpeg"));
        assert_eq!(thumbnail_mime("x.png"), Some("image/png"));
        assert_eq!(thumbnail_mime("x.webp"), None);
    }

    #[test]
    fn galat_youtube_diterjemahkan_tanpa_data_lain() {
        let quota = r#"{"error":{"code":403,"message":"x","errors":[{"reason":"quotaExceeded"}]}}"#;
        assert!(api_error(403, quota).contains("Kuota"));
        let limit = r#"{"error":{"errors":[{"reason":"uploadLimitExceeded"}]}}"#;
        assert!(api_error(400, limit).contains("Batas unggah"));
        assert!(api_error(500, "bukan json").contains("HTTP 500"));
        let other = r#"{"error":{"message":"Pesan khusus"}}"#;
        assert!(api_error(400, other).contains("Pesan khusus"));
    }

    #[test]
    fn metadata_memuat_jadwal_privat_dan_penanda() {
        let req = SendRequest {
            config: R2Config { endpoint: String::new(), bucket: String::new(), access_key_id: String::new(), secret_access_key: String::new() },
            download_dir: None,
            account_id: "a".into(),
            folder: "a/b/".into(),
            mp4: Mp4Input { file: "x.mp4".into(), bytes: 1, sha256: "x".into() },
            thumbnail: None,
            thumbnail_path: None,
            pasang_thumbnail: true,
            title: "  Judul  ".into(),
            description: "Isi".into(),
            tanggal: "2027-12-21".into(),
            jam: "19:00".into(),
            synthetic_media: true,
            made_for_kids: false,
            category_id: "22".into(),
            terjadwal_pada: "t".into(),
            ubah_tanggal: false,
            ubah_jam: false,
            jam_khusus: None,
        };
        let m = metadata(&req, "2027-12-21T19:00:00+07:00");
        assert_eq!(m["snippet"]["title"], "Judul");
        assert_eq!(m["snippet"]["categoryId"], "22");
        assert_eq!(m["status"]["privacyStatus"], "private");
        assert_eq!(m["status"]["publishAt"], "2027-12-21T19:00:00+07:00");
        assert_eq!(m["status"]["containsSyntheticMedia"], true);
        assert_eq!(m["status"]["selfDeclaredMadeForKids"], false);
    }
}
