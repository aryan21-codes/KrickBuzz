export type Role = 'fan' | 'admin';

export type PredictionBucket = '0-5' | '6-10' | '11+';

export type ExtraType = 'wide' | 'noball' | 'bye' | 'legbye' | null;

export interface User {
  id: string;
  email: string;
  name: string;
  role: Role;
  createdAt: string;
}

export interface Match {
  id: string;
  title: string;
  teamA: string;
  teamB: string;
  status: 'live' | 'completed';
  currentInnings: number;
  maxOvers: number;
  targetRuns: number | null;
  createdAt: string;
}

export interface Ball {
  id: string;
  matchId: string;
  seq: number;
  innings: number;
  over: number; // 1-indexed (Over 1, Over 2, ...)
  ballInOver: number; // legal ball count within the over (1..6), 0 if first ball was extra
  isLegal: boolean;
  runs: number; // total runs added on this delivery (bat + extras)
  batRuns: number;
  extras: number;
  extraType: ExtraType;
  isWicket: boolean;
  wicketType: string | null;
  batter: string;
  nonStriker: string;
  bowler: string;
  battingTeam: string;
  commentary: string | null;
  createdAt: string;
}

export interface BatterStats {
  name: string;
  runs: number;
  balls: number;
  fours: number;
  sixes: number;
  strikeRate: number;
  isOut: boolean;
}

export interface BowlerStats {
  name: string;
  legalBalls: number;
  overs: string;
  runsConceded: number;
  wickets: number;
  economy: number;
}

export interface Scoreboard {
  innings: number;
  battingTeam: string;
  bowlingTeam: string;
  runs: number;
  wickets: number;
  legalBalls: number;
  overs: string;
  runRate: number;
  targetRuns: number | null;
  extras: {
    total: number;
    wides: number;
    noballs: number;
    byes: number;
    legbyes: number;
  };
  currentOver: number;
  currentOverLegalBalls: number;
  currentOverRuns: number;
  recentBalls: Array<{
    seq: number;
    label: string;
    isWicket: boolean;
    isBoundary: boolean;
    isExtra: boolean;
  }>;
  batters: BatterStats[];
  bowlers: BowlerStats[];
  activeBatters: BatterStats[];
  currentBowler: BowlerStats | null;
  topScorer: BatterStats | null;
  topWicketTaker: BowlerStats | null;
  overTotals: Record<string, { innings: number; over: number; runs: number; legalBalls: number; completed: boolean }>;
  latestSeq: number;
}

export interface Prediction {
  id: string;
  matchId: string;
  userId: string;
  innings: number;
  over: number;
  bucket: PredictionBucket;
  points: number | null;
  status: 'pending' | 'scored';
  createdAt: string;
}

export interface LeaderboardEntry {
  rank: number;
  userId: string;
  userName: string;
  points: number;
  predictionsCount: number;
  exactHits: number;
}

export interface ChatMessage {
  id: string;
  matchId: string;
  userId: string;
  userName: string;
  text: string;
  createdAt: string;
}

export interface InningsSummary {
  matchId: string;
  innings: number;
  battingTeam: string;
  highlights: string[];
  createdAt: string;
}

export interface BallWsMessage {
  type: 'ball';
  seq: number;
  ball: Ball;
  scoreboard: Scoreboard;
}

export interface CommentaryWsMessage {
  type: 'commentary';
  seq: number;
  matchId: string;
  commentary: string;
}

export interface ChatWsMessage {
  type: 'chat';
  message: ChatMessage;
}

export interface LeaderboardWsMessage {
  type: 'leaderboard';
  matchId: string;
  entries: LeaderboardEntry[];
}

export interface SummaryWsMessage {
  type: 'innings_summary';
  summary: InningsSummary;
}

export interface ResetWsMessage {
  type: 'reset';
  matchId: string;
  latestSeq: number;
  reason: string;
}

export type WsEvent =
  | BallWsMessage
  | CommentaryWsMessage
  | ChatWsMessage
  | LeaderboardWsMessage
  | SummaryWsMessage
  | ResetWsMessage;
