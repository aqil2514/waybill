// Log kirim lokal (F23). Penulisan dilakukan di sisi Rust (sendlog.rs); modul ini hanya membaca,
// membuka folder, dan menghapus. Log tidak memuat token atau alamat sesi unggah.

import { invoke } from "@tauri-apps/api/core";

export interface SendLogEntry {
  waktu: string;
  akun: string;
  platform: string;
  peristiwa: string;
  tahap?: string;
  hasil: "ok" | "peringatan" | "gagal";
  folder?: string;
  videoId?: string;
  pesan?: string;
}

export interface SendLogSummary {
  folder: string;
  total: number;
  ukuranByte: number;
  entri: SendLogEntry[];
}

export function readSendLog(limit: number): Promise<SendLogSummary> {
  return invoke<SendLogSummary>("sendlog_baca", { limit });
}

export function openSendLogFolder(): Promise<void> {
  return invoke<void>("sendlog_buka_folder");
}

export function clearSendLog(): Promise<void> {
  return invoke<void>("sendlog_hapus");
}

const PERISTIWA: Record<string, string> = {
  mulai: "Mulai kirim",
  diterima: "YouTube menerima video",
  selesai: "Selesai",
  gagal: "Gagal",
  sambung: "Sambung akun",
  putus: "Putus akun",
};

export function peristiwaText(e: SendLogEntry): string {
  const base = PERISTIWA[e.peristiwa] ?? e.peristiwa;
  return e.tahap ? `${base} (${e.tahap})` : base;
}

/** "2026-12-22T14:03:09+07:00" jadi "22 Des 14.03". */
export function waktuLog(waktu: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(waktu);
  if (!m) return waktu;
  const bulan = ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agu", "Sep", "Okt", "Nov", "Des"];
  return `${Number(m[3])} ${bulan[Number(m[2]) - 1] ?? m[2]} ${m[4]}.${m[5]}`;
}

export function ukuranText(byte: number): string {
  if (byte < 1024) return `${byte} B`;
  if (byte < 1024 * 1024) return `${(byte / 1024).toFixed(1)} KB`;
  return `${(byte / 1024 / 1024).toFixed(1)} MB`;
}
