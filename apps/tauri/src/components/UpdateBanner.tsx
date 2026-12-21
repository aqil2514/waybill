// Spanduk "versi baru tersedia" di bawah header. Memeriksa sekali saat aplikasi dibuka, diam-diam:
// kalau tidak ada versi baru atau tidak ada internet, tidak menampilkan apa pun.

import { useEffect, useState } from "react";

import { checkForUpdate, installUpdate, updateError, type Update } from "../lib/updater";

const DISMISS_KEY = "cs.updateDismissed";

export default function UpdateBanner() {
  const [update, setUpdate] = useState<Update | null>(null);
  const [progress, setProgress] = useState<number | null | "idle">("idle");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const timer = window.setTimeout(() => {
      checkForUpdate()
        .then((u) => {
          if (!cancelled && u && sessionStorage.getItem(DISMISS_KEY) !== u.version) setUpdate(u);
        })
        .catch(() => undefined); // tanpa internet atau belum ada rilis: abaikan
    }, 2500);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, []);

  if (!update) return null;

  const installing = progress !== "idle";

  async function install() {
    if (!update) return;
    setError(null);
    setProgress(null);
    try {
      await installUpdate(update, setProgress);
    } catch (e) {
      setProgress("idle");
      setError(updateError(e));
    }
  }

  return (
    <div className="update-banner" role="status">
      <span>
        <b>Waybill {update.version}</b> sudah tersedia.{" "}
        {installing
          ? `Mengunduh pembaruan${typeof progress === "number" ? ` ${progress}%` : ""}… Waybill akan menutup dan terbuka lagi sendiri.`
          : "Pengaturan Anda tetap tersimpan."}
        {error && <em> {error}</em>}
      </span>
      {!installing && (
        <span className="actions">
          <button type="button" className="mini" onClick={() => void install()}>
            PERBARUI SEKARANG
          </button>
          <button
            type="button"
            className="mini ghost"
            onClick={() => {
              sessionStorage.setItem(DISMISS_KEY, update.version);
              setUpdate(null);
            }}
          >
            NANTI
          </button>
        </span>
      )}
    </div>
  );
}
