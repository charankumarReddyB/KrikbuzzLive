import LivePanel from './LivePanel'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { teams, type Team } from './demo'
import { ApiError, api, type AuthResponse, type BallEvent, type ExternalFeedMeta, type InningsSummaryItem, type MatchSummary, type ScoreboardSnapshot, type StoredIdentity, type UserRole } from './services'
import { deriveMatchFeedBadge, useLiveMatch, type UiFeedBadge, type WsStatus } from './useLiveMatch'
import { usePredictions } from './usePredictions'
import { useFanChat } from './useFanChat'
import { Analysis, Ask, Auth, Admin, FanZone, Leaderboard, OAUTH_PKCE_KEY, Prediction, Scorecard, Commentary } from './Screens'

const paths: Record<string, ReactNode> = {
  home: <><path d="m3 10 9-7 9 7v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z"/><path d="M9 21v-7h6v7"/></>,
  live: <><path d="M5 5a10 10 0 0 0 0 14m14-14a10 10 0 0 1 0 14M8 8a6 6 0 0 0 0 8m8-8a6 6 0 0 1 0 8"/><circle cx="12" cy="12" r="1.5"/></>,
  calendar: <><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M16 3v4M8 3v4M3 10h18m-13 5h2m4 0h2"/></>,
  results: <><rect x="5" y="3" width="14" height="18" rx="2"/><path d="M8 8h8m-8 4h8m-8 4h4"/></>,
  target: <><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1"/></>,
  trophy: <><path d="M8 21h8m-4-4v4M7 4h10v7a5 5 0 0 1-10 0zM7 6H3v2a4 4 0 0 0 4 4m10-6h4v2a4 4 0 0 1-4 4"/></>,
  chat: <path d="M21 11.5a8.5 8.5 0 0 1-8.5 8.5H4l1.7-3.7A8.5 8.5 0 1 1 21 11.5Z"/>,
  spark: <><path d="M11 3l2.4 6.6L20 12l-6.6 2.4L11 21l-2.4-6.6L2 12l6.6-2.4zM19 2v6m-3-3h6"/></>,
  user: <><circle cx="12" cy="8" r="4"/><path d="M4 21v-2a5 5 0 0 1 5-5h6a5 5 0 0 1 5 5v2"/></>,
  bell: <><path d="M18 8a6 6 0 0 0-12 0c0 8-3 8-3 10h18c0-2-3-2-3-10m-8 13h4"/></>,
  search: <><circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 4 4"/></>,
  right: <path d="m9 6 6 6-6 6"/>, left: <path d="m15 6-6 6 6 6"/>, down: <path d="m6 9 6 6 6-6"/>,
  arrow: <path d="M4 12h15m-6-6 6 6-6 6"/>,
  chart: <path d="M3 3v18h18M7 15l5-5 4 2 5-7"/>,
  pin: <><path d="M20 10c0 5-8 11-8 11S4 15 4 10a8 8 0 1 1 16 0Z"/><circle cx="12" cy="10" r="2.5"/></>,
  panel: <><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16"/></>,
  clock: <><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></>,
  shield: <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>,
  bolt: <path d="M13 2 4 14h7l-1 8 10-12h-7z"/>,
  close: <path d="m6 6 12 12M18 6 6 18"/>,
  send: <path d="m3 3 18 9-18 9 4-9zm4 9h14"/>,
  logout: <path d="M12 4H4v16h8m-2-8h11m-4-4 4 4-4 4"/>,
}
export function BatIcon({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="shrink-0 text-accent" aria-hidden="true">
      <path d="m17.5 3.5 3 3-8.5 8.5-3-3z" fill="currentColor" fillOpacity="0.22" />
      <path d="m9 12-5 5" />
      <path d="m3 18 3-3" />
    </svg>
  )
}
export function BallIcon({ size = 13 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" className="shrink-0 text-[#ff8990]" aria-hidden="true">
      <circle cx="12" cy="12" r="8.5" fill="currentColor" fillOpacity="0.18" />
      <path d="M7.5 7.5c2.2 2.2 6.8 6.8 9 9" strokeDasharray="2 2.4" />
    </svg>
  )
}
export function Icon({ name, size = 19 }: { name: string; size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" className="shrink-0" aria-hidden="true">{paths[name]}</svg>
}
export const panel = 'rounded-xl border border-line bg-panel'
export const primary = 'inline-flex min-h-11 items-center justify-center gap-2 rounded-lg bg-accent px-4 font-bold text-[#0d2b22] transition hover:bg-[#8aebcb] disabled:cursor-not-allowed disabled:bg-raised disabled:text-muted'
export const secondary = 'inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-line bg-panel px-3 font-semibold text-ink transition hover:border-muted hover:bg-raised disabled:cursor-not-allowed disabled:text-muted'
export const field = 'min-h-11 w-full rounded-lg border border-line bg-base px-3 text-ink placeholder:text-muted'

export function Logo() {
  return <span className="inline-flex shrink-0 items-center gap-2.5">
    <span className="grid size-9 shrink-0 place-items-center rounded-[9px] bg-accent text-base"><svg viewBox="0 0 32 32" width="27" height="27" fill="none" aria-hidden="true"><path d="m20 5 3 3-9 9-3-3zM11 14l-5 5 4 4 5-5" stroke="currentColor" strokeWidth="2.3" strokeLinejoin="round"/><path d="M18 24h7m-4-3h5" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round"/><circle cx="23.5" cy="15.5" r="2" fill="currentColor"/></svg></span>
    <span className="whitespace-nowrap font-display text-[19px] sm:text-[26px] leading-none font-bold tracking-wide uppercase">Krikbuzz<span className="ml-1 text-accent">Live</span></span>
  </span>
}
export function LiveBadge({ children = 'LIVE' }: { children?: ReactNode }) {
  return <span className="inline-flex w-fit items-center gap-1.5 rounded bg-[#391e25] px-2 py-1 text-xs leading-none font-bold tracking-wider text-[#ff8990]"><span className="size-1.5 animate-pulse rounded-full bg-wicket"/>{children}</span>
}
function resolveTeam(code: string, fallbackName?: string): readonly [string, string] {
  if (code in teams) {
    const [name, flag] = teams[code as Team]
    return [fallbackName ?? name, flag]
  }
  return [fallbackName ?? code, '🏏']
}

export function TeamBadge({ team, large = false }: { team: string; large?: boolean }) {
  const [, flag] = resolveTeam(team)
  if (!large) return <span aria-hidden="true" className="inline-grid w-6 shrink-0 place-items-center text-lg leading-none">{flag}</span>
  return <span aria-hidden="true" className="inline-grid size-12 shrink-0 place-items-center overflow-hidden rounded-full border-2 border-white/20 bg-[#231427] shadow-lg sm:size-14">
    {team === 'IND' ? <svg viewBox="0 0 48 48" className="size-full"><path fill="#ff943e" d="M0 0h48v16H0z"/><path fill="#fff" d="M0 16h48v16H0z"/><path fill="#168c4a" d="M0 32h48v16H0z"/><circle cx="24" cy="24" r="6" fill="none" stroke="#263b81" strokeWidth="1.3"/>{Array.from({ length: 12 }, (_, i) => <path key={i} d="M24 18v6" stroke="#263b81" strokeWidth=".6" transform={`rotate(${i * 30} 24 24)`}/>)}</svg>
      : team === 'AUS' ? <svg viewBox="0 0 48 48" className="size-full"><path fill="#182968" d="M0 0h48v48H0z"/><path stroke="#fff" strokeWidth="4" d="m0 3 24 17M24 3 0 20"/><path stroke="#fff" strokeWidth="7" d="M12 0v23M0 11h24"/><path stroke="#df394b" strokeWidth="3" d="M12 0v23M0 11h24"/><path fill="#fff" d="m13 28 1.5 4 4 .4-3 2.5.9 4.1-3.4-2.3-3.4 2.3.9-4.1-3-2.5 4-.4zm22 3 1 2.4 2.6.2-2 1.7.6 2.7-2.2-1.5-2.2 1.5.6-2.7-2-1.7 2.6-.2zm0-23 1 2.4 2.6.2-2 1.7.6 2.7-2.2-1.5-2.2 1.5.6-2.7-2-1.7 2.6-.2zm-6 10 1 2.4 2.6.2-2 1.7.6 2.7-2.2-1.5-2.2 1.5.6-2.7-2-1.7 2.6-.2zm13-3 1 2.4 2.6.2-2 1.7.6 2.7-2.2-1.5-2.2 1.5.6-2.7-2-1.7 2.6-.2z"/></svg>
      : <span className="text-3xl">{flag}</span>}
  </span>
}
export function BallIndicator({ ball }: { ball: string }) {
  const tones: Record<string, string> = { '0': 'bg-[#2d2231] text-ink', '4': 'bg-[#4a2a20] text-[#ffbd8a]', '6': 'bg-[#3a2a6b] text-[#ead9ff]', W: 'bg-[#481f2b] text-[#ff9099]', Wd: 'bg-[#453719] text-[#ffe094]', Nb: 'bg-[#37193f] text-[#bceaff]', B: 'bg-[#243248] text-[#88b8ff]', Lb: 'bg-[#243248] text-[#88b8ff]' }
  return <span aria-label={({ '0': 'Dot ball', '4': 'Four runs', '6': 'Six runs', W: 'Wicket', Wd: 'Wide', Nb: 'No ball', B: 'Bye', Lb: 'Leg bye' } as Record<string, string>)[ball] ?? `${ball} runs`} className={`${['4','6','W'].includes(ball) ? 'ball-big' : 'ball-in'} grid size-8 shrink-0 place-items-center rounded-full text-sm font-bold ${tones[ball] ?? 'bg-[#322536] text-ink'}`}>{ball}</span>
}
export function LoadingSkeleton() {
  return <div role="status" className="space-y-3 p-5"><span>Loading…</span>{[70, 90, 55].map(n => <div key={n} style={{ width: `${n}%` }} className="h-3 animate-pulse rounded bg-line"/>)}</div>
}
export function Empty({ title, children }: { title: string; children: ReactNode }) {
  return <div className={`${panel} px-5 py-10 text-center`}><h2 className="text-lg font-bold">{title}</h2><div className="mt-2 text-muted">{children}</div></div>
}
const nav = [
  ['home', 'Home', 'home'], ['match', 'Live Matches', 'live'], ['upcoming', 'Upcoming Matches', 'calendar'], ['results', 'Results', 'results'],
  ['predict', 'Predictions', 'target'], ['leaderboard', 'Leaderboard', 'trophy'], ['fans', 'Fan Zone', 'chat'], ['ask', 'Ask AI', 'spark'], ['profile', 'My Profile', 'user'],
] as const
const tabs = ['Overview', 'Summary', 'Scorecard', 'Commentary', 'Analysis', 'Predictions', 'Fan Zone'] as const
type Tab = typeof tabs[number]
const tabSlug = (tab: Tab) => tab.toLowerCase().replace(' ', '-')
const go = (path: string) => `#/${path}`
const matchLink = (id = 'demo', tab: Tab = 'Overview') => go(`match/${id}/${tabSlug(tab)}`)
function RoleBadge({ role }: { role: UserRole | null }) {
  if (role === 'admin') {
    return <span className="inline-flex shrink-0 items-center rounded border border-accent/40 bg-[#1a3326] px-2 py-0.5 text-xs font-bold tracking-wide text-accent uppercase">Admin</span>
  }
  if (role === 'fan') {
    return <span className="inline-flex shrink-0 items-center rounded border border-[#6d4877] bg-[#3f2947] px-2 py-0.5 text-xs font-bold tracking-wide text-[#e7d8ec] uppercase">Fan</span>
  }
  return <span className="inline-flex shrink-0 items-center rounded border border-[#6e5624] bg-[#453719] px-2 py-0.5 text-xs font-bold tracking-wide text-[#ffe094] uppercase">Checking role…</span>
}
function Avatar({ name }: { name?: string }) {
  return <span className="grid size-8 shrink-0 place-items-center rounded-full border border-[#6d4877] bg-[#3f2947] text-xs font-bold text-accent">{name ? name.trim().split(/\s+/).slice(0, 2).map(n => n[0]).join('').toUpperCase() : <Icon name="user" size={16}/>}</span>
}
function NavigationSidebar({ page, collapsed, setCollapsed, user, role }: { page: string; collapsed: boolean; setCollapsed: (value: boolean) => void; user: StoredIdentity | null; role: UserRole | null }) {
  const isAdmin = role === 'admin'
  return <aside className={`sticky top-0 hidden h-dvh shrink-0 flex-col border-r border-line bg-[#231627] transition-[width] lg:flex ${collapsed ? 'w-[76px]' : 'w-[224px]'}`}>
    <div className={`flex h-[72px] items-center border-b border-line ${collapsed ? 'justify-center' : 'px-5'}`}><a href={go('home')} aria-label="Krikbuzz Live home" className={collapsed ? 'block w-9 overflow-hidden' : ''}><Logo/></a></div>
    <nav aria-label="Main navigation" className="min-h-0 flex-1 overflow-y-auto px-3 pt-5">
      {nav.map(([id, label, icon], i) => <div key={id}>
        {(i === 0 || i === 4 || i === 8) && <div className={`${collapsed ? 'h-4' : 'px-2 pb-2 text-xs font-bold tracking-[.15em] text-muted uppercase'} ${i > 0 ? 'mt-5 border-t border-line pt-4' : ''}`}>{!collapsed && (i === 0 ? 'Match centre' : i === 4 ? 'Community' : 'Account')}</div>}
        <a href={id === 'match' ? matchLink() : go(id)} aria-label={label} aria-current={page === id ? 'page' : undefined} title={collapsed ? label : undefined} className={`my-0.5 flex min-h-11 items-center gap-3 rounded-lg px-2.5 font-medium ${collapsed ? 'justify-center' : ''} ${page === id ? 'bg-[#3f2947] font-semibold text-accent' : 'text-muted hover:bg-raised hover:text-ink'}`}><Icon name={icon}/>{!collapsed && <span>{label}</span>}{!collapsed && id === 'match' && <span className="ml-auto size-1.5 rounded-full bg-wicket"/>}</a>
      </div>)}
      {isAdmin && (
        <a href={go('admin')} aria-label="Admin" aria-current={page === 'admin' ? 'page' : undefined} title={collapsed ? 'Admin' : undefined} className={`my-0.5 flex min-h-11 items-center gap-3 rounded-lg px-2.5 font-medium ${collapsed ? 'justify-center' : ''} ${page === 'admin' ? 'bg-[#3f2947] font-semibold text-accent' : 'text-muted hover:bg-raised hover:text-ink'}`}><Icon name="shield"/>{!collapsed && <span>Admin</span>}</a>
      )}
    </nav>
    <div className="border-t border-line p-3">
      <button type="button" className={`flex min-h-11 w-full items-center gap-3 rounded-lg px-2 text-muted hover:bg-raised ${collapsed ? 'justify-center' : ''}`} onClick={() => setCollapsed(!collapsed)} aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}><Icon name="panel"/>{!collapsed && 'Collapse sidebar'}</button>
      <a href={go('profile')} aria-label="My profile" className={`mt-1 flex min-h-11 items-center gap-2 rounded-lg px-2 hover:bg-raised ${collapsed ? 'justify-center' : ''}`}><Avatar name={user?.name}/>{!collapsed && <span className="min-w-0"><span className="block truncate font-semibold">{user?.name ?? 'Guest viewer'}</span><span className="mt-0.5 block">{user ? <RoleBadge role={role}/> : <span className="text-muted">Not signed in</span>}</span></span>}</a>
    </div>
  </aside>
}
function MobileBottomNavigation({ page, isAdmin }: { page: string; isAdmin: boolean }) {
  const items = isAdmin
    ? [nav[0], nav[1], nav[4], nav[6], nav[8], ['admin', 'Admin', 'shield'] as const]
    : [nav[0], nav[1], nav[4], nav[6], nav[8]]
  const shortLabels = isAdmin ? ['Home', 'Matches', 'Predict', 'Fan Zone', 'Profile', 'Admin'] : ['Home', 'Matches', 'Predict', 'Fan Zone', 'Profile']
  return <nav aria-label="Mobile navigation" className={`fixed inset-x-0 bottom-0 z-30 grid ${isAdmin ? 'grid-cols-6' : 'grid-cols-5'} border-t border-line bg-[#231627] px-1 pt-1 pb-[max(4px,env(safe-area-inset-bottom))] lg:hidden`}>
    {items.map(([id, label, icon], i) => <a key={id} href={id === 'match' ? matchLink() : go(id)} aria-current={page === id ? 'page' : undefined} aria-label={label} className={`flex min-h-14 flex-col items-center justify-center gap-1 rounded-md text-[11px] font-semibold sm:text-xs ${page === id ? 'text-accent' : 'text-muted'}`}><Icon name={icon} size={19}/>{shortLabels[i]}</a>)}
  </nav>
}
function NotificationBadge({ unread }: { unread: boolean }) {
  return <span className="relative"><Icon name="bell"/>{unread && <span className="absolute right-0 top-0 size-2 rounded-full border border-base bg-accent"/>}</span>
}
const badgeToneMap: Record<UiFeedBadge, { label: string; text: string; dot: string; pill: string }> = {
  LIVE: { label: 'LIVE', text: 'text-[#b1e6c7]', dot: 'bg-[#27c878] shadow-[0_0_10px_#27c87866]', pill: 'bg-[#1a3326] text-[#9de7bf]' },
  CONNECTING: { label: 'CONNECTING', text: 'text-[#ffe094]', dot: 'bg-[#f6c85f]', pill: 'bg-[#453719] text-[#ffe094]' },
  RECONNECTING: { label: 'RECONNECTING', text: 'text-[#ffe094]', dot: 'bg-[#f6c85f]', pill: 'bg-[#453719] text-[#ffe094]' },
  DELAYED: { label: 'DELAYED', text: 'text-[#ffbd8a]', dot: 'bg-[#ff9f5a]', pill: 'bg-[#4a2a20] text-[#ffbd8a]' },
  COMPLETED: { label: 'COMPLETED', text: 'text-muted', dot: 'bg-muted', pill: 'bg-raised text-muted' },
  'QUOTA EXHAUSTED': { label: 'QUOTA EXHAUSTED', text: 'text-[#ff8990]', dot: 'bg-wicket', pill: 'bg-[#481f2b] text-[#ff9099]' },
  ERROR: { label: 'ERROR', text: 'text-[#ff8990]', dot: 'bg-wicket', pill: 'bg-[#481f2b] text-[#ff9099]' },
}

function formatSyncTime(iso: string | null | undefined): string {
  if (!iso) return 'Not synced yet'
  const ts = Date.parse(iso)
  if (!Number.isFinite(ts)) return 'Unknown'
  return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
}

function Header({ user, role, matches, feedBadge, feedMeta, isOnline }: { user: StoredIdentity | null; role: UserRole | null; matches: MatchSummary[]; feedBadge: UiFeedBadge; feedMeta: ExternalFeedMeta | null; isOnline: boolean }) {
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState<'search' | 'notifications' | null>(null)
  const [unread, setUnread] = useState(true)
  const search = useRef<HTMLInputElement>(null)
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); setOpen('search'); requestAnimationFrame(() => search.current?.focus()) }
      if (e.key === 'Escape') setOpen(null)
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [])
  const found = matches.filter(m => `${m.a} ${m.b} ${resolveTeam(m.a, m.teamAName)[0]} ${resolveTeam(m.b, m.teamBName)[0]} ${m.event}`.toLowerCase().includes(query.toLowerCase().trim()))
  const liveMatches = matches.filter(m => m.type === 'Live')
  const tone = badgeToneMap[feedBadge]
  return <header className="relative z-20 flex min-h-[64px] items-center justify-between gap-2 border-b border-line bg-[#231627] px-3 sm:px-5 lg:h-[72px] lg:px-7">
    <a className="lg:hidden" href={go('home')}><Logo/></a>
    <div className="hidden lg:block">
      <label className="flex min-h-11 w-[286px] items-center gap-3 rounded-lg border border-line bg-base px-3 text-muted"><Icon name="search" size={17}/><input aria-label="Search matches" ref={search} placeholder="Search matches, teams..." className="w-full min-w-0 text-ink placeholder:text-muted focus:outline-none" value={query} onFocus={() => setOpen('search')} onChange={e => { setQuery(e.target.value); setOpen('search') }}/><kbd className="shrink-0 rounded border border-line px-1.5 py-0.5 text-xs">⌘ K</kbd></label>
    </div>
    <div className="ml-auto flex items-center gap-1 sm:gap-2 lg:gap-4">
      {!isOnline && <span className="hidden rounded bg-[#453719] px-2 py-1 text-xs font-bold tracking-wide text-[#ffe094] md:inline-flex">OFFLINE</span>}
      {feedMeta?.quotaExhausted && <span className="hidden rounded bg-[#481f2b] px-2 py-1 text-xs font-bold tracking-wide text-[#ff9099] md:inline-flex">API QUOTA EXHAUSTED · STALE DATA</span>}
      <span className={`hidden items-center gap-2 whitespace-nowrap font-semibold sm:flex ${tone.text}`}><span className={`size-2 rounded-full ${tone.dot}`}/> {tone.label}</span>
      <button type="button" className="grid size-11 place-items-center rounded-lg text-muted hover:bg-raised lg:hidden" aria-label="Search matches" aria-expanded={open === 'search'} onClick={() => setOpen(open === 'search' ? null : 'search')}><Icon name="search"/></button>
      <button type="button" className="grid size-11 place-items-center rounded-lg text-muted hover:bg-raised" aria-label={unread ? 'Notifications, unread' : 'Notifications'} aria-expanded={open === 'notifications'} onClick={() => { setOpen(open === 'notifications' ? null : 'notifications'); setUnread(false) }}><NotificationBadge unread={unread}/></button>
      {!user && <a href={go('login')} className={`${secondary} max-sm:!hidden`}>Sign in</a>}
      <a href={go('profile')} aria-label="My profile" className="inline-flex min-h-11 items-center gap-2 rounded-lg px-1.5 hover:bg-raised"><Avatar name={user?.name}/>{user && <span className="flex items-center gap-1.5"><span className="hidden max-w-32 truncate font-semibold sm:inline">{user.name}</span><RoleBadge role={role}/></span>}</a>
    </div>
    {open && <div className={`${panel} absolute top-[calc(100%+6px)] ${open === 'search' ? 'left-3 right-3 lg:left-7 lg:right-auto lg:w-[350px]' : 'right-3 left-auto w-[min(320px,calc(100%-24px))]'} z-30 p-2 shadow-2xl`}>
      {open === 'search' ? <><input className={`${field} mb-1 lg:hidden`} autoFocus value={query} onChange={e => setQuery(e.target.value)} aria-label="Search match or team" placeholder="Search matches, teams…"/>{found.length ? found.map(m => <a key={m.id} className="flex min-h-11 items-center justify-between gap-2 rounded-lg px-2 hover:bg-raised" href={matchLink(m.id)} onClick={() => { setOpen(null); setQuery('') }}><span className="min-w-0 truncate">{resolveTeam(m.a, m.teamAName)[0]} vs {resolveTeam(m.b, m.teamBName)[0]}</span><span className="shrink-0 text-muted">{m.type}</span></a>) : <p className="p-3 text-muted">No matches found.</p>}</> : <div className="p-2"><div className="flex items-center justify-between"><h2 className="font-bold">Notifications</h2><button type="button" className="grid size-11 place-items-center rounded hover:bg-raised" aria-label="Close notifications" onClick={() => setOpen(null)}><Icon name="close"/></button></div>{!isOnline && <p className="px-1 py-2 text-xs font-semibold text-[#ffe094]">Offline — reconnect for real-time updates.</p>}{feedMeta?.quotaExhausted && <p className="px-1 py-2 text-xs font-semibold text-[#ff9099]">External Cricket API quota exhausted; snapshot preserved.</p>}{liveMatches.length ? liveMatches.slice(0, 3).map((m) => <a key={m.id} href={matchLink(m.id)} onClick={() => setOpen(null)} className="flex min-h-11 items-center justify-between gap-2 rounded-lg px-1 text-muted hover:text-accent"><span className="min-w-0 truncate">{resolveTeam(m.a, m.teamAName)[0]} vs {resolveTeam(m.b, m.teamBName)[0]} · {feedBadge}</span><Icon name="right" size={16}/></a>) : <p className="p-2 text-muted">No active live match alerts right now.</p>}</div>}
    </div>}
  </header>
}
function isExternalDataStale(m: MatchSummary, feedMeta: ExternalFeedMeta | null): boolean {
  if (m.source !== 'live-api') return false
  if (
    feedMeta?.quotaExhausted ||
    feedMeta?.stale ||
    feedMeta?.rateLimited ||
    feedMeta?.state === 'delayed' ||
    feedMeta?.state === 'error'
  ) {
    return true
  }
  const iso = m.lastUpdatedAt ?? feedMeta?.lastUpdatedAt ?? null
  if (!iso) return true
  const ts = Date.parse(iso)
  if (!Number.isFinite(ts)) return true
  const maxAgeMs = (feedMeta?.cacheTtlMs ?? 180_000) * 2
  return Date.now() - ts > maxAgeMs
}

function MatchCard({ match: m, active = false, feedMeta }: { match: MatchSummary; active?: boolean; feedMeta: ExternalFeedMeta | null }) {
  const isReal = m.source === 'live-api'
  const isExternal = m.source !== 'demo'
  const quotaOut = isExternal && Boolean(feedMeta?.quotaExhausted)
  const isStale = isReal ? isExternalDataStale(m, feedMeta) : isExternal && Boolean(feedMeta?.stale || feedMeta?.rateLimited)
  const realUpdated = formatSyncTime(m.lastUpdatedAt ?? feedMeta?.lastUpdatedAt)
  return <a href={matchLink(m.id)} aria-current={active ? 'page' : undefined} className={`block min-w-0 rounded-xl border px-3.5 py-3 transition hover:border-accent ${active ? 'border-[#8a5c96] bg-[#341f39]' : 'border-line bg-panel'}`}>
    <div className="mb-2 flex items-center justify-between gap-2"><span className="truncate text-xs font-semibold text-muted">{m.event}</span>{m.type === 'Result' ? <span className="shrink-0 rounded bg-raised px-2 py-1 text-xs font-bold tracking-wide text-muted uppercase">Final</span> : quotaOut ? <span className="shrink-0 rounded bg-[#481f2b] px-2 py-1 text-xs font-bold tracking-wide text-[#ff9099] uppercase">Stale · Quota</span> : isStale ? <span className="shrink-0 rounded bg-[#4a2a20] px-2 py-1 text-xs font-bold tracking-wide text-[#ffbd8a] uppercase">Delayed · Old</span> : m.type === 'Live' ? <LiveBadge>{isReal ? 'LIVE' : 'SIMULATED'}</LiveBadge> : <span className="shrink-0 rounded bg-raised px-2 py-1 text-xs font-bold tracking-wide text-muted uppercase">{m.type}</span>}</div>
    {([[m.a, m.sa], [m.b, m.sb]] as const).map(([team, score]) => <div key={team} className="flex min-h-6 items-center gap-2"><TeamBadge team={team}/><span className="font-bold">{team}</span><span className="ml-auto whitespace-nowrap font-semibold tabular-nums">{score}</span></div>)}
    <p className={`mt-2 truncate border-t border-line pt-2 font-medium ${active ? 'text-accent' : 'text-muted'}`}>{quotaOut ? `Old snapshot · ${m.status}` : m.status}</p>
    {isReal && <p className="mt-1 truncate text-[11px] text-muted">Real data, updated at {realUpdated} · CricketData.org</p>}
  </a>
}
function MatchStrip({ matches, selected, feedMeta }: { matches: MatchSummary[]; selected?: string; feedMeta: ExternalFeedMeta | null }) {
  const ref = useRef<HTMLDivElement>(null)
  const scroll = (dir: number) => ref.current?.scrollBy({ left: dir * 260 })
  const stripTag = feedMeta?.quotaExhausted ? 'QUOTA EXHAUSTED · STALE' : feedMeta?.stale ? 'STALE DATA' : 'LIVE'
  const stripTone = feedMeta?.quotaExhausted ? 'bg-[#481f2b] text-[#ff9099]' : feedMeta?.stale ? 'bg-[#4a2a20] text-[#ffbd8a]' : 'bg-raised text-muted'
  return <section aria-label="Match strip">
    <div className="mb-2 flex min-h-11 items-center justify-between gap-2"><div className="flex items-center gap-2"><Icon name="bolt" size={17}/><h2 className="font-bold tracking-wide">Match ticker</h2><span className={`rounded px-2 py-1 text-xs font-bold tracking-wide uppercase ${stripTone}`}>{stripTag}</span></div><div className="flex items-center gap-1"><a className="mr-1 inline-flex min-h-11 items-center gap-1 text-accent hover:underline" href={go('home')}>All matches <Icon name="arrow" size={14}/></a><button type="button" className="hidden size-11 place-items-center rounded-lg border border-line text-muted hover:bg-raised sm:grid" onClick={() => scroll(-1)} aria-label="Previous match cards"><Icon name="left" size={15}/></button><button type="button" className="hidden size-11 place-items-center rounded-lg border border-line text-muted hover:bg-raised sm:grid" onClick={() => scroll(1)} aria-label="Next match cards"><Icon name="right" size={15}/></button></div></div>
    <div ref={ref} className="flex snap-x gap-3 overflow-x-auto pb-1 [scrollbar-width:thin] [scrollbar-color:var(--color-line)_transparent]">{matches.map(m => <div className="w-[242px] shrink-0 snap-start xl:w-[calc((100%-2.25rem)/4)]" key={m.id}><MatchCard match={m} active={m.id === selected} feedMeta={feedMeta}/></div>)}</div>
  </section>
}
function LiveScoreboard({ m, scoreboard, feedMeta }: { m: MatchSummary; scoreboard: ScoreboardSnapshot | null; feedMeta: ExternalFeedMeta | null }) {
  const demo = m.id === 'demo'
  const isReal = m.source === 'live-api'
  const sb = scoreboard ?? m.scoreboard
  const [imageFailed, setImageFailed] = useState(false)
  const isExternalStale = !demo && (isReal ? isExternalDataStale(m, feedMeta) : Boolean(feedMeta?.quotaExhausted || feedMeta?.stale || feedMeta?.rateLimited))
  const updatedTimeText = formatSyncTime(m.lastUpdatedAt ?? feedMeta?.lastUpdatedAt)
  return <section aria-label="Live scoreboard" className="relative isolate overflow-hidden rounded-xl border border-[#433246] bg-[#251429]">
    {!imageFailed && <img src={`${import.meta.env.BASE_URL}cricket-stadium.png`} onError={() => setImageFailed(true)} alt="" className="pointer-events-none absolute inset-0 -z-20 size-full object-cover object-[center_56%] grayscale"/>}
    <div className="absolute inset-0 -z-10 bg-[linear-gradient(180deg,#2a1b2fcc_0%,#231627bb_48%,#1c1220f7_100%)]"/>
    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 px-3 py-3 sm:px-5"><span className="text-sm font-semibold text-[#d6e2e8]">{demo ? `4-Over T20 Shootout (Simulated Demo) · Cycle ${m.currentCycle}` : m.event}</span>{demo ? <LiveBadge>SIMULATED</LiveBadge> : feedMeta?.quotaExhausted ? <span className="rounded bg-[#481f2b] px-2 py-1 text-xs font-bold tracking-wider text-[#ff9099]">QUOTA EXHAUSTED · STALE DATA</span> : isExternalStale ? <span className="rounded bg-[#4a2a20] px-2 py-1 text-xs font-bold tracking-wider text-[#ffbd8a]">STALE DATA · NOT LIVE</span> : m.type === 'Live' ? <LiveBadge/> : <span className="font-bold text-muted">{m.type === 'Result' ? 'FINAL' : m.type}</span>}</div>
    {isReal && <div className="border-b border-white/10 bg-[#170d19cc] px-4 py-1.5 text-center text-xs text-muted">{isExternalStale ? `Old snapshot (not shown as live) · Real data, updated at ${updatedTimeText}` : `Real data, updated at ${updatedTimeText}`} · Data by <strong className="text-ink">CricketData.org</strong></div>}
    {!demo && isExternalStale && <div className="border-b border-[#ff9099]/25 bg-[#481f2b]/90 px-4 py-2 text-center text-xs font-semibold text-[#ffb5bc]">Historical snapshot — Cricket API quota exhausted / stale ({feedMeta?.callsToday ?? feedMeta?.hitsToday ?? '?'} / {feedMeta?.dailyCap ?? feedMeta?.hitsLimit ?? '?'} daily calls). Last successful update: {updatedTimeText}.</div>}
    <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-2 px-3 pb-3 pt-4 text-center sm:gap-5 sm:px-6">
      {([[m.a, m.sa, m.teamAName], [m.b, m.sb, m.teamBName]] as const).map(([t, values, fullName], i) => {
        const [score, over] = values.split(' (')
        return <div key={`${t}-${i}`} className={`${i === 1 ? 'col-start-3 row-start-1' : ''} flex min-w-0 flex-col items-center gap-1 sm:flex-row sm:justify-center sm:gap-3 ${i === 1 ? 'sm:flex-row-reverse sm:text-right' : 'sm:text-left'}`}><TeamBadge team={t} large/><div className="min-w-0"><p className="break-words font-bold">{resolveTeam(t, fullName)[0]}</p><p className={`font-display text-[32px] leading-[.95] font-bold tracking-wide tabular-nums sm:text-[51px] ${i === 0 && demo ? 'text-accent' : 'text-ink'}`}>{score || '—'}</p><p className="mt-1 text-muted">{over ? `${over.replace(')', '')} overs` : '—'}</p></div></div>
      })}
      <span className="col-start-2 row-start-1 rounded-full border border-white/15 bg-[#201224] px-2.5 py-1.5 text-xs font-bold text-muted">VS</span>
    </div>
    <p className="mx-2 mb-4 text-center font-bold text-accent">{sb?.statusText ?? m.status}</p>
    {demo && sb && <div className="grid grid-cols-2 border-t border-white/10 bg-[#170d19e0] sm:grid-cols-4">{[
      ['Current RR', sb.runRate.toFixed(2)],
      ['Required RR', sb.requiredRate !== null ? sb.requiredRate.toFixed(2) : '—'],
      ['Target', String(sb.target)],
      ['Partnership', `${sb.partnership.runs} (${sb.partnership.balls})`],
    ].map(([label, value]) => <div key={label} className="border-r border-b border-white/10 px-2 py-2.5 text-center last:border-r-0 sm:border-b-0"><p className="text-muted">{label}</p><p className="mt-0.5 font-display text-2xl leading-none font-bold tabular-nums">{value}</p></div>)}</div>}
  </section>
}
function PlayerStats({ scoreboard, loading, error, onRetry }: { scoreboard: ScoreboardSnapshot | null; loading?: boolean; error?: string; onRetry?: () => void }) {
  if (loading && !scoreboard) return <LoadingSkeleton/>
  if (error && !scoreboard) return <Empty title="Player figures unavailable"><p>{error}</p>{onRetry && <button type="button" className={`${secondary} mt-3`} onClick={onRetry}>Retry</button>}</Empty>
  if (!scoreboard || scoreboard.batters.length === 0) return <Empty title="Waiting for deliveries">Player figures appear as soon as balls arrive.</Empty>
  const activeBatters = scoreboard.batters.filter((b) => b.notOut)
  const batterRows = (activeBatters.length ? activeBatters : scoreboard.batters.slice(-2)).map((b) => ({
    key: b.name,
    isStriker: b.name === scoreboard.striker && b.notOut,
    name: `${b.name}${b.name === scoreboard.striker ? ' *' : ''}`,
    cells: [b.runs, b.balls, b.fours, b.sixes, b.strikeRate],
  }))
  const bowler = scoreboard.bowlers.find((b) => b.name === scoreboard.currentBowler) ?? scoreboard.bowlers.at(-1)
  const bowlerRows = bowler
    ? [{
        key: bowler.name,
        isCurrentBowler: bowler.name === scoreboard.currentBowler,
        name: bowler.name,
        cells: [bowler.overs, bowler.maidens, bowler.runs, bowler.wickets, bowler.economy],
      }]
    : []
  return <section className={`${panel} min-w-0 overflow-hidden`}><div className="flex min-h-12 items-center gap-2 border-b border-line px-4"><span className="text-accent"><Icon name="live" size={17}/></span><h2 className="font-bold">On the field</h2><span className="ml-auto text-muted">2nd innings</span></div>
    <div className="overflow-x-auto"><table className="w-full whitespace-nowrap text-right tabular-nums"><thead className="bg-raised text-muted"><tr>{['Batter', 'R', 'B', '4s', '6s', 'SR'].map((c, i) => <th scope="col" key={c} className={i === 0 ? 'px-3 py-2 text-left font-medium sm:px-4' : 'px-1.5 py-2 font-medium last:pr-3 sm:px-2 sm:last:pr-4'}>{c}</th>)}</tr></thead><tbody>{batterRows.map((row) => <tr key={row.key} className="border-t border-line"><td className="px-3 py-2.5 text-left font-semibold sm:px-4"><span className="inline-flex items-center gap-1.5">{row.isStriker && <BatIcon size={13}/>}<span className={row.isStriker ? 'text-ink' : ''}>{row.name}</span></span></td>{row.cells.map((v, i) => <td key={i} className={`px-1.5 py-2.5 last:pr-3 sm:px-2 sm:last:pr-4 ${i === 0 ? 'font-bold text-accent' : ''}`}>{v}</td>)}</tr>)}</tbody></table></div>
    {bowlerRows.length > 0 && <div className="overflow-x-auto"><table className="w-full whitespace-nowrap text-right tabular-nums"><thead className="bg-raised text-muted"><tr>{['Bowler', 'O', 'M', 'R', 'W', 'Econ'].map((c, i) => <th scope="col" key={c} className={i === 0 ? 'px-3 py-2 text-left font-medium sm:px-4' : 'px-1.5 py-2 font-medium last:pr-3 sm:px-2 sm:last:pr-4'}>{c}</th>)}</tr></thead><tbody>{bowlerRows.map((row) => <tr key={row.key} className="border-t border-line"><td className="px-3 py-2.5 text-left font-semibold sm:px-4"><span className="inline-flex items-center gap-1.5">{row.isCurrentBowler && <BallIcon size={12}/>}<span>{row.name}</span></span></td>{row.cells.map((v, i) => <td key={i} className={`px-1.5 py-2.5 last:pr-3 sm:px-2 sm:last:pr-4 ${i === 0 ? 'font-bold text-accent' : ''}`}>{v}</td>)}</tr>)}</tbody></table></div>}
  </section>
}
function RecentBalls({ cycleBalls }: { cycleBalls: BallEvent[] }) {
  const recent = cycleBalls.slice(-6)
  return <section className={`${panel} px-4 py-3`}><div className="flex flex-wrap items-center justify-between gap-1"><h2 className="font-bold">Recent deliveries</h2><a href={matchLink('demo', 'Commentary')} className="inline-flex min-h-11 items-center gap-1 font-semibold text-accent hover:underline">Commentary <Icon name="right" size={14}/></a></div><div className="flex flex-wrap items-center gap-2"><span className="mr-1 text-muted">Last 6 balls</span>{recent.length ? recent.map(b => <BallIndicator key={b.seq} ball={b.ball}/>) : <span className="text-muted">None yet</span>}</div></section>
}
function InsightRail({ scoreboard }: { scoreboard: ScoreboardSnapshot | null }) {
  const chaseCopy = scoreboard
    ? scoreboard.runsNeeded === 0
      ? `India reached ${scoreboard.runs}/${scoreboard.wickets} in ${scoreboard.overs} overs to complete the chase.`
      : `India need ${scoreboard.runsNeeded} from ${scoreboard.ballsRemaining} balls at a required rate of ${(scoreboard.requiredRate ?? 0).toFixed(2)}.`
    : 'Connecting to live match scoreboard…'
  return <aside aria-label="Match insights" className="grid min-w-0 content-start gap-4 sm:grid-cols-2 xl:grid-cols-1">
    <section className={`${panel} p-4`}><h2 className="flex items-center gap-2 font-bold"><span className="text-accent"><Icon name="chart" size={18}/></span> Chase meter</h2><div className="mt-5 flex justify-between"><div><p className="text-muted">Scored</p><p className="font-display text-[34px] leading-none font-bold text-accent">{scoreboard ? `${scoreboard.runs}/${scoreboard.wickets}` : '—'}</p></div><div className="text-right"><p className="text-muted">Needed</p><p className="font-display text-[34px] leading-none font-bold text-[#88b8ff]">{scoreboard ? scoreboard.runsNeeded : '—'}</p></div></div><div className="mt-3 flex h-2 gap-1 overflow-hidden rounded-full bg-raised" aria-hidden="true"><span className="rounded-full bg-accent transition-all" style={{ width: `${scoreboard ? Math.min(100, Math.round((scoreboard.runs / scoreboard.target) * 100)) : 0}%` }}/></div><p className="mt-3 text-muted">{scoreboard?.statusText ?? 'Waiting for live feed'}</p></section>
    <section className="rounded-xl border border-[#6d4877] bg-[#341f39] p-4"><div className="flex items-center gap-2"><span className="grid size-8 place-items-center rounded-lg bg-[#4a2f52] text-accent"><Icon name="spark" size={17}/></span><h2 className="font-bold">Match snapshot</h2><span className="ml-auto rounded bg-[#4a2f52] px-2 py-1 text-xs font-bold text-accent">LIVE</span></div><p className="mt-3 leading-relaxed text-[#c5d2c3]">{chaseCopy}</p><a href={go('ask')} className="mt-2 inline-flex min-h-11 items-center gap-2 font-bold text-accent hover:underline">Ask the Match <Icon name="arrow" size={16}/></a></section>
    <section className={`${panel} p-4`}><h2 className="flex items-center gap-2 font-bold"><span className="text-accent"><Icon name="target" size={18}/></span> Predict the next over</h2><p className="mt-2 text-muted">How many runs will India score next over?</p><a href={matchLink('demo', 'Predictions')} className={`${primary} mt-3 w-full`}>Make a prediction <Icon name="arrow" size={16}/></a></section>
  </aside>
}

function ConnectionBanner({ online, wsStatus, feedMeta, onReconnect }: { online: boolean; wsStatus: WsStatus; feedMeta: ExternalFeedMeta | null; onReconnect: () => void }) {
  return <div role="status" aria-live="polite">
    {!online && <p className="rise bg-[#453719] px-4 py-2 text-center font-semibold text-[#ffe094]">You are offline. Scores may be out of date until your connection returns.</p>}
    {online && wsStatus === 'reconnecting' && <p className="rise bg-[#453719] px-4 py-2 text-center font-semibold text-[#ffe094]">Connection interrupted — reconnecting and catching up missed deliveries…</p>}
    {online && wsStatus === 'error' && <p className="rise flex flex-wrap items-center justify-center gap-3 bg-[#481f2b] px-4 py-2 text-center font-semibold text-[#ffb5bc]"><span>Live feed connection lost.</span><button type="button" onClick={onReconnect} className="rounded border border-[#ff9099]/40 bg-[#2d131a] px-2.5 py-1 text-xs font-bold text-[#ff9099] hover:bg-[#3a1822]">Reconnect</button></p>}
    {feedMeta?.quotaExhausted && <p className="rise bg-[#481f2b] px-4 py-2 text-center text-sm font-semibold text-[#ffb5bc]">QUOTA EXHAUSTED · STALE DATA — Cricket API daily limit reached ({feedMeta.hitsToday ?? '?'}/{feedMeta.hitsLimit ?? '?'} hits today). External scores are preserved as a historical snapshot from {formatSyncTime(feedMeta.lastUpdatedAt)} (no longer presented as live; automatic API requests stopped).</p>}
  </div>
}
function Summary({ scoreboard, inningsSummary, loading, error, isOnline, wsStatus, onRetry }: { scoreboard: ScoreboardSnapshot | null; inningsSummary: InningsSummaryItem | null; loading?: boolean; error?: string; isOnline?: boolean; wsStatus?: WsStatus; onRetry?: () => void }) {
  if (loading && !scoreboard) return <LoadingSkeleton/>
  if (error && !scoreboard) return <Empty title="Match summary unavailable"><p>{error}</p>{onRetry && <button type="button" className={`${secondary} mt-3`} onClick={onRetry}>Retry</button>}</Empty>
  if (!scoreboard) return <Empty title="Match summary unavailable">Waiting for live deliveries to generate match highlights.</Empty>
  const topBatter = [...scoreboard.batters].sort((a, b) => b.runs - a.runs)[0]
  const topBowler = [...scoreboard.bowlers].sort((a, b) => b.wickets - a.wickets || a.runs - b.runs)[0]
  const items = [
    [`India ${scoreboard.runs}/${scoreboard.wickets}`, `${scoreboard.statusText} (${scoreboard.overs} overs).`],
    topBatter ? [`${topBatter.name} ${topBatter.runs}${topBatter.notOut ? '*' : ''}`, `From ${topBatter.balls} balls (${topBatter.fours} fours, ${topBatter.sixes} sixes).`] : ['Batting', 'Waiting for deliveries.'],
    topBowler ? [`${topBowler.name} ${topBowler.wickets}/${topBowler.runs}`, `${topBowler.overs} overs at economy ${topBowler.economy}.`] : ['Bowling', 'Waiting for deliveries.'],
  ]
  return <div className="space-y-4">
    {!isOnline && <p role="status" className="rounded-lg border border-[#6e5624] bg-[#453719] px-3 py-2 text-sm font-semibold text-[#ffe094]">You are offline. Showing the last synced summary.</p>}
    {isOnline && wsStatus === 'reconnecting' && <p role="status" className="rounded-lg border border-[#6e5624] bg-[#453719] px-3 py-2 text-sm font-semibold text-[#ffe094]">Reconnecting — summary updates will catch up shortly.</p>}
    {inningsSummary && <section className="rounded-xl border border-[#6d4877] bg-[#341f39] p-4"><div className="flex flex-wrap items-center justify-between gap-2"><h2 className="flex items-center gap-2 font-bold"><span className="text-accent"><Icon name="spark" size={17}/></span> Innings summary highlights</h2><span className="rounded bg-[#4a2f52] px-2 py-0.5 text-xs font-bold text-accent uppercase">Cycle {inningsSummary.cycle} · {inningsSummary.source}</span></div><ul className="mt-3 space-y-2">{inningsSummary.highlights.map((h, idx) => <li key={idx} className="rounded-lg border border-line bg-base/50 px-3 py-2 text-sm text-[#d9e5da]">{h}</li>)}</ul></section>}
    <section className={`${panel} rise p-4`}><h2 className="font-bold">Match so far</h2><ul className="mt-3 space-y-3">{items.map(([t, d]) => <li key={t} className="border-l-2 border-accent pl-3"><p className="font-display text-2xl font-bold">{t}</p><p className="text-muted">{d}</p></li>)}</ul></section>
  </div>
}

type AuthSession = { identity: StoredIdentity; token: string }
const SESSION_KEY = 'krikbuzz-auth-session'
const oauthExchanges = new Map<string, Promise<AuthResponse>>()

// Intentionally never read or store `role` in sessionStorage so client storage edits
// cannot spoof admin UI; roles always come from the server on login and page refresh.
function readStoredSession(): AuthSession | null {
  try {
    const raw = sessionStorage.getItem(SESSION_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as { token?: unknown; identity?: Partial<StoredIdentity>; profile?: Partial<StoredIdentity> }
    const identity = parsed?.identity ?? parsed?.profile
    if (
      typeof parsed?.token === 'string' &&
      parsed.token.trim().length > 0 &&
      identity &&
      typeof identity.id === 'string' &&
      typeof identity.email === 'string' &&
      typeof identity.name === 'string'
    ) {
      return {
        token: parsed.token,
        identity: { id: identity.id, email: identity.email, name: identity.name },
      }
    }
    return null
  } catch {
    return null
  }
}

export default function App() {
  const [route, setRoute] = useState(() => window.location.hash.slice(2) || 'match/demo/overview')
  const [collapsed, setCollapsed] = useState(false)
  const [isOnline, setIsOnline] = useState(() => (typeof navigator !== 'undefined' ? navigator.onLine : true))
  const [session, setSession] = useState<AuthSession | null>(readStoredSession)
  const [verifiedRole, setVerifiedRole] = useState<UserRole | null>(null)
  const [oauthBusy, setOauthBusy] = useState(false)
  const [oauthError, setOauthError] = useState('')
  const identity = session?.identity ?? null
  useEffect(() => {
    const updateOnline = () => setIsOnline(navigator.onLine)
    window.addEventListener('online', updateOnline)
    window.addEventListener('offline', updateOnline)
    return () => {
      window.removeEventListener('online', updateOnline)
      window.removeEventListener('offline', updateOnline)
    }
  }, [])
  function updateSession(next: AuthSession | null, nextRole: UserRole | null, remember = false) {
    try {
      sessionStorage.removeItem('krikbuzz-demo-session')
      if (next && remember) {
        sessionStorage.setItem(SESSION_KEY, JSON.stringify({ token: next.token, identity: next.identity }))
      } else {
        sessionStorage.removeItem(SESSION_KEY)
      }
      if (!next) {
        sessionStorage.removeItem(OAUTH_PKCE_KEY)
      }
    } catch { /* In-memory session still works when storage is unavailable. */ }
    setSession(next)
    setVerifiedRole(next ? nextRole : null)
  }
  useEffect(() => {
    if (!session) {
      setVerifiedRole(null)
      return
    }
    if (verifiedRole !== null || !isOnline) return
    const controller = new AbortController()
    let cancelled = false
    api
      .me(session.token, controller.signal)
      .then(({ user }) => {
        if (cancelled || controller.signal.aborted) return
        setVerifiedRole(user.role)
        setSession((prev) =>
          prev ? { token: prev.token, identity: { id: user.id, email: user.email, name: user.name } } : prev,
        )
      })
      .catch((err) => {
        if (cancelled || controller.signal.aborted) return
        if (err instanceof ApiError && err.status === 401) {
          updateSession(null, null)
        }
        /* Fail closed: never grant admin if server verification fails. */
      })
    return () => {
      cancelled = true
      controller.abort()
    }
  }, [session, verifiedRole, isOnline])
  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    const oauthErr = params.get('error_description') || params.get('error')
    const code = params.get('code')?.trim()
    const flowId = params.get('flow_id')?.trim() || undefined
    if (!oauthErr && !code) return

    window.history.replaceState({}, '', `${window.location.pathname}#/login`)
    setRoute('login')

    if (oauthErr) {
      setOauthError(oauthErr)
      try { sessionStorage.removeItem(OAUTH_PKCE_KEY) } catch { /* ignore */ }
      return
    }

    if (!code) return
    let pkceToken = ''
    let remember = true
    try {
      const saved = sessionStorage.getItem(OAUTH_PKCE_KEY)
      sessionStorage.removeItem(OAUTH_PKCE_KEY)
      if (saved) {
        const parsed = JSON.parse(saved) as { pkceToken?: string; remember?: boolean }
        pkceToken = typeof parsed.pkceToken === 'string' ? parsed.pkceToken : ''
        if (typeof parsed.remember === 'boolean') remember = parsed.remember
      }
    } catch { /* ignore */ }

    if (!pkceToken && !oauthExchanges.has(code)) {
      setOauthError('Google sign-in session expired or was started in another tab. Please try again.')
      return
    }

    let cancelled = false
    setOauthBusy(true)
    setOauthError('')
    let pending = oauthExchanges.get(code)
    if (!pending) {
      pending = api.googleExchange(code, pkceToken, flowId)
      oauthExchanges.set(code, pending)
    }
    pending
      .then((res) => {
        if (cancelled) return
        updateSession(
          { identity: { id: res.user.id, email: res.user.email, name: res.user.name }, token: res.token },
          res.user.role,
          remember,
        )
        window.location.hash = go('profile')
      })
      .catch((err) => {
        if (cancelled) return
        setOauthError(err instanceof Error ? err.message : 'Google sign-in failed. Please try again.')
      })
      .finally(() => {
        if (!cancelled) setOauthBusy(false)
      })
    return () => {
      cancelled = true
    }
  }, [])
  const content = useRef<HTMLElement>(null)
  useEffect(() => {
    const change = () => { const next = window.location.hash.slice(2) || 'match/demo/overview'; setRoute(next); window.scrollTo(0, 0); content.current?.focus({ preventScroll: true }) }
    window.addEventListener('hashchange', change)
    return () => window.removeEventListener('hashchange', change)
  }, [])
  const [page, id, slug] = route.split('/')
  const activeTab = tabs.find(tab => tabSlug(tab) === slug) ?? 'Overview'
  const live = useLiveMatch('demo')
  const predictions = usePredictions('demo', session?.token ?? null, live.balls.at(-1) ?? null, live.leaderboardSignal)
  const fanChat = useFanChat('demo', session?.token ?? null, live.latestChatMessage)
  const current = live.matches.find(m => m.id === (id ?? 'demo'))
  const latestBall = live.balls.at(-1)
  const currentCycle = latestBall?.cycle ?? current?.currentCycle ?? 1
  const demo = current?.id === 'demo'
  const feedBadge = deriveMatchFeedBadge(current, live.wsStatus, live.feedMeta, latestBall?.createdAt ?? null)
  const badgeStyle = badgeToneMap[feedBadge]
  const sourceLabel = demo
    ? 'Demo simulator (Supabase + WebSocket)'
    : current?.source === 'live-api'
      ? `${live.feedMeta?.provider ?? 'CricketData.org'} (${live.feedMeta?.endpoint ?? 'cricScore'})`
      : 'Static fallback fixtures'
  const updatedLabel = formatSyncTime(demo ? (latestBall?.createdAt ?? live.lastSyncAt) : (current?.lastUpdatedAt ?? live.feedMeta?.lastUpdatedAt ?? live.lastSyncAt))
  const deliveryLabel = demo
    ? latestBall
      ? `#${latestBall.seq} · ${latestBall.over} · ${latestBall.bowler} to ${latestBall.batter} (${latestBall.ball})`
      : 'Waiting for delivery'
    : 'Snapshot feed (no ball-by-ball on this tier)'
  const externalQuotaOut = Boolean(live.feedMeta?.quotaExhausted)
  const externalStale = Boolean(live.feedMeta?.quotaExhausted || live.feedMeta?.stale || live.feedMeta?.rateLimited)
  const accountKey = `${identity?.id ?? 'anon'}:${verifiedRole ?? 'none'}`
  return <div className="mx-auto flex min-h-dvh max-w-[1920px]">
    <a href="#main-content" onClick={e => { e.preventDefault(); content.current?.focus() }} className="fixed left-2 top-2 z-50 -translate-y-20 rounded bg-accent p-3 text-[#0d2b22] focus:translate-y-0">Skip to content</a>
    <NavigationSidebar page={page} collapsed={collapsed} setCollapsed={setCollapsed} user={identity} role={verifiedRole}/>
    <div className="min-w-0 flex-1">
      <Header key={`${route}:${accountKey}`} user={identity} role={verifiedRole} matches={live.matches} feedBadge={feedBadge} feedMeta={live.feedMeta} isOnline={isOnline}/>
      <ConnectionBanner online={isOnline} wsStatus={live.wsStatus} feedMeta={live.feedMeta} onReconnect={live.reconnect}/>
      <main tabIndex={-1} id="main-content" ref={content} className="mx-auto max-w-[1540px] px-3 pb-24 pt-3 focus:outline-none sm:px-5 lg:px-7 lg:pb-10 lg:pt-4">
        {(page === 'match' || page === 'home') && live.matches.length > 0 && <MatchStrip matches={live.matches} selected={page === 'match' ? current?.id : undefined} feedMeta={live.feedMeta}/>}
        {page === 'match' && (live.loading && !current ? <LoadingSkeleton/> : live.error && !current ? <Empty title="Match feed unavailable"><p>{live.error}</p><button type="button" className={`${secondary} mt-3`} disabled={!isOnline} onClick={live.manualRefresh}>Retry</button></Empty> : current ? <>
          <div className="mb-4 mt-5">
            <div className="flex flex-wrap items-center gap-2 text-muted"><a href={go('home')} className="hover:text-accent">Matches</a><Icon name="right" size={13}/><span className="text-ink">Match Centre</span></div>
            <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1"><h1 className="break-words font-display text-2xl sm:leading-none font-bold tracking-wide uppercase sm:text-[48px]">{resolveTeam(current.a, current.teamAName)[0]} <span className="text-muted">vs</span> {resolveTeam(current.b, current.teamBName)[0]}</h1>{demo ? <LiveBadge>SIMULATED DEMO</LiveBadge> : externalQuotaOut ? <span className="rounded bg-[#481f2b] px-2.5 py-1 text-xs font-bold tracking-wider text-[#ff9099]">QUOTA EXHAUSTED</span> : externalStale ? <span className="rounded bg-[#4a2a20] px-2.5 py-1 text-xs font-bold tracking-wider text-[#ffbd8a]">STALE DATA</span> : current.type === 'Live' && <LiveBadge/>}</div>
            <p className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-muted"><span>{current.event}</span><span aria-hidden="true">·</span><span className="inline-flex items-center gap-1"><Icon name="pin" size={14}/> {current.venue}</span></p>
            <div className={`${panel} mt-3 flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs sm:text-sm`}>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <span role="status" className={`inline-flex items-center gap-1.5 rounded px-2 py-0.5 font-bold tracking-wide ${badgeStyle.pill}`}><span className={`size-1.5 rounded-full ${badgeStyle.dot}`}/>{badgeStyle.label}</span>
                {!demo && externalStale && <span className="rounded bg-[#4a2a20] px-2 py-0.5 text-xs font-bold tracking-wide text-[#ffbd8a]">STALE DATA · HISTORICAL SNAPSHOT</span>}
                <span className="text-muted">Source: <strong className="text-ink">{sourceLabel}</strong></span>
                <span className="text-muted">Last update: <strong className="text-ink tabular-nums">{updatedLabel}</strong></span>
                <span className="text-muted">Last event: <strong className="text-ink">{deliveryLabel}</strong></span>
              </div>
              <button type="button" onClick={live.manualRefresh} disabled={!isOnline || live.refreshing || (!demo && externalQuotaOut)} className={`${secondary} !min-h-9 px-3 py-1 text-xs`}>{live.refreshing ? 'Refreshing…' : !isOnline ? 'Offline' : !demo && externalQuotaOut ? 'Quota exhausted' : 'Refresh'}</button>
            </div>
            {(live.refreshError || (!demo && live.feedMeta?.error)) && <p role="alert" className="mt-2 text-xs text-[#ff9099]">{live.refreshError || live.feedMeta?.error}</p>}
          </div>
          <div className="grid min-w-0 items-start gap-4 xl:grid-cols-[minmax(0,1fr)_300px] 2xl:grid-cols-[minmax(0,1fr)_324px]">
            <div className="min-w-0 space-y-4">
              <LiveScoreboard m={current} scoreboard={demo ? live.scoreboard : null} feedMeta={live.feedMeta}/>
              {demo && <LivePanel cycleBalls={live.cycleBalls} scoreboard={live.scoreboard} animatedBall={live.latestAnimatedBall} loading={live.loading} error={live.error} onAnimationDone={live.clearAnimation}/>}
              <nav aria-label="Match centre sections" className="flex min-w-0 overflow-x-auto rounded-xl border border-line bg-panel [scrollbar-width:thin] [scrollbar-color:var(--color-line)_transparent]">{tabs.map(tab => <a key={tab} href={matchLink(current.id, tab)} aria-current={tab === activeTab ? 'page' : undefined} className={`flex min-h-12 flex-1 shrink-0 items-center justify-center whitespace-nowrap border-b-2 px-3.5 font-semibold transition hover:bg-raised hover:text-ink ${tab === activeTab ? 'border-accent bg-[#261b23] text-accent' : 'border-transparent text-muted'}`}>{tab}</a>)}</nav>
              {demo ? activeTab === 'Summary' ? <Summary scoreboard={live.scoreboard} inningsSummary={live.inningsSummary} loading={live.loading} error={live.error} isOnline={isOnline} wsStatus={live.wsStatus} onRetry={live.manualRefresh}/> : activeTab === 'Overview' ? <><PlayerStats scoreboard={live.scoreboard} loading={live.loading} error={live.error} onRetry={live.manualRefresh}/><RecentBalls cycleBalls={live.cycleBalls}/>{live.inningsSummary && <Summary scoreboard={live.scoreboard} inningsSummary={live.inningsSummary} loading={live.loading} error={live.error} isOnline={isOnline} wsStatus={live.wsStatus} onRetry={live.manualRefresh}/>}</> : activeTab === 'Scorecard' ? <Scorecard scoreboard={live.scoreboard} loading={live.loading} error={live.error} isOnline={isOnline} wsStatus={live.wsStatus} onRetry={live.manualRefresh}/> : activeTab === 'Commentary' ? <Commentary balls={live.balls} cycleBalls={live.cycleBalls} wsStatus={live.wsStatus} loading={live.loading} error={live.error} isOnline={isOnline} onReconnect={live.reconnect}/> : activeTab === 'Analysis' ? <Analysis scoreboard={live.scoreboard} loading={live.loading} error={live.error} isOnline={isOnline} wsStatus={live.wsStatus} onRetry={live.manualRefresh}/> : activeTab === 'Predictions' ? <Prediction key={`match-pred-${accountKey}`} state={predictions} cycleBalls={live.cycleBalls} currentCycle={currentCycle} isAuthenticated={!!session} isOnline={isOnline} wsStatus={live.wsStatus}/> : <FanZone key={`match-fan-${accountKey}`} state={fanChat} isAuthenticated={!!session} isOnline={isOnline} wsStatus={live.wsStatus}/> : (activeTab === 'Overview' || activeTab === 'Summary' || activeTab === 'Scorecard') ? <section className={`${panel} p-4`}><div className="flex flex-wrap items-center justify-between gap-2"><h2 className="font-bold">Scorecard &amp; match breakdown</h2><span className="text-xs text-muted">{current.source === 'live-api' ? `Real data, updated at ${formatSyncTime(current.lastUpdatedAt ?? live.feedMeta?.lastUpdatedAt)} · CricketData.org` : 'Static fixture summary'}</span></div>{current.inningsScores && current.inningsScores.length > 0 ? <dl className="mt-3 divide-y divide-line">{current.inningsScores.map((inn) => <div key={inn.inning} className="flex justify-between gap-4 py-3"><dt className="text-muted">{inn.inning}</dt><dd className="font-semibold tabular-nums">{inn.runs}/{inn.wickets} ({inn.overs} ov)</dd></div>)}</dl> : <p className="mt-3 text-muted">Status: <strong className="text-ink">{current.status}</strong></p>}<p className="mt-3 text-xs text-muted">Ball-by-ball deliveries, AI commentary, and live animations are not available on this CricketData.org API plan and are never invented. Full simulation is active on the <a href={matchLink()} className="font-semibold text-accent underline">featured demo match</a>.</p></section> : <Empty title={`${activeTab} unavailable for CricketData.org fixtures`}>This real fixture provides teams, score, overs, status, and scorecard only (no invented balls or AI calls). <a href={matchLink()} className="font-semibold text-accent underline">Open the featured demo match</a>.</Empty>}
            </div>
            {demo && <InsightRail scoreboard={live.scoreboard}/>}
          </div>
        </> : <Empty title="Match not found"><a href={go('home')} className="text-accent underline">Browse matches</a>.</Empty>)}
        {['home', 'upcoming', 'results'].includes(page) && <Home page={page} matches={live.matches} loading={live.loading} error={live.error} feedMeta={live.feedMeta} isOnline={isOnline} wsStatus={live.wsStatus} onRetry={live.manualRefresh}/>}
        {page === 'predict' && <><PageTitle title="Predictions" eyebrow="Community" description="Predict the next over and earn points automatically when it finishes."/><Prediction key={`pred-${accountKey}`} state={predictions} cycleBalls={live.cycleBalls} currentCycle={currentCycle} isAuthenticated={!!session} isOnline={isOnline} wsStatus={live.wsStatus}/></>}
        {page === 'leaderboard' && <><PageTitle title="Leaderboard" eyebrow="Community" description="Live rankings updated as each over settles."/><Leaderboard key={`lb-${accountKey}`} state={predictions} isOnline={isOnline} wsStatus={live.wsStatus}/></>}
        {page === 'fans' && <><PageTitle title="Fan Zone" eyebrow="Community" description="Live match discussion · India vs Australia"/><FanZone key={`fan-${accountKey}`} state={fanChat} isAuthenticated={!!session} isOnline={isOnline} wsStatus={live.wsStatus}/></>}
        {page === 'ask' && <><PageTitle title="Ask the Match" eyebrow="Krikbuzz intelligence" description="Ask about the current live match cycle."/><Ask key={`ask-${accountKey}`} token={session?.token ?? null} isOnline={isOnline} wsStatus={live.wsStatus}/></>}
        {(page === 'login' || page === 'signup') && <Auth key={page} mode={page} isOnline={isOnline} oauthBusy={oauthBusy} oauthError={oauthError} onClearOAuthError={() => setOauthError('')} onLogin={(p, token, remember) => { updateSession({ identity: { id: p.id, email: p.email, name: p.name }, token }, p.role, remember); window.location.hash = go('profile') }}/>}
        {page === 'profile' && <><PageTitle title="My Profile" eyebrow="Account" description={identity ? 'Your signed-in Krikbuzz Live account.' : 'Sign in or create an account.'}/><div key={`profile-${accountKey}`} className={`${panel} max-w-xl p-5`}><div className="flex flex-wrap items-center gap-3"><Avatar name={identity?.name}/><div><div className="flex flex-wrap items-center gap-2"><h2 className="text-lg font-bold">{identity?.name ?? 'Guest viewer'}</h2>{identity && <RoleBadge role={verifiedRole}/>}</div><p className="break-words text-muted">{identity ? identity.email : 'Not signed in'}</p></div></div>{identity && <div className="mt-4 rounded-lg border border-line bg-raised px-3 py-2.5"><span className="text-xs font-bold tracking-wider text-muted uppercase">Account Role: </span><strong className={verifiedRole === 'admin' ? 'text-accent' : 'text-ink'}>{verifiedRole === 'admin' ? 'Admin' : verifiedRole === 'fan' ? 'Fan' : 'Verifying on server…'}</strong></div>}{!isOnline && <p role="status" className="mt-3 rounded-lg border border-[#6e5624] bg-[#453719] px-3 py-2 text-sm font-semibold text-[#ffe094]">You are offline. Account actions require a connection.</p>}<p className="my-4 text-muted">{identity ? 'Your role is verified on the server from your profile record on login and page refresh.' : 'Create a fan account or sign in to authenticate with the backend.'}</p><div className="flex flex-wrap gap-2">{identity ? <button type="button" className={secondary} onClick={() => updateSession(null, null)}><Icon name="logout"/> Sign out</button> : <><a className={primary} href={go('login')}>Sign in</a><a className={secondary} href={go('signup')}>Sign up</a></>}{verifiedRole === 'admin' && <a className={primary} href={go('admin')}><Icon name="shield" size={16}/> Open Admin console</a>}</div></div></>}
        {page === 'admin' && <Admin key={`admin-${accountKey}`} matches={live.matches} balls={live.balls} commentaryUsage={live.commentaryUsage} token={session?.token ?? null} role={verifiedRole} loading={live.loading} error={live.error} isOnline={isOnline} wsStatus={live.wsStatus} onRetry={live.manualRefresh} onRefresh={live.manualRefresh}/>}
        {!['match', 'home', 'upcoming', 'results', 'predict', 'leaderboard', 'fans', 'ask', 'login', 'signup', 'profile', 'admin'].includes(page) && <Empty title="Page not found"><a href={go('home')} className="text-accent underline">Return home</a>.</Empty>}
      </main>
    </div>
    <MobileBottomNavigation page={page} isAdmin={verifiedRole === 'admin'}/>
  </div>
}

export function PageTitle({ title, description, eyebrow }: { title: string; description: string; eyebrow: string }) {
  return <div className="mb-5 mt-5"><p className="text-xs font-bold tracking-[.18em] text-accent uppercase">{eyebrow}</p><h1 className="mt-1 break-words font-display text-[34px] leading-none font-bold tracking-wide uppercase sm:text-[54px]">{title}</h1><p className="mt-2 text-muted">{description}</p></div>
}
function Home({ page, matches, loading, error, feedMeta, isOnline, wsStatus, onRetry }: { page: string; matches: MatchSummary[]; loading: boolean; error: string; feedMeta: ExternalFeedMeta | null; isOnline: boolean; wsStatus: WsStatus; onRetry: () => void }) {
  const sections = page === 'home' ? ['Live', 'Upcoming', 'Result'] : [page === 'upcoming' ? 'Upcoming' : 'Result']
  const headingTitle = page === 'home' ? 'Cricket Match Centre' : page === 'upcoming' ? 'Upcoming Matches' : 'Recent Results'
  if (loading && matches.length === 0) return <><PageTitle title={headingTitle} eyebrow="Krikbuzz Live" description="Every Ball. Every Moment. Smarter Cricket."/><LoadingSkeleton/></>
  if (error && matches.length === 0) return <><PageTitle title={headingTitle} eyebrow="Krikbuzz Live" description="Every Ball. Every Moment. Smarter Cricket."/><Empty title="Matches unavailable"><p>{error}</p><button type="button" className={`${secondary} mt-3`} disabled={!isOnline} onClick={onRetry}>Retry</button></Empty></>
  return <><PageTitle title={headingTitle} eyebrow="Krikbuzz Live" description="Every Ball. Every Moment. Smarter Cricket."/>
    {!isOnline && <p role="status" className="mb-4 rounded-lg border border-[#6e5624] bg-[#453719] px-3 py-2 text-sm font-semibold text-[#ffe094]">You are offline. Showing previously loaded fixtures.</p>}
    {isOnline && wsStatus === 'reconnecting' && <p role="status" className="mb-4 rounded-lg border border-[#6e5624] bg-[#453719] px-3 py-2 text-sm font-semibold text-[#ffe094]">Reconnecting to the live match feed…</p>}
    {sections.map(section => {
      const sectionMatches = matches.filter(m => m.type === section)
      const label = section === 'Live' ? 'Live matches' : section === 'Upcoming' ? 'Upcoming matches' : 'Recent results'
      return <section key={section} className="mb-6"><div className="mb-2 flex flex-wrap items-center justify-between gap-2"><h2 className="text-lg font-bold">{label}</h2>{section === 'Live' && <a href={matchLink()} className="inline-flex min-h-11 items-center gap-1 text-accent hover:underline">View Match Centre <Icon name="arrow" size={16}/></a>}</div>{sectionMatches.length ? <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">{sectionMatches.map(m => <MatchCard key={m.id} match={m} feedMeta={feedMeta}/>)}</div> : <div className={`${panel} px-4 py-8 text-center text-muted`}>No {label.toLowerCase()} right now.</div>}</section>
    })}
    {page === 'home' && <section><h2 className="mb-3 text-lg font-bold">Featured</h2><div className="grid gap-3 md:grid-cols-3">{[['trophy', 'Scorecard', 'Ball-by-ball batting and bowling figures', matchLink('demo', 'Scorecard')], ['bolt', 'Live commentary', 'Real-time delivery timeline with reconnect sync', matchLink('demo', 'Commentary')], ['spark', 'Ask the Match', 'Explore match stats and chase insights', go('ask')]].map(([icon, title, copy, href]) => <a key={title} href={href} className={`${panel} p-4 hover:border-accent`}><span className="text-accent"><Icon name={icon}/></span><h3 className="mt-2 font-bold">{title}</h3><p className="mt-1 text-muted">{copy}</p></a>)}</div></section>}
    {matches.some(m => m.source === 'live-api') && <p className="mt-6 text-center text-xs text-muted">Live international and domestic match summaries powered by <a href="https://cricketdata.org" target="_blank" rel="noreferrer" className="text-accent underline">CricketData.org</a> (snapshot feed; no invented balls).</p>}
  </>
}
