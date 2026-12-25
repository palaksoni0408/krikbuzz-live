export interface Team {
  id: number;
  name: string;
  shortName: string;
  color: string;
}

export interface Match {
  id: string;
  name: string;
  venue: string;
  overs: number;
  /** The demo match, which starts a new game whenever one ends. */
  continuous: boolean;
  /** Which game of a continuous match is on. */
  game: number;
  status: 'upcoming' | 'live' | 'completed';
  team1: Team;
  team2: Team;
  tossWinnerId: number | null;
  battingFirstId: number | null;
  currentInnings: number;
  lastSeq: number;
}

export interface MatchSummary extends Match {
  result: string | null;
  winnerId: number | null;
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

export interface Summary {
  text: string;
  highlights: string[];
  /** Null when it was written from the numbers alone, without AI. */
  model: string | null;
}

export interface Innings {
  number: number;
  team: Team;
  bowlingTeam: Team;
  status: 'live' | 'completed';
  runs: number;
  wickets: number;
  overs: string;
  runRate: number;
  target: number | null;
  result: string | null;
  summary: Summary | null;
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
  partnership: { runs: number; balls: number };
  freeHit: boolean;
  over: number;
  overRuns: number;
  thisOver: { symbol: string; legal: boolean }[];
  ballsLeft: number;
  runsNeeded: number | null;
  requiredRate: number | null;
}

/** Overs count from 0 here, as in "16.3". On screen that is over 17. */
export interface OpenOver {
  innings: number;
  over: number;
  team: string;
  buckets: string[];
  ballsToLock: number;
}

export interface MatchState {
  match: Match;
  innings: Innings[];
  current: Current | null;
  prediction: OpenOver | null;
  nextBowlers: { id: number; name: string }[];
  simulation: { running: boolean; intervalMs: number } | null;
  previousResult: string | null;
}

export interface Ball {
  seq: number;
  innings: number;
  over: number;
  ball: number;
  runs: number;
  runsOffBat: number;
  wicket: boolean;
  symbol: string;
  commentary: string;
  aiCommentary: boolean;
}

export interface Prediction {
  id: string;
  innings: number;
  over: number;
  bucket: string;
  status: 'open' | 'scored' | 'void';
  points: number | null;
  actualRuns: number | null;
}

export interface ChatMessage {
  id: number;
  userId: string;
  name: string;
  isAdmin: boolean;
  text: string;
  timestamp: string;
}

export interface Entry {
  userId: string;
  rank: number;
  name: string;
  totalPoints: number;
  correctPredictions: number;
  predictions: number;
}

export interface PastInnings {
  number: number;
  game: number;
  battingTeam: string;
  bowlingTeam: string;
  runs: number;
  wickets: number;
  overs: string;
  result: string | null;
}

export interface User {
  id: string;
  name: string;
  role: 'fan' | 'admin';
}

export type LiveEvent =
  | ({ type: 'ball' } & Ball)
  | { type: 'ready'; seq: number }
  | { type: 'state'; state: MatchState }
  | { type: 'undo'; seq: number }
  | { type: 'commentary'; items: { seq: number; text: string }[] }
  | ({ type: 'summary'; innings: number } & Summary)
  | { type: 'over_result'; innings: number; over: number }
  | { type: 'chat'; message: ChatMessage }
  | { type: 'chat_deleted'; id: number }
  | { type: 'presence'; watching: number }
  | { type: 'pong' };
