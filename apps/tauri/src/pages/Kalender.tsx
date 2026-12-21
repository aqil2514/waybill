// Kalender mingguan (F5, F6, F11): video per akun per tanggal dari pemindaian R2,
// baki "Belum diberi tanggal", dan panel Label Kirim di kanan.

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";

import {
  DAY_NAMES,
  MONTH_NAMES,
  addDays,
  cardTime,
  findConflicts,
  fromIso,
  isoWeek,
  mondayOf,
  shortDate,
  showTime,
  slotsOf,
  statusOf,
  toIso,
  videoKey,
  weekLabel,
} from "../lib/kalender";
import LabelKirim from "../components/LabelKirim";
import { scanVideos, setReleaseDate, type ScanResult, type VideoItem } from "../lib/scan";
import { loadAccounts, loadR2, type Account } from "../lib/settings";

type Load = { phase: "loading" } | { phase: "error"; message: string } | { phase: "ok"; at: Date };

/** Tombol "Pilih tanggal" yang membuka pemilih tanggal bawaan. */
function DatePick({ label, value, onPick, className }: { label: string; value?: string | null; onPick: (iso: string) => void; className?: string }) {
  const ref = useRef<HTMLInputElement>(null);
  return (
    <>
      <button
        type="button"
        className={className}
        onClick={(e) => {
          e.stopPropagation();
          ref.current?.showPicker?.();
        }}
      >
        {label}
      </button>
      <input
        ref={ref}
        type="date"
        className="date-hidden"
        value={value ?? ""}
        tabIndex={-1}
        onChange={(e) => e.target.value && onPick(e.target.value)}
      />
    </>
  );
}

function Chips({ video, account }: { video: VideoItem; account: Account | undefined }) {
  const missingPlatform = (platform: string) => video.kurang.some((k) => k === `caption:${platform}`);
  return (
    <div className="chips">
      {slotsOf(video, account).map((s) => {
        const state = missingPlatform(s.state.platform) ? "problem" : s.state.state === "terjadwal" ? "done" : "ready";
        return (
          <span key={s.key} className={`chip ${state}`}>
            {s.key}
          </span>
        );
      })}
    </div>
  );
}

export default function Kalender() {
  const navigate = useNavigate();
  const { videoId } = useParams();
  const [search] = useSearchParams();
  const initialTab = search.get("p");
  const accounts = useMemo(() => loadAccounts(), []);
  const r2 = useMemo(() => loadR2(), []);

  const [scan, setScan] = useState<ScanResult>({ videos: [], masalah: [] });
  const [load, setLoad] = useState<Load>({ phase: "loading" });
  const [monday, setMonday] = useState(() => mondayOf(new Date()));
  const [notice, setNotice] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setLoad({ phase: "loading" });
    try {
      setScan(await scanVideos(r2, accounts));
      setLoad({ phase: "ok", at: new Date() });
    } catch (e) {
      setLoad({ phase: "error", message: typeof e === "string" ? e : "Pemindaian gagal." });
    }
  }, [r2, accounts]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const accountOf = (id: string) => accounts.find((a) => a.id === id);
  const conflicts = useMemo(() => findConflicts(scan.videos, accounts), [scan.videos, accounts]);

  const days = Array.from({ length: 7 }, (_, i) => addDays(monday, i));
  const todayIso = toIso(new Date());
  const undated = scan.videos.filter((v) => !v.tanggalRilis);
  const selected = scan.videos.find((v) => videoKey(v) === videoId) ?? null;

  // Dibuka dari Riwayat: tampilkan minggu video itu (sekali saja, saat datanya baru termuat).
  const jumped = useRef<string | null>(null);
  useEffect(() => {
    if (selected?.tanggalRilis && jumped.current !== videoKey(selected)) {
      jumped.current = videoKey(selected);
      setMonday(mondayOf(fromIso(selected.tanggalRilis)));
    }
  }, [selected]);

  const counts = {
    siap: scan.videos.filter((v) => statusOf(v) === "siap").length,
    kurang: scan.videos.filter((v) => statusOf(v) === "kurang").length,
    terjadwal: scan.videos.filter((v) => statusOf(v) === "terjadwal").length,
  };

  const patchVideo = (video: VideoItem, fn: (v: VideoItem) => VideoItem) =>
    setScan((s) => ({ ...s, videos: s.videos.map((v) => (videoKey(v) === videoKey(video) ? fn(v) : v)) }));

  /** F6: simpan tanggal. Layar diperbarui dulu; kalau gagal, dikembalikan dan pesan ditampilkan. */
  async function chooseDate(video: VideoItem, iso: string) {
    const before = video.tanggalRilis;
    const patch = (tanggal: string | null) =>
      setScan((s) => ({ ...s, videos: s.videos.map((v) => (videoKey(v) === videoKey(video) ? { ...v, tanggalRilis: tanggal } : v)) }));
    setNotice(null);
    patch(iso);
    setMonday(mondayOf(fromIso(iso)));
    try {
      await setReleaseDate(r2, video.folder, iso);
    } catch (e) {
      patch(before);
      setNotice(typeof e === "string" ? e : "Tanggal gagal disimpan.");
    }
  }

  const open = (v: VideoItem) => navigate(`/kalender/${encodeURIComponent(videoKey(v))}`);

  function Card({ video }: { video: VideoItem }) {
    const account = accountOf(video.accountId);
    const note = conflicts.notes.get(videoKey(video));
    const status = statusOf(video);
    const cls = ["vcard", `acc-${video.accountId}`, status === "kurang" || note ? "warn" : "", status === "terjadwal" ? "sched" : "", selected && videoKey(selected) === videoKey(video) ? "sel" : ""].join(" ");
    return (
      <button type="button" className={cls} style={{ ["--acc" as string]: account?.color }} onClick={() => open(video)}>
        <span className="vmeta">
          {video.tanggalRilis ? shortDate(video.tanggalRilis) : ""} · {showTime(cardTime(video, account))}
        </span>
        <span className="vtitle">{video.judul}</span>
        <Chips video={video} account={account} />
        {status === "kurang" && <span className="vnote">! kurang: {video.kurang.join(", ")}</span>}
        {note && <span className="vnote">! {note}</span>}
        {status === "terjadwal" && <span className="stamp">Dijadwalkan</span>}
      </button>
    );
  }

  const warnings = [
    ...(conflicts.summaries.length ? [`${conflicts.summaries.length} slot sama`] : []),
    ...(counts.kurang ? [`${counts.kurang} video belum lengkap`] : []),
    ...(scan.masalah.length ? [`${scan.masalah.length} folder bermasalah`] : []),
  ];

  return (
    <main className="kal">
      <div className="kal-bar">
        <div className="kal-week cond">
          Minggu {isoWeek(monday)} <span>/</span> {weekLabel(monday)}
        </div>
        <div className="kal-nav">
          <button type="button" onClick={() => setMonday((m) => addDays(m, -7))} aria-label="Minggu sebelumnya">
            ‹
          </button>
          <button type="button" onClick={() => setMonday(mondayOf(new Date()))}>
            Hari ini
          </button>
          <button type="button" onClick={() => setMonday((m) => addDays(m, 7))} aria-label="Minggu berikutnya">
            ›
          </button>
        </div>
      </div>

      <div className="kal-layout">
        <div className="kal-main">
          <div className="stats">
            <span className="stat">{counts.siap} siap kirim</span>
            <span className="stat">{counts.kurang} kurang isi</span>
            <span className="stat">{counts.terjadwal} dijadwalkan</span>
            {warnings.length > 0 && <span className="stat bad">{warnings.join(" · ")}</span>}
            <span className="stat-note">
              {load.phase === "loading" && "memindai R2…"}
              {load.phase === "ok" && `R2 ${load.at.getHours().toString().padStart(2, "0")}.${load.at.getMinutes().toString().padStart(2, "0")} · ${scan.videos.length} video`}
              <button type="button" className="mini" onClick={() => void refresh()} disabled={load.phase === "loading"}>
                MUAT ULANG
              </button>
            </span>
          </div>

          {load.phase === "error" && <div className="banner bad">{load.message}</div>}
          {notice && <div className="banner bad">{notice}</div>}

          <div className="grid">
            <div className="corner" />
            {days.map((d, i) => {
              const iso = toIso(d);
              return (
                <div key={iso} className={`dayhead ${iso === todayIso ? "today" : ""}`}>
                  <span className="dn cond">{DAY_NAMES[i]}</span>
                  <span className="dd cond">{d.getDate()}</span>
                  {d.getDate() === 1 || i === 0 ? <span className="dm">{MONTH_NAMES[d.getMonth()]}</span> : null}
                </div>
              );
            })}

            {accounts.map((a) => (
              <Fragment key={a.id}>
                <div className="acct" style={{ background: a.color }}>
                  <span className="an cond">{a.name}</span>
                  <span className="ap">{Object.keys(a.platforms).join(" ")}</span>
                </div>
                {days.map((d) => {
                  const iso = toIso(d);
                  const items = scan.videos
                    .filter((v) => v.accountId === a.id && v.tanggalRilis === iso)
                    .sort((x, y) => (cardTime(x, a) ?? "").localeCompare(cardTime(y, a) ?? ""));
                  return (
                    <div key={iso} className={`cell ${iso === todayIso ? "today" : ""}`}>
                      {items.map((v) => (
                        <Card key={videoKey(v)} video={v} />
                      ))}
                    </div>
                  );
                })}
              </Fragment>
            ))}
          </div>

          <section className="tray">
            <header>
              <h2 className="cond">Belum diberi tanggal · {undated.length + scan.masalah.length}</h2>
              <span>klik Pilih tanggal</span>
            </header>
            <div className="tray-body">
              {undated.map((v) => {
                const account = accountOf(v.accountId);
                return (
                  <div key={videoKey(v)} className={`tcard ${selected && videoKey(selected) === videoKey(v) ? "sel" : ""}`} onClick={() => open(v)}>
                    <span className="vmeta">{account?.name ?? v.accountId}</span>
                    <span className="vtitle">{v.judul}</span>
                    {!v.lengkap && <span className="vnote">! kurang: {v.kurang.join(", ")}</span>}
                    <div className="trow">
                      <Chips video={v} account={account} />
                      <DatePick label="PILIH TANGGAL" className="pick" onPick={(iso) => void chooseDate(v, iso)} />
                    </div>
                  </div>
                );
              })}
              {scan.masalah.map((m) => (
                <div key={m.accountId + m.folder} className="tcard problem">
                  <span className="vmeta">{accountOf(m.accountId)?.name ?? m.accountId}</span>
                  <span className="vtitle">{m.folder}</span>
                  <span className="vnote">! {m.pesan}</span>
                </div>
              ))}
              {load.phase === "ok" && undated.length + scan.masalah.length === 0 && <p className="empty">Semua video sudah punya tanggal.</p>}
            </div>
          </section>
        </div>

        <aside className="panel">
          {selected ? (
            <LabelKirim
              key={videoKey(selected) + (initialTab ?? "")}
              initialTab={initialTab}
              video={selected}
              account={accountOf(selected.accountId)}
              r2={r2}
              onPatch={(fn) => patchVideo(selected, fn)}
              renderDatePick={(label, className) => (
                <DatePick label={label} value={selected.tanggalRilis} className={className} onPick={(iso) => void chooseDate(selected, iso)} />
              )}
            />
          ) : (
            <div className="panel-empty">
              <h2 className="cond">Label Kirim</h2>
              <p>Pilih satu video di kalender atau baki untuk melihat isinya.</p>
            </div>
          )}
        </aside>
      </div>
    </main>
  );
}
