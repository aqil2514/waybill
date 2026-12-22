// Dialog "Jadwalkan ke Instagram": memeriksa dan mengubah isian sebelum tugas dikirim ke Worker.
// Video tidak diunduh: Worker membacanya langsung dari R2 dan menerbitkannya tepat waktu.
// Perubahan caption hanya berlaku untuk jadwal ini; caption di R2 tidak ditimpa.

import { useEffect, useState } from "react";

import { checkWorker, igCaptionProblem, igScheduleProblem, scheduleInstagram, type IgScheduleResult, type WorkerStatus } from "../lib/instagram";
import { fromIso, shortDate, showTime } from "../lib/kalender";
import { errorText, nowIso } from "../lib/kirim";
import type { VideoItem } from "../lib/scan";
import type { Account, R2Config } from "../lib/settings";

export interface IgSentInfo {
  result: IgScheduleResult;
  tanggal: string;
  jamKhusus: string | null;
  jamDiubah: boolean;
  terjadwalPada: string;
}

interface Props {
  video: VideoItem;
  account: Account;
  r2: R2Config;
  /** Caption dari caption/instagram-reels.txt. */
  caption: string;
  initialJam: string;
  defaultJam: string | undefined;
  onClose: () => void;
  onSent: (info: IgSentInfo) => void;
}

type Phase = "form" | "kirim" | "selesai" | "galat";

/** Pesan kalau Worker belum siap untuk akun ini, atau null kalau siap. */
export function workerBlocker(worker: WorkerStatus | null, igId: string | undefined): string | null {
  if (!igId) return "Akun ini belum punya akun Instagram. Sambungkan Halaman Facebook di Pengaturan.";
  if (worker === null) return "Memeriksa Worker…";
  if (worker.state === "belum") return "Worker belum diisi di Pengaturan.";
  if (worker.state === "galat") return worker.pesan ?? "Worker tidak bisa dihubungi.";
  const t = worker.akun.find((a) => a.igId === igId);
  if (!t) return "Token Instagram belum ada di Worker. Sambungkan ulang Halaman di Pengaturan.";
  if (t.status !== "ok") return "Token Instagram kedaluwarsa. Sambungkan ulang Halaman di Pengaturan.";
  return null;
}

export default function KirimInstagramDialog({ video, account, r2, caption: initialCaption, initialJam, defaultJam, onClose, onSent }: Props) {
  const igId = account.igId ?? "";
  const [caption, setCaption] = useState(initialCaption);
  const [tanggal, setTanggal] = useState(video.tanggalRilis ?? "");
  const [jam, setJam] = useState(initialJam);
  const [feed, setFeed] = useState(true);

  const [worker, setWorker] = useState<WorkerStatus | null>(null);
  const [phase, setPhase] = useState<Phase>("form");
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<IgScheduleResult | null>(null);

  useEffect(() => {
    let cancelled = false;
    checkWorker()
      .then((s) => !cancelled && setWorker(s))
      .catch(() => !cancelled && setWorker({ state: "galat", pesan: "Tidak bisa memeriksa Worker.", akun: [] }));
    return () => {
      cancelled = true;
    };
  }, []);

  const sending = phase === "kirim";
  const blocker = workerBlocker(worker, account.igId);
  const problem = igCaptionProblem(caption) ?? igScheduleProblem(tanggal, jam);
  const canSend = phase === "form" && !blocker && !problem && Boolean(video.mp4);

  async function kirim() {
    if (!canSend || !video.mp4) return;
    const terjadwalPada = nowIso();
    const jamDiubah = jam !== initialJam;
    const jamKhusus = !jam || jam === defaultJam ? null : jam;
    setPhase("kirim");
    setError(null);
    try {
      const result = await scheduleInstagram({
        config: r2,
        accountId: video.accountId,
        igId,
        folder: video.folder,
        mp4: video.mp4,
        caption,
        tanggal,
        jam,
        shareToFeed: feed,
        terjadwalPada,
        ubahTanggal: tanggal !== video.tanggalRilis,
        ubahJam: jamDiubah,
        jamKhusus,
      });
      setDone(result);
      setPhase("selesai");
      if (result.manifestTersimpan) onSent({ result, tanggal, jamKhusus, jamDiubah, terjadwalPada });
    } catch (e) {
      setError(errorText(e, "Penjadwalan gagal."));
      setPhase("galat");
    }
  }

  const nama = account.igUsername ? `@${account.igUsername}` : "Instagram";

  return (
    <div className="modal-back" role="presentation">
      <div className="modal" role="dialog" aria-modal="true" aria-label="Jadwalkan ke Instagram">
        <header>
          <h2 className="cond">Jadwalkan ke Instagram</h2>
          <button type="button" className="mini ghost" disabled={sending} onClick={onClose}>
            {phase === "selesai" ? "TUTUP" : "BATAL"}
          </button>
        </header>

        <div className="modal-body">
          {phase === "form" || phase === "galat" ? (
            <>
              <div className="field">
                <span className="flabel">Tujuan</span>
                <div className={blocker ? "bad" : "ok"}>{blocker ? blocker : `${nama} (${account.name}) lewat Worker`}</div>
              </div>

              <div className="field">
                <label className="flabel" htmlFor="ig-cap">
                  Caption · {[...caption].length} / 2200 karakter
                </label>
                <textarea id="ig-cap" rows={7} value={caption} onChange={(e) => setCaption(e.target.value)} />
                <div className="hint">Perubahan hanya untuk jadwal ini; caption di R2 tidak diubah.</div>
              </div>

              <div className="row2">
                <div className="field">
                  <label className="flabel" htmlFor="ig-tgl">
                    Tanggal tayang (WIB)
                  </label>
                  <input id="ig-tgl" type="date" value={tanggal} onChange={(e) => setTanggal(e.target.value)} />
                </div>
                <div className="field">
                  <label className="flabel" htmlFor="ig-jam">
                    Jam tayang (WIB)
                  </label>
                  <input id="ig-jam" type="time" value={jam} onChange={(e) => setJam(e.target.value)} />
                </div>
              </div>
              <div className="hint">
                Worker menerbitkan Reel ini otomatis (publik) pada {tanggal && jam ? `${shortDate(tanggal)} ${fromIso(tanggal).getFullYear()} ${showTime(jam)}` : "jadwal ini"}, kira-kira
                dalam 1 sampai 2 menit dari jam itu. Jadwal harus lebih dari 5 menit dari sekarang. Perubahan tanggal atau jam ikut disimpan ke manifest.
              </div>

              <div className="field">
                <span className="flabel">Tampilan</span>
                <label className="check">
                  <input type="checkbox" checked={feed} onChange={(e) => setFeed(e.target.checked)} />
                  Tampilkan juga di grid profil (feed)
                </label>
              </div>

              <div className="field">
                <span className="flabel">Video</span>
                <div className={video.mp4 ? "ok" : "bad"}>
                  {video.mp4 ? `${video.mp4.file} · ${(video.mp4.bytes / 1048576).toFixed(1).replace(".", ",")} MB · dibaca Worker langsung dari R2 (tidak diunduh ke komputer)` : "MP4 belum ada di R2"}
                </div>
                <div className="hint">Reels: rasio 9:16, 3 detik sampai 15 menit, maksimal 300 MB. Cover diambil Instagram dari videonya.</div>
              </div>

              {problem && <div className="lk-msg bad">{problem}</div>}
              {phase === "galat" && error && <div className="lk-msg bad">{error}</div>}

              <button type="button" className="send-go" disabled={!canSend} onClick={() => void kirim()}>
                <b className="cond">{phase === "galat" ? "Coba lagi" : "Jadwalkan"}</b>
                <small>{blocker ? "Worker belum siap" : `ke ${nama}`}</small>
              </button>
            </>
          ) : phase === "kirim" ? (
            <div className="progress-box">
              <b className="cond">Mengirim jadwal ke Worker…</b>
            </div>
          ) : (
            done && (
              <div className="progress-box">
                <b className="cond ok">Dijadwalkan di Worker</b>
                <div className="hint">Tayang {done.publishAt.replace("T", " ").replace(":00+07:00", " WIB")}. Waybill boleh ditutup: Worker bekerja sendiri.</div>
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
