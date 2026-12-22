// Instagram Reels terjadwal lewat Worker Cloudflare milik pengguna (instagram.rs). API Instagram tidak punya
// jadwal, jadi Worker yang menyimpan jadwalnya dan menerbitkan tepat waktu. Alamat dan kunci Worker ada di
// Credential Manager; token Halaman dikirim dari sisi Rust dan tidak pernah sampai ke sini.

import { invoke } from "@tauri-apps/api/core";

import type { Mp4Info } from "./scan";
import type { R2Config } from "./settings";

/** Nama rahasia untuk isian Worker di Pengaturan (harus sama dengan instagram.rs dan secrets.rs). */
export const WORKER_URL = "worker-url";
export const WORKER_KEY = "worker-key";

export type WorkerState = "belum" | "tersambung" | "galat";

export interface WorkerAkun {
  igId: string;
  username: string | null;
  status: "ok" | "kedaluwarsa";
}

export interface WorkerStatus {
  state: WorkerState;
  pesan: string | null;
  akun: WorkerAkun[];
}

export function checkWorker(): Promise<WorkerStatus> {
  return invoke<WorkerStatus>("worker_check");
}

/** Kirim token Halaman (yang sudah tersimpan di komputer ini) ke Worker. Mengembalikan username Instagram. */
export function syncInstagram(accountId: string, pageId: string, igId: string): Promise<string> {
  return invoke<string>("instagram_sync", { accountId, pageId, igId });
}

export type JobState = "terjadwal" | "menyiapkan" | "diunggah" | "siap" | "menerbitkan" | "terbit" | "gagal";

export interface IgJob {
  id: string;
  state: JobState;
  publishAt: string;
  error: string | null;
  permalink: string | null;
  mediaId: string | null;
}

export function instagramJobs(folder: string): Promise<IgJob[]> {
  return invoke<IgJob[]>("instagram_jobs", { folder });
}

/** Batalkan tugas yang belum terbit untuk video ini. Mengembalikan jumlah yang dibatalkan. */
export function cancelInstagram(accountId: string, folder: string): Promise<number> {
  return invoke<number>("instagram_cancel", { accountId, folder });
}

export interface IgScheduleInput {
  config: R2Config;
  accountId: string;
  igId: string;
  folder: string;
  mp4: Mp4Info;
  caption: string;
  /** YYYY-MM-DD dan HH:MM, zona WIB */
  tanggal: string;
  jam: string;
  shareToFeed: boolean;
  terjadwalPada: string;
  ubahTanggal: boolean;
  ubahJam: boolean;
  jamKhusus: string | null;
}

export interface IgScheduleResult {
  jobId: string;
  publishAt: string;
  manifestTersimpan: boolean;
  peringatan: string[];
}

export function scheduleInstagram(input: IgScheduleInput): Promise<IgScheduleResult> {
  return invoke<IgScheduleResult>("instagram_schedule", { request: input });
}

export function igCaptionProblem(caption: string): string | null {
  if (!caption.trim()) return "Caption kosong.";
  if ([...caption].length > 2200) return "Caption Instagram maksimal 2.200 karakter.";
  return null;
}

/** Instagram lewat Worker: jadwal lebih dari 5 menit dan kurang dari 60 hari (sama dengan sisi Rust). */
export const IG_MIN_LEAD_SECONDS = 5 * 60;
export const IG_MAX_LEAD_SECONDS = 59 * 86400;

export function igScheduleProblem(tanggal: string, jam: string, now: Date = new Date()): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(tanggal)) return "Tanggal belum diisi.";
  if (!/^\d{2}:\d{2}$/.test(jam)) return "Jam belum diisi.";
  const at = Date.parse(`${tanggal}T${jam}:00+07:00`);
  if (Number.isNaN(at)) return "Tanggal atau jam tidak valid.";
  if (at < now.getTime() + IG_MIN_LEAD_SECONDS * 1000) return "Jadwal Instagram harus lebih dari 5 menit dari sekarang.";
  if (at > now.getTime() + IG_MAX_LEAD_SECONDS * 1000) return "Worker hanya menerima jadwal kurang dari 60 hari ke depan.";
  return null;
}

export function jobStateText(job: IgJob): string {
  switch (job.state) {
    case "terjadwal":
      return "Menunggu jam rilis";
    case "menyiapkan":
    case "diunggah":
      return "Worker menyiapkan video";
    case "siap":
      return "Siap, menunggu jam rilis";
    case "menerbitkan":
      return "Sedang diterbitkan";
    case "terbit":
      return "Sudah terbit di Instagram";
    default:
      return job.error ? `Gagal: ${job.error}` : "Gagal";
  }
}
