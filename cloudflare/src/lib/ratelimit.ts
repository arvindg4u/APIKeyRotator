// Port of services.ClassifyRateLimit + parseFreeTierReset (backend/internal/services/rate_limit.go).

export type RateClass = 'free_tier' | 'transient' | 'credits_exhausted'

export interface RateClassification {
  class: RateClass
  waitMs: number
}

const RESET_RE = /(?:comes back on|starts on)\s+(\d{1,2})\s+([A-Za-z]{3,9})\s+(\d{4})\s+at\s+(\d{1,2}):(\d{2})\s*UTC/i

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6,
  jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
}

interface ErrorDetails {
  code: string
  type: string
  message: string
}

function errorDetails(text: string): ErrorDetails {
  try {
    const parsed = JSON.parse(text)
    const err = parsed?.error ?? {}
    return {
      code: String(err.code ?? ''),
      type: String(err.type ?? parsed?.type ?? ''),
      message: String(err.message ?? ''),
    }
  } catch {
    if (/free_tier_limit_reached/i.test(text)) {
      return { code: 'free_tier_limit_reached', type: '', message: text }
    }
    return { code: '', type: '', message: '' }
  }
}

export function classifyRateLimit(headers: Headers, bodyText: string, status?: number): RateClassification {
  const { code, type, message } = errorDetails(bodyText)
  // Account out of credits / payment required (e.g. ElevenLabs 402
  // insufficient_credits). Rotate to another account and cool this key for a
  // long, self-healing interval.
  if (status === 402 || code === 'insufficient_credits' || type === 'payment_required') {
    return { class: 'credits_exhausted', waitMs: 0 }
  }
  if (code === 'free_tier_limit_reached' || type === 'free_tier_limit_reached') {
    return { class: 'free_tier', waitMs: parseFreeTierReset(message) }
  }
  return { class: 'transient', waitMs: parseRetryAfter(headers, bodyText) }
}

export function parseFreeTierReset(message: string): number {
  const m = RESET_RE.exec(message)
  if (!m) return 0
  const month = MONTHS[m[2].slice(0, 3).toLowerCase()]
  if (!month) return 0
  const reset = Date.UTC(Number(m[3]), month - 1, Number(m[1]), Number(m[4]), Number(m[5]), 0)
  const wait = reset - Date.now()
  return wait > 0 ? wait + 60_000 : 0
}

export function parseRetryAfter(headers: Headers, bodyText: string): number {
  const raw = headers.get('retry-after')
  if (raw) {
    const secs = Number.parseInt(raw, 10)
    if (!Number.isNaN(secs) && secs > 0) return secs * 1000
    const when = Date.parse(raw)
    if (!Number.isNaN(when)) {
      const wait = when - Date.now()
      if (wait > 0) return wait
    }
  }
  // Gemini style: {"error":{"details":[{"retryDelay":"28s"}]}}
  try {
    const parsed = JSON.parse(bodyText)
    const delay =
      parsed?.error?.details?.find?.((d: { retryDelay?: string }) => d?.retryDelay)?.retryDelay ??
      parsed?.error?.retryDelay ??
      parsed?.retryDelay
    if (typeof delay === 'string') {
      const m = /^([\d.]+)s$/.exec(delay.trim())
      if (m) return Math.round(Number.parseFloat(m[1]) * 1000)
    }
  } catch {
    /* not JSON */
  }
  return 0
}

// --- Search providers (Tavily) ---

export type SearchClass = 'ok' | 'transient' | 'credits_exhausted' | 'bad_key' | 'client'

export interface SearchClassification {
  class: SearchClass
  waitMs: number
  retry: boolean
}

// Tavily status codes (docs.tavily.com/documentation/rate-limits):
//   429 rate limit / 434 flex capacity -> transient (Retry-After)
//   432 plan usage limit / 433 pay-as-you-go limit -> credits exhausted
//   401 / 403 -> bad key
//   400 / 422 -> client request error (pass through)
export function classifySearchError(status: number, headers: Headers, bodyText: string): SearchClassification {
  switch (status) {
    case 429:
    case 434:
      return { class: 'transient', waitMs: parseRetryAfter(headers, bodyText), retry: true }
    case 432:
    case 433:
      return { class: 'credits_exhausted', waitMs: 0, retry: true }
    case 401:
    case 403:
      return { class: 'bad_key', waitMs: 0, retry: true }
    case 400:
    case 422:
      return { class: 'client', waitMs: 0, retry: false }
    default:
      return { class: 'ok', waitMs: 0, retry: false }
  }
}
