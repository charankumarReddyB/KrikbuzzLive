import type { IncomingMessage } from 'node:http'

function normalizeOriginUrl(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) {
    throw new Error('Empty origin entry is not allowed.')
  }
  if (trimmed === '*') {
    throw new Error('Wildcard "*" is not allowed in FRONTEND_ORIGIN.')
  }
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new Error(`Invalid origin URL in FRONTEND_ORIGIN: ${trimmed}`)
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Origin protocol must be http or https in FRONTEND_ORIGIN: ${trimmed}`)
  }
  if (parsed.origin === 'null') {
    throw new Error(`Null origin is not allowed in FRONTEND_ORIGIN: ${trimmed}`)
  }
  return parsed.origin
}

export function parseAllowedOrigins(raw: string | undefined): string[] {
  if (!raw || !raw.trim()) return []
  const entries = raw
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
  return Array.from(new Set(entries.map(normalizeOriginUrl)))
}

export function normalizeIncomingOrigin(raw: string | string[] | undefined): string | null {
  const value = Array.isArray(raw) ? raw[0] : raw
  if (!value) return null
  const trimmed = value.trim()
  if (!trimmed || trimmed === 'null') return null
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
    if (parsed.origin === 'null') return null
    return parsed.origin
  } catch {
    return null
  }
}

export function isSameOriginRequest(
  normalizedOrigin: string,
  req: Pick<IncomingMessage, 'headers'> & { protocol?: string },
): boolean {
  const hostHeader = req.headers['x-forwarded-host'] ?? req.headers.host
  const rawHost = Array.isArray(hostHeader) ? hostHeader[0] : hostHeader
  const host = rawHost?.split(',')[0]?.trim()
  if (!host) return false

  const forwardedProto = req.headers['x-forwarded-proto']
  const rawProto = Array.isArray(forwardedProto) ? forwardedProto[0] : forwardedProto
  const proto = rawProto?.split(',')[0]?.trim() || req.protocol || 'http'

  try {
    const requestOrigin = new URL(`${proto}://${host}`).origin
    return requestOrigin === normalizedOrigin
  } catch {
    return false
  }
}

export interface OriginVerdict {
  hasOrigin: boolean
  allowed: boolean
  origin: string | null
}

export function validateRequestOrigin(
  rawOrigin: string | string[] | undefined,
  allowedOrigins: readonly string[],
  req?: Pick<IncomingMessage, 'headers'> & { protocol?: string },
): OriginVerdict {
  const hasOrigin = Array.isArray(rawOrigin) ? rawOrigin.length > 0 : Boolean(rawOrigin?.trim())
  if (!hasOrigin) {
    return { hasOrigin: false, allowed: true, origin: null }
  }

  const origin = normalizeIncomingOrigin(rawOrigin)
  if (!origin) {
    return { hasOrigin: true, allowed: false, origin: null }
  }

  if (allowedOrigins.includes(origin)) {
    return { hasOrigin: true, allowed: true, origin }
  }

  if (req && isSameOriginRequest(origin, req)) {
    return { hasOrigin: true, allowed: true, origin }
  }

  return { hasOrigin: true, allowed: false, origin }
}
