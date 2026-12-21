import { useEffect, useState } from 'react'
import { deliveries } from './demo'

const look: Record<string, [string, string]> = { '0': ['DOT BALL', '#c4afc6'], '1': ['1 RUN', '#5fe0b7'], '2': ['2 RUNS', '#5fe0b7'], '3': ['3 RUNS', '#5fe0b7'], '4': ['FOUR', '#ff9f5a'], '6': ['SIX', '#ff9f5a'], W: ['WICKET', '#ff5c7a'], Wd: ['WIDE', '#f6c85f'], Nb: ['NO BALL', '#f6c85f'] }
const paths: Record<string, string> = { '4': 'M30 95 Q160 80 300 100', '6': 'M30 95 Q150 -60 300 40', W: 'M30 60 Q150 40 262 85' }

function Overlay({ ball, close }: { ball: string; close: () => void }) {
  const [label, color] = look[ball] ?? look['1']
  useEffect(() => { const t = window.setTimeout(close, 1800); return () => window.clearTimeout(t) }, [ball, close])
  const path = paths[ball] ?? 'M30 95 Q120 70 200 100'
  return <button type="button" onClick={close} aria-label={`${label}. Skip animation`} className="rise absolute inset-0 z-10 grid w-full content-center justify-items-center gap-3 rounded-xl bg-[#1c1220]">
    <svg viewBox="0 0 320 130" className="w-full max-w-md" style={{ color }} aria-hidden="true">
      <path d={path} fill="none" stroke="currentColor" strokeWidth="3" pathLength="1" className="trail"/>
      <circle r="7" fill="currentColor" className="fly" style={{ offsetPath: `path('${path}')` }}/>
      {ball === 'W' && <g stroke="currentColor" strokeWidth="5" className="stumps"><path d="M262 70v50M276 70v50M290 70v50"/><path d="M261 65h14m3 0h13" className="bails"/></g>}
    </svg>
    <span className="ball-in font-display text-5xl font-bold" style={{ color }}>{label}</span>
  </button>
}

export default function LivePanel() {
  const [event, setEvent] = useState<{ ball: string; n: number } | null>(null)
  const [picked, setPicked] = useState(0)
  const [close] = useState(() => () => setEvent(null))
  const over = deliveries.filter(d => d[0].startsWith('18.')).slice().reverse()
  const [no, , who, text] = over[picked] ?? deliveries[0]
  const players = [['🏏 Virat Kohli', 'Batter', '63 (37)'], ['🏏 Hardik Pandya', 'Striker', '2 (1)'], ['🎯 Mitchell Starc', 'Bowling', 'Current over']]
  return <section aria-label="On the pitch" className="relative rounded-xl border border-line bg-panel p-4">
    {event && <Overlay key={event.n} ball={event.ball} close={close}/>}
    <div className="grid gap-2 sm:grid-cols-3">{players.map(([name, role, figures]) => <div key={name} className={`rounded-lg border bg-raised p-3 ${role === 'Striker' ? 'border-[#5fe0b7]' : 'border-line'}`}><p className="font-bold">{name}</p><p className="text-muted"><span className={role === 'Striker' ? 'text-accent' : ''}>{role}</span> {figures}</p></div>)}</div>
    <h2 className="mt-4 font-bold">This over</h2>
    <div className="mt-2 flex flex-wrap gap-2">{over.map((d, i) => <button type="button" key={d[0]} aria-pressed={picked === i} onClick={() => setPicked(i)} className={`size-11 rounded-full border-2 font-bold ${picked === i ? 'border-[#5fe0b7]' : 'border-line'}`} style={{ color: look[d[1]]?.[1] }}>{d[1]}</button>)}</div>
    <p className="mt-2 text-muted"><b className="text-ink">{no} {who}.</b> {text}</p>
    <h2 className="mt-4 font-bold">Preview animations (demo)</h2>
    <div className="mt-2 flex flex-wrap gap-2">{Object.keys(look).map(b => <button type="button" key={b} onClick={() => setEvent({ ball: b, n: Date.now() })} className="min-h-11 min-w-11 rounded-lg border border-line bg-raised px-3 font-bold" style={{ color: look[b][1] }}>{b}</button>)}</div>
  </section>
}
