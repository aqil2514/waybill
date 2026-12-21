// F3 dan F4: pindai bucket R2 dan ambil daftar video per akun.
// Pemindaian dikerjakan di sisi Rust (perintah `scan_videos`); modul ini hanya membungkusnya.

import { invoke } from "@tauri-apps/api/core";

import { CAPTION_KEY, PLATFORMS, type Account, type R2Config } from "./settings";

export type PlatformStateName = "siap" | "kurang" | "terjadwal";

export interface PlatformState {
  /** Nama platform di manifest: youtube-shorts, tiktok, instagram-reels, facebook */
  platform: string;
  state: PlatformStateName;
  /** Jam rilis khusus video ini (HH:MM); null = pakai jam bawaan akun */
  jam: string | null;
  terjadwalPada: string | null;
  /** URL video di platform, kalau sudah diisi */
  url: string | null;
  /** "api" kalau diunggah langsung oleh Waybill (F18). */
  via: string | null;
  /** ID video di platform untuk unggahan lewat API. */
  videoId: string | null;
}

export interface Mp4Info {
  file: string;
  bytes: number;
  sha256: string;
}

export interface VideoItem {
  accountId: string;
  /** Nama folder video, stabil. Contoh: "2026-12-26-demam-sendirian" atau "lupa-bismillah" */
  id: string;
  /** Jalur folder di bucket, dengan garis miring di belakang */
  folder: string;
  judul: string;
  slug: string;
  /** "YYYY-MM-DD", atau null kalau belum diberi tanggal */
  tanggalRilis: string | null;
  versi: number;
  mp4: Mp4Info | null;
  thumbnail: string | null;
  platforms: PlatformState[];
  /** Yang kurang, contoh: "mp4", "thumbnail", "caption:tiktok" */
  kurang: string[];
  peringatan: string[];
  lengkap: boolean;
  /** Total ukuran semua berkas folder video ini di R2 (byte) */
  bytes: number;
}

export interface ScanProblem {
  accountId: string;
  folder: string;
  pesan: string;
}

export interface ScanResult {
  videos: VideoItem[];
  masalah: ScanProblem[];
}

/** F6: simpan tanggal rilis ke manifest.json video itu di R2. `null` = kosongkan. */
export function setReleaseDate(r2: R2Config, folder: string, tanggal: string | null): Promise<void> {
  return invoke<void>("set_release_date", { config: r2, folder, tanggal });
}

export function scanVideos(r2: R2Config, accounts: Account[]): Promise<ScanResult> {
  return invoke<ScanResult>("scan_videos", {
    config: r2,
    accounts: accounts.map((a) => ({
      id: a.id,
      name: a.name,
      prefix: a.prefix,
      platforms: PLATFORMS.filter((key) => key in a.platforms).map((key) => CAPTION_KEY[key]),
    })),
  });
}
