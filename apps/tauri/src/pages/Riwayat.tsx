// Riwayat (F12): video yang sudah ditandai terjadwal, diambil dari manifest.json di R2.
// Hanya membaca hasil pemindaian; tidak ada data tambahan yang disimpan di komputer.

import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";

import { openInAccountBrowser } from "../lib/browser";
import { shortDate, showTime, videoKey } from "../lib/kalender";
import {
  CLEANUP_DAYS,
  R2_FREE_BYTES,
  buildEntries,
  cleanupCandidates,
  clock,
  dayGroup,
  findLate,
  formatBytes,
  inPeriod,
  type Period,
  type RiwayatEntry,
} from "../lib/riwayat";
import { scanVideos, type ScanResult } from "../lib/scan";
import { loadAccounts, loadR2, PLATFORMS, type PlatformKey } from "../lib/settings";

type Load = { phase: "loading" } | { phase: "error"; message: string } | { phase: "ok"; at: Date };

const STATUS_LABEL = { soon: "akan tayang", live: "sudah tayang", late: "lewat tanggal", undated: "tanpa tanggal" } as const;

export default function Riwayat() {
  const navigate = useNavigate();
  const accounts = useMemo(() => loadAccounts(), []);
  const r2 = useMemo(() => loadR2(), []);

  const [scan, setScan] = useState<ScanResult>({ videos: [], masalah: [] });
  const [load, setLoad] = useState<Load>({ phase: "loading" });
  const [now, setNow] = useState(() => new Date());
  const [account, setAccount] = useState<string>("semua");
  const [platform, setPlatform] = useState<PlatformKey | "semua">("semua");
  const [period, setPeriod] = useState<Period>("bulan-ini");
  const [msg, setMsg] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setLoad({ phase: "loading" });
    try {
      setScan(await scanVideos(r2, accounts));
      setNow(new Date());
      setLoad({ phase: "ok", at: new Date() });
    } catch (e) {
      setLoad({ phase: "error", message: typeof e === "string" ? e : "Pemindaian gagal." });
    }
  }, [r2, accounts]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const accountOf = (id: string) => accounts.find((a) => a.id === id);

  const all = useMemo(() => buildEntries(scan.videos, accounts, now), [scan.videos, accounts, now]);
  const late = useMemo(() => findLate(scan.videos, accounts, now), [scan.videos, accounts, now]);
  const cleanup = useMemo(() => cleanupCandidates(scan.videos, now), [scan.videos, now]);

  const inScope = all.filter((e) => inPeriod(e.markedAt, period, now));
  const shown = inScope.filter(
    (e) =>
      (account === "semua" || e.video.accountId === account) &&
      (platform === "semua" || e.platforms.some((p) => p.key === platform && p.marked)),
  );

  const stats = {
    total: inScope.length,
    live: inScope.filter((e) => e.status === "live").length,
    soon: inScope.filter((e) => e.status === "soon" || e.status === "undated").length,
    missingUrl: inScope.filter((e) => e.missingUrl).length,
  };
  const missingAll = all.filter((e) => e.missingUrl);

  const perAccount = accounts.map((a) => ({ a, n: inScope.filter((e) => e.video.accountId === a.id).length }));
  const maxPer = Math.max(1, ...perAccount.map((x) => x.n));

  const usedBytes = scan.videos.reduce((sum, v) => sum + v.bytes, 0);

  // Kelompokkan per hari penandaan (daftar sudah terurut terbaru dulu).
  const groups: { key: string; label: string; items: RiwayatEntry[] }[] = [];
  for (const e of shown) {
    const g = dayGroup(e.markedAt, now);
    const last = groups[groups.length - 1];
    if (last && last.key === g.key) last.items.push(e);
    else groups.push({ ...g, items: [e] });
  }

  const openInKalender = (e: { video: { accountId: string; id: string } }, platformKey?: PlatformKey) =>
    navigate(`/kalender/${encodeURIComponent(videoKey(e.video))}${platformKey ? `?p=${platformKey}` : ""}`);

  async function openVideo(accountId: string, url: string) {
    setMsg(null);
    try {
      await openInAccountBrowser(accountOf(accountId), url);
    } catch (e) {
      setMsg(typeof e === "string" ? e : "Gagal membuka video.");
    }
  }

  return (
    <main className="riw">
      <div className="riw-main">
        <div className="riw-title">
          <h1 className="cond">Riwayat penjadwalan</h1>
          <span>
            diambil dari manifest.json di R2 ·{" "}
            {load.phase === "loading" ? "memindai R2…" : load.phase === "ok" ? `diperbarui ${clock(load.at)} · ${scan.videos.length} video` : "gagal memindai"}
            <button type="button" className="mini" onClick={() => void refresh()} disabled={load.phase === "loading"}>
              MUAT ULANG
            </button>
          </span>
        </div>

        {load.phase === "error" && <div className="banner bad">{load.message}</div>}
        {msg && <div className="banner bad">{msg}</div>}

        <div className="filters">
          <span className="fl">AKUN</span>
          <button type="button" className={`f ${account === "semua" ? "on" : ""}`} onClick={() => setAccount("semua")}>
            SEMUA
          </button>
          {accounts.map((a) => (
            <button key={a.id} type="button" className={`f ${account === a.id ? "on" : ""}`} onClick={() => setAccount(a.id)}>
              <i style={{ background: a.color }} />
              {a.name}
            </button>
          ))}
          <span className="fl">PLATFORM</span>
          <button type="button" className={`f ${platform === "semua" ? "on" : ""}`} onClick={() => setPlatform("semua")}>
            SEMUA
          </button>
          {PLATFORMS.map((k) => (
            <button key={k} type="button" className={`f ${platform === k ? "on" : ""}`} onClick={() => setPlatform(k)}>
              {k}
            </button>
          ))}
          <span className="sp" />
          <select className="f" value={period} onChange={(e) => setPeriod(e.target.value as Period)} aria-label="Periode">
            <option value="bulan-ini">BULAN INI</option>
            <option value="bulan-lalu">BULAN LALU</option>
            <option value="semua">SEMUA</option>
          </select>
        </div>

        <div className="rstats">
          <div className="rstat">
            <b className="cond">{stats.total}</b>
            <span>video dijadwalkan {period === "bulan-ini" ? "bulan ini" : period === "bulan-lalu" ? "bulan lalu" : "semuanya"}</span>
          </div>
          <div className="rstat">
            <b className="cond">{stats.live}</b>
            <span>sudah tayang</span>
          </div>
          <div className="rstat">
            <b className="cond">{stats.soon}</b>
            <span>akan tayang</span>
          </div>
          <div className="rstat">
            <b className="cond">{stats.missingUrl}</b>
            <span>belum diisi URL</span>
          </div>
          <div className={`rstat ${late.length ? "bad" : ""}`}>
            <b className="cond">{late.length}</b>
            <span>lewat tanggal, belum ditandai</span>
          </div>
        </div>

        {load.phase === "ok" && shown.length === 0 && <p className="empty">Belum ada video yang ditandai terjadwal untuk pilihan ini.</p>}

        {groups.map((g) => (
          <section key={g.key} className="group">
            <div className="gh">
              <h2 className="cond">{g.label}</h2>
              <span>{g.items.length} video ditandai</span>
            </div>
            {g.items.map((e) => {
              const acc = accountOf(e.video.accountId);
              const first = e.platforms.find((p) => p.late) ?? e.platforms.find((p) => p.marked);
              const airedMarked = e.platforms.filter((p) => p.marked && p.aired);
              const lateKeys = e.platforms.filter((p) => p.late).map((p) => p.key);
              const releaseText = e.video.tanggalRilis ? `rilis ${shortDate(e.video.tanggalRilis)}` : "belum ada tanggal rilis";
              return (
                <div
                  key={videoKey(e.video)}
                  className={`rrow ${e.status === "late" ? "attn" : ""}`}
                  onClick={() => openInKalender(e, first?.key)}
                >
                  <div className="tm">{clock(e.markedAt)}</div>
                  <div className="bar" style={{ background: acc?.color ?? "var(--ink)" }} />
                  <div className="rtitle">
                    <div className="who">
                      {(acc?.name ?? e.video.accountId).toUpperCase()} · v{e.video.versi}
                    </div>
                    <div className="ti">{e.video.judul}</div>
                    <div className="rl">
                      {releaseText}
                      {e.video.tanggalRilis && first ? ` · ${showTime(timeOf(e, first.key, acc?.platforms[first.key]))}` : ""}
                      {lateKeys.length > 0 ? ` · ${lateKeys.join(", ")} belum ditandai` : ""}
                    </div>
                  </div>
                  <div className="chips">
                    {e.platforms.map((p) => (
                      <span key={p.key} className={`chip ${p.marked ? "done" : p.late ? "problem" : ""}`}>
                        {p.key}
                      </span>
                    ))}
                  </div>
                  <div className={`state ${e.status}`}>{STATUS_LABEL[e.status]}</div>
                  <div className="links" onClick={(ev) => ev.stopPropagation()}>
                    {airedMarked.length === 0 ? (
                      <span className="lk wait">URL diisi setelah tayang</span>
                    ) : (
                      airedMarked.map((p) =>
                        p.url ? (
                          <button key={p.key} type="button" className="lk" onClick={() => void openVideo(e.video.accountId, p.url as string)}>
                            {p.key} ↗
                          </button>
                        ) : (
                          <button key={p.key} type="button" className="lk no" onClick={() => openInKalender(e, p.key)}>
                            {p.key} + URL
                          </button>
                        ),
                      )
                    )}
                  </div>
                </div>
              );
            })}
          </section>
        ))}
      </div>

      <aside className="riw-side">
        <div className="rbox">
          <h3 className="cond">
            Perlu perhatian <small>{(late.length ? 1 : 0) + (missingAll.length ? 1 : 0)}</small>
          </h3>
          <div className="inner">
            {late.length === 0 && missingAll.length === 0 && <p className="small">Tidak ada yang perlu diperhatikan.</p>}
            {late.length > 0 && (
              <div className="todo r">
                <b>Lewat tanggal, belum ditandai ({late.length})</b>
                {late.slice(0, 3).map((l) => (
                  <div key={videoKey(l.video)} className="todo-item">
                    {accountOf(l.video.accountId)?.name ?? l.video.accountId} · {l.video.judul} — {l.platforms.join(", ")} rilis{" "}
                    {l.video.tanggalRilis ? shortDate(l.video.tanggalRilis) : ""} belum ditandai terjadwal.
                  </div>
                ))}
                {late.length > 3 && <div className="small">dan {late.length - 3} lainnya</div>}
                <button type="button" className="act" onClick={() => openInKalender(late[0], late[0].platforms[0])}>
                  BUKA LABEL KIRIM
                </button>
              </div>
            )}
            {missingAll.length > 0 && (
              <div className="todo">
                <b>{missingAll.length} video belum punya URL</b>
                Sudah tayang tapi URL belum ditempel. Tanpa URL, video tidak bisa dibuka dari sini.
                <br />
                <button
                  type="button"
                  className="act"
                  onClick={() => openInKalender(missingAll[0], missingAll[0].platforms.find((p) => p.marked && p.aired && !p.url)?.key)}
                >
                  ISI URL
                </button>
              </div>
            )}
          </div>
        </div>

        <div className="rbox">
          <h3 className="cond">Per akun · {period === "bulan-ini" ? "bulan ini" : period === "bulan-lalu" ? "bulan lalu" : "semua"}</h3>
          <div className="inner">
            {perAccount.map(({ a, n }) => (
              <div className="racc" key={a.id}>
                <span>{a.name}</span>
                <div className="bg">
                  <div className="fg" style={{ width: `${(n / maxPer) * 100}%`, background: a.color }} />
                </div>
                <em>{n}</em>
              </div>
            ))}
            <div className="small">jumlah video yang sudah ditandai terjadwal</div>
          </div>
        </div>

        <div className="rbox">
          <h3 className="cond">
            Penyimpanan R2 <small>F14</small>
          </h3>
          <div className="inner">
            <div className="meter">
              <div style={{ width: `${Math.min(100, (usedBytes / R2_FREE_BYTES) * 100)}%` }} />
            </div>
            <div className="small">
              <b className="big-n">{formatBytes(usedBytes)}</b> dari 10 GB gratis · {scan.videos.length} video
            </div>
            <div className="small gap">
              {cleanup.count} MP4 sudah terjadwal lebih dari {CLEANUP_DAYS} hari (±{formatBytes(cleanup.bytes)}). Manifest, caption, dan URL tetap
              tersimpan.
            </div>
            <button type="button" className="btn" disabled title="Penghapusan di R2 belum dibangun">
              HAPUS MP4 LAMA DI R2 ({cleanup.count}) · MENYUSUL
            </button>
          </div>
        </div>

        <div className="later">
          <h3 className="cond">Analisis performa</h3>
          <p>Menyusul setelah alur kirim berjalan: views, like, dan retensi per video dan platform. Memakai URL di atas sebagai kunci.</p>
        </div>
      </aside>
    </main>
  );
}

/** Jam efektif satu platform pada video: jam khusus video, kalau tidak jam bawaan akun. */
function timeOf(entry: RiwayatEntry, key: PlatformKey, accountDefault: string | undefined): string | undefined {
  const state = entry.video.platforms.find((p) => p.platform === entry.platforms.find((x) => x.key === key)?.platform);
  return state?.jam ?? accountDefault;
}
