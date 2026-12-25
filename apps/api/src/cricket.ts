import type { Ball, BatterStats, BowlerStats, Match, PredictionBucket, Scoreboard } from './types.js';

export const PREDICTION_BUCKETS: PredictionBucket[] = ['0-5', '6-10', '11+'];

export function formatOvers(legalBalls: number): string {
  const completedOvers = Math.floor(legalBalls / 6);
  const rem = legalBalls % 6;
  return `${completedOvers}.${rem}`;
}

export function computeRunRate(runs: number, legalBalls: number): number {
  if (legalBalls <= 0) return 0;
  return Number(((runs * 6) / legalBalls).toFixed(2));
}

export function getBucketForRuns(runs: number): PredictionBucket {
  if (runs <= 5) return '0-5';
  if (runs <= 10) return '6-10';
  return '11+';
}

export function scorePrediction(predicted: PredictionBucket, actualRuns: number): number {
  const actualBucket = getBucketForRuns(actualRuns);
  if (predicted === actualBucket) return 10;
  const pIdx = PREDICTION_BUCKETS.indexOf(predicted);
  const aIdx = PREDICTION_BUCKETS.indexOf(actualBucket);
  if (Math.abs(pIdx - aIdx) === 1) return 3;
  return 0;
}

export function formatBallLabel(ball: Ball): string {
  if (ball.isWicket) return 'W';
  if (ball.extraType === 'wide') return ball.runs > 1 ? `${ball.runs}Wd` : 'Wd';
  if (ball.extraType === 'noball') return ball.runs > 1 ? `${ball.runs}Nb` : 'Nb';
  if (ball.extraType === 'bye') return `${ball.runs}B`;
  if (ball.extraType === 'legbye') return `${ball.runs}Lb`;
  return String(ball.batRuns);
}

export function isOverStarted(balls: Ball[], innings: number, over: number): boolean {
  return balls.some((b) => b.innings === innings && b.over === over);
}

export function getOverStats(balls: Ball[], innings: number, over: number) {
  const overBalls = balls.filter((b) => b.innings === innings && b.over === over);
  const runs = overBalls.reduce((sum, b) => sum + b.runs, 0);
  const legalBalls = overBalls.filter((b) => b.isLegal).length;
  return {
    runs,
    legalBalls,
    completed: legalBalls >= 6,
  };
}

export function computeScoreboard(balls: Ball[], match: Match, inningsOverride?: number): Scoreboard {
  const sorted = [...balls].sort((a, b) => a.seq - b.seq);
  const latestSeq = sorted.length > 0 ? sorted[sorted.length - 1].seq : 0;
  const targetInnings = inningsOverride ?? match.currentInnings;
  const inningsBalls = sorted.filter((b) => b.innings === targetInnings);

  const battingTeam =
    inningsBalls.length > 0
      ? inningsBalls[0].battingTeam
      : targetInnings === 1
      ? match.teamA
      : match.teamB;
  const bowlingTeam = battingTeam === match.teamA ? match.teamB : match.teamA;

  let runs = 0;
  let wickets = 0;
  let legalBalls = 0;
  const extras = { total: 0, wides: 0, noballs: 0, byes: 0, legbyes: 0 };

  const batterMap = new Map<string, BatterStats>();
  const bowlerMap = new Map<string, BowlerStats>();
  const overTotals: Scoreboard['overTotals'] = {};

  const getOrCreateBatter = (name: string): BatterStats => {
    let b = batterMap.get(name);
    if (!b) {
      b = { name, runs: 0, balls: 0, fours: 0, sixes: 0, strikeRate: 0, isOut: false };
      batterMap.set(name, b);
    }
    return b;
  };

  const getOrCreateBowler = (name: string): BowlerStats => {
    let b = bowlerMap.get(name);
    if (!b) {
      b = { name, legalBalls: 0, overs: '0.0', runsConceded: 0, wickets: 0, economy: 0 };
      bowlerMap.set(name, b);
    }
    return b;
  };

  for (const ball of inningsBalls) {
    runs += ball.runs;
    if (ball.isWicket) wickets += 1;
    if (ball.isLegal) legalBalls += 1;

    if (ball.extras > 0) {
      extras.total += ball.extras;
      if (ball.extraType === 'wide') extras.wides += ball.extras;
      if (ball.extraType === 'noball') extras.noballs += ball.extras;
      if (ball.extraType === 'bye') extras.byes += ball.extras;
      if (ball.extraType === 'legbye') extras.legbyes += ball.extras;
    }

    const batter = getOrCreateBatter(ball.batter);
    getOrCreateBatter(ball.nonStriker);
    batter.runs += ball.batRuns;
    if (ball.extraType !== 'wide') batter.balls += 1;
    if (ball.batRuns === 4) batter.fours += 1;
    if (ball.batRuns === 6) batter.sixes += 1;
    batter.strikeRate = batter.balls > 0 ? Number(((batter.runs / batter.balls) * 100).toFixed(1)) : 0;
    if (ball.isWicket) batter.isOut = true;

    const bowler = getOrCreateBowler(ball.bowler);
    if (ball.isLegal) bowler.legalBalls += 1;
    if (ball.extraType !== 'bye' && ball.extraType !== 'legbye') {
      bowler.runsConceded += ball.runs;
    }
    if (ball.isWicket && ball.wicketType !== 'run out') {
      bowler.wickets += 1;
    }
    bowler.overs = formatOvers(bowler.legalBalls);
    bowler.economy = computeRunRate(bowler.runsConceded, bowler.legalBalls);

    const key = `${ball.innings}:${ball.over}`;
    if (!overTotals[key]) {
      overTotals[key] = { innings: ball.innings, over: ball.over, runs: 0, legalBalls: 0, completed: false };
    }
    overTotals[key].runs += ball.runs;
    if (ball.isLegal) overTotals[key].legalBalls += 1;
    overTotals[key].completed = overTotals[key].legalBalls >= 6;
  }

  const batters = Array.from(batterMap.values());
  const bowlers = Array.from(bowlerMap.values());

  const lastBall = inningsBalls[inningsBalls.length - 1] ?? null;
  const activeBatters: BatterStats[] = [];
  if (lastBall) {
    const striker = batterMap.get(lastBall.batter);
    const nonStriker = batterMap.get(lastBall.nonStriker);
    if (striker && !striker.isOut) activeBatters.push(striker);
    if (nonStriker && !nonStriker.isOut && nonStriker.name !== striker?.name) activeBatters.push(nonStriker);
  }
  const currentBowler = lastBall ? bowlerMap.get(lastBall.bowler) ?? null : null;

  const topScorer = batters.length
    ? [...batters].sort((a, b) => b.runs - a.runs || a.balls - b.balls)[0]
    : null;

  const topWicketTaker = bowlers.length
    ? [...bowlers].sort((a, b) => b.wickets - a.wickets || a.runsConceded - b.runsConceded)[0]
    : null;

  const completedOvers = Math.floor(legalBalls / 6);
  const currentOverLegalBalls = legalBalls % 6;
  const currentOver = completedOvers + 1;
  const currentOverKey = `${targetInnings}:${currentOver}`;
  const currentOverRuns = overTotals[currentOverKey]?.runs ?? 0;

  const recentBalls = inningsBalls.slice(-8).map((b) => ({
    seq: b.seq,
    label: formatBallLabel(b),
    isWicket: b.isWicket,
    isBoundary: b.batRuns === 4 || b.batRuns === 6,
    isExtra: b.extras > 0,
  }));

  let computedTarget = match.targetRuns;
  if (targetInnings === 2 && computedTarget === null) {
    const inn1Runs = sorted.filter((b) => b.innings === 1).reduce((s, b) => s + b.runs, 0);
    if (inn1Runs > 0) computedTarget = inn1Runs + 1;
  }

  return {
    innings: targetInnings,
    battingTeam,
    bowlingTeam,
    runs,
    wickets,
    legalBalls,
    overs: formatOvers(legalBalls),
    runRate: computeRunRate(runs, legalBalls),
    targetRuns: computedTarget,
    extras,
    currentOver,
    currentOverLegalBalls,
    currentOverRuns,
    recentBalls,
    batters,
    bowlers,
    activeBatters,
    currentBowler,
    topScorer,
    topWicketTaker,
    overTotals,
    latestSeq,
  };
}
