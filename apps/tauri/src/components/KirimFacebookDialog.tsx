// Dialog "Kirim ke Facebook": memeriksa dan mengubah isian sebelum Reel diunggah dan dijadwalkan lewat Graph API.
// Perubahan caption hanya berlaku untuk unggahan ini; caption di R2 tidak ditimpa.
// Tanggal dan jam yang diubah di sini ikut ditulis ke manifest bersama status terjadwal.

import { useEffect, useState } from "react";

import {
  captionProblem,
  checkFacebook,
  fbScheduleProblem,
  fbStatusText,
  sendFacebook,
  type FbProgress,
  type FbSendResult,
  type FbStatus,
} from "../lib/facebook";
import { fromIso, shortDate, showTime } from "../lib/kalender";
import { errorText, nowIso } from "../lib/kirim";
import type { VideoItem } from "../lib/scan";
import { loadDownloadDir, type Account, type R2Config } from "../lib/settings";

export interface FbSentInfo {
  result: FbSendResult;
  tanggal: string;
  jamKhusus: string | null;
  jamDiubah: boolean;
  terjadwalPada: string;
}

interface Props {
  video: VideoItem;
  account: Account;
  r2: R2Config;
  /** Caption dari caption/facebook.txt. */
  caption: string;
  initialJam: string;
  defaultJam: string | undefined;
  onClose: () => void;
  onSent: (info: FbSentInfo) => void;
}

type Phase = "form" | "kirim" | "selesai" | "galat";

const STAGE_TEXT: Record<FbProgress["tahap"], string> = {
  mengunduh: "Mengunduh dan memeriksa video…",
  mengunggah: "Mengunggah ke Facebook…",
  menjadwalkan: "Menjadwalkan Reel…",
  memproses: "Facebook memproses video…",
};

export default function KirimFacebookDialog({ video, account, r2, caption: initialCaption, initialJam, defaultJam, onClose, onSent }: Props) {
  const pageId = account.fbPageId ?? "";
  const [caption, setCaption] = useState(initialCaption);
  const [tanggal, setTanggal] = useState(video.tanggalRilis ?? "");
  const [jam, setJam] = useState(initialJam);
  const [ai, setAi] = useState(false);

  const [conn, setConn] = useState<FbStatus | null>(null);
  const [phase, setPhase] = useState<Phase>("form");
  const [progress, setProgress] = useState<FbProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<FbSendResult | null>(null);

  useEffect(() => {
    let cancelled = false;
    checkFacebook(pageId)
      .then((s) => !cancelled && setConn(s))
      .catch(() => !cancelled && setConn({ state: "galat", pageName: null, pesan: "Tidak bisa memeriksa sambungan." }));
    return () => {
      cancelled = true;
    };
  }, [pageId]);

  const sending = phase === "kirim";
  const connected = conn?.state === "tersambung";
  const problem = captionProblem(caption) ?? fbScheduleProblem(tanggal, jam);
  const canSend = phase === "form" && connected && !problem && Boolean(video.mp4);

  async function kirim() {
    if (!canSend || !video.mp4) return;
    const terjadwalPada = nowIso();
    const jamDiubah = jam !== initialJam;
    const jamKhusus = !jam || jam === defaultJam ? null : jam;
    setPhase("kirim");
    setError(null);
    setProgress({ tahap: "mengunduh", persen: null, pesan: null });
    try {
      const result = await sendFacebook(
        {
          config: r2,
          downloadDir: loadDownloadDir() || null,
          accountId: video.accountId,
          pageId,
          folder: video.folder,
          mp4: video.mp4,
          caption,
          tanggal,
          jam,
          aiGenerated: ai,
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

  const namaHalaman = conn?.pageName ?? account.fbPageName ?? "Halaman Facebook";

  return (
    <div className="modal-back" role="presentation">
      <div className="modal" role="dialog" aria-modal="true" aria-label="Kirim ke Facebook">
        <header>
          <h2 className="cond">Kirim ke Facebook</h2>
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
                      ? `${namaHalaman} (${account.name})`
                      : `${fbStatusText(conn)}. Sambungkan Halaman di Pengaturan.`}
                </div>
              </div>

              <div className="field">
                <label className="flabel" htmlFor="fb-cap">
                  Caption · {[...caption].length} karakter
                </label>
                <textarea id="fb-cap" rows={7} value={caption} onChange={(e) => setCaption(e.target.value)} />
                <div className="hint">Reel hanya punya caption (tanpa judul terpisah). Perubahan hanya untuk unggahan ini; caption di R2 tidak diubah.</div>
              </div>

              <div className="row2">
                <div className="field">
                  <label className="flabel" htmlFor="fb-tgl">
                    Tanggal tayang (WIB)
                  </label>
                  <input id="fb-tgl" type="date" value={tanggal} onChange={(e) => setTanggal(e.target.value)} />
                </div>
                <div className="field">
                  <label className="flabel" htmlFor="fb-jam">
                    Jam tayang (WIB)
                  </label>
                  <input id="fb-jam" type="time" value={jam} onChange={(e) => setJam(e.target.value)} />
                </div>
              </div>
              <div className="hint">
                Facebook menayangkan Reel ini otomatis (publik) pada{" "}
                {tanggal && jam ? `${shortDate(tanggal)} ${fromIso(tanggal).getFullYear()} ${showTime(jam)}` : "jadwal ini"}. Jadwal harus lebih dari 10 menit dan
                kurang dari 29 hari dari sekarang. Perubahan tanggal atau jam ikut disimpan ke manifest.
              </div>

              <div className="field">
                <span className="flabel">Pernyataan</span>
                <label className="check">
                  <input type="checkbox" checked={ai} onChange={(e) => setAi(e.target.checked)} />
                  Tandai sebagai konten buatan AI
                </label>
              </div>

              <div className="field">
                <span className="flabel">Video</span>
                <div className={video.mp4 ? "ok" : "bad"}>
                  {video.mp4 ? `${video.mp4.file} · ${(video.mp4.bytes / 1048576).toFixed(1).replace(".", ",")} MB · SHA256 dicek sebelum dikirim` : "MP4 belum ada di R2"}
                </div>
                <div className="hint">Reels: rasio 9:16, 3 sampai 90 detik. Thumbnail dipilih Facebook dari videonya.</div>
              </div>

              {problem && <div className="lk-msg bad">{problem}</div>}
              {phase === "galat" && error && <div className="lk-msg bad">{error}</div>}

              <button type="button" className="send-go" disabled={!canSend} onClick={() => void kirim()}>
                <b className="cond">{phase === "galat" ? "Coba lagi" : "Kirim dan jadwalkan"}</b>
                <small>{connected ? `ke ${namaHalaman}` : "sambungkan Halaman dulu"}</small>
              </button>
            </>
          ) : phase === "kirim" ? (
            <div className="progress-box">
              <b className="cond">{progress ? STAGE_TEXT[progress.tahap] : "Memulai…"}</b>
              {progress?.pesan && <span className="hint">{progress.pesan}</span>}
              <p className="hint">Jangan tutup Waybill sampai selesai. Video besar bisa memakan beberapa menit.</p>
            </div>
          ) : (
            done && (
              <div className="progress-box">
                <b className="cond ok">Terjadwal di Facebook</b>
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
