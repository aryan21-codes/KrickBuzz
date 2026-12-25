import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createApp } from './app.js';

// Load root .env natively in Node 22 (zero extra dependency)
for (const candidate of [path.resolve(process.cwd(), '.env'), path.resolve(process.cwd(), '../../.env')]) {
  if (fs.existsSync(candidate) && typeof process.loadEnvFile === 'function') {
    process.loadEnvFile(candidate);
    break;
  }
}
import { createDb } from './db.js';
import { PubSubBus } from './pubsub.js';
import { MatchSimulator } from './simulator.js';
import { WsHub } from './ws-hub.js';

const PORT = Number(process.env.PORT || 4001);
const SIMULATOR_INTERVAL_MS = Number(process.env.SIMULATOR_INTERVAL_MS || 2500);
const DISABLE_SIMULATOR = process.env.DISABLE_SIMULATOR === 'true';

const db = createDb();
const bus = new PubSubBus(process.env.PUBSUB_URL || undefined);
bus.connectExternal();

const app = createApp(db, bus);
const server = http.createServer(app);
const wsHub = new WsHub(server, db, bus);

const simulator = new MatchSimulator(db, bus, 'demo', SIMULATOR_INTERVAL_MS);

server.listen(PORT, () => {
  console.log(`[api] Krikbuzz Live API listening on http://localhost:${PORT}`);
  console.log(`[ws]  WebSocket hub listening on ws://localhost:${PORT}/ws?matchId=demo&since=0`);
  if (!DISABLE_SIMULATOR) {
    simulator.start();
  } else {
    console.log('[simulator] Disabled on this instance (follower mode for multi-instance scaling)');
  }
});

function shutdown() {
  simulator.stop();
  wsHub.close();
  bus.close();
  db.close();
  server.close(() => process.exit(0));
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
