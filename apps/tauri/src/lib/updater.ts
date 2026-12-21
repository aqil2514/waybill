// Pembaruan otomatis: memeriksa rilis terbaru di GitHub (alamat dan kunci publik ada di tauri.conf.json),
// mengunduh dan memasangnya, lalu membuka Waybill lagi. Pemasangan hanya setelah pengguna menekan tombol.

import { getVersion } from "@tauri-apps/api/app";
import { relaunch } from "@tauri-apps/plugin-process";
import { check, type Update } from "@tauri-apps/plugin-updater";

export type { Update };

export const appVersion = (): Promise<string> => getVersion();

/** Versi baru kalau ada, null kalau sudah terbaru. Melempar galat kalau tidak bisa memeriksa. */
export const checkForUpdate = (): Promise<Update | null> => check();

/** Unduh dan pasang. `onProgress` menerima persen (0-100) atau null kalau ukurannya tidak diketahui. */
export async function installUpdate(update: Update, onProgress: (percent: number | null) => void): Promise<void> {
  let total = 0;
  let done = 0;
  await update.downloadAndInstall((event) => {
    if (event.event === "Started") {
      total = event.data.contentLength ?? 0;
      onProgress(total ? 0 : null);
    } else if (event.event === "Progress") {
      done += event.data.chunkLength;
      onProgress(total ? Math.min(100, Math.round((done / total) * 100)) : null);
    }
  });
  await relaunch();
}

export function updateError(e: unknown): string {
  const text = typeof e === "string" ? e : e instanceof Error ? e.message : "";
  if (/404|not found|release json|valid release/i.test(text)) return "Belum ada rilis yang bisa diperiksa.";
  if (/network|dns|connect|timed? ?out|request/i.test(text)) return "Tidak bisa terhubung ke internet.";
  return text || "Pemeriksaan pembaruan gagal.";
}
