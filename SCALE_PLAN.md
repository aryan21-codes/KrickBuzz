# Scaling Blueprint: Krikbuzz Live at 100,000 Concurrent Fans

This document answers the core walkthrough question: **what breaks first at 100,000 concurrent fans, and what is our concrete backup plan to keep updates under 1 second with zero missed balls?**

## What Breaks First (in Order)

1. **Single-Process WebSocket Hub (CPU, Memory & File Descriptors)**
   - At ~15–20 KB per socket plus TLS buffers, 100,000 open sockets consume ~1.5–2+ GB just in socket state on one process and hit OS `ulimit -n` / event-loop latency spikes.
   - Calling `JSON.stringify(event)` 100,000 times per ball burns CPU and adds >1s tail latency.
2. **SQLite Single-Writer Lock & Reconnect Storms**
   - When a cell tower drops during a wicket, 10,000+ fans reconnect inside 2 seconds and all hit `GET /balls WHERE seq > ?` simultaneously (thundering herd).
3. **LLM API Rate Limits & Latency**
   - If commentary or moderation ran per-fan or blocked the live ball broadcast, a single wicket spike would blow past provider RPM limits and stall the scoreboard.
4. **In-Memory Chat Rate Limiter**
   - Once you run multiple API instances, per-process `Map<userId, timestamps[]>` allows a user to send `5 * N` messages per 10 seconds across `N` instances.

---

## Backup Plan & Scaling Architecture

```mermaid
flowchart LR
  Fans["100,000 Fans (Mobile PWA)"] --> LB["L7 Load Balancer / CDN Edge"]
  LB --> GW1["WS Gateway Fleet (10-20 stateless pods)"]
  GW1 --> Redis["Redis Cluster (Pub/Sub + Last 300 Balls Ring Buffer)"]
  Ingest["Ball Writer / Simulator"] --> PG["Postgres Primary (Writes)"]
  Ingest --> Redis
  Ingest --> AIQueue["Async AI Queue (1 job per ball)"]
  AIQueue --> LLM["Gemini / LLM API"]
  LLM --> Redis
```

### Concrete Mitigations Implemented / Planned
| Bottleneck | Already Built in This Repo | Upgrade Path for 100,000 Fans |
|---|---|---|
| **WS Serialization CPU** | Pre-serializes each ball frame **once** per broadcast before looping over sockets (`ws-hub.ts`). | Shard across 10–20 stateless WS gateways (~5k–10k sockets each) or edge relays (Cloudflare Durable Objects). |
| **Reconnect Storm (`since=<seq>`)** | Client uses **jittered exponential backoff** (`MatchCentre.tsx`); server buffers live balls during replay (`pendingLiveBuffer`) and deduplicates by `seq`. | Cache last 300 balls per match in **Redis Sorted Set** (`ZRANGEBYSCORE match:demo:balls (since +inf`) so 99% of replays hit RAM in `< 2ms` with zero DB load. |
| **Database Contention** | SQLite WAL mode for zero-Docker local dev with clean `DbInstance` interface. | Swap `DbInstance` to **PostgreSQL primary + read replicas** behind PgBouncer. |
| **Multi-Instance Fan-Out** | Built-in `PubSubBus` + standalone `apps/pubsub/server.mjs` (G1). | Point `PubSubBus` at **Redis Pub/Sub / Streams** cluster. |
| **AI Commentary & Q&A** | Runs **once per ball** asynchronously after WS fan-out; Q&A uses deterministic DB stats + numeric verifier. | Move commentary jobs onto a durable queue (BullMQ/SQS) and cache frequent Q&A answers for 1–2s per match `seq`. |
| **Chat Rate Limiting** | Sliding-window `5 / 10s` enforced server-side. | Store sliding window in **Redis `ZSET` / Lua script** so limits are strictly global across all API pods. |
