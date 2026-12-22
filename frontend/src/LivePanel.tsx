import { useEffect, useState } from 'react'
import { BallIcon, BatIcon, Empty, LoadingSkeleton } from './App'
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

const INCOMING_PATH = 'M286 92 Q180 118 96 101'
const SHOT_PATHS: Record<string, string> = {
  '0': 'M96 101 Q105 104 114 116',
  '6': 'M96 101 Q218 -24 344 26',
  '4': 'M96 101 Q214 114 334 115',
  W: 'M286 92 Q175 112 62 104',
  Wd: 'M286 86 Q175 72 22 64',
  Nb: 'M96 101 Q195 36 300 84',
  nudge: 'M96 101 Q168 82 232 114',
}

function BatterFigure({
  batClass,
  running = false,
  facing = 1,
  color,
}: {
  batClass?: string
  running?: boolean
  facing?: 1 | -1
  color: string
}) {
  return (
    <g transform={`scale(${facing}, 1)`}>
      {/* Back leg & front leg pivoted at hip (0, -13) */}
      <g transform="translate(-2, -13)">
        <line
          x1="0"
          y1="0"
          x2="-4"
          y2="13"
          stroke="#e5dce8"
          strokeWidth="3.5"
          strokeLinecap="round"
          className={running ? 'runner-leg-b' : undefined}
        />
      </g>
      <g transform="translate(2, -13)">
        <line
          x1="0"
          y1="0"
          x2="4"
          y2="13"
          stroke="#fbf5fa"
          strokeWidth="3.5"
          strokeLinecap="round"
          className={running ? 'runner-leg-f' : undefined}
        />
      </g>
      {/* Jersey torso */}
      <rect x="-5" y="-27" width="10" height="15" rx="4" fill={color} />
      {/* Helmet + visor */}
      <circle cx="0" cy="-34" r="5" fill="#fbf5fa" />
      <path d="M2 -34h5" stroke={color} strokeWidth="2" strokeLinecap="round" />
      {/* Bat pivoted at hands (2, -21) */}
      <g transform="translate(2, -21)">
        <g className={batClass} transform={running ? 'rotate(-42)' : undefined}>
          <rect x="-1" y="0" width="2" height="6" rx="1" fill="#c4afc6" />
          <rect x="-2" y="6" width="4" height="15" rx="1.5" fill="#f6c85f" />
        </g>
      </g>
    </g>
  )
}

function Overlay({ ball, close }: { ball: string; close: () => void }) {
  const [label, color] = look[ball] ?? look['1']
  useEffect(() => {
    const t = window.setTimeout(close, 1500)
    return () => window.clearTimeout(t)
  }, [ball, close])

  const isBoundary = ball === '6' || ball === '4'
  const isRunning = ball === '1' || ball === '2' || ball === '3' || ball === 'B' || ball === 'Lb'
  const runCount = ball === '3' ? 3 : ball === '2' ? 2 : 1
  const shotPath =
    ball === '6'
      ? SHOT_PATHS['6']
      : ball === '4'
        ? SHOT_PATHS['4']
        : ball === '0'
          ? SHOT_PATHS['0']
          : ball === 'Nb'
            ? SHOT_PATHS.Nb
            : SHOT_PATHS.nudge

  return (
    <button
      type="button"
      onClick={close}
      aria-label={`${label}. Skip animation`}
      className="rise absolute inset-0 z-10 grid w-full content-center justify-items-center gap-2 rounded-xl bg-[#1c1220] px-3 py-2"
    >
      <svg viewBox="0 0 360 152" className="w-full max-w-lg" style={{ color }} aria-hidden="true">
        {/* Outfield & pitch strip */}
        <rect x="12" y="118" width="336" height="14" rx="5" fill="#291c2f" />
        <rect x="52" y="120" width="256" height="10" rx="2" fill="#3b2841" />
        {/* Popping creases */}
        <line x1="80" y1="116" x2="80" y2="133" stroke="#6f5378" strokeWidth="2" />
        <line
          x1="280"
          y1="116"
          x2="280"
          y2="133"
          stroke={ball === 'Nb' ? '#f6c85f' : '#6f5378'}
          strokeWidth={ball === 'Nb' ? 3 : 2}
        />

        {/* Boundary cushion & upper-right stands for 4 / 6 */}
        {isBoundary && (
          <g>
            <rect
              x="330"
              y="111"
              width="12"
              height="9"
              rx="2.5"
              fill={color}
              className="boundary-flash"
            />
            {ball === '6' && (
              <g className="stands-cheer" opacity="0.35">
                <path d="M300 42 Q328 16 352 14" fill="none" stroke={color} strokeWidth="3" strokeDasharray="4 4" />
                <path d="M306 50 Q332 28 354 26" fill="none" stroke={color} strokeWidth="2" strokeDasharray="3 4" />
              </g>
            )}
          </g>
        )}

        {/* Striker stumps (left) */}
        <g stroke={ball === 'W' ? '#ff5c7a' : '#c4afc6'} strokeWidth="2.4" strokeLinecap="round">
          <g transform="translate(56, 97)">
            <line x1="0" y1="0" x2="0" y2="21" className={ball === 'W' ? 'stump-l' : undefined} />
          </g>
          <g transform="translate(60, 97)">
            <line x1="0" y1="0" x2="0" y2="21" className={ball === 'W' ? 'stump-m' : undefined} />
          </g>
          <g transform="translate(64, 97)">
            <line x1="0" y1="0" x2="0" y2="21" className={ball === 'W' ? 'stump-r' : undefined} />
          </g>
          <g transform="translate(55, 95)" className={ball === 'W' ? 'bails-spin' : undefined}>
            <line x1="0" y1="0" x2="4.5" y2="0" />
            <line x1="5.5" y1="0" x2="10" y2="0" />
          </g>
        </g>

        {/* Non-striker stumps (right) */}
        <g stroke="#c4afc6" strokeWidth="2.2" strokeLinecap="round" opacity="0.8">
          <line x1="296" y1="98" x2="296" y2="118" />
          <line x1="300" y1="98" x2="300" y2="118" />
          <line x1="304" y1="98" x2="304" y2="118" />
        </g>

        {/* Case 1: Batters running between the wickets (1, 2, 3, B, Lb) */}
        {isRunning ? (
          <>
            <path d={INCOMING_PATH} fill="none" stroke="#c4afc6" strokeWidth="2" pathLength="1" className="pitch-trail-in" />
            <circle r="4.5" fill="#fbf5fa" className="pitch-ball-in" style={{ offsetPath: `path('${INCOMING_PATH}')` }} />
            <path d={shotPath} fill="none" stroke={color} strokeWidth="2.4" pathLength="1" className="shot-trail-nudge" />
            <circle r="5" fill={color} className="shot-fly-nudge" style={{ offsetPath: `path('${shotPath}')` }} />

            <g transform="translate(0, 118)">
              <g className={`runner-a-${runCount}`}>
                <BatterFigure running facing={1} color={color} />
              </g>
              <g className={`runner-b-${runCount}`}>
                <BatterFigure running facing={-1} color="#5fe0b7" />
              </g>
            </g>
          </>
        ) : (
          <>
            {/* Case 2: Striker + Non-striker at creases (6, 4, W, 0, Wd, Nb) */}
            <g transform="translate(86, 118)">
              <BatterFigure
                facing={1}
                color={ball === 'W' ? '#ff5c7a' : color}
                batClass={
                  ball === '6'
                    ? 'bat-swing-six'
                    : ball === '4' || ball === 'Nb'
                      ? 'bat-swing-four'
                      : ball === '0'
                        ? 'bat-swing-defend'
                        : 'bat-swing-nudge'
                }
              />
            </g>
            <g transform="translate(274, 118)" opacity="0.8">
              <BatterFigure facing={-1} color="#5fe0b7" />
            </g>

            {/* Incoming delivery / direct wicket or wide */}
            {ball === 'W' ? (
              <>
                <path d={SHOT_PATHS.W} fill="none" stroke="#ff5c7a" strokeWidth="3" pathLength="1" className="trail" />
                <circle r="5.5" fill="#ff5c7a" className="pitch-ball-in" style={{ offsetPath: `path('${SHOT_PATHS.W}')` }} />
              </>
            ) : ball === 'Wd' ? (
              <>
                <path d={SHOT_PATHS.Wd} fill="none" stroke={color} strokeWidth="2.6" strokeDasharray="4 4" pathLength="1" className="trail" />
                <circle r="5.5" fill={color} className="fly" style={{ offsetPath: `path('${SHOT_PATHS.Wd}')` }} />
              </>
            ) : (
              <>
                <path d={INCOMING_PATH} fill="none" stroke="#c4afc6" strokeWidth="2" pathLength="1" className="pitch-trail-in" />
                <circle r="4.5" fill="#fbf5fa" className="pitch-ball-in" style={{ offsetPath: `path('${INCOMING_PATH}')` }} />

                {/* Bat-ball impact flash + shot trajectory */}
                <circle cx="96" cy="101" r="9" fill="none" stroke={color} strokeWidth="2.5" className="impact-burst" />

                <path
                  d={shotPath}
                  fill="none"
                  stroke={color}
                  strokeWidth={ball === '6' ? 3.5 : ball === '0' ? 2 : 3}
                  pathLength="1"
                  className={ball === '6' ? 'shot-trail-six' : ball === '4' || ball === 'Nb' ? 'shot-trail-four' : 'shot-trail-nudge'}
                />
                <circle
                  r={ball === '6' ? 6.5 : ball === '0' ? 4.5 : 5.5}
                  fill={color}
                  className={ball === '6' ? 'shot-fly-six' : ball === '4' || ball === 'Nb' ? 'shot-fly-four' : 'shot-fly-nudge'}
                  style={{ offsetPath: `path('${shotPath}')` }}
                />
              </>
            )}
          </>
        )}
      </svg>
      <div className="flex items-center gap-3">
        <span className="ball-in font-display text-4xl font-bold tracking-wide sm:text-5xl" style={{ color }}>
          {label}
        </span>
        {isRunning && (
          <span className="rise rounded-full border border-line bg-raised px-2.5 py-0.5 text-xs font-semibold text-muted">
            {runCount === 1 ? 'Crossed 1x' : `Running ×${runCount}`}
          </span>
        )}
      </div>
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
    {
      name: scoreboard.striker,
      role: 'Striker' as const,
      headline: strikerStat ? `${strikerStat.runs} (${strikerStat.balls})` : '0 (0)',
      meta: strikerStat ? `4s ${strikerStat.fours} · 6s ${strikerStat.sixes} · SR ${strikerStat.strikeRate}` : '4s 0 · 6s 0 · SR 0.00',
    },
    {
      name: scoreboard.nonStriker,
      role: 'Non-striker' as const,
      headline: nonStrikerStat ? `${nonStrikerStat.runs} (${nonStrikerStat.balls})` : '0 (0)',
      meta: nonStrikerStat ? `4s ${nonStrikerStat.fours} · 6s ${nonStrikerStat.sixes} · SR ${nonStrikerStat.strikeRate}` : '4s 0 · 6s 0 · SR 0.00',
    },
    {
      name: scoreboard.currentBowler,
      role: 'Bowler' as const,
      headline: bowlerStat ? `${bowlerStat.wickets}-${bowlerStat.runs} (${bowlerStat.overs})` : '0-0 (0.0)',
      meta: bowlerStat ? `O ${bowlerStat.overs} · M ${bowlerStat.maidens} · Econ ${bowlerStat.economy}` : 'O 0.0 · M 0 · Econ 0.00',
    },
  ]

  const activeOverlay = animatedBall
    ? { key: `live-${animatedBall.seq}`, ball: animatedBall.ball, close: onAnimationDone }
    : previewEvent
      ? { key: `preview-${previewEvent.n}`, ball: previewEvent.ball, close: () => setPreviewEvent(null) }
      : null

  return (
    <section aria-label="On the pitch" className="relative rounded-xl border border-line bg-panel p-4">
      {activeOverlay && <Overlay key={activeOverlay.key} ball={activeOverlay.ball} close={activeOverlay.close} />}
      <div className="grid gap-2 sm:grid-cols-3">
        {players.map((p) => (
          <div
            key={`${p.role}-${p.name}`}
            className={`min-w-0 rounded-lg border bg-raised p-3 ${p.role === 'Striker' ? 'border-[#5fe0b7]' : 'border-line'}`}
          >
            <div className="flex min-w-0 items-center justify-between gap-2">
              <p className="flex min-w-0 items-center gap-1.5 font-bold">
                {p.role === 'Striker' && <BatIcon size={14} />}
                {p.role === 'Bowler' && <BallIcon size={13} />}
                <span className="truncate">{p.name}{p.role === 'Striker' ? ' *' : ''}</span>
              </p>
              <span className="shrink-0 font-bold tabular-nums text-ink">{p.headline}</span>
            </div>
            <p className="mt-1 truncate text-xs text-muted tabular-nums">
              <span className={p.role === 'Striker' ? 'font-semibold text-accent' : p.role === 'Bowler' ? 'font-semibold text-[#ff8990]' : ''}>{p.role}</span> · {p.meta}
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
