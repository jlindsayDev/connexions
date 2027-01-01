-- Passkey accounts, sessions, challenges, and per-user synced plays (all natural keys).

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  handle TEXT NOT NULL,
  ext_token_enc TEXT,
  ext_user_id TEXT,
  ext_status TEXT NOT NULL DEFAULT 'disconnected',
  ext_verified_at TEXT,
  created_at TEXT NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS user_passkeys (
  credential_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  public_key TEXT NOT NULL,
  counter INTEGER NOT NULL DEFAULT 0,
  transports TEXT NOT NULL DEFAULT '[]',
  device_type TEXT NOT NULL DEFAULT 'multiDevice',
  backed_up INTEGER NOT NULL DEFAULT 0,
  label TEXT NOT NULL DEFAULT 'Passkey',
  created_at TEXT NOT NULL,
  last_used_at TEXT NOT NULL
) STRICT;

CREATE INDEX IF NOT EXISTS user_passkeys_by_user ON user_passkeys (user_id);

CREATE TABLE IF NOT EXISTS user_sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
) STRICT;

CREATE INDEX IF NOT EXISTS user_sessions_by_user ON user_sessions (user_id);

CREATE TABLE IF NOT EXISTS auth_challenges (
  challenge TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  user_id TEXT,
  handle TEXT,
  expires_at TEXT NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS user_plays (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  game_id TEXT NOT NULL,
  print_date TEXT NOT NULL,
  status INTEGER NOT NULL,
  won INTEGER NOT NULL,
  attempts INTEGER NOT NULL,
  score INTEGER NOT NULL,
  max_score INTEGER NOT NULL,
  started_at TEXT NOT NULL,
  completed_at TEXT,
  state_json TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, game_id, print_date)
) STRICT;

CREATE INDEX IF NOT EXISTS user_plays_by_user_game ON user_plays (user_id, game_id);
