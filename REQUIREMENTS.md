# Krikbuzz Live requirements

## API contract (follow exactly)
- GET /api/health -> {"status":"ok"}
- POST /api/auth/signup {email,password,name} -> {"token":"...","user":{...}}
- POST /api/auth/login {email,password} -> {"token":"...","user":{...}}
- Bearer token auth
- GET /api/matches
- GET /api/matches/:id/balls?since=<seq> -> {"balls":[...]} (every ball after seq)
- WebSocket /ws?matchId=<id>&since=<seq>; each ball is JSON with "type":"ball" and an increasing integer "seq"
- POST /api/matches/:id/predictions {innings,over,bucket}; bucket is "0-5", "6-10" or "11+"
- GET /api/matches/:id/leaderboard
- POST /api/matches/:id/chat {text}
- POST /api/matches/:id/ask {question} -> {"answer":"..."}
- POST /api/matches/:id/simulate (admin only)

## Mandatory
- M1: signup and login; fan and admin roles enforced on the server.
- M2: every delivery stored with a sequence number; runs, wickets, overs (legal balls only) and run rate correct to the ball.
- M3: every fan of a match gets each ball within 1 second; on reconnect, all missed balls arrive in order before live ones.
- M4: before each over, predict the next over's bucket; locked when it starts; one per fan per over; 10 points for the right bucket, 3 for the next one; live leaderboard.
- M5: realtime chat per match; 5 messages per 10 seconds; AI moderation blocks abuse with HTTP 422.
- M6: one AI commentary line per ball from that ball's data only, never blocking the feed; "Ask the match" answers from stored data, never invents numbers, refuses what the data can't answer.
- M7: responsive mobile UI; loading, empty and error states; keyboard and screen-reader basics.

## Simulator
Always-live match with id "demo", at least one ball every 3 seconds, looping forever.

## Later
Redis pub/sub across 2 instances, AI innings summary with 3 highlights, wicket push notifications, offline scorecard PWA, voice Ask.

## Delivery
Persistent storage for users, balls, predictions and chat. Contract tests, unit tests, README, regular commits. Submit a repo, a live link and 3 lines on what was built.
