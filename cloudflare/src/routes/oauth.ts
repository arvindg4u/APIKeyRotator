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

  const consumed = await consumeOAuthState(c.env, state)
  if (!consumed) return c.html('<h1>OAuth state expired or already used</h1>', 400)
  if (iss && iss.replace(/\/$/, '') !== consumed.row.issuer.replace(/\/$/, '')) {
    return c.html('<h1>OAuth issuer mismatch</h1>', 400)
  }

  try {
    const exchanged = await exchangeAuthorizationCode(c.env, consumed.row, code, consumed.verifier, c.req.url)
    const id = await storeOAuthCredential(
      c.env,
      consumed.row.proxy_config_id,
      consumed.row,
      exchanged.access,
      exchanged.refresh,
      exchanged.expiresAt,
      exchanged.scope,
    )
    return c.redirect(`${base}/?oauth=success&credential=${id}`, 302)
  } catch (error) {
    return c.html(
      `<h1>ElevenLabs token exchange failed</h1><p>${escapeHtml(String(error))}</p><p><a href="${base}/">Return to API Key Rotator</a></p>`,
      502,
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