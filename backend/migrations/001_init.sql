CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  username text NOT NULL,
  password_hash text NOT NULL,
  role text NOT NULL DEFAULT 'fan' CHECK (role IN ('fan', 'admin')),
  points integer NOT NULL DEFAULT 0,
  -- Kept here so the leaderboard survives old matches being pruned.
  picks_settled integer NOT NULL DEFAULT 0,
  picks_correct integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX users_username_key ON users (lower(username));
CREATE INDEX users_points_idx ON users (points DESC);

CREATE TABLE teams (
  id serial PRIMARY KEY,
  name text NOT NULL UNIQUE,
  short_name text NOT NULL UNIQUE,
  color text NOT NULL
);

CREATE TABLE players (
  id serial PRIMARY KEY,
  team_id integer NOT NULL REFERENCES teams (id) ON DELETE CASCADE,
  name text NOT NULL,
  role text NOT NULL CHECK (role IN ('batter', 'keeper', 'allrounder', 'bowler')),
  batting_order integer NOT NULL,
  UNIQUE (team_id, batting_order)
);

CREATE TABLE matches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title text NOT NULL,
  venue text NOT NULL,
  team_a_id integer NOT NULL REFERENCES teams (id),
  team_b_id integer NOT NULL REFERENCES teams (id),
  overs integer NOT NULL CHECK (overs BETWEEN 1 AND 20),
  source text NOT NULL CHECK (source IN ('simulated', 'manual')),
  status text NOT NULL DEFAULT 'upcoming' CHECK (status IN ('upcoming', 'live', 'completed')),
  toss_winner_id integer REFERENCES teams (id),
  batting_first_id integer REFERENCES teams (id),
  winner_id integer REFERENCES teams (id),
  result text,
  -- One-line scores for match lists, refreshed with every ball.
  summary jsonb NOT NULL DEFAULT '[]',
  starts_at timestamptz NOT NULL,
  completed_at timestamptz,
  -- When the simulator should bowl next. Doubles as the cross-instance lease.
  next_ball_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (team_a_id <> team_b_id)
);
CREATE INDEX matches_status_idx ON matches (status, starts_at);

-- The ball log is the source of truth: every scorecard is derived from it.
CREATE TABLE deliveries (
  id bigserial PRIMARY KEY,
  match_id uuid NOT NULL REFERENCES matches (id) ON DELETE CASCADE,
  innings smallint NOT NULL CHECK (innings IN (1, 2)),
  seq integer NOT NULL,
  over_no integer NOT NULL,
  ball_no integer NOT NULL,
  striker_id integer NOT NULL REFERENCES players (id),
  non_striker_id integer NOT NULL REFERENCES players (id),
  bowler_id integer NOT NULL REFERENCES players (id),
  runs_bat integer NOT NULL DEFAULT 0 CHECK (runs_bat BETWEEN 0 AND 6),
  extra_type text CHECK (extra_type IN ('wide', 'noball', 'bye', 'legbye')),
  extra_runs integer NOT NULL DEFAULT 0 CHECK (extra_runs BETWEEN 0 AND 7),
  wicket_type text CHECK (wicket_type IN ('bowled', 'caught', 'lbw', 'runout', 'stumped')),
  dismissed_id integer REFERENCES players (id),
  fielder_id integer REFERENCES players (id),
  commentary text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (match_id, innings, seq)
);

CREATE TABLE questions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  match_id uuid NOT NULL REFERENCES matches (id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('winner', 'innings_total', 'over_runs')),
  innings smallint NOT NULL DEFAULT 1,
  over_no integer NOT NULL DEFAULT 0,
  prompt text NOT NULL,
  -- [{ "key": "...", "label": "...", "min"?: n, "max"?: n }]
  options jsonb NOT NULL,
  points integer NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'locked', 'settled', 'void')),
  correct_option text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (match_id, kind, innings, over_no)
);

CREATE TABLE predictions (
  question_id uuid NOT NULL REFERENCES questions (id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  option_key text NOT NULL,
  awarded integer,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (question_id, user_id)
);
CREATE INDEX predictions_user_idx ON predictions (user_id);

CREATE TABLE chat_messages (
  id bigserial PRIMARY KEY,
  match_id uuid NOT NULL REFERENCES matches (id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 280),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX chat_match_idx ON chat_messages (match_id, id DESC);

-- Supabase publishes the public schema through its own REST API. With row level
-- security on and no policies, that API returns nothing; this server connects
-- as the table owner, which is not restricted by it.
ALTER TABLE users ENABLE ROW LEVEL SECURITY;
ALTER TABLE teams ENABLE ROW LEVEL SECURITY;
ALTER TABLE players ENABLE ROW LEVEL SECURITY;
ALTER TABLE matches ENABLE ROW LEVEL SECURITY;
ALTER TABLE deliveries ENABLE ROW LEVEL SECURITY;
ALTER TABLE questions ENABLE ROW LEVEL SECURITY;
ALTER TABLE predictions ENABLE ROW LEVEL SECURITY;
ALTER TABLE chat_messages ENABLE ROW LEVEL SECURITY;
