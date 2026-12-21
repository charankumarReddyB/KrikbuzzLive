# Krikbuzz Live

A real-time cricket match centre with live scores, predictions, fan chat and AI features. Built solo for India AI Open, Round 2 (Full Stack Developer, Build).

**Live link:** _add after deploying_

## Status

| Feature | State |
|---|---|
| Signup, login, fan and admin roles | Built |
| Looping demo simulator, scoreboard, WebSocket replay | Built |
| Over predictions and leaderboard | Built |
| Fan chat, rate limit, moderation | Built; live AI test pending |
| AI commentary and "Ask the match" | Built; live AI test pending |
| Final mobile and accessibility pass | Pending |

## Stack

React, TypeScript and Vite (frontend) · Node, Express and ws (backend) · Supabase (auth and Postgres) · Groq or Gemini (moderation, commentary, Ask) · Render (hosting)

## How it works

Simulator → save ball in Supabase → broadcast over WebSocket → browser updates.

- **Reconnect:** the client sends its last `seq`. The server sends missed balls in order, then live ones.
- **Scoreboard:** calculated on the server from stored balls. Wides and no-balls don't count towards overs.
- **Predictions:** the server locks each over and allows one pick per fan per over. 10 points for the right bucket, 3 for an adjacent one.
- **Chat:** 5 messages per 10 seconds. A word filter and, with an API key, AI moderation block abuse. If the AI fails, the filter still works.
- **Commentary & Ask the Match:** ball commentary is generated asynchronously once per ball with a plain template fallback; "Ask the match" calculates stats in code and verifies every number in the AI reply against calculated data.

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

Open http://localhost:4000. Tests: `npm --prefix backend test`

## Environment variables

`PORT`, `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `SIMULATOR_ENABLED`, and `GROQ_API_KEY` or `GEMINI_API_KEY` (plus optional `GROQ_MODEL`).

Never commit `.env`. Set `SIMULATOR_ENABLED=false` locally while the deployed server uses the same database.

## Deploy on Render

- **Build:** `npm --prefix frontend install --include=dev && npm --prefix frontend run build && npm --prefix backend install --include=dev && npm --prefix backend run build`
- **Start:** `npm --prefix backend start`
- **Health check:** `/api/health`

## API

| Route | Purpose |
|---|---|
| `GET /api/health` | Health check |
| `POST /api/auth/signup`, `/api/auth/login` | Accounts |
| `GET /api/matches` | Matches |
| `GET /api/matches/:id/balls?since=<seq>` | Balls after `seq` |
| `WS /ws?matchId=<id>&since=<seq>` | Live feed |
| `POST /api/matches/:id/predictions` | Predict an over |
| `GET /api/matches/:id/leaderboard` | Rankings |
| `GET`, `POST /api/matches/:id/chat` | Fan chat |
| `POST /api/matches/:id/ask` | Ask the match |
| `POST /api/matches/:id/simulate` | Admin only |

## Known limits

- One server instance; the chat rate limit is held in memory.
- At large scale it would need Redis pub/sub and several instances.

## AI tools used

Figma Make (UI design), Antigravity (development), ChatGPT and Claude (prompts, design changes and review).
