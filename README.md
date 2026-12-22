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

React, TypeScript and Vite (frontend) · Node, Express and ws (backend) · Supabase (auth and Postgres) · Groq or Gemini (moderation, commentary, Ask, summary) · Optional Redis Pub/Sub · Render & Vercel (hosting)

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
- `GROQ_API_KEY`
- `GEMINI_API_KEY`
- `GROQ_MODEL`
- `GEMINI_MODEL`
- `COMMENTARY_DAILY_CAP`
- `CRICKET_API_KEY`
- `CRICKET_API_KEY_FALLBACK`
- `CRICKET_CACHE_TTL_MS`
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

## Live URL verification

Verify every route in `REQUIREMENTS.md` against your deployed URL(s):

```bash
# Single-service mode:
node scripts/verify-live.mjs https://your-service.onrender.com

# Split Vercel + Render mode:
node scripts/verify-live.mjs https://krikbuzzlive-bntu.onrender.com --frontend=https://krikbuzzlivebc.vercel.app
```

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

## AI tools used

Figma Make (UI design), Antigravity (development), ChatGPT and Claude (prompts, design changes and review).
