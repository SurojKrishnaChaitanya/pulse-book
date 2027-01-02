# PulseBook — Codebase & Interview Walkthrough

This guide covers every **completed** phase of PulseBook (**Phase 1 through Phase 7**). Everything described as built has been verified directly against the current source files and test suite. (Human GitHub Actions run and live cloud deployment remain manual steps.)

> Note: On disk, the technical specification file is currently named `Project (1).md` (referenced as `Project.md` in `PLAN.md` and `build.md`).

---

## 1. Overview

PulseBook is a multi-role clinic and telehealth appointment-booking backend built with TypeScript, Express 5, MongoDB 8 (single-node replica set `rs0`), and Redis-compatible storage (Memurai locally on Windows).

The core engineering problem is **correctness under contention and failure**:
- Multiple patients try to book the exact same scarce slot at the same time.
- Networks retry write requests (creating duplicate requests).
- Doctors edit weekly schedules or add day-off overrides while patients are browsing or booking.
- Timezones and Daylight Saving Time (DST) shift clocks forward (skipping hours) and backward (repeating hours).
- Redis can become unavailable, or a request can crash between writing to MongoDB and caching its response in Redis.

### Architecture (what exists right now vs. planned)

```mermaid
flowchart LR
  C["REST Clients / Supertest"] -->|"HTTP /api/v1"| API["Express 5 App (backend/src/app.ts)"]
  C2["Socket.io Clients"] <-->|"WebSocket + JWT Auth"| WS["Socket.io Server (backend/src/sockets/io.ts)"]
  API --> MW["Request ID, Pino, Helmet, CORS, Rate Limit, Auth, Zod"]
  MW --> SVC["Services (auth, doctor, availability, slot, booking, admin, idempotency, lock, audit, notification)"]
  SVC --> REPO["Repositories (*.repository.ts)"]
  REPO --> M[("MongoDB 8 Replica Set rs0")]
  API --> R[("Redis / Memurai: rate limits, slot locks, idempotency, BullMQ, Socket.io adapter")]
  SVC -->|"enqueue/remove jobs"| W["BullMQ Workers: hold-expiry, reminders, maintenance sweeper"]
  W --> M
  W --> MAIL["Nodemailer (Ethereal in dev, in-memory in tests)"]
  SVC -->|"after commit"| WS
  W -->|"after commit"| WS
  WS <-->|"pub/sub adapter"| R
  FE["React 19 + Vite SPA (frontend/src/)"] -->|"HTTP /api/v1 (Vite proxy in dev)"| API
  FE <-->|"Socket.io + access token"| WS
```

### What is built so far

| Phase | Status | Built in code today |
|---|---|---|
| **Phase 1**: Foundation, Auth & RBAC | Completed & signed off | npm workspaces, strict TypeScript (`~6.0`), ESLint 10, Prettier, Zod env validation, `app.ts` / `server.ts` split with graceful shutdown, Pino logging + `x-request-id`, `AppError` + standard response envelope, `/health` & `/ready`, Helmet, CORS, Redis-backed rate limiting, `User` / `RefreshToken` / `DoctorProfile` / `AuditLog` models, register/login/refresh/logout/me, refresh rotation + reuse detection, RBAC (`authenticate` & `requireRole`), `db:indexes`, `seed:admin`, Vitest setup with real MongoDB/Redis isolation. |
| **Phase 2**: Doctor Profiles, Availability & Slot Engine | Completed & signed off | `AvailabilityRule`, `ScheduleOverride`, and `Booking` (read path + all 6 indexes) models, doctor profile read/update, admin doctor list + audited verification, availability rule CRUD serialized by `bookingSeq` with overlap rejection, schedule override CRUD with `conflictingBookings` reporting, pure Luxon DST-safe `slotEngine.ts`, doctor discovery & `GET /doctors/:doctorId/slots`. |
| **Phase 3**: High-Concurrency Booking Core | Completed & signed off | Redis slot lock (`SET NX EX` + compare-and-delete Lua), Redis-backed idempotency service + booking-level crash recovery, pure `bookingStateMachine.ts`, transactional `hold`/`confirm`/`cancel`/`complete`/`no-show`/`expireHold` with `bookingSeq` guard and lazy expiry, role-scoped booking queries, admin audit log & metrics endpoints, `verify:duplicates` script. |
| **Phase 4**: Background Workers & Real-Time Sync | Completed & signed off | BullMQ queues (`hold-expiry`, `reminders`, `maintenance` sweeper via `upsertJobScheduler`), all 3 workers with retries/backoff and graceful shutdown, Nodemailer transport (Ethereal in dev, in-memory in tests), Socket.io server with JWT handshake auth, room validation (max 10 rooms), `@socket.io/redis-adapter`, real `createSocketEventPublisher` and `createBullJobScheduler` wired into `server.ts`. |
| **Phase 5**: React Frontend & Playwright E2E | Completed & signed off | React 19 + Vite 8 + React Router 8 + TanStack Query 5 + Tailwind v4 SPA with in-memory access token, single-flight + Web Locks refresh, Patient/Doctor/Admin role-guarded dashboards, keyboard-accessible timezone-aware slot picker, server-offset countdown restored across reloads, live Socket.io updates, 4 frontend unit test files, and 5 Playwright E2E tests (Chromium, 1 worker, `pulsebook_e2e_test`). |
| **Phase 6**: k6 load tests & `.explain()` benchmarks | Completed & signed off | `backend/scripts/localGuard.ts`, `seed-load.ts`, `load-server.ts`, `bench-explain.ts`, `load-tests/hold-race.js`, `load-tests/slot-discovery.js`, `VERIFY_MONGODB_URI` support in `verify-duplicates.ts`, and `docs/benchmarks.md`. Verified with k6 v2.4.0 (`3 ×` clean warmed hold-race runs + cold Run 1 transparently recorded), `slot-discovery.js`, and 100k-booking `.explain('executionStats')` (all 4 queries ratio `1.00`, 0 `COLLSCAN`). |
| **Phase 7**: GitHub Actions CI, deployment guide & README | Automated complete, awaiting human Actions/deploy/sign-off | `.github/workflows/ci.yml` (Node from `.nvmrc`, `docker compose up -d --wait`, `db:indexes`, `lint`, `typecheck`, `test`, `build`), `docs/deployment.md` (Atlas, Upstash Redis, Render/Railway, Vercel `/api/*` rewrite, direct Socket.io URL, smoke test), and `README.md` (architecture, 4-layer protection, state machine, measured benchmarks, local setup with/without Docker). |

---

## 2. Request and Job Flows

Every HTTP request enters Express in `backend/src/app.ts` (`createApp`) and passes through this global middleware stack before hitting any router:
1. `backend/src/middlewares/requestId.ts` (`requestIdMiddleware`): accepts a valid UUID `x-request-id` header or generates one, sets it on the response, and stores it in Node's `AsyncLocalStorage` (`backend/src/utils/asyncContext.ts`, `requestContextStorage`) so logs and `AuditLog` entries automatically carry the request ID without passing it through every function.
2. `pinoHttp`: attaches structured JSON logging (redacting auth headers, cookies, passwords, and tokens) configured in `backend/src/config/logger.ts` (`createLogger`).
3. `helmet()`: sets secure HTTP response headers.
4. `cors(...)`: checks browser `Origin` against the explicit `CORS_ORIGINS` allowlist (`credentials: true`, never `*`); requests without `Origin` (non-browser clients) pass through.
5. `express.json({ limit: '100kb' })` and `cookieParser()`: parses JSON bodies safely (capped at 100 KB) and parses cookies.
6. Public health routes (`backend/src/routes/health.routes.ts`) are mounted **before** rate limiting so uptime probes are never throttled.
7. Global IP rate limiter (`backend/src/middlewares/rateLimit.ts`, `createRateLimiters().global`) runs in front of `/api/v1`.
8. Unmatched routes hit `backend/src/middlewares/notFound.ts` (`notFoundMiddleware`).
9. Thrown/forwarded errors hit `backend/src/middlewares/errorHandler.ts` (`createErrorHandler` → `mapErrorToAppError`), which turns known errors into the standard JSON error envelope and hides stack traces on `500`.

*Term check — **Response envelope**: Every JSON endpoint returns either `{ success: true, data, meta: { requestId, nextCursor? } }` or `{ success: false, error: { code, message, details }, meta: { requestId } }`. `204` responses have no body.*

---

### Phase 1 Flows

#### Flow 1A: `POST /api/v1/auth/register`
1. **Route** — `backend/src/routes/auth.routes.ts` (`createAuthRouter`): wires `deps.authRateLimiter`, `validate({ body: registerBodySchema })`, and `controller.register`.
2. **Middleware (rate limit)** — `backend/src/middlewares/rateLimit.ts` (`createRateLimiters().auth`): enforces per-IP limit stored in Redis (`{prefix}rl:auth:`). Returns `429 RATE_LIMITED` on excess. Needed to slow automated account-creation spam.
3. **Middleware (validation)** — `backend/src/middlewares/validate.ts` (`validate`) + `backend/src/validators/auth.validator.ts` (`registerBodySchema`): trims and lowercases `email`, validates `password` (10–128 chars), restricts `role` to `'PATIENT' | 'DOCTOR'` (`ADMIN` rejected with `400`), checks IANA timezone via Luxon's `IANAZone.isValidZone`, requires `specialty` when `role === 'DOCTOR'`, and uses `z.strictObject` to reject unknown fields. Stores parsed output on `req.validated` (never mutates Express 5's read-only `req.query`).
4. **Controller** — `backend/src/controllers/auth.controller.ts` (`register`): extracts validated body and request metadata (`user-agent`, `ip`), calls `authService.register`, calls `setRefreshCookie` (`pb_refresh`, `HttpOnly`, `SameSite=Strict`, `Path=/api/v1/auth`, `Secure` per `COOKIE_SECURE`), and responds `201` via `sendSuccess`.
5. **Service** — `backend/src/services/auth.service.ts` (`register`): hashes the password with **Argon2id** (`backend/src/utils/hash.ts`, `hashPassword`), generates a 256-bit opaque refresh token (`generateOpaqueToken`) and hashes it with SHA-256 (`sha256`), generates a UUID `familyId`, and opens a MongoDB **replica set transaction** (`readConcern: snapshot`, `writeConcern: majority`).
6. **Repositories (inside the transaction)** —
   - `backend/src/repositories/user.repository.ts` (`createUser`): inserts `User` (unique index `uniq_user_email` catches duplicates with Mongo error `11000` → mapped to `409 DUPLICATE_RESOURCE`).
   - `backend/src/repositories/doctorProfile.repository.ts` (`createDoctorProfile`): if `DOCTOR`, inserts `DoctorProfile` with `verificationStatus: 'PENDING'` and `bookingSeq: 0`.
   - `backend/src/repositories/refreshToken.repository.ts` (`createRefreshToken`): stores only the SHA-256 hash, never the raw token.
   - `backend/src/services/audit.service.ts` (`recordAudit`) → `backend/src/repositories/auditLog.repository.ts` (`createAuditLog`): records `USER_REGISTERED` with the `requestId` pulled from `AsyncLocalStorage`.
7. **Post-commit** — signs a short-lived HS256 JWT access token (`backend/src/utils/tokens.ts`, `signAccessToken`) with `sub` and `role`, returning `{ user, accessToken }` plus the raw refresh token for the cookie. Keeping all 4 writes inside one transaction prevents half-registered doctors missing a profile or audit log.

#### Flow 1B: `POST /api/v1/auth/login`
1. **Route / Middleware** — `auth.routes.ts` → `authRateLimiter` → `validate({ body: loginBodySchema })` (`auth.validator.ts`, normalizes email).
2. **Controller** — `auth.controller.ts` (`login`): calls `authService.login`, sets `pb_refresh` cookie, returns `200`.
3. **Service** — `auth.service.ts` (`login`): calls `findUserByEmailWithPassword` (`user.repository.ts`, explicitly opts into `+passwordHash` because the schema sets `select: false`). If the user is missing, verifies against a cached dummy Argon2id hash (`getDummyPasswordHash`) to equalize timing and resist email enumeration. Rejects wrong password or `!user.isActive` with `401 INVALID_CREDENTIALS`.
4. **Repository** — `refreshToken.repository.ts` (`createRefreshToken`): inserts a brand-new token family (UUID `familyId`). Returns new HS256 access token + raw refresh token.

#### Flow 1C: `POST /api/v1/auth/refresh` (rotation + reuse detection)
1. **Route / Middleware** — `auth.routes.ts` → `authRateLimiter` → `backend/src/middlewares/checkOrigin.ts` (`createCheckOriginMiddleware`): if `Origin` (or `Referer` fallback) is present and not in `CORS_ORIGINS`, rejects with `403 FORBIDDEN`. Requests omitting both pass so non-browser REST clients work.
2. **Controller** — `auth.controller.ts` (`refresh`): reads `pb_refresh` cookie. On `401` error, calls `clearRefreshCookie` before rethrowing.
3. **Service** — `auth.service.ts` (`refresh`): hashes the raw cookie token with `sha256` and runs a MongoDB transaction (`snapshot` / `majority`):
   - `refreshToken.repository.ts` (`claimRefreshTokenForRotation`): atomically runs `findOneAndUpdate` matching `{ tokenHash, usedAt: null, revokedAt: null, expiresAt: { $gt: now } }` and sets `usedAt = now` and `replacedByTokenHash = nextTokenHash`.
   - If the claim succeeds: loads user via `findUserById`, verifies `isActive`, inserts successor token in the **same `familyId`** via `createRefreshToken`.
   - If the claim fails: calls `findRefreshTokenByHash`. If the token exists and `usedAt !== null`, a previously rotated token was replayed (possible theft!). Inside the transaction, it calls `revokeTokenFamily` to revoke the entire family and records `REFRESH_TOKEN_REUSE_DETECTED` via `recordAudit`.
   - **Critical detail:** Instead of throwing inside `withTransaction` (which would roll back the revocation and audit log!), it stores `{ kind: 'REUSED' }` on `txState`, lets the transaction **commit**, and throws `AppError(401, 'REFRESH_TOKEN_REUSED', ...)` afterward.
4. **Response** — sets the rotated `pb_refresh` cookie and returns `200` with a new access token.

#### Flow 1D: `POST /api/v1/auth/logout` & `GET /api/v1/auth/me`
- **Logout**: `auth.routes.ts` → `checkOrigin` → `auth.controller.ts` (`logout`) → `auth.service.ts` (`logout`): hashes cookie, looks up token (`findRefreshTokenByHash`), revokes token (`revokeRefreshTokenByHash`) and entire family (`revokeTokenFamily`), clears cookie, returns `204`.
- **Me**: `auth.routes.ts` → `backend/src/middlewares/authenticate.ts` (`createAuthenticateMiddleware` → `verifyAccessToken` with pinned `algorithms: ['HS256']`) → `auth.controller.ts` (`me`) → `auth.service.ts` (`getMe`) → `user.repository.ts` (`findUserById`) → `200 UserDto`.

#### Flow 1E: `GET /health` and `GET /ready`
- `backend/src/routes/health.routes.ts` → `backend/src/controllers/health.controller.ts` (`health` / `ready`): `/health` immediately returns `200 { status: 'ok' }`. `/ready` concurrently calls `pingMongo` (`backend/src/config/db.ts`) and `pingRedis` (`backend/src/config/redis.ts`), returning `200` only if both succeed and `503 SERVICE_UNAVAILABLE` otherwise.

---

### Phase 2 Flows

#### Flow 2A: Admin Doctor Verification (`PATCH /api/v1/admin/doctors/:doctorId/verification`)
1. **Route / Middleware** — `backend/src/routes/admin.routes.ts` (`createAdminRouter`): applies `authenticate` + `requireRole('ADMIN')` (`backend/src/middlewares/requireRole.ts`) to every route, then `validate({ params: doctorIdParamsSchema, body: adminVerifyDoctorBodySchema })`.
2. **Controller** — `backend/src/controllers/admin.controller.ts` (`updateDoctorVerification`).
3. **Service** — `backend/src/services/doctor.service.ts` (`adminUpdateVerification`): inside a MongoDB transaction (`snapshot` / `majority`), reads existing profile (`findDoctorProfileByUserId`), updates status (`updateDoctorVerificationStatus`), and writes `DOCTOR_VERIFICATION_CHANGED` (`fromStatus`, `toStatus`, optional `reason`) via `recordAudit`.
4. **Why it matters:** Unverified doctors are hidden from `GET /doctors`, `GET /doctors/:doctorId`, and `GET /doctors/:doctorId/slots` (`404 DOCTOR_NOT_FOUND`).

#### Flow 2B: Availability Rule CRUD (`POST` / `PATCH` / `DELETE /api/v1/doctors/me/availability-rules`)
*Note on route ordering:* In `backend/src/routes/doctor.routes.ts` (`createDoctorRouter`), all `/me/*` routes are registered **before** `/:doctorId` so Express never treats the literal string `"me"` as a doctor ID.
1. **Route / Middleware** — `doctor.routes.ts` → `authenticate` → `requireRole('DOCTOR')` → `validate(...)` (`backend/src/validators/availability.validator.ts`: checks `HH:mm` format, `dayOfWeek` 0–6, `slotDurationMinutes` 5–240, `bufferMinutes` 0–120, and rejects `endTime <= startTime`).
2. **Controller** — `backend/src/controllers/availability.controller.ts` (`createRule` / `updateRule` / `deleteRule`).
3. **Service** — `backend/src/services/availability.service.ts` (`createRule` / `updateRule` / `deleteRule`): opens a `snapshot` / `majority` transaction and **first** calls `bumpDoctorBookingSeq` (`doctorProfile.repository.ts`), incrementing `DoctorProfile.bookingSeq`.
   - *Term check — **Write guard (`bookingSeq`)**: Two concurrent transactions that only read and insert different rows might not conflict in MongoDB. By forcing every writer for the same doctor to `$inc` one shared counter document first, MongoDB turns concurrent edits (and bookings) for that doctor into a write conflict, causing the second transaction to retry on a fresh snapshot where it sees the first transaction's committed rule.*
4. **Overlap & ownership checks** —
   - For `updateRule` and `deleteRule`: missing doc → `404 NOT_FOUND`; `existing.doctorId !== doctorId` → `403 FORBIDDEN`.
   - For `createRule` / `updateRule`: loads same-day rules (`findRulesByDoctorAndDay`) and checks overlap using `windowsOverlap` (`backend/src/utils/slotEngine.ts`). Adjacent windows like `09:00–12:00` and `12:00–15:00` are allowed; any overlap returns `409 AVAILABILITY_OVERLAP`.
5. **Repositories & Audit** — `availabilityRule.repository.ts` (`createAvailabilityRule` / `updateAvailabilityRuleById` / `deleteAvailabilityRuleById`) + `recordAudit` (`AVAILABILITY_RULE_CREATED` / `UPDATED` / `DELETED`) in the same transaction. Aborted `409` transactions automatically roll back the `bookingSeq` increment.

#### Flow 2C: Schedule Override CRUD (`POST /api/v1/doctors/me/overrides`)
1. **Route / Middleware** — `doctor.routes.ts` → `authenticate` → `requireRole('DOCTOR')` → `validate({ body: createOverrideBodySchema })` (max 90-day range, `isUnavailable: true` requires empty `windows`, `isUnavailable: false` requires non-empty non-overlapping `windows`).
2. **Service** — `availability.service.ts` (`createOverrides`): expands `startDate..endDate` with `enumerateCalendarDates` (`slotEngine.ts`). Inside a transaction: bumps `bookingSeq`, inserts one `ScheduleOverride` per date (`scheduleOverride.repository.ts`, unique index `uniq_doctor_override_date` catches duplicates → `409 DUPLICATE_RESOURCE`), audits `OVERRIDE_CREATED` for each date, computes the UTC span via `getUtcSpanForDoctorDates`, and fetches overlapping active bookings via `findActiveBookingsOverlappingRange` (`booking.repository.ts`).
3. **Why no auto-cancel?** Existing confirmed bookings are **never silently cancelled**; they are returned in `conflictingBookings` so the doctor can handle them explicitly.

#### Flow 2D: Slot Discovery (`GET /api/v1/doctors/:doctorId/slots?from&to`)
1. **Route / Middleware** — `doctor.routes.ts` → `authenticate` → `validate({ params: doctorIdParamsSchema, query: getDoctorSlotsQuerySchema })` (`from`/`to` must be UTC ISO strings ending with `Z`, `to > from`, range ≤ 31 days).
2. **Controller** — `backend/src/controllers/doctor.controller.ts` (`getSlots`).
3. **Service** — `backend/src/services/slot.service.ts` (`getAvailableSlots`):
   - Loads doctor via `findVerifiedDoctorProfileByUserId` (`404 DOCTOR_NOT_FOUND` if unverified/missing).
   - Computes every **doctor-local calendar date** touched by `[from, to)` using `getDoctorLocalDatesInRange` (`slotEngine.ts`).
   - Loads weekly rules (`findRulesByDoctor`), overrides for those dates (`findOverridesByDoctorAndDates`), and active bookings overlapping `[from, to)` (`findActiveBookingsOverlappingRange`: `CONFIRMED`, or `HELD` with `holdExpiresAt > now`).
4. **Pure engine** — `backend/src/utils/slotEngine.ts` (`generateAvailableSlots`):
   - Picks override windows if an override exists for that doctor-local date (empty if `isUnavailable`), otherwise weekly rules matching `dt.weekday % 7` (Luxon Mon=1..Sun=7 → schema Sun=0..Sat=6).
   - Steps by `slotDurationMinutes + bufferMinutes`, dropping partial trailing slots.
   - Skips nonexistent DST spring-forward times (where Luxon shifts the wall clock forward).
   - Explicitly picks the **earliest** UTC offset on ambiguous DST fall-back times via `localStart.getPossibleOffsets()`.
   - Converts to UTC, deduplicates, drops slots outside `[rangeStart, rangeEnd)`, before `now + minLeadMinutes`, after `now + maxAdvanceDays`, or overlapping any active booking.
   - Returns `{ doctorId, doctorTimezone, slots: [{ startTime, endTime, doctorDate }] }`.

---

### Phase 3 Flows

#### Flow 3A: Hold Slot (`POST /api/v1/bookings/hold`)
1. **Route / Middleware** — `backend/src/routes/booking.routes.ts` (`createBookingRouter`): `authenticate` → `requireRole('PATIENT')` → `bookingRateLimiter` (per-user Redis limiter keyed on `req.user.sub`) → `validate({ body: holdBookingBodySchema })`.
2. **Controller** — `backend/src/controllers/booking.controller.ts` (`hold`): delegates to `idempotencyService.execute(...)` (`backend/src/services/idempotency.service.ts`).
3. **Idempotency gate (Redis)** —
   - Requires a valid UUID `Idempotency-Key` header (`400 IDEMPOTENCY_KEY_REQUIRED`).
   - Computes deterministic SHA-256 request fingerprint (`backend/src/utils/idempotency.ts`, `fingerprintRequest` using `stableStringify`).
   - Atomically runs `SET {prefix}idem:{userId}:{method}:{routePattern}:{key} {"state":"IN_FLIGHT",...} NX EX {IDEMPOTENCY_LOCK_TTL_SECONDS}`.
   - If already present: different hash → `422 IDEMPOTENCY_KEY_REUSED`; `IN_FLIGHT` → `409 IDEMPOTENCY_IN_PROGRESS`; `DONE` → replays stored status/payload with header `Idempotent-Replayed: true`.
   - If Redis is unreachable → throws `503 SERVICE_UNAVAILABLE` (fail closed, nothing touches MongoDB).
4. **Fast-fail slot lock (Redis)** — `booking.service.ts` (`holdBooking`) calls `lockService.acquire(doctorId, startTimeIso, patientId, env.HOLD_TTL_SECONDS)` (`backend/src/services/lock.service.ts`, `SET {prefix}lock:slot:{doctorId}:{startTimeIso} {patientId} NX EX {ttl}`).
   - If acquisition fails, it checks `lockService.getOwner(...)`. If the caller already owns the lock, it runs booking-level crash recovery (`checkHoldRecovery` → `findBookingByPatientAndHoldKey`) in case a prior request committed in MongoDB right before crashing. Otherwise it immediately returns `409 SLOT_LOCKED` without querying MongoDB.
5. **Transaction (`snapshot` / `majority`)** inside `booking.service.ts`:
   - Re-checks `checkHoldRecovery` (handles retry after Redis lock expired or was evicted).
   - Rejects past `startTime` (`400 SLOT_NOT_BOOKABLE`).
   - Calls `bumpVerifiedDoctorBookingSeq` (`doctorProfile.repository.ts`): atomically bumps `bookingSeq` **only** if `verificationStatus === 'VERIFIED'` (`404 DOCTOR_NOT_FOUND` if suspended/unverified/missing).
   - Loads rules & override for `doctorDate` and runs `generateAvailableSlots` with `bookings: []` so off-grid/override-blocked times return `400 SLOT_NOT_BOOKABLE` instead of `409`. Derives `endTime` server-side.
   - **Lazy expiry:** calls `findOverdueHoldsOverlapping`, conditionally transitions each overdue `HELD` booking to `EXPIRED` (`conditionalExpireBooking`), and audits `BOOKING_EXPIRED` (`source: 'lazy_expiry'`).
   - **Overlap check:** calls `findAnyActiveBookingOverlapping` (`status in ['HELD', 'CONFIRMED']`, `startTime < endTime && endTime > startTime`). Any match throws `409 SLOT_UNAVAILABLE`.
   - Inserts `Booking` (`createHeldBooking`, `status: 'HELD'`, `holdIdempotencyKey`) and audits `BOOKING_HELD` (`writeAudit`).
   - Any failure (including forced `AuditLog` failure or `E11000`) aborts the transaction and releases the Redis lock via compare-and-delete Lua (`safeReleaseLock`).
6. **Persist idempotency result** — `idempotency.service.ts` writes `DONE` with owner-checked Lua (`SAVE_DONE_IF_OWNER_LUA`, TTL `IDEMPOTENCY_TTL_SECONDS`) **before** sending the HTTP response. Deterministic `4xx` (except `429`) are cached; `429`, `5xx`, and unknown errors delete the `IN_FLIGHT` key via owner-checked Lua (`DELETE_IF_OWNER_LUA`) so clients can retry.
7. **After commit (never inside transaction callback)** — runs post-expiry lock release + `eventPublisher.publishSlotReleased` for lazily expired holds, then `jobScheduler.scheduleHoldExpiry` and `eventPublisher.publishSlotHeld` (currently no-op interfaces until Phase 4). Errors in post-commit hooks are logged as warnings and do not fail the committed booking.

#### Flow 3B: Confirm Hold (`POST /api/v1/bookings/:id/confirm`)
1. **Route / Middleware** — `booking.routes.ts` → `authenticate` → `requireRole('PATIENT')` → `bookingRateLimiter` → `validate` → `booking.controller.ts` (`confirm`) → `idempotencyService.execute`.
2. **Service (`booking.service.ts`, `confirmBooking`) inside `snapshot` / `majority` transaction**:
   - Loads booking (`findBookingById`); missing → `404 BOOKING_NOT_FOUND`; wrong patient → `403 FORBIDDEN`.
   - Crash recovery: if already `CONFIRMED` with the same `confirmIdempotencyKey`, returns it without failing.
   - Calls `evaluateTransition` (`backend/src/utils/bookingStateMachine.ts`): requires `HELD` and `now < holdExpiresAt` (else `400 HOLD_EXPIRED`).
   - Runs conditional atomic update `conditionalConfirmBooking` (`booking.repository.ts`) filtering on `{ _id, patientId, status: 'HELD', holdExpiresAt: { $gt: now } }`.
   - Writes `BOOKING_CONFIRMED` audit log (`fromStatus: 'HELD'`, `toStatus: 'CONFIRMED'`).
3. **After commit** — releases the Redis lock (`safeReleaseLock`, since MongoDB's partial unique index now protects the slot permanently), calls `jobScheduler.removeHoldExpiry`, `jobScheduler.scheduleReminders`, and `eventPublisher.publishSlotConfirmed` (no-ops until Phase 4).

#### Flow 3C: Expire Hold (`bookingService.expireHold`)
- Called by Phase 4's delayed `hold-expiry` worker and `maintenance` sweeper (as well as directly in tests).
- Runs `conditionalExpireBooking` filtering `{ _id, status: 'HELD', holdExpiresAt: { $lte: now } }` + writes `BOOKING_EXPIRED` audit log (`actorRole: 'SYSTEM'`) inside a transaction. Confirm uses `holdExpiresAt > now`, expire uses `holdExpiresAt <= now` — strictly mutually exclusive so exactly one can win.
- After commit (only if it actually matched a document), it releases the lock and calls `eventPublisher.publishSlotReleased({ reason: 'EXPIRED' })`.

---

### Phase 4 Flows

#### Flow 4A: Delayed Hold Expiry (`hold-expiry` queue → `holdExpiry.worker.ts`)
1. **Enqueue (after commit in `booking.service.ts`)** — `createBullJobScheduler` (`backend/src/workers/jobScheduler.ts`, `scheduleHoldExpiry`) adds job `expire-hold` with deterministic ID `hold-expire-{bookingId}` (no colons, since BullMQ forbids `:` in custom job IDs) and delay `max(0, holdExpiresAt - now)` to `holdExpiryQueue` (`backend/src/workers/queues.ts`, prefix `{REDIS_KEY_PREFIX}bull`).
2. **Worker pickup** — `createHoldExpiryWorker` (`backend/src/workers/holdExpiry.worker.ts`) reads the booking fresh from MongoDB (`findBookingById`).
   - If missing or no longer `HELD` (e.g., already confirmed or cancelled) → returns `{ action: 'skipped' }`.
   - If `holdExpiresAt > now` (**early-firing job**) → calls `job.moveToDelayed(holdExpiresAt.getTime(), token)` and throws `DelayedError` so BullMQ re-delays it to the exact deadline instead of expiring early.
   - Otherwise calls `bookingService.expireHold(bookingId, new Date(nowMs))`, which atomically marks `EXPIRED`, writes `BOOKING_EXPIRED` audit log, releases the Redis lock, and emits `slot:released` (`reason: 'EXPIRED'`).
3. **Cancellation on confirm/cancel** — `confirmBooking` and `cancelBooking` call `jobScheduler.removeHoldExpiry(bookingId)` after commit.

#### Flow 4B: Maintenance Sweeper (`maintenance` queue → `maintenance.worker.ts`)
1. **Registration** — `server.ts` calls `registerSweeperScheduler` (`backend/src/workers/maintenance.worker.ts`), which uses BullMQ's `upsertJobScheduler('sweep', { every: SWEEPER_INTERVAL_MS }, ...)`.
2. **Sweep execution (`runSweep`)** —
   - Finds overdue `HELD` bookings via `findOverdueHolds` (`booking.repository.ts`, using the `overdue_holds` partial index) and calls `bookingService.expireHold` on each (reconciles holds whose job was never enqueued due to a crash between commit and enqueue).
   - Finds confirmed future bookings missing `remindersSentAt` via `findConfirmedBookingsNeedingReminders`. For each future reminder window (`t24h`, `t1h`), checks `remindersQueue.getJob(jobId)`; if missing, re-creates the delayed job and saves `reminderJobIds` via `saveReminderJobIds`.

#### Flow 4C: Appointment Reminders (`reminders` queue → `reminder.worker.ts` → `notification.service.ts`)
1. **Enqueue (after commit in `confirmBooking`)** — `scheduleReminders` schedules `reminder-t24h-{bookingId}` and `reminder-t1h-{bookingId}` (skipping any whose `startTime - offset <= now`), with `attempts: 5`, exponential backoff from `30_000 ms`, and `removeOnFail: false` so exhausted jobs remain in the failed set for inspection. `booking.service.ts` persists returned IDs on `Booking.reminderJobIds` via `saveReminderJobIds`.
2. **Cancel** — `cancelBooking` calls `jobScheduler.removeReminders(booking.reminderJobIds)` after commit.
3. **Worker delivery (`createReminderWorker`)** — re-reads booking (`findBookingById`), skips if missing or `status !== 'CONFIRMED'`, skips if `remindersSentAt[kind]` is already set (deduplicating at-least-once delivery), loads patient/doctor/timezone, and calls `notificationService.sendBookingReminder` (`backend/src/services/notification.service.ts`).
   - Uses `createNodemailerTransport` (configured SMTP or lazy Ethereal dev account logging the preview URL) in `server.ts`, or `createInMemoryEmailTransport` in tests.
   - Does **not** catch SMTP failures: errors bubble to BullMQ so retries run and `remindersSentAt` is only set after a successful send (`markReminderSent`).

#### Flow 4D: Real-Time Slot Broadcasts (Socket.io + Redis adapter)
1. **Server setup** — `createSocketServer` (`backend/src/sockets/io.ts`) attaches Socket.io to the HTTP server with the same `CORS_ORIGINS` allowlist and mounts `@socket.io/redis-adapter` using two dedicated ioredis clients (`pubClient` and `subClient`, keyed by `{REDIS_KEY_PREFIX}socket.io`).
2. **Handshake auth** — `createSocketAuthMiddleware` (`backend/src/sockets/socketAuth.ts`) reads `socket.handshake.auth.token` and verifies it via `verifyAccessToken` (HS256 pinned). Missing/invalid → `UNAUTHENTICATED`; expired → `TOKEN_EXPIRED`.
3. **Room management** — `slots:join` and `slots:leave` validate `{ doctorId, date }` with `slotRoomPayloadSchema` (`backend/src/sockets/rooms.ts`), cap each socket at `MAX_ROOMS_PER_SOCKET = 10`, and join/leave `doctor:{doctorId}:{YYYY-MM-DD}` with an `{ ok, error? }` ack.
4. **Sanitized broadcasts** — `createSocketEventPublisher` (`backend/src/sockets/eventPublisher.ts`) runs **after commit** and explicitly allow-lists fields (`eventId`, `doctorId`, `date`, `startTime`, `endTime`, `emittedAt`, plus `holdExpiresAt` for `slot:held` or `reason` for `slot:released`). Patient IDs, names, emails, and booking IDs are never broadcast.

#### Flow 3D: Cancel, Complete, and No-Show
- **`POST /api/v1/bookings/:id/cancel`** — `booking.routes.ts` (`PATIENT`, `DOCTOR`, `ADMIN`) → `booking.service.ts` (`cancelBooking`): checks role/ownership and `evaluateTransition` (patients need `startTime - now > CANCELLATION_WINDOW_MINUTES` for `CONFIRMED`; doctors need `now < startTime`; admins require a non-empty `reason` for `CONFIRMED`). Runs `conditionalCancelBooking` with the exact status + time filter, audits `BOOKING_CANCELLED`, and retains the document (partial index stops covering `CANCELLED`, immediately freeing the slot). Post-commit releases lock, removes expiry/reminder jobs, and calls `eventPublisher.publishSlotReleased({ reason: 'CANCELLED' })`.
- **`POST /api/v1/bookings/:id/complete`** and **`/:id/no-show`** — `booking.routes.ts` (`DOCTOR`) → `booking.service.ts` (`closeBooking`): checks assigned doctor + `evaluateTransition` (`CONFIRMED` and `now >= endTime`, else `400 APPOINTMENT_NOT_ENDED`), runs `conditionalCloseBooking`, audits `BOOKING_COMPLETED` / `BOOKING_NO_SHOW`.

#### Flow 3E: Queries, Audit Logs, Metrics, and Duplicate Verifier
- **`GET /api/v1/bookings`** / **`GET /api/v1/bookings/:id`**: scoped by role (`PATIENT` → own `patientId`, `DOCTOR` → own `doctorId`, `ADMIN` → all). List uses compound cursor pagination (`backend/src/utils/pagination.ts`, `encodeDateIdCursor` / `decodeDateIdCursor` on `{ startTime: -1, _id: -1 }`).
- **`GET /api/v1/admin/audit-logs`**: `admin.routes.ts` (`ADMIN`) → `admin.service.ts` (`listAuditLogs`) → `auditLog.repository.ts` (`listAuditLogs`), filterable by `entityType`, `entityId`, `action`, `actorId`, cursor paginated on `{ createdAt: -1, _id: -1 }`.
- **`GET /api/v1/admin/metrics`**: `admin.service.ts` (`getMetrics`) → `booking.repository.ts` (`aggregateBookingMetrics`) + `doctorProfile.repository.ts` (`countDoctorsByVerificationStatus`).
- **CLI script `npm run verify:duplicates`** — `backend/scripts/verify-duplicates.ts` (`findDuplicatesAndOverlaps`): aggregates active bookings for duplicate `(doctorId, startTime)` groups and scans each doctor's sorted active bookings for `prev.endTime > curr.startTime`. Exits non-zero if any duplicate or overlap exists.

---

### Phase 5 Flows

#### Flow 5A: In-Memory Auth Bootstrap & Single-Flight Refresh
1. **Boot** — `AuthProvider` (`frontend/src/features/auth/AuthContext.tsx`) calls `refreshAccessToken()` (`frontend/src/api/http.ts`) on mount. The `HttpOnly` `pb_refresh` cookie is sent automatically via `withCredentials: true` through the Vite `/api` proxy.
2. **Single-flight + Web Locks** — if multiple API calls receive `401` concurrently, they share one `refreshPromise`. Across tabs, `navigator.locks.request('pulsebook-auth-refresh', ...)` serializes refreshes so two tabs never race with the same rotated cookie and trigger `REFRESH_TOKEN_REUSED`.
3. **Storage** — the returned JWT `accessToken` is kept strictly in a module variable (`let accessToken`), never in `localStorage` or `sessionStorage`.

#### Flow 5B: Patient Slot Discovery, Live Sync, Hold, Countdown & Confirm
1. **Discovery** — `DoctorSlotsPage` (`frontend/src/features/slots/DoctorSlotsPage.tsx`) fetches verified doctor details + slots via TanStack Query using the browser's IANA timezone (`useViewerTimezone`). Each slot button displays viewer-local time (and clinic time if different) with arrow-key navigation across the grid.
2. **Live updates** — `useSlotRoom` (`frontend/src/hooks/useSlotRoom.ts`) opens a Socket.io connection with `{ auth: { token } }`, joins `doctor:{doctorId}:{doctorDate}` for visible dates, removes slots immediately on `slot:held`/`slot:confirmed`, invalidates/refetches on `slot:released` or reconnect, and updates the expired-hold banner immediately if the active hold expires via socket.
3. **Hold & reload recovery** — clicking a slot calls `holdBookingApi` with a fresh `crypto.randomUUID()` `Idempotency-Key`. `CountdownTimer` (`frontend/src/components/CountdownTimer.tsx`) uses `computeServerOffsetMs(booking.serverTime)` so client clock skew cannot break the timer. Reloading restores the active `HELD` booking from `GET /api/v1/bookings?status=HELD`.

#### Flow 5C: Doctor & Admin Role-Guarded Workflows
- `RequireAuth` (`frontend/src/components/RequireAuth.tsx`) redirects unauthenticated users to `/login` and redirects wrong roles to their own home route (`homePathForRole` in `Layout.tsx`).
- **Doctor:** `/doctor` (`DoctorDashboardPage.tsx`) edits clinic profile/timezone, weekly rules, and date overrides (surfacing `conflictingBookings` without auto-cancelling). `/doctor/schedule` (`DoctorSchedulePage.tsx`) cancels, completes, or marks no-show.
- **Admin:** `/admin/doctors` (`AdminDoctorsPage.tsx`) verifies/rejects/suspends doctors; `/admin/bookings` (`AdminBookingsPage.tsx`) override-cancels with a required reason; `/admin/audit-logs` and `/admin/metrics` display immutable history and aggregates.

---

## 3. Key Design Decisions

### Decision 1: Opaque hashed refresh tokens with rotation & family reuse detection (Phase 1)
- **Problem:** Stateless JWT refresh tokens cannot be revoked when a user logs out or a token is stolen.
- **Solution:** Issue 256-bit random opaque tokens (`generateOpaqueToken`), store only their SHA-256 hash (`RefreshToken.tokenHash`), rotate on every refresh inside a transaction, and revoke the whole `familyId` (plus audit `REFRESH_TOKEN_REUSE_DETECTED`) if a used token is replayed.
- **Alternative:** Long-lived JWT refresh tokens (or storing raw tokens in Redis).
- **What breaks without it:** A stolen refresh token remains usable until expiry, and a leaked database dump would expose usable session tokens.

### Decision 2: Return outcome instead of throwing inside `withTransaction` on token reuse (Phase 1)
- **Problem:** Throwing `AppError` inside `session.withTransaction()` aborts the transaction in MongoDB.
- **Solution:** In `auth.service.ts` (`refresh`), write the family revocation and `REFRESH_TOKEN_REUSE_DETECTED` audit record, store `{ kind: 'REUSED' }` on `txState`, let the transaction commit, and throw `401 REFRESH_TOKEN_REUSED` afterward.
- **Alternative:** Revoking the family outside the transaction after catching the error.
- **What breaks without it:** If you threw inside `withTransaction`, the revocation and audit log would be rolled back and the attacker could keep using the active token in that family.

### Decision 3: Immutable `AuditLog` with Mongoose hooks (Phase 1)
- **Problem:** Audit trails lose trustworthiness if app code can edit or delete history.
- **Solution:** `auditLog.model.ts` attaches `pre` hooks blocking `update*`, `findOneAndUpdate`, `replace*`, `delete*`, `findOneAndDelete`, and `save` on non-new documents. Test cleanup uses raw driver `collection.deleteMany({})` in `testContext.ts` (`cleanDatabase`).
- **Alternative:** Soft-deleting audit logs or relying only on developer discipline.
- **What breaks without it:** Accidental bugs could mutate compliance/security history. (In production, the database role itself should also forbid update/delete on `auditlogs`.)

### Decision 4: Doctor-local timezone on `DoctorProfile` + explicit DST fall-back offset (Phase 2)
- **Problem:** Storing UTC offsets (`+05:30`, `-05:00`) breaks during DST changes; storing rules without a zone makes `"09:00"` ambiguous; Luxon 3.7.2 defaults ambiguous fall-back wall times to the **later** offset.
- **Solution:** Store an IANA timezone string (e.g. `Asia/Kolkata`, `America/New_York`) on `DoctorProfile` and all instants in UTC. In `slotEngine.ts`, verify the wall-clock fields didn't shift (drops nonexistent spring-forward times) and pick the earliest instant from `getPossibleOffsets()` (handles fall-back deterministically with zero duplicates):
  ```ts
  const possibleOffsets = localStart.getPossibleOffsets();
  const resolvedLocal =
    possibleOffsets.length > 1
      ? possibleOffsets.reduce((earliest, candidate) =>
          candidate.toMillis() < earliest.toMillis() ? candidate : earliest,
        )
      : localStart;
  ```
- **Alternative:** Trusting Luxon's default offset or storing pre-generated slot rows in MongoDB.
- **What breaks without it:** Spring-forward generates bogus shifted times, fall-back shifts appointments by 1 hour or creates duplicates, and timezone changes corrupt pre-stored slots.

### Decision 5: Defense-in-depth double-booking prevention (Phase 3)
- **Problem:** A single Redis lock can expire or fail; a unique index on `(doctorId, startTime)` cannot catch **overlapping** bookings with different start times (e.g. `09:00–10:00` vs `09:30–10:30`).
- **Solution:** Layer four independent checks:
  1. **Redis `SET NX EX` lock** (`lock.service.ts`) for fast-fail contention shedding (`409 SLOT_LOCKED`).
  2. **Per-doctor `bookingSeq` write guard** (`bumpVerifiedDoctorBookingSeq`) inside a `snapshot` / `majority` transaction to serialize concurrent edits and bookings for the same doctor.
  3. **Overlap query** (`findAnyActiveBookingOverlapping`) inside that transaction (`startTime < end && endTime > start`).
  4. **Partial unique index `uniq_active_doctor_slot`** (`booking.model.ts`):
     ```ts
     bookingSchema.index(
       { doctorId: 1, startTime: 1 },
       {
         name: 'uniq_active_doctor_slot',
         unique: true,
         partialFilterExpression: { status: { $in: ['HELD', 'CONFIRMED'] } },
       },
     );
     ```
- **Alternative:** Redis lock alone, or unique index alone without `bookingSeq` + overlap query.
- **What breaks without it:** Redis-only fails under GC pauses/eviction/outages; unique-index-only allows overlapping appointments after schedule changes; deleting cancelled rows loses booking history.

### Decision 6: Owner-checked Lua scripts for locks and idempotency (Phase 3)
- **Problem:** A plain `redis.del(key)` after a slow request can accidentally delete a **new owner's** lock or overwrite another attempt's idempotency entry.
- **Solution:** Both lock release (`COMPARE_AND_DELETE_LUA` in `lock.service.ts`) and idempotency completion/cleanup (`SAVE_DONE_IF_OWNER_LUA` and `DELETE_IF_OWNER_LUA` in `idempotency.service.ts`) check ownership atomically inside Redis Lua:
  ```lua
  if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) end
  return 0
  ```
- **Alternative:** `GET` in Node followed by `DEL` in Node.
- **What breaks without it:** A race condition between `GET` and `DEL` lets Patient A delete Patient B's lock, allowing double-booking traffic through to MongoDB.

### Decision 7: Fail-closed Redis on writes + booking-level crash recovery (Phase 3)
- **Problem:** If Redis is down, idempotency cannot be enforced. If Redis loses a key right after MongoDB commits, a retry could look like a brand-new request.
- **Solution:** Redis failures during idempotency throw `503 SERVICE_UNAVAILABLE` (nothing written to MongoDB). `Booking.holdIdempotencyKey` and `Booking.confirmIdempotencyKey` let `holdBooking` and `confirmBooking` recognize and return the caller's already-committed booking on retry even if Redis was wiped.
- **Alternative:** Fail open (skip idempotency when Redis is down).
- **What breaks without it:** Network retries during a Redis outage create duplicate booking attempts or confusing `409` failures for a patient's own committed hold.

### Decision 8: Lazy expiry + mutually exclusive confirm/expire filters (Phase 3)
- **Problem:** Background workers can run late, restart, or lose a delayed job (and aren't even built yet in Phase 3).
- **Solution:** `holdBooking` lazily expires overlapping overdue holds inside its transaction. `conditionalConfirmBooking` checks `holdExpiresAt: { $gt: now }`; `conditionalExpireBooking` checks `holdExpiresAt: { $lte: now }`.
- **Alternative:** Relying solely on a delayed job or running read-then-save in JavaScript.
- **What breaks without it:** An expired hold permanently blocks a scarce slot when a job is dropped, and read-then-save lets both confirm and expire succeed on the same hold.

### Decision 9: Injectable interfaces (`EventPublisher`, `JobScheduler`, `Clock`, `SlotLockService`, `AuditWriter`)
- **Problem:** Testing time-dependent logic, Redis-lock bypass, forced `AuditLog` rollback, and future Phase 4 side effects without fragile mocks or monkey-patching prototypes.
- **Solution:** `createApp` accepts optional dependency overrides while still running against real MongoDB and Redis.
- **Alternative:** Mocking Mongoose/ioredis modules in unit tests.
- **What breaks without it:** Mocked DB tests miss real replica set write conflicts, transaction rollbacks, and partial index errors (`E11000`).

### Decision 10: Three independent hold-expiry paths + `DelayedError` guard (Phase 4)
- **Problem:** A single delayed job can fire slightly early (clock skew), be lost in a crash between commit and enqueue, or sit behind worker downtime.
- **Solution:** Combine (1) BullMQ delayed job at `holdExpiresAt` (re-delayed via `job.moveToDelayed` + `DelayedError` if early), (2) 60-second `maintenance` sweeper (`upsertJobScheduler`), and (3) Phase 3 lazy expiry inside `holdBooking`. All three call the same idempotent `bookingService.expireHold`.
- **Alternative:** A single cron job polling every minute.
- **What breaks without it:** Polling alone leaves slots blocked past expiry; a single delayed job without a sweeper/lazy expiry leaks slots on crash between commit and enqueue.

### Decision 11: Strict allow-listed Socket.io payloads + Redis adapter (Phase 4)
- **Problem:** Broadcasting raw `BookingDto` objects leaks patient IDs/booking IDs to everyone watching a doctor's calendar; an in-memory adapter breaks horizontal scaling.
- **Solution:** `createSocketEventPublisher` picks only `{ eventId, doctorId, date, startTime, endTime, emittedAt }` (plus `holdExpiresAt` or `reason`). `@socket.io/redis-adapter` routes emits across multiple API instances via Redis pub/sub.
- **Alternative:** Sending full booking objects or using the default in-memory Socket.io adapter.
- **What breaks without it:** Privacy leak of patient/booking identifiers to anonymous viewers of the slot grid, and missed real-time updates when running >1 API instance.

### Decision 12: BullMQ job ID rules & ordered shutdown (Phase 4)
- **Problem:** BullMQ rejects custom job IDs containing `:` and rejects ioredis `keyPrefix`; closing Redis before workers causes hung shutdowns and open-handle warnings.
- **Solution:** Use dash-separated IDs (`hold-expire-{bookingId}`, `reminder-t24h-{bookingId}`), explicit `prefix: {REDIS_KEY_PREFIX}bull`, dedicated `maxRetriesPerRequest: null` worker connection options (`parseBullRedisOptions`), and shutdown in exact order: `HTTP → sockets → workers → queues → email → Redis → MongoDB`.
- **Alternative:** Sharing one ioredis client across app and BullMQ workers.
- **What breaks without it:** Blocking worker commands stall normal API Redis calls and shutdown hangs or leaks handles.

### Decision 13: Isolated local-only load & benchmark harness (Phase 6)
- **Problem:** Load tests and 100k-row benchmarks must never corrupt development/production data, and the default API rate limiter (`20/min` booking writes) would turn expected `409` conflicts into `429` errors during a 100-request burst.
- **Solution:** `backend/scripts/localGuard.ts` (`assertLocalMongoUri` + `buildIsolatedLocalMongoUri`) rejects `mongodb+srv://` and non-loopback hosts. `seed-load.ts` and `load-server.ts` run against `pulsebook_load` / `pb:load:` on port `4020`, raising limits strictly through load-test env config (`global: 5000`, `auth: 1000`, `booking: 1000`). `bench-explain.ts` uses `pulsebook_bench`.
- **Alternative:** Temporarily deleting rate-limit middleware or running benchmarks against the default `pulsebook` database.
- **What breaks without it:** Removing middleware stops testing the real request pipeline; pointing a script at a remote URI risks wiping real data.

### Decision 14: Cold-start vs. warmed k6 hold-race reporting (Phase 6)
- **Problem:** On the first burst right after `load-server.ts` starts (having only served `GET /ready`), lazy V8 JIT compilation, Redis Lua script loading (`rate-limit-redis`, `idempotency.service.ts`, `lock.service.ts`), and initial MongoDB pool setup pushed Cold Run 1 `p(95)` to `577.21 ms` (still `1 × 201`, `99 × 409`, `0` duplicates).
- **Solution:** Record both the un-warmed batch and 3 consecutive warmed runs (after one read-only `GET /api/v1/doctors` + one uncounted race), where `p(95)` dropped to `148–232 ms`. Never weaken the `< 500 ms` threshold or hide the cold-start number.
- **Alternative:** Loosening the threshold to `< 1000 ms` or silently discarding Cold Run 1.
- **What breaks without it:** Weakened thresholds mask regressions, and hiding cold-start behavior misleads interview/production capacity planning.

---

## 4. Failure Cases & Proof Tests

All test names below match the actual `it('...')` descriptions in `backend/src/tests/`.

### Phase 1 Failure Cases

| Scenario | How it is handled | Test proving it |
|---|---|---|
| Invalid/missing env vars or prod using `COOKIE_SECURE=false` / placeholder secret | `loadEnv` throws loudly at startup via Zod `superRefine` | `env.test.ts`: `rejects missing MONGODB_URI`, `rejects JWT_ACCESS_SECRET shorter than 32 characters`, `rejects wildcard CORS origin`, `rejects invalid duration format`, `rejects COOKIE_SECURE=false in production`, `rejects default placeholder secret in production` |
| Registering as `ADMIN`, short password, bad timezone, unknown fields | `registerBodySchema` rejects with `400 VALIDATION_ERROR` | `auth.validator.test.ts` + `auth.test.ts`: `rejects registering as ADMIN with 400 VALIDATION_ERROR` |
| Duplicate email (different case/whitespace) | Normalized lowercase/trim; `uniq_user_email` `11000` mapped to `409 DUPLICATE_RESOURCE` | `auth.test.ts`: `returns 409 DUPLICATE_RESOURCE on duplicate email (case-insensitive)` |
| Wrong password or unknown email | Timing-equalized dummy Argon2id verify; returns `401 INVALID_CREDENTIALS` | `auth.test.ts`: `logs in with valid credentials and rejects wrong password or unknown email with 401` |
| Missing, invalid, or expired access token / wrong role | `authenticate` returns `401` (`UNAUTHENTICATED` / `TOKEN_EXPIRED`); `requireRole` returns `403 FORBIDDEN` | `tokens.test.ts` + `auth.test.ts`: `protects GET /auth/me against missing, invalid, and expired tokens`, `requireRole returns 403 FORBIDDEN for unauthorized role` |
| Rotated refresh token reused | Atomic claim fails, `usedAt` found → revokes whole family, audits `REFRESH_TOKEN_REUSE_DETECTED`, commits, returns `401 REFRESH_TOKEN_REUSED` | `auth.test.ts`: `rotates refresh token, detects reuse, revokes whole family, and audits it` |
| Two parallel refreshes with one token | MongoDB transaction serializes on the token doc → exactly one `200`, one `401` | `auth.test.ts`: `allows only one success when two parallel refreshes use the same token` |
| Refresh with no cookie, unknown token, expired token, or bad `Origin` | `401 UNAUTHENTICATED` or `403 FORBIDDEN` | `auth.test.ts`: `rejects refresh with no cookie, unknown token, or expired token`, `rejects disallowed Origin on refresh and logout with 403` |
| Auth brute force / rate limit exceeded | Redis-backed limiter returns `429 RATE_LIMITED` | `auth.test.ts`: `enforces Redis-backed auth rate limit and returns 429 RATE_LIMITED` |
| Attempt to update/delete `AuditLog` via Mongoose | Schema `pre` hooks throw `AuditLog is immutable` | `auth.test.ts`: `enforces AuditLog immutability via Mongoose hooks` |
| Dependency down on `/ready` | Returns `503 SERVICE_UNAVAILABLE` listing failed dependency | `health.test.ts`: `GET /ready returns 503 when a dependency check fails` |
| Unknown error message leakage | `mapErrorToAppError` returns generic `500 INTERNAL_ERROR` without message/stack | `appError.test.ts`: `maps unknown error to 500 INTERNAL_ERROR without leaking message` |

### Phase 2 Failure Cases

| Scenario | How it is handled | Test proving it |
|---|---|---|
| DST spring-forward nonexistent wall times (`America/New_York` 2026-03-08) | Skipped when shifted wall clock fails to match requested hour/minute | `slotEngine.test.ts`: `skips nonexistent DST times on America/New_York spring-forward` |
| DST fall-back ambiguous times (`America/New_York` 2026-11-01) | Picks earliest offset via `getPossibleOffsets()`, deduplicates | `slotEngine.test.ts`: `produces no duplicates and picks earlier offset on America/New_York fall-back` |
| Doctor-local date spanning two UTC dates (IST midnight) | `getDoctorLocalDatesInRange` computes all local dates touched by UTC range | `slotEngine.test.ts`: `handles a doctor-local date spanning two UTC dates` |
| Unverified doctor queried by patients | Filtered out; detail/slots return `404 DOCTOR_NOT_FOUND` | `availability.test.ts`: `hides unverified doctors until admin verifies them (audited)` |
| Invalid IANA timezone / patient editing doctor profile | `400 VALIDATION_ERROR` / `403 FORBIDDEN`; existing booking UTC instants preserved | `availability.test.ts`: `allows doctor profile read/update and rejects invalid IANA timezone and patient role` |
| Patient or another doctor mutating rules/overrides | `403 FORBIDDEN` (missing ID returns `404 NOT_FOUND`) | `availability.test.ts`: `enforces CRUD authorization (403 for patient and for another doctor rule/override)` |
| Overnight window (`endTime <= startTime`) or overlapping rules (sequential & concurrent) | `400 VALIDATION_ERROR` or `409 AVAILABILITY_OVERLAP` (aborted tx rolls back `bookingSeq`) | `availability.test.ts`: `rejects overlapping rules (sequential and concurrent) and invalid endTime <= startTime` |
| Override created over confirmed bookings / duplicate date / range > 31 days | Reports `conflictingBookings` without cancelling; duplicate date `409`; range > 31d `400` | `availability.test.ts`: `serves IST slots, subtracts active bookings, handles overrides and conflict reporting` |

### Phase 3 Failure Cases

| Scenario | How it is handled | Test proving it |
|---|---|---|
| 20 simultaneous holds on one slot | 1 wins `201`, 19 fail fast with `409` | `booking.test.ts`: `allows only 1 winner out of 20 parallel holds on one slot` |
| Same 20-request race with Redis lock bypassed | `bookingSeq` + overlap query + partial unique index still allow only 1 `201`, 19 `409` | `booking.test.ts`: `still allows only 1 winner out of 20 parallel holds when the Redis lock is bypassed` |
| Direct duplicate active insert | MongoDB raises `11000` on `uniq_active_doctor_slot` | `booking.test.ts`: `proves partial unique index raises E11000 on duplicate active booking insert` |
| Overlapping different start times (pre-existing & concurrent schedule change) | `bookingSeq` serialization + overlap query return `409 SLOT_UNAVAILABLE` | `booking.test.ts`: `rejects overlapping different start times (both existing and concurrent rule change)` |
| Lost expiry job leaving overdue `HELD` booking | Lazy expiry inside `holdBooking` marks it `EXPIRED` (audited), keeps history, lets new hold succeed | `booking.test.ts`: `supports re-booking after CANCELLED and after EXPIRED (lazy expiry), retaining old documents` |
| Missing key, replay, mismatched payload, in-flight retry, `5xx` error | `400`, `201` + `Idempotent-Replayed: true`, `422`, `409`, and `5xx` deletes key so retry succeeds | `booking.test.ts`: `enforces idempotency (missing header, replay, mismatch 422, in-flight 409, 5xx not cached)` |
| Forced `AuditLog` failure inside hold transaction | Transaction rolls back `Booking` insert AND releases Redis lock | `booking.test.ts`: `enforces idempotency (missing header, replay, mismatch 422, in-flight 409, 5xx not cached)` |
| Redis idempotency cache wiped after commit | `holdIdempotencyKey` recovery returns existing booking without duplicating | `booking.test.ts`: `recovers from booking holdIdempotencyKey when Redis idempotency cache is cleared` |
| Confirm after expiry / racing `expireHold` / double-click confirm | `400 HOLD_EXPIRED`; strictly 1 winner between confirm & expire; double-click gives `[200, 400]` | `booking.test.ts`: `handles confirm expiry boundary, confirm racing expireHold, and double-click confirm` |
| Off-grid slot, suspended doctor, other patient/doctor access, early complete | `400 SLOT_NOT_BOOKABLE`, `404 DOCTOR_NOT_FOUND`, `403`, `400 APPOINTMENT_NOT_ENDED` | `booking.test.ts`: `rejects off-grid slots, suspended doctor, authorization violations, and serves admin logs/metrics` |
| Redis unavailable during write | Fails closed with `503 SERVICE_UNAVAILABLE`, 0 documents written | `booking.test.ts`: `fails closed with 503 and writes nothing when Redis is unavailable` |
| Wrong owner trying to release slot lock | Lua compare-and-delete returns `false` and leaves real lock intact | `booking.test.ts`: `compare-and-delete lock release never deletes another owner lock` |
| Invalid state machine transitions & window boundaries | Pure `evaluateTransition` rejects terminals, wrong actors, and exact boundary violations | `bookingStateMachine.test.ts` (all 7 tests) |

### Phase 4 Failure Cases

| Scenario | How it is handled | Test proving it |
|---|---|---|
| Unconfirmed hold reaches TTL (`HOLD_TTL_SECONDS=2`) | Delayed worker expires booking, releases lock, writes `BOOKING_EXPIRED` audit, emits `slot:released` | `workers.test.ts`: `expires an unconfirmed hold after HOLD_TTL_SECONDS=2, releases lock, writes audit, emits slot:released` |
| Hold confirmed before TTL | Hold-expiry job removed; worker skips non-`HELD` | `workers.test.ts`: `does not expire a confirmed hold and removes the hold-expiry job on confirm` |
| Hold-expiry job fires early | Worker calls `job.moveToDelayed` and throws `DelayedError`, expiring only once deadline arrives | `workers.test.ts`: `re-delays an early-firing hold-expiry job instead of expiring early` |
| Hold committed with no expiry job (crash between commit & enqueue) | `runSweep` finds overdue hold and expires it; HTTP hold still returns `201` if enqueue throws | `workers.test.ts`: `sweeper expires an overdue hold that has no job`, `still succeeds when enqueue fails after commit` |
| Booking `< 24h` away / cancelled before reminder fires | Skips `t24h`; cancel removes reminder jobs; worker skips non-`CONFIRMED` | `workers.test.ts`: `stores both reminder jobIds on confirm (>24h), skips t24h (<24h), and removes jobs on cancel`, `sends confirmed reminder once (deduplicated) and skips non-CONFIRMED bookings` |
| Duplicate reminder job delivery | `remindersSentAt[kind]` prevents duplicate email send | `workers.test.ts`: `sends confirmed reminder once (deduplicated) and skips non-CONFIRMED bookings` |
| SMTP outage during reminder | Error propagates so BullMQ retries with backoff and retains job in failed set (`removeOnFail: false`) | `workers.test.ts`: `retries SMTP failure and lands job in the failed set` |
| Unauthenticated, invalid, or expired socket handshake | Refused in `createSocketAuthMiddleware` (`UNAUTHENTICATED` / `TOKEN_EXPIRED`) | `sockets.test.ts`: `refuses unauthenticated, invalid, and expired socket handshakes` |
| Cross-room leak or patient data leak in socket events | Only matching `doctor:{doctorId}:{date}` room receives allow-listed payload | `sockets.test.ts`: `broadcasts slot:held to two clients in the matching room only with zero patient data` |
| Invalid room payload or > 10 rooms per socket | Ack returns `VALIDATION_ERROR` or `MAX_ROOMS_EXCEEDED`; leaving frees a slot | `sockets.test.ts`: `validates room payloads and enforces the 10-room limit per socket` |

---

## 5. File Map

### Root
- `package.json` — npm workspaces (`backend`, `frontend`) and top-level scripts (`dev`, `build`, `lint`, `format`, `format:check`, `typecheck`, `test`, `test:unit`, `test:integration`, `db:indexes`, `seed:admin`, `verify:duplicates`).
- `tsconfig.base.json` — shared strict TypeScript config (`strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `NodeNext`).
- `eslint.config.js` — ESLint 10 flat config with `typescript-eslint` type-checked rules and `no-console: error`.
- `.prettierrc` / `.prettierignore` — code formatting rules.
- `.gitignore` / `.nvmrc` — ignores `.env`, `node_modules`, build/coverage artifacts; pins Node 26.
- `.env.example` — template of environment variable names and non-secret defaults.
- `docker-compose.yml` — MongoDB `rs0` + Redis definition for future CI only (not run locally).
- `PLAN.md` / `Project (1).md` / `build.md` / `WALKTHROUGH.md` — roadmap, technical spec, live tracker, and this study guide.
- `frontend/` — complete React 19 + Vite 8 + Tailwind v4 SPA (`src/api/*`, `src/lib/*`, `src/hooks/*`, `src/components/*`, `src/features/{auth,doctors,slots,bookings,doctor-dashboard,admin}/*`, `src/tests/*`, `e2e/*`).
- `backend/scripts/e2e-server.ts` — isolated E2E backend launcher (`pulsebook_e2e_test`, `pb:e2e_test:`, port `4010`, `HOLD_TTL_SECONDS=4`).
- `backend/scripts/localGuard.ts` — `assertLocalMongoUri` / `buildIsolatedLocalMongoUri` guard refusing non-local DB URIs for load and benchmark scripts.
- `backend/scripts/seed-load.ts` — seeds `pulsebook_load` (1 verified UTC doctor, 100 patients, fresh HS256 tokens) and writes `load-tests/.data/fixtures.json` without printing tokens.
- `backend/scripts/load-server.ts` — isolated load-test API server (`pulsebook_load`, `pb:load:`, `127.0.0.1:4020`, raised rate limits via env config, middleware active).
- `backend/scripts/bench-explain.ts` — seeds 100,000 bookings + 20,000 audit logs in `pulsebook_bench` and runs `.explain('executionStats')` on all 4 hot queries (fails on `COLLSCAN` or ratio > `1.5`).
- `load-tests/hold-race.js` — k6 v2.4.0 100-VU synchronized hold-race script (`1 × 201`, `99 × 409`, `0` unexpected, `p(95) < 500 ms`).
- `load-tests/slot-discovery.js` — k6 v2.4.0 10-VU 15s 7-day slot discovery script (`rate == 0` failures, `p(95) < 250 ms`).
- `docs/benchmarks.md` — measured Phase 6 machine specs, dataset sizes, k6 cold/warmed race tables, slot discovery, and `.explain()` results.
- `.github/workflows/ci.yml` — GitHub Actions CI pipeline (Node from `.nvmrc`, `docker compose up -d --wait`, safe test-only env vars, `db:indexes`, `lint`, `typecheck`, `test`, `build`).
- `docs/deployment.md` — production deployment guide (Atlas M0 limits, Upstash `noeviction` + BullMQ quota, Render/Railway SMTP & sleep caveats, Vercel `/api/*` rewrite, direct `VITE_SOCKET_URL`, `TRUST_PROXY`, smoke test).
- `README.md` — public repository overview (architecture diagram, double-booking layers, booking state machine, measured benchmarks, local setup with/without Docker, trade-offs; zero links to gitignored docs).

### Backend entry, config & scripts
- `backend/src/server.ts` — connects MongoDB & Redis, starts HTTP listener, handles graceful `SIGINT`/`SIGTERM` shutdown.
- `backend/src/app.ts` — `createApp(deps)` wires Express, middleware, services, routers, and injectable dependencies without listening.
- `backend/src/config/constants.ts` — cookie name/path, headers, API prefix, placeholder secret constant.
- `backend/src/config/env.ts` — Zod v4 environment validation (`loadEnv`, `getEnv`, `loadDotenvIfPresent`) with production safety checks.
- `backend/src/config/logger.ts` — Pino logger with `AsyncLocalStorage` `requestId` mixin and secret redaction.
- `backend/src/config/db.ts` — Mongoose connection, `waitForWritablePrimary` replica set check, ping, disconnect.
- `backend/src/config/redis.ts` — ioredis client (no `keyPrefix` option so BullMQ works in Phase 4), connect, ping, disconnect.
- `backend/scripts/db-indexes.ts` — syncs Mongoose indexes for all 7 models (`autoIndex` is off outside dev).
- `backend/scripts/seed-admin.ts` — idempotently seeds the initial `ADMIN` user and audits creation.
- `backend/scripts/verify-duplicates.ts` — detects duplicate `(doctorId, startTime)` active groups and overlapping pairs; exits non-zero if any exist.

### Models & Repositories
- `backend/src/models/user.model.ts` & `backend/src/repositories/user.repository.ts` — accounts, normalized unique email, hidden `passwordHash`.
- `backend/src/models/refreshToken.model.ts` & `backend/src/repositories/refreshToken.repository.ts` — hashed refresh tokens, rotation claim, family revocation, TTL index.
- `backend/src/models/doctorProfile.model.ts` & `backend/src/repositories/doctorProfile.repository.ts` — doctor timezone, specialty, verification status, `bookingSeq` write guard.
- `backend/src/models/availabilityRule.model.ts` & `backend/src/repositories/availabilityRule.repository.ts` — recurring weekly doctor-local availability windows.
- `backend/src/models/scheduleOverride.model.ts` & `backend/src/repositories/scheduleOverride.repository.ts` — per-date overrides replacing weekly rules.
- `backend/src/models/booking.model.ts` & `backend/src/repositories/booking.repository.ts` — booking documents, partial unique index `uniq_active_doctor_slot`, conditional transitions, metrics aggregation.
- `backend/src/models/auditLog.model.ts` & `backend/src/repositories/auditLog.repository.ts` — immutable audit records and cursor-paginated queries.

### Services, Controllers, Routes & Middlewares
- `backend/src/services/audit.service.ts` — writes `AuditLog` entries with auto-injected `requestId`.
- `backend/src/services/auth.service.ts` — register, login (timing-equalized), refresh rotation/reuse detection, logout, getMe.
- `backend/src/services/doctor.service.ts` — doctor profile CRUD, verified doctor listing, audited admin verification.
- `backend/src/services/availability.service.ts` — transactional rule & override CRUD serialized by `bookingSeq` with conflict reporting.
- `backend/src/services/slot.service.ts` — loads rules, overrides, and active bookings and delegates to `slotEngine.ts`.
- `backend/src/services/lock.service.ts` — Redis `SET NX EX` lock + Lua compare-and-delete (`bypassSlotLockService` for tests).
- `backend/src/services/idempotency.service.ts` — Redis `IN_FLIGHT`/`DONE` wrapper with owner-checked Lua scripts and fail-closed `503`.
- `backend/src/services/booking.service.ts` — transactional hold, confirm, expireHold, cancel, complete, no-show, list, getById.
- `backend/src/services/admin.service.ts` — admin audit log listing and metrics calculation.
- `backend/src/services/notification.service.ts` — Nodemailer transport (Ethereal dev / configured SMTP), `createInMemoryEmailTransport` for tests, and appointment reminder formatting.
- `backend/src/workers/queues.ts` — BullMQ `hold-expiry`, `reminders`, and `maintenance` queues, job ID helpers, and `parseBullRedisOptions` (`maxRetriesPerRequest: null`).
- `backend/src/workers/jobScheduler.ts` — `JobScheduler` interface, `noopJobScheduler`, and real `createBullJobScheduler`.
- `backend/src/workers/holdExpiry.worker.ts` — delayed hold-expiry worker with `moveToDelayed` + `DelayedError` guard.
- `backend/src/workers/reminder.worker.ts` — appointment reminder worker with `remindersSentAt` deduplication and BullMQ retries.
- `backend/src/workers/maintenance.worker.ts` — 60s `upsertJobScheduler('sweep')` sweeper reconciling overdue holds and missing future reminders.
- `backend/src/sockets/rooms.ts` — `doctor:{doctorId}:{YYYY-MM-DD}` room naming, Zod payload validation, and 10-room cap.
- `backend/src/sockets/socketAuth.ts` — Socket.io handshake JWT verification middleware.
- `backend/src/sockets/io.ts` — Socket.io server setup with `@socket.io/redis-adapter`, CORS allowlist, and clean `pubClient`/`subClient` teardown.
- `backend/src/sockets/eventPublisher.ts` — `EventPublisher` interface, `noopEventPublisher`, and sanitized `createSocketEventPublisher`.
- `backend/src/controllers/{health,auth,doctor,availability,booking,admin}.controller.ts` — thin HTTP adapters (no business logic).
- `backend/src/routes/{index,health,auth,doctor,booking,admin}.routes.ts` — route registration (`/doctors/me/*` before `/:doctorId`), middleware chains.
- `backend/src/middlewares/{requestId,validate,authenticate,requireRole,checkOrigin,rateLimit,notFound,errorHandler}.ts` — cross-cutting HTTP middleware.
- `backend/src/validators/{auth,doctor,availability,booking,admin}.validator.ts` — Zod v4 input schemas (`z.strictObject` on bodies).

### Utilities, Types & Phase 4 Interfaces
- `backend/src/utils/AppError.ts` — typed operational error class and error code union.
- `backend/src/utils/apiResponse.ts` — `sendSuccess` / `sendError` envelope helpers.
- `backend/src/utils/asyncContext.ts` — `AsyncLocalStorage` store for `requestId`.
- `backend/src/utils/clock.ts` — injectable `Clock` interface + `systemClock`.
- `backend/src/utils/hash.ts` — `sha256`, `generateOpaqueToken`, Argon2id `hashPassword`/`verifyPassword`.
- `backend/src/utils/tokens.ts` — duration parser and HS256 JWT sign/verify with pinned algorithm.
- `backend/src/utils/redisKeys.ts` — builds prefixed Redis keys (avoids ioredis `keyPrefix`).
- `backend/src/utils/slotEngine.ts` — pure Luxon DST-safe slot expansion, date helpers, and `windowsOverlap`.
- `backend/src/utils/bookingStateMachine.ts` — pure transition rules for every `(from, to, actor, time)` case.
- `backend/src/utils/idempotency.ts` — `stableStringify` and SHA-256 `fingerprintRequest`.
- `backend/src/utils/pagination.ts` — `_id` and compound `(date, _id)` base64url cursor pagination.
- `backend/src/types/{domain,express.d}.ts` — shared constants/DTOs and Express `Request` augmentation.

### Tests
- `backend/vitest.config.ts` — `unit` and `integration` Vitest projects (`fileParallelism: false` for integration).
- `backend/src/tests/setup/{globalSetup,testContext,factories}.ts` — `_test` DB safety guard, index creation, raw-driver DB cleanup, prefixed Redis `SCAN`+`DEL`, ephemeral app helper.
- Unit tests (`backend/src/tests/unit/`): `env.test.ts`, `auth.validator.test.ts`, `tokens.test.ts`, `appError.test.ts`, `hash.test.ts`, `slotEngine.test.ts`, `bookingStateMachine.test.ts`, `idempotency.test.ts`.
- Integration tests (`backend/src/tests/integration/`): `health.test.ts`, `auth.test.ts`, `availability.test.ts`, `booking.test.ts`, `workers.test.ts`, `sockets.test.ts`.

---

## 6. Self-Test (Interview Questions)

Try answering each question out loud before checking the answers at the bottom.

### Phase 1: Foundation, Auth & RBAC
1. Why does PulseBook use opaque SHA-256-hashed refresh tokens instead of stateless JWT refresh tokens?
2. During refresh-token reuse detection, why does `auth.service.ts` store `{ kind: 'REUSED' }` on `txState` instead of throwing `AppError` inside `session.withTransaction()`?
3. What happens when two parallel refresh requests arrive with the same valid cookie?
4. Why does `validate.ts` store parsed query data on `req.validated` instead of reassigning `req.query`?
5. Why is `autoIndex` disabled outside development, and how are indexes created instead?
6. Why does `AuditLog` use `pre` hooks for immutability, and how do integration tests still clean the collection between tests?
7. Why does `config/redis.ts` avoid ioredis's built-in `keyPrefix` option?

### Phase 2: Doctor Profiles, Availability & Slot Engine
8. Why is the doctor's IANA timezone stored on `DoctorProfile` rather than on each `AvailabilityRule` or stored as a UTC offset like `+05:30`?
9. What happens in `slotEngine.ts` during `America/New_York` spring-forward and fall-back transitions?
10. Why did we have to call `localStart.getPossibleOffsets()` explicitly on fall-back days?
11. How does `GET /doctors/:doctorId/slots` handle a doctor-local date that spans two UTC dates (like midnight IST)?
12. Why must `/doctors/me/*` routes be registered before `/doctors/:doctorId` in `doctor.routes.ts`?
13. Why does creating a `ScheduleOverride` over an existing `CONFIRMED` booking return `conflictingBookings` instead of auto-cancelling it?
14. What prevents two concurrent `POST /doctors/me/availability-rules` requests from creating overlapping windows for the same doctor?

### Phase 3: High-Concurrency Booking Core
15. Redis already has `SET NX EX`. Why does PulseBook still need MongoDB's `bookingSeq` guard, overlap query, and partial unique index?
16. Explain the difference between what `uniq_active_doctor_slot` catches vs. what the `bookingSeq` guard + overlap query catches.
17. Why must Redis lock release and idempotency completion use Lua compare-and-owner scripts instead of `GET` followed by `DEL`/`SET`?
18. Why does the partial unique index filter on `status: { $in: ['HELD', 'CONFIRMED'] }` instead of deleting cancelled or expired bookings?
19. What happens if Redis crashes right after MongoDB commits a `POST /bookings/hold` request and before the idempotency cache is written as `DONE`?
20. How do `confirmBooking` and `expireHold` guarantee only one can win if they execute at the exact same millisecond?
21. Why does `holdBooking` call `jobScheduler` and `eventPublisher` *after* `session.withTransaction()` returns instead of inside the callback?
22. Why does the idempotency service delete the Redis key on `5xx` and `429` instead of caching it?

### Phase 4: Background Workers & Real-Time Sync
23. Why does the hold-expiry worker re-read the booking and call `moveToDelayed` + throw `DelayedError` if `holdExpiresAt > now`?
24. Why can't BullMQ custom job IDs contain `:`, and why must worker Redis connections set `maxRetriesPerRequest: null`?
25. What happens if `jobScheduler.scheduleHoldExpiry()` throws right after MongoDB commits a hold?
26. Why does `scheduleReminders` set `removeOnFail: false` and why does `reminder.worker.ts` NOT catch SMTP errors?
27. Why do `slot:held`, `slot:confirmed`, and `slot:released` omit `patientId` and `bookingId`?
28. Why does Socket.io use `@socket.io/redis-adapter` even when Phase 4 runs a single Node process?
29. What is the required graceful shutdown order, and why does it matter?

### Phase 5: React Frontend
30. Why is the access token stored in a JavaScript module variable instead of `localStorage`?
31. Why does `http.ts` combine an in-memory `refreshPromise` with the Web Locks API?
32. How does `CountdownTimer` stay accurate when the user's laptop clock is wrong by 2 minutes?
33. Why does the frontend **patch** React Query cache on `slot:held` / `slot:confirmed` but **refetch** on `slot:released` and socket reconnect?
34. Why did `DoctorSlotsPage` need `activeHoldRef` inside `handleSlotReleased`?

### Phase 6: Load Testing, Query Benchmarks & Regression
35. Why does `hold-race.js` use `setup()` + `sleep()` instead of letting VUs fire immediately?
36. Why does `hold-race.js` call `http.setResponseCallback(http.expectedStatuses(201, 409))`?
37. Why did `load-server.ts` raise rate limits via env config instead of removing the rate-limit middleware?
38. Why did Cold Run 1 take `p(95) = 577.21 ms` while Warmed Runs 1–3 took `148–232 ms`?
39. Why does `bench-explain.ts` fail on `docsExamined / returned > 1.5` in addition to checking for `COLLSCAN`?
40. What prevents `seed-load.ts` and `bench-explain.ts` from accidentally wiping a staging or production database?

### Phase 7: CI, Deployment & Documentation
41. Why does Vercel rewrite `/api/*` to the backend while Socket.io connects directly to `VITE_SOCKET_URL`?
42. Why can't GitHub Actions use simple service containers for MongoDB in PulseBook?
43. Why must `TRUST_PROXY` be set accurately behind Vercel + Render/Railway?
44. What breaks if you deploy PulseBook on Render Free or Railway Free/Trial/Hobby with default Nodemailer SMTP settings?

---

### Answers

1. **Opaque hashed refresh tokens:** Stateless JWTs can't be revoked before expiry. Storing only SHA-256 hashes of random 256-bit tokens allows instant server-side revocation (logout, theft/reuse) while ensuring a database leak doesn't expose usable cookies.
2. **Outcome box in `refresh`:** Throwing inside `withTransaction()` aborts and rolls back the transaction, which would undo both `revokeTokenFamily` and the `REFRESH_TOKEN_REUSE_DETECTED` audit record. Returning via `txState` lets MongoDB commit them first, then throws `401`.
3. **Parallel refreshes:** Both enter transactions and try `claimRefreshTokenForRotation`. The first wins and commits `usedAt`. The second hits a write conflict, retries on a fresh snapshot, sees `usedAt` is set, revokes the family, audits reuse, and returns `401` (exact result: one `200`, one `401`).
4. **Express 5 `req.query`:** Express 5 exposes `req.query` as a read-only getter, so assigning to it throws. `req.validated` keeps parsed/typed inputs safely.
5. **`autoIndex: false`:** Automatic index builds at app startup can block/load production databases unpredictably. `npm run db:indexes` runs explicitly before traffic.
6. **`AuditLog` immutability:** Mongoose `pre` hooks block accidental updates/deletes from application code. Test cleanup calls `collection.deleteMany({})` on the raw MongoDB driver handle (which bypasses Mongoose hooks), strictly guarded to databases ending in `_test`.
7. **No ioredis `keyPrefix`:** BullMQ (planned for Phase 4) explicitly rejects ioredis clients with `keyPrefix`. `redisKeys.ts` prefixes keys explicitly instead.
8. **IANA zone on `DoctorProfile`:** Fixed offsets break on DST changes, and a doctor operates in one canonical schedule zone. Storing rules with a single IANA zone keeps wall-clock schedules consistent and unambiguous across DST.
9. **DST handling:** Spring-forward nonexistent times shift forward when parsed by Luxon; checking that year/month/day/hour/minute match drops them. Fall-back ambiguous times resolve to the earlier UTC offset and are deduplicated by UTC timestamp.
10. **`getPossibleOffsets()`:** Luxon 3.7.2 defaults ambiguous fall-back wall times to the *later* offset (`EST -05:00`), whereas our spec requires the *earlier* offset (`EDT -04:00`). Our DST unit test caught this mismatch, so we explicitly pick the earliest candidate.
11. **Doctor-local date spanning two UTC dates:** `getDoctorLocalDatesInRange` converts both `rangeStart` and `rangeEnd - 1ms` into the doctor's timezone and iterates every local calendar day in between, so Sunday `18:30Z` finds Monday `00:00 IST` rules and tags slots with Monday's `doctorDate`.
12. **Route ordering:** Express matches routes top-down. If `/:doctorId` came first, `GET /doctors/me/profile` would match `:doctorId = "me"` and fail validation or lookup.
13. **Override conflict reporting:** Auto-cancelling confirmed patient appointments silently is dangerous UX/business behavior. Returning `conflictingBookings` lets the doctor review and handle affected patients explicitly.
14. **Concurrent rule overlap prevention:** Both transactions call `bumpDoctorBookingSeq` first, modifying the same `DoctorProfile` document. MongoDB forces the second transaction to retry on a fresh snapshot where it sees the first rule and throws `409 AVAILABILITY_OVERLAP` (rolling back its own `bookingSeq` increment).
15. **Why not Redis alone:** Redis is an optimization that can time out, evict keys, or go down. MongoDB is the source of truth; the lock only sheds contention fast (`409 SLOT_LOCKED`) before hitting the DB.
16. **Unique index vs. `bookingSeq` + overlap query:** `uniq_active_doctor_slot` stops exact duplicate `(doctorId, startTime)` rows even if all app checks fail. It cannot see two *different* start times that overlap (like `09:00–10:00` and `09:30–10:30`). The `bookingSeq` write guard serializes writes per doctor so the overlap query sees committed overlapping bookings.
17. **Lua atomicity:** A separate `GET` + `DEL`/`SET` in Node has a race window where another caller acquires the key in between. Executing the ownership check and mutation inside one Redis Lua script makes it indivisible.
18. **Partial unique index:** Retaining `CANCELLED` and `EXPIRED` documents preserves full audit/history and metrics (`holdConversionRate`, `cancellationRate`). Because the partial index only includes `HELD` and `CONFIRMED`, cancelled/expired rows stop blocking the slot immediately.
19. **Crash recovery via `holdIdempotencyKey`:** When the client retries with the same `Idempotency-Key`, `holdBooking` calls `checkHoldRecovery` (`findBookingByPatientAndHoldKey`) and returns the existing committed booking instead of creating a duplicate (or throws `422` if doctor/startTime changed).
20. **Confirm vs. expire exclusivity:** `conditionalConfirmBooking` filters `status: 'HELD', holdExpiresAt: { $gt: now }`; `conditionalExpireBooking` filters `status: 'HELD', holdExpiresAt: { $lte: now }`. Because `>` and `<=` partition time strictly and both execute as atomic MongoDB `findOneAndUpdate` inside transactions, exactly one can match.
21. **Side effects after commit:** MongoDB's `withTransaction` can automatically retry the callback on transient errors, and the transaction might later abort. Calling schedulers/emitters inside the callback would send duplicate or phantom jobs/events.
22. **Don't cache `5xx`/`429`:** Those are transient failures, not deterministic outcomes. Caching them would permanently poison the client's `Idempotency-Key` for 24 hours; deleting the `IN_FLIGHT` key allows safe retry.
23. **Re-read + `DelayedError`:** The booking may already have been confirmed/cancelled, or clock skew may deliver the job milliseconds early. Re-reading makes the handler idempotent, and `moveToDelayed` + `DelayedError` parks the job until `holdExpiresAt` without consuming a retry attempt.
24. **BullMQ job IDs & `maxRetriesPerRequest: null`:** BullMQ uses `:` internally as a Redis key separator, so custom IDs use `-` (`hold-expire-{id}`). BullMQ workers execute blocking Redis commands (`BRPOPLPUSH`/streams); `ioredis` rejects commands after `maxRetriesPerRequest` unless it is set to `null`.
25. **Enqueue fails after commit:** The hold stays committed (`201` returned, failure logged as a warning). When `holdExpiresAt` passes, either the 60s `maintenance` sweeper (`runSweep`) or Phase 3 lazy expiry inside a new `holdBooking` expires it cleanly.
26. **Reminder retries & dead-letter set:** Letting SMTP errors propagate triggers BullMQ exponential backoff retries (5 attempts). `removeOnFail: false` keeps permanently failed jobs visible in the failed set instead of silently dropping them; `remindersSentAt` is only written after a successful send.
27. **No patient/booking IDs in socket events:** Socket rooms are keyed only by doctor and date, so broadcasting private identifiers would leak who booked a slot to other viewers. Events are only cache-invalidation hints; clients refetch authoritative data over authenticated REST.
28. **Redis adapter for Socket.io:** Without the pub/sub adapter, running 2 API instances means a hold committed on instance A never notifies a client connected to instance B. Installing it now keeps horizontal scaling seamless.
29. **Graceful shutdown order:** `HTTP → sockets → workers → queues → email → Redis → MongoDB`. Stopping inbound traffic first prevents new requests/jobs, draining workers finishes in-flight Mongo writes before DB connections close, and closing all handles avoids open-handle leaks.
30. **In-memory access token:** Any XSS script can read `localStorage` or `sessionStorage`. Keeping the short-lived access token only in JS memory while storing the opaque refresh token in an `HttpOnly`, `SameSite=Strict` cookie shrinks token-theft risk dramatically.
31. **Single-flight + Web Locks:** `refreshPromise` deduplicates parallel `401` retries within one tab. Web Locks (`navigator.locks.request`) serializes refreshes *across* tabs so two tabs don't send the same rotated refresh cookie and trigger `REFRESH_TOKEN_REUSED` family revocation.
32. **Server-offset countdown:** Every `BookingDto` returns `serverTime`. `computeServerOffsetMs(serverTime)` adjusts `Date.now()` by `serverMs - clientMs`, so the displayed countdown matches the backend deadline even if the client clock is skewed.
33. **Patch vs. refetch:** A held/confirmed slot can safely be removed from the visible list immediately. A *released* slot may no longer be bookable (past min-lead time, doctor suspended, or new override added), and reconnect may have missed events — refetching keeps the UI authoritative.
34. **Immediate expiry banner on socket release:** BullMQ's `slot:released` (`reason: 'EXPIRED'`) can arrive and invalidate `my-active-holds` before `CountdownTimer`'s 250ms interval fires `onExpire`. Updating the notice directly inside `handleSlotReleased` prevents a stale `"Slot held!"` banner.
35. **Synchronized release:** Without `startAt = Date.now() + 2000`, early VUs start and finish before late VUs finish initializing, turning a real simultaneous contention test into a staggered loop.
36. **`expectedStatuses(201, 409)`:** In a 100-VU race on one slot, `99 × 409` is the *correct* outcome. Marking `201` and `409` as expected keeps `http_req_failed` at `0.00%` so real unexpected errors (`429`, `500`, `503`) stand out immediately.
37. **Env-configured rate limits:** Removing the middleware stops exercising the Redis-backed rate limiter store and Lua path during load tests. Raising the ceiling via load-test config tests the real pipeline while letting expected `409` conflicts through.
38. **Cold-start latency shift:** Before the first `POST /bookings/hold` burst, V8 hadn't JIT-compiled the route/Zod/booking handlers, Redis hadn't loaded the Lua scripts (`rate-limit-redis`, idempotency, lock), and Mongoose hadn't opened its connection pool. Even `min` shifted from `254 ms` down to `68–123 ms` once warmed.
39. **Ratio gate beyond `COLLSCAN`:** A query can use an index (`IXSCAN`) and still be inefficient (scanning thousands of non-matching keys/documents before filtering). Requiring `docsExamined / returned <= 1.5` proves the index selectivity matches the query shape.
40. **Local URI safety guard:** `assertLocalMongoUri` rejects `mongodb+srv://` and any host outside `localhost`/`127.0.0.1`/`::1`/`[::1]`, and both scripts assert `mongoose.connection.name` equals `pulsebook_load` / `pulsebook_bench` before deleting or inserting anything.
41. **Vercel `/api/*` rewrite vs. direct Socket.io:** Refresh tokens use an `HttpOnly`, `SameSite=Strict` cookie scoped to `/api/v1/auth`, which browsers won't send cross-site. Rewriting `/api/*` keeps REST first-party, while Socket.io authenticates with the in-memory JWT in `auth: { token }` and connects straight to the persistent backend host.
42. **Why `docker-compose.yml` in CI:** GitHub Actions `services:` containers cannot easily pass custom `--replSet rs0` flags or run an `rs.initiate()` healthcheck. `docker compose up -d --wait` starts MongoDB 8.0 as primary `rs0` plus Redis 7.4 with `noeviction`.
43. **`TRUST_PROXY` accuracy:** Without `TRUST_PROXY`, Express sees the reverse proxy's internal IP instead of the client IP (breaking per-IP rate limiting). Setting it too high lets clients spoof `X-Forwarded-For`.
44. **Free-tier SMTP blocks:** Render Free and Railway Free/Trial/Hobby block outbound ports `25`, `465`, and `587`, causing SMTP reminder jobs to time out. Production free tiers require an HTTPS email API (port `443`) or upgrading to a paid tier that allows `465`/`587`.
