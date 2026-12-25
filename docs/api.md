# API

Base path `/api`. Send `Authorization: Bearer <token>` where a login is needed. Errors are `{ "error": "message" }`.

| Method | Path | Who | What |
| --- | --- | --- | --- |
| GET | `/health` | anyone | Database, Redis, AI, connections, commentary queue, event-loop lag |
| POST | `/auth/signup` | anyone | `{ name, email, password }` returns `{ token, refreshToken, user }` |
| POST | `/auth/login` | anyone | `{ email, password }`, same reply |
| POST | `/auth/refresh`, `/auth/logout` | anyone | `{ refreshToken }` |
| GET | `/auth/me` | fan | The logged-in user |
| GET | `/matches` | anyone | All matches, `demo` first |
| GET | `/matches/:id` | anyone | Full state: innings, scorecards, current over, open prediction |
| GET | `/matches/:id/balls?since=0&limit=1000` | anyone | `{ balls, lastSeq, hasMore }`, oldest first |
| GET | `/matches/:id/commentary?before=&limit=30` | anyone | Balls newest first |
| GET | `/matches/:id/scorecard`, `/stats` | anyone | The current game |
| GET | `/matches/:id/innings` | anyone | Latest 40 innings, with summaries |
| POST | `/matches/:id/predictions` | fan | `{ bucket, innings?, over? }`, bucket is `0-5`, `6-10` or `11+` |
| GET | `/matches/:id/predictions/me` | fan | Your calls and points |
| GET | `/matches/:id/leaderboard` | anyone | Top 100 |
| GET, POST | `/matches/:id/chat` | anyone, fan | Last 60 messages; send `{ text }` |
| POST | `/matches/:id/ask` | fan | `{ question }` returns `{ answer, intent, facts, model }` |
| POST | `/matches/:id/simulate` | admin | `{ intervalMs? }`, 500 to 3000 |
| POST | `/matches/:id/simulate/stop` | admin | |
| GET | `/admin/simulation/status`, `/admin/teams` | admin | |
| POST | `/admin/matches` | admin | `{ team1Id, team2Id, venue, overs }` |
| POST | `/admin/matches/:id/start` | admin | `{ winnerId, battingFirstId }` |
| POST | `/admin/matches/:id/balls` | admin | `{ bowlerId, runsBat, extraType, extraRuns, wicketType, nonStrikerOut, fielderId, commentary }` |
| DELETE | `/admin/matches/:id/balls/last` | admin | Undo, unless the ball ended an over |
| DELETE | `/admin/chat/:id` | admin | Remove a message |

| Status | Means |
| --- | --- |
| 400 | Bad input, such as an unknown bucket |
| 401 | No login, or a wrong one |
| 403 | Logged in, but not an admin |
| 409 | Second prediction for an over, an over that has started or isn't open yet, or a repeated chat message |
| 422 | Chat message blocked by moderation, or a ball the laws of cricket don't allow |
| 429 | Too many requests. Chat allows 5 messages in 10 seconds |

**Overs count from 0**, as in a score of 16.3: `"over": 16, "ball": 3` is the third ball of the 17th over. The demo match's innings numbers keep rising: 1 and 2 are the first game, 3 and 4 the second.

## WebSocket

`GET /ws?matchId=demo&since=0` sends every stored ball after `since`, then live ones. Pass the last `seq` you have to continue after a dropped connection. No login is needed.

```json
{ "type": "ball", "seq": 101, "matchId": "demo", "innings": 1, "over": 16, "ball": 3, "runs": 4, "wicket": false, "timestamp": "2026-12-25T10:00:00.000Z" }
```

A ball also carries `runsOffBat`, `extras`, `extraType`, `legal`, `wicketType`, `dismissed`, `batter`, `bowler`, `symbol`, `commentary` and `aiCommentary`.

| Type | Payload | When |
| --- | --- | --- |
| `ball` | above | in `seq` order, each once |
| `ready` | `seq` | the replay is done and live balls follow |
| `state` | `state`, same as `GET /matches/:id` | after the replay and after every ball |
| `commentary` | `items: [{ seq, text }]` | AI wrote better lines |
| `summary` | `innings, text, highlights, model` | AI wrote an innings summary |
| `over_result` | `innings, over` | an over's predictions are scored |
| `undo` | `seq` | a hand-scored ball was taken back |
| `chat`, `chat_deleted` | `message`, `id` | |
| `presence` | `watching` | |
| `pong` | | reply to anything the client sends |
