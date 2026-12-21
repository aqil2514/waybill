//! F3 dan F4: memindai folder tiap akun di R2, membaca manifest.json tiap video,
//! lalu memeriksa kelengkapan file untuk platform aktif akun itu.
//!
//! Aturan (lihat docs/PRD.md):
//! - Satu video = satu folder `<akun>/<nama-folder>/` yang punya `manifest.json`.
//! - Folder tanpa manifest dianggap belum lengkap (masih diunggah) dan dilaporkan, bukan dimasukkan.
//! - Hanya platform aktif akun yang diperiksa; caption platform lain diabaikan.

use std::collections::{BTreeMap, HashMap};

use futures_util::stream::{self, StreamExt};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::r2::{ObjectMeta, R2Client, R2Config};

const MANIFEST: &str = "manifest.json";

// ---------- Masukan dari frontend ----------

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountInput {
    pub id: String,
    #[allow(dead_code)] // dikirim frontend untuk pesan; belum dipakai di sisi Rust
    pub name: String,
    /// Folder akun di bucket, misalnya "religi/".
    pub prefix: String,
    /// Platform aktif memakai nama file caption: youtube-shorts, tiktok, instagram-reels, facebook.
    pub platforms: Vec<String>,
}

// ---------- manifest.json ----------

#[derive(Deserialize)]
struct Manifest {
    akun: Option<String>,
    id: Option<String>,
    slug: Option<String>,
    judul: Option<String>,
    tanggal_rilis: Option<String>,
    jam_rilis: Option<Value>,
    versi: Option<u32>,
    mp4: Option<Mp4>,
    thumbnail: Option<String>,
    #[serde(default)]
    caption: BTreeMap<String, String>,
    #[serde(default)]
    status: BTreeMap<String, Value>,
}

#[derive(Deserialize, Serialize, Clone, Debug, PartialEq)]
pub struct Mp4 {
    pub file: String,
    pub bytes: u64,
    pub sha256: String,
}

// ---------- Hasil ----------

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PlatformState {
    pub platform: String,
    /// "siap", "kurang", atau "terjadwal"
    pub state: String,
    /// Jam rilis khusus video ini untuk platform ini (HH:MM), kalau sudah diatur.
    pub jam: Option<String>,
    pub terjadwal_pada: Option<String>,
    /// URL video di platform (diisi manual setelah tayang), kalau ada.
    pub url: Option<String>,
    /// "api" kalau diunggah langsung oleh Waybill (F18), kalau tidak kosong.
    pub via: Option<String>,
    /// ID video di platform untuk unggahan lewat API.
    pub video_id: Option<String>,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct VideoItem {
    pub account_id: String,
    /// Nama folder video (stabil), contoh "2026-12-26-demam-sendirian" atau "lupa-bismillah".
    pub id: String,
    /// Jalur folder di bucket dengan garis miring di belakang.
    pub folder: String,
    pub judul: String,
    pub slug: String,
    /// "YYYY-MM-DD", atau null kalau belum diberi tanggal.
    pub tanggal_rilis: Option<String>,
    pub versi: u32,
    pub mp4: Option<Mp4>,
    pub thumbnail: Option<String>,
    pub platforms: Vec<PlatformState>,
    /// Yang kurang, misalnya "mp4", "thumbnail", "caption:tiktok" (F4).
    pub kurang: Vec<String>,
    pub peringatan: Vec<String>,
    /// true kalau mp4, thumbnail, dan caption semua platform aktif ada.
    pub lengkap: bool,
    /// Total ukuran semua berkas di folder video ini di R2 (byte), untuk pemakaian penyimpanan.
    pub bytes: u64,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Masalah {
    pub account_id: String,
    pub folder: String,
    pub pesan: String,
}

#[derive(Serialize, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct ScanResult {
    pub videos: Vec<VideoItem>,
    pub masalah: Vec<Masalah>,
}

// ---------- Logika murni (bisa dites tanpa jaringan) ----------

fn normalize_prefix(prefix: &str) -> String {
    let p = prefix.trim().trim_start_matches('/');
    if p.is_empty() || p.ends_with('/') { p.to_string() } else { format!("{p}/") }
}

/// Kelompokkan objek per folder video: folder -> (nama relatif -> ukuran).
fn group_by_folder(prefix: &str, objects: &[ObjectMeta]) -> BTreeMap<String, BTreeMap<String, u64>> {
    let mut groups: BTreeMap<String, BTreeMap<String, u64>> = BTreeMap::new();
    for obj in objects {
        let Some(rest) = obj.key.strip_prefix(prefix) else { continue };
        // Objek yang langsung di folder akun (tanpa folder video) dilewati.
        let Some((folder, relative)) = rest.split_once('/') else { continue };
        if folder.is_empty() || relative.is_empty() {
            continue;
        }
        groups.entry(folder.to_string()).or_default().insert(relative.to_string(), obj.size);
    }
    groups
}

/// Folder yang punya manifest.json (perlu dibaca isinya).
fn folders_with_manifest(prefix: &str, objects: &[ObjectMeta]) -> Vec<String> {
    group_by_folder(prefix, objects)
        .into_iter()
        .filter(|(_, files)| files.contains_key(MANIFEST))
        .map(|(folder, _)| folder)
        .collect()
}

pub(crate) fn valid_date(s: &str) -> bool {
    let b = s.as_bytes();
    if b.len() != 10 || b[4] != b'-' || b[7] != b'-' {
        return false;
    }
    let num = |r: std::ops::Range<usize>| s.get(r).and_then(|x| x.parse::<u32>().ok());
    matches!((num(0..4), num(5..7), num(8..10)), (Some(_), Some(m @ 1..=12), Some(d @ 1..=31)) if m > 0 && d > 0)
}

/// Tanggal di depan nama folder ("2026-12-26-nama"), kalau ada.
fn date_in_folder_name(folder: &str) -> Option<&str> {
    let head = folder.get(..10)?;
    (valid_date(head) && folder[10..].starts_with('-')).then_some(head)
}

fn build_item(account: &AccountInput, folder: &str, folder_key: &str, files: &BTreeMap<String, u64>, manifest: &Manifest) -> VideoItem {
    let mut kurang: Vec<String> = Vec::new();
    let mut peringatan: Vec<String> = Vec::new();

    // MP4: harus disebut manifest, ada di bucket, dan ukurannya sama.
    match &manifest.mp4 {
        None => kurang.push("mp4".into()),
        Some(mp4) => match files.get(&mp4.file) {
            None => kurang.push("mp4".into()),
            Some(size) if *size != mp4.bytes => {
                kurang.push("mp4".into());
                peringatan.push(format!("Ukuran MP4 di bucket ({size} byte) beda dari manifest ({} byte).", mp4.bytes));
            }
            Some(_) => {}
        },
    }

    // Thumbnail.
    match manifest.thumbnail.as_deref() {
        Some(t) if files.contains_key(t) => {}
        _ => kurang.push("thumbnail".into()),
    }

    // Caption hanya untuk platform aktif akun ini.
    let caption_missing = |platform: &str| match manifest.caption.get(platform) {
        Some(path) => !files.contains_key(path),
        None => true,
    };
    for platform in &account.platforms {
        if caption_missing(platform) {
            kurang.push(format!("caption:{platform}"));
        }
    }

    // Peringatan konsistensi.
    if let Some(from_name) = date_in_folder_name(folder) {
        match manifest.tanggal_rilis.as_deref() {
            Some(t) if t == from_name => {}
            other => peringatan.push(format!(
                "Tanggal di nama folder ({from_name}) beda dari manifest ({}).",
                other.unwrap_or("kosong")
            )),
        }
    }
    if let Some(t) = manifest.tanggal_rilis.as_deref() {
        if !valid_date(t) {
            peringatan.push(format!("Format tanggal_rilis salah: \"{t}\" (harus YYYY-MM-DD)."));
        }
    }
    if let Some(id) = manifest.id.as_deref() {
        if id != folder {
            peringatan.push(format!("id di manifest (\"{id}\") beda dari nama folder."));
        }
    }
    if let Some(akun) = manifest.akun.as_deref() {
        if akun != account.id {
            peringatan.push(format!("akun di manifest (\"{akun}\") beda dari akun ini ({}).", account.id));
        }
    }

    let video_level_missing = kurang.iter().any(|k| k == "mp4" || k == "thumbnail");
    let platforms = account
        .platforms
        .iter()
        .map(|platform| {
            let done = manifest.status.get(platform).filter(|v| !v.is_null());
            let state = if done.is_some() {
                "terjadwal"
            } else if video_level_missing || caption_missing(platform) {
                "kurang"
            } else {
                "siap"
            };
            PlatformState {
                platform: platform.clone(),
                state: state.into(),
                jam: manifest
                    .jam_rilis
                    .as_ref()
                    .and_then(|j| j.get(platform))
                    .and_then(|v| v.as_str())
                    .map(str::to_string),
                terjadwal_pada: done.and_then(|v| v.get("terjadwal_pada")).and_then(|v| v.as_str()).map(str::to_string),
                url: done.and_then(|v| v.get("url")).and_then(|v| v.as_str()).filter(|u| !u.is_empty()).map(str::to_string),
                via: done.and_then(|v| v.get("via")).and_then(|v| v.as_str()).filter(|u| !u.is_empty()).map(str::to_string),
                video_id: done.and_then(|v| v.get("id")).and_then(|v| v.as_str()).filter(|u| !u.is_empty()).map(str::to_string),
            }
        })
        .collect();

    let slug = manifest.slug.clone().unwrap_or_else(|| folder.to_string());
    VideoItem {
        account_id: account.id.clone(),
        id: folder.to_string(),
        folder: folder_key.to_string(),
        judul: manifest.judul.clone().filter(|j| !j.trim().is_empty()).unwrap_or_else(|| slug.clone()),
        slug,
        tanggal_rilis: manifest.tanggal_rilis.clone(),
        versi: manifest.versi.unwrap_or(1),
        mp4: manifest.mp4.clone(),
        thumbnail: manifest.thumbnail.clone(),
        platforms,
        lengkap: kurang.is_empty(),
        bytes: files.values().sum(),
        kurang,
        peringatan,
    }
}

/// Menyusun hasil satu akun dari daftar objek dan isi manifest yang sudah diambil.
/// `manifests` berisi isi manifest.json per nama folder (atau pesan kesalahan bacanya).
pub fn build_account(
    account: &AccountInput,
    objects: &[ObjectMeta],
    manifests: &HashMap<String, Result<String, String>>,
    out: &mut ScanResult,
) {
    let prefix = normalize_prefix(&account.prefix);
    for (folder, files) in group_by_folder(&prefix, objects) {
        let folder_key = format!("{prefix}{folder}/");
        if !files.contains_key(MANIFEST) {
            out.masalah.push(Masalah {
                account_id: account.id.clone(),
                folder,
                pesan: "Belum lengkap: manifest.json belum ada (mungkin masih diunggah).".into(),
            });
            continue;
        }
        match manifests.get(&folder) {
            Some(Ok(text)) => match serde_json::from_str::<Manifest>(text) {
                Ok(manifest) => out.videos.push(build_item(account, &folder, &folder_key, &files, &manifest)),
                Err(e) => out.masalah.push(Masalah {
                    account_id: account.id.clone(),
                    folder,
                    pesan: format!("manifest.json tidak bisa dibaca: {e}"),
                }),
            },
            Some(Err(e)) => out.masalah.push(Masalah {
                account_id: account.id.clone(),
                folder,
                pesan: format!("Gagal mengambil manifest.json: {e}"),
            }),
            None => out.masalah.push(Masalah {
                account_id: account.id.clone(),
                folder,
                pesan: "manifest.json belum diambil.".into(),
            }),
        }
    }
}

/// Urut menurut tanggal rilis (yang belum bertanggal di akhir), lalu akun, lalu nama folder.
pub fn sort_result(result: &mut ScanResult) {
    result.videos.sort_by(|a, b| {
        (a.tanggal_rilis.is_none(), &a.tanggal_rilis, &a.account_id, &a.id).cmp(&(
            b.tanggal_rilis.is_none(),
            &b.tanggal_rilis,
            &b.account_id,
            &b.id,
        ))
    });
}

// ---------- Perintah Tauri ----------

/// Memindai semua akun: daftar objek, baca manifest, periksa kelengkapan. Hanya membaca.
#[tauri::command]
pub async fn scan_videos(config: R2Config, accounts: Vec<AccountInput>) -> Result<ScanResult, String> {
    let client = R2Client::new(&config)?;
    let mut result = ScanResult::default();

    for account in &accounts {
        let prefix = normalize_prefix(&account.prefix);
        let objects = client.list(&prefix).await?;

        let folders = folders_with_manifest(&prefix, &objects);
        let manifests: HashMap<String, Result<String, String>> = stream::iter(folders)
            .map(|folder| {
                let client = &client;
                let key = format!("{prefix}{folder}/{MANIFEST}");
                async move { (folder, client.get_text(&key).await) }
            })
            .buffer_unordered(8)
            .collect()
            .await;

        build_account(account, &objects, &manifests, &mut result);
    }

    sort_result(&mut result);
    Ok(result)
}

// ---------- Tes ----------

#[cfg(test)]
mod tests {
    use super::*;

    const MANIFEST_TEMAN: &str = r#"{
      "akun": "teman-pulang", "id": "2026-12-26-demam-sendirian", "slug": "demam-sendirian",
      "judul": "Jam 2 Pagi, Demam, Sendirian di Kos", "tanggal_rilis": "2026-12-26", "jam_rilis": null, "versi": 1,
      "mp4": {"file": "demam-sendirian-v1.mp4", "bytes": 7482280, "sha256": "8745539c"},
      "thumbnail": "thumbnail.jpg",
      "caption": {"youtube-shorts": "caption/youtube-shorts.txt", "tiktok": "caption/tiktok.txt"},
      "status": {"youtube-shorts": null, "tiktok": null}
    }"#;

    const MANIFEST_RELIGI: &str = r#"{
      "akun": "religi", "id": "lupa-bismillah", "slug": "lupa-bismillah",
      "judul": "Lupa Bismillah, Masih Ada Susulan", "tanggal_rilis": null, "jam_rilis": null, "versi": 1,
      "mp4": {"file": "lupa-bismillah-v1.mp4", "bytes": 5290170, "sha256": "cb924c1c"},
      "thumbnail": "thumbnail.jpg",
      "caption": {"youtube-shorts": "caption/youtube-shorts.txt", "tiktok": "caption/tiktok.txt",
                  "instagram-reels": "caption/instagram-reels.txt", "facebook": "caption/facebook.txt"},
      "status": {"youtube-shorts": null, "tiktok": null, "instagram-reels": null, "facebook": null}
    }"#;

    fn obj(key: &str, size: u64) -> ObjectMeta {
        ObjectMeta { key: key.into(), size }
    }

    fn teman() -> AccountInput {
        AccountInput { id: "teman-pulang".into(), name: "Teman Pulang".into(), prefix: "teman-pulang/".into(), platforms: vec!["youtube-shorts".into(), "tiktok".into()] }
    }

    fn religi() -> AccountInput {
        AccountInput {
            id: "religi".into(),
            name: "Religi".into(),
            prefix: "religi/".into(),
            platforms: vec!["youtube-shorts".into(), "tiktok".into(), "instagram-reels".into(), "facebook".into()],
        }
    }

    fn teman_objects() -> Vec<ObjectMeta> {
        let d = "teman-pulang/2026-12-26-demam-sendirian";
        vec![
            obj(&format!("{d}/caption/tiktok.txt"), 183),
            obj(&format!("{d}/caption/youtube-shorts.txt"), 575),
            obj(&format!("{d}/demam-sendirian-v1.mp4"), 7_482_280),
            obj(&format!("{d}/manifest.json"), 576),
            obj(&format!("{d}/thumbnail.jpg"), 126_248),
        ]
    }

    fn scan(account: &AccountInput, objects: &[ObjectMeta], manifests: &[(&str, Result<&str, &str>)]) -> ScanResult {
        let map = manifests
            .iter()
            .map(|(f, r)| (f.to_string(), r.map(str::to_string).map_err(str::to_string)))
            .collect();
        let mut out = ScanResult::default();
        build_account(account, objects, &map, &mut out);
        out
    }

    #[test]
    fn video_lengkap_bertanggal() {
        let out = scan(&teman(), &teman_objects(), &[("2026-12-26-demam-sendirian", Ok(MANIFEST_TEMAN))]);
        assert!(out.masalah.is_empty());
        let v = &out.videos[0];
        assert_eq!(v.id, "2026-12-26-demam-sendirian");
        assert_eq!(v.folder, "teman-pulang/2026-12-26-demam-sendirian/");
        assert_eq!(v.judul, "Jam 2 Pagi, Demam, Sendirian di Kos");
        assert_eq!(v.tanggal_rilis.as_deref(), Some("2026-12-26"));
        assert!(v.lengkap && v.kurang.is_empty() && v.peringatan.is_empty());
        assert_eq!(v.platforms.len(), 2);
        assert!(v.platforms.iter().all(|p| p.state == "siap"));
    }

    #[test]
    fn video_tanpa_tanggal_dan_empat_platform() {
        let d = "religi/lupa-bismillah";
        let objects = vec![
            obj(&format!("{d}/caption/facebook.txt"), 1046),
            obj(&format!("{d}/caption/instagram-reels.txt"), 475),
            obj(&format!("{d}/caption/tiktok.txt"), 234),
            obj(&format!("{d}/caption/youtube-shorts.txt"), 740),
            obj(&format!("{d}/lupa-bismillah-v1.mp4"), 5_290_170),
            obj(&format!("{d}/manifest.json"), 691),
            obj(&format!("{d}/thumbnail.jpg"), 161_905),
        ];
        let out = scan(&religi(), &objects, &[("lupa-bismillah", Ok(MANIFEST_RELIGI))]);
        let v = &out.videos[0];
        assert_eq!(v.tanggal_rilis, None);
        assert!(v.lengkap);
        assert_eq!(v.platforms.len(), 4);
    }

    #[test]
    fn caption_platform_aktif_yang_hilang_ditandai_kurang() {
        let mut objects = teman_objects();
        objects.retain(|o| !o.key.ends_with("caption/tiktok.txt"));
        let out = scan(&teman(), &objects, &[("2026-12-26-demam-sendirian", Ok(MANIFEST_TEMAN))]);
        let v = &out.videos[0];
        assert!(!v.lengkap);
        assert_eq!(v.kurang, vec!["caption:tiktok".to_string()]);
        let state = |p: &str| v.platforms.iter().find(|x| x.platform == p).unwrap().state.clone();
        assert_eq!(state("youtube-shorts"), "siap");
        assert_eq!(state("tiktok"), "kurang");
    }

    #[test]
    fn caption_platform_tidak_aktif_diabaikan() {
        // Manifest religi punya 4 caption, tapi akun hanya mengaktifkan dua: yang lain tidak diperiksa.
        let d = "religi/lupa-bismillah";
        let objects = vec![
            obj(&format!("{d}/caption/tiktok.txt"), 234),
            obj(&format!("{d}/caption/youtube-shorts.txt"), 740),
            obj(&format!("{d}/lupa-bismillah-v1.mp4"), 5_290_170),
            obj(&format!("{d}/manifest.json"), 691),
            obj(&format!("{d}/thumbnail.jpg"), 161_905),
        ];
        let mut account = religi();
        account.platforms = vec!["youtube-shorts".into(), "tiktok".into()];
        let out = scan(&account, &objects, &[("lupa-bismillah", Ok(MANIFEST_RELIGI))]);
        assert!(out.videos[0].lengkap);
    }

    #[test]
    fn mp4_ukuran_beda_atau_thumbnail_hilang() {
        let mut objects = teman_objects();
        for o in &mut objects {
            if o.key.ends_with(".mp4") {
                o.size = 1000;
            }
        }
        objects.retain(|o| !o.key.ends_with("thumbnail.jpg"));
        let out = scan(&teman(), &objects, &[("2026-12-26-demam-sendirian", Ok(MANIFEST_TEMAN))]);
        let v = &out.videos[0];
        assert_eq!(v.kurang, vec!["mp4".to_string(), "thumbnail".to_string()]);
        assert!(v.peringatan.iter().any(|p| p.contains("Ukuran MP4")));
        assert!(v.platforms.iter().all(|p| p.state == "kurang"));
    }

    #[test]
    fn status_terjadwal_dan_jam_dibaca() {
        let text = MANIFEST_TEMAN
            .replace(r#""jam_rilis": null"#, r#""jam_rilis": {"tiktok": "19:00"}"#)
            .replace(r#""tiktok": null}"#, r#""tiktok": {"terjadwal_pada": "2026-12-21T10:15:00+07:00"}}"#);
        let out = scan(&teman(), &teman_objects(), &[("2026-12-26-demam-sendirian", Ok(text.as_str()))]);
        let v = &out.videos[0];
        let tt = v.platforms.iter().find(|p| p.platform == "tiktok").unwrap();
        assert_eq!(tt.state, "terjadwal");
        assert_eq!(tt.jam.as_deref(), Some("19:00"));
        assert_eq!(tt.terjadwal_pada.as_deref(), Some("2026-12-21T10:15:00+07:00"));
        assert_eq!(v.platforms.iter().find(|p| p.platform == "youtube-shorts").unwrap().state, "siap");
    }

    #[test]
    fn folder_tanpa_manifest_dilaporkan_bukan_dimasukkan() {
        let objects = vec![obj("teman-pulang/2026-12-27-tahun-ini-berat/tahun-ini-berat-v1.mp4", 5_000_000)];
        let out = scan(&teman(), &objects, &[]);
        assert!(out.videos.is_empty());
        assert_eq!(out.masalah.len(), 1);
        assert!(out.masalah[0].pesan.contains("manifest.json belum ada"));
    }

    #[test]
    fn manifest_rusak_dilaporkan_tanpa_menggagalkan_yang_lain() {
        let mut objects = teman_objects();
        objects.push(obj("teman-pulang/rusak/manifest.json", 10));
        let out = scan(
            &teman(),
            &objects,
            &[("2026-12-26-demam-sendirian", Ok(MANIFEST_TEMAN)), ("rusak", Ok("{bukan json"))],
        );
        assert_eq!(out.videos.len(), 1);
        assert_eq!(out.masalah.len(), 1);
        assert_eq!(out.masalah[0].folder, "rusak");
    }

    #[test]
    fn peringatan_tanggal_folder_beda_dari_manifest() {
        let text = MANIFEST_TEMAN.replace(r#""tanggal_rilis": "2026-12-26""#, r#""tanggal_rilis": "2026-12-27""#);
        let out = scan(&teman(), &teman_objects(), &[("2026-12-26-demam-sendirian", Ok(text.as_str()))]);
        assert!(out.videos[0].peringatan.iter().any(|p| p.contains("Tanggal di nama folder")));
    }

    #[test]
    fn objek_di_luar_folder_video_dan_akun_lain_dilewati() {
        let mut objects = teman_objects();
        objects.push(obj("teman-pulang/catatan.txt", 5)); // langsung di folder akun
        objects.push(obj("religi/lupa-bismillah/manifest.json", 691)); // akun lain
        objects.push(obj("uji/kaca-v1.mp4", 5_632_873));
        let out = scan(&teman(), &objects, &[("2026-12-26-demam-sendirian", Ok(MANIFEST_TEMAN))]);
        assert_eq!(out.videos.len(), 1);
        assert!(out.masalah.is_empty());
    }

    #[test]
    fn urutan_tanggal_dulu_yang_belum_bertanggal_di_akhir() {
        let mut out = ScanResult::default();
        let account = religi();
        for (folder, tanggal) in [("zzz", None), ("b", Some("2026-12-27")), ("a", Some("2026-12-21"))] {
            let manifest: Manifest = serde_json::from_str(&format!(
                r#"{{"tanggal_rilis": {}, "mp4": null, "caption": {{}}}}"#,
                tanggal.map_or("null".to_string(), |t| format!("\"{t}\""))
            ))
            .unwrap();
            out.videos.push(build_item(&account, folder, &format!("religi/{folder}/"), &BTreeMap::new(), &manifest));
        }
        sort_result(&mut out);
        let ids: Vec<_> = out.videos.iter().map(|v| v.id.as_str()).collect();
        assert_eq!(ids, vec!["a", "b", "zzz"]);
    }

    #[test]
    fn tanggal_valid() {
        assert!(valid_date("2026-12-26"));
        assert!(!valid_date("2026-13-01"));
        assert!(!valid_date("26-12-2026"));
        assert_eq!(date_in_folder_name("2026-12-26-demam"), Some("2026-12-26"));
        assert_eq!(date_in_folder_name("lupa-bismillah"), None);
    }

    /// Uji ke bucket asli. Jalankan manual:
    ///   cargo test scan_bucket_asli -- --ignored --nocapture
    /// dengan R2_CONTENT_SCHEDULER_{ENDPOINT,BUCKET_NAME,ACCESS_KEY_ID,SECRET_ACCESS_KEY} di environment.
    #[test]
    #[ignore]
    fn scan_bucket_asli() {
        let var = |n: &str| std::env::var(n).unwrap_or_else(|_| panic!("{n} belum diset"));
        let config = R2Config {
            endpoint: var("R2_CONTENT_SCHEDULER_ENDPOINT"),
            bucket: var("R2_CONTENT_SCHEDULER_BUCKET_NAME"),
            access_key_id: var("R2_CONTENT_SCHEDULER_ACCESS_KEY_ID"),
            secret_access_key: var("R2_CONTENT_SCHEDULER_SECRET_ACCESS_KEY"),
        };
        let accounts = vec![
            religi(),
            AccountInput { id: "retailku".into(), name: "Retailku".into(), prefix: "retailku/".into(), platforms: religi().platforms },
            teman(),
            AccountInput { id: "iseng-nanya".into(), name: "Iseng Nanya".into(), prefix: "iseng-nanya/".into(), platforms: religi().platforms },
        ];
        let result = tauri::async_runtime::block_on(scan_videos(config, accounts)).expect("pemindaian gagal");
        println!("{} video, {} masalah", result.videos.len(), result.masalah.len());
        for v in &result.videos {
            println!(
                "{:<14} {:<10} {:<42} lengkap={} kurang={:?} peringatan={:?}",
                v.account_id,
                v.tanggal_rilis.as_deref().unwrap_or("-"),
                v.id,
                v.lengkap,
                v.kurang,
                v.peringatan
            );
        }
        for m in &result.masalah {
            println!("MASALAH {} / {}: {}", m.account_id, m.folder, m.pesan);
        }
        assert!(!result.videos.is_empty(), "bucket seharusnya berisi minimal satu video");
    }
}
