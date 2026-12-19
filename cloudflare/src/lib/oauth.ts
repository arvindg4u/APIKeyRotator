import type { Env } from './types'

// Official ElevenLabs hosted MCP OAuth client.
// The gateway acts as the OAuth client (CIMD public client + PKCE), stores the
// upstream refresh/access tokens encrypted in D1, and proxies MCP JSON-RPC to
// https://api.elevenlabs.io/v1/mcp with our own bearer token. Downstream MCP
// clients authenticate to us with the global proxy key; their token is never
// forwarded upstream (no token passthrough).

export const ELEVENLABS_MCP_RESOURCE = 'https://api.elevenlabs.io/v1/mcp'
const PROTECTED_RESOURCE_URL = 'https://api.elevenlabs.io/.well-known/oauth-protected-resource'

export interface OAuthMetadata {
  resource: string
  issuer: string
  authorizationEndpoint: string
  tokenEndpoint: string
  revocationEndpoint?: string
  scopes: string[]
}

export interface OAuthCredentialRow {
  id: number
  proxy_config_id: number
  provider: string
  label: string | null
  account_id: string | null
  encrypted_access_token: string
  encrypted_refresh_token: string | null
  token_expires_at: number | null
  scopes: string | null
  token_endpoint: string
  resource: string
  issuer: string
  status: string
  cooldown_until: number | null
  refresh_lock_until: number | null
  last_refreshed_at: number | null
  last_error: string | null
  created_at: string | null
  updated_at: string | null
}

interface OAuthTokenResponse {
  access_token?: string
  refresh_token?: string
  expires_in?: number
  scope?: string
  token_type?: string
  error?: string
  error_description?: string
}

interface OAuthStateRow {
  state_hash: string
  proxy_config_id: number
  label: string | null
  scopes: string
  redirect_uri: string
  encrypted_code_verifier: string
  issuer: string
  token_endpoint: string
  resource: string
  created_at: number
  expires_at: number
  used_at: number | null
}

let metadataPromise: Promise<OAuthMetadata> | null = null

function base64UrlEncode(bytes: Uint8Array): string {
  let binary = ''
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i])
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
}

function base64UrlDecode(value: string): Uint8Array {
  const padded = value.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (value.length % 4)) % 4)
  const binary = atob(padded)
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i)
  return out
}

function randomBytes(length: number): Uint8Array {
  const bytes = new Uint8Array(length)
  crypto.getRandomValues(bytes)
  return bytes
}

export function randomToken(bytes = 32): string {
  return base64UrlEncode(randomBytes(bytes))
}

async function sha256(value: string): Promise<Uint8Array> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))
  return new Uint8Array(digest)
}

export async function sha256Hex(value: string): Promise<string> {
  const bytes = await sha256(value)
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('')
}

export async function pkceChallenge(verifier: string): Promise<string> {
  return base64UrlEncode(await sha256(verifier))
}

async function encryptionKey(env: Env): Promise<CryptoKey> {
  const raw = (env.OAUTH_ENCRYPTION_KEY || '').trim()
  if (!raw) throw new Error('OAUTH_ENCRYPTION_KEY is not configured')
  const keyBytes = base64UrlDecode(raw.replace(/=+$/, ''))
  if (keyBytes.length !== 32) throw new Error('OAUTH_ENCRYPTION_KEY must be base64url/base64 for 32 bytes')
  return crypto.subtle.importKey('raw', keyBytes, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt'])
}

export async function encryptSecret(env: Env, plaintext: string): Promise<string> {
  const iv = randomBytes(12)
  const key = await encryptionKey(env)
  const encrypted = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    key,
    new TextEncoder().encode(plaintext),
  )
  return base64UrlEncode(new Uint8Array([...iv, ...new Uint8Array(encrypted)]))
}

export async function decryptSecret(env: Env, value: string): Promise<string> {
  const bytes = base64UrlDecode(value)
  if (bytes.length < 13) throw new Error('invalid encrypted value')
  const iv = bytes.slice(0, 12)
  const ciphertext = bytes.slice(12)
  const key = await encryptionKey(env)
  const decrypted = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, ciphertext)
  return new TextDecoder().decode(decrypted)
}

export function publicBase(env: Env, requestUrl?: string): string {
  const configured = (env.PROXY_PUBLIC_BASE_URL || '').trim()
  if (configured) return configured.replace(/\/+$/, '')
  if (requestUrl) return new URL(requestUrl).origin
  return 'https://api-key-rotator.rvndkaswan.workers.dev'
}

export function clientMetadataUrl(env: Env, requestUrl?: string): string {
  return `${publicBase(env, requestUrl)}/oauth/client-metadata.json`
}

export function oauthRedirectUri(env: Env, requestUrl?: string): string {
  return `${publicBase(env, requestUrl)}/oauth/elevenlabs/callback`
}

export function clientMetadataDocument(env: Env, requestUrl?: string): Record<string, unknown> {
  const base = publicBase(env, requestUrl)
  const clientId = clientMetadataUrl(env, requestUrl)
  return {
    client_id: clientId,
    client_name: 'API Key Rotator ElevenLabs MCP',
    client_uri: base,
    redirect_uris: [oauthRedirectUri(env, requestUrl)],
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    token_endpoint_auth_method: 'none',
  }
}

export async function discoverElevenLabsOAuth(): Promise<OAuthMetadata> {
  if (metadataPromise) return metadataPromise
  metadataPromise = (async () => {
    const prmRes = await fetch(PROTECTED_RESOURCE_URL, { headers: { Accept: 'application/json' } })
    if (!prmRes.ok) throw new Error(`protected resource metadata: HTTP ${prmRes.status}`)
    const prm = (await prmRes.json()) as {
      resource?: string
      authorization_servers?: string[]
      scopes_supported?: string[]
    }
    const issuer = prm.authorization_servers?.[0]
    if (!issuer) throw new Error('protected resource metadata has no authorization_servers')
    const asRes = await fetch(`${issuer.replace(/\/+$/, '')}/.well-known/oauth-authorization-server`, {
      headers: { Accept: 'application/json' },
    })
    if (!asRes.ok) throw new Error(`authorization server metadata: HTTP ${asRes.status}`)
    const as = (await asRes.json()) as {
      issuer?: string
      authorization_endpoint?: string
      token_endpoint?: string
      revocation_endpoint?: string
    }
    if (!as.authorization_endpoint || !as.token_endpoint) throw new Error('authorization server metadata incomplete')
    return {
      resource: prm.resource || ELEVENLABS_MCP_RESOURCE,
      issuer: as.issuer || issuer,
      authorizationEndpoint: as.authorization_endpoint,
      tokenEndpoint: as.token_endpoint,
      revocationEndpoint: as.revocation_endpoint,
      scopes: prm.scopes_supported || [],
    }
  })()
  try {
    return await metadataPromise
  } catch (error) {
    metadataPromise = null
    throw error
  }
}

function decodeJwtClaims(token: string): Record<string, unknown> | null {
  const parts = token.split('.')
  if (parts.length < 2) return null
  try {
    return JSON.parse(new TextDecoder().decode(base64UrlDecode(parts[1]))) as Record<string, unknown>
  } catch {
    return null
  }
}

export async function createOAuthState(
  env: Env,
  configId: number,
  label: string | null,
  scopes: string[],
  metadata: OAuthMetadata,
  requestUrl?: string,
): Promise<string> {
  const state = randomToken(32)
  const verifier = randomToken(48)
  const challenge = await pkceChallenge(verifier)
  const redirectUri = oauthRedirectUri(env, requestUrl)
  const stateHash = await sha256Hex(state)
  const now = Math.floor(Date.now() / 1000)
  const expires = now + 600
  const encryptedVerifier = await encryptSecret(env, verifier)
  await env.DB.prepare(
    `INSERT INTO oauth_states
      (state_hash, proxy_config_id, label, scopes, redirect_uri, encrypted_code_verifier,
       issuer, token_endpoint, resource, created_at, expires_at, used_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
  )
    .bind(
      stateHash,
      configId,
      label,
      scopes.join(' '),
      redirectUri,
      encryptedVerifier,
      metadata.issuer,
      metadata.tokenEndpoint,
      metadata.resource,
      now,
      expires,
    )
    .run()

  const clientId = clientMetadataUrl(env, requestUrl)
  const url = new URL(metadata.authorizationEndpoint)
  url.searchParams.set('response_type', 'code')
  url.searchParams.set('client_id', clientId)
  url.searchParams.set('redirect_uri', redirectUri)
  url.searchParams.set('scope', scopes.join(' '))
  url.searchParams.set('state', state)
  url.searchParams.set('code_challenge', challenge)
  url.searchParams.set('code_challenge_method', 'S256')
  url.searchParams.set('resource', metadata.resource)
  return url.toString()
}

export async function consumeOAuthState(
  env: Env,
  state: string,
): Promise<{ row: OAuthStateRow; verifier: string } | null> {
  const stateHash = await sha256Hex(state)
  const row = await env.DB.prepare('SELECT * FROM oauth_states WHERE state_hash = ?')
    .bind(stateHash)
    .first<OAuthStateRow>()
  if (!row) return null
  const now = Math.floor(Date.now() / 1000)
  if (row.used_at !== null || row.expires_at < now) return null
  await env.DB.prepare('UPDATE oauth_states SET used_at = ? WHERE state_hash = ? AND used_at IS NULL')
    .bind(now, stateHash)
    .run()
  return { row, verifier: await decryptSecret(env, row.encrypted_code_verifier) }
}

export async function exchangeAuthorizationCode(
  env: Env,
  state: OAuthStateRow,
  code: string,
  verifier: string,
  requestUrl?: string,
): Promise<{ token: OAuthTokenResponse; access: string; refresh: string | null; expiresAt: number; scope: string }> {
  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    redirect_uri: state.redirect_uri,
    client_id: clientMetadataUrl(env, requestUrl),
    code_verifier: verifier,
    resource: state.resource,
  })
  const res = await fetch(state.token_endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body,
  })
  const token = (await res.json().catch(() => ({}))) as OAuthTokenResponse
  if (!res.ok || !token.access_token) {
    throw new Error(`token exchange failed: HTTP ${res.status} ${token.error || token.error_description || ''}`.trim())
  }
  const expiresAt = Math.floor(Date.now() / 1000) + (token.expires_in || 3600)
  return {
    token,
    access: token.access_token,
    refresh: token.refresh_token || null,
    expiresAt,
    scope: token.scope || state.scopes,
  }
}

export async function storeOAuthCredential(
  env: Env,
  configId: number,
  state: OAuthStateRow,
  access: string,
  refresh: string | null,
  expiresAt: number,
  scope: string,
): Promise<number> {
  const claims = decodeJwtClaims(access)
  const accountId = String(claims?.sub || claims?.user_id || claims?.workspace_id || '') || null
  const encryptedAccess = await encryptSecret(env, access)
  const encryptedRefresh = refresh ? await encryptSecret(env, refresh) : null
  const now = Math.floor(Date.now() / 1000)
  const res = await env.DB.prepare(
    `INSERT INTO oauth_credentials
      (proxy_config_id, provider, label, account_id, encrypted_access_token, encrypted_refresh_token,
       token_expires_at, scopes, token_endpoint, resource, issuer, status, cooldown_until,
       refresh_lock_until, last_refreshed_at, last_error, created_at, updated_at)
     VALUES (?, 'elevenlabs', ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', NULL, NULL, ?, NULL, ?, ?)`,
  )
    .bind(
      configId,
      state.label,
      accountId,
      encryptedAccess,
      encryptedRefresh,
      expiresAt,
      scope,
      state.token_endpoint,
      state.resource,
      state.issuer,
      now,
      new Date().toISOString(),
      new Date().toISOString(),
    )
    .run()
  return Number(res.meta.last_row_id)
}

export async function listOAuthCredentials(env: Env, configId: number): Promise<OAuthCredentialRow[]> {
  const res = await env.DB.prepare(
    'SELECT * FROM oauth_credentials WHERE proxy_config_id = ? ORDER BY id',
  )
    .bind(configId)
    .all<OAuthCredentialRow>()
  return res.results ?? []
}

export async function getOAuthCredential(env: Env, id: number): Promise<OAuthCredentialRow | null> {
  return env.DB.prepare('SELECT * FROM oauth_credentials WHERE id = ?').bind(id).first<OAuthCredentialRow>()
}

async function updateCredential(
  env: Env,
  id: number,
  fields: Partial<OAuthCredentialRow>,
): Promise<void> {
  const entries = Object.entries(fields).filter(([, value]) => value !== undefined)
  if (entries.length === 0) return
  const sets = entries.map(([key]) => `${key} = ?`).join(', ')
  const values = entries.map(([, value]) => value)
  await env.DB.prepare(`UPDATE oauth_credentials SET ${sets}, updated_at = ? WHERE id = ?`)
    .bind(...values, new Date().toISOString(), id)
    .run()
}

export async function markOAuthCredentialError(
  env: Env,
  id: number,
  status: string,
  message: string,
  cooldownSeconds = 0,
): Promise<void> {
  const now = Math.floor(Date.now() / 1000)
  await updateCredential(env, id, {
    status,
    last_error: message.slice(0, 1000),
    cooldown_until: cooldownSeconds > 0 ? now + cooldownSeconds : null,
    refresh_lock_until: null,
  })
}

async function refreshOAuthCredential(
  env: Env,
  credential: OAuthCredentialRow,
  requestUrl?: string,
): Promise<OAuthCredentialRow | null> {
  if (!credential.encrypted_refresh_token) {
    await markOAuthCredentialError(env, credential.id, 'needs_reauth', 'no refresh token')
    return null
  }

  const now = Math.floor(Date.now() / 1000)
  // Single-flight lock in D1. If another isolate is refreshing, wait briefly and
  // re-read the row instead of consuming the same rotating refresh token twice.
  for (let attempt = 0; attempt < 6; attempt++) {
    const fresh = await getOAuthCredential(env, credential.id)
    if (!fresh) return null
    if (fresh.status !== 'active' && fresh.status !== 'cooldown') return fresh
    if (fresh.encrypted_access_token && (fresh.token_expires_at || 0) > now + 60) return fresh

    const lockUntil = now + 30
    const lock = await env.DB.prepare(
      'UPDATE oauth_credentials SET refresh_lock_until = ? WHERE id = ? AND (refresh_lock_until IS NULL OR refresh_lock_until < ?)',
    )
      .bind(lockUntil, fresh.id, now)
      .run()
    if (lock.meta.changes === 0) {
      await new Promise((resolve) => setTimeout(resolve, 150))
      continue
    }

    try {
      const encryptedRefresh = fresh.encrypted_refresh_token
      if (!encryptedRefresh) {
        await markOAuthCredentialError(env, fresh.id, 'needs_reauth', 'no refresh token')
        return null
      }
      const refresh = await decryptSecret(env, encryptedRefresh)
      const body = new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: refresh,
        client_id: clientMetadataUrl(env, requestUrl),
        resource: fresh.resource,
      })
      const res = await fetch(fresh.token_endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
        body,
      })
      const token = (await res.json().catch(() => ({}))) as OAuthTokenResponse
      if (!res.ok || !token.access_token) {
        const detail = `${token.error || ''} ${token.error_description || ''}`.trim()
        if (res.status === 400 && token.error === 'invalid_grant') {
          await markOAuthCredentialError(env, fresh.id, 'needs_reauth', detail || 'invalid_grant')
        } else {
          await markOAuthCredentialError(env, fresh.id, 'active', detail || `refresh HTTP ${res.status}`, 60)
        }
        return null
      }
      const encryptedAccess = await encryptSecret(env, token.access_token)
      const nextEncryptedRefresh = token.refresh_token
        ? await encryptSecret(env, token.refresh_token)
        : fresh.encrypted_refresh_token
      const expiresAt = Math.floor(Date.now() / 1000) + (token.expires_in || 3600)
      await updateCredential(env, fresh.id, {
        encrypted_access_token: encryptedAccess,
        encrypted_refresh_token: nextEncryptedRefresh,
        token_expires_at: expiresAt,
        scopes: token.scope || fresh.scopes,
        status: 'active',
        cooldown_until: null,
        refresh_lock_until: null,
        last_refreshed_at: Math.floor(Date.now() / 1000),
        last_error: null,
      })
      return await getOAuthCredential(env, fresh.id)
    } catch (error) {
      await markOAuthCredentialError(env, fresh.id, 'active', String(error), 60)
      return null
    }
  }
  return null
}

export async function getOAuthAccessToken(
  env: Env,
  credential: OAuthCredentialRow,
  requestUrl?: string,
): Promise<string | null> {
  const now = Math.floor(Date.now() / 1000)
  if (
    credential.status === 'active' &&
    credential.encrypted_access_token &&
    (credential.token_expires_at || 0) > now + 60
  ) {
    try {
      return await decryptSecret(env, credential.encrypted_access_token)
    } catch {
      return null
    }
  }
  const refreshed = await refreshOAuthCredential(env, credential, requestUrl)
  if (!refreshed || (refreshed.token_expires_at || 0) <= now) return null
  try {
    return await decryptSecret(env, refreshed.encrypted_access_token)
  } catch {
    return null
  }
}

export async function refreshOAuthAccessToken(
  env: Env,
  credential: OAuthCredentialRow,
  requestUrl?: string,
): Promise<string | null> {
  const refreshed = await refreshOAuthCredential(env, credential, requestUrl)
  if (!refreshed?.encrypted_access_token) return null
  if ((refreshed.token_expires_at || 0) <= Math.floor(Date.now() / 1000)) return null
  try {
    return await decryptSecret(env, refreshed.encrypted_access_token)
  } catch {
    return null
  }
}

export async function rememberOAuthSession(
  env: Env,
  sessionId: string,
  credentialId: number,
  configId: number,
): Promise<void> {
  const expires = Math.floor(Date.now() / 1000) + 6 * 60 * 60
  await env.DB.prepare(
    `INSERT INTO oauth_sessions (session_id, credential_id, proxy_config_id, expires_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(session_id) DO UPDATE SET credential_id = excluded.credential_id,
       proxy_config_id = excluded.proxy_config_id, expires_at = excluded.expires_at`,
  )
    .bind(sessionId, credentialId, configId, expires)
    .run()
}

export async function sessionCredentialId(env: Env, sessionId: string): Promise<number | null> {
  const row = await env.DB.prepare(
    'SELECT credential_id FROM oauth_sessions WHERE session_id = ? AND expires_at > ?',
  )
    .bind(sessionId, Math.floor(Date.now() / 1000))
    .first<{ credential_id: number }>()
  return row?.credential_id ?? null
}

export async function deleteOAuthCredential(env: Env, id: number, configId: number): Promise<void> {
  await env.DB.prepare('DELETE FROM oauth_sessions WHERE credential_id = ?').bind(id).run()
  await env.DB.prepare('DELETE FROM oauth_credentials WHERE id = ? AND proxy_config_id = ?').bind(id, configId).run()
}

export function credentialSummary(credential: OAuthCredentialRow): Record<string, unknown> {
  const now = Math.floor(Date.now() / 1000)
  return {
    id: credential.id,
    label: credential.label,
    account_id: credential.account_id,
    status: credential.status,
    expires_in: credential.token_expires_at ? Math.max(0, credential.token_expires_at - now) : null,
    scopes: credential.scopes,
    cooldown_until: credential.cooldown_until,
    last_refreshed_at: credential.last_refreshed_at,
    last_error: credential.last_error,
    created_at: credential.created_at,
  }
}