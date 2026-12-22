// Pengaturan lokal: koneksi R2 dan daftar akun.
// Disimpan di localStorage webview (hanya di perangkat ini, tidak masuk repo).
// Kunci rahasia R2 TIDAK disimpan di sini: ia ada di Windows Credential Manager (F21),
// ditulis dan dibaca oleh sisi Rust. Di localStorage hanya ada penanda `secretSaved`.
import { invoke } from "@tauri-apps/api/core";

export type PlatformKey = "YT" | "IG" | "TT" | "FB";

export const PLATFORMS: PlatformKey[] = ["YT", "IG", "TT", "FB"];

export const PLATFORM_NAMES: Record<PlatformKey, string> = {
  YT: "YouTube Shorts",
  IG: "Instagram Reels",
  TT: "TikTok",
  FB: "Facebook",
};

/** Nama platform di nama file caption dan di manifest.json. */
export const CAPTION_KEY: Record<PlatformKey, string> = {
  YT: "youtube-shorts",
  IG: "instagram-reels",
  TT: "tiktok",
  FB: "facebook",
};

export interface R2Config {
  endpoint: string;
  bucket: string;
  accessKeyId: string;
  /** Hanya penampung isian di Pengaturan sebelum disimpan. Kosong = pakai yang di Credential Manager. */
  secretAccessKey: string;
  /** Penanda bahwa kunci rahasia sudah tersimpan di Credential Manager. */
  secretSaved: boolean;
}

/** Nama rahasia di Credential Manager (harus sama dengan secrets.rs). */
export const R2_SECRET_NAME = "r2-secret-access-key";

/** Browser dan profil tempat halaman unggah akun ini dibuka (supaya sudah login ke akun itu). */
export interface BrowserChoice {
  kind: "chrome" | "edge";
  /** Nama folder profil, contoh "Default" atau "Profile 2". */
  profile: string;
}

/** Alamat halaman unggah per platform. Bisa diubah di Pengaturan. */
export type UploadUrls = Record<PlatformKey, string>;

export const DEFAULT_UPLOAD_URLS: UploadUrls = {
  YT: "https://www.youtube.com/upload",
  TT: "https://www.tiktok.com/tiktokstudio/upload",
  IG: "https://www.instagram.com/",
  FB: "https://business.facebook.com/latest/home",
};

export interface Account {
  id: string;
  name: string;
  /** Prefix kirim/ di bucket, contoh: "religi/kirim/" */
  prefix: string;
  color: string;
  /** Kosong = pakai browser bawaan Windows tanpa memilih profil. */
  browser?: BrowserChoice | null;
  /** Platform aktif beserta jam rilis bawaan (HH:MM). Platform yang tidak ada = nonaktif. */
  platforms: Partial<Record<PlatformKey, string>>;
  /** Bawaan dialog kirim YouTube (F18): tandai konten AI/sintetis? Bisa diubah per video. */
  ytSynthetic?: boolean;
  /** Bawaan dialog kirim YouTube: ID kategori YouTube (lihat YT_CATEGORIES). */
  ytCategory?: string;
  /** Halaman Facebook akun ini untuk kirim lewat API (ID dan nama; token ada di Credential Manager). */
  fbPageId?: string;
  fbPageName?: string;
  /** Akun Instagram profesional yang terhubung ke Halaman itu (untuk Reels lewat Worker). */
  igId?: string;
  igUsername?: string;
}

export const ACCOUNT_COLORS = ["#2f7d54", "#1f3a5f", "#b8523a", "#1f7585", "#6b4a8a", "#8a6d1f"];

const R2_KEY = "cs.r2";
const ACCOUNTS_KEY = "cs.accounts";

export const EMPTY_R2: R2Config = {
  endpoint: "",
  bucket: "",
  accessKeyId: "",
  secretAccessKey: "",
  secretSaved: false,
};

const all = (time: string): Account["platforms"] => ({ YT: time, IG: time, TT: time, FB: time });

export const DEFAULT_ACCOUNTS: Account[] = [
  { id: "religi", name: "Religi", prefix: "religi/", color: ACCOUNT_COLORS[0], platforms: all("17:30") },
  { id: "retailku", name: "Retailku", prefix: "retailku/", color: ACCOUNT_COLORS[1], platforms: all("15:00") },
  {
    id: "teman-pulang",
    name: "Teman Pulang",
    prefix: "teman-pulang/",
    color: ACCOUNT_COLORS[2],
    platforms: { YT: "19:00", TT: "19:00" },
  },
  { id: "iseng-nanya", name: "Iseng Nanya", prefix: "iseng-nanya/", color: ACCOUNT_COLORS[3], platforms: all("12:00") },
];

function read<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? ({ ...fallback, ...JSON.parse(raw) } as T) : fallback;
  } catch {
    return fallback;
  }
}

export function loadR2(): R2Config {
  return read<R2Config>(R2_KEY, EMPTY_R2);
}

function writeR2Marker(config: R2Config, secretSaved: boolean): void {
  // Sengaja tanpa secretAccessKey.
  const { endpoint, bucket, accessKeyId } = config;
  localStorage.setItem(R2_KEY, JSON.stringify({ endpoint, bucket, accessKeyId, secretSaved }));
}

/**
 * Menyimpan koneksi R2. Kunci rahasia yang baru diketik ditulis ke Credential Manager lebih dulu;
 * kalau gagal, tidak ada yang berubah dan galatnya dilempar. Hasilnya tanpa kunci rahasia.
 */
export async function persistR2(config: R2Config): Promise<R2Config> {
  let secretSaved = config.secretSaved;
  if (config.secretAccessKey.trim()) {
    await invoke<void>("secret_set", { name: R2_SECRET_NAME, value: config.secretAccessKey });
    secretSaved = true;
  }
  writeR2Marker(config, secretSaved);
  return { ...config, secretAccessKey: "", secretSaved };
}

/** Meminta kunci rahasia dari Credential Manager (hanya untuk tombol Tampilkan di Pengaturan). */
export function revealR2Secret(): Promise<string | null> {
  return invoke<string | null>("secret_get", { name: R2_SECRET_NAME });
}

/**
 * Migrasi sekali: kalau localStorage lama masih menyimpan kunci rahasia, pindahkan ke
 * Credential Manager lalu hapus dari localStorage. Aman dipanggil berulang.
 */
export async function migrateR2Secret(): Promise<void> {
  try {
    const raw = localStorage.getItem(R2_KEY);
    if (!raw) return;
    const stored = JSON.parse(raw) as Partial<R2Config>;
    const legacy = (stored.secretAccessKey ?? "").trim();
    if (!legacy) return;
    await invoke<void>("secret_set", { name: R2_SECRET_NAME, value: legacy });
    writeR2Marker({ ...EMPTY_R2, ...stored }, true);
  } catch {
    // Di luar jendela Tauri atau Credential Manager gagal: biarkan data lama apa adanya.
  }
}

const URLS_KEY = "cs.uploadUrls";

export function loadUploadUrls(): UploadUrls {
  return read<UploadUrls>(URLS_KEY, DEFAULT_UPLOAD_URLS);
}

export function saveUploadUrls(urls: UploadUrls): void {
  localStorage.setItem(URLS_KEY, JSON.stringify(urls));
}

const DOWNLOAD_DIR_KEY = "cs.downloadDir";

/** Folder tempat video diunduh. Kosong = Unduhan Windows\\Waybill. */
export function loadDownloadDir(): string {
  return localStorage.getItem(DOWNLOAD_DIR_KEY) ?? "";
}

export function saveDownloadDir(dir: string): void {
  if (dir.trim()) localStorage.setItem(DOWNLOAD_DIR_KEY, dir.trim());
  else localStorage.removeItem(DOWNLOAD_DIR_KEY);
}

export function loadAccounts(): Account[] {
  try {
    const raw = localStorage.getItem(ACCOUNTS_KEY);
    if (!raw) return DEFAULT_ACCOUNTS;
    // Migrasi: sebelum 21 Des prefix akun berakhir "/kirim/"; sekarang folder akun saja.
    return (JSON.parse(raw) as Account[]).map((a) => ({ ...a, prefix: a.prefix.replace(/\/kirim\/$/, "/") }));
  } catch {
    return DEFAULT_ACCOUNTS;
  }
}

export function saveAccounts(accounts: Account[]): void {
  localStorage.setItem(ACCOUNTS_KEY, JSON.stringify(accounts));
}

export function isR2Configured(config: R2Config = loadR2()): boolean {
  return Boolean(
    config.endpoint && config.bucket && config.accessKeyId && (config.secretAccessKey || config.secretSaved),
  );
}
