// Sambungan akun YouTube (F16). Login dan penyimpanan token dikerjakan di sisi Rust
// (youtube.rs); modul ini hanya meminta tindakan dan membaca status. Token tidak pernah sampai ke sini.

import { Channel, invoke } from "@tauri-apps/api/core";

import type { Mp4Info } from "./scan";
import type { Account, R2Config } from "./settings";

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

// ---------- F18: kirim dan jadwalkan ----------

/** Kategori yang umum dipakai dan bisa dipilih di semua wilayah. */
export const YT_CATEGORIES = [
  { id: "22", name: "Orang & Blog" },
  { id: "24", name: "Hiburan" },
  { id: "27", name: "Pendidikan" },
  { id: "26", name: "Howto & Gaya" },
  { id: "28", name: "Sains & Teknologi" },
  { id: "23", name: "Komedi" },
  { id: "25", name: "Berita & Politik" },
  { id: "10", name: "Musik" },
  { id: "19", name: "Perjalanan & Acara" },
];
export const DEFAULT_YT_CATEGORY = "22";

export const MAX_TITLE = 100;
export const MAX_DESCRIPTION_BYTES = 5000;
/** Jadwal harus minimal sekian detik dari sekarang (sama dengan sisi Rust). */
export const MIN_LEAD_SECONDS = 300;

export type SendStage = "mengunduh" | "mengunggah" | "memproses" | "thumbnail" | "memeriksa";

export interface SendProgress {
  tahap: SendStage;
  persen: number | null;
  pesan: string | null;
}

export interface SendInput {
  config: R2Config;
  downloadDir: string | null;
  accountId: string;
  folder: string;
  mp4: Mp4Info;
  thumbnail: string | null;
  thumbnailPath: string | null;
  pasangThumbnail: boolean;
  title: string;
  description: string;
  /** YYYY-MM-DD dan HH:MM, zona WIB */
  tanggal: string;
  jam: string;
  syntheticMedia: boolean;
  madeForKids: boolean;
  categoryId: string;
  terjadwalPada: string;
  ubahTanggal: boolean;
  ubahJam: boolean;
  jamKhusus: string | null;
}

export interface SendResult {
  videoId: string;
  url: string;
  publishAt: string;
  manifestTersimpan: boolean;
  peringatan: string[];
}

/** Unggah dan jadwalkan. Kemajuan dilaporkan lewat `onProgress`; galat berupa teks bahasa Indonesia. */
export function sendYoutube(input: SendInput, onProgress: (p: SendProgress) => void): Promise<SendResult> {
  const channel = new Channel<SendProgress>();
  channel.onmessage = onProgress;
  return invoke<SendResult>("youtube_send", { request: input, onProgress: channel });
}

/** Pesan kesalahan untuk judul dan deskripsi, atau null kalau sudah benar. Aturan sama dengan sisi Rust. */
export function textProblem(title: string, description: string): string | null {
  const t = title.trim();
  if (!t) return "Judul kosong.";
  if ([...t].length > MAX_TITLE) return `Judul lebih dari ${MAX_TITLE} karakter.`;
  if (/[<>]/.test(title) || /[<>]/.test(description)) return "YouTube tidak menerima tanda < dan > di judul atau deskripsi.";
  if (new TextEncoder().encode(description).length > MAX_DESCRIPTION_BYTES) return `Deskripsi lebih dari ${MAX_DESCRIPTION_BYTES} byte.`;
  return null;
}

/** Pesan kesalahan untuk jadwal (WIB), atau null kalau valid dan cukup jauh di depan. */
export function scheduleProblem(tanggal: string, jam: string, now: Date = new Date()): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(tanggal)) return "Tanggal belum diisi.";
  if (!/^\d{2}:\d{2}$/.test(jam)) return "Jam belum diisi.";
  const at = Date.parse(`${tanggal}T${jam}:00+07:00`);
  if (Number.isNaN(at)) return "Tanggal atau jam tidak valid.";
  if (at < now.getTime() + MIN_LEAD_SECONDS * 1000) return "Jadwal harus minimal 5 menit dari sekarang.";
  return null;
}
