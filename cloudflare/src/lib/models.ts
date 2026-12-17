// Port of the Go modelProvider registry (backend/internal/handlers/model_providers.go):
// where each dialect's model-list endpoint lives, the static headers/params it
// needs, how it paginates, and how to normalize a page into ModelInfo.

export interface ModelInfo {
  id: string
  name?: string
  context_window: number | null
}

const CONTEXT_KEYS = [
  'context_window',
  'context_length',
  'contextWindow',
  'contextLength',
  'max_context_length',
  'max_context_window',
  'max_input_tokens',
  'inputTokenLimit',
  'input_token_limit',
  'context_size',
]

function toNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return value
  if (typeof value === 'string') {
    const n = Number(value.trim())
    if (Number.isFinite(n) && n > 0) return n
  }
  return null
}

function firstString(entry: Record<string, unknown>, keys: string[]): string {
  for (const key of keys) {
    const value = entry[key]
    if (typeof value === 'string' && value.trim()) return value.trim()
  }
  return ''
}

function contextWindow(entry: Record<string, unknown>): number | null {
  for (const key of CONTEXT_KEYS) {
    const n = toNumber(entry[key])
    if (n !== null) return n
  }
  return null
}

function normalize(format: string): string {
  return (format || '').trim().toLowerCase()
}

// modelsEndpoint derives the models URL from a configured base URL, tolerating a
// base that already carries a version segment or already points at /models.
export function modelsEndpoint(base: string, format: string): string | null {
  const b = (base || '').trim().replace(/\/+$/, '')
  if (!b) return null
  const lower = b.toLowerCase()
  if (lower.endsWith('/models')) return b

  const f = normalize(format)
  let path = 'models'
  if (f === 'anthropic_native') path = 'v1/models'
  else if (f === 'gemini_native') path = 'v1beta/models'

  const slash = path.indexOf('/')
  if (slash >= 0) {
    const version = path.slice(0, slash)
    const rest = path.slice(slash + 1)
    if (lower.endsWith(`/${version.toLowerCase()}`)) return `${b}/${rest}`
  }
  return `${b}/${path}`
}

export function staticModelHeaders(format: string): Record<string, string> {
  return normalize(format) === 'anthropic_native' ? { 'anthropic-version': '2023-06-01' } : {}
}

export function defaultModelParams(format: string): Record<string, string> {
  const f = normalize(format)
  if (f === 'anthropic_native') return { limit: '1000' }
  if (f === 'gemini_native') return { pageSize: '1000' }
  return {}
}

export function modelCursorParam(format: string): string {
  const f = normalize(format)
  if (f === 'anthropic_native') return 'after_id'
  if (f === 'gemini_native') return 'pageToken'
  return ''
}

function extractEntries(payload: unknown): Array<Record<string, unknown>> {
  const asObjects = (value: unknown): Array<Record<string, unknown>> =>
    Array.isArray(value) ? (value.filter((x) => x && typeof x === 'object') as Array<Record<string, unknown>>) : []

  if (Array.isArray(payload)) return asObjects(payload)
  if (payload && typeof payload === 'object') {
    const obj = payload as Record<string, unknown>
    for (const key of ['data', 'models', 'result']) {
      if (Array.isArray(obj[key])) return asObjects(obj[key])
    }
  }
  return []
}

// parseModelPage normalizes one page. Returns null when the payload carries no
// recognizable model list (caller should not rotate keys for that).
export function parseModelPage(payload: unknown, format: string): { models: ModelInfo[]; next: string } | null {
  const entries = extractEntries(payload)
  if (!entries.length) {
    // An explicit empty list is fine; a payload with no list key is not.
    const obj = payload as Record<string, unknown> | null
    const hasListKey = !!obj && ['data', 'models', 'result'].some((k) => Array.isArray(obj[k]))
    if (!hasListKey && !Array.isArray(payload)) return null
  }

  const strip = normalize(format) === 'gemini_native' ? 'models/' : ''
  const models: ModelInfo[] = []
  const seen = new Set<string>()
  for (const entry of entries) {
    let id = firstString(entry, ['id', 'model', 'slug', 'name'])
    if (!id) continue
    if (strip && id.startsWith(strip)) id = id.slice(strip.length)
    if (!id || seen.has(id)) continue
    seen.add(id)
    models.push({
      id,
      name: firstString(entry, ['display_name', 'displayName', 'display']) || id,
      context_window: contextWindow(entry),
    })
  }

  const f = normalize(format)
  let next = ''
  if (f === 'anthropic_native') {
    const meta = payload as { has_more?: boolean; last_id?: string } | null
    if (meta?.has_more && meta.last_id) next = String(meta.last_id)
  } else if (f === 'gemini_native') {
    const meta = payload as { nextPageToken?: string } | null
    if (meta?.nextPageToken) next = String(meta.nextPageToken)
  }
  return { models, next }
}
