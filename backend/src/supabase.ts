import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { AppError, type AuthResult, type AuthService, type AuthUser, type Role } from './types.js'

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

export function createSupabaseAuthService(config: SupabaseConfig): AuthService {
  const adminClient: SupabaseClient = createClient(
    config.supabaseUrl,
    config.supabaseServiceRoleKey,
    CLIENT_AUTH_OPTIONS,
  )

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
  }
}
