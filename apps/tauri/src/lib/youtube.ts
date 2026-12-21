// Sambungan akun YouTube (F16). Login dan penyimpanan token dikerjakan di sisi Rust
// (youtube.rs); modul ini hanya meminta tindakan dan membaca status. Token tidak pernah sampai ke sini.

import { invoke } from "@tauri-apps/api/core";

import type { Account } from "./settings";

export type YoutubeState = "belum" | "tersambung" | "login_ulang" | "galat";

export interface YoutubeStatus {
  state: YoutubeState;
  channel: string | null;
  pesan: string | null;
}

/** Nama rahasia untuk isian Google di Pengaturan (harus sama dengan youtube.rs dan secrets.rs). */
export const GOOGLE_CLIENT_ID = "google-client-id";
export const GOOGLE_CLIENT_SECRET = "google-client-secret";

/** Buka login Google di browser akun (kalau dipilih) lalu simpan token. Menunggu sampai 5 menit. */
export function connectYoutube(account: Account): Promise<YoutubeStatus> {
  return invoke<YoutubeStatus>("youtube_connect", {
    accountId: account.id,
    browser: account.browser ? { kind: account.browser.kind, profile: account.browser.profile } : null,
  });
}

export function checkYoutube(accountId: string): Promise<YoutubeStatus> {
  return invoke<YoutubeStatus>("youtube_check", { accountId });
}

export function disconnectYoutube(accountId: string): Promise<void> {
  return invoke<void>("youtube_disconnect", { accountId });
}

export function statusText(status: YoutubeStatus): string {
  switch (status.state) {
    case "tersambung":
      return `Tersambung ke ${status.channel ?? "channel"}`;
    case "login_ulang":
      return "Perlu login ulang";
    case "galat":
      return status.pesan ?? "Tidak bisa memeriksa sambungan";
    default:
      return "Belum tersambung";
  }
}
