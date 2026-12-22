import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { BallIcon, BallIndicator, BatIcon, Empty, Icon, LiveBadge, LoadingSkeleton, PageTitle, field, panel, primary, secondary } from './App'
import { api, type AuthUser, type BallEvent, type ChatMessageItem, type CommentaryUsage, type MatchSummary, type PredictionBucket, type PredictionRecord, type ScoreboardSnapshot } from './services'
import type { WsStatus } from './useLiveMatch'
import type { PredictionsLiveState } from './usePredictions'
import type { FanChatState } from './useFanChat'

const suggestedQuestions = [
  'Who is the top scorer?',
  'How many runs are needed?',
  'What is the current run rate?',
  'Who took the most wickets?',
  'How is the current partnership performing?',
]

export type Profile = AuthUser
const initials = (name: string) => name.trim().slice(0, 2).toUpperCase()
const timeLabel = (iso: string) => new Date(iso).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })
const bucketOptions: readonly { value: PredictionBucket; label: string }[] = [
  { value: '0-5', label: '0–5 runs' },
  { value: '6-10', label: '6–10 runs' },
  { value: '11+', label: '11+ runs' },
]

function StatusNotice({ isOnline = true, wsStatus, offlineText, reconnectText }: { isOnline?: boolean; wsStatus?: WsStatus; offlineText?: string; reconnectText?: string }) {
  if (!isOnline) {
    return <p role="status" aria-live="polite" className="rounded-lg border border-[#6e5624] bg-[#453719] px-3 py-2 text-sm font-semibold text-[#ffe094]">{offlineText ?? 'You are offline. Reconnect to load or send updates.'}</p>
  }
  if (wsStatus === 'reconnecting' || wsStatus === 'error') {
    return <p role="status" aria-live="polite" className="rounded-lg border border-[#6e5624] bg-[#453719] px-3 py-2 text-sm font-semibold text-[#ffe094]">{reconnectText ?? 'Reconnecting to the live feed and catching up missed updates…'}</p>
  }
  return null
}

function SectionTitle({ icon, children }: { icon: string; children: ReactNode }) {
  return <h2 className="flex items-center gap-2 text-lg font-bold"><span className="text-accent"><Icon name={icon}/></span>{children}</h2>
}
function Toggle({ options, selected, setSelected, label }: { options: readonly string[]; selected: number; setSelected: (i: number) => void; label: string }) {
  return <div aria-label={label} role="group" className="flex flex-wrap gap-2">{options.map((s, i) => <button type="button" key={s} aria-pressed={i === selected} onClick={() => setSelected(i)} className={`${secondary} ${i === selected ? 'border-accent bg-[#233321] text-accent' : ''}`}>{s}</button>)}</div>
}
function ScorecardTable({ label, heads, rows, activeName }: { label: string; heads: string[]; rows: readonly (readonly (string | number)[])[]; activeName?: string }) {
  return <section className={`${panel} overflow-hidden`}><h3 className="border-b border-line px-4 py-3 font-bold">{label}</h3><div className="overflow-x-auto" tabIndex={0} role="region" aria-label={label}><table className="w-full whitespace-nowrap text-right tabular-nums"><thead className="bg-raised text-muted"><tr>{heads.map((h, i) => <th scope="col" key={h} className={`px-3 py-2 font-medium ${i < (label === 'Batting' ? 2 : 1) ? 'text-left' : ''}`}>{h}</th>)}</tr></thead><tbody>{rows.map(row => {
    const isActive = activeName !== undefined && row[0] === activeName
    return <tr key={row[0]} className="border-t border-line">{row.map((cell, i) => <td key={i} className={`px-3 py-3 ${i === 0 ? 'text-left font-semibold' : i === 1 && label === 'Batting' ? 'text-left text-muted' : ''}`}>{i === 0 ? <span className="inline-flex items-center gap-1.5">{isActive && (label === 'Batting' ? <BatIcon size={13}/> : <BallIcon size={12}/>)}<span>{cell}{isActive && label === 'Batting' ? ' *' : ''}</span></span> : cell}</td>)}</tr>
  })}</tbody></table></div></section>
}
export function Scorecard({ scoreboard, loading, error, isOnline = true, wsStatus, onRetry }: { scoreboard: ScoreboardSnapshot | null; loading?: boolean; error?: string; isOnline?: boolean; wsStatus?: WsStatus; onRetry?: () => void }) {
  const [innings, setInnings] = useState(1)
  const ind = innings === 1
  if (ind && loading && !scoreboard) return <LoadingSkeleton />
  if (ind && error && !scoreboard) return <Empty title="Scorecard unavailable"><p>{error}</p>{onRetry && <button type="button" className={`${secondary} mt-3`} onClick={onRetry}>Retry</button>}</Empty>
  const batting = scoreboard
    ? scoreboard.batters.map((b) => [b.name, b.dismissal, b.runs, b.balls, b.fours, b.sixes, b.strikeRate])
    : []
  const bowling = scoreboard
    ? scoreboard.bowlers.map((b) => [b.name, b.overs, b.maidens, b.runs, b.wickets, b.economy])
    : []
  return <div className="space-y-3"><StatusNotice isOnline={isOnline} wsStatus={wsStatus}/><div className={`${panel} flex flex-wrap items-center justify-between gap-3 p-4`}><SectionTitle icon="results">Innings scorecard</SectionTitle><Toggle label="Innings" options={['Australia · 1st', 'India · 2nd']} selected={innings} setSelected={setInnings}/></div>
    {ind ? <>
      {batting.length ? <ScorecardTable label="Batting" heads={['Batter', 'Dismissal', 'R', 'B', '4s', '6s', 'SR']} rows={batting} activeName={scoreboard?.striker}/> : <Empty title="No batting figures yet">Waiting for the first delivery of the innings.</Empty>}
      {bowling.length > 0 && <ScorecardTable label="Bowling" heads={['Bowler', 'O', 'M', 'R', 'W', 'Econ']} rows={bowling} activeName={scoreboard?.currentBowler}/>}
      {scoreboard && <section className={`${panel} p-4`}><h3 className="font-bold">Innings summary</h3><dl className="mt-2 divide-y divide-line">{[
        ['Extras', `${scoreboard.extras.total} (${scoreboard.extras.wides} wd, ${scoreboard.extras.noballs} nb)`],
        ['Total', `${scoreboard.runs}/${scoreboard.wickets} (${scoreboard.overs} overs)`],
        ['Fall of wickets', scoreboard.fallOfWickets.length ? scoreboard.fallOfWickets.join(' · ') : 'No wickets yet'],
        ['Current partnership', `${scoreboard.partnership.runs} (${scoreboard.partnership.balls} balls)`],
      ].map(([title, value]) => <div key={title} className="flex flex-wrap justify-between gap-x-4 gap-y-1 py-3"><dt className="text-muted">{title}</dt><dd className="text-right font-semibold">{value}</dd></div>)}</dl></section>}
    </> : <section className={`${panel} p-4`}><h3 className="font-bold">Australia · 1st Innings</h3><p className="mt-2 text-muted">Australia posted <strong className="text-ink">44/2 (4.0 overs)</strong>. India require <strong className="text-ink">{scoreboard?.target ?? 45}</strong> runs to win.</p></section>}
  </div>
}
function CommentaryItem({ item, latest }: { item: BallEvent; latest: boolean }) {
  return <article className={`flex gap-3 border-b border-line p-4 last:border-b-0 ${latest ? 'bg-[#38243e]' : ''}`}><div className="flex shrink-0 flex-col items-center gap-1"><span className="font-bold tabular-nums">{item.over}</span><BallIndicator ball={item.ball}/></div><div className="min-w-0 flex-1"><div className="flex flex-wrap items-center gap-2"><h3 className="break-words font-bold">{item.bowler} to {item.batter}</h3>{latest && <span className="rounded bg-[#3f2947] px-1.5 py-0.5 text-xs font-bold text-accent">Latest</span>}<span className="ml-auto text-xs text-muted tabular-nums">#{item.seq}</span></div><p className="mt-1 break-words leading-relaxed text-muted">{item.commentary || <span className="italic">Generating commentary…</span>}</p></div></article>
}
export function Commentary({
  balls,
  cycleBalls,
  wsStatus,
  loading,
  error,
  isOnline = true,
  onReconnect,
}: {
  balls: BallEvent[]
  cycleBalls: BallEvent[]
  wsStatus: WsStatus
  loading: boolean
  error: string
  isOnline?: boolean
  onReconnect: () => void
}) {
  const [auto, setAuto] = useState(true)
  const [filter, setFilter] = useState(0)
  const stream = useRef<HTMLDivElement>(null)
  const source = filter === 3 ? cycleBalls : balls
  const newestFirst = [...source].reverse()
  const rows =
    filter === 1
      ? newestFirst.filter((r) => r.isWicket)
      : filter === 2
        ? newestFirst.filter((r) => r.ball === '4' || r.ball === '6')
        : newestFirst
  const latestSeq = balls.at(-1)?.seq
  useEffect(() => { if (auto && wsStatus === 'live' && isOnline) stream.current?.scrollTo({ top: 0 }) }, [auto, wsStatus, isOnline, filter, latestSeq])
  const badgeText =
    !isOnline ? 'OFFLINE' : wsStatus === 'live' ? 'LIVE' : wsStatus === 'reconnecting' ? 'RECONNECTING' : wsStatus === 'connecting' ? 'CONNECTING' : 'ERROR'
  return <section className={`${panel} overflow-hidden`}><div className="space-y-3 border-b border-line p-4"><div className="flex flex-wrap items-center justify-between gap-2"><SectionTitle icon="live">Ball-by-ball commentary</SectionTitle><span role="status" aria-live="polite"><LiveBadge>{badgeText}</LiveBadge></span></div>
    <StatusNotice isOnline={isOnline} wsStatus={wsStatus} offlineText="You are offline. Showing buffered deliveries only."/>
    <div className="flex flex-wrap justify-between gap-2"><Toggle options={['All balls', 'Wickets', 'Boundaries', 'This cycle']} label="Delivery filters" selected={filter} setSelected={setFilter}/><button type="button" className={secondary} aria-pressed={auto} onClick={() => setAuto(!auto)}>{auto ? 'Pause auto-scroll' : 'Resume auto-scroll'}</button></div>
    <button type="button" className="min-h-11 text-left font-semibold text-accent hover:underline disabled:text-muted" disabled={!isOnline || wsStatus === 'connecting'} onClick={onReconnect}>{wsStatus === 'connecting' ? 'Connecting…' : 'Reconnect feed'}</button>
    </div><div ref={stream} role="region" aria-label="Delivery timeline, newest first" tabIndex={0} className="max-h-[440px] overflow-y-auto focus:outline-none">
      {loading && balls.length === 0 ? <LoadingSkeleton/> : error && balls.length === 0 ? <Empty title="Feed unavailable"><p>{error}</p><button type="button" className={`${secondary} mt-3`} disabled={!isOnline} onClick={onReconnect}>Retry</button></Empty> : wsStatus === 'reconnecting' && rows.length === 0 ? <p role="status" className="p-5 text-muted">Reconnecting to the live feed…</p> : rows.length ? rows.map((item) => <CommentaryItem key={item.seq} item={item} latest={item.seq === latestSeq}/>) : <Empty title="No deliveries yet">No deliveries match this filter yet.</Empty>}
    </div></section>
}

const colors = ['#5fe0b7', '#88b8ff', '#d2a6ff']
type LineSeries = { label: string; values: number[] }
function Chart({ title, series, mode = 'line', max = 60, totalOvers = 4 }: { title: string; series: LineSeries[]; mode?: 'line' | 'bar'; max?: number; totalOvers?: number }) {
  const x = (i: number) => 37 + i * (260 / totalOvers)
  const y = (n: number) => 125 - Math.min(n, max) / max * 104
  const ticks = Array.from({ length: totalOvers + 1 }, (_, i) => i)
  return <figure className={`${panel} min-w-0 p-3 sm:p-4`}><figcaption className="font-bold">{title}</figcaption><svg className="mt-3 w-full" viewBox="0 0 320 154" role="img" aria-label={`${title}: ${series.map(s => `${s.label}, latest ${s.values.at(-1) ?? 0}`).join('; ')}`}>
    {[0, 0.25, 0.5, 0.75, 1].map(n => <g key={n}><line x1="37" x2="302" y1={y(n * max)} y2={y(n * max)} stroke="#3b2e3f"/><text x="31" y={y(n * max) + 4} textAnchor="end" fill="#c4afc6" fontSize="12">{Number((n * max).toFixed(1))}</text></g>)}
    {ticks.map(n => <text key={n} x={x(n)} y="145" textAnchor="middle" fill="#c4afc6" fontSize="12">{n}</text>)}
    {series.map(({ label, values }, i) => mode === 'bar' ? <g key={label}>{values.map((n, j) => <rect key={j} x={x(j + 1) - 10} width="20" y={y(n)} height={125 - y(n)} rx="2" fill={colors[i]}/>)}</g> : values.length > 0 && <polyline key={label} points={[[x(0), y(0)], ...values.map((n, j) => [x(j + 1), y(n)])].map(pair => pair.join(',')).join(' ')} fill="none" stroke={colors[i]} strokeWidth="2.5" strokeLinejoin="round"/>)}
  </svg><div className="flex flex-wrap gap-x-3 gap-y-1 text-muted"><span>Over</span>{series.map(({ label }, i) => <span key={label} className="inline-flex items-center gap-1.5"><span className="size-2 rounded-full" style={{ background: colors[i] }}/>{label}</span>)}</div></figure>
}
function Comparisons({ title, rows, max, suffix = '' }: { title: string; rows: [string, number][]; max: number; suffix?: string }) {
  return <section className={`${panel} min-w-0 p-4`}><h3 className="font-bold">{title}</h3><ul className="mt-3 space-y-3">{rows.map(([name, value]) => <li key={name}><div className="flex justify-between gap-2"><span className="min-w-0 break-words text-muted">{name}</span><strong className="shrink-0">{value}{suffix}</strong></div><div className="mt-1 h-1.5 overflow-hidden rounded-full bg-line"><div className="h-full rounded-full bg-accent" style={{ width: `${Math.min(value / max, 1) * 100}%` }}/></div></li>)}</ul></section>
}
export function Analysis({ scoreboard, loading, error, isOnline = true, wsStatus, onRetry }: { scoreboard: ScoreboardSnapshot | null; loading?: boolean; error?: string; isOnline?: boolean; wsStatus?: WsStatus; onRetry?: () => void }) {
  if (loading && !scoreboard) return <LoadingSkeleton/>
  if (error && !scoreboard) return <Empty title="Analytics unavailable"><p>{error}</p>{onRetry && <button type="button" className={`${secondary} mt-3`} onClick={onRetry}>Retry</button>}</Empty>
  if (!scoreboard) return <Empty title="Analytics unavailable">Waiting for live delivery data.</Empty>
  if (scoreboard.overTotals.length === 0) return <Empty title="No over analytics yet">Charts appear as overs begin.</Empty>
  const cumulative: number[] = []
  let running = 0
  for (const r of scoreboard.overTotals) {
    running += r
    cumulative.push(running)
  }
  const runRateSeries = cumulative.map((r, i) => Number((r / (i + 1)).toFixed(2)))
  const battingRows: [string, number][] = [...scoreboard.batters]
    .sort((a, b) => b.runs - a.runs)
    .slice(0, 4)
    .map((b) => [b.name, b.runs])
  const bowlingRows: [string, number][] = [...scoreboard.bowlers]
    .sort((a, b) => b.wickets - a.wickets)
    .slice(0, 4)
    .map((b) => [b.name, b.wickets])
  return <section className="space-y-3"><StatusNotice isOnline={isOnline} wsStatus={wsStatus}/><div className={`${panel} p-4`}><SectionTitle icon="chart">Match analytics</SectionTitle><p className="mt-1 text-muted">Calculated live from stored deliveries ({scoreboard.runs}/{scoreboard.wickets} in {scoreboard.overs} overs).</p></div><div className="grid gap-3 min-[740px]:grid-cols-2 lg:grid-cols-1 min-[1380px]:grid-cols-2">
    <Chart title="Runs progression" max={Math.max(50, scoreboard.target + 5)} totalOvers={scoreboard.totalOvers} series={[{ label: 'India', values: cumulative }]}/>
    <Chart title="Run rate by over" max={20} totalOvers={scoreboard.totalOvers} series={[{ label: 'India', values: runRateSeries }]}/>
    <Chart title="Manhattan · India runs per over" max={20} totalOvers={scoreboard.totalOvers} mode="bar" series={[{ label: 'India', values: scoreboard.overTotals }]}/>
    {battingRows.length > 0 && <Comparisons title="Batting leaders" max={Math.max(25, ...battingRows.map((r) => r[1]))} rows={battingRows}/>}
    {bowlingRows.length > 0 && <Comparisons title="Bowling leaders" max={4} suffix=" wkts" rows={bowlingRows}/>}
  </div></section>
}

function LeaderboardRow({ i, name, avatar, total, count }: { i: number; name: string; avatar: string; total: number; count: number }) {
  return <tr className="border-t border-line"><td className="px-2 py-3 text-muted sm:px-4">{i}</td><td className="px-2 py-3 sm:px-4"><span className="flex items-center gap-2 font-semibold"><span aria-hidden="true" className="hidden size-7 shrink-0 place-items-center rounded-full bg-[#2a3921] text-xs text-accent min-[420px]:grid">{avatar}</span><span className="break-all">{name}</span></span></td><td className="px-2 py-3 text-right font-bold text-accent sm:px-4">{total}</td><td className="px-2 py-3 text-right sm:px-4">{count}</td></tr>
}
export function Leaderboard({ state, isOnline = true, wsStatus }: { state: PredictionsLiveState; isOnline?: boolean; wsStatus?: WsStatus }) {
  return <section className={`${panel} overflow-hidden`}><div className="flex flex-wrap items-center justify-between gap-2 p-4"><div><SectionTitle icon="trophy">Prediction leaderboard</SectionTitle><p className="mt-1 text-muted">Live rankings · 10 points for a correct bucket, 3 for an adjacent bucket.</p></div><button type="button" className={secondary} disabled={!isOnline || state.loading} onClick={state.refresh}>{state.loading ? 'Refreshing…' : 'Refresh'}</button></div>
    {(!isOnline || wsStatus === 'reconnecting') && <div className="px-4 pb-3"><StatusNotice isOnline={isOnline} wsStatus={wsStatus} offlineText="You are offline. Leaderboard updates resume once reconnected."/></div>}
    {state.loading && state.leaderboard.length === 0 ? <LoadingSkeleton/> : state.error && state.leaderboard.length === 0 ? <div className="border-t border-line p-4"><p role="alert" className="text-wicket">{state.error}</p><button type="button" className={`${secondary} mt-3`} disabled={!isOnline} onClick={state.refresh}>Retry</button></div> : state.leaderboard.length === 0 ? <div className="border-t border-line px-4 py-8 text-center text-muted">No settled predictions yet. Submit a prediction for the next over to appear here.</div> : <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="Prediction leaderboard table"><table className="w-full whitespace-nowrap tabular-nums"><thead className="bg-raised text-muted"><tr>{['Rank', 'Fan', 'Points', 'Correct'].map((h, i) => <th scope="col" className={`px-2 py-2 font-medium sm:px-4 ${i >= 2 ? 'text-right' : 'text-left'}`} key={h}>{h}</th>)}</tr></thead><tbody>{state.leaderboard.map((row) => <LeaderboardRow key={row.userId} i={row.rank} name={row.name} avatar={row.avatar} total={row.points} count={row.correct}/>)}</tbody></table></div>}
  </section>
}
function predictionStatus(p: PredictionRecord, currentCycle: number, cycleBalls: BallEvent[]): 'Settled' | 'Locked' | 'Open' {
  if (p.settledAt !== null) return 'Settled'
  if (p.cycle < currentCycle) return 'Locked'
  if (p.cycle === currentCycle && cycleBalls.some((b) => b.overNumber === p.over - 1)) return 'Locked'
  return 'Open'
}
export function Prediction({
  state,
  cycleBalls,
  currentCycle,
  isAuthenticated,
  isOnline = true,
  wsStatus,
}: {
  state: PredictionsLiveState
  cycleBalls: BallEvent[]
  currentCycle: number
  isAuthenticated: boolean
  isOnline?: boolean
  wsStatus?: WsStatus
}) {
  const [choice, setChoice] = useState<PredictionBucket | null>(null)
  const open = state.openWindow
  const submittedForOpen = open
    ? state.myPredictions.find((p) => p.cycle === open.cycle && p.innings === open.innings && p.over === open.over)
    : undefined
  const activeError = state.submitError || state.error
  const latestPrediction = state.myPredictions[0]
  const latestStatus = latestPrediction ? predictionStatus(latestPrediction, currentCycle, cycleBalls) : null

  const badgeLabel = !isOnline
    ? 'Offline'
    : activeError
      ? 'Error'
      : submittedForOpen
        ? 'Locked'
        : wsStatus === 'reconnecting'
          ? 'Reconnecting'
          : latestStatus === 'Settled' && !choice
            ? 'Open · Prev Settled'
            : open
              ? 'Open'
              : state.loading
                ? 'Loading'
                : 'Closed'
  const disabled = !isOnline || !isAuthenticated || !open || !!submittedForOpen || state.submitting

  return <div className="space-y-4"><section className={`${panel} p-4 sm:p-5`}><div className="flex flex-wrap items-center justify-between gap-2"><SectionTitle icon="target">Predict the Next Over</SectionTitle><span role="status" aria-live="polite" className={`rounded px-2 py-1 text-xs font-bold uppercase ${!isOnline || wsStatus === 'reconnecting' || submittedForOpen ? 'bg-[#453719] text-[#ffe094]' : activeError ? 'bg-[#481f2b] text-[#ff9099]' : 'bg-[#3f2947] text-accent'}`}>{badgeLabel}</span></div>
    <div className="mt-3"><StatusNotice isOnline={isOnline} wsStatus={wsStatus} offlineText="You are offline. Reconnect to submit or refresh predictions."/></div>
    {state.loading && !open && !activeError ? <LoadingSkeleton/> : !open && !activeError ? <div className="mt-3 rounded-lg border border-line bg-raised p-4 text-center"><p className="font-semibold">No open prediction window</p><p className="mt-1 text-muted">Waiting for the next over window from the server.</p><button type="button" className={`${secondary} mt-3`} disabled={!isOnline} onClick={state.refresh}>Retry</button></div> : <>
    <p className="mt-2 text-muted">{open ? `India · 2nd innings · Cycle ${open.cycle} · Over ${open.over}${open.wrapsToNextCycle ? ' (next cycle — current cycle is in its final over)' : ''}. Locks when Over ${open.over} begins.` : 'Unable to determine the next open over right now.'}</p>
    <div role="group" aria-label="Prediction buckets" className="mt-4 grid gap-2 sm:grid-cols-3">{bucketOptions.map((b) => {
      const selected = (submittedForOpen?.bucket ?? choice) === b.value
      return <button key={b.value} type="button" aria-pressed={selected} disabled={disabled} className={`${secondary} ${selected ? 'border-accent bg-[#233321] !text-accent' : ''}`} onClick={() => { state.clearSubmitError(); setChoice(b.value) }}>{b.label}</button>
    })}</div>
    <div className="mt-4 flex flex-wrap items-center gap-3">{isAuthenticated ? <button type="button" className={primary} disabled={!choice || disabled} onClick={() => choice && state.submit(choice)}>{state.submitting ? 'Submitting…' : submittedForOpen ? 'Prediction locked' : 'Submit Prediction'}</button> : <a className={primary} href="#/login">Sign in to predict</a>}{activeError && <button type="button" className={secondary} disabled={!isOnline || state.loading} onClick={state.refresh}>Retry</button>}</div>
    </>}
    {activeError && <p role="alert" className="mt-3 text-wicket">{activeError}</p>}
    <div aria-live="polite" className="mt-3 text-muted">{submittedForOpen ? `You picked ${submittedForOpen.bucket} runs for Cycle ${submittedForOpen.cycle} · Over ${submittedForOpen.over}. Your pick is locked in and will settle after the 6th legal ball of Over ${submittedForOpen.over}.` : isAuthenticated ? 'Choose one bucket for the next over. One prediction per fan per over.' : 'Sign in to submit predictions and earn leaderboard points.'}</div>
    {state.myPredictions.length > 0 && <div className="mt-4 border-t border-line pt-4"><h3 className="font-bold">Your predictions</h3><ul className="mt-2 space-y-2">{state.myPredictions.slice(0, 5).map((p) => {
      const status = predictionStatus(p, currentCycle, cycleBalls)
      return <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line bg-raised px-3 py-2">
        <span>Cycle {p.cycle} · Over {p.over} · Pick: <strong className="text-ink">{p.bucket}</strong></span>
        <span className="flex items-center gap-2">
          {status === 'Settled' ? <span className="rounded bg-[#233321] px-2 py-0.5 text-xs font-bold text-accent">Settled · {p.actualRuns} runs ({p.actualBucket}) · +{p.points ?? 0} pts</span> : status === 'Locked' ? <span className="rounded bg-[#453719] px-2 py-0.5 text-xs font-bold text-[#ffe094]">Locked · Over in progress</span> : <span className="rounded bg-[#3f2947] px-2 py-0.5 text-xs font-bold text-accent">Open · Awaiting start</span>}
        </span>
      </li>
    })}</ul></div>}
    </section><Leaderboard state={state} isOnline={isOnline} wsStatus={wsStatus}/></div>
}

function ChatMessage({ message }: { message: ChatMessageItem }) {
  return <article className="flex items-start gap-3"><span aria-hidden="true" className="grid size-9 shrink-0 place-items-center rounded-full bg-[#3f2947] text-xs font-bold text-accent">{initials(message.authorName)}</span><div className="min-w-0"><div className="flex flex-wrap items-center gap-x-2"><h3 className="font-bold">{message.authorName}</h3><time className="text-muted" dateTime={message.createdAt}>{timeLabel(message.createdAt)}</time></div><p className="mt-1 break-words text-muted">{message.text}</p></div></article>
}
export function FanZone({ state, isAuthenticated, isOnline = true, wsStatus }: { state: FanChatState; isAuthenticated: boolean; isOnline?: boolean; wsStatus?: WsStatus }) {
  const [draft, setDraft] = useState('')
  const scroll = useRef<HTMLDivElement>(null)
  const pending = state.feedback.kind === 'sending'
  useEffect(() => { if (state.messages.length && scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight }, [state.messages.length])

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (!isOnline || !draft.trim() || pending) return
    const ok = await state.send(draft)
    if (ok) setDraft('')
  }

  const statusBadge = !isOnline
    ? 'Offline'
    : state.feedback.kind === 'sending'
      ? 'Sending…'
      : state.feedback.kind === 'blocked'
        ? 'Blocked'
        : state.feedback.kind === 'rate-limited'
          ? 'Rate limited'
          : state.feedback.kind === 'error' || state.loadError
            ? 'Error'
            : wsStatus === 'reconnecting'
              ? 'Reconnecting'
              : 'Live chat'

  const hasFeedbackError = state.feedback.kind === 'blocked' || state.feedback.kind === 'rate-limited' || state.feedback.kind === 'error'

  return <section className={`${panel} max-w-4xl overflow-hidden`}><div className="flex flex-wrap items-center justify-between gap-2 border-b border-line p-4"><SectionTitle icon="chat">Match chat</SectionTitle><span role="status" aria-live="polite" className={`inline-flex items-center gap-2 rounded px-2 py-1 text-xs font-bold uppercase ${state.feedback.kind === 'blocked' || state.feedback.kind === 'error' || state.loadError ? 'bg-[#481f2b] text-[#ff9099]' : !isOnline || state.feedback.kind === 'rate-limited' || wsStatus === 'reconnecting' ? 'bg-[#453719] text-[#ffe094]' : 'bg-[#3f2947] text-accent'}`}>{statusBadge}</span></div>
    <p id="fan-chat-rules" className="px-4 pt-3 text-muted">India vs Australia · Real-time moderated chat (max 280 chars, 5 messages per 10s).</p>
    {(!isOnline || wsStatus === 'reconnecting') && <div className="px-4 pt-3"><StatusNotice isOnline={isOnline} wsStatus={wsStatus} offlineText="You are offline. Reconnect to send or receive messages."/></div>}
    <div ref={scroll} tabIndex={0} className="max-h-80 space-y-4 overflow-y-auto p-4 focus:outline-none" role="log" aria-label="Fan messages">
      {state.loading && state.messages.length === 0 ? <LoadingSkeleton/> : state.loadError && state.messages.length === 0 ? <Empty title="Chat unavailable"><p>{state.loadError}</p><button type="button" className={`${secondary} mt-3`} disabled={!isOnline} onClick={state.refresh}>Retry</button></Empty> : state.messages.length ? state.messages.map((message) => <ChatMessage key={message.id} message={message}/>) : <p className="py-4 text-center text-muted">No messages yet. Start the match conversation!</p>}
    </div>
    <form onSubmit={submit} className="border-t border-line p-4">
      {isAuthenticated ? <div className="flex flex-wrap items-center gap-2">
        <label htmlFor="fan-chat-input" className="sr-only">Write a fan message</label>
        <input id="fan-chat-input" className={`${field} min-w-0 flex-1`} aria-describedby={hasFeedbackError ? 'fan-chat-rules fan-chat-feedback' : 'fan-chat-rules'} aria-invalid={hasFeedbackError || undefined} placeholder={isOnline ? 'Add to the conversation…' : 'Offline — reconnect to chat'} value={draft} onChange={(e) => { if (state.feedback.kind !== 'idle' && state.feedback.kind !== 'sending') state.clearFeedback(); setDraft(e.target.value) }} disabled={pending || !isOnline} maxLength={280}/>
        <button className={primary} disabled={!isOnline || !draft.trim() || pending}><Icon name="send" size={16}/> {pending ? 'Sending…' : 'Send'}</button>
      </div> : <div className="flex flex-wrap items-center justify-between gap-2"><p className="text-muted">Sign in to post in Fan Zone.</p><a className={primary} href="#/login">Sign in</a></div>}
      {state.feedback.kind === 'blocked' && <p id="fan-chat-feedback" className="mt-2 text-wicket" role="alert">Blocked: {state.feedback.message}</p>}
      {state.feedback.kind === 'rate-limited' && <p id="fan-chat-feedback" className="mt-2 text-[#ffe094]" role="alert">Rate limit: {state.feedback.message}</p>}
      {state.feedback.kind === 'error' && <p id="fan-chat-feedback" className="mt-2 text-wicket" role="alert">{state.feedback.message}</p>}
      {state.loadError && state.messages.length > 0 && <div className="mt-2 flex flex-wrap items-center gap-2"><p className="text-wicket" role="alert">{state.loadError}</p><button type="button" className={secondary} disabled={!isOnline} onClick={state.refresh}>Retry</button></div>}
    </form>
  </section>
}

type AIMessage = { user: boolean; text: string }
function AIChatPanel({ messages, thinking }: { messages: AIMessage[]; thinking: boolean }) {
  const log = useRef<HTMLDivElement>(null)
  useEffect(() => { if (log.current) log.current.scrollTop = log.current.scrollHeight }, [messages, thinking])
  return <div tabIndex={0} className="min-h-52 max-h-[430px] space-y-3 overflow-y-auto p-4 focus:outline-none sm:p-5" ref={log} role="log" aria-label="Assistant conversation" aria-live="polite">
    {messages.length === 0 && !thinking ? <Empty title="Ask anything about the match">Select a suggested question or type your own below.</Empty> : messages.map(({ user, text }, i) => <div key={i} className={`flex ${user ? 'justify-end' : 'justify-start'}`}><div className={`max-w-[90%] break-words rounded-xl border p-3 ${user ? 'border-[#6d4877] bg-[#3f2947]' : 'border-line bg-raised'}`}><p className="mb-1 font-bold text-accent">{user ? 'You' : 'Ask the Match'}</p><p className="leading-relaxed">{text}</p></div></div>)}
    {thinking && <LoadingSkeleton/>}
  </div>
}
export function Ask({ token, isOnline = true, wsStatus }: { token: string | null; isOnline?: boolean; wsStatus?: WsStatus }) {
  const [messages, setMessages] = useState<AIMessage[]>([{ user: false, text: 'Ask about the current live match cycle — top scorer, required rate, wickets, partnership, or extras. All numbers are calculated from stored balls.' }])
  const [question, setQuestion] = useState('')
  const [thinking, setThinking] = useState(false)
  const [error, setError] = useState('')
  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])
  async function ask(text: string) {
    const value = text.trim()
    if (!isOnline || thinking || !value) return
    if (value.length > 300) return setError('Keep your question under 300 characters and try again.')
    setError(''); setMessages(m => [...m, { user: true, text: value }]); setThinking(true); setQuestion('')
    try {
      const res = await api.ask('demo', value, token ?? undefined)
      if (mountedRef.current) setMessages(m => [...m, { user: false, text: res.answer }])
    } catch (err) {
      if (mountedRef.current) setError(err instanceof Error ? err.message : 'Unable to reach Ask the Match.')
    } finally {
      if (mountedRef.current) setThinking(false)
    }
  }
  const statusLabel = !isOnline ? 'Offline' : thinking ? 'Answering…' : error ? 'Error' : wsStatus === 'reconnecting' ? 'Reconnecting' : 'Ready'
  return <section className={`${panel} max-w-4xl overflow-hidden`}><div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#6d4877] bg-[#341f39] p-4"><div><SectionTitle icon="spark">Ask the Match</SectionTitle><p id="ask-match-hint" className="mt-1 text-muted">Grounded strictly in calculated stats from stored deliveries of the current cycle.</p></div><span role="status" aria-live="polite" className={`rounded px-2 py-1 text-xs font-bold uppercase ${error ? 'bg-[#481f2b] text-[#ff9099]' : !isOnline || wsStatus === 'reconnecting' ? 'bg-[#453719] text-[#ffe094]' : 'bg-[#3f2947] text-accent'}`}>{statusLabel}</span></div>
    {(!isOnline || wsStatus === 'reconnecting') && <div className="px-4 pt-3"><StatusNotice isOnline={isOnline} wsStatus={wsStatus} offlineText="You are offline. Reconnect to ask match questions."/></div>}
    <AIChatPanel messages={messages} thinking={thinking}/>
    <div className="flex flex-wrap gap-2 px-4 pb-4">{suggestedQuestions.map(q => <button type="button" key={q} onClick={() => ask(q)} disabled={thinking || !isOnline} className={secondary}>{q}</button>)}</div><form onSubmit={e => { e.preventDefault(); ask(question) }} className="border-t border-line p-4"><div className="flex flex-wrap items-center gap-2"><label htmlFor="ask-question-input" className="sr-only">Ask a question about the match</label><input id="ask-question-input" className={`${field} min-w-0 flex-1`} aria-describedby={error ? 'ask-match-hint ask-match-error' : 'ask-match-hint'} aria-invalid={error ? true : undefined} placeholder={isOnline ? 'Ask about the match…' : 'Offline — reconnect to ask'} value={question} onChange={e => { if (error) setError(''); setQuestion(e.target.value) }} disabled={!isOnline} maxLength={300}/><button className={primary} disabled={!isOnline || thinking || !question.trim()}><Icon name="send" size={16}/> Ask</button></div>{error && <p id="ask-match-error" role="alert" className="mt-2 text-wicket">{error}</p>}</form>
  </section>
}

export const OAUTH_PKCE_KEY = 'krikbuzz-google-pkce'

export function Auth({
  mode,
  onLogin,
  isOnline = true,
  oauthBusy = false,
  oauthError = '',
  onClearOAuthError,
}: {
  mode: 'login' | 'signup'
  onLogin: (profile: Profile, token: string, remember: boolean) => void
  isOnline?: boolean
  oauthBusy?: boolean
  oauthError?: string
  onClearOAuthError?: () => void
}) {
  const [show, setShow] = useState(false)
  const [busy, setBusy] = useState(false)
  const [googleBusy, setGoogleBusy] = useState(false)
  const [rememberPick, setRememberPick] = useState(true)
  const [error, setError] = useState('')
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])
  const signup = mode === 'signup'
  const working = busy || googleBusy || oauthBusy
  const activeError = error || oauthError

  async function continueWithGoogle() {
    if (!isOnline || working) return
    onClearOAuthError?.()
    setError('')
    setGoogleBusy(true)
    try {
      const redirectTo = `${window.location.origin}${window.location.pathname}`
      const res = await api.googleStart(redirectTo)
      try {
        sessionStorage.setItem(OAUTH_PKCE_KEY, JSON.stringify({ pkceToken: res.pkceToken, remember: signup ? true : rememberPick }))
      } catch { /* Proceed cleanly even if sessionStorage is restricted. */ }
      window.location.assign(res.url)
    } catch (err) {
      if (mounted.current) {
        setError(err instanceof Error ? err.message : 'Unable to start Google sign-in.')
        setGoogleBusy(false)
      }
    }
  }

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (!isOnline || working) return
    onClearOAuthError?.()
    const form = new FormData(e.currentTarget)
    const name = String(form.get('name') ?? '').trim()
    const email = String(form.get('email') ?? '').trim()
    const password = String(form.get('password') ?? '')
    const remember = form.has('remember')
    if (signup && !name) return setError('Enter your full name.')
    if (password.length < 8) return setError('Use at least eight characters for your password.')
    if (signup && password !== form.get('confirm')) return setError('Passwords do not match.')
    setBusy(true); setError('')
    try {
      const result = signup
        ? await api.signup(name, email, password)
        : await api.login(email, password)
      if (mounted.current) onLogin(result.user, result.token, signup ? true : remember)
    } catch (err) {
      if (mounted.current) setError(err instanceof Error ? err.message : 'Authentication failed. Please try again.')
    } finally {
      if (mounted.current) setBusy(false)
    }
  }
  return <div className="mx-auto max-w-md"><PageTitle title={signup ? 'Create account' : 'Sign in'} eyebrow="Krikbuzz Live · Account" description={signup ? 'Create your fan account to sign in to Krikbuzz Live.' : 'Sign in with Google or your email and password.'}/>
    <div className={`${panel} space-y-4 p-5`}>
      <StatusNotice isOnline={isOnline} offlineText="You are offline. Reconnect to sign in or create an account."/>
      {oauthBusy && <p role="status" aria-live="polite" className="rounded-lg border border-accent/40 bg-[#233321] px-3 py-2 text-sm font-semibold text-accent">Completing Google sign-in…</p>}
      <button type="button" onClick={continueWithGoogle} disabled={working || !isOnline} className={`${secondary} w-full border-[#6d4877] bg-raised text-ink hover:border-accent`}>
        <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true" className="shrink-0"><path fill="#EA4335" d="M12 10.2v3.9h5.5c-.2 1.3-1.5 3.8-5.5 3.8-3.3 0-6-2.7-6-6s2.7-6 6-6c1.9 0 3.1.8 3.9 1.5l2.7-2.6C16.9 3.2 14.7 2.3 12 2.3 6.6 2.3 2.3 6.6 2.3 12s4.3 9.7 9.7 9.7c5.6 0 9.3-3.9 9.3-9.5 0-.6-.1-1.1-.2-1.6H12z"/><path fill="#4285F4" d="M21.1 10.6H12v3.5h5.2c-.3 1.4-1.2 2.6-2.6 3.3l3.1 2.4c1.8-1.7 3.4-4.2 3.4-9.2z"/><path fill="#FBBC05" d="M5.9 14.2c-.2-.7-.4-1.4-.4-2.2s.1-1.5.4-2.2L2.8 7.4C2.1 8.8 1.7 10.3 1.7 12s.4 3.2 1.1 4.6l3.1-2.4z"/><path fill="#34A853" d="M12 21.7c2.7 0 5-.9 6.6-2.4l-3.1-2.4c-.9.6-2 .9-3.5.9-2.7 0-4.9-1.8-5.7-4.2l-3.1 2.4c1.6 3.4 5 5.7 8.8 5.7z"/></svg>
        {googleBusy ? 'Redirecting to Google…' : oauthBusy ? 'Completing Google sign-in…' : 'Continue with Google'}
      </button>
      <div className="flex items-center gap-3 text-xs font-semibold tracking-wider text-muted uppercase"><span className="h-px flex-1 bg-line"/><span>or with email</span><span className="h-px flex-1 bg-line"/></div>
      <form className="space-y-4" onSubmit={submit} aria-describedby={activeError ? 'auth-form-error' : undefined}>
        {signup && <label className="block space-y-1"><span className="font-semibold">Full name</span><input className={field} name="name" autoComplete="name" required maxLength={50} disabled={working || !isOnline}/></label>}
        <label className="block space-y-1"><span className="font-semibold">Email</span><input className={field} type="email" name="email" placeholder="fan@example.com" required autoComplete="email" disabled={working || !isOnline}/></label>
        <div><label className="block space-y-1"><span className="font-semibold">Password</span><input className={field} type={show ? 'text' : 'password'} name="password" autoComplete={signup ? 'new-password' : 'current-password'} required minLength={8} disabled={working || !isOnline}/></label><button type="button" aria-pressed={show} className="min-h-11 font-semibold text-accent hover:underline" onClick={() => setShow(!show)}>{show ? 'Hide password' : 'Show password'}</button></div>
        {signup && <label className="block space-y-1"><span className="font-semibold">Confirm password</span><input className={field} type={show ? 'text' : 'password'} name="confirm" required autoComplete="new-password" disabled={working || !isOnline}/></label>}
        {signup ? <label className="flex min-h-11 items-center gap-2"><input type="checkbox" name="terms" className="size-4 accent-accent" required disabled={working || !isOnline}/> I accept the terms to create an account.</label> : <label className="flex min-h-11 items-center gap-2"><input type="checkbox" name="remember" checked={rememberPick} onChange={(e) => setRememberPick(e.target.checked)} className="size-4 accent-accent" disabled={working || !isOnline}/> Remember in this tab</label>}
        {activeError && <p id="auth-form-error" role="alert" className="text-wicket">{activeError}</p>}
        <button className={`${primary} w-full`} disabled={working || !isOnline}>{busy ? 'Working…' : signup ? 'Create account' : 'Sign in'}</button>
        <a href={signup ? '#/login' : '#/signup'} className="inline-flex min-h-11 items-center font-semibold text-accent hover:underline">{signup ? 'Back to sign in' : 'Create an account'}</a>
      </form>
    </div></div>
}

export function Admin({
  matches,
  balls,
  commentaryUsage,
  token,
  role,
  loading = false,
  error = '',
  isOnline = true,
  wsStatus,
  onRetry,
  onRefresh,
}: {
  matches: MatchSummary[]
  balls: BallEvent[]
  commentaryUsage: CommentaryUsage | null
  token: string | null
  role: 'fan' | 'admin' | null
  loading?: boolean
  error?: string
  isOnline?: boolean
  wsStatus?: WsStatus
  onRetry?: () => void
  onRefresh?: () => Promise<void> | void
}) {
  const [tab, setTab] = useState(0)
  const [status, setStatus] = useState('Not checked')
  const [simMessage, setSimMessage] = useState('')
  const [simError, setSimError] = useState('')
  const [simOverrideRunning, setSimOverrideRunning] = useState<boolean | null>(null)
  const [simBusy, setSimBusy] = useState(false)
  const abort = useRef<AbortController | null>(null)
  useEffect(() => () => abort.current?.abort(), [])

  const demoMatch = matches.find((m) => m.id === 'demo')
  useEffect(() => {
    if (typeof demoMatch?.simulatorRunning === 'boolean') {
      setSimOverrideRunning(demoMatch.simulatorRunning)
    }
  }, [demoMatch?.simulatorRunning])

  const latestBall = balls.at(-1)
  const currentCycle = latestBall?.cycle ?? demoMatch?.currentCycle ?? 1
  const latestSeq = Math.max(latestBall?.seq ?? 0, demoMatch?.latestSeq ?? 0)
  const simEnabled = demoMatch?.simulatorEnabled ?? true
  const simRunning = simOverrideRunning ?? demoMatch?.simulatorRunning ?? false
  const simStateLabel = !demoMatch
    ? 'Loading…'
    : !simEnabled
      ? 'Disabled (SIMULATOR_ENABLED=false)'
      : simRunning
        ? 'Running'
        : 'Stopped'
  const roleLabel = role === 'admin' ? 'Admin (verified)' : role === 'fan' ? 'Fan (verified)' : 'Guest (not signed in)'

  async function health() {
    if (!isOnline) return
    abort.current?.abort()
    const controller = new AbortController()
    abort.current = controller
    setStatus('Checking…')
    try {
      const result = await api.health(controller.signal)
      if (!controller.signal.aborted) setStatus(result.status === 'ok' ? 'Backend is healthy (status: ok)' : 'Backend responded')
    }
    catch { if (!controller.signal.aborted) setStatus('Backend unavailable or not configured') }
  }
  async function toggleSim(action: 'start' | 'stop') {
    if (!isOnline || !token || simBusy) return
    setSimBusy(true); setSimMessage(''); setSimError('')
    try {
      const res = await api.simulate('demo', action, token)
      const nextRunning = typeof res.running === 'boolean' ? res.running : action === 'start'
      setSimOverrideRunning(nextRunning)
      setSimMessage(`Simulator ${res.status} (running: ${String(nextRunning)})`)
      await onRefresh?.()
    } catch (err) {
      setSimError(err instanceof Error ? err.message : 'Simulator request failed.')
    } finally {
      setSimBusy(false)
    }
  }
  const isAdmin = role === 'admin'
  const simControls = isAdmin ? (
    <div className="mt-4 space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={!isOnline || !simEnabled || simBusy || simRunning}
          onClick={() => toggleSim('start')}
          className={primary}
        >
          {simBusy ? 'Working…' : 'Start simulator'}
        </button>
        <button
          type="button"
          disabled={!isOnline || !simEnabled || simBusy || !simRunning}
          onClick={() => toggleSim('stop')}
          className={secondary}
        >
          Stop simulator
        </button>
        {onRefresh && (
          <button
            type="button"
            disabled={!isOnline || simBusy}
            onClick={() => onRefresh()}
            className={secondary}
          >
            Refresh status
          </button>
        )}
      </div>
      {!simEnabled && (
        <p className="text-muted">Simulator is disabled on this server instance (SIMULATOR_ENABLED=false).</p>
      )}
      {simMessage && (
        <p role="status" aria-live="polite" className="text-accent">
          {simMessage}
        </p>
      )}
      {simError && (
        <p role="alert" className="text-wicket">
          {simError}
        </p>
      )}
    </div>
  ) : (
    <div role="status" className="mt-4 rounded-lg border border-[#6e5624] bg-[#453719] px-4 py-3">
      <p className="font-bold text-[#ffe094]">Admin access required</p>
      <p className="mt-1 text-sm text-[#ffe094]/90">
        Your server role is <strong>{role ?? 'guest'}</strong>. Only admins can start or stop the simulator (POST /api/matches/demo/simulate returns HTTP 403 for fans even from the browser console).
      </p>
    </div>
  )

  return <><PageTitle title="Admin console" eyebrow="Operations" description={isAdmin ? 'Admin controls verified by the server.' : 'Read-only view. Admin access required to control the simulator.'}/><div className="space-y-3"><StatusNotice isOnline={isOnline} wsStatus={wsStatus} offlineText="You are offline. Live controls and health checks require connectivity."/>
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
      <div className={`${panel} p-4`}><p className="text-xs font-bold tracking-wider text-muted uppercase">Server role</p><p className={`mt-1 text-lg font-bold ${isAdmin ? 'text-accent' : 'text-ink'}`}>{roleLabel}</p></div>
      <div className={`${panel} p-4`}><p className="text-xs font-bold tracking-wider text-muted uppercase">Simulator state</p><p className={`mt-1 text-lg font-bold ${simRunning && simEnabled ? 'text-accent' : 'text-[#ffe094]'}`}>{simStateLabel}</p></div>
      <div className={`${panel} p-4`}><p className="text-xs font-bold tracking-wider text-muted uppercase">Current cycle</p><p className="mt-1 text-lg font-bold tabular-nums text-ink">Cycle {currentCycle}</p></div>
      <div className={`${panel} p-4`}><p className="text-xs font-bold tracking-wider text-muted uppercase">Latest seq</p><p className="mt-1 text-lg font-bold tabular-nums text-ink">#{latestSeq}</p></div>
    </div>
    <Toggle label="Operations sections" options={['Overview', 'Matches', 'Users', 'Activity', 'System']} selected={tab} setSelected={setTab}/><section className={`${panel} p-5`}>
    <SectionTitle icon="shield">{['Overview', 'Match management', 'User overview', 'Match activity', 'System status'][tab]}</SectionTitle>
    {loading && matches.length === 0 ? <LoadingSkeleton/> : error && matches.length === 0 ? <Empty title="Operations data unavailable"><p>{error}</p>{onRetry && <button type="button" className={`${secondary} mt-3`} disabled={!isOnline} onClick={onRetry}>Retry</button>}</Empty> : <>
      {tab === 0 && <>
        <p className="mt-3 text-muted">{matches.length} fixtures · {matches.filter((m) => m.type === 'Live').length} live · {balls.length} deliveries buffered in UI.</p>
        {simControls}
      </>}
      {tab === 1 && <>{matches.length === 0 ? <p className="mt-3 text-muted">No active fixtures loaded yet.</p> : <><p className="mt-3 text-muted">India vs Australia (demo). Starting or stopping the server simulator is enforced on the backend for admin users only.</p>{simControls}</>}</>}
      {tab === 2 && <p className="mt-3 text-muted">Server-verified role: <strong className="text-ink">{role ?? 'guest'}</strong>. Roles are stored in the server-only Postgres profiles table and read via Bearer token verification.</p>}
      {tab === 3 && (balls.length ? <ul className="mt-3 space-y-2 text-muted">{balls.slice(-5).reverse().map((b) => <li key={b.seq} className="break-words">#{b.seq} · Cycle {b.cycle} · {b.over} · {b.bowler} to {b.batter} ({b.ball})</li>)}</ul> : <p className="mt-3 text-muted">No deliveries buffered yet.</p>)}
      {tab === 4 && <><p role="status" aria-live="polite" className="mt-3 text-muted">{status}</p>{commentaryUsage && <p className="mt-2 text-muted">AI commentary quota ({commentaryUsage.dateUtc} UTC): {commentaryUsage.aiCallsToday} / {commentaryUsage.dailyCap} used ({commentaryUsage.remainingToday} remaining, {commentaryUsage.cachedDeliveries} cached deliveries).</p>}<button type="button" className={`${secondary} mt-3`} disabled={!isOnline || status === 'Checking…'} onClick={health}>Check API health</button></>}
    </>}
  </section></div></>
}
