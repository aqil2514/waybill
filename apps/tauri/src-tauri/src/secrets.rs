//! Penyimpanan rahasia di Windows Credential Manager (F21).
//! Rahasia ditulis dan dibaca di sisi Rust. Frontend hanya boleh menanyakan "ada atau tidak"
//! dan, atas permintaan pengguna (tombol Tampilkan untuk cadangan), meminta nilainya satu kali.
//! Nilai tidak pernah ditulis ke log atau ke pesan galat.

use keyring::Entry;

const SERVICE: &str = "Waybill";

/// Nama rahasia untuk kunci rahasia R2.
pub const R2_SECRET_ACCESS_KEY: &str = "r2-secret-access-key";

/// Nama yang boleh dipakai: huruf kecil, angka, dan tanda hubung, supaya tidak bisa dipakai
/// untuk menulis ke entri lain di Credential Manager.
fn valid_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 80
        && name
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
        && !name.starts_with('-')
}

fn entry(name: &str) -> Result<Entry, String> {
    if !valid_name(name) {
        return Err("Nama rahasia tidak valid.".into());
    }
    Entry::new(SERVICE, name).map_err(|e| format!("Gagal membuka Credential Manager: {e}"))
}

/// Membaca rahasia. `Ok(None)` kalau belum pernah disimpan.
pub fn read(name: &str) -> Result<Option<String>, String> {
    match entry(name)?.get_password() {
        Ok(v) => Ok(Some(v)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(e) => Err(format!("Gagal membaca dari Credential Manager: {e}")),
    }
}

/// Kunci rahasia R2 untuk dipakai menandatangani permintaan.
pub fn r2_secret_access_key() -> Result<String, String> {
    read(R2_SECRET_ACCESS_KEY)?.ok_or_else(|| {
        "Kunci rahasia R2 belum tersimpan di komputer ini. Isi di Pengaturan lalu simpan.".to_string()
    })
}

#[tauri::command]
pub fn secret_set(name: String, value: String) -> Result<(), String> {
    let value = value.trim();
    if value.is_empty() {
        return Err("Nilai rahasia kosong.".into());
    }
    entry(&name)?
        .set_password(value)
        .map_err(|e| format!("Gagal menyimpan ke Credential Manager: {e}"))
}

#[tauri::command]
pub fn secret_has(name: String) -> Result<bool, String> {
    Ok(read(&name)?.is_some())
}

/// Hanya dipanggil dari tombol Tampilkan di Pengaturan (untuk cadangan).
#[tauri::command]
pub fn secret_get(name: String) -> Result<Option<String>, String> {
    read(&name)
}

#[tauri::command]
pub fn secret_delete(name: String) -> Result<(), String> {
    match entry(&name)?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(format!("Gagal menghapus dari Credential Manager: {e}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nama_valid() {
        assert!(valid_name("r2-secret-access-key"));
        assert!(valid_name("google-client-secret"));
        assert!(valid_name("yt-religi"));
    }

    #[test]
    fn nama_tidak_valid() {
        assert!(!valid_name(""));
        assert!(!valid_name("-awal"));
        assert!(!valid_name("Huruf-Besar"));
        assert!(!valid_name("a b"));
        assert!(!valid_name("a/b"));
        assert!(!valid_name("a\\b"));
        assert!(!valid_name(&"a".repeat(81)));
    }

    #[test]
    fn nama_tidak_valid_ditolak_sebelum_menyentuh_penyimpanan() {
        assert!(secret_set("A B".into(), "x".into()).is_err());
        assert!(secret_has("../x".into()).is_err());
    }

    /// Menyentuh Credential Manager sungguhan; dijalankan manual dengan `cargo test -- --ignored`.
    #[test]
    #[ignore]
    fn tulis_baca_hapus_di_credential_manager() {
        let name = "uji-waybill-sementara";
        secret_set(name.into(), "nilai-uji".into()).unwrap();
        assert!(secret_has(name.into()).unwrap());
        assert_eq!(secret_get(name.into()).unwrap().as_deref(), Some("nilai-uji"));
        secret_delete(name.into()).unwrap();
        assert!(!secret_has(name.into()).unwrap());
        // menghapus yang sudah tidak ada tidak galat
        secret_delete(name.into()).unwrap();
    }
}
