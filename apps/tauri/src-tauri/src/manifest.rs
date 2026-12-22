//! F6: menulis tanggal rilis ke manifest.json di R2.
//!
//! Aturan: baca manifest terbaru dulu, ubah hanya `tanggal_rilis`, tulis kembali.
//! Field lain (termasuk yang tidak dikenal aplikasi) dibiarkan apa adanya.

use serde_json::Value;

use crate::r2::{R2Client, R2Config};
use crate::scan::valid_date;

/// Ubah `tanggal_rilis` pada manifest. `None` mengosongkan tanggal (kembali ke "belum diberi tanggal").
pub fn apply_release_date(manifest_text: &str, tanggal: Option<&str>) -> Result<String, String> {
    let mut value: Value = serde_json::from_str(manifest_text).map_err(|_| "manifest.json rusak, tidak bisa dibaca.".to_string())?;
    let obj = value.as_object_mut().ok_or("manifest.json bukan objek JSON.".to_string())?;
    match tanggal {
        Some(t) => {
            if !valid_date(t) {
                return Err("Format tanggal harus YYYY-MM-DD.".to_string());
            }
            obj.insert("tanggal_rilis".to_string(), Value::String(t.to_string()));
        }
        None => {
            obj.insert("tanggal_rilis".to_string(), Value::Null);
        }
    }
    serde_json::to_string_pretty(&value).map(|s| s + "\n").map_err(|e| e.to_string())
}

pub(crate) fn manifest_key(folder: &str) -> Result<String, String> {
    let f = folder.trim_start_matches('/');
    if f.is_empty() || !f.ends_with('/') || f.contains("..") || f.contains('\\') {
        return Err("Jalur folder video tidak valid.".to_string());
    }
    Ok(format!("{f}manifest.json"))
}

/// Simpan tanggal rilis sebuah video. `folder` contoh: "religi/lupa-bismillah/".
#[tauri::command]
pub async fn set_release_date(config: R2Config, folder: String, tanggal: Option<String>) -> Result<(), String> {
    let key = manifest_key(&folder)?;
    let client = R2Client::new(&config)?;
    let current = client.get_text(&key).await?;
    let updated = apply_release_date(&current, tanggal.as_deref())?;
    client.put_text(&key, updated, "application/json").await
}

const PLATFORMS: [&str; 4] = ["youtube-shorts", "tiktok", "instagram-reels", "facebook"];

fn check_platform(platform: &str) -> Result<(), String> {
    if PLATFORMS.contains(&platform) { Ok(()) } else { Err("Platform tidak dikenal.".to_string()) }
}

fn parse_object(manifest_text: &str) -> Result<Value, String> {
    let value: Value = serde_json::from_str(manifest_text).map_err(|_| "manifest.json rusak, tidak bisa dibaca.".to_string())?;
    if value.is_object() { Ok(value) } else { Err("manifest.json bukan objek JSON.".to_string()) }
}

fn render(value: &Value) -> Result<String, String> {
    serde_json::to_string_pretty(value).map(|s| s + "\n").map_err(|e| e.to_string())
}

/// F9: tandai satu platform sudah dijadwalkan (`Some(waktu)`) atau batalkan tanda itu (`None`).
pub fn apply_status(manifest_text: &str, platform: &str, terjadwal_pada: Option<&str>) -> Result<String, String> {
    check_platform(platform)?;
    let mut value = parse_object(manifest_text)?;
    let obj = value.as_object_mut().expect("sudah dicek objek");
    let status = obj.entry("status").or_insert_with(|| Value::Object(Default::default()));
    if !status.is_object() {
        *status = Value::Object(Default::default());
    }
    let map = status.as_object_mut().expect("sudah dicek objek");
    let entry = match terjadwal_pada {
        Some(t) if !t.trim().is_empty() => {
            // Pertahankan isian lain yang sudah ada (misalnya url), ubah hanya waktunya.
            let mut existing = match map.remove(platform) {
                Some(Value::Object(m)) => m,
                _ => Default::default(),
            };
            existing.insert("terjadwal_pada".to_string(), Value::String(t.to_string()));
            Value::Object(existing)
        }
        Some(_) => return Err("Waktu penjadwalan kosong.".to_string()),
        None => Value::Null,
    };
    map.insert(platform.to_string(), entry);
    render(&value)
}

/// URL video di platform, disimpan di `status.<platform>.url`. Hanya untuk platform yang sudah ditandai
/// terjadwal. `None` menghapus URL.
pub fn apply_platform_url(manifest_text: &str, platform: &str, url: Option<&str>) -> Result<String, String> {
    check_platform(platform)?;
    let mut value = parse_object(manifest_text)?;
    let entry = value
        .get_mut("status")
        .and_then(|s| s.get_mut(platform))
        .and_then(|e| e.as_object_mut())
        .ok_or("Tandai platform ini terjadwal dulu, baru isi URL-nya.".to_string())?;
    match url.map(str::trim).filter(|u| !u.is_empty()) {
        Some(u) => {
            if !(u.starts_with("https://") || u.starts_with("http://")) || u.contains(char::is_whitespace) {
                return Err("URL harus diawali https:// dan tanpa spasi.".to_string());
            }
            entry.insert("url".to_string(), Value::String(u.to_string()));
        }
        None => {
            entry.remove("url");
        }
    }
    render(&value)
}

/// F20: catat unggahan lewat API. Menandai platform terjadwal (seperti F9) dan menambah `via`, `id`, `url`.
/// Isian lain di entri itu dan field lain di manifest dipertahankan.
pub fn apply_api_upload(manifest_text: &str, platform: &str, terjadwal_pada: &str, video_id: &str, url: &str) -> Result<String, String> {
    if video_id.trim().is_empty() {
        return Err("ID video kosong.".to_string());
    }
    let marked = apply_status(manifest_text, platform, Some(terjadwal_pada))?;
    let mut value = parse_object(&marked)?;
    let entry = value
        .get_mut("status")
        .and_then(|s| s.get_mut(platform))
        .and_then(|e| e.as_object_mut())
        .ok_or("Status platform tidak ditemukan setelah ditandai.".to_string())?;
    entry.insert("via".to_string(), Value::String("api".to_string()));
    entry.insert("id".to_string(), Value::String(video_id.to_string()));
    entry.insert("url".to_string(), Value::String(url.to_string()));
    render(&value)
}

/// Fase 5: jadwalkan lewat Worker. Menandai platform terjadwal (seperti F9) dan menambah `via: "worker"` dan
/// `job` (ID tugas di Worker). Worker menambah `id`, `url`, `terbit_pada` sendiri setelah Reel terbit.
pub fn apply_worker_job(manifest_text: &str, platform: &str, terjadwal_pada: &str, job_id: &str) -> Result<String, String> {
    if job_id.trim().is_empty() {
        return Err("ID tugas kosong.".to_string());
    }
    let marked = apply_status(manifest_text, platform, Some(terjadwal_pada))?;
    let mut value = parse_object(&marked)?;
    let entry = value
        .get_mut("status")
        .and_then(|s| s.get_mut(platform))
        .and_then(|e| e.as_object_mut())
        .ok_or("Status platform tidak ditemukan setelah ditandai.".to_string())?;
    entry.insert("via".to_string(), Value::String("worker".to_string()));
    entry.insert("job".to_string(), Value::String(job_id.to_string()));
    render(&value)
}

/// F6: jam rilis khusus video untuk satu platform ("HH:MM"), atau `None` untuk kembali ke jam bawaan akun.
pub fn apply_platform_time(manifest_text: &str, platform: &str, jam: Option<&str>) -> Result<String, String> {
    check_platform(platform)?;
    let mut value = parse_object(manifest_text)?;
    let obj = value.as_object_mut().expect("sudah dicek objek");
    let mut map = match obj.remove("jam_rilis") {
        Some(Value::Object(m)) => m,
        _ => Default::default(),
    };
    match jam {
        Some(j) => {
            let ok = j.len() == 5
                && j.as_bytes()[2] == b':'
                && matches!((j[..2].parse::<u32>(), j[3..].parse::<u32>()), (Ok(h), Ok(m)) if h < 24 && m < 60);
            if !ok {
                return Err("Format jam harus HH:MM.".to_string());
            }
            map.insert(platform.to_string(), Value::String(j.to_string()));
        }
        None => {
            map.remove(platform);
        }
    }
    obj.insert("jam_rilis".to_string(), if map.is_empty() { Value::Null } else { Value::Object(map) });
    render(&value)
}

/// Tandai/batalkan status terjadwal satu platform.
#[tauri::command]
pub async fn set_platform_status(config: R2Config, folder: String, platform: String, terjadwal_pada: Option<String>) -> Result<(), String> {
    let key = manifest_key(&folder)?;
    let client = R2Client::new(&config)?;
    let current = client.get_text(&key).await?;
    let updated = apply_status(&current, &platform, terjadwal_pada.as_deref())?;
    client.put_text(&key, updated, "application/json").await
}

/// Simpan atau hapus URL video di platform.
#[tauri::command]
pub async fn set_platform_url(config: R2Config, folder: String, platform: String, url: Option<String>) -> Result<(), String> {
    let key = manifest_key(&folder)?;
    let client = R2Client::new(&config)?;
    let current = client.get_text(&key).await?;
    let updated = apply_platform_url(&current, &platform, url.as_deref())?;
    client.put_text(&key, updated, "application/json").await
}

/// Ubah jam rilis satu platform untuk satu video.
#[tauri::command]
pub async fn set_platform_time(config: R2Config, folder: String, platform: String, jam: Option<String>) -> Result<(), String> {
    let key = manifest_key(&folder)?;
    let client = R2Client::new(&config)?;
    let current = client.get_text(&key).await?;
    let updated = apply_platform_time(&current, &platform, jam.as_deref())?;
    client.put_text(&key, updated, "application/json").await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn status_ditandai_dan_dibatalkan_tanpa_menyentuh_lainnya() {
        let src = r#"{"id":"x","extra":[1],"status":{"youtube-shorts":null,"tiktok":null}}"#;
        let out = apply_status(src, "tiktok", Some("2026-12-21T10:15:00+07:00")).unwrap();
        let v: Value = serde_json::from_str(&out).unwrap();
        assert_eq!(v["status"]["tiktok"]["terjadwal_pada"], "2026-12-21T10:15:00+07:00");
        assert!(v["status"]["youtube-shorts"].is_null());
        assert_eq!(v["extra"][0], 1);
        let back: Value = serde_json::from_str(&apply_status(&out, "tiktok", None).unwrap()).unwrap();
        assert!(back["status"]["tiktok"].is_null());
    }

    #[test]
    fn status_dibuat_kalau_belum_ada_dan_platform_diperiksa() {
        let v: Value = serde_json::from_str(&apply_status("{}", "facebook", Some("2026-12-21T10:00:00+07:00")).unwrap()).unwrap();
        assert!(v["status"]["facebook"]["terjadwal_pada"].is_string());
        assert!(apply_status("{}", "twitter", Some("x")).is_err());
        assert!(apply_status("{}", "tiktok", Some(" ")).is_err());
    }

    #[test]
    fn jam_per_platform_diatur_dan_dihapus() {
        let v: Value = serde_json::from_str(&apply_platform_time(r#"{"jam_rilis":null,"id":"x"}"#, "tiktok", Some("19:30")).unwrap()).unwrap();
        assert_eq!(v["jam_rilis"]["tiktok"], "19:30");
        assert_eq!(v["id"], "x");
        let two = apply_platform_time(&v.to_string(), "youtube-shorts", Some("08:00")).unwrap();
        let v2: Value = serde_json::from_str(&two).unwrap();
        assert_eq!(v2["jam_rilis"]["tiktok"], "19:30");
        assert_eq!(v2["jam_rilis"]["youtube-shorts"], "08:00");
        let none = apply_platform_time(&v.to_string(), "tiktok", None).unwrap();
        assert!(serde_json::from_str::<Value>(&none).unwrap()["jam_rilis"].is_null());
    }

    #[test]
    fn url_disimpan_dipertahankan_dan_dihapus() {
        let src = r#"{"status":{"tiktok":{"terjadwal_pada":"2026-12-21T10:00:00+07:00"},"facebook":null}}"#;
        let out = apply_platform_url(src, "tiktok", Some(" https://www.tiktok.com/@x/video/1 ")).unwrap();
        let v: Value = serde_json::from_str(&out).unwrap();
        assert_eq!(v["status"]["tiktok"]["url"], "https://www.tiktok.com/@x/video/1");
        assert_eq!(v["status"]["tiktok"]["terjadwal_pada"], "2026-12-21T10:00:00+07:00");
        // Menandai ulang tidak menghapus URL.
        let again: Value = serde_json::from_str(&apply_status(&out, "tiktok", Some("2026-12-22T09:00:00+07:00")).unwrap()).unwrap();
        assert_eq!(again["status"]["tiktok"]["url"], "https://www.tiktok.com/@x/video/1");
        assert_eq!(again["status"]["tiktok"]["terjadwal_pada"], "2026-12-22T09:00:00+07:00");
        let gone: Value = serde_json::from_str(&apply_platform_url(&out, "tiktok", None).unwrap()).unwrap();
        assert!(gone["status"]["tiktok"].get("url").is_none());
    }

    #[test]
    fn url_ditolak_kalau_belum_terjadwal_atau_buruk() {
        let src = r#"{"status":{"tiktok":{"terjadwal_pada":"x"},"facebook":null}}"#;
        assert!(apply_platform_url(src, "facebook", Some("https://a.b")).is_err());
        assert!(apply_platform_url("{}", "tiktok", Some("https://a.b")).is_err());
        assert!(apply_platform_url(src, "tiktok", Some("ftp://a.b")).is_err());
        assert!(apply_platform_url(src, "tiktok", Some("https://a b")).is_err());
    }

    #[test]
    fn unggahan_api_dicatat_dengan_via_id_url_dan_field_lain_aman() {
        let src = r#"{"id":"x","extra":{"a":1},"status":{"youtube-shorts":null,"tiktok":{"terjadwal_pada":"t"}}}"#;
        let out = apply_api_upload(src, "youtube-shorts", "2026-12-21T10:00:00+07:00", "abc123", "https://www.youtube.com/shorts/abc123").unwrap();
        let v: Value = serde_json::from_str(&out).unwrap();
        let yt = &v["status"]["youtube-shorts"];
        assert_eq!(yt["terjadwal_pada"], "2026-12-21T10:00:00+07:00");
        assert_eq!(yt["via"], "api");
        assert_eq!(yt["id"], "abc123");
        assert_eq!(yt["url"], "https://www.youtube.com/shorts/abc123");
        assert_eq!(v["status"]["tiktok"]["terjadwal_pada"], "t");
        assert_eq!(v["extra"]["a"], 1);
        assert!(apply_api_upload(src, "youtube-shorts", "t", " ", "https://x").is_err());
        assert!(apply_api_upload(src, "twitter", "t", "id", "https://x").is_err());
    }

    #[test]
    fn tugas_worker_dicatat_dengan_via_dan_job_tanpa_menghapus_isian_lain() {
        let src = r#"{"id":"x","extra":1,"status":{"instagram-reels":null,"tiktok":{"terjadwal_pada":"t"}}}"#;
        let out = apply_worker_job(src, "instagram-reels", "2026-12-22T10:00:00+07:00", "job-1").unwrap();
        let v: Value = serde_json::from_str(&out).unwrap();
        let ig = &v["status"]["instagram-reels"];
        assert_eq!(ig["terjadwal_pada"], "2026-12-22T10:00:00+07:00");
        assert_eq!(ig["via"], "worker");
        assert_eq!(ig["job"], "job-1");
        assert!(ig.get("id").is_none(), "id baru ada setelah Worker menerbitkan");
        assert_eq!(v["status"]["tiktok"]["terjadwal_pada"], "t");
        assert_eq!(v["extra"], 1);
        assert!(apply_worker_job(src, "instagram-reels", "t", " ").is_err());
        assert!(apply_worker_job(src, "twitter", "t", "j").is_err());
    }

    #[test]
    fn jam_buruk_ditolak() {
        for bad in ["7:00", "24:00", "19:60", "19.00", "ab:cd", ""] {
            assert!(apply_platform_time("{}", "tiktok", Some(bad)).is_err(), "{bad}");
        }
    }

    #[test]
    fn mengisi_tanggal_dan_menjaga_field_lain() {
        let src = r#"{"id":"x","tanggal_rilis":null,"field_baru":{"a":1},"status":{"tiktok":null}}"#;
        let out = apply_release_date(src, Some("2026-12-26")).unwrap();
        let v: Value = serde_json::from_str(&out).unwrap();
        assert_eq!(v["tanggal_rilis"], "2026-12-26");
        assert_eq!(v["field_baru"]["a"], 1);
        assert_eq!(v["id"], "x");
        assert!(v["status"]["tiktok"].is_null());
    }

    #[test]
    fn mengosongkan_tanggal() {
        let out = apply_release_date(r#"{"tanggal_rilis":"2026-12-26"}"#, None).unwrap();
        let v: Value = serde_json::from_str(&out).unwrap();
        assert!(v["tanggal_rilis"].is_null());
    }

    #[test]
    fn menolak_tanggal_buruk_dan_json_rusak() {
        assert!(apply_release_date("{}", Some("26-12-2026")).is_err());
        assert!(apply_release_date("bukan json", Some("2026-12-26")).is_err());
        assert!(apply_release_date("[]", Some("2026-12-26")).is_err());
    }

    #[test]
    fn jalur_manifest_diperiksa() {
        assert_eq!(manifest_key("religi/lupa/").unwrap(), "religi/lupa/manifest.json");
        assert!(manifest_key("religi/lupa").is_err());
        assert!(manifest_key("religi/../x/").is_err());
        assert!(manifest_key("").is_err());
    }
}
