-- OAuth credentials for the official ElevenLabs hosted MCP server.
-- Tokens are stored encrypted (AES-GCM, OAUTH_ENCRYPTION_KEY) and are scoped
-- to the MCP resource; they are not REST API keys.

CREATE TABLE IF NOT EXISTS oauth_credentials (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  proxy_config_id INTEGER NOT NULL,
  provider TEXT NOT NULL DEFAULT 'elevenlabs',
  label TEXT,
  account_id TEXT,
  encrypted_access_token TEXT NOT NULL,
  encrypted_refresh_token TEXT,
  token_expires_at INTEGER,
  scopes TEXT,
  token_endpoint TEXT NOT NULL,
  resource TEXT NOT NULL,
  issuer TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  cooldown_until INTEGER,
  refresh_lock_until INTEGER,
  last_refreshed_at INTEGER,
  last_error TEXT,
  created_at TEXT,
  updated_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_oauth_credentials_config
  ON oauth_credentials (proxy_config_id, status);

CREATE TABLE IF NOT EXISTS oauth_states (
  state_hash TEXT PRIMARY KEY,
  proxy_config_id INTEGER NOT NULL,
  label TEXT,
  scopes TEXT NOT NULL,
  redirect_uri TEXT NOT NULL,
  encrypted_code_verifier TEXT NOT NULL,
  issuer TEXT NOT NULL,
  token_endpoint TEXT NOT NULL,
  resource TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at INTEGER
);

CREATE TABLE IF NOT EXISTS oauth_sessions (
  session_id TEXT PRIMARY KEY,
  credential_id INTEGER NOT NULL,
  proxy_config_id INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_oauth_sessions_credential
  ON oauth_sessions (credential_id);