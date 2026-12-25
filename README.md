# Krikbuzz Live

Real-time, mobile-first cricket match centre with sub-second WebSocket fan-out, lossless reconnect replay (`since=<seq>`), over-by-over predictions, live leaderboard, moderated fan chat, and strictly grounded AI commentary & "Ask the Match" Q&A.

**Zero Docker required** — runs natively on Node.js 22 with built-in SQLite (`node:sqlite`, WAL mode) and a lightweight Node.js Pub/Sub broker.

## Quick Start (Windows / macOS / Linux)

1. **Install dependencies** (one command at the repo root):
   ```bash
   npm install
   ```
2. **Start the API + WebSocket Hub + Always-Live `demo` Simulator**:
   ```bash
   npm run dev:api
   ```
   - API: `http://localhost:4001`
   - WebSocket: `ws://localhost:4001/ws?matchId=demo&since=0`
3. **Start the Web Client**:
   ```bash
   npm run dev:web
   ```
   - Open `http://localhost:3000`

### Seeded Accounts
- **Fan**: `rohit@krikbuzz.live` / `fan12345`
- **Admin**: `admin@krikbuzz.live` / `admin123` (can trigger `POST /api/matches/:id/simulate`)

### Optional: Live Gemini AI
Copy `.env.example` to `.env` and set `GEMINI_API_KEY`. Without a key, the app uses a deterministic, strictly data-grounded offline engine for commentary, chat moderation, "Ask the Match" (with refusal for out-of-scope questions), and innings summaries.

### Optional: Run 2 WS Instances with Pub/Sub Scaling (G1, No Docker)
1. Terminal 1: `npm run dev:pubsub`
2. Terminal 2: `npm run dev:api` (port `4001`, drives `demo` simulator)
3. Terminal 3: `npm run dev:api2` (port `4002`, follower instance synced via Pub/Sub)

## Tests & 50-Client Benchmark

- **Unit & Contract Tests** (M1–M6, replay order, prediction locking/scoring, chat 422/429, AI grounding):
  ```bash
  npm test
  ```
- **50-Client `< 1s` Live Fan-Out Benchmark** (with `dev:api` running):
  ```bash
  npm run bench:ws
  ```

## Key Docs
- [PRD.md](./PRD.md) — Requirements, contracts, replay state machine, and AI guardrails
- [PLAN.md](./PLAN.md) — Execution plan
- [architecture.md](./architecture.md) — System architecture, WS replay sequence, AI pipeline, and DB schema
- [SCALE_PLAN.md](./SCALE_PLAN.md) — What breaks first at 100,000 concurrent fans and mitigation blueprint
