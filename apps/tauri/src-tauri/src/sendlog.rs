//! F23: log kirim lokal.
//!
//! Tiap kejadian penting (kirim ke YouTube, sambung dan putus akun) ditulis sebagai satu baris JSON ke
//! `kirim.jsonl` di folder log aplikasi (Windows: `%LOCALAPPDATA%\<identifier>\logs`). Log hanya ada di
//! komputer ini; tidak dikirim ke mana pun. Isinya untuk menelusuri unggahan yang gagal.
//!
//! Yang TIDAK pernah dicatat: token, Client Secret, dan alamat sesi unggah (`upload_id`). Pesan galat
//! disaring dulu lewat `bersihkan`. Kegagalan menulis log tidak pernah menggagalkan pengiriman.

use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};
use tauri_plugin_opener::OpenerExt;

const FILE: &str = "kirim.jsonl";
/// Kalau berkas melewati ini, dipangkas ke `KEEP_LINES` baris terakhir.
const MAX_BYTES: u64 = 512 * 1024;
const KEEP_LINES: usize = 1000;
const MAX_MESSAGE_CHARS: usize = 600;

static LOCK: Mutex<()> = Mutex::new(());

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    /// Waktu WIB, bentuk RFC 3339 (`2026-12-22T14:03:09+07:00`).
    pub waktu: String,
    /// ID akun Waybill (misalnya `teman-pulang`).
    pub akun: String,
    /// `youtube-shorts` untuk kirim; `youtube` untuk sambungan akun.
    pub platform: String,
    /// `mulai`, `diterima`, `selesai`, `gagal`, `sambung`, `putus`.
    pub peristiwa: String,
    /// Tahap saat kejadian (mengunduh, mengunggah, manifest, memproses, thumbnail, memeriksa).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tahap: Option<String>,
    /// `ok`, `peringatan`, atau `gagal`.
    pub hasil: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub folder: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub video_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pesan: Option<String>,
}

impl Entry {
    pub fn baru(akun: &str, platform: &str, peristiwa: &str, hasil: &str) -> Self {
        Entry {
            waktu: wib_now(),
            akun: akun.to_string(),
            platform: platform.to_string(),
            peristiwa: peristiwa.to_string(),
            tahap: None,
            hasil: hasil.to_string(),
            folder: None,
            video_id: None,
            pesan: None,
        }
    }
    pub fn tahap(mut self, t: &str) -> Self {
        self.tahap = Some(t.to_string());
        self
    }
    pub fn folder(mut self, f: &str) -> Self {
        self.folder = Some(f.to_string());
        self
    }
    pub fn video_id(mut self, v: &str) -> Self {
        self.video_id = Some(v.to_string());
        self
    }
    pub fn pesan(mut self, p: &str) -> Self {
        let p = bersihkan(p);
        if !p.is_empty() {
            self.pesan = Some(p);
        }
        self
    }
}

// ---------- Penyaringan rahasia ----------

/// Awalan yang menandai token atau kunci Google.
const SECRET_PREFIXES: [&str; 4] = ["ya29.", "1//", "GOCSPX-", "AIza"];
/// Nama parameter yang nilainya tidak boleh dicatat.
const SECRET_KEYS: [&str; 7] = ["token", "secret", "code", "key", "upload_id", "uploadid", "password"];

const HIDDEN: &str = "[disembunyikan]";

fn bersihkan_kata(w: &str) -> String {
    let t = w.trim_matches(|c: char| matches!(c, '"' | '\'' | '(' | ')' | '<' | '>' | ',' | ';' | '[' | ']'));
    if t.is_empty() {
        return w.to_string();
    }
    if SECRET_PREFIXES.iter().any(|p| t.starts_with(p)) {
        return w.replacen(t, HIDDEN, 1);
    }
    // Alamat: buang seluruh query (di situ `upload_id`, `access_token`, dan sejenisnya).
    if t.starts_with("http://") || t.starts_with("https://") {
        if let Some(i) = t.find('?') {
            return w.replacen(&t[i..], "?…", 1);
        }
        return w.to_string();
    }
    // `kunci=nilai`: sembunyikan nilai bila nama kuncinya sensitif.
    if let Some(i) = t.find('=') {
        let key = t[..i].to_lowercase();
        if SECRET_KEYS.iter().any(|k| key.ends_with(k)) {
            return w.replacen(&t[i + 1..], HIDDEN, 1);
        }
    }
    w.to_string()
}

/// Ringkas jadi satu baris, sembunyikan rahasia, dan batasi panjangnya.
pub fn bersihkan(text: &str) -> String {
    let flat = text.split_whitespace().collect::<Vec<_>>();
    let mut out: Vec<String> = Vec::with_capacity(flat.len());
    let mut after_bearer = false;
    for w in flat {
        if after_bearer {
            out.push(HIDDEN.to_string());
            after_bearer = false;
            continue;
        }
        if w.eq_ignore_ascii_case("bearer") {
            after_bearer = true;
        }
        out.push(bersihkan_kata(w));
    }
    let joined = out.join(" ");
    if joined.chars().count() > MAX_MESSAGE_CHARS {
        let cut: String = joined.chars().take(MAX_MESSAGE_CHARS).collect();
        format!("{cut}…")
    } else {
        joined
    }
}

// ---------- Waktu ----------

fn now_epoch() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0)
}

/// Kebalikan `days_from_civil` (algoritma Howard Hinnant).
fn civil_from_days(z: i64) -> (i64, i64, i64) {
    let z = z + 719468;
    let era = (if z >= 0 { z } else { z - 146096 }) / 146097;
    let doe = z - era * 146097;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    (if m <= 2 { y + 1 } else { y }, m, d)
}

/// Epoch (detik UTC) jadi `YYYY-MM-DDTHH:MM:SS+07:00`.
pub fn wib_string(epoch: i64) -> String {
    let local = epoch + 7 * 3600;
    let days = local.div_euclid(86400);
    let secs = local.rem_euclid(86400);
    let (y, m, d) = civil_from_days(days);
    format!("{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}+07:00", secs / 3600, (secs % 3600) / 60, secs % 60)
}

fn wib_now() -> String {
    wib_string(now_epoch())
}

// ---------- Berkas ----------

fn log_dir(app: &AppHandle) -> Result<PathBuf, String> {
    app.path().app_log_dir().map_err(|e| format!("Folder log tidak ditemukan: {e}"))
}

fn log_file(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(log_dir(app)?.join(FILE))
}

/// Pangkas ke `keep` baris terakhir kalau berkas terlalu besar.
fn trim_if_needed(path: &PathBuf, max_bytes: u64, keep: usize) {
    let Ok(meta) = fs::metadata(path) else { return };
    if meta.len() <= max_bytes {
        return;
    }
    let Ok(text) = fs::read_to_string(path) else { return };
    let lines: Vec<&str> = text.lines().collect();
    let start = lines.len().saturating_sub(keep);
    let mut out = lines[start..].join("\n");
    out.push('\n');
    let _ = fs::write(path, out);
}

fn append(path: &PathBuf, entry: &Entry) -> Result<(), String> {
    let line = serde_json::to_string(entry).map_err(|e| e.to_string())?;
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let _guard = LOCK.lock().unwrap_or_else(|p| p.into_inner());
    let mut f = OpenOptions::new().create(true).append(true).open(path).map_err(|e| e.to_string())?;
    writeln!(f, "{line}").map_err(|e| e.to_string())?;
    drop(f);
    trim_if_needed(path, MAX_BYTES, KEEP_LINES);
    Ok(())
}

/// Catat satu kejadian. Gagal menulis tidak mengganggu pemanggil.
pub fn catat(app: &AppHandle, entry: Entry) {
    if let Ok(path) = log_file(app) {
        let _ = append(&path, &entry);
    }
}

fn read_entries(path: &PathBuf) -> Vec<Entry> {
    let Ok(text) = fs::read_to_string(path) else { return Vec::new() };
    text.lines().filter_map(|l| serde_json::from_str::<Entry>(l).ok()).collect()
}

// ---------- Perintah untuk antarmuka ----------

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Ringkasan {
    pub folder: String,
    pub total: usize,
    pub ukuran_byte: u64,
    /// Terbaru lebih dulu.
    pub entri: Vec<Entry>,
}

#[tauri::command]
pub fn sendlog_baca(app: AppHandle, limit: usize) -> Result<Ringkasan, String> {
    let dir = log_dir(&app)?;
    let path = dir.join(FILE);
    let all = read_entries(&path);
    let total = all.len();
    let entri: Vec<Entry> = all.into_iter().rev().take(limit.clamp(1, 200)).collect();
    let ukuran_byte = fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
    Ok(Ringkasan { folder: dir.to_string_lossy().into_owned(), total, ukuran_byte, entri })
}

#[tauri::command]
pub fn sendlog_buka_folder(app: AppHandle) -> Result<(), String> {
    let dir = log_dir(&app)?;
    fs::create_dir_all(&dir).map_err(|e| format!("Tidak bisa membuat folder log: {e}"))?;
    app.opener().open_path(dir.to_string_lossy().into_owned(), None::<&str>).map_err(|e| format!("Gagal membuka folder log: {e}"))
}

#[tauri::command]
pub fn sendlog_hapus(app: AppHandle) -> Result<(), String> {
    let path = log_file(&app)?;
    let _guard = LOCK.lock().unwrap_or_else(|p| p.into_inner());
    match fs::remove_file(&path) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(format!("Tidak bisa menghapus log: {e}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn waktu_wib_bentuk_rfc3339() {
        assert_eq!(wib_string(0), "1970-01-01T07:00:00+07:00");
        // 2026-12-22T01:55:02Z = 08:55:02 WIB
        assert_eq!(wib_string(1_797_904_502), "2026-12-22T08:55:02+07:00");
        // tahun kabisat, 29 Februari 2028 17:30:00Z = 1 Maret 00:30 WIB
        assert_eq!(wib_string(1_835_458_200), "2028-03-01T00:30:00+07:00");
    }

    #[test]
    fn civil_dan_days_saling_balik() {
        for z in [-1000, 0, 365, 11_000, 20_000, 25_000] {
            let (y, m, d) = civil_from_days(z);
            // days_from_civil versi sendiri untuk uji
            let yy = if m <= 2 { y - 1 } else { y };
            let era = (if yy >= 0 { yy } else { yy - 399 }) / 400;
            let yoe = yy - era * 400;
            let mp = if m > 2 { m - 3 } else { m + 9 };
            let doy = (153 * mp + 2) / 5 + d - 1;
            let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
            assert_eq!(era * 146097 + doe - 719468, z);
        }
    }

    #[test]
    fn alamat_sesi_unggah_dibuang_querynya() {
        let s = bersihkan("Gagal: https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&upload_id=AAAA-secret123 ditolak");
        assert!(!s.contains("secret123"), "{s}");
        assert!(!s.contains("upload_id"), "{s}");
        assert!(s.contains("https://www.googleapis.com/upload/youtube/v3/videos?…"), "{s}");
        assert!(s.starts_with("Gagal:") && s.ends_with("ditolak"));
    }

    #[test]
    fn token_dan_bearer_disembunyikan() {
        let s = bersihkan("Authorization: Bearer ya29.a0AbCdEf kode 1//0gXyZ dan GOCSPX-abc123 serta AIzaSyKunci");
        for rahasia in ["ya29", "0gXyZ", "GOCSPX-abc123", "AIzaSyKunci", "a0AbCdEf"] {
            assert!(!s.contains(rahasia), "bocor {rahasia}: {s}");
        }
        assert!(s.contains(HIDDEN));
    }

    #[test]
    fn pasangan_kunci_sensitif_disembunyikan() {
        let s = bersihkan("access_token=abc123 client_secret=def456 code=xyz789 refresh_token=ghi000 halaman=3");
        for rahasia in ["abc123", "def456", "xyz789", "ghi000"] {
            assert!(!s.contains(rahasia), "bocor {rahasia}: {s}");
        }
        assert!(s.contains("halaman=3"), "bukan rahasia, harus tetap: {s}");
    }

    #[test]
    fn pesan_biasa_tidak_berubah_dan_baris_dipadatkan() {
        assert_eq!(bersihkan("Kuota harian habis.\n  Coba lagi besok."), "Kuota harian habis. Coba lagi besok.");
        assert_eq!(bersihkan("  "), "");
    }

    #[test]
    fn pesan_panjang_dipotong() {
        let s = bersihkan(&"kata ".repeat(500));
        assert!(s.chars().count() <= MAX_MESSAGE_CHARS + 1);
        assert!(s.ends_with('…'));
    }

    #[test]
    fn entri_ditulis_dibaca_dan_dipangkas() {
        let dir = std::env::temp_dir().join(format!("waybill-sendlog-{}", now_epoch()));
        let path = dir.join(FILE);
        for i in 0..30 {
            let e = Entry::baru("teman-pulang", "youtube-shorts", "selesai", "ok").folder(&format!("folder-{i}")).video_id("abc");
            append(&path, &e).unwrap();
        }
        assert_eq!(read_entries(&path).len(), 30);
        trim_if_needed(&path, 10, 5);
        let sisa = read_entries(&path);
        assert_eq!(sisa.len(), 5);
        assert_eq!(sisa.last().unwrap().folder.as_deref(), Some("folder-29"), "yang terbaru dipertahankan");
        // baris rusak dilewati, bukan menggagalkan pembacaan
        let mut f = OpenOptions::new().append(true).open(&path).unwrap();
        writeln!(f, "bukan json").unwrap();
        drop(f);
        assert_eq!(read_entries(&path).len(), 5);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn entri_tidak_memuat_field_kosong() {
        let e = Entry::baru("a", "youtube", "putus", "ok");
        let j = serde_json::to_string(&e).unwrap();
        assert!(!j.contains("tahap") && !j.contains("pesan") && !j.contains("videoId"), "{j}");
    }
}
