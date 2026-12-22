// Panel Label Kirim (F7 sampai F9): siapkan unggah, salin caption, tandai terjadwal, atur jam per platform.
// Dipasang dengan `key` per video supaya keadaannya (tab, unduhan) mulai dari awal untuk tiap video.

import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { useEffect, useState } from "react";

import { openInAccountBrowser, openUploadPage } from "../lib/browser";
import { fromIso, shortDate, showTime, slotsOf } from "../lib/kalender";
import {
  copyText,
  deleteDownload,
  errorText,
  localStatus,
  nowIso,
  parseYoutube,
  preparePackage,
  readCaption,
  setPlatformStatus,
  setPlatformTime,
  setPlatformUrl,
  type LocalStatus,
} from "../lib/kirim";
import type { VideoItem } from "../lib/scan";
import { loadDownloadDir, loadUploadUrls, PLATFORM_NAMES, type Account, type PlatformKey, type R2Config } from "../lib/settings";
import { checkFacebook, fbScheduleProblem, fbStatusText, type FbStatus } from "../lib/facebook";
import { cancelInstagram, checkWorker, igScheduleProblem, instagramJobs, jobStateText, type IgJob, type WorkerStatus } from "../lib/instagram";
import { checkYoutube, scheduleProblem, statusText, type YoutubeStatus } from "../lib/youtube";
import KirimFacebookDialog, { type FbSentInfo } from "./KirimFacebookDialog";
import KirimTiktokDialog from "./KirimTiktokDialog";
import { checkTiktok, ttStatusText, type TtStatus } from "../lib/tiktok";
import KirimInstagramDialog, { workerBlocker, type IgSentInfo } from "./KirimInstagramDialog";
import KirimYoutubeDialog, { type SentInfo } from "./KirimYoutubeDialog";

interface Props {
  video: VideoItem;
  account: Account | undefined;
  r2: R2Config;
  /** Ubah video ini di layar setelah manifest berhasil ditulis. */
  onPatch: (fn: (v: VideoItem) => VideoItem) => void;
  renderDatePick: (label: string, className: string) => React.ReactNode;
  /** Tab platform awal (YT, IG, TT, FB), misalnya dari tautan Riwayat. */
  initialTab?: string | null;
}

type Caption = { phase: "loading" } | { phase: "missing" } | { phase: "error"; message: string } | { phase: "ok"; text: string };
type Msg = { kind: "ok" | "bad"; text: string } | null;

const MB = (n: number) => (n / 1048576).toFixed(1).replace(".", ",");

export default function LabelKirim({ video, account, r2, onPatch, renderDatePick, initialTab }: Props) {
  const slots = slotsOf(video, account);
  const [tab, setTab] = useState<PlatformKey | null>(
    () => (slots.find((s) => s.key === initialTab) ?? slots.find((s) => s.state.state !== "terjadwal") ?? slots[0])?.key ?? null,
  );
  const active = slots.find((s) => s.key === tab) ?? slots[0];

  const [caption, setCaption] = useState<Caption>({ phase: "loading" });
  const downloadDir = loadDownloadDir();
  const [local, setLocal] = useState<LocalStatus | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<Msg>(null);
  const [kirimOpen, setKirimOpen] = useState(false);
  const [ytConn, setYtConn] = useState<YoutubeStatus | null>(null);
  const [fbOpen, setFbOpen] = useState(false);
  const [fbConn, setFbConn] = useState<FbStatus | null>(null);
  const [igOpen, setIgOpen] = useState(false);
  const [ttOpen, setTtOpen] = useState(false);
  const [ttConn, setTtConn] = useState<TtStatus | null>(null);
  const [worker, setWorker] = useState<WorkerStatus | null>(null);
  const [job, setJob] = useState<IgJob | null>(null);
  const [jobMsg, setJobMsg] = useState<string | null>(null);

  const platform = active?.state.platform;
  const captionMissing = platform ? video.kurang.includes(`caption:${platform}`) : false;

  // Berkas unduhan yang sudah ada di komputer (dari sesi sebelumnya juga).
  useEffect(() => {
    localStatus(downloadDir, video.accountId, video.folder)
      .then(setLocal)
      .catch(() => setLocal(null));
  }, [downloadDir, video.accountId, video.folder]);

  useEffect(() => {
    if (!platform) return;
    setMsg(null);
    if (captionMissing) {
      setCaption({ phase: "missing" });
      return;
    }
    let cancelled = false;
    setCaption({ phase: "loading" });
    readCaption(r2, video.folder, platform)
      .then((text) => !cancelled && setCaption({ phase: "ok", text }))
      .catch((e) => !cancelled && setCaption({ phase: "error", message: errorText(e, "Caption gagal dibaca.") }));
    return () => {
      cancelled = true;
    };
  }, [r2, video.folder, platform, captionMissing]);

  // Channel tujuan untuk tombol Kirim dan jadwalkan (hanya relevan di tab YT yang belum terjadwal).
  const ytTab = active?.key === "YT" && active.state.state !== "terjadwal";
  useEffect(() => {
    if (!ytTab) return;
    let cancelled = false;
    setYtConn(null);
    checkYoutube(video.accountId)
      .then((s) => !cancelled && setYtConn(s))
      .catch(() => !cancelled && setYtConn({ state: "galat", channel: null, pesan: null }));
    return () => {
      cancelled = true;
    };
  }, [ytTab, video.accountId]);

  // Halaman tujuan untuk tombol Kirim dan jadwalkan Facebook (hanya tab FB yang belum terjadwal, akun dengan Halaman terpilih).
  const fbPageId = account?.fbPageId;
  const fbTab = active?.key === "FB" && active.state.state !== "terjadwal" && Boolean(fbPageId);
  useEffect(() => {
    if (!fbTab || !fbPageId) return;
    let cancelled = false;
    setFbConn(null);
    checkFacebook(fbPageId)
      .then((s) => !cancelled && setFbConn(s))
      .catch(() => !cancelled && setFbConn({ state: "galat", pageName: null, pesan: null }));
    return () => {
      cancelled = true;
    };
  }, [fbTab, fbPageId]);

  // TikTok: kirim ke draf lewat API (tab TT yang belum terjadwal).
  const ttTab = active?.key === "TT" && active.state.state !== "terjadwal";
  useEffect(() => {
    if (!ttTab) return;
    let cancelled = false;
    setTtConn(null);
    checkTiktok(video.accountId)
      .then((s) => !cancelled && setTtConn(s))
      .catch(() => !cancelled && setTtConn({ state: "galat", name: null, pesan: null }));
    return () => {
      cancelled = true;
    };
  }, [ttTab, video.accountId]);

  // Instagram lewat Worker: status Worker untuk tombol jadwalkan (tab IG yang belum terjadwal), dan status tugas
  // untuk tab IG yang sudah dijadwalkan lewat Worker.
  const igId = account?.igId;
  const igTab = active?.key === "IG" && active.state.state !== "terjadwal" && Boolean(igId);
  const igViaWorker = active?.key === "IG" && active.state.state === "terjadwal" && active.state.via === "worker";
  useEffect(() => {
    if (!igTab) return;
    let cancelled = false;
    setWorker(null);
    checkWorker()
      .then((s) => !cancelled && setWorker(s))
      .catch(() => !cancelled && setWorker({ state: "galat", pesan: "Tidak bisa memeriksa Worker.", akun: [] }));
    return () => {
      cancelled = true;
    };
  }, [igTab]);

  const muatJob = () => {
    setJobMsg("memeriksa jadwal di Worker…");
    instagramJobs(video.folder)
      .then((list) => {
        setJob(list[0] ?? null);
        setJobMsg(list.length ? null : "Tidak ada tugas di Worker untuk video ini.");
      })
      .catch((e) => setJobMsg(errorText(e, "Status di Worker tidak terbaca.")));
  };
  useEffect(() => {
    if (!igViaWorker) return;
    setJob(null);
    muatJob();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [igViaWorker, video.folder]);

  // Reel sudah terbit di Instagram: samakan tampilan dengan manifest yang ditulis Worker (URL dan ID).
  useEffect(() => {
    if (!igViaWorker || job?.state !== "terbit" || !job.permalink || active?.state.url) return;
    onPatch((v) => ({ ...v, platforms: v.platforms.map((p) => (p.platform === "instagram-reels" ? { ...p, url: job.permalink, videoId: job.mediaId } : p)) }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [igViaWorker, job]);

  if (!active) {
    return <p className="soon">Akun ini belum punya platform aktif untuk video ini.</p>;
  }

  const captionText = caption.phase === "ok" ? caption.text : "";
  const yt = active.key === "YT" ? parseYoutube(captionText) : null;
  const done = active.state.state === "terjadwal";
  const defaultTime = account?.platforms[active.key];
  const sendBlocker =
    !video.mp4 || video.kurang.includes("mp4")
      ? "MP4 belum ada di R2"
      : !video.tanggalRilis
        ? "beri tanggal dulu"
        : !active.time
          ? "isi jam rilis dulu"
          : video.kurang.includes("caption:youtube-shorts")
            ? "caption YouTube belum ada"
            : scheduleProblem(video.tanggalRilis, active.time);

  const fbBlocker =
    !video.mp4 || video.kurang.includes("mp4")
      ? "MP4 belum ada di R2"
      : !video.tanggalRilis
        ? "beri tanggal dulu"
        : !active.time
          ? "isi jam rilis dulu"
          : video.kurang.includes("caption:facebook") || caption.phase !== "ok"
            ? "caption Facebook belum ada"
            : fbScheduleProblem(video.tanggalRilis, active.time);

  const ttBlocker =
    !video.mp4 || video.kurang.includes("mp4") ? "MP4 belum ada di R2" : null;

  const igBlocker =
    !video.mp4 || video.kurang.includes("mp4")
      ? "MP4 belum ada di R2"
      : !video.tanggalRilis
        ? "beri tanggal dulu"
        : !active.time
          ? "isi jam rilis dulu"
          : video.kurang.includes("caption:instagram-reels") || caption.phase !== "ok"
            ? "caption Instagram belum ada"
            : igScheduleProblem(video.tanggalRilis, active.time);

  async function copy(text: string, what: string) {
    try {
      await copyText(text);
      setMsg({ kind: "ok", text: `${what} disalin ke clipboard.` });
    } catch {
      setMsg({ kind: "bad", text: `Gagal menyalin ${what.toLowerCase()}.` });
    }
  }

  /** F7: hanya mengunduh dan memverifikasi video. Menyalin caption dan membuka folder/halaman unggah adalah tombol terpisah. */
  async function unduh() {
    if (!video.mp4) return setMsg({ kind: "bad", text: "MP4 belum ada di R2." });
    setMsg(null);
    setBusy("Mengunduh dan memeriksa video…");
    try {
      const pkg = await preparePackage(r2, downloadDir, video.accountId, video.folder, video.mp4, video.thumbnail);
      setLocal(await localStatus(downloadDir, video.accountId, video.folder).catch(() => null));
      setMsg({ kind: "ok", text: pkg.reused ? "Video sudah ada di komputer dan cocok, tidak diunduh lagi." : "Video diunduh dan SHA256 cocok." });
    } catch (e) {
      setMsg({ kind: "bad", text: errorText(e, "Gagal mengunduh video.") });
    } finally {
      setBusy(null);
    }
  }

  async function bukaHalaman() {
    if (!account) return;
    try {
      await openUploadPage(account, active.key, loadUploadUrls());
    } catch (e) {
      setMsg({ kind: "bad", text: errorText(e, "Gagal membuka halaman unggah.") });
    }
  }

  async function bukaFolder() {
    if (!local?.firstFile) return;
    try {
      await revealItemInDir(local.firstFile);
    } catch (e) {
      setMsg({ kind: "bad", text: errorText(e, "Gagal membuka folder.") });
    }
  }

  /** Pembersihan manual: hapus berkas unduhan video ini (R2 tidak disentuh). */
  async function hapusUnduhan() {
    setConfirmDelete(false);
    try {
      const freed = await deleteDownload(downloadDir, video.accountId, video.folder);
      setLocal(null);
      setMsg({ kind: "ok", text: `Unduhan dihapus, ${MB(freed)} MB dibebaskan. Video di R2 tetap ada.` });
    } catch (e) {
      setMsg({ kind: "bad", text: errorText(e, "Gagal menghapus unduhan.") });
    }
  }

  /** F9: tulis status ke manifest.json; layar diperbarui setelah berhasil. */
  async function tandai(value: boolean) {
    const ts = value ? nowIso() : null;
    setBusy(value ? "Menyimpan status…" : "Membatalkan tanda…");
    setMsg(null);
    try {
      // Jadwal lewat Worker harus dibatalkan di Worker dulu, kalau tidak Reel tetap terbit sendiri.
      if (!value && active.key === "IG" && active.state.via === "worker") {
        await cancelInstagram(video.accountId, video.folder);
      }
      await setPlatformStatus(r2, video.folder, active.state.platform, ts);
      onPatch((v) => ({
        ...v,
        platforms: v.platforms.map((p) =>
          p.platform === active.state.platform
            ? { ...p, state: value ? "terjadwal" : v.kurang.includes(`caption:${p.platform}`) ? "kurang" : "siap", terjadwalPada: ts, url: value ? p.url : null, via: value ? p.via : null, videoId: value ? p.videoId : null }
            : p,
        ),
      }));
      setMsg({ kind: "ok", text: value ? `${PLATFORM_NAMES[active.key]} ditandai terjadwal.` : "Tanda terjadwal dibatalkan." });
    } catch (e) {
      setMsg({ kind: "bad", text: errorText(e, "Status gagal disimpan.") });
    } finally {
      setBusy(null);
    }
  }

  /** URL video di platform: opsional, diisi setelah tayang. Dipakai Riwayat nanti untuk membuka videonya. */
  async function simpanUrl(value: string) {
    const next = value.trim() || null;
    if (next === (active.state.url ?? null)) return;
    setMsg(null);
    try {
      await setPlatformUrl(r2, video.folder, active.state.platform, next);
      onPatch((v) => ({ ...v, platforms: v.platforms.map((p) => (p.platform === active.state.platform ? { ...p, url: next } : p)) }));
      setMsg({ kind: "ok", text: next ? "URL video disimpan." : "URL video dihapus." });
    } catch (e) {
      setMsg({ kind: "bad", text: errorText(e, "URL gagal disimpan.") });
    }
  }

  async function bukaVideo() {
    if (!active.state.url) return;
    try {
      await openInAccountBrowser(account, active.state.url);
    } catch (e) {
      setMsg({ kind: "bad", text: errorText(e, "Gagal membuka video.") });
    }
  }

  /** Jam khusus video ini. Sama dengan jam bawaan akun = kembali ke bawaan (tidak ditulis). */
  async function simpanJam(value: string) {
    const current = active.state.jam ?? defaultTime ?? "";
    if (value === current) return;
    const toWrite = !value || value === defaultTime ? null : value;
    setMsg(null);
    try {
      await setPlatformTime(r2, video.folder, active.state.platform, toWrite);
      onPatch((v) => ({ ...v, platforms: v.platforms.map((p) => (p.platform === active.state.platform ? { ...p, jam: toWrite } : p)) }));
      setMsg({ kind: "ok", text: toWrite ? `Jam ${showTime(toWrite)} disimpan untuk video ini.` : "Kembali ke jam bawaan akun." });
    } catch (e) {
      setMsg({ kind: "bad", text: errorText(e, "Jam gagal disimpan.") });
    }
  }

  /** F18: unggahan lewat API berhasil dan manifest sudah ditulis; samakan tampilan tanpa memindai ulang. */
  function setelahKirim(info: SentInfo | FbSentInfo, tujuan = "YouTube") {
    const pf = active.state.platform;
    onPatch((v) => ({
      ...v,
      tanggalRilis: info.tanggal,
      platforms: v.platforms.map((p) =>
        p.platform === pf
          ? {
              ...p,
              state: "terjadwal",
              terjadwalPada: info.terjadwalPada,
              url: info.result.url,
              via: "api",
              videoId: info.result.videoId,
              jam: info.jamDiubah ? info.jamKhusus : p.jam,
            }
          : p,
      ),
    }));
    setMsg({ kind: "ok", text: `Video diunggah dan dijadwalkan di ${tujuan}.` });
  }

  /** Jadwal Instagram sudah diterima Worker dan manifest ditulis; samakan tampilan tanpa memindai ulang. */
  function setelahJadwalIg(info: IgSentInfo) {
    onPatch((v) => ({
      ...v,
      tanggalRilis: info.tanggal,
      platforms: v.platforms.map((p) =>
        p.platform === "instagram-reels"
          ? { ...p, state: "terjadwal", terjadwalPada: info.terjadwalPada, url: null, via: "worker", videoId: null, jam: info.jamDiubah ? info.jamKhusus : p.jam }
          : p,
      ),
    }));
    setMsg({ kind: "ok", text: "Reel dijadwalkan di Worker. Worker menerbitkannya otomatis pada jam rilis." });
  }

  const chipClass = (key: PlatformKey) => {
    const s = slots.find((x) => x.key === key)!;
    const cls = video.kurang.includes(`caption:${s.state.platform}`) ? "problem" : s.state.state === "terjadwal" ? "done" : "ready";
    return `tab chip ${cls} ${key === active.key ? "on" : ""}`;
  };

  return (
    <div className="lk">
      <header>
        <h2 className="cond">Label Kirim</h2>
        <span>
          {video.accountId} · v{video.versi}
        </span>
      </header>
      <div className="lk-body">
        <div className="small">{video.folder}</div>
        <h3 className="cond lt">{video.judul}</h3>

        <div className="tabs">
          {slots.map((s) => (
            <button key={s.key} type="button" className={chipClass(s.key)} onClick={() => setTab(s.key)}>
              {s.key}
            </button>
          ))}
        </div>

        <dl>
          <dt>Tujuan</dt>
          <dd>{PLATFORM_NAMES[active.key]}</dd>
          <dt>Pengirim</dt>
          <dd>{account?.name ?? video.accountId}</dd>
          <dt>Tanggal</dt>
          <dd>
            {video.tanggalRilis ? `${shortDate(video.tanggalRilis)} ${fromIso(video.tanggalRilis).getFullYear()}` : "belum diberi tanggal"}{" "}
            {renderDatePick(video.tanggalRilis ? "ubah" : "pilih tanggal", "linkbtn")}
          </dd>
          <dt>Jam</dt>
          <dd>
            <input
              key={active.key + (active.state.jam ?? "")}
              type="time"
              className="timebox"
              defaultValue={active.time ?? ""}
              disabled={done}
              onBlur={(e) => void simpanJam(e.target.value)}
            />
            <div className="hint">{active.state.jam ? "jam khusus video ini" : "jam bawaan akun"} · bisa diubah untuk video ini saja</div>
          </dd>
          {done && (
            <>
              <dt>URL video</dt>
              <dd>
                <div className="urlrow">
                  <input
                    key={active.key + (active.state.url ?? "")}
                    className="urlbox"
                    placeholder="tempel setelah tayang (opsional)"
                    defaultValue={active.state.url ?? ""}
                    spellCheck={false}
                    onBlur={(e) => void simpanUrl(e.target.value)}
                  />
                  <button type="button" className="mini" disabled={!active.state.url} onClick={() => void bukaVideo()}>
                    BUKA
                  </button>
                </div>
              </dd>
            </>
          )}
          <dt>Isi paket</dt>
          <dd>
            <div className={video.mp4 && !video.kurang.includes("mp4") ? "ok" : "bad"}>
              {video.mp4 ? `${video.mp4.file} · ${MB(video.mp4.bytes)} MB` : "mp4 belum ada"}
            </div>
            <div className={video.kurang.includes("thumbnail") ? "bad" : "ok"}>thumbnail</div>
            <div className={captionMissing ? "bad" : "ok"}>caption/{active.state.platform}.txt</div>
          </dd>
        </dl>

        {yt ? (
          <div className="yt-boxes">
            <div className="box">
              <span className="boxlabel">Judul · {yt.judul.length} / 100</span>
              {yt.judul}
            </div>
            <div className="box">
              <span className="boxlabel">Deskripsi · {yt.deskripsi.length} karakter</span>
              {yt.deskripsi}
            </div>
          </div>
        ) : (
          <div className="box">
            {caption.phase === "loading" && "memuat caption…"}
            {caption.phase === "missing" && <span className="bad">caption belum ada di R2</span>}
            {caption.phase === "error" && <span className="bad">{caption.message}</span>}
            {caption.phase === "ok" && caption.text}
            {caption.phase === "ok" && <span className="count">{caption.text.length} karakter</span>}
          </div>
        )}

        {ytTab && yt && (
          <>
            <button type="button" className="big send" disabled={Boolean(busy) || Boolean(sendBlocker) || ytConn?.state !== "tersambung"} onClick={() => setKirimOpen(true)}>
              <b className="cond">Kirim dan jadwalkan</b>
              <small>
                {sendBlocker ??
                  (ytConn?.state === "tersambung"
                    ? `Kirim ke ${ytConn.channel ?? "YouTube"} · tayang ${shortDate(video.tanggalRilis as string)} ${showTime(active.time)}`
                    : ytConn === null
                      ? "memeriksa sambungan akun…"
                      : `${statusText(ytConn)}; sambungkan di Pengaturan`)}
              </small>
            </button>
          </>
        )}

        {fbTab && (
          <button type="button" className="big send" disabled={Boolean(busy) || Boolean(fbBlocker) || fbConn?.state !== "tersambung"} onClick={() => setFbOpen(true)}>
            <b className="cond">Kirim dan jadwalkan</b>
            <small>
              {fbBlocker ??
                (fbConn?.state === "tersambung"
                  ? `Kirim ke ${fbConn.pageName ?? account?.fbPageName ?? "Facebook"} · tayang ${shortDate(video.tanggalRilis as string)} ${showTime(active.time)}`
                  : fbConn === null
                    ? "memeriksa sambungan Halaman…"
                    : `${fbStatusText(fbConn)}; sambungkan di Pengaturan`)}
            </small>
          </button>
        )}
        {ttTab && (
          <button type="button" className="big send" disabled={Boolean(busy) || Boolean(ttBlocker) || ttConn?.state !== "tersambung"} onClick={() => setTtOpen(true)}>
            <b className="cond">Kirim ke draf TikTok</b>
            <small>
              {ttBlocker ??
                (ttConn?.state === "tersambung"
                  ? `Video masuk ke kotak masuk ${ttConn.name ?? "TikTok"}; terbitkan sendiri di aplikasi TikTok`
                  : ttConn === null
                    ? "memeriksa sambungan akun…"
                    : `${ttStatusText(ttConn)}; sambungkan di Pengaturan`)}
            </small>
          </button>
        )}
        {igTab && (
          <button type="button" className="big send" disabled={Boolean(busy) || Boolean(igBlocker) || Boolean(workerBlocker(worker, igId))} onClick={() => setIgOpen(true)}>
            <b className="cond">Jadwalkan ke Instagram</b>
            <small>
              {igBlocker ??
                workerBlocker(worker, igId) ??
                `Worker menerbitkan ke @${account?.igUsername ?? "Instagram"} · tayang ${shortDate(video.tanggalRilis as string)} ${showTime(active.time)}`}
            </small>
          </button>
        )}
        {active.key === "IG" && !done && !igId && (
          <p className="soon">
            Belum ada akun Instagram yang terhubung untuk akun ini di Pengaturan (Instagram harus akun profesional yang tertaut ke Halaman Facebook), jadi unggah lewat browser seperti biasa.
          </p>
        )}
        {active.key === "FB" && !done && !fbPageId && (
          <p className="soon">Belum ada Halaman Facebook yang dipilih untuk akun ini di Pengaturan, jadi unggah lewat browser seperti biasa (akun pribadi tidak bisa lewat API).</p>
        )}

        <button type="button" className="big" disabled={Boolean(busy)} onClick={() => void unduh()}>
          <b className="cond">{local ? "Unduh ulang video" : "Unduh video"}</b>
          <small>{busy ?? (local ? "sudah ada di komputer; dicek SHA256, diunduh hanya kalau perlu" : "unduh dari R2 dan cek SHA256")}</small>
        </button>

        <div className="btnrow">
          {yt ? (
            <>
              <button type="button" onClick={() => void copy(yt.judul, "Judul")}>
                Salin judul
              </button>
              <button type="button" onClick={() => void copy(yt.deskripsi, "Deskripsi")}>
                Salin deskripsi
              </button>
            </>
          ) : (
            <button type="button" disabled={caption.phase !== "ok"} onClick={() => void copy(captionText, "Caption")}>
              Salin caption
            </button>
          )}
        </div>
        <div className="btnrow">
          <button type="button" disabled={!local} onClick={() => void bukaFolder()}>
            Buka folder unduhan
          </button>
          <button type="button" disabled={!local} onClick={() => local && void copy(local.dir, "Path folder")}>
            Salin path folder
          </button>
        </div>
        <div className="btnrow">
          <button type="button" onClick={() => void bukaHalaman()}>
            Buka halaman unggah {active.key}
          </button>
        </div>

        {local && (
          <div className="cleanup">
            {confirmDelete ? (
              <>
                <span>Hapus {MB(local.bytes)} MB dari komputer?</span>
                <button type="button" className="mini danger" onClick={() => void hapusUnduhan()}>
                  YA, HAPUS
                </button>
                <button type="button" className="mini ghost" onClick={() => setConfirmDelete(false)}>
                  BATAL
                </button>
              </>
            ) : (
              <button type="button" className="linkbtn" onClick={() => setConfirmDelete(true)}>
                Hapus unduhan video ini ({MB(local.bytes)} MB di komputer)
              </button>
            )}
          </div>
        )}

        <button type="button" className={`mark ${done ? "undo" : ""}`} disabled={Boolean(busy)} onClick={() => void tandai(!done)}>
          <b className="cond">{done ? (active.state.via === "worker" ? "Batalkan jadwal Instagram" : "Batalkan tanda terjadwal") : "Tandai terjadwal"}</b>
        </button>

        {done && active.state.via === "api" && (
          <p className="soon">
            Dijadwalkan lewat API (ID {active.state.videoId}). Membatalkan tanda hanya menghapus catatan di Waybill; video tetap
            terjadwal di {active.key === "FB" ? "Facebook sampai Anda mengubah atau menghapusnya di Meta Business Suite" : "YouTube sampai Anda mengubah atau menghapusnya di YouTube Studio"}.
          </p>
        )}

        {done && active.state.via === "worker" && (
          <p className="soon">
            Dijadwalkan lewat Worker.{" "}
            {job ? (
              <>
                <b>{jobStateText(job)}</b>
                {job.state === "terbit" && job.permalink ? ` (${job.permalink})` : ""}.{" "}
              </>
            ) : (
              <>{jobMsg ?? "memeriksa jadwal di Worker…"} </>
            )}
            <button type="button" className="linkbtn" onClick={muatJob}>
              segarkan
            </button>
            . Membatalkan jadwal di sini membatalkan tugasnya di Worker, selama Reel belum terbit.
          </p>
        )}

        {msg && <div className={`lk-msg ${msg.kind}`}>{msg.text}</div>}

        {kirimOpen && yt && (
          <KirimYoutubeDialog
            video={video}
            account={account}
            r2={r2}
            caption={yt}
            initialJam={active.time ?? ""}
            defaultJam={defaultTime}
            onClose={() => setKirimOpen(false)}
            onSent={setelahKirim}
          />
        )}

        {fbOpen && account && (
          <KirimFacebookDialog
            video={video}
            account={account}
            r2={r2}
            caption={captionText}
            initialJam={active.time ?? ""}
            defaultJam={defaultTime}
            onClose={() => setFbOpen(false)}
            onSent={(info) => setelahKirim(info, "Facebook")}
          />
        )}

        {ttOpen && account && (
          <KirimTiktokDialog video={video} account={account} r2={r2} caption={captionText} onClose={() => setTtOpen(false)} />
        )}

        {igOpen && account && (
          <KirimInstagramDialog
            video={video}
            account={account}
            r2={r2}
            caption={captionText}
            initialJam={active.time ?? ""}
            defaultJam={defaultTime}
            onClose={() => setIgOpen(false)}
            onSent={setelahJadwalIg}
          />
        )}

        <p className="soon">
          Label lain video ini: {slots.filter((s) => s.key !== active.key).map((s) => `${s.key} (${s.state.state === "terjadwal" ? "sudah" : "belum"})`).join(", ") || "tidak ada"}.
          Status disimpan di manifest.json di R2. Video diunduh ke folder unduhan yang diatur di Pengaturan.
        </p>
      </div>
    </div>
  );
}
