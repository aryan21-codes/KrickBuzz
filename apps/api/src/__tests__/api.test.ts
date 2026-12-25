import http from 'node:http';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { verifyNumbersGrounded } from '../ai.js';
import { createApp } from '../app.js';
import { computeRunRate, formatOvers, getBucketForRuns, scorePrediction } from '../cricket.js';
import { createDb, type DbInstance } from '../db.js';
import { PubSubBus } from '../pubsub.js';
import { WsHub } from '../ws-hub.js';

describe('Cricket unit logic (M2 & M4)', () => {
  it('formats overs using legal balls only', () => {
    expect(formatOvers(0)).toBe('0.0');
    expect(formatOvers(5)).toBe('0.5');
    expect(formatOvers(6)).toBe('1.0');
    expect(formatOvers(100)).toBe('16.4');
  });

  it('computes run rate accurately to 2 decimals', () => {
    expect(computeRunRate(0, 0)).toBe(0);
    expect(computeRunRate(148, 100)).toBe(8.88);
    expect(computeRunRate(12, 6)).toBe(12);
  });

  it('scores predictions: 10 exact, 3 adjacent, 0 otherwise', () => {
    expect(getBucketForRuns(0)).toBe('0-5');
    expect(getBucketForRuns(5)).toBe('0-5');
    expect(getBucketForRuns(6)).toBe('6-10');
    expect(getBucketForRuns(10)).toBe('6-10');
    expect(getBucketForRuns(11)).toBe('11+');

    expect(scorePrediction('0-5', 4)).toBe(10);
    expect(scorePrediction('0-5', 8)).toBe(3);
    expect(scorePrediction('0-5', 14)).toBe(0);
    expect(scorePrediction('6-10', 12)).toBe(3);
    expect(scorePrediction('11+', 15)).toBe(10);
  });

  it('AI numeric verifier rejects fabricated numbers', () => {
    const snapshot = { topScorer: { name: 'V. Kohli', runs: 48, balls: 30 } };
    expect(verifyNumbersGrounded('V. Kohli scored 48 runs off 30 balls.', snapshot)).toBe(true);
    expect(verifyNumbersGrounded('V. Kohli scored 99 runs off 30 balls.', snapshot)).toBe(false);
  });
});

describe('API & WebSocket contracts (M1-M6)', () => {
  let db: DbInstance;
  let bus: PubSubBus;
  let server: http.Server;
  let wsHub: WsHub;
  let port: number;
  let app: ReturnType<typeof createApp>;

  beforeEach(async () => {
    db = createDb(':memory:');
    bus = new PubSubBus();
    app = createApp(db, bus);
    server = http.createServer(app);
    wsHub = new WsHub(server, db, bus);
    await new Promise<void>((resolve) => server.listen(0, resolve));
    const addr = server.address();
    port = typeof addr === 'object' && addr ? addr.port : 0;
  });

  afterEach(async () => {
    wsHub.close();
    bus.close();
    db.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  async function signupFan(email = 'fan@test.com', name = 'Test Fan') {
    const res = await request(app).post('/api/auth/signup').send({
      email,
      password: 'password123',
      name,
    });
    expect(res.status).toBe(201);
    return res.body as { token: string; user: { id: string; role: string; name: string } };
  }

  async function loginAdmin() {
    const res = await request(app).post('/api/auth/login').send({
      email: 'admin@krikbuzz.live',
      password: 'admin123',
    });
    expect(res.status).toBe(200);
    return res.body as { token: string; user: { id: string; role: string } };
  }

  it('GET /api/health returns ok', async () => {
    const res = await request(app).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok' });
  });

  it('M1: enforces roles on /simulate (fan=403, admin=201)', async () => {
    const fan = await signupFan();
    const admin = await loginAdmin();

    const unauth = await request(app).post('/api/matches/demo/simulate').send({});
    expect(unauth.status).toBe(401);

    const forbidden = await request(app)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${fan.token}`)
      .send({ runs: 4 });
    expect(forbidden.status).toBe(403);

    const ok = await request(app)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ runs: 4 });
    expect(ok.status).toBe(201);
    expect(ok.body.ball.seq).toBe(1);
    expect(ok.body.scoreboard.runs).toBe(4);
    expect(ok.body.scoreboard.overs).toBe('0.1');
  });

  it('M2 & M3: legal balls only for overs + WS replay catches up every missed ball in order', async () => {
    const admin = await loginAdmin();
    // Simulate: 4, wide (not legal), 6, 1, 0, 2 -> 5 legal balls, 14 runs, overs 0.5
    await request(app).post('/api/matches/demo/simulate').set('Authorization', `Bearer ${admin.token}`).send({ runs: 4 });
    await request(app).post('/api/matches/demo/simulate').set('Authorization', `Bearer ${admin.token}`).send({ extraType: 'wide' });
    await request(app).post('/api/matches/demo/simulate').set('Authorization', `Bearer ${admin.token}`).send({ runs: 6 });
    await request(app).post('/api/matches/demo/simulate').set('Authorization', `Bearer ${admin.token}`).send({ runs: 1 });
    await request(app).post('/api/matches/demo/simulate').set('Authorization', `Bearer ${admin.token}`).send({ runs: 0 });
    await request(app).post('/api/matches/demo/simulate').set('Authorization', `Bearer ${admin.token}`).send({ runs: 2 });

    const restReplay = await request(app).get('/api/matches/demo/balls?since=2');
    expect(restReplay.status).toBe(200);
    expect(restReplay.body.balls.map((b: { seq: number }) => b.seq)).toEqual([3, 4, 5, 6]);

    // WS reconnect replay from since=2 -> expects seq 3,4,5,6 before live seq 7
    const receivedSeqs: number[] = [];
    await new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=demo&since=2`);
      const timer = setTimeout(() => {
        ws.close();
        reject(new Error(`Timed out waiting for WS balls. Got: ${receivedSeqs}`));
      }, 4000);

      ws.on('message', (raw) => {
        const msg = JSON.parse(raw.toString()) as { type: string; seq?: number };
        if (msg.type === 'ball' && typeof msg.seq === 'number') {
          receivedSeqs.push(msg.seq);
          if (receivedSeqs.length === 4) {
            // Trigger live ball seq 7 (supertest requires .end()/.then() to execute)
            request(app)
              .post('/api/matches/demo/simulate')
              .set('Authorization', `Bearer ${admin.token}`)
              .send({ runs: 1 })
              .end((err) => {
                if (err) reject(err);
              });
          }
          if (receivedSeqs.length === 5) {
            clearTimeout(timer);
            ws.close();
            resolve();
          }
        }
      });
      ws.on('error', reject);
    });

    expect(receivedSeqs).toEqual([3, 4, 5, 6, 7]);
  });

  it('M4: predictions lock on over start, prevent duplicates, score accurately, and update leaderboard', async () => {
    const fan = await signupFan('pred@test.com', 'Predictor One');
    const admin = await loginAdmin();

    // Predict Over 1 before it starts: 6-10
    const p1 = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${fan.token}`)
      .send({ innings: 1, over: 1, bucket: '6-10' });
    expect(p1.status).toBe(201);

    // Duplicate prediction rejected
    const dup = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${fan.token}`)
      .send({ innings: 1, over: 1, bucket: '0-5' });
    expect(dup.status).toBe(409);

    // Bowl 1 ball -> Over 1 is locked
    await request(app).post('/api/matches/demo/simulate').set('Authorization', `Bearer ${admin.token}`).send({ runs: 1 });
    const fan2 = await signupFan('late@test.com', 'Late Fan');
    const locked = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${fan2.token}`)
      .send({ innings: 1, over: 1, bucket: '0-5' });
    expect(locked.status).toBe(409);

    // Bowl 5 more legal balls totaling 8 runs in Over 1 (exact hit for 6-10 -> 10 pts)
    for (const r of [2, 1, 0, 4, 0]) {
      await request(app).post('/api/matches/demo/simulate').set('Authorization', `Bearer ${admin.token}`).send({ runs: r });
    }

    const lb = await request(app).get('/api/matches/demo/leaderboard');
    expect(lb.status).toBe(200);
    expect(lb.body.leaderboard[0].userName).toBe('Predictor One');
    expect(lb.body.leaderboard[0].points).toBe(10);
  });

  it('M5: chat enforces moderation (422) and rate limit (5 per 10s -> 429)', async () => {
    const fan = await signupFan('chat@test.com', 'Chatter');

    const abuse = await request(app)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${fan.token}`)
      .send({ text: 'you are an idiot and asshole' });
    expect(abuse.status).toBe(422);

    for (let i = 1; i <= 5; i++) {
      const ok = await request(app)
        .post('/api/matches/demo/chat')
        .set('Authorization', `Bearer ${fan.token}`)
        .send({ text: `Great shot #${i}!` });
      expect(ok.status).toBe(201);
    }

    const limited = await request(app)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${fan.token}`)
      .send({ text: 'One too many!' });
    expect(limited.status).toBe(429);
  });

  it('M6: Ask the match returns grounded stats and refuses out-of-scope questions', async () => {
    const fan = await signupFan('ask@test.com', 'Asker');
    const admin = await loginAdmin();

    await request(app).post('/api/matches/demo/simulate').set('Authorization', `Bearer ${admin.token}`).send({ runs: 6 });
    await request(app).post('/api/matches/demo/simulate').set('Authorization', `Bearer ${admin.token}`).send({ runs: 4 });

    const topScorer = await request(app)
      .post('/api/matches/demo/ask')
      .set('Authorization', `Bearer ${fan.token}`)
      .send({ question: 'Who is the top scorer?' });
    expect(topScorer.status).toBe(200);
    expect(topScorer.body.answer).toContain('R. Sharma');
    expect(topScorer.body.answer).toContain('10');

    const refused = await request(app)
      .post('/api/matches/demo/ask')
      .set('Authorization', `Bearer ${fan.token}`)
      .send({ question: 'What is the weather forecast for tomorrow?' });
    expect(refused.status).toBe(200);
    expect(refused.body.answer.toLowerCase()).toContain("don't have information");
  });
});
