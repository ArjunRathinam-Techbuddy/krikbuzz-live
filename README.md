# Krikbuzz Live

A real-time cricket match centre: live scoreboard over WebSockets, over-by-over predictions with a leaderboard, moderated fan chat and "Ask the match". The demo match `demo` runs for ever.

**Live link:** https://krikbuzz-live-tyz6.onrender.com/

## Test logins
| Role | Email | Password |
| --- | --- | --- |
| Admin | `admin@krikbuzz.test` | `Admin@12345` |
| Fan | sign up in the app | any 6+ characters |

The admin account exists only to try `POST /api/matches/demo/simulate` on this demo.

## Setup
Needs Node 20+ and Postgres.

```bash
npm ci
cp .env.example .env              # edit it
node --env-file=.env src/server.js
```

Tests need an empty database (its tables are dropped):

```bash
TEST_DATABASE_URL=postgres://user:pass@localhost:5432/krikbuzz_test npm test
npm run loadtest -- http://localhost:3000 50 30
```

## API
| Method | Path | Auth | Notes |
| --- | --- | --- | --- |
| GET | `/api/health` | none | `{"status":"ok"}` |
| POST | `/api/auth/signup`, `/api/auth/login` | none | returns `{token, user}` |
| GET | `/api/matches` | none | score and the over open for prediction |
| GET | `/api/matches/:id/balls?since=seq` | none | every retained ball after `seq` |
| GET | `/api/matches/:id/scorecard`, `/leaderboard`, `/summaries`, `/chat` | none | |
| WS | `/ws?matchId=demo&since=seq` | none | missed balls first, then live |
| POST | `/api/matches/:id/predictions` | fan | `{innings, over, bucket}`; `over` is 1-based; 409 if locked or repeated |
| POST | `/api/matches/:id/chat` | fan | `{text}`; 422 abusive, 429 over 5 per 10 s |
| POST | `/api/matches/:id/ask` | fan | `{question}` returns `{answer}` |
| POST | `/api/matches/:id/simulate` | admin | `{balls: 1..36}` |

WebSocket message types: `ball` (has `seq`), `commentary` (has `ballSeq`), `chat`, `leaderboard`, `summary`.

## Feature status
| Item | Status | Limits |
| --- | --- | --- |
| M1 auth and roles | Done | |
| M2 live feed and scorecard | Done | Simplified rules: no byes, run-outs or free hits |
| M3 real-time and replay | Done | Replay covers the last 20,000 balls |
| M4 predictions and leaderboard | Done | Leaderboard is cumulative across games |
| M5 chat, rate limit, moderation | Done | If no AI is available, only the word filter runs |
| M6 AI commentary and Ask | Done | Free AI quotas are small, so many balls keep the data-built line |
| M7 mobile UI and accessibility | Done | |
| G1 Redis pub/sub | Done | Tested with 2 local instances; rate limits are per instance |
| G2 innings summary | Done | |
| Bonus: offline PWA scorecard | Done | |
| Bonus: voice Ask | Done | Needs a browser with speech recognition, such as Chrome |
| Bonus: push notifications | Not built | |

## AI usage log
| Tool | Used for |
| --- | --- |
| Claude (Anthropic) | Architecture, code, tests and documentation, generated from the problem statement |
| Gemini / Groq (at runtime) | Commentary, moderation, question classification, innings summary |
