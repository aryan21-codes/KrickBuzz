export type Role = 'fan' | 'admin';
export type PredictionBucket = '0-5' | '6-10' | '11+';

export interface User {
  id: string;
  email: string;
  name: string;
  role: Role;
}

export interface Ball {
  id: string;
  matchId: string;
  seq: number;
  innings: number;
  over: number;
  ballInOver: number;
  isLegal: boolean;
  runs: number;
  batRuns: number;
  extras: number;
  extraType: 'wide' | 'noball' | 'bye' | 'legbye' | null;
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
  activeBatters: BatterStats[];
  currentBowler: BowlerStats | null;
  topScorer: BatterStats | null;
  topWicketTaker: BowlerStats | null;
  latestSeq: number;
}

export interface MatchInfo {
  id: string;
  title: string;
  teamA: string;
  teamB: string;
  status: 'live' | 'completed';
  currentInnings: number;
  maxOvers: number;
  targetRuns: number | null;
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
