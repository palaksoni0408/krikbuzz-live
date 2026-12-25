-- Moves to one continuous ball sequence per match, innings rows, over-by-over
-- predictions, moderated chat and stored AI output.

-- The first version's match data has no per-match sequence, so it can't be
-- replayed. It is kept in its own schema, out of the way.
CREATE SCHEMA IF NOT EXISTS archive;
DO $$
DECLARE
  t text;
BEGIN
  IF EXISTS (SELECT 1 FROM matches) THEN
    CREATE TABLE archive.user_points AS
      SELECT id AS user_id, points, picks_settled, picks_correct FROM users;
    ALTER TABLE archive.user_points ENABLE ROW LEVEL SECURITY;
    FOREACH t IN ARRAY ARRAY['matches', 'deliveries', 'questions', 'predictions', 'chat_messages'] LOOP
      EXECUTE format('ALTER TABLE public.%I SET SCHEMA archive', t);
    END LOOP;
  ELSE
    DROP TABLE matches, deliveries, questions, predictions, chat_messages CASCADE;
  END IF;
END $$;

-- Accounts made before email was collected keep logging in by username.
DROP INDEX users_username_key;
ALTER TABLE users RENAME COLUMN username TO name;
ALTER TABLE users ADD COLUMN email text;
ALTER TABLE users DROP COLUMN points, DROP COLUMN picks_settled, DROP COLUMN picks_correct;
CREATE UNIQUE INDEX users_email_key ON users (lower(email));
CREATE UNIQUE INDEX users_legacy_name_key ON users (lower(name)) WHERE email IS NULL;

CREATE TABLE refresh_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX refresh_tokens_user_idx ON refresh_tokens (user_id);

CREATE TABLE matches (
  id text PRIMARY KEY DEFAULT gen_random_uuid()::text,
  name text NOT NULL,
  venue text NOT NULL,
  team1_id integer NOT NULL REFERENCES teams (id),
  team2_id integer NOT NULL REFERENCES teams (id),
  overs integer NOT NULL CHECK (overs BETWEEN 1 AND 20),
  -- A continuous match starts a new game whenever one ends. Innings 1 and 2
  -- are its first game, 3 and 4 its second, and so on.
  continuous boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'upcoming' CHECK (status IN ('upcoming', 'live', 'completed')),
  toss_winner_id integer REFERENCES teams (id),
  batting_first_id integer REFERENCES teams (id),
  current_innings integer NOT NULL DEFAULT 0,
  -- Sequence number of the newest ball. Only ever goes up.
  last_seq integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz,
  completed_at timestamptz,
  CHECK (team1_id <> team2_id)
);

CREATE TABLE innings (
  id bigserial PRIMARY KEY,
  match_id text NOT NULL REFERENCES matches (id) ON DELETE CASCADE,
  innings_number integer NOT NULL,
  batting_team_id integer NOT NULL REFERENCES teams (id),
  bowling_team_id integer NOT NULL REFERENCES teams (id),
  target integer,
  status text NOT NULL DEFAULT 'live' CHECK (status IN ('live', 'completed')),
  -- Kept in step with the balls inside the same transaction, for lists.
  runs integer NOT NULL DEFAULT 0,
  wickets integer NOT NULL DEFAULT 0,
  legal_balls integer NOT NULL DEFAULT 0,
  -- Set on a game's second innings when it ends.
  result text,
  winner_id integer REFERENCES teams (id),
  started_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  UNIQUE (match_id, innings_number)
);

-- The source of truth. Scorecards are always worked out from these rows.
CREATE TABLE balls (
  id bigserial PRIMARY KEY,
  match_id text NOT NULL REFERENCES matches (id) ON DELETE CASCADE,
  innings_id bigint NOT NULL REFERENCES innings (id) ON DELETE CASCADE,
  innings_number integer NOT NULL,
  seq integer NOT NULL,
  over_number integer NOT NULL,
  ball_number integer NOT NULL,
  is_legal boolean NOT NULL,
  batter_id integer NOT NULL REFERENCES players (id),
  non_striker_id integer NOT NULL REFERENCES players (id),
  bowler_id integer NOT NULL REFERENCES players (id),
  runs_bat integer NOT NULL CHECK (runs_bat BETWEEN 0 AND 6),
  extras integer NOT NULL CHECK (extras BETWEEN 0 AND 7),
  extra_type text CHECK (extra_type IN ('wide', 'noball', 'bye', 'legbye')),
  wicket_type text CHECK (wicket_type IN ('bowled', 'caught', 'lbw', 'runout', 'stumped')),
  dismissed_id integer REFERENCES players (id),
  fielder_id integer REFERENCES players (id),
  created_at timestamptz NOT NULL DEFAULT now(),
  -- Also the index that replay reads.
  UNIQUE (match_id, seq),
  CHECK (is_legal = (extra_type IS NULL OR extra_type IN ('bye', 'legbye')))
);
CREATE INDEX balls_innings_idx ON balls (innings_id, seq);

-- Every ball gets a written line at once; AI replaces it when it can. Doubles
-- as the job queue, so queued work survives a restart.
CREATE TABLE ball_commentary (
  ball_id bigint PRIMARY KEY REFERENCES balls (id) ON DELETE CASCADE,
  commentary text NOT NULL,
  model text,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'working', 'ai', 'fallback')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ball_commentary_queue_idx ON ball_commentary (ball_id) WHERE status IN ('pending', 'working');

CREATE TABLE innings_summaries (
  innings_id bigint PRIMARY KEY REFERENCES innings (id) ON DELETE CASCADE,
  summary text NOT NULL,
  highlights jsonb NOT NULL,
  model text,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'working', 'ai', 'fallback')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE predictions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  match_id text NOT NULL REFERENCES matches (id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  innings integer NOT NULL,
  over_number integer NOT NULL,
  bucket text NOT NULL CHECK (bucket IN ('0-5', '6-10', '11+')),
  -- void: the over was never finished, so nobody is scored on it.
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'scored', 'void')),
  points integer,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (match_id, user_id, innings, over_number)
);
CREATE INDEX predictions_over_idx ON predictions (match_id, innings, over_number);

CREATE TABLE over_results (
  match_id text NOT NULL REFERENCES matches (id) ON DELETE CASCADE,
  innings integer NOT NULL,
  over_number integer NOT NULL,
  total_runs integer NOT NULL,
  actual_bucket text NOT NULL,
  completed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (match_id, innings, over_number)
);

CREATE TABLE chat_messages (
  id bigserial PRIMARY KEY,
  match_id text NOT NULL REFERENCES matches (id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  text text NOT NULL CHECK (char_length(text) BETWEEN 1 AND 280),
  moderation_status text NOT NULL DEFAULT 'allowed' CHECK (moderation_status IN ('allowed', 'removed')),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX chat_messages_match_idx ON chat_messages (match_id, id DESC);

-- Blocked messages are never stored; only the decision is.
CREATE TABLE chat_moderation_logs (
  id bigserial PRIMARY KEY,
  message_id bigint REFERENCES chat_messages (id) ON DELETE SET NULL,
  match_id text NOT NULL REFERENCES matches (id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  status text NOT NULL CHECK (status IN ('allowed', 'blocked')),
  reason text,
  model text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE ai_questions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  match_id text NOT NULL REFERENCES matches (id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  question text NOT NULL,
  intent text NOT NULL,
  -- The database result the answer was written from.
  facts jsonb,
  answer text NOT NULL,
  model text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE simulation_state (
  match_id text PRIMARY KEY REFERENCES matches (id) ON DELETE CASCADE,
  is_running boolean NOT NULL,
  interval_ms integer NOT NULL,
  last_ball_at timestamptz,
  -- Also the lease that stops two servers bowling the same ball.
  next_ball_at timestamptz NOT NULL DEFAULT now()
);

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'refresh_tokens', 'matches', 'innings', 'balls', 'ball_commentary', 'innings_summaries',
    'predictions', 'over_results', 'chat_messages', 'chat_moderation_logs', 'ai_questions',
    'simulation_state'
  ] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
  END LOOP;
END $$;
