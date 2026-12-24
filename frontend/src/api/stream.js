import router from '../router'

const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL || '').replace(/\/+$/, '')
const STREAM_URL = `${API_BASE_URL}/admin/status/stream`

export function openStatusStream({ onOpen, onEvent, onLog, onError } = {}) {
  const controller = new AbortController()
  let stopped = false
  let attempt = 0

  const run = async () => {
    while (!stopped) {
      try {
        const token = localStorage.getItem('authToken') || ''
        const res = await fetch(STREAM_URL, {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: 'text/event-stream',
          },
          cache: 'no-store',
          signal: controller.signal,
        })

        if (res.status === 401) {
          localStorage.removeItem('authToken')
          if (router.currentRoute.value.name !== 'Login') {
            void router.replace({ name: 'Login' })
          }
          return
        }
        if (!res.ok || !res.body) {
          throw new Error(`status stream HTTP ${res.status}`)
        }

        attempt = 0
        onOpen && onOpen()
        await readStream(res.body, { onEvent, onLog, isStopped: () => stopped })
      } catch (err) {
        if (stopped || controller.signal.aborted) return
        onError && onError(err)
      }

      if (stopped) return
      attempt += 1
      const base = Math.min(30000, 1000 * Math.pow(2, Math.min(attempt, 5)))
      const delay = base + Math.random() * 500
      await sleep(delay)
    }
  }

  run()

  return () => {
    stopped = true
    controller.abort()
  }
}

async function readStream(body, { onEvent, onLog, isStopped }) {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''

  for (;;) {
    if (isStopped()) {
      try { await reader.cancel() } catch (e) { /* ignore */ }
      return
    }
    const { value, done } = await reader.read()
    if (done) return

    buffer += decoder.decode(value, { stream: true })
    buffer = buffer.replace(/\r\n/g, '\n')
    const chunks = buffer.split('\n\n')
    buffer = chunks.pop() || ''

    for (const chunk of chunks) {
      const frame = parseFrame(chunk)
      if (!frame) continue
      if (frame.event === 'event') {
        const data = safeParse(frame.data)
        if (data) onEvent && onEvent(data)
      } else if (frame.event === 'log') {
        const data = safeParse(frame.data)
        if (data) onLog && onLog(data)
      }
    }
  }
}

function parseFrame(raw) {
  let event = 'message'
  const data = []
  for (const line of raw.split('\n')) {
    if (!line || line.startsWith(':')) continue
    if (line.startsWith('event:')) {
      event = line.slice(6).trim()
    } else if (line.startsWith('data:')) {
      data.push(line.slice(5).replace(/^ /, ''))
    }
  }
  if (data.length === 0) return null
  return { event, data: data.join('\n') }
}

function safeParse(text) {
  try {
    return JSON.parse(text)
  } catch (e) {
    return null
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}
