import type { Env, ProxyConfig } from './types'
import { cooldownSettings, defaultUserAgent, rotator } from './env'
import { apiFormatOf, injectKey } from './keys'
import { classifyRateLimit, type RateClassification } from './ratelimit'
import { maskKey } from './mask'
import { upstreamFetch } from './relay'

const MAX_ATTEMPTS = 45 // Workers Free: 50 subrequests per invocation
const MAX_ERROR_BODY = 1 << 20

// Retryable statuses are key/account scoped: rotating to another key can help.
// (429 rate limit / quota, 401 invalid key, 403 disabled key, 402 out of credits.)
function isRetryable(status: number): boolean {
  return status === 429 || status === 401 || status === 403 || status === 402
}

function clampWait(classification: RateClassification, settings: ReturnType<typeof cooldownSettings>): number {
  const fallback =
    classification.class === 'free_tier'
      ? settings.freeTier * 1000
      : classification.class === 'credits_exhausted'
        ? settings.creditsExhausted * 1000
        : settings.transient * 1000
  const base = classification.waitMs > 0 ? classification.waitMs : fallback
  const max =
    classification.class === 'free_tier'
      ? settings.freeTierMax * 1000
      : classification.class === 'credits_exhausted'
        ? settings.creditsExhaustedMax * 1000
        : settings.transientMax * 1000
  return Math.min(base, max)
}

export interface ExecutionContextLike {
  waitUntil(promise: Promise<unknown>): void
}

export interface ForwardOptions {
  env: Env
  config: ProxyConfig
  method: string
  target: URL
  headers: Headers
  body: ArrayBuffer | Uint8Array | null
  executionCtx: ExecutionContextLike
  transformResponse?: (res: Response) => Promise<Response>
}

export async function forwardWithRotation(opts: ForwardOptions): Promise<Response> {
  const { env, config, method, target, headers, body, executionCtx, transformResponse } = opts
  const started = Date.now()
  const rpc = rotator(env, config.slug)
  const activeKeys = (config.api_keys ?? []).filter((k) => k.is_active)
  if (activeKeys.length === 0) {
    executionCtx.waitUntil(rpc.recordRequest(config.slug, 502, Date.now() - started))
    return Response.json({ detail: 'No active API keys for this service' }, { status: 502 })
  }

  const format = apiFormatOf(config)
  const ids = activeKeys.map((k) => k.id)
  const tried: number[] = []
  const settings = cooldownSettings(env)

  let last: { status: number; headers: Headers; body: ArrayBuffer } | null = null

  for (let attempt = 0; attempt < Math.min(MAX_ATTEMPTS, ids.length); attempt++) {
    const pick = await rpc.next(ids, tried)
    if (!pick) break
    tried.push(pick.id)

    const key = activeKeys.find((k) => k.id === pick.id)
    if (!key) continue

    const attemptHeaders = new Headers(headers)
    const params = new URLSearchParams(target.search)
    if (!injectKey(attemptHeaders, params, config, format, key.key_value)) break
    if (!attemptHeaders.has('User-Agent')) attemptHeaders.set('User-Agent', defaultUserAgent(env))

    const url = new URL(target.toString())
    url.search = params.toString()

    let res: Response
    try {
      res = await upstreamFetch(env, url.toString(), {
        method,
        headers: attemptHeaders,
        body: body && body.byteLength > 0 ? body : undefined,
        redirect: 'manual',
      }, key.key_value)
    } catch {
      // Network failure: try the next key.
      continue
    }

    if (!isRetryable(res.status)) {
      executionCtx.waitUntil(rpc.recordRequest(config.slug, res.status, Date.now() - started))
      if (transformResponse && res.status >= 200 && res.status < 300) {
        return transformResponse(res)
      }
      return new Response(res.body, { status: res.status, headers: res.headers })
    }

    const text = (await res.text().catch(() => '')).slice(0, MAX_ERROR_BODY)
    const classification = classifyRateLimit(res.headers, text, res.status)
    const waitMs = clampWait(classification, settings)
    await rpc.markCooldown(pick.id, classification.class, waitMs)
    executionCtx.waitUntil(rpc.recordCooldown(config.slug, maskKey(key.key_value), classification.class, waitMs))

    last = {
      status: res.status,
      headers: new Headers(res.headers),
      body: new TextEncoder().encode(text).buffer as ArrayBuffer,
    }
  }

  if (last) {
    executionCtx.waitUntil(rpc.recordRequest(config.slug, last.status, Date.now() - started))
    const outHeaders = new Headers(last.headers)
    outHeaders.delete('content-length')
    if (!outHeaders.has('Retry-After')) outHeaders.set('Retry-After', '60')
    return new Response(last.body, { status: last.status, headers: outHeaders })
  }

  executionCtx.waitUntil(rpc.recordRequest(config.slug, 429, Date.now() - started))
  return Response.json({ detail: 'All API keys are rate limited, please try again later' }, { status: 429 })
}