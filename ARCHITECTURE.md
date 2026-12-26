# Krikbuzz Live Architecture

This document describes the deployed architecture, database schema, realtime data flows, security boundaries, engineering trade-offs, and scaling bottlenecks of **Krikbuzz Live** as implemented in this repository.

## System Diagram

```text
                        ┌──────────────────────────────────────────────┐
                        │           End-User Browser (SPA)             │
                        │    React 19 + TypeScript + Vite (Vercel)     │
                        │        https://krikbuzzlivebc.vercel.app     │
                        └───────────────┬──────────────────┬───────────┘
                                        │                  │
              HTTPS /api/*              │                  │ WSS /ws?matchId=demo&since=<seq>
      (Vercel rewrite OR direct         │                  │ (Direct to Render WSS;
       VITE_API_BASE_URL w/ CORS)       ▼                  ▼  never proxied via Vercel)
                        ┌──────────────────────────────────────────────┐
                        │       Express + ws Server (Render Web)       │
                        │    https://krikbuzzlive-bntu.onrender.com    │
                        │                                              │
                        │  • Auth Router + Brute-Force Rate Limiters   │
                        │  • Matches / Predictions / Chat / Ask APIs   │
                        │  • Adaptive 2000ms Demo Match Simulator      │
                        │  • Non-Blocking Scorer + AI Workers          │
                        │  • Singleflight WS Replay Cache & Heartbeat  │
                        └──┬──────────────┬────────────────┬────────┬──┘
                           │              │                │        │
            Service Role   │   Server-Only│   Server-Only  │        │ Optional
            Auth + RLS DB  │   AI Keys    │   API Keys     │        │ REDIS_URL
                           ▼              ▼                ▼        ▼
             ┌──────────────────┐  ┌─────────────┐  ┌──────────┐  ┌──────────────┐
             │     Supabase     │  │  Groq (20b) │  │Cricket-  │  │ Redis Pub/Sub│
             │ Postgres + Auth  │  │   & Gemini  │  │ Data.org │  │ & Lock Bus   │
             │ (RLS locked down)│  │ 3.5-flash-  │  │ (Cached  │  │ (Multi-node  │
             │                  │  │    lite     │  │  <100/d) │  │   WS fanout) │
             └──────────────────┘  └─────────────┘  └──────────┘  └──────────────┘
```

- **Frontend Hosting (Vercel):** Serves the static SPA built from `frontend/` (`dist/`), rewrites `/api/:path*` to `https://krikbuzzlive-bntu.onrender.com/api/:path*` in `frontend/vercel.json`, and falls back all SPA routes to `/index.html`. WebSockets always connect directly to `VITE_WS_URL` (`wss://krikbuzzlive-bntu.onrender.com/ws`).
- **Backend Hosting (Render):** Runs `backend/` on `$PORT` (`0.0.0.0`). Can also serve `frontend/dist` directly as a single Express origin when `FRONTEND_ORIGIN` is empty.

---

## Data Model (`backend/supabase/schema.sql`)

Every table enables **Row Level Security (RLS)**, revokes all SQL privileges from `anon` and `authenticated`, creates zero client policies, and grants access exclusively to Postgres `service_role` (used only by backend code).

| Table | Columns & Types | Keys & Constraints | Purpose |
|---|---|---|---|
| `public.profiles` | `id uuid`, `name text not null`, `role text not null default 'fan'`, `created_at timestamptz not null default now()` | PK `id` FK → `auth.users(id)` (`on delete cascade`); check `role in ('fan', 'admin')` | Stores server-only user roles (`fan`/`admin`). Clients can never read/write roles via Supabase SDK. |
| `public.balls` | `seq bigint` (identity), `match_id text not null`, `cycle integer not null default 1`, `innings integer not null default 1`, `over_number integer not null`, `ball_in_over integer not null`, `over_label text not null`, `ball_label text not null`, `runs integer not null default 0`, `extras integer not null default 0`, `extra_type text`, `is_legal boolean not null default true`, `is_wicket boolean not null default false`, `batter text not null`, `non_striker text not null`, `bowler text not null`, `dismissal text`, `commentary text not null`, `created_at timestamptz not null default now()` | PK `seq`; check `extra_type in ('wide', 'noball', 'bye', 'legbye')`; indexes `balls_match_seq_idx (match_id, seq)` and `balls_match_cycle_seq_idx (match_id, cycle, seq)` | Monotonically ordered delivery ledger surviving restarts; source of truth for scoreboards, Ask stats, and WS replay. |
| `public.predictions` | `id uuid`, `match_id text not null`, `cycle integer not null`, `innings integer not null`, `over integer not null`, `user_id uuid not null`, `bucket text not null`, `points integer`, `actual_runs integer`, `actual_bucket text`, `settled_at timestamptz`, `created_at timestamptz not null default now()` | PK `id`; FK `user_id` → `profiles(id)` (`on delete cascade`); check `over >= 1`; check `bucket in ('0-5', '6-10', '11+')`; check `actual_bucket in ('0-5', '6-10', '11+')`; unique `predictions_unique_fan_over (match_id, cycle, innings, over, user_id)`; indexes `predictions_settle_idx` (`where settled_at is null`), `predictions_match_points_idx` | Stores next-over predictions (`1` per fan per match cycle/innings/over) and idempotent settled points (`10`, `3`, `0`). |
| `public.chat_messages` | `id uuid`, `match_id text not null`, `user_id uuid not null`, `author_name text not null`, `text text not null`, `created_at timestamptz not null default now()` | PK `id`; FK `user_id` → `profiles(id)` (`on delete cascade`); check `char_length(text) between 1 and 280`; index `chat_messages_match_created_idx (match_id, created_at desc)` | Moderated persistent Fan Zone chat messages (unsafe/blocked messages are never inserted). |
| `public.ball_commentary` | `delivery_key text`, `match_id text not null`, `commentary text not null`, `source text not null`, `created_at timestamptz not null default now()` | PK `delivery_key`; check `source in ('ai', 'template')`; index `ball_commentary_match_created_idx (match_id, created_at desc)` | Caches generated commentary once per unique delivery key so loops and restarts never repeat AI calls. |
| `public.innings_summaries` | `match_id text not null`, `cycle integer not null`, `innings integer not null`, `highlights jsonb not null`, `source text not null`, `created_at timestamptz not null default now()` | Composite PK `(match_id, cycle, innings)`; check `source in ('ai', 'template')` | Persists the 3 verified highlights at cycle/innings completion. |
| `public.simulator_locks` | `match_id text`, `owner_id text not null`, `expires_at timestamptz not null` | PK `match_id` | Distributed single-producer lease preventing duplicate ball generation across multiple instances. |

**Security-Definer RPCs (`service_role` execute only):**
- `public.get_match_leaderboard(p_match_id text)` — aggregates `sum(points)`, `count(*) filter (where points = 10)` (`correct`), and `settled_count` across any row count beyond Supabase's 1,000-row REST page cap.
- `public.acquire_simulator_lock(p_match_id text, p_owner_id text, p_ttl_ms integer default 10000)` — atomic UPSERT lease acquisition/renewal returning `boolean`.

---

## Path of One Ball: Simulator to Screen

1. **Tick scheduling (`backend/src/matches/simulator.ts`):** `createMatchSimulator` uses an adaptive deadline timer (`intervalMs: 2000` in `backend/src/server.ts`) so slow Postgres inserts catch up on the next deadline rather than drifting above 3 seconds. Before stepping, `producerLock.acquireOrRenew()` (`backend/src/matches/producerLock.ts`) confirms this backend instance holds the single-producer lease.
2. **In-flight lock & persistence (`simulator.ts` → `backend/src/matches/store.ts`):** `tryStep()` sets `inFlightOver = { cycle, over }` *before* the DB insert (closing the over-start prediction race), then calls `ballStore.insertBall(...)` to insert into `public.balls` and receive Postgres identity `seq`. If the DB insert fails, nothing is broadcast and simulator state stays clean.
3. **Scoreboard calculation (`backend/src/matches/scoreboard.ts`):** `calculateScoreboard(cycleBalls)` computes team runs, wickets, legal-ball overs, CRR, RRR, target, partnership, extras (`wide`, `noball`, `bye`, `legbye`), striker/non-striker, and bowler figures strictly from stored `cycleBalls`, wrapped by `toBallEvent(stored, scoreboard)` (`type: "ball"`).
4. **Immediate WebSocket fan-out (`backend/src/ws.ts`):** `onBall(event)` calls `wsHub.broadcast(event)` **synchronously before** scoring or AI work:
   - `serializeBallOnce`: calls `JSON.stringify(event)` once per delivery.
   - `deliverLocalBall`: writes that identical string directly to every `'live'` client in `clientsByMatch`, appends it to `client.buffer` for `'buffering'` clients, and records send-spread metrics.
   - If Redis is active (`REDIS_URL`), publishes the event to peer instances via `backend/src/matches/pubsub.ts`.
5. **Non-blocking downstream workers (`backend/src/server.ts` `onAfterBall`):**
   - **Prediction scorer (`backend/src/matches/scorer.ts`):** When `evaluateOver(...)` reports 6 legal balls complete, `settleCompletedOver` scores pending predictions asynchronously (`10` exact / `3` adjacent / `0` otherwise) with exponential backoff retry on DB error, then broadcasts `{ type: "leaderboard", matchId }`.
   - **AI commentary (`backend/src/matches/commentary.ts`):** Looks up cached commentary by `buildDeliveryKey(ball)` in `public.ball_commentary`; on cache miss within `COMMENTARY_DAILY_CAP` and pacing cooldown, calls Groq/Gemini once and emits `{ type: "commentary", deliverySeq, over, text, source }` (template fallback on cap/429/timeout).
   - **Innings summary (`backend/src/matches/inningsSummary.ts`):** At end of cycle, computes 3 verified facts, reuses cached highlights per script hash if already generated, or emits `{ type: "summary", summary }`.
   - **Rolling history pruning (`backend/src/matches/retention.ts`):** At ball 1 of `cycle > DEMO_RETENTION_CYCLES` (`4`), `pruneDemoHistoryCycles` deletes cycles older than `currentCycle - 3`, clamping safely to keep any cycle with unsettled predictions and pruning `wsHub` replay cache.
6. **Frontend reception & UI update (`frontend/src/useLiveMatch.ts` → `App.tsx` / `LivePanel.tsx`):**
   - `useLiveMatch` deduplicates incoming `ball` events by `seq` inside `mergeBalls` (`lastSeqRef` tracks highest `seq`), derives `cycleBalls` and `scoreboard`, and queues new deliveries cleanly.
   - When `lastLiveSeq` advances by a live delivery, `LivePanel.tsx` triggers SVG pitch/batter/ball animations for `4`, `6`, `W`, `Wd`, `Nb`, `B`, `Lb`, dots, and running between the wickets.

---

## Core Reliability & Security Mechanisms

- **Gap-Free, Duplicate-Free WebSocket Reconnect (`backend/src/ws.ts`, `backend/src/matches/events.ts`):**
  - On connect with `?since=<lastSeq>`, the socket immediately joins `clientsByMatch` in `'buffering'` state **before** any DB await so concurrent live ticks buffer into `client.buffer`.
  - A per-match singleflight cache (`ensureReplaySlice`) coalesces simultaneous `?since=0` clients into a single paginated Supabase scan (`1000` rows per page via `collectAllBallsSince` / `collectAllCycleBalls`) and streams missed balls in `100`-ball non-blocking chunks (`setImmediate` / backpressure wait above `262 KB`).
  - After missed balls flush, `client.buffer` is sorted by `seq`, entries `<= lastSentSeq` are skipped, buffered live balls flush, and `client.state` flips to `'live'`.
  - When `since` is omitted on initial page join, `ensureLatestEntry` sends only the current cycle's latest ball (`buildLatestBallEvent`) without scanning retained history.
  - `ping`/`pong` heartbeats (`heartbeatIntervalMs: 25_000`) terminate unresponsive sockets cleanly.
- **Role Enforcement (`backend/src/supabase.ts`, `backend/src/middleware/auth.ts`, `backend/src/routes/auth.ts`):**
  - Signup (`POST /api/auth/signup`), login (`POST /api/auth/login`), Google OAuth PKCE (`/google/start`, `/google/exchange`), and session refresh verification (`GET /api/auth/me`) read roles strictly from `public.profiles`.
  - Client-supplied `role` on signup is ignored; duplicate signups return `409` without touching `profiles`; `ADMIN_EMAILS` promotion applies only when Supabase marks the email verified (`email_confirmed_at`/`confirmed_at`), logging a startup warning if `> 3` addresses are configured (`warnIfTooManyAdminEmails`).
  - Frontend stores only `{ id, email, name }` and JWT in `sessionStorage` — never `role` — and re-verifies role from `GET /api/auth/me` on reload.
  - Auth routes enforce sliding-window rate limits (`createUserRateLimiter` with expiry/LRU cleanup) keyed by `CF-Connecting-IP` (or `req.ip` fallback, never `True-Client-IP`): login allows `10` failed guesses/min per `ip|email` (cleared on success) and `20`/min per `ip`; signup allows `5`/10min per `ip|email` and `100`/10min per `ip`.
- **Prediction Locking & Scoring (`backend/src/matches/predictions.ts`, `predictionStore.ts`, `scorer.ts`):**
  - `getOpenPredictionWindow` opens Over `N+1` (wrapping to `Cycle + 1` Over 1 during the final over of a cycle).
  - Server checks both stored balls (`hasOverStarted`) and `simulator.isOverStarted` (`inFlightOver`) and enforces Postgres `predictions_unique_fan_over` (`409` on late or duplicate picks).
  - `settleOver` updates only rows with `settled_at IS NULL`, guaranteeing idempotency across retries and restarts.
- **Chat Limits & Moderation (`backend/src/routes/matches.ts`, `moderation.ts`):**
  - `createUserRateLimiter` runs synchronously without `await` (`5 messages / 10s` per `req.user.id`), preventing concurrent-request races (`429` + `Retry-After`).
  - `createChatModerator` isolates untrusted user text inside `USER_MESSAGE_JSON` with system instructions treating it strictly as data across English, Tamil, Hindi, and Tanglish; blocked messages return `422` and are never inserted or broadcast. If AI times out (`5000ms`) or errors, `containsBasicAbuse` fallback keeps chat responsive without delaying the ball feed.
- **AI Grounding & Fallbacks (`commentary.ts`, `ask.ts`, `inningsSummary.ts`):**
  - **Ask the Match:** Rejects prompt injections and out-of-scope topics deterministically (`isPromptInjection`, `isOutOfScopeQuestion`). AI acts strictly as an intent classifier returning `{ questionType, player }` checked against the `ASK_QUESTION_TYPES` allowlist and current-cycle players; **all statistics and phrasing are constructed in TypeScript (`buildAnswerFromIntent`)** directly from `getCurrentCycleBalls`, explicitly citing the current `Cycle` and refusing unknown intents.
  - **Commentary & Innings Summary:** Generated asynchronously, cached by delivery key / script hash, checked against calculated numbers (for summary highlights), bounded by daily caps (`COMMENTARY_DAILY_CAP`, `SUMMARY_DAILY_CAP`) and rate-limit cooldowns, with deterministic templates on any failure.

---

## Trade-Offs

- **Rolling Demo History (`DEMO_RETENTION_CYCLES=4`):** Retains the current cycle + 3 prior completed cycles (`~78–104` balls, plus any older cycle still holding unsettled predictions) rather than storing unbounded historical deliveries. Keeps `?since=0` catch-up fast (`< 1.5s` after open across 50 clients) while preserving settled prediction scores in `public.predictions`, cached commentary in `ball_commentary`, and current-cycle stats for Ask.
- **Simulator vs Real Ball-by-Ball Data:** CricketData.org's free tier provides aggregate fixture scores and match status (no per-delivery `match_bbb` feed), so real fixtures display scoreboards/status stamped `"Real data, updated at <time>"` (and `"QUOTA EXHAUSTED · STALE DATA"` if daily hits reach `< 100`), while live ball animations, predictions, commentary, and Ask run continuously on the grounded `demo` match simulator.
- **Render & Provider Free-Tier Limits:** Render's free web service sleeps after ~15 minutes of inactivity (causing cold-start delay on first request until startup recovery resumes from Postgres `seq`). Groq/Gemini free-tier caps are protected via daily caps, cooldowns, caching, and template fallbacks.
- **In-Memory Rate Limiters:** Auth, Chat, and Ask limiters run inside bounded per-process `Map` instances (no external state latency or extra hop, at the cost of per-instance scope without Redis).
- **Single-Process WebSocket Fan-Out by Default:** When `REDIS_URL` is unset, WS broadcasts and singleflight replay cache run in one Node process cleanly; setting `REDIS_URL` activates Redis Pub/Sub (`pubsub.ts`) and Redis producer locking (`producerLock.ts`).

---

## What Breaks First at 100,000 Fans & How to Fix It

1. **Single-Process WebSocket Connection & TLS Fan-Out Limit (~10k–25k sockets before CPU/FD/memory saturation on one Node instance):**
   - *Why it breaks first:* A single Node/Render free instance cannot sustain 100,000 concurrent TLS sockets, heartbeat `ping`/`pong` timers, and `~37.5+ MB` bursts on simultaneous reconnects without exhausting file descriptors, heap, and event-loop CPU.
   - *Fix:* Horizontally scale stateless WebSocket gateway nodes behind an edge L4/TLS load balancer (or managed WS edge like Cloudflare Workers/PubSub), sharing ball events via the existing **Redis Pub/Sub (`REDIS_URL`)** channel with backpressure-isolated slow-client eviction.
2. **Thundering Herd on `GET /api/matches` & Reconnect Replay Queries:**
   - *Why it breaks:* 100,000 browsers opening or refreshing at once creates cold-cache bursts against Postgres (`getCurrentCycleBalls` / `getBallsSince` / `get_match_leaderboard`).
   - *Fix:* Move the singleflight replay cache and precomputed scoreboard/leaderboard snapshots into **Redis** (e.g., Redis Stream or Sorted Set of serialized `BallEvent` strings keyed by `seq`), add short-TTL HTTP/CDN edge caching for public `GET /api/matches`, `GET /api/matches/:id/leaderboard`, and `GET /api/matches/:id/balls`, and keep Postgres strictly as the durable write/settlement store behind PgBouncer.
3. **In-Memory Rate Limiters Across Multiple Instances:**
   - *Why it breaks:* With >1 backend instance, an attacker or spammer can spread requests across instances, multiplying effective limits by instance count.
   - *Fix:* Back Auth, Chat, and Ask rate limiters with atomic Redis Lua sliding-window scripts (`INCR`/`ZREMRANGEBYSCORE` + `EXPIRE`).
4. **Concurrent Supabase Auth Signups/Logins & Prediction Writes at Over Boundaries:**
   - *Why it breaks:* Tens of thousands of simultaneous `POST /api/matches/demo/predictions` writes right before an over locks saturate Supabase connection pools.
   - *Fix:* Route backend DB access through **Supabase Supavisor / PgBouncer** transaction pooling and buffer prediction writes through a lightweight queue or batched upsert partition per `(match_id, cycle, over)`.
