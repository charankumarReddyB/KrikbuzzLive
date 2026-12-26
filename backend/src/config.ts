import path from 'node:path'
import { fileURLToPath } from 'node:url'
import dotenv from 'dotenv'
import { parseAllowedOrigins } from './origins.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
dotenv.config({ path: path.resolve(__dirname, '../.env') })

export interface AppConfig {
  port: number
  supabaseUrl: string
  supabaseAnonKey: string
  supabaseServiceRoleKey: string
  simulatorEnabled: boolean
  groqApiKey?: string
  geminiApiKey?: string
  groqModel: string
  geminiModel: string
  commentaryDailyCap: number
  summaryDailyCap: number
  cricketApiKey?: string
  cricketApiKeys: string[]
  cricketCacheTtlMs: number
  cricketDailyCap: number
  frontendOrigins: string[]
  adminEmails: string[]
  redisUrl?: string
  demoRetentionCycles: number
}

export function parseEmailList(raw: string | undefined): string[] {
  if (!raw) return []
  return Array.from(
    new Set(
      raw
        .split(',')
        .map((email) => email.trim().toLowerCase())
        .filter(Boolean),
    ),
  )
}

export function warnIfTooManyAdminEmails(
  adminEmails: readonly string[],
  warnFn: (message: string) => void = console.warn,
): boolean {
  if (adminEmails.length <= 3) return false
  warnFn(
    `Security warning: ADMIN_EMAILS has ${adminEmails.length} addresses configured (>3). List only addresses you own and create admin accounts first.`,
  )
  return true
}

function readRequiredEnv(name: string): string {
  const value = process.env[name]?.trim()
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`)
  }
  return value
}

export function parseBooleanEnv(name: string, defaultValue: boolean, env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = env[name]?.trim().toLowerCase()
  if (!raw) return defaultValue
  if (raw === 'true' || raw === '1' || raw === 'yes') return true
  if (raw === 'false' || raw === '0' || raw === 'no') return false
  throw new Error(`Invalid boolean environment variable ${name}: ${env[name]}`)
}

export function parseDemoRetentionCycles(
  raw: string | undefined,
  defaultValue = 4,
): number {
  const trimmed = raw?.trim()
  if (!trimmed) return defaultValue
  const parsed = Number(trimmed)
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new Error(`Invalid DEMO_RETENTION_CYCLES environment variable (must be integer >= 1): ${raw}`)
  }
  return parsed
}

export function loadConfig(): AppConfig {
  const rawPort = process.env.PORT?.trim() || '4000'
  const port = Number(rawPort)
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid PORT environment variable: ${rawPort}`)
  }

  const rawCap = process.env.COMMENTARY_DAILY_CAP?.trim() || '30'
  const commentaryDailyCap = Number(rawCap)
  if (!Number.isInteger(commentaryDailyCap) || commentaryDailyCap < 0) {
    throw new Error(`Invalid COMMENTARY_DAILY_CAP environment variable: ${rawCap}`)
  }

  const rawSummaryCap = process.env.SUMMARY_DAILY_CAP?.trim() || '10'
  const summaryDailyCap = Number(rawSummaryCap)
  if (!Number.isInteger(summaryDailyCap) || summaryDailyCap < 0) {
    throw new Error(`Invalid SUMMARY_DAILY_CAP environment variable: ${rawSummaryCap}`)
  }

  const rawCacheTtl = process.env.CRICKET_CACHE_TTL_MS?.trim() || '180000'
  const cricketCacheTtlMs = Number(rawCacheTtl)
  if (!Number.isInteger(cricketCacheTtlMs) || cricketCacheTtlMs < 1000) {
    throw new Error(`Invalid CRICKET_CACHE_TTL_MS environment variable: ${rawCacheTtl}`)
  }

  const rawCricketCap = process.env.CRICKET_DAILY_CAP?.trim() || '80'
  const cricketDailyCap = Number(rawCricketCap)
  if (!Number.isInteger(cricketDailyCap) || cricketDailyCap < 0 || cricketDailyCap >= 100) {
    throw new Error(`Invalid CRICKET_DAILY_CAP environment variable (must be 0..99): ${rawCricketCap}`)
  }

  const cricketApiKeys = Array.from(
    new Set(
      [
        process.env.CRICKET_API_KEY,
        process.env.CRICKET_API_KEY_FALLBACK,
        ...(process.env.CRICKET_API_KEYS?.split(',') ?? []),
      ]
        .map((k) => k?.trim())
        .filter((k): k is string => Boolean(k)),
    ),
  )

  return {
    port,
    supabaseUrl: readRequiredEnv('SUPABASE_URL'),
    supabaseAnonKey: readRequiredEnv('SUPABASE_ANON_KEY'),
    supabaseServiceRoleKey: readRequiredEnv('SUPABASE_SERVICE_ROLE_KEY'),
    simulatorEnabled: parseBooleanEnv('SIMULATOR_ENABLED', true),
    groqApiKey: process.env.GROQ_API_KEY?.trim() || undefined,
    geminiApiKey: process.env.GEMINI_API_KEY?.trim() || undefined,
    groqModel: process.env.GROQ_MODEL?.trim() || 'openai/gpt-oss-20b',
    geminiModel: process.env.GEMINI_MODEL?.trim() || 'gemini-3.5-flash-lite',
    commentaryDailyCap,
    summaryDailyCap,
    cricketApiKey: cricketApiKeys[0],
    cricketApiKeys,
    cricketCacheTtlMs,
    cricketDailyCap,
    frontendOrigins: parseAllowedOrigins(process.env.FRONTEND_ORIGIN),
    adminEmails: parseEmailList(process.env.ADMIN_EMAILS),
    redisUrl: process.env.REDIS_URL?.trim() || undefined,
    demoRetentionCycles: parseDemoRetentionCycles(process.env.DEMO_RETENTION_CYCLES, 4),
  }
}
