import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { BallIndicator, Empty, Icon, LiveBadge, LoadingSkeleton, PageTitle, field, panel, primary, secondary } from './App'
import { answer, ausBat, ausBowl, ausProgress, deliveries, indBowl, indiaBat, indiaProgress, questions, ranking } from './demo'
import { api, type AuthUser } from './services'

export type Profile = AuthUser
export type PredictionState = { choice: number | null; submitted: number | null; locked?: boolean; settled?: boolean }
export type FanMessage = { id: string; who: string; text: string; time: Date }
const initials = (name: string) => name.trim().slice(0, 2).toUpperCase()
const timeLabel = (date: Date) => date.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })
const buckets = ['0–5 runs', '6–10 runs', '11+ runs']
const points = (state: PredictionState) => state.settled && state.submitted !== null ? state.submitted === 1 ? 10 : 3 : 0

function SectionTitle({ icon, children }: { icon: string; children: ReactNode }) {
  return <h2 className="flex items-center gap-2 text-lg font-bold"><span className="text-accent"><Icon name={icon}/></span>{children}</h2>
}
function Toggle({ options, selected, setSelected, label }: { options: readonly string[]; selected: number; setSelected: (i: number) => void; label: string }) {
  return <div aria-label={label} role="group" className="flex flex-wrap gap-2">{options.map((s, i) => <button type="button" key={s} aria-pressed={i === selected} onClick={() => setSelected(i)} className={`${secondary} ${i === selected ? 'border-accent bg-[#233321] text-accent' : ''}`}>{s}</button>)}</div>
}
function ScorecardTable({ label, heads, rows }: { label: string; heads: string[]; rows: readonly (readonly (string | number)[])[] }) {
  return <section className={`${panel} overflow-hidden`}><h3 className="border-b border-line px-4 py-3 font-bold">{label}</h3><div className="overflow-x-auto" tabIndex={0} role="region" aria-label={label}><table className="w-full whitespace-nowrap text-right tabular-nums"><thead className="bg-raised text-muted"><tr>{heads.map((h, i) => <th scope="col" key={h} className={`px-3 py-2 font-medium ${i < (label === 'Batting' ? 2 : 1) ? 'text-left' : ''}`}>{h}</th>)}</tr></thead><tbody>{rows.map(row => <tr key={row[0]} className="border-t border-line">{row.map((cell, i) => <td key={i} className={`px-3 py-3 ${i === 0 ? 'text-left font-semibold' : i === 1 && label === 'Batting' ? 'text-left text-muted' : ''}`}>{cell}</td>)}</tr>)}</tbody></table></div></section>
}
export function Scorecard() {
  const [innings, setInnings] = useState(1)
  const ind = innings === 1
  const batting = (ind ? indiaBat : ausBat).map(([name, dismissal, r, b, f, s]) => [name, dismissal, r, b, f, s, (r * 100 / b).toFixed(2)])
  return <div className="space-y-3"><div className={`${panel} flex flex-wrap items-center justify-between gap-3 p-4`}><SectionTitle icon="results">Innings scorecard</SectionTitle><Toggle label="Innings" options={['Australia · 1st', 'India · 2nd']} selected={innings} setSelected={setInnings}/></div>
    <ScorecardTable label="Batting" heads={['Batter', 'Dismissal', 'R', 'B', '4s', '6s', 'SR']} rows={batting}/>
    <ScorecardTable label="Bowling" heads={['Bowler', 'O', 'M', 'R', 'W', 'Econ']} rows={ind ? ausBowl : indBowl}/>
    <section className={`${panel} p-4`}><h3 className="font-bold">Innings summary</h3><dl className="mt-2 divide-y divide-line">{[
      ['Extras', ind ? '7 (2 b, 4 wd, 1 nb)' : '7 (3 b, 4 wd)'],
      ['Total', ind ? '178/4 (18.2 overs)' : '200/6 (20 overs)'],
      ['Fall of wickets', ind ? '46/1 · 64/2 · 109/3 · 176/4' : '61/1 · 92/2 · 118/3 · 145/4 · 170/5 · 188/6'],
      ['Partnerships', ind ? '46 · 18 · 45 · 67 · 2*' : '61 · 31 · 26 · 27 · 25 · 18 · 12*'],
    ].map(([title, value]) => <div key={title} className="flex justify-between gap-4 py-3"><dt className="text-muted">{title}</dt><dd className="text-right font-semibold">{value}</dd></div>)}</dl></section>
  </div>
}
function CommentaryItem({ row, latest }: { row: typeof deliveries[number]; latest: boolean }) {
  const [over, ball, context, copy] = row
  return <article className={`flex gap-3 border-b border-line p-4 last:border-b-0 ${latest ? 'bg-[#38243e]' : ''}`}><div className="flex shrink-0 flex-col items-center gap-1"><span className="font-bold tabular-nums">{over}</span><BallIndicator ball={ball}/></div><div><h3 className="font-bold">{context} {latest && <span className="ml-1 rounded bg-[#3f2947] px-1.5 py-0.5 text-xs font-bold text-accent">Latest</span>}</h3><p className="mt-1 leading-relaxed text-muted"><span className="font-semibold text-accent">Demo AI · </span>{copy}</p></div></article>
}
export function Commentary() {
  const [auto, setAuto] = useState(true)
  const [filter, setFilter] = useState(0)
  const [status, setStatus] = useState<'ready' | 'loading' | 'reconnecting'>('ready')
  const timer = useRef<number>(0)
  const stream = useRef<HTMLDivElement>(null)
  const rows = filter === 1 ? deliveries.filter(r => r[1] === 'W') : filter === 2 ? deliveries.filter(r => r[1] === '4' || r[1] === '6') : filter === 3 ? [] : deliveries
  useEffect(() => { if (auto && status === 'ready') stream.current?.scrollTo({ top: 0 }) }, [auto, status, filter])
  useEffect(() => () => window.clearTimeout(timer.current), [])
  return <section className={`${panel} overflow-hidden`}><div className="space-y-3 border-b border-line p-4"><div className="flex flex-wrap items-center justify-between gap-2"><SectionTitle icon="live">Ball-by-ball commentary</SectionTitle><LiveBadge>{status === 'reconnecting' ? 'RECONNECTING' : 'LIVE DEMO'}</LiveBadge></div>
    <div className="flex flex-wrap justify-between gap-2"><Toggle options={['All balls', 'Wickets', 'Boundaries', '1st innings']} label="Delivery filters" selected={filter} setSelected={setFilter}/><button className={secondary} aria-pressed={auto} onClick={() => setAuto(!auto)}>{auto ? 'Pause auto-scroll' : 'Resume auto-scroll'}</button></div>
    <button className="min-h-11 text-left font-semibold text-accent hover:underline disabled:text-muted" disabled={status !== 'ready'} onClick={() => { setStatus('reconnecting'); timer.current = window.setTimeout(() => { setStatus('loading'); timer.current = window.setTimeout(() => setStatus('ready'), 400) }, 550) }}>Refresh demo feed</button>
    </div><div ref={stream} role="region" aria-label="Delivery timeline, newest first" tabIndex={0} className="max-h-[440px] overflow-y-auto">
      {status === 'loading' ? <LoadingSkeleton/> : status === 'reconnecting' ? <p role="status" className="p-5 text-muted">Reconnecting to the demo feed…</p> : rows.length ? rows.map(row => <CommentaryItem key={`${row[0]}-${row[1]}`} row={row} latest={row === deliveries[0]}/>) : <Empty title="No deliveries yet">No commentary is available for this innings in the demo.</Empty>}
    </div></section>
}

const colors = ['#5fe0b7', '#88b8ff', '#d2a6ff']
type LineSeries = { label: string; values: number[] }
function Chart({ title, series, mode = 'line', max = 220 }: { title: string; series: LineSeries[]; mode?: 'line' | 'bar'; max?: number }) {
  const x = (i: number) => 37 + i * (260 / 20)
  const y = (n: number) => 125 - n / max * 104
  return <figure className={`${panel} min-w-0 p-3 sm:p-4`}><figcaption className="font-bold">{title}</figcaption><svg className="mt-3 w-full" viewBox="0 0 320 154" role="img" aria-label={`${title}: ${series.map(s => `${s.label}, latest ${s.values.at(-1)}`).join('; ')}`}>
    {[0, 0.25, 0.5, 0.75, 1].map(n => <g key={n}><line x1="37" x2="302" y1={y(n * max)} y2={y(n * max)} stroke="#3b2e3f"/><text x="31" y={y(n * max) + 4} textAnchor="end" fill="#c4afc6" fontSize="12">{Number((n * max).toFixed(1))}</text></g>)}
    {[0, 5, 10, 15, 20].map(n => <text key={n} x={x(n)} y="145" textAnchor="middle" fill="#c4afc6" fontSize="12">{n}</text>)}
    {series.map(({ label, values }, i) => mode === 'bar' ? <g key={label}>{values.map((n, j) => <rect key={j} x={x(j + 1) - 4} width="8" y={y(n)} height={125 - y(n)} rx="1" fill={colors[i]}/>)}</g> : <polyline key={label} points={[[x(0), y(0)], ...values.map((n, j) => [x(label === 'India' && j === 18 ? 18 + 2 / 6 : j + 1), y(n)])].map(pair => pair.join(',')).join(' ')} fill="none" stroke={colors[i]} strokeWidth="2.5" strokeLinejoin="round"/>)}
  </svg><div className="flex flex-wrap gap-x-3 gap-y-1 text-muted"><span>Over</span>{series.map(({ label }, i) => <span key={label} className="inline-flex items-center gap-1.5"><span className="size-2 rounded-full" style={{ background: colors[i] }}/>{label}</span>)}</div></figure>
}
function Comparisons({ title, rows, max, suffix = '' }: { title: string; rows: [string, number][]; max: number; suffix?: string }) {
  return <section className={`${panel} p-4`}><h3 className="font-bold">{title}</h3><ul className="mt-3 space-y-3">{rows.map(([name, value]) => <li key={name}><div className="flex justify-between gap-2"><span className="text-muted">{name}</span><strong>{value}{suffix}</strong></div><div className="mt-1 h-1.5 overflow-hidden rounded-full bg-line"><div className="h-full rounded-full bg-accent" style={{ width: `${Math.min(value / max, 1) * 100}%` }}/></div></li>)}</ul></section>
}
export function Analysis() {
  return <section className="space-y-3"><div className={`${panel} p-4`}><SectionTitle icon="chart">Match analytics</SectionTitle><p className="mt-1 text-muted">Illustrative demo charts · Australia innings and India chase.</p></div><div className="grid gap-3 min-[740px]:grid-cols-2 lg:grid-cols-1 min-[1380px]:grid-cols-2">
    <Chart title="Runs progression" series={[{ label: 'India', values: indiaProgress }]}/>
    <Chart title="Innings worm" series={[{ label: 'India', values: indiaProgress }, { label: 'Australia', values: ausProgress }]}/>
    <Chart title="Run rate" max={16} series={[{ label: 'India', values: indiaProgress.map((r, i) => r / (i === 18 ? 18 + 2 / 6 : i + 1)) }, { label: 'Australia', values: ausProgress.map((r, i) => r / (i + 1)) }]}/>
    <Chart title="Manhattan · India runs per over" max={20} mode="bar" series={[{ label: 'India', values: indiaProgress.map((r, i) => r - (indiaProgress[i - 1] ?? 0)) }]}/>
    <Comparisons title="India partnerships" max={75} rows={[['Kohli / Pant', 67], ['Rohit / Gill', 46], ['Kohli / Suryakumar', 45], ['Gill / Kohli', 18], ['Kohli / Pandya', 2]]}/>
    <Comparisons title="Batting leaders" max={75} rows={[['Virat Kohli', 63], ['Travis Head', 51], ['Rishabh Pant', 36], ['Mitchell Marsh', 32]]}/>
    <Comparisons title="Bowling leaders" max={4} suffix=" wkts" rows={[['Mitchell Starc', 2], ['Jasprit Bumrah', 2], ['Arshdeep Singh', 2], ['Kuldeep Yadav', 2]]}/>
    <figure className={`${panel} p-4`}><figcaption className="font-bold">Wagon wheel · Virat Kohli</figcaption><svg className="mx-auto my-2 h-40 max-w-full" viewBox="0 0 240 170" role="img" aria-label="Illustrative shot directions for Kohli’s six fours and three sixes"><ellipse cx="120" cy="85" rx="103" ry="76" fill="#2a1926" stroke="#553d4e"/><ellipse cx="120" cy="85" rx="76" ry="55" fill="none" stroke="#4f3949" strokeDasharray="4 4"/><rect x="114" y="64" width="12" height="42" rx="2" fill="#7a6d50"/>{[[29, 79], [55, 32], [106, 14], [200, 39], [217, 81], [46, 126], [149, 150], [188, 137], [90, 148]].map(([x, y], i) => <line key={i} x1="120" y1="85" x2={x} y2={y} stroke={i < 6 ? colors[0] : colors[2]} strokeWidth="2"/>)}</svg><p className="text-muted"><span className="text-accent">●</span> Four &nbsp; <span className="text-[#d2a6ff]">●</span> Six</p></figure>
  </div></section>
}

function LeaderboardRow({ i, name, avatar, total, count }: { i: number; name: string; avatar: string; total: number; count: number }) {
  return <tr className="border-t border-line"><td className="px-2 py-3 text-muted sm:px-4">{i}</td><td className="px-2 py-3 sm:px-4"><span className="flex items-center gap-2 font-semibold"><span aria-hidden="true" className="hidden size-7 shrink-0 place-items-center rounded-full bg-[#2a3921] text-xs text-accent min-[420px]:grid">{avatar}</span><span className="break-all">{name}</span></span></td><td className="px-2 py-3 text-right font-bold text-accent sm:px-4">{total}</td><td className="px-2 py-3 text-right sm:px-4">{count}</td></tr>
}
export function Leaderboard({ state }: { state: PredictionState }) {
  return <section className={`${panel} overflow-hidden`}><div className="p-4"><SectionTitle icon="trophy">Prediction leaderboard</SectionTitle><p className="mt-1 text-muted">Demo rankings · 10 points for a correct bucket, 3 for an adjacent bucket.</p></div><table className="w-full tabular-nums"><thead className="bg-raised text-muted"><tr>{['Rank', 'Fan', 'Points', 'Correct'].map((h, i) => <th scope="col" className={`px-2 py-2 font-medium sm:px-4 ${i >= 2 ? 'text-right' : 'text-left'}`} key={h}>{h}</th>)}</tr></thead><tbody>{ranking.map(([name, avatar, total, count], i) => <LeaderboardRow key={name} i={i + 1} name={name} avatar={avatar} total={total} count={count}/>)}{state.settled && state.submitted !== null && <LeaderboardRow i={ranking.length + 1} name="You (demo)" avatar="YO" total={points(state)} count={points(state) === 10 ? 1 : 0}/>}</tbody></table></section>
}
export function Prediction({ state, setState }: { state: PredictionState; setState: (s: PredictionState) => void }) {
  const disabled = state.submitted !== null || !!state.locked
  return <div className="space-y-4"><section className={`${panel} p-4 sm:p-5`}><div className="flex flex-wrap items-center justify-between gap-2"><SectionTitle icon="target">Predict the Next Over</SectionTitle><span role="status" className="rounded bg-[#3f2947] px-2 py-1 text-xs font-bold text-accent uppercase">{state.settled ? 'Settled' : state.locked ? 'Locked' : 'Open · Demo'}</span></div><p className="mt-2 text-muted">India · 2nd innings · Over 20. Locks when the over begins.</p><div role="group" aria-label="Prediction buckets" className="mt-4 grid gap-2 sm:grid-cols-3">{buckets.map((b, i) => <button key={b} type="button" aria-pressed={state.choice === i} disabled={disabled} className={`${secondary} ${state.choice === i ? 'border-accent bg-[#233321] !text-accent' : ''}`} onClick={() => setState({ ...state, choice: i })}>{b}</button>)}</div><div className="mt-4 flex flex-wrap gap-2"><button className={primary} disabled={state.choice === null || disabled} onClick={() => setState({ ...state, submitted: state.choice })}>{state.submitted !== null ? 'Prediction submitted' : 'Submit Prediction'}</button>{state.submitted !== null && !state.settled && <button className={secondary} onClick={() => setState({ ...state, locked: true, settled: !!state.locked })}>{state.locked ? 'Reveal demo result' : 'Start sample over'}</button>}</div>
    <div aria-live="polite" className="mt-3 text-muted">{state.settled ? `Sample over: 8 runs. ${points(state) === 10 ? 'Correct prediction!' : 'Adjacent bucket.'} You earned ${points(state)} points. The live scoreboard remains a separate snapshot.` : state.submitted !== null ? `You picked ${buckets[state.submitted]}. ${state.locked ? 'The over has begun; predictions are locked.' : 'Start the sample over to preview locking and scoring.'}` : 'Choose one bucket to submit a demo prediction.'}</div>
    </section><Leaderboard state={state}/></div>
}

const initialFans: FanMessage[] = [
  { id: 'f1', who: 'CricketMind', text: 'Kohli is still there. One clean boundary changes the equation.', time: new Date(Date.now() - 180000) },
  { id: 'f2', who: 'BoundaryHunter', text: 'Starc’s wicket at the start of the over was huge.', time: new Date(Date.now() - 120000) },
  { id: 'f3', who: 'TheGoogly', text: 'Two overs of pressure cricket. This is why I love T20.', time: new Date(Date.now() - 60000) },
]
function ChatMessage({ message }: { message: FanMessage }) {
  return <article className="flex items-start gap-3"><span aria-hidden="true" className="grid size-9 shrink-0 place-items-center rounded-full bg-[#3f2947] text-xs font-bold text-accent">{initials(message.who)}</span><div className="min-w-0"><div className="flex flex-wrap items-center gap-x-2"><h3 className="font-bold">{message.who}</h3><time className="text-muted" dateTime={message.time.toISOString()}>{timeLabel(message.time)}</time></div><p className="mt-1 break-words text-muted">{message.text}</p></div></article>
}
export function FanZone({ fans, setFans, profile }: { fans: FanMessage[]; setFans: (messages: FanMessage[]) => void; profile: Profile | null }) {
  const [draft, setDraft] = useState('')
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)
  const scroll = useRef<HTMLDivElement>(null)
  const timer = useRef<number>(0)
  useEffect(() => { if (fans.length && scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight }, [fans])
  useEffect(() => () => window.clearTimeout(timer.current), [])
  function submit(e: FormEvent) {
    e.preventDefault()
    const text = draft.trim()
    if (!text || pending) return
    if (fans.filter(f => Date.now() - f.time.getTime() < 10000).length >= 5) return setError('You’re posting a little quickly. Try again in a few seconds.')
    if (/\b(idiot|stupid|hate you|kill yourself)\b/i.test(text)) return setError('That message wasn’t posted. Please keep the conversation respectful.')
    setError(''); setPending(true)
    timer.current = window.setTimeout(() => { setFans([...fans, { id: crypto.randomUUID(), who: profile?.name ?? 'You (demo)', text, time: new Date() }]); setDraft(''); setPending(false) }, 300)
  }
  return <section className={`${panel} max-w-4xl overflow-hidden`}><div className="flex flex-wrap items-center justify-between gap-2 border-b border-line p-4"><SectionTitle icon="chat">Match chat</SectionTitle><span className="inline-flex items-center gap-2 text-muted"><span className="size-2 rounded-full bg-accent"/> Demo chat</span></div><p className="px-4 pt-3 text-muted">India vs Australia · Messages stay in this tab. Other fans are sample profiles.</p><div ref={scroll} className="max-h-80 space-y-4 overflow-y-auto p-4" role="log" aria-label="Fan messages">{[...initialFans, ...fans].map(message => <ChatMessage key={message.id} message={message}/>)}{pending && <LoadingSkeleton/>}</div><form onSubmit={submit} className="border-t border-line p-4"><div className="flex flex-wrap items-center gap-2"><input className={`${field} flex-1`} aria-label="Write a fan message" placeholder="Add to the conversation…" value={draft} onChange={e => setDraft(e.target.value)} disabled={pending} maxLength={280}/><button className={primary} disabled={!draft.trim() || pending}><Icon name="send" size={16}/> Send</button></div>{error && <p className="mt-2 text-wicket" role="alert">{error}</p>}</form></section>
}

type AIMessage = { user: boolean; text: string }
function AIChatPanel({ messages, thinking }: { messages: AIMessage[]; thinking: boolean }) {
  const log = useRef<HTMLDivElement>(null)
  useEffect(() => { if (log.current) log.current.scrollTop = log.current.scrollHeight }, [messages, thinking])
  return <div className="min-h-52 max-h-[430px] space-y-3 overflow-y-auto p-4 sm:p-5" ref={log} role="log" aria-label="Assistant conversation">
    {messages.map(({ user, text }, i) => <div key={i} className={`flex ${user ? 'justify-end' : 'justify-start'}`}><div className={`max-w-[90%] break-words rounded-xl border p-3 ${user ? 'border-[#6d4877] bg-[#3f2947]' : 'border-line bg-raised'}`}><p className="mb-1 font-bold text-accent">{user ? 'You' : 'Ask the Match · Demo'}</p><p className="leading-relaxed">{text}</p></div></div>)}
    {thinking && <LoadingSkeleton/>}
  </div>
}
export function Ask() {
  const [messages, setMessages] = useState<AIMessage[]>([{ user: false, text: 'I can answer questions about the India vs Australia demo scorecard. Ask me about the chase, a player, or the current partnership.' }])
  const [question, setQuestion] = useState('')
  const [thinking, setThinking] = useState(false)
  const [error, setError] = useState('')
  const timer = useRef<number>(0)
  useEffect(() => () => window.clearTimeout(timer.current), [])
  function ask(text: string) {
    const value = text.trim()
    if (thinking || !value) return
    if (value.length > 300) return setError('Keep your question under 300 characters and try again.')
    setError(''); setMessages(m => [...m, { user: true, text: value }]); setThinking(true); setQuestion('')
    timer.current = window.setTimeout(() => {
      try { setMessages(m => [...m, { user: false, text: answer(value.toLowerCase()) }]) }
      catch { setError('The demo assistant is unavailable. Try asking again.') }
      finally { setThinking(false) }
    }, 400)
  }
  return <section className={`${panel} max-w-4xl overflow-hidden`}><div className="border-b border-[#6d4877] bg-[#341f39] p-4"><SectionTitle icon="spark">Ask the Match</SectionTitle><p className="mt-1 text-muted">Responses come from the bundled demo scorecard, not a live AI service.</p></div><AIChatPanel messages={messages} thinking={thinking}/>
    <div className="flex flex-wrap gap-2 px-4 pb-4">{questions.map(q => <button type="button" key={q} onClick={() => ask(q)} disabled={thinking} className={secondary}>{q}</button>)}</div><form onSubmit={e => { e.preventDefault(); ask(question) }} className="border-t border-line p-4"><div className="flex flex-wrap items-center gap-2"><input className={`${field} flex-1`} aria-label="Ask a question" placeholder="Ask about the match…" value={question} onChange={e => setQuestion(e.target.value)}/><button className={primary} disabled={thinking || !question.trim()}><Icon name="send" size={16}/> Ask</button></div>{error && <p role="alert" className="mt-2 text-wicket">{error}</p>}</form>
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

export function Admin() {
  const [tab, setTab] = useState(0)
  const [status, setStatus] = useState('Not checked')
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
  return <><PageTitle title="Admin preview" eyebrow="Operations · Demo" description="Read-only preview. This screen grants no admin privileges."/><div className="space-y-3"><Toggle label="Operations sections" options={['Overview', 'Matches', 'Users', 'Activity', 'System']} selected={tab} setSelected={setTab}/><section className={`${panel} p-5`}>
    <SectionTitle icon="shield">{['Overview', 'Match management', 'User overview', 'Match activity', 'System status'][tab]}</SectionTitle>
    {tab === 0 && <p className="mt-3 text-muted">4 demo fixtures · 2 live snapshots · 0 backend-authorized sessions.</p>}
    {tab === 1 && <><p className="mt-3 text-muted">India vs Australia · demo fixture. Starting or stopping the server simulator requires a verified admin session and backend authorization.</p><div className="mt-4 flex flex-wrap gap-2"><button disabled className={primary}>Start simulation</button><button disabled className={secondary}>Stop simulation</button></div></>}
    {tab === 2 && <p className="mt-3 text-muted">User records are unavailable. Fans cannot grant themselves admin privileges.</p>}
    {tab === 3 && <ul className="mt-3 space-y-2 text-muted"><li>18.2 · Pandya scores two</li><li>18.1 · Starc dismisses Pant</li><li>17.6 · Kohli takes a single</li></ul>}
    {tab === 4 && <><p role="status" className="mt-3 text-muted">{status}</p><button className={`${secondary} mt-3`} disabled={status === 'Checking…'} onClick={health}>Check API health</button></>}
  </section></div></>
}
