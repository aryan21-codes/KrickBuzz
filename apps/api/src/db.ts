import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import type {
  Ball,
  ChatMessage,
  ExtraType,
  InningsSummary,
  LeaderboardEntry,
  Match,
  Prediction,
  PredictionBucket,
  Role,
  User,
} from './types.js';

export interface DbInstance {
  raw: DatabaseSync;
  close(): void;
  // Users
  createUser(email: string, passwordHash: string, name: string, role?: Role): User;
  findUserByEmail(email: string): (User & { passwordHash: string }) | null;
  findUserById(id: string): User | null;
  // Matches
  listMatches(): Match[];
  getMatch(id: string): Match | null;
  updateMatch(id: string, fields: Partial<Pick<Match, 'status' | 'currentInnings' | 'targetRuns'>>): Match | null;
  // Balls
  getBalls(matchId: string, sinceSeq?: number): Ball[];
  getMaxSeq(matchId: string): number;
  insertBall(input: Omit<Ball, 'id' | 'seq' | 'createdAt'>): Ball;
  updateBallCommentary(matchId: string, seq: number, commentary: string): void;
  resetMatchBalls(matchId: string): void;
  // Predictions
  createPrediction(matchId: string, userId: string, innings: number, over: number, bucket: PredictionBucket): Prediction;
  getUserPredictions(matchId: string, userId: string): Prediction[];
  getPendingPredictionsForOver(matchId: string, innings: number, over: number): Prediction[];
  scorePredictionRow(predictionId: string, points: number): void;
  getLeaderboard(matchId: string): LeaderboardEntry[];
  // Chat
  insertChatMessage(matchId: string, userId: string, userName: string, text: string): ChatMessage;
  getRecentChat(matchId: string, limit?: number): ChatMessage[];
  // Summaries
  saveInningsSummary(matchId: string, innings: number, battingTeam: string, highlights: string[]): InningsSummary;
  getInningsSummaries(matchId: string): InningsSummary[];
}

export function createDb(dbPath?: string): DbInstance {
  const resolvedPath = dbPath ?? process.env.SQLITE_PATH ?? path.resolve(process.cwd(), 'data', 'krikbuzz.db');
  if (resolvedPath !== ':memory:') {
    fs.mkdirSync(path.dirname(resolvedPath), { recursive: true });
  }

  const db = new DatabaseSync(resolvedPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');

  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      name TEXT NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('fan', 'admin')) DEFAULT 'fan',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS matches (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      team_a TEXT NOT NULL,
      team_b TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('live', 'completed')) DEFAULT 'live',
      current_innings INTEGER NOT NULL DEFAULT 1,
      max_overs INTEGER NOT NULL DEFAULT 20,
      target_runs INTEGER,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS balls (
      id TEXT PRIMARY KEY,
      match_id TEXT NOT NULL,
      seq INTEGER NOT NULL,
      innings INTEGER NOT NULL,
      over_num INTEGER NOT NULL,
      ball_in_over INTEGER NOT NULL,
      is_legal INTEGER NOT NULL,
      runs INTEGER NOT NULL,
      bat_runs INTEGER NOT NULL,
      extras INTEGER NOT NULL,
      extra_type TEXT,
      is_wicket INTEGER NOT NULL,
      wicket_type TEXT,
      batter TEXT NOT NULL,
      non_striker TEXT NOT NULL,
      bowler TEXT NOT NULL,
      batting_team TEXT NOT NULL,
      commentary TEXT,
      created_at TEXT NOT NULL,
      UNIQUE(match_id, seq)
    );
    CREATE INDEX IF NOT EXISTS idx_balls_match_seq ON balls(match_id, seq);

    CREATE TABLE IF NOT EXISTS predictions (
      id TEXT PRIMARY KEY,
      match_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      innings INTEGER NOT NULL,
      over_num INTEGER NOT NULL,
      bucket TEXT NOT NULL CHECK(bucket IN ('0-5', '6-10', '11+')),
      points INTEGER,
      status TEXT NOT NULL CHECK(status IN ('pending', 'scored')) DEFAULT 'pending',
      created_at TEXT NOT NULL,
      UNIQUE(match_id, user_id, innings, over_num)
    );
    CREATE INDEX IF NOT EXISTS idx_predictions_match ON predictions(match_id, innings, over_num);

    CREATE TABLE IF NOT EXISTS chat_messages (
      id TEXT PRIMARY KEY,
      match_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      user_name TEXT NOT NULL,
      text TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_chat_match ON chat_messages(match_id, created_at);

    CREATE TABLE IF NOT EXISTS innings_summaries (
      match_id TEXT NOT NULL,
      innings INTEGER NOT NULL,
      batting_team TEXT NOT NULL,
      highlights_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY(match_id, innings)
    );
  `);

  const mapUser = (row: Record<string, unknown>): User => ({
    id: String(row.id),
    email: String(row.email),
    name: String(row.name),
    role: row.role as Role,
    createdAt: String(row.created_at),
  });

  const mapMatch = (row: Record<string, unknown>): Match => ({
    id: String(row.id),
    title: String(row.title),
    teamA: String(row.team_a),
    teamB: String(row.team_b),
    status: row.status as Match['status'],
    currentInnings: Number(row.current_innings),
    maxOvers: Number(row.max_overs),
    targetRuns: row.target_runs === null || row.target_runs === undefined ? null : Number(row.target_runs),
    createdAt: String(row.created_at),
  });

  const mapBall = (row: Record<string, unknown>): Ball => ({
    id: String(row.id),
    matchId: String(row.match_id),
    seq: Number(row.seq),
    innings: Number(row.innings),
    over: Number(row.over_num),
    ballInOver: Number(row.ball_in_over),
    isLegal: Boolean(row.is_legal),
    runs: Number(row.runs),
    batRuns: Number(row.bat_runs),
    extras: Number(row.extras),
    extraType: (row.extra_type as ExtraType) ?? null,
    isWicket: Boolean(row.is_wicket),
    wicketType: row.wicket_type ? String(row.wicket_type) : null,
    batter: String(row.batter),
    nonStriker: String(row.non_striker),
    bowler: String(row.bowler),
    battingTeam: String(row.batting_team),
    commentary: row.commentary ? String(row.commentary) : null,
    createdAt: String(row.created_at),
  });

  const mapPrediction = (row: Record<string, unknown>): Prediction => ({
    id: String(row.id),
    matchId: String(row.match_id),
    userId: String(row.user_id),
    innings: Number(row.innings),
    over: Number(row.over_num),
    bucket: row.bucket as PredictionBucket,
    points: row.points === null || row.points === undefined ? null : Number(row.points),
    status: row.status as Prediction['status'],
    createdAt: String(row.created_at),
  });

  // Seed default demo match and accounts idempotently
  const now = new Date().toISOString();
  db.prepare(
    `INSERT OR IGNORE INTO matches (id, title, team_a, team_b, status, current_innings, max_overs, target_runs, created_at)
     VALUES (?, ?, ?, ?, 'live', 1, 20, NULL, ?)`
  ).run('demo', 'IND vs AUS • Demo T20 Live', 'IND', 'AUS', now);

  const existingAdmin = db.prepare(`SELECT id FROM users WHERE email = ?`).get('admin@krikbuzz.live');
  if (!existingAdmin) {
    const adminHash = bcrypt.hashSync('admin123', 10);
    db.prepare(
      `INSERT INTO users (id, email, password_hash, name, role, created_at) VALUES (?, ?, ?, ?, 'admin', ?)`
    ).run('user-admin-1', 'admin@krikbuzz.live', adminHash, 'Match Admin', now);
  }

  const existingFan = db.prepare(`SELECT id FROM users WHERE email = ?`).get('rohit@krikbuzz.live');
  if (!existingFan) {
    const fanHash = bcrypt.hashSync('fan12345', 10);
    db.prepare(
      `INSERT INTO users (id, email, password_hash, name, role, created_at) VALUES (?, ?, ?, ?, 'fan', ?)`
    ).run('user-fan-1', 'rohit@krikbuzz.live', fanHash, 'Aarav Sharma', now);
  }

  return {
    raw: db,
    close() {
      db.close();
    },

    createUser(email, passwordHash, name, role = 'fan') {
      const id = crypto.randomUUID();
      const createdAt = new Date().toISOString();
      db.prepare(
        `INSERT INTO users (id, email, password_hash, name, role, created_at) VALUES (?, ?, ?, ?, ?, ?)`
      ).run(id, email.toLowerCase(), passwordHash, name, role, createdAt);
      return { id, email: email.toLowerCase(), name, role, createdAt };
    },

    findUserByEmail(email) {
      const row = db.prepare(`SELECT * FROM users WHERE email = ?`).get(email.toLowerCase()) as
        | Record<string, unknown>
        | undefined;
      if (!row) return null;
      return {
        ...mapUser(row),
        passwordHash: String(row.password_hash),
      };
    },

    findUserById(id) {
      const row = db.prepare(`SELECT * FROM users WHERE id = ?`).get(id) as Record<string, unknown> | undefined;
      return row ? mapUser(row) : null;
    },

    listMatches() {
      const rows = db.prepare(`SELECT * FROM matches ORDER BY created_at DESC`).all() as Array<
        Record<string, unknown>
      >;
      return rows.map(mapMatch);
    },

    getMatch(id) {
      const row = db.prepare(`SELECT * FROM matches WHERE id = ?`).get(id) as Record<string, unknown> | undefined;
      return row ? mapMatch(row) : null;
    },

    updateMatch(id, fields) {
      const current = this.getMatch(id);
      if (!current) return null;
      const status = fields.status ?? current.status;
      const currentInnings = fields.currentInnings ?? current.currentInnings;
      const targetRuns = fields.targetRuns === undefined ? current.targetRuns : fields.targetRuns;
      db.prepare(`UPDATE matches SET status = ?, current_innings = ?, target_runs = ? WHERE id = ?`).run(
        status,
        currentInnings,
        targetRuns,
        id
      );
      return this.getMatch(id);
    },

    getBalls(matchId, sinceSeq = 0) {
      const rows = db
        .prepare(`SELECT * FROM balls WHERE match_id = ? AND seq > ? ORDER BY seq ASC`)
        .all(matchId, sinceSeq) as Array<Record<string, unknown>>;
      return rows.map(mapBall);
    },

    getMaxSeq(matchId) {
      const row = db.prepare(`SELECT MAX(seq) as max_seq FROM balls WHERE match_id = ?`).get(matchId) as
        | { max_seq: number | null }
        | undefined;
      return row?.max_seq ? Number(row.max_seq) : 0;
    },

    insertBall(input) {
      const id = crypto.randomUUID();
      const createdAt = new Date().toISOString();
      const nextSeq = this.getMaxSeq(input.matchId) + 1;

      db.prepare(
        `INSERT INTO balls (
          id, match_id, seq, innings, over_num, ball_in_over, is_legal, runs, bat_runs, extras,
          extra_type, is_wicket, wicket_type, batter, non_striker, bowler, batting_team, commentary, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        id,
        input.matchId,
        nextSeq,
        input.innings,
        input.over,
        input.ballInOver,
        input.isLegal ? 1 : 0,
        input.runs,
        input.batRuns,
        input.extras,
        input.extraType,
        input.isWicket ? 1 : 0,
        input.wicketType,
        input.batter,
        input.nonStriker,
        input.bowler,
        input.battingTeam,
        input.commentary,
        createdAt
      );

      return { ...input, id, seq: nextSeq, createdAt };
    },

    updateBallCommentary(matchId, seq, commentary) {
      db.prepare(`UPDATE balls SET commentary = ? WHERE match_id = ? AND seq = ?`).run(commentary, matchId, seq);
    },

    resetMatchBalls(matchId) {
      db.prepare(`DELETE FROM balls WHERE match_id = ?`).run(matchId);
      db.prepare(`DELETE FROM predictions WHERE match_id = ?`).run(matchId);
      db.prepare(`DELETE FROM innings_summaries WHERE match_id = ?`).run(matchId);
      db.prepare(`UPDATE matches SET status = 'live', current_innings = 1, target_runs = NULL WHERE id = ?`).run(
        matchId
      );
    },

    createPrediction(matchId, userId, innings, over, bucket) {
      const id = crypto.randomUUID();
      const createdAt = new Date().toISOString();
      db.prepare(
        `INSERT INTO predictions (id, match_id, user_id, innings, over_num, bucket, points, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, NULL, 'pending', ?)`
      ).run(id, matchId, userId, innings, over, bucket, createdAt);
      return { id, matchId, userId, innings, over, bucket, points: null, status: 'pending', createdAt };
    },

    getUserPredictions(matchId, userId) {
      const rows = db
        .prepare(
          `SELECT * FROM predictions WHERE match_id = ? AND user_id = ? ORDER BY innings DESC, over_num DESC`
        )
        .all(matchId, userId) as Array<Record<string, unknown>>;
      return rows.map(mapPrediction);
    },

    getPendingPredictionsForOver(matchId, innings, over) {
      const rows = db
        .prepare(
          `SELECT * FROM predictions WHERE match_id = ? AND innings = ? AND over_num = ? AND status = 'pending'`
        )
        .all(matchId, innings, over) as Array<Record<string, unknown>>;
      return rows.map(mapPrediction);
    },

    scorePredictionRow(predictionId, points) {
      db.prepare(`UPDATE predictions SET points = ?, status = 'scored' WHERE id = ?`).run(points, predictionId);
    },

    getLeaderboard(matchId) {
      const rows = db
        .prepare(
          `SELECT
             p.user_id,
             u.name as user_name,
             COALESCE(SUM(COALESCE(p.points, 0)), 0) as total_points,
             COUNT(p.id) as predictions_count,
             SUM(CASE WHEN p.points = 10 THEN 1 ELSE 0 END) as exact_hits
           FROM predictions p
           JOIN users u ON u.id = p.user_id
           WHERE p.match_id = ?
           GROUP BY p.user_id, u.name
           ORDER BY total_points DESC, exact_hits DESC, u.name ASC`
        )
        .all(matchId) as Array<Record<string, unknown>>;

      return rows.map((r, idx) => ({
        rank: idx + 1,
        userId: String(r.user_id),
        userName: String(r.user_name),
        points: Number(r.total_points),
        predictionsCount: Number(r.predictions_count),
        exactHits: Number(r.exact_hits),
      }));
    },

    insertChatMessage(matchId, userId, userName, text) {
      const id = crypto.randomUUID();
      const createdAt = new Date().toISOString();
      db.prepare(
        `INSERT INTO chat_messages (id, match_id, user_id, user_name, text, created_at) VALUES (?, ?, ?, ?, ?, ?)`
      ).run(id, matchId, userId, userName, text, createdAt);
      return { id, matchId, userId, userName, text, createdAt };
    },

    getRecentChat(matchId, limit = 50) {
      const rows = db
        .prepare(
          `SELECT * FROM (
             SELECT * FROM chat_messages WHERE match_id = ? ORDER BY created_at DESC LIMIT ?
           ) ORDER BY created_at ASC`
        )
        .all(matchId, limit) as Array<Record<string, unknown>>;
      return rows.map((r) => ({
        id: String(r.id),
        matchId: String(r.match_id),
        userId: String(r.user_id),
        userName: String(r.user_name),
        text: String(r.text),
        createdAt: String(r.created_at),
      }));
    },

    saveInningsSummary(matchId, innings, battingTeam, highlights) {
      const createdAt = new Date().toISOString();
      db.prepare(
        `INSERT OR REPLACE INTO innings_summaries (match_id, innings, batting_team, highlights_json, created_at)
         VALUES (?, ?, ?, ?, ?)`
      ).run(matchId, innings, battingTeam, JSON.stringify(highlights), createdAt);
      return { matchId, innings, battingTeam, highlights, createdAt };
    },

    getInningsSummaries(matchId) {
      const rows = db
        .prepare(`SELECT * FROM innings_summaries WHERE match_id = ? ORDER BY innings ASC`)
        .all(matchId) as Array<Record<string, unknown>>;
      return rows.map((r) => ({
        matchId: String(r.match_id),
        innings: Number(r.innings),
        battingTeam: String(r.batting_team),
        highlights: JSON.parse(String(r.highlights_json)) as string[],
        createdAt: String(r.created_at),
      }));
    },
  };
}
