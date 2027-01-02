# PulseBook

Multi-role clinic and telehealth scheduling platform built with **TypeScript, Express 5, MongoDB 8 (replica set), Redis/Memurai, BullMQ, Socket.io, React 19, Vite 8, and Tailwind CSS v4**.

PulseBook focuses on **correctness under contention and failure**: 100 patients racing for the same slot yield strictly `1 × 201` and `99 × 409`, retried writes execute once, overdue holds expire even when jobs are lost, DST transitions never produce phantom or duplicate times, and every state transition is audited atomically.

---

## Architecture

```mermaid
flowchart LR
  UI["React 19 SPA (Vercel / Vite)"] -->|"REST /api/v1 (first-party proxy)"| API["Express 5 API (backend/src/app.ts)"]
  UI <-->|"Socket.io + JWT handshake"| WS["Socket.io Server (Redis adapter)"]
  API --> MW["Request ID · Pino · Helmet · CORS · Rate Limit · Auth · Zod · Idempotency"]
  MW --> SVC["Services & Repositories"]
  SVC --> M[("MongoDB 8 Replica Set (source of truth)")]
  API --> R[("Redis / Memurai (noeviction)")]
  SVC -->|"after commit"| W["BullMQ Workers (hold-expiry · reminders · sweeper)"]
  W --> M
  W --> MAIL["Nodemailer (Ethereal dev / SMTP / in-memory test)"]
  SVC -->|"after commit"| WS
  W -->|"after commit"| WS
  WS <-->|"pub/sub"| R
```

One Node.js process runs the HTTP API, Socket.io server, and BullMQ workers by default. `@socket.io/redis-adapter` is enabled so scaling to multiple API instances works without losing room broadcasts.

---

## Core Engineering Guarantees

| Guarantee | Enforced By |
|---|---|
| No two active bookings share `(doctorId, startTime)` | Partial unique index `uniq_active_doctor_slot` (`status ∈ {HELD, CONFIRMED}`) |
| No two active bookings overlap in time | Per-doctor `bookingSeq` write guard + overlap query inside a `snapshot`/`majority` MongoDB transaction |
| Contended requests fail fast | Redis `SET NX EX` slot lock + owner-checked Lua compare-and-delete |
| Retried writes execute once | `Idempotency-Key` UUID middleware (owner-checked Lua) + booking-level crash recovery (`holdIdempotencyKey` / `confirmIdempotencyKey`) |
| Holds never block slots past expiry | Three independent paths calling idempotent `expireHold()`: BullMQ delayed job (`DelayedError` re-delay if early), 60 s maintenance sweeper, and lazy expiry inside `holdBooking` |
| Every state change is audited atomically | Immutable `AuditLog` written inside the same transaction (Mongoose `pre` hooks block update/delete) |
| DST- and timezone-safe slot generation | All instants stored in UTC; rules anchored in the doctor's IANA timezone with explicit earliest-offset pick on fall-back (`luxon`) |

### Double-Booking Protection (4 Defense-in-Depth Layers)

Redis is strictly an **optimization** for fast failure; **MongoDB is the source of truth**. Correctness holds even if the Redis lock is bypassed.

1. **Redis Slot Lock (`SET NX EX`):** Acquires `{prefix}lock:slot:{doctorId}:{startTimeISO}` with the caller's `userId` and TTL `HOLD_TTL_SECONDS` (default `300 s`). Contended requests immediately return `409 SLOT_LOCKED` without querying MongoDB. Release always uses compare-and-delete Lua so a slow request can never delete another owner's lock.
2. **Per-Doctor Write Guard (`bookingSeq`):** Inside `session.withTransaction()` (`readConcern: 'snapshot'`, `writeConcern: 'majority'`), `DoctorProfile.findOneAndUpdate({ userId: doctorId, verificationStatus: 'VERIFIED' }, { $inc: { bookingSeq: 1 } })` serializes concurrent bookings and schedule edits for the same doctor. MongoDB automatically retries write conflicts on a fresh snapshot.
3. **Overlap Query:** Inside that same transaction, PulseBook lazily expires overlapping overdue holds, verifies the requested `startTime` matches a generated slot, and checks for any active booking satisfying `startTime < newEnd && endTime > newStart`. Any match returns `409 SLOT_UNAVAILABLE`.
4. **Partial Unique Index:** `uniq_active_doctor_slot` on `{ doctorId: 1, startTime: 1 }` filtered to `status: { $in: ['HELD', 'CONFIRMED'] }` enforces uniqueness at the storage engine layer. Cancelled and expired rows are retained for audit history and metrics without blocking future bookings.

All side effects (BullMQ job enqueue/removal, Socket.io broadcasts, lock release) happen **after commit**, never inside the transaction callback.

---

## Booking State Machine

```mermaid
stateDiagram-v2
  [*] --> HELD: Patient holds slot (POST /bookings/hold)
  HELD --> CONFIRMED: Patient confirms before holdExpiresAt
  HELD --> EXPIRED: Delayed job / sweeper / lazy expiry (holdExpiresAt <= now)
  HELD --> CANCELLED: Patient (owner) or Admin
  CONFIRMED --> CANCELLED: Patient (before cancellation cutoff) or Admin (with reason)
  CONFIRMED --> COMPLETED: Assigned Doctor (after slot endTime)
  CONFIRMED --> NO_SHOW: Assigned Doctor (after slot endTime)
  EXPIRED --> [*]
  CANCELLED --> [*]
  COMPLETED --> [*]
  NO_SHOW --> [*]
```

`confirmBooking` requires `status: 'HELD'` **and** `holdExpiresAt > now`; `expireHold` requires `status: 'HELD'` **and** `holdExpiresAt <= now`. The two filters partition time strictly, so a simultaneous race has exactly one winner.

---

## Measured Benchmarks

All figures below were measured locally and are recorded in full in [docs/benchmarks.md](docs/benchmarks.md).

- **Machine:** `Windows_NT 10.0.26300` (Windows 11 x64), `12th Gen Intel(R) Core(TM) i5-1235U` (12 logical cores), `7.7 GB RAM`
- **Versions:** Node `v26.15.0`, MongoDB `8.0.40` (single-node replica set `rs0`), Memurai `8.2.3` (`redis_version: 8.2.13`, `noeviction`), k6 `v2.4.0`
- **Isolation:** Dedicated `pulsebook_load` (`pb:load:`, port `4020`, rate limits raised via load-test env config only with middleware kept active) and `pulsebook_bench` databases; `localGuard.ts` refuses non-local URIs.

### 100-VU Simultaneous Hold Race (`load-tests/hold-race.js`)

| Batch / Run | `201` Created | `409` Conflict | Other | Duplicates / Overlaps | `p(95)` | Threshold Exit |
|---|---|---|---|---|---|---|
| Initial un-warmed — Cold Run 1 | 1 | 99 | 0 | 0 / 0 | `577.21 ms` | `99` (cold JIT / Lua / pool) |
| Initial un-warmed — Run 2 | 1 | 99 | 0 | 0 / 0 | `205.90 ms` | `0` (pass) |
| Initial un-warmed — Run 3 | 1 | 99 | 0 | 0 / 0 | `173.39 ms` | `0` (pass) |
| Warmed — Run 1 | 1 | 99 | 0 | 0 / 0 | `205.44 ms` | `0` (pass) |
| Warmed — Run 2 | 1 | 99 | 0 | 0 / 0 | `148.33 ms` | `0` (pass) |
| Warmed — Run 3 | 1 | 99 | 0 | 0 / 0 | `231.93 ms` | `0` (pass) |

### Slot Discovery (`load-tests/slot-discovery.js`)

- **Scenario:** `10 VUs` for `15 s`, 7-day range (`GET /api/v1/doctors/:doctorId/slots`)
- **Dataset:** `pulsebook_load` — 1 verified doctor (47 slots/day), 100 patients, **1 active `HELD` booking** (100k-booking query selectivity is measured separately below)
- **Result:** `1,174` requests (`77.73 req/s`), `0.00%` failed, `2,348/2,348` checks passed, **`p(95) = 101.62 ms`** (`avg = 26.76 ms`, `med = 9.70 ms`, `max = 362.90 ms`)

### Hot Query Plans (`npm run bench:explain` on `pulsebook_bench`)

Dataset: **100,000 bookings** + **20,000 `AuditLog` documents**. Gate fails on any `COLLSCAN` or ratio `> 1.5`.

| Hot Query | Index Used | `COLLSCAN` | Docs Examined / Returned | Ratio | Time |
|---|---|---|---|---|---|
| Doctor active bookings in range | `uniq_active_doctor_slot` | No | `15 / 15` | `1.00` | `2 ms` |
| Patient history page | `patient_history` | No | `20 / 20` | `1.00` | `0 ms` |
| Overdue holds | `overdue_holds` | No | `50 / 50` | `1.00` | `0 ms` |
| Admin audit log page | `audit_created` | No | `20 / 20` | `1.00` | `0 ms` |

---

## Local Setup

### Prerequisites
- Node.js `26` (see `.nvmrc`) and npm `11+`
- MongoDB `8.0` running as a replica set (`rs0`)
- Redis `7.4+` (or Memurai Developer on Windows) configured with `maxmemory-policy noeviction`

### 1. Environment variables

```bash
cp .env.example .env
```

Edit `.env` and set at least `JWT_ACCESS_SECRET` (32+ random characters) and `SEED_ADMIN_PASSWORD` (10+ characters). Never commit `.env`.

### 2A. Without Docker (Windows native services)

1. **Memurai Developer:** Install via `winget install Memurai.MemuraiDeveloper`. Verify:
   - `memurai-cli ping` → `PONG`
   - `memurai-cli config get maxmemory-policy` → `noeviction`
2. **MongoDB Community Server 8.0 + `mongosh`:** Enable replication in `mongod.cfg`:
   ```yaml
   replication:
     replSetName: rs0
   ```
   Restart the MongoDB service, then initialize once:
   ```powershell
   mongosh --eval "rs.initiate({_id:'rs0',members:[{_id:0,host:'localhost:27017'}]})"
   ```
   Verify with `mongosh --quiet --eval "rs.status().ok"` → `1`.

### 2B. With Docker (CI / Linux / macOS)

> `docker-compose.yml` is used on the GitHub Actions CI runner (not required for local Windows development).

```bash
docker compose up -d --wait
```

### 3. Install, index, seed, and start

```bash
npm ci
npm run db:indexes
npm run seed:admin

# Terminal 1 — backend API, Socket.io & BullMQ workers (http://localhost:4000)
npm run dev

# Terminal 2 — React SPA with Vite /api proxy (http://localhost:5173)
npm run dev:frontend
```

---

## Common Scripts

| Script | Purpose |
|---|---|
| `npm run lint` | ESLint 10 flat config (strict type-checked rules, `no-console: error`) |
| `npm run typecheck` | TypeScript check for both `backend` and `frontend` |
| `npm test` | Backend unit (`vitest`), backend integration (real MongoDB + Redis), and frontend unit tests |
| `npm run test:e2e` | Playwright Chromium E2E tests (1 worker, isolated `pulsebook_e2e_test`, `HOLD_TTL_SECONDS=4`) |
| `npm run build` | Compiles backend (`dist/src/server.js`) and builds frontend bundle (`frontend/dist`) |
| `npm run db:indexes` | Creates/syncs all Mongoose indexes (`autoIndex` is off outside dev) |
| `npm run seed:admin` | Idempotently seeds the initial `ADMIN` account from env vars |
| `npm run verify:duplicates` | Checks active bookings for exact duplicates or time overlaps; exits non-zero if found |
| `npm run seed:load` / `npm run start:load` | Isolated `pulsebook_load` seed and load-test server (refuses non-local URIs) |
| `npm run bench:explain` | Seeds 100k bookings in `pulsebook_bench` and asserts index-backed `.explain('executionStats')` |

---

## Key Trade-Offs & Design Decisions

- **Fail-closed Redis on writes (`503`):** If Redis is unavailable during booking writes, requests fail closed instead of silently skipping idempotency checks.
- **No transactional outbox yet:** Jobs and socket events fire after MongoDB commit; if enqueue fails right after commit, the 60 s sweeper and lazy expiry reconcile holds safely.
- **Opaque hashed refresh tokens + in-memory access tokens:** Protects against XSS token theft in `localStorage` and supports instant server-side revocation and reuse detection across token families (serialized across browser tabs with the Web Locks API).
- **Single-process default:** Running API, Socket.io, and BullMQ workers in one Node process simplifies deployment and keeps memory light; `@socket.io/redis-adapter` keeps horizontal scale-out straightforward later.
- **Deferred by design:** Per-patient cap on concurrent holds, patient self-overlap checks, password reset/email verification, payments, video rooms, and a transactional outbox.

---

## Deployment & CI

- **CI:** [.github/workflows/ci.yml](.github/workflows/ci.yml) runs `npm ci`, `npm run lint`, `npm run typecheck`, `docker compose up -d --wait`, `npm run db:indexes`, `npm test`, and `npm run build` using Node from `.nvmrc`.
- **Deployment Guide:** See [docs/deployment.md](docs/deployment.md) for MongoDB Atlas, Upstash Redis (`noeviction` and BullMQ command quota notes), Render/Railway (including free-tier sleep & SMTP port blocks), Vercel `/api/*` rewrite, direct `VITE_SOCKET_URL`, `TRUST_PROXY`, and smoke testing.
