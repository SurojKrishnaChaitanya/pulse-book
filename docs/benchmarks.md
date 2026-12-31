# PulseBook — Phase 6 Load Tests & Query Benchmarks

All figures below were **actually measured** on the local environment described below. No numbers are estimated or extrapolated.

---

## 1. Environment & Machine Specs

| Field | Value |
|---|---|
| Date measured | 2027-01-01 |
| OS | `Windows_NT 10.0.26300` (Windows 11 Home Single Language x64) |
| CPU | 12th Gen Intel(R) Core(TM) i5-1235U (12 logical cores) |
| RAM | 7.7 GB |
| Node.js / npm | `v26.15.0` / `11.21.3` |
| MongoDB | `8.0.40` (local native single-node replica set `rs0`) |
| Redis (Memurai) | `8.2.3` (`redis_version: 8.2.13`, `maxmemory-policy: noeviction`) |
| k6 | `v2.4.0` (`D:\k6\k6.exe`, `go1.26.11`, `windows/amd64`) |
| Load-test server | `backend/scripts/load-server.ts` on `http://127.0.0.1:4020`, DB `pulsebook_load`, Redis prefix `pb:load:` |
| Rate limits during load test | Raised via load-test env config only (`global: 5000`, `auth: 1000`, `booking: 1000` / 60s); middleware kept active |

> Isolation guarantee: `backend/scripts/localGuard.ts` refuses `mongodb+srv://` and any host outside `localhost`, `127.0.0.1`, `::1`, or `[::1]`. Development (`pulsebook`), unit/integration (`pulsebook_test`), and E2E (`pulsebook_e2e_test`) databases were not touched.

---

## 2. Hold-Race Benchmark (`load-tests/hold-race.js`)

- **Scenario:** `per-vu-iterations`, **100 VUs**, **1 iteration each**, synchronized release at `setup().startAt = Date.now() + 2000`.
- **Dataset per run:** Fresh `npm run seed:load` into `pulsebook_load` — **1 verified UTC doctor** (daily `00:00–23:30`, 30 min slots), **100 patients** (unique HS256 access tokens + `crypto.randomUUID()` `Idempotency-Key`), **0 bookings** before the burst.
- **Thresholds:** `hold_created == 1`, `hold_conflict == 99`, `hold_unexpected == 0`, `http_req_duration p(95) < 500 ms`.
- **Post-run integrity check:** `VERIFY_MONGODB_URI=mongodb://localhost:27017/pulsebook_load?replicaSet=rs0 npm run verify:duplicates`.

### A. Initial un-warmed batch (cold server startup)

| Run | `201` Created | `409` Conflict | Other | `p(95)` | `avg` | `min` | `med` | `max` | Duplicates / Overlaps | Threshold Exit |
|---|---|---|---|---|---|---|---|---|---|---|
| Cold Run 1 | 1 | 99 | 0 | **577.21 ms** | 456.45 ms | 254.13 ms | 487.91 ms | 661.96 ms | 0 / 0 | `99` (`p(95)` missed) |
| Run 2 | 1 | 99 | 0 | **205.90 ms** | 157.10 ms | 124.89 ms | 146.15 ms | 245.16 ms | 0 / 0 | `0` (pass) |
| Run 3 | 1 | 99 | 0 | **173.39 ms** | 145.77 ms | 116.87 ms | 139.67 ms | 216.27 ms | 0 / 0 | `0` (pass) |

**Root cause of Cold Run 1 (`577.21 ms`):** The load server had only served `GET /ready` before 100 concurrent `POST /api/v1/bookings/hold` requests arrived simultaneously. Lazy initialization — V8 JIT compilation of route/Zod/JWT/booking code paths, Redis Lua script loading (`rate-limit-redis`, `idempotency.service.ts`, `lock.service.ts`), and opening the initial MongoDB connection pool — shifted the *entire* latency distribution upward (`min` was `254.13 ms` vs `116–124 ms` on subsequent runs). Correctness remained exact (`1 × 201`, `99 × 409`, `0` duplicates).

### B. Three consecutive warmed runs (after 1 read-only `GET /api/v1/doctors` + 1 uncounted warm-up race)

| Run | `201` Created | `409` Conflict | Other | `p(95)` | `avg` | `min` | `med` | `max` | Duplicates / Overlaps | Threshold Exit |
|---|---|---|---|---|---|---|---|---|---|---|
| Warmed Run 1 | 1 | 99 | 0 | **205.44 ms** | 140.83 ms | 68.23 ms | 192.92 ms | 254.84 ms | 0 / 0 | `0` (pass) |
| Warmed Run 2 | 1 | 99 | 0 | **148.33 ms** | 116.26 ms | 92.73 ms | 105.43 ms | 195.37 ms | 0 / 0 | `0` (pass) |
| Warmed Run 3 | 1 | 99 | 0 | **231.93 ms** | 170.37 ms | 123.01 ms | 144.89 ms | 279.60 ms | 0 / 0 | `0` (pass) |

---

## 3. Slot Discovery Benchmark (`load-tests/slot-discovery.js`)

- **Scenario:** `constant-vus`, **10 VUs**, **15s** duration, `sleep(0.1)` per iteration, `GET /api/v1/doctors/:doctorId/slots?from&to` (**7-day range**).
- **Dataset:** `pulsebook_load` state after Hold-Race Run 3 — **1 verified doctor** (daily `00:00–23:30`, 30 min slots = 47 slots/day), **100 patients**, **1 active `HELD` booking**.
  - *Honest note on dataset size:* This k6 slot-discovery run measured `pulsebook_load` (1 active booking), **not** 100,000 bookings. The 100k-booking query plan and index selectivity proof is measured separately in Section 4 (`bench:explain` on `pulsebook_bench`).
- **Thresholds:** `http_req_failed rate == 0`, `http_req_duration p(95) < 250 ms`.

| Metric | Measured Value | Target | Result |
|---|---|---|---|
| Requests completed | 1,174 (`77.73 req/s`) | — | — |
| Checks passed (`200` + `data.slots` array) | 2,348 / 2,348 (`100%`) | `100%` | Pass |
| Failed requests | `0.00%` (0 / 1,174) | `0%` | Pass |
| `http_req_duration` `p(95)` | **101.62 ms** | `< 250 ms` | Pass |
| `http_req_duration` `avg / min / med / max` | `26.76 / 2.73 / 9.70 / 362.90 ms` | — | — |
| `p(90)` | `61.54 ms` | — | — |
| Data received / sent | `42 MB` (`2.7 MB/s`) / `470 kB` (`31 kB/s`) | — | — |

---

## 4. Query Plan Benchmarks (`npm run bench:explain`)

- **Database:** `pulsebook_bench`
- **Dataset:** **100,000 bookings** (10 doctors, 100 patients; mix of `COMPLETED`, `CANCELLED`, `EXPIRED`, `NO_SHOW`, 150 future `CONFIRMED`, 50 overdue `HELD`) + **20,000 `AuditLog` documents**.
- **Failure gate:** Exits non-zero on any `COLLSCAN` stage or `totalDocsExamined / max(1, nReturned) > 1.5`.

| Hot Query | Index Used | `COLLSCAN`? | Keys Examined | Docs Examined | Returned | Ratio | Time | Result |
|---|---|---|---|---|---|---|---|---|
| Doctor active bookings in range | `uniq_active_doctor_slot` | No | 15 | 15 | 15 | **1.00** | `2 ms` | Pass |
| Patient history page | `patient_history` | No | 20 | 20 | 20 | **1.00** | `0 ms` | Pass |
| Overdue holds | `overdue_holds` | No | 50 | 50 | 50 | **1.00** | `0 ms` | Pass |
| Admin audit log page | `audit_created` | No | 20 | 20 | 20 | **1.00** | `0 ms` | Pass |

All 4 hot queries execute as index-backed point/range scans with **0 collection scans** and exact **1.00** examined-to-returned ratio.
