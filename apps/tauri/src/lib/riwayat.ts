// Logika murni Riwayat: video yang sudah ditandai terjadwal, statusnya terhadap waktu sekarang,
// dan ringkasan untuk panel samping. Semua dihitung dari hasil pemindaian manifest (tanpa data tambahan).

import { fromIso, slotsOf, videoKey } from "./kalender";
import type { VideoItem } from "./scan";
import type { Account, PlatformKey } from "./settings";

/** Berapa hari setelah ditandai sebuah MP4 dianggap layak dibersihkan dari R2 (F14). */
export const CLEANUP_DAYS = 14;
export const R2_FREE_BYTES = 10 * 1024 * 1024 * 1024;

export type RiwayatStatus = "soon" | "live" | "late" | "undated";

export interface RiwayatPlatform {
  key: PlatformKey;
  platform: string;
  marked: boolean;
  /** Sudah lewat jam rilisnya (butuh tanggal rilis). */
  aired: boolean;
  /** Lewat jam rilis tapi belum ditandai. */
  late: boolean;
  url: string | null;
}

export interface RiwayatEntry {
  video: VideoItem;
  /** Waktu ditandai terbaru di antara platformnya. */
  markedAt: Date;
  platforms: RiwayatPlatform[];
  status: RiwayatStatus;
  /** Ada platform yang sudah tayang dan sudah ditandai tapi belum punya URL. */
  missingUrl: boolean;
}

/** Waktu rilis satu platform: tanggal video + jam efektif. Null kalau video belum bertanggal. */
export function releaseAt(video: VideoItem, time: string | undefined): Date | null {
  if (!video.tanggalRilis) return null;
  const d = fromIso(video.tanggalRilis);
  const [h, m] = (time ?? "23:59").split(":").map(Number);
  d.setHours(Number.isFinite(h) ? h : 23, Number.isFinite(m) ? m : 59, 0, 0);
  return d;
}

export function platformsOf(video: VideoItem, account: Account | undefined, now: Date): RiwayatPlatform[] {
  return slotsOf(video, account).map((slot) => {
    const marked = slot.state.state === "terjadwal";
    const at = releaseAt(video, slot.time);
    const aired = at !== null && at.getTime() <= now.getTime();
    return {
      key: slot.key,
      platform: slot.state.platform,
      marked,
      aired,
      late: aired && !marked,
      url: slot.state.url,
    };
  });
}

function statusOf(video: VideoItem, platforms: RiwayatPlatform[]): RiwayatStatus {
  if (platforms.some((p) => p.late)) return "late";
  if (!video.tanggalRilis) return "undated";
  const marked = platforms.filter((p) => p.marked);
  return marked.length > 0 && marked.every((p) => p.aired) ? "live" : "soon";
}

/** Semua video yang punya minimal satu platform ditandai terjadwal, terbaru di atas. */
export function buildEntries(videos: VideoItem[], accounts: Account[], now: Date): RiwayatEntry[] {
  const out: RiwayatEntry[] = [];
  for (const video of videos) {
    const marks = video.platforms
      .map((p) => (p.state === "terjadwal" && p.terjadwalPada ? new Date(p.terjadwalPada) : null))
      .filter((d): d is Date => d !== null && !Number.isNaN(d.getTime()));
    if (marks.length === 0) continue;
    const platforms = platformsOf(video, accounts.find((a) => a.id === video.accountId), now);
    out.push({
      video,
      markedAt: new Date(Math.max(...marks.map((d) => d.getTime()))),
      platforms,
      status: statusOf(video, platforms),
      missingUrl: platforms.some((p) => p.marked && p.aired && !p.url),
    });
  }
  return out.sort((a, b) => b.markedAt.getTime() - a.markedAt.getTime());
}

/** Video yang sudah lewat jam rilis di sebuah platform tapi platform itu belum ditandai (termasuk yang belum pernah ditandai sama sekali). */
export function findLate(videos: VideoItem[], accounts: Account[], now: Date): { video: VideoItem; platforms: PlatformKey[] }[] {
  const out: { video: VideoItem; platforms: PlatformKey[] }[] = [];
  for (const video of videos) {
    const late = platformsOf(video, accounts.find((a) => a.id === video.accountId), now)
      .filter((p) => p.late)
      .map((p) => p.key);
    if (late.length > 0) out.push({ video, platforms: late });
  }
  return out.sort((a, b) => (a.video.tanggalRilis ?? "").localeCompare(b.video.tanggalRilis ?? ""));
}

export type Period = "bulan-ini" | "bulan-lalu" | "semua";

export function inPeriod(date: Date, period: Period, now: Date): boolean {
  if (period === "semua") return true;
  const ref = period === "bulan-ini" ? now : new Date(now.getFullYear(), now.getMonth() - 1, 1);
  return date.getFullYear() === ref.getFullYear() && date.getMonth() === ref.getMonth();
}

const DAY_FULL = ["Minggu", "Senin", "Selasa", "Rabu", "Kamis", "Jumat", "Sabtu"];
const MONTH_SHORT = ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agu", "Sep", "Okt", "Nov", "Des"];

/** Kunci grup per hari lokal ("2026-12-21") dan labelnya ("Hari ini · Senin 21 Des"). */
export function dayGroup(d: Date, now: Date): { key: string; label: string } {
  const p = (n: number) => String(n).padStart(2, "0");
  const key = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  const base = `${DAY_FULL[d.getDay()]} ${d.getDate()} ${MONTH_SHORT[d.getMonth()]}`;
  const sameDay = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
  return { key, label: sameDay ? `Hari ini · ${base}` : base };
}

export const clock = (d: Date) => `${String(d.getHours()).padStart(2, "0")}.${String(d.getMinutes()).padStart(2, "0")}`;

export interface Cleanup {
  count: number;
  bytes: number;
}

/** MP4 yang platformnya semua sudah ditandai dan penandaan terakhirnya lebih dari CLEANUP_DAYS hari lalu. */
export function cleanupCandidates(videos: VideoItem[], now: Date): Cleanup {
  const limit = now.getTime() - CLEANUP_DAYS * 86400000;
  let count = 0;
  let bytes = 0;
  for (const v of videos) {
    if (!v.mp4 || v.platforms.length === 0 || !v.platforms.every((p) => p.state === "terjadwal")) continue;
    const last = Math.max(...v.platforms.map((p) => (p.terjadwalPada ? new Date(p.terjadwalPada).getTime() : now.getTime())));
    if (last <= limit) {
      count += 1;
      bytes += v.mp4.bytes;
    }
  }
  return { count, bytes };
}

export const formatBytes = (n: number) =>
  n >= 1073741824 ? `${(n / 1073741824).toFixed(1).replace(".", ",")} GB` : `${(n / 1048576).toFixed(n >= 104857600 ? 0 : 1).replace(".", ",")} MB`;

export { videoKey };
