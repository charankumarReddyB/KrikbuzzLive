import crypto from 'node:crypto'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import {
  AppError,
  type AuthResult,
  type AuthService,
  type AuthUser,
  type GoogleOAuthExchangeInput,
  type GoogleOAuthStartResult,
  type Role,
} from './types.js'

export interface SupabaseConfig {
  supabaseUrl: string
  supabaseAnonKey: string
  supabaseServiceRoleKey: string
  adminEmails?: readonly string[]
}

interface ProfileRow {
  id: string
  name: string
  role: string
}

const CLIENT_AUTH_OPTIONS = {
  auth: {
    persistSession: false,
    autoRefreshToken: false,
    detectSessionInUrl: false,
  },
} as const

function isRole(value: unknown): value is Role {
  return value === 'fan' || value === 'admin'
}

function isDuplicateEmailError(message: string, status?: number): boolean {
  const normalized = message.toLowerCase()
  return (
    status === 422 ||
    normalized.includes('already been registered') ||
    normalized.includes('already exists') ||
    normalized.includes('email_exists')
  )
}

const PKCE_TTL_MS = 10 * 60_000

interface SealedPkcePayload {
  codeVerifier: string
  exp: number
}

function sealPkceVerifier(codeVerifier: string, secret: string): string {
  const key = crypto.createHash('sha256').update(secret).digest()
  const iv = crypto.randomBytes(12)
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv)
  const payload: SealedPkcePayload = { codeVerifier, exp: Date.now() + PKCE_TTL_MS }
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(payload), 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()
  return Buffer.concat([iv, tag, encrypted]).toString('base64url')
}

function unsealPkceVerifier(token: string, secret: string): string {
  let raw: Buffer
  try {
    raw = Buffer.from(token, 'base64url')
    if (raw.length < 29) throw new Error('Too short')
  } catch {
    throw new AppError(400, 'Invalid Google OAuth session token. Please try signing in again.')
  }
  const iv = raw.subarray(0, 12)
  const tag = raw.subarray(12, 28)
  const encrypted = raw.subarray(28)
  const key = crypto.createHash('sha256').update(secret).digest()

  let parsed: SealedPkcePayload
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv)
    decipher.setAuthTag(tag)
    const decrypted = Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8')
    parsed = JSON.parse(decrypted) as SealedPkcePayload
  } catch {
    throw new AppError(400, 'Google OAuth session expired or invalid. Please try again.')
  }

  if (
    !parsed ||
    typeof parsed.exp !== 'number' ||
    parsed.exp < Date.now() ||
    typeof parsed.codeVerifier !== 'string' ||
    parsed.codeVerifier.length < 32
  ) {
    throw new AppError(400, 'Google OAuth session expired. Please try signing in again.')
  }
  return parsed.codeVerifier
}

function extractOAuthName(email: string, userMetadata: Record<string, unknown> | undefined): string {
  const candidates = [userMetadata?.full_name, userMetadata?.name, email.split('@')[0], 'Cricket Fan']
  for (const item of candidates) {
    if (typeof item === 'string' && item.trim()) {
      return item.trim().slice(0, 50)
    }
  }
  return 'Cricket Fan'
}

function isSupabaseEmailVerified(user: {
  email_confirmed_at?: string | null
  confirmed_at?: string | null
  user_metadata?: Record<string, unknown>
}): boolean {
  if (user.user_metadata?.email_verified === false) {
    return false
  }
  return Boolean(
    (typeof user.email_confirmed_at === 'string' && user.email_confirmed_at.trim().length > 0) ||
      (typeof user.confirmed_at === 'string' && user.confirmed_at.trim().length > 0),
  )
}

export function createSupabaseAuthService(config: SupabaseConfig): AuthService {
  const adminClient: SupabaseClient = createClient(
    config.supabaseUrl,
    config.supabaseServiceRoleKey,
    CLIENT_AUTH_OPTIONS,
  )
  const adminEmailSet = new Set(
    (config.adminEmails ?? []).map((email) => email.trim().toLowerCase()).filter(Boolean),
  )

  function resolveSignupRole(email: string, emailVerified: boolean): Role {
    if (!emailVerified) return 'fan'
    const normalized = email.trim().toLowerCase()
    return normalized && adminEmailSet.has(normalized) ? 'admin' : 'fan'
  }

  // Create a fresh stateless anon client per auth operation so sessions never leak across requests.
  const createAuthClient = (): SupabaseClient =>
    createClient(config.supabaseUrl, config.supabaseAnonKey, CLIENT_AUTH_OPTIONS)

  async function readProfile(userId: string): Promise<ProfileRow | null> {
    const { data, error } = await adminClient
      .from('profiles')
      .select('id, name, role')
      .eq('id', userId)
      .maybeSingle<ProfileRow>()

    if (error) {
      console.error('Failed to read user profile:', error.message)
      throw new AppError(500, 'Failed to read user profile.')
    }

    return data
  }

  return {
    async signup({ email, password, name }): Promise<AuthResult> {
      const { data: created, error: createError } = await adminClient.auth.admin.createUser({
        email,
        password,
        email_confirm: true,
      })

      if (createError || !created.user) {
        const message = createError?.message ?? 'Failed to create user.'
        if (isDuplicateEmailError(message, createError?.status)) {
          throw new AppError(409, 'An account with this email already exists.')
        }
        console.error('Supabase createUser failed:', message)
        throw new AppError(400, message)
      }

      const userId = created.user.id
      const normalizedEmail = (created.user.email ?? email).trim().toLowerCase()
      const assignedRole = resolveSignupRole(
        normalizedEmail,
        isSupabaseEmailVerified(created.user),
      )

      // Role is decided strictly on the server (ADMIN_EMAILS backup or SQL promotion); client roles are ignored.
      const { error: profileError } = await adminClient.from('profiles').insert({
        id: userId,
        name,
        role: assignedRole,
      })

      if (profileError) {
        console.error('Failed to insert profile, rolling back auth user:', profileError.message)
        const { error: rollbackError } = await adminClient.auth.admin.deleteUser(userId)
        if (rollbackError) {
          console.error('Failed to roll back auth user:', rollbackError.message)
        }
        throw new AppError(500, 'Failed to create user profile.')
      }

      const authClient = createAuthClient()
      const { data: signInData, error: signInError } = await authClient.auth.signInWithPassword({
        email,
        password,
      })

      if (signInError || !signInData.session?.access_token) {
        console.error('Post-signup sign-in failed:', signInError?.message ?? 'No session returned')
        throw new AppError(500, 'Account created, but automatic sign-in failed. Please sign in.')
      }

      return {
        token: signInData.session.access_token,
        user: {
          id: userId,
          email: created.user.email ?? email,
          name,
          role: assignedRole,
        },
      }
    },

    async login({ email, password }): Promise<AuthResult> {
      const authClient = createAuthClient()
      const { data, error } = await authClient.auth.signInWithPassword({ email, password })

      if (error || !data.session?.access_token || !data.user) {
        throw new AppError(401, 'Invalid email or password.')
      }

      const profile = await readProfile(data.user.id)
      if (!profile || !isRole(profile.role)) {
        throw new AppError(401, 'Invalid email or password.')
      }

      return {
        token: data.session.access_token,
        user: {
          id: profile.id,
          email: data.user.email ?? email,
          name: profile.name,
          role: profile.role,
        },
      }
    },

    async verifyToken(token: string): Promise<AuthUser | null> {
      const authClient = createAuthClient()
      const { data, error } = await authClient.auth.getUser(token)

      if (error || !data.user) {
        return null
      }

      const profile = await readProfile(data.user.id)
      if (!profile || !isRole(profile.role)) {
        return null
      }

      return {
        id: profile.id,
        email: data.user.email ?? '',
        name: profile.name,
        role: profile.role,
      }
    },

    async startGoogleOAuth(redirectTo: string): Promise<GoogleOAuthStartResult> {
      const codeVerifier = crypto.randomBytes(48).toString('base64url')
      const codeChallenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url')
      const base = config.supabaseUrl.replace(/\/$/, '')
      const url = new URL(`${base}/auth/v1/authorize`)
      url.searchParams.set('provider', 'google')
      url.searchParams.set('redirect_to', redirectTo)
      url.searchParams.set('code_challenge', codeChallenge)
      url.searchParams.set('code_challenge_method', 's256')

      const pkceToken = sealPkceVerifier(codeVerifier, config.supabaseServiceRoleKey)
      return { url: url.toString(), pkceToken }
    },

    async exchangeGoogleOAuth({ code, pkceToken }: GoogleOAuthExchangeInput): Promise<AuthResult> {
      const codeVerifier = unsealPkceVerifier(pkceToken, config.supabaseServiceRoleKey)
      const base = config.supabaseUrl.replace(/\/$/, '')

      const tokenRes = await fetch(`${base}/auth/v1/token?grant_type=pkce`, {
        method: 'POST',
        headers: {
          apikey: config.supabaseAnonKey,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          auth_code: code,
          code_verifier: codeVerifier,
        }),
      })

      const tokenPayload = (await tokenRes.json().catch(() => null)) as {
        access_token?: string
        error?: string
        error_description?: string
        msg?: string
        user?: {
          id?: string
          email?: string
          email_confirmed_at?: string | null
          confirmed_at?: string | null
          user_metadata?: Record<string, unknown>
        }
      } | null

      if (!tokenRes.ok || !tokenPayload?.access_token || !tokenPayload.user?.id) {
        const message =
          tokenPayload?.error_description ||
          tokenPayload?.msg ||
          tokenPayload?.error ||
          'Google sign-in could not be verified.'
        throw new AppError(401, message)
      }

      const userId = tokenPayload.user.id
      const email = tokenPayload.user.email ?? ''
      let profile = await readProfile(userId)

      if (!profile) {
        const displayName = extractOAuthName(email, tokenPayload.user.user_metadata)
        const assignedRole = resolveSignupRole(
          email,
          isSupabaseEmailVerified(tokenPayload.user),
        )
        const { error: insertError } = await adminClient.from('profiles').insert({
          id: userId,
          name: displayName,
          role: assignedRole,
        })
        if (insertError) {
          profile = await readProfile(userId)
          if (!profile) {
            console.error('Failed to create profile for Google user:', insertError.message)
            throw new AppError(500, 'Failed to create user profile.')
          }
        } else {
          profile = { id: userId, name: displayName, role: assignedRole }
        }
      }

      if (!isRole(profile.role)) {
        throw new AppError(401, 'User profile role is invalid.')
      }

      return {
        token: tokenPayload.access_token,
        user: {
          id: profile.id,
          email,
          name: profile.name,
          role: profile.role,
        },
      }
    },
  }
}
