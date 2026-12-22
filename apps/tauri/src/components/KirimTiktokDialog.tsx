// Dialog "Kirim ke draf TikTok": mengunggah video ke kotak masuk (draf) akun TikTok lewat API.
// TikTok tidak menerima caption atau jadwal di jalur ini, jadi caption disalin pengguna dan video
// diterbitkan sendiri di aplikasi TikTok. Manifest tidak diubah; pengguna menandai terjadwal setelahnya.

import { useEffect, useState } from "react";

import { copyText, errorText } from "../lib/kirim";
import type { VideoItem } from "../lib/scan";
import { loadDownloadDir, type Account, type R2Config } from "../lib/settings";
import { checkTiktok, sendTiktok, ttStatusText, type TtProgress, type TtSendResult, type TtStatus } from "../lib/tiktok";

interface Props {
  video: VideoItem;
  account: Account;
  r2: R2Config;
  /** Caption dari caption/tiktok.txt (hanya untuk disalin). */
  caption: string;
  onClose: () => void;
}

type Phase = "form" | "kirim" | "selesai" | "galat";

const STAGE_TEXT: Record<TtProgress["tahap"], string> = {
  mengunduh: "Mengunduh dan memeriksa video…",
  mengunggah: "Mengunggah ke TikTok…",
  memproses: "TikTok memproses video…",
};

export default function KirimTiktokDialog({ video, account, r2, caption, onClose }: Props) {
  const [conn, setConn] = useState<TtStatus | null>(null);
  const [phase, setPhase] = useState<Phase>("form");
  const [progress, setProgress] = useState<TtProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<TtSendResult | null>(null);
  const [copied, setCopied] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    checkTiktok(account.id)
      .then((s) => !cancelled && setConn(s))
      .catch(() => !cancelled && setConn({ state: "galat", name: null, pesan: "Tidak bisa memeriksa sambungan." }));
    return () => {
      cancelled = true;
    };
  }, [account.id]);

  const sending = phase === "kirim";
  const connected = conn?.state === "tersambung";
  const canSend = phase === "form" && connected && Boolean(video.mp4);

  async function salinCaption() {
    try {
      await copyText(caption);
      setCopied("Caption disalin ke clipboard.");
    } catch {
      setCopied("Gagal menyalin caption.");
    }
  }

  async function kirim() {
    if (!canSend || !video.mp4) return;
    // Browser hanya mengizinkan menyalin tepat setelah klik; setelah pengiriman yang lama izinnya sudah hangus.
    if (caption) void salinCaption();
    setPhase("kirim");
    setError(null);
    setProgress({ tahap: "mengunduh", persen: null, pesan: null });
    try {
      const result = await sendTiktok(
        { config: r2, downloadDir: loadDownloadDir() || null, accountId: video.accountId, folder: video.folder, mp4: video.mp4 },
        setProgress,
      );
      setDone(result);
      setPhase("selesai");
    } catch (e) {
      setError(errorText(e, "Pengiriman gagal."));
      setPhase("galat");
    }
  }

  const nama = conn?.name ?? account.name;

  return (
    <div className="modal-back" role="presentation">
      <div className="modal" role="dialog" aria-modal="true" aria-label="Kirim ke draf TikTok">
        <header>
          <h2 className="cond">Kirim ke draf TikTok</h2>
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
                  {conn === null ? "Memeriksa sambungan…" : connected ? `Kotak masuk TikTok ${nama} (${account.name})` : `${ttStatusText(conn)}. Sambungkan akun di Pengaturan.`}
                </div>
              </div>

              <div className="field">
                <span className="flabel">Video</span>
                <div className={video.mp4 ? "ok" : "bad"}>
                  {video.mp4 ? `${video.mp4.file} · ${(video.mp4.bytes / 1048576).toFixed(1).replace(".", ",")} MB · SHA256 dicek sebelum dikirim` : "MP4 belum ada di R2"}
                </div>
              </div>

              <div className="hint">
                TikTok tidak menerima caption, judul, atau jadwal lewat API draf. Video masuk ke draf di aplikasi TikTok; buka notifikasi TikTok, tempel caption (disalin otomatis
                saat Anda menekan Kirim), atur jadwal atau terbitkan sendiri, lalu tandai terjadwal di sini. Batas TikTok: 5 draf yang belum diposting dalam 24 jam.
              </div>

              {phase === "galat" && error && <div className="lk-msg bad">{error}</div>}

              <button type="button" className="send-go" disabled={!canSend} onClick={() => void kirim()}>
                <b className="cond">{phase === "galat" ? "Coba lagi" : "Kirim ke draf"}</b>
                <small>{connected ? `ke ${nama}` : "sambungkan akun dulu"}</small>
              </button>
            </>
          ) : phase === "kirim" ? (
            <div className="progress-box">
              <b className="cond">{progress ? STAGE_TEXT[progress.tahap] : "Memulai…"}{progress?.persen != null ? ` ${progress.persen}%` : ""}</b>
              {progress?.pesan && <span className="hint">{progress.pesan}</span>}
              <p className="hint">Jangan tutup Waybill sampai selesai. Video besar bisa memakan beberapa menit.</p>
            </div>
          ) : (
            done && (
              <div className="progress-box">
                <b className="cond ok">{done.status === "MENUNGGU" ? "Terkirim, TikTok masih memproses" : "Video ada di draf TikTok"}</b>
                <div className="hint">ID unggahan {done.publishId}</div>
                <div className="hint">Buka aplikasi TikTok di ponsel, ketuk notifikasi (atau Kotak masuk), lalu selesaikan unggahan.</div>
                {copied && <div className="hint">{copied}</div>}
                {done.peringatan.map((w) => (
                  <div key={w} className="lk-msg bad">
                    {w}
                  </div>
                ))}
                <div className="btnrow">
                  <button type="button" disabled={!caption} onClick={() => void salinCaption()}>
                    Salin caption lagi
                  </button>
                </div>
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
