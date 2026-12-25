import { generateBallCommentary, generateInningsSummary } from './ai.js';
import { computeScoreboard, getOverStats, scorePrediction } from './cricket.js';
import type { DbInstance } from './db.js';
import type { PubSubBus } from './pubsub.js';
import type { Ball, ExtraType } from './types.js';

const IND_BATTERS = ['R. Sharma', 'V. Kohli', 'S. Yadav', 'H. Pandya', 'R. Pant', 'S. Gill', 'R. Jadeja', 'A. Patel', 'J. Bumrah', 'M. Siraj', 'A. Singh'];
const AUS_BATTERS = ['T. Head', 'M. Marsh', 'S. Smith', 'G. Maxwell', 'M. Stoinis', 'T. David', 'M. Wade', 'P. Cummins', 'M. Starc', 'A. Zampa', 'J. Hazlewood'];
const IND_BOWLERS = ['J. Bumrah', 'A. Singh', 'M. Siraj', 'H. Pandya', 'R. Jadeja', 'A. Patel'];
const AUS_BOWLERS = ['P. Cummins', 'M. Starc', 'J. Hazlewood', 'A. Zampa', 'G. Maxwell', 'M. Stoinis'];
const WICKET_TYPES = ['caught', 'bowled', 'lbw', 'caught behind'];

export class MatchSimulator {
  private timer: NodeJS.Timeout | null = null;
  private db: DbInstance;
  private bus: PubSubBus;
  private matchId: string;
  private intervalMs: number;

  constructor(db: DbInstance, bus: PubSubBus, matchId = 'demo', intervalMs = 2500) {
    this.db = db;
    this.bus = bus;
    this.matchId = matchId;
    this.intervalMs = Math.min(intervalMs, 3000);
  }

  start(): void {
    if (this.timer) return;
    // Emit immediately if DB is empty so fans see live action right away
    if (this.db.getMaxSeq(this.matchId) === 0) {
      this.step();
    }
    this.timer = setInterval(() => {
      try {
        this.step();
      } catch (err) {
        console.error('[simulator] error stepping match:', err);
      }
    }, this.intervalMs);
    console.log(`[simulator] Driving match "${this.matchId}" every ${this.intervalMs}ms`);
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  step(forcedOutcome?: { runs?: number; isWicket?: boolean; extraType?: ExtraType }): Ball | null {
    const match = this.db.getMatch(this.matchId);
    if (!match) return null;

    const existingBalls = this.db.getBalls(this.matchId, 0);
    const innings = match.currentInnings;
    const inningsBalls = existingBalls.filter((b) => b.innings === innings);

    const battingTeam = innings === 1 ? match.teamA : match.teamB;
    const batterPool = battingTeam === match.teamA ? IND_BATTERS : AUS_BATTERS;
    const bowlerPool = battingTeam === match.teamA ? AUS_BOWLERS : IND_BOWLERS;

    const legalBallsSoFar = inningsBalls.filter((b) => b.isLegal).length;
    const wicketsSoFar = inningsBalls.filter((b) => b.isWicket).length;

    // Check if innings ended -> switch innings or loop cleanly
    const targetRuns = match.targetRuns;
    const currentRuns = inningsBalls.reduce((sum, b) => sum + b.runs, 0);
    const chaseComplete = innings === 2 && targetRuns !== null && currentRuns >= targetRuns;

    if (legalBallsSoFar >= match.maxOvers * 6 || wicketsSoFar >= 10 || chaseComplete) {
      if (innings === 1) {
        const target = currentRuns + 1;
        this.db.updateMatch(this.matchId, { currentInnings: 2, targetRuns: target });
        // G2: Async innings summary
        void generateInningsSummary(match, existingBalls, 1).then((highlights) => {
          const summary = this.db.saveInningsSummary(this.matchId, 1, battingTeam, highlights);
          this.bus.publish(this.matchId, { type: 'innings_summary', summary });
        });
        return this.step(forcedOutcome);
      } else {
        // Loop forever for demo match
        this.db.resetMatchBalls(this.matchId);
        this.bus.publish(this.matchId, {
          type: 'reset',
          matchId: this.matchId,
          latestSeq: 0,
          reason: 'Match finished — starting a fresh live demo match!',
        });
        return this.step(forcedOutcome);
      }
    }

    const over = Math.floor(legalBallsSoFar / 6) + 1;
    const nextLegalInOver = (legalBallsSoFar % 6) + 1;

    // Determine batters & bowler cleanly
    const outBatters = new Set(inningsBalls.filter((b) => b.isWicket).map((b) => b.batter));
    const lastBall = inningsBalls[inningsBalls.length - 1] ?? null;

    let striker = batterPool[0];
    let nonStriker = batterPool[1];

    if (lastBall) {
      striker = lastBall.batter;
      nonStriker = lastBall.nonStriker;

      if (lastBall.isWicket) {
        const nextBatter = batterPool.find((b) => !outBatters.has(b) && b !== nonStriker) || batterPool[batterPool.length - 1];
        striker = nextBatter;
      } else if (lastBall.batRuns % 2 === 1) {
        [striker, nonStriker] = [nonStriker, striker];
      }

      if (lastBall.isLegal && lastBall.ballInOver === 6) {
        [striker, nonStriker] = [nonStriker, striker];
      }
    }

    const bowler = bowlerPool[(over - 1) % bowlerPool.length];

    // Pick realistic delivery outcome
    let isLegal = true;
    let batRuns = 0;
    let extras = 0;
    let extraType: ExtraType = null;
    let isWicket = false;
    let wicketType: string | null = null;

    if (forcedOutcome) {
      if (forcedOutcome.extraType === 'wide' || forcedOutcome.extraType === 'noball') {
        isLegal = false;
        extraType = forcedOutcome.extraType;
        extras = 1;
        batRuns = forcedOutcome.runs ?? 0;
      } else if (forcedOutcome.isWicket) {
        isWicket = true;
        wicketType = WICKET_TYPES[Math.floor(Math.random() * WICKET_TYPES.length)];
      } else {
        batRuns = forcedOutcome.runs ?? 0;
      }
    } else {
      const r = Math.random();
      if (r < 0.04) {
        isLegal = false;
        extraType = 'wide';
        extras = 1;
      } else if (r < 0.06) {
        isLegal = false;
        extraType = 'noball';
        extras = 1;
        batRuns = Math.random() < 0.4 ? 1 : 0;
      } else if (r < 0.105) {
        isWicket = true;
        wicketType = WICKET_TYPES[Math.floor(Math.random() * WICKET_TYPES.length)];
      } else if (r < 0.34) {
        batRuns = 0;
      } else if (r < 0.67) {
        batRuns = 1;
      } else if (r < 0.77) {
        batRuns = 2;
      } else if (r < 0.90) {
        batRuns = 4;
      } else {
        batRuns = 6;
      }
    }

    const totalRuns = batRuns + extras;
    const ballInOver = isLegal ? nextLegalInOver : legalBallsSoFar % 6;

    const insertedBall = this.db.insertBall({
      matchId: this.matchId,
      innings,
      over,
      ballInOver,
      isLegal,
      runs: totalRuns,
      batRuns,
      extras,
      extraType,
      isWicket,
      wicketType,
      batter: striker,
      nonStriker,
      bowler,
      battingTeam,
      commentary: null,
    });

    const updatedBalls = [...existingBalls, insertedBall];
    const scoreboard = computeScoreboard(updatedBalls, match, innings);

    // 1. Broadcast ball IMMEDIATELY (never blocked by AI commentary!)
    this.bus.publish(this.matchId, {
      type: 'ball',
      seq: insertedBall.seq,
      ball: insertedBall,
      scoreboard,
    });

    // 2. Score predictions if this delivery completed the over
    const overStats = getOverStats(updatedBalls, innings, over);
    if (isLegal && overStats.completed) {
      const pending = this.db.getPendingPredictionsForOver(this.matchId, innings, over);
      if (pending.length > 0) {
        for (const p of pending) {
          const pts = scorePrediction(p.bucket, overStats.runs);
          this.db.scorePredictionRow(p.id, pts);
        }
        const entries = this.db.getLeaderboard(this.matchId);
        this.bus.publish(this.matchId, {
          type: 'leaderboard',
          matchId: this.matchId,
          entries,
        });
      }
    }

    // 3. Generate AI commentary asynchronously in the background (M6a)
    void generateBallCommentary(insertedBall, scoreboard).then((commentary) => {
      this.db.updateBallCommentary(this.matchId, insertedBall.seq, commentary);
      this.bus.publish(this.matchId, {
        type: 'commentary',
        seq: insertedBall.seq,
        matchId: this.matchId,
        commentary,
      });
    });

    return insertedBall;
  }
}
