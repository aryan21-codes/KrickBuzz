import type http from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';
import { computeScoreboard } from './cricket.js';
import type { DbInstance } from './db.js';
import type { PubSubBus } from './pubsub.js';
import type { BallWsMessage, WsEvent } from './types.js';

interface ManagedClient {
  ws: WebSocket;
  matchId: string;
  state: 'REPLAYING' | 'LIVE';
  lastSentSeq: number;
  pendingLiveBuffer: WsEvent[];
}

export class WsHub {
  private wss: WebSocketServer;
  private clientsByMatch = new Map<string, Set<ManagedClient>>();
  private unsubscribeByMatch = new Map<string, () => void>();
  private db: DbInstance;
  private bus: PubSubBus;

  constructor(server: http.Server, db: DbInstance, bus: PubSubBus) {
    this.db = db;
    this.bus = bus;
    this.wss = new WebSocketServer({ noServer: true });

    server.on('upgrade', (req, socket, head) => {
      const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
      if (url.pathname !== '/ws') {
        socket.destroy();
        return;
      }

      const matchId = url.searchParams.get('matchId') || 'demo';
      const sinceRaw = url.searchParams.get('since');
      const since = sinceRaw !== null ? Math.max(0, Number.parseInt(sinceRaw, 10) || 0) : 0;

      this.wss.handleUpgrade(req, socket, head, (ws) => {
        this.handleConnection(ws, matchId, since);
      });
    });
  }

  private ensureMatchSubscription(matchId: string): void {
    if (this.unsubscribeByMatch.has(matchId)) return;
    const unsub = this.bus.subscribe(matchId, (_mId, event) => {
      this.fanOut(matchId, event);
    });
    this.unsubscribeByMatch.set(matchId, unsub);
  }

  private fanOut(matchId: string, event: WsEvent): void {
    const clients = this.clientsByMatch.get(matchId);
    if (!clients || clients.size === 0) return;

    // Pre-serialize ONCE per event for minimal CPU under high concurrency
    const serialized = JSON.stringify(event);

    for (const client of clients) {
      if (client.ws.readyState !== WebSocket.OPEN) continue;

      if (client.state === 'REPLAYING') {
        client.pendingLiveBuffer.push(event);
        continue;
      }

      if (event.type === 'ball') {
        if (event.seq <= client.lastSentSeq) continue;
        client.lastSentSeq = event.seq;
      } else if (event.type === 'reset') {
        client.lastSentSeq = event.latestSeq;
      }

      client.ws.send(serialized);
    }
  }

  private handleConnection(ws: WebSocket, matchId: string, since: number): void {
    const match = this.db.getMatch(matchId);
    if (!match) {
      ws.send(JSON.stringify({ type: 'error', message: `Match "${matchId}" not found` }));
      ws.close(1008, 'Match not found');
      return;
    }

    const client: ManagedClient = {
      ws,
      matchId,
      state: 'REPLAYING',
      lastSentSeq: since,
      pendingLiveBuffer: [],
    };

    // 1. Register & subscribe BEFORE reading persisted balls so no live event is lost during replay
    if (!this.clientsByMatch.has(matchId)) {
      this.clientsByMatch.set(matchId, new Set());
    }
    this.clientsByMatch.get(matchId)!.add(client);
    this.ensureMatchSubscription(matchId);

    // 2. Replay persisted missed balls in strict seq order
    try {
      const maxSeq = this.db.getMaxSeq(matchId);
      let effectiveSince = since;

      if (since > maxSeq) {
        // Simulator reset / demo loop case: client is ahead of server
        ws.send(
          JSON.stringify({
            type: 'reset',
            matchId,
            latestSeq: maxSeq,
            reason: 'Match restarted; syncing from latest state',
          })
        );
        effectiveSince = 0;
        client.lastSentSeq = 0;
      }

      const allBalls = this.db.getBalls(matchId, 0);
      const missedBalls = allBalls.filter((b) => b.seq > effectiveSince);
      const prefixBalls = allBalls.filter((b) => b.seq <= effectiveSince);

      const runningBalls = [...prefixBalls];
      for (const ball of missedBalls) {
        if (ws.readyState !== WebSocket.OPEN) break;
        runningBalls.push(ball);
        const scoreboard = computeScoreboard(runningBalls, match, ball.innings);
        const msg: BallWsMessage = {
          type: 'ball',
          seq: ball.seq,
          ball,
          scoreboard,
        };
        ws.send(JSON.stringify(msg));
        client.lastSentSeq = ball.seq;
      }

      // 3. Drain any live events buffered during replay, deduplicated & ordered by seq
      const bufferedBalls = client.pendingLiveBuffer
        .filter((e): e is BallWsMessage => e.type === 'ball')
        .sort((a, b) => a.seq - b.seq);
      const bufferedOthers = client.pendingLiveBuffer.filter((e) => e.type !== 'ball');
      client.pendingLiveBuffer = [];

      for (const ballEvent of bufferedBalls) {
        if (ws.readyState !== WebSocket.OPEN) break;
        if (ballEvent.seq <= client.lastSentSeq) continue;
        ws.send(JSON.stringify(ballEvent));
        client.lastSentSeq = ballEvent.seq;
      }
      for (const other of bufferedOthers) {
        if (ws.readyState !== WebSocket.OPEN) break;
        ws.send(JSON.stringify(other));
      }

      // 4. Transition atomically to LIVE
      client.state = 'LIVE';
    } catch {
      client.state = 'LIVE';
    }

    ws.on('close', () => {
      const set = this.clientsByMatch.get(matchId);
      if (set) {
        set.delete(client);
        if (set.size === 0) {
          this.clientsByMatch.delete(matchId);
          const unsub = this.unsubscribeByMatch.get(matchId);
          if (unsub) {
            unsub();
            this.unsubscribeByMatch.delete(matchId);
          }
        }
      }
    });

    ws.on('error', () => {
      ws.close();
    });
  }

  getConnectedCount(matchId?: string): number {
    if (matchId) return this.clientsByMatch.get(matchId)?.size ?? 0;
    let total = 0;
    for (const set of this.clientsByMatch.values()) total += set.size;
    return total;
  }

  close(): void {
    for (const unsub of this.unsubscribeByMatch.values()) unsub();
    this.unsubscribeByMatch.clear();
    this.wss.close();
  }
}
