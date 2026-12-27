# Architecture

One Node process serves the web app, REST API, WebSocket hub and ball simulator. Postgres holds all data. Redis is optional.

```mermaid
flowchart LR
  F[Fans: web PWA] -- REST --> API[Express API]
  F <-- WebSocket --> HUB[WebSocket hub]
  SIM[Ball simulator] -- locked transaction --> DB[(Postgres)]
  API --> DB
  SIM --> BUS{{Bus: in-process or Redis}}
  API --> BUS
  BUS --> HUB
  SIM -. after broadcast .-> AI[Gemini / Groq]
  API -. moderation, intent .-> AI
```

## Life of a ball
1. Take a per-match Postgres advisory lock.
2. Read the last state, apply one delivery with the pure function `applyBall`.
3. Insert the ball with `seq = last + 1`, score predictions if the over ended, commit.
4. Broadcast. Each message is serialised once for all sockets.
5. Only then start commentary and summaries. A slow AI cannot delay the feed.

## Data model
| Table | Key | Holds |
| --- | --- | --- |
| `users` | `id`, unique `email` | bcrypt hash, role |
| `matches` | `id` | title |
| `balls` | `(match_id, seq)` | delivery and scoreboard (`data`), full game after the ball (`state`), commentary |
| `predictions` | `(user_id, match_id, game_no, innings, over_no)` | bucket, points |
| `chat` | `id` | approved messages |
| `summaries` | `(match_id, game_no, innings)` | summary and highlights |

`game_no` exists because the demo loops: innings 1, over 1 comes round again.

## Key decisions
- **Missed balls:** the client sends its last `seq`. The server joins the room first, holds live events in a backlog, sends stored balls, then the backlog, skipping anything already sent. No gap, no duplicate.
- **Prediction locking:** prediction writes take the same lock as ball creation, so none can slip in after an over starts. The primary key stops a second prediction.
- **Grounded Ask:** the AI only chooses one of a fixed list of intents. Code reads the numbers from stored state and builds the sentence. Anything else is refused.
- **Grounded commentary:** the AI sees only that ball's facts. Lines with digits, false boundaries or wickets, or other players' names are rejected.

## Trade-offs
- Storing the full state on every ball costs space but makes restarts and scale-out simple. Old balls are pruned.
- Commentary is batched to fit free quotas, so AI lines arrive a few seconds after the ball.
- Keyword rules answer common questions without AI. They are fast but cover limited phrasing.
- Database TLS does not verify the certificate chain. Production should pin the provider's CA.
- Rate limits are held in memory.

## What breaks first at 100,000 fans
1. **One Node process:** 100k sockets and a fan-out every 2.5 s exceed its memory and CPU. Run many hub instances behind a load balancer, connected by Redis (already supported).
2. **Reconnect storms:** after a deploy, every client asks for replay at once. Clients already back off with jitter; next, cache recent balls in memory or Redis.
3. **Database reads** for scorecard and matches: cache or push them from a CDN.
4. **Over-end scoring:** already set-based (three updates), but the leaderboard sum should become a maintained table or Redis sorted set.
5. **Chat:** broadcasting every message to everyone does not scale; split fans into rooms and sample.
