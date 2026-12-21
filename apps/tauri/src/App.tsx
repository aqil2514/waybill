import { useEffect } from "react";
import { Navigate, NavLink, Route, Routes, useLocation } from "react-router-dom";

import UpdateBanner from "./components/UpdateBanner";
import { isR2Configured, migrateR2Secret } from "./lib/settings";
import Kalender from "./pages/Kalender";
import Pengaturan from "./pages/Pengaturan";
import Riwayat from "./pages/Riwayat";

const TITLES: Record<string, string> = {
  "/kalender": "Kalender",
  "/riwayat": "Riwayat",
  "/pengaturan": "Pengaturan",
};

function Header() {
  const { pathname } = useLocation();
  const base = "/" + (pathname.split("/")[1] ?? "");
  const title = TITLES[base];

  return (
    <header className="app-header">
      <div className="brand cond">Waybill</div>
      {title && <div className="crumb cond">{title}</div>}
      <nav>
        <NavLink to="/kalender">Kalender</NavLink>
        <NavLink to="/riwayat">Riwayat</NavLink>
        <NavLink to="/pengaturan">Pengaturan</NavLink>
      </nav>
    </header>
  );
}

export default function App() {
  // F21: pindahkan kunci rahasia R2 lama dari localStorage ke Credential Manager (sekali).
  useEffect(() => {
    void migrateR2Secret();
  }, []);

  return (
    <>
      <Header />
      <UpdateBanner />
      <Routes>
        {/* Pertama kali dibuka: R2 belum diisi, arahkan ke Pengaturan. */}
        <Route path="/" element={<Navigate to={isR2Configured() ? "/kalender" : "/pengaturan"} replace />} />
        <Route path="/kalender" element={<Kalender />} />
        <Route path="/kalender/:videoId" element={<Kalender />} />
        <Route path="/riwayat" element={<Riwayat />} />
        <Route path="/pengaturan" element={<Pengaturan />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </>
  );
}
