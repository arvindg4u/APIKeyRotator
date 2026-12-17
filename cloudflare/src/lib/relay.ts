import type { Env } from './types'

// Upstream fetches normally leave Cloudflare from shared Cloudflare IPs. When
// RELAY_URLS is configured, we instead POST the request to an authenticated
// relay running on one of our own VMs (behind a Cloudflare Tunnel). The relay
// rebuilds the request and streams the response back, so the upstream sees the
// VM's IP. The Worker cannot set a proxy on fetch(), hence the relay.
//
// RELAY_URLS: comma-separated relay base URLs.
// RELAY_SECRET: shared secret (set as a Worker secret, never in wrangler vars).
// RELAY_FALLBACK_DIRECT: "false" to fail instead of falling back to a direct
// fetch when every relay errors (default: fall back).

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

export function relayUrls(env: Env): string[] {
  return (env.RELAY_URLS || '')
    .split(',')
    .map((s) => s.trim().replace(/\/+$/, ''))
    .filter(Boolean)
}

// Pick a starting relay, sticky per affinity (the upstream key value) so one
// key keeps egressing from the same IP, mirroring the Go rotator's behaviour.
function orderedRelays(relays: string[], affinity?: string): string[] {
  if (relays.length < 2) return relays
  let start = 0
  if (affinity) {
    let h = 2166136261
    for (let i = 0; i < affinity.length; i++) {
      h ^= affinity.charCodeAt(i)
      h = Math.imul(h, 16777619)
    }
    start = (h >>> 0) % relays.length
  }
  return relays.slice(start).concat(relays.slice(0, start))
}

// upstreamFetch forwards a request through a relay when configured, otherwise
// falls back to a direct fetch. `affinity` (usually the upstream key) keeps the
// relay choice sticky so a key does not hop egress IPs between attempts.
export async function upstreamFetch(
  env: Env,
  url: string,
  init: RequestInit = {},
  affinity?: string,
): Promise<Response> {
  const relays = relayUrls(env)
  const secret = env.RELAY_SECRET
  if (!relays.length || !secret) {
    return fetch(url, init)
  }

  const headers = new Headers(init.headers)
  for (const name of HOP_BY_HOP) headers.delete(name)
  headers.set('X-Relay-Auth', secret)
  headers.set('X-Relay-Target', encodeURIComponent(url))

  let lastError: unknown = null
  for (const base of orderedRelays(relays, affinity)) {
    try {
      return await fetch(`${base}/relay`, {
        method: init.method ?? 'GET',
        headers,
        body: init.body,
        redirect: 'manual',
      })
    } catch (err) {
      lastError = err
    }
  }

  if ((env.RELAY_FALLBACK_DIRECT ?? 'true') !== 'false') {
    return fetch(url, init)
  }
  throw lastError ?? new Error('all relay endpoints failed')
}