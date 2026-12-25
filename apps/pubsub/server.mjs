import { WebSocketServer } from 'ws';

const PORT = Number(process.env.PUBSUB_PORT || 4099);
const wss = new WebSocketServer({ port: PORT });

/** @type {Map<string, Set<import('ws').WebSocket>>} */
const channels = new Map();

function subscribe(ws, channel) {
  if (!channels.has(channel)) channels.set(channel, new Set());
  channels.get(channel).add(ws);
}

function unsubscribeAll(ws) {
  for (const [channel, clients] of channels.entries()) {
    clients.delete(ws);
    if (clients.size === 0) channels.delete(channel);
  }
}

wss.on('connection', (ws) => {
  ws.on('message', (raw) => {
    try {
      const msg = JSON.parse(raw.toString());
      if (msg.action === 'subscribe' && typeof msg.channel === 'string') {
        subscribe(ws, msg.channel);
        return;
      }
      if (msg.action === 'publish' && typeof msg.channel === 'string') {
        const subscribers = channels.get(msg.channel);
        if (!subscribers) return;
        const payload = JSON.stringify({ channel: msg.channel, data: msg.data });
        for (const client of subscribers) {
          if (client.readyState === 1) {
            client.send(payload);
          }
        }
      }
    } catch {
      // ignore malformed frames
    }
  });

  ws.on('close', () => unsubscribeAll(ws));
});

console.log(`[pubsub] Krikbuzz local Pub/Sub broker listening on ws://127.0.0.1:${PORT}`);
