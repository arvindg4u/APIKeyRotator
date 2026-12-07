import { Hono, type Context } from 'hono'
import type { Env } from '../lib/types'
import { getConfigBySlug } from '../lib/db'
import { proxyKeys } from '../lib/env'
import { constantTimeEquals } from '../lib/jwt'
import { forwardSearchWithRotation } from '../lib/search-forward'

export const searchRoutes = new Hono<{ Bindings: Env }>()

const DEFAULT_BASE = 'https://api.tavily.com'

// The client authenticates with the global proxy key, sent the way a Tavily
// client would send its api_key (Authorization: Bearer) or via X-Proxy-Key.
function extractProxyKey(c: Context<{ Bindings: Env }>): string {
  const auth = c.req.header('Authorization') || ''
  if (auth) return auth.startsWith('Bearer ') ? auth.slice(7).trim() : auth.trim()
  return (c.req.header('X-Proxy-Key') || '').trim()
}

function validProxyKey(c: Context<{ Bindings: Env }>, candidate: string): boolean {
  if (!candidate) return false
  return proxyKeys(c.env).some((key) => constantTimeEquals(key, candidate))
}

const handler = async (c: Context<{ Bindings: Env }>) => {
  const url = new URL(c.req.url)
  const rest = url.pathname.replace(/^\/search\/?/, '')
  const slash = rest.indexOf('/')
  const slug = slash >= 0 ? rest.slice(0, slash) : rest
  const action = slash >= 0 ? rest.slice(slash + 1) : ''

  if (!slug) return c.json({ error: 'missing slug' }, 400)

  if (!validProxyKey(c, extractProxyKey(c))) {
    return c.json({ detail: "invalid or missing proxy key (send it as 'Authorization: Bearer <key>' or 'X-Proxy-Key')" }, 400)
  }

  const config = await getConfigBySlug(c.env.DB, slug)
  if (!config || !config.is_active || (config.config_type || '').toUpperCase() !== 'SEARCH') {
    return c.json({ detail: `search service configuration with slug '${slug}' not found or inactive` }, 400)
  }

  const base = (config.target_base_url || DEFAULT_BASE).trim().replace(/\/+$/, '')
  const actionPath = action.replace(/^\/+/, '')
  // A config may point at the full endpoint (e.g. https://api.tavily.com/search)
  // instead of the host; do not append the action twice in that case.
  const target =
    actionPath && base.toLowerCase().endsWith(`/${actionPath.toLowerCase()}`)
      ? new URL(base)
      : new URL(actionPath ? `${base}/${actionPath}` : base)
  for (const [k, v] of url.searchParams) target.searchParams.set(k, v)
  // Never forward the proxy key upstream if the client put it in the query.
  for (const [k, v] of [...target.searchParams]) {
    if (proxyKeys(c.env).some((pk) => constantTimeEquals(pk, v))) target.searchParams.delete(k)
  }

  const method = c.req.method.toUpperCase()
  const hasBody = method !== 'GET' && method !== 'HEAD'
  const body = hasBody ? await c.req.raw.arrayBuffer() : null

  const headers = new Headers()
  c.req.raw.headers.forEach((value, name) => {
    const lower = name.toLowerCase()
    if (
      lower === 'authorization' ||
      lower === 'x-proxy-key' ||
      lower === 'host' ||
      lower === 'content-length' ||
      lower === 'accept-encoding' ||
      lower === 'connection' ||
      lower.startsWith('cf-')
    ) {
      return
    }
    headers.set(name, value)
  })

  return forwardSearchWithRotation({
    env: c.env,
    config,
    method,
    target,
    headers,
    body,
    executionCtx: c.executionCtx,
  })
}

searchRoutes.all('/:slug/*', handler)