export interface Env {
  DB: D1Database
  ROTATOR: DurableObjectNamespace
  ASSETS: Fetcher

  ADMIN_USERNAME?: string
  ADMIN_PASSWORD?: string
  JWT_SECRET?: string
  GLOBAL_PROXY_KEYS?: string
  PROXY_PUBLIC_BASE_URL?: string

  UPSTREAM_USER_AGENT?: string
  KEY_COOLDOWN_SECONDS?: string
  KEY_MAX_COOLDOWN_SECONDS?: string
  FREE_TIER_COOLDOWN_SECONDS?: string
  FREE_TIER_MAX_COOLDOWN_SECONDS?: string
  SEARCH_EXHAUSTED_COOLDOWN_SECONDS?: string
  CREDITS_EXHAUSTED_COOLDOWN_SECONDS?: string
  CREDITS_EXHAUSTED_MAX_COOLDOWN_SECONDS?: string

  // Egress relay (see lib/relay.ts). RELAY_URLS is public config; RELAY_SECRET
  // must be a Worker secret.
  RELAY_URLS?: string
  RELAY_SECRET?: string
  RELAY_INCLUDE_DIRECT?: string
  RELAY_FALLBACK_DIRECT?: string

  // OAuth credential vault for the official MCP proxy (AES-GCM key).
  OAUTH_ENCRYPTION_KEY?: string
}

export interface APIKey {
  id: number
  proxy_config_id: number
  key_value: string
  key_masked?: string
  is_active: boolean
}

// Matches the JSON shape the existing Vue admin UI expects (snake_case).
export interface ProxyConfig {
  id: number
  name: string
  slug: string
  config_type: string
  is_active: boolean
  target_url?: string | null
  target_base_url?: string | null
  method?: string | null
  api_format?: string | null
  output_format?: string | null
  api_key_location?: string | null
  api_key_name?: string | null
  extra_headers?: string | null
  hide_agent_tools?: boolean
  created_at?: string | null
  updated_at?: string | null
  api_keys?: APIKey[]
}

export interface ProxyConfigInput {
  name: string
  slug: string
  config_type: string
  is_active?: boolean
  target_url?: string | null
  target_base_url?: string | null
  method?: string | null
  api_format?: string | null
  output_format?: string | null
  api_key_location?: string | null
  api_key_name?: string | null
  extra_headers?: string | null
  hide_agent_tools?: boolean
}

export interface RotatorSnapshot {
  total: number
  statuses: Record<string, number>
  rpm: number[]
  cooling: number
  startedAt: number
  latencyMsTotal: number
  latencySamples: number
}

export interface StoredEvent {
  id: number
  time: number
  level: string
  kind: string
  slug?: string
  method?: string
  path?: string
  status?: number
  latencyMs?: number
  keyMasked?: string
  class?: string
  message?: string
}

export interface StoredLog {
  id: number
  time: number
  level: string
  message: string
}

export interface RotatorPoll {
  events: StoredEvent[]
  logs: StoredLog[]
}

// RPC surface of the Rotator Durable Object.
export interface RotatorRpc {
  next(activeIds: number[], triedIds: number[]): Promise<{ id: number; waitMs: number } | null>
  markCooldown(id: number, className: string, waitMs: number): Promise<void>
  clearCooldowns(): Promise<number>
  clearKeyCooldown(id: number): Promise<void>
  recordRequest(slug: string, status: number, latencyMs: number): Promise<void>
  recordCooldown(slug: string, keyMasked: string, className: string, waitMs: number): Promise<void>
  recordAudit(slug: string, message: string): Promise<void>
  snapshot(): Promise<RotatorSnapshot>
  eventsSince(sinceId: number, limit: number): Promise<StoredEvent[]>
  logsSince(sinceId: number, limit: number): Promise<StoredLog[]>
  pollSince(eventSinceId: number, logSinceId: number, limit: number): Promise<RotatorPoll>
}
