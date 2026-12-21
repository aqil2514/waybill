// F7 sampai F9: menyiapkan paket unggah, membaca caption, dan menulis status/jam ke manifest.json.
// Pekerjaan berat (unduh, SHA256, tulis manifest) ada di Rust; modul ini membungkusnya.

import { invoke } from "@tauri-apps/api/core";

import type { Mp4Info } from "./scan";
import type { R2Config } from "./settings";

export interface PreparedPackage {
  dir: string;
  mp4Path: string;
  thumbnailPath: string | null;
  /** true kalau MP4 sudah ada di komputer dan SHA256-nya cocok, jadi tidak diunduh lagi. */
  reused: boolean;
}

export function preparePackage(
  r2: R2Config,
  downloadDir: string,
  accountId: string,
  folder: string,
  mp4: Mp4Info,
  thumbnail: string | null,
): Promise<PreparedPackage> {
  return invoke<PreparedPackage>("prepare_package", { config: r2, downloadDir: downloadDir || null, accountId, folder, mp4, thumbnail });
}

export interface LocalStatus {
  dir: string;
  bytes: number;
  firstFile: string | null;
}

/** Berkas unduhan video ini di komputer, atau null kalau belum pernah diunduh. */
export function localStatus(downloadDir: string, accountId: string, folder: string): Promise<LocalStatus | null> {
  return invoke<LocalStatus | null>("local_status", { downloadDir: downloadDir || null, accountId, folder });
}

/** Pembersihan manual: hapus berkas unduhan video ini. Mengembalikan jumlah byte yang dibebaskan. */
export function deleteDownload(downloadDir: string, accountId: string, folder: string): Promise<number> {
  return invoke<number>("delete_download", { downloadDir: downloadDir || null, accountId, folder });
}

/** Isi caption mentah satu platform (nama berkas caption, misal "tiktok"). */
export function readCaption(r2: R2Config, folder: string, platform: string): Promise<string> {
  return invoke<string>("read_caption", { config: r2, folder, platform });
}

/** F9: `terjadwalPada` berisi waktu = ditandai; null = batalkan tanda. */
export function setPlatformStatus(r2: R2Config, folder: string, platform: string, terjadwalPada: string | null): Promise<void> {
  return invoke<void>("set_platform_status", { config: r2, folder, platform, terjadwalPada });
}

/** URL video di platform (hanya untuk platform yang sudah ditandai terjadwal); null = hapus. */
export function setPlatformUrl(r2: R2Config, folder: string, platform: string, url: string | null): Promise<void> {
  return invoke<void>("set_platform_url", { config: r2, folder, platform, url });
}

/** Jam rilis khusus video ini untuk satu platform ("HH:MM"); null = kembali ke jam bawaan akun. */
export function setPlatformTime(r2: R2Config, folder: string, platform: string, jam: string | null): Promise<void> {
  return invoke<void>("set_platform_time", { config: r2, folder, platform, jam });
}

/** Waktu sekarang berformat ISO dengan zona waktu lokal, contoh "2026-12-21T10:15:00+07:00". */
export function nowIso(now: Date = new Date()): string {
  const p = (n: number) => String(n).padStart(2, "0");
  const offset = -now.getTimezoneOffset();
  const sign = offset >= 0 ? "+" : "-";
  const abs = Math.abs(offset);
  return (
    `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}` +
    `T${p(now.getHours())}:${p(now.getMinutes())}:${p(now.getSeconds())}` +
    `${sign}${p(Math.floor(abs / 60))}:${p(abs % 60)}`
  );
}

export interface YoutubeCaption {
  judul: string;
  deskripsi: string;
}

/** Caption YouTube Shorts: bagian JUDUL dan DESKRIPSI (dengan atau tanpa titik dua). Null kalau formatnya lain. */
export function parseYoutube(text: string): YoutubeCaption | null {
  const m = text.replace(/\r\n/g, "\n").trim().match(/^JUDUL:?\s*\n(.+)\n\s*\nDESKRIPSI:?\s*\n([\s\S]*)$/);
  return m ? { judul: m[1].trim(), deskripsi: m[2].trim() } : null;
}

export async function copyText(text: string): Promise<void> {
  await navigator.clipboard.writeText(text);
}

export function errorText(e: unknown, fallback: string): string {
  return typeof e === "string" ? e : e instanceof Error ? e.message : fallback;
}
