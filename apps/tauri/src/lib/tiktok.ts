// Sambungan akun TikTok dan kirim video ke draf. Login dan penyimpanan token dikerjakan di sisi Rust
// (tiktok.rs); modul ini hanya meminta tindakan dan membaca status. Token tidak pernah sampai ke sini.
// TikTok tidak menerima caption atau jadwal lewat jalur draf: video masuk ke kotak masuk TikTok akun,
// lalu pemilik akun menerbitkannya di aplikasi TikTok.

import { Channel, invoke } from "@tauri-apps/api/core";

import type { Mp4Info } from "./scan";
import type { Account, R2Config } from "./settings";

/** Nama rahasia untuk isian TikTok di Pengaturan (harus sama dengan tiktok.rs dan secrets.rs). */
export const TT_CLIENT_KEY = "tiktok-client-key";
export const TT_CLIENT_SECRET = "tiktok-client-secret";

export type TtState = "belum" | "tersambung" | "login_ulang" | "galat";

export interface TtStatus {
  state: TtState;
  name: string | null;
  pesan: string | null;
}

/** Buka login TikTok (di profil browser akun, kalau dipilih) dan simpan token akun ini. */
export function connectTiktok(account: Account): Promise<TtStatus> {
  return invoke<TtStatus>("tiktok_connect", {
    accountId: account.id,
    browser: account.browser ? { kind: account.browser.kind, profile: account.browser.profile } : null,
  });
}

export function checkTiktok(accountId: string): Promise<TtStatus> {
  return invoke<TtStatus>("tiktok_check", { accountId });
}

export function disconnectTiktok(accountId: string): Promise<void> {
  return invoke<void>("tiktok_disconnect", { accountId });
}

export function ttStatusText(status: TtStatus): string {
  switch (status.state) {
    case "tersambung":
      return `Tersambung ke ${status.name ?? "akun TikTok"}`;
    case "login_ulang":
      return "Perlu login ulang";
    case "galat":
      return status.pesan ?? "Tidak bisa memeriksa sambungan";
    default:
      return "Belum tersambung";
  }
}

export type TtStage = "mengunduh" | "mengunggah" | "memproses";

export interface TtProgress {
  tahap: TtStage;
  persen: number | null;
  pesan: string | null;
}

export interface TtSendInput {
  config: R2Config;
  downloadDir: string | null;
  accountId: string;
  folder: string;
  mp4: Mp4Info;
}

export interface TtSendResult {
  publishId: string;
  /** SEND_TO_USER_INBOX | PUBLISH_COMPLETE | MENUNGGU */
  status: string;
  peringatan: string[];
}

export function sendTiktok(input: TtSendInput, onProgress: (p: TtProgress) => void): Promise<TtSendResult> {
  const channel = new Channel<TtProgress>();
  channel.onmessage = onProgress;
  return invoke<TtSendResult>("tiktok_send", { request: input, onProgress: channel });
}
