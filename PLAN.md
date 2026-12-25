# Execution Plan: Krikbuzz Live

## Tech Stack Selection
- **Frontend**: Next.js (App Router, TypeScript) + Tailwind CSS + PWA Service Worker (mobile-first, responsive, accessible).
- **Backend API & WebSocket Hub**: Node.js + TypeScript + Fastify (or Express) + `ws` (native WebSockets for minimal overhead and deterministic `since=<seq>` replay).
- **Database**: SQLite (via Node.js 22 built-in `node:sqlite` / `better-sqlite3` in WAL mode) — zero Docker or external DB service required, with full ACID transactions, unique constraints on `(matchId, seq)` and `(matchId, userId, innings, over)`, and ordered `seq` ball queries. (Clean repository interface so Postgres can be swapped in via `DATABASE_URL` if deployed later.)
- **Pub/Sub & Rate Limiting**: Built-in lightweight Node.js Pub/Sub broker (with optional `REDIS_URL` via `ioredis` when Redis is available) for cross-instance WebSocket fan-out across 2+ API instances (G1), plus sliding-window chat rate limiting (M5).
- **AI Provider**: Gemini API (with clean provider abstraction supporting Groq/OpenRouter fallback and deterministic offline fallback for tests).
- **Testing**: Vitest / Jest + Supertest + `ws` client for unit, integration, contract, and 50-client fan-out/latency benchmarks.

---

## Phase 1: Design & Architecture (Current Phase)
1. **PRD & Plan**: Finalize `PRD.md` and `PLAN.md` (Done).
2. **Stitch UI/UX Designs**:
   - Create a Stitch project for **Krikbuzz Live**.
   - Generate mobile-first (`390x844`) and desktop (`1440x900`) designs covering:
     1. **Live Match Centre** (Sticky scoreboard, live ball-by-ball feed with AI commentary, connection status pill).
     2. **Predictions & Leaderboard** (Next-over bucket selector `0-5`, `6-10`, `11+`, lock countdown/state, live points table).
     3. **Fan Chat & Ask the Match** (Real-time chat with moderation feedback, grounded AI Q&A with voice input button).
     4. **Auth & Admin Simulator** (Sign-in/Sign-up modal/screen and Admin control bar).
   - Preview and review designs with the user before writing application code.

---

## Phase 2: Project Scaffolding & Database Schema
1. Initialize monorepo/workspace structure (100% native Node.js, no Docker required):
   - `apps/web` (Next.js frontend)
   - `apps/api` (Node.js + TypeScript API & WS server)
   - `apps/pubsub` (Lightweight Node.js Pub/Sub broker for G1 multi-instance WS scaling without Docker)
2. Define SQLite schema (WAL mode, `data/krikbuzz.db`):
   - `users` (`id`, `email`, `passwordHash`, `name`, `role`, `createdAt`)
   - `matches` (`id`, `title`, `teamA`, `teamB`, `status`, `currentInnings`, `targetRuns`, `createdAt`)
   - `balls` (`id`, `matchId`, `seq`, `innings`, `over`, `ballInOver`, `isLegal`, `runs`, `extras`, `extraType`, `isWicket`, `wicketType`, `batter`, `nonStriker`, `bowler`, `commentary`, `createdAt`) — unique `(matchId, seq)`
   - `predictions` (`id`, `matchId`, `userId`, `innings`, `over`, `bucket`, `points`, `status`, `createdAt`) — unique `(matchId, userId, innings, over)`
   - `chat_messages` (`id`, `matchId`, `userId`, `userName`, `text`, `createdAt`)
   - `innings_summaries` (`id`, `matchId`, `innings`, `highlightsJson`, `createdAt`)

---

## Phase 3: Core Backend API & WebSocket Hub (M1–M3, G1)
1. **Auth & RBAC (M1)**: Signup, login, JWT Bearer middleware, `requireRole('admin')`. Seed demo admin & fan accounts.
2. **Match & Scoreboard Service (M2)**:
   - Pure, unit-tested `computeScoreboard(balls)` calculating runs, wickets, legal overs (`X.Y`), run rate, batter/bowler stats.
   - `GET /api/health`, `GET /api/matches`, `GET /api/matches/:id/balls?since=<seq>`.
3. **WebSocket Hub & Replay (M3 + G1)**:
   - `WS /ws?matchId=<id>&since=<seq>` with per-socket replay buffer + deduplication so missed balls are delivered in strict `seq` order before live balls.
   - Pub/Sub publisher/subscriber (built-in Node.js broker or Redis via `REDIS_URL`) so multiple API instances (`PORT=4001`, `PORT=4002`) fan out identically.
4. **Always-Live Ball Simulator**:
   - Background loop for match `demo` emitting a ball every `2.5s–3s`, resetting cleanly at match end.
   - `POST /api/matches/:id/simulate` (admin only) to trigger/control simulation.

---

## Phase 4: Predictions, Chat & AI Features (M4–M6, G2)
1. **Predictions & Leaderboard (M4)**:
   - `POST /api/matches/:id/predictions` with over-start lock check and unique constraint.
   - Automatic scoring hook when an over's 6th legal ball completes (`+10` exact, `+3` adjacent) + WS leaderboard update.
   - `GET /api/matches/:id/leaderboard`.
2. **Fan Chat & Moderation (M5)**:
   - `POST /api/matches/:id/chat` with sliding-window rate limit (5 msgs / 10s → `429`).
   - Fast abuse pre-check + LLM moderation returning `422` on abusive content; otherwise persist & broadcast.
3. **AI Commentary, Ask the Match & Innings Summary (M6 + G2)**:
   - Non-blocking async commentary worker triggered after ball broadcast; updates DB & emits `commentary` WS event.
   - `POST /api/matches/:id/ask` building a verified stats snapshot from DB and enforcing strict anti-hallucination prompt rules.
   - Innings-end hook generating 3 AI highlights (G2).

---

## Phase 5: Frontend Implementation (M7 + Bonus)
1. Implement Stitch-approved UI in Next.js + Tailwind CSS:
   - Mobile-first layout with sticky scoreboard, live feed, predictions, leaderboard, chat, and "Ask the Match".
   - Resilient WS client tracking `lastSeq` in memory + `localStorage`, auto-reconnecting with `?since=<lastSeq>`.
   - Loading, empty, error, and offline states; keyboard navigation & ARIA live regions.
2. **Bonus Features**:
   - PWA manifest + Service Worker for offline scorecard view.
   - Browser Push / Notification opt-in for wickets.
   - Web Speech API voice input for "Ask the Match".

---

## Critical Engineering Focus Areas (Walkthrough Pillars)
1. **Bulletproof Reconnect Replay (`since=<seq>`)**: Subscribe-first + per-socket `pendingLiveBuffer` + `lastSentSeq` deduplication + reset detection (`since > maxSeq`), tested with simulated mid-stream disconnects and burst balls.
2. **Zero-Hallucination AI**: Deterministic stats engine computes all numbers from DB; LLM receives only that JSON snapshot; post-generation numeric verifier rejects any fabricated number and falls back to deterministic grounded text.
3. **100,000-Fan Scaling Backup Plan**: Dedicated `SCALE_PLAN.md` + `README.md` section detailing what breaks first (WS sockets/CPU, reconnect storms, DB lock, LLM quotas) and the exact path to 100k concurrent fans (pre-serialized frames, Redis hot ring-buffer replay, jittered reconnect backoff, WS gateway fleet).

---

## Phase 6: Testing, Documentation & Walkthrough Prep
1. **Unit Tests**: Scoreboard math, prediction scoring (`10`/`3`/`0`), over locking, replay deduplication.
2. **Contract & Load Tests**: Automated suite testing all required HTTP & WS contracts + 50 concurrent WS clients verifying `< 1s` delivery and reconnect replay.
3. **Documentation**: `README.md` with setup, architecture diagram, API docs, and "100,000 fans bottleneck analysis".
