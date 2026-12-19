import type { Context } from 'hono'
import type { Env, ProxyConfig } from './types'
import { rotator } from './env'
import {
  getOAuthAccessToken,
  listOAuthCredentials,
  markOAuthCredentialError,
  refreshOAuthAccessToken,
  rememberOAuthSession,
  sessionCredentialId,
} from './oauth'

// Raw MCP proxy for a config whose upstream is an official OAuth-protected MCP
// server. It forwards the client's JSON-RPC body/tools/resources untouched and
// swaps in one pooled upstream OAuth credential, so the official tool catalogue
// is always the source of truth (no hand-written tool schemas).
export function isOAuthMcpConfig(config: ProxyConfig): boolean {
  return (config.api_format || '').trim().toLowerCase() === 'elevenlabs_mcp' ||
    (config.api_format || '').trim().toLowerCase() === 'mcp_oauth'
}

function copyRequestHeaders(request: Request): Headers {
  const headers = new Headers()
  request.headers.forEach((value, name) => {
    const lower = name.toLowerCase()
    if (
      lower === 'authorization' ||
      lower === 'x-proxy-key' ||
      lower === 'host' ||
      lower === 'content-length' ||
      lower.startsWith('cf-')
    ) {
      return
    }
    headers.set(name, value)
  })
  return headers
}

function upstreamResponse(res: Response): Response {
  const headers = new Headers(res.headers)
  // fetch() transparently decompresses; the original length/encoding headers no
  // longer describe the body we return.
  headers.delete('content-length')
  headers.delete('content-encoding')
  return new Response(res.body, { status: res.status, headers })
}

export async function forwardOAuthMcp(
  c: Context<{ Bindings: Env }>,
  config: ProxyConfig,
): Promise<Response> {
  const request = c.req.raw
  const method = request.method.toUpperCase()
  const body = method === 'GET' || method === 'HEAD' ? null : await request.arrayBuffer()

  // ElevenLabs paginates tools/list (agents tools first, creative/TTS/voice
  // tools on later pages). Some MCP clients only read the first page, which
  // makes the server look agents-only. Aggregate the official pages into one
  // response for the initial list; never synthesize tools ourselves.
  if (body && (method === 'POST' || method === 'PUT')) {
    try {
      const parsed = JSON.parse(new TextDecoder().decode(body)) as {
        jsonrpc?: string
        id?: unknown
        method?: string
        params?: Record<string, unknown>
      }
      if (parsed.method === 'tools/list' && !(parsed.params && typeof parsed.params.cursor === 'string' && parsed.params.cursor)) {
        return aggregateToolsList(c, config, parsed)
      }
      if (
        parsed.method === 'tools/call' &&
        config.hide_agent_tools &&
        typeof parsed.params?.name === 'string' &&
        parsed.params.name.toLowerCase().startsWith('agents_')
      ) {
        return Response.json({
          jsonrpc: parsed.jsonrpc || '2.0',
          id: parsed.id ?? null,
          error: { code: -32601, message: 'ElevenLabs agent tools are disabled by this MCP proxy configuration' },
        })
      }
    } catch {
      // Not JSON: let the raw proxy forward it unchanged.
    }
  }
  return forwardOAuthMcpBody(c, config, method, body)
}

async function aggregateToolsList(
  c: Context<{ Bindings: Env }>,
  config: ProxyConfig,
  first: { jsonrpc?: string; id?: unknown; params?: Record<string, unknown> },
): Promise<Response> {
  const allTools: unknown[] = []
  let cursor: string | undefined
  for (let page = 0; page < 12; page++) {
    const params: Record<string, unknown> = { ...(first.params || {}) }
    if (cursor) params.cursor = cursor
    else delete params.cursor
    const payload = { jsonrpc: first.jsonrpc || '2.0', id: first.id, method: 'tools/list', params }
    const encoded = new TextEncoder().encode(JSON.stringify(payload))
    const res = await forwardOAuthMcpBody(c, config, 'POST', encoded.buffer as ArrayBuffer)
    if (res.status < 200 || res.status >= 300) return res
    const text = await res.text()
    let parsed: { result?: { tools?: unknown[]; nextCursor?: string }; error?: unknown }
    try {
      parsed = JSON.parse(text)
    } catch {
      return new Response(text, { status: res.status, headers: res.headers })
    }
    if (parsed.error) return Response.json(parsed)
    const tools = Array.isArray(parsed.result?.tools) ? parsed.result!.tools : []
    const visible = config.hide_agent_tools
      ? tools.filter((tool) => !String((tool as { name?: unknown } | null)?.name || '').toLowerCase().startsWith('agents_'))
      : tools
    allTools.push(...visible)
    cursor = typeof parsed.result?.nextCursor === 'string' ? parsed.result.nextCursor : undefined
    if (!cursor) break
  }
  return Response.json({
    jsonrpc: first.jsonrpc || '2.0',
    id: first.id,
    result: { tools: allTools },
  })
}

async function forwardOAuthMcpBody(
  c: Context<{ Bindings: Env }>,
  config: ProxyConfig,
  method: string,
  body: ArrayBuffer | null,
): Promise<Response> {
  const request = c.req.raw
  const target = new URL((config.target_url || 'https://api.elevenlabs.io/v1/mcp').trim())
  const started = Date.now()
  const rpc = rotator(c.env, config.slug)
  const credentials = (await listOAuthCredentials(c.env, config.id)).filter((x) => x.status === 'active')
  if (credentials.length === 0) {
    return Response.json({ error: 'No OAuth credentials configured for this MCP service' }, { status: 503 })
  }

  const now = Math.floor(Date.now() / 1000)
  const healthy = credentials.filter((x) => !x.cooldown_until || x.cooldown_until <= now)
  if (healthy.length === 0) {
    return Response.json({ error: 'All OAuth accounts are cooling down; retry later' }, { status: 429 })
  }

  const sessionId = request.headers.get('mcp-session-id') || ''
  const pinned = sessionId ? await sessionCredentialId(c.env, sessionId) : null
  if (pinned && !healthy.some((x) => x.id === pinned)) {
    // The pinned account is no longer usable; let the pool choose and send a new session.
  }

  const ids = healthy.map((x) => x.id)
  const tried = new Set<number>()
  let last: Response | null = null

  for (let attempt = 0; attempt < Math.min(10, ids.length); attempt++) {
    let credential = pinned && !tried.has(pinned) ? healthy.find((x) => x.id === pinned) : undefined
    if (!credential) {
      const pick = await rpc.next(ids.filter((id) => !tried.has(id)), [])
      if (!pick) break
      credential = healthy.find((x) => x.id === pick.id)
    }
    if (!credential || tried.has(credential.id)) break
    tried.add(credential.id)

    let token = await getOAuthAccessToken(c.env, credential, c.req.url)
    if (!token) {
      await markOAuthCredentialError(c.env, credential.id, 'needs_reauth', 'no usable access token')
      continue
    }

    for (let authAttempt = 0; authAttempt < 2; authAttempt++) {
      const headers = copyRequestHeaders(request)
      headers.set('Authorization', `Bearer ${token}`)
      let res: Response
      try {
        res = await fetch(target.toString(), {
          method,
          headers,
          body: body && body.byteLength > 0 ? body : undefined,
          redirect: 'manual',
        })
      } catch (error) {
        await markOAuthCredentialError(c.env, credential.id, 'active', String(error), 60)
        break
      }

      if (res.status === 401 && authAttempt === 0) {
        // The access token may have just expired. Refresh once and retry the
        // same raw request before rotating to another account.
        token = await refreshOAuthAccessToken(c.env, credential, c.req.url)
        if (token) continue
        await markOAuthCredentialError(c.env, credential.id, 'needs_reauth', 'OAuth token rejected')
        break
      }

      if (res.status === 401) {
        await markOAuthCredentialError(c.env, credential.id, 'needs_reauth', 'OAuth token rejected')
        last = upstreamResponse(res)
        break
      }

      if (res.status === 403 || res.status === 429) {
        await markOAuthCredentialError(c.env, credential.id, 'active', `upstream ${res.status}`, 60)
        last = upstreamResponse(res)
        break
      }

      c.executionCtx.waitUntil(rpc.recordRequest(config.slug, res.status, Date.now() - started))
      const upstreamSession = res.headers.get('mcp-session-id')
      if (upstreamSession) {
        c.executionCtx.waitUntil(rememberOAuthSession(c.env, upstreamSession, credential.id, config.id))
      }
      return upstreamResponse(res)
    }
  }

  if (last) return last
  return Response.json({ error: 'All OAuth accounts failed' }, { status: 503 })
}