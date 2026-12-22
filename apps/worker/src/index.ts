// Waybill Worker: API kecil untuk Waybill + cron penjadwal Reels Instagram.
// Semua rute (kecuali /health) wajib header `Authorization: Bearer <API_KEY>`.
import { safeEqual, seal } from "./crypto";
import * as ig from "./graph";
import { GraphError } from "./graph";
import { tick, type Env, type JobRow } from "./jobs";

const MAX_BYTES = 300 * 1024 * 1024; // batas Reels lewat API
const MAX_CAPTION = 2200;
const MAX_AHEAD = 60 * 24 * 60 * 60 * 1000;

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
}

function str(v: unknown, name: string, max = 500): string {
  if (typeof v !== "string" || !v.trim() || v.length > max) throw new HttpError(400, `Isian "${name}" tidak valid.`);
  return v;
}

function jobOut(r: JobRow) {
  return {
    id: r.id,
    igId: r.ig_id,
    folder: r.folder,
    videoKey: r.video_key,
    caption: r.caption,
    shareToFeed: r.share_to_feed === 1,
    publishAt: new Date(r.publish_at).toISOString(),
    state: r.state,
    mediaId: r.media_id,
    permalink: r.permalink,
    error: r.error,
    updatedAt: new Date(r.updated_at).toISOString(),
  };
}

async function body(req: Request): Promise<Record<string, unknown>> {
  try {
    const v = (await req.json()) as unknown;
    if (v && typeof v === "object" && !Array.isArray(v)) return v as Record<string, unknown>;
  } catch {
    /* jatuh ke galat di bawah */
  }
  throw new HttpError(400, "Isi permintaan harus JSON objek.");
}

async function putToken(env: Env, req: Request): Promise<Response> {
  const b = await body(req);
  const igId = str(b.igId, "igId", 40);
  const token = str(b.token, "token", 1000);
  const pageId = typeof b.pageId === "string" ? b.pageId.slice(0, 40) : null;
  // Pastikan token memang bisa dipakai untuk akun ini sebelum disimpan.
  let username: string;
  try {
    username = await ig.igUsername(igId, token);
  } catch (e) {
    throw new HttpError(400, e instanceof GraphError ? `Token ditolak Instagram: ${e.message}` : "Token tidak bisa diperiksa.");
  }
  await env.DB.prepare(
    "INSERT INTO tokens (ig_id, username, page_id, token_enc, status, updated_at) VALUES (?,?,?,?, 'ok', ?) " +
      "ON CONFLICT(ig_id) DO UPDATE SET username=excluded.username, page_id=excluded.page_id, token_enc=excluded.token_enc, status='ok', updated_at=excluded.updated_at",
  )
    .bind(igId, username, pageId, await seal(env.TOKEN_SECRET, token), Date.now())
    .run();
  return json({ igId, username, status: "ok" });
}

async function listTokens(env: Env): Promise<Response> {
  const rows = await env.DB.prepare("SELECT ig_id, username, page_id, status, updated_at FROM tokens ORDER BY ig_id").all<Record<string, unknown>>();
  return json(
    rows.results.map((r) => ({ igId: r.ig_id, username: r.username, pageId: r.page_id, status: r.status, updatedAt: new Date(Number(r.updated_at)).toISOString() })),
  );
}

async function createJob(env: Env, req: Request): Promise<Response> {
  const b = await body(req);
  const igId = str(b.igId, "igId", 40);
  const folder = str(b.folder, "folder", 300);
  const videoKey = str(b.videoKey, "videoKey", 400);
  const caption = typeof b.caption === "string" ? b.caption : "";
  const shareToFeed = b.shareToFeed !== false;
  const publishAt = Date.parse(str(b.publishAt, "publishAt", 40));

  if (!folder.endsWith("/") || folder.startsWith("/") || folder.includes("..") || folder.includes("\\")) throw new HttpError(400, "Jalur folder tidak valid.");
  if (!videoKey.startsWith(folder) || videoKey.includes("..") || !/\.(mp4|mov)$/i.test(videoKey)) throw new HttpError(400, "Berkas video tidak valid.");
  if (caption.length > MAX_CAPTION) throw new HttpError(400, `Caption terlalu panjang (maks ${MAX_CAPTION} karakter).`);
  if (!Number.isFinite(publishAt)) throw new HttpError(400, "Waktu rilis tidak valid.");
  const now = Date.now();
  if (publishAt < now + 2 * 60_000) throw new HttpError(400, "Waktu rilis minimal 2 menit dari sekarang.");
  if (publishAt > now + MAX_AHEAD) throw new HttpError(400, "Waktu rilis terlalu jauh (maks 60 hari).");

  const tok = await env.DB.prepare("SELECT status FROM tokens WHERE ig_id=?").bind(igId).first<{ status: string }>();
  if (!tok) throw new HttpError(400, "Akun Instagram ini belum tersambung ke Worker. Sambungkan lagi di Pengaturan Waybill.");
  if (tok.status !== "ok") throw new HttpError(400, "Token Instagram kedaluwarsa. Login ulang di Pengaturan Waybill.");

  const head = await env.BUCKET.head(videoKey);
  if (!head) throw new HttpError(400, "Video tidak ditemukan di bucket.");
  if (head.size > MAX_BYTES) throw new HttpError(400, "Video lebih dari 300 MB, melebihi batas Reels Instagram.");

  const dup = await env.DB.prepare("SELECT id FROM jobs WHERE folder=? AND ig_id=? AND state NOT IN ('terbit','gagal') LIMIT 1").bind(folder, igId).first();
  if (dup) throw new HttpError(409, "Video ini sudah punya jadwal Instagram yang masih aktif. Batalkan dulu kalau mau mengubahnya.");

  const id = crypto.randomUUID();
  await env.DB.prepare(
    "INSERT INTO jobs (id, ig_id, folder, video_key, caption, share_to_feed, publish_at, state, created_at, updated_at) VALUES (?,?,?,?,?,?,?, 'terjadwal', ?, ?)",
  )
    .bind(id, igId, folder, videoKey, caption, shareToFeed ? 1 : 0, publishAt, now, now)
    .run();
  const row = await env.DB.prepare("SELECT * FROM jobs WHERE id=?").bind(id).first<JobRow>();
  return json(jobOut(row as JobRow), 201);
}

async function listJobs(env: Env, url: URL): Promise<Response> {
  const folder = url.searchParams.get("folder");
  const rows = folder
    ? await env.DB.prepare("SELECT * FROM jobs WHERE folder=? ORDER BY publish_at DESC LIMIT 50").bind(folder).all<JobRow>()
    : await env.DB.prepare("SELECT * FROM jobs ORDER BY publish_at DESC LIMIT 200").all<JobRow>();
  return json(rows.results.map(jobOut));
}

async function deleteJob(env: Env, id: string): Promise<Response> {
  const r = await env.DB.prepare("DELETE FROM jobs WHERE id=? AND state NOT IN ('menerbitkan')").bind(id).run();
  if (r.meta.changes > 0) return json({ id, dihapus: true });
  const row = await env.DB.prepare("SELECT state FROM jobs WHERE id=?").bind(id).first<{ state: string }>();
  if (!row) throw new HttpError(404, "Tugas tidak ditemukan.");
  throw new HttpError(409, "Reel sedang diterbitkan sekarang, tidak bisa dibatalkan.");
}

async function handle(req: Request, env: Env): Promise<Response> {
  const url = new URL(req.url);
  const path = url.pathname.replace(/\/+$/, "") || "/";
  if (path === "/health" && req.method === "GET") return json({ ok: true, layanan: "waybill-worker" });

  const given = /^Bearer (.+)$/.exec(req.headers.get("authorization") ?? "")?.[1] ?? "";
  if (!env.API_KEY || !given || !(await safeEqual(given, env.API_KEY))) throw new HttpError(401, "Kunci API salah atau belum diisi.");

  if (path === "/tokens" && req.method === "PUT") return putToken(env, req);
  if (path === "/tokens" && req.method === "GET") return listTokens(env);
  if (path === "/jobs" && req.method === "POST") return createJob(env, req);
  if (path === "/jobs" && req.method === "GET") return listJobs(env, url);
  const m = /^\/jobs\/([0-9a-f-]{36})$/.exec(path);
  if (m && req.method === "DELETE") return deleteJob(env, m[1]);
  throw new HttpError(404, "Rute tidak ditemukan.");
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    try {
      return await handle(req, env);
    } catch (e) {
      if (e instanceof HttpError) return json({ galat: e.message }, e.status);
      console.error("galat tak terduga:", e instanceof Error ? e.message : "?");
      return json({ galat: "Galat di Worker." }, 500);
    }
  },
  async scheduled(_event: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(
      tick(env).catch((e) => {
        console.error("tik cron gagal:", e instanceof Error ? e.message : "?");
      }),
    );
  },
};
