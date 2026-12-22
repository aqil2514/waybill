//! Sambungan akun YouTube (F16): login OAuth resmi Google untuk aplikasi desktop
//! (alamat balik 127.0.0.1 dan PKCE), refresh token disimpan di Windows Credential Manager (F21).
//! Token tidak pernah dikirim ke tampilan dan tidak pernah ditulis ke log atau pesan galat.
//! Satu login memberi satu channel, jadi ada satu token per akun Waybill.

use std::time::Duration;

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::AppHandle;
use tauri_plugin_opener::OpenerExt;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use url::Url;

use crate::secrets;
use crate::sendlog::{self, Entry};

const AUTH_URL: &str = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL: &str = "https://oauth2.googleapis.com/token";
const REVOKE_URL: &str = "https://oauth2.googleapis.com/revoke";
const CHANNELS_URL: &str = "https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true";
/// `youtube.upload` untuk mengunggah; `youtube.readonly` untuk membaca nama channel dan status pemrosesan.
const SCOPES: &str = "https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube.readonly";
pub(crate) const WAIT_FOR_LOGIN: Duration = Duration::from_secs(300);

pub const GOOGLE_CLIENT_ID: &str = "google-client-id";
pub const GOOGLE_CLIENT_SECRET: &str = "google-client-secret";

/// Nama rahasia untuk refresh token akun Waybill ini.
pub fn token_name(account_id: &str) -> Result<String, String> {
    if account_id.is_empty() {
        return Err("ID akun kosong.".into());
    }
    let name = format!("yt-refresh-{account_id}");
    secrets::check_name(&name).map_err(|_| "ID akun tidak valid untuk penyimpanan token.".to_string())?;
    Ok(name)
}

fn base64url(data: &[u8]) -> String {
    const T: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let mut out = String::new();
    for chunk in data.chunks(3) {
        let b = [chunk[0], *chunk.get(1).unwrap_or(&0), *chunk.get(2).unwrap_or(&0)];
        let n = ((b[0] as u32) << 16) | ((b[1] as u32) << 8) | (b[2] as u32);
        out.push(T[((n >> 18) & 63) as usize] as char);
        out.push(T[((n >> 12) & 63) as usize] as char);
        if chunk.len() > 1 {
            out.push(T[((n >> 6) & 63) as usize] as char);
        }
        if chunk.len() > 2 {
            out.push(T[(n & 63) as usize] as char);
        }
    }
    out
}

pub(crate) fn random_token(bytes: usize) -> Result<String, String> {
    let mut buf = vec![0u8; bytes];
    getrandom::fill(&mut buf).map_err(|e| format!("Gagal membuat angka acak: {e}"))?;
    Ok(base64url(&buf))
}

fn pkce_challenge(verifier: &str) -> String {
    base64url(&Sha256::digest(verifier.as_bytes()))
}

fn build_auth_url(client_id: &str, redirect: &str, challenge: &str, state: &str) -> String {
    Url::parse_with_params(
        AUTH_URL,
        &[
            ("client_id", client_id),
            ("redirect_uri", redirect),
            ("response_type", "code"),
            ("scope", SCOPES),
            ("code_challenge", challenge),
            ("code_challenge_method", "S256"),
            ("state", state),
            ("access_type", "offline"),
            ("prompt", "consent"),
        ],
    )
    .map(|u| u.to_string())
    .unwrap_or_default()
}

/// Membaca permintaan HTTP yang masuk ke alamat balik.
/// `None` = bukan balasan login (misalnya permintaan favicon), diabaikan.
pub(crate) fn parse_callback(request: &str, expected_state: &str) -> Option<Result<String, String>> {
    let target = request.lines().next()?.split_whitespace().nth(1)?;
    let url = Url::parse("http://127.0.0.1").ok()?.join(target).ok()?;
    let mut code = None;
    let mut error = None;
    let mut state = None;
    for (k, v) in url.query_pairs() {
        match k.as_ref() {
            "code" => code = Some(v.into_owned()),
            "error" => error = Some(v.into_owned()),
            "state" => state = Some(v.into_owned()),
            _ => {}
        }
    }
    if code.is_none() && error.is_none() {
        return None;
    }
    if state.as_deref() != Some(expected_state) {
        return Some(Err("Balasan login tidak cocok dengan permintaan (state). Coba lagi.".into()));
    }
    if let Some(e) = error {
        return Some(Err(format!("Login dibatalkan atau ditolak ({e}).")));
    }
    code.map(Ok)
}

fn form(pairs: &[(&str, &str)]) -> String {
    let mut s = url::form_urlencoded::Serializer::new(String::new());
    for (k, v) in pairs {
        s.append_pair(k, v);
    }
    s.finish()
}

#[derive(Deserialize)]
struct TokenResponse {
    access_token: Option<String>,
    refresh_token: Option<String>,
    error: Option<String>,
    error_description: Option<String>,
}

pub(crate) fn http() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(30))
        .build()
        .map_err(|e| format!("Gagal menyiapkan koneksi: {e}"))
}

async fn post_form(client: &reqwest::Client, url: &str, body: String) -> Result<String, String> {
    let response = client
        .post(url)
        .header("content-type", "application/x-www-form-urlencoded")
        .body(body)
        .send()
        .await
        .map_err(|e| format!("Tidak bisa menghubungi Google: {e}"))?;
    response.text().await.map_err(|e| format!("Gagal membaca balasan Google: {e}"))
}

fn google_credentials() -> Result<(String, String), String> {
    let id = secrets::read(GOOGLE_CLIENT_ID)?;
    let secret = secrets::read(GOOGLE_CLIENT_SECRET)?;
    match (id, secret) {
        (Some(i), Some(s)) if !i.trim().is_empty() && !s.trim().is_empty() => Ok((i, s)),
        _ => Err("Client ID dan client secret Google belum disimpan. Isi di Pengaturan, bagian Google (YouTube).".into()),
    }
}

enum RefreshError {
    /// Token dicabut, kedaluwarsa, atau tidak berlaku lagi: perlu login ulang.
    Revoked,
    Other(String),
}

async fn refresh_access_token(
    client: &reqwest::Client,
    client_id: &str,
    client_secret: &str,
    refresh_token: &str,
) -> Result<String, RefreshError> {
    let body = form(&[
        ("client_id", client_id),
        ("client_secret", client_secret),
        ("refresh_token", refresh_token),
        ("grant_type", "refresh_token"),
    ]);
    let text = post_form(client, TOKEN_URL, body).await.map_err(RefreshError::Other)?;
    let parsed: TokenResponse = serde_json::from_str(&text).map_err(|_| RefreshError::Other("Balasan Google tidak dikenali.".into()))?;
    if let Some(token) = parsed.access_token {
        return Ok(token);
    }
    match parsed.error.as_deref() {
        Some("invalid_grant") => Err(RefreshError::Revoked),
        Some(e) => Err(RefreshError::Other(format!("Google menolak: {e}"))),
        None => Err(RefreshError::Other("Balasan Google tidak memuat token.".into())),
    }
}

/// Token akses baru untuk akun ini (dari refresh token di Credential Manager). Dipakai unggah langsung (F18).
pub(crate) async fn access_token(account_id: &str) -> Result<String, String> {
    let token_key = token_name(account_id)?;
    let Some(refresh) = secrets::read(&token_key)? else {
        return Err("Akun YouTube ini belum tersambung. Sambungkan di Pengaturan.".into());
    };
    let (client_id, client_secret) = google_credentials()?;
    match refresh_access_token(&http()?, &client_id, &client_secret, &refresh).await {
        Ok(t) => Ok(t),
        Err(RefreshError::Revoked) => Err("Izin YouTube sudah tidak berlaku. Sambungkan ulang di Pengaturan.".into()),
        Err(RefreshError::Other(e)) => Err(e),
    }
}

#[derive(Deserialize)]
struct ChannelList {
    items: Option<Vec<ChannelItem>>,
}
#[derive(Deserialize)]
struct ChannelItem {
    snippet: ChannelSnippet,
}
#[derive(Deserialize)]
struct ChannelSnippet {
    title: String,
}

fn parse_channel_title(json: &str) -> Option<String> {
    let list: ChannelList = serde_json::from_str(json).ok()?;
    list.items?.into_iter().next().map(|c| c.snippet.title)
}

async fn channel_title(client: &reqwest::Client, access_token: &str) -> Result<String, String> {
    let response = client
        .get(CHANNELS_URL)
        .bearer_auth(access_token)
        .send()
        .await
        .map_err(|e| format!("Tidak bisa menghubungi YouTube: {e}"))?;
    let status = response.status();
    let text = response.text().await.map_err(|e| format!("Gagal membaca balasan YouTube: {e}"))?;
    if !status.is_success() {
        return Err(format!("YouTube menolak permintaan (HTTP {}).", status.as_u16()));
    }
    parse_channel_title(&text).ok_or_else(|| "Akun Google ini tidak punya channel YouTube yang bisa dipakai.".to_string())
}

#[derive(Deserialize)]
pub struct BrowserArg {
    pub(crate) kind: String,
    pub(crate) profile: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct YoutubeStatus {
    /// "belum" | "tersambung" | "login_ulang" | "galat"
    state: String,
    channel: Option<String>,
    pesan: Option<String>,
}

fn status(state: &str, channel: Option<String>, pesan: Option<String>) -> YoutubeStatus {
    YoutubeStatus { state: state.into(), channel, pesan }
}

pub(crate) const DONE_PAGE: &str = "<!doctype html><meta charset=utf-8><title>Waybill</title><body style=\"font-family:sans-serif;padding:2em\"><h3>Selesai.</h3><p>Anda boleh menutup tab ini dan kembali ke Waybill.</p></body>";

pub(crate) async fn respond(socket: &mut tokio::net::TcpStream, code: &str, body: &str) {
    let msg = format!(
        "HTTP/1.1 {code}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    let _ = socket.write_all(msg.as_bytes()).await;
    let _ = socket.shutdown().await;
}

/// Login lewat browser lalu simpan refresh token akun ini. Mengembalikan nama channel yang dipilih.
/// Kalau `browser` diisi, halaman login dibuka di profil browser akun itu (sudah login ke Google yang benar).
#[tauri::command]
pub async fn youtube_connect(app: AppHandle, account_id: String, browser: Option<BrowserArg>) -> Result<YoutubeStatus, String> {
    let hasil = connect(&app, &account_id, browser).await;
    // Log kirim (F23): hanya hasilnya. Nama channel boleh dicatat; token tidak pernah lewat sini.
    let entri = Entry::baru(&account_id, "youtube", "sambung", "ok");
    match &hasil {
        Ok(st) if st.state == "tersambung" => sendlog::catat(&app, entri.pesan(&format!("Tersambung ke {}", st.channel.as_deref().unwrap_or("channel")))),
        Ok(st) => sendlog::catat(&app, Entry { hasil: "gagal".into(), ..entri }.pesan(st.pesan.as_deref().unwrap_or(&st.state))),
        Err(e) => sendlog::catat(&app, Entry { hasil: "gagal".into(), ..entri }.pesan(e)),
    }
    hasil
}

async fn connect(app: &AppHandle, account_id: &str, browser: Option<BrowserArg>) -> Result<YoutubeStatus, String> {
    let account_id = account_id.to_string();
    let token_key = token_name(&account_id)?;
    let (client_id, client_secret) = google_credentials()?;

    let listener = TcpListener::bind("127.0.0.1:0")
        .await
        .map_err(|e| format!("Tidak bisa membuka port lokal untuk login: {e}"))?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    let redirect = format!("http://127.0.0.1:{port}");

    let verifier = random_token(48)?;
    let state = random_token(16)?;
    let auth_url = build_auth_url(&client_id, &redirect, &pkce_challenge(&verifier), &state);

    match browser {
        Some(b) => crate::browser::open_in_browser(b.kind, b.profile, auth_url)?,
        None => app
            .opener()
            .open_url(auth_url, None::<&str>)
            .map_err(|e| format!("Gagal membuka browser: {e}"))?,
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
                    return result;
                }
            }
        }
    };
    let code = tokio::time::timeout(WAIT_FOR_LOGIN, wait)
        .await
        .map_err(|_| "Waktu habis (5 menit) menunggu login di browser.".to_string())??;

    let client = http()?;
    let body = form(&[
        ("client_id", &client_id),
        ("client_secret", &client_secret),
        ("code", &code),
        ("code_verifier", &verifier),
        ("grant_type", "authorization_code"),
        ("redirect_uri", &redirect),
    ]);
    let text = post_form(&client, TOKEN_URL, body).await?;
    let tokens: TokenResponse = serde_json::from_str(&text).map_err(|_| "Balasan Google tidak dikenali.".to_string())?;
    let (Some(access), Some(refresh)) = (tokens.access_token, tokens.refresh_token) else {
        let alasan = tokens.error_description.or(tokens.error).unwrap_or_else(|| "tidak ada token di balasan".into());
        return Err(format!("Google tidak memberi token: {alasan}"));
    };

    // Pastikan akun ini punya channel sebelum menyimpan apa pun.
    let title = channel_title(&client, &access).await?;
    secrets::write(&token_key, &refresh)?;
    Ok(status("tersambung", Some(title), None))
}

/// Memeriksa sambungan: menukar refresh token dengan token akses dan membaca nama channel.
#[tauri::command]
pub async fn youtube_check(account_id: String) -> Result<YoutubeStatus, String> {
    let token_key = token_name(&account_id)?;
    let Some(refresh) = secrets::read(&token_key)? else {
        return Ok(status("belum", None, None));
    };
    let (client_id, client_secret) = match google_credentials() {
        Ok(c) => c,
        Err(e) => return Ok(status("galat", None, Some(e))),
    };
    let client = http()?;
    let access = match refresh_access_token(&client, &client_id, &client_secret, &refresh).await {
        Ok(a) => a,
        Err(RefreshError::Revoked) => return Ok(status("login_ulang", None, Some("Izin sudah tidak berlaku. Sambungkan lagi.".into()))),
        Err(RefreshError::Other(e)) => return Ok(status("galat", None, Some(e))),
    };
    match channel_title(&client, &access).await {
        Ok(title) => Ok(status("tersambung", Some(title), None)),
        Err(e) => Ok(status("galat", None, Some(e))),
    }
}

/// Mencabut izin di Google (sebisanya) lalu menghapus token dari Credential Manager.
#[tauri::command]
pub async fn youtube_disconnect(app: AppHandle, account_id: String) -> Result<(), String> {
    let hasil = disconnect(&account_id).await;
    let entri = Entry::baru(&account_id, "youtube", "putus", "ok");
    match &hasil {
        Ok(()) => sendlog::catat(&app, entri),
        Err(e) => sendlog::catat(&app, Entry { hasil: "gagal".into(), ..entri }.pesan(e)),
    }
    hasil
}

async fn disconnect(account_id: &str) -> Result<(), String> {
    let token_key = token_name(&account_id)?;
    if let Some(refresh) = secrets::read(&token_key)? {
        if let Ok(client) = http() {
            let _ = post_form(&client, REVOKE_URL, form(&[("token", &refresh)])).await;
        }
    }
    secrets::delete(&token_key)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn base64url_vektor_dasar() {
        assert_eq!(base64url(b""), "");
        assert_eq!(base64url(b"f"), "Zg");
        assert_eq!(base64url(b"fo"), "Zm8");
        assert_eq!(base64url(b"foo"), "Zm9v");
        assert_eq!(base64url(&[0xfb, 0xff]), "-_8");
    }

    #[test]
    fn pkce_sesuai_contoh_rfc7636() {
        // RFC 7636, lampiran B.
        assert_eq!(
            pkce_challenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"),
            "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
        );
    }

    #[test]
    fn token_acak_unik_dan_panjangnya_benar() {
        let a = random_token(48).unwrap();
        let b = random_token(48).unwrap();
        assert_ne!(a, b);
        assert_eq!(a.len(), 64);
    }

    #[test]
    fn url_login_memuat_parameter_wajib_tanpa_secret() {
        let url = build_auth_url("cid.apps.example", "http://127.0.0.1:5555", "CHAL", "ST");
        let parsed = Url::parse(&url).unwrap();
        let q: std::collections::HashMap<_, _> = parsed.query_pairs().into_owned().collect();
        assert_eq!(q["client_id"], "cid.apps.example");
        assert_eq!(q["redirect_uri"], "http://127.0.0.1:5555");
        assert_eq!(q["response_type"], "code");
        assert_eq!(q["code_challenge"], "CHAL");
        assert_eq!(q["code_challenge_method"], "S256");
        assert_eq!(q["access_type"], "offline");
        assert_eq!(q["scope"], SCOPES);
        assert!(!q.contains_key("client_secret"));
    }

    #[test]
    fn balasan_login_dibaca() {
        let ok = parse_callback("GET /?state=ST&code=4%2Fabc HTTP/1.1\r\nHost: x\r\n\r\n", "ST");
        assert_eq!(ok, Some(Ok("4/abc".to_string())));
    }

    #[test]
    fn balasan_dengan_state_salah_ditolak() {
        let r = parse_callback("GET /?state=LAIN&code=abc HTTP/1.1\r\n\r\n", "ST");
        assert!(matches!(r, Some(Err(_))));
    }

    #[test]
    fn balasan_ditolak_pengguna_jadi_galat() {
        let r = parse_callback("GET /?state=ST&error=access_denied HTTP/1.1\r\n\r\n", "ST");
        match r {
            Some(Err(e)) => assert!(e.contains("access_denied")),
            other => panic!("tidak sesuai: {other:?}"),
        }
    }

    #[test]
    fn permintaan_lain_diabaikan() {
        assert_eq!(parse_callback("GET /favicon.ico HTTP/1.1\r\n\r\n", "ST"), None);
        assert_eq!(parse_callback("", "ST"), None);
    }

    #[test]
    fn badan_form_di_encode() {
        assert_eq!(form(&[("a", "x y"), ("b", "1&2")]), "a=x+y&b=1%262");
    }

    #[test]
    fn nama_channel_dibaca_dari_balasan() {
        let json = r#"{"items":[{"snippet":{"title":"Teman Pulang","description":"x"}}]}"#;
        assert_eq!(parse_channel_title(json).as_deref(), Some("Teman Pulang"));
        assert_eq!(parse_channel_title(r#"{"items":[]}"#), None);
        assert_eq!(parse_channel_title(r#"{}"#), None);
    }

    #[test]
    fn nama_token_per_akun() {
        assert_eq!(token_name("teman-pulang").unwrap(), "yt-refresh-teman-pulang");
        assert!(token_name("Teman Pulang").is_err());
        assert!(token_name("../x").is_err());
        assert!(token_name("").is_err());
    }
}
