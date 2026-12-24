import { Hono, type Context } from 'hono'
import type { Env } from '../lib/types'
import {
  clientMetadataDocument,
  consumeOAuthState,
  createOAuthState,
  discoverElevenLabsOAuth,
  exchangeAuthorizationCode,
  publicBase,
  storeOAuthCredential,
} from '../lib/oauth'

export const oauthRoutes = new Hono<{ Bindings: Env }>()

// Public CIMD document. ElevenLabs fetches this URL when our Worker starts an
// OAuth authorization and uses the URL itself as client_id.
oauthRoutes.get('/client-metadata.json', (c) => {
  return c.json(clientMetadataDocument(c.env, c.req.url))
})

export async function completeElevenLabsCallback(
  env: Env,
  code: string,
  state: string,
  iss: string | undefined,
  requestUrl?: string,
): Promise<{ credentialId: number; configId: number; label: string | null }> {
  const consumed = await consumeOAuthState(env, state)
  if (!consumed) throw new Error('OAuth state expired or already used')
  if (iss && iss.replace(/\/$/, '') !== consumed.row.issuer.replace(/\/$/, '')) {
    throw new Error('OAuth issuer mismatch')
  }
  const exchanged = await exchangeAuthorizationCode(env, consumed.row, code, consumed.verifier, requestUrl)
  const credentialId = await storeOAuthCredential(
    env,
    consumed.row.proxy_config_id,
    consumed.row,
    exchanged.access,
    exchanged.refresh,
    exchanged.expiresAt,
    exchanged.scope,
  )
  return { credentialId, configId: consumed.row.proxy_config_id, label: consumed.row.label }
}

oauthRoutes.get('/elevenlabs/callback', async (c) => {
  const code = c.req.query('code')
  const state = c.req.query('state')
  const iss = c.req.query('iss')
  const error = c.req.query('error')
  const errorDescription = c.req.query('error_description')
  const base = publicBase(c.env, c.req.url)

  if (error) {
    return c.html(
      `<h1>ElevenLabs authorization failed</h1><p>${escapeHtml(errorDescription || error)}</p><p><a href="${base}/">Return to API Key Rotator</a></p>`,
      400,
    )
  }
  if (!code || !state) return c.html('<h1>Missing OAuth code/state</h1>', 400)

  try {
    const { credentialId, configId } = await completeElevenLabsCallback(c.env, code, state, iss, c.req.url)
    const target = `${base}/?oauth=success&credential=${credentialId}&config_id=${configId}`
    return c.html(
      `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="refresh" content="0;url=${escapeHtml(target)}"><title>ElevenLabs connected</title></head><body style="font-family:system-ui;padding:2rem"><h2>ElevenLabs account connected</h2><p>Returning to the dashboard…</p><p><a href="${escapeHtml(target)}">Open dashboard</a></p><script>window.location.replace(${JSON.stringify(target)})</script></body></html>`,
      200,
      { 'Cache-Control': 'no-store' },
    )
  } catch (error) {
    return c.html(
      `<h1>ElevenLabs token exchange failed</h1><p>${escapeHtml(String(error))}</p><p><a href="${base}/">Return to API Key Rotator</a></p>`,
      502,
      { 'Cache-Control': 'no-store' },
    )
  }
})

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

// Used by the authenticated admin start endpoint.
export async function startElevenLabsOAuth(
  c: Context<{ Bindings: Env }>,
  configId: number,
  label: string | null,
  requestedScopes?: string[],
): Promise<{ authorizationUrl: string; scopes: string[] }> {
  const metadata = await discoverElevenLabsOAuth()
  const scopes = requestedScopes?.length ? requestedScopes : metadata.scopes
  const authorizationUrl = await createOAuthState(c.env, configId, label, scopes, metadata, c.req.url)
  return { authorizationUrl, scopes }
}