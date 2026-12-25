# Architecture — Krikbuzz Live

Krikbuzz Live is a real-time, mobile-first cricket match centre engineered for **sub-second delivery**, **lossless reconnect replay (`since=<seq>`)**, **strictly data-grounded AI**, and **zero-Docker local execution** (Node.js 22 + built-in SQLite + optional Pub/Sub broker).

---

## 1. High-Level System Architecture

```mermaid
flowchart TB
  subgraph Client["Web Client (apps/web — Next.js 15 + Tailwind + PWA)"]
    UI["Match Centre UI (Mobile 4-Tab & Desktop 3-Column)"]
    WSClient["Resilient WS Client (lastSeq + jittered backoff)"]
    SW["Service Worker (sw.js) + localStorage Offline Cache"]
    Voice["Web Speech API (Voice Ask the Match)"]
  end

  subgraph Backend["API & WebSocket Hub (apps/api — Express + ws + SQLite)"]
    API["REST API (Auth, Matches, Predictions, Chat, Ask, Simulate)"]
    Hub["WsHub (/ws?matchId=<id>&since=<seq>)"]
    Engine["Deterministic Cricket Engine (cricket.ts)"]
    Sim["Always-Live Demo Simulator (every 2.5s)"]
    AI["Grounded AI Service (ai.ts — Gemini + Offline Engine)"]
    DB[("SQLite WAL (data/krikbuzz.db)")]
  end

  subgraph Scaling["Multi-Instance Scaling (G1 — No Docker)"]
    Broker["Pub/Sub Broker (apps/pubsub/server.mjs :4099)"]
    Peer["Follower API Instance (:4002)"]
  end

  UI --> API
  WSClient <--> Hub
  UI --> SW
  Voice --> UI
  API --> DB
  API --> Engine
  API --> AI
  Sim --> DB
  Sim --> Hub
  Hub <--> Broker
  Broker <--> Peer
  Sim -. "async (non-blocking)" .-> AI
  AI -. "commentary event" .-> Hub
```

---

## 2. Repository Structure

```text
KrickBuzz/
├── apps/
│   ├── api/                 # Express REST API, WebSocket hub, simulator, AI guardrails
│   │   ├── src/
│   │   │   ├── app.ts       # All REST endpoints & middleware (M1–M6)
│   │   │   ├── auth.ts      # JWT auth & server-side RBAC (fan / admin)
│   │   │   ├── cricket.ts   # Pure deterministic scoreboard & prediction scorer
│   │   │   ├── db.ts        # Node 22 node:sqlite (WAL) schema & seed data
│   │   │   ├── ai.ts        # Commentary, moderation (422), Ask + numeric verifier
│   │   │   ├── pubsub.ts    # In-process + optional broker Pub/Sub bus (G1)
│   │   │   ├── ws-hub.ts    # Replay-before-live WebSocket fan-out hub
│   │   │   ├── simulator.ts # Always-live demo match driver
│   │   │   ├── __tests__/   # Unit + contract tests (Vitest + Supertest)
│   │   │   └── scripts/     # 50-client <1s WS latency benchmark (bench-ws.ts)
│   ├── pubsub/              # Lightweight Node.js Pub/Sub broker (G1, no Docker)
│   │   └── server.mjs
│   └── web/                 # Next.js 15 App Router frontend + PWA offline support
│       ├── public/          # manifest.json & sw.js
│       └── src/
│           ├── components/MatchCentre.tsx
│           └── lib/types.ts
├── PRD.md                   # Product Requirements Document
├── PLAN.md                  # Execution Plan
├── SCALE_PLAN.md            # 100,000-concurrent-fan scaling blueprint
├── architecture.md          # This file
└── README.md                # Quick start, accounts, and test commands
```

---

## 3. Lossless Reconnect & Missed-Ball Replay (`since=<seq>`)

To ensure a fan who drops network never misses, duplicates, or receives balls out of order:

```mermaid
sequenceDiagram
  participant C as Client (lastSeq = 12)
  participant H as WsHub
  participant DB as SQLite (balls)

  C->>H: Connect WS /ws?matchId=demo&since=12
  H->>H: 1. State = REPLAYING; subscribe to live channel (buffer events)
  H->>DB: 2. SELECT * FROM balls WHERE match_id='demo' AND seq > 12 ORDER BY seq ASC
  DB-->>H: Returns seq 13, 14, 15
  H-->>C: Send ball 13, 14, 15 (lastSentSeq = 15)
  Note over H: Live ball 16 arrived during replay -> held in pendingLiveBuffer
  H->>H: 3. Sort pendingLiveBuffer, skip seq <= 15
  H-->>C: Send ball 16 (lastSentSeq = 16)
  H->>H: 4. State = LIVE (pre-serialized fan-out for future balls)
```

**Edge cases handled:**
- **Large gaps**: Replayed in strict `seq ASC` order while live arrivals remain buffered.
- **Demo match reset (`since > maxSeq`)**: Server sends `{ "type": "reset", "latestSeq": 0 }` so clients never stall waiting for a future sequence number.
- **Thundering-herd reconnects**: Browser client reconnects using **jittered exponential backoff**.
- **Pre-serialized frames**: Live events are `JSON.stringify`'d **once** per broadcast before sending to all sockets.

---

## 4. Zero-Hallucination AI Pipeline

1. **Non-blocking ball commentary (`M6a`)**: Ball is persisted and broadcast over WebSocket *immediately* (`< 20ms` for 50 clients). Commentary runs asynchronously afterward, once per ball, strictly from that ball's payload.
2. **Chat moderation (`M5`)**: Fast deterministic abuse filter + optional Gemini check blocks toxic messages with **HTTP 422** before persistence or broadcast. Rate limit (`5 msgs / 10s`) returns **HTTP 429**.
3. **Grounded "Ask the Match" (`M6b`)**:
   - `computeScoreboard()` calculates **every** stat deterministically from stored `balls` rows.
   - Only that verified JSON snapshot is passed to the LLM.
   - Out-of-scope questions (weather, pitch, history, predictions, etc.) are explicitly refused.
   - **`verifyNumbersGrounded()`** inspects every number in the LLM output against the snapshot; any unverified number triggers a safe fallback to deterministic grounded text.
4. **Innings summary (`G2`)**: Generates 3 grounded highlights when an innings concludes.

---

## 5. Data Model (SQLite WAL)

| Table | Purpose | Key Constraints |
| :--- | :--- | :--- |
| `users` | Accounts (`fan` / `admin`) | `email UNIQUE`, `role CHECK IN ('fan','admin')` |
| `matches` | Match metadata & innings state | `status CHECK IN ('live','completed')` |
| `balls` | Append-only delivery log | `UNIQUE(match_id, seq)`, index on `(match_id, seq)` |
| `predictions` | Over bucket picks (`0-5`, `6-10`, `11+`) | `UNIQUE(match_id, user_id, innings, over_num)` |
| `chat_messages` | Moderated real-time chat history | Index on `(match_id, created_at)` |
| `innings_summaries` | Cached 3-bullet AI innings highlights | `PRIMARY KEY(match_id, innings)` |

---

## 6. Scaling Beyond a Single Node

- **Local 2-instance scaling (`G1`, no Docker)**: Run `npm run dev:pubsub`, `npm run dev:api` (`:4001`), and `npm run dev:api2` (`:4002`). Both API hubs subscribe to the shared Pub/Sub broker and fan out identically.
- **100,000 concurrent fans**: See [SCALE_PLAN.md](./SCALE_PLAN.md) for the bottleneck breakdown (WS sockets, reconnect storms, DB contention, LLM quotas) and upgrade path (stateless WS gateway fleet, Redis ring-buffer replay cache, Postgres primary/read replicas, global Redis rate limiting).
