import type {
  BallStore,
  CommentaryGenerator,
  CommentaryResult,
  CommentaryStore,
  CommentaryUsage,
  StoredBall,
} from '../types.js'
import { buildDeliveryKey, createInMemoryCommentaryStore } from './commentaryStore.js'
import { DEMO_MATCH_ID } from './script.js'

export interface CommentaryGeneratorOptions {
  groqApiKey?: string
  geminiApiKey?: string
  groqModel?: string
  geminiModel?: string
  timeoutMs?: number
  minIntervalMs?: number
  cooldownMs?: number
  dailyCap?: number
  fetchFn?: typeof fetch
  now?: () => number
}

export interface CommentaryPayload {
  deliverySeq: number
  over: string
  text: string
  source: 'ai' | 'template'
}

export interface CommentaryWorker {
  init(): Promise<void>
  scheduleCommentary(ball: StoredBall): void
  getUsage(): Promise<CommentaryUsage>
}

export function formatTemplateCommentary(ball: StoredBall): string {
  const prefix = `${ball.bowler} to ${ball.batter}`
  if (ball.isWicket) {
    return `${prefix}, OUT! ${ball.dismissal ?? 'Wicket falls'} on ${ball.over}.`
  }
  if (ball.extraType === 'wide') {
    return `${prefix}, wide signalled (${ball.extras} extra run${ball.extras === 1 ? '' : 's'}) at ${ball.over}.`
  }
  if (ball.extraType === 'noball') {
    return `${prefix}, no-ball called (${ball.runs + ball.extras} total) at ${ball.over}.`
  }
  if (ball.extraType === 'bye') {
    return `${prefix}, ${ball.extras} bye${ball.extras === 1 ? '' : 's'} taken on ${ball.over}.`
  }
  if (ball.extraType === 'legbye') {
    return `${prefix}, ${ball.extras} leg bye${ball.extras === 1 ? '' : 's'} signalled on ${ball.over}.`
  }
  if (ball.runs === 6) {
    return `${prefix}, SIX! Launched cleanly over the rope on ${ball.over}.`
  }
  if (ball.runs === 4) {
    return `${prefix}, FOUR! Driven crisply to the boundary on ${ball.over}.`
  }
  if (ball.runs === 0) {
    return `${prefix}, dot ball on ${ball.over}; no run.`
  }
  return `${prefix}, ${ball.runs} run${ball.runs === 1 ? '' : 's'} taken on ${ball.over}.`
}

const COMMENTARY_SYSTEM_PROMPT = [
  'You are a concise live cricket commentator.',
  'Write ONE punchy commentary sentence (max 22 words) describing ONLY the single ball in BALL_JSON.',
  'Do not mention any match totals, series history, or numbers not present in BALL_JSON.',
  'Reply with plain text only (no quotes, no markdown).',
].join(' ')

export function utcDayStart(timestampMs: number): { dateUtc: string; startIso: string } {
  const d = new Date(timestampMs)
  const dateUtc = d.toISOString().slice(0, 10)
  return { dateUtc, startIso: `${dateUtc}T00:00:00.000Z` }
}

export function createCommentaryGenerator({
  groqApiKey,
  geminiApiKey,
  groqModel = 'openai/gpt-oss-20b',
  geminiModel = 'gemini-3.5-flash-lite',
  timeoutMs = 4500,
  minIntervalMs = 6500,
  cooldownMs = 60_000,
  fetchFn = fetch,
  now = () => Date.now(),
}: CommentaryGeneratorOptions = {}): CommentaryGenerator {
  let lastAiCallAt = -Infinity
  let cooldownUntil = -Infinity

  async function callGroq(ballData: string, signal: AbortSignal): Promise<{ text: string }> {
    const res = await fetchFn('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      signal,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${groqApiKey}`,
      },
      body: JSON.stringify({
        model: groqModel,
        temperature: 0.4,
        max_tokens: 70,
        messages: [
          { role: 'system', content: COMMENTARY_SYSTEM_PROMPT },
          { role: 'user', content: `BALL_JSON=${ballData}` },
        ],
      }),
    })

    if (res.status === 429) {
      const retrySec = Number(res.headers.get('retry-after') ?? '')
      const retryMs = Number.isFinite(retrySec) && retrySec > 0 ? retrySec * 1000 : cooldownMs
      const err = new Error('Groq commentary rate limit (429)') as Error & { retryAfterMs?: number }
      err.retryAfterMs = retryMs
      throw err
    }

    if (!res.ok) {
      throw new Error(`Groq commentary HTTP ${res.status}`)
    }

    const payload = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>
    }
    const text = (payload.choices?.[0]?.message?.content ?? '').trim().replace(/^["']|["']$/g, '')
    if (!text) throw new Error('Empty Groq commentary response')
    return { text: text.slice(0, 220) }
  }

  async function callGemini(ballData: string, signal: AbortSignal): Promise<string> {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(geminiModel)}:generateContent`
    const res = await fetchFn(url, {
      method: 'POST',
      signal,
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': geminiApiKey ?? '',
      },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: COMMENTARY_SYSTEM_PROMPT }] },
        contents: [{ role: 'user', parts: [{ text: `BALL_JSON=${ballData}` }] }],
        generationConfig: { temperature: 0.4, maxOutputTokens: 70 },
      }),
    })

    if (res.status === 429) {
      const err = new Error('Gemini commentary rate limit (429)') as Error & { retryAfterMs?: number }
      err.retryAfterMs = cooldownMs
      throw err
    }

    if (!res.ok) {
      throw new Error(`Gemini commentary HTTP ${res.status}`)
    }

    const payload = (await res.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>
    }
    const text = (payload.candidates?.[0]?.content?.parts?.[0]?.text ?? '')
      .trim()
      .replace(/^["']|["']$/g, '')
    if (!text) throw new Error('Empty Gemini commentary response')
    return text.slice(0, 220)
  }

  return {
    async generateForBall(ball: StoredBall): Promise<CommentaryResult> {
      const fallback = formatTemplateCommentary(ball)

      if (!groqApiKey && !geminiApiKey) {
        return { text: fallback, source: 'template' }
      }

      const currentNow = now()
      if (currentNow < cooldownUntil || currentNow - lastAiCallAt < minIntervalMs) {
        return { text: fallback, source: 'template' }
      }

      lastAiCallAt = currentNow
      const ballData = JSON.stringify({
        over: ball.over,
        ball: ball.ball,
        runs: ball.runs,
        extras: ball.extras,
        extraType: ball.extraType,
        isWicket: ball.isWicket,
        batter: ball.batter,
        bowler: ball.bowler,
        dismissal: ball.dismissal,
      })

      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), timeoutMs)
      timer.unref?.()

      try {
        const text = groqApiKey
          ? (await callGroq(ballData, controller.signal)).text
          : await callGemini(ballData, controller.signal)
        return { text, source: 'ai' }
      } catch (error) {
        const retryAfterMs = (error as { retryAfterMs?: number }).retryAfterMs
        if (retryAfterMs) {
          cooldownUntil = now() + retryAfterMs
        }
        const message = error instanceof Error ? error.message : String(error)
        console.warn(`Commentary AI fallback used for seq ${ball.seq}:`, message)
        return { text: fallback, source: 'template' }
      } finally {
        clearTimeout(timer)
      }
    },
  }
}

export function createCommentaryWorker({
  ballStore,
  commentaryStore = createInMemoryCommentaryStore(),
  generator,
  matchId = DEMO_MATCH_ID,
  dailyCap = 30,
  now = () => Date.now(),
  onCommentary,
}: {
  ballStore: BallStore
  commentaryStore?: CommentaryStore
  generator: CommentaryGenerator
  matchId?: string
  dailyCap?: number
  now?: () => number
  onCommentary?: (matchId: string, payload: CommentaryPayload) => void
}): CommentaryWorker {
  const memoryCache = new Map<string, { text: string; source: 'ai' | 'template' }>()
  let activeDateUtc = utcDayStart(now()).dateUtc
  let aiCallsToday = 0
  let initialized = false

  function rollDayIfNeeded(): { dateUtc: string; startIso: string } {
    const today = utcDayStart(now())
    if (today.dateUtc !== activeDateUtc) {
      activeDateUtc = today.dateUtc
      aiCallsToday = 0
    }
    return today
  }

  async function init(): Promise<void> {
    if (initialized) return
    const today = rollDayIfNeeded()
    aiCallsToday = await commentaryStore.countAiToday(matchId, today.startIso)
    initialized = true
  }

  async function runForBall(ball: StoredBall): Promise<void> {
    try {
      await init()
      const deliveryKey = buildDeliveryKey(ball)

      // 1. Check in-memory cache first, then Supabase ball_commentary table.
      const memHit = memoryCache.get(deliveryKey)
      if (memHit && memHit.source === 'ai') {
        await ballStore.updateBallCommentary(ball.seq, memHit.text)
        onCommentary?.(ball.matchId, {
          deliverySeq: ball.seq,
          over: ball.over,
          text: memHit.text,
          source: 'ai',
        })
        return
      }

      const dbHit = await commentaryStore.getByKey(deliveryKey)
      if (dbHit && dbHit.source === 'ai') {
        memoryCache.set(deliveryKey, { text: dbHit.commentary, source: 'ai' })
        await ballStore.updateBallCommentary(ball.seq, dbHit.commentary)
        onCommentary?.(ball.matchId, {
          deliverySeq: ball.seq,
          over: ball.over,
          text: dbHit.commentary,
          source: 'ai',
        })
        return
      }

      // 2. Enforce daily commentary cap so moderation and Ask retain quota.
      rollDayIfNeeded()
      let result: CommentaryResult
      if (aiCallsToday >= dailyCap) {
        result = { text: formatTemplateCommentary(ball), source: 'template' }
      } else {
        result = await generator.generateForBall(ball)
        if (result.source === 'ai') {
          aiCallsToday += 1
          memoryCache.set(deliveryKey, { text: result.text, source: 'ai' })
          await commentaryStore.save({
            deliveryKey,
            matchId: ball.matchId,
            commentary: result.text,
            source: 'ai',
          })
        }
      }

      await ballStore.updateBallCommentary(ball.seq, result.text)
      onCommentary?.(ball.matchId, {
        deliverySeq: ball.seq,
        over: ball.over,
        text: result.text,
        source: result.source,
      })
    } catch (error) {
      console.error(`Failed to persist/broadcast commentary for seq ${ball.seq}:`, error)
    }
  }

  return {
    init,
    scheduleCommentary(ball: StoredBall): void {
      void runForBall(ball)
    },
    async getUsage(): Promise<CommentaryUsage> {
      await init()
      rollDayIfNeeded()
      const cachedDeliveries = await commentaryStore.countCached(matchId)
      return {
        dateUtc: activeDateUtc,
        aiCallsToday,
        dailyCap,
        remainingToday: Math.max(0, dailyCap - aiCallsToday),
        cachedDeliveries,
      }
    },
  }
}
