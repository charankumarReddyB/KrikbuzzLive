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
  entries: Array<[string, string]>
  exp: number
}

function sealPkceEntries(entries: Array<[string, string]>, secret: string): string {
  const key = crypto.createHash('sha256').update(secret).digest()
  const iv = crypto.randomBytes(12)
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv)
  const payload: SealedPkcePayload = { entries, exp: Date.now() + PKCE_TTL_MS }
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(payload), 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()
  return Buffer.concat([iv, tag, encrypted]).toString('base64url')
}

function unsealPkceEntries(token: string, secret: string): Array<[string, string]> {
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

  if (!parsed || typeof parsed.exp !== 'number' || parsed.exp < Date.now() || !Array.isArray(parsed.entries)) {
    throw new AppError(400, 'Google OAuth session expired. Please try signing in again.')
  }
  return parsed.entries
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

export function createSupabaseAuthService(config: SupabaseConfig): AuthService {
  const adminClient: SupabaseClient = createClient(
    config.supabaseUrl,
    config.supabaseServiceRoleKey,
    CLIENT_AUTH_OPTIONS,
  )

  // Create a fresh stateless anon client per auth operation so sessions never leak across requests.
  const createAuthClient = (): SupabaseClient =>
    createClient(config.supabaseUrl, config.supabaseAnonKey, CLIENT_AUTH_OPTIONS)

  const createPkceClient = (seedEntries: Array<[string, string]> = []): { client: SupabaseClient; storage: Map<string, string> } => {
    const storage = new Map<string, string>(seedEntries)
    const client = createClient(config.supabaseUrl, config.supabaseAnonKey, {
      auth: {
        flowType: 'pkce',
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
        storage: {
          getItem: (k: string) => storage.get(k) ?? null,
          setItem: (k: string, v: string) => {
            storage.set(k, v)
          },
          removeItem: (k: string) => {
            storage.delete(k)
          },
        },
      },
    })
    return { client, storage }
  }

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

      // Always assign 'fan' server-side; clients can never pick their own role.
      const { error: profileError } = await adminClient.from('profiles').insert({
        id: userId,
        name,
        role: 'fan',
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
          role: 'fan',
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
        throw new AppError(401, 'User profile not found.')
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
      const { client, storage } = createPkceClient()
      const { data, error } = await client.auth.signInWithOAuth({
        provider: 'google',
        options: {
          redirectTo,
          skipBrowserRedirect: true,
        },
      })

      if (error || !data?.url) {
        console.error('Failed to start Google OAuth:', error?.message ?? 'No authorization URL returned')
        throw new AppError(502, error?.message || 'Unable to start Google sign-in.')
      }

      const pkceToken = sealPkceEntries(Array.from(storage.entries()), config.supabaseServiceRoleKey)
      return { url: data.url, pkceToken }
    },

    async exchangeGoogleOAuth({ code, pkceToken, flowId }: GoogleOAuthExchangeInput): Promise<AuthResult> {
      const entries = unsealPkceEntries(pkceToken, config.supabaseServiceRoleKey)
      const { client } = createPkceClient(entries)
      const { data, error } = await client.auth.exchangeCodeForSession(
        code,
        flowId ? ({ flowId } as unknown as Parameters<typeof client.auth.exchangeCodeForSession>[1]) : undefined,
      )

      if (error || !data.session?.access_token || !data.user) {
        throw new AppError(401, error?.message || 'Google sign-in could not be verified.')
      }

      const userId = data.user.id
      const email = data.user.email ?? ''
      let profile = await readProfile(userId)

      if (!profile) {
        const displayName = extractOAuthName(
          email,
          (data.user.user_metadata ?? undefined) as Record<string, unknown> | undefined,
        )
        const { error: insertError } = await adminClient.from('profiles').insert({
          id: userId,
          name: displayName,
          role: 'fan',
        })
        if (insertError) {
          profile = await readProfile(userId)
          if (!profile) {
            console.error('Failed to create profile for Google user:', insertError.message)
            throw new AppError(500, 'Failed to create user profile.')
          }
        } else {
          profile = { id: userId, name: displayName, role: 'fan' }
        }
      }

      if (!isRole(profile.role)) {
        throw new AppError(401, 'User profile role is invalid.')
      }

      return {
        token: data.session.access_token,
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
