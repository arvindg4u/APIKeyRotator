import { Hono, type Context } from 'hono'
import type { Env, ProxyConfig } from '../lib/types'
import { getConfigBySlug } from '../lib/db'
import { proxyKeys } from '../lib/env'
import { forwardWithRotation } from '../lib/forward'
import { constantTimeEquals } from '../lib/jwt'
import { Converter, needsConversion, newConverter } from '../converters'
import { apiFormatOf } from '../lib/keys'

export const llmRoutes = new Hono<{ Bindings: Env }>()

// Accept the proxy key from the same places the Go backend does, so native SDKs
// work unchanged: Authorization: Bearer, x-api-key / x-goog-api-key /
// x-anthropic-api-key, or ?key= (Gemini).
function extractProxyKey(c: Context<{ Bindings: Env }>): string {
  const auth = c.req.header('Authorization') || ''
  if (auth) return auth.startsWith('Bearer ') ? auth.slice(7) : auth
  for (const header of ['x-api-key', 'x-goog-api-key', 'x-anthropic-api-key']) {
    const value = c.req.header(header)
    if (value) return value
  }
  return c.req.query('key') || ''
}

function validProxyKey(c: Context<{ Bindings: Env }>, candidate: string): boolean {
  if (!candidate) return false
  return proxyKeys(c.env).some((key) => constantTimeEquals(key, candidate))
}

function extractModelFromBody(body: ArrayBuffer | Uint8Array | null): string {
  if (!body) return ''
  try {
    const parsed = JSON.parse(new TextDecoder().decode(body)) as { model?: unknown }
    return typeof parsed.model === 'string' ? parsed.model : ''
  } catch {
    return ''
  }
}

function extractStreamFromBody(body: ArrayBuffer | Uint8Array | null): boolean {
  if (!body) return false
  try {
    const parsed = JSON.parse(new TextDecoder().decode(body)) as { stream?: unknown }
    return parsed.stream === true
  } catch {
    return false
  }
}

function parseGeminiAction(action: string): { model: string; stream: boolean } | null {
  const match = /^v1beta\/models\/([^:]+?)(?::(streamGenerateContent|generateContent))?$/.exec(action)
  if (!match) return null
  let model: string
  try {
    model = decodeURIComponent(match[1])
  } catch {
    return null
  }
  if (!model) return null
  return { model, stream: match[2] === 'streamGenerateContent' }
}

// Port of the OpenAI adapter URL building: base + action with duplicate /v1 removed.
function buildTarget(config: ProxyConfig, action: string, incoming: URL): URL {
  const base = (config.target_base_url || '').trim().replace(/\/+$/, '')
  if (!base) throw new Error('target base URL is not configured')

  let actionPath = action.replace(/^\/+/, '')
  while (base.endsWith('/v1') && actionPath.startsWith('v1/')) {
    actionPath = actionPath.slice(3).replace(/^\/+/, '')
  }
  if (actionPath === 'v1' && base.endsWith('/v1')) actionPath = ''

  const target = new URL(actionPath ? `${base}/${actionPath}` : base)
  for (const [k, v] of incoming.searchParams) target.searchParams.set(k, v)
  // Never forward the proxy key upstream; the upstream key is injected later.
  target.searchParams.delete('key')
  return target
}

function forwardedHeaders(c: Context<{ Bindings: Env }>, config: ProxyConfig): Headers {
  const headers = new Headers()
  const configuredKeyHeader = (config.api_key_name || '').trim().toLowerCase()
  c.req.raw.headers.forEach((value, name) => {
    const lower = name.toLowerCase()
    if (
      lower === 'authorization' ||
      lower === 'host' ||
      lower === 'content-length' ||
      lower === 'accept-encoding' ||
      lower === 'connection' ||
      lower === 'x-api-key' ||
      lower === 'x-goog-api-key' ||
      lower === 'x-anthropic-api-key' ||
      lower === 'x-proxy-key' ||
      (configuredKeyHeader && lower === configuredKeyHeader) ||
      lower.startsWith('cf-') ||
      lower === 'x-real-ip' ||
      lower === 'x-forwarded-proto'
    ) {
      return
    }
    headers.set(name, value)
  })
  return headers
}

const MAX_SSE_BUFFER_CHARS = 1 << 20

function concatBytes(...parts: Array<Uint8Array | string>): Uint8Array {
  const enc = new TextEncoder()
  const arrays = parts.map((p) => (typeof p === 'string' ? enc.encode(p) : p))
  const total = arrays.reduce((n, a) => n + a.length, 0)
  const out = new Uint8Array(total)
  let offset = 0
  for (const a of arrays) {
    out.set(a, offset)
    offset += a.length
  }
  return out
}

function convertSseStream(body: ReadableStream<Uint8Array>, converter: Converter): ReadableStream<Uint8Array> {
  const enc = new TextEncoder()
  const dec = new TextDecoder()
  let activeReader: ReadableStreamDefaultReader<Uint8Array> | null = null
  return new ReadableStream<Uint8Array>({
    async start(controller) {
      const reader = body.getReader()
      activeReader = reader
      let buffer = ''
      let finished = false
      const write = (bytes: Uint8Array) => controller.enqueue(bytes)
      const writeEnd = () => {
        for (const ev of converter.getStreamEndEvents()) {
          write(concatBytes('data: ', ev, '\n\n'))
        }
      }
      try {
        for (;;) {
          const { value, done } = await reader.read()
          if (done) break
          buffer += dec.decode(value, { stream: true })
          if (buffer.length > MAX_SSE_BUFFER_CHARS) {
            throw new Error(`SSE line exceeded ${MAX_SSE_BUFFER_CHARS} characters`)
          }
          let idx: number
          while ((idx = buffer.indexOf('\n')) >= 0) {
            let line = buffer.slice(0, idx)
            buffer = buffer.slice(idx + 1)
            if (line.endsWith('\r')) line = line.slice(0, -1)
            if (!line.trim()) {
              write(enc.encode('\n'))
              continue
            }
            if (line.startsWith('data: ')) {
              const payload = line.slice(6)
              if (payload === '[DONE]') {
                writeEnd()
                finished = true
                break
              }
              try {
                const converted = converter.convertStreamChunk(enc.encode(payload))
                if (converted) write(concatBytes('data: ', converted, '\n\n'))
              } catch {
                write(enc.encode(`${line}\n`))
              }
            } else {
              write(enc.encode(`${line}\n`))
            }
          }
          if (finished) break
        }
        if (!finished) writeEnd()
        controller.close()
      } catch (error) {
        controller.error(error)
      } finally {
        try {
          await reader.cancel()
        } catch {
          /* ignore */
        }
      }
    },
    cancel() {
      void activeReader?.cancel()
    },
  })
}

function responseTransformer(converter: Converter): (res: Response) => Promise<Response> {
  return async (res: Response): Promise<Response> => {
    const contentType = (res.headers.get('content-type') || '').toLowerCase()
    if (contentType.includes('text/event-stream')) {
      if (!res.body) return res
      const headers = new Headers(res.headers)
      headers.set('Content-Type', 'text/event-stream')
      headers.set('Cache-Control', 'no-cache, no-transform')
      headers.delete('Content-Length')
      return new Response(convertSseStream(res.body, converter), { status: res.status, headers })
    }
    let bytes: Uint8Array
    try {
      bytes = new Uint8Array(await res.arrayBuffer())
    } catch {
      return res
    }
    const headers = new Headers(res.headers)
    headers.delete('Content-Length')
    try {
      const converted = converter.convertResponse(bytes)
      headers.set('Content-Type', 'application/json')
      return new Response(converted as unknown as BodyInit, { status: res.status, headers })
    } catch {
      return new Response(bytes as unknown as BodyInit, { status: res.status, headers })
    }
  }
}

const handler = async (c: Context<{ Bindings: Env }>) => {
  const slug = c.req.param('slug') ?? ''

  if (!validProxyKey(c, extractProxyKey(c))) {
    return c.json({ detail: "Bad Request: invalid or missing proxy key (Authorization: Bearer, x-api-key, or ?key=)" }, 400)
  }

  const config = await getConfigBySlug(c.env.DB, slug)
  if (!config || !config.is_active) {
    return c.json({ detail: `LLM service configuration with slug '${slug}' not found or inactive` }, 400)
  }

  const url = new URL(c.req.url)
  const prefix = `/llm/${slug}`
  const action = (url.pathname.startsWith(prefix) ? url.pathname.slice(prefix.length) : '').replace(/^\/+/, '')
  const method = c.req.method.toUpperCase()
  const hasBody = method !== 'GET' && method !== 'HEAD'
  let body: ArrayBuffer | Uint8Array | null = hasBody ? await c.req.raw.arrayBuffer() : null

  const apiFormat = apiFormatOf(config)
  const configuredClientFormat = (config.output_format || 'none').trim() || 'none'
  const geminiAction = parseGeminiAction(action)
  const clientFormat =
    (configuredClientFormat === 'none' || configuredClientFormat === '') && geminiAction
      ? 'gemini'
      : configuredClientFormat
  const needConversion = needsConversion(clientFormat, apiFormat)

  let convertedAction = action
  let converter: Converter | null = null
  if (needConversion) {
    const model = geminiAction?.model || extractModelFromBody(body)
    const stream = geminiAction?.stream || extractStreamFromBody(body)
    try {
      const requestConverter = newConverter(clientFormat, apiFormat)
      const requestBody = body
        ? new Uint8Array(body instanceof Uint8Array ? body : new Uint8Array(body))
        : new Uint8Array()
      body = requestConverter.convertRequest(requestBody, { model, stream })
      convertedAction = requestConverter.getTargetPath(action)
      if (convertedAction.includes('{model}')) {
        if (model) convertedAction = convertedAction.split('{model}').join(model)
      }
      if (stream && convertedAction.includes(':generateContent')) {
        convertedAction = convertedAction.split(':generateContent').join(':streamGenerateContent')
      }
      converter = newConverter(apiFormat, clientFormat)
    } catch (error) {
      return c.json({ detail: error instanceof Error ? error.message : 'failed to convert request format' }, 400)
    }
  }

  let target: URL
  try {
    target = buildTarget(config, convertedAction, url)
  } catch (error) {
    return c.json({ detail: error instanceof Error ? error.message : 'invalid target' }, 502)
  }
  if (needConversion && clientFormat === 'gemini') target.searchParams.delete('alt')

  return forwardWithRotation({
    env: c.env,
    config,
    method,
    target,
    headers: forwardedHeaders(c, config),
    body,
    executionCtx: c.executionCtx,
    transformResponse: converter ? responseTransformer(converter) : undefined,
  })
}

llmRoutes.all('/:slug', handler)
llmRoutes.all('/:slug/*', handler)
