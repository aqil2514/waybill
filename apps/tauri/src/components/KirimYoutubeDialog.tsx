// Dialog "Kirim ke YouTube" (F18): memeriksa dan mengubah semua isian sebelum video diunggah dan dijadwalkan lewat API.
// Perubahan judul dan deskripsi hanya berlaku untuk unggahan ini; caption di R2 tidak ditimpa.
// Tanggal dan jam yang diubah di sini ikut ditulis ke manifest bersama status terjadwal.

import { open as pickFile } from "@tauri-apps/plugin-dialog";
import { useEffect, useState } from "react";

import { fromIso, shortDate, showTime } from "../lib/kalender";
import { errorText, nowIso, type YoutubeCaption } from "../lib/kirim";
import type { VideoItem } from "../lib/scan";
import { loadDownloadDir, type Account, type R2Config } from "../lib/settings";
import {
  checkYoutube,
  DEFAULT_YT_CATEGORY,
  MAX_DESCRIPTION_BYTES,
  MAX_TITLE,
  scheduleProblem,
  sendYoutube,
  statusText,
  textProblem,
  YT_CATEGORIES,
  type SendProgress,
  type SendResult,
  type YoutubeStatus,
} from "../lib/youtube";

export interface SentInfo {
  result: SendResult;
  tanggal: string;
  /** Jam khusus video yang tertulis di manifest (null = jam bawaan akun). Hanya berarti kalau jamDiubah. */
  jamKhusus: string | null;
  jamDiubah: boolean;
  terjadwalPada: string;
}

interface Props {
  video: VideoItem;
  account: Account | undefined;
  r2: R2Config;
  caption: YoutubeCaption;
  /** Jam efektif saat dialog dibuka (jam khusus video atau bawaan akun). */
  initialJam: string;
  /** Jam bawaan akun untuk YouTube, untuk menentukan perlu tidaknya jam khusus. */
  defaultJam: string | undefined;
  onClose: () => void;
  onSent: (info: SentInfo) => void;
}

type Phase = "form" | "kirim" | "selesai" | "galat";

const STAGE_TEXT: Record<SendProgress["tahap"], string> = {
  mengunduh: "Mengunduh dan memeriksa video…",
  mengunggah: "Mengunggah ke YouTube…",
  memproses: "YouTube memproses video…",
  thumbnail: "Memasang thumbnail…",
  memeriksa: "Memeriksa hasil…",
};

const fileName = (p: string) => p.split(/[\\/]/).pop() ?? p;

export default function KirimYoutubeDialog({ video, account, r2, caption, initialJam, defaultJam, onClose, onSent }: Props) {
  const [judul, setJudul] = useState(caption.judul);
  const [deskripsi, setDeskripsi] = useState(caption.deskripsi);
  const [tanggal, setTanggal] = useState(video.tanggalRilis ?? "");
  const [jam, setJam] = useState(initialJam);
  const [synthetic, setSynthetic] = useState(account?.ytSynthetic ?? false);
  const [kids, setKids] = useState(false);
  const [category, setCategory] = useState(account?.ytCategory ?? DEFAULT_YT_CATEGORY);
  const [pasangThumb, setPasangThumb] = useState(true);
  const [thumbPath, setThumbPath] = useState<string | null>(null);

  const [conn, setConn] = useState<YoutubeStatus | null>(null);
  const [phase, setPhase] = useState<Phase>("form");
  const [progress, setProgress] = useState<SendProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<SendResult | null>(null);

  // Pastikan akun tersambung dan tahu channel tujuan sebelum apa pun dikirim.
  useEffect(() => {
    let cancelled = false;
    checkYoutube(video.accountId)
      .then((s) => !cancelled && setConn(s))
      .catch(() => !cancelled && setConn({ state: "galat", channel: null, pesan: "Tidak bisa memeriksa sambungan." }));
    return () => {
      cancelled = true;
    };
  }, [video.accountId]);

  const sending = phase === "kirim";
  const connected = conn?.state === "tersambung";
  const problem = textProblem(judul, deskripsi) ?? scheduleProblem(tanggal, jam);
  const hasThumb = Boolean(thumbPath ?? video.thumbnail);
  const canSend = phase === "form" && connected && !problem && Boolean(video.mp4);

  async function chooseThumb() {
    try {
      const picked = await pickFile({
        multiple: false,
        title: "Pilih thumbnail",
        filters: [{ name: "Gambar", extensions: ["jpg", "jpeg", "png"] }],
      });
      if (typeof picked === "string") {
        setThumbPath(picked);
        setPasangThumb(true);
      }
    } catch {
      /* dialog ditutup tanpa memilih */
    }
  }

  async function kirim() {
    if (!canSend || !video.mp4) return;
    const terjadwalPada = nowIso();
    const jamDiubah = jam !== initialJam;
    const jamKhusus = !jam || jam === defaultJam ? null : jam;
    setPhase("kirim");
    setError(null);
    setProgress({ tahap: "mengunduh", persen: null, pesan: null });
    try {
      const result = await sendYoutube(
        {
          config: r2,
          downloadDir: loadDownloadDir() || null,
          accountId: video.accountId,
          folder: video.folder,
          mp4: video.mp4,
          thumbnail: video.thumbnail,
          thumbnailPath: thumbPath,
          pasangThumbnail: pasangThumb && hasThumb,
          title: judul.trim(),
          description: deskripsi,
          tanggal,
          jam,
          syntheticMedia: synthetic,
          madeForKids: kids,
          categoryId: category,
          terjadwalPada,
          ubahTanggal: tanggal !== video.tanggalRilis,
          ubahJam: jamDiubah,
          jamKhusus,
        },
        setProgress,
      );
      setDone(result);
      setPhase("selesai");
      if (result.manifestTersimpan) onSent({ result, tanggal, jamKhusus, jamDiubah, terjadwalPada });
    } catch (e) {
      setError(errorText(e, "Pengiriman gagal."));
      setPhase("galat");
    }
  }

  const percent = progress?.persen ?? null;

  return (
    <div className="modal-back" role="presentation">
      <div className="modal" role="dialog" aria-modal="true" aria-label="Kirim ke YouTube">
        <header>
          <h2 className="cond">Kirim ke YouTube</h2>
          <button type="button" className="mini ghost" disabled={sending} onClick={onClose}>
            {phase === "selesai" ? "TUTUP" : "BATAL"}
          </button>
        </header>

        <div className="modal-body">
          {phase === "form" || phase === "galat" ? (
            <>
              <div className="field">
                <span className="flabel">Tujuan</span>
                <div className={connected ? "ok" : "bad"}>
                  {conn === null
                    ? "Memeriksa sambungan…"
                    : connected
                      ? `${conn.channel ?? "Channel"} (${account?.name ?? video.accountId})`
                      : `${statusText(conn)}. Sambungkan akun di Pengaturan.`}
                </div>
              </div>

              <div className="field">
                <label className="flabel" htmlFor="yt-judul">
                  Judul · {[...judul.trim()].length} / {MAX_TITLE}
                </label>
                <input id="yt-judul" value={judul} onChange={(e) => setJudul(e.target.value)} spellCheck={false} />
              </div>

              <div className="field">
                <label className="flabel" htmlFor="yt-desk">
                  Deskripsi · {new TextEncoder().encode(deskripsi).length} / {MAX_DESCRIPTION_BYTES} byte
                </label>
                <textarea id="yt-desk" rows={6} value={deskripsi} onChange={(e) => setDeskripsi(e.target.value)} />
                <div className="hint">Perubahan hanya untuk unggahan ini. Caption di R2 tidak diubah.</div>
              </div>

              <div className="row2">
                <div className="field">
                  <label className="flabel" htmlFor="yt-tgl">
                    Tanggal tayang (WIB)
                  </label>
                  <input id="yt-tgl" type="date" value={tanggal} onChange={(e) => setTanggal(e.target.value)} />
                </div>
                <div className="field">
                  <label className="flabel" htmlFor="yt-jam">
                    Jam tayang (WIB)
                  </label>
                  <input id="yt-jam" type="time" value={jam} onChange={(e) => setJam(e.target.value)} />
                </div>
              </div>
              <div className="hint">
                Video diunggah sebagai privat dan YouTube menayangkannya otomatis pada{" "}
                {tanggal && jam ? `${shortDate(tanggal)} ${fromIso(tanggal).getFullYear()} ${showTime(jam)}` : "jadwal ini"}.
                Perubahan tanggal atau jam ikut disimpan ke manifest.
              </div>

              <div className="row2">
                <div className="field">
                  <label className="flabel" htmlFor="yt-kat">
                    Kategori
                  </label>
                  <select id="yt-kat" value={category} onChange={(e) => setCategory(e.target.value)}>
                    {YT_CATEGORIES.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                    {!YT_CATEGORIES.some((c) => c.id === category) && <option value={category}>Kategori {category}</option>}
                  </select>
                </div>
                <div className="field">
                  <span className="flabel">Pernyataan</span>
                  <label className="check">
                    <input type="checkbox" checked={synthetic} onChange={(e) => setSynthetic(e.target.checked)} />
                    Mengandung konten AI/sintetis yang realistis
                  </label>
                  <label className="check">
                    <input type="checkbox" checked={kids} onChange={(e) => setKids(e.target.checked)} />
                    Dibuat untuk anak-anak
                  </label>
                </div>
              </div>

              <div className="field">
                <span className="flabel">Thumbnail</span>
                <label className="check">
                  <input type="checkbox" checked={pasangThumb && hasThumb} disabled={!hasThumb} onChange={(e) => setPasangThumb(e.target.checked)} />
                  {thumbPath ? `Pakai ${fileName(thumbPath)} (pilihan dari komputer)` : video.thumbnail ? `Pakai ${video.thumbnail} dari folder video` : "Tidak ada thumbnail"}
                </label>
                <div className="btnrow">
                  <button type="button" className="mini" onClick={() => void chooseThumb()}>
                    PILIH FILE LAIN
                  </button>
                  {thumbPath && (
                    <button type="button" className="mini ghost" onClick={() => setThumbPath(null)}>
                      PAKAI DARI FOLDER VIDEO
                    </button>
                  )}
                </div>
              </div>

              <div className="field">
                <span className="flabel">Video</span>
                <div className={video.mp4 ? "ok" : "bad"}>
                  {video.mp4 ? `${video.mp4.file} · ${(video.mp4.bytes / 1048576).toFixed(1).replace(".", ",")} MB · SHA256 dicek sebelum dikirim` : "MP4 belum ada di R2"}
                </div>
              </div>

              {problem && <div className="lk-msg bad">{problem}</div>}
              {phase === "galat" && error && <div className="lk-msg bad">{error}</div>}

              <button type="button" className="send-go" disabled={!canSend} onClick={() => void kirim()}>
                <b className="cond">{phase === "galat" ? "Coba lagi" : "Kirim dan jadwalkan"}</b>
                <small>{connected ? `ke ${conn?.channel ?? "YouTube"}` : "sambungkan akun dulu"}</small>
              </button>
            </>
          ) : phase === "kirim" ? (
            <div className="progress-box">
              <b className="cond">{progress ? STAGE_TEXT[progress.tahap] : "Memulai…"}</b>
              {progress?.tahap === "mengunggah" && percent !== null && (
                <>
                  <div className="bar">
                    <div className="bar-fill" style={{ width: `${percent}%` }} />
                  </div>
                  <span className="hint">{percent}%</span>
                </>
              )}
              <p className="hint">Jangan tutup Waybill sampai selesai. Video besar bisa memakan beberapa menit.</p>
            </div>
          ) : (
            done && (
              <div className="progress-box">
                <b className="cond ok">Terjadwal di YouTube</b>
                <div className="hint">
                  ID {done.videoId} · tayang {done.publishAt}
                </div>
                <div className="hint">{done.url}</div>
                {!done.manifestTersimpan && <div className="lk-msg bad">Status belum tertulis di manifest. Baca pesan di bawah.</div>}
                {done.peringatan.map((w) => (
                  <div key={w} className="lk-msg bad">
                    {w}
                  </div>
                ))}
                <button type="button" className="send-go" onClick={onClose}>
                  <b className="cond">Tutup</b>
                </button>
              </div>
            )
          )}
        </div>
      </div>
    </div>
  );
}
