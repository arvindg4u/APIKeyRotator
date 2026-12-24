import { Hono, type Context, type MiddlewareHandler } from 'hono'
import type { APIKey, Env, ProxyConfig, ProxyConfigInput, RotatorSnapshot, StoredEvent, StoredLog } from '../lib/types'
import * as db from '../lib/db'
import { signToken, verifyToken, constantTimeEquals } from '../lib/jwt'
import { defaultUserAgent, proxyKeys, rotator } from '../lib/env'
import { apiFormatOf, injectKey } from '../lib/keys'
import { maskKey } from '../lib/mask'
import { upstreamFetch } from '../lib/relay'
import {
  credentialSummary,
  deleteOAuthCredential,
  getOAuthCredential,
  listOAuthCredentials,
} from '../lib/oauth'
import { completeElevenLabsCallback, startElevenLabsOAuth } from './oauth'
import {
  modelsEndpoint,
  staticModelHeaders,
  defaultModelParams,
  modelCursorParam,
  parseModelPage,
  type ModelInfo,
} from '../lib/models'

export const adminRoutes = new Hono<{ Bindings: Env }>()

function parseConfigCreatedAt(value?: string | null): number {
  if (!value) return 0
  const normalized = value.includes(' ') ? value.replace(' ', 'T') : value
  const parsed = Date.parse(normalized)
  if (Number.isFinite(parsed)) return parsed
  const fallback = Date.parse(value)
  return Number.isFinite(fallback) ? fallback : 0
}

// Persisted per-DO start time; legacy DO state falls back to the config's
// D1 created_at instead of module-load epoch (which is 0 in Workers global scope).
function resolvedStartedAt(cfg: ProxyConfig, snap: RotatorSnapshot): number {
  if (snap.startedAt > 0) return snap.startedAt
  return parseConfigCreatedAt(cfg.created_at)
}

function parsePositiveInt(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) && value > 0 ? value : null
  }
  if (typeof value === 'string' && /^\d+$/.test(value)) {
    const parsed = Number(value)
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null
  }
  return null
}

function validateConfigInput(body: ProxyConfigInput | null): string | null {
  if (!body || typeof body !== 'object') return 'Invalid request body'
  if (!body.name || !body.slug || !body.config_type) return 'name, slug and config_type are required'
  if (
    typeof body.name !== 'string' ||
    body.name.trim().length === 0 ||
    body.name.trim().length > 200 ||
    /[\u0000-\u001f\u007f]/.test(body.name)
  ) {
    return 'Invalid service name'
  }
  if (
    typeof body.slug !== 'string' ||
    !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(body.slug) ||
    body.slug.includes('..')
  ) {
    return 'Invalid service slug'
  }
  if (typeof body.config_type !== 'string' || !/^(GENERIC|LLM|SEARCH)$/i.test(body.config_type)) {
    return 'Invalid service type'
  }
  return null
}

function maskKeyRecord(key: APIKey): APIKey {
  const masked = maskKey(key.key_value)
  return { ...key, key_value: masked, key_masked: masked }
}

function maskKeys(keys: APIKey[]): APIKey[] {
  return keys.map(maskKeyRecord)
}

function maskConfig(config: ProxyConfig): ProxyConfig {
  return { ...config, api_keys: maskKeys(config.api_keys ?? []) }
}

function clientEvent(cfgId: number, event: StoredEvent): Record<string, unknown> {
  return {
    id: cfgId * 1_000_000 + event.id,
    time: new Date(event.time).toISOString(),
    level: event.level,
    kind: event.kind,
    slug: event.slug,
    method: event.method,
    path: event.path,
    status: event.status,
    latency_ms: event.latencyMs,
    key_masked: event.keyMasked,
    class: event.class,
    message: event.message,
  }
}

function clientLog(cfgId: number, log: StoredLog): Record<string, unknown> {
  return {
    id: cfgId * 1_000_000 + log.id,
    time: new Date(log.time).toISOString(),
    level: log.level,
    message: log.message,
  }
}

const requireAdmin: MiddlewareHandler<{ Bindings: Env }> = async (c, next) => {
  const header = c.req.header('Authorization') || ''
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : (c.req.header('X-Admin-Token') || '').trim()
  const secret = c.env.JWT_SECRET || ''
  if (!token || !secret) {
    return c.json({ error: 'Unauthorized', success: false }, 401)
  }
  const username = await verifyToken(secret, token)
  if (!username) {
    return c.json({ error: 'Invalid or expired token', success: false }, 401)
  }
  await next()
}

// --- public ---

adminRoutes.post('/login', async (c) => {
  const body = (await c.req.json().catch(() => null)) as { username?: string; password?: string } | null
  if (!body || typeof body.username !== 'string' || typeof body.password !== 'string') {
    return c.json({ error: 'Invalid request' }, 400)
  }
  const adminUsername = c.env.ADMIN_USERNAME || 'admin'
  const adminPassword = c.env.ADMIN_PASSWORD
  const secret = c.env.JWT_SECRET
  if (!adminPassword || !secret) {
    return c.json({ error: 'Server not configured (ADMIN_PASSWORD / JWT_SECRET)', success: false }, 500)
  }
  if (constantTimeEquals(body.username, adminUsername) && constantTimeEquals(body.password, adminPassword)) {
    const token = await signToken(secret, adminUsername, 86400)
    return c.json({ message: 'Login successful', success: true, token, expires_in: 86400 })
  }
  return c.json({ error: 'Invalid credentials', success: false }, 401)
})

adminRoutes.get('/app-config', (c) => {
  const base = c.env.PROXY_PUBLIC_BASE_URL || new URL(c.req.url).origin
  return c.json({ proxy_public_base_url: base, oauth_mcp: true })
})

// --- protected ---

const protectedApp = new Hono<{ Bindings: Env }>()
protectedApp.use('*', requireAdmin)

protectedApp.get('/proxy-configs', async (c) => {
  const configs = await db.listConfigs(c.env.DB)
  return c.json(configs.map(maskConfig))
})

protectedApp.post('/proxy-configs', async (c) => {
  const body = (await c.req.json().catch(() => null)) as ProxyConfigInput | null
  const validationError = validateConfigInput(body)
  if (validationError) return c.json({ error: validationError }, 400)
  try {
    const config = await db.createConfig(c.env.DB, body as ProxyConfigInput)
    return c.json(maskConfig(config), 201)
  } catch (error) {
    console.error('create config failed', error)
    return c.json({ error: 'Internal server error' }, 500)
  }
})

protectedApp.get('/proxy-configs/:id', async (c) => {
  const id = parsePositiveInt(c.req.param('id'))
  if (id === null) return c.json({ error: 'Invalid ID' }, 400)
  const config = await db.getConfigById(c.env.DB, id)
  if (!config) return c.json({ error: 'Config not found' }, 404)
  return c.json(maskConfig(config))
})

protectedApp.put('/proxy-configs/:id', async (c) => {
  const id = parsePositiveInt(c.req.param('id'))
  if (id === null) return c.json({ error: 'Invalid ID' }, 400)
  const body = (await c.req.json().catch(() => null)) as ProxyConfigInput | null
  const validationError = validateConfigInput(body)
  if (validationError) return c.json({ error: validationError }, 400)
  try {
    const config = await db.updateConfig(c.env.DB, id, body as ProxyConfigInput)
    if (!config) return c.json({ error: 'Config not found' }, 404)
    return c.json(maskConfig(config))
  } catch (error) {
    console.error('update config failed', error)
    return c.json({ error: 'Internal server error' }, 500)
  }
})

protectedApp.put('/proxy-configs/:id/status', async (c) => {
  const body = (await c.req.json().catch(() => null)) as { is_active?: boolean } | null
  await db.updateConfigStatus(c.env.DB, Number(c.req.param('id')), Boolean(body?.is_active))
  return c.json({ success: true })
})

protectedApp.delete('/proxy-configs/:id', async (c) => {
  await db.deleteConfig(c.env.DB, Number(c.req.param('id')))
  return c.json({ success: true })
})

protectedApp.get('/proxy-configs/:id/keys', async (c) => {
  const id = parsePositiveInt(c.req.param('id'))
  if (id === null) return c.json({ error: 'Invalid ID' }, 400)
  if (!(await db.getConfigById(c.env.DB, id))) return c.json({ error: 'Config not found' }, 404)
  return c.json(maskKeys(await db.listKeys(c.env.DB, id)))
})

protectedApp.post('/proxy-configs/:id/keys/export', async (c) => {
  const id = parsePositiveInt(c.req.param('id'))
  if (id === null) return c.json({ error: 'Invalid ID' }, 400)
  const body = (await c.req.json().catch(() => null)) as { password?: unknown } | null
  const adminPassword = c.env.ADMIN_PASSWORD || ''
  if (!adminPassword || typeof body?.password !== 'string' || !constantTimeEquals(body.password, adminPassword)) {
    return c.json({ error: 'Re-authentication failed', success: false }, 403)
  }
  const config = await db.getConfigById(c.env.DB, id)
  if (!config) return c.json({ error: 'Config not found' }, 404)
  const keys = (await db.listKeys(c.env.DB, id)).filter((key) => key.is_active)
  const adminUsername = c.env.ADMIN_USERNAME || 'admin'
  const ip = c.req.header('cf-connecting-ip') || 'unknown'
  await rotator(c.env, config.slug).recordAudit(
    config.slug,
    `Admin (${adminUsername}) exported ${keys.length} active key(s) for config '${config.slug}' (#${id}) from ${ip}`,
  )
  return c.json(
    { count: keys.length, keys: keys.map((key) => key.key_value) },
    200,
    { 'Cache-Control': 'no-store', Pragma: 'no-cache' },
  )
})

protectedApp.post('/proxy-configs/:id/keys', async (c) => {
  const id = parsePositiveInt(c.req.param('id'))
  if (id === null) return c.json({ error: 'Invalid config ID' }, 400)
  const body = (await c.req.json().catch(() => null)) as { key_value?: unknown; is_active?: unknown } | null
  if (!body || typeof body.key_value !== 'string' || !body.key_value.trim()) {
    return c.json({ error: 'key_value is required' }, 400)
  }
  if (!(await db.getConfigById(c.env.DB, id))) return c.json({ error: 'Config not found' }, 404)
  const created = await db.createKey(c.env.DB, id, body.key_value.trim(), Boolean(body.is_active))
  return c.json(maskKeyRecord(created), 201)
})

protectedApp.post('/proxy-configs/:id/keys/batch', async (c) => {
  const id = parsePositiveInt(c.req.param('id'))
  if (id === null) return c.json({ error: 'Invalid ID' }, 400)
  const body = (await c.req.json().catch(() => null)) as { keys?: unknown; is_active?: boolean } | null
  if (!Array.isArray(body?.keys) || body.keys.length === 0) {
    return c.json({ error: 'keys array is required' }, 400)
  }
  if (!(await db.getConfigById(c.env.DB, id))) return c.json({ error: 'Config not found' }, 404)
  const keys = (body.keys as unknown[]).filter((key): key is string => typeof key === 'string')
  const result = await db.batchCreateKeys(c.env.DB, id, keys, body.is_active !== false)
  return c.json({ ...result, failed_keys: result.failed_keys.map((key) => maskKey(key)) })
})

protectedApp.delete('/proxy-configs/:id/keys', async (c) => {
  const id = parsePositiveInt(c.req.param('id'))
  if (id === null) return c.json({ error: 'Invalid ID' }, 400)
  if (!(await db.getConfigById(c.env.DB, id))) return c.json({ error: 'Config not found' }, 404)
  const deleted = await db.clearKeys(c.env.DB, id)
  return c.json({ deleted_count: deleted })
})

protectedApp.patch('/keys/:keyID', async (c) => {
  const keyId = parsePositiveInt(c.req.param('keyID'))
  if (keyId === null) return c.json({ error: 'Invalid key ID' }, 400)
  const body = (await c.req.json().catch(() => null)) as { is_active?: unknown } | null
  const key = await db.getKeyById(c.env.DB, keyId)
  if (!key) return c.json({ error: 'API key not found' }, 404)
  const active = Boolean(body?.is_active)
  await db.updateKeyStatus(c.env.DB, keyId, active)
  if (active) {
    const config = await db.getConfigById(c.env.DB, key.proxy_config_id)
    if (config) await rotator(c.env, config.slug).clearKeyCooldown(keyId)
  }
  return c.json({ message: 'API key status updated successfully', success: true })
})

protectedApp.delete('/keys/:keyID', async (c) => {
  const keyId = parsePositiveInt(c.req.param('keyID'))
  if (keyId === null) return c.json({ error: 'Invalid key ID' }, 400)
  await db.deleteKey(c.env.DB, keyId)
  return c.json({ message: 'API key deleted successfully', success: true })
})

// Upstream model list, using the config's key pool (rotates past rejected keys).
// The endpoint, static headers, page size, pagination cursor and response shape
// are provider-specific (see lib/models.ts), so Anthropic / Gemini / any
// OpenAI-compatible gateway all work without special-casing here.
protectedApp.get('/proxy-configs/:id/models', async (c) => {
  const id = Number(c.req.param('id'))
  const config = await db.getConfigById(c.env.DB, id)
  if (!config) return c.json({ error: 'Config not found' }, 404)
  if (!config.config_type.toLowerCase().includes('llm')) {
    return c.json({ error: 'Model listing is only available for LLM services' }, 400)
  }

  const format = apiFormatOf(config)
  const endpoint = modelsEndpoint(config.target_base_url || '', format)
  if (!endpoint) return c.json({ error: 'target base URL is not configured' }, 400)

  const keys = (config.api_keys ?? []).filter((k) => k.is_active)
  if (!keys.length) return c.json({ error: 'no active API keys for this service' }, 400)

  const rpc = rotator(c.env, config.slug)
  const tried: number[] = []
  const cursorParam = modelCursorParam(format)
  for (let attempt = 0; attempt < Math.min(6, keys.length); attempt++) {
    const pick = await rpc.next(keys.map((k) => k.id), tried)
    if (!pick) break
    tried.push(pick.id)
    const key = keys.find((k) => k.id === pick.id)!
    const headers = new Headers({ Accept: 'application/json', 'User-Agent': defaultUserAgent(c.env) })
    for (const [name, value] of Object.entries(staticModelHeaders(format))) headers.set(name, value)
    const params = new URLSearchParams(defaultModelParams(format))
    if (!injectKey(headers, params, config, format, key.key_value)) break

    try {
      const url = params.toString() ? `${endpoint}?${params}` : endpoint
      const res = await upstreamFetch(c.env, url, { headers })
      if (!res.ok) continue
      const payload = (await res.json().catch(() => null)) as unknown
      const parsed = parseModelPage(payload, format)
      if (!parsed) return c.json({ error: 'Upstream response did not contain a model list' }, 502)

      let models = parsed.models
      let next = parsed.next
      // Follow at most two extra pages (page sizes are sent large on purpose).
      for (let page = 1; next && cursorParam && page < 3; page++) {
        params.set(cursorParam, next)
        const pageRes = await upstreamFetch(c.env, `${endpoint}?${params}`, { headers })
        if (!pageRes.ok) break
        const pagePayload = (await pageRes.json().catch(() => null)) as unknown
        const pageParsed = parseModelPage(pagePayload, format)
        if (!pageParsed) break
        models = models.concat(pageParsed.models)
        next = pageParsed.next
      }

      const seen = new Set<string>()
      const unique: ModelInfo[] = []
      for (const m of models) {
        if (m.id && !seen.has(m.id)) {
          seen.add(m.id)
          unique.push(m)
        }
      }
      return c.json(unique)
    } catch {
      /* try next key */
    }
  }
  return c.json({ error: 'Failed to fetch model list' }, 502)
})

// --- official MCP OAuth accounts ---

protectedApp.post('/oauth/elevenlabs/start', async (c) => {
  const body = (await c.req.json().catch(() => null)) as
    | { slug?: string; label?: string; scopes?: string[] }
    | null
  const slug = typeof body?.slug === 'string' ? body.slug.trim() : ''
  if (!slug) return c.json({ error: 'slug is required' }, 400)
  const config = await db.getConfigBySlug(c.env.DB, slug)
  if (!config || !config.is_active) return c.json({ error: 'configuration not found or inactive' }, 404)
  const format = (config.api_format || '').trim().toLowerCase()
  if (format !== 'elevenlabs_mcp' && format !== 'mcp_oauth') {
    return c.json({ error: 'configuration is not an OAuth MCP configuration' }, 400)
  }
  const label = typeof body?.label === 'string' && body.label.trim() ? body.label.trim().slice(0, 100) : null
  const scopes = Array.isArray(body?.scopes)
    ? body.scopes.filter((x): x is string => typeof x === 'string' && x.trim() !== '')
    : undefined
  try {
    const result = await startElevenLabsOAuth(c, config.id, label, scopes)
    return c.json({
      authorization_url: result.authorizationUrl,
      scopes: result.scopes,
      slug,
      label,
    })
  } catch (error) {
    return c.json({ error: String(error) }, 502)
  }
})

// Completes a callback URL copied from a browser that cannot reach the
// dashboard (remote/SSH/another device). The one-time state in D1 still
// protects the exchange.
protectedApp.post('/oauth/elevenlabs/complete', async (c) => {
  const body = (await c.req.json().catch(() => null)) as
    | { url?: string; code?: string; state?: string; iss?: string }
    | null
  let code = typeof body?.code === 'string' ? body.code : ''
  let state = typeof body?.state === 'string' ? body.state : ''
  let iss = typeof body?.iss === 'string' ? body.iss : undefined
  if (typeof body?.url === 'string' && body.url.trim()) {
    try {
      const parsed = new URL(body.url.trim())
      code = parsed.searchParams.get('code') || code
      state = parsed.searchParams.get('state') || state
      iss = parsed.searchParams.get('iss') || iss
    } catch {
      return c.json({ error: 'invalid callback URL' }, 400)
    }
  }
  if (!code || !state) return c.json({ error: 'callback URL must contain code and state' }, 400)
  try {
    const result = await completeElevenLabsCallback(c.env, code, state, iss, c.req.url)
    return c.json({
      success: true,
      credential_id: result.credentialId,
      config_id: result.configId,
      label: result.label,
    })
  } catch (error) {
    return c.json({ error: String(error) }, 502)
  }
})

protectedApp.get('/oauth/elevenlabs/credentials', async (c) => {
  const slug = (c.req.query('slug') || '').trim()
  if (!slug) return c.json({ error: 'slug is required' }, 400)
  const config = await db.getConfigBySlug(c.env.DB, slug)
  if (!config) return c.json({ error: 'configuration not found' }, 404)
  const credentials = await listOAuthCredentials(c.env, config.id)
  return c.json({
    slug,
    config_id: config.id,
    credentials: credentials.map(credentialSummary),
  })
})

protectedApp.delete('/oauth/credentials/:id', async (c) => {
  const id = parsePositiveInt(c.req.param('id'))
  if (id === null) return c.json({ error: 'invalid credential id' }, 400)
  const rawConfigId = c.req.query('config_id')
  const configId = rawConfigId ? parsePositiveInt(rawConfigId) : null
  if (rawConfigId && configId === null) return c.json({ error: 'invalid config_id' }, 400)
  const credential = await getOAuthCredential(c.env, id)
  if (!credential) return c.json({ error: 'credential not found' }, 404)
  if (configId !== null && credential.proxy_config_id !== configId) {
    return c.json({ error: 'credential not found' }, 404)
  }
  await deleteOAuthCredential(c.env, id, credential.proxy_config_id)
  return c.json({ success: true })
})

// --- status ---

protectedApp.get('/status/overview', async (c) => {
  const configs = await db.listConfigs(c.env.DB)
  let keys = 0
  let activeKeys = 0
  let coolingKeys = 0
  let totalRequests = 0
  let activeConfigs = 0
  let earliestStart = 0
  const perConfig = []

  for (const cfg of configs) {
    let cfgKeys = 0
    let cfgActive = 0
    for (const key of cfg.api_keys ?? []) {
      cfgKeys += 1
      keys += 1
      if (key.is_active) {
        cfgActive += 1
        activeKeys += 1
      }
    }
    // Read the DO even if the config has no active keys now: its persisted
    // counters are historical usage and must not disappear from the totals.
    const snap = await rotator(c.env, cfg.slug).snapshot()
    let cfgCooling = 0
    if (cfgActive > 0) {
      cfgCooling = snap.cooling
      coolingKeys += snap.cooling
    }
    totalRequests += snap.total
    const startedAt = resolvedStartedAt(cfg, snap)
    if (startedAt > 0 && (earliestStart === 0 || startedAt < earliestStart)) {
      earliestStart = startedAt
    }
    if (cfg.is_active) activeConfigs += 1
    perConfig.push({
      id: cfg.id,
      name: cfg.name,
      slug: cfg.slug,
      type: cfg.config_type,
      active: cfg.is_active,
      keys: cfgKeys,
      active_keys: cfgActive,
      cooling_keys: cfgCooling,
    })
  }

  const since = earliestStart > 0 ? earliestStart : Date.now()
  return c.json({
    status: 'ok',
    time: new Date().toISOString(),
    started_at: new Date(since).toISOString(),
    uptime_seconds: Math.floor((Date.now() - since) / 1000),
    version: 'worker',
    go_version: 'workers',
    cache_type: 'durable-object',
    db_type: 'd1',
    egress_enabled: false,
    configs: configs.length,
    active_configs: activeConfigs,
    keys,
    active_keys: activeKeys,
    cooling_keys: coolingKeys,
    total_requests: totalRequests,
    per_config: perConfig,
  })
})

protectedApp.post('/status/cooldowns/clear', async (c) => {
  const body = (await c.req.json().catch(() => null)) as { config_id?: unknown } | null
  let configId: number | null = null
  if (body?.config_id !== undefined && body?.config_id !== null && body?.config_id !== '') {
    const parsed = parsePositiveInt(body.config_id)
    if (parsed === null) return c.json({ error: 'Invalid config_id' }, 400)
    configId = parsed
    if (!(await db.getConfigById(c.env.DB, configId))) {
      return c.json({ error: 'Config not found' }, 404)
    }
  }
  let cleared = 0
  if (configId === null) {
    const configs = await db.listConfigs(c.env.DB)
    for (const cfg of configs) {
      cleared += await rotator(c.env, cfg.slug).clearCooldowns()
    }
  } else {
    const cfg = await db.getConfigById(c.env.DB, configId)
    if (cfg) cleared = await rotator(c.env, cfg.slug).clearCooldowns()
  }
  return c.json({
    success: true,
    scope: configId === null ? 'all' : 'config',
    config_id: configId,
    cleared,
  })
})

protectedApp.get('/status/traffic', async (c) => {
  const configs = await db.listConfigs(c.env.DB)
  const statusCounts: Record<string, number> = {}
  const rpm = new Array(60).fill(0)
  let total = 0
  let latencyTotal = 0
  let latencySamples = 0
  let earliestStart = 0
  const perSlug = []

  for (const cfg of configs) {
    const snap = await rotator(c.env, cfg.slug).snapshot()
    total += snap.total
    latencyTotal += snap.latencyMsTotal
    latencySamples += snap.latencySamples
    const startedAt = resolvedStartedAt(cfg, snap)
    if (startedAt > 0 && (earliestStart === 0 || startedAt < earliestStart)) {
      earliestStart = startedAt
    }
    let clientErrors = 0
    let serverErrors = 0
    let rateLimited = 0
    for (const [code, count] of Object.entries(snap.statuses)) {
      statusCounts[code] = (statusCounts[code] ?? 0) + count
      const n = Number(code)
      if (n === 429) rateLimited += count
      else if (n >= 500) serverErrors += count
      else if (n >= 400) clientErrors += count
    }
    for (let i = 0; i < rpm.length; i++) rpm[i] += snap.rpm[i] ?? 0
    perSlug.push({
      slug: cfg.slug,
      requests: snap.total,
      rate_limited: rateLimited,
      client_errors: clientErrors,
      server_errors: serverErrors,
      avg_latency_ms: snap.latencySamples > 0 ? Math.round(snap.latencyMsTotal / snap.latencySamples) : 0,
    })
  }

  const classes: Record<string, number> = { '1xx': 0, '2xx': 0, '3xx': 0, '4xx': 0, '5xx': 0, other: 0 }
  for (const [code, count] of Object.entries(statusCounts)) {
    const n = Number(code)
    const bucket = n >= 100 && n < 600 ? `${Math.floor(n / 100)}xx` : 'other'
    classes[bucket] = (classes[bucket] ?? 0) + count
  }

  perSlug.sort((a, b) => (b.requests - a.requests) || a.slug.localeCompare(b.slug))
  const since = earliestStart > 0 ? earliestStart : Date.now()

  return c.json({
    since: new Date(since).toISOString(),
    total_requests: total,
    avg_latency_ms: latencySamples > 0 ? Math.round(latencyTotal / latencySamples) : 0,
    status_classes: classes,
    status_counts: statusCounts,
    requests_per_minute: rpm,
    per_slug: perSlug,
  })
})

const MAX_STATUS_STREAMS = 4
const STATUS_STREAM_MAX_DURATION_MS = 10 * 60 * 1000
let activeStatusStreams = 0

async function collectEvents(
  env: Env,
  limit: number,
): Promise<Array<{ cfgId: number; event: StoredEvent }>> {
  const configs = await db.listConfigs(env.DB)
  const all: Array<{ cfgId: number; event: StoredEvent }> = []
  for (const cfg of configs) {
    const events = await rotator(env, cfg.slug).eventsSince(0, limit)
    for (const event of events) all.push({ cfgId: cfg.id, event })
  }
  all.sort((a, b) => a.event.time - b.event.time)
  return all.slice(-limit)
}

async function collectLogs(
  env: Env,
  limit: number,
): Promise<Array<{ cfgId: number; log: StoredLog }>> {
  const configs = await db.listConfigs(env.DB)
  const all: Array<{ cfgId: number; log: StoredLog }> = []
  for (const cfg of configs) {
    const logs = await rotator(env, cfg.slug).logsSince(0, limit)
    for (const log of logs) all.push({ cfgId: cfg.id, log })
  }
  all.sort((a, b) => a.log.time - b.log.time)
  return all.slice(-limit)
}

function requestLimit(c: Context<{ Bindings: Env }>): number {
  const raw = Number(c.req.query('limit') ?? 200)
  if (!Number.isFinite(raw) || raw <= 0) return 200
  return Math.min(500, raw)
}

protectedApp.get('/status/events', async (c) => {
  const items = await collectEvents(c.env, requestLimit(c))
  return c.json({ events: items.map(({ cfgId, event }) => clientEvent(cfgId, event)) })
})

protectedApp.get('/status/logs', async (c) => {
  const items = await collectLogs(c.env, requestLimit(c))
  return c.json({ logs: items.map(({ cfgId, log }) => clientLog(cfgId, log)) })
})

// SSE: poll each config's Durable Object and forward new events/logs.
protectedApp.get('/status/stream', async (c) => {
  if (activeStatusStreams >= MAX_STATUS_STREAMS) {
    return c.json({ error: 'Too many concurrent status streams' }, 429, { 'Retry-After': '30' })
  }
  activeStatusStreams += 1
  const env = c.env
  const configs = await db.listConfigs(env.DB)
  const encoder = new TextEncoder()
  let release = () => {
    activeStatusStreams = Math.max(0, activeStatusStreams - 1)
  }
  let cleanup = () => release()

  const body = new ReadableStream({
    start(controller) {
      let closed = false
      let stopped = false
      let tickTimer: ReturnType<typeof setInterval> | undefined
      let heartbeatTimer: ReturnType<typeof setInterval> | undefined
      let lifetimeTimer: ReturnType<typeof setTimeout> | undefined
      const cursors = new Map<number, { event: number; log: number }>()

      const sendRaw = (chunk: string) => {
        if (closed) return
        try {
          controller.enqueue(encoder.encode(chunk))
        } catch {
          stop()
        }
      }
      const sendFrame = (name: string, id: number | undefined, data: unknown) => {
        let frame = ''
        if (id) frame += `id: ${id}\n`
        frame += `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`
        sendRaw(frame)
      }
      const stop = () => {
        if (stopped) return
        stopped = true
        closed = true
        if (tickTimer) clearInterval(tickTimer)
        if (heartbeatTimer) clearInterval(heartbeatTimer)
        if (lifetimeTimer) clearTimeout(lifetimeTimer)
        try {
          controller.close()
        } catch {
          /* already closed */
        }
        release()
      }
      cleanup = stop
      lifetimeTimer = setTimeout(stop, STATUS_STREAM_MAX_DURATION_MS)

      const tick = async () => {
        if (closed) return
        for (const cfg of configs) {
          if (closed) return
          const cursor = cursors.get(cfg.id) ?? { event: 0, log: 0 }
          try {
            const batch = await rotator(env, cfg.slug).pollSince(cursor.event, cursor.log, 50)
            for (const event of batch.events) {
              if (event.id <= cursor.event) continue
              cursor.event = Math.max(cursor.event, event.id)
              sendFrame('event', cfg.id * 1_000_000 + event.id, clientEvent(cfg.id, event))
            }
            for (const log of batch.logs) {
              if (log.id <= cursor.log) continue
              cursor.log = Math.max(cursor.log, log.id)
              sendFrame('log', cfg.id * 1_000_000 + log.id, clientLog(cfg.id, log))
            }
            cursors.set(cfg.id, cursor)
          } catch {
            /* ignore a transient DO error */
          }
        }
      }

      void (async () => {
        try {
          const replayEvents: Array<{ cfgId: number; event: StoredEvent }> = []
          const replayLogs: Array<{ cfgId: number; log: StoredLog }> = []
          for (const cfg of configs) {
            const batch = await rotator(env, cfg.slug).pollSince(0, 0, 100)
            let maxEvent = 0
            let maxLog = 0
            for (const event of batch.events) {
              maxEvent = Math.max(maxEvent, event.id)
              replayEvents.push({ cfgId: cfg.id, event })
            }
            for (const log of batch.logs) {
              maxLog = Math.max(maxLog, log.id)
              replayLogs.push({ cfgId: cfg.id, log })
            }
            cursors.set(cfg.id, { event: maxEvent, log: maxLog })
          }
          replayEvents.sort((a, b) => a.event.time - b.event.time)
          replayLogs.sort((a, b) => a.log.time - b.log.time)
          for (const item of replayEvents.slice(-100)) {
            sendFrame('event', item.cfgId * 1_000_000 + item.event.id, clientEvent(item.cfgId, item.event))
          }
          for (const item of replayLogs.slice(-100)) {
            sendFrame('log', item.cfgId * 1_000_000 + item.log.id, clientLog(item.cfgId, item.log))
          }
          if (closed) return
          tickTimer = setInterval(() => {
            void tick()
          }, 1500)
          heartbeatTimer = setInterval(() => sendRaw(': heartbeat\n\n'), 15000)
        } catch {
          stop()
        }
      })()

      c.req.raw.signal.addEventListener('abort', stop)
    },
    cancel() {
      cleanup()
    },
  })

  return new Response(body, {
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    },
  })
})

adminRoutes.route('/', protectedApp)