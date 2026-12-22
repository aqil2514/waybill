// Mesin penjadwal: dipanggil tiap menit oleh cron.
// terjadwal -> menyiapkan -> diunggah -> siap -> menerbitkan -> terbit | gagal
import { open } from "./crypto";
import * as ig from "./graph";
import { GraphError } from "./graph";

export interface Env {
  DB: D1Database;
  BUCKET: R2Bucket;
  API_KEY: string;
  TOKEN_SECRET: string;
}

export interface JobRow {
  id: string;
  ig_id: string;
  folder: string;
  video_key: string;
  caption: string;
  share_to_feed: number;
  publish_at: number;
  state: string;
  container_id: string | null;
  media_id: string | null;
  permalink: string | null;
  error: string | null;
  attempts: number;
  pub_attempts: number;
  created_at: number;
  updated_at: number;
}

const MIN = 60_000;
const PREPARE_AHEAD = 10 * MIN; // mulai menyiapkan 10 menit sebelum jam rilis
const TOO_LATE = 60 * MIN; // lewat dari ini, jangan terbitkan lagi (jadwal sudah basi)
const LOCK_STALE = 20 * MIN;
const UPLOADED_TIMEOUT = 30 * MIN;
const MAX_TRIES = 3;
const PLATFORM = "instagram-reels";

async function setState(env: Env, id: string, from: string, to: string, extra: Record<string, string | number | null> = {}): Promise<boolean> {
  const cols = Object.keys(extra);
  const sql = `UPDATE jobs SET state=?, updated_at=?${cols.map((c) => `, ${c}=?`).join("")} WHERE id=? AND state=?`;
  const r = await env.DB.prepare(sql)
    .bind(to, Date.now(), ...cols.map((c) => extra[c]), id, from)
    .run();
  return r.meta.changes > 0;
}

async function tokenFor(env: Env, igId: string): Promise<string> {
  const row = await env.DB.prepare("SELECT token_enc, status FROM tokens WHERE ig_id=?").bind(igId).first<{ token_enc: string; status: string }>();
  if (!row) throw new GraphError("Token akun Instagram ini belum dikirim dari Waybill.", 190, 0);
  if (row.status !== "ok") throw new GraphError("Perlu login ulang di Waybill (token kedaluwarsa).", 190, 0);
  return open(env.TOKEN_SECRET, row.token_enc);
}

async function markTokenExpired(env: Env, igId: string): Promise<void> {
  await env.DB.prepare("UPDATE tokens SET status='kedaluwarsa', updated_at=? WHERE ig_id=?").bind(Date.now(), igId).run();
}

function message(e: unknown): string {
  if (e instanceof GraphError) return e.tokenExpired ? "Perlu login ulang di Waybill (token Instagram kedaluwarsa)." : e.message;
  return e instanceof Error ? e.message.slice(0, 300) : "Galat tidak dikenal.";
}

/** Gagal permanen untuk tugas ini. `from` dicek supaya tugas yang sudah dibatalkan tidak hidup lagi. */
async function fail(env: Env, job: JobRow, from: string, e: unknown): Promise<void> {
  if (e instanceof GraphError && e.tokenExpired) await markTokenExpired(env, job.ig_id);
  await setState(env, job.id, from, "gagal", { error: message(e) });
  console.warn(`tugas ${job.id} gagal: ${message(e)}`);
}

// ---------- persiapan (buat container + unggah video) ----------

async function prepare(env: Env, job: JobRow): Promise<void> {
  const locked = await env.DB.prepare("UPDATE jobs SET state='menyiapkan', updated_at=?, attempts=attempts+1, error=NULL WHERE id=? AND state='terjadwal'")
    .bind(Date.now(), job.id)
    .run();
  if (!locked.meta.changes) return;
  try {
    const token = await tokenFor(env, job.ig_id);
    const obj = await env.BUCKET.get(job.video_key);
    if (!obj) {
      await setState(env, job.id, "menyiapkan", "gagal", { error: "Video tidak ditemukan di bucket." });
      return;
    }
    const c = await ig.createContainer(job.ig_id, token, job.caption, job.share_to_feed === 1);
    await env.DB.prepare("UPDATE jobs SET container_id=? WHERE id=? AND state='menyiapkan'").bind(c.id, job.id).run();
    await ig.uploadVideo(c.uri, token, obj.body, obj.size);
    if (!(await setState(env, job.id, "menyiapkan", "diunggah", { container_id: c.id }))) return;
    // Biasanya Instagram selesai memproses dalam beberapa detik; tunggu sebentar di sini.
    for (let i = 0; i < 12; i++) {
      await new Promise((r) => setTimeout(r, 5000));
      if ((await checkContainer(env, { ...job, container_id: c.id }, token)) !== "wait") return;
    }
  } catch (e) {
    if (e instanceof GraphError && e.tokenExpired) return fail(env, job, "menyiapkan", e);
    if (job.attempts + 1 >= MAX_TRIES) return fail(env, job, "menyiapkan", e);
    // Coba lagi di menit berikutnya.
    await setState(env, job.id, "menyiapkan", "terjadwal", { error: message(e) });
  }
}

/** Periksa container yang sudah diunggah. Hasil: "wait" (belum selesai) atau "done" (sudah ada keputusan). */
async function checkContainer(env: Env, job: JobRow, token?: string): Promise<"wait" | "done"> {
  try {
    const t = token ?? (await tokenFor(env, job.ig_id));
    const s = await ig.containerStatus(job.container_id as string, t);
    if (s.code === "FINISHED") {
      await setState(env, job.id, "diunggah", "siap");
      return "done";
    }
    if (s.code === "ERROR" || s.code === "EXPIRED") {
      await setState(env, job.id, "diunggah", "gagal", { error: `Instagram menolak video (${s.code}). ${s.detail}`.slice(0, 300) });
      return "done";
    }
    return "wait";
  } catch (e) {
    await fail(env, job, "diunggah", e);
    return "done";
  }
}

// ---------- terbit ----------

async function publishJob(env: Env, job: JobRow): Promise<void> {
  const locked = await setState(env, job.id, "siap", "menerbitkan");
  if (!locked) return;
  try {
    const token = await tokenFor(env, job.ig_id);
    const mediaId = await ig.publish(job.ig_id, token, job.container_id as string);
    const link = await ig.permalink(mediaId, token);
    await setState(env, job.id, "menerbitkan", "terbit", { media_id: mediaId, permalink: link, error: null });
    try {
      await writeManifest(env, job, mediaId, link);
    } catch (e) {
      console.warn(`tugas ${job.id}: manifest belum bisa ditulis (${message(e)})`);
    }
  } catch (e) {
    if (e instanceof GraphError && e.tokenExpired) return fail(env, job, "menerbitkan", e);
    if (job.pub_attempts + 1 >= MAX_TRIES) return fail(env, job, "menerbitkan", e);
    await env.DB.prepare("UPDATE jobs SET state='siap', pub_attempts=pub_attempts+1, error=?, updated_at=? WHERE id=? AND state='menerbitkan'")
      .bind(message(e), Date.now(), job.id)
      .run();
  }
}

/** Catat hasil di manifest.json dengan ETag, supaya perubahan Waybill di waktu yang sama tidak tertimpa. */
async function writeManifest(env: Env, job: JobRow, mediaId: string, link: string | null): Promise<void> {
  const key = `${job.folder}manifest.json`;
  for (let i = 0; i < 4; i++) {
    const cur = await env.BUCKET.get(key);
    if (!cur) throw new Error("manifest.json tidak ditemukan.");
    const json = (await cur.json()) as Record<string, any>;
    if (!json || typeof json !== "object" || Array.isArray(json)) throw new Error("manifest.json bukan objek.");
    if (!json.status || typeof json.status !== "object") json.status = {};
    const entry = json.status[PLATFORM] && typeof json.status[PLATFORM] === "object" ? json.status[PLATFORM] : {};
    entry.terjadwal_pada ??= new Date(job.created_at).toISOString();
    entry.via = "worker";
    entry.id = mediaId;
    if (link) entry.url = link;
    entry.terbit_pada = new Date().toISOString();
    json.status[PLATFORM] = entry;
    const put = await env.BUCKET.put(key, JSON.stringify(json, null, 2) + "\n", {
      httpMetadata: { contentType: "application/json" },
      onlyIf: { etagMatches: cur.etag },
    });
    if (put) return;
  }
  throw new Error("manifest.json berubah terus, penulisan dibatalkan.");
}

// ---------- tik cron ----------

export async function tick(env: Env): Promise<void> {
  const now = Date.now();

  // Kunci yang tersangkut (Worker mati di tengah jalan).
  await env.DB.prepare("UPDATE jobs SET state='terjadwal', updated_at=? WHERE state='menyiapkan' AND updated_at<? AND attempts<?")
    .bind(now, now - LOCK_STALE, MAX_TRIES)
    .run();
  await env.DB.prepare("UPDATE jobs SET state='gagal', error='Persiapan tersangkut berulang kali.', updated_at=? WHERE state='menyiapkan' AND updated_at<?")
    .bind(now, now - LOCK_STALE)
    .run();
  // Status penerbitan tidak pasti: jangan diulang otomatis, nanti terbit ganda.
  await env.DB.prepare("UPDATE jobs SET state='gagal', error='Hasil penerbitan tidak pasti. Cek akun Instagram sebelum menjadwalkan ulang.', updated_at=? WHERE state='menerbitkan' AND updated_at<?")
    .bind(now, now - LOCK_STALE)
    .run();

  // Jadwal yang sudah basi tidak diterbitkan.
  await env.DB.prepare("UPDATE jobs SET state='gagal', error='Terlewat: Worker tidak sempat menerbitkan sebelum batas waktu.', updated_at=? WHERE state IN ('terjadwal','diunggah','siap') AND publish_at<?")
    .bind(now, now - TOO_LATE)
    .run();

  // Container yang menunggu terlalu lama.
  await env.DB.prepare("UPDATE jobs SET state='gagal', error='Instagram terlalu lama memproses video.', updated_at=? WHERE state='diunggah' AND updated_at<?")
    .bind(now, now - UPLOADED_TIMEOUT)
    .run();

  const rows = async (sql: string, ...b: number[]) => (await env.DB.prepare(sql).bind(...b).all<JobRow>()).results;

  for (const job of await rows("SELECT * FROM jobs WHERE state='diunggah' LIMIT 20")) await checkContainer(env, job);
  for (const job of await rows("SELECT * FROM jobs WHERE state='siap' AND publish_at<=? ORDER BY publish_at LIMIT 20", now)) await publishJob(env, job);
  for (const job of await rows("SELECT * FROM jobs WHERE state='terjadwal' AND publish_at<=? ORDER BY publish_at LIMIT 5", now + PREPARE_AHEAD)) await prepare(env, job);

  // Setelah persiapan selesai di tik yang sama, terbitkan yang sudah waktunya.
  for (const job of await rows("SELECT * FROM jobs WHERE state='siap' AND publish_at<=? ORDER BY publish_at LIMIT 20", Date.now())) await publishJob(env, job);

  // Bersih-bersih riwayat lama (90 hari).
  await env.DB.prepare("DELETE FROM jobs WHERE state IN ('terbit','gagal') AND updated_at<?").bind(now - 90 * 24 * 60 * MIN).run();
}
