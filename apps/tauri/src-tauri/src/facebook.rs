//! Facebook Page Reels terjadwal lewat Graph API (Fase 4).
//!
//! Urutan sudah diuji dengan skrip sekali pakai pada 22 Des 2026 (Halaman Siraman Rohani):
//! login Facebook Login for Business lewat `http://localhost:<port acak>/` (diizinkan Meta otomatis
//! untuk aplikasi mode pengembangan), tukar kode dengan token pengguna, ambil ID Halaman dari
//! `granular_scopes` (jalur `/me/accounts` kosong untuk Halaman bergaya baru), minta token Halaman per ID,
//! lalu `video_reels` mulai, kirim berkas ke `rupload.facebook.com`, selesai dengan
//! `video_state=SCHEDULED` dan `scheduled_publish_time` (detik Unix, lebih dari 10 menit dan
//! kurang dari 29 hari dari sekarang). Hasil akhir dibaca ulang lewat `?fields=status`.
//!
//! Token Halaman disimpan di Windows Credential Manager (`fb-page-<id>`), tidak pernah ke tampilan,
//! ke log kirim, atau ke repo. Token pengguna hanya hidup di memori selama sambungan berlangsung.

use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, ipc::Channel};
use tauri_plugin_opener::OpenerExt;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use url::Url;

use crate::manifest;
use crate::prepare::{self, Mp4Input};
use crate::r2::{R2Client, R2Config};
use crate::secrets;
use crate::sendlog::{self, Entry};
use crate::youtube::{BrowserArg, DONE_PAGE, WAIT_FOR_LOGIN, parse_callback, random_token, respond};
use crate::youtube_send::{Progress, now_epoch, parse_rfc3339_epoch, tell, wib_epoch};

const GRAPH: &str = "https://graph.facebook.com/v27.0";
const DIALOG: &str = "https://www.facebook.com/v27.0/dialog/oauth";
pub const PLATFORM: &str = "facebook";

pub const FB_APP_ID: &str = "facebook-app-id";
pub const FB_APP_SECRET: &str = "facebook-app-secret";
pub const FB_CONFIG_ID: &str = "facebook-config-id";

/// Facebook menolak jadwal yang kurang dari 10 menit atau lebih dari 29 hari dari sekarang.
/// Diberi sedikit jarak supaya tidak ditolak di tepi batas.
const MIN_LEAD_SECS: i64 = 11 * 60;
const MAX_LEAD_SECS: i64 = 29 * 86_400 - 3_600;
const MAX_FILE_BYTES: u64 = 1024 * 1024 * 1024;
const MAX_CAPTION_BYTES: usize = 20_000;
const STATUS_POLLS: u32 = 60;
const STATUS_POLL: Duration = Duration::from_secs(5);
const UPLOAD_ATTEMPTS: u32 = 3;

// ---------- Fungsi murni (diuji) ----------

pub fn page_token_name(page_id: &str) -> Result<String, String> {
    if page_id.is_empty() || !page_id.chars().all(|c| c.is_ascii_digit()) || page_id.len() > 30 {
        return Err("ID Halaman Facebook tidak valid.".into());
    }
    Ok(format!("fb-page-{page_id}"))
}

pub fn check_window(epoch: i64, now: i64) -> Result<(), String> {
    if epoch < now + MIN_LEAD_SECS {
        return Err("Jadwal Facebook harus lebih dari 10 menit dari sekarang.".into());
    }
    if epoch > now + MAX_LEAD_SECS {
        return Err("Facebook hanya menerima jadwal kurang dari 29 hari ke depan.".into());
    }
    Ok(())
}

pub fn validate_caption(caption: &str) -> Result<(), String> {
    if caption.trim().is_empty() {
        return Err("Caption kosong.".into());
    }
    if caption.len() > MAX_CAPTION_BYTES {
        return Err("Caption terlalu panjang.".into());
    }
    Ok(())
}

/// Waktu seperti `2027-01-11T02:39:28+0000` (tanpa titik dua di zona) menjadi detik Unix.
pub fn parse_publish_time(s: &str) -> Option<i64> {
    let b = s.as_bytes();
    let fixed;
    let text = if b.len() >= 5 && (b[b.len() - 5] == b'+' || b[b.len() - 5] == b'-') && b[b.len() - 4..].iter().all(u8::is_ascii_digit) {
        fixed = format!("{}:{}", &s[..s.len() - 2], &s[s.len() - 2..]);
        fixed.as_str()
    } else {
        s
    };
    parse_rfc3339_epoch(text)
}

/// Pesan galat dari balasan Graph API. Kode 190 berarti token tidak berlaku lagi.
pub fn graph_error(http: u16, body: &str) -> String {
    let v: Value = serde_json::from_str(body).unwrap_or(Value::Null);
    let e = &v["error"];
    let code = e["code"].as_i64().unwrap_or(0);
    if code == 190 {
        return "Izin Facebook sudah tidak berlaku. Sambungkan ulang di Pengaturan.".into();
    }
    let message = e["error_user_msg"].as_str().or_else(|| e["message"].as_str()).unwrap_or("");
    if message.is_empty() {
        format!("Facebook menolak permintaan (HTTP {http}).")
    } else {
        format!("Facebook menolak: {message} (kode {code}).")
    }
}

/// ID Halaman yang diizinkan untuk `pages_manage_posts`, dari `granular_scopes` hasil `debug_token`.
pub fn target_page_ids(debug: &Value) -> Vec<String> {
    let mut ids: Vec<String> = debug["data"]["granular_scopes"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|g| g["scope"].as_str() == Some("pages_manage_posts"))
        .flat_map(|g| g["target_ids"].as_array().cloned().unwrap_or_default())
        .filter_map(|v| v.as_str().map(str::to_string))
        .collect();
    ids.sort();
    ids.dedup();
    ids
}

fn build_login_url(app_id: &str, config_id: &str, redirect: &str, state: &str) -> String {
    Url::parse_with_params(
        DIALOG,
        &[
            ("client_id", app_id),
            ("redirect_uri", redirect),
            ("config_id", config_id),
            ("response_type", "code"),
            ("state", state),
            // Tampilkan dialog izin dan pilihan Halaman lagi, supaya Halaman baru bisa ditambahkan.
            ("auth_type", "rerequest"),
        ],
    )
    .map(|u| u.to_string())
    .unwrap_or_default()
}

fn graph_url(path: &str, params: &[(&str, &str)]) -> Result<String, String> {
    Url::parse_with_params(&format!("{GRAPH}/{path}"), params).map(|u| u.to_string()).map_err(|e| e.to_string())
}

fn form(pairs: &[(&str, &str)]) -> String {
    let mut s = url::form_urlencoded::Serializer::new(String::new());
    for (k, v) in pairs {
        s.append_pair(k, v);
    }
    s.finish()
}

// ---------- Kredensial ----------

fn credentials() -> Result<(String, String, String), String> {
    let get = |name: &str| secrets::read(name).map(|v| v.unwrap_or_default().trim().to_string());
    let (id, secret, config) = (get(FB_APP_ID)?, get(FB_APP_SECRET)?, get(FB_CONFIG_ID)?);
    if id.is_empty() || secret.is_empty() || config.is_empty() {
        return Err("ID Aplikasi, kunci rahasia, dan ID Konfigurasi Facebook belum lengkap. Isi di Pengaturan, bagian Facebook (Halaman).".into());
    }
    Ok((id, secret, config))
}

fn page_token(page_id: &str) -> Result<String, String> {
    secrets::read(&page_token_name(page_id)?)?.ok_or_else(|| "Halaman Facebook ini belum tersambung. Sambungkan di Pengaturan.".to_string())
}

// ---------- Permintaan ke Graph API ----------
// Kesalahan jaringan dibuang URL-nya (`without_url`) supaya token di query tidak ikut ke pesan galat.

async fn get_json(client: &reqwest::Client, url: &str) -> Result<Value, String> {
    let response = client.get(url).send().await.map_err(|e| format!("Tidak bisa menghubungi Facebook: {}", e.without_url()))?;
    let status = response.status();
    let body = response.text().await.map_err(|e| format!("Gagal membaca balasan Facebook: {}", e.without_url()))?;
    if !status.is_success() {
        return Err(graph_error(status.as_u16(), &body));
    }
    serde_json::from_str(&body).map_err(|_| "Balasan Facebook tidak dikenali.".to_string())
}

async fn post_json(client: &reqwest::Client, url: &str, headers: &[(&str, String)], body: Vec<u8>, content_type: &str) -> Result<Value, String> {
    let mut req = client.post(url).header("content-type", content_type).body(body);
    for (k, v) in headers {
        req = req.header(*k, v);
    }
    let response = req.send().await.map_err(|e| format!("Tidak bisa menghubungi Facebook: {}", e.without_url()))?;
    let status = response.status();
    let text = response.text().await.map_err(|e| format!("Gagal membaca balasan Facebook: {}", e.without_url()))?;
    if !status.is_success() {
        return Err(graph_error(status.as_u16(), &text));
    }
    Ok(serde_json::from_str(&text).unwrap_or(Value::Null))
}

fn graph_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(60))
        .build()
        .map_err(|e| format!("Gagal menyiapkan koneksi: {e}"))
}

fn upload_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(1800))
        .build()
        .map_err(|e| format!("Gagal menyiapkan koneksi: {e}"))
}

// ---------- Sambungkan Halaman ----------

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FbPage {
    pub id: String,
    pub name: String,
    /// Akun Instagram profesional yang terhubung ke Halaman ini (untuk Reels lewat Worker).
    pub ig: Option<FbIg>,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FbIg {
    pub id: String,
    pub username: String,
}

/// `instagram_business_account` dari balasan Halaman; kosong kalau Halaman belum terhubung ke Instagram.
pub fn parse_ig(page: &Value) -> Option<FbIg> {
    let ig = &page["instagram_business_account"];
    let id = ig["id"].as_str().filter(|s| !s.is_empty())?;
    Some(FbIg { id: id.to_string(), username: ig["username"].as_str().unwrap_or("").to_string() })
}

/// Login lewat browser, lalu simpan token tiap Halaman yang diizinkan. Mengembalikan daftar Halaman
/// (tanpa token) supaya pengguna memilih satu untuk akun Waybill ini.
#[tauri::command]
pub async fn facebook_connect(app: AppHandle, account_id: String, browser: Option<BrowserArg>) -> Result<Vec<FbPage>, String> {
    let hasil = connect(&app, browser).await;
    let entri = Entry::baru(&account_id, PLATFORM, "sambung", "ok");
    match &hasil {
        Ok(pages) => {
            let nama = pages.iter().map(|p| p.name.as_str()).collect::<Vec<_>>().join(", ");
            sendlog::catat(&app, entri.pesan(&format!("{} Halaman diizinkan: {nama}", pages.len())));
        }
        Err(e) => sendlog::catat(&app, Entry { hasil: "gagal".into(), ..entri }.pesan(e)),
    }
    hasil
}

async fn connect(app: &AppHandle, browser: Option<BrowserArg>) -> Result<Vec<FbPage>, String> {
    let (app_id, app_secret, config_id) = credentials()?;

    let listener = TcpListener::bind("127.0.0.1:0")
        .await
        .map_err(|e| format!("Tidak bisa membuka port lokal untuk login: {e}"))?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    // Meta mengizinkan http://localhost otomatis hanya untuk aplikasi mode pengembangan.
    let redirect = format!("http://localhost:{port}/");
    let state = random_token(16)?;
    let login_url = build_login_url(&app_id, &config_id, &redirect, &state);

    match browser {
        Some(b) => crate::browser::open_in_browser(b.kind, b.profile, login_url)?,
        None => app.opener().open_url(login_url, None::<&str>).map_err(|e| format!("Gagal membuka browser: {e}"))?,
    }

    let wait = async {
        loop {
            let (mut socket, _) = listener.accept().await.map_err(|e| format!("Port lokal bermasalah: {e}"))?;
            let mut buf = vec![0u8; 8192];
            let n = match tokio::time::timeout(Duration::from_secs(5), socket.read(&mut buf)).await {
                Ok(Ok(n)) if n > 0 => n,
                _ => continue,
            };
            let request = String::from_utf8_lossy(&buf[..n]).into_owned();
            match parse_callback(&request, &state) {
                None => respond(&mut socket, "404 Not Found", "").await,
                Some(result) => {
                    respond(&mut socket, "200 OK", DONE_PAGE).await;
                    let _ = socket.shutdown().await;
                    return result;
                }
            }
        }
    };
    let code = tokio::time::timeout(WAIT_FOR_LOGIN, wait)
        .await
        .map_err(|_| "Waktu habis (5 menit) menunggu login di browser.".to_string())??;

    let client = graph_client()?;
    // Tukar kode dengan token pengguna.
    let url = graph_url(
        "oauth/access_token",
        &[("client_id", &app_id), ("redirect_uri", &redirect), ("client_secret", &app_secret), ("code", &code)],
    )?;
    let token_reply = get_json(&client, &url).await?;
    let user_token = token_reply["access_token"].as_str().ok_or("Facebook tidak memberi token pengguna.")?.to_string();

    // Halaman yang diizinkan: dari granular_scopes, karena /me/accounts bisa kosong untuk Halaman baru.
    let app_token = format!("{app_id}|{app_secret}");
    let debug = get_json(&client, &graph_url("debug_token", &[("input_token", &user_token), ("access_token", &app_token)])?).await?;
    let ids = target_page_ids(&debug);
    if ids.is_empty() {
        return Err("Tidak ada Halaman yang diizinkan. Ulangi, lalu centang Halaman yang akan dipakai di dialog Facebook.".into());
    }

    let mut pages = Vec::new();
    let mut last_error = None;
    for id in ids {
        // Minta akun Instagram sekalian; kalau izin Instagram belum ada di konfigurasi, ulangi tanpa itu.
        let url = graph_url(&id, &[("fields", "id,name,access_token,instagram_business_account{id,username}"), ("access_token", &user_token)])?;
        let reply = match get_json(&client, &url).await {
            Ok(v) => Ok(v),
            Err(_) => get_json(&client, &graph_url(&id, &[("fields", "id,name,access_token"), ("access_token", &user_token)])?).await,
        };
        match reply {
            Ok(v) => {
                let (Some(pid), Some(name), Some(token)) = (v["id"].as_str(), v["name"].as_str(), v["access_token"].as_str()) else {
                    last_error = Some("Facebook tidak memberi token untuk salah satu Halaman.".to_string());
                    continue;
                };
                secrets::write(&page_token_name(pid)?, token)?;
                pages.push(FbPage { id: pid.to_string(), name: name.to_string(), ig: parse_ig(&v) });
            }
            Err(e) => last_error = Some(e),
        }
    }
    if pages.is_empty() {
        return Err(last_error.unwrap_or_else(|| "Tidak ada Halaman yang bisa dibaca.".into()));
    }
    pages.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    Ok(pages)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FbStatus {
    /// "belum" | "tersambung" | "login_ulang" | "galat"
    pub state: String,
    pub page_name: Option<String>,
    pub pesan: Option<String>,
}

fn status(state: &str, page_name: Option<String>, pesan: Option<String>) -> FbStatus {
    FbStatus { state: state.into(), page_name, pesan }
}

/// Memeriksa sambungan Halaman: token masih berlaku dan nama Halaman terbaca.
#[tauri::command]
pub async fn facebook_check(page_id: String) -> Result<FbStatus, String> {
    let name = page_token_name(&page_id)?;
    let Some(token) = secrets::read(&name)? else {
        return Ok(status("belum", None, None));
    };
    let client = graph_client()?;
    let url = graph_url(&page_id, &[("fields", "name"), ("access_token", &token)])?;
    match get_json(&client, &url).await {
        Ok(v) => Ok(status("tersambung", v["name"].as_str().map(str::to_string), None)),
        Err(e) if e.contains("sudah tidak berlaku") => Ok(status("login_ulang", None, Some(e))),
        Err(e) => Ok(status("galat", None, Some(e))),
    }
}

/// Menghapus token Halaman dari komputer ini. Izin di sisi Facebook dicabut pengguna sendiri
/// (facebook.com, Pengaturan, Integrasi bisnis).
#[tauri::command]
pub fn facebook_disconnect(app: AppHandle, account_id: String, page_id: String) -> Result<(), String> {
    let hasil = secrets::delete(&page_token_name(&page_id)?);
    let entri = Entry::baru(&account_id, PLATFORM, "putus", "ok");
    match &hasil {
        Ok(()) => sendlog::catat(&app, entri),
        Err(e) => sendlog::catat(&app, Entry { hasil: "gagal".into(), ..entri }.pesan(e)),
    }
    hasil
}

// ---------- Kirim dan jadwalkan ----------

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FbSendRequest {
    config: R2Config,
    download_dir: Option<String>,
    account_id: String,
    page_id: String,
    folder: String,
    mp4: Mp4Input,
    /// Caption (menjadi `description` Reel).
    caption: String,
    /// "YYYY-MM-DD" dan "HH:MM", zona WIB.
    tanggal: String,
    jam: String,
    ai_generated: bool,
    /// Waktu sekarang (ISO dengan zona) untuk dicatat di manifest.
    terjadwal_pada: String,
    ubah_tanggal: bool,
    ubah_jam: bool,
    jam_khusus: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FbSendResult {
    pub video_id: String,
    pub url: String,
    pub publish_at: String,
    pub manifest_tersimpan: bool,
    pub peringatan: Vec<String>,
}

#[tauri::command]
pub async fn facebook_send(app: AppHandle, request: FbSendRequest, on_progress: Channel<Progress>) -> Result<FbSendResult, String> {
    let req = request;
    let akun = req.account_id.clone();
    let folder = req.folder.clone();
    sendlog::catat(&app, Entry::baru(&akun, PLATFORM, "mulai", "ok").folder(&folder));

    let mut tahap: &'static str = "validasi";
    let hasil = kirim(&app, &req, &on_progress, &mut tahap).await;
    match &hasil {
        Ok(r) => {
            let (status, pesan) = if r.peringatan.is_empty() { ("ok", String::new()) } else { ("peringatan", r.peringatan.join(" | ")) };
            sendlog::catat(&app, Entry::baru(&akun, PLATFORM, "selesai", status).folder(&folder).video_id(&r.video_id).pesan(&pesan));
        }
        Err(e) => sendlog::catat(&app, Entry::baru(&akun, PLATFORM, "gagal", "gagal").tahap(tahap).folder(&folder).pesan(e)),
    }
    hasil
}

async fn kirim(app: &AppHandle, req: &FbSendRequest, on_progress: &Channel<Progress>, tahap: &mut &'static str) -> Result<FbSendResult, String> {
    validate_caption(&req.caption)?;
    if req.terjadwal_pada.trim().is_empty() {
        return Err("Waktu pencatatan kosong.".into());
    }
    let epoch = wib_epoch(&req.tanggal, &req.jam)?;
    check_window(epoch, now_epoch())?;
    let publish_at = format!("{}T{}:00+07:00", req.tanggal, req.jam);
    let token = page_token(&req.page_id)?;

    // 1. Siapkan MP4 (unduh dari R2, cek ukuran dan SHA256).
    *tahap = "mengunduh";
    tell(on_progress, "mengunduh", None, Some("Mengunduh dan memeriksa video".into()));
    let pkg = prepare::prepare(app, &req.config, req.download_dir.as_deref(), &req.account_id, &req.folder, &req.mp4, None).await?;
    let total = std::fs::metadata(&pkg.mp4_path).map_err(|e| format!("MP4 tidak terbaca: {e}"))?.len();
    if total == 0 {
        return Err("MP4 kosong.".into());
    }
    if total > MAX_FILE_BYTES {
        return Err("MP4 lebih dari 1 GB; terlalu besar untuk Reels.".into());
    }
    let bytes = std::fs::read(&pkg.mp4_path).map_err(|e| format!("MP4 tidak terbaca: {e}"))?;

    // 2. Mulai sesi, kirim berkas.
    *tahap = "mengunggah";
    tell(on_progress, "mengunggah", None, Some("Mengunggah ke Facebook (tanpa persen; tunggu sampai selesai)".into()));
    let client = graph_client()?;
    let start = post_json(
        &client,
        &graph_url(&format!("{}/video_reels", req.page_id), &[])?,
        &[],
        form(&[("upload_phase", "start"), ("access_token", &token)]).into_bytes(),
        "application/x-www-form-urlencoded",
    )
    .await?;
    let video_id = start["video_id"].as_str().ok_or("Facebook tidak memberi ID video.")?.to_string();
    let upload_url = start["upload_url"].as_str().ok_or("Facebook tidak memberi alamat unggah.")?.to_string();

    let up = upload_client()?;
    let mut offset: u64 = 0;
    let mut last_err = String::new();
    let mut uploaded = false;
    for attempt in 1..=UPLOAD_ATTEMPTS {
        let slice = bytes[offset as usize..].to_vec();
        let headers = [
            ("authorization", format!("OAuth {token}")),
            ("offset", offset.to_string()),
            ("file_size", total.to_string()),
        ];
        match post_json(&up, &upload_url, &headers, slice, "application/octet-stream").await {
            Ok(v) if v["success"].as_bool().unwrap_or(true) => {
                uploaded = true;
                break;
            }
            Ok(_) => last_err = "Facebook tidak mengonfirmasi unggahan.".into(),
            Err(e) => last_err = e,
        }
        if attempt < UPLOAD_ATTEMPTS {
            // Lanjutkan dari byte yang sudah diterima Facebook.
            let url = graph_url(&video_id, &[("fields", "status"), ("access_token", &token)])?;
            offset = get_json(&client, &url)
                .await
                .ok()
                .and_then(|v| v["status"]["uploading_phase"]["bytes_transfered"].as_u64())
                .unwrap_or(0)
                .min(total);
            tokio::time::sleep(Duration::from_secs(2 * attempt as u64)).await;
        }
    }
    if !uploaded {
        return Err(format!("Unggahan ke Facebook gagal: {last_err}"));
    }

    // 3. Selesaikan dan jadwalkan.
    *tahap = "menjadwalkan";
    tell(on_progress, "menjadwalkan", None, None);
    let when = epoch.to_string();
    let mut pairs = vec![
        ("upload_phase", "finish"),
        ("video_id", video_id.as_str()),
        ("video_state", "SCHEDULED"),
        ("scheduled_publish_time", when.as_str()),
        ("description", req.caption.as_str()),
        ("access_token", token.as_str()),
    ];
    if req.ai_generated {
        pairs.push(("is_ai_generated", "true"));
    }
    post_json(
        &client,
        &graph_url(&format!("{}/video_reels", req.page_id), &[])?,
        &[],
        form(&pairs).into_bytes(),
        "application/x-www-form-urlencoded",
    )
    .await?;
    let url = format!("https://www.facebook.com/reel/{video_id}");
    sendlog::catat(app, Entry::baru(&req.account_id, PLATFORM, "diterima", "ok").tahap("menjadwalkan").folder(&req.folder).video_id(&video_id));

    // 4. Catat ke manifest sekarang, supaya video tidak terunggah dua kali kalau langkah berikutnya gagal.
    *tahap = "manifest";
    let mut peringatan = Vec::new();
    let manifest_tersimpan = match write_manifest(req, &video_id, &url).await {
        Ok(()) => true,
        Err(e) => {
            peringatan.push(format!("Reel sudah dijadwalkan di Facebook (ID {video_id}) tetapi manifest gagal ditulis: {e}"));
            false
        }
    };

    // 5. Tunggu sampai Facebook selesai memproses, lalu cocokkan jadwalnya.
    *tahap = "memeriksa";
    let mut final_status: Option<Value> = None;
    for _ in 0..STATUS_POLLS {
        tell(on_progress, "memproses", None, None);
        let url = graph_url(&video_id, &[("fields", "status"), ("access_token", &token)])?;
        match get_json(&client, &url).await {
            Ok(v) => {
                let s = v["status"].clone();
                let publish = s["publishing_phase"]["publish_status"].as_str().unwrap_or("");
                let video_status = s["video_status"].as_str().unwrap_or("");
                let selesai = matches!(publish, "scheduled" | "published" | "error") || matches!(video_status, "error" | "upload_failed" | "expired");
                final_status = Some(s);
                if selesai {
                    break;
                }
            }
            Err(e) => {
                peringatan.push(format!("Status pemrosesan tidak terbaca: {e}"));
                break;
            }
        }
        tokio::time::sleep(STATUS_POLL).await;
    }
    match final_status {
        Some(s) => {
            let publish = s["publishing_phase"]["publish_status"].as_str().unwrap_or("");
            match publish {
                "scheduled" => {
                    match s["publishing_phase"]["publish_time"].as_str().and_then(parse_publish_time) {
                        Some(got) if got == epoch => {}
                        Some(_) => peringatan.push("Jadwal tayang di Facebook berbeda dari yang diminta; periksa di Meta Business Suite.".into()),
                        None => peringatan.push("Jadwal tayang tidak terbaca dari Facebook; periksa di Meta Business Suite.".into()),
                    }
                }
                "published" => peringatan.push("Facebook langsung menayangkan Reel ini, bukan menjadwalkannya. Periksa di Meta Business Suite.".into()),
                "error" => peringatan.push("Facebook gagal menjadwalkan Reel ini. Periksa di Meta Business Suite.".into()),
                _ => peringatan.push("Pemrosesan belum selesai saat dicek. Periksa jadwalnya di Meta Business Suite.".into()),
            }
        }
        None => {
            if peringatan.iter().all(|p| !p.contains("Status pemrosesan")) {
                peringatan.push("Hasil akhir tidak bisa dibaca ulang dari Facebook.".into());
            }
        }
    }

    Ok(FbSendResult { video_id, url, publish_at, manifest_tersimpan, peringatan })
}

async fn write_manifest(req: &FbSendRequest, video_id: &str, url: &str) -> Result<(), String> {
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

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn nama_token_hanya_angka() {
        assert_eq!(page_token_name("1514071011779592").unwrap(), "fb-page-1514071011779592");
        assert!(page_token_name("").is_err());
        assert!(page_token_name("12a").is_err());
        assert!(page_token_name("../x").is_err());
        assert!(secrets::check_name(&page_token_name("1213963765142246").unwrap()).is_ok());
    }

    #[test]
    fn jendela_jadwal_10_menit_sampai_29_hari() {
        let now = 1_000_000;
        assert!(check_window(now + 600, now).is_err(), "tepat 10 menit ditolak");
        assert!(check_window(now + MIN_LEAD_SECS, now).is_ok());
        assert!(check_window(now + 20 * 86_400, now).is_ok());
        assert!(check_window(now + 29 * 86_400, now).is_err(), "29 hari penuh ditolak (diberi jarak)");
        assert!(check_window(now + MAX_LEAD_SECS, now).is_ok());
        assert!(check_window(now - 10, now).is_err());
    }

    #[test]
    fn caption_divalidasi() {
        assert!(validate_caption("Halo dunia").is_ok());
        assert!(validate_caption("  \n ").is_err());
        assert!(validate_caption(&"a".repeat(MAX_CAPTION_BYTES + 1)).is_err());
    }

    #[test]
    fn waktu_tayang_dengan_zona_tanpa_titik_dua() {
        // Nilai nyata dari uji 22 Des: epoch 1799635168.
        assert_eq!(parse_publish_time("2027-01-11T02:39:28+0000"), Some(1_799_635_168));
        assert_eq!(parse_publish_time("2027-01-11T09:39:28+0700"), Some(1_799_635_168));
        assert_eq!(parse_publish_time("2027-01-11T02:39:28Z"), Some(1_799_635_168));
        assert_eq!(parse_publish_time("2027-01-11T09:39:28+07:00"), Some(1_799_635_168));
        assert_eq!(parse_publish_time("bukan waktu"), None);
    }

    #[test]
    fn galat_graph_dipahami() {
        let b190 = r#"{"error":{"message":"Error validating access token","code":190}}"#;
        assert!(graph_error(400, b190).contains("Sambungkan ulang"));
        let b100 = r#"{"error":{"message":"(#100) Tried accessing nonexisting field (tasks)","type":"OAuthException","code":100}}"#;
        let m = graph_error(400, b100);
        assert!(m.contains("nonexisting field") && m.contains("kode 100"), "{m}");
        let user = r#"{"error":{"message":"x","error_user_msg":"Video terlalu pendek","code":1363128}}"#;
        assert!(graph_error(400, user).contains("Video terlalu pendek"));
        assert!(graph_error(502, "bukan json").contains("HTTP 502"));
    }

    #[test]
    fn akun_instagram_dibaca_dari_halaman() {
        let ada = json!({"id": "1", "name": "P", "instagram_business_account": {"id": "17841446578145746", "username": "aqil.co.id"}});
        assert_eq!(parse_ig(&ada), Some(FbIg { id: "17841446578145746".into(), username: "aqil.co.id".into() }));
        assert_eq!(parse_ig(&json!({"id": "1", "name": "P"})), None);
        assert_eq!(parse_ig(&json!({"instagram_business_account": {"id": ""}})), None);
    }

    #[test]
    fn id_halaman_diambil_dari_granular_scopes() {
        let debug = json!({"data": {"granular_scopes": [
            {"scope": "pages_show_list", "target_ids": ["1", "2"]},
            {"scope": "pages_manage_posts", "target_ids": ["1514071011779592", "1213963765142246", "1514071011779592"]},
            {"scope": "pages_read_engagement", "target_ids": ["3"]},
        ]}});
        assert_eq!(target_page_ids(&debug), vec!["1213963765142246", "1514071011779592"]);
        assert!(target_page_ids(&json!({"data": {}})).is_empty());
    }

    #[test]
    fn alamat_login_memuat_config_dan_rerequest_tanpa_rahasia() {
        let u = build_login_url("111", "222", "http://localhost:5000/", "st");
        assert!(u.starts_with("https://www.facebook.com/v27.0/dialog/oauth?"));
        for p in ["client_id=111", "config_id=222", "response_type=code", "state=st", "auth_type=rerequest", "redirect_uri=http%3A%2F%2Flocalhost%3A5000%2F"] {
            assert!(u.contains(p), "{p} tidak ada di {u}");
        }
        assert!(!u.contains("secret"));
    }

    #[test]
    fn galat_jaringan_tanpa_url_tidak_membocorkan_token() {
        // Memastikan pesan yang kita bentuk dari alamat Graph disaring log kirim.
        let pesan = sendlog::bersihkan("Gagal: https://graph.facebook.com/v27.0/1514071011779592?fields=name&access_token=EAAB123secret ditolak");
        assert!(!pesan.contains("EAAB123secret") && !pesan.contains("access_token"), "{pesan}");
    }
}
