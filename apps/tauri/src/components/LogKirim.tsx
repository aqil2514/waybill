// Bagian "Log kirim" di Pengaturan (F23): daftar kejadian terbaru, buka folder, hapus log.

import { useCallback, useEffect, useState } from "react";

import {
  clearSendLog,
  openSendLogFolder,
  peristiwaText,
  readSendLog,
  ukuranText,
  waktuLog,
  type SendLogSummary,
} from "../lib/sendlog";
import type { Account } from "../lib/settings";

const TAMPIL = 8;

function errText(e: unknown): string {
  return typeof e === "string" ? e : e instanceof Error ? e.message : "Terjadi galat.";
}

export default function LogKirim({ accounts }: { accounts: Account[] }) {
  const [ringkas, setRingkas] = useState<SendLogSummary | null>(null);
  const [galat, setGalat] = useState<string | null>(null);
  const [konfirmasi, setKonfirmasi] = useState(false);

  const muat = useCallback(async () => {
    try {
      setRingkas(await readSendLog(TAMPIL));
      setGalat(null);
    } catch (e) {
      setGalat(errText(e));
    }
  }, []);

  useEffect(() => {
    void muat();
  }, [muat]);

  const namaAkun = (id: string) => accounts.find((a) => a.id === id)?.name ?? id;

  async function buka() {
    try {
      await openSendLogFolder();
      setGalat(null);
    } catch (e) {
      setGalat(errText(e));
    }
  }

  async function hapus() {
    if (!konfirmasi) {
      setKonfirmasi(true);
      return;
    }
    setKonfirmasi(false);
    try {
      await clearSendLog();
      await muat();
    } catch (e) {
      setGalat(errText(e));
    }
  }

  return (
    <section className="label">
      <div className="label-top">
        <h2 className="cond">Log kirim</h2>
        <small>F23</small>
      </div>
      <div className="label-body">
        <div className="hint">
          Waybill mencatat tiap pengiriman ke YouTube dan sambungan akun di komputer ini saja: waktu, akun, tahap, hasil, dan pesan galat.
          Token dan alamat sesi unggah tidak ikut dicatat. Log tidak dikirim ke mana pun.
        </div>

        {ringkas && ringkas.entri.length === 0 && <div className="hint">Belum ada catatan.</div>}
        {ringkas && ringkas.entri.length > 0 && (
          <ul className="sendlog">
            {ringkas.entri.map((e, i) => (
              <li key={`${e.waktu}-${i}`} className={`sl-${e.hasil}`}>
                <span className="sl-t mono">{waktuLog(e.waktu)}</span>
                <span className="sl-b">
                  <b>{namaAkun(e.akun)}</b> · {peristiwaText(e)}
                  {e.folder && <span className="sl-f mono"> {e.folder.split("/").filter(Boolean).pop()}</span>}
                  {e.pesan && <span className="sl-m">{e.pesan}</span>}
                </span>
                <span className="sl-h">{e.hasil === "ok" ? "OK" : e.hasil === "gagal" ? "GAGAL" : "CATATAN"}</span>
              </li>
            ))}
          </ul>
        )}

        {ringkas && (
          <div className="hint">
            {ringkas.total} catatan, {ukuranText(ringkas.ukuranByte)}. Disimpan di <code>{ringkas.folder}</code>
            {ringkas.total > TAMPIL ? ` (tampil ${TAMPIL} terbaru).` : "."} Setelah sekitar 1000 baris, yang lama dibuang otomatis.
          </div>
        )}
        {galat && <div className="hint err">{galat}</div>}

        <div className="dir-actions">
          <button type="button" className="mini" onClick={() => void muat()}>
            SEGARKAN
          </button>
          <button type="button" className="mini" onClick={() => void buka()}>
            BUKA FOLDER LOG
          </button>
          <button
            type="button"
            className="mini danger"
            disabled={!ringkas || ringkas.total === 0}
            onClick={() => void hapus()}
            onBlur={() => setKonfirmasi(false)}
          >
            {konfirmasi ? "YAKIN? HAPUS SEMUA" : "HAPUS LOG"}
          </button>
        </div>
      </div>
    </section>
  );
}
