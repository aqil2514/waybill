//! F7: menyiapkan paket unggah. Mengunduh MP4 dan thumbnail dari R2 ke folder lokal,
//! memverifikasi SHA256 MP4 terhadap manifest, dan membaca caption platform.
//!
//! Folder tujuan: `<folder unduhan>/<akun>/<nama-folder-video>/`. Folder unduhan bawaan adalah
//! `<Downloads>/Waybill`; bisa diganti di Pengaturan.
//! Berkas yang sudah ada dan SHA256-nya cocok tidak diunduh ulang.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use tauri::Manager;

use crate::r2::{R2Client, R2Config, sha256_file};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Mp4Input {
    pub file: String,
    pub bytes: u64,
    pub sha256: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreparedPackage {
    pub dir: String,
    pub mp4_path: String,
    pub thumbnail_path: Option<String>,
    /// true kalau MP4 sudah ada di komputer dan cocok, jadi tidak diunduh lagi.
    pub reused: bool,
}

const PLATFORMS: [&str; 4] = ["youtube-shorts", "tiktok", "instagram-reels", "facebook"];

/// Nama berkas/folder yang aman dipakai sebagai satu komponen jalur lokal.
fn safe_component(name: &str) -> Result<&str, String> {
    let bad = name.is_empty()
        || name == "."
        || name.contains("..")
        || name.chars().any(|c| matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|') || c.is_control());
    if bad { Err(format!("Nama berkas tidak aman: {name}")) } else { Ok(name) }
}

/// Nama folder video = segmen terakhir jalur, contoh "religi/lupa-bismillah/" -> "lupa-bismillah".
fn folder_name(folder: &str) -> Result<&str, String> {
    let name = folder.trim_end_matches('/').rsplit('/').next().unwrap_or("");
    safe_component(name)
}

fn local_dir(base: &Path, account_id: &str, folder: &str) -> Result<PathBuf, String> {
    Ok(base.join(safe_component(account_id)?).join(folder_name(folder)?))
}

/// Folder dasar unduhan: pilihan pengguna kalau ada (harus jalur absolut), kalau tidak `<Downloads>/Waybill`.
fn base_dir(app: &tauri::AppHandle, custom: Option<&str>) -> Result<PathBuf, String> {
    match custom.map(str::trim).filter(|c| !c.is_empty()) {
        Some(c) => {
            let p = PathBuf::from(c);
            if p.is_absolute() { Ok(p) } else { Err("Folder unduhan harus berupa jalur lengkap, contoh D:\\Konten\\Waybill.".to_string()) }
        }
        None => app
            .path()
            .download_dir()
            .map(|d| d.join("Waybill"))
            .map_err(|_| "Folder Unduhan Windows tidak ditemukan.".to_string()),
    }
}

fn remote_folder(folder: &str) -> Result<String, String> {
    let f = folder.trim_start_matches('/');
    if f.is_empty() || !f.ends_with('/') || f.contains("..") || f.contains('\\') {
        return Err("Jalur folder video tidak valid.".to_string());
    }
    Ok(f.to_string())
}

#[tauri::command]
pub async fn prepare_package(
    app: tauri::AppHandle,
    config: R2Config,
    download_dir: Option<String>,
    account_id: String,
    folder: String,
    mp4: Mp4Input,
    thumbnail: Option<String>,
) -> Result<PreparedPackage, String> {
    prepare(&app, &config, download_dir.as_deref(), &account_id, &folder, &mp4, thumbnail.as_deref()).await
}

/// Isi `prepare_package`, dipakai juga oleh unggah langsung (F18).
pub async fn prepare(
    app: &tauri::AppHandle,
    config: &R2Config,
    download_dir: Option<&str>,
    account_id: &str,
    folder: &str,
    mp4: &Mp4Input,
    thumbnail: Option<&str>,
) -> Result<PreparedPackage, String> {
    let remote = remote_folder(folder)?;
    let base = base_dir(app, download_dir)?;
    let dir = local_dir(&base, account_id, folder)?;
    std::fs::create_dir_all(&dir).map_err(|e| format!("Tidak bisa membuat folder {}: {e}", dir.display()))?;

    let client = R2Client::new(config)?;

    // MP4: pakai yang sudah ada kalau cocok, kalau tidak unduh dan verifikasi.
    let mp4_name = safe_component(&mp4.file)?;
    let mp4_path = dir.join(mp4_name);
    let expected = mp4.sha256.to_lowercase();
    let mut reused = false;
    if mp4_path.is_file() && sha256_file(&mp4_path).map(|s| s == expected).unwrap_or(false) {
        reused = true;
    } else {
        let sha = client.download_to(&format!("{remote}{mp4_name}"), &mp4_path).await?;
        let size = std::fs::metadata(&mp4_path).map(|m| m.len()).unwrap_or(0);
        if sha != expected || size != mp4.bytes {
            let _ = std::fs::remove_file(&mp4_path);
            return Err("SHA256 atau ukuran MP4 tidak cocok dengan manifest. Berkas dihapus; coba lagi, atau minta unggah ulang.".to_string());
        }
    }

    // Thumbnail: tidak punya checksum di manifest, cukup unduh kalau belum ada.
    let mut thumbnail_path = None;
    if let Some(name) = thumbnail {
        let name = safe_component(name)?;
        let path = dir.join(name);
        if !path.is_file() {
            client.download_to(&format!("{remote}{name}"), &path).await?;
        }
        thumbnail_path = Some(path.to_string_lossy().into_owned());
    }

    Ok(PreparedPackage {
        dir: dir.to_string_lossy().into_owned(),
        mp4_path: mp4_path.to_string_lossy().into_owned(),
        thumbnail_path,
        reused,
    })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalStatus {
    pub dir: String,
    pub bytes: u64,
    /// Salah satu berkas di folder itu (untuk membuka folder di Explorer), kalau ada.
    pub first_file: Option<String>,
}

/// Berkas lokal satu video, atau `None` kalau belum pernah diunduh.
#[tauri::command]
pub fn local_status(app: tauri::AppHandle, download_dir: Option<String>, account_id: String, folder: String) -> Result<Option<LocalStatus>, String> {
    let dir = local_dir(&base_dir(&app, download_dir.as_deref())?, &account_id, &folder)?;
    let Ok(entries) = std::fs::read_dir(&dir) else { return Ok(None) };
    let mut bytes = 0u64;
    let mut first_file = None;
    for e in entries.flatten() {
        let Ok(meta) = e.metadata() else { continue };
        if meta.is_file() {
            bytes += meta.len();
            first_file.get_or_insert_with(|| e.path().to_string_lossy().into_owned());
        }
    }
    if first_file.is_none() {
        return Ok(None);
    }
    Ok(Some(LocalStatus { dir: dir.to_string_lossy().into_owned(), bytes, first_file }))
}

/// Pembersihan manual: hapus berkas unduhan satu video. Hanya berkas biasa di folder video itu
/// yang dihapus (tidak rekursif), lalu foldernya dihapus kalau sudah kosong. R2 tidak disentuh.
#[tauri::command]
pub fn delete_download(app: tauri::AppHandle, download_dir: Option<String>, account_id: String, folder: String) -> Result<u64, String> {
    let dir = local_dir(&base_dir(&app, download_dir.as_deref())?, &account_id, &folder)?;
    let Ok(entries) = std::fs::read_dir(&dir) else { return Ok(0) };
    let mut freed = 0u64;
    for e in entries.flatten() {
        let Ok(meta) = e.metadata() else { continue };
        if meta.is_file() {
            std::fs::remove_file(e.path()).map_err(|err| format!("Tidak bisa menghapus {}: {err}", e.path().display()))?;
            freed += meta.len();
        }
    }
    let _ = std::fs::remove_dir(&dir);
    Ok(freed)
}

/// Isi caption satu platform: `<folder>/caption/<platform>.txt`.
#[tauri::command]
pub async fn read_caption(config: R2Config, folder: String, platform: String) -> Result<String, String> {
    if !PLATFORMS.contains(&platform.as_str()) {
        return Err("Platform tidak dikenal.".to_string());
    }
    let remote = remote_folder(&folder)?;
    R2Client::new(&config)?.get_text(&format!("{remote}caption/{platform}.txt")).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn jalur_lokal_dibangun_dari_komponen_aman() {
        let d = local_dir(Path::new("C:/Users/x/Downloads"), "religi", "religi/lupa-bismillah/").unwrap();
        assert!(d.ends_with("religi/lupa-bismillah") || d.ends_with("religi\\lupa-bismillah"));
        assert!(d.starts_with("C:/Users/x/Downloads"));
    }

    #[test]
    fn nama_berbahaya_ditolak() {
        assert!(safe_component("..").is_err());
        assert!(safe_component("a/b.mp4").is_err());
        assert!(safe_component("a\\b.mp4").is_err());
        assert!(safe_component("C:evil").is_err());
        assert!(safe_component("").is_err());
        assert!(safe_component("lupa-v1.mp4").is_ok());
        assert!(local_dir(Path::new("x"), "../luar", "a/b/").is_err());
    }

    #[test]
    fn sha256_berkas_cocok_dengan_nilai_baku() {
        let path = std::env::temp_dir().join("waybill-sha-test.bin");
        std::fs::write(&path, b"abc").unwrap();
        let sha = sha256_file(&path).unwrap();
        let _ = std::fs::remove_file(&path);
        assert_eq!(sha, "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    }

    #[test]
    fn jalur_remote_diperiksa() {
        assert_eq!(remote_folder("religi/x/").unwrap(), "religi/x/");
        assert!(remote_folder("religi/x").is_err());
        assert!(remote_folder("religi/../x/").is_err());
    }
}
