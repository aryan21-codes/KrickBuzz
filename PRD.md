# Product Requirements Document (PRD): Krikbuzz Live

## 1. Overview
**Krikbuzz Live** is a real-time, mobile-first cricket match centre with AI-powered commentary, match Q&A, chat moderation, live over-by-over predictions, and a persistent leaderboard. Built for high-concurrency match moments, it guarantees sub-second score delivery over WebSockets, lossless catch-up replay for fans who drop network, and strictly data-grounded AI features.

### Goals
- **Sub-second live updates**: Every delivery reaches all connected fans of a match within `< 1s`.
- **Zero missed balls**: Reconnecting clients pass `since=<seq>` and receive every missed ball in order before live broadcasts resume.
- **Interactive match engagement**: Over-by-over run-bucket predictions, live leaderboard, and moderated real-time fan chat.
- **Grounded AI**: Non-blocking ball-by-ball commentary, data-grounded "Ask the match" Q&A (never fabricating stats), and automated chat abuse moderation.
- **Always-live demo**: A built-in ball simulator driving match `demo` (at least 1 ball every 3 seconds, looping forever).

---

## 2. User Roles & Authentication (M1)
- **Roles**: `fan` (default on signup) and `admin` (enforced server-side via JWT/Bearer token claims & middleware).
- **Auth Endpoints**:
  - `POST /api/auth/signup` `{ email, password, name }` → `201` `{ token, user: { id, email, name, role } }`
  - `POST /api/auth/login` `{ email, password }` → `200` `{ token, user: { id, email, name, role } }`
- **Security**:
  - Passwords hashed with `bcrypt` / `argon2`.
  - Bearer JWT tokens required for protected mutations (`predictions`, `chat`, `ask`, `simulate`).
  - `POST /api/matches/:id/simulate` strictly requires `role === 'admin'` (`403 Forbidden` otherwise).

---

## 3. Core Functional Requirements

### M2: Live Feed & Scoreboard
- Every delivery is persisted with a monotonically increasing integer `seq` per match (`1, 2, 3, ...`).
- **Scoreboard calculation** (exact to the ball):
  - Total `runs` (including extras: wides, no-balls, byes, leg-byes).
  - Total `wickets`.
  - `overs`: formatted as `completedOvers.ballsInCurrentOver` counting **legal deliveries only** (wides and no-balls do not increment legal ball count).
  - `runRate`: `runs / (legalBalls / 6)` (formatted to 2 decimal places, `0.00` when 0 legal balls).
- **Endpoints**:
  - `GET /api/health` → `{ "status": "ok" }`
  - `GET /api/matches` → list of matches with current scoreboard summary.
  - `GET /api/matches/:id/balls?since=<seq>` → `{ "balls": [...] }` containing all balls with `ball.seq > since`, ordered by `seq ASC`.

### M3: Real-Time WebSocket Hub & Reconnect Replay
- Endpoint: `WS /ws?matchId=<id>&since=<seq>`
- **Ball Payload**: Every ball message is JSON with `"type": "ball"` and an increasing integer `"seq"`, plus delivery details (innings, over, ballInOver, runs, extras, isLegal, wicket, batter, bowler, commentary, updated scoreboard).
- **Replay-before-live guarantee**:
  1. On connect, server reads `since` (default `0`).
  2. Server queries persisted balls where `matchId = id AND seq > since` ordered by `seq ASC`.
  3. Any live balls arriving during replay are buffered per-connection and deduplicated by `seq` so the client receives strictly ordered, gap-free, duplicate-free `seq` messages before transitioning to live fan-out.
- **Latency SLA**: Fan-out to 50+ concurrent clients in `< 1s`.

### M4: Predictions & Leaderboard
- Before an over starts, fans predict the runs bucket for that over: `0-5`, `6-10`, or `11+`.
- Endpoint: `POST /api/matches/:id/predictions` `{ innings, over, bucket }`.
- **Rules**:
  - **Locking**: Locked as soon as the first ball of `(innings, over)` is bowled (`400`/`409` if already started or completed).
  - **Uniqueness**: One prediction per fan per `(matchId, innings, over)` (enforced by DB unique constraint).
  - **Scoring** (evaluated automatically when the over completes):
    - Exact bucket match: **+10 points**
    - Adjacent bucket (`0-5` ↔ `6-10`, or `6-10` ↔ `11+`): **+3 points**
    - Non-adjacent (`0-5` vs `11+`): **0 points**
- **Leaderboard**: `GET /api/matches/:id/leaderboard` returns ranked fans by total points for the match.

### M5: Fan Chat, Rate Limiting & AI Moderation
- Real-time chat per match (broadcast over WebSocket `"type": "chat"`).
- Endpoint: `POST /api/matches/:id/chat` `{ text }`.
- **Rate Limit**: Maximum **5 messages per 10 seconds** per user (sliding window / Redis or in-memory store), returning `429 Too Many Requests` when exceeded.
- **AI Moderation**: Every chat message is checked by the LLM (with fast deterministic profanity/abuse pre-filter + LLM moderation). Abusive/toxic messages are blocked with **HTTP 422 Unprocessable Entity** and are not persisted or broadcast.

### M6: AI Features & Guardrails
1. **Ball-by-Ball Commentary (Non-blocking)**:
   - Generated asynchronously after the ball is persisted and broadcast over WebSocket so it **never blocks** the `< 1s` live ball fan-out.
   - Input is strictly the structured ball event + current batter/bowler/score. Once generated, commentary is persisted and pushed as an update (`"type": "commentary"` or attached to subsequent reads).
2. **"Ask the Match" Q&A**:
   - Endpoint: `POST /api/matches/:id/ask` `{ question }` → `{ "answer": "..." }`.
   - Server computes exact aggregated match stats from the database (top scorers, wicket-takers, run rate, extras, over-by-over breakdown, current partnership, etc.) and passes **only** those verified facts to the LLM.
   - System prompt enforces strict grounding: never invent numbers or players not in the data; explicitly refuse/state what cannot be answered from available match data.

### M7: Product Quality & Accessibility
- **Mobile-first responsive UI**: Bottom navigation or compact tabs on mobile (`390px`+), multi-column match centre layout on desktop.
- **States**: Explicit loading skeletons, empty states (no balls yet, no chat yet, no predictions), and inline error/offline banners with reconnect indicator.
- **Accessibility**: Semantic HTML landmarks, ARIA live regions (`aria-live="polite"`) for score updates, keyboard-navigable tabs/buttons/forms, visible focus rings, and WCAG AA contrast.

---

## 4. Good-to-Have & Bonus Features
- **G1 — Horizontal WS Scaling**: Pub/Sub fan-out (`match:<id>:events`) using Redis (`REDIS_URL`) or a lightweight local Node.js Pub/Sub broker (zero Docker required) so 2+ backend/WS instances fan out balls and chat seamlessly to clients connected to any instance.
- **G2 — AI Innings Summary**: When an innings ends, generate and store 3 AI highlights grounded in that innings' ball data, displayed in the UI and pushed over WS.
- **Bonus 1 — Push Notifications for Wickets**: Web Push / Notification API alerts when a wicket falls (opt-in toggle in UI).
- **Bonus 2 — Offline PWA Scorecard**: Service Worker + IndexedDB/localStorage cache of last known scorecard & ball feed so the app loads offline and shows the last synced state with an offline badge.
- **Bonus 3 — Voice "Ask the Match"**: Web Speech API (`SpeechRecognition`) microphone button in the Ask drawer/tab to dictate questions hands-free.

---

## 5. Always-Live Ball Simulator
- Match ID `demo` runs continuously in the background, emitting at least 1 ball every **3 seconds**, looping cleanly across innings/match resets (with a deterministic/realistic T20-style delivery generator).
- `POST /api/matches/:id/simulate` (Admin only) allows starting/stepping/triggering simulation events for testing and demos.

---

## 6. Deep-Dive Guarantees (Walkthrough Pillars)

### A. Lossless Reconnect & Missed-Ball Replay (`since=<seq>`)
To guarantee zero missed, duplicated, or out-of-order deliveries when a fan drops network or switches towers:
1. **Per-connection state machine**: `REPLAYING` → `LIVE`.
2. **Buffer-before-replay ordering**:
   - On `WS /ws?matchId=<id>&since=<lastSeq>`, the server **first** subscribes the socket to the live match channel and attaches a temporary `pendingLiveBuffer: BallEvent[]`.
   - **Then** the server queries persisted balls from SQLite: `SELECT * FROM balls WHERE matchId = ? AND seq > ? ORDER BY seq ASC`.
   - Server sends every replayed ball in strict `seq` order and tracks `lastSentSeq`.
   - Server drains `pendingLiveBuffer` sorted by `seq ASC`, skipping any event with `seq <= lastSentSeq` (eliminating race conditions and duplicates between replay query and live arrival).
   - Socket transitions to `LIVE`, forwarding future events strictly where `event.seq > lastSentSeq`.
3. **Edge cases handled**:
   - **Large gap (e.g., offline for 100 balls)**: Streamed in ordered chunks without dropping live events arriving during the drain.
   - **Client `since` ahead of server (e.g., simulator reset / `demo` loop)**: Server detects `since > maxSeq` and sends a `{ type: "reset", latestSeq }` message so the client resets cleanly to the new match cycle and fetches from `0`.
   - **Browser client resilience**: Persists `lastSeq` per `matchId` in memory + `localStorage`, deduplicates incoming balls by `seq`, and shows a live status pill (`Live • <1s`, `Reconnecting…`, `Catching up (+N balls)`).
   - **HTTP catch-up fallback**: `GET /api/matches/:id/balls?since=<seq>` uses the exact same ordered query.

### B. Zero-Hallucination AI Guardrails
- **Rule 1 — Single Source of Truth**: Every number (runs, wickets, legal balls, overs, run rate, batter runs/balls/SR, bowler overs/runs/wkts, extras, over summaries) is computed **deterministically in TypeScript** directly from stored `balls` rows. The LLM never does arithmetic.
- **Rule 2 — Strictly Grounded Context Window**: `POST /api/matches/:id/ask` passes only the computed JSON stats snapshot and recent balls to the LLM.
- **Rule 3 — Refusal Policy**: System prompt forbids inventing players, historical records, weather, pitch reports, venue details, or predictions. If a question cannot be answered from the snapshot, it explicitly replies: `"I can only answer from the stored match data, and I don't have that information."`
- **Rule 4 — Numeric Verification Post-Check**: Before returning an AI answer, a lightweight verifier checks every standalone integer/decimal in the response against the set of numbers present in the computed stats snapshot (allowing small structural words). If an unverified number appears, the server rejects/falls back to a deterministic grounded template answer.
- **Rule 5 — Non-blocking Commentary**: Ball commentary is generated **once per ball** (never per fan) on a background async task after the ball is persisted and broadcast over WS, using only that ball's event payload.

### C. Backup & Scaling Plan for 100,000 Concurrent Fans
**What breaks first at 100,000 fans:**
1. **Single Node.js process / WS socket fan-out** (file descriptors, RAM per socket, JSON serialization CPU 100,000× per ball).
2. **SQLite single-writer lock & reconnect storms** (10,000 fans reconnecting in the same second all firing `balls WHERE seq > ?`).
3. **LLM API rate limits & cost** if commentary or moderation isn't batched/queued/cached.
4. **In-memory rate limiting** failing consistency across multiple API instances.

**Mitigation / Scaling Blueprint:**
- **Tier 1 (1k–10k fans)**: PostgreSQL (read replicas for replay), Redis Pub/Sub (`match:<id>:events`), pre-serialize each ball JSON string **once** before writing to sockets, gzip/permessage-deflate tuned or disabled for tiny frames.
- **Tier 2 (10k–100k fans)**:
  - Horizontal WS Gateway fleet (e.g., 10–20 stateless nodes behind a Load Balancer with sticky-less `since=<seq>` reconnects + **jittered exponential backoff** on client reconnects to stop thundering herds).
  - **Hot ring-buffer cache in Redis** storing the last 300 balls per match (`ZADD`/`ZRANGEBYSCORE`), serving 99% of `since=<seq>` replays from RAM in `< 2ms` with zero DB load.
  - **Fan-out tree / CDN edge**: Edge WebSockets (Cloudflare Durable Objects) or hierarchical pub/sub relays so the origin emits 1 message to 20 relays, each serving 5,000 fans.
  - **AI Decoupling**: Commentary runs **once per ball** via a queue (not per fan). Chat moderation uses a fast local pre-filter + batched/async fallback so chat never stalls the live score path.
  - **Contract Tests**: Automated test suite verifying every required endpoint, auth/role enforcement, WS replay (`since`), prediction locking/scoring, chat rate limit & 422 moderation, and AI grounding.
