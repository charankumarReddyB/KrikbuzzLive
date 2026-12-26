# Krikbuzz Live

A real-time cricket match centre with live scores, predictions, fan chat and AI features. Built solo for India AI Open, Round 2 (Full Stack Developer, Build).

**Live App (Vercel):** https://krikbuzzlivebc.vercel.app  
**Live API & WebSocket (Render):** https://krikbuzzlive-bntu.onrender.com (`/api/health`)  
**Repository:** https://github.com/charankumarReddyB/KrikbuzzLive

## Status

| Feature | State |
|---|---|
| Signup, login, Google OAuth, fan and admin roles | Built & verified |
| Looping demo simulator, scoreboard, WebSocket replay | Built & verified |
| Over predictions and leaderboard | Built & verified |
| Fan chat, rate limit, AI moderation | Built & verified |
| AI commentary, "Ask the match" & innings summary | Built & verified |
| Responsive mobile UI, offline/error states, accessibility | Built & verified |
| Single-service & split Vercel/Render deployment | Built & verified |

## Stack

React, TypeScript and Vite (frontend) · Node, Express and ws (backend) · Supabase (auth and Postgres) · Groq or Gemini (moderation, commentary, Ask, summary) · [CricketData.org](https://cricketdata.org) (optional real international/domestic match summaries) · Optional Redis Pub/Sub · Render & Vercel (hosting)

## How it works

Simulator → save ball in Supabase → broadcast over WebSocket (`/ws`, with ping/pong keepalive) → browser updates (`wss://` on HTTPS).

- **Reconnect:** the client sends its last `seq`. The server sends missed balls in order, then live ones.
- **Scoreboard:** calculated on the server from stored balls. Wides and no-balls don't count towards overs; byes and leg-byes increment legal balls without batter runs.
- **Predictions:** the server locks each over before its first ball and allows one pick per fan per over. 10 points for the right bucket, 3 for an adjacent one.
- **Chat:** 5 messages per 10 seconds. A word filter and, with an API key, AI moderation block abuse with HTTP 422. If the AI fails, the word filter still works.
- **Commentary, Summary & Ask:** ball commentary runs asynchronously once per delivery (`COMMENTARY_DAILY_CAP`) with template fallback; "Ask the match" calculates stats in code and verifies numbers against stored balls.

## Run locally

1. Copy `backend/.env.example` to `backend/.env` and fill it in.
2. Run `backend/supabase/schema.sql` in the Supabase SQL Editor.
3. Install, build and start:

```bash
npm --prefix frontend install
npm --prefix backend install
npm --prefix frontend run build
npm --prefix backend run build
npm --prefix backend start
```

Open `http://localhost:4000`. Tests: `npm --prefix backend test`

## Environment variables

All secrets stay on the backend only (`backend/.env` or Render Environment Variables). Never put any secret in a `VITE_` variable.

### Backend env var names

- `PORT` (injected automatically by Render; defaults to `4000` locally)
- `SUPABASE_URL`
- `SUPABASE_ANON_KEY`
- `SUPABASE_SERVICE_ROLE_KEY` (secret, backend only)
- `FRONTEND_ORIGIN` (comma-separated browser origins for split Vercel + Render mode; leave unset for single-service mode)
- `SIMULATOR_ENABLED` (`true` or `false`; set `false` locally if Render shares the same DB)
- `ADMIN_EMAILS` (optional comma-separated emails granted `admin` role on signup, server-side backup to SQL)
- `GROQ_API_KEY`
- `GEMINI_API_KEY`
- `GROQ_MODEL`
- `GEMINI_MODEL`
- `COMMENTARY_DAILY_CAP`
- `SUMMARY_DAILY_CAP` (default `10`, daily UTC cap on AI innings summary calls for novel scripts)
- `CRICKET_API_KEY`
- `CRICKET_API_KEY_FALLBACK`
- `CRICKET_CACHE_TTL_MS`
- `CRICKET_DAILY_CAP` (default `80`, must stay `< 100` so daily quota is protected)
- `REDIS_URL`

### Frontend env var names (`frontend/.env.example`, split Vercel mode only)

- `VITE_API_BASE_URL` (backend HTTPS URL; leave unset in single-service mode)
- `VITE_WS_URL` (backend `wss://.../ws` URL; leave unset in single-service mode)

## Deployment options

### Option A: Single service on Render (Frontend + API + WebSocket)

1. Push the repository to GitHub.
2. In Render: **New + → Web Service** (or use `render.yaml` Blueprint).
3. Settings:
   - **Runtime:** Node
   - **Build Command:** `npm --prefix frontend install --include=dev && npm --prefix frontend run build && npm --prefix backend install --include=dev && npm --prefix backend run build`
   - **Start Command:** `npm --prefix backend start`
   - **Health Check Path:** `/api/health`
4. Add backend env vars (`SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `SIMULATOR_ENABLED=true`, optional AI/Redis/Cricket keys; leave `FRONTEND_ORIGIN` empty).

### Option B: Split deployment (Vercel Frontend + Render Backend)

1. Deploy the backend on Render with the steps above, and set **`FRONTEND_ORIGIN`** to your Vercel URL(s) (comma-separated, no wildcard `*`).
2. Deploy the frontend on Vercel:
   - **Framework Preset:** Vite
   - **Root Directory:** `frontend` (uses `frontend/vercel.json` for SPA refresh routing)
   - **Build Command:** `npm run build`
   - **Output Directory:** `dist`
   - Add frontend env vars `VITE_API_BASE_URL` (`https://<render-service>.onrender.com`) and `VITE_WS_URL` (`wss://<render-service>.onrender.com/ws`), then redeploy Vercel.

## Test accounts

These are demo accounts for judging only. Roles are stored in Postgres `public.profiles` (locked down with Row Level Security and no client write access) and verified strictly on the server—client-sent roles during signup and requests with missing, expired, or fan tokens are always rejected by the backend.

| Role | Email | Password |
|---|---|---|
| Fan | FAN_EMAIL_HERE | FAN_PASSWORD_HERE |
| Admin | judge.admin@krikbuzzlive.com | KrikbuzzAdmin#2026 |

- **Admin account display name:** `Judge Admin`

### What each role can do and how to test it

- **Fan:** Can watch live matches, replay balls, chat in Fan Zone, submit predictions, and use Ask AI. In the **Admin console** (`#/admin`), a fan sees **Admin access required** without admin controls, and calling `POST /api/matches/demo/simulate` (even manually from the browser DevTools console with their Bearer token) returns **HTTP `403`** (`{"error":"Admin access required."}`).
- **Admin:** Has all fan capabilities plus starting/stopping the live demo simulator from the **Admin console** (`#/admin`), which calls `POST /api/matches/demo/simulate` and returns **HTTP `200`** with the updated `running` state, while `currentCycle` and `latestSeq` keep updating cleanly.

### How admins are created

1. **Supabase SQL (recommended primary method):** Have the user sign up as normal (creating their `'fan'` profile row), then promote them in the Supabase SQL Editor:
   ```sql
   update public.profiles
   set role = 'admin'
   where id = (
     select id from auth.users where email = 'ADMIN_EMAIL_HERE'
   );
   ```
2. **`ADMIN_EMAILS` backend env var (backup):** Set a comma-separated list of emails in the backend environment (`ADMIN_EMAILS` on Render or `backend/.env`). When any listed email signs up, the server assigns `role = 'admin'` instead of `'fan'`. Client-supplied `role` fields in `POST /api/auth/signup` are always ignored.

## Live URL verification

Verify every route in `REQUIREMENTS.md` against your deployed URL(s):

```bash
# Single-service mode:
node scripts/verify-live.mjs https://your-service.onrender.com

# Split Vercel + Render mode:
node scripts/verify-live.mjs https://krikbuzzlive-bntu.onrender.com --frontend=https://krikbuzzlivebc.vercel.app

# 50-client live WebSocket load & reconnect benchmark:
node scripts/ws-load-live.mjs https://krikbuzzlive-bntu.onrender.com --frontend=https://krikbuzzlivebc.vercel.app
```

## Verification & measured results

| Check | Scope | Result |
|---|---|---|
| Backend contract & unit suite | `npm --prefix backend test` (`18` suites) | **74/74 passing** (`1653.96ms`); covers all `REQUIREMENTS.md` routes, overs/cricket laws, prediction scoring, rate limits, CORS, WS ping/pong, Google PKCE OAuth, `<500ms` CricketData slow/10s-delay guard & 50-client dedup, daily cap, Redis Pub/Sub & script-hash innings summaries |
| Live route verification | `scripts/verify-live.mjs` (`https://krikbuzzlivebc.vercel.app` + `https://krikbuzzlive-bntu.onrender.com`) | **12/12 passing** (SPA deep refresh `200`, health `200`, CORS `Origin` allow/`403` block, auth, `wss://` balls + `ping`/`pong`, predictions, chat `201`/`422`, Ask, fan `/simulate` `403`) |
| Live 50-client WS load | `scripts/ws-load-live.mjs` (`50` concurrent `wss://` clients on live Render URL) | `50/50` connected in `1250ms`; steady-state `seq 5023..5025` delivered with **`0` missed**, **`0` duplicate**, **`0` out-of-order** balls; **server send spread (`51` sockets):** `serializeOnceMax 0.032ms`, `p50 1.419ms`, `p95 2.707ms`, `max 2.827ms`; **client arrival spread (`50` clients):** `min 6ms`, `p50 31ms`, `p95/max 34ms` |
| Live 10-client WS reconnect | Disconnected `10` clients at `seq 5025`, reconnected with `?since=5025` through `5028` | **`0` missed**, **`0` duplicate**, **`0` out-of-order** balls; `maxReconnectDurationMs: 2395ms` |
| Live auth, roles & validation | Live Render API negative/edge probes | Malformed JSON (`400`), bad signup (`400`), role tampering ignored (`fan`), duplicate email (`409`), bad login (`401`), unauth `/simulate` (`401`), fan `/simulate` (`403`), negative `since` (`400`), unknown match (`404`), bad bucket (`400`), empty/oversized chat & Ask (`400`), disallowed `Origin` (`403`) |
| Git history secret audit | All commits scanned (`git rev-list --all`) | `0` `.env` files committed, `0` leaked secret keys/tokens found |
| Browser & mobile responsiveness | Real headless Chrome across `18` routes (`360×800`, `768×1024`, `1366×768`) | `0` horizontal overflows (`overflowRoutes: []`); verified offline/error/empty/loading states, keyboard shortcuts, focus outlines & `prefers-reduced-motion` |

## API

| Route | Purpose |
|---|---|
| `GET /api/health` | Health check (`{"status":"ok"}`) |
| `POST /api/auth/signup`, `/api/auth/login` | Accounts & server-verified roles |
| `POST /api/auth/google/start`, `/api/auth/google/exchange` | Google OAuth PKCE sign-in |
| `GET /api/matches` | Matches & external feed metadata |
| `GET /api/matches/:id/balls?since=<seq>` | Balls after `seq` |
| `GET /api/matches/:id/summary` | Latest grounded innings summary |
| `WS /ws?matchId=<id>&since=<seq>` | Live feed with ping/pong keepalive |
| `POST /api/matches/:id/predictions` | Predict next over |
| `GET /api/matches/:id/leaderboard` | Rankings |
| `GET`, `POST /api/matches/:id/chat` | Fan chat & AI moderation |
| `POST /api/matches/:id/ask` | Ask the match |
| `POST /api/matches/:id/simulate` | Admin simulation toggle |

## AI tools & data sources used

Figma Make (UI design), Antigravity (development), ChatGPT and Claude (prompts, design changes and review). Live international/domestic match summaries provided by [CricketData.org](https://cricketdata.org) (aggregate scores and innings breakdowns only; ball-by-ball (`match_bbb`) is unavailable on this API plan so no balls, AI commentary, or animations are fabricated for external matches).
