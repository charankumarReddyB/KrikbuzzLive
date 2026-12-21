import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { BallIndicator, Empty, Icon, LiveBadge, LoadingSkeleton, PageTitle, field, panel, primary, secondary } from './App'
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

function SectionTitle({ icon, children }: { icon: string; children: ReactNode }) {
  return <h2 className="flex items-center gap-2 text-lg font-bold"><span className="text-accent"><Icon name={icon}/></span>{children}</h2>
}
function Toggle({ options, selected, setSelected, label }: { options: readonly string[]; selected: number; setSelected: (i: number) => void; label: string }) {
  return <div aria-label={label} role="group" className="flex flex-wrap gap-2">{options.map((s, i) => <button type="button" key={s} aria-pressed={i === selected} onClick={() => setSelected(i)} className={`${secondary} ${i === selected ? 'border-accent bg-[#233321] text-accent' : ''}`}>{s}</button>)}</div>
}
function ScorecardTable({ label, heads, rows }: { label: string; heads: string[]; rows: readonly (readonly (string | number)[])[] }) {
  return <section className={`${panel} overflow-hidden`}><h3 className="border-b border-line px-4 py-3 font-bold">{label}</h3><div className="overflow-x-auto" tabIndex={0} role="region" aria-label={label}><table className="w-full whitespace-nowrap text-right tabular-nums"><thead className="bg-raised text-muted"><tr>{heads.map((h, i) => <th scope="col" key={h} className={`px-3 py-2 font-medium ${i < (label === 'Batting' ? 2 : 1) ? 'text-left' : ''}`}>{h}</th>)}</tr></thead><tbody>{rows.map(row => <tr key={row[0]} className="border-t border-line">{row.map((cell, i) => <td key={i} className={`px-3 py-3 ${i === 0 ? 'text-left font-semibold' : i === 1 && label === 'Batting' ? 'text-left text-muted' : ''}`}>{cell}</td>)}</tr>)}</tbody></table></div></section>
}
export function Scorecard({ scoreboard, loading, error }: { scoreboard: ScoreboardSnapshot | null; loading?: boolean; error?: string }) {
  const [innings, setInnings] = useState(1)
  const ind = innings === 1
  if (ind && loading && !scoreboard) return <LoadingSkeleton />
  if (ind && error && !scoreboard) return <Empty title="Scorecard unavailable">{error}</Empty>
  const batting = scoreboard
    ? scoreboard.batters.map((b) => [b.name, b.dismissal, b.runs, b.balls, b.fours, b.sixes, b.strikeRate])
    : []
  const bowling = scoreboard
    ? scoreboard.bowlers.map((b) => [b.name, b.overs, b.maidens, b.runs, b.wickets, b.economy])
    : []
  return <div className="space-y-3"><div className={`${panel} flex flex-wrap items-center justify-between gap-3 p-4`}><SectionTitle icon="results">Innings scorecard</SectionTitle><Toggle label="Innings" options={['Australia · 1st', 'India · 2nd']} selected={innings} setSelected={setInnings}/></div>
    {ind ? <>
      {batting.length ? <ScorecardTable label="Batting" heads={['Batter', 'Dismissal', 'R', 'B', '4s', '6s', 'SR']} rows={batting}/> : <Empty title="No batting figures yet">Waiting for the first delivery of the innings.</Empty>}
      {bowling.length > 0 && <ScorecardTable label="Bowling" heads={['Bowler', 'O', 'M', 'R', 'W', 'Econ']} rows={bowling}/>}
      {scoreboard && <section className={`${panel} p-4`}><h3 className="font-bold">Innings summary</h3><dl className="mt-2 divide-y divide-line">{[
        ['Extras', `${scoreboard.extras.total} (${scoreboard.extras.wides} wd, ${scoreboard.extras.noballs} nb)`],
        ['Total', `${scoreboard.runs}/${scoreboard.wickets} (${scoreboard.overs} overs)`],
        ['Fall of wickets', scoreboard.fallOfWickets.length ? scoreboard.fallOfWickets.join(' · ') : 'No wickets yet'],
        ['Current partnership', `${scoreboard.partnership.runs} (${scoreboard.partnership.balls} balls)`],
      ].map(([title, value]) => <div key={title} className="flex justify-between gap-4 py-3"><dt className="text-muted">{title}</dt><dd className="text-right font-semibold">{value}</dd></div>)}</dl></section>}
    </> : <section className={`${panel} p-4`}><h3 className="font-bold">Australia · 1st Innings</h3><p className="mt-2 text-muted">Australia posted <strong className="text-ink">44/2 (4.0 overs)</strong>. India require <strong className="text-ink">{scoreboard?.target ?? 45}</strong> runs to win.</p></section>}
  </div>
}
function CommentaryItem({ item, latest }: { item: BallEvent; latest: boolean }) {
  return <article className={`flex gap-3 border-b border-line p-4 last:border-b-0 ${latest ? 'bg-[#38243e]' : ''}`}><div className="flex shrink-0 flex-col items-center gap-1"><span className="font-bold tabular-nums">{item.over}</span><BallIndicator ball={item.ball}/></div><div className="min-w-0 flex-1"><div className="flex flex-wrap items-center gap-2"><h3 className="font-bold">{item.bowler} to {item.batter}</h3>{latest && <span className="rounded bg-[#3f2947] px-1.5 py-0.5 text-xs font-bold text-accent">Latest</span>}<span className="ml-auto text-xs text-muted tabular-nums">#{item.seq}</span></div><p className="mt-1 leading-relaxed text-muted">{item.commentary || <span className="italic">Generating commentary…</span>}</p></div></article>
}
export function Commentary({
  balls,
  cycleBalls,
  wsStatus,
  loading,
  error,
  onReconnect,
}: {
  balls: BallEvent[]
  cycleBalls: BallEvent[]
  wsStatus: WsStatus
  loading: boolean
  error: string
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
  useEffect(() => { if (auto && wsStatus === 'live') stream.current?.scrollTo({ top: 0 }) }, [auto, wsStatus, filter, latestSeq])
  const badgeText =
    wsStatus === 'live' ? 'LIVE' : wsStatus === 'reconnecting' ? 'RECONNECTING' : wsStatus === 'connecting' ? 'CONNECTING' : 'OFFLINE'
  return <section className={`${panel} overflow-hidden`}><div className="space-y-3 border-b border-line p-4"><div className="flex flex-wrap items-center justify-between gap-2"><SectionTitle icon="live">Ball-by-ball commentary</SectionTitle><LiveBadge>{badgeText}</LiveBadge></div>
    <div className="flex flex-wrap justify-between gap-2"><Toggle options={['All balls', 'Wickets', 'Boundaries', 'This cycle']} label="Delivery filters" selected={filter} setSelected={setFilter}/><button className={secondary} aria-pressed={auto} onClick={() => setAuto(!auto)}>{auto ? 'Pause auto-scroll' : 'Resume auto-scroll'}</button></div>
    <button className="min-h-11 text-left font-semibold text-accent hover:underline disabled:text-muted" disabled={wsStatus === 'connecting'} onClick={onReconnect}>Reconnect feed</button>
    </div><div ref={stream} role="region" aria-label="Delivery timeline, newest first" tabIndex={0} className="max-h-[440px] overflow-y-auto">
      {loading && balls.length === 0 ? <LoadingSkeleton/> : error && balls.length === 0 ? <Empty title="Feed unavailable">{error}</Empty> : wsStatus === 'reconnecting' && rows.length === 0 ? <p role="status" className="p-5 text-muted">Reconnecting to the live feed…</p> : rows.length ? rows.map((item) => <CommentaryItem key={item.seq} item={item} latest={item.seq === latestSeq}/>) : <Empty title="No deliveries yet">No deliveries match this filter yet.</Empty>}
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
  return <section className={`${panel} p-4`}><h3 className="font-bold">{title}</h3><ul className="mt-3 space-y-3">{rows.map(([name, value]) => <li key={name}><div className="flex justify-between gap-2"><span className="text-muted">{name}</span><strong>{value}{suffix}</strong></div><div className="mt-1 h-1.5 overflow-hidden rounded-full bg-line"><div className="h-full rounded-full bg-accent" style={{ width: `${Math.min(value / max, 1) * 100}%` }}/></div></li>)}</ul></section>
}
export function Analysis({ scoreboard }: { scoreboard: ScoreboardSnapshot | null }) {
  if (!scoreboard) return <Empty title="Analytics unavailable">Waiting for live delivery data.</Empty>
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
  return <section className="space-y-3"><div className={`${panel} p-4`}><SectionTitle icon="chart">Match analytics</SectionTitle><p className="mt-1 text-muted">Calculated live from stored deliveries ({scoreboard.runs}/{scoreboard.wickets} in {scoreboard.overs} overs).</p></div><div className="grid gap-3 min-[740px]:grid-cols-2 lg:grid-cols-1 min-[1380px]:grid-cols-2">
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
export function Leaderboard({ state }: { state: PredictionsLiveState }) {
  return <section className={`${panel} overflow-hidden`}><div className="flex flex-wrap items-center justify-between gap-2 p-4"><div><SectionTitle icon="trophy">Prediction leaderboard</SectionTitle><p className="mt-1 text-muted">Live rankings · 10 points for a correct bucket, 3 for an adjacent bucket.</p></div><button type="button" className={secondary} onClick={state.refresh}>Refresh</button></div>
    {state.loading && state.leaderboard.length === 0 ? <LoadingSkeleton/> : state.error && state.leaderboard.length === 0 ? <div className="p-4"><p role="alert" className="text-wicket">{state.error}</p></div> : state.leaderboard.length === 0 ? <div className="border-t border-line px-4 py-8 text-center text-muted">No settled predictions yet. Submit a prediction for the next over to appear here.</div> : <table className="w-full tabular-nums"><thead className="bg-raised text-muted"><tr>{['Rank', 'Fan', 'Points', 'Correct'].map((h, i) => <th scope="col" className={`px-2 py-2 font-medium sm:px-4 ${i >= 2 ? 'text-right' : 'text-left'}`} key={h}>{h}</th>)}</tr></thead><tbody>{state.leaderboard.map((row) => <LeaderboardRow key={row.userId} i={row.rank} name={row.name} avatar={row.avatar} total={row.points} count={row.correct}/>)}</tbody></table>}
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
}: {
  state: PredictionsLiveState
  cycleBalls: BallEvent[]
  currentCycle: number
  isAuthenticated: boolean
}) {
  const [choice, setChoice] = useState<PredictionBucket | null>(null)
  const open = state.openWindow
  const submittedForOpen = open
    ? state.myPredictions.find((p) => p.cycle === open.cycle && p.innings === open.innings && p.over === open.over)
    : undefined
  const activeError = state.submitError || state.error
  const latestPrediction = state.myPredictions[0]
  const latestStatus = latestPrediction ? predictionStatus(latestPrediction, currentCycle, cycleBalls) : null

  const badgeLabel = activeError
    ? 'Error'
    : submittedForOpen
      ? 'Locked'
      : latestStatus === 'Settled' && !choice
        ? 'Open · Prev Settled'
        : open
          ? 'Open'
          : 'Loading'
  const disabled = !isAuthenticated || !open || !!submittedForOpen || state.submitting

  return <div className="space-y-4"><section className={`${panel} p-4 sm:p-5`}><div className="flex flex-wrap items-center justify-between gap-2"><SectionTitle icon="target">Predict the Next Over</SectionTitle><span role="status" className={`rounded px-2 py-1 text-xs font-bold uppercase ${activeError ? 'bg-[#481f2b] text-[#ff9099]' : submittedForOpen ? 'bg-[#453719] text-[#ffe094]' : 'bg-[#3f2947] text-accent'}`}>{badgeLabel}</span></div>
    <p className="mt-2 text-muted">{open ? `India · 2nd innings · Cycle ${open.cycle} · Over ${open.over}${open.wrapsToNextCycle ? ' (next cycle — current cycle is in its final over)' : ''}. Locks when Over ${open.over} begins.` : 'Loading next open over from the server…'}</p>
    <div role="group" aria-label="Prediction buckets" className="mt-4 grid gap-2 sm:grid-cols-3">{bucketOptions.map((b) => {
      const selected = (submittedForOpen?.bucket ?? choice) === b.value
      return <button key={b.value} type="button" aria-pressed={selected} disabled={disabled} className={`${secondary} ${selected ? 'border-accent bg-[#233321] !text-accent' : ''}`} onClick={() => { state.clearSubmitError(); setChoice(b.value) }}>{b.label}</button>
    })}</div>
    <div className="mt-4 flex flex-wrap items-center gap-3">{isAuthenticated ? <button className={primary} disabled={!choice || disabled} onClick={() => choice && state.submit(choice)}>{state.submitting ? 'Submitting…' : submittedForOpen ? 'Prediction locked' : 'Submit Prediction'}</button> : <a className={primary} href="#/login">Sign in to predict</a>}</div>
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
    </section><Leaderboard state={state}/></div>
}

function ChatMessage({ message }: { message: ChatMessageItem }) {
  return <article className="flex items-start gap-3"><span aria-hidden="true" className="grid size-9 shrink-0 place-items-center rounded-full bg-[#3f2947] text-xs font-bold text-accent">{initials(message.authorName)}</span><div className="min-w-0"><div className="flex flex-wrap items-center gap-x-2"><h3 className="font-bold">{message.authorName}</h3><time className="text-muted" dateTime={message.createdAt}>{timeLabel(message.createdAt)}</time></div><p className="mt-1 break-words text-muted">{message.text}</p></div></article>
}
export function FanZone({ state, isAuthenticated }: { state: FanChatState; isAuthenticated: boolean }) {
  const [draft, setDraft] = useState('')
  const scroll = useRef<HTMLDivElement>(null)
  const pending = state.feedback.kind === 'sending'
  useEffect(() => { if (state.messages.length && scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight }, [state.messages.length])

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (!draft.trim() || pending) return
    const ok = await state.send(draft)
    if (ok) setDraft('')
  }

  const statusBadge =
    state.feedback.kind === 'sending'
      ? 'Sending…'
      : state.feedback.kind === 'blocked'
        ? 'Blocked'
        : state.feedback.kind === 'rate-limited'
          ? 'Rate limited'
          : state.feedback.kind === 'error' || state.loadError
            ? 'Error'
            : 'Live chat'

  return <section className={`${panel} max-w-4xl overflow-hidden`}><div className="flex flex-wrap items-center justify-between gap-2 border-b border-line p-4"><SectionTitle icon="chat">Match chat</SectionTitle><span role="status" className={`inline-flex items-center gap-2 rounded px-2 py-1 text-xs font-bold uppercase ${state.feedback.kind === 'blocked' || state.feedback.kind === 'error' || state.loadError ? 'bg-[#481f2b] text-[#ff9099]' : state.feedback.kind === 'rate-limited' ? 'bg-[#453719] text-[#ffe094]' : 'bg-[#3f2947] text-accent'}`}>{statusBadge}</span></div>
    <p className="px-4 pt-3 text-muted">India vs Australia · Real-time moderated chat (max 280 chars, 5 messages per 10s).</p>
    <div ref={scroll} className="max-h-80 space-y-4 overflow-y-auto p-4" role="log" aria-label="Fan messages">
      {state.loading && state.messages.length === 0 ? <LoadingSkeleton/> : state.loadError && state.messages.length === 0 ? <Empty title="Chat unavailable">{state.loadError}</Empty> : state.messages.length ? state.messages.map((message) => <ChatMessage key={message.id} message={message}/>) : <p className="py-4 text-center text-muted">No messages yet. Start the match conversation!</p>}
    </div>
    <form onSubmit={submit} className="border-t border-line p-4">
      {isAuthenticated ? <div className="flex flex-wrap items-center gap-2">
        <input className={`${field} flex-1`} aria-label="Write a fan message" placeholder="Add to the conversation…" value={draft} onChange={(e) => { if (state.feedback.kind !== 'idle' && state.feedback.kind !== 'sending') state.clearFeedback(); setDraft(e.target.value) }} disabled={pending} maxLength={280}/>
        <button className={primary} disabled={!draft.trim() || pending}><Icon name="send" size={16}/> {pending ? 'Sending…' : 'Send'}</button>
      </div> : <div className="flex flex-wrap items-center justify-between gap-2"><p className="text-muted">Sign in to post in Fan Zone.</p><a className={primary} href="#/login">Sign in</a></div>}
      {state.feedback.kind === 'blocked' && <p className="mt-2 text-wicket" role="alert">Blocked: {state.feedback.message}</p>}
      {state.feedback.kind === 'rate-limited' && <p className="mt-2 text-[#ffe094]" role="alert">Rate limit: {state.feedback.message}</p>}
      {state.feedback.kind === 'error' && <p className="mt-2 text-wicket" role="alert">{state.feedback.message}</p>}
      {state.loadError && state.messages.length > 0 && <p className="mt-2 text-wicket" role="alert">{state.loadError}</p>}
    </form>
  </section>
}

type AIMessage = { user: boolean; text: string }
function AIChatPanel({ messages, thinking }: { messages: AIMessage[]; thinking: boolean }) {
  const log = useRef<HTMLDivElement>(null)
  useEffect(() => { if (log.current) log.current.scrollTop = log.current.scrollHeight }, [messages, thinking])
  return <div className="min-h-52 max-h-[430px] space-y-3 overflow-y-auto p-4 sm:p-5" ref={log} role="log" aria-label="Assistant conversation">
    {messages.map(({ user, text }, i) => <div key={i} className={`flex ${user ? 'justify-end' : 'justify-start'}`}><div className={`max-w-[90%] break-words rounded-xl border p-3 ${user ? 'border-[#6d4877] bg-[#3f2947]' : 'border-line bg-raised'}`}><p className="mb-1 font-bold text-accent">{user ? 'You' : 'Ask the Match'}</p><p className="leading-relaxed">{text}</p></div></div>)}
    {thinking && <LoadingSkeleton/>}
  </div>
}
export function Ask({ token }: { token: string | null }) {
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
    if (thinking || !value) return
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
  return <section className={`${panel} max-w-4xl overflow-hidden`}><div className="border-b border-[#6d4877] bg-[#341f39] p-4"><SectionTitle icon="spark">Ask the Match</SectionTitle><p className="mt-1 text-muted">Grounded strictly in calculated stats from stored deliveries of the current cycle.</p></div><AIChatPanel messages={messages} thinking={thinking}/>
    <div className="flex flex-wrap gap-2 px-4 pb-4">{suggestedQuestions.map(q => <button type="button" key={q} onClick={() => ask(q)} disabled={thinking} className={secondary}>{q}</button>)}</div><form onSubmit={e => { e.preventDefault(); ask(question) }} className="border-t border-line p-4"><div className="flex flex-wrap items-center gap-2"><input className={`${field} flex-1`} aria-label="Ask a question" placeholder="Ask about the match…" value={question} onChange={e => setQuestion(e.target.value)} maxLength={300}/><button className={primary} disabled={thinking || !question.trim()}><Icon name="send" size={16}/> Ask</button></div>{error && <p role="alert" className="mt-2 text-wicket">{error}</p>}</form>
  </section>
}

export function Auth({ mode, onLogin }: { mode: 'login' | 'signup' | 'reset'; onLogin: (profile: Profile, token: string, remember: boolean) => void }) {
  const [show, setShow] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [done, setDone] = useState(false)
  const timer = useRef<number>(0)
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false; window.clearTimeout(timer.current) }
  }, [])
  const signup = mode === 'signup'
  const reset = mode === 'reset'
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (busy) return
    const form = new FormData(e.currentTarget)
    const name = String(form.get('name') ?? '').trim()
    const email = String(form.get('email') ?? '').trim()
    const password = String(form.get('password') ?? '')
    const remember = form.has('remember')
    if (signup && !name) return setError('Enter your full name.')
    if (!reset && password.length < 8) return setError('Use at least eight characters for your password.')
    if (signup && password !== form.get('confirm')) return setError('Passwords do not match.')
    setBusy(true); setError('')
    if (reset) {
      timer.current = window.setTimeout(() => { if (mounted.current) { setBusy(false); setDone(true) } }, 400)
      return
    }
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
  return <div className="mx-auto max-w-md"><PageTitle title={signup ? 'Create account' : reset ? 'Reset password' : 'Sign in'} eyebrow={reset ? 'Krikbuzz Live · Preview' : 'Krikbuzz Live · Account'} description={signup ? 'Create your fan account to sign in to Krikbuzz Live.' : reset ? 'Password reset is not connected in Phase 1.' : 'Sign in with your email and password.'}/>
    <form className={`${panel} space-y-4 p-5`} onSubmit={submit}>
      {signup && <label className="block space-y-1"><span className="font-semibold">Full name</span><input className={field} name="name" autoComplete="name" required maxLength={50}/></label>}
      <label className="block space-y-1"><span className="font-semibold">Email</span><input className={field} type="email" name="email" placeholder="fan@example.com" required autoComplete="email"/></label>
      {!reset && <><div><label className="block space-y-1"><span className="font-semibold">Password</span><input className={field} type={show ? 'text' : 'password'} name="password" autoComplete={signup ? 'new-password' : 'current-password'} required minLength={8}/></label><button type="button" aria-pressed={show} className="min-h-11 font-semibold text-accent hover:underline" onClick={() => setShow(!show)}>{show ? 'Hide password' : 'Show password'}</button></div>
        {signup && <label className="block space-y-1"><span className="font-semibold">Confirm password</span><input className={field} type={show ? 'text' : 'password'} name="confirm" required autoComplete="new-password"/></label>}
        {signup ? <label className="flex min-h-11 items-center gap-2"><input type="checkbox" name="terms" className="size-4 accent-accent" required/> I accept the terms to create an account.</label> : <div className="flex flex-wrap items-center justify-between gap-x-3"><label className="flex min-h-11 items-center gap-2"><input type="checkbox" name="remember" className="size-4 accent-accent"/> Remember in this tab</label><a href="#/reset" className="inline-flex min-h-11 items-center font-semibold text-accent hover:underline">Forgot password?</a></div>}</>}
      {error && <p role="alert" className="text-wicket">{error}</p>}
      {done && <p role="status" className="text-accent">Reset flow previewed. No email was sent.</p>}
      <button className={`${primary} w-full`} disabled={busy || done}>{busy ? 'Working…' : signup ? 'Create account' : reset ? 'Preview reset' : 'Sign in'}</button>
      <a href={signup || reset ? '#/login' : '#/signup'} className="inline-flex min-h-11 items-center font-semibold text-accent hover:underline">{signup || reset ? 'Back to sign in' : 'Create an account'}</a>
    </form></div>
}

export function Admin({
  matches,
  balls,
  commentaryUsage,
  token,
  role,
}: {
  matches: MatchSummary[]
  balls: BallEvent[]
  commentaryUsage: CommentaryUsage | null
  token: string | null
  role: 'fan' | 'admin' | null
}) {
  const [tab, setTab] = useState(0)
  const [status, setStatus] = useState('Not checked')
  const [simMessage, setSimMessage] = useState('')
  const [simBusy, setSimBusy] = useState(false)
  const abort = useRef<AbortController | null>(null)
  useEffect(() => () => abort.current?.abort(), [])
  async function health() {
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
    if (!token || simBusy) return
    setSimBusy(true); setSimMessage('')
    try {
      const res = await api.simulate('demo', action, token)
      setSimMessage(`Simulator ${res.status} (running: ${String(res.running ?? action === 'start')})`)
    } catch (err) {
      setSimMessage(err instanceof Error ? err.message : 'Simulator request failed.')
    } finally {
      setSimBusy(false)
    }
  }
  const isAdmin = role === 'admin'
  return <><PageTitle title="Admin console" eyebrow="Operations" description={isAdmin ? 'Admin controls verified by the server.' : 'Read-only preview. Admin actions require an admin account.'}/><div className="space-y-3"><Toggle label="Operations sections" options={['Overview', 'Matches', 'Users', 'Activity', 'System']} selected={tab} setSelected={setTab}/><section className={`${panel} p-5`}>
    <SectionTitle icon="shield">{['Overview', 'Match management', 'User overview', 'Match activity', 'System status'][tab]}</SectionTitle>
    {tab === 0 && <p className="mt-3 text-muted">{matches.length} fixtures · {matches.filter((m) => m.type === 'Live').length} live · {balls.length} deliveries buffered.</p>}
    {tab === 1 && <><p className="mt-3 text-muted">India vs Australia (demo). Starting or stopping the server simulator is enforced on the backend for admin users only.</p><div className="mt-4 flex flex-wrap gap-2"><button disabled={!isAdmin || simBusy} onClick={() => toggleSim('start')} className={primary}>Start simulation</button><button disabled={!isAdmin || simBusy} onClick={() => toggleSim('stop')} className={secondary}>Stop simulation</button></div>{simMessage && <p role="status" className="mt-3 text-accent">{simMessage}</p>}</>}
    {tab === 2 && <p className="mt-3 text-muted">Signed in role: {role ?? 'guest'}. Roles are read from the server profiles table.</p>}
    {tab === 3 && <ul className="mt-3 space-y-2 text-muted">{balls.slice(-5).reverse().map((b) => <li key={b.seq}>#{b.seq} · {b.over} · {b.bowler} to {b.batter} ({b.ball})</li>)}</ul>}
    {tab === 4 && <><p role="status" className="mt-3 text-muted">{status}</p>{commentaryUsage && <p className="mt-2 text-muted">AI commentary quota ({commentaryUsage.dateUtc} UTC): {commentaryUsage.aiCallsToday} / {commentaryUsage.dailyCap} used ({commentaryUsage.remainingToday} remaining, {commentaryUsage.cachedDeliveries} cached deliveries).</p>}<button className={`${secondary} mt-3`} disabled={status === 'Checking…'} onClick={health}>Check API health</button></>}
  </section></div></>
}
