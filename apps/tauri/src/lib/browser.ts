// Membuka halaman unggah platform di browser dan profil yang dipilih untuk tiap akun.
// Pemilihan profil dikerjakan di sisi Rust (perintah `list_browsers` dan `open_in_browser`).

import { invoke } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";

import type { Account, PlatformKey, UploadUrls } from "./settings";

export interface ProfileInfo {
  dir: string;
  name: string;
  email: string;
}

export interface BrowserInfo {
  kind: "chrome" | "edge";
  label: string;
  installed: boolean;
  profiles: ProfileInfo[];
}

export function listBrowsers(): Promise<BrowserInfo[]> {
  return invoke<BrowserInfo[]>("list_browsers");
}

/** Buka alamat apa pun di browser dan profil akun (misalnya video yang sudah tayang). */
export async function openInAccountBrowser(account: Account | undefined, url: string): Promise<void> {
  if (!/^https?:\/\//i.test(url)) throw "URL harus diawali https://";
  if (account?.browser) {
    await invoke("open_in_browser", { kind: account.browser.kind, profile: account.browser.profile, url });
  } else {
    await openUrl(url);
  }
}

/**
 * Buka halaman unggah `platform` untuk `account`: di profil yang dipilih untuk akun itu,
 * atau di browser bawaan Windows kalau belum ada pilihan.
 */
export async function openUploadPage(account: Account, platform: PlatformKey, urls: UploadUrls): Promise<void> {
  const url = urls[platform]?.trim();
  if (!url) throw "Alamat halaman unggah belum diisi.";
  if (account.browser) {
    await invoke("open_in_browser", { kind: account.browser.kind, profile: account.browser.profile, url });
  } else {
    await openUrl(url);
  }
}
