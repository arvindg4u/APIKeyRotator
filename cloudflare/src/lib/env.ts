import type { Env, RotatorRpc } from './types'

export function proxyKeys(env: Env): string[] {
  return (env.GLOBAL_PROXY_KEYS || '')
    .split(',')
    .map((k) => k.trim())
    .filter(Boolean)
}

export function cooldownSettings(env: Env) {
  return {
    transient: Number(env.KEY_COOLDOWN_SECONDS ?? 60) || 60,
    transientMax: Number(env.KEY_MAX_COOLDOWN_SECONDS ?? 1800) || 1800,
    freeTier: Number(env.FREE_TIER_COOLDOWN_SECONDS ?? 43200) || 43200,
    freeTierMax: Number(env.FREE_TIER_MAX_COOLDOWN_SECONDS ?? 604800) || 604800,
    // Search-provider credits (Tavily 432/433). The quota is monthly and the
    // error carries no reset time, so this is a timed, self-healing cooldown.
    searchExhausted: Number(env.SEARCH_EXHAUSTED_COOLDOWN_SECONDS ?? 86400) || 86400,
    // Account credits/payment required (HTTP 402, e.g. ElevenLabs
    // insufficient_credits). Longer than a normal 429, but self-healing.
    creditsExhausted: Number(env.CREDITS_EXHAUSTED_COOLDOWN_SECONDS ?? 86400) || 86400,
    creditsExhaustedMax: Number(env.CREDITS_EXHAUSTED_MAX_COOLDOWN_SECONDS ?? 604800) || 604800,
  }
}

export function defaultUserAgent(env: Env): string {
  return (
    env.UPSTREAM_USER_AGENT ||
    'Mozilla/5.0 (compatible; APIKeyRotator/1.0; +https://github.com/arvindg4u/APIKeyRotator)'
  )
}

export function rotator(env: Env, slug: string): RotatorRpc {
  return env.ROTATOR.get(env.ROTATOR.idFromName(slug)) as unknown as RotatorRpc
}