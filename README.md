# Adamas Care — Salon & Spa Booking Platform

> **Branch status:** `docker-mysql` is a **MySQL 8.4 Docker experiment** and is **NOT compatible with production** (Netlify + Neon PostgreSQL). Do not merge this branch into `main` or deploy it to Netlify/Vercel.

A full-stack salon/spa appointment-booking web app built with **Next.js 14 (App Router)**,
**TypeScript**, **Prisma + MySQL 8.4 (Docker)**, **Tailwind CSS**, and **JWT authentication**.

Customers browse services and the team, book appointments against each specialist's real
availability, manage their profile, and reset their password via email OTP. Staff get an
admin dashboard (analytics, bookings, services, employees, schedule, waitlist, audit logs)
and employees get a portal with their own schedule, reviews, and weekly bookings.

---

## ✨ Features

- **Public site** — home, services catalog, team/specialists, about, contact.
- **Booking flow** — 3-step wizard: pick service(s) → pick specialist/date/time → confirm.
  Double-booking prevented via MySQL `SELECT ... FOR UPDATE` row locks (`READ COMMITTED`) + atomic DB checks.
  **Multi-service booking** with combined duration + per-transition buffer.
- **Gender-matched specialists** — users are prioritized for specialists of the same gender.
- **Waitlist** — scored waitlist with reliability tracking when slots are full.
- **Authentication** — JWT in httpOnly cookies with **refresh token rotation** and server-side
  revocation. `hash-wasm` bcrypt, OTP password reset, email verification.
- **Admin dashboard** — analytics, bookings, services, employees, schedule, holidays,
  loyalty management, waitlist dashboard, audit logs.
- **Employee portal** — personal schedule, weekly timetable, bookings, reviews.
- **Loyalty points & rewards** — earn points on completed bookings, redeem for discounts.
- **Holidays** — Indian public/festive holidays + admin custom holidays on booking calendar.
- **Transactional emails** — booking confirmations, reminders, password resets, and
  signup verification codes via Resend.
- **Cancellation policy** — late cancellation tracking, automatic restrictions for repeat offenders.
- **Security headers** — HSTS, CSP, frame-options, nosniff, referrer-policy.
- **Redis-backed rate limiting** — Upstash Redis for distributed rate limiting across serverless instances.
- **Installable PWA** — web app manifest, a root-scope service worker with an offline fallback,
  and Digital Asset Links for Android TWA packaging. See [PWA & Android](#-pwa--android-twa).

---

## 🧱 Tech Stack

| Layer | Technology |
|-------|------------|
| Framework | Next.js 14 (App Router), React 18 |
| Language | TypeScript (strict) |
| Styling | Tailwind CSS |
| Database | MySQL 8.4 (Docker) via Prisma 6 |
| Auth | `jose` JWT in httpOnly cookies, `hash-wasm` bcrypt, refresh token rotation |
| Rate Limiting | Upstash Redis (`@upstash/ratelimit`) with in-memory fallback |
| Email | Resend (transactional: confirmations, reminders, password reset, verification) |
| Error Tracking | Sentry |
| Animation | Framer Motion, animejs |
| PWA / Android | Web app manifest + service worker, packaged as a Trusted Web Activity (Bubblewrap) |
| CI | GitHub Actions (lint, typecheck, build). The Vitest suite is local-only — `tests/` is gitignored |

---

## 🐳 Local Development with Docker + MySQL 8.4

### Prerequisites
- Docker Desktop (with WSL 2 on Windows)
- Node.js 20+ (22 recommended for local host scripts)

### Quick Start
1. Copy the example environment file and review secrets (`SESSION_SECRET`, etc.):
   ```bash
   cp .env.example .env
   ```
2. Build and start MySQL 8.4 + Next.js:
   ```bash
   docker compose up -d --build
   ```
3. Apply Prisma migrations and seed demo data:
   ```bash
   docker compose exec web npx prisma migrate deploy
   docker compose exec web npm run db:seed
   ```
4. Open **http://localhost:3000**.

### Database URL Formats
- **Inside Docker (`web` container):** set automatically by `docker-compose.yml` to:
  `mysql://grace:grace@db:3306/grace?connection_limit=10`
- **From host machine (Vitest, scripts, Prisma CLI):**
  `mysql://grace:grace@localhost:3306/grace?connection_limit=10`
- **Shadow database / `prisma migrate dev` (requires `root` privileges to create the shadow DB):**
  ```powershell
  $env:DATABASE_URL="mysql://root:rootpass@localhost:3306/grace"
  npx prisma migrate dev --name <migration_name>
  ```

### Daily Commands
| Task | Command |
|---|---|
| Start stack | `docker compose up -d` |
| Stop stack (keeps data) | `docker compose down` |
| Reset DB volume (wipes data) | `docker compose down -v` |
| Tail app logs | `docker compose logs -f web` |
| Open MySQL shell | `docker compose exec db mysql -ugrace -pgrace grace` |
| Backup database | `docker compose exec db mysqldump -ugrace -pgrace grace > backup.sql` |

### Environment Variables
See `.env.example` for the full list (`DATABASE_URL`, `SESSION_SECRET`, `NEXT_PUBLIC_BASE_URL`, `ALLOW_INSECURE_LOCALHOST`, optional Upstash Redis / Resend / Sentry / Firebase). **Never commit `.env`.**

### Troubleshooting
- **Port `3306` already in use:** Stop any local MySQL service or other container bound to `3306` before running `docker compose up -d`.
- **`Can't reach database server` (`P1001`):** Wait for `db` to report `(healthy)` (`docker compose ps`), and make sure host-side commands use `localhost:3306` while container-side commands use `db:3306`.
- **Password / user changes ignored:** MySQL initializes `MYSQL_USER`/`MYSQL_PASSWORD` only on first volume creation; run `docker compose down -v` and `docker compose up -d` to recreate `mysqldata`.
- **`Too many connections`:** Keep `?connection_limit=10` in `DATABASE_URL` and avoid spawning many unpooled Prisma clients.
- **`Data too long for column`:** Bare Prisma `String` maps to `VARCHAR(191)` on MySQL; long fields must use `@db.Text`, `@db.MediumText`, or `@db.LongText` in `prisma/schema.prisma`.

---

## ⚠️ Known Limitations (`docker-mysql` Branch)
- **Serverless & Cron:** `netlify.toml`, `netlify/functions/*` (`reminders-cron.mjs`), `vercel.json`, and `.github/workflows/reminders.yml` are not executed inside Docker.
- **No Production ETL:** Production data migration from Neon PostgreSQL to MySQL is out of scope and not included.
- **Serverless Reachability:** Netlify serverless functions cannot reach a local Docker container; deploying this branch to a serverless host with a remote MySQL database would require explicit connection limits and an external connection pooler.

---

## 🗂️ Project Structure

```
app/
  (pages)         home, services, team, about, contact, booking, profile, verify-email
  admin/          admin dashboard (analytics, bookings, services, employees, schedule, waitlist, logs)
  employee/       employee portal
  api/            Route handlers (auth, bookings, services, employees, availability, cron, health)
  account/        user account pages (loyalty, waitlist)
  manifest.ts     PWA manifest (served at /manifest.webmanifest)
components/        UI: layout (PillNav/Footer), sections, cards, ui primitives
lib/               auth, db, queries, require-auth, rate-limit, email, csrf, refresh-tokens, scoring-engine
prisma/            schema.prisma + seed.ts + migrations/
scripts/           utility scripts
middleware.ts      admin/employee shell guard + HTTPS redirect
next.config.mjs    security headers, CSP, image remote patterns
public/            static assets; PWA files: sw.js, offline.html, icons/, .well-known/assetlinks.json
vercel.json        LEGACY — cron schedules only; production runs on Netlify (see Deployment)
```

---

## 👤 Demo Accounts (after seeding)

Passwords are `<email-prefix>123`. Use these to explore each role:

| Email | Password | Role |
|-------|----------|------|
| `admin@gracesalon.com` | `admin123` | Admin |
| `demo@gracesalon.com` | `demo123` | Customer |
| `priya@gracesalon.com` | `priya123` | Employee |
| `rahul@gracesalon.com` | `rahul123` | Employee |

---

## 🧪 Scripts

| Script | Purpose |
|--------|---------|
| `npm run dev` | Start the dev server |
| `npm run build` / `npm run start` | Production build / serve |
| `npm run lint` | ESLint |
| `npm run test` | Run the Vitest suite (`test:watch` to watch) |
| `npm run db:seed` | Seed services, team, demo accounts |
| `npm run db:seed-holidays` | Seed Indian public & festive holidays |
| `npm run db:seed-test-user` | Create test customer with loyalty data |
| `npm run db:backfill-loyalty` | Award points for historical completed bookings |
| `npx prisma migrate dev` | Create and apply migrations (development) |
| `npx prisma migrate deploy` | Apply pending migrations (production) |
| `npm run db:studio` | Open Prisma Studio GUI |

---

## 🚀 Deployment

Production runs on **Netlify** using its Next.js adapter (auto-installed; do not pin it).
`netlify.toml` pins Node 22 and keeps the secrets scanner active while omitting three
variable **names**.

`vercel.json` is legacy: it holds only the reminder cron schedules, which are inert on
Netlify. Reminders are driven by `.github/workflows/reminders.yml`, which needs the `APP_URL`
repository variable and the `CRON_SECRET` secret (a harmless no-op without them).

---

## 📱 PWA & Android (TWA)

The site installs as a PWA and is packaged for Google Play as a Trusted Web Activity.

| File | Purpose |
|------|---------|
| `app/manifest.ts` | Manifest source → `/manifest.webmanifest` (linked automatically by Next) |
| `public/sw.js` | Root-scope service worker: offline fallback + static-asset caching |
| `public/offline.html` | Static, JS-free offline page, precached at install |
| `components/PwaRegistration.tsx` | Registers `/sw.js` in production only |
| `public/.well-known/assetlinks.json` | Digital Asset Links for the Android app |

Service worker rules — do not relax these:

- Only `/offline.html` and the launcher icons are precached.
- Navigations are network-first and their responses are **never written to a cache**, because
  every page can render differently per session.
- `/api/*`, `/admin/*`, `/employee/*`, `/profile`, `/account/*`, `/rewards`, `/booking` and
  `/verify-email` are never intercepted or cached.
- Only `/_next/static/*` and `/icons/*` are served cache-first.
- `sw.js` ends with `importScripts("/firebase-messaging-sw.js")`. Only one worker can own the
  `/` scope, so it replaces the FCM worker's registration — the import is what keeps push
  notifications working. Do not add a second root-scope worker.

Before publishing to Play:

1. Replace both placeholders in `public/.well-known/assetlinks.json` with real SHA-256
   fingerprints: `REPLACE_WITH_UPLOAD_KEY_SHA256` (your local keystore, from
   `bubblewrap fingerprint`) and `REPLACE_WITH_PLAY_APP_SIGNING_SHA256` (Play Console →
   App integrity). Never commit a keystore or its passwords. Until both are real, the app
   opens with a browser URL bar because verification fails.
2. Redeploy, then confirm `/.well-known/assetlinks.json` returns **200** as
   `application/json` with **no redirect**, and the same for `/manifest.webmanifest`,
   `/sw.js` and `/offline.html`.
3. Android package name: `com.adamascare.app`; start URL `https://adamas-care.netlify.app/`;
   display `standalone`; theme and background `#F5F1EA`.
4. Known gap: Play requires in-app account deletion **and** a web deletion URL for apps that
   let users create accounts. There is no delete-account flow yet.

---

## 🔐 Security

- **JWT auth** with httpOnly cookies, 15min access + 7-day refresh tokens
- **Refresh token rotation** — old tokens revoked on refresh, reuse detection triggers full revocation
- **Server-side price computation** — client-supplied prices are ignored
- **Row-lock booking** — prevents double-booking via MySQL `SELECT ... FOR UPDATE` row locks (`READ COMMITTED`)
- **Rate limiting** — Upstash Redis (distributed) with in-memory fallback
- **Email verification** — unverified accounts cannot book
- **Cancellation policy** — late cancels tracked, repeat offenders restricted
- **Security headers** — HSTS, CSP, X-Frame-Options, nosniff, referrer-policy
- **HTTPS enforcement** — all HTTP redirected to HTTPS in production
- **Audit logs** — all admin actions logged with IP and timestamp

---

## 📄 License

Internal project — see repository owner for usage terms.
