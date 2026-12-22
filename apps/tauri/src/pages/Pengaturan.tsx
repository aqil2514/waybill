import { invoke } from "@tauri-apps/api/core";
import { open as pickFolder } from "@tauri-apps/plugin-dialog";
import { useEffect, useMemo, useState } from "react";

import { appVersion, checkForUpdate, installUpdate, updateError, type Update } from "../lib/updater";
import LogKirim from "../components/LogKirim";
import {
  FB_APP_ID,
  FB_APP_SECRET,
  FB_CONFIG_ID,
  checkFacebook,
  connectFacebook,
  disconnectFacebook,
  fbStatusText,
  type FbPage,
  type FbStatus,
} from "../lib/facebook";
import {
  TT_CLIENT_KEY,
  TT_CLIENT_SECRET,
  checkTiktok,
  connectTiktok,
  disconnectTiktok,
  ttStatusText,
  type TtStatus,
} from "../lib/tiktok";
import { WORKER_KEY, WORKER_URL, checkWorker, syncInstagram, type WorkerStatus } from "../lib/instagram";
import { listBrowsers, openUploadPage, type BrowserInfo } from "../lib/browser";
import {
  GOOGLE_CLIENT_ID,
  GOOGLE_CLIENT_SECRET,
  checkYoutube,
  connectYoutube,
  DEFAULT_YT_CATEGORY,
  disconnectYoutube,
  statusText,
  YT_CATEGORIES,
  type YoutubeStatus,
} from "../lib/youtube";
import {
  ACCOUNT_COLORS,
  PLATFORMS,
  PLATFORM_NAMES,
  loadAccounts,
  loadDownloadDir,
  loadR2,
  loadUploadUrls,
  persistR2,
  revealR2Secret,
  saveAccounts,
  saveDownloadDir,
  saveUploadUrls,
  type Account,
  type BrowserChoice,
  type PlatformKey,
  type R2Config,
  type UploadUrls,
} from "../lib/settings";

interface R2TestResult {
  folders: string[];
  rootObjects: number;
  latencyMs: number;
}

type TesState =
  | { status: "idle" }
  | { status: "kosong" }
  | { status: "loading" }
  | { status: "ok"; result: R2TestResult; belumAda: string[] }
  | { status: "gagal"; pesan: string };

function slugify(text: string): string {
  return text
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

type Tab = "koneksi" | "akun" | "unggah" | "aplikasi";
type Panel = "r2" | "google" | "facebook" | "worker" | "tiktok";

export default function Pengaturan() {
  const [tab, setTab] = useState<Tab>("koneksi");
  const [panel, setPanel] = useState<Panel>("r2");
  const [openAcc, setOpenAcc] = useState<string | null>(null);
  const [saved, setSaved] = useState(() => ({ r2: loadR2(), accounts: loadAccounts(), urls: loadUploadUrls(), downloadDir: loadDownloadDir() }));
  const [r2, setR2] = useState<R2Config>(saved.r2);
  const [accounts, setAccounts] = useState<Account[]>(saved.accounts);
  const [urls, setUrls] = useState<UploadUrls>(saved.urls);
  const [downloadDir, setDownloadDir] = useState(saved.downloadDir);
  const [dirError, setDirError] = useState<string | null>(null);
  const [version, setVersion] = useState("");
  const [upd, setUpd] = useState<{ phase: "idle" | "checking" | "latest" | "found" | "installing" | "error"; update?: Update; pesan?: string; persen?: number | null }>({ phase: "idle" });
  const [browsers, setBrowsers] = useState<BrowserInfo[]>([]);
  const [bukaPesan, setBukaPesan] = useState<Record<string, string>>({});

  // Daftar browser dan profil hanya tersedia di jendela Tauri.
  useEffect(() => {
    listBrowsers()
      .then(setBrowsers)
      .catch(() => setBrowsers([]));
  }, []);
  const [showAccessKey, setShowAccessKey] = useState(false);
  const [showSecret, setShowSecret] = useState(false);
  const [revealed, setRevealed] = useState<string | null>(null);
  const [secretError, setSecretError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [tes, setTes] = useState<TesState>({ status: "idle" });
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);

  useEffect(() => {
    appVersion()
      .then(setVersion)
      .catch(() => setVersion(""));
  }, []);

  async function periksaPembaruan() {
    setUpd({ phase: "checking" });
    try {
      const u = await checkForUpdate();
      setUpd(u ? { phase: "found", update: u } : { phase: "latest" });
    } catch (e) {
      setUpd({ phase: "error", pesan: updateError(e) });
    }
  }

  async function pasangPembaruan() {
    const update = upd.update;
    if (!update) return;
    setUpd({ phase: "installing", update, persen: null });
    try {
      await installUpdate(update, (persen) => setUpd({ phase: "installing", update, persen }));
    } catch (e) {
      setUpd({ phase: "error", pesan: updateError(e) });
    }
  }

  async function choosePickDir() {
    setDirError(null);
    try {
      const picked = await pickFolder({ directory: true, multiple: false, defaultPath: downloadDir || undefined, title: "Pilih folder unduhan" });
      if (typeof picked === "string") setDownloadDir(picked);
    } catch {
      setDirError("Tidak bisa membuka pemilih folder. Ketik jalurnya langsung.");
    }
  }

  // F16/F17: kredensial aplikasi Google dan sambungan YouTube per akun.
  const [googleId, setGoogleId] = useState("");
  const [googleSecret, setGoogleSecret] = useState("");
  const [googleSecretSaved, setGoogleSecretSaved] = useState(false);
  const [googlePesan, setGooglePesan] = useState<{ teks: string; galat: boolean } | null>(null);
  const [yt, setYt] = useState<Record<string, { sibuk: boolean; status?: YoutubeStatus; pesan?: string }>>({});

  const setYtFor = (id: string, patch: { sibuk?: boolean; status?: YoutubeStatus; pesan?: string }) =>
    setYt((m) => ({ ...m, [id]: { ...m[id], ...patch, sibuk: patch.sibuk ?? false } }));

  const periksaYt = (id: string) => {
    setYtFor(id, { sibuk: true, pesan: undefined });
    checkYoutube(id)
      .then((status) => setYtFor(id, { sibuk: false, status }))
      .catch(() => setYtFor(id, { sibuk: false }));
  };

  useEffect(() => {
    // Hanya jalan di jendela Tauri; di browser biasa semua panggilan gagal dan diabaikan.
    invoke<string | null>("secret_get", { name: GOOGLE_CLIENT_ID })
      .then((v) => setGoogleId(v ?? ""))
      .catch(() => {});
    invoke<boolean>("secret_has", { name: GOOGLE_CLIENT_SECRET })
      .then(setGoogleSecretSaved)
      .catch(() => {});
    saved.accounts.filter((a) => "YT" in a.platforms).forEach((a) => periksaYt(a.id));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const simpanGoogle = async () => {
    setGooglePesan(null);
    try {
      if (googleId.trim()) await invoke("secret_set", { name: GOOGLE_CLIENT_ID, value: googleId.trim() });
      if (googleSecret.trim()) {
        await invoke("secret_set", { name: GOOGLE_CLIENT_SECRET, value: googleSecret.trim() });
        setGoogleSecretSaved(true);
        setGoogleSecret("");
      }
      setGooglePesan({ teks: "Tersimpan di Windows Credential Manager.", galat: false });
    } catch (err) {
      setGooglePesan({ teks: typeof err === "string" ? err : "Gagal menyimpan. Penyimpanan aman hanya ada di jendela aplikasi.", galat: true });
    }
  };

  const sambungkanYt = async (account: Account) => {
    setYtFor(account.id, { sibuk: true, pesan: "Menunggu login di browser..." });
    try {
      const status = await connectYoutube(account);
      setYtFor(account.id, { sibuk: false, status, pesan: undefined });
    } catch (err) {
      setYtFor(account.id, { sibuk: false, pesan: typeof err === "string" ? err : "Gagal menyambungkan." });
    }
  };

  const putuskanYt = async (account: Account) => {
    setYtFor(account.id, { sibuk: true, pesan: undefined });
    try {
      await disconnectYoutube(account.id);
      setYtFor(account.id, { sibuk: false, status: { state: "belum", channel: null, pesan: null } });
    } catch (err) {
      setYtFor(account.id, { sibuk: false, pesan: typeof err === "string" ? err : "Gagal memutuskan." });
    }
  };

  // Facebook (Halaman): kredensial aplikasi Meta dan Halaman per akun.
  const [fbAppId, setFbAppId] = useState("");
  const [fbConfigId, setFbConfigId] = useState("");
  const [fbSecret, setFbSecret] = useState("");
  const [fbSecretSaved, setFbSecretSaved] = useState(false);
  const [fbPesan, setFbPesan] = useState<{ teks: string; galat: boolean } | null>(null);
  const [fb, setFb] = useState<Record<string, { sibuk: boolean; status?: FbStatus; pesan?: string; pilihan?: FbPage[] }>>({});

  const setFbFor = (id: string, patch: { sibuk?: boolean; status?: FbStatus; pesan?: string; pilihan?: FbPage[] | null }) =>
    setFb((m) => {
      const { pilihan, ...rest } = patch;
      const prev = m[id] ?? { sibuk: false };
      return { ...m, [id]: { ...prev, ...rest, sibuk: patch.sibuk ?? false, pilihan: pilihan === null ? undefined : (pilihan ?? prev.pilihan) } };
    });

  const periksaFb = (id: string, pageId: string) => {
    setFbFor(id, { sibuk: true, pesan: undefined });
    checkFacebook(pageId)
      .then((status) => setFbFor(id, { sibuk: false, status }))
      .catch(() => setFbFor(id, { sibuk: false }));
  };

  useEffect(() => {
    invoke<string | null>("secret_get", { name: FB_APP_ID })
      .then((v) => setFbAppId(v ?? ""))
      .catch(() => {});
    invoke<string | null>("secret_get", { name: FB_CONFIG_ID })
      .then((v) => setFbConfigId(v ?? ""))
      .catch(() => {});
    invoke<boolean>("secret_has", { name: FB_APP_SECRET })
      .then(setFbSecretSaved)
      .catch(() => {});
    saved.accounts.filter((a) => a.fbPageId).forEach((a) => periksaFb(a.id, a.fbPageId as string));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const simpanFacebook = async () => {
    setFbPesan(null);
    try {
      if (fbAppId.trim()) await invoke("secret_set", { name: FB_APP_ID, value: fbAppId.trim() });
      if (fbConfigId.trim()) await invoke("secret_set", { name: FB_CONFIG_ID, value: fbConfigId.trim() });
      if (fbSecret.trim()) {
        await invoke("secret_set", { name: FB_APP_SECRET, value: fbSecret.trim() });
        setFbSecretSaved(true);
        setFbSecret("");
      }
      setFbPesan({ teks: "Tersimpan di Windows Credential Manager.", galat: false });
    } catch (err) {
      setFbPesan({ teks: typeof err === "string" ? err : "Gagal menyimpan. Penyimpanan aman hanya ada di jendela aplikasi.", galat: true });
    }
  };

  // Instagram (lewat Worker): alamat dan kunci Worker, dan token Halaman yang dikirim ke sana.
  const [workerUrl, setWorkerUrl] = useState("");
  const [workerKey, setWorkerKey] = useState("");
  const [workerKeySaved, setWorkerKeySaved] = useState(false);
  const [workerPesan, setWorkerPesan] = useState<{ teks: string; galat: boolean } | null>(null);
  const [worker, setWorker] = useState<WorkerStatus | null>(null);
  const [workerSibuk, setWorkerSibuk] = useState(false);

  const periksaWorker = () => {
    setWorkerSibuk(true);
    checkWorker()
      .then(setWorker)
      .catch(() => setWorker({ state: "galat", pesan: "Tidak bisa memeriksa Worker.", akun: [] }))
      .finally(() => setWorkerSibuk(false));
  };

  useEffect(() => {
    invoke<string | null>("secret_get", { name: WORKER_URL })
      .then((v) => setWorkerUrl(v ?? ""))
      .catch(() => {});
    invoke<boolean>("secret_has", { name: WORKER_KEY })
      .then(setWorkerKeySaved)
      .catch(() => {});
    periksaWorker();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const simpanWorker = async () => {
    setWorkerPesan(null);
    try {
      if (workerUrl.trim()) await invoke("secret_set", { name: WORKER_URL, value: workerUrl.trim() });
      if (workerKey.trim()) {
        await invoke("secret_set", { name: WORKER_KEY, value: workerKey.trim() });
        setWorkerKeySaved(true);
        setWorkerKey("");
      }
      setWorkerPesan({ teks: "Tersimpan di Windows Credential Manager.", galat: false });
      periksaWorker();
    } catch (err) {
      setWorkerPesan({ teks: typeof err === "string" ? err : "Gagal menyimpan. Penyimpanan aman hanya ada di jendela aplikasi.", galat: true });
    }
  };

  /** Kirim token Halaman ke Worker supaya Reels Instagram akun ini bisa dijadwalkan. */
  const kirimTokenIg = async (account: Account, page: FbPage): Promise<string> => {
    if (!page.ig) return " Halaman ini belum terhubung ke akun Instagram profesional, jadi Instagram tetap lewat browser.";
    try {
      const nama = await syncInstagram(account.id, page.id, page.ig.id);
      periksaWorker();
      return ` Instagram @${nama || page.ig.username} terhubung dan tokennya sudah dikirim ke Worker.`;
    } catch (err) {
      return ` Instagram @${page.ig.username} ditemukan, tetapi token belum terkirim ke Worker: ${typeof err === "string" ? err : "gagal"}`;
    }
  };

  const pilihHalamanFb = async (account: Account, page: FbPage) => {
    updateAccount(account.id, { fbPageId: page.id, fbPageName: page.name, igId: page.ig?.id, igUsername: page.ig?.username });
    setFbFor(account.id, { sibuk: true, pilihan: null, pesan: `Halaman ${page.name} dipilih.` });
    periksaFb(account.id, page.id);
    const ig = await kirimTokenIg(account, page);
    setFbFor(account.id, { sibuk: false, pilihan: null, pesan: `Halaman ${page.name} dipilih.${ig} Tekan Simpan di bawah untuk menyimpan pilihan ini.` });
  };

  const sambungkanFb = async (account: Account) => {
    setFbFor(account.id, { sibuk: true, pesan: "Menunggu login di browser...", pilihan: null });
    try {
      const pages = await connectFacebook(account);
      if (pages.length === 1) {
        await pilihHalamanFb(account, pages[0]);
      } else {
        setFbFor(account.id, { sibuk: false, pilihan: pages, pesan: "Pilih Halaman untuk akun ini." });
      }
    } catch (err) {
      setFbFor(account.id, { sibuk: false, pesan: typeof err === "string" ? err : "Gagal menyambungkan." });
    }
  };

  const putuskanFb = async (account: Account) => {
    if (!account.fbPageId) return;
    setFbFor(account.id, { sibuk: true, pesan: undefined });
    try {
      await disconnectFacebook(account.id, account.fbPageId);
      updateAccount(account.id, { fbPageId: undefined, fbPageName: undefined, igId: undefined, igUsername: undefined });
      setFbFor(account.id, { sibuk: false, status: { state: "belum", pageName: null, pesan: null }, pilihan: null, pesan: "Token Halaman dihapus dari komputer ini. Tekan Simpan. Untuk mencabut izin di Facebook: Pengaturan, Integrasi bisnis." });
    } catch (err) {
      setFbFor(account.id, { sibuk: false, pesan: typeof err === "string" ? err : "Gagal memutuskan." });
    }
  };

  // TikTok (kirim ke draf): kunci aplikasi TikTok dan sambungan per akun.
  const [ttKey, setTtKey] = useState("");
  const [ttSecret, setTtSecret] = useState("");
  const [ttSecretSaved, setTtSecretSaved] = useState(false);
  const [ttPesan, setTtPesan] = useState<{ teks: string; galat: boolean } | null>(null);
  const [tt, setTt] = useState<Record<string, { sibuk: boolean; status?: TtStatus; pesan?: string }>>({});

  const setTtFor = (id: string, patch: { sibuk?: boolean; status?: TtStatus; pesan?: string }) =>
    setTt((m) => ({ ...m, [id]: { ...(m[id] ?? { sibuk: false }), ...patch, sibuk: patch.sibuk ?? false } }));

  const periksaTt = (id: string) => {
    setTtFor(id, { sibuk: true, pesan: undefined });
    checkTiktok(id)
      .then((status) => setTtFor(id, { sibuk: false, status }))
      .catch(() => setTtFor(id, { sibuk: false }));
  };

  useEffect(() => {
    invoke<string | null>("secret_get", { name: TT_CLIENT_KEY })
      .then((v) => setTtKey(v ?? ""))
      .catch(() => {});
    invoke<boolean>("secret_has", { name: TT_CLIENT_SECRET })
      .then(setTtSecretSaved)
      .catch(() => {});
    saved.accounts.filter((a) => "TT" in a.platforms).forEach((a) => periksaTt(a.id));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const simpanTiktok = async () => {
    setTtPesan(null);
    try {
      if (ttKey.trim()) await invoke("secret_set", { name: TT_CLIENT_KEY, value: ttKey.trim() });
      if (ttSecret.trim()) {
        await invoke("secret_set", { name: TT_CLIENT_SECRET, value: ttSecret.trim() });
        setTtSecretSaved(true);
        setTtSecret("");
      }
      setTtPesan({ teks: "Tersimpan di Windows Credential Manager.", galat: false });
    } catch (err) {
      setTtPesan({ teks: typeof err === "string" ? err : "Gagal menyimpan. Penyimpanan aman hanya ada di jendela aplikasi.", galat: true });
    }
  };

  const sambungkanTt = async (account: Account) => {
    setTtFor(account.id, { sibuk: true, pesan: "Menunggu login di browser..." });
    try {
      const status = await connectTiktok(account);
      setTtFor(account.id, { sibuk: false, status, pesan: undefined });
    } catch (err) {
      setTtFor(account.id, { sibuk: false, pesan: typeof err === "string" ? err : "Gagal menyambungkan." });
    }
  };

  const putuskanTt = async (account: Account) => {
    setTtFor(account.id, { sibuk: true, pesan: undefined });
    try {
      await disconnectTiktok(account.id);
      setTtFor(account.id, { sibuk: false, status: { state: "belum", name: null, pesan: null }, pesan: "Token dihapus dari komputer ini. Untuk mencabut izin di TikTok: Pengaturan dan privasi, Aplikasi." });
    } catch (err) {
      setTtFor(account.id, { sibuk: false, pesan: typeof err === "string" ? err : "Gagal memutuskan." });
    }
  };

  const dirty = useMemo(
    () => JSON.stringify({ r2, accounts, urls, downloadDir }) !== JSON.stringify(saved),
    [r2, accounts, urls, downloadDir, saved],
  );

  const setBrowserChoice = (account: Account, choice: BrowserChoice | null) =>
    updateAccount(account.id, { browser: choice });

  const tesBuka = async (account: Account) => {
    const platform = PLATFORMS.find((key) => key in account.platforms);
    if (!platform) {
      setBukaPesan((m) => ({ ...m, [account.id]: "Aktifkan minimal satu platform dulu." }));
      return;
    }
    try {
      await openUploadPage(account, platform, urls);
      setBukaPesan((m) => ({ ...m, [account.id]: `Membuka ${PLATFORM_NAMES[platform]}...` }));
    } catch (err) {
      setBukaPesan((m) => ({ ...m, [account.id]: typeof err === "string" ? err : "Gagal membuka halaman." }));
    }
  };

  const updateAccount = (id: string, patch: Partial<Account>) =>
    setAccounts((list) => list.map((a) => (a.id === id ? { ...a, ...patch } : a)));

  const togglePlatform = (account: Account, key: PlatformKey) => {
    const platforms = { ...account.platforms };
    if (key in platforms) {
      delete platforms[key];
    } else {
      // Pakai jam platform lain di akun ini kalau ada.
      platforms[key] = Object.values(account.platforms)[0] ?? "12:00";
    }
    updateAccount(account.id, { platforms });
  };

  const setTime = (account: Account, key: PlatformKey, value: string) =>
    updateAccount(account.id, { platforms: { ...account.platforms, [key]: value } });

  const addAccount = () => {
    const n = accounts.length + 1;
    const name = `Akun baru ${n}`;
    const id = `${slugify(name)}-${Date.now().toString(36)}`;
    setAccounts((list) => [
      ...list,
      {
        id,
        name,
        prefix: `${slugify(name)}/`,
        color: ACCOUNT_COLORS[list.length % ACCOUNT_COLORS.length],
        platforms: { YT: "12:00", TT: "12:00" },
      },
    ]);
  };

  const removeAccount = (id: string) => {
    setAccounts((list) => list.filter((a) => a.id !== id));
    setConfirmDelete(null);
  };

  const runTes = async () => {
    if (!r2.endpoint || !r2.bucket || !r2.accessKeyId || !(r2.secretAccessKey || r2.secretSaved)) {
      setTes({ status: "kosong" });
      return;
    }
    setTes({ status: "loading" });
    try {
      const result = await invoke<R2TestResult>("test_r2_connection", { config: r2 });
      const found = new Set(result.folders);
      const belumAda = accounts
        .map((a) => a.prefix.split("/")[0])
        .filter((folder) => folder && !found.has(folder));
      setTes({ status: "ok", result, belumAda });
    } catch (err) {
      const pesan =
        typeof err === "string"
          ? err
          : "Tes hanya jalan di jendela aplikasi Tauri (npm run dev), bukan di browser biasa.";
      setTes({ status: "gagal", pesan });
    }
  };

  const save = async () => {
    setSaveError(null);
    let storedR2: R2Config;
    try {
      // Kunci rahasia ditulis ke Credential Manager dulu; kalau gagal, tidak ada yang disimpan.
      storedR2 = await persistR2(r2);
    } catch (err) {
      setSaveError(
        typeof err === "string" ? err : "Kunci rahasia R2 tidak bisa disimpan. Penyimpanan aman hanya ada di jendela aplikasi Tauri.",
      );
      return;
    }
    saveAccounts(accounts);
    saveUploadUrls(urls);
    saveDownloadDir(downloadDir);
    setR2(storedR2);
    setRevealed(null);
    setShowSecret(false);
    setSaved({ r2: storedR2, accounts, urls, downloadDir: downloadDir.trim() });
  };

  // Tombol Tampilkan: kalau isian kosong tapi kunci sudah tersimpan, minta nilainya dari Credential Manager.
  const toggleSecret = async () => {
    setSecretError(null);
    if (showSecret) {
      setShowSecret(false);
      setRevealed(null);
      return;
    }
    if (!r2.secretAccessKey && r2.secretSaved) {
      try {
        setRevealed(await revealR2Secret());
      } catch (err) {
        setSecretError(typeof err === "string" ? err : "Tidak bisa membaca kunci dari Credential Manager.");
        return;
      }
    }
    setShowSecret(true);
  };

  // ---------- Kerangka tab ----------
  const r2Terisi = Boolean(r2.endpoint && r2.bucket && r2.accessKeyId && (r2.secretAccessKey || r2.secretSaved));
  const ytTersambung = accounts.filter((a) => yt[a.id]?.status?.state === "tersambung").length;
  const fbDipilih = accounts.filter((a) => a.fbPageId).length;
  const googleTerisi = Boolean(googleId.trim() && googleSecretSaved);
  const ttTerisi = Boolean(ttKey.trim() && ttSecretSaved);
  const ttTersambung = accounts.filter((a) => tt[a.id]?.status?.state === "tersambung").length;
  const fbTerisi = Boolean(fbAppId.trim() && fbConfigId.trim() && fbSecretSaved);
  const tiles: { id: Panel; judul: string; lampu: "g" | "y" | "r" | "n"; status: string; ringkas: string }[] = [
    {
      id: "r2",
      judul: "Penyimpanan R2",
      lampu: tes.status === "ok" ? "g" : tes.status === "gagal" ? "r" : r2Terisi ? "y" : "n",
      status: tes.status === "ok" ? "Tersambung" : tes.status === "gagal" ? "Gagal" : r2Terisi ? "Terisi" : "Belum diisi",
      ringkas:
        tes.status === "ok"
          ? `${tes.result.folders.length} folder terbaca · ${(tes.result.latencyMs / 1000).toFixed(1).replace(".", ",")} detik`
          : r2Terisi
            ? "Belum dites di sesi ini"
            : "Isi endpoint, bucket, dan kunci",
    },
    {
      id: "google",
      judul: "Google · YouTube",
      lampu: googleTerisi ? (ytTersambung > 0 ? "g" : "y") : "n",
      status: googleTerisi ? "Terisi" : "Belum diisi",
      ringkas: googleTerisi ? `${ytTersambung} dari ${accounts.filter((a) => "YT" in a.platforms).length} channel tersambung` : "Isi Client ID dan secret",
    },
    {
      id: "facebook",
      judul: "Facebook · Halaman",
      lampu: fbTerisi ? (fbDipilih > 0 ? "g" : "y") : "n",
      status: fbTerisi ? "Terisi" : "Belum diisi",
      ringkas: fbTerisi ? `${fbDipilih} Halaman dipilih untuk akun` : "Isi ID aplikasi, konfigurasi, dan kunci",
    },
    {
      id: "tiktok",
      judul: "TikTok · Draf",
      lampu: ttTerisi ? (ttTersambung > 0 ? "g" : "y") : "n",
      status: ttTerisi ? "Terisi" : "Belum diisi",
      ringkas: ttTerisi ? `${ttTersambung} dari ${accounts.filter((a) => "TT" in a.platforms).length} akun tersambung` : "Isi client key dan secret",
    },
    {
      id: "worker",
      judul: "Instagram · Worker",
      lampu: worker?.state === "tersambung" ? (worker.akun.some((a) => a.status !== "ok") ? "r" : "g") : worker?.state === "galat" ? "r" : "n",
      status: worker?.state === "tersambung" ? "Tersambung" : worker?.state === "galat" ? "Galat" : "Belum diisi",
      ringkas:
        worker?.state === "tersambung"
          ? `${worker.akun.length} akun Instagram di Worker`
          : worker?.state === "galat"
            ? (worker.pesan ?? "Worker tidak bisa dihubungi")
            : "Isi alamat dan kunci Worker",
    },
  ];
  const tampil = (t: Tab) => tab !== t;

  return (
    <main className="settings">
      <div className="set-head">
        <h1 className="cond">Pengaturan</h1>
        <div className="savebar">
          <div className="hint">{saveError ?? (dirty ? "Ada perubahan yang belum disimpan" : "Semua perubahan sudah disimpan")}</div>
          <button type="button" className="btn-save cond" disabled={!dirty} onClick={() => void save()}>
            Simpan pengaturan
          </button>
        </div>
      </div>

      <nav className="set-tabs" role="tablist" aria-label="Bagian pengaturan">
        {(
          [
            ["koneksi", "Koneksi", null],
            ["akun", "Akun", String(accounts.length)],
            ["unggah", "Unggah & unduh", null],
            ["aplikasi", "Aplikasi", upd.phase === "found" ? "baru" : null],
          ] as [Tab, string, string | null][]
        ).map(([id, nama, lencana]) => (
          <button key={id} type="button" role="tab" aria-selected={tab === id} className={"set-tab cond" + (tab === id ? " on" : "")} onClick={() => setTab(id)}>
            {nama}
            {lencana && <i className={lencana === "baru" ? "warn" : ""}>{lencana}</i>}
          </button>
        ))}
      </nav>

      <div className="tiles" hidden={tampil("koneksi")}>
        {tiles.map((t) => (
          <button key={t.id} type="button" className={"tile" + (panel === t.id ? " sel" : "")} aria-pressed={panel === t.id} onClick={() => setPanel(t.id)}>
            <span className="st">
              <span className={`dot ${t.lampu}`} />
              {t.status}
            </span>
            <b className="cond">{t.judul}</b>
            <span className="sub">{t.ringkas}</span>
            <span className="mini">{panel === t.id ? "SEDANG DIBUKA" : "ATUR"}</span>
          </button>
        ))}
      </div>

      <div className="col-left">
      {/* F1: koneksi R2 */}
      <section className="label" hidden={tampil("koneksi") || panel !== "r2"}>
        <div className="label-top">
          <h2 className="cond">Koneksi R2</h2>
          <small>F1</small>
        </div>
        <div className="label-body two">
          <div className="field">
            <label htmlFor="r2-endpoint">Endpoint</label>
            <div className="input">
              <input
                id="r2-endpoint"
                value={r2.endpoint}
                placeholder="https://<id-akun>.r2.cloudflarestorage.com"
                onChange={(e) => setR2({ ...r2, endpoint: e.target.value.trim() })}
                spellCheck={false}
                autoComplete="off"
              />
            </div>
          </div>

          <div className="field">
            <label htmlFor="r2-bucket">Nama bucket</label>
            <div className="input">
              <input
                id="r2-bucket"
                value={r2.bucket}
                placeholder="nama-bucket-anda"
                onChange={(e) => setR2({ ...r2, bucket: e.target.value.trim() })}
                spellCheck={false}
                autoComplete="off"
              />
            </div>
            <div className="hint">Satu bucket untuk semua akun, dipisah per folder.</div>
          </div>

          <div className="field">
            <label htmlFor="r2-access">Access key ID</label>
            <div className="input">
              <input
                id="r2-access"
                type={showAccessKey ? "text" : "password"}
                value={r2.accessKeyId}
                onChange={(e) => setR2({ ...r2, accessKeyId: e.target.value.trim() })}
                spellCheck={false}
                autoComplete="off"
              />
              <button type="button" className="link" onClick={() => setShowAccessKey((v) => !v)}>
                {showAccessKey ? "sembunyi" : "tampil"}
              </button>
            </div>
          </div>

          <div className="field">
            <label htmlFor="r2-secret">Secret access key</label>
            <div className="input">
              <input
                id="r2-secret"
                type={showSecret ? "text" : "password"}
                value={r2.secretAccessKey || (showSecret ? (revealed ?? "") : "")}
                placeholder={r2.secretSaved ? "tersimpan di Windows Credential Manager (ketik untuk mengganti)" : ""}
                onChange={(e) => setR2({ ...r2, secretAccessKey: e.target.value.trim() })}
                spellCheck={false}
                autoComplete="off"
              />
              <button type="button" className="link" onClick={toggleSecret}>
                {showSecret ? "sembunyi" : "tampil"}
              </button>
            </div>
            {r2.secretSaved && !r2.secretAccessKey && (
              <div className="hint">Disimpan di Windows Credential Manager, tidak di berkas pengaturan aplikasi.</div>
            )}
            {secretError && <div className="hint">{secretError}</div>}
          </div>

          <button type="button" className="btn-primary cond" onClick={runTes} disabled={tes.status === "loading"}>
            {tes.status === "loading" ? "Menghubungkan..." : "Tes koneksi"}
            <small>baca isi bucket, tanpa mengubah apa pun</small>
          </button>

          {tes.status === "kosong" && (
            <div className="status warn">
              <b>! ISI SEMUA KOLOM DULU</b>
              Endpoint, bucket, access key ID, dan secret key wajib diisi.
            </div>
          )}
          {tes.status === "gagal" && (
            <div className="status warn">
              <b>! GAGAL TERHUBUNG</b>
              {tes.pesan}
            </div>
          )}
          {tes.status === "ok" && (
            <div className="status">
              <b>✓ TERHUBUNG · {(tes.result.latencyMs / 1000).toFixed(1).replace(".", ",")} DETIK</b>
              {tes.result.folders.length > 0
                ? `${tes.result.folders.length} folder di bucket: ${tes.result.folders.join(", ")}`
                : "Bucket masih kosong (belum ada folder)."}
              {tes.result.rootObjects > 0 && <br />}
              {tes.result.rootObjects > 0 && `${tes.result.rootObjects} objek di akar bucket`}
              {tes.belumAda.length > 0 && <br />}
              {tes.belumAda.length > 0 && `Folder akun belum ada di bucket: ${tes.belumAda.join(", ")}`}
            </div>
          )}

          <div className="note">
            Kunci disimpan hanya di perangkat ini dan tidak pernah masuk repo. Pakai token R2 yang dibatasi ke satu
            bucket (baca dan tulis objek saja).
          </div>
        </div>
      </section>

      {/* F17: kredensial aplikasi developer Google (untuk menyambungkan YouTube) */}
      <section className="label" hidden={tampil("koneksi") || panel !== "google"}>
        <div className="label-top">
          <h2 className="cond">Google (YouTube)</h2>
          <small>F17</small>
        </div>
        <div className="label-body two">
          <div className="field">
            <label htmlFor="g-id">Client ID</label>
            <div className="input">
              <input
                id="g-id"
                value={googleId}
                onChange={(e) => setGoogleId(e.target.value.trim())}
                placeholder="xxxx.apps.googleusercontent.com"
                spellCheck={false}
                autoComplete="off"
              />
            </div>
          </div>
          <div className="field">
            <label htmlFor="g-secret">Client secret</label>
            <div className="input">
              <input
                id="g-secret"
                type="password"
                value={googleSecret}
                onChange={(e) => setGoogleSecret(e.target.value.trim())}
                placeholder={googleSecretSaved ? "tersimpan di Windows Credential Manager (ketik untuk mengganti)" : ""}
                spellCheck={false}
                autoComplete="off"
              />
            </div>
            <div className="hint">
              Dari Google Cloud Console, Google Auth Platform, Clients (tipe Desktop app). Disimpan di Windows
              Credential Manager, tidak di berkas pengaturan.
            </div>
          </div>
          <div className="dir-actions">
            <button type="button" className="mini" onClick={() => void simpanGoogle()} disabled={!googleId.trim() && !googleSecret.trim()}>
              SIMPAN KREDENSIAL
            </button>
          </div>
          {googlePesan && <div className={googlePesan.galat ? "hint err" : "hint"}>{googlePesan.teks}</div>}
        </div>
      </section>

      {/* Facebook (Halaman): kredensial aplikasi Meta untuk kirim Reels terjadwal */}
      <section className="label" hidden={tampil("koneksi") || panel !== "facebook"}>
        <div className="label-top">
          <h2 className="cond">Facebook (Halaman)</h2>
          <small>Reels</small>
        </div>
        <div className="label-body two">
          <div className="field">
            <label htmlFor="fb-appid">ID Aplikasi</label>
            <div className="input">
              <input id="fb-appid" value={fbAppId} onChange={(e) => setFbAppId(e.target.value.trim())} placeholder="angka dari Meta for Developers" spellCheck={false} autoComplete="off" />
            </div>
          </div>
          <div className="field">
            <label htmlFor="fb-config">ID Konfigurasi</label>
            <div className="input">
              <input id="fb-config" value={fbConfigId} onChange={(e) => setFbConfigId(e.target.value.trim())} placeholder="dari Facebook Login for Business, Konfigurasi" spellCheck={false} autoComplete="off" />
            </div>
          </div>
          <div className="field">
            <label htmlFor="fb-secret">Kunci rahasia aplikasi</label>
            <div className="input">
              <input
                id="fb-secret"
                type="password"
                value={fbSecret}
                onChange={(e) => setFbSecret(e.target.value.trim())}
                placeholder={fbSecretSaved ? "tersimpan di Windows Credential Manager (ketik untuk mengganti)" : ""}
                spellCheck={false}
                autoComplete="off"
              />
            </div>
            <div className="hint">
              Dari Meta for Developers: aplikasi Anda, Pengaturan aplikasi, Dasar. Aplikasi harus tetap berstatus Belum diterbitkan (mode pengembangan). Disimpan di Windows
              Credential Manager, tidak di berkas pengaturan. Hanya Halaman, bukan profil pribadi, yang bisa dikirimi lewat API.
            </div>
          </div>
          <div className="dir-actions">
            <button type="button" className="mini" onClick={() => void simpanFacebook()} disabled={!fbAppId.trim() && !fbSecret.trim() && !fbConfigId.trim()}>
              SIMPAN KREDENSIAL
            </button>
          </div>
          {fbPesan && <div className={fbPesan.galat ? "hint err" : "hint"}>{fbPesan.teks}</div>}
        </div>
      </section>

      {/* Instagram (lewat Worker): API Instagram tidak punya jadwal, jadi Worker milik sendiri yang menerbitkan tepat waktu */}
      <section className="label" hidden={tampil("koneksi") || panel !== "worker"}>
        <div className="label-top">
          <h2 className="cond">Instagram (Worker)</h2>
          <small>Reels</small>
        </div>
        <div className="label-body two">
          <div className="field">
            <label htmlFor="wk-url">Alamat Worker</label>
            <div className="input">
              <input id="wk-url" value={workerUrl} onChange={(e) => setWorkerUrl(e.target.value.trim())} placeholder="https://waybill-worker.….workers.dev" spellCheck={false} autoComplete="off" />
            </div>
          </div>
          <div className="field">
            <label htmlFor="wk-key">Kunci API Worker</label>
            <div className="input">
              <input
                id="wk-key"
                type="password"
                value={workerKey}
                onChange={(e) => setWorkerKey(e.target.value.trim())}
                placeholder={workerKeySaved ? "tersimpan di Windows Credential Manager (ketik untuk mengganti)" : ""}
                spellCheck={false}
                autoComplete="off"
              />
            </div>
            <div className="hint">
              Instagram tidak menerima jadwal dari aplikasi lain, jadi Reels dijadwalkan lewat Worker Cloudflare milik Anda sendiri (apps/worker). Waybill mengirim video (dibaca
              Worker langsung dari R2), caption, jam rilis, dan token Halaman ke Worker; Worker menerbitkan tepat waktu. Alamat dan kunci disimpan di Windows Credential Manager.
            </div>
          </div>
          <div className="dir-actions">
            <button type="button" className="mini" onClick={() => void simpanWorker()} disabled={!workerUrl.trim() && !workerKey.trim()}>
              SIMPAN
            </button>
            <button type="button" className="mini ghost" disabled={workerSibuk} onClick={periksaWorker}>
              PERIKSA
            </button>
            <span className="yt-state">
              {workerSibuk
                ? "Memeriksa..."
                : worker?.state === "tersambung"
                  ? `Tersambung · ${worker.akun.length} akun Instagram di Worker`
                  : worker?.state === "galat"
                    ? (worker.pesan ?? "Tidak bisa menghubungi Worker")
                    : "Belum diisi"}
            </span>
          </div>
          {workerPesan && <div className={workerPesan.galat ? "hint err" : "hint"}>{workerPesan.teks}</div>}
        </div>
      </section>

      {/* TikTok: kirim video ke draf (Content Posting API, jalur Upload, scope video.upload) */}
      <section className="label" hidden={tampil("koneksi") || panel !== "tiktok"}>
        <div className="label-top">
          <h2 className="cond">TikTok (draf)</h2>
          <small>Upload</small>
        </div>
        <div className="label-body two">
          <div className="field">
            <label htmlFor="tt-key">Client key</label>
            <div className="input">
              <input id="tt-key" value={ttKey} onChange={(e) => setTtKey(e.target.value.trim())} placeholder="dari TikTok for Developers, aplikasi Anda" spellCheck={false} autoComplete="off" />
            </div>
          </div>
          <div className="field">
            <label htmlFor="tt-secret">Client secret</label>
            <div className="input">
              <input
                id="tt-secret"
                type="password"
                value={ttSecret}
                onChange={(e) => setTtSecret(e.target.value.trim())}
                placeholder={ttSecretSaved ? "tersimpan di Windows Credential Manager (ketik untuk mengganti)" : ""}
                spellCheck={false}
                autoComplete="off"
              />
            </div>
            <div className="hint">
              Dari TikTok for Developers: aplikasi Anda dengan produk Login Kit dan Content Posting API (scope user.info.basic dan video.upload). Daftarkan alamat balik
              http://127.0.0.1:*/callback/ di Login Kit, dan tambahkan akun TikTok Anda sebagai pengguna uji. Video masuk ke draf TikTok; TikTok tidak menerima caption atau jadwal lewat
              jalur ini, jadi terbitkan sendiri di aplikasi TikTok. Disimpan di Windows Credential Manager.
            </div>
          </div>
          <div className="dir-actions">
            <button type="button" className="mini" onClick={() => void simpanTiktok()} disabled={!ttKey.trim() && !ttSecret.trim()}>
              SIMPAN KREDENSIAL
            </button>
          </div>
          {ttPesan && <div className={ttPesan.galat ? "hint err" : "hint"}>{ttPesan.teks}</div>}
        </div>
      </section>

      {/* Alamat halaman unggah per platform (dibuka tombol Siapkan unggah) */}
      <section className="label" hidden={tampil("unggah")}>
        <div className="label-top">
          <h2 className="cond">Halaman unggah</h2>
          <small>F7</small>
        </div>
        <div className="label-body">
          {PLATFORMS.map((key) => (
            <div className="field" key={key}>
              <label htmlFor={`url-${key}`}>{PLATFORM_NAMES[key]}</label>
              <div className="input">
                <input
                  id={`url-${key}`}
                  value={urls[key]}
                  onChange={(e) => setUrls({ ...urls, [key]: e.target.value.trim() })}
                  spellCheck={false}
                  autoComplete="off"
                />
              </div>
            </div>
          ))}
          <div className="hint">Dibuka saat Anda menekan tombol unggah di Label Kirim. Ubah kalau alamatnya berbeda.</div>
        </div>
      </section>

      {/* Folder unduhan video (F7) */}
      <section className="label" hidden={tampil("unggah")}>
        <div className="label-top">
          <h2 className="cond">Folder unduhan</h2>
          <small>F7</small>
        </div>
        <div className="label-body">
          <div className="field">
            <label htmlFor="download-dir">Simpan video di</label>
            <div className="input">
              <input
                id="download-dir"
                value={downloadDir}
                onChange={(e) => setDownloadDir(e.target.value)}
                placeholder="Kosong = Unduhan Windows\Waybill"
                spellCheck={false}
                autoComplete="off"
              />
            </div>
          </div>
          <div className="dir-actions">
            <button type="button" className="mini" onClick={() => void choosePickDir()}>
              PILIH FOLDER
            </button>
            {downloadDir && (
              <button type="button" className="mini ghost" onClick={() => setDownloadDir("")}>
                PAKAI BAWAAN
              </button>
            )}
          </div>
          {dirError && <div className="hint err">{dirError}</div>}
          <div className="hint">
            Hasilnya <code>&lt;folder&gt;\&lt;akun&gt;\&lt;nama-video&gt;\</code>. Berkas tidak dihapus otomatis; hapus per video lewat
            tombol di panel Label Kirim.
          </div>
        </div>
      </section>

      <div hidden={tampil("aplikasi")}>
        <LogKirim accounts={accounts} />
      </div>

      {/* Pembaruan aplikasi */}
      <section className="label" hidden={tampil("aplikasi")}>
        <div className="label-top">
          <h2 className="cond">Pembaruan</h2>
          <small>{version ? `versi ${version}` : ""}</small>
        </div>
        <div className="label-body">
          <div className="dir-actions">
            <button type="button" className="mini" disabled={upd.phase === "checking" || upd.phase === "installing"} onClick={() => void periksaPembaruan()}>
              PERIKSA PEMBARUAN
            </button>
            {upd.phase === "found" && (
              <button type="button" className="mini" onClick={() => void pasangPembaruan()}>
                PASANG {upd.update?.version}
              </button>
            )}
          </div>
          <div className={`hint ${upd.phase === "error" ? "err" : ""}`}>
            {upd.phase === "idle" && "Waybill memeriksa versi baru sendiri saat dibuka. Tekan tombol untuk memeriksa sekarang."}
            {upd.phase === "checking" && "Memeriksa…"}
            {upd.phase === "latest" && "Sudah versi terbaru."}
            {upd.phase === "found" && `Versi ${upd.update?.version} tersedia. Pengaturan Anda tetap tersimpan.`}
            {upd.phase === "installing" && `Mengunduh pembaruan${typeof upd.persen === "number" ? ` ${upd.persen}%` : ""}… Waybill akan menutup dan terbuka lagi sendiri.`}
            {upd.phase === "error" && upd.pesan}
          </div>
        </div>
      </section>
      </div>

      {/* F2: daftar akun */}
      <section hidden={tampil("akun")}>
        <div className="accounts-head">
          <div>
            <p>Folder, platform aktif, dan jam rilis bawaan tiap akun. Klik UBAH untuk membuka detail akun. Jam bisa diubah per video.</p>
          </div>
          <button type="button" className="add" onClick={addAccount}>
            + TAMBAH AKUN
          </button>
        </div>

        {accounts.length === 0 && <div className="note">Belum ada akun. Tambahkan satu untuk mulai.</div>}

        {accounts.map((account) => (
          <div className="acc" key={account.id}>
            <div className="side" style={{ background: account.color }}>
              <input
                className="n cond"
                aria-label="Nama akun"
                value={account.name}
                onChange={(e) => updateAccount(account.id, { name: e.target.value })}
              />
              <input
                className="p"
                aria-label="Folder akun di bucket"
                value={account.prefix}
                onChange={(e) => updateAccount(account.id, { prefix: e.target.value.trim() })}
                spellCheck={false}
              />
            </div>

            <div className="acc-main">
              <div className="acc-sum">
                <div className="chips">
                  {PLATFORMS.map((key) => (
                    <span key={key} className={"chip" + (key in account.platforms ? " on" : " off")}>
                      {key}
                      {account.platforms[key] ? ` ${account.platforms[key]!.replace(":", ".")}` : ""}
                    </span>
                  ))}
                </div>
                <button type="button" className="mini ghost" aria-expanded={openAcc === account.id} onClick={() => setOpenAcc(openAcc === account.id ? null : account.id)}>
                  {openAcc === account.id ? "TUTUP ▲" : "UBAH ▼"}
                </button>
                <div className="conns">
                  {"YT" in account.platforms && (
                    <span>
                      <span className={`dot ${yt[account.id]?.status?.state === "tersambung" ? "g" : "n"}`} />
                      YouTube
                    </span>
                  )}
                  {"FB" in account.platforms && (
                    <span>
                      <span className={`dot ${account.fbPageId ? (fb[account.id]?.status?.state === "tersambung" ? "g" : "y") : "n"}`} />
                      {account.fbPageId ? `Facebook · ${account.fbPageName ?? "Halaman"}` : "Facebook · manual"}
                    </span>
                  )}
                  {"IG" in account.platforms && (
                    <span>
                      <span
                        className={`dot ${
                          account.igId ? (worker?.state === "tersambung" && worker.akun.find((a) => a.igId === account.igId)?.status === "ok" ? "g" : "y") : "n"
                        }`}
                      />
                      {account.igId ? `Instagram · @${account.igUsername ?? account.igId}` : "Instagram · manual"}
                    </span>
                  )}
                </div>
              </div>

              {openAcc === account.id && (
              <>
              <div className="col">
                <label>Platform aktif</label>
                <div className="plats">
                  {PLATFORMS.map((key) => (
                    <button
                      type="button"
                      key={key}
                      title={PLATFORM_NAMES[key]}
                      aria-pressed={key in account.platforms}
                      className={"plat" + (key in account.platforms ? " on" : "")}
                      onClick={() => togglePlatform(account, key)}
                    >
                      {key}
                    </button>
                  ))}
                </div>
              </div>

              <div className="col">
                <label>Jam rilis bawaan (WIB)</label>
                <div className="times">
                  {PLATFORMS.filter((key) => key in account.platforms).map((key) => (
                    <label className="time" key={key}>
                      <i>{key}</i>
                      <input
                        type="time"
                        value={account.platforms[key] ?? ""}
                        onChange={(e) => setTime(account, key, e.target.value)}
                      />
                    </label>
                  ))}
                  {Object.keys(account.platforms).length === 0 && <span className="hint">Belum ada platform aktif</span>}
                </div>
              </div>

              <div className="browser-row">
                <label>Buka halaman unggah di</label>
                <div className="browser-pick">
                  <select
                    aria-label="Browser"
                    value={account.browser?.kind ?? ""}
                    onChange={(e) => {
                      const kind = e.target.value as "" | "chrome" | "edge";
                      if (!kind) return setBrowserChoice(account, null);
                      const first = browsers.find((b) => b.kind === kind)?.profiles[0]?.dir ?? "Default";
                      setBrowserChoice(account, { kind, profile: first });
                    }}
                  >
                    <option value="">Browser bawaan Windows</option>
                    {browsers
                      .filter((b) => b.installed)
                      .map((b) => (
                        <option key={b.kind} value={b.kind}>
                          {b.label}
                        </option>
                      ))}
                  </select>
                  {account.browser && (
                    <select
                      aria-label="Profil browser"
                      value={account.browser.profile}
                      onChange={(e) =>
                        setBrowserChoice(account, { kind: account.browser!.kind, profile: e.target.value })
                      }
                    >
                      {(browsers.find((b) => b.kind === account.browser!.kind)?.profiles ?? []).map((p) => (
                        <option key={p.dir} value={p.dir}>
                          {p.name}
                          {p.email ? ` (${p.email})` : ""}
                        </option>
                      ))}
                      {!browsers.find((b) => b.kind === account.browser!.kind)?.profiles.some(
                        (p) => p.dir === account.browser!.profile,
                      ) && <option value={account.browser.profile}>{account.browser.profile}</option>}
                    </select>
                  )}
                  <button type="button" className="mini" onClick={() => tesBuka(account)}>
                    TES BUKA
                  </button>
                </div>
                {bukaPesan[account.id] && <span className="hint">{bukaPesan[account.id]}</span>}
              </div>

              {"YT" in account.platforms && (
                <div className="browser-row">
                  <label>Akun YouTube</label>
                  <div className="browser-pick">
                    <span className="yt-state">
                      {yt[account.id]?.sibuk && !yt[account.id]?.status
                        ? "Memeriksa..."
                        : yt[account.id]?.status
                          ? statusText(yt[account.id].status!)
                          : "Belum diperiksa"}
                    </span>
                    <button
                      type="button"
                      className="mini"
                      disabled={yt[account.id]?.sibuk}
                      onClick={() => void sambungkanYt(account)}
                    >
                      {yt[account.id]?.status?.state === "tersambung" ? "SAMBUNGKAN ULANG" : "SAMBUNGKAN"}
                    </button>
                    {yt[account.id]?.status && yt[account.id].status!.state !== "belum" && (
                      <button
                        type="button"
                        className="mini ghost"
                        disabled={yt[account.id]?.sibuk}
                        onClick={() => void putuskanYt(account)}
                      >
                        PUTUSKAN
                      </button>
                    )}
                  </div>
                  {yt[account.id]?.pesan && <span className="hint">{yt[account.id].pesan}</span>}
                  {account.browser && (
                    <span className="hint">Login dibuka di profil browser akun ini, jadi pilih channel akun ini.</span>
                  )}
                  <div className="browser-pick">
                    <select
                      value={account.ytCategory ?? DEFAULT_YT_CATEGORY}
                      onChange={(e) => updateAccount(account.id, { ytCategory: e.target.value })}
                      aria-label="Kategori bawaan YouTube"
                    >
                      {YT_CATEGORIES.map((c) => (
                        <option key={c.id} value={c.id}>
                          Kategori: {c.name}
                        </option>
                      ))}
                    </select>
                    <label className="check">
                      <input
                        type="checkbox"
                        checked={account.ytSynthetic ?? false}
                        onChange={(e) => updateAccount(account.id, { ytSynthetic: e.target.checked })}
                      />
                      Tandai konten AI/sintetis (bawaan)
                    </label>
                  </div>
                  <span className="hint">Bawaan dialog Kirim ke YouTube; bisa diubah per video.</span>
                </div>
              )}

              {"FB" in account.platforms && (
                <div className="browser-row">
                  <label>Halaman Facebook</label>
                  <div className="browser-pick">
                    <span className="yt-state">
                      {fb[account.id]?.sibuk && !fb[account.id]?.status
                        ? "Memeriksa..."
                        : account.fbPageId
                          ? fb[account.id]?.status
                            ? fb[account.id].status!.state === "tersambung"
                              ? fbStatusText(fb[account.id].status!)
                              : `${account.fbPageName ?? "Halaman"}: ${fbStatusText(fb[account.id].status!)}`
                            : (account.fbPageName ?? "Halaman dipilih")
                          : "Belum ada Halaman dipilih"}
                    </span>
                    <button type="button" className="mini" disabled={fb[account.id]?.sibuk} onClick={() => void sambungkanFb(account)}>
                      {account.fbPageId ? "SAMBUNGKAN ULANG" : "SAMBUNGKAN"}
                    </button>
                    {account.fbPageId && (
                      <button type="button" className="mini ghost" disabled={fb[account.id]?.sibuk} onClick={() => void putuskanFb(account)}>
                        PUTUSKAN
                      </button>
                    )}
                  </div>
                  {fb[account.id]?.pilihan && (
                    <div className="browser-pick">
                      <select
                        aria-label="Pilih Halaman Facebook"
                        defaultValue=""
                        onChange={(e) => {
                          const page = fb[account.id]?.pilihan?.find((p) => p.id === e.target.value);
                          if (page) void pilihHalamanFb(account, page);
                        }}
                      >
                        <option value="" disabled>
                          Pilih Halaman untuk akun ini
                        </option>
                        {fb[account.id]!.pilihan!.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                  {fb[account.id]?.pesan && <span className="hint">{fb[account.id].pesan}</span>}
                  {account.igId && (
                    <span className="hint">
                      Instagram @{account.igUsername ?? account.igId}:{" "}
                      {worker?.state !== "tersambung"
                        ? "isi Worker di bagian Instagram (Worker) di atas"
                        : (() => {
                            const t = worker.akun.find((a) => a.igId === account.igId);
                            return !t ? "token belum ada di Worker; Sambungkan ulang Halaman" : t.status === "ok" ? "token tersimpan di Worker" : "token kedaluwarsa; Sambungkan ulang Halaman";
                          })()}
                      .
                    </span>
                  )}
                  {!account.fbPageId && (
                    <span className="hint">
                      Akun dengan profil Facebook pribadi tidak bisa lewat API; biarkan kosong dan unggah lewat browser. Di dialog login, centang Halaman yang akan dipakai.
                    </span>
                  )}
                </div>
              )}

              {"TT" in account.platforms && (
                <div className="browser-row">
                  <label>Akun TikTok</label>
                  <div className="browser-pick">
                    <span className="yt-state">
                      {tt[account.id]?.sibuk && !tt[account.id]?.status ? "Memeriksa..." : tt[account.id]?.status ? ttStatusText(tt[account.id].status!) : "Belum diperiksa"}
                    </span>
                    <button type="button" className="mini" disabled={tt[account.id]?.sibuk} onClick={() => void sambungkanTt(account)}>
                      {tt[account.id]?.status?.state === "tersambung" ? "SAMBUNGKAN ULANG" : "SAMBUNGKAN"}
                    </button>
                    {tt[account.id]?.status && tt[account.id].status!.state !== "belum" && (
                      <button type="button" className="mini ghost" disabled={tt[account.id]?.sibuk} onClick={() => void putuskanTt(account)}>
                        PUTUSKAN
                      </button>
                    )}
                  </div>
                  {tt[account.id]?.pesan && <span className="hint">{tt[account.id].pesan}</span>}
                  <span className="hint">Video dikirim ke draf TikTok akun ini; caption dan jadwal diatur sendiri di aplikasi TikTok. Login memakai profil browser akun (kalau dipilih).</span>
                </div>
              )}

              <div className="foot">
                <span>{Object.keys(account.platforms).length} platform aktif</span>
                {confirmDelete === account.id ? (
                  <span>
                    Hapus akun ini?{" "}
                    <button type="button" className="link danger" onClick={() => removeAccount(account.id)}>
                      ya, hapus
                    </button>{" "}
                    <button type="button" className="link" onClick={() => setConfirmDelete(null)}>
                      batal
                    </button>
                  </span>
                ) : (
                  <button type="button" className="link" onClick={() => setConfirmDelete(account.id)}>
                    hapus akun
                  </button>
                )}
              </div>
              </>
              )}
            </div>
          </div>
        ))}
      </section>
    </main>
  );
}
