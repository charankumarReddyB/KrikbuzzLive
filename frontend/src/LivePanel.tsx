import { useEffect, useState } from 'react'
import { Empty, LoadingSkeleton } from './App'
import type { BallEvent, ScoreboardSnapshot } from './services'

const look: Record<string, [string, string]> = {
  '0': ['DOT BALL', '#c4afc6'],
  '1': ['1 RUN', '#5fe0b7'],
  '2': ['2 RUNS', '#5fe0b7'],
  '3': ['3 RUNS', '#5fe0b7'],
  '4': ['FOUR', '#ff9f5a'],
  '6': ['SIX', '#ff9f5a'],
  W: ['WICKET', '#ff5c7a'],
  Wd: ['WIDE', '#f6c85f'],
  Nb: ['NO BALL', '#f6c85f'],
  B: ['BYE', '#88b8ff'],
  Lb: ['LEG BYE', '#88b8ff'],
}

const paths: Record<string, string> = {
  '4': 'M30 95 Q160 80 300 100',
  '6': 'M30 95 Q150 -60 300 40',
  W: 'M30 60 Q150 40 262 85',
}

function Overlay({ ball, close }: { ball: string; close: () => void }) {
  const [label, color] = look[ball] ?? look['1']
  useEffect(() => {
    const t = window.setTimeout(close, 1700)
    return () => window.clearTimeout(t)
  }, [ball, close])
  const path = paths[ball] ?? 'M30 95 Q120 70 200 100'
  return (
    <button
      type="button"
      onClick={close}
      aria-label={`${label}. Skip animation`}
      className="rise absolute inset-0 z-10 grid w-full content-center justify-items-center gap-3 rounded-xl bg-[#1c1220]"
    >
      <svg viewBox="0 0 320 130" className="w-full max-w-md" style={{ color }} aria-hidden="true">
        <path d={path} fill="none" stroke="currentColor" strokeWidth="3" pathLength="1" className="trail" />
        <circle r="7" fill="currentColor" className="fly" style={{ offsetPath: `path('${path}')` }} />
        {ball === 'W' && (
          <g stroke="currentColor" strokeWidth="5" className="stumps">
            <path d="M262 70v50M276 70v50M290 70v50" />
            <path d="M261 65h14m3 0h13" className="bails" />
          </g>
        )}
      </svg>
      <span className="ball-in font-display text-5xl font-bold" style={{ color }}>
        {label}
      </span>
    </button>
  )
}

export default function LivePanel({
  cycleBalls,
  scoreboard,
  animatedBall,
  loading,
  error,
  onAnimationDone,
}: {
  cycleBalls: BallEvent[]
  scoreboard: ScoreboardSnapshot | null
  animatedBall: BallEvent | null
  loading: boolean
  error: string
  onAnimationDone: () => void
}) {
  const [previewEvent, setPreviewEvent] = useState<{ ball: string; n: number } | null>(null)
  const [selectedIdx, setSelectedIdx] = useState<number | null>(null)

  if (loading && !scoreboard) {
    return (
      <section aria-label="On the pitch" className="rounded-xl border border-line bg-panel">
        <LoadingSkeleton />
      </section>
    )
  }

  if (error && !scoreboard) {
    return <Empty title="Pitch panel unavailable">{error}</Empty>
  }

  if (!scoreboard) {
    return <Empty title="Waiting for live match data">Pitch figures will appear when deliveries arrive from the server.</Empty>
  }

  const latest = cycleBalls.at(-1)
  const activeOverNumber = latest?.overNumber ?? 0
  const over = cycleBalls.filter((b) => b.overNumber === activeOverNumber)
  const inspected = selectedIdx !== null && over[selectedIdx] ? over[selectedIdx] : latest

  const strikerStat = scoreboard.batters.find((b) => b.name === scoreboard.striker)
  const nonStrikerStat = scoreboard.batters.find((b) => b.name === scoreboard.nonStriker)
  const bowlerStat = scoreboard.bowlers.find((b) => b.name === scoreboard.currentBowler)

  const players = [
    [
      scoreboard.striker,
      'Striker',
      strikerStat ? `${strikerStat.runs} (${strikerStat.balls})` : '0 (0)',
    ],
    [
      scoreboard.nonStriker,
      'Non-striker',
      nonStrikerStat ? `${nonStrikerStat.runs} (${nonStrikerStat.balls})` : '0 (0)',
    ],
    [
      scoreboard.currentBowler,
      'Bowling',
      bowlerStat ? `${bowlerStat.overs}-${bowlerStat.maidens}-${bowlerStat.runs}-${bowlerStat.wickets}` : '0.0-0-0-0',
    ],
  ] as const

  const activeOverlay = animatedBall
    ? { key: `live-${animatedBall.seq}`, ball: animatedBall.ball, close: onAnimationDone }
    : previewEvent
      ? { key: `preview-${previewEvent.n}`, ball: previewEvent.ball, close: () => setPreviewEvent(null) }
      : null

  return (
    <section aria-label="On the pitch" className="relative rounded-xl border border-line bg-panel p-4">
      {activeOverlay && <Overlay key={activeOverlay.key} ball={activeOverlay.ball} close={activeOverlay.close} />}
      <div className="grid gap-2 sm:grid-cols-3">
        {players.map(([name, role, figures]) => (
          <div
            key={`${role}-${name}`}
            className={`min-w-0 rounded-lg border bg-raised p-3 ${role === 'Striker' ? 'border-[#5fe0b7]' : 'border-line'}`}
          >
            <p className="truncate font-bold">{name}</p>
            <p className="text-muted">
              <span className={role === 'Striker' ? 'text-accent' : ''}>{role}</span> {figures}
            </p>
          </div>
        ))}
      </div>
      <h2 className="mt-4 font-bold">This over</h2>
      <div className="mt-2 flex flex-wrap gap-2">
        {over.length ? (
          over.map((d, i) => {
            const isSelected = inspected?.seq === d.seq
            return (
              <button
                type="button"
                key={d.seq}
                aria-label={`Over ${d.over}, ${d.ball}, ${d.bowler} to ${d.batter}`}
                aria-pressed={isSelected}
                onClick={() => setSelectedIdx(i)}
                className={`size-11 rounded-full border-2 font-bold ${isSelected ? 'border-[#5fe0b7]' : 'border-line'}`}
                style={{ color: look[d.ball]?.[1] ?? '#f0eaf2' }}
              >
                {d.ball}
              </button>
            )
          })
        ) : (
          <span className="text-muted">Waiting for the first delivery…</span>
        )}
      </div>
      {inspected && (
        <p className="mt-2 text-muted" aria-live="polite">
          <b className="text-ink">
            {inspected.over} {inspected.bowler} to {inspected.batter}.
          </b>{' '}
          {inspected.commentary || 'Generating commentary…'}
        </p>
      )}
      <h2 className="mt-4 font-bold">Replay ball animation</h2>
      <div className="mt-2 flex flex-wrap gap-2">
        {Object.keys(look).map((b) => (
          <button
            type="button"
            key={b}
            aria-label={`Preview ${look[b][0].toLowerCase()} animation`}
            onClick={() => setPreviewEvent({ ball: b, n: Date.now() })}
            className="min-h-11 min-w-11 rounded-lg border border-line bg-raised px-3 font-bold"
            style={{ color: look[b][1] }}
          >
            {b}
          </button>
        ))}
      </div>
    </section>
  )
}
