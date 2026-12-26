# Krikbuzz Live

A real-time cricket match centre with live ball-by-ball scores, next-over predictions, moderated fan chat, AI delivery commentary, innings summaries, and grounded match Q&A. Built for India AI Open, Round 2 (Full Stack Developer, Build).

**Live App (Vercel):** https://krikbuzzlivebc.vercel.app (`/api/health` rewritten to Render)  
**Live API & WebSocket (Render):** https://krikbuzzlive-bntu.onrender.com (`/api/health`)  
**Repository:** https://github.com/charankumarReddyB/KrikbuzzLive  
**Architecture Doc:** [`ARCHITECTURE.md`](ARCHITECTURE.md)

## Feature Status

| Area | Status | Notes |
|---|---|---|
| Signup, login & server roles (M1) | Working | Email/password + Google OAuth PKCE; roles in Supabase `public.profiles` (RLS locked); proxy-aware login/signup rate limits |
| Looping demo match & scoreboard (M2) | Working | Emits every `2.0s` into `public.balls` with persistent `seq`; exact legal-ball overs, extras (`wide`/`noball`/`bye`/`legbye`), CRR/RRR |
| Gap-free WebSocket & reconnect (M3) | Working | Monotonic `seq`, singleflight `?since=0` replay, `?since=<lastSeq>` catch-up buffering, `ping`/`pong` keepalive; ~38–126ms 50-client spread on live Render |
| Predictions & live leaderboard (M4) | Working | Server locks over before ball 1 (including in-flight insert check), 1 pick per fan/cycle/over, idempotent non-blocking scorer + `"leaderboard"` push |
| Fan chat, limits & moderation (M5) | Working | Atomic `5 req / 10s` per user (`429`), multilingual AI moderation (`422` block across English, Tamil, Hindi, Tanglish) + inline word-filter fallback |
| AI commentary, Ask & summary (M6 / G2) | Working | Delivery commentary cached per delivery; Ask returns `{questionType, player}` only while code computes numbers; 3-highlight summary at cycle end; daily caps & template fallbacks |
| Mobile UI, animations & a11y (M7) | Working | Responsive 360px/768px/1366px views, SVG batter/ball animations, loading/empty/error/offline/reconnecting states, ARIA & keyboard navigation |
| Redis multi-instance scaling (G1) | Optional | Redis Pub/Sub & lock modules implemented and verified in two-instance tests; Render deployment runs single-instance unless `REDIS_URL` is set |
| Real cricket fixtures (CricketData) | Partial (API tier) | Free tier provides aggregate fixture scores & status only (`"Real data, updated at ..."` + quota/stale warnings), no ball-by-ball; demo simulator powers live delivery feed |

## Implemented Features

- **Accounts & Server-Verified Roles:** Email signup/login (`POST /api/auth/signup`, `/login`) protected by in-memory brute-force rate limits (proxy-aware client IP + lowercase email and looser per-IP caps returning `429` + `Retry-After`), Google OAuth PKCE (`POST /api/auth/google/start`, `/exchange`), read-only `GET /api/auth/me` (Bearer required), and server-enforced `'fan'` / `'admin'` roles stored only in Postgres `public.profiles` (protected by RLS with no client writes). `sessionStorage` never persists roles; page refreshes call `GET /api/auth/me` to verify identity and role from Postgres.
- **Always-Live Demo Simulator (`demo`):** Emits deliveries every `2000ms` (`2.0s`) using a deadline-based adaptive catch-up timer, persists every ball with an increasing Postgres `seq`, loops indefinitely across 4-over cycles (`IND` chasing `AUS` `44/2`, target `45`), calculates scoreboard/batters/bowlers strictly from stored balls (handling legal balls, wides, no-balls, byes, leg-byes, wickets, and maidens), and retains the latest `4` cycles (`DEMO_RETENTION_CYCLES=4`, `~78–104` balls, always keeping the current cycle and any unsettled prediction cycles) via rolling history pruning.
- **Gap-Free WebSocket Streaming (`/ws`):** Singleflight replay caching coalesces simultaneous `since=0` reconnects into one Supabase scan, chunked backpressure-aware sends keep live broadcasts under 1s, omitted `since` joins from the latest ball, and `ping`/`pong` keepalive cleans up dead sockets.
- **Next-Over Predictions & Leaderboard:** Server locks each over before its first ball and enforces 1 pick per fan per cycle/innings/over via a Postgres unique constraint (`0-5`, `6-10`, `11+`). Non-blocking scorer settles completed overs (`10` exact / `3` adjacent / `0` otherwise) idempotently and broadcasts `"leaderboard"` refreshes.
- **Fan Zone Chat:** Persistent per-match chat (`max 280 chars`) with atomic `5 messages / 10s` per-user rate limit (`429`) and multilingual AI moderation (`422` block for English, Tamil, Hindi, Tanglish abuse & prompt injection) backed by a word-filter fallback on AI timeout/error.
- **AI Commentary, Ask the Match & Innings Summary:** Delivery commentary runs asynchronously per unique delivery (cached in Postgres `ball_commentary`, capped daily via `COMMENTARY_DAILY_CAP`, template fallback). **Ask the Match** uses AI only for structured `{ questionType, player }` intent while server code computes every stat directly from stored balls and refuses unanswerable or prompt-injected queries. Cycle completion generates 3 stat-verified highlights cached by script hash.
- **Live Match Summaries (CricketData.org):** Optional external fixtures cached on the server (`<500ms` non-blocking `/api/matches` response even under upstream delays), hard daily quota cap `< 100`, explicit `"Real data, updated at ..."` and stale/quota-exhausted indicators without fabricating balls or touching the demo match.
- **Admin Console (`#/admin`):** Visible `ADMIN` / `FAN` badges and role-gated navigation (`Admin` link shown only to verified admins; fans see `Admin access required` if visiting `#/admin`). Admins see live simulator state, current cycle, latest `seq`, and Start/Stop controls backed by `POST /api/matches/demo/simulate`.

## Architecture

See [`ARCHITECTURE.md`](ARCHITECTURE.md) for the full system diagram, complete `schema.sql` data model (tables, constraints, RLS rules, RPCs), ball-to-screen trace, security/grounding details, trade-offs, and 100k-fan scaling analysis.

```text
Browser (React 19 + Vite SPA on Vercel)
   ├── HTTPS REST (/api/*, Origin CORS allowlist) ──▶ Express + TypeScript (Render)
   └── WSS /ws?matchId=demo&since=<seq> ────────────▶ ws Hub (singleflight replay cache)
                                                         ├── Supabase Auth & Postgres (RLS)
                                                         ├── Google Gemini AI (server-only key)
                                                         ├── CricketData.org (cached snapshot feed)
                                                         └── Optional Redis Pub/Sub + lock
```

### How Reconnect Works

1. The client tracks the highest received delivery sequence (`lastSeq`) and opens `WS /ws?matchId=demo&since=<lastSeq>`.
2. On connection, the server registers the socket in `'buffering'` mode **before** querying Supabase so any live ball emitted mid-handshake queues into `client.buffer`.
3. A singleflight per-match replay cache fetches missed balls (`seq > since`) in 1,000-row pages (shared across concurrent clients) and streams them in non-blocking `100`-ball chunks.
4. After missed balls finish, `client.buffer` sorts by `seq`, deduplicates anything `<= lastSentSeq`, drains, and flips the socket to `'live'`.
5. If `since` is omitted, the server skips full-history scans and sends only the current cycle's latest ball before streaming live updates.

### How AI Is Kept Grounded

- **Chat moderation:** Untrusted user text is isolated as data; AI returns a moderation verdict, timed-out/errored requests fall back to an inline word filter so chat never blocks the ball feed.
- **Ask the Match:** AI extracts **only** `{ questionType, player }`. Unknown types or players are rejected, and **all numbers are computed by backend TypeScript code** from stored `balls` of the current cycle.
- **Commentary & Innings Summary:** Generated asynchronously once per unique delivery/innings script hash, cached in Postgres/memory, verified against computed stats, and protected by daily caps + plain template fallbacks.

## Test Accounts

Demo accounts for judging only (anyone can also create a fresh Fan account via `#/signup` or **Continue with Google**). Roles are verified strictly on the server from Postgres `public.profiles` (locked down with Row Level Security and no client writes); client-supplied roles on signup and tampered tokens/storage are always rejected or ignored.

| Role | Email | Password |
|---|---|---|
| Fan | judge.fan@krikbuzzlive.com | KrikbuzzFan#2026 |
| Admin | judge.admin@krikbuzzlive.com | KrikbuzzAdmin#2026 |

- **Display names:** `Judge Fan` (Fan) · `Judge Admin` (Admin)
- **How to test roles:** Sign in with the Fan account—no `Admin` link appears, `#/profile` shows `Account Role: Fan`, opening `#/admin` shows `Admin access required`, and calling `POST /api/matches/demo/simulate` (even via DevTools console) returns **HTTP `403`**. Sign out and sign in with the Admin account—header and sidebar display the `ADMIN` badge, `Admin` nav link appears, and `#/admin` shows simulator status, cycle, latest `seq`, and working Start/Stop buttons (`HTTP 200`).

## Setup From a Fresh Clone

### Prerequisites

- Node.js `>= 20` and `npm`
- A Supabase project

### 1. Run Database SQL (in Order)

Open your Supabase Dashboard → **SQL Editor → New Query**, paste the full contents of [`backend/supabase/schema.sql`](backend/supabase/schema.sql), and run it once. It executes in dependency order:

1. `public.profiles` (`id` FK → `auth.users`, `role` check `'fan' | 'admin'`, RLS enabled, zero client policies, privileges revoked from `anon`/`authenticated`).
2. `public.balls` (`seq` identity primary key, cycle/seq indexes, `extra_type` check including `wide`, `noball`, `bye`, `legbye`, RLS enabled).
3. `public.predictions` (FK → `profiles`, unique `(match_id, cycle, innings, over, user_id)` constraint, RLS enabled) + `public.get_match_leaderboard(text)` RPC.
4. `public.chat_messages` (FK → `profiles`, 1..280 char check, RLS enabled).
5. `public.ball_commentary` (per-delivery cached AI lines, RLS enabled).
6. `public.innings_summaries` (per-cycle highlights, RLS enabled).
7. `public.simulator_locks` + `public.acquire_simulator_lock(text, text, integer)` RPC.

To promote any signed-up user to Admin via SQL:
```sql
update public.profiles
set role = 'admin'
where id = (
  select id from auth.users where email = 'ADMIN_EMAIL_HERE'
);
```
Or list their email in the server-only `ADMIN_EMAILS` environment variable before they sign up (`ADMIN_EMAILS` applies only when Supabase marks the account email verified, never overrides duplicate signups, and logs a startup warning if more than 3 addresses are set).

> **ADMIN_EMAILS safety:** List only addresses you own, and create the admin account first.

### 2. Configure Environment Variables

Copy [`backend/.env.example`](backend/.env.example) to `backend/.env` (never commit `.env`). Leave `SIMULATOR_ENABLED=false` locally if a deployed server shares the same database.

**Backend variable names (`backend/.env`):**
- `PORT` (default `4000`; Render injects automatically)
- `FRONTEND_ORIGIN` (comma-separated allowed browser origins for split Vercel + Render mode; leave blank for single-service mode)
- `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` (service role stays server-only)
- `SIMULATOR_ENABLED` (`true` or `false`)
- `DEMO_RETENTION_CYCLES` (default `4`; keeps the current cycle and any cycle with unsettled predictions)
- `ADMIN_EMAILS` (optional comma-separated verified emails auto-promoted on first signup; list only addresses you own and create the admin account first)
- `GEMINI_API_KEY`, `GEMINI_MODEL`, `COMMENTARY_DAILY_CAP`, `SUMMARY_DAILY_CAP` (optional `GROQ_API_KEY`/`GROQ_MODEL` also supported in code, unused here)
- `CRICKET_API_KEY`, `CRICKET_API_KEY_FALLBACK`, `CRICKET_CACHE_TTL_MS`, `CRICKET_DAILY_CAP` (`< 100`)
- `REDIS_URL` (optional, for cross-instance WebSocket scaling)

**Frontend variable names (`frontend/.env.example`, split Vercel deployment only):**
- `VITE_API_BASE_URL` (Render backend HTTPS URL; omit for single-service same-origin mode)
- `VITE_WS_URL` (Render `wss://.../ws` URL; omit for single-service mode)

Never put secrets into any `VITE_` variable.

### 3. Install, Build, Test, and Start

```bash
npm --prefix frontend install --include=dev
npm --prefix frontend run build
npm --prefix backend install --include=dev
npm --prefix backend run build
npm --prefix backend test
npm --prefix backend start
```

Open `http://localhost:4000` (check `http://localhost:4000/api/health` → `{"status":"ok"}`).

## Deployment

### Option A: Single Service on Render (Frontend + API + WebSocket)

1. Push repo to GitHub and create a Web Service (or use `render.yaml`).
2. **Build Command:** `npm --prefix frontend install --include=dev && npm --prefix frontend run build && npm --prefix backend install --include=dev && npm --prefix backend run build`
3. **Start Command:** `npm --prefix backend start`
4. **Health Check Path:** `/api/health`
5. Set backend env vars (`SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `SIMULATOR_ENABLED=true`, optional AI/Cricket/Admin/Redis vars; leave `FRONTEND_ORIGIN` empty).

### Option B: Split Deployment (Vercel Frontend + Render Backend)

1. Deploy backend on Render using the steps above and set `FRONTEND_ORIGIN` to your Vercel URL(s) (no wildcard `*`).
2. Deploy frontend on Vercel: **Root Directory** `frontend` (`frontend/vercel.json` rewrites `/api/:path*` to Render so `/api/health` and REST calls work via the Vercel origin too, while falling back client routes to `/index.html`), **Framework Preset** `Vite`, **Build Command** `npm run build`, **Output Directory** `dist`.
3. Set `VITE_API_BASE_URL` and `VITE_WS_URL` (`wss://krikbuzzlive-bntu.onrender.com/ws` — WebSockets stay directly on the Render URL) in Vercel and redeploy.

## API Reference

| Route | Auth | Purpose |
|---|---|---|
| `GET /api/health` | Public | Returns `{"status":"ok"}` |
| `POST /api/auth/signup` | Public | Creates fan (or verified `ADMIN_EMAILS`) account; ignores client role; rate-limited (`429` + `Retry-After`) |
| `POST /api/auth/login` | Public | Signs in and returns `{token, user}` with server role; rate-limited (`429` + `Retry-After`) |
| `GET /api/auth/me` | Bearer | Read-only check returning `{user:{id,email,name,role}}` from `profiles` |
| `POST /api/auth/google/start`, `/exchange` | Public | PKCE Google OAuth sign-in flow |
| `GET /api/matches` | Public | Demo match summary, simulator status & cached CricketData fixtures |
| `GET /api/matches/:id/balls?since=<seq>` | Public | Returns paginated deliveries with `seq > since` |
| `GET /api/matches/:id/summary` | Public | Latest grounded innings summary |
| `WS /ws?matchId=<id>&since=<seq>` | Origin check | Gap-free replay + live deliveries; omitted `since` joins at latest ball |
| `POST /api/matches/:id/predictions` | Bearer | Submit next-over bucket (`0-5`, `6-10`, `11+`) |
| `GET /api/matches/:id/leaderboard` | Optional Bearer | Sorted cumulative fan leaderboard (`+` user's recent picks if signed in) |
| `GET`, `POST /api/matches/:id/chat` | Public / Bearer | Load chat history or post moderated message (`422` block / `429` burst limit) |
| `POST /api/matches/:id/ask` | Optional Bearer | Grounded natural-language match Q&A (`{"answer":"..."}`) |
| `POST /api/matches/:id/simulate` | Bearer + Admin | Start/stop demo simulator (`401` unauth/expired, `403` fan, `200` admin) |

## Running Tests & Verification Scripts

```bash
# Backend unit + contract suite (isolated in-memory & HTTP checks)
npm --prefix backend test

# Live deployment route & role smoke test (cleans up its temporary test user)
node scripts/verify-live.mjs https://krikbuzzlive-bntu.onrender.com --frontend=https://krikbuzzlivebc.vercel.app

# 50-client steady-state WS broadcast & 10-client reconnect test
node scripts/ws-load-live.mjs https://krikbuzzlive-bntu.onrender.com --frontend=https://krikbuzzlivebc.vercel.app

# 50-client simultaneous no-since vs since=0 benchmark
node scripts/ws-since-modes-live.mjs https://krikbuzzlive-bntu.onrender.com --frontend=https://krikbuzzlivebc.vercel.app --warm-too
```

## Measured Verification Results (2026-12-26)

| Check | Result |
|---|---|
| Backend unit & contract suite (`npm --prefix backend test`) | **Passing** across all backend test suites (verified `2026-12-26`), including auth rate limits, `ADMIN_EMAILS` verification checks, `GET /api/auth/me`, adaptive catch-up timer & `DEMO_RETENTION_CYCLES=4` |
| Fresh-clone end-to-end test (`git clone` → `install` → `build` → `test` → `start`) | **Passing** (`2026-12-26`) — install, build, test, and `GET /api/health` (`200 {"status":"ok"}`) |
| Security, schema & dependency audits | `0` vulnerabilities in `npm audit` (frontend & backend); `0` secrets in tracked files or git history; all `schema.sql` tables (`profiles`, `balls`, `predictions`, `chat_messages`, `ball_commentary`, `innings_summaries`, `simulator_locks`) verified |
| Live route verification (`scripts/verify-live.mjs`) | **Passing** (`2026-12-26`) against live Vercel (`https://krikbuzzlivebc.vercel.app`) & Render (`https://krikbuzzlive-bntu.onrender.com`) |
| Live simulator cadence (`100` consecutive Supabase ticks at `2000ms`) | `seq 24842..24942`: `0` gaps, `min = 1531ms`, **`p50 = 2000ms`**, **`p95 = 2025ms`**, **`max = 2450ms`** (`0` intervals > 3000ms) |
| Live 50-client WS load (`scripts/ws-load-live.mjs`) | Connected `50/50` in `1262ms`; **0 missed, 0 duplicate, 0 out-of-order** balls; server send spread **p50 `0.588ms`**, **p95 `1.184ms`**, **max `1.216ms`**; client spread **p50 `131ms`**, **p95/max `196ms`** |
| Live 10-client WS mid-stream reconnect | Replayed `seq 24982..24985`: **0 missed, 0 duplicate, 0 out-of-order**, `maxReconnectDurationMs = 1415ms` |
| Live 50-client `no-since` & `since=0` (`scripts/ws-since-modes-live.mjs`, `DEMO_RETENTION_CYCLES=4`) | **No `since` (`run-1`/`warm`):** `1` initial ball, after-open catch-up **p50 `666ms`/`175ms`**, **p95 `819ms`/`332ms`**, **max `856ms`/`372ms`**, live spread max `39ms`/`190ms`. **`since=0` (`86`–`96` retained balls):** after-open catch-up **p50 `739ms`/`921ms`**, **p95 `1158ms`/`1303ms`**, **max `1197ms`/`1531ms`** (total w/ connect: `p50 2989ms`/`2787ms`, `max 3199ms`/`3352ms`); live balls emitted *during* catch-up waited behind strictly-ordered history (`47/100` & `49/100` >1s vs canary; `p50 265ms`/`408ms`, `max 1722ms`/`2075ms`); post-catchup `>1s` vs canary: **`0/150`**, spread max `41ms`/`30ms` (`0` missing, `0` dup, `0` out-of-order) |
| Live browser QA (headless Chrome across `360px`, `768px`, `1366px`) | Auth validation, Fan/Admin UI separation, `GET /api/auth/me` check across `F5` reload & `sessionStorage` tamper, animations (`4`, `6`, `W`, `Wd`, `Nb`), commentary, offline/online recovery, live prediction settlement + leaderboard update, chat escaping + moderation, Ask AI, and `0` horizontal overflows / console errors |

## Known Limits

- **No per-account lockout on login:** Login and signup protection uses sliding-window limits keyed by proxy-verified client IP + lowercase email (`10` failed logins/min; `5` signups/10 min) and looser per-IP caps (`20` logins/min; `100` signups/10 min), rather than global persistent account lockouts across IPs.
- **In-memory per-instance rate limiters:** Auth, Chat (`5 req / 10s`), and Ask (`6 req / 10s`) rate limiters run in bounded in-memory Maps with periodic cleanup of expired entries inside each server instance rather than sharing state across multiple instances.
- **Single-process WebSocket fan-out (default):** Without optional `REDIS_URL` configured, WebSocket hub fan-out and replay caching run inside one Node process.
- **Rolling demo history & `since=0` trade-off:** The demo simulator retains a rolling window (`DEMO_RETENTION_CYCLES=4`, `~78–104` balls) plus any cycle with unsettled predictions (settled points in `public.predictions`, cached commentary, and current-cycle Ask stats remain intact). Because `?since=0` strictly delivers history before live balls, initial joins without backlog omit `since` (`p50 175–666ms` after open).
- **Render free-tier sleep & external API quotas:** Render free tier sleeps after ~15 minutes of inactivity (causing cold-start latency on first wake-up); CricketData.org free tier provides aggregate match scores capped below `100` calls/day; Gemini AI features fall back to grounded templates if quotas are exhausted.

## AI Usage Log

| Tool | What it was used for |
|---|---|
| **Figma Make** | Initial dark-theme match centre visual design, layout grid, cards, and UI component scaffold |
| **Antigravity** | Backend TypeScript implementation (Express, `ws`, Supabase stores, simulator, prediction scorer, moderation, Ask, commentary, summaries), frontend data/WebSocket hooks, SVG pitch animations, and test/load scripts |
| **ChatGPT & Claude** | Design review, edge-case adversarial checklists, and prompt hardening for grounded AI commentary/moderation/Q&A |

**What I checked, tested, and changed myself:**
- Created and configured the Supabase project, ran `backend/supabase/schema.sql`, verified RLS lockout and admin promotion in SQL, and set up Google Cloud OAuth credentials & redirect URIs.
- Provisioned and configured Render + Vercel deployments, managed all API keys (`SUPABASE_*`, `GEMINI_API_KEY`, `CRICKET_API_KEY`) strictly in environment settings without committing `.env`, and set up demo judge accounts (`ADMIN_EMAILS`).
- Tested the live deployed app across mobile and desktop, caught and requested fixes for real cricket API delays, Google OAuth PKCE errors, admin/fan UI badge mismatches, Render proxy IP rate-limiting, ball animation details, and test timing stability, and reviewed all verified test results before submission.

## License

[MIT](LICENSE)
