import bcrypt from 'bcryptjs';
import cors from 'cors';
import express from 'express';
import { z } from 'zod';
import { answerMatchQuestion, moderateChatMessage } from './ai.js';
import { requireAdmin, requireAuth, signToken } from './auth.js';
import { computeScoreboard, isOverStarted } from './cricket.js';
import type { DbInstance } from './db.js';
import type { PubSubBus } from './pubsub.js';
import { MatchSimulator } from './simulator.js';
import type { PredictionBucket } from './types.js';

const signupSchema = z.object({
  email: z.string().email(),
  password: z.string().min(6),
  name: z.string().min(1).max(80),
});

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

const predictionSchema = z.object({
  innings: z.number().int().min(1).max(2),
  over: z.number().int().min(1).max(20),
  bucket: z.enum(['0-5', '6-10', '11+']),
});

const chatSchema = z.object({
  text: z.string().min(1).max(500),
});

const askSchema = z.object({
  question: z.string().min(2).max(400),
});

const simulateSchema = z
  .object({
    runs: z.number().int().min(0).max(6).optional(),
    isWicket: z.boolean().optional(),
    extraType: z.enum(['wide', 'noball', 'bye', 'legbye']).nullable().optional(),
  })
  .optional();

// Sliding-window rate limiter: max 5 messages per 10 seconds per user
const CHAT_WINDOW_MS = 10_000;
const CHAT_MAX_MESSAGES = 5;

export function createApp(db: DbInstance, bus: PubSubBus) {
  const app = express();
  const chatTimestamps = new Map<string, number[]>();

  app.use(cors());
  app.use(express.json());

  // Health
  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok' });
  });

  // Auth: Signup
  app.post('/api/auth/signup', (req, res) => {
    const parsed = signupSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid signup payload', details: parsed.error.flatten() });
      return;
    }
    const { email, password, name } = parsed.data;
    const existing = db.findUserByEmail(email);
    if (existing) {
      res.status(409).json({ error: 'Email already registered' });
      return;
    }
    const passwordHash = bcrypt.hashSync(password, 10);
    const user = db.createUser(email, passwordHash, name, 'fan');
    const token = signToken(user);
    res.status(201).json({ token, user });
  });

  // Auth: Login
  app.post('/api/auth/login', (req, res) => {
    const parsed = loginSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid login payload' });
      return;
    }
    const { email, password } = parsed.data;
    const record = db.findUserByEmail(email);
    if (!record || !bcrypt.compareSync(password, record.passwordHash)) {
      res.status(401).json({ error: 'Invalid email or password' });
      return;
    }
    const user = {
      id: record.id,
      email: record.email,
      name: record.name,
      role: record.role,
      createdAt: record.createdAt,
    };
    const token = signToken(user);
    res.json({ token, user });
  });

  // Auth: Current user
  app.get('/api/auth/me', requireAuth, (req, res) => {
    const user = db.findUserById(req.user!.sub);
    if (!user) {
      res.status(404).json({ error: 'User not found' });
      return;
    }
    res.json({ user });
  });

  // Matches list
  app.get('/api/matches', (_req, res) => {
    const matches = db.listMatches().map((match) => {
      const balls = db.getBalls(match.id, 0);
      return {
        ...match,
        scoreboard: computeScoreboard(balls, match),
      };
    });
    res.json({ matches });
  });

  // Single match detail
  app.get('/api/matches/:id', (req, res) => {
    const match = db.getMatch(String(req.params.id));
    if (!match) {
      res.status(404).json({ error: 'Match not found' });
      return;
    }
    const balls = db.getBalls(match.id, 0);
    const summaries = db.getInningsSummaries(match.id);
    res.json({
      match,
      scoreboard: computeScoreboard(balls, match),
      summaries,
    });
  });

  // Sequenced balls replay
  app.get('/api/matches/:id/balls', (req, res) => {
    const match = db.getMatch(String(req.params.id));
    if (!match) {
      res.status(404).json({ error: 'Match not found' });
      return;
    }
    const sinceRaw = req.query.since;
    const since = sinceRaw !== undefined ? Math.max(0, Number.parseInt(String(sinceRaw), 10) || 0) : 0;
    const balls = db.getBalls(match.id, since);
    res.json({ balls, latestSeq: db.getMaxSeq(match.id) });
  });

  // Predictions (M4)
  app.post('/api/matches/:id/predictions', requireAuth, (req, res) => {
    const match = db.getMatch(String(req.params.id));
    if (!match) {
      res.status(404).json({ error: 'Match not found' });
      return;
    }
    const parsed = predictionSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid prediction payload', details: parsed.error.flatten() });
      return;
    }

    const { innings, over, bucket } = parsed.data;
    const balls = db.getBalls(match.id, 0);

    if (isOverStarted(balls, innings, over)) {
      res.status(409).json({ error: `Predictions are locked because innings ${innings} over ${over} has already started.` });
      return;
    }

    try {
      const prediction = db.createPrediction(match.id, req.user!.sub, innings, over, bucket as PredictionBucket);
      res.status(201).json({ prediction });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : '';
      if (msg.includes('UNIQUE')) {
        res.status(409).json({ error: 'You already submitted a prediction for this over.' });
        return;
      }
      res.status(500).json({ error: 'Failed to save prediction' });
    }
  });

  // Current user's predictions
  app.get('/api/matches/:id/predictions/me', requireAuth, (req, res) => {
    const match = db.getMatch(String(req.params.id));
    if (!match) {
      res.status(404).json({ error: 'Match not found' });
      return;
    }
    const predictions = db.getUserPredictions(match.id, req.user!.sub);
    res.json({ predictions });
  });

  // Leaderboard (M4)
  app.get('/api/matches/:id/leaderboard', (req, res) => {
    const match = db.getMatch(String(req.params.id));
    if (!match) {
      res.status(404).json({ error: 'Match not found' });
      return;
    }
    const entries = db.getLeaderboard(match.id);
    res.json({ leaderboard: entries });
  });

  // Chat history
  app.get('/api/matches/:id/chat', (req, res) => {
    const match = db.getMatch(String(req.params.id));
    if (!match) {
      res.status(404).json({ error: 'Match not found' });
      return;
    }
    const messages = db.getRecentChat(match.id, 50);
    res.json({ messages });
  });

  // Chat send (M5: rate limit 5 msgs / 10s + AI moderation HTTP 422)
  app.post('/api/matches/:id/chat', requireAuth, async (req, res) => {
    const match = db.getMatch(String(req.params.id));
    if (!match) {
      res.status(404).json({ error: 'Match not found' });
      return;
    }

    const parsed = chatSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid chat message' });
      return;
    }

    // Sliding window rate limit check (5 per 10s per user)
    const userId = req.user!.sub;
    const now = Date.now();
    const recent = (chatTimestamps.get(userId) || []).filter((ts) => now - ts < CHAT_WINDOW_MS);
    if (recent.length >= CHAT_MAX_MESSAGES) {
      res.status(429).json({
        error: 'Rate limit exceeded: max 5 messages per 10 seconds.',
        retryAfterMs: Math.max(0, CHAT_WINDOW_MS - (now - recent[0])),
      });
      return;
    }

    // AI moderation check
    const mod = await moderateChatMessage(parsed.data.text);
    if (!mod.allowed) {
      res.status(422).json({
        error: mod.reason || 'Message blocked by moderation.',
      });
      return;
    }

    recent.push(now);
    chatTimestamps.set(userId, recent);

    const message = db.insertChatMessage(match.id, userId, req.user!.name, parsed.data.text.trim());
    bus.publish(match.id, { type: 'chat', message });
    res.status(201).json({ message });
  });

  // Ask the Match (M6b: strictly grounded AI)
  app.post('/api/matches/:id/ask', requireAuth, async (req, res) => {
    const match = db.getMatch(String(req.params.id));
    if (!match) {
      res.status(404).json({ error: 'Match not found' });
      return;
    }
    const parsed = askSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Please provide a valid question.' });
      return;
    }

    const balls = db.getBalls(match.id, 0);
    const result = await answerMatchQuestion(parsed.data.question, match, balls);
    res.json(result);
  });

  // Admin-only simulate endpoint
  app.post('/api/matches/:id/simulate', requireAuth, requireAdmin, (req, res) => {
    const matchId = String(req.params.id);
    const match = db.getMatch(matchId);
    if (!match) {
      res.status(404).json({ error: 'Match not found' });
      return;
    }
    const parsed = simulateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid simulation payload' });
      return;
    }

    const sim = new MatchSimulator(db, bus, matchId, 2500);
    const ball = sim.step(
      parsed.data
        ? {
            runs: parsed.data.runs,
            isWicket: parsed.data.isWicket,
            extraType: parsed.data.extraType ?? null,
          }
        : undefined
    );
    const balls = db.getBalls(matchId, 0);
    res.status(201).json({
      ball,
      scoreboard: computeScoreboard(balls, db.getMatch(matchId)!),
    });
  });

  return app;
}
