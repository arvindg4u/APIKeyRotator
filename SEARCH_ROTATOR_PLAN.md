# Search API Rotator (Tavily) — implementation plan

Status: approved. Adds a third config type `SEARCH` (provider `tavily`) to both
the local Go service and the Cloudflare Worker.

## Goal

Rotate multiple Tavily accounts behind the rotator. When an account runs out of
credits, cool it and continue with the next account. Expose a Tavily-compatible
endpoint that the search service calls.

## Client contract

```
POST https://<rotator>/search/<slug>/search
Authorization: Bearer <GLOBAL_PROXY_KEY>
Content-Type: application/json
{ "query": "...", ... }        # Tavily body, unchanged
```

The handler validates the proxy key, strips it, and injects
`Authorization: Bearer tvly-...` for the rotated Tavily key.
`X-Proxy-Key` is also accepted as a fallback.

## Config

- `config_type = "SEARCH"` (new value; no schema change)
- provider stored in the existing `api_format` column: `tavily` (default)
- `target_base_url` default `https://api.tavily.com`
- key location/name implied by the provider (`header` / `Authorization`)

## Error mapping (Tavily)

| Upstream | Class | Behaviour |
|---|---|---|
| 429 rate limit | transient | cooldown by `Retry-After` (short) |
| 434 flex capacity | transient | `Retry-After` / 60s |
| 432 / 433 credits/plan exhausted | credits_exhausted | `SEARCH_EXHAUSTED_COOLDOWN_SECONDS` (default 24h), capped |
| 401 / 403 bad key | bad_key | short cooldown |
| 400 / 422 invalid request | client error | return to caller, no rotation |

When every key is cooling, use the soonest-recovering key (existing `Next`
behaviour). When all are exhausted, replay the last upstream body with
`Retry-After`.

## State stores (Cloudflare: no KV)

- **D1** — `proxy_configs` + `api_keys` (unchanged schema).
- **Durable Object `Rotator` (SQLite-backed)** — per-config round-robin counter,
  per-key cooldowns, telemetry. Free tier: 100k req/day, 13,000 GB-s/day,
  5M rows read/day, 100k rows written/day, 5 GB storage.
- **No KV anywhere.** No new storage product is introduced.

## Local Go changes

- `internal/services/search_provider.go` — `SearchProvider` interface +
  `tavily` provider (Bearer injection, error classification).
- `internal/services/key_rotator.go` — `MarkExhausted(configID, key, cooldown)`.
- `internal/handlers/search_proxy.go` — `/search/:slug/*` handler using the
  existing rotation/failover pattern.
- `internal/router/router.go` — mount `/search/:slug/*` with telemetry.
- `internal/config/config.go` — `SEARCH_EXHAUSTED_COOLDOWN_SECONDS` (86400),
  `SEARCH_EXHAUSTED_MAX_COOLDOWN_SECONDS` (604800).
- Tests: Bearer injection, 432 rotates + long cooldown, 429/434 transient,
  401 rotates, 400 passthrough, all-exhausted replay.

## Frontend changes

- `Dashboard.vue` — third radio "Search API"; provider select (Tavily);
  base URL default `https://api.tavily.com`; copy URL = `.../search/<slug>`.
- i18n keys in `en.json` + `zh-CN.json`.

## Cloudflare Worker changes

- `src/routes/search.ts` — `/search/:slug/*`.
- `src/lib/search-forward.ts` — rotation + provider error mapping.
- `src/lib/ratelimit.ts` — `classifySearchError`.
- `src/lib/env.ts` — search-exhausted cooldown.
- `src/index.ts`, `wrangler.jsonc` — mount route, `run_worker_first` add `/search/*`.
- Durable Object unchanged (cooldown map already takes class + wait).

## Verification

- Go: `go build`, `go vet`, `go test ./...`.
- Frontend: `npm run build`.
- Worker: `tsc --noEmit`, `wrangler deploy --dry-run`.
- Live: create a SEARCH config + 2 Tavily accounts, call
  `/search/<slug>/search`, confirm a 432 rotates to the second key and the
  first is parked ~24h.