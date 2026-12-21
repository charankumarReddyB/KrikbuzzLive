import path from 'node:path'
import { fileURLToPath } from 'node:url'
import dotenv from 'dotenv'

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
  cricketApiKey?: string
  cricketCacheTtlMs: number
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

  const rawCacheTtl = process.env.CRICKET_CACHE_TTL_MS?.trim() || '90000'
  const cricketCacheTtlMs = Number(rawCacheTtl)
  if (!Number.isInteger(cricketCacheTtlMs) || cricketCacheTtlMs < 1000) {
    throw new Error(`Invalid CRICKET_CACHE_TTL_MS environment variable: ${rawCacheTtl}`)
  }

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
    cricketApiKey: process.env.CRICKET_API_KEY?.trim() || undefined,
    cricketCacheTtlMs,
  }
}
