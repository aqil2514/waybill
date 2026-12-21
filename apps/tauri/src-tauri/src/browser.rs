//! Membuka halaman unggah platform di profil Chrome atau Edge tertentu, supaya tiap akun
//! langsung terbuka di profil yang sudah login ke akun itu. Tidak ada otomatisasi klik:
//! hanya memilih profil saat membuka tautan.

use std::path::PathBuf;
use std::process::Command;

use serde::Serialize;
use serde_json::Value;
use url::Url;

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ProfileInfo {
    /// Nama folder profil, dipakai di --profile-directory (contoh "Default", "Profile 2").
    pub dir: String,
    /// Nama profil yang terlihat di browser.
    pub name: String,
    /// Email akun Google/Microsoft yang masuk di profil itu (bisa kosong).
    pub email: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowserInfo {
    /// "chrome" atau "edge"
    pub kind: String,
    pub label: String,
    pub installed: bool,
    pub profiles: Vec<ProfileInfo>,
}

fn local_app_data() -> Option<PathBuf> {
    std::env::var_os("LOCALAPPDATA").map(PathBuf::from)
}

fn exe_candidates(kind: &str) -> Vec<PathBuf> {
    let mut out = Vec::new();
    let pf = std::env::var_os("ProgramFiles").map(PathBuf::from);
    let pf86 = std::env::var_os("ProgramFiles(x86)").map(PathBuf::from);
    match kind {
        "chrome" => {
            for base in [pf, pf86, local_app_data()].into_iter().flatten() {
                out.push(base.join("Google").join("Chrome").join("Application").join("chrome.exe"));
            }
        }
        "edge" => {
            for base in [pf86, pf].into_iter().flatten() {
                out.push(base.join("Microsoft").join("Edge").join("Application").join("msedge.exe"));
            }
        }
        _ => {}
    }
    out
}

fn find_exe(kind: &str) -> Option<PathBuf> {
    exe_candidates(kind).into_iter().find(|p| p.is_file())
}

fn local_state_path(kind: &str) -> Option<PathBuf> {
    let base = local_app_data()?;
    let path = match kind {
        "chrome" => base.join("Google").join("Chrome").join("User Data").join("Local State"),
        "edge" => base.join("Microsoft").join("Edge").join("User Data").join("Local State"),
        _ => return None,
    };
    Some(path)
}

/// Urutan: Default dulu, lalu Profile 1, Profile 2, ... menurut angka.
fn profile_order(dir: &str) -> (u8, u32, String) {
    if dir == "Default" {
        return (0, 0, String::new());
    }
    match dir.strip_prefix("Profile ").and_then(|n| n.trim().parse::<u32>().ok()) {
        Some(n) => (1, n, String::new()),
        None => (2, 0, dir.to_string()),
    }
}

/// Membaca daftar profil dari isi berkas "Local State" milik Chrome atau Edge.
pub fn parse_profiles(json: &str) -> Vec<ProfileInfo> {
    let json = json.trim_start_matches('\u{feff}');
    let Ok(value) = serde_json::from_str::<Value>(json) else { return Vec::new() };
    let Some(cache) = value.get("profile").and_then(|p| p.get("info_cache")).and_then(Value::as_object) else {
        return Vec::new();
    };
    let mut profiles: Vec<ProfileInfo> = cache
        .iter()
        .map(|(dir, info)| {
            let text = |key: &str| info.get(key).and_then(Value::as_str).unwrap_or("").to_string();
            let name = text("name");
            ProfileInfo {
                dir: dir.clone(),
                name: if name.is_empty() { dir.clone() } else { name },
                email: text("user_name"),
            }
        })
        .collect();
    profiles.sort_by_key(|p| profile_order(&p.dir));
    profiles
}

fn browser_info(kind: &str, label: &str) -> BrowserInfo {
    let profiles = local_state_path(kind)
        .and_then(|p| std::fs::read_to_string(p).ok())
        .map(|text| parse_profiles(&text))
        .unwrap_or_default();
    BrowserInfo { kind: kind.into(), label: label.into(), installed: find_exe(kind).is_some(), profiles }
}

/// Daftar browser yang terpasang beserta profilnya. Hanya membaca.
#[tauri::command]
pub fn list_browsers() -> Vec<BrowserInfo> {
    vec![browser_info("chrome", "Chrome"), browser_info("edge", "Edge")]
}

fn valid_profile_dir(profile: &str) -> bool {
    !profile.is_empty()
        && profile.len() <= 64
        && profile.chars().all(|c| c.is_ascii_alphanumeric() || c == ' ' || c == '_' || c == '-')
}

fn valid_web_url(url: &str) -> bool {
    Url::parse(url).map(|u| matches!(u.scheme(), "http" | "https") && u.host_str().is_some()).unwrap_or(false)
}

/// Membuka `url` di browser `kind` ("chrome" atau "edge") dengan profil `profile`.
/// Kalau browser itu sudah berjalan, tautan terbuka sebagai tab baru di profil tersebut.
#[tauri::command]
pub fn open_in_browser(kind: String, profile: String, url: String) -> Result<(), String> {
    if !valid_web_url(&url) {
        return Err("Alamat harus diawali http:// atau https://".into());
    }
    if !valid_profile_dir(&profile) {
        return Err("Nama profil tidak valid.".into());
    }
    let exe = find_exe(&kind).ok_or_else(|| "Browser itu tidak ditemukan di komputer ini.".to_string())?;

    Command::new(exe)
        .arg(format!("--profile-directory={profile}"))
        .arg(&url)
        .spawn()
        .map(|_| ())
        .map_err(|e| format!("Gagal membuka browser: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    const LOCAL_STATE: &str = r#"{
      "profile": {
        "info_cache": {
          "Profile 10": {"name": "Retailku", "user_name": "retailku@example.com"},
          "Default": {"name": "Pribadi", "user_name": ""},
          "Profile 2": {"name": "Religi", "user_name": "religi@example.com"},
          "Profile 1": {"name": "", "user_name": ""},
          "System Profile": {"name": "System"}
        }
      }
    }"#;

    #[test]
    fn profil_dibaca_dan_diurutkan() {
        let dirs: Vec<_> = parse_profiles(LOCAL_STATE).into_iter().map(|p| p.dir).collect();
        assert_eq!(dirs, vec!["Default", "Profile 1", "Profile 2", "Profile 10", "System Profile"]);
    }

    #[test]
    fn nama_kosong_memakai_nama_folder_dan_email_terbaca() {
        let profiles = parse_profiles(LOCAL_STATE);
        let p1 = profiles.iter().find(|p| p.dir == "Profile 1").unwrap();
        assert_eq!(p1.name, "Profile 1");
        let p2 = profiles.iter().find(|p| p.dir == "Profile 2").unwrap();
        assert_eq!((p2.name.as_str(), p2.email.as_str()), ("Religi", "religi@example.com"));
    }

    #[test]
    fn local_state_rusak_atau_tanpa_profil_menghasilkan_daftar_kosong() {
        assert!(parse_profiles("{bukan json").is_empty());
        assert!(parse_profiles("{}").is_empty());
        assert!(parse_profiles("\u{feff}{\"profile\":{\"info_cache\":{\"Default\":{\"name\":\"A\"}}}}").len() == 1);
    }

    #[test]
    fn validasi_alamat_dan_profil() {
        assert!(valid_web_url("https://www.tiktok.com/tiktokstudio/upload"));
        assert!(!valid_web_url("file:///C:/rahasia.txt"));
        assert!(!valid_web_url("javascript:alert(1)"));
        assert!(!valid_web_url("tiktok.com"));
        assert!(valid_profile_dir("Profile 2"));
        assert!(valid_profile_dir("Default"));
        assert!(!valid_profile_dir(""));
        assert!(!valid_profile_dir("Default\" --no-sandbox"));
        assert!(!valid_profile_dir("..\\..\\x"));
    }
}
