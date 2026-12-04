# MySQL 8.4 Migration Impact Assessment & Technical Report

**Target Project:** `adamas-care-website` (Next.js 14 App Router, TypeScript, Prisma 6)  
**Proposed Change:** Migrate database layer from PostgreSQL (Neon Serverless) to MySQL 8.4 in Docker  
**Assessment Type:** Read-Only Codebase Audit & Architectural Impact Analysis  
**Date:** November 2026  

---

## Table of Contents
1. [Executive Summary](#1-executive-summary)
2. [Part A — Detailed Breakage Analysis](#2-part-a--detailed-breakage-analysis)
   - [A.1 Prisma Schema & Data Types](#a1-prisma-schema--data-types)
   - [A.2 Application Queries & Query Engine](#a2-application-queries--query-engine)
   - [A.3 Booking Concurrency & Advisory Locks (Highest Risk)](#a3-booking-concurrency--advisory-locks-highest-risk)
   - [A.4 Neon & PostgreSQL Specific Infrastructure](#a4-neon--postgresql-specific-infrastructure)
   - [A.5 Authentication, Sessions & Token Lifecycle](#a5-authentication-sessions--token-lifecycle)
   - [A.6 Data Semantics & Silent Behavioral Changes](#a6-data-semantics--silent-behavioral-changes)
   - [A.7 Database Seeds & Utility Scripts](#a7-database-seeds--utility-scripts)
   - [A.8 Test Suite Impact](#a8-test-suite-impact)
   - [A.9 Continuous Integration (CI/CD)](#a9-continuous-integration-cicd)
   - [A.10 Serverless Hosting Compatibility (Netlify & Vercel)](#a10-serverless-hosting-compatibility-netlify--vercel)
   - [A.11 Dependency Analysis](#a11-dependency-analysis)
   - [A.12 Data Migration, Dependency Graph & ETL Strategy](#a12-data-migration-dependency-graph--etl-strategy)
3. [Part B — Infrastructure Comparison: Current vs MySQL in Docker](#3-part-b--infrastructure-comparison-current-vs-mysql-in-docker)
4. [Part C — Impact Scorecard, Roadmap & Strategic Recommendation](#4-part-c--impact-scorecard-roadmap--strategic-recommendation)
   - [C.1 Impact Scorecard](#c1-impact-scorecard)
   - [C.2 Overall Codebase Metric & Ranked Top 5 Risks](#c2-overall-codebase-metric--ranked-top-5-risks)
   - [C.3 Pre-Migration Verification & Backup Checklist](#c3-pre-migration-verification--backup-checklist)
   - [C.4 Architectural Options & Verdict](#c4-architectural-options--verdict)
   - [C.5 Phased Implementation Plan & Rollback Runbooks](#c5-phased-implementation-plan--rollback-runbooks)
5. [Verified Findings vs Unverified Assumptions](#5-verified-findings-vs-unverified-assumptions)
6. [Decisions & Clarifications Required from Product Owner](#6-decisions--clarifications-required-from-product-owner)

---

## 1. Executive Summary

Moving `adamas-care-website` from **PostgreSQL (Neon)** to **MySQL 8.4** is **technically feasible but poses severe structural blockers and substantial operational regression risks**. It cannot be accomplished by simply changing `provider = "mysql"` in `prisma/schema.prisma`. 

### Key Blockers Identified:
1. **Prisma Schema Incompatibility (BLOCKER):** Scalar lists (`String[]`) used in `Feedback.overallTags`, `FeedbackEmployeeRating.tags`, and `FeedbackServiceRating.tags` are completely unsupported by Prisma on MySQL. Prisma CLI will refuse to generate client or validate schema until schema and code are rewritten.
2. **Core Concurrency Crash (BLOCKER):** Double-booking prevention in `app/api/bookings/route.ts:364` and hero carousel cap enforcement in `app/api/admin/hero-images/route.ts:242` rely directly on PostgreSQL-exclusive transactional advisory locks (`pg_advisory_xact_lock(hashtext(...))`). MySQL does not have `hashtext` or transactional advisory locks; these endpoints will crash on every booking and hero upload.
3. **Prisma Typecheck Compilation Failure (HIGH):** The filter `{ mode: "insensitive" }` is used in 4 authentication and OAuth queries. When Prisma Client is compiled for MySQL, `mode` is removed from string filter types, causing `tsc` and Next.js production builds to fail.
4. **Data Truncation Hazards (HIGH):** In MySQL, Prisma defaults `String` to `VARCHAR(191)` and `Bytes` to `BLOB` (64 KB). Multiple fields (e.g. `HeroImageAsset.desktopWebp` up to 250 KB, `DeviceToken.token` up to 4096 chars, long descriptions, JSON fields) will fail with database truncation or key-length violation errors unless explicitly mapped.
5. **Hosting Architecture Mismatch (CRITICAL):** The app is currently deployed on **Netlify** serverless functions (`OpenNext`). Connecting serverless AWS Lambda instances to a self-hosted Docker MySQL on a laptop or unmanaged VPS creates catastrophic connection exhaustion, public attack surfaces, and 100-200ms latency overheads per query.

---

## 2. Part A — Detailed Breakage Analysis

### A.1 Prisma Schema & Data Types
**File:** [prisma/schema.prisma](file:///d:/vsasaaadada/adamas-care-website/prisma/schema.prisma)

| Item | Severity | Code Citation | Technical Root Cause | Resolution & Effort |
| :--- | :--- | :--- | :--- | :--- |
| **Scalar Lists (`String[]`)** | **BLOCKER** | `prisma/schema.prisma:576, 608, 625` | `overallTags String[]`, `tags String[]` (in `Feedback`, `FeedbackEmployeeRating`, `FeedbackServiceRating`). PostgreSQL supports native array types (`TEXT[]`). MySQL has no native array types. Prisma explicitly rejects scalar lists on MySQL. | Change fields to `Json` or create normalized join models (e.g. `FeedbackTag`). Update all API handlers and frontend serialization. **Effort: M** |
| **Default String Mapping (`VARCHAR(191)`)** | **HIGH** | `prisma/schema.prisma:92, 93, 125, 156, 173, 177, 363, 497, 533, 577` | In Prisma with PostgreSQL, `String` maps to `text`. In MySQL, Prisma maps bare `String` to `VARCHAR(191)`. Long descriptions, bios, reviews, `AuditLog.details` (stores raw JSON), `SystemSetting.value` (stores raw JSON), and `HeroImage.blurDataUrl` (base64 WebP) will truncate or throw `Data too long for column`. | Add explicit `@db.Text` or `@db.LongText` to 14+ fields across models. **Effort: S** |
| **Binary Asset Column Size (`Bytes`)** | **HIGH** | `prisma/schema.prisma:547-548` | `desktopWebp Bytes` (comment: `<= 250 KB`), `mobileWebp Bytes` (comment: `<= 100 KB`). In MySQL, Prisma maps `Bytes` to `BLOB`, which has a hard maximum of **65,535 bytes (64 KB)**. Uploading hero images will fail with `Data too long for column 'desktopWebp'`. | Annotate columns with `@db.MediumBlob` (supports up to 16 MB). **Effort: S** |
| **Push Device Token Unique Key Limit** | **HIGH** | `prisma/schema.prisma:436`, `app/api/devices/register/route.ts:13` | `DeviceToken.token` has `@unique`. Zod schema validates `token` up to 4096 chars. In MySQL `utf8mb4`, max InnoDB key length is 3072 bytes (or 767 bytes in legacy configurations). A `VARCHAR(191)` cannot store long FCM/WebPush tokens, while `VARCHAR(1024)` exceeds unique index limits. | Store a SHA-256 hash `tokenHash` with `@unique`, storing the raw token in a non-unique `TEXT` column. **Effort: M** |
| **Enums Storage Engine** | **MEDIUM** | `prisma/schema.prisma:11-43, 283-289, 326-331, 555-565` | 9 enums (`UserRole`, `Gender`, `ServiceAudience`, `BookingStatus`, `WaitlistStatus`, `LoyaltyTransactionType`, `RedemptionStatus`, `FeedbackStatus`, `FeedbackSource`). Postgres uses top-level `CREATE TYPE ... AS ENUM`. MySQL stores enums as inline column definitions `ENUM(...)`. Schema modifications require full table column alters. | Automatically generated by Prisma for MySQL, but schema migrations will alter table definitions rather than type definitions. **Effort: S** |

**Schema Inventory:**
- **Models:** 29 models
- **Enums:** 9 enums
- **Indexes:** 45 `@@index` declarations
- **Compound Uniques:** 10 `@@unique` declarations (plus 14 inline `@unique` fields)
- **Total Fields:** 378 fields

---

### A.2 Application Queries & Query Engine

| Item | Severity | Code Citation | Technical Root Cause | Resolution & Effort |
| :--- | :--- | :--- | :--- | :--- |
| **`mode: "insensitive"` in Prisma Queries** | **BLOCKER** | `app/api/auth/login/route.ts:45`<br>`app/api/auth/register/route.ts:96`<br>`lib/oauth-auth.ts:174`<br>`lib/oauth-auth.ts:328` | Prisma generates different TypeScript filter types per database provider. For PostgreSQL, `StringFilter` contains `mode?: 'default' \| 'insensitive'`. For MySQL, Prisma omits `mode` because MySQL collations handle case-insensitivity natively. Passing `mode: "insensitive"` causes TypeScript compilation errors and Prisma runtime validation failure. | Remove `mode: "insensitive"` from all 4 locations (relying on MySQL's `utf8mb4_unicode_ci` or normalizing with `.toLowerCase()`). **Effort: S** |
| **Information Schema Introspection** | **LOW** | `scripts/verify-token-tables.ts:5-8` | Raw queries query PostgreSQL `information_schema.columns` and `information_schema.tables` expecting lowercase keys (`column_name`, `table_name`). MySQL on Linux may return uppercase keys or enforce case sensitivity based on `lower_case_table_names`. | Update script column parsing to case-insensitive accessor. **Effort: S** |
| **Health Check Raw Query** | **NONE** | `app/api/health/route.ts:15` | `await db.$queryRaw`SELECT 1`;` | Fully compatible with MySQL 8.4 syntax. **Effort: None** |

---

### A.3 Booking Concurrency & Advisory Locks (Highest Risk)
**Files:** [app/api/bookings/route.ts](file:///d:/vsasaaadada/adamas-care-website/app/api/bookings/route.ts), [app/api/admin/hero-images/route.ts](file:///d:/vsasaaadada/adamas-care-website/app/api/admin/hero-images/route.ts), [tests/edge01-concurrent.test.ts](file:///d:/vsasaaadada/adamas-care-website/tests/edge01-concurrent.test.ts)

#### How Concurrency & Double-Booking Protection Works Today:
1. **Transaction Entry:** When a customer requests a booking at `POST /api/bookings`, an interactive Prisma transaction `db.$transaction(async (tx) => { ... })` begins.
2. **Postgres Advisory Lock Acquisition:** At `app/api/bookings/route.ts:364`, the app executes:
   ```ts
   await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${employeeId}))`;
   ```
   - `hashtext(employeeId)` converts the employee string ID into a 32-bit signed integer.
   - `pg_advisory_xact_lock(...)` acquires an exclusive lock scoped **strictly to the transaction**.
   - Any concurrent booking attempt for the same specialist blocks until the first transaction completes.
   - The lock automatically releases on `COMMIT` or `ROLLBACK`, eliminating lock leakage risk.
3. **Overlap Verification:** Under the safety of the lock, `tx.booking.findFirst` searches for active (`confirmed` or `pending`) bookings overlapping the requested time window (`timeToMinutes(slotStart) < overlapping.slotEnd && ...`).
4. **Resolution:** If overlapping, an error `CONFLICT` is thrown, catching at line 448 and returning HTTP 409. If clear, the booking is inserted.
5. **Architectural Gap Discovered in Audit:** In `app/api/bookings/route.ts:358`, a comment claims a partial unique index on `(employeeId, slotStart) WHERE status IN ('confirmed', 'pending')` acts as a backstop. **Verification against `prisma/schema.prisma` and `prisma/migrations` proves this partial unique index does NOT exist in the database.** Concurrency protection is 100% dependent on the PostgreSQL advisory lock!
6. **Waitlist Vulnerability Discovered:** In `app/api/waitlist/[id]/claim/route.ts:148-196`, waitlist slot claims **do not use the advisory lock or a transaction at all**. They check `containsInterval(...)` in application memory and call `db.booking.create(...)`. A normal booking and a waitlist claim can race.

#### Why it Breaks on MySQL 8.4:
- Neither `pg_advisory_xact_lock` nor `hashtext` exist in MySQL.
- Executing this query on MySQL throws fatal syntax error: `FUNCTION hashtext does not exist`.

#### Replacement Concurrency Design for MySQL:
* **Option 1: Pessimistic Row Lock (`SELECT ... FOR UPDATE`) [RECOMMENDED]**
  - Lock the existing specialist's record in the `Employee` table inside the transaction:
    ```ts
    await tx.$executeRaw`SELECT id FROM \`Employee\` WHERE id = ${employeeId} FOR UPDATE`;
    ```
  - **Pros:** Native to MySQL InnoDB; automatically released on commit or rollback; zero connection-leak risk; transaction-scoped.
  - **Prisma Caveat:** Interactive transactions in Prisma hold a dedicated connection for their duration. Ensure transaction timeout (`timeout: 10000`) is configured.
* **Option 2: MySQL Named User Locks (`GET_LOCK` / `RELEASE_LOCK`) [HIGH RISK]**
  - MySQL provides `GET_LOCK(str, timeout)` and `RELEASE_LOCK(str)`.
  - **Fatal Flaw in Prisma:** MySQL named locks are **connection-scoped, not transaction-scoped**. If a transaction fails, times out, or throws an unhandled error before `RELEASE_LOCK()` executes, the connection returns to Prisma’s connection pool **with the lock still held**. Subsequent requests will deadlock until connection termination.
* **Hero Carousel Lock Replacement:**
  - `app/api/admin/hero-images/route.ts:242` executes `SELECT pg_advisory_xact_lock(7483921)`.
  - In MySQL, replace with row-locking a dedicated row in `SystemSetting` (`SELECT \`key\` FROM SystemSetting WHERE \`key\` = 'hero_image_lock' FOR UPDATE`).
* **Effort: M**

---

### A.4 Neon & PostgreSQL Specific Infrastructure

| Item | Severity | Code Citation | Technical Root Cause | Resolution & Effort |
| :--- | :--- | :--- | :--- | :--- |
| **Prisma Datasource Configuration** | **BLOCKER** | `prisma/schema.prisma:6-9` | `provider = "postgresql"` and `directUrl = env("DIRECT_URL")`. `directUrl` is tailored for poolers (PgBouncer/Neon). | Change provider to `"mysql"`, remove `directUrl`. **Effort: S** |
| **Database Connection String Parameters** | **BLOCKER** | `.env: line 8, 9` | `.env` uses Neon connection string with `postgresql://`, `sslmode=require`, `channel_binding=require`, `pgbouncer=true`. MySQL connection parser fails on these parameters. | Format URL as `mysql://user:pass@host:3306/db?connection_limit=10`. **Effort: S** |
| **Prisma Engine Adapters** | **LOW (INFO)** | `lib/db.ts:1-13` | Code uses standard `new PrismaClient()`. Neither `@prisma/adapter-neon` nor `@neondatabase/serverless` is used in application source code. | No library teardown required; standard Prisma client switches to MySQL engine cleanly. **Effort: S** |

---

### A.5 Authentication, Sessions & Token Lifecycle

| Item | Severity | Code Citation | Technical Root Cause | Resolution & Effort |
| :--- | :--- | :--- | :--- | :--- |
| **Date Storage & Server Timezone Offset** | **HIGH** | `prisma/schema.prisma:224, 240, 468, 587`<br>`app/api/auth/reset-password/route.ts:92`<br>`app/api/auth/verify-email/route.ts:97` | In PostgreSQL, `DateTime` maps to `TIMESTAMP(3)` (UTC). In MySQL, it maps to `DATETIME(3)`. MySQL `DATETIME` stores raw wall-clock time without timezone metadata. If MySQL Docker container runs in host time (e.g. Asia/Kolkata +05:30) while Node.js queries compare `new Date()` (UTC), OTP expirations (15-minute window) and claim expiries will either fail prematurely or linger for 5.5 hours. | MySQL Docker daemon **must** be launched with `--default-time-zone='+00:00'`. **Effort: S** |
| **Refresh Token Hashes & JTI Storage** | **LOW** | `lib/refresh-tokens.ts:20-39`<br>`prisma/schema.prisma:207-208` | `tokenHash` stores SHA-256 hex strings (64 chars) and `jti` stores 32 hex chars. Both fit comfortably inside MySQL's default `VARCHAR(191)` unique indexes. | No schema change needed for these two specific fields. **Effort: S** |
| **Refresh Token Concurrency** | **MEDIUM** | `lib/refresh-tokens.ts:50-78` | Token rotation (`verifyAndRevokeRefreshToken`) checks `findUnique` and then calls `update`. Under rapid concurrent requests, race conditions occur independently of DB provider. | Wrap rotation in a transaction with row lock. **Effort: S** |

---

### A.6 Data Semantics & Silent Behavioral Changes

| Feature | PostgreSQL (Neon) | MySQL 8.4 (Docker) | Impact on Adamas Care Website | Severity |
| :--- | :--- | :--- | :--- | :--- |
| **Collation & Casing** | Case-sensitive (`default`) | Case-insensitive (`utf8mb4_0900_ai_ci` or `utf8mb4_unicode_ci`) | `User.email` lookup is natively case-insensitive. In PostgreSQL, `admin@test.com` and `ADMIN@test.com` are distinct strings; in MySQL, they collide under unique constraint (beneficial for emails, but dangerous if arbitrary case-sensitive IDs are assumed). | **MEDIUM** |
| **Trailing Whitespace** | Exact byte match (`'a ' != 'a'`) | `PAD SPACE` collation treats `'a ' == 'a'` in comparisons | If user submits names or codes with trailing whitespace, MySQL may treat them as identical to trimmed versions. | **LOW** |
| **Boolean Types** | Native `boolean` (`true`/`false`) | `TINYINT(1)` (`1`/`0`) | Prisma maps this transparently in ORM queries. However, raw SQL queries or data dumps/imports will see integer values. | **LOW** |
| **Default Result Ordering** | Heap order / physical disk order | Clustered Primary Key order | Queries lacking an explicit `orderBy` will return rows ordered by Primary Key rather than insertion sequence. | **LOW** |
| **LIKE Wildcards** | Backslash is literal unless escaped | Backslash is default escape character | User search inputs containing `\` behave differently in pattern matching. | **LOW** |

---

### A.7 Database Seeds & Utility Scripts

| Script / Command | File / Location | Status on MySQL | Required Changes |
| :--- | :--- | :--- | :--- |
| `npm run db:seed` | `prisma/seed.ts` | **BREAKS** | Relies on `prisma.service.deleteMany()`. In MySQL, foreign key checks without pre-deleting child references (`BookingService`, `EmployeeService`) will throw foreign key constraint errors (`1451`). Needs proper deletion cascade or `SET FOREIGN_KEY_CHECKS=0`. |
| `npm run db:import-services` | `prisma/import-services.ts` | **BREAKS** | Cascades deletes; encounters similar foreign key order restrictions in MySQL. |
| `npm run db:seed-dev-bookings`| `scripts/seed-dev-bookings.ts` | **WORKS (WITH SCHEMA FIX)** | Standard Prisma client calls; works once schema scalar list blocker is resolved. |
| `verify-token-tables.ts` | `scripts/verify-token-tables.ts:5-8` | **BREAKS** | Postgres-specific `information_schema` query casing. |
| `acceptance-db.ts` | `scripts/acceptance-db.ts` | **WORKS** | Uses high-level Prisma client operations. |
| `package.json` missing scripts | `package.json:21-23` | **ALREADY BROKEN** | `scripts/backfill-loyalty-points.ts`, `scripts/seed-holidays.ts`, `scripts/seed-test-user.ts` are listed in `package.json` but **do not exist on disk**. |

---

### A.8 Test Suite Impact

#### Test Suite Inventory:
- **Total Test Files:** 36 test files (27 in `tests/`, 9 in `lib/`)
- **Total Test Cases:** 450 `it/test` blocks
- **Tests with Live DB Execution:** 6 test files
- **Tests with Mocked Prisma/DB:** 11 test files
- **Pure Unit / Utility Tests:** 19 test files

#### Breakage Breakdown:
1. `tests/edge01-concurrent.test.ts` (**FAIL IMMEDIATELY**): Directly executes `SELECT pg_advisory_xact_lock(hashtext(${TEST_EMPLOYEE_ID}))` against live database. Throws syntax error on MySQL.
2. `tests/bookings-ownership.test.ts` (**FAIL ON SEED/FK**): Executes live database mutations against `db.booking`, `db.user`.
3. `tests/availability-dates-batch.test.ts` (**FAIL ON CONNECTION**): Hits live database endpoints.
4. `tests/dashboard-background.test.ts` (**FAIL ON CONNECTION**): Hits live database.
5. `tests/image-field.test.ts` (**FAIL ON CONNECTION**): Hits live database.
6. `lib/auth-oauth.test.ts` (**FAIL ON TS BUILD**): Calls `lib/oauth-auth.ts`, which contains `{ mode: "insensitive" }`.

---

### A.9 Continuous Integration (CI/CD)
**File:** [.github/workflows/ci.yml](file:///d:/vsasaaadada/adamas-care-website/.github/workflows/ci.yml)

- **Current State:**
  - CI runs `npm ci`, `npx prisma generate`, `npm run lint`, `npx tsc --noEmit`, and `npm run build`.
  - Line 40-43 explicitly **skips test suite**:
    ```yaml
    # tests/ is intentionally gitignored (local-only), so CI cannot run `npm test`
    - name: Tests (skipped — tests/ not tracked in git)
      run: echo "tests/ is excluded from the repository by .gitignore"
    ```
  - `DATABASE_URL` is passed as `${{ secrets.DATABASE_URL }}` for Prisma generation and build time.
- **Impact of MySQL Migration:**
  - `npm run build` will fail immediately due to TypeScript errors on `mode: "insensitive"` in `login/register/oauth`.
  - CI has **no PostgreSQL service container**; it connects to Neon via secrets. If MySQL is in Docker locally, CI needs either a GitHub Actions MySQL service container (`services: mysql: image: mysql:8.4`) or an external hosted MySQL test database.

---

### A.10 Serverless Hosting Compatibility (Netlify & Vercel)
**Files:** [netlify.toml](file:///d:/vsasaaadada/adamas-care-website/netlify.toml), [netlify/functions/reminders-cron.mjs](file:///d:/vsasaaadada/adamas-care-website/netlify/functions/reminders-cron.mjs), [vercel.json](file:///d:/vsasaaadada/adamas-care-website/vercel.json)

1. **Inability to Reach Local Docker:**
   - The production app is deployed on Netlify (`https://adamas-care.netlify.app`). Netlify runs serverless functions in AWS Lambda.
   - An AWS Lambda function **cannot connect to `localhost:3306`** on a developer laptop or private Docker container.
2. **Serverless Connection Starvation:**
   - Neon provides a managed PgBouncer proxy holding thousands of connections.
   - MySQL 8.4 has a default `max_connections = 151`. In serverless environments, every concurrent Lambda cold start creates a new Prisma Client connection pool. Under traffic spikes, serverless instances instantly exhaust MySQL connections (`ERROR 1040 (HY000): Too many connections`), rendering the site offline.
3. **Latency Penalty:**
   - Serverless invocations in AWS regions communicating with a remote self-hosted VPS MySQL over the public internet incur 50–150ms round-trip latency **per database query**. Server-side rendered pages making 3 sequential queries will suffer a 300–500ms TTFB degradation.
4. **Cron Execution Loss:**
   - `netlify/functions/reminders-cron.mjs` triggers reminders every 10 minutes on Netlify.
   - If the app is moved out of Netlify into Docker, Netlify cron ceases to function, requiring external cron scheduling (systemd, crontab, or GitHub Actions).

---

### A.11 Dependency Analysis
**File:** [package.json](file:///d:/vsasaaadada/adamas-care-website/package.json)

- **PostgreSQL-specific packages:** Surprisingly, none installed! No `pg`, `pg-pool`, `@neondatabase/serverless`, `@prisma/adapter-neon`, or `connect-pg-simple`.
- **Prisma Client:** Uses standard `@prisma/client: ^6.19.3` and `prisma: ^6.19.3`. Prisma officially supports MySQL 8.0+.
- **Conclusion:** No Node package uninstallation required.

---

### A.12 Data Migration, Dependency Graph & ETL Strategy

#### Foreign Key Topological Dependency Hierarchy (Load Order):
To import data into MySQL without disabling foreign key checks, tables must be loaded in strict dependency sequence:

```mermaid
flowchart TD
  subgraph Level 0 - Root Parents
    U[User]
    S[Service]
    E[Employee]
    T[Testimonial]
    A[AuditLog]
    H[Holiday]
    SS[SystemSetting]
    HI[HeroImage]
  end

  subgraph Level 1 - First-tier Children
    AI[AuthIdentity] --> U
    RT[RefreshToken] --> U
    PRT[PasswordResetToken] --> U
    EVT[EmailVerificationToken] --> U
    UR[UserReliability] --> U
    DT[DeviceToken] --> U
    N[Notification] --> U
    EA[EmployeeAvailability] --> E
    AO[AvailabilityOverride] --> E
    ES[EmployeeService] --> S
    ES --> E
    LR[LoyaltyReward] --> S
    HIA[HeroImageAsset] --> HI
  end

  subgraph Level 2 - Core Operations
    B[Booking] --> U
    B --> S
    B --> E
    W[Waitlist] --> U
    W --> E
    W --> S
  end

  subgraph Level 3 - Dependent Transactions
    LT[LoyaltyTransaction] --> U
    LT --> B
    RR[RewardRedemption] --> U
    RR --> LR
    RR --> B
    NL[NotificationLog] --> B
    BS[BookingService] --> B
    BS --> S
    F[Feedback] --> B
    F --> U
  end

  subgraph Level 4 - Granular Ratings
    FER[FeedbackEmployeeRating] --> F
    FER --> E
    FSR[FeedbackServiceRating] --> F
    FSR --> S
  end
```

#### Field-Level ETL Transformation Matrix:

| Table | Column | PostgreSQL Source | MySQL Target | Transformation Logic |
| :--- | :--- | :--- | :--- | :--- |
| `Feedback` | `overallTags` | `TEXT[]` array | `JSON` or `TEXT` | `JSON.stringify(row.overallTags)` |
| `FeedbackEmployeeRating` | `tags` | `TEXT[]` array | `JSON` or `TEXT` | `JSON.stringify(row.tags)` |
| `FeedbackServiceRating` | `tags` | `TEXT[]` array | `JSON` or `TEXT` | `JSON.stringify(row.tags)` |
| `HeroImageAsset` | `desktopWebp`, `mobileWebp` | `bytea` | `MEDIUMBLOB` | Raw byte buffer transfer |
| All Tables | All Boolean fields | `boolean` (`true`/`false`) | `TINYINT(1)` (`1`/`0`) | `val ? 1 : 0` |
| All Tables | `createdAt`, `updatedAt`, `date` | `TIMESTAMP(3)` | `DATETIME(3)` | Format to ISO UTC string |

#### Migration Strategy Evaluation:
1. **Approach 1: Custom Dual-Client Node.js Script [RECOMMENDED]**
   - Initialize two Prisma Clients: `prismaPg` (Postgres) and `prismaMy` (MySQL).
   - Read batches from PG, apply transformations in memory, write to MySQL in topological order.
   - **Pros:** Handles array-to-JSON transformations cleanly; type-safe; validates data integrity.
   - **Cons:** Moderate execution time for large datasets (approx. 5–15 minutes).
2. **Approach 2: pgloader**
   - Open-source migration tool (`pgloader pgsql://... mysql://...`).
   - **Pros:** Fast streaming.
   - **Cons:** Fails on Postgres native string arrays (`TEXT[]`); maps MySQL types inconsistently with Prisma conventions.
3. **Downtime Estimate:** 30 to 60 minutes maintenance window.

---

## 3. Part B — Infrastructure Comparison: Current vs MySQL in Docker

| Dimension | Current Architecture (PostgreSQL on Neon) | Proposed Architecture (MySQL 8.4 in Docker) | Repository Evidence / Specific Impact |
| :--- | :--- | :--- | :--- |
| **`DATABASE_URL` Format** | `postgresql://user:pass@ep-pooler.neon.tech/neondb?sslmode=require&pgbouncer=true&connection_limit=10` | `mysql://app_user:pass@127.0.0.1:3306/adamas_care?connection_limit=10` | [`.env:8`](file:///d:/vsasaaadada/adamas-care-website/.env#L8). All pooler, ssl, and channel binding query params must be removed. |
| **Direct / Shadow URL** | `DIRECT_URL` points to direct endpoint `ep-odd-water.neon.tech` bypassing PgBouncer | Not required in production. For `prisma migrate dev` shadow DB, a second database `adamas_care_shadow` is required. | [`prisma/schema.prisma:8`](file:///d:/vsasaaadada/adamas-care-website/prisma/schema.prisma#L8). `directUrl` directive must be deleted from schema. |
| **Database Driver** | `@prisma/client` with Rust Postgres query engine binary | `@prisma/client` with Rust MySQL query engine binary | Prisma automatically switches internal engine upon `prisma generate`. |
| **Connection Pooling** | Managed Neon PgBouncer holding up to 10,000 idle serverless connections | Local Prisma connection pool (`connection_limit=10`) directly against MySQL daemon | MySQL default `max_connections=151`. In serverless, lacks a pooler; leads to connection exhaustion. |
| **SSL / TLS** | Mandated (`sslmode=require`, `channel_binding=require`) | Disabled by default in Docker local network; required if hosted externally | [`.env:8-9`](file:///d:/vsasaaadada/adamas-care-website/.env#L8-L9). In Docker compose, TLS is omitted; for remote access, TLS certs must be generated. |
| **Time Zone & Charset** | UTC storage (`TIMESTAMP(3)`), UTF-8 | Defaults to server system time and `latin1` or `utf8mb4_0900_ai_ci` | Docker MySQL command **must** include: `--character-set-server=utf8mb4 --collation-server=utf8mb4_unicode_ci --default-time-zone=+00:00`. |
| **User & Privilege Model** | Neon role `neondb_owner` with full DDL/DML permissions | Root user + restricted application user (`adamas_user`). Shadow DB requires DDL privileges. | In Docker, Prisma migrations require `GRANT ALL PRIVILEGES ON *.*` to create shadow database during dev. |
| **Migration Tooling** | `prisma/migrations` contains 13 PostgreSQL SQL migration files | Existing migration history is **incompatible**. Must be baselined or re-initialized. | [`prisma/migrations/`](file:///d:/vsasaaadada/adamas-care-website/prisma/migrations). All SQL scripts contain Postgres syntax (`TIMESTAMP(3)`, `CREATE TYPE`). |
| **Storage & Persistence** | Fully managed serverless NVMe storage, PITR, instant branching | Docker named volume (`mysqldata:/var/lib/mysql`) on host disk | Self-hosted loses auto-backups, PITR, branching. Requires custom host cron with `mysqldump` and volume snapshots. |
| **Networking** | Accessible worldwide via public AWS route (`ap-southeast-1`) | `127.0.0.1:3306` on host; `mysql:3306` inside Docker network bridge | Next.js running on host needs `localhost`; running in Docker needs container service name `db`. |
| **Docker-Specific Next.js Issues** | Handled natively by Netlify/Vercel edge runtime | 1. `middleware.ts:112-125` forces HTTPS in production; redirects HTTP container requests.<br>2. Cookie `secure: true` fails on non-HTTPS.<br>3. `next.config.mjs` lacks `output: "standalone"`.<br>4. `NEXT_PUBLIC_*` baked at image build time. | [`middleware.ts:118`](file:///d:/vsasaaadada/adamas-care-website/middleware.ts#L118)<br>[`lib/auth.ts:94`](file:///d:/vsasaaadada/adamas-care-website/lib/auth.ts#L94)<br>[`next.config.mjs:72`](file:///d:/vsasaaadada/adamas-care-website/next.config.mjs#L72). |

---

## 4. Part C — Impact Scorecard, Roadmap & Strategic Recommendation

### C.1 Impact Scorecard

| Area | Affected Files | Severity | Effort | Confidence | Key Risk / Failure Point |
| :--- | :---: | :---: | :---: | :---: | :--- |
| **Prisma Schema** | 2 | **BLOCKER** | **M** | 100% | Scalar lists (`String[]`) completely unsupported by Prisma on MySQL. |
| **Booking Concurrency** | 3 | **BLOCKER** | **M** | 100% | `pg_advisory_xact_lock` & `hashtext` crash on MySQL. |
| **Admin Hero Management** | 1 | **BLOCKER** | **S** | 100% | Fixed advisory lock `7483921` crashes on upload. |
| **Auth & String Filtering** | 4 | **HIGH** | **S** | 100% | `mode: "insensitive"` breaks Next.js TypeScript build. |
| **Data Length & Assets** | 6 | **HIGH** | **S** | 95% | `VARCHAR(191)` truncates long texts; `BLOB` (64KB) truncates 250KB WebP images. |
| **Database Migrations** | 13 | **HIGH** | **M** | 100% | 13 Postgres migration files unusable; requires re-baselining. |
| **Serverless Integration** | 4 | **CRITICAL** | **L** | 95% | Netlify serverless cannot connect to local Docker; connection exhaustion on remote VPS. |
| **Test Suite** | 6 | **HIGH** | **M** | 95% | Live DB tests crash on Postgres functions and altered fixtures. |
| **Docker App Packaging** | 3 | **MEDIUM** | **M** | 90% | Missing `standalone` output; HTTPS redirect loop in middleware. |
| **Data Migration (ETL)** | All tables | **HIGH** | **L** | 90% | Array-to-JSON and binary conversions required. |

---

### C.2 Overall Codebase Metric & Ranked Top 5 Risks

- **Total Source Files in Project:** ~128 TypeScript/Next.js files (excluding node_modules and dot-folders).
- **Files Requiring Modifications:** ~28 files (**~21.8% of codebase touched**).
- **Total Implementation & Verification Effort:** **6 to 9 developer days**.

#### Top 5 Ranked Risks:
1. **Double-Booking Under Concurrency (Critical):** Replacing advisory locks with row locks (`SELECT ... FOR UPDATE`) in Prisma requires flawless transaction isolation. Any oversight leaves appointments open to race conditions.
2. **Serverless Connection Collapse (Critical):** If production remains on Netlify while MySQL runs in Docker on a VPS, connection spikes will instantly exhaust MySQL connections without a proxy pooler.
3. **Silent Image & Text Truncation (High):** MySQL default `BLOB` (64 KB) will silently corrupt hero image uploads; `VARCHAR(191)` will truncate customer reviews and JSON settings.
4. **Timezone Offset Bugs (High):** MySQL `DATETIME` stores unzoned timestamps. Without strict `--default-time-zone=+00:00`, a 5.5-hour drift breaks OTPs and appointment start checks.
5. **Loss of Zero-Maintenance Infrastructure (Medium):** Moving from Neon serverless to self-hosted Docker transfers backup, replication, storage expansion, and failover responsibilities entirely to the developer.

---

### C.3 Pre-Migration Verification & Backup Checklist
Before attempting any schema or infrastructure changes, execute the following safeguard steps:
1. **Neon Snapshot:** Create a manual branch and snapshot in the Neon console.
2. **PostgreSQL Plain Dump:** Run `pg_dump -h <neon_host> -U neondb_owner -d neondb -F p -f pre_migration_backup.sql`.
3. **CSV Export of Critical Tables:** Dump `User`, `Booking`, `BookingService`, `Feedback`, and `LoyaltyTransaction` to CSV.
4. **Preserve Current Git Commit:** Create a release tag `git tag pre-mysql-migration-baseline`.

---

### C.4 Architectural Options & Verdict

#### Option (a): Stay on PostgreSQL (Neon) for Production; Use Dockerized Postgres for Local Dev **[STRONGLY RECOMMENDED]**
- **Architecture:** Keep production on Neon; replace local dev setup with a simple `docker-compose.yml` running `postgres:16-alpine`.
- **Pros:** 
  - **Zero codebase changes.**
  - Advisory locks, scalar lists, and `mode: "insensitive"` remain 100% operational.
  - Zero risk of serverless connection pool exhaustion.
  - Local dev works completely offline in Docker.
- **Cons:** Dependent on Postgres engine.
- **Verdict:** **Highest stability, lowest cost, zero breakage.**

#### Option (b): Migrate to MySQL Everywhere (Self-Hosted or Managed Cloud MySQL)
- **Architecture:** Convert Prisma schema, refactor queries to use row-locking, configure hosted MySQL (e.g. AWS RDS / PlanetScale) with high connection limits, containerize Next.js app.
- **Pros:** Full alignment across local and production.
- **Cons:** Requires 6–9 days of engineering; refactoring concurrency logic; data migration downtime; ongoing maintenance of database instance.
- **Verdict:** Only viable if MySQL is an uncompromising corporate mandate.

#### Option (c): MySQL in Docker for Local Dev Only; PostgreSQL on Neon in Production **[STRONGLY DISCOURAGED / ANTI-PATTERN]**
- **Architecture:** Run MySQL locally while maintaining PostgreSQL on Neon.
- **Fatal Flaws:**
  - Prisma **cannot maintain two different database providers in a single `schema.prisma`**.
  - Requires maintaining two separate schema files, two sets of migrations, and branched query logic.
  - Advisory locks work in prod but fail in dev; tests cannot validate prod behavior.
- **Verdict:** Architecturally unsound; guaranteed divergence and production bugs.

---

### C.5 Phased Implementation Plan & Rollback Runbooks
*(Only if Proceeding with Migration to MySQL)*

```mermaid
flowchart LR
  Phase1["Phase 1: Schema & Concurrency (Days 1-2)"] --> Phase2["Phase 2: Docker Environment (Days 3-4)"]
  Phase2 --> Phase3["Phase 3: Data Migration (Day 5)"]
  Phase3 --> Phase4["Phase 4: Cutover & Verify (Day 6)"]
```

#### Phase 1: Schema & Concurrency Adaptation (Days 1–2)
1. In `prisma/schema.prisma`:
   - Change `provider = "mysql"`, remove `directUrl`.
   - Convert `Feedback.overallTags`, `FeedbackEmployeeRating.tags`, `FeedbackServiceRating.tags` from `String[]` to `Json`.
   - Add `@db.Text` to long strings and `@db.MediumBlob` to `HeroImageAsset`.
2. In `app/api/auth/login/route.ts`, `register/route.ts`, `lib/oauth-auth.ts`:
   - Remove `mode: "insensitive"`.
3. In `app/api/bookings/route.ts` & `app/api/admin/hero-images/route.ts`:
   - Replace `pg_advisory_xact_lock` with `SELECT id FROM Employee WHERE id = ? FOR UPDATE`.
4. Delete `prisma/migrations` and run `npx prisma migrate dev --name mysql_init`.
* **Rollback:** Discard working branch (`git checkout main`), re-run `npx prisma generate`.

#### Phase 2: Docker Environment & Packaging (Days 3–4)
1. Create `docker-compose.yml` with `mysql:8.4` configuring:
   ```yaml
   command: --default-authentication-plugin=mysql_native_password --character-set-server=utf8mb4 --collation-server=utf8mb4_unicode_ci --default-time-zone=+00:00
   ```
2. In `next.config.mjs`, add `output: "standalone"`.
3. In `middleware.ts`, ensure loopback regex allows Docker network aliases or forward headers.
* **Rollback:** Terminate containers (`docker compose down -v`).

#### Phase 3: Data ETL & Migration Script (Day 5)
1. Write dual-Prisma ETL script (`scripts/migrate-pg-to-mysql.ts`).
2. Run migration in staging; verify counts and JSON deserialization on feedback tags.
* **Rollback:** Truncate MySQL tables and re-execute.

#### Phase 4: Production Cutover & Verification (Day 6)
1. Place app in maintenance mode.
2. Run ETL script against live Neon DB.
3. Update production environment variables (`DATABASE_URL`).
4. Execute `edge01` concurrency simulation and test complete booking and payment flow.
* **Rollback:** Point `DATABASE_URL` back to Neon connection string in Netlify/Vercel and redeploy previous build.

---

## 5. Verified Findings vs Unverified Assumptions

### Verified from Code:
- [x] Scalar lists (`String[]`) exist at `prisma/schema.prisma:576, 608, 625`.
- [x] Advisory locks exist at `app/api/bookings/route.ts:364` and `app/api/admin/hero-images/route.ts:242`.
- [x] Partial unique index on `(employeeId, slotStart)` **does not exist** in database migrations.
- [x] `mode: "insensitive"` is used in 4 query locations.
- [x] Netlify OpenNext serverless deployment is active (`netlify.toml`, `NEXT_PUBLIC_BASE_URL` in `.env`).
- [x] Live database tests exist in 6 test files.
- [x] Three scripts in `package.json` (`backfill-loyalty`, `seed-holidays`, `seed-test-user`) point to non-existent files.
- [x] Total models (29), enums (9), indexes (45), compound uniques (10) counted directly from AST.

### Unverified / Needs Product Owner Input:
- [ ] **Current Production Host:** Is the live production site running on Netlify or Vercel?
- [ ] **Data Volume:** What is the actual row count in production for `Booking`, `User`, and `HeroImageAsset`?
- [ ] **Destination Infrastructure:** Is MySQL intended to run on a developer laptop for local dev only, or on a live cloud VPS/bare-metal server for production?
- [ ] **MySQL Mandate:** Is MySQL a strict external requirement, or is the core objective simply to have local offline database support via Docker?

---

## 6. Decisions & Clarifications Required from Product Owner

1. **Is MySQL a hard requirement, or do you simply need offline containerized development?**  
   *If the goal is Dockerized development, running `postgres:16` in Docker eliminates 100% of the breaking changes, risk, and rewrite effort.*
2. **Where will the production app and database live?**  
   *If the app remains on Netlify/Vercel serverless, connecting to a Dockerized MySQL on a VPS will suffer from connection limits and latency. A serverless-compatible connection pooler or hosted DB is strongly recommended.*
3. **Is there active production data on Neon right now that must be preserved?**  
   *If yes, we must execute the Phase 3 ETL migration script to preserve feedback tags, user balances, and booking histories.*
