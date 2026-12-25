# Krikbuzz Live

A mobile-first cricket match centre: live scores, ball-by-ball commentary, fan predictions with a leaderboard, match chat, and match Q&A with Gemini.

Live site: https://krikbuzz-live-alpha-smoky.vercel.app

**The matches are simulated.** A simulator bowls a new demo match around the clock between invented teams, so there is always something live. Admins can also score a match ball by ball from the Scoring page. No real score feed is connected.

## How it fits together

- `frontend/`: Next.js and Tailwind CSS, on Vercel
- `backend/`: Node.js, Express and Socket.IO, on Render
- PostgreSQL on Supabase. Every ball is stored, and scorecards are always worked out from the balls.
- Redis on Upstash (optional), which passes live updates between backend instances and shares rate limits
- Gemini API (optional). Without a key, or when Gemini fails, common questions are answered from the scorecard and labelled that way.

Accounts use JWTs that last 7 days, with `fan` and `admin` roles. Routes and socket events are in [docs/api.md](docs/api.md).

## Run it locally

You need Node.js 22 and PostgreSQL.

```sh
createdb krikbuzz
cd backend
cp .env.example .env        # set DATABASE_URL and JWT_SECRET
npm install && npm run dev  # port 4000; creates its tables on first start

cd ../frontend
cp .env.example .env.local
npm install && npm run dev  # http://localhost:3000
```

Set `ADMIN_USERNAME` and `ADMIN_PASSWORD` in `backend/.env` to get an admin account.

Tests need a second database, which they wipe: `createdb krikbuzz_test`, then `npm test` in `backend/`. Set `TEST_DATABASE_URL` if it isn't on localhost.

## Deploy

1. **Supabase**: create a project. Under Connect, copy the **Session pooler** connection string. The direct one is IPv6 only, which Render may not reach.
2. **Render**: create a Blueprint from this repository. Paste the connection string as `DATABASE_URL`. `GEMINI_API_KEY` and `REDIS_URL` can stay blank. Render makes up `JWT_SECRET` and `ADMIN_PASSWORD`; the admin username is `scorer`.
3. **Vercel**: import the repository with `frontend` as the root directory, and set `NEXT_PUBLIC_API_URL` to the Render address.
4. Set `CORS_ORIGIN` in `render.yaml` to the Vercel address and push.

To verify the database server's certificate as well as encrypting the connection, paste Supabase's CA certificate into `DATABASE_CA_CERT`.

## Limits worth knowing

- A free Render server sleeps after 15 minutes without visitors and takes about a minute to wake. The match pauses with it.
- Logins are kept in the browser's local storage, because the site and the API are on different domains.
- There is no password reset, as no email address is collected.
