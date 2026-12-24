# API

Base path `/api`. Send `Authorization: Bearer <token>` where a login is needed. Errors are `{ "error": "message" }`.

| Method | Path | Who | What |
| --- | --- | --- | --- |
| POST | `/auth/register`, `/auth/login` | anyone | `{ username, password }` returns `{ token, user }` |
| GET | `/auth/me` | fan | The logged-in user |
| GET | `/matches` | anyone | Live, upcoming and recent matches |
| GET | `/matches/:id` | anyone | Match, innings scorecards, current over, last 30 balls |
| GET | `/matches/:id/commentary?before=&limit=` | anyone | Earlier balls, newest first |
| GET | `/matches/:id/chat` | anyone | Last 60 messages |
| GET | `/matches/:id/questions` | anyone | Prediction questions, with your picks when logged in |
| POST | `/questions/:id/predict` | fan | `{ option }`, can be changed until the question closes |
| GET | `/leaderboard?matchId=` | anyone | Top 50, overall or for one match |
| POST | `/matches/:id/ask` | fan | `{ question }` returns `{ answer, source }`; source is `gemini` or `scorecard` |
| GET | `/admin/teams` | admin | Teams |
| POST | `/admin/matches` | admin | `{ teamAId, teamBId, venue, overs }` |
| POST | `/admin/matches/:id/start` | admin | `{ winnerId, battingFirstId }` |
| POST | `/admin/matches/:id/balls` | admin | `{ bowlerId, runsBat, extraType, extraRuns, wicketType, nonStrikerOut, fielderId, commentary }` |
| DELETE | `/admin/matches/:id/balls/last` | admin | Undo, unless the ball ended an over |
| DELETE | `/admin/chat/:id` | admin | Remove a message |

`GET /health` sits outside `/api`.

## Socket.IO

Connect with `auth: { token }`, or without a token to watch only.

| Direction | Event | Payload |
| --- | --- | --- |
| send | `match:join` | match id; the reply is a `match:update` |
| send | `match:leave` | none |
| send | `chat:send` | `{ matchId, body }`, acknowledged with `{ ok, error? }` |
| receive | `match:update` | `{ snapshot, ball }`, same snapshot as `GET /matches/:id` |
| receive | `questions:changed` | `{ settled }`, a cue to fetch the questions again |
| receive | `chat:new`, `chat:deleted` | message, or `{ id }` |
| receive | `presence` | `{ watching }` |
| receive | `matches:score`, `matches:changed` | one match summary, or a cue to fetch the list again |
