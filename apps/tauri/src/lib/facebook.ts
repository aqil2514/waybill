// Sambungan Halaman Facebook dan kirim Reels terjadwal. Login dan penyimpanan token Halaman
// dikerjakan di sisi Rust (facebook.rs); modul ini hanya meminta tindakan dan membaca status.
// Token tidak pernah sampai ke sini.

import { Channel, invoke } from "@tauri-apps/api/core";

import type { Mp4Info } from "./scan";
import type { Account, R2Config } from "./settings";

/** Nama rahasia untuk isian Facebook di Pengaturan (harus sama dengan facebook.rs dan secrets.rs). */
export const FB_APP_ID = "facebook-app-id";
export const FB_APP_SECRET = "facebook-app-secret";
export const FB_CONFIG_ID = "facebook-config-id";

export interface FbPage {
  id: string;
  name: string;
  /** Akun Instagram profesional yang terhubung ke Halaman ini, kalau ada. */
  ig: { id: string; username: string } | null;
}

export type FbState = "belum" | "tersambung" | "login_ulang" | "galat";

export interface FbStatus {
  state: FbState;
  pageName: string | null;
  pesan: string | null;
}

/** Buka login Facebook (di profil browser akun, kalau dipilih) dan simpan token Halaman yang diizinkan. */
export function connectFacebook(account: Account): Promise<FbPage[]> {
  return invoke<FbPage[]>("facebook_connect", {
    accountId: account.id,
    browser: account.browser ? { kind: account.browser.kind, profile: account.browser.profile } : null,
  });
}

export function checkFacebook(pageId: string): Promise<FbStatus> {
  return invoke<FbStatus>("facebook_check", { pageId });
}

export function disconnectFacebook(accountId: string, pageId: string): Promise<void> {
  return invoke<void>("facebook_disconnect", { accountId, pageId });
}

export function fbStatusText(status: FbStatus): string {
  switch (status.state) {
    case "tersambung":
      return `Tersambung ke ${status.pageName ?? "Halaman"}`;
    case "login_ulang":
      return "Perlu login ulang";
    case "galat":
      return status.pesan ?? "Tidak bisa memeriksa sambungan";
    default:
      return "Belum tersambung";
  }
}

// ---------- Kirim dan jadwalkan ----------

/** Facebook menerima jadwal lebih dari 10 menit dan kurang dari 29 hari dari sekarang (sama dengan sisi Rust). */
export const FB_MIN_LEAD_SECONDS = 11 * 60;
export const FB_MAX_LEAD_SECONDS = 29 * 86400 - 3600;

export type FbStage = "mengunduh" | "mengunggah" | "menjadwalkan" | "memproses";

export interface FbProgress {
  tahap: FbStage;
  persen: number | null;
  pesan: string | null;
}

export interface FbSendInput {
  config: R2Config;
  downloadDir: string | null;
  accountId: string;
  pageId: string;
  folder: string;
  mp4: Mp4Info;
  caption: string;
  /** YYYY-MM-DD dan HH:MM, zona WIB */
  tanggal: string;
  jam: string;
  aiGenerated: boolean;
  terjadwalPada: string;
  ubahTanggal: boolean;
  ubahJam: boolean;
  jamKhusus: string | null;
}

export interface FbSendResult {
  videoId: string;
  url: string;
  publishAt: string;
  manifestTersimpan: boolean;
  peringatan: string[];
}

export function sendFacebook(input: FbSendInput, onProgress: (p: FbProgress) => void): Promise<FbSendResult> {
  const channel = new Channel<FbProgress>();
  channel.onmessage = onProgress;
  return invoke<FbSendResult>("facebook_send", { request: input, onProgress: channel });
}

export function captionProblem(caption: string): string | null {
  if (!caption.trim()) return "Caption kosong.";
  if (new TextEncoder().encode(caption).length > 20000) return "Caption terlalu panjang.";
  return null;
}

/** Pesan kesalahan untuk jadwal (WIB), atau null kalau masuk jendela Facebook. */
export function fbScheduleProblem(tanggal: string, jam: string, now: Date = new Date()): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(tanggal)) return "Tanggal belum diisi.";
  if (!/^\d{2}:\d{2}$/.test(jam)) return "Jam belum diisi.";
  const at = Date.parse(`${tanggal}T${jam}:00+07:00`);
  if (Number.isNaN(at)) return "Tanggal atau jam tidak valid.";
  if (at < now.getTime() + FB_MIN_LEAD_SECONDS * 1000) return "Jadwal Facebook harus lebih dari 10 menit dari sekarang.";
  if (at > now.getTime() + FB_MAX_LEAD_SECONDS * 1000) return "Facebook hanya menerima jadwal kurang dari 29 hari ke depan.";
  return null;
}
