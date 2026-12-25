# Krikbuzz Live

A mobile-first cricket match centre: live scores, AI ball-by-ball commentary, fan predictions with a leaderboard, moderated match chat, and questions answered from the match data.

Live site: https://krikbuzz-live-alpha-smoky.vercel.app

**The matches are simulated.** The match with id `demo` never ends: a ball every 2.5 seconds, and a new game when one finishes. Teams and players are invented. Admins can also score a match by hand. No real score feed is connected.

| Part | Built with | Runs on |
| --- | --- | --- |
| `frontend/` | Next.js, Tailwind CSS | Vercel |
| `backend/` | Node.js, Express, native WebSockets (`ws`) | Render |
| Database | PostgreSQL, plain SQL migrations | Supabase |
| Pub/Sub and rate limits | Redis (optional) | Render Key Value |
| AI | Gemini (optional) | Google |

- [Architecture](docs/architecture.md): how no ball is lost, how AI is kept honest, how it would scale
- [API and WebSocket reference](docs/api.md)

## Run it locally

With Docker: `docker compose up --build`, then open http://localhost:3000. The admin login is `scorer` / `local-scorer`.

Without Docker you need Node.js 22 and PostgreSQL:

```sh
createdb krikbuzz
cd backend
cp .env.example .env        # set DATABASE_URL and JWT_SECRET
npm install && npm run dev  # port 4000; creates its tables on first start

cd ../frontend
cp .env.example .env.local
npm install && npm run dev  # http://localhost:3000
```

## Tests

`npm test` in `backend/` needs PostgreSQL and Redis on localhost, or `TEST_DATABASE_URL` and `TEST_REDIS_URL`. It creates and wipes its own databases, named `krikbuzz_test_*`. It covers:

- 50 WebSocket viewers each getting every ball within a second
- reconnecting over and over while balls land, with no gap and no repeat
- a server restart, a lost broadcast, an undone ball, and two servers sharing Redis
- prediction scoring, duplicates, late calls and unfinished overs
- 400, 401, 403, 404, 409, 422 and 429 responses
- scoring, chat and answers while AI is down, and refusals for unknown facts

`node test/smoke.mjs <backend address>` checks a deployed server from outside, including 50 viewers. The "Live check" workflow in GitHub Actions runs it against the live site.

## Deploy

1. **Supabase**: create a project. Under Connect, copy the **Session pooler** connection string. The direct one is IPv6 only, which Render may not reach.
2. **Render**: create a Blueprint from this repository. Paste the connection string as `DATABASE_URL`, and a Gemini key as `GEMINI_API_KEY` if you have one. Redis, `JWT_SECRET` and `ADMIN_PASSWORD` are made for you. The admin username is `scorer`.
3. **Vercel**: import the repository with `frontend` as the root directory, and set `NEXT_PUBLIC_API_URL` to the Render address.
4. Set `CORS_ORIGIN` in `render.yaml` to the Vercel address and push.

## Limits worth knowing

- A free Render server sleeps after 15 minutes without visitors and takes about a minute to wake. The match pauses with it.
- Free Gemini quota is small. Commentary is requested in batches every 20 seconds, and only while someone is watching. Until then, or if Gemini fails, each ball has a line made from its data.
- Every ball is kept, and a free Supabase database holds 500 MB. Watch its size if the server is kept awake for weeks.
- Logins are kept in the browser's local storage, because the site and the API are on different domains.
- There is no password reset, as the app sends no email.
- Push notifications are not built.
