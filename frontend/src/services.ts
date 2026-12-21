const env = (import.meta as ImportMeta & { env: Record<string, string | undefined> }).env
const base = env.VITE_API_BASE_URL?.replace(/\/$/, '') ?? ''
const wsBase = env.VITE_WS_URL
const match = (id: string) => `/api/matches/${encodeURIComponent(id)}`

export type UserRole = 'fan' | 'admin'
export type AuthUser = { id: string; email: string; name: string; role: UserRole }
export type AuthResponse = { token: string; user: AuthUser }
export type HealthResponse = { status: string }

async function request<T>(path: string, data?: unknown, accessToken?: string, signal?: AbortSignal): Promise<T> {
  const response = await fetch(`${base}${path}`, {
    method: data === undefined ? 'GET' : 'POST',
    headers: { ...(data === undefined ? {} : { 'Content-Type': 'application/json' }), ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}) },
    body: data === undefined ? undefined : JSON.stringify(data), signal,
  })
  if (!response.ok) {
    let message = `Request failed (${response.status}).`
    try {
      const payload = (await response.json()) as { error?: unknown }
      if (typeof payload.error === 'string' && payload.error.trim()) {
        message = payload.error
      }
    } catch { /* Keep the HTTP status message when the body is not JSON. */ }
    throw new Error(message)
  }
  return response.json() as Promise<T>
}

// Uses same-origin /api requests by default (or VITE_API_BASE_URL when set).
// Pass a Supabase access token to protected Express endpoints.
// The API verifies the token and enforces authorization (including admin roles).
export const api = {
  health: (signal?: AbortSignal) => request<HealthResponse>('/api/health', undefined, undefined, signal),
  signup: (name: string, email: string, password: string) => request<AuthResponse>('/api/auth/signup', { name, email, password }),
  login: (email: string, password: string) => request<AuthResponse>('/api/auth/login', { email, password }),
  matches: () => request('/api/matches'),
  balls: (id: string, since = 0) => request(`${match(id)}/balls?${new URLSearchParams({ since: String(since) })}`),
  prediction: (id: string, innings: number, over: number, bucket: '0-5' | '6-10' | '11+', token: string) => request(`${match(id)}/predictions`, { innings, over, bucket }, token),
  leaderboard: (id: string) => request(`${match(id)}/leaderboard`),
  chat: (id: string, message: string, token: string) => request(`${match(id)}/chat`, { text: message }, token),
  ask: (id: string, question: string, token?: string) => request(`${match(id)}/ask`, { question }, token),
  simulate: (id: string, action: 'start' | 'stop', token: string) => {
    if (!token) throw new Error('An authenticated session is required.')
    return request(`${match(id)}/simulate`, { action }, token)
  },
  connect: (matchId: string, since = 0) => {
    if (!wsBase) throw new Error('No WebSocket URL is configured.')
    const url = new URL(wsBase)
    url.searchParams.set('matchId', matchId)
    url.searchParams.set('since', String(since))
    return new WebSocket(url)
  },
}
