import { Hono, type Context } from 'hono'
import type { Env, ProxyConfig } from '../lib/types'
import { getConfigBySlug } from '../lib/db'
import { cooldownSettings, defaultUserAgent, proxyKeys, rotator } from '../lib/env'
import { constantTimeEquals } from '../lib/jwt'
import { classifySearchError } from '../lib/ratelimit'
import { upstreamFetch } from '../lib/relay'
import { forwardWithRotation } from '../lib/forward'
import { forwardOAuthMcp, isOAuthMcpConfig } from '../lib/oauth-mcp'

// Official Tavily MCP tools, served over the MCP Streamable HTTP transport
// (JSON-RPC 2.0 over POST, application/json responses). Each tool call is
// proxied to Tavily's REST API through the config's rotated key pool.
export const mcpRoutes = new Hono<{ Bindings: Env }>()

const PROTOCOL_VERSION = '2025-06-18'
const MAX_ATTEMPTS = 45
const MAX_BODY = 16 << 20

const INSTRUCTIONS =
  'Search the web with Tavily through a rotating key pool. Use tavily_search first; ' +
  'read a promising page with tavily_extract; use tavily_map or tavily_crawl for site ' +
  'structure; tavily_research for deep multi-source research.'

const ELEVENLABS_INSTRUCTIONS =
  'Use ElevenLabs through a rotating user-API-key pool. List models and voices first; ' +
  'call elevenlabs_text_to_speech with a real voice_id and text. TTS returns audio content ' +
  'plus metadata. Custom/cloned voices are account-scoped, so prefer stock voices for pooled use.'

const ELEVENLABS_BASE = 'https://api.elevenlabs.io'

const TAVILY_ENDPOINTS = ['/search', '/extract', '/crawl', '/map', '/research', '/feedback']

function tavilyRoot(config: ProxyConfig): string {
  let base = (config.target_base_url || 'https://api.tavily.com').trim().replace(/\/+$/, '')
  const lower = base.toLowerCase()
  for (const endpoint of TAVILY_ENDPOINTS) {
    if (lower.endsWith(endpoint)) {
      base = base.slice(0, base.length - endpoint.length).replace(/\/+$/, '')
      break
    }
  }
  return base
}

async function callTavily(
  env: Env,
  config: ProxyConfig,
  method: string,
  endpoint: string,
  body: string | null,
): Promise<{ status: number; text: string; key: string }> {
  const url = `${tavilyRoot(config)}/${endpoint.replace(/^\/+/, '')}`
  const activeKeys = (config.api_keys ?? []).filter((k) => k.is_active)
  if (activeKeys.length === 0) return { status: 0, text: 'no active API keys', key: '' }

  const rpc = rotator(env, config.slug)
  const ids = activeKeys.map((k) => k.id)
  const tried: number[] = []
  const settings = cooldownSettings(env)
  let last = { status: 0, text: '', key: '' }

  for (let attempt = 0; attempt < Math.min(MAX_ATTEMPTS, ids.length); attempt++) {
    const pick = await rpc.next(ids, tried)
    if (!pick) break
    tried.push(pick.id)
    const key = activeKeys.find((k) => k.id === pick.id)
    if (!key) continue

    const headers = new Headers({
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'User-Agent': defaultUserAgent(env),
      Authorization: `Bearer ${key.key_value}`,
    })

    let res: Response
    try {
      res = await upstreamFetch(env, url, { method, headers, body: body ?? undefined, redirect: 'manual' }, key.key_value)
    } catch {
      continue
    }

    const text = (await res.text().catch(() => '')).slice(0, MAX_BODY)
    if (res.status >= 200 && res.status < 300) {
      return { status: res.status, text, key: key.key_value }
    }

    const classification = classifySearchError(res.status, res.headers, text)
    if (!classification.retry) {
      return { status: res.status, text, key: key.key_value }
    }
    const waitMs =
      classification.class === 'credits_exhausted'
        ? settings.searchExhausted * 1000
        : classification.waitMs > 0
          ? classification.waitMs
          : settings.transient * 1000
    await rpc.markCooldown(pick.id, classification.class, waitMs)
    last = { status: res.status, text, key: key.key_value }
  }

  return last
}

// One Tavily call with a specific key (no rotation). Research polls must use
// the account that created the task, or the API returns 404.
async function callTavilyWithKey(
  env: Env,
  config: ProxyConfig,
  key: string,
  method: string,
  endpoint: string,
  body: string | null,
): Promise<{ status: number; text: string }> {
  const url = `${tavilyRoot(config)}/${endpoint.replace(/^\/+/, '')}`
  const headers = new Headers({
    'Content-Type': 'application/json',
    Accept: 'application/json',
    'User-Agent': defaultUserAgent(env),
    Authorization: `Bearer ${key}`,
  })
  try {
    const res = await upstreamFetch(env, url, { method, headers, body: body ?? undefined, redirect: 'manual' })
    const text = (await res.text().catch(() => '')).slice(0, MAX_BODY)
    return { status: res.status, text }
  } catch (error) {
    return { status: 0, text: String(error) }
  }
}

function toolText(text: string): Record<string, unknown> {
  return { content: [{ type: 'text', text }] }
}

function toolError(text: string): Record<string, unknown> {
  return { content: [{ type: 'text', text }], isError: true }
}

function isElevenLabsConfig(config: ProxyConfig): boolean {
  return (config.api_format || '').trim().toLowerCase() === 'elevenlabs' ||
    (config.config_type || '').trim().toUpperCase() === 'ELEVENLABS'
}

function elevenLabsRoot(config: ProxyConfig): string {
  return (config.target_url || ELEVENLABS_BASE).trim().replace(/\/+$/, '')
}

function base64FromBytes(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer)
  let binary = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    const part = bytes.subarray(i, i + chunk)
    for (let j = 0; j < part.length; j++) binary += String.fromCharCode(part[j])
  }
  return btoa(binary)
}

async function callElevenLabs(
  env: Env,
  config: ProxyConfig,
  method: string,
  path: string,
  body: string | null,
  executionCtx: { waitUntil(promise: Promise<unknown>): void },
): Promise<{ status: number; contentType: string; buffer: ArrayBuffer }> {
  const target = new URL(`${elevenLabsRoot(config)}${path}`)
  const accept = path.startsWith('/v1/text-to-speech/') ? 'audio/mpeg, application/json' : 'application/json'
  const headers = new Headers({ Accept: accept })
  if (body !== null) headers.set('Content-Type', 'application/json')
  const res = await forwardWithRotation({
    env,
    config,
    method,
    target,
    headers,
    body: body === null ? null : (new TextEncoder().encode(body).buffer as ArrayBuffer),
    executionCtx,
  })
  return {
    status: res.status,
    contentType: res.headers.get('content-type') || '',
    buffer: await res.arrayBuffer(),
  }
}

async function runElevenLabsToolCall(
  env: Env,
  config: ProxyConfig,
  name: string,
  args: Record<string, unknown>,
  executionCtx: { waitUntil(promise: Promise<unknown>): void },
): Promise<Record<string, unknown>> {
  const textOf = (buffer: ArrayBuffer) => new TextDecoder().decode(buffer).slice(0, MAX_BODY)

  if (name === 'elevenlabs_list_models') {
    const res = await callElevenLabs(env, config, 'GET', '/v1/models', null, executionCtx)
    if (res.status < 200 || res.status >= 300) return toolError(`ElevenLabs API error (${res.status}): ${textOf(res.buffer)}`)
    return toolText(textOf(res.buffer))
  }

  if (name === 'elevenlabs_list_voices') {
    const params = new URLSearchParams()
    const search = typeof args.search === 'string' ? args.search.trim() : ''
    if (search) params.set('search', search)
    const pageSize = Number(args.page_size)
    if (Number.isFinite(pageSize) && pageSize > 0) params.set('page_size', String(Math.min(100, Math.floor(pageSize))))
    const query = params.toString()
    const res = await callElevenLabs(env, config, 'GET', `/v1/voices${query ? `?${query}` : ''}`, null, executionCtx)
    if (res.status < 200 || res.status >= 300) return toolError(`ElevenLabs API error (${res.status}): ${textOf(res.buffer)}`)
    return toolText(textOf(res.buffer))
  }

  if (name === 'elevenlabs_get_voice') {
    const voiceId = typeof args.voice_id === 'string' ? args.voice_id.trim() : ''
    if (!voiceId) return toolError('elevenlabs_get_voice requires voice_id')
    const res = await callElevenLabs(env, config, 'GET', `/v1/voices/${encodeURIComponent(voiceId)}`, null, executionCtx)
    if (res.status < 200 || res.status >= 300) return toolError(`ElevenLabs API error (${res.status}): ${textOf(res.buffer)}`)
    return toolText(textOf(res.buffer))
  }

  if (name === 'elevenlabs_get_subscription') {
    const res = await callElevenLabs(env, config, 'GET', '/v1/user/subscription', null, executionCtx)
    if (res.status < 200 || res.status >= 300) return toolError(`ElevenLabs API error (${res.status}): ${textOf(res.buffer)}`)
    return toolText(textOf(res.buffer))
  }

  if (name === 'elevenlabs_text_to_speech') {
    const voiceId = typeof args.voice_id === 'string' ? args.voice_id.trim() : ''
    const text = typeof args.text === 'string' ? args.text : ''
    if (!voiceId) return toolError('elevenlabs_text_to_speech requires voice_id')
    if (!text.trim()) return toolError('elevenlabs_text_to_speech requires text')

    const body: Record<string, unknown> = { text }
    if (typeof args.model_id === 'string' && args.model_id.trim()) body.model_id = args.model_id.trim()
    if (args.voice_settings && typeof args.voice_settings === 'object') body.voice_settings = args.voice_settings

    const params = new URLSearchParams()
    if (typeof args.output_format === 'string' && args.output_format.trim()) {
      params.set('output_format', args.output_format.trim())
    }
    const query = params.toString()
    const res = await callElevenLabs(
      env,
      config,
      'POST',
      `/v1/text-to-speech/${encodeURIComponent(voiceId)}${query ? `?${query}` : ''}`,
      JSON.stringify(body),
      executionCtx,
    )
    if (res.status < 200 || res.status >= 300) return toolError(`ElevenLabs API error (${res.status}): ${textOf(res.buffer)}`)

    const mimeType = (res.contentType.split(';')[0] || 'audio/mpeg').trim()
    return {
      content: [
        {
          type: 'text',
          text: `Generated ${res.buffer.byteLength} bytes of ${mimeType} audio for voice ${voiceId}.`,
        },
        {
          type: 'audio',
          data: base64FromBytes(res.buffer),
          mimeType,
        },
      ],
    }
  }

  return toolError(`unknown ElevenLabs tool: ${name}`)
}

const ENDPOINT_FOR_TOOL: Record<string, string> = {
  tavily_search: 'search',
  tavily_extract: 'extract',
  tavily_crawl: 'crawl',
  tavily_map: 'map',
  tavily_feedback: 'feedback',
}

async function runToolCall(env: Env, slug: string, name: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  const config = await getConfigBySlug(env.DB, slug)
  if (!config || !config.is_active || (config.config_type || '').toUpperCase() !== 'SEARCH') {
    return toolError(`search service configuration with slug '${slug}' not found or inactive`)
  }
  const body = JSON.stringify(args ?? {})

  if (name in ENDPOINT_FOR_TOOL) {
    const { status, text } = await callTavily(env, config, 'POST', ENDPOINT_FOR_TOOL[name], body)
    if (status === 0) return toolError(text)
    if (status < 200 || status >= 300) return toolError(`Tavily API error (${status}): ${text}`)
    return toolText(text)
  }

  if (name === 'tavily_research') {
    const created = await callTavily(env, config, 'POST', 'research', body)
    if (created.status < 200 || created.status >= 300) {
      return toolError(`Tavily API error (${created.status}): ${created.text}`)
    }
    let requestId = ''
    try {
      requestId = JSON.parse(created.text)?.request_id ?? ''
    } catch {
      /* not JSON */
    }
    if (!requestId) return toolText(created.text)

    const deadline = Date.now() + 10 * 60 * 1000
    let interval = 2000
    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, interval))
      const poll = await callTavilyWithKey(env, config, created.key, 'GET', `research/${requestId}`, null)
      if (poll.status < 200 || poll.status >= 300) {
        return toolError(`Tavily API error (${poll.status}): ${poll.text}`)
      }
      let parsed: { status?: string; content?: string } = {}
      try {
        parsed = JSON.parse(poll.text)
      } catch {
        /* not JSON */
      }
      if (parsed.status === 'completed') return toolText(parsed.content ?? '')
      if (parsed.status === 'failed') return toolError('research task failed')
      interval = Math.min(Math.floor(interval * 1.5), 10000)
    }
    return toolError('research timed out')
  }

  return toolError(`unknown tool: ${name}`)
}

function extractProxyKey(c: Context<{ Bindings: Env }>): string {
  const auth = c.req.header('Authorization') || ''
  if (auth) return auth.startsWith('Bearer ') ? auth.slice(7).trim() : auth.trim()
  return (c.req.header('X-Proxy-Key') || '').trim()
}

mcpRoutes.all('/:slug', async (c) => {
  if (c.req.method === 'OPTIONS') return new Response(null, { status: 204 })

  const slug = c.req.param('slug')
  const candidate = extractProxyKey(c)
  if (!candidate || !proxyKeys(c.env).some((key) => constantTimeEquals(key, candidate))) {
    return c.json({ jsonrpc: '2.0', id: null, error: { code: -32001, message: 'invalid or missing proxy key' } }, 401)
  }

  const config = await getConfigBySlug(c.env.DB, slug)
  if (!config || !config.is_active) {
    return c.json(
      { jsonrpc: '2.0', id: null, error: { code: -32602, message: `configuration '${slug}' not found or inactive` } },
      400,
    )
  }

  // Official OAuth-protected MCP server: proxy raw JSON-RPC/SSE so the
  // upstream's complete tool catalogue is always used.
  if (isOAuthMcpConfig(config)) {
    return forwardOAuthMcp(c, config)
  }

  // The old hand-written ElevenLabs tool bridge is retired. Keep the API-key
  // REST proxy (/proxy/elevenlabs) working, but require the official OAuth MCP
  // endpoint for MCP clients.
  if ((config.api_format || '').trim().toLowerCase() === 'elevenlabs') {
    return c.json(
      {
        jsonrpc: '2.0',
        id: null,
        error: {
          code: -32601,
          message: 'The hand-written ElevenLabs MCP endpoint was retired; use /mcp/elevenlabs-oauth',
        },
      },
      410,
    )
  }

  if (c.req.method !== 'POST') {
    c.header('Allow', 'POST, OPTIONS')
    return c.json({ error: 'Method not allowed' }, 405)
  }

  const req = (await c.req.json().catch(() => null)) as
    | { jsonrpc?: string; id?: unknown; method?: string; params?: Record<string, unknown> }
    | null
  if (!req) {
    return c.json({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'parse error' } }, 400)
  }

  // Notifications (no id) are acknowledged with 202 and no body.
  if (req.id === undefined) {
    return new Response(null, { status: 202 })
  }

  const eleven = isElevenLabsConfig(config)

  let result: unknown
  let error: { code: number; message: string } | undefined

  switch (req.method) {
    case 'initialize':
      result = {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: { tools: {} },
        serverInfo: {
          name: eleven ? 'api-key-rotator-elevenlabs' : 'api-key-rotator-tavily',
          version: '1.0.0',
        },
        instructions: eleven ? ELEVENLABS_INSTRUCTIONS : INSTRUCTIONS,
      }
      break
    case 'ping':
      result = {}
      break
    case 'tools/list':
      result = { tools: eleven ? elevenLabsTools() : tavilyTools() }
      break
    case 'tools/call': {
      const params = (req.params ?? {}) as { name?: string; arguments?: Record<string, unknown> }
      if (!params.name) {
        error = { code: -32602, message: 'missing tool name' }
        break
      }
      result = eleven
        ? await runElevenLabsToolCall(c.env, config, params.name, params.arguments ?? {}, c.executionCtx)
        : await runToolCall(c.env, slug, params.name, params.arguments ?? {})
      break
    }
    default:
      error = { code: -32601, message: `method not found: ${req.method}` }
  }

  return c.json(error ? { jsonrpc: '2.0', id: req.id, error } : { jsonrpc: '2.0', id: req.id, result })
})

function elevenLabsTools(): unknown[] {
  return [
    {
      name: 'elevenlabs_list_models',
      description: 'List ElevenLabs models available to the pooled account (text-to-speech, voice conversion, etc.).',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    },
    {
      name: 'elevenlabs_list_voices',
      description: 'List voices available to the pooled account. Use this to get a stock voice_id for text-to-speech.',
      inputSchema: {
        type: 'object',
        properties: {
          search: { type: 'string', description: 'Optional voice name/description search.' },
          page_size: { type: 'integer', minimum: 1, maximum: 100, description: 'Maximum voices to return.' },
        },
        additionalProperties: false,
      },
    },
    {
      name: 'elevenlabs_get_voice',
      description: 'Get details for one voice by voice_id.',
      inputSchema: {
        type: 'object',
        properties: { voice_id: { type: 'string', description: 'ElevenLabs voice_id.' } },
        required: ['voice_id'],
        additionalProperties: false,
      },
    },
    {
      name: 'elevenlabs_get_subscription',
      description: 'Get the pooled account subscription/credit information (useful for checking remaining credits).',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    },
    {
      name: 'elevenlabs_text_to_speech',
      description:
        'Generate speech with ElevenLabs using a stock/pooled voice. Returns MCP audio content (base64) plus metadata. ' +
        'Stock voices are recommended for pools; account-scoped cloned voices may not exist on the next account.',
      inputSchema: {
        type: 'object',
        properties: {
          voice_id: { type: 'string', description: 'Voice ID from elevenlabs_list_voices.' },
          text: { type: 'string', description: 'Text to synthesize.' },
          model_id: { type: 'string', description: 'Optional model ID, e.g. eleven_multilingual_v2 or eleven_v4.' },
          output_format: { type: 'string', description: 'Optional ElevenLabs output format, e.g. mp3_44100_128.' },
          voice_settings: {
            type: 'object',
            description: 'Optional ElevenLabs voice_settings object (stability, similarity_boost, style, use_speaker_boost).',
          },
        },
        required: ['voice_id', 'text'],
        additionalProperties: false,
      },
    },
  ]
}

function tavilyTools(): unknown[] {
  return [
    {
      name: 'tavily_search',
      description:
        'Search the web for current information. Returns snippets and source URLs. Use tavily_extract to read a page in full.',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Search query. Keep it short and specific.' },
          search_depth: { type: 'string', enum: ['basic', 'advanced', 'fast', 'ultra-fast'], default: 'basic' },
          topic: { type: 'string', enum: ['general', 'news', 'finance'], default: 'general' },
          time_range: { type: 'string', enum: ['day', 'week', 'month', 'year'] },
          max_results: { type: 'number', minimum: 0, maximum: 20, default: 5 },
          include_answer: { type: 'boolean', default: false },
          include_raw_content: { type: 'boolean', default: false },
          include_images: { type: 'boolean', default: false },
          include_domains: { type: 'array', items: { type: 'string' } },
          exclude_domains: { type: 'array', items: { type: 'string' } },
          country: { type: 'string' },
        },
        required: ['query'],
        additionalProperties: true,
      },
    },
    {
      name: 'tavily_extract',
      description: 'Extract content from URLs as markdown or text. Use it to read a page in full or confirm a fact.',
      inputSchema: {
        type: 'object',
        properties: {
          urls: { type: 'array', items: { type: 'string' } },
          extract_depth: { type: 'string', enum: ['basic', 'advanced'], default: 'basic' },
          include_images: { type: 'boolean', default: false },
          format: { type: 'string', enum: ['markdown', 'text'], default: 'markdown' },
          query: { type: 'string' },
        },
        required: ['urls'],
        additionalProperties: true,
      },
    },
    {
      name: 'tavily_crawl',
      description: 'Crawl a website starting from a URL, extracting content with configurable depth and breadth.',
      inputSchema: {
        type: 'object',
        properties: {
          url: { type: 'string' },
          max_depth: { type: 'integer', minimum: 1, default: 1 },
          max_breadth: { type: 'integer', minimum: 1, default: 20 },
          limit: { type: 'integer', minimum: 1, default: 50 },
          instructions: { type: 'string' },
          select_paths: { type: 'array', items: { type: 'string' } },
          select_domains: { type: 'array', items: { type: 'string' } },
          allow_external: { type: 'boolean', default: true },
          extract_depth: { type: 'string', enum: ['basic', 'advanced'], default: 'basic' },
          format: { type: 'string', enum: ['markdown', 'text'], default: 'markdown' },
        },
        required: ['url'],
        additionalProperties: true,
      },
    },
    {
      name: 'tavily_map',
      description: "Map a website's structure and return the URLs found from a base URL.",
      inputSchema: {
        type: 'object',
        properties: {
          url: { type: 'string' },
          max_depth: { type: 'integer', minimum: 1, default: 1 },
          max_breadth: { type: 'integer', minimum: 1, default: 20 },
          limit: { type: 'integer', minimum: 1, default: 50 },
          instructions: { type: 'string' },
          select_paths: { type: 'array', items: { type: 'string' } },
          select_domains: { type: 'array', items: { type: 'string' } },
          allow_external: { type: 'boolean', default: true },
        },
        required: ['url'],
        additionalProperties: true,
      },
    },
    {
      name: 'tavily_research',
      description:
        "Perform comprehensive multi-source research on a topic. 'mini' for narrow tasks, 'pro' for broad research, 'auto' to choose. Uses significant credits.",
      inputSchema: {
        type: 'object',
        properties: {
          input: { type: 'string', description: 'A comprehensive description of the research task.' },
          model: { type: 'string', enum: ['mini', 'pro', 'auto'], default: 'auto' },
        },
        required: ['input'],
        additionalProperties: true,
      },
    },
    {
      name: 'tavily_feedback',
      description: 'Submit structured feedback on a search request or session (scores, used sources, comments).',
      inputSchema: {
        type: 'object',
        properties: {
          session_id: { type: 'string' },
          request_id: { type: 'string' },
          agent_score: { type: ['number', 'string'] },
          human_score: { type: ['number', 'string'] },
          comment: { type: 'string' },
          response_delivered: { type: 'string' },
          used_urls: { type: 'array', items: { type: 'string' } },
          used_ids: { type: 'array', items: { type: 'string' } },
          used_citations: { type: 'array', items: { type: 'string' } },
          urls_scores: { type: 'array', items: { type: 'object' } },
        },
        additionalProperties: true,
      },
    },
  ]
}