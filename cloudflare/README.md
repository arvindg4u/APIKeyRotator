# API Key Rotator — Cloudflare Workers deployment

A free-plan, Cloudflare-native reimplementation of the Go backend:

- **Worker** (`src/`) — router, admin JWT auth, proxy passthrough, key rotation.
- **D1** — `proxy_configs` + `api_keys` (replaces SQLite).
- **Durable Object `Rotator`** (one per config slug) — round-robin counter, per-key
  cooldowns, 429 classification, per-config telemetry.
- **Static assets** — the existing Vue admin UI from `../frontend/dist`.

No KV is used anywhere. Configs/keys live in **D1**; rotation state (counter,
cooldowns, telemetry) lives in the SQLite-backed Durable Object. Both are on the
Workers Free plan.

## Admin API additions

The admin UI uses these Worker endpoints in addition to the CRUD routes:

- `GET /admin/proxy-configs` and `GET /admin/proxy-configs/:id/keys` return server-masked keys (`key_value` and `key_masked`).
- `POST /admin/proxy-configs/:id/keys/export` `{password}` verifies the admin password, returns the active keys in plaintext with `Cache-Control: no-store`, and records an audit event.
- `POST /admin/status/cooldowns/clear` `{config_id?}` clears active Durable Object cooldowns for one service (when `config_id` is set) or all services, returning `{success, scope, config_id, cleared}`.
- `GET /admin/status/stream` serves SSE replay plus live events/logs by polling the per-config Durable Objects.

## ElevenLabs provider preset

Create a `GENERIC` config with `api_format = "elevenlabs"`, `target_url = "https://api.elevenlabs.io"`, `api_key_location = "header"`, `api_key_name = "xi-api-key"`, and one service-account key per account/workspace. The Worker forwards any method/path (`/proxy/<slug>/v1/...`), injects the raw `xi-api-key`, and rotates on 401/403/429/402. A 402 `insufficient_credits` parks the account for `CREDITS_EXHAUSTED_COOLDOWN_SECONDS` (default 24h).

## Search rotator (Tavily)

`config_type = "SEARCH"` (provider in `api_format`, default `tavily`). Call the
endpoint like the Tavily API, using the global proxy key as the api_key:

```
POST https://<worker>/search/<slug>/search
Authorization: Bearer <GLOBAL_PROXY_KEY>
{ "query": "...", ... }
```

The handler injects `Authorization: Bearer tvly-...` for a rotated Tavily key.
Error mapping: `429`/`434` → short cooldown; **`432`/`433` → out of credits →
`SEARCH_EXHAUSTED_COOLDOWN_SECONDS` (24h)**; `401`/`403` → bad key; `400`/`422`
returned to the caller unchanged. Add keys in the admin UI (Key Manager).

## MCP endpoint (official Tavily tools)

An agent harness consumes the provider as **MCP tools**. Point an MCP client at
`https://<worker>/mcp/<slug>` with the global proxy key:

```
URL:     https://api-key-rotator.rvndkaswan.workers.dev/mcp/tavily
Headers: Authorization: Bearer <GLOBAL_PROXY_KEY>
```

It serves the official Tavily tools over MCP Streamable HTTP (protocol `2025-06-18`,
`POST` JSON-RPC with `application/json`; `GET` → 405): `tavily_search`,
`tavily_extract`, `tavily_crawl`, `tavily_map`, `tavily_research`,
`tavily_feedback` — each backed by the same key rotation and credit cooldowns.
`tavily_research` is account-scoped: the key that created the task serves every poll
(rotating mid-task would 404). Local equivalent:
`https://rotator.rvndha.duckdns.org/mcp/tavily`.

The local Docker deployment is untouched; this is a parallel deployment with its own
D1 database and its own copy of the proxy configs/keys.

## ElevenLabs official MCP (OAuth pool)

The official ElevenLabs hosted MCP server is proxied raw through the Worker, with
multiple OAuth accounts pooled in one config.

1. Create a `GENERIC` config with `api_format = "elevenlabs_mcp"`, `target_url =
   "https://api.elevenlabs.io/v1/mcp"` (no API keys). In the admin UI choose
   **Generic API → Provider: ElevenLabs OAuth MCP**.
2. Click **OAuth Accounts** on the config row and **Connect OAuth Account** once
   per ElevenLabs account/workspace. Each login is stored encrypted in D1
   (`oauth_credentials`).
3. Point an MCP client at the config slug:

```
URL:     https://api-key-rotator.rvndkaswan.workers.dev/mcp/elevenlabs-oauth
Headers: Authorization: Bearer <GLOBAL_PROXY_KEY>
```

- The Worker acts as an OAuth client via CIMD metadata at
  `/oauth/client-metadata.json` and public callback
  `/oauth/elevenlabs/callback`.
- Tokens are AES-GCM encrypted with `OAUTH_ENCRYPTION_KEY`; refresh tokens are
  refreshed single-flight and rotated.
- The raw JSON-RPC body (tools/list, tools/call, prompts, resources, pagination,
  etc.) is forwarded to the official MCP server, so the **complete official tool
  catalogue** is used and updates automatically — no hand-written tools.
- Pool selection is round-robin/failover per credential; `Mcp-Session-Id` is
  pinned to the account that created it.
- **Hide agent tools** on the config (dashboard switch / `hide_agent_tools`)
  removes official `agents_*` tools from `tools/list` and rejects direct calls
  to them. Creative/TTS/voice tools remain available. The official tool pages
  are aggregated server-side so clients that only read the first `tools/list`
  page still see the complete filtered catalogue.
- Admin endpoints:
  - `POST /admin/oauth/elevenlabs/start` `{slug,label}` → `authorization_url`
  - `GET /admin/oauth/elevenlabs/credentials?slug=...`
  - `DELETE /admin/oauth/credentials/:id`
- The old hand-written `/mcp/elevenlabs` tool bridge is retired (HTTP 410); the
  API-key REST proxy `/proxy/elevenlabs` is still available for REST-only use.
- The local Go backend's `/mcp/:slug` remains Tavily-only.

## Egress relays (Worker egress IP diversity)

Cloudflare Workers `fetch()` cannot use a proxy, and outbound requests leave from Cloudflare's shared IP ranges. When an upstream rate-limits that network there is no other IP to switch to. The Worker therefore routes upstream calls (`/llm`, `/proxy`, `/search`, `/mcp`, admin model listing) through an **authenticated relay running on our own VMs**, so the upstream sees the VM's IP.

- Relay: `backend/cmd/relay` — `METHOD /relay` with `X-Relay-Auth: <secret>` and
  `X-Relay-Target: <encodeURIComponent(full target URL)>`; it dials the target
  from the VM and streams the response back (SSE-safe). Listens on
  `127.0.0.1:18180`; never exposed directly.
- Each VM is attached to a Cloudflare Tunnel, exposing the relay at
  `https://relay-coding.arvindg4u.dpdns.org` and
  `https://relay-arvind.arvindg4u.dpdns.org`.
- Worker config: `RELAY_URLS` (comma-separated, wrangler var), `RELAY_SECRET`
  (Worker secret; same value as the VM's `/etc/rotator-relay.env`) and
  `RELAY_INCLUDE_DIRECT` (default `true`). The egress pool is therefore **three
  paths**: Coding, ARVIND, and direct Cloudflare. Selection is sticky per
  upstream key (FNV hash of the key), so keys spread across all three and a key
  keeps one IP between attempts. A relay that reports its own failure
  (`X-Relay-Error`) fails over to the next path; `RELAY_FALLBACK_DIRECT=false`
  drops the final direct attempt when everything throws. The forwarding headers
  (`X-Forwarded-For`, `CF-Connecting-IP`, …) are stripped for every path so the
  caller's address is never leaked upstream.
- The Docker/Go rotator's own egress (wireproxy to the same VMs) is separate and
  unchanged.

## Free-plan constraints this design respects

- 10 ms CPU per request → the proxy **buffers the body but never parses it**; no format
  conversion (openai ↔ anthropic ↔ gemini) in this version.
- 50 subrequests per invocation → at most 45 key attempts per request.
- 100,000 requests/day per account.
- D1: 500 MB per database, 2 MB per row.
- Egress uses Cloudflare's shared IPs by default; upstream calls can be routed through the VM relays (`RELAY_URLS` / `RELAY_SECRET`) so they leave from our own VM IPs.

## Data persistence across deployments

- **D1** (`apikeyrotator`, database id `23d98c96-5029-4ee4-9557-1a2c16421e8c`) stores `proxy_configs` and `api_keys`. It persists across `wrangler deploy`; deploying code does not clear it.
- **Durable Objects** (`Rotator`, one per slug) store the rotation counter, cooldowns, total request count, and the last 200 events/logs. That storage also persists across deploys.
- Data appears “wiped” only when the binding changes: a different Worker name, a recreated D1 database/different `database_id`, a renamed/removed Durable Object class, or a destructive migration. Keep the IDs/class names stable and keep migrations additive (`CREATE TABLE IF NOT EXISTS`, `ALTER TABLE ADD COLUMN`).
- The local Go backend's SQLite DB and the Worker's D1 are **separate databases**. Deploying the Worker does not copy local configs/keys, and restarting the Go container does not copy D1 data. Pick one as the source of truth, or sync explicitly.
- The Go backend's status page is in-memory and resets on container restart; its configs/keys in SQLite persist. The Worker's status counters/events live in Durable Object storage and survive deploys (events/logs are bounded to the last 200). The Worker's `since`/`started_at` timestamp and request latency totals are also stored in the Durable Object (legacy objects fall back to the config's D1 `created_at`), so they no longer reset to the 1970 epoch after a deploy.

Before a Worker deploy, back up D1 and record counts:

```bash
export CLOUDFLARE_API_TOKEN=... CLOUDFLARE_ACCOUNT_ID=...
mkdir -p /home/ubuntu/backups/cloudflare
npx wrangler d1 export DB --remote \
  --output "/home/ubuntu/backups/cloudflare/apikeyrotator-$(date +%Y%m%d-%H%M%S).sql" \
  --skip-confirmation
chmod 600 /home/ubuntu/backups/cloudflare/apikeyrotator-*.sql
npx wrangler d1 execute DB --remote --command \
  "SELECT (SELECT COUNT(*) FROM proxy_configs) AS configs, (SELECT COUNT(*) FROM api_keys) AS keys"
```

After deploy, re-run the count query. The numbers must match the pre-deploy values. D1 Time Travel also retains point-in-time recovery for 30 days (`wrangler d1 time-travel info DB`).

## First-time setup

```bash
cd cloudflare
npm install

# 1. Log in and create the D1 database
npx wrangler login
npx wrangler d1 create apikeyrotator
# copy the returned database_id into wrangler.jsonc (d1_databases[0].database_id)

# 2. Apply the D1 schema
npx wrangler d1 migrations apply DB --remote

# 3. Set secrets (never commit these)
npx wrangler secret put ADMIN_USERNAME
npx wrangler secret put ADMIN_PASSWORD
npx wrangler secret put JWT_SECRET
npx wrangler secret put GLOBAL_PROXY_KEYS

# 4. Build the existing Vue admin UI, then deploy
cd ../frontend && npm install && npm run build && cd ../cloudflare
npx wrangler deploy
```

The Worker is served at `https://<name>.<your-subdomain>.workers.dev`.

## Auto-deploy on push

Cloudflare **Workers Builds** is configured for this Worker. A push to `master`
touching `cloudflare/**` or `frontend/**` builds and deploys automatically.

- Root directory: repository root
- Build command: `cd frontend && npm install && npm run build && cd ../cloudflare && npm install`
- Deploy command: `cd cloudflare && npx wrangler d1 migrations apply DB --remote && npx wrangler deploy`
- Branch: `master`; watch paths: `cloudflare/**`, `frontend/**`

`.github/workflows/deploy-worker.yml` is a **manual** (`workflow_dispatch`)
fallback that runs the same steps using the `CLOUDFLARE_API_TOKEN` /
`CLOUDFLARE_ACCOUNT_ID` repo secrets; it does not run on push.

Runtime secrets (`ADMIN_USERNAME`, `ADMIN_PASSWORD`, `JWT_SECRET`,
`GLOBAL_PROXY_KEYS`) are set once via `wrangler secret put` or the dashboard and
survive deploys.

## Importing existing configs and keys

The host has no `sqlite3` CLI. With Python available, export from the local DB:

```python
import sqlite3
con = sqlite3.connect('/home/ubuntu/.local/share/api-key-rotator/api_key_rotator.db')
with open('seed.sql', 'w') as out:
    for row in con.execute('SELECT id,name,slug,config_type,is_active,target_url,target_base_url,method,api_format,output_format,api_key_location,api_key_name,extra_headers,created_at,updated_at FROM proxy_configs'):
        out.write("INSERT OR IGNORE INTO proxy_configs (id,name,slug,config_type,is_active,target_url,target_base_url,method,api_format,output_format,api_key_location,api_key_name,extra_headers,created_at,updated_at) VALUES (" + ','.join('NULL' if v is None else repr(v) for v in row) + ");\n")
    for row in con.execute('SELECT id,proxy_config_id,key_value,is_active FROM api_keys'):
        out.write("INSERT OR IGNORE INTO api_keys (id,proxy_config_id,key_value,is_active) VALUES (" + ','.join('NULL' if v is None else repr(v) for v in row) + ");\n")
```

Then:

```bash
npx wrangler d1 execute DB --remote --file=seed.sql
rm seed.sql   # contains real API keys — never commit it
```

Alternatively, add the service and keys through the admin UI.

## What is intentionally different from the Go backend

- No `openai ↔ anthropic ↔ gemini` request/response conversion (CPU budget). OpenAI-
  compatible passthrough covers tokenharbor, Kilo, OpenRouter, etc.
- Rotation/cooldown state lives in a Durable Object instead of the memory cache, so it
  is consistent and survives isolate restarts.
- Status telemetry is per-config in the Durable Object and aggregated by the admin API.