import type { ExternalFeedMeta, FeedConnectionState, InningsScoreLine, MatchSummary } from '../types.js'

interface CricApiScoreItem {
  r?: number
  w?: number
  o?: number | string
  inning?: string
}

interface CricApiMatchItem {
  id?: string
  name?: string
  matchType?: string
  status?: string
  venue?: string
  date?: string
  teams?: string[]
  teamInfo?: Array<{ name?: string; shortname?: string }>
  score?: CricApiScoreItem[]
  matchStarted?: boolean
  matchEnded?: boolean
}

export interface CricScoreItem {
  id?: string
  dateTimeGMT?: string
  matchType?: string
  status?: string
  ms?: 'live' | 'fixture' | 'result' | string
  t1?: string
  t2?: string
  t1s?: string
  t2s?: string
  series?: string
}

export interface LiveCricketFeedOptions {
  apiKey?: string
  apiKeys?: string[]
  cacheTtlMs?: number
  minRefreshIntervalMs?: number
  dailyCap?: number
  timeoutMs?: number
  fetchFn?: typeof fetch
  now?: () => number
  endpoint?: 'cricScore' | 'currentMatches'
}

export interface LiveCricketFeed {
  getMatches(options?: { forceRefresh?: boolean }): Promise<MatchSummary[]>
  getCachedMatches(): MatchSummary[]
  hasMatch(matchId: string): boolean
  getMeta(): ExternalFeedMeta
}

const KNOWN_CODES: Record<string, string> = {
  india: 'IND',
  australia: 'AUS',
  england: 'ENG',
  'south africa': 'SA',
  'new zealand': 'NZ',
  pakistan: 'PAK',
  'sri lanka': 'SL',
  'west indies': 'WI',
  bangladesh: 'BAN',
  afghanistan: 'AFG',
  ireland: 'IRE',
  zimbabwe: 'ZIM',
  scotland: 'SCO',
  netherlands: 'NED',
  usa: 'USA',
  'united states': 'USA',
  nepal: 'NEP',
  oman: 'OMA',
  namibia: 'NAM',
  uae: 'UAE',
  'united arab emirates': 'UAE',
}

function parseTeamLabel(raw: string): { name: string; embeddedCode?: string } {
  const match = raw.trim().match(/^(.*?)\s*\[([A-Za-z0-9-]+)\]\s*$/)
  if (!match) return { name: raw.trim() }
  return {
    name: match[1].trim() || raw.trim(),
    embeddedCode: match[2].trim().toUpperCase().slice(0, 6),
  }
}

function toTeamCode(name: string, shortname?: string): string {
  if (shortname && shortname.trim()) {
    return shortname.trim().toUpperCase().slice(0, 6)
  }
  const normalized = name.trim().toLowerCase()
  if (KNOWN_CODES[normalized]) return KNOWN_CODES[normalized]
  const words = name.trim().split(/\s+/).filter(Boolean)
  if (words.length >= 2) {
    return words
      .slice(0, 3)
      .map((w) => w[0])
      .join('')
      .toUpperCase()
  }
  return name.trim().slice(0, 3).toUpperCase() || 'TBA'
}

function parseScoreText(inning: string, scoreText?: string): InningsScoreLine | null {
  const trimmed = scoreText?.trim()
  if (!trimmed) return null
  const match = trimmed.match(/(\d+)\s*\/\s*(\d+)\s*(?:\(([^)]+)\))?/)
  if (!match) return null
  return {
    inning,
    runs: Number(match[1]),
    wickets: Number(match[2]),
    overs: match[3]?.trim() || '0',
  }
}

export function mapCricScoreMatch(raw: CricScoreItem): MatchSummary | null {
  if (!raw.id || (!raw.t1 && !raw.t2)) return null

  const teamA = parseTeamLabel(raw.t1 ?? 'Team A')
  const teamB = parseTeamLabel(raw.t2 ?? 'Team B')
  const codeA = toTeamCode(teamA.name, teamA.embeddedCode)
  const codeB = toTeamCode(teamB.name, teamB.embeddedCode)

  const type: MatchSummary['type'] =
    raw.ms === 'live' ? 'Live' : raw.ms === 'result' ? 'Result' : 'Upcoming'

  const sa = raw.t1s?.trim() || (type === 'Upcoming' ? '' : '—')
  const sb = raw.t2s?.trim() || (type === 'Upcoming' ? '' : '—')

  const inningsScores: InningsScoreLine[] = []
  const lineA = parseScoreText(teamA.name, raw.t1s)
  const lineB = parseScoreText(teamB.name, raw.t2s)
  if (lineA) inningsScores.push(lineA)
  if (lineB) inningsScores.push(lineB)

  const formatPrefix = raw.matchType ? `${raw.matchType.toUpperCase()} · ` : ''
  const seriesLabel = raw.series?.trim() || `${teamA.name} vs ${teamB.name}`

  return {
    id: raw.id,
    type,
    event: `${formatPrefix}${seriesLabel}`,
    venue: raw.series?.trim() || 'International / Domestic Fixture',
    a: codeA,
    b: codeB,
    teamAName: teamA.name,
    teamBName: teamB.name,
    sa,
    sb,
    status: raw.status?.trim() || (type === 'Upcoming' ? raw.dateTimeGMT || 'Scheduled' : 'In progress'),
    latestSeq: 0,
    currentCycle: 1,
    source: 'live-api',
    ...(inningsScores.length > 0 ? { inningsScores } : {}),
  }
}

function extractInningTeam(inningLabel: string): string {
  return inningLabel
    .replace(/\s+inning\s*\d*.*$/i, '')
    .split(',')[0]
    .trim()
    .toLowerCase()
}

function formatTeamScore(scores: CricApiScoreItem[], teamName: string, otherTeamName: string): string {
  const lower = teamName.trim().toLowerCase()
  const other = otherTeamName.trim().toLowerCase()
  const matching = scores.filter((s) => {
    const label = s.inning ?? ''
    const primaryTeam = extractInningTeam(label)
    if (primaryTeam === lower) return true
    if (primaryTeam && primaryTeam === other) return false
    return label.toLowerCase().includes(lower) && !label.toLowerCase().includes(other)
  })
  if (matching.length === 0) return ''
  return matching
    .map((s) => `${s.r ?? 0}/${s.w ?? 0} (${s.o ?? 0})`)
    .join(' & ')
}

export function mapCricApiMatch(raw: CricApiMatchItem): MatchSummary | null {
  if (!raw.id || !raw.name) return null

  const teamAName = raw.teams?.[0] ?? raw.teamInfo?.[0]?.name ?? 'Team A'
  const teamBName = raw.teams?.[1] ?? raw.teamInfo?.[1]?.name ?? 'Team B'
  const shortA = raw.teamInfo?.find((t) => t.name === teamAName)?.shortname ?? raw.teamInfo?.[0]?.shortname
  const shortB = raw.teamInfo?.find((t) => t.name === teamBName)?.shortname ?? raw.teamInfo?.[1]?.shortname

  const codeA = toTeamCode(teamAName, shortA)
  const codeB = toTeamCode(teamBName, shortB)

  const rawScores = Array.isArray(raw.score) ? raw.score : []
  let sa = formatTeamScore(rawScores, teamAName, teamBName)
  let sb = formatTeamScore(rawScores, teamBName, teamAName)

  // Fallback if inning string doesn't contain full team name
  if (!sa && !sb && rawScores.length > 0) {
    if (rawScores[0]) sa = `${rawScores[0].r ?? 0}/${rawScores[0].w ?? 0} (${rawScores[0].o ?? 0})`
    if (rawScores[1]) sb = `${rawScores[1].r ?? 0}/${rawScores[1].w ?? 0} (${rawScores[1].o ?? 0})`
  }

  const inningsScores: InningsScoreLine[] = rawScores.map((s, idx) => ({
    inning: s.inning?.trim() || `Innings ${idx + 1}`,
    runs: Number(s.r ?? 0),
    wickets: Number(s.w ?? 0),
    overs: String(s.o ?? '0'),
  }))

  const type: MatchSummary['type'] = raw.matchEnded
    ? 'Result'
    : raw.matchStarted
      ? 'Live'
      : 'Upcoming'

  const formatPrefix = raw.matchType ? `${raw.matchType.toUpperCase()} · ` : ''

  return {
    id: raw.id,
    type,
    event: `${formatPrefix}${raw.name}`,
    venue: raw.venue?.trim() || 'Venue TBA',
    a: codeA,
    b: codeB,
    teamAName,
    teamBName,
    sa: sa || (type === 'Upcoming' ? '' : '—'),
    sb: sb || (type === 'Upcoming' ? '' : '—'),
    status: raw.status?.trim() || (type === 'Upcoming' ? raw.date || 'Scheduled' : 'In progress'),
    latestSeq: 0,
    currentCycle: 1,
    source: 'live-api',
    inningsScores,
  }
}

function isCricScoreItem(item: CricApiMatchItem | CricScoreItem): item is CricScoreItem {
  return 'ms' in item || 't1' in item || 't2' in item
}

function selectFeaturedMatches(matches: MatchSummary[], limit = 12): MatchSummary[] {
  const live = matches.filter((m) => m.type === 'Live')
  const upcoming = matches.filter((m) => m.type === 'Upcoming')
  const results = matches.filter((m) => m.type === 'Result')

  const picked: MatchSummary[] = [...live.slice(0, limit)]
  const remaining = limit - picked.length
  if (remaining <= 0) return picked

  // Keep both Upcoming and Result represented when Live doesn't fill the strip.
  const upcomingTarget = Math.min(upcoming.length, Math.max(4, remaining - Math.min(results.length, 4)))
  picked.push(...upcoming.slice(0, upcomingTarget))

  const afterUpcoming = limit - picked.length
  if (afterUpcoming > 0) {
    picked.push(...results.slice(0, afterUpcoming))
  }

  const stillRemaining = limit - picked.length
  if (stillRemaining > 0 && upcoming.length > upcomingTarget) {
    picked.push(...upcoming.slice(upcomingTarget, upcomingTarget + stillRemaining))
  }

  return picked
}

interface ApiKeySlot {
  key: string
  cooldownUntil: number
}

export function createLiveCricketFeed({
  apiKey,
  apiKeys,
  cacheTtlMs = 180_000,
  minRefreshIntervalMs = 30_000,
  dailyCap = 80,
  timeoutMs = 12_000,
  fetchFn = fetch,
  now = () => Date.now(),
  endpoint = 'cricScore',
}: LiveCricketFeedOptions = {}): LiveCricketFeed {
  const path = endpoint === 'currentMatches' ? 'currentMatches' : 'cricScore'
  const effectiveDailyCap = Math.max(0, Math.min(99, dailyCap))
  const keyList = Array.from(
    new Set([...(apiKeys ?? []), ...(apiKey ? [apiKey] : [])].map((k) => k.trim()).filter(Boolean)),
  )
  const keySlots: ApiKeySlot[] = keyList.map((key) => ({ key, cooldownUntil: -Infinity }))
  let activeKeyIndex = 0

  let cachedMatches: MatchSummary[] = []
  let cacheExpiresAt = -Infinity
  let lastFetchAttemptAt = -Infinity
  let lastSuccessAt: number | null = null
  let nextAllowedFetchAt = -Infinity
  let consecutiveFailures = 0
  let rateLimited = false
  let quotaExhausted = false
  let lastError: string | undefined
  let hitsToday: number | undefined
  let hitsLimit: number | undefined
  let callsDayUtc = new Date(now()).toISOString().slice(0, 10)
  let callsToday = 0
  let inFlight: Promise<MatchSummary[]> | null = null

  function syncUtcDay(currentMs: number): void {
    const todayKey = new Date(currentMs).toISOString().slice(0, 10)
    if (todayKey !== callsDayUtc) {
      callsDayUtc = todayKey
      callsToday = 0
      hitsToday = undefined
      quotaExhausted = false
      rateLimited = false
      lastError = undefined
      nextAllowedFetchAt = -Infinity
      for (const slot of keySlots) {
        slot.cooldownUntil = -Infinity
      }
    }
  }

  function isQuotaError(reason: string): boolean {
    return /block|limit|quota|exceed|too many/i.test(reason)
  }

  function msUntilNextUtcReset(currentMs: number): number {
    const d = new Date(currentMs)
    const nextMidnightUtc = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1, 0, 1, 0)
    return Math.max(15 * 60_000, nextMidnightUtc - currentMs)
  }

  function parseRetryAfterMs(headerValue: string | null): number | null {
    if (!headerValue) return null
    const seconds = Number(headerValue.trim())
    if (Number.isFinite(seconds) && seconds > 0) {
      return Math.round(seconds * 1000)
    }
    const targetMs = Date.parse(headerValue)
    if (Number.isFinite(targetMs)) {
      const diff = targetMs - now()
      return diff > 0 ? diff : null
    }
    return null
  }

  async function tryKeySlot(slotIndex: number): Promise<
    | { ok: true; matches: MatchSummary[] }
    | { ok: false; quotaOrRateLimited: boolean; error: string }
  > {
    const slot = keySlots[slotIndex]
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    timer.unref?.()

    try {
      const qs = endpoint === 'currentMatches' ? '&offset=0' : ''
      const url = `https://api.cricapi.com/v1/${path}?apikey=${encodeURIComponent(slot.key)}${qs}`
      const res = await fetchFn(url, { signal: controller.signal })

      if (res.status === 429) {
        const retryMs = parseRetryAfterMs(res.headers.get('retry-after')) ?? Math.max(cacheTtlMs * 2, 120_000)
        slot.cooldownUntil = now() + retryMs
        const msg = `Cricket API key ${slotIndex + 1}/${keySlots.length} rate limited (HTTP 429); backing off ${Math.round(retryMs / 1000)}s.`
        console.warn(msg)
        return { ok: false, quotaOrRateLimited: true, error: msg }
      }

      if (!res.ok) {
        throw new Error(`Cricket API HTTP ${res.status}`)
      }

      const payload = (await res.json()) as {
        status?: string
        reason?: string
        info?: { hitsToday?: number; hitsLimit?: number }
        data?: Array<CricApiMatchItem | CricScoreItem>
      }

      if (typeof payload.info?.hitsToday === 'number') hitsToday = payload.info.hitsToday
      if (typeof payload.info?.hitsLimit === 'number') hitsLimit = payload.info.hitsLimit

      if (payload.status !== 'success' || !Array.isArray(payload.data)) {
        const reason = payload.reason ?? payload.status ?? 'unknown'
        if (isQuotaError(reason)) {
          slot.cooldownUntil = now() + msUntilNextUtcReset(now())
          const msg = `Cricket API quota reached on key ${slotIndex + 1}/${keySlots.length}: ${reason}`
          console.warn(msg)
          return { ok: false, quotaOrRateLimited: true, error: `Cricket API quota reached: ${reason}` }
        }
        throw new Error(`Cricket API error: ${reason}`)
      }

      const updatedAtIso = new Date(now()).toISOString()
      const mapped = payload.data
        .map((item) => (isCricScoreItem(item) ? mapCricScoreMatch(item) : mapCricApiMatch(item)))
        .filter((m): m is MatchSummary => m !== null)
        .map((m) => ({ ...m, lastUpdatedAt: updatedAtIso }))

      const selected = selectFeaturedMatches(mapped, 12)
      activeKeyIndex = slotIndex
      cachedMatches = selected
      lastSuccessAt = now()
      cacheExpiresAt = lastSuccessAt + cacheTtlMs
      consecutiveFailures = 0
      rateLimited = false
      quotaExhausted = false
      lastError = undefined

      // If this key reached either the server daily safety cap (<100) or CricketData hitsLimit, cool it down.
      const keyHitDailyCap =
        callsToday >= effectiveDailyCap ||
        (typeof hitsToday === 'number' &&
          (hitsToday >= effectiveDailyCap || (typeof hitsLimit === 'number' && hitsToday >= hitsLimit)))

      if (keyHitDailyCap) {
        const exhaustedByApi = typeof hitsToday === 'number' && typeof hitsLimit === 'number' && hitsToday >= hitsLimit
        if (exhaustedByApi) {
          slot.cooldownUntil = lastSuccessAt + msUntilNextUtcReset(lastSuccessAt)
        }
        const hasFallbackReady =
          callsToday < effectiveDailyCap &&
          keySlots.some((s, i) => i !== slotIndex && lastSuccessAt! >= s.cooldownUntil)
        if (!hasFallbackReady) {
          quotaExhausted = true
          rateLimited = true
          nextAllowedFetchAt = lastSuccessAt + msUntilNextUtcReset(lastSuccessAt)
          lastError = `Cricket API daily cap reached (${callsToday} local / ${hitsToday ?? '?'} API hits vs cap ${effectiveDailyCap}).`
        } else {
          nextAllowedFetchAt = lastSuccessAt + Math.min(minRefreshIntervalMs, cacheTtlMs)
        }
      } else {
        nextAllowedFetchAt = lastSuccessAt + Math.min(minRefreshIntervalMs, cacheTtlMs)
      }

      return { ok: true, matches: selected }
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      return { ok: false, quotaOrRateLimited: false, error: msg }
    } finally {
      clearTimeout(timer)
    }
  }

  async function fetchFresh(): Promise<MatchSummary[]> {
    if (keySlots.length === 0) return []

    const startedAt = now()
    syncUtcDay(startedAt)
    if (callsToday >= effectiveDailyCap) {
      quotaExhausted = true
      rateLimited = true
      nextAllowedFetchAt = startedAt + msUntilNextUtcReset(startedAt)
      lastError = `Cricket API daily cap reached (${callsToday}/${effectiveDailyCap} calls today).`
      return cachedMatches
    }

    lastFetchAttemptAt = startedAt
    callsToday += 1

    try {
      // Build candidate order starting from activeKeyIndex, skipping keys currently on cooldown.
      const candidates: number[] = []
      for (let offset = 0; offset < keySlots.length; offset += 1) {
        const idx = (activeKeyIndex + offset) % keySlots.length
        if (startedAt >= keySlots[idx].cooldownUntil) {
          candidates.push(idx)
        }
      }

      let lastAttemptError = 'No Cricket API keys available.'
      let sawQuotaLimit = candidates.length === 0

      for (const idx of candidates) {
        const outcome = await tryKeySlot(idx)
        if (outcome.ok) {
          return outcome.matches
        }
        lastAttemptError = outcome.error
        if (outcome.quotaOrRateLimited) {
          sawQuotaLimit = true
        }
      }

      const currentNow = now()
      const anyKeyReady = keySlots.some((s) => currentNow >= s.cooldownUntil)
      consecutiveFailures += 1
      lastError = lastAttemptError

      if (!anyKeyReady && sawQuotaLimit) {
        quotaExhausted = true
        rateLimited = true
        nextAllowedFetchAt = Math.min(...keySlots.map((s) => s.cooldownUntil))
      } else {
        rateLimited = sawQuotaLimit
        const backoffMs = Math.min(15 * 60_000, Math.max(cacheTtlMs, 30_000) * 2 ** (consecutiveFailures - 1))
        nextAllowedFetchAt = currentNow + backoffMs
        console.warn(`Live Cricket API unavailable (${lastAttemptError}); backing off ${Math.round(backoffMs / 1000)}s.`)
      }

      return cachedMatches
    } finally {
      inFlight = null
    }
  }

  function getMeta(): ExternalFeedMeta {
    const hasLiveMatches = cachedMatches.some((m) => m.type === 'Live')
    const currentNow = now()
    let state: FeedConnectionState

    if (keySlots.length === 0) {
      state = 'disabled'
    } else if (quotaExhausted || rateLimited) {
      state = 'error'
    } else if (consecutiveFailures > 0) {
      state = cachedMatches.length > 0 ? 'reconnecting' : 'error'
    } else if (lastSuccessAt === null) {
      state = 'connecting'
    } else if (!hasLiveMatches) {
      state = 'completed'
    } else if (currentNow - lastSuccessAt > cacheTtlMs * 2) {
      state = 'delayed'
    } else {
      state = 'live'
    }

    const delayedByAge =
      lastSuccessAt !== null && hasLiveMatches && currentNow - lastSuccessAt > cacheTtlMs * 2
    const stale = Boolean(quotaExhausted || rateLimited || consecutiveFailures > 0 || delayedByAge)
    const providerLabel =
      keySlots.length > 1
        ? `CricketData.org (key ${activeKeyIndex + 1}/${keySlots.length})`
        : 'CricketData.org'

    return {
      provider: providerLabel,
      endpoint: path,
      state,
      lastUpdatedAt: lastSuccessAt !== null ? new Date(lastSuccessAt).toISOString() : null,
      cacheTtlMs,
      hasLiveMatches,
      stale,
      ...(typeof hitsToday === 'number' ? { hitsToday } : {}),
      ...(typeof hitsLimit === 'number' ? { hitsLimit } : {}),
      callsToday,
      dailyCap: effectiveDailyCap,
      ...(rateLimited ? { rateLimited: true } : {}),
      ...(quotaExhausted ? { quotaExhausted: true } : {}),
      ...(lastError ? { error: lastError } : {}),
    }
  }

  return {
    async getMatches(options?: { forceRefresh?: boolean }): Promise<MatchSummary[]> {
      if (keySlots.length === 0) return []
      const currentNow = now()
      syncUtcDay(currentNow)

      if (inFlight) {
        return inFlight
      }

      if (callsToday >= effectiveDailyCap) {
        quotaExhausted = true
        rateLimited = true
        nextAllowedFetchAt = currentNow + msUntilNextUtcReset(currentNow)
        lastError = `Cricket API daily cap reached (${callsToday}/${effectiveDailyCap} calls today).`
        return cachedMatches
      }

      if (currentNow < nextAllowedFetchAt) {
        return cachedMatches
      }

      const allowForce =
        Boolean(options?.forceRefresh) && currentNow - lastFetchAttemptAt >= Math.min(minRefreshIntervalMs, cacheTtlMs)

      if (!allowForce && currentNow < cacheExpiresAt) {
        return cachedMatches
      }

      inFlight = fetchFresh()
      return inFlight
    },

    getCachedMatches(): MatchSummary[] {
      return cachedMatches
    },

    hasMatch(matchId: string): boolean {
      return cachedMatches.some((m) => m.id === matchId)
    },

    getMeta,
  }
}
