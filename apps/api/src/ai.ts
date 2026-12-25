import { computeScoreboard } from './cricket.js';
import type { Ball, Match, Scoreboard } from './types.js';

async function callGemini(systemPrompt: string, userPrompt: string): Promise<string | null> {
  const apiKey = process.env.GEMINI_API_KEY || '';
  const model = process.env.GEMINI_MODEL || 'gemini-2.0-flash';
  if (!apiKey) return null;
  try {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        system_instruction: { parts: [{ text: systemPrompt }] },
        contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
        generationConfig: {
          temperature: 0.2,
          maxOutputTokens: 220,
        },
      }),
      signal: AbortSignal.timeout(4500),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    };
    return data.candidates?.[0]?.content?.parts?.[0]?.text?.trim() || null;
  } catch {
    return null;
  }
}

// ---------- M5: Chat Moderation ----------

const ABUSE_PATTERNS: RegExp[] = [
  /\b(fuck|shit|bitch|asshole|bastard|dickhead|motherfucker|cunt|slut|whore)\b/i,
  /\b(kill yourself|kys|i will kill you|die you)\b/i,
  /\b(idiot|moron|stupid bastard|retard|scumbag)\b/i,
  /\b(hate\s+all|go back to your country)\b/i,
];

export async function moderateChatMessage(text: string): Promise<{ allowed: boolean; reason?: string }> {
  const normalized = text.trim();
  if (!normalized) {
    return { allowed: false, reason: 'Message cannot be empty.' };
  }

  for (const pattern of ABUSE_PATTERNS) {
    if (pattern.test(normalized)) {
      return { allowed: false, reason: 'Message blocked by moderation policy for abusive language.' };
    }
  }

  if (process.env.GEMINI_API_KEY) {
    const verdict = await callGemini(
      'You are a strict live-sports chat moderator. Reply ONLY with "ALLOW" or "BLOCK". Block hate speech, slurs, harassment, threats, profanity, or spam.',
      `Message: "${normalized}"`
    );
    if (verdict && verdict.toUpperCase().includes('BLOCK')) {
      return { allowed: false, reason: 'Message blocked by AI moderation.' };
    }
  }

  return { allowed: true };
}

// ---------- M6a: Non-Blocking Ball Commentary ----------

export async function generateBallCommentary(ball: Ball, scoreboard: Scoreboard): Promise<string> {
  const overLabel = `${ball.over - 1}.${ball.ballInOver}`;

  if (process.env.GEMINI_API_KEY) {
    const prompt = JSON.stringify({
      over: overLabel,
      batter: ball.batter,
      bowler: ball.bowler,
      runs: ball.runs,
      batRuns: ball.batRuns,
      extras: ball.extras,
      extraType: ball.extraType,
      isWicket: ball.isWicket,
      wicketType: ball.wicketType,
      score: `${scoreboard.battingTeam} ${scoreboard.runs}/${scoreboard.wickets} (${scoreboard.overs} ov)`,
    });
    const aiLine = await callGemini(
      'You are a crisp cricket commentator. Write exactly ONE vivid line (under 22 words) describing this ball using ONLY the provided JSON data. Do not invent fielders, distances, or stats not in the JSON.',
      prompt
    );
    if (aiLine) return aiLine.replace(/^["']|["']$/g, '');
  }

  // Grounded deterministic commentary strictly derived from ball data
  if (ball.isWicket) {
    return `${overLabel}: WICKET! ${ball.batter} departs (${ball.wicketType || 'out'}) off ${ball.bowler}. ${scoreboard.battingTeam} ${scoreboard.runs}/${scoreboard.wickets}.`;
  }
  if (ball.extraType === 'wide') {
    return `${overLabel}: Wide ball from ${ball.bowler}, ${ball.runs} extra added to ${scoreboard.battingTeam}'s total.`;
  }
  if (ball.extraType === 'noball') {
    return `${overLabel}: No-ball by ${ball.bowler}! ${ball.runs} run${ball.runs === 1 ? '' : 's'} added off the free delivery.`;
  }
  if (ball.batRuns === 6) {
    return `${overLabel}: SIX! ${ball.batter} launches ${ball.bowler} into the stands! ${scoreboard.battingTeam} moves to ${scoreboard.runs}/${scoreboard.wickets}.`;
  }
  if (ball.batRuns === 4) {
    return `${overLabel}: FOUR! ${ball.batter} finds the boundary off ${ball.bowler}. Score: ${scoreboard.runs}/${scoreboard.wickets}.`;
  }
  if (ball.batRuns === 0) {
    return `${overLabel}: Dot ball — tight delivery from ${ball.bowler} to ${ball.batter}, no run.`;
  }
  return `${overLabel}: ${ball.batter} takes ${ball.batRuns} run${ball.batRuns === 1 ? '' : 's'} off ${ball.bowler}. ${scoreboard.battingTeam} ${scoreboard.runs}/${scoreboard.wickets}.`;
}

// ---------- M6b: Grounded "Ask the Match" with Numeric Verifier ----------

function collectNumbers(obj: unknown, out: Set<string>): void {
  if (typeof obj === 'number' && Number.isFinite(obj)) {
    out.add(String(obj));
    out.add(String(Math.floor(obj)));
    out.add(obj.toFixed(1));
    out.add(obj.toFixed(2));
    return;
  }
  if (typeof obj === 'string') {
    const matches = obj.match(/\d+(?:\.\d+)?/g);
    if (matches) matches.forEach((m) => out.add(m));
    return;
  }
  if (Array.isArray(obj)) {
    obj.forEach((item) => collectNumbers(item, out));
    return;
  }
  if (obj && typeof obj === 'object') {
    Object.values(obj as Record<string, unknown>).forEach((v) => collectNumbers(v, out));
  }
}

export function verifyNumbersGrounded(answer: string, snapshot: unknown): boolean {
  const allowed = new Set<string>(['0', '1', '2', '3', '4', '5', '6']);
  collectNumbers(snapshot, allowed);
  const found = answer.match(/\d+(?:\.\d+)?/g) || [];
  for (const num of found) {
    if (!allowed.has(num)) return false;
  }
  return true;
}

const REFUSAL_TEXT =
  "I can only answer from the stored match data for this match, and I don't have information to answer that question.";

function answerDeterministically(question: string, sb: Scoreboard, match: Match, totalBalls: number): string {
  const q = question.toLowerCase();

  // Out-of-scope refusal checks
  const outOfScopeKeywords = [
    'weather',
    'rain',
    'pitch',
    'stadium',
    'venue',
    'crowd',
    'salary',
    'contract',
    'who will win',
    'predict the winner',
    'world cup',
    'history',
    'career',
    'ranking',
    'umpire',
    'toss',
    'coach',
    'injury',
    'news',
    'price',
  ];
  if (outOfScopeKeywords.some((kw) => q.includes(kw))) {
    return REFUSAL_TEXT;
  }

  if (totalBalls === 0) {
    return 'No balls have been bowled yet in this match, so there are no live stats available to report.';
  }

  if (q.includes('top scorer') || q.includes('most runs') || q.includes('highest score') || q.includes('leading batter')) {
    if (!sb.topScorer) return 'No batting data is recorded yet.';
    return `The top scorer in the current innings is ${sb.topScorer.name} with ${sb.topScorer.runs} runs off ${sb.topScorer.balls} balls (${sb.topScorer.fours} fours, ${sb.topScorer.sixes} sixes, SR ${sb.topScorer.strikeRate}).`;
  }

  if (q.includes('wicket') && (q.includes('top') || q.includes('most') || q.includes('best') || q.includes('leading'))) {
    if (!sb.topWicketTaker) return 'No bowling data is recorded yet.';
    return `The leading wicket-taker in the current innings is ${sb.topWicketTaker.name} with ${sb.topWicketTaker.wickets} wicket${sb.topWicketTaker.wickets === 1 ? '' : 's'} for ${sb.topWicketTaker.runsConceded} runs in ${sb.topWicketTaker.overs} overs (Econ ${sb.topWicketTaker.economy}).`;
  }

  if (q.includes('run rate') || q.includes('crr')) {
    return `${sb.battingTeam}'s current run rate is ${sb.runRate.toFixed(2)} runs per over (${sb.runs}/${sb.wickets} in ${sb.overs} overs).`;
  }

  if (q.includes('extra') || q.includes('wide') || q.includes('no ball') || q.includes('noball')) {
    return `There have been ${sb.extras.total} extras in this innings: ${sb.extras.wides} wides, ${sb.extras.noballs} no-balls, ${sb.extras.byes} byes, and ${sb.extras.legbyes} leg-byes.`;
  }

  if (q.includes('six')) {
    const sixes = sb.batters.reduce((sum, b) => sum + b.sixes, 0);
    return `There have been ${sixes} six${sixes === 1 ? '' : 'es'} hit in the current innings.`;
  }

  if (q.includes('four') || q.includes('boundar')) {
    const fours = sb.batters.reduce((sum, b) => sum + b.fours, 0);
    const sixes = sb.batters.reduce((sum, b) => sum + b.sixes, 0);
    return `There have been ${fours} fours and ${sixes} sixes in the current innings.`;
  }

  if (q.includes('score') || q.includes('status') || q.includes('summary') || q.includes('over')) {
    const targetNote = sb.targetRuns ? ` Target: ${sb.targetRuns}.` : '';
    return `${match.title}: ${sb.battingTeam} are ${sb.runs}/${sb.wickets} in ${sb.overs} overs (CRR ${sb.runRate.toFixed(2)}).${targetNote}`;
  }

  if (q.includes('batter') || q.includes('batting') || q.includes('crease')) {
    if (sb.activeBatters.length === 0) return `${sb.battingTeam} are ${sb.runs}/${sb.wickets} in ${sb.overs} overs.`;
    const line = sb.activeBatters.map((b) => `${b.name} (${b.runs}* off ${b.balls})`).join(' and ');
    return `Currently at the crease: ${line}.`;
  }

  if (q.includes('bowler') || q.includes('bowling')) {
    if (!sb.currentBowler) return 'No bowler stats recorded yet.';
    return `Current bowler: ${sb.currentBowler.name} with ${sb.currentBowler.wickets}/${sb.currentBowler.runsConceded} in ${sb.currentBowler.overs} overs (Econ ${sb.currentBowler.economy}).`;
  }

  // Fallback for unrecognized questions: refuse instead of inventing
  return REFUSAL_TEXT;
}

export async function answerMatchQuestion(question: string, match: Match, balls: Ball[]): Promise<{ answer: string; grounded: boolean }> {
  const sb = computeScoreboard(balls, match);
  const snapshot = {
    match: { title: match.title, teamA: match.teamA, teamB: match.teamB, innings: sb.innings, targetRuns: sb.targetRuns },
    score: {
      battingTeam: sb.battingTeam,
      runs: sb.runs,
      wickets: sb.wickets,
      overs: sb.overs,
      runRate: sb.runRate,
      extras: sb.extras,
    },
    batters: sb.batters,
    bowlers: sb.bowlers,
    topScorer: sb.topScorer,
    topWicketTaker: sb.topWicketTaker,
    totalBallsStored: balls.length,
  };

  if (process.env.GEMINI_API_KEY && balls.length > 0) {
    const aiAnswer = await callGemini(
      `You are Krikbuzz Live's match analyst. Answer ONLY using the JSON match data provided. NEVER invent numbers, players, weather, pitch conditions, records, or predictions. If the JSON does not contain the answer, reply EXACTLY: "${REFUSAL_TEXT}"`,
      `Match Data JSON:\n${JSON.stringify(snapshot)}\n\nQuestion: ${question}`
    );

    if (aiAnswer) {
      if (verifyNumbersGrounded(aiAnswer, snapshot)) {
        return { answer: aiAnswer, grounded: true };
      }
      // Numeric verifier caught an unverified number -> fall back to deterministic grounded answer
    }
  }

  return {
    answer: answerDeterministically(question, sb, match, balls.length),
    grounded: true,
  };
}

// ---------- G2: AI Innings Summary (3 Highlights) ----------

export async function generateInningsSummary(match: Match, balls: Ball[], innings: number): Promise<string[]> {
  const sb = computeScoreboard(balls, match, innings);
  const fallbackHighlights = [
    `${sb.battingTeam} posted ${sb.runs}/${sb.wickets} in ${sb.overs} overs at a run rate of ${sb.runRate.toFixed(2)}.`,
    sb.topScorer
      ? `Top scorer: ${sb.topScorer.name} hammered ${sb.topScorer.runs} off ${sb.topScorer.balls} balls (${sb.topScorer.fours} fours, ${sb.topScorer.sixes} sixes).`
      : `Team batting stayed steady across ${sb.overs} overs.`,
    sb.topWicketTaker
      ? `Pick of the bowlers: ${sb.topWicketTaker.name} claimed ${sb.topWicketTaker.wickets} wicket${sb.topWicketTaker.wickets === 1 ? '' : 's'} for ${sb.topWicketTaker.runsConceded} runs in ${sb.topWicketTaker.overs} overs.`
      : `Extras contributed ${sb.extras.total} runs to the innings total.`,
  ];

  if (!process.env.GEMINI_API_KEY) return fallbackHighlights;

  const raw = await callGemini(
    'Summarize this cricket innings in exactly 3 short bullet highlights using ONLY the provided JSON stats. No invented facts.',
    JSON.stringify({ battingTeam: sb.battingTeam, runs: sb.runs, wickets: sb.wickets, overs: sb.overs, runRate: sb.runRate, topScorer: sb.topScorer, topWicketTaker: sb.topWicketTaker, extras: sb.extras })
  );

  if (!raw) return fallbackHighlights;
  const lines = raw
    .split('\n')
    .map((l) => l.replace(/^[-*•\d.]+\s*/, '').trim())
    .filter(Boolean)
    .slice(0, 3);

  if (lines.length === 3 && lines.every((l) => verifyNumbersGrounded(l, sb))) {
    return lines;
  }
  return fallbackHighlights;
}
