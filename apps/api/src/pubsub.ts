import { EventEmitter } from 'node:events';
import WebSocket from 'ws';
import type { WsEvent } from './types.js';

export type MatchEventHandler = (matchId: string, event: WsEvent) => void;

/**
 * Unified Pub/Sub bus:
 * - Always fans out in-process immediately (sub-millisecond).
 * - When PUBSUB_URL is set (e.g. ws://127.0.0.1:4099 running apps/pubsub/server.mjs),
 *   publishes/subscribes across multiple API/WS instances with zero Docker required.
 */
export class PubSubBus {
  private emitter = new EventEmitter();
  private externalWs: WebSocket | null = null;
  private instanceId = Math.random().toString(36).slice(2, 10);
  private subscribedChannels = new Set<string>();
  private pubsubUrl: string | null;

  constructor(pubsubUrl?: string) {
    this.emitter.setMaxListeners(0);
    this.pubsubUrl = pubsubUrl || process.env.PUBSUB_URL || null;
  }

  connectExternal(): void {
    if (!this.pubsubUrl) return;
    try {
      const ws = new WebSocket(this.pubsubUrl);
      this.externalWs = ws;

      ws.on('open', () => {
        for (const channel of this.subscribedChannels) {
          ws.send(JSON.stringify({ action: 'subscribe', channel }));
        }
      });

      ws.on('message', (raw) => {
        try {
          const parsed = JSON.parse(raw.toString()) as {
            channel: string;
            data: { origin: string; matchId: string; event: WsEvent };
          };
          if (parsed.data?.origin === this.instanceId) return; // already emitted locally
          if (parsed.data?.matchId && parsed.data?.event) {
            this.emitter.emit(`match:${parsed.data.matchId}`, parsed.data.matchId, parsed.data.event);
          }
        } catch {
          // ignore malformed broker messages
        }
      });

      ws.on('error', () => {
        // Broker is optional in single-instance mode
      });

      ws.on('close', () => {
        this.externalWs = null;
      });
    } catch {
      this.externalWs = null;
    }
  }

  subscribe(matchId: string, handler: MatchEventHandler): () => void {
    const channel = `match:${matchId}`;
    this.emitter.on(channel, handler);
    if (!this.subscribedChannels.has(channel)) {
      this.subscribedChannels.add(channel);
      if (this.externalWs?.readyState === WebSocket.OPEN) {
        this.externalWs.send(JSON.stringify({ action: 'subscribe', channel }));
      }
    }
    return () => {
      this.emitter.off(channel, handler);
    };
  }

  publish(matchId: string, event: WsEvent): void {
    const channel = `match:${matchId}`;
    // Emit immediately to local sockets
    this.emitter.emit(channel, matchId, event);
    // Replicate to peer API instances via local Pub/Sub broker if connected
    if (this.externalWs?.readyState === WebSocket.OPEN) {
      this.externalWs.send(
        JSON.stringify({
          action: 'publish',
          channel,
          data: { origin: this.instanceId, matchId, event },
        })
      );
    }
  }

  close(): void {
    this.externalWs?.close();
    this.emitter.removeAllListeners();
  }
}
