// Logika murni untuk Kalender: tanggal, jam per platform, dan deteksi slot kembar (F11).

import { CAPTION_KEY, PLATFORMS, type Account, type PlatformKey } from "./settings";
import type { PlatformState, VideoItem } from "./scan";

export const DAY_NAMES = ["SEN", "SEL", "RAB", "KAM", "JUM", "SAB", "MIN"];
export const MONTH_NAMES = ["JAN", "FEB", "MAR", "APR", "MEI", "JUN", "JUL", "AGU", "SEP", "OKT", "NOV", "DES"];

const UI_KEY_BY_CAPTION: Record<string, PlatformKey> = Object.fromEntries(
  PLATFORMS.map((k) => [CAPTION_KEY[k], k]),
) as Record<string, PlatformKey>;

export function uiKey(platform: string): PlatformKey | null {
  return UI_KEY_BY_CAPTION[platform] ?? null;
}

const pad = (n: number) => String(n).padStart(2, "0");

/** Tanggal lokal -> "YYYY-MM-DD". */
export function toIso(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function fromIso(s: string): Date {
  const [y, m, d] = s.split("-").map(Number);
  return new Date(y, m - 1, d);
}

export function addDays(d: Date, n: number): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
}

/** Senin pada minggu yang memuat `d`. */
export function mondayOf(d: Date): Date {
  const offset = (d.getDay() + 6) % 7;
  return addDays(d, -offset);
}

/** Nomor minggu ISO. */
export function isoWeek(d: Date): number {
  const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  const day = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(t.getUTCFullYear(), 0, 1));
  return Math.ceil(((t.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
}

/** "21-27 DES 2026" atau "28 DES - 3 JAN 2027" */
export function weekLabel(monday: Date): string {
  const end = addDays(monday, 6);
  if (monday.getMonth() === end.getMonth()) {
    return `${monday.getDate()}–${end.getDate()} ${MONTH_NAMES[end.getMonth()]} ${end.getFullYear()}`;
  }
  return `${monday.getDate()} ${MONTH_NAMES[monday.getMonth()]} – ${end.getDate()} ${MONTH_NAMES[end.getMonth()]} ${end.getFullYear()}`;
}

/** "2026-12-26" -> "26 DES" */
export function shortDate(iso: string): string {
  const d = fromIso(iso);
  return `${d.getDate()} ${MONTH_NAMES[d.getMonth()]}`;
}

/** "19:00" -> "19.00" */
export function showTime(t: string | undefined | null): string {
  return t ? t.replace(":", ".") : "";
}

export interface PlatformSlot {
  key: PlatformKey;
  state: PlatformState;
  /** Jam rilis efektif: jam khusus video, kalau tidak ada jam bawaan akun. */
  time: string | undefined;
}

/** Platform aktif video ini (urut YT, IG, TT, FB) beserta jam efektifnya. */
export function slotsOf(video: VideoItem, account: Account | undefined): PlatformSlot[] {
  const out: PlatformSlot[] = [];
  for (const state of video.platforms) {
    const key = uiKey(state.platform);
    if (!key) continue;
    out.push({ key, state, time: state.jam ?? account?.platforms[key] });
  }
  return out.sort((a, b) => PLATFORMS.indexOf(a.key) - PLATFORMS.indexOf(b.key));
}

/** Jam yang dipajang di kartu: yang paling awal di antara platformnya. */
export function cardTime(video: VideoItem, account: Account | undefined): string | undefined {
  const times = slotsOf(video, account)
    .map((s) => s.time)
    .filter((t): t is string => Boolean(t))
    .sort();
  return times[0];
}

export type VideoStatus = "kurang" | "terjadwal" | "siap";

export function statusOf(video: VideoItem): VideoStatus {
  if (!video.lengkap) return "kurang";
  const states = video.platforms.map((p) => p.state);
  return states.length > 0 && states.every((s) => s === "terjadwal") ? "terjadwal" : "siap";
}

export interface SlotConflict {
  videoIds: Set<string>;
  /** Pesan per video id, contoh: "Slot sama: YT, TT 12.00" */
  notes: Map<string, string>;
  /** Satu baris per slot kembar untuk banner. */
  summaries: string[];
}

export const videoKey = (v: Pick<VideoItem, "accountId" | "id">) => `${v.accountId}/${v.id}`;

/**
 * F11: peringatan hanya untuk slot yang persis sama (akun + platform + tanggal + jam).
 * Dua video sehari dengan jam berbeda, atau jam sama di platform berbeda, bukan kembar.
 */
export function findConflicts(videos: VideoItem[], accounts: Account[]): SlotConflict {
  const bySlot = new Map<string, { video: VideoItem; key: PlatformKey; time: string }[]>();
  for (const video of videos) {
    if (!video.tanggalRilis) continue;
    const account = accounts.find((a) => a.id === video.accountId);
    for (const slot of slotsOf(video, account)) {
      if (!slot.time || slot.state.state === "terjadwal") continue;
      const k = [video.accountId, slot.key, video.tanggalRilis, slot.time].join("|");
      const list = bySlot.get(k) ?? [];
      list.push({ video, key: slot.key, time: slot.time });
      bySlot.set(k, list);
    }
  }

  const result: SlotConflict = { videoIds: new Set(), notes: new Map(), summaries: [] };
  const perVideo = new Map<string, Map<string, PlatformKey[]>>();
  for (const list of bySlot.values()) {
    if (list.length < 2) continue;
    const first = list[0];
    result.summaries.push(
      `slot sama ${shortDate(first.video.tanggalRilis as string)} ${showTime(first.time)} (${first.key}, ${accountName(accounts, first.video.accountId)})`,
    );
    for (const { video, key, time } of list) {
      const id = videoKey(video);
      result.videoIds.add(id);
      const times = perVideo.get(id) ?? new Map<string, PlatformKey[]>();
      times.set(time, [...(times.get(time) ?? []), key]);
      perVideo.set(id, times);
    }
  }
  for (const [id, times] of perVideo) {
    const text = [...times].map(([time, keys]) => `${keys.join(", ")} ${showTime(time)}`).join(" · ");
    result.notes.set(id, `Slot sama: ${text}`);
  }
  return result;
}

function accountName(accounts: Account[], id: string): string {
  return accounts.find((a) => a.id === id)?.name ?? id;
}
