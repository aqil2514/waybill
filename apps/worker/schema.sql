-- Token Halaman Facebook (terenkripsi AES-GCM) untuk tiap akun Instagram profesional.
CREATE TABLE IF NOT EXISTS tokens (
  ig_id      TEXT PRIMARY KEY,
  username   TEXT,
  page_id    TEXT,
  token_enc  TEXT NOT NULL,
  status     TEXT NOT NULL DEFAULT 'ok',   -- ok | kedaluwarsa
  updated_at INTEGER NOT NULL
);

-- Satu baris = satu Reel yang dijadwalkan.
-- state: terjadwal -> menyiapkan -> diunggah -> siap -> menerbitkan -> terbit | gagal
CREATE TABLE IF NOT EXISTS jobs (
  id            TEXT PRIMARY KEY,
  ig_id         TEXT NOT NULL,
  folder        TEXT NOT NULL,             -- contoh: religi/lupa-bismillah/
  video_key     TEXT NOT NULL,             -- kunci MP4 di R2
  caption       TEXT NOT NULL,
  share_to_feed INTEGER NOT NULL DEFAULT 1,
  publish_at    INTEGER NOT NULL,          -- ms epoch UTC
  state         TEXT NOT NULL,
  container_id  TEXT,
  media_id      TEXT,
  permalink     TEXT,
  error         TEXT,
  attempts      INTEGER NOT NULL DEFAULT 0,
  pub_attempts  INTEGER NOT NULL DEFAULT 0,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS jobs_state_publish ON jobs (state, publish_at);
