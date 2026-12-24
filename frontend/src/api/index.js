import { toast } from '../ui/feedback'
import router from '../router'

// API origin for split hosting (EdgeOne Pages static UI + Neon Function API).
// Leave VITE_API_BASE_URL empty to use same-origin relative paths.
export const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL || '').replace(/\/+$/, '')

function buildUrl(path, params) {
  const url = `${API_BASE_URL}/admin${path}`
  if (!params) return url
  const search = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null) search.append(key, String(value))
  }
  const query = search.toString()
  return query ? `${url}?${query}` : url
}

async function request(method, path, { body, params, skipErrorToast = false } = {}) {
  const headers = { Accept: 'application/json' }
  const token = localStorage.getItem('authToken')
  if (token) headers.Authorization = `Bearer ${token}`
  if (body !== undefined) headers['Content-Type'] = 'application/json'

  let response
  try {
    response = await fetch(buildUrl(path, params), {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      cache: 'no-store',
    })
  } catch (networkError) {
    const error = new Error('Network error or server not responding')
    error.isNetworkError = true
    if (!skipErrorToast) {
      toast.error(error.message)
      error.notified = true
    }
    throw error
  }

  const text = await response.text()
  let data = null
  if (text) {
    try {
      data = JSON.parse(text)
    } catch {
      data = text
    }
  }

  if (!response.ok) {
    if (response.status === 401) {
      localStorage.removeItem('authToken')
      if (router.currentRoute.value.name !== 'Login') {
        void router.replace({ name: 'Login' })
      }
      const error = new Error('Unauthorized')
      error.response = { status: response.status, data }
      throw error
    }
    const payload = data && typeof data === 'object' ? data : {}
    const message = payload.detail || payload.error || payload.message || 'Request failed'
    const error = new Error(message)
    error.response = { status: response.status, data }
    if (!skipErrorToast) {
      toast.error(message)
      error.notified = true
    }
    throw error
  }

  return { data, status: response.status, headers: response.headers }
}

const apiClient = {
  get: (path, options) => request('GET', path, options),
  post: (path, body, options) => request('POST', path, { ...options, body }),
  put: (path, body, options) => request('PUT', path, { ...options, body }),
  patch: (path, body, options) => request('PATCH', path, { ...options, body }),
  delete: (path, options) => request('DELETE', path, options),
}

export const login = (username, password) => {
  const payload = {
    username: username,
    password: password
  };
  return apiClient.post('/login', payload, { skipErrorToast: true });
}

export const getAllConfigs = () => {
  return apiClient.get('/proxy-configs')
}

export const createProxyConfig = (data) => {
  return apiClient.post('/proxy-configs', data)
}

export const getKeysForConfig = (configId) => {
  return apiClient.get(`/proxy-configs/${configId}/keys`);
}

export const getModelsForConfig = (configId) => {
  return apiClient.get(`/proxy-configs/${configId}/models`, { skipErrorToast: true });
}

export const addApiKeyToConfig = (configId, keyData) => {
  return apiClient.post(`/proxy-configs/${configId}/keys`, keyData);
}

export const updateApiKeyStatus = (keyId, isActive) => {
  return apiClient.patch(`/keys/${keyId}`, { is_active: isActive });
}

export const deleteApiKey = (keyId) => {
  return apiClient.delete(`/keys/${keyId}`);
}

export const getAppConfig = () => {
  return apiClient.get('/app-config');
}

export const updateProxyConfig = (id, data) => {
  return apiClient.put(`/proxy-configs/${id}`, data);
}

export const updateConfigStatus = (id, isActive) => {
  return apiClient.put(`/proxy-configs/${id}/status`, { is_active: isActive });
}

export const deleteProxyConfig = (id) => {
  return apiClient.delete(`/proxy-configs/${id}`);
}

export const batchImportApiKeys = (configId, data) => {
  return apiClient.post(`/proxy-configs/${configId}/keys/batch`, data);
}

export const clearAllApiKeys = (configId) => {
  return apiClient.delete(`/proxy-configs/${configId}/keys`);
}

export const exportKeysForConfig = (configId, password) => {
  return apiClient.post(`/proxy-configs/${configId}/keys/export`, { password });
}

// --- OAuth MCP accounts ---

export const startElevenLabsOAuth = (slug, label) => {
  return apiClient.post('/oauth/elevenlabs/start', { slug, label });
}

export const getOAuthCredentials = (slug, options = {}) => {
  return apiClient.get('/oauth/elevenlabs/credentials', { ...options, params: { slug } });
}

export const completeElevenLabsOAuth = (url) => {
  return apiClient.post('/oauth/elevenlabs/complete', { url });
}

export const deleteOAuthCredential = (id, configId) => {
  return apiClient.delete(`/oauth/credentials/${id}`, { params: { config_id: configId } });
}

export const getStatusOverview = () => {
  return apiClient.get('/status/overview', { skipErrorToast: true })
}

export const clearStatusCooldowns = (configId = null) => {
  return apiClient.post(
    '/status/cooldowns/clear',
    configId == null ? {} : { config_id: configId },
    { skipErrorToast: true },
  )
}

export const getStatusTraffic = () => {
  return apiClient.get('/status/traffic', { skipErrorToast: true })
}

export const getStatusEvents = (limit = 200) => {
  return apiClient.get('/status/events', { params: { limit }, skipErrorToast: true })
}

export const getStatusLogs = (limit = 200) => {
  return apiClient.get('/status/logs', { params: { limit }, skipErrorToast: true })
}
