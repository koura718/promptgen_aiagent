-- Migration number: 0002        2026-02-11
PRAGMA foreign_keys=ON;

CREATE TABLE IF NOT EXISTS generations (
  id TEXT PRIMARY KEY,
  user_email TEXT NOT NULL,
  user_key TEXT NOT NULL,
  image_r2_key TEXT NOT NULL,
  image_sha256 TEXT NOT NULL,
  hint_sha256 TEXT NOT NULL,
  hint_text TEXT NOT NULL,
  extracted_json TEXT NOT NULL,
  prompt_en TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_cache
ON generations(user_key, image_sha256, hint_sha256);

CREATE INDEX IF NOT EXISTS idx_user_time
ON generations(user_key, created_at);
