# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project: API Key Rotator

Lightweight API key pool + proxy service. Go/Gin backend (`backend/`) serves both the REST/LLM proxy API and the built Vue 3 frontend from `./static`. Vue 3 + Element Plus SPA (`frontend/`). Two Docker builds: lightweight (SQLite + memory cache, root `Dockerfile`) and enterprise (`Dockerfile.enterprise`, MySQL + Redis).

## Commands

Backend (in `backend/`, Go 1.21+, Docker uses 1.22):
```bash
cd backend
go mod download
go run main.go            # serves on $PORT, else $BACKEND_PORT, else 8000
go build ./...            # what CI runs; `go build -o ./api-key-rotator .` emits the binary
go vet ./...
go test ./...
go test -run TestGenerateToken ./internal/auth/    # one test / one package
go test -cover ./...
```

The sqlite driver (`mattn/go-sqlite3`) needs CGO, so leave `CGO_ENABLED` at its default and keep a C compiler on PATH — CI depends on the ubuntu runner's gcc.

Frontend (in `frontend/`, **pnpm v9 only** — v10+ breaks postinstall for esbuild/vue-demi):
```bash
npm install -g pnpm@9
pnpm install
pnpm run dev               # vite on :5173, proxies /admin /llm /api to $VITE_API_TARGET_URL or localhost:8000
pnpm run build             # outputs dist/ (Docker copies to ./static)
pnpm run preview
```

Docker:
```bash
docker build -t api-key-rotator .                                        # lightweight
docker build -f Dockerfile.enterprise -t api-key-rotator:enterprise .   # enterprise
docker-compose up -d                                                     # lightweight
docker-compose -f docker-compose.enterprise.yml up -d                    # enterprise
```

Tests: `cd backend && go test ./...` — unit tests live next to the packages they cover (`internal/services/` covers rotation, failover and upstream headers; `internal/handlers/` covers the LLM proxy including WAF retry; `internal/converters/formats/{openai,gemini}/` cover format conversion; `internal/auth/` + `internal/middleware/` cover admin tokens). No lint config exists — `go vet` is the only static check.

CI (`.github/workflows/ci.yml`) runs on every push to `master` and every PR: backend `build` + `vet` + `test` (Go 1.22), then frontend `pnpm install` + `pnpm run build` (pnpm 9, Node 20). It exists because a compile error once reached `master` and was only caught by the Render docker build; a red CI must not be merged.

## Architecture

Entry: `backend/main.go` — `godotenv.Load` → `logger.Setup` → `config.Load()` → `config.NewInfrastructureFactory` → `dbRepo.Migrate()` (or `Reset()` when `RESET_DB_TABLES=true`) → `router.Setup(...)` → `r.Run(":"+cfg.Port)`.

- `internal/config/` (`config.go`, `factory.go`): env-driven. Port resolution is `PORT` > `BACKEND_PORT` > `8000` (platform injects `PORT`; root Dockerfile bakes `BACKEND_PORT=8000` which must not win). DB/cache types auto-detected; `DATABASE_URL`/`REDIS_URL` take priority over split `DB_*`/`REDIS_*` vars. Copy `.env.example.en` (or `.cn`) for the full variable list; required secrets are `ADMIN_PASSWORD`, `JWT_SECRET`, `GLOBAL_PROXY_KEYS`.
- `internal/infrastructure/` — interface abstraction: `database/interface.go` (Repository) with `sqlite/` + `mysql/` impls; `cache/interface.go` with `memory/` + `redis/` impls. New backends (e.g. Postgres) follow the same pattern: add impl package, wire into `config/factory.go`.
- `internal/router/router.go` (Gin, DebugMode): `GET /health` (Render/Docker probe) → static `./static/index.html` + `/assets` → every other top-level file in `./static` registered as a root static file (PWA `sw.js`/manifest/icons must be served from the site root; skipped silently when `./static` is absent, e.g. plain `go run`) → `NoRoute` SPA fallback (returns index.html for non-`/admin|/proxy|/llm` paths, 404 JSON for those) → `/admin/*` management, `/proxy/*slug` generic proxy, `/llm/:slug/*action` LLM proxy.
- **Two distinct auth models — do not conflate them:**
  - **Admin** (`/admin/*`): `POST /login` and `GET /app-config` are public; *every other* admin route sits in a nested `adminProtected` group behind `middleware.RequireAdmin(cfg.JWTSecret)`. Login compares credentials with `auth.ConstantTimeEquals` (no prefix-timing leak) and returns a 24h HS256 JWT. `internal/auth/token.go` implements JWT with the standard library only (`crypto/hmac` + `encoding/base64`) — **do not add a JWT dependency**. Accepts `Authorization: Bearer <token>` or `X-Admin-Token`; sets `admin_username` in the Gin context. The frontend stores it as `authToken` in `localStorage`, attaches the header in `api/index.js`, and that interceptor redirects to `/login` on any `401`. Adding a new admin route means adding it inside `adminProtected`, not to `adminAPI` directly.
  - **Proxy** (`/proxy`, `/llm`): no session — the caller authenticates with a `GLOBAL_PROXY_KEYS` value, and the key is extracted from several places (`BaseLLMAdapter`/`proxy.go` accept `Authorization: Bearer`, `x-api-key`, `x-goog-api-key`, `x-anthropic-api-key`, or a `?key=` query param) so that native LLM SDKs work unmodified.
  These interfaces can read/write the upstream key pools, which is why they are not merely IP-allowlisted.
- Request flow: `handlers/proxy.go` + `handlers/llm_proxy.go` → `services/proxy_handler.go` (rotation/failover) → `adapters/` (`base_adapter.go` owns proxy-key extraction/validation; `openai_adapter.go`, `anthropic_adapter.go`, `gemini_adapter.go`) for LLM dialects. `handlers/management.go` = CRUD for proxy configs + key pools. Supporting: `models/`, `dto/`, `converters/`, `middleware/`, `logger/`, `utils/`.
- **Format conversion** (`converters/`, `proxy_configs.api_format` / `output_format`): each dialect registers itself from `init()` into a global registry (`converters/formats/registry.go`), imported for side effects in `converters/converter.go`. Registered names: `openai`, `anthropic`, `gemini`, `openai_responses`. `NeedsConversion` decides whether to translate; every handler parses to a shared "universal" representation and the target handler rebuilds from it. Conversion applies to both request and response, streaming included. Adding a dialect = new `formats/<name>/` package with `ParseRequest`/`BuildRequest` (+ streaming) that calls `RegisterFormat`.
- **Upstream request headers** (`services.ApplyUpstreamHeaders`, `UPSTREAM_USER_AGENT`, `proxy_configs.extra_headers`): the client's `User-Agent` is forwarded as-is (`utils.FilterRequestHeaders` must not strip it — it is not a hop-by-hop header). When the client sends none — or sends an *empty* one, which Go drops entirely — the default `UPSTREAM_USER_AGENT` applies, because Go's own default (`Go-http-client/1.1`) is blocked by many WAFs/CDNs with a `403` before the request reaches the model. Per-config `extra_headers` (JSON object or `Name: value` lines) override everything and are the fix for "upstream 403 Blocked".
- **WAF block-page retry** (`services.ApplySafeUserAgent`, `WAF_RETRY_USER_AGENT`, `UPSTREAM_WAF_RETRY`): a `403`/`401` whose body is not JSON (`services.LooksLikeBlockPage`) is a WAF/CDN block, not a bad key — rotating keys cannot help. The handlers (`llm_proxy.go`, `proxy.go`) therefore retry the **same** key once with `WAF_RETRY_USER_AGENT` (a plain browser UA) before falling back to key rotation; the retry happens at most once per request and the new UA stays for the remaining key attempts. Disable with `UPSTREAM_WAF_RETRY=false` or an empty `WAF_RETRY_USER_AGENT`.
- **Key rotation / 429 handling** (`services/key_rotator.go`, `KEY_COOLDOWN_SECONDS`): the upstream key is injected **once per attempt** by `services.InjectUpstreamKey`, and *only* there — adapters must not inject keys themselves, or the first attempt and the retry land in different places. `KeyRotator.Next` takes a `tried` set so one request never tries the same key twice (a shared cache counter alone is not enough: concurrent requests steal each other's increments and retries end up reusing the key that just 429'd). A 429 puts that key in cooldown (`MarkRateLimited`, honours upstream `Retry-After`/Gemini `retryDelay`), which *deprioritises* it but never disables it: when every key is cooling, the one that recovers soonest is still used. When all keys fail, the last buffered upstream response is written back plus a `Retry-After` header. `KEY_COOLDOWN_SECONDS=0` disables cooldown. `services.ClassifyRateLimit` separates transient 429s (e.g. Token Harbor `server_busy`) from account-level free-allowance exhaustion (`free_tier_limit_reached`); the latter uses `MarkFreeTierExhausted` with the reset time parsed from the error message (or `FREE_TIER_COOLDOWN_SECONDS`) and may last days, so the key is not retried 30 minutes later.
- **Egress selection** (`internal/egress/`, `EGRESS_*`): upstream requests can be routed through an explicit HTTP CONNECT proxy pool (for example a userspace WireGuard client on the host). `Pick` starts scanning from a rotating `rr` index and takes the least-in-flight endpoint, so sequential requests round-robin across the pool while overlapping requests still balance one-per-endpoint. A key keeps the endpoint it used for `EGRESS_STICKY_SECONDS` (sticky affinity, `0` disables it); a network error or 403 cools that endpoint (`EGRESS_COOLDOWN_SECONDS`, doubling per failure, capped at 1h) and the request moves on. It sets `http.Transport.Proxy` per attempt; a global `HTTP_PROXY`/`HTTPS_PROXY` is deliberately ignored. Disabled by default (`EGRESS_ENABLED=false`) so behaviour is unchanged unless configured.
- **Search rotator** (`config_type = "SEARCH"`, `internal/services/search_provider.go`, `handlers/search_proxy.go`): a Tavily-compatible endpoint at `/search/:slug/*`. The client sends the global proxy key as `Authorization: Bearer` (or `X-Proxy-Key`); the provider injects `Authorization: Bearer tvly-...` per attempt. Error mapping: `429`/`434` transient, **`432`/`433` = out of credits → `MarkExhausted` with `SEARCH_EXHAUSTED_COOLDOWN_SECONDS` (default 24h)**, `401`/`403` bad key, `400`/`422` passed through without rotation. The provider is selected from `api_format` (`tavily` is the only one in v1); adding Brave/Serper means a new `SearchProvider` implementation. No schema change: `config_type` and `api_format` are existing columns.
- **Tavily MCP endpoint** (`handlers/mcp.go`, `cloudflare/src/routes/mcp.ts`): `/mcp/:slug` speaks the MCP Streamable HTTP transport (JSON-RPC 2.0 over POST, `application/json` responses) and exposes the **official Tavily tools** — `tavily_search`, `tavily_extract`, `tavily_crawl`, `tavily_map`, `tavily_research`, `tavily_feedback`. Auth is the global proxy key (`Authorization: Bearer` or `X-Proxy-Key`); each tool call hits Tavily's REST API through the same rotation/cooldown as `/search`. `tavily_research` polls until completion (bounded ~10 min). This is how an agent harness consumes the provider — as MCP tools, not an LLM endpoint. No KV on Cloudflare: D1 + the SQLite Durable Object only.
- **Status page / telemetry** (`internal/telemetry/`, `handlers/status.go`): a process-local `Recorder` keeps bounded rings (500 events and 500 log lines), request/status counters, per-slug aggregates and 60 one-minute buckets. `logger.Setup` tees stdlib `log` output into it via `LogSink()` (log lines are redacted when read back), and a Gin middleware mounted on `/proxy` + `/llm` records each request — **do not mount it on `/admin`**, or the status page's own polling feeds back into the counters. Admin endpoints (all inside `adminProtected`): `GET /admin/status/{overview,traffic,events,logs,stream}`; `stream` is SSE, replays recent events/logs then goes live, with a 15s heartbeat and `X-Accel-Buffering: no`. The frontend `views/Status.vue` consumes it with **fetch + ReadableStream** (`api/stream.js`), not `EventSource`, because the admin API authenticates with an `Authorization` header that `EventSource` cannot send (a token in the query string would leak into nginx/proxy logs and browser history). Counters are in-memory and reset on restart (production runs `CACHE_TYPE=memory`). `APP_VERSION` (optional) is shown on the overview.
- Frontend `src/`: `views/` (Layout, Dashboard, Login), `components/` (KeyManager, LangSwitcher), `api/index.js` (axios), `router/index.js`, `i18n.js` + `locales/{en.json,zh-CN.json}`, `@` → `src`. Dev proxy rules live in `vite.config.js`. Built with `vite-plugin-pwa` (`registerType: 'autoUpdate'`) — the service worker is generated into the build output, which is the reason the router registers root-level `./static` files one by one. UI strings must be added to both `locales/en.json` and `locales/zh-CN.json`.

## Deployment gotchas

- **Production is deployed and rotated only through `DEPLOYMENT.md`.** It uses `/home/ubuntu/.local/share/api-key-rotator/run-rotator.sh` (loopback `127.0.0.1:8020`, production data dir, `rotator.env`). Do not use the root dev compose file or an ad-hoc `docker run` to replace the production container.
- `entrypoint.sh`: when `R2_ACCESS_KEY_ID`/`R2_SECRET_ACCESS_KEY` are set, runs under Litestream (SQLite → R2 replica, `sync-interval: 10s`); otherwise runs the binary directly. Render path uses `Dockerfile.render` + `render.yaml` blueprint (disk mount `/var/data`, `DATABASE_PATH=/var/data/api_key_rotator.db`).
- **Never `touch` or bake an empty DB file into the image** — Litestream treats an existing empty file as real data, skips `restore-if-db-not-exists`, and replicates the empty DB over the R2 backup (2026-09-06 incident; see `entrypoint.sh` which deletes zero-byte DBs before restore).
- **The status page's SSE route needs nginx buffering off.** The host nginx in front of `127.0.0.1:8020` must not buffer `/admin/status/stream`: add `proxy_buffering off;` (and a longer `proxy_read_timeout`) to that location. The app also sends `X-Accel-Buffering: no`, which nginx honours per response, so the stream can still work without the config change but is less reliable through other proxies. `frontend/nginx.conf` is only used by the split compose deployment, not production.
- **`JWT_SECRET`, `ADMIN_PASSWORD` and `GLOBAL_PROXY_KEYS` all fall back to well-known published defaults** (`your-secret-key`, `admin123`, `your-global-proxy-key`) when unset. That was low-stakes while `JWT_SECRET` was decorative, but it now signs the admin session tokens, and `ADMIN_PASSWORD`+`JWT_SECRET` together are a full admin compromise on any deployment that forgot them. Set all three explicitly; consider failing startup on defaults rather than warning.
- Backend commit messages in this repo are terse lowercase; comments in code are largely Chinese.
- `README.md` / `README_CN.md` are maintained in parallel (as are `backend/` and `frontend/` READMEs) — a change to documented behaviour or an env var should land in both. `README.md` carries the user-facing env-var table (`KEY_COOLDOWN_SECONDS`, `UPSTREAM_USER_AGENT`, `WAF_RETRY_USER_AGENT`, …); `CLAUDE.md` is not the place for it.
