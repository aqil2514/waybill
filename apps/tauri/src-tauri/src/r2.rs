//! Akses Cloudflare R2 lewat API S3. Dipanggil dari frontend sebagai perintah Tauri.
//! Kunci hanya dipakai untuk menandatangani permintaan; tidak pernah ditulis ke log.

use std::io::Write;
use std::path::Path;
use std::time::{Duration, Instant};

use reqwest::StatusCode;
use sha2::{Digest, Sha256};
use rusty_s3::{Bucket, Credentials, S3Action, UrlStyle, actions::ListObjectsV2};
use serde::{Deserialize, Serialize};
use url::Url;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct R2Config {
    pub endpoint: String,
    pub bucket: String,
    pub access_key_id: String,
    /// Kosong = ambil dari Credential Manager (F21). Frontend tidak lagi menyimpan kunci ini.
    #[serde(default)]
    pub secret_access_key: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct R2TestResult {
    /// Folder tingkat atas di bucket (tanpa garis miring di belakang).
    pub folders: Vec<String>,
    /// Jumlah objek yang langsung ada di akar bucket (bukan di dalam folder).
    pub root_objects: usize,
    pub latency_ms: u64,
}

/// Satu objek di bucket (kunci lengkap dan ukuran dalam byte).
#[derive(Clone, Debug)]
pub struct ObjectMeta {
    pub key: String,
    pub size: u64,
}

/// Kunci rahasia: dari frontend bila dikirim (masa migrasi), selain itu dari Credential Manager.
fn resolve_secret(config: &R2Config) -> Result<String, String> {
    if config.secret_access_key.trim().is_empty() {
        crate::secrets::r2_secret_access_key()
    } else {
        Ok(config.secret_access_key.trim().to_string())
    }
}

fn build_bucket(config: &R2Config) -> Result<Bucket, String> {
    let mut endpoint =
        Url::parse(config.endpoint.trim()).map_err(|_| "Endpoint tidak valid. Contoh: https://<id-akun>.r2.cloudflarestorage.com".to_string())?;
    if endpoint.scheme() != "https" && endpoint.scheme() != "http" {
        return Err("Endpoint harus diawali https://".to_string());
    }
    // Kalau yang ditempel adalah URL lengkap dengan nama bucket, buang bagian path-nya.
    endpoint.set_path("");
    endpoint.set_query(None);

    Bucket::new(endpoint, UrlStyle::Path, config.bucket.trim().to_string(), "auto")
        .map_err(|_| "Nama bucket atau endpoint tidak valid.".to_string())
}

pub fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// SHA256 sebuah berkas lokal (hex huruf kecil).
pub fn sha256_file(path: &Path) -> Result<String, String> {
    use std::io::Read;
    let mut file = std::fs::File::open(path).map_err(|e| format!("Tidak bisa membuka berkas: {e}"))?;
    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; 1 << 20];
    loop {
        let n = file.read(&mut buf).map_err(|e| format!("Gagal membaca berkas: {e}"))?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(hex(&hasher.finalize()))
}

fn http_error(status: StatusCode) -> String {
    match status {
        StatusCode::FORBIDDEN | StatusCode::UNAUTHORIZED => {
            "Ditolak (403): access key atau secret salah, atau token tidak punya izin ke bucket ini.".to_string()
        }
        StatusCode::NOT_FOUND => "Bucket atau objek tidak ditemukan (404): cek nama bucket, endpoint, dan jalur.".to_string(),
        other => format!("R2 menjawab dengan status {other}."),
    }
}

/// Klien R2 yang dipakai bersama oleh tes koneksi dan pemindaian.
pub struct R2Client {
    bucket: Bucket,
    credentials: Credentials,
    http: reqwest::Client,
}

impl R2Client {
    pub fn new(config: &R2Config) -> Result<Self, String> {
        let bucket = build_bucket(config)?;
        let credentials = Credentials::new(config.access_key_id.trim(), resolve_secret(config)?.as_str());
        let http = reqwest::Client::builder()
            .timeout(Duration::from_secs(30))
            .build()
            .map_err(|e| format!("Gagal menyiapkan koneksi: {e}"))?;
        Ok(Self { bucket, credentials, http })
    }

    /// Semua objek di bawah `prefix` (rekursif, semua halaman). Hanya membaca.
    pub async fn list(&self, prefix: &str) -> Result<Vec<ObjectMeta>, String> {
        let mut out = Vec::new();
        let mut token: Option<String> = None;
        loop {
            let mut action = self.bucket.list_objects_v2(Some(&self.credentials));
            action.with_prefix(prefix);
            action.with_max_keys(1000);
            if let Some(t) = &token {
                action.with_continuation_token(t.as_str());
            }
            let url = action.sign(Duration::from_secs(60));

            let response = self
                .http
                .get(url)
                .send()
                .await
                .map_err(|e| format!("Tidak bisa terhubung ke endpoint: {e}"))?;
            if !response.status().is_success() {
                return Err(http_error(response.status()));
            }
            let body = response.text().await.map_err(|e| format!("Gagal membaca jawaban R2: {e}"))?;
            let parsed = ListObjectsV2::parse_response(&body).map_err(|_| "Jawaban R2 tidak bisa dibaca.".to_string())?;

            out.extend(parsed.contents.into_iter().map(|c| ObjectMeta { key: c.key, size: c.size.unwrap_or(0) }));
            match parsed.next_continuation_token {
                Some(next) => token = Some(next),
                None => break,
            }
        }
        Ok(out)
    }

    /// Isi satu objek sebagai teks UTF-8. Hanya membaca.
    pub async fn get_text(&self, key: &str) -> Result<String, String> {
        let action = self.bucket.get_object(Some(&self.credentials), key);
        let url = action.sign(Duration::from_secs(60));
        let response = self
            .http
            .get(url)
            .send()
            .await
            .map_err(|e| format!("Tidak bisa terhubung ke endpoint: {e}"))?;
        if !response.status().is_success() {
            return Err(http_error(response.status()));
        }
        response.text().await.map_err(|e| format!("Gagal membaca objek: {e}"))
    }

    /// Mengunduh satu objek ke `dest` (lewat berkas .part lalu diganti nama) dan mengembalikan SHA256-nya.
    /// Dialirkan per potongan, jadi video besar tidak dimuat utuh ke memori.
    pub async fn download_to(&self, key: &str, dest: &Path) -> Result<String, String> {
        let action = self.bucket.get_object(Some(&self.credentials), key);
        let url = action.sign(Duration::from_secs(60));
        let mut response = self
            .http
            .get(url)
            .timeout(Duration::from_secs(1800))
            .send()
            .await
            .map_err(|e| format!("Tidak bisa terhubung ke endpoint: {e}"))?;
        if !response.status().is_success() {
            return Err(http_error(response.status()));
        }

        let part = dest.with_extension("part");
        let result: Result<String, String> = async {
            let mut file = std::fs::File::create(&part).map_err(|e| format!("Tidak bisa membuat berkas: {e}"))?;
            let mut hasher = Sha256::new();
            while let Some(chunk) = response.chunk().await.map_err(|e| format!("Unduhan terputus: {e}"))? {
                hasher.update(&chunk);
                file.write_all(&chunk).map_err(|e| format!("Gagal menulis berkas: {e}"))?;
            }
            file.flush().map_err(|e| format!("Gagal menulis berkas: {e}"))?;
            Ok(hex(&hasher.finalize()))
        }
        .await;

        match result {
            Ok(sha) => {
                std::fs::rename(&part, dest).map_err(|e| format!("Gagal menyimpan berkas: {e}"))?;
                Ok(sha)
            }
            Err(e) => {
                let _ = std::fs::remove_file(&part);
                Err(e)
            }
        }
    }

    /// Menimpa satu objek dengan teks UTF-8 (dipakai untuk menulis manifest.json).
    pub async fn put_text(&self, key: &str, body: String, content_type: &str) -> Result<(), String> {
        let action = self.bucket.put_object(Some(&self.credentials), key);
        let url = action.sign(Duration::from_secs(60));
        let response = self
            .http
            .put(url)
            .header("content-type", content_type)
            .body(body)
            .send()
            .await
            .map_err(|e| format!("Tidak bisa terhubung ke endpoint: {e}"))?;
        if !response.status().is_success() {
            let status = response.status();
            return Err(match status {
                StatusCode::FORBIDDEN | StatusCode::UNAUTHORIZED => {
                    "Ditolak (403): token R2 hanya boleh membaca. Beri izin tulis (Object Read & Write) untuk menyimpan tanggal.".to_string()
                }
                other => http_error(other),
            });
        }
        Ok(())
    }
}

/// Membaca isi akar bucket (hanya daftar, tidak mengubah apa pun).
#[tauri::command]
pub async fn test_r2_connection(config: R2Config) -> Result<R2TestResult, String> {
    let bucket = build_bucket(&config)?;
    let credentials = Credentials::new(config.access_key_id.trim(), resolve_secret(&config)?.as_str());

    let mut action = bucket.list_objects_v2(Some(&credentials));
    action.with_delimiter("/");
    action.with_max_keys(1000);
    let url = action.sign(Duration::from_secs(60));

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(15))
        .build()
        .map_err(|e| format!("Gagal menyiapkan koneksi: {e}"))?;

    let started = Instant::now();
    let response = client
        .get(url)
        .send()
        .await
        .map_err(|e| format!("Tidak bisa terhubung ke endpoint: {e}"))?;
    let latency_ms = started.elapsed().as_millis() as u64;

    let status = response.status();
    if !status.is_success() {
        return Err(http_error(status));
    }

    let body = response
        .text()
        .await
        .map_err(|e| format!("Gagal membaca jawaban R2: {e}"))?;
    let parsed = ListObjectsV2::parse_response(&body).map_err(|_| "Jawaban R2 tidak bisa dibaca.".to_string())?;

    let folders = parsed
        .common_prefixes
        .iter()
        .map(|p| p.prefix.trim_end_matches('/').to_string())
        .collect();

    Ok(R2TestResult {
        folders,
        root_objects: parsed.contents.len(),
        latency_ms,
    })
}
