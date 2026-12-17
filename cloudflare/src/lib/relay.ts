import type { Env } from './types'

// Upstream fetches normally leave Cloudflare from shared Cloudflare IPs. When
// RELAY_URLS is configured, the Worker can also send the request to an
// authenticated relay on one of our VMs (behind a Cloudflare Tunnel), so the
// upstream sees that VM's IP. The Worker cannot set a proxy on fetch(), hence
// the relay.
//
// The egress pool is: every relay in RELAY_URLS, plus a synthetic "direct"
// entry (Cloudflare's own shared IPs) unless RELAY_INCLUDE_DIRECT=false. That
// makes the total three egress paths today (Coding, ARVIND, Cloudflare), and
// selection is sticky per upstream key so a key keeps one IP between attempts.
//
// RELAY_URLS: comma-separated relay base URLs.
// RELAY_SECRET: shared secret (Worker secret; same value as the VM relays).
// RELAY_INCLUDE_DIRECT: "false" removes the direct Cloudflare path.
// RELAY_FALLBACK_DIRECT: "false" fails instead of a final direct attempt when
// every egress throws (default: fall back).

const HOP_BY_HOP = new Set([
  'host',
  'content-length',
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'accept-encoding',
  'cf-connecting-ip',
  'cf-ray',
  'cf-worker',
  'cf-ipcountry',
  'cf-visitor',
  'cdn-loop',
  'forwarded',
  'x-forwarded-for',
  'x-forwarded-host',
  'x-forwarded-proto',
  'x-real-ip',
  'true-client-ip',
])

type Egress = { kind: 'relay'; base: string } | { kind: 'direct' }

export function relayUrls(env: Env): string[] {
  return (env.RELAY_URLS || '')
    .split(',')
    .map((s) => s.trim().replace(/\/+$/, ''))
    .filter(Boolean)
}

// buildEgressPool returns the ordered candidate set: relays (only if a secret
// is configured) plus direct Cloudflare unless disabled.
function buildEgressPool(env: Env): Egress[] {
  const pool: Egress[] = []
  if (env.RELAY_SECRET) {
    for (const base of relayUrls(env)) pool.push({ kind: 'relay', base })
  }
  if ((env.RELAY_INCLUDE_DIRECT ?? 'true') !== 'false') {
    pool.push({ kind: 'direct' })
  }
  return pool
}

// ordered rotates the pool so a given affinity (the upstream key) always starts
// at the same egress, distributing keys across all three paths.
function ordered<T>(items: T[], affinity?: string): T[] {
  if (items.length < 2) return items
  let start = 0
  if (affinity) {
    let h = 2166136261
    for (let i = 0; i < affinity.length; i++) {
      h ^= affinity.charCodeAt(i)
      h = Math.imul(h, 16777619)
    }
    start = (h >>> 0) % items.length
  }
  return items.slice(start).concat(items.slice(0, start))
}

// upstreamFetch forwards a request through the egress pool (VM relays and/or
// direct Cloudflare). It fails over to the next egress if a relay throws or
// reports its own upstream error via X-Relay-Error. `affinity` keeps the choice
// sticky per upstream key.
export async function upstreamFetch(
  env: Env,
  url: string,
  init: RequestInit = {},
  affinity?: string,
): Promise<Response> {
  const pool = buildEgressPool(env)
  if (pool.length === 0) {
    return fetch(url, init)
  }

  const baseHeaders = new Headers(init.headers)
  for (const name of HOP_BY_HOP) baseHeaders.delete(name)
  const relayHeaders = new Headers(baseHeaders)
  relayHeaders.set('X-Relay-Auth', env.RELAY_SECRET || '')
  relayHeaders.set('X-Relay-Target', encodeURIComponent(url))

  let lastError: unknown = null
  for (const egress of ordered(pool, affinity)) {
    if (egress.kind === 'direct') {
      try {
        // Use the filtered headers here too: never leak the caller's
        // X-Forwarded-For / CF-Connecting-IP to the upstream.
        return await fetch(url, { ...init, headers: baseHeaders })
      } catch (err) {
        lastError = err
        continue
      }
    }

    try {
      const res = await fetch(`${egress.base}/relay`, {
        method: init.method ?? 'GET',
        headers: relayHeaders,
        body: init.body,
        redirect: 'manual',
      })
      // The relay marks its own failures (auth, bad target, upstream dial) so we
      // can fail over instead of returning a relay 502 to the client.
      if (res.headers.get('X-Relay-Error')) {
        lastError = new Error(`relay ${egress.base} failed`)
        continue
      }
      return res
    } catch (err) {
      lastError = err
    }
  }

  if ((env.RELAY_FALLBACK_DIRECT ?? 'true') !== 'false') {
    return fetch(url, { ...init, headers: baseHeaders })
  }
  throw lastError ?? new Error('all egress paths failed')
}