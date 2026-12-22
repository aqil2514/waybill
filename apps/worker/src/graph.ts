// Klien Instagram Graph API (login lewat Facebook, token Halaman). Urutan sudah diuji 22 Des 2026:
// buat container (resumable) -> unggah ke rupload -> tunggu FINISHED -> media_publish.
// Token dikirim lewat header Authorization, bukan di URL, supaya tidak muncul di log atau pesan galat.

const VERSION = "v27.0";
const GRAPH = `https://graph.facebook.com/${VERSION}`;

export class GraphError extends Error {
  constructor(
    message: string,
    readonly code: number | null,
    readonly httpStatus: number,
  ) {
    super(message);
  }
  /** Token kedaluwarsa / dicabut / izin hilang: harus login ulang di Waybill. */
  get tokenExpired(): boolean {
    return this.code === 190;
  }
}

function auth(token: string): Record<string, string> {
  return { Authorization: `OAuth ${token}` };
}

async function parse(res: Response): Promise<Record<string, unknown>> {
  let body: Record<string, unknown> = {};
  try {
    body = (await res.json()) as Record<string, unknown>;
  } catch {
    /* isi bukan JSON */
  }
  if (!res.ok || body.error) {
    const err = (body.error ?? {}) as { message?: string; code?: number; error_user_msg?: string };
    const msg = err.error_user_msg || err.message || `Permintaan ke Instagram gagal (HTTP ${res.status}).`;
    throw new GraphError(msg.slice(0, 300), typeof err.code === "number" ? err.code : null, res.status);
  }
  return body;
}

async function get(path: string, token: string, params: Record<string, string> = {}): Promise<Record<string, unknown>> {
  const url = `${GRAPH}/${path}?${new URLSearchParams(params)}`;
  return parse(await fetch(url, { headers: auth(token) }));
}

async function post(path: string, token: string, params: Record<string, string>): Promise<Record<string, unknown>> {
  return parse(
    await fetch(`${GRAPH}/${path}`, {
      method: "POST",
      headers: { ...auth(token), "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(params),
    }),
  );
}

/** Cek token cocok dengan akun IG ini; kembalikan username. */
export async function igUsername(igId: string, token: string): Promise<string> {
  const r = await get(igId, token, { fields: "username" });
  return String(r.username ?? "");
}

export async function createContainer(igId: string, token: string, caption: string, shareToFeed: boolean): Promise<{ id: string; uri: string }> {
  const r = await post(`${igId}/media`, token, {
    media_type: "REELS",
    upload_type: "resumable",
    caption,
    share_to_feed: shareToFeed ? "true" : "false",
  });
  const id = String(r.id ?? "");
  if (!id) throw new GraphError("Instagram tidak mengembalikan ID container.", null, 200);
  return { id, uri: typeof r.uri === "string" ? r.uri : `https://rupload.facebook.com/ig-api-upload/${VERSION}/${id}` };
}

/** Alirkan video dari R2 langsung ke Instagram (tanpa menampung seluruh berkas di memori). */
export async function uploadVideo(uri: string, token: string, body: ReadableStream, size: number): Promise<void> {
  const res = await fetch(uri, {
    method: "POST",
    headers: { ...auth(token), offset: "0", file_size: String(size) },
    body: body.pipeThrough(new FixedLengthStream(size)),
  });
  const r = await parse(res);
  if (r.success === false) throw new GraphError("Instagram menolak unggahan video.", null, res.status);
}

export async function containerStatus(containerId: string, token: string): Promise<{ code: string; detail: string }> {
  const r = await get(containerId, token, { fields: "status_code,status" });
  return { code: String(r.status_code ?? ""), detail: String(r.status ?? "") };
}

export async function publish(igId: string, token: string, containerId: string): Promise<string> {
  const r = await post(`${igId}/media_publish`, token, { creation_id: containerId });
  const id = String(r.id ?? "");
  if (!id) throw new GraphError("Instagram tidak mengembalikan ID media.", null, 200);
  return id;
}

export async function permalink(mediaId: string, token: string): Promise<string | null> {
  try {
    const r = await get(mediaId, token, { fields: "permalink" });
    return typeof r.permalink === "string" ? r.permalink : null;
  } catch {
    return null;
  }
}
