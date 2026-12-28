# FILE: Project.md

# PulseBook: Technical Specification and Engineering Standards

---

## 1. Tech Stack and Packages

Pin the major versions below (checked against npm on 2026-12-27), commit the lockfile, and record exact versions in `build.md`. Several are recent majors: **read the installed package's types and changelog instead of relying on remembered APIs.** Changing a pinned major requires an entry in the `build.md` decisions log.

### 1.1 Runtime and infrastructure

| Component | Version |
|---|---|
| Node.js | 26 LTS (`.nvmrc`, `engines`, `@types/node@^26`) |
| TypeScript | `~6.0` (not 7: `typescript-eslint` 8 supports `<6.1.0`) |
| MongoDB | 8.0, single-node replica set `rs0` (local: Community Server; CI: `mongo:8.0`) |
| Redis | 7.4+ API, `noeviction` (local: Memurai Developer; CI: `redis:7.4-alpine`) |

### 1.2 Backend

| Purpose | Package |
|---|---|
| HTTP | `express@^5`, `helmet@^9`, `cors@^2`, `cookie-parser@^1` |
| Database | `mongoose@^9` |
| Redis / queues | `ioredis@^5`, `bullmq@^6` |
| Rate limiting | `express-rate-limit@^8`, `rate-limit-redis@^6` |
| Validation | `zod@^4` |
| Auth | `jsonwebtoken@^9`, `argon2` |
| Time | `luxon@^3` |
| Logging | `pino@^10`, `pino-http@^11`, `pino-pretty` (dev) |
| Real time | `socket.io@^4`, `@socket.io/redis-adapter@^8` |
| Email | `nodemailer@^11` |
| Dev | `tsx`, `eslint@^10`, `typescript-eslint@^8`, `prettier`, `@types/*` where a package ships no types |

### 1.3 Frontend

`react@^19`, `react-dom@^19`, `vite@^8`, `@vitejs/plugin-react`, `react-router@^8`, `@tanstack/react-query@^5`, `axios@^1`, `socket.io-client@^4`, `react-hook-form@^7`, `@hookform/resolvers`, `zod@^4`, `luxon@^3`, `tailwindcss@^4`, `@tailwindcss/vite`.

### 1.4 Testing and DevOps

`vitest@^5`, `@vitest/coverage-v8@^5`, `supertest@^7`, `@playwright/test@^1`, `@testing-library/react`, `jsdom`, `socket.io-client`, k6 (standalone binary, not an npm dependency), Docker Compose v2 (CI only), GitHub Actions.

---

## 2. Folder and Module Structure

```text
pulsebook/
├── .github/workflows/ci.yml
├── .gitignore
├── .nvmrc
├── .env.example
├── docker-compose.yml
├── package.json                  # npm workspaces + root scripts
├── tsconfig.base.json
├── eslint.config.js
├── PLAN.md  Project.md  build.md  README.md
├── docs/                         # benchmarks.md, deployment.md
├── load-tests/
│   ├── hold-race.js
│   ├── slot-discovery.js
│   └── .data/                    # gitignored fixtures
├── backend/
│   ├── package.json
│   ├── tsconfig.json
│   ├── vitest.config.ts
│   ├── scripts/
│   │   ├── db-indexes.ts  seed-admin.ts  seed-demo.ts
│   │   └── seed-load.ts  bench-explain.ts  verify-duplicates.ts
│   └── src/
│       ├── app.ts                # createApp(deps): configured Express app, no listen
│       ├── server.ts             # connect, start workers + sockets, listen, shutdown
│       ├── config/               # env.ts db.ts redis.ts logger.ts constants.ts
│       ├── models/               # user, refreshToken, doctorProfile, availabilityRule,
│       │                         # scheduleOverride, booking, auditLog (*.model.ts)
│       ├── repositories/         # one *.repository.ts per model; all queries live here
│       ├── services/             # auth, doctor, availability, slot, booking, lock,
│       │                         # idempotency, audit, notification, metrics (*.service.ts)
│       ├── controllers/          # auth, doctor, availability, booking, admin, health
│       ├── routes/               # one router per controller + index.ts
│       ├── middlewares/          # requestId, authenticate, requireRole, validate,
│       │                         # rateLimit, errorHandler, notFound
│       ├── validators/           # Zod schemas and inferred DTO types
│       ├── workers/              # queues.ts, jobScheduler.ts, holdExpiry.worker.ts,
│       │                         # reminder.worker.ts, maintenance.worker.ts
│       ├── sockets/              # io.ts, socketAuth.ts, rooms.ts, eventPublisher.ts
│       ├── utils/                # AppError.ts, apiResponse.ts, slotEngine.ts,
│       │                         # bookingStateMachine.ts, clock.ts, hash.ts,
│       │                         # redisKeys.ts, asyncContext.ts
│       ├── types/                # express.d.ts, domain.ts
│       └── tests/
│           ├── setup/            # globalSetup.ts, testContext.ts, factories.ts
│           ├── unit/
│           └── integration/
└── frontend/
    ├── package.json  tsconfig.json  vite.config.ts  playwright.config.ts  index.html
    ├── e2e/                      # *.spec.ts + fixtures
    └── src/
        ├── main.tsx  App.tsx  router.tsx  index.css
        ├── api/                  # http.ts (axios + refresh), auth, doctors, bookings, admin
        ├── features/
        │   ├── auth/  doctors/  slots/  bookings/
        │   └── doctor-dashboard/  admin/
        ├── components/           # shared UI
        ├── hooks/                # useCountdown, useSlotRoom, useViewerTimezone
        ├── lib/                  # queryClient.ts, socket.ts, time.ts, errors.ts
        ├── types/                # api.ts (mirrors backend DTOs)
        └── tests/
```

Layering: `routes → controllers → services → repositories → models`. Controllers hold no business logic. Services never touch `req`/`res`. `utils/slotEngine.ts` and `utils/bookingStateMachine.ts` are pure.

---

## 3. Database Schemas and Indexing

Conventions: `timestamps: true` on all models; `autoIndex: false` outside development (run `db:indexes`); `doctorId` and `patientId` always reference `User._id`. Mongoose 9 middleware uses synchronous or `async` functions without `next`.

### 3.1 `User`

```ts
import { Schema, model, type Types } from 'mongoose';

export const ROLES = ['PATIENT', 'DOCTOR', 'ADMIN'] as const;
export type Role = (typeof ROLES)[number];

export interface IUser {
  _id: Types.ObjectId;
  email: string;
  passwordHash: string;
  fullName: string;
  role: Role;
  timezone: string; // IANA, display and notification preference
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const userSchema = new Schema<IUser>(
  {
    email: { type: String, required: true, lowercase: true, trim: true, maxlength: 254 },
    passwordHash: { type: String, required: true, select: false },
    fullName: { type: String, required: true, trim: true, maxlength: 120 },
    role: { type: String, enum: ROLES, required: true },
    timezone: { type: String, required: true, default: 'UTC' },
    isActive: { type: Boolean, default: true },
  },
  { timestamps: true },
);
userSchema.index({ email: 1 }, { unique: true });
userSchema.index({ role: 1, createdAt: -1 });

export const User = model<IUser>('User', userSchema);
```

### 3.2 `RefreshToken`

```ts
export interface IRefreshToken {
  _id: Types.ObjectId;
  userId: Types.ObjectId;
  tokenHash: string;            // SHA-256 of an opaque 256-bit random token
  familyId: string;             // UUID, one per login
  expiresAt: Date;
  usedAt: Date | null;          // set when rotated
  revokedAt: Date | null;
  replacedByTokenHash: string | null;
  userAgent?: string;
  ip?: string;
  createdAt: Date;
  updatedAt: Date;
}

const refreshTokenSchema = new Schema<IRefreshToken>(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    tokenHash: { type: String, required: true },
    familyId: { type: String, required: true },
    expiresAt: { type: Date, required: true },
    usedAt: { type: Date, default: null },
    revokedAt: { type: Date, default: null },
    replacedByTokenHash: { type: String, default: null },
    userAgent: String,
    ip: String,
  },
  { timestamps: true },
);
refreshTokenSchema.index({ tokenHash: 1 }, { unique: true });
refreshTokenSchema.index({ familyId: 1 });
refreshTokenSchema.index({ userId: 1 });
refreshTokenSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
```

**Rotation:** atomically claim with `findOneAndUpdate({ tokenHash, usedAt: null, revokedAt: null, expiresAt: { $gt: now } }, { usedAt: now })`, then issue a successor in the same family. If the claim fails and the token exists with `usedAt` set, revoke the whole family, audit `REFRESH_TOKEN_REUSE_DETECTED`, return `401 REFRESH_TOKEN_REUSED`. Claim and successor insert run in one transaction.

### 3.3 `DoctorProfile`

```ts
export const VERIFICATION = ['PENDING', 'VERIFIED', 'REJECTED', 'SUSPENDED'] as const;

export interface IDoctorProfile {
  _id: Types.ObjectId;
  userId: Types.ObjectId;
  timezone: string;        // IANA zone that anchors availability
  specialty: string;
  bio: string;
  verificationStatus: (typeof VERIFICATION)[number];
  bookingSeq: number;      // write guard, see §5.5
  createdAt: Date;
  updatedAt: Date;
}

const doctorProfileSchema = new Schema<IDoctorProfile>(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    timezone: { type: String, required: true },
    specialty: { type: String, required: true, trim: true, maxlength: 80 },
    bio: { type: String, default: '', maxlength: 2000 },
    verificationStatus: { type: String, enum: VERIFICATION, default: 'PENDING' },
    bookingSeq: { type: Number, default: 0 },
  },
  { timestamps: true },
);
doctorProfileSchema.index({ userId: 1 }, { unique: true });
doctorProfileSchema.index({ verificationStatus: 1, specialty: 1 });
```

### 3.4 `AvailabilityRule`

```ts
export interface IAvailabilityRule {
  _id: Types.ObjectId;
  doctorId: Types.ObjectId;
  dayOfWeek: 0 | 1 | 2 | 3 | 4 | 5 | 6; // 0 = Sunday. Luxon: dt.weekday % 7
  startTime: string;                    // "HH:mm", doctor-local
  endTime: string;                      // "HH:mm", must be > startTime
  slotDurationMinutes: number;
  bufferMinutes: number;
  createdAt: Date;
  updatedAt: Date;
}

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

const availabilityRuleSchema = new Schema<IAvailabilityRule>(
  {
    doctorId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    dayOfWeek: { type: Number, required: true, min: 0, max: 6 },
    startTime: { type: String, required: true, match: HHMM },
    endTime: { type: String, required: true, match: HHMM },
    slotDurationMinutes: { type: Number, required: true, min: 5, max: 240 },
    bufferMinutes: { type: Number, default: 0, min: 0, max: 120 },
  },
  { timestamps: true },
);
availabilityRuleSchema.index({ doctorId: 1, dayOfWeek: 1, startTime: 1 }, { unique: true });
```

The IANA zone lives on `DoctorProfile`, not on each rule. Overlap between rules is rejected in the service inside a transaction that first bumps `bookingSeq`.

### 3.5 `ScheduleOverride`

```ts
export interface IOverrideWindow {
  startTime: string;
  endTime: string;
  slotDurationMinutes: number;
  bufferMinutes: number;
}
export interface IScheduleOverride {
  _id: Types.ObjectId;
  doctorId: Types.ObjectId;
  date: string;                 // "YYYY-MM-DD", doctor-local calendar date
  isUnavailable: boolean;
  windows: IOverrideWindow[];   // empty if unavailable; non-empty otherwise
  reason?: string;
  createdAt: Date;
  updatedAt: Date;
}

const windowSchema = new Schema<IOverrideWindow>(
  {
    startTime: { type: String, required: true, match: HHMM },
    endTime: { type: String, required: true, match: HHMM },
    slotDurationMinutes: { type: Number, required: true, min: 5, max: 240 },
    bufferMinutes: { type: Number, default: 0, min: 0, max: 120 },
  },
  { _id: false },
);
const scheduleOverrideSchema = new Schema<IScheduleOverride>(
  {
    doctorId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    date: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ },
    isUnavailable: { type: Boolean, required: true },
    windows: { type: [windowSchema], default: [] },
    reason: { type: String, maxlength: 200 },
  },
  { timestamps: true },
);
scheduleOverrideSchema.index({ doctorId: 1, date: 1 }, { unique: true });
```

An override **replaces** all weekly rules for its date. Vacations are a date range in the request, stored as one document per date (max 90).

### 3.6 `Booking`

```ts
export const BOOKING_STATUSES = [
  'HELD', 'CONFIRMED', 'EXPIRED', 'CANCELLED', 'COMPLETED', 'NO_SHOW',
] as const;
export type BookingStatus = (typeof BOOKING_STATUSES)[number];
export const ACTIVE_STATUSES: BookingStatus[] = ['HELD', 'CONFIRMED'];

export interface IBooking {
  _id: Types.ObjectId;
  doctorId: Types.ObjectId;
  patientId: Types.ObjectId;
  startTime: Date;              // UTC
  endTime: Date;                // UTC
  status: BookingStatus;
  holdExpiresAt: Date;          // UTC, retained for history
  confirmedAt?: Date;
  cancelledAt?: Date;
  cancelledBy?: Types.ObjectId;
  cancelledByRole?: Role;
  cancellationReason?: string;
  closedAt?: Date;              // COMPLETED or NO_SHOW
  visitReason?: string;
  holdIdempotencyKey?: string;
  confirmIdempotencyKey?: string;
  reminderJobIds: { t24h?: string; t1h?: string };
  remindersSentAt: { t24h?: Date; t1h?: Date };
  createdAt: Date;
  updatedAt: Date;
}

const bookingSchema = new Schema<IBooking>(
  {
    doctorId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    patientId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    startTime: { type: Date, required: true },
    endTime: { type: Date, required: true },
    status: { type: String, enum: BOOKING_STATUSES, required: true },
    holdExpiresAt: { type: Date, required: true },
    confirmedAt: Date,
    cancelledAt: Date,
    cancelledBy: { type: Schema.Types.ObjectId, ref: 'User' },
    cancelledByRole: { type: String, enum: ROLES },
    cancellationReason: { type: String, maxlength: 500 },
    closedAt: Date,
    visitReason: { type: String, maxlength: 500 },
    holdIdempotencyKey: String,
    confirmIdempotencyKey: String,
    reminderJobIds: { t24h: String, t1h: String },
    remindersSentAt: { t24h: Date, t1h: Date },
  },
  { timestamps: true },
);

// THE double-booking guarantee. $in in a partial filter requires MongoDB 6.0+.
bookingSchema.index(
  { doctorId: 1, startTime: 1 },
  {
    name: 'uniq_active_doctor_slot',
    unique: true,
    partialFilterExpression: { status: { $in: ['HELD', 'CONFIRMED'] } },
  },
);
bookingSchema.index({ doctorId: 1, status: 1, startTime: 1 }, { name: 'doctor_schedule' });
bookingSchema.index({ patientId: 1, startTime: -1, _id: -1 }, { name: 'patient_history' });
bookingSchema.index(
  { holdExpiresAt: 1 },
  { name: 'overdue_holds', partialFilterExpression: { status: 'HELD' } },
);
bookingSchema.index(
  { patientId: 1, holdIdempotencyKey: 1 },
  { name: 'hold_recovery', partialFilterExpression: { holdIdempotencyKey: { $exists: true } } },
);
bookingSchema.index({ startTime: -1, _id: -1 }, { name: 'admin_list' });
```

### 3.7 `AuditLog`

```ts
export const AUDIT_ACTIONS = [
  'USER_REGISTERED', 'REFRESH_TOKEN_REUSE_DETECTED', 'DOCTOR_VERIFICATION_CHANGED',
  'AVAILABILITY_RULE_CREATED', 'AVAILABILITY_RULE_UPDATED', 'AVAILABILITY_RULE_DELETED',
  'OVERRIDE_CREATED', 'OVERRIDE_DELETED',
  'BOOKING_HELD', 'BOOKING_CONFIRMED', 'BOOKING_CANCELLED', 'BOOKING_EXPIRED',
  'BOOKING_COMPLETED', 'BOOKING_NO_SHOW',
] as const;

export interface IAuditLog {
  _id: Types.ObjectId;
  actorId: Types.ObjectId | null;       // null for SYSTEM
  actorRole: Role | 'SYSTEM';
  action: (typeof AUDIT_ACTIONS)[number];
  entityType: 'User' | 'DoctorProfile' | 'AvailabilityRule' | 'ScheduleOverride' | 'Booking';
  entityId: Types.ObjectId;
  fromStatus?: string;
  toStatus?: string;
  metadata?: Record<string, unknown>;   // never secrets or tokens
  requestId?: string;
  createdAt: Date;
}

const auditLogSchema = new Schema<IAuditLog>(
  {
    actorId: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    actorRole: { type: String, enum: [...ROLES, 'SYSTEM'], required: true },
    action: { type: String, enum: AUDIT_ACTIONS, required: true },
    entityType: { type: String, required: true },
    entityId: { type: Schema.Types.ObjectId, required: true },
    fromStatus: String,
    toStatus: String,
    metadata: Schema.Types.Mixed,
    requestId: String,
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);
auditLogSchema.index({ entityType: 1, entityId: 1, createdAt: -1 });
auditLogSchema.index({ actorId: 1, createdAt: -1 });
auditLogSchema.index({ action: 1, createdAt: -1 });
auditLogSchema.index({ createdAt: -1, _id: -1 });

const immutable = () => { throw new Error('AuditLog is immutable'); };
auditLogSchema.pre(
  ['updateOne', 'updateMany', 'findOneAndUpdate', 'replaceOne', 'findOneAndReplace',
   'deleteOne', 'deleteMany', 'findOneAndDelete'],
  immutable,
);
auditLogSchema.pre('save', function () {
  if (!this.isNew) immutable();
});
```

These hooks guard application code only (`bulkWrite` and the raw driver bypass them). Never call those on `AuditLog`, and restrict the production database role.

---

## 4. REST API and WebSocket Specification

### 4.1 General

- Base path `/api/v1`. Protected routes need `Authorization: Bearer <accessToken>`.
- `x-request-id` is accepted (if a valid UUID) or generated, and always returned.
- Dates in JSON are ISO 8601 UTC with `Z`.
- Lists use cursor pagination: `?cursor=&limit=` (default 20, max 100); `meta.nextCursor`.
- `GET /health` (process up) and `GET /ready` (MongoDB ping + Redis `PING`, `503` if either fails) are unversioned and public.

### 4.2 Endpoints

All protected routes can return `401`, `403`, `429`; all inputs can return `400 VALIDATION_ERROR`.

| Ph | Method and path (under `/api/v1`) | Access | Headers | Request | Success response | Other statuses |
|---|---|---|---|---|---|---|
| 1 | `POST /auth/register` | Public | | `RegisterDto` | 201 `AuthDto` + cookie | 409 |
| 1 | `POST /auth/login` | Public | | `{email,password}` | 200 `AuthDto` + cookie | 401 |
| 1 | `POST /auth/refresh` | Cookie | `Origin` | none | 200 `AuthDto` + new cookie | 401 |
| 1 | `POST /auth/logout` | Cookie | `Origin` | none | 204 | |
| 1 | `GET /auth/me` | Any | Auth | none | 200 `UserDto` | |
| 2 | `GET /doctors` | Any | Auth | `?specialty&cursor&limit` | 200 `DoctorDto[]` (verified only) | |
| 2 | `GET /doctors/me/profile` | DOCTOR | Auth | none | 200 `DoctorDto` | |
| 2 | `PUT /doctors/me/profile` | DOCTOR | Auth | `{timezone,specialty,bio}` | 200 `DoctorDto` | |
| 2 | `GET /doctors/:doctorId` | Any | Auth | none | 200 `DoctorDto` | 404 |
| 2 | `GET /doctors/:doctorId/slots` | Any | Auth | `?from&to` | 200 `SlotsDto` | 404 |
| 2 | `GET /doctors/me/availability-rules` | DOCTOR | Auth | none | 200 `RuleDto[]` | |
| 2 | `POST /doctors/me/availability-rules` | DOCTOR | Auth | `RuleInput` | 201 `RuleDto` | 409 |
| 2 | `PATCH /doctors/me/availability-rules/:ruleId` | DOCTOR | Auth | partial `RuleInput` | 200 `RuleDto` | 404, 409 |
| 2 | `DELETE /doctors/me/availability-rules/:ruleId` | DOCTOR | Auth | none | 204 | 404 |
| 2 | `GET /doctors/me/overrides` | DOCTOR | Auth | `?from&to` (dates) | 200 `OverrideDto[]` | |
| 2 | `POST /doctors/me/overrides` | DOCTOR | Auth | `OverrideInput` | 201 `OverrideResultDto` | 409 |
| 2 | `DELETE /doctors/me/overrides/:overrideId` | DOCTOR | Auth | none | 204 | 404 |
| 2 | `GET /admin/doctors` | ADMIN | Auth | `?status&cursor` | 200 `DoctorDto[]` | |
| 2 | `PATCH /admin/doctors/:doctorId/verification` | ADMIN | Auth | `{status,reason?}` | 200 `DoctorDto` | 404 |
| 3 | `POST /bookings/hold` | PATIENT | Auth, `Idempotency-Key` | `{doctorId,startTime}` | 201 `BookingDto` | 404, 409, 422, 503 |
| 3 | `POST /bookings/:id/confirm` | PATIENT (owner) | Auth, `Idempotency-Key` | `{visitReason?}` | 200 `BookingDto` | 404, 409, 422, 503 |
| 3 | `POST /bookings/:id/cancel` | PATIENT (owner), DOCTOR (assigned), ADMIN | Auth | `{reason?}` (required for ADMIN) | 200 `BookingDto` | 404 |
| 3 | `POST /bookings/:id/complete` | DOCTOR (assigned) | Auth | none | 200 `BookingDto` | 404 |
| 3 | `POST /bookings/:id/no-show` | DOCTOR (assigned) | Auth | none | 200 `BookingDto` | 404 |
| 3 | `GET /bookings` | Any (scoped by role) | Auth | `?status&from&to&cursor&limit` | 200 `BookingDto[]` | |
| 3 | `GET /bookings/:id` | Owner, assigned doctor, ADMIN | Auth | none | 200 `BookingDto` | 404 |
| 3 | `GET /admin/audit-logs` | ADMIN | Auth | `?entityType&entityId&action&actorId&cursor` | 200 `AuditLogDto[]` | |
| 3 | `GET /admin/metrics` | ADMIN | Auth | `?from&to` | 200 `MetricsDto` | |

Register `/doctors/me/*` routes **before** `/doctors/:doctorId`.

### 4.3 State machine

| From | To | Who | Condition |
|---|---|---|---|
| (none) | `HELD` | PATIENT | valid free slot |
| `HELD` | `CONFIRMED` | owning PATIENT | `now < holdExpiresAt` |
| `HELD` | `EXPIRED` | SYSTEM | `now >= holdExpiresAt` |
| `HELD` | `CANCELLED` | owning PATIENT, assigned DOCTOR, ADMIN | any time |
| `CONFIRMED` | `CANCELLED` | owning PATIENT | `startTime - now > CANCELLATION_WINDOW_MINUTES` |
| `CONFIRMED` | `CANCELLED` | assigned DOCTOR | `now < startTime` |
| `CONFIRMED` | `CANCELLED` | ADMIN | any time (override; reason required) |
| `CONFIRMED` | `COMPLETED` / `NO_SHOW` | assigned DOCTOR | `now >= endTime` |

`EXPIRED`, `CANCELLED`, `COMPLETED`, `NO_SHOW` are terminal. Anything else is `400`. Every transition is a **conditional atomic update** that includes the expected current status in its filter; never read, modify, then `save()`.

### 4.4 DTOs

```ts
type Iso = string;

interface RegisterDto {
  email: string; password: string;          // 10-128 chars
  fullName: string; role: 'PATIENT' | 'DOCTOR';
  timezone: string;
  specialty?: string;                       // required when role = DOCTOR
}
interface UserDto { id: string; email: string; fullName: string; role: Role; timezone: string }
interface AuthDto { user: UserDto; accessToken: string }

interface DoctorDto {
  doctorId: string; fullName: string; specialty: string; bio: string;
  timezone: string; verificationStatus: string;
}
interface RuleInput {
  dayOfWeek: number; startTime: string; endTime: string;
  slotDurationMinutes: number; bufferMinutes: number;
}
type RuleDto = RuleInput & { id: string };

interface OverrideInput {
  startDate: string; endDate?: string;      // YYYY-MM-DD, doctor-local
  isUnavailable: boolean;
  windows?: Omit<RuleInput, 'dayOfWeek'>[];
  reason?: string;
}
type OverrideDto = {
  id: string; date: string; isUnavailable: boolean;
  windows: Omit<RuleInput, 'dayOfWeek'>[]; reason?: string;
};
interface OverrideResultDto { overrides: OverrideDto[]; conflictingBookings: BookingDto[] }

interface SlotsDto {
  doctorId: string; doctorTimezone: string;
  slots: { startTime: Iso; endTime: Iso; doctorDate: string }[];
}
interface BookingDto {
  id: string; doctorId: string; patientId: string;
  startTime: Iso; endTime: Iso; status: BookingStatus;
  holdExpiresAt: Iso; doctorDate: string; visitReason?: string;
  cancellationReason?: string; createdAt: Iso;
  serverTime: Iso;                          // lets the client correct clock skew
}
interface AuditLogDto {
  id: string; actorId: string | null; actorRole: string; action: string;
  entityType: string; entityId: string; fromStatus?: string; toStatus?: string;
  requestId?: string; createdAt: Iso;
}
interface MetricsDto {
  bookingsByStatus: Record<BookingStatus, number>;
  holdConversionRate: number;               // confirmed at least once / holds created
  cancellationRate: number;
  verifiedDoctors: number; pendingDoctors: number;
}
```

### 4.5 Socket.io

- Handshake: `auth: { token: <accessToken> }`. Verify signature and expiry. CORS uses the same allowlist as HTTP. Reconnect supplies a fresh token.
- Room: `doctor:{doctorId}:{YYYY-MM-DD}` where the date is **doctor-local**.
- Max 10 rooms per socket. Payloads are Zod-validated.

| Direction | Event | Payload |
|---|---|---|
| client → server | `slots:join` | `{ doctorId, date }`, ack `{ ok, error? }` |
| client → server | `slots:leave` | `{ doctorId, date }`, ack |
| server → client | `slot:held` | `SlotEvent & { holdExpiresAt: Iso }` |
| server → client | `slot:confirmed` | `SlotEvent` |
| server → client | `slot:released` | `SlotEvent & { reason: 'EXPIRED' \| 'CANCELLED' }` |

```ts
interface SlotEvent {
  eventId: string; doctorId: string; date: string;
  startTime: Iso; endTime: Iso; emittedAt: Iso;
}
```

Payloads never contain patient IDs, names, or booking IDs.

---

## 5. Engineering, Testing and Agent Rules

### 5.1 Response envelope

```json
{ "success": true, "data": {}, "meta": { "requestId": "uuid", "nextCursor": null } }
```
```json
{ "success": false,
  "error": { "code": "SLOT_UNAVAILABLE", "message": "That time was just taken.", "details": [] },
  "meta": { "requestId": "uuid" } }
```
`204` has no body.

### 5.2 `AppError` taxonomy

`class AppError extends Error { constructor(status, code, message, details?) }`

| Status | Codes |
|---|---|
| 400 | `VALIDATION_ERROR`, `IDEMPOTENCY_KEY_REQUIRED`, `INVALID_STATE_TRANSITION`, `HOLD_EXPIRED`, `CANCELLATION_WINDOW_CLOSED`, `APPOINTMENT_NOT_ENDED`, `SLOT_NOT_BOOKABLE` |
| 401 | `UNAUTHENTICATED`, `TOKEN_EXPIRED`, `INVALID_CREDENTIALS`, `REFRESH_TOKEN_REUSED` |
| 403 | `FORBIDDEN` |
| 404 | `NOT_FOUND`, `DOCTOR_NOT_FOUND`, `BOOKING_NOT_FOUND` |
| 409 | `SLOT_LOCKED`, `SLOT_UNAVAILABLE`, `IDEMPOTENCY_IN_PROGRESS`, `DUPLICATE_RESOURCE`, `AVAILABILITY_OVERLAP` |
| 422 | `IDEMPOTENCY_KEY_REUSED` |
| 429 | `RATE_LIMITED` |
| 500 / 503 | `INTERNAL_ERROR` / `SERVICE_UNAVAILABLE` |

The error middleware maps Zod errors to `400`, Mongo `11000` to `409` (by index name), JWT errors to `401`, Redis connection errors to `503`, and everything unknown to `500` without leaking stack traces.

### 5.3 Zod validation pattern

Express 5 exposes `req.query` as a getter, so never assign parsed values back to it.

```ts
export const validate =
  (schemas: { body?: z.ZodType; params?: z.ZodType; query?: z.ZodType }): RequestHandler =>
  (req, _res, next) => {
    req.validated = {
      body: schemas.body?.parse(req.body ?? {}),
      params: schemas.params?.parse(req.params),
      query: schemas.query?.parse(req.query),
    };
    next();
  };
```

Every route declares schemas for every input it reads. Use `z.strictObject` for bodies.

### 5.4 Idempotency algorithm

Applies to `POST /bookings/hold` and `POST /bookings/:id/confirm`. Order: rate limit → authenticate → role → validate → idempotency → service.

1. Require `Idempotency-Key` as a UUID, else `400`.
2. `hash = sha256(stableStringify({ params, body }))`.
3. `key = {prefix}idem:{userId}:{method}:{routePattern}:{idempotencyKey}`.
4. `SET key {state:'IN_FLIGHT', hash, owner} NX EX 30`.
5. If it exists: different hash → `422`; `IN_FLIGHT` → `409 IDEMPOTENCY_IN_PROGRESS`; `DONE` → replay stored status and `data` with header `Idempotent-Replayed: true` (`meta.requestId` is the new request's).
6. Run the handler, which returns `{ status, body }` without sending.
7. Success or deterministic `4xx`: owner-checked Lua write of `DONE` with TTL 86400. `429`, `5xx`, or thrown unknown error: owner-checked delete.
8. Persist **before** sending the response.

**Crash recovery:** the booking stores `holdIdempotencyKey` / `confirmIdempotencyKey`. Before returning `409` or `400` for one of these routes, the service checks whether this patient's own booking already carries this key; if so, it returns that booking as success. A match with a different `doctorId` or `startTime` is `422`.

### 5.5 Hold algorithm and transaction guidelines

1. `startTimeISO = new Date(startTime).toISOString()`; reject a past time.
2. `SET {prefix}lock:slot:{doctorId}:{startTimeISO} {userId} NX EX {HOLD_TTL_SECONDS}` (default 300). If it fails → `409 SLOT_LOCKED`, without querying MongoDB (the only exception is the recovery check in §5.4 when the lock's value is the caller's own ID).
3. In `session.withTransaction()`:
   1. `DoctorProfile.findOneAndUpdate({ userId: doctorId, verificationStatus: 'VERIFIED' }, { $inc: { bookingSeq: 1 } })`; none → `404`. This makes concurrent writers for one doctor conflict and retry, which closes the overlapping-but-different-start race that the unique index cannot see.
   2. Load rules and override; confirm `startTime` is exactly a generated slot, else `400 SLOT_NOT_BOOKABLE`; derive `endTime` server-side.
   3. Expire overlapping overdue holds (with audit).
   4. Overlap query: active status, `startTime < newEnd`, `endTime > newStart`; any → `409 SLOT_UNAVAILABLE`.
   5. Insert `Booking` (`HELD`) and `AuditLog`.
4. After commit: enqueue expiry job, emit `slot:held`. Log failures; do not fail the request.
5. On any failure: compare-and-delete the lock.

Compare-and-delete:
```lua
if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) end
return 0
```

Lock release also happens after confirm (the database now protects the slot) and after cancel and expiry, always with the booking's `patientId` as the expected value.

Transaction rules:
- Use `withTransaction()`; it retries `TransientTransactionError` and `UnknownTransactionCommitResult`. Do not write a second retry loop around it.
- Callbacks must be safe to re-run: no emails, sockets, jobs, or outer-variable accumulation inside.
- Pass `session` to **every** operation; run them sequentially, never with `Promise.all`.
- `create` with a session takes an array: `Booking.create([doc], { session })`.
- Read concern `snapshot`, write concern `majority`.
- `E11000` is not retried: map to `409`.
- Use `returnDocument: 'after'` on find-and-update.

### 5.6 Jobs

| Queue | Job ID | Delay | Notes |
|---|---|---|---|
| `hold-expiry` | `hold-expire-{bookingId}` | `holdExpiresAt - now` (300000 ms) | 5 attempts |
| `reminders` | `reminder-t24h-{bookingId}`, `reminder-t1h-{bookingId}` | until T-24h / T-1h | skip if already past; 5 attempts, exponential from 30 s |
| `maintenance` | scheduler `sweep` | every 60 s | expire overdue holds; recreate missing reminders not yet sent |

- BullMQ custom job IDs must not contain `:`.
- Do **not** use the ioredis `keyPrefix` option (BullMQ rejects it). Build app keys with `redisKeys.ts`; give BullMQ `prefix: {REDIS_KEY_PREFIX}bull`.
- Worker connections need `maxRetriesPerRequest: null`.
- Handlers re-read the booking and are idempotent. If an expiry job fires early, `moveToDelayed` and throw `DelayedError`.
- Reminders are at-least-once; `remindersSentAt` minimizes duplicates.
- Shutdown order: stop HTTP, close sockets, `worker.close()`, queues, Redis, MongoDB.

### 5.7 Security and observability

- Access token: HS256, 15 min, claims `sub`, `role`; pin `algorithms` on verify. Passwords: argon2id.
- Refresh cookie: `pb_refresh`, `HttpOnly`, `Secure`, `SameSite=Strict`, path `/api/v1/auth`, 7 days. `COOKIE_SECURE=false` is allowed only in development and test. Refresh and logout also check `Origin` against the allowlist.
- Rate limits (Redis store): global per IP; auth per IP (strict); booking writes per user (strict).
- CORS: explicit allowlist with credentials, never `*`.
- Pino JSON logs with `requestId` via `AsyncLocalStorage`; redact `authorization`, `cookie`, `password`, tokens. No `console.*` (ESLint `no-console: error`).

### 5.8 `.env.example`

```dotenv
NODE_ENV=development
PORT=4000
MONGODB_URI=mongodb://localhost:27017/pulsebook?replicaSet=rs0
REDIS_URL=redis://localhost:6379
REDIS_KEY_PREFIX=pb:dev:

JWT_ACCESS_SECRET=replace-with-at-least-32-random-bytes
JWT_ACCESS_TTL=15m
REFRESH_TOKEN_TTL_DAYS=7
COOKIE_SECURE=false
CORS_ORIGINS=http://localhost:5173
TRUST_PROXY=0
LOG_LEVEL=info

HOLD_TTL_SECONDS=300
CANCELLATION_WINDOW_MINUTES=120
BOOKING_MIN_LEAD_MINUTES=10
BOOKING_MAX_ADVANCE_DAYS=60
IDEMPOTENCY_TTL_SECONDS=86400
IDEMPOTENCY_LOCK_TTL_SECONDS=30
SWEEPER_INTERVAL_MS=60000

RATE_LIMIT_WINDOW_MS=60000
RATE_LIMIT_GLOBAL_MAX=300
RATE_LIMIT_AUTH_MAX=10
RATE_LIMIT_BOOKING_MAX=20

SMTP_HOST=smtp.ethereal.email
SMTP_PORT=587
SMTP_USER=
SMTP_PASS=
EMAIL_FROM="PulseBook <no-reply@pulsebook.local>"

SEED_ADMIN_EMAIL=admin@pulsebook.local
SEED_ADMIN_PASSWORD=

# frontend/.env
VITE_API_BASE_URL=/api/v1
VITE_SOCKET_URL=http://localhost:4000
```

The Vite dev server proxies `/api` to port 4000. Commit `.env.example` only.

`.gitignore` minimum:
```gitignore
node_modules/
dist/
build/
coverage/
.env
.env.*
!.env.example
*.log
*.tsbuildinfo
playwright-report/
test-results/
load-tests/.data/
.DS_Store
```

`docker-compose.yml` (CI only):
```yaml
services:
  mongo:
    image: mongo:8.0
    command: ["mongod", "--replSet", "rs0", "--bind_ip_all"]
    ports: ["127.0.0.1:27017:27017"]
    volumes: ["mongo-data:/data/db"]
    healthcheck:
      test: ["CMD-SHELL", "mongosh --quiet --eval \"try { rs.status() } catch (e) { rs.initiate({_id:'rs0',members:[{_id:0,host:'localhost:27017'}]}) }; if (!db.hello().isWritablePrimary) quit(1)\""]
      interval: 5s
      timeout: 10s
      retries: 20
      start_period: 10s
  redis:
    image: redis:7.4-alpine
    command: ["redis-server", "--maxmemory-policy", "noeviction", "--appendonly", "yes"]
    ports: ["127.0.0.1:6379:6379"]
    volumes: ["redis-data:/data"]
    healthcheck:
      test: ["CMD", "redis-cli", "ping"]
      interval: 5s
      retries: 20
volumes:
  mongo-data:
  redis-data:
```

The replica member is advertised as `localhost`, so the backend connects from the host.

### 5.8.1 Local services (Windows, no Docker)

1. **Memurai Developer:** `winget install Memurai.MemuraiDeveloper`. Free for development and testing only; it shuts down after 10 days of uptime (`Start-Service Memurai` brings it back). Check `memurai-cli ping` returns `PONG`, and `memurai-cli config get maxmemory-policy` returns `noeviction` (set it in `memurai.conf` if not, then restart the service).
2. **MongoDB:** install Community Server 8.0 as a service, plus `mongosh`. Merge into `mongod.cfg` (keep the existing `storage.dbPath`; do not repeat the `storage:` key):
```yaml
storage:
  wiredTiger:
    engineConfig:
      cacheSizeGB: 0.5
replication:
  replSetName: rs0
```
3. Restart the MongoDB service, then initiate once:
```
mongosh --eval "rs.initiate({_id:'rs0',members:[{_id:0,host:'localhost:27017'}]})"
```

The connection strings in `.env.example` work unchanged.

### 5.9 Testing rules

Root scripts: `test` (all Vitest), `test:unit`, `test:integration`, `test:e2e`, `test:load`, `lint`, `typecheck`, `db:indexes`, `verify:duplicates`, `bench:explain`, `seed:admin`, `seed:demo`, `seed:load`.

- Test env: database `pulsebook_test`, prefix `pb:test:`. Setup **aborts** unless the database name ends in `_test`.
- Global setup connects and builds all indexes before any test.
- `fileParallelism: false` for integration tests (shared database). Concurrency is created inside tests with `Promise.all`.
- Between tests: `deleteMany({})` through the **raw driver collection** (model hooks block `AuditLog` deletes), and `SCAN` + `DEL` on the test prefix. Never `FLUSHALL`/`FLUSHDB`.
- Inject a `Clock` for time-dependent logic. Do not use fake timers with real Redis or BullMQ; use short TTLs or past timestamps.
- Supertest uses `createApp()` without listening.
- Assert status, error `code`, **and** database state.
- Race tests raise rate limits through test config, not by removing middleware.
- Playwright starts its own servers against a `pulsebook_e2e_test` database with a short hold TTL.

k6 race script (`load-tests/hold-race.js`):

```js
import http from 'k6/http';
import { sleep } from 'k6';
import { Counter } from 'k6/metrics';

const fx = JSON.parse(open('./.data/fixtures.json')); // { baseUrl, doctorId, startTime, tokens[100] }
const created = new Counter('hold_created');
const conflict = new Counter('hold_conflict');
const unexpected = new Counter('hold_unexpected');
http.setResponseCallback(http.expectedStatuses(201, 409));

export const options = {
  scenarios: { race: { executor: 'per-vu-iterations', vus: 100, iterations: 1, maxDuration: '30s' } },
  thresholds: {
    hold_created: ['count==1'],
    hold_conflict: ['count==99'],
    hold_unexpected: ['count==0'],
    http_req_duration: ['p(95)<500'],
  },
};

export function setup() { return { startAt: Date.now() + 2000 }; }

export default function (data) {
  sleep(Math.max(0, (data.startAt - Date.now()) / 1000)); // release all VUs together
  const res = http.post(
    `${fx.baseUrl}/api/v1/bookings/hold`,
    JSON.stringify({ doctorId: fx.doctorId, startTime: fx.startTime }),
    { headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${fx.tokens[__VU - 1]}`,
      'Idempotency-Key': crypto.randomUUID(),
    } },
  );
  created.add(res.status === 201 ? 1 : 0);
  conflict.add(res.status === 409 ? 1 : 0);
  unexpected.add(res.status !== 201 && res.status !== 409 ? 1 : 0);
}
```

`verify-duplicates.ts` exits non-zero if active bookings contain any group of `(doctorId, startTime)` with count > 1, or any time overlap per doctor.

### 5.10 Code standards

`strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`; `"module": "NodeNext"`; explicit `rootDir` and `types: ["node"]`. No `any` without a comment explaining why. Named exports. Functions do one thing. Comments explain why.

### 5.11 AI agent rules (mandatory)

1. **NEVER run any Git command** (`git init`, `add`, `commit`, `push`, `pull`, `checkout`, `switch`, `branch`, `reset`, `restore`, `stash`, `rebase`, `status`, `diff`, or any other), including through scripts or tools. The human does all version control.
2. Read `PLAN.md`, `Project.md`, `build.md` first. Work only on the current phase.
3. Never read out, print, or commit secrets. Never edit a real `.env` without being asked.
4. Never skip or weaken tests, never mock MongoDB or Redis for lock, transaction, or index tests, never disable lint rules to pass.
5. Report failures honestly. Record only output actually produced; never invent test counts or benchmark numbers.
6. Do not run Docker commands or ask to install Docker; local services run natively (§5.8.1). If a service is down, tell the human.
7. Ask before destructive actions (deleting volumes, dropping non-test databases) or changing a spec'd decision.
8. End each phase by updating `build.md`, then stop and wait for sign-off.
