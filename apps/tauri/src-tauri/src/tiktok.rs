//! Kirim video ke draf TikTok lewat Content Posting API (jalur "Upload", scope `video.upload`).
//!
//! Jalur ini tidak butuh audit TikTok, tetapi TikTok tidak menerima caption, judul, ataupun jadwal lewat jalur
//! ini: video masuk ke kotak masuk (draf) akun, lalu pemilik akun menyelesaikan dan menerbitkannya di aplikasi
//! TikTok. Jadi Waybill hanya menggantikan langkah unduh dan unggah manual; caption disalin pengguna.
//!
//! Urutan: login OAuth (PKCE, `code_challenge` berupa HEX dari SHA-256, bukan base64url) lewat
//! `http://127.0.0.1:<port acak>/callback/` -> tukar kode -> `inbox/video/init/` (FILE_UPLOAD) -> PUT potongan
//! berurutan ke `upload_url` dengan `Content-Range` -> `status/fetch/` sampai `SEND_TO_USER_INBOX`.
//!
//! Token disimpan di Windows Credential Manager (`tiktok-<id akun>`) sebagai JSON; tidak pernah ke tampilan.

use std::io::{Read, Seek, SeekFrom};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, ipc::Channel};
use tauri_plugin_opener::OpenerExt;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use url::Url;

use crate::prepare::{self, Mp4Input};
use crate::r2::R2Config;
use crate::secrets;
use crate::sendlog::{self, Entry};
use crate::youtube::{BrowserArg, DONE_PAGE, WAIT_FOR_LOGIN, parse_callback, random_token, respond};
use crate::youtube_send::{Progress, now_epoch, tell};

const AUTH_URL: &str = "https://www.tiktok.com/v2/auth/authorize/";
const API: &str = "https://open.tiktokapis.com/v2";
const SCOPES: &str = "user.info.basic,video.upload";
pub const PLATFORM: &str = "tiktok";

pub const TT_CLIENT_KEY: &str = "tiktok-client-key";
pub const TT_CLIENT_SECRET: &str = "tiktok-client-secret";

/// Video sampai batas ini dikirim sebagai satu potongan (TikTok membolehkan sampai 64 MB; diberi jarak
/// supaya aman bagi tafsiran MB desimal maupun biner).
const SINGLE_CHUNK_MAX: u64 = 60_000_000;
/// Potongan untuk video lebih besar: di atas minimum 5 MB, dan potongan terakhir (menampung sisa) tetap di bawah 64 MB.
const CHUNK_SIZE: u64 = 30_000_000;
const MAX_FILE_BYTES: u64 = 4 * 1024 * 1024 * 1024;
const CHUNK_ATTEMPTS: u32 = 3;
const STATUS_POLLS: u32 = 30;
const STATUS_POLL: Duration = Duration::from_secs(4);
/// Access token diperbarui kalau sisa masa berlakunya kurang dari ini.
const REFRESH_MARGIN: i64 = 300;

// ---------- Fungsi murni (diuji) ----------

pub fn token_name(account_id: &str) -> Result<String, String> {
    if account_id.is_empty() {
        return Err("ID akun kosong.".into());
    }
    let name = format!("tiktok-{account_id}");
    secrets::check_name(&name).map_err(|_| "ID akun tidak valid untuk penyimpanan token.".to_string())?;
    Ok(name)
}

/// TikTok memakai HEX dari SHA-256 sebagai `code_challenge` (bukan base64url seperti RFC 7636).
fn pkce_challenge_hex(verifier: &str) -> String {
    Sha256::digest(verifier.as_bytes()).iter().map(|b| format!("{b:02x}")).collect()
}

fn build_auth_url(client_key: &str, redirect: &str, challenge: &str, state: &str) -> String {
    Url::parse_with_params(
        AUTH_URL,
        &[
            ("client_key", client_key),
            ("scope", SCOPES),
            ("response_type", "code"),
            ("redirect_uri", redirect),
            ("state", state),
            ("code_challenge", challenge),
            ("code_challenge_method", "S256"),
        ],
    )
    .map(|u| u.to_string())
    .unwrap_or_default()
}

/// (ukuran potongan, jumlah potongan). Potongan terakhir menampung sisa byte.
pub fn plan_chunks(total: u64) -> Result<(u64, u64), String> {
    if total == 0 {
        return Err("MP4 kosong.".into());
    }
    if total > MAX_FILE_BYTES {
        return Err("MP4 lebih dari 4 GB; terlalu besar untuk TikTok.".into());
    }
    if total <= SINGLE_CHUNK_MAX {
        return Ok((total, 1));
    }
    Ok((CHUNK_SIZE, total / CHUNK_SIZE))
}

/// Rentang byte (awal, akhir termasuk) untuk potongan ke-`i` (mulai dari 0).
pub fn chunk_range(total: u64, chunk_size: u64, count: u64, i: u64) -> (u64, u64) {
    let start = i * chunk_size;
    let end = if i + 1 == count { total - 1 } else { start + chunk_size - 1 };
    (start, end)
}

#[derive(Debug, PartialEq, Clone)]
pub struct Tokens {
    pub access: String,
    pub access_exp: i64,
    pub refresh: String,
    pub refresh_exp: i64,
}

impl Tokens {
    fn to_json(&self) -> String {
        json!({"a": self.access, "ae": self.access_exp, "r": self.refresh, "re": self.refresh_exp}).to_string()
    }

    fn from_json(s: &str) -> Option<Tokens> {
        let v: Value = serde_json::from_str(s).ok()?;
        Some(Tokens {
            access: v["a"].as_str()?.to_string(),
            access_exp: v["ae"].as_i64()?,
            refresh: v["r"].as_str()?.to_string(),
            refresh_exp: v["re"].as_i64()?,
        })
    }
}

/// Balasan `oauth/token/`. TikTok mengembalikan galat sebagai `{"error": "...", "error_description": "..."}`.
pub fn parse_tokens(body: &str, now: i64) -> Result<Tokens, String> {
    let v: Value = serde_json::from_str(body).map_err(|_| "Balasan TikTok tidak dikenali.".to_string())?;
    if let Some(e) = v["error"].as_str().filter(|e| !e.is_empty() && *e != "ok") {
        if e == "invalid_grant" {
            return Err("Izin TikTok sudah tidak berlaku. Sambungkan ulang di Pengaturan.".into());
        }
        let d = v["error_description"].as_str().unwrap_or("");
        return Err(format!("TikTok menolak login: {e} {d}").trim().to_string());
    }
    let access = v["access_token"].as_str().ok_or("TikTok tidak memberi token akses.")?;
    let refresh = v["refresh_token"].as_str().ok_or("TikTok tidak memberi token penyegar.")?;
    let ttl = v["expires_in"].as_i64().unwrap_or(86_400);
    let rttl = v["refresh_expires_in"].as_i64().unwrap_or(365 * 86_400);
    Ok(Tokens { access: access.into(), access_exp: now + ttl, refresh: refresh.into(), refresh_exp: now + rttl })
}

/// Pesan galat dari balasan API TikTok (`{"error": {"code": ..., "message": ...}}`).
pub fn tiktok_error(http: u16, body: &str) -> String {
    let v: Value = serde_json::from_str(body).unwrap_or(Value::Null);
    let code = v["error"]["code"].as_str().unwrap_or("");
    let message = v["error"]["message"].as_str().unwrap_or("");
    match code {
        "access_token_invalid" => "Izin TikTok sudah tidak berlaku. Sambungkan ulang di Pengaturan.".into(),
        "scope_not_authorized" => "TikTok belum memberi izin yang dibutuhkan (scope_not_authorized). Sambungkan ulang dan setujui semua izin di dialog TikTok.".into(),
        "spam_risk_too_many_pending_share" => "TikTok membatasi 5 draf yang belum diposting dalam 24 jam. Posting atau hapus draf lama di TikTok dulu.".into(),
        "spam_risk_user_banned_from_posting" => "TikTok melarang akun ini mengunggah lewat API untuk sementara.".into(),
        "rate_limit_exceeded" => "TikTok membatasi permintaan terlalu sering. Tunggu semenit lalu coba lagi.".into(),
        "" | "ok" => format!("TikTok menolak permintaan (HTTP {http})."),
        _ if message.is_empty() => format!("TikTok menolak: {code} (HTTP {http})."),
        _ => format!("TikTok menolak: {message} ({code})."),
    }
}

#[derive(Debug, PartialEq)]
pub enum Outcome {
    /// Masih diproses TikTok.
    Menunggu,
    /// Sudah di kotak masuk (atau sudah diposting pengguna).
    Selesai(String),
    Gagal(String),
}

/// Membaca balasan `status/fetch/`.
pub fn status_outcome(v: &Value) -> Outcome {
    let data = &v["data"];
    match data["status"].as_str().unwrap_or("") {
        "SEND_TO_USER_INBOX" => Outcome::Selesai("SEND_TO_USER_INBOX".into()),
        "PUBLISH_COMPLETE" => Outcome::Selesai("PUBLISH_COMPLETE".into()),
        "FAILED" => {
            let why = data["fail_reason"].as_str().unwrap_or("");
            Outcome::Gagal(fail_text(why))
        }
        _ => Outcome::Menunggu,
    }
}

fn fail_text(reason: &str) -> String {
    match reason {
        "duration_check_failed" => "TikTok menolak durasi video ini.".into(),
        "file_format_check_failed" => "TikTok menolak format berkas video ini.".into(),
        "frame_rate_check_failed" => "TikTok menolak frame rate video ini.".into(),
        "auth_removed" => "Izin TikTok dicabut. Sambungkan ulang di Pengaturan.".into(),
        "publish_cancelled" => "Pengiriman dibatalkan di TikTok.".into(),
        "internal" => "TikTok mengalami galat internal. Coba lagi nanti.".into(),
        "" => "TikTok gagal memproses video.".into(),
        other => format!("TikTok gagal memproses video ({other})."),
    }
}

// ---------- HTTP ----------

fn form(pairs: &[(&str, &str)]) -> String {
    let mut s = url::form_urlencoded::Serializer::new(String::new());
    for (k, v) in pairs {
        s.append_pair(k, v);
    }
    s.finish()
}

fn client(secs: u64) -> Result<reqwest::Client, String> {
    reqwest::Client::builder().timeout(Duration::from_secs(secs)).build().map_err(|e| format!("Gagal menyiapkan koneksi: {e}"))
}

fn net_error(e: reqwest::Error) -> String {
    format!("Tidak bisa menghubungi TikTok: {}", e.without_url())
}

/// POST JSON ke API TikTok dengan token akses; balasan dengan `error.code` selain "ok" dianggap galat.
async fn api_post(c: &reqwest::Client, path: &str, token: &str, body: Value) -> Result<Value, String> {
    let response = c
        .post(format!("{API}/{path}"))
        .header("authorization", format!("Bearer {token}"))
        .header("content-type", "application/json; charset=UTF-8")
        .body(body.to_string())
        .send()
        .await
        .map_err(net_error)?;
    let status = response.status();
    let text = response.text().await.map_err(net_error)?;
    let v: Value = serde_json::from_str(&text).unwrap_or(Value::Null);
    let code = v["error"]["code"].as_str().unwrap_or("");
    if !status.is_success() || !(code.is_empty() || code == "ok") {
        return Err(tiktok_error(status.as_u16(), &text));
    }
    Ok(v)
}

async fn token_request(c: &reqwest::Client, body: String) -> Result<Tokens, String> {
    let response = c
        .post(format!("{API}/oauth/token/"))
        .header("content-type", "application/x-www-form-urlencoded")
        .header("cache-control", "no-cache")
        .body(body)
        .send()
        .await
        .map_err(net_error)?;
    let text = response.text().await.map_err(net_error)?;
    parse_tokens(&text, now_epoch())
}

fn credentials() -> Result<(String, String), String> {
    let get = |name: &str| secrets::read(name).map(|v| v.unwrap_or_default().trim().to_string());
    let (key, secret) = (get(TT_CLIENT_KEY)?, get(TT_CLIENT_SECRET)?);
    if key.is_empty() || secret.is_empty() {
        return Err("Client key dan client secret TikTok belum lengkap. Isi di Pengaturan, bagian TikTok.".into());
    }
    Ok((key, secret))
}

/// Token akses yang masih berlaku untuk akun ini; diperbarui lewat refresh token kalau hampir habis.
async fn access_token(c: &reqwest::Client, account_id: &str) -> Result<String, String> {
    let name = token_name(account_id)?;
    let stored = secrets::read(&name)?.ok_or("Akun TikTok ini belum tersambung. Sambungkan di Pengaturan.")?;
    let tokens = Tokens::from_json(&stored).ok_or("Data sambungan TikTok rusak. Sambungkan ulang di Pengaturan.")?;
    let now = now_epoch();
    if tokens.access_exp - now > REFRESH_MARGIN {
        return Ok(tokens.access);
    }
    if tokens.refresh_exp <= now {
        return Err("Izin TikTok sudah tidak berlaku. Sambungkan ulang di Pengaturan.".into());
    }
    let (key, secret) = credentials()?;
    let fresh = token_request(
        c,
        form(&[("client_key", &key), ("client_secret", &secret), ("grant_type", "refresh_token"), ("refresh_token", &tokens.refresh)]),
    )
    .await?;
    secrets::write(&name, &fresh.to_json())?;
    Ok(fresh.access)
}

async fn display_name(c: &reqwest::Client, token: &str) -> Result<Option<String>, String> {
    let response = c
        .get(format!("{API}/user/info/?fields=display_name"))
        .header("authorization", format!("Bearer {token}"))
        .send()
        .await
        .map_err(net_error)?;
    let status = response.status();
    let text = response.text().await.map_err(net_error)?;
    if !status.is_success() {
        return Err(tiktok_error(status.as_u16(), &text));
    }
    let v: Value = serde_json::from_str(&text).unwrap_or(Value::Null);
    let user = &v["data"]["user"];
    Ok(user["display_name"].as_str().filter(|s| !s.is_empty()).map(str::to_string))
}

// ---------- Sambungkan akun ----------

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TtStatus {
    /// "belum" | "tersambung" | "login_ulang" | "galat"
    pub state: String,
    pub name: Option<String>,
    pub pesan: Option<String>,
}

fn status(state: &str, name: Option<String>, pesan: Option<String>) -> TtStatus {
    TtStatus { state: state.into(), name, pesan }
}

#[tauri::command]
pub async fn tiktok_connect(app: AppHandle, account_id: String, browser: Option<BrowserArg>) -> Result<TtStatus, String> {
    let hasil = connect(&app, &account_id, browser).await;
    let entri = Entry::baru(&account_id, PLATFORM, "sambung", "ok");
    match &hasil {
        Ok(s) => sendlog::catat(&app, entri.pesan(&format!("tersambung: {}", s.name.as_deref().unwrap_or("akun TikTok")))),
        Err(e) => sendlog::catat(&app, Entry { hasil: "gagal".into(), ..entri }.pesan(e)),
    }
    hasil
}

async fn connect(app: &AppHandle, account_id: &str, browser: Option<BrowserArg>) -> Result<TtStatus, String> {
    let name = token_name(account_id)?;
    let (key, secret) = credentials()?;

    let listener = TcpListener::bind("127.0.0.1:0")
        .await
        .map_err(|e| format!("Tidak bisa membuka port lokal untuk login: {e}"))?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    // Alamat ini harus didaftarkan di Login Kit aplikasi TikTok (port boleh pakai wildcard `*`).
    let redirect = format!("http://127.0.0.1:{port}/callback/");
    let state = random_token(16)?;
    let verifier = random_token(48)?;
    let login_url = build_auth_url(&key, &redirect, &pkce_challenge_hex(&verifier), &state);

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

    let c = client(30)?;
    let tokens = token_request(
        &c,
        form(&[
            ("client_key", &key),
            ("client_secret", &secret),
            ("code", &code),
            ("grant_type", "authorization_code"),
            ("redirect_uri", &redirect),
            ("code_verifier", &verifier),
        ]),
    )
    .await?;
    secrets::write(&name, &tokens.to_json())?;
    let nama = display_name(&c, &tokens.access).await.ok().flatten();
    Ok(status("tersambung", nama, None))
}

/// Memeriksa sambungan akun: token masih bisa dipakai (diperbarui kalau perlu) dan nama akun terbaca.
#[tauri::command]
pub async fn tiktok_check(account_id: String) -> Result<TtStatus, String> {
    let name = token_name(&account_id)?;
    if secrets::read(&name)?.is_none() {
        return Ok(status("belum", None, None));
    }
    let c = client(30)?;
    let token = match access_token(&c, &account_id).await {
        Ok(t) => t,
        Err(e) if e.contains("tidak berlaku") || e.contains("rusak") => return Ok(status("login_ulang", None, Some(e))),
        Err(e) => return Ok(status("galat", None, Some(e))),
    };
    // Nama akun hanya hiasan: gagal membacanya tidak berarti sambungan putus (token sudah lolos pemeriksaan di atas).
    Ok(status("tersambung", display_name(&c, &token).await.ok().flatten(), None))
}

/// Menghapus token dari komputer ini. Izinnya dicabut pengguna sendiri di TikTok (Pengaturan dan privasi, Aplikasi).
#[tauri::command]
pub fn tiktok_disconnect(app: AppHandle, account_id: String) -> Result<(), String> {
    let hasil = secrets::delete(&token_name(&account_id)?);
    let entri = Entry::baru(&account_id, PLATFORM, "putus", "ok");
    match &hasil {
        Ok(()) => sendlog::catat(&app, entri),
        Err(e) => sendlog::catat(&app, Entry { hasil: "gagal".into(), ..entri }.pesan(e)),
    }
    hasil
}

// ---------- Kirim ke draf ----------

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TtSendRequest {
    config: R2Config,
    download_dir: Option<String>,
    account_id: String,
    folder: String,
    mp4: Mp4Input,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TtSendResult {
    pub publish_id: String,
    /// "SEND_TO_USER_INBOX" | "PUBLISH_COMPLETE" | "MENUNGGU" (TikTok belum selesai saat dicek terakhir)
    pub status: String,
    pub peringatan: Vec<String>,
}

#[tauri::command]
pub async fn tiktok_send(app: AppHandle, request: TtSendRequest, on_progress: Channel<Progress>) -> Result<TtSendResult, String> {
    let req = request;
    let akun = req.account_id.clone();
    let folder = req.folder.clone();
    sendlog::catat(&app, Entry::baru(&akun, PLATFORM, "mulai", "ok").folder(&folder));

    let mut tahap: &'static str = "validasi";
    let hasil = kirim(&app, &req, &on_progress, &mut tahap).await;
    match &hasil {
        Ok(r) => {
            let (status, pesan) = if r.peringatan.is_empty() { ("ok", String::new()) } else { ("peringatan", r.peringatan.join(" | ")) };
            sendlog::catat(&app, Entry::baru(&akun, PLATFORM, "selesai", status).folder(&folder).video_id(&r.publish_id).pesan(&pesan));
        }
        Err(e) => sendlog::catat(&app, Entry::baru(&akun, PLATFORM, "gagal", "gagal").tahap(tahap).folder(&folder).pesan(e)),
    }
    hasil
}

async fn kirim(app: &AppHandle, req: &TtSendRequest, on_progress: &Channel<Progress>, tahap: &mut &'static str) -> Result<TtSendResult, String> {
    let c = client(60)?;
    // Periksa izin dulu, supaya video tidak diunduh kalau akun belum tersambung.
    let token = access_token(&c, &req.account_id).await?;

    *tahap = "mengunduh";
    tell(on_progress, "mengunduh", None, Some("Mengunduh dan memeriksa video".into()));
    let pkg = prepare::prepare(app, &req.config, req.download_dir.as_deref(), &req.account_id, &req.folder, &req.mp4, None).await?;
    let total = std::fs::metadata(&pkg.mp4_path).map_err(|e| format!("MP4 tidak terbaca: {e}"))?.len();
    let (chunk_size, count) = plan_chunks(total)?;

    *tahap = "mengunggah";
    tell(on_progress, "mengunggah", Some(0), Some("Menyiapkan unggahan ke TikTok".into()));
    // Token bisa saja hampir habis setelah unduhan panjang.
    let token = access_token(&c, &req.account_id).await.unwrap_or(token);
    let init = api_post(
        &c,
        "post/publish/inbox/video/init/",
        &token,
        json!({"source_info": {"source": "FILE_UPLOAD", "video_size": total, "chunk_size": chunk_size, "total_chunk_count": count}}),
    )
    .await?;
    let publish_id = init["data"]["publish_id"].as_str().ok_or("TikTok tidak memberi ID unggahan.")?.to_string();
    let upload_url = init["data"]["upload_url"].as_str().ok_or("TikTok tidak memberi alamat unggah.")?.to_string();

    let up = client(1800)?;
    let mut file = std::fs::File::open(&pkg.mp4_path).map_err(|e| format!("MP4 tidak terbaca: {e}"))?;
    for i in 0..count {
        let (start, end) = chunk_range(total, chunk_size, count, i);
        let mut buf = vec![0u8; (end - start + 1) as usize];
        file.seek(SeekFrom::Start(start)).map_err(|e| format!("MP4 tidak terbaca: {e}"))?;
        file.read_exact(&mut buf).map_err(|e| format!("MP4 tidak terbaca: {e}"))?;
        let mut last_err = String::new();
        let mut ok = false;
        for attempt in 1..=CHUNK_ATTEMPTS {
            let r = up
                .put(&upload_url)
                .header("content-type", "video/mp4")
                .header("content-range", format!("bytes {start}-{end}/{total}"))
                .body(buf.clone())
                .send()
                .await;
            match r {
                Ok(resp) if resp.status().is_success() => {
                    ok = true;
                    break;
                }
                Ok(resp) => last_err = format!("TikTok menolak potongan {} (HTTP {}).", i + 1, resp.status().as_u16()),
                Err(e) => last_err = net_error(e),
            }
            if attempt < CHUNK_ATTEMPTS {
                tokio::time::sleep(Duration::from_secs(2 * attempt as u64)).await;
            }
        }
        if !ok {
            return Err(format!("Unggahan ke TikTok gagal: {last_err}"));
        }
        let persen = ((i + 1) * 100 / count) as u8;
        tell(on_progress, "mengunggah", Some(persen), Some(format!("Potongan {} dari {count}", i + 1)));
    }

    // TikTok memproses dulu; selesai kalau video sudah di kotak masuk.
    *tahap = "memeriksa";
    let mut peringatan = Vec::new();
    let mut hasil = "MENUNGGU".to_string();
    for _ in 0..STATUS_POLLS {
        tell(on_progress, "memproses", None, None);
        match api_post(&c, "post/publish/status/fetch/", &token, json!({"publish_id": publish_id})).await {
            Ok(v) => match status_outcome(&v) {
                Outcome::Selesai(s) => {
                    hasil = s;
                    break;
                }
                Outcome::Gagal(e) => return Err(e),
                Outcome::Menunggu => {}
            },
            Err(e) => {
                peringatan.push(format!("Status pemrosesan tidak terbaca: {e}"));
                break;
            }
        }
        tokio::time::sleep(STATUS_POLL).await;
    }
    if hasil == "MENUNGGU" && peringatan.is_empty() {
        peringatan.push("TikTok belum selesai memproses saat dicek. Cek kotak masuk TikTok beberapa menit lagi.".into());
    }
    Ok(TtSendResult { publish_id, status: hasil, peringatan })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nama_token_per_akun() {
        assert_eq!(token_name("religi").unwrap(), "tiktok-religi");
        assert_eq!(token_name("teman-pulang").unwrap(), "tiktok-teman-pulang");
        assert!(token_name("").is_err());
        assert!(token_name("Besar").is_err());
        assert!(token_name("../x").is_err());
    }

    #[test]
    fn challenge_berupa_hex_sha256() {
        assert_eq!(pkce_challenge_hex("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
        let v = random_token(48).unwrap();
        assert!((43..=128).contains(&v.len()));
        assert!(v.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_'));
    }

    #[test]
    fn alamat_login_memuat_pkce_tanpa_rahasia() {
        let u = build_auth_url("kunci", "http://127.0.0.1:5000/callback/", "abc123", "st");
        assert!(u.starts_with("https://www.tiktok.com/v2/auth/authorize/?"));
        assert!(u.contains("client_key=kunci") && u.contains("code_challenge=abc123") && u.contains("code_challenge_method=S256"));
        assert!(u.contains("scope=user.info.basic%2Cvideo.upload"));
        assert!(!u.contains("secret"));
    }

    #[test]
    fn potongan_video_kecil_satu_saja() {
        assert_eq!(plan_chunks(3_000_000).unwrap(), (3_000_000, 1));
        assert_eq!(plan_chunks(SINGLE_CHUNK_MAX).unwrap(), (SINGLE_CHUNK_MAX, 1));
        assert!(plan_chunks(0).is_err());
        assert!(plan_chunks(MAX_FILE_BYTES + 1).is_err());
    }

    #[test]
    fn potongan_video_besar_menampung_sisa_di_terakhir() {
        let total = 100_000_123u64;
        let (size, count) = plan_chunks(total).unwrap();
        assert_eq!((size, count), (30_000_000, 3));
        let ranges: Vec<_> = (0..count).map(|i| chunk_range(total, size, count, i)).collect();
        assert_eq!(ranges[0], (0, 29_999_999));
        assert_eq!(ranges[1], (30_000_000, 59_999_999));
        assert_eq!(ranges[2], (60_000_000, total - 1));
        // Tidak ada celah atau tumpang tindih, dan potongan terakhir < 64 MB.
        assert!(ranges.windows(2).all(|w| w[0].1 + 1 == w[1].0));
        assert!(ranges[2].1 - ranges[2].0 + 1 < 64_000_000);
        // Sampai ukuran terbesar yang diizinkan, potongan terakhir tetap di bawah 64 MB.
        let (s, n) = plan_chunks(MAX_FILE_BYTES).unwrap();
        let (a, b) = chunk_range(MAX_FILE_BYTES, s, n, n - 1);
        assert!(b - a + 1 < 64_000_000 && b == MAX_FILE_BYTES - 1);
        // Satu potongan di atas batas tunggal: terakhir tetap sah.
        let (s, n) = plan_chunks(SINGLE_CHUNK_MAX + 1).unwrap();
        assert_eq!(n, 2);
        let (a, b) = chunk_range(SINGLE_CHUNK_MAX + 1, s, n, 1);
        assert_eq!(a, 30_000_000);
        assert_eq!(b, SINGLE_CHUNK_MAX);
    }

    #[test]
    fn token_dibaca_dan_disimpan_bolak_balik() {
        let body = r#"{"access_token":"act.x","expires_in":86400,"open_id":"o","refresh_expires_in":31536000,"refresh_token":"rft.y","scope":"user.info.basic,video.upload","token_type":"Bearer"}"#;
        let t = parse_tokens(body, 1000).unwrap();
        assert_eq!(t, Tokens { access: "act.x".into(), access_exp: 87_400, refresh: "rft.y".into(), refresh_exp: 31_537_000 });
        assert_eq!(Tokens::from_json(&t.to_json()), Some(t));
        assert_eq!(Tokens::from_json("bukan json"), None);
    }

    #[test]
    fn galat_token_dipahami() {
        assert!(parse_tokens(r#"{"error":"invalid_grant","error_description":"x"}"#, 0).unwrap_err().contains("Sambungkan ulang"));
        let e = parse_tokens(r#"{"error":"invalid_request","error_description":"redirect_uri tidak cocok"}"#, 0).unwrap_err();
        assert!(e.contains("invalid_request") && e.contains("redirect_uri"));
        assert!(parse_tokens("{}", 0).is_err());
        assert!(parse_tokens("html", 0).is_err());
    }

    #[test]
    fn galat_api_dipahami() {
        let b = |c: &str| format!(r#"{{"error":{{"code":"{c}","message":"m","log_id":"l"}}}}"#);
        assert!(tiktok_error(401, &b("access_token_invalid")).contains("Sambungkan ulang"));
        assert!(tiktok_error(401, &b("scope_not_authorized")).contains("scope_not_authorized"));
        assert!(tiktok_error(403, &b("spam_risk_too_many_pending_share")).contains("5 draf"));
        assert!(tiktok_error(429, &b("rate_limit_exceeded")).contains("semenit"));
        assert!(tiktok_error(400, &b("invalid_param")).contains("invalid_param"));
        assert!(tiktok_error(502, "bukan json").contains("HTTP 502"));
    }

    #[test]
    fn status_pemrosesan_dibaca() {
        let s = |x: &str| json!({"data": {"status": x, "fail_reason": "duration_check_failed"}, "error": {"code": "ok"}});
        assert_eq!(status_outcome(&s("PROCESSING_UPLOAD")), Outcome::Menunggu);
        assert_eq!(status_outcome(&s("SEND_TO_USER_INBOX")), Outcome::Selesai("SEND_TO_USER_INBOX".into()));
        assert_eq!(status_outcome(&s("PUBLISH_COMPLETE")), Outcome::Selesai("PUBLISH_COMPLETE".into()));
        assert!(matches!(status_outcome(&s("FAILED")), Outcome::Gagal(m) if m.contains("durasi")));
        assert_eq!(status_outcome(&json!({})), Outcome::Menunggu);
    }
}
