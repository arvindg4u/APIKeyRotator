import type { Env, ProxyConfig } from './types'
import { cooldownSettings, defaultUserAgent, rotator } from './env'
import { classifySearchError } from './ratelimit'
import { maskKey } from './mask'
import { upstreamFetch } from './relay'

// Same free-plan budget as the LLM path: at most 45 key attempts per request.
const MAX_ATTEMPTS = 45
const MAX_ERROR_BODY = 1 << 20

export interface ExecutionContextLike {
  waitUntil(promise: Promise<unknown>): void
}

export interface SearchForwardOptions {
  env: Env
  config: ProxyConfig
  method: string
  target: URL
  headers: Headers
  body: ArrayBuffer | null
  executionCtx: ExecutionContextLike
}

// Rotates Tavily (or future search-provider) keys with the same
// round-robin + cooldown state as the LLM path. The provider is selected by
// the config's api_format; Tavily expects `Authorization: Bearer <key>`.
export async function forwardSearchWithRotation(opts: SearchForwardOptions): Promise<Response> {
  const { env, config, method, target, headers, body, executionCtx } = opts
  const started = Date.now()
  const rpc = rotator(env, config.slug)
  const activeKeys = (config.api_keys ?? []).filter((k) => k.is_active)
  if (activeKeys.length === 0) {
    executionCtx.waitUntil(rpc.recordRequest(config.slug, 502, Date.now() - started))
    return Response.json({ detail: 'No active API keys for this search service' }, { status: 502 })
  }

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
    attemptHeaders.set('Authorization', `Bearer ${key.key_value}`)
    if (!attemptHeaders.has('User-Agent')) attemptHeaders.set('User-Agent', defaultUserAgent(env))

    let res: Response
    try {
      res = await upstreamFetch(env, target.toString(), {
        method,
        headers: attemptHeaders,
        body: body && body.byteLength > 0 ? body : undefined,
        redirect: 'manual',
      }, key.key_value)
    } catch {
      // Network failure: try the next key.
      continue
    }

    if (res.status >= 200 && res.status < 300) {
      executionCtx.waitUntil(rpc.recordRequest(config.slug, res.status, Date.now() - started))
      return new Response(res.body, { status: res.status, headers: res.headers })
    }

    const text = (await res.text().catch(() => '')).slice(0, MAX_ERROR_BODY)
    const classification = classifySearchError(res.status, res.headers, text)

    const outHeaders = new Headers(res.headers)
    outHeaders.delete('content-encoding')
    outHeaders.delete('content-length')

    if (!classification.retry) {
      // Client errors (400/422) and everything else: return unchanged.
      executionCtx.waitUntil(rpc.recordRequest(config.slug, res.status, Date.now() - started))
      return new Response(text, { status: res.status, headers: outHeaders })
    }

    const waitMs =
      classification.class === 'credits_exhausted'
        ? settings.searchExhausted * 1000
        : classification.waitMs > 0
          ? classification.waitMs
          : settings.transient * 1000

    await rpc.markCooldown(pick.id, classification.class, waitMs)
    executionCtx.waitUntil(rpc.recordCooldown(config.slug, maskKey(key.key_value), classification.class, waitMs))

    last = {
      status: res.status,
      headers: outHeaders,
      body: new TextEncoder().encode(text).buffer as ArrayBuffer,
    }
  }

  if (last) {
    executionCtx.waitUntil(rpc.recordRequest(config.slug, last.status, Date.now() - started))
    const outHeaders = new Headers(last.headers)
    if (!outHeaders.has('Retry-After')) outHeaders.set('Retry-After', '60')
    return new Response(last.body, { status: last.status, headers: outHeaders })
  }

  executionCtx.waitUntil(rpc.recordRequest(config.slug, 429, Date.now() - started))
  return Response.json({ detail: 'All search API keys are exhausted, please try again later' }, { status: 429 })
}