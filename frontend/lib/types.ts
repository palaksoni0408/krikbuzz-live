export interface Team {
  id: number;
  name: string;
  shortName: string;
  color: string;
}

export interface Match {
  id: string;
  title: string;
  venue: string;
  overs: number;
  source: 'simulated' | 'manual';
  status: 'upcoming' | 'live' | 'completed';
  teamA: Team;
  teamB: Team;
  tossWinnerId: number | null;
  battingFirstId: number | null;
  winnerId: number | null;
  result: string | null;
  startsAt: string;
  completedAt: string | null;
  scores: { teamId: number; runs: number; wickets: number; overs: string }[];
}

export interface BatterLine {
  playerId: number;
  name: string;
  runs: number;
  balls: number;
  fours: number;
  sixes: number;
  strikeRate: number;
  status: 'batting' | 'out' | 'yet to bat' | 'not out';
  dismissal: string | null;
}

export interface BowlerLine {
  playerId: number;
  name: string;
  overs: string;
  maidens: number;
  runs: number;
  wickets: number;
  economy: number;
}

export interface Innings {
  number: 1 | 2;
  team: Team;
  bowlingTeam: Team;
  runs: number;
  wickets: number;
  overs: string;
  complete: boolean;
  target: number | null;
  runRate: number;
  batting: BatterLine[];
  bowling: BowlerLine[];
  fallOfWickets: { wicket: number; runs: number; over: string; name: string }[];
  extras: { wide: number; noball: number; bye: number; legbye: number; total: number };
}

export interface Current {
  innings: number;
  striker: BatterLine | null;
  nonStriker: BatterLine | null;
  bowler: BowlerLine | null;
  freeHit: boolean;
  overNumber: number;
  overRuns: number;
  thisOver: { symbol: string; legal: boolean }[];
  ballsLeft: number;
  runsNeeded: number | null;
  requiredRate: number | null;
  nextBowlers: { id: number; name: string }[];
}

export interface Comment {
  id: number;
  innings: number;
  over: string;
  symbol: string;
  isWicket: boolean;
  isBoundary: boolean;
  runs: number;
  text: string;
  at: string;
}

export interface Snapshot {
  match: Match;
  innings: Innings[];
  current: Current | null;
  commentary: Comment[];
}

export interface Question {
  id: string;
  kind: 'winner' | 'innings_total' | 'over_runs';
  prompt: string;
  options: { key: string; label: string }[];
  points: number;
  status: 'open' | 'locked' | 'settled' | 'void';
  correctOption: string | null;
  votes: Record<string, number>;
  myPick: string | null;
  awarded: number | null;
}

export interface ChatMessage {
  id: number;
  matchId: string;
  username: string;
  isAdmin: boolean;
  body: string;
  at: string;
}

export interface Entry {
  username: string;
  points: number;
  correct: number;
  settled: number;
  rank: number;
  isMe: boolean;
}

export interface User {
  id: string;
  username: string;
  role: 'fan' | 'admin';
  points: number;
}
