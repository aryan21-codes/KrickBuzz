import WebSocket from 'ws';

const API_URL = process.env.API_URL || 'http://localhost:4001';
const WS_URL = process.env.WS_URL || 'ws://localhost:4001';
const CLIENT_COUNT = 50;

async function main() {
  console.log(`[bench] Connecting ${CLIENT_COUNT} concurrent WS clients to ${WS_URL}/ws?matchId=demo ...`);

  const loginRes = await fetch(`${API_URL}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'admin@krikbuzz.live', password: 'admin123' }),
  });
  if (!loginRes.ok) throw new Error(`Admin login failed: ${loginRes.status}`);
  const { token } = (await loginRes.json()) as { token: string };

  const matchRes = await fetch(`${API_URL}/api/matches/demo/balls?since=0`);
  const { latestSeq } = (await matchRes.json()) as { latestSeq: number };
  const targetSeq = latestSeq + 1;

  const sockets: WebSocket[] = [];
  const arrivalTimes = new Map<number, number>();
  let triggerTime = 0;

  await new Promise<void>((resolve, reject) => {
    let opened = 0;
    let receivedCount = 0;

    for (let i = 0; i < CLIENT_COUNT; i++) {
      const ws = new WebSocket(`${WS_URL}/ws?matchId=demo&since=${latestSeq}`);
      sockets.push(ws);

      ws.on('open', () => {
        opened += 1;
        if (opened === CLIENT_COUNT) {
          triggerTime = performance.now();
          void fetch(`${API_URL}/api/matches/demo/simulate`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${token}`,
            },
            body: JSON.stringify({ runs: 4 }),
          });
        }
      });

      ws.on('message', (raw) => {
        const msg = JSON.parse(raw.toString()) as { type: string; seq?: number };
        if (msg.type === 'ball' && msg.seq === targetSeq && !arrivalTimes.has(i)) {
          arrivalTimes.set(i, performance.now() - triggerTime);
          receivedCount += 1;
          if (receivedCount === CLIENT_COUNT) resolve();
        }
      });

      ws.on('error', reject);
    }
  });

  sockets.forEach((ws) => ws.close());

  const times = Array.from(arrivalTimes.values()).sort((a, b) => a - b);
  const p50 = times[Math.floor(times.length * 0.5)];
  const p95 = times[Math.floor(times.length * 0.95)];
  const max = times[times.length - 1];

  console.log(`[bench] PASS: ${CLIENT_COUNT}/${CLIENT_COUNT} clients received seq ${targetSeq}`);
  console.log(`[bench] Latency -> p50: ${p50.toFixed(1)}ms | p95: ${p95.toFixed(1)}ms | max: ${max.toFixed(1)}ms`);
  if (max > 1000) {
    console.error('[bench] FAIL: max latency exceeded 1000ms SLA!');
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
