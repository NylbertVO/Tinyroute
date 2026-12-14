# TinyRoute

**Short links. Simple control.**

TinyRoute is a full-stack URL shortener, link manager, click analytics dashboard, and role-based Admin Panel built with **React**, **TypeScript**, **Tailwind CSS**, **Express**, and **Firebase (Authentication + Cloud Firestore)**.

---

## Key Features

### URL Shortening & Redirects
- Create short links with auto-generated 6-character codes or custom aliases (`/r/<shortCode>`).
- Case-insensitive global alias uniqueness enforced via `/publicRoutes/{shortCodeLower}`.
- Fast, non-blocking `302` redirects with dedicated status responses (`404` not found, `410` paused/disabled, `400` unsafe destination, `429` rate-limited).
- Pause, resume, edit, tag, search, filter, sort, and delete links.
- Instant QR code generation with PNG and SVG export.

### Real-Time Analytics & Visitor Privacy
- Per-link and account-wide analytics: total clicks, clicks today, time-series charts (7d / 14d / 30d), top links, referrers, devices, browsers, operating systems, and edge-header regions.
- Click deduplication and prefetch/HEAD suppression to prevent inflated counts.
- Privacy-preserving visitor IP handling (`VISITOR_IP_MODE`):
  - `masked` *(default)*: stores only IPv4 `/24` and IPv6 `/48` prefixes.
  - `none`: disables IP storage (`Unavailable`).
  - `full`: stores sanitized visitor IPs.
- Read-time visitor IP retention redaction (`VISITOR_IP_RETENTION_DAYS`, 1–365 days, default `90`) enforced on both owner click history and Admin visitor-record inspections while preserving all non-IP analytics, plus optional Firestore TTL `expiresAt` stamping (`ENABLE_FIRESTORE_TTL="true"`).

### Authentication & Role-Based Admin Panel
- Firebase Authentication supporting Google Sign-In and Email/Password (with pre-flight auth rate limiting, email verification, password reset, and account status enforcement).
- Dedicated `/admin` dashboard protected by multi-layer server-side authorization:
  1. Cryptographic Firebase ID token verification (RS256).
  2. Server-only `ADMIN_UIDS` environment allowlist.
  3. Firestore `/adminRoles/{uid}` role document verification (`role == "admin"` and `active == true`).
  4. Active account verification (`status != "disabled"`).
- Platform overview metrics, user moderation (disable/enable/remove user including Firebase Auth account deletion when `FIREBASE_ADMIN_ENABLED="true"`), link moderation (disable/re-enable/delete), platform-wide anonymized analytics, audited visitor-record inspection, and Admin Settings.
- **Atomic & Mandatory Audit Logging**: Sensitive admin mutations commit their `/adminAuditLogs/{logId}` entry atomically alongside the Firestore change and fail closed (HTTP `500`) if audit logging cannot be guaranteed.

### Security Hardening
- Hardened destination URL & redirect validation (`src/utils/urlUtils.ts`): blocks non-HTTP/HTTPS schemes (`javascript:`, `data:`, etc.), credentials in URLs, localhost, private/link-local/metadata IPv4 & IPv6 ranges, obfuscated non-canonical IPv4 (octal, hex, integer, shorthand), mixed-script Unicode/IDN homographs, bidi/zero-width spoofing characters, restricted non-HTTP ports, malformed DNS labels, and standard/percent-encoded self-redirect loops.
- Hardened Firestore Security Rules (`firestore.rules`): blocks client click creation, locks `totalClicks` counters against client tampering, closes direct public reads on `/publicRoutes/{shortCodeLower}`, validates every tag (`0..9`), and enforces append-only `/adminAuditLogs`.
- Distributed-ready rate limiting (`server/rateLimiter.ts`): Upstash Redis REST support with resilient local sliding-window fallback across redirects, link creation/updates, auth pre-flight (`POST /api/auth/check-rate-limit`), retention policy, and admin endpoints, emitting standard `RateLimit-Limit` / `RateLimit-Remaining` headers.
- Baseline HTTP security headers (`Content-Security-Policy`, `Strict-Transport-Security`, `X-Content-Type-Options: nosniff`, `Referrer-Policy`, `Permissions-Policy`, `X-DNS-Prefetch-Control`, disabled `X-Powered-By`).

---

## Tech Stack

- **Frontend:** React 19, TypeScript, Vite, Tailwind CSS v4, React Router v7, Recharts, Lucide React, QRCode
- **Backend:** Node.js, Express, `tsx`, `firebase-admin` (optional ADC mode)
- **Database & Auth:** Firebase Authentication, Cloud Firestore (`firebase` JS SDK v13 + Firebase Admin SDK / REST)
- **Testing & Quality:** Node test runner (`node:test`), `@firebase/rules-unit-testing` (Firebase Emulator Suite), TypeScript (`tsc --noEmit`), `oxlint`, ESLint (`@firebase/eslint-plugin-security-rules`)

---

## Project Structure

```text
.
├── server.ts                    # Express entry point, /r/:shortCode redirects, /api/health, /api/retention-policy, /api/auth/check-rate-limit
├── server/
│   ├── adminAuth.ts             # Firebase ID token verification, ADMIN_UIDS & /adminRoles/{uid} checks
│   ├── adminFirestore.ts        # Firestore REST client with atomic audit-log commit batches & pagination
│   ├── adminRoutes.ts           # /api/admin/* endpoints with mandatory audit logging & safe Auth deletion
│   ├── firebaseAdmin.ts         # Singleton ADC Firebase Admin SDK adapter (redirects, clicks, alias checks, Auth deletion)
│   ├── firestoreBackend.ts      # Redirect & click commit backend (Admin SDK + Starter Tier REST fallback)
│   ├── linksRoutes.ts           # /api/links server-validated create & update routes
│   ├── rateLimiter.ts           # Sliding-window limiters, click deduplicator, Upstash Redis REST & resilient fallback
│   └── *.test.ts                # Backend unit & HTTP integration tests
├── src/
│   ├── firebase.ts              # Firebase App, Auth & Firestore initialization (long-polling enabled)
│   ├── context/                 # AuthContext & LinksContext (real-time Firestore sync + retention redaction)
│   ├── pages/                   # Landing, Dashboard, Links, LinkDetails, Analytics, Auth & Admin pages
│   ├── components/              # Layout, modals, charts, QR preview, route guards
│   ├── types/                   # Shared TypeScript interfaces
│   └── utils/                   # URL/SSRF validation, analytics, IP masking/retention, API clients & unit tests
├── firestore.rules              # Hardened Cloud Firestore Security Rules
├── firestore.rules.test.ts      # Firebase Emulator Suite security rules tests (@firebase/rules-unit-testing)
├── firebase.json                # Firestore rules & local emulator configuration
├── firebase-blueprint.json      # Firestore schema blueprint
├── security_spec.md             # Security invariants & adversarial test matrix
├── .env.example                 # Environment variable template
├── DEPLOYMENT.md                # Deployment, Admin SDK & rules migration guide
└── package.json
```

---

## Firestore Data Model

| Collection Path | Purpose | Hardened Rules Access |
|---|---|---|
| `/users/{uid}` | User profile and account status (`active` / `disabled`) | Owner & Admin (`list` Admin-only) |
| `/users/{uid}/links/{linkId}` | User's shortened links, tags (`0..9` validated), and click counters | Owner & Admin (`totalClicks` server-only) |
| `/users/{uid}/clicks/{clickId}` | Private click events and masked visitor IPs | Owner & Admin read/delete; `create`/`update` denied for clients (Admin SDK only) |
| `/publicRoutes/{shortCodeLower}` | Global alias index and redirect lookup | Owner & Admin `get`; Admin `list`; public redirects resolved server-side via Admin SDK |
| `/adminRoles/{uid}` | Trusted admin role grants (`{ uid, role: "admin", active: true }`) | Read by self/Admin; client writes forbidden |
| `/adminAuditLogs/{logId}` | Append-only administrative audit trail | Admin read/create only (immutable) |

---

## Getting Started

### Prerequisites
- **Node.js 20+**
- A **Firebase project** with **Authentication** (Email/Password and/or Google) and **Cloud Firestore** enabled
- **Java 11+ JRE** and `firebase-tools` *(optional, required only for running `npm run test:rules` locally with the Firestore Emulator)*

### 1. Clone & Install

```bash
git clone <your-repository-url>
cd tinyroute
npm install
```

### 2. Configure Firebase & Environment Variables

Update `firebase-applet-config.json` with your Firebase web app config, then copy `.env.example` to `.env`:

```bash
cp .env.example .env
```

See `.env.example` and `DEPLOYMENT.md` for full documentation of `ADMIN_UIDS`, `FIREBASE_ADMIN_ENABLED`, `ENABLE_FIRESTORE_TTL`, `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN`, `VISITOR_IP_MODE`, and `VISITOR_IP_RETENTION_DAYS`.

### 3. Run Locally

```bash
npm run dev
```

The app and Express API run together on `http://localhost:3000`.

---

## Scripts & Verification

```bash
# Start development server (Express + Vite middleware on port 3000)
npm run dev

# TypeScript type checking
npm run typecheck

# Code + Firestore security rules linting (oxlint + ESLint)
npm run lint

# Firestore security rules linting only
npm run lint:rules

# Run automated unit, security, and HTTP integration tests (60 tests)
npm test

# Run Firebase Emulator Suite security rules tests (requires Java 11+ JRE)
npm run test:rules

# Build frontend for production
npm run build

# Start production server
npm start
```

---

## API Overview

| Method & Path | Auth | Description |
|---|---|---|
| `GET /api/health` | Public | Health check (`{ status: "ok", service: "tinyroute" }`) |
| `GET /api/retention-policy` | Public | Returns configured `{ visitorIpRetentionDays }` |
| `POST /api/auth/check-rate-limit` | Public | Pre-flight rate limiting for login, signup, and password reset |
| `GET /r/:shortCode` | Public | Resolves active short link (`302`), records click asynchronously |
| `POST /api/links` | Verified User | Creates a validated short link + public route |
| `PATCH /api/links/:linkId` | Verified Owner | Updates destination URL, alias, tags, or active status |
| `GET /api/admin/session` | Admin | Verifies admin authorization for the signed-in user |
| `GET /api/admin/overview` | Admin | Platform totals, recent users, links, and audit activity |
| `GET /api/admin/users` | Admin | Paginated user search and management |
| `PATCH /api/admin/users/:uid/status` | Admin | Enable or disable a user account (atomically audited) |
| `DELETE /api/admin/users/:uid` | Admin | Deletes Firebase Auth user (when Admin SDK active) + all Firestore data (atomically audited) |
| `GET /api/admin/links` | Admin | Paginated platform link search and moderation |
| `PATCH /api/admin/links/:ownerId/:linkId/status` | Admin | Disable or re-enable a link as administrator (atomically audited) |
| `DELETE /api/admin/links/:ownerId/:linkId` | Admin | Permanently deletes a link, route, and click history (atomically audited) |
| `POST /api/admin/links/:ownerId/:linkId/visitor-records` | Admin | Audited visitor-record inspection (redacts expired IPs) |
| `GET /api/admin/analytics` | Admin | Anonymized platform-wide analytics (no visitor IPs) |
| `GET /api/admin/audit-logs` | Admin | Paginated immutable security audit logs |
| `GET /api/admin/settings` | Admin | Active authorization, Admin SDK, TTL, and privacy policy summary |

---

## Security & Privacy Notes

- Never commit `.env` or private service account keys to Git; Firebase Admin SDK uses Application Default Credentials (ADC).
- Never prefix `ADMIN_UIDS` or Redis tokens with `VITE_`.
- Always deploy hardened `firestore.rules` **only after** enabling `FIREBASE_ADMIN_ENABLED="true"` on a user-owned GCP project (see `DEPLOYMENT.md`).
