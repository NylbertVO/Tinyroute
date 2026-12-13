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
- Read-time visitor IP retention redaction (`VISITOR_IP_RETENTION_DAYS`, 1–365 days, default `90`) enforced on both owner click history and Admin visitor-record inspections while preserving all non-IP analytics.

### Authentication & Role-Based Admin Panel
- Firebase Authentication supporting Google Sign-In and Email/Password (with email verification, password reset, and account status enforcement).
- Dedicated `/admin` dashboard protected by multi-layer authorization:
  1. Server-side Firebase ID token verification.
  2. Server-only `ADMIN_UIDS` environment allowlist.
  3. Firestore `/adminRoles/{uid}` role document verification (`role == "admin"` and `active == true`).
  4. Active account verification (`status != "disabled"`).
- Platform overview metrics, user moderation (disable/enable/remove data), link moderation (disable/re-enable/delete), platform-wide anonymized analytics, audited visitor-record inspection (requires an explicit reason and writes an immutable entry to `/adminAuditLogs` first), and Admin Settings.

### Security Hardening
- Server-side destination URL validation with SSRF protection (blocks non-HTTP/HTTPS schemes, credentials in URLs, localhost, private IPv4 ranges, link-local/metadata IPs, IPv4-mapped IPv6, full `fe80::/10`, NAT64/6to4, non-canonical IPv4, and self-redirect loops).
- Strict Firestore Security Rules (`firestore.rules`) enforcing owner-only private data access, admin-only moderation, immutable append-only audit logs, and schema allowlists.
- Sliding-window rate limiting on redirects, link mutations, and admin APIs.
- Baseline HTTP security headers (`X-Content-Type-Options: nosniff`, `Referrer-Policy`, `Permissions-Policy`, `X-DNS-Prefetch-Control`, disabled `X-Powered-By`).

---

## Tech Stack

- **Frontend:** React 19, TypeScript, Vite, Tailwind CSS v4, React Router v7, Recharts, Lucide React, QRCode
- **Backend:** Node.js, Express, `tsx`
- **Database & Auth:** Firebase Authentication, Cloud Firestore (`firebase` JS SDK v13 + Firestore REST API)
- **Testing & Quality:** Node built-in test runner (`node:test`), TypeScript (`tsc --noEmit`), ESLint (`@firebase/eslint-plugin-security-rules`)

---

## Project Structure

```text
.
├── server.ts                    # Express entry point, /r/:shortCode redirects, /api/health, /api/retention-policy
├── server/
│   ├── adminAuth.ts             # Firebase ID token verification, ADMIN_UIDS & /adminRoles/{uid} checks
│   ├── adminFirestore.ts        # Firestore REST client (:runQuery pagination & typed error handling)
│   ├── adminRoutes.ts           # /api/admin/* endpoints (overview, users, links, analytics, audit logs, settings)
│   ├── firestoreBackend.ts      # Redirect & click commit backend (Starter Tier REST + Admin SDK adapter)
│   ├── linksRoutes.ts           # /api/links server-validated create & update routes
│   ├── rateLimiter.ts           # Sliding-window rate limiter, click deduplicator & Redis-compatible adapters
│   └── *.test.ts                # Backend unit & HTTP integration tests
├── src/
│   ├── firebase.ts              # Firebase App, Auth & Firestore initialization (long-polling enabled)
│   ├── context/                 # AuthContext & LinksContext (real-time Firestore sync + retention redaction)
│   ├── pages/                   # Landing, Dashboard, Links, LinkDetails, Analytics, Auth & Admin pages
│   ├── components/              # Layout, modals, charts, QR preview, route guards
│   ├── types/                   # Shared TypeScript interfaces
│   └── utils/                   # URL/SSRF validation, analytics, IP masking/retention, API clients & unit tests
├── firestore.rules              # Active Cloud Firestore Security Rules
├── firestore.rules.proposed     # Proposed hardened ruleset for post-upgrade Firebase Admin SDK + TTL
├── firestore.rules.test.ts      # Firestore rules verification tests
├── firebase-blueprint.json      # Firestore schema blueprint
├── .env.example                 # Environment variable template
├── DEPLOYMENT.md                # Deployment & operations guide
└── package.json
```

---

## Firestore Data Model

| Collection Path | Purpose | Access |
|---|---|---|
| `/users/{uid}` | User profile and account status (`active` / `disabled`) | Owner & Admin |
| `/users/{uid}/links/{linkId}` | User's shortened links, tags, and click counters | Owner & Admin |
| `/users/{uid}/clicks/{clickId}` | Private click events and masked visitor IPs | Owner & Admin (create via active redirect) |
| `/publicRoutes/{shortCodeLower}` | Global alias index and public redirect lookup (no IPs or emails) | Public `get` by code; Owner/Admin write |
| `/adminRoles/{uid}` | Trusted admin role grants (`{ uid, role: "admin", active: true }`) | Read by self/Admin; managed in Firebase Console |
| `/adminAuditLogs/{logId}` | Append-only administrative audit trail | Admin read/create only (immutable) |

---

## Getting Started

### Prerequisites
- **Node.js 20+** (recommended)
- A **Firebase project** with **Authentication** (Email/Password and/or Google) and **Cloud Firestore** enabled

### 1. Clone & Install

```bash
git clone <your-repository-url>
cd tinyroute
npm install
```

### 2. Configure Firebase

Create or update `firebase-applet-config.json` in the project root with your Firebase web app config:

```json
{
  "projectId": "<your-firebase-project-id>",
  "appId": "<your-firebase-app-id>",
  "apiKey": "<your-firebase-web-api-key>",
  "authDomain": "<your-firebase-project-id>.firebaseapp.com",
  "firestoreDatabaseId": "(default)",
  "storageBucket": "<your-firebase-project-id>.firebasestorage.app",
  "messagingSenderId": "<your-messaging-sender-id>",
  "measurementId": "",
  "oAuthClientId": "",
  "recaptchaSiteKey": ""
}
```

Deploy `firestore.rules` to your Firestore database via Firebase Console or Firebase CLI.

### 3. Configure Environment Variables

Copy `.env.example` to `.env` and fill in your values:

```bash
cp .env.example .env
```

| Variable | Default | Description |
|---|---|---|
| `PORT` | `3000` | Express server listen port |
| `APP_URL` | — | Public base URL (e.g. `https://tinyroute.example.com`), used to prevent self-redirect loops |
| `ADMIN_UIDS` | `""` | Comma-separated Firebase Auth UIDs allowed to access `/admin` and `/api/admin/*` (server-side only; never prefix with `VITE_`) |
| `TRUST_PROXY_HOPS` | `1` | Trusted reverse-proxy hop count (`0`–`5`; set `0` if running without a reverse proxy) |
| `TRUST_CF_HEADER` | `"false"` | Set `"true"` only if strictly behind Cloudflare with locked-down origin |
| `VISITOR_IP_MODE` | `"masked"` | `"masked"` (IPv4 `/24`, IPv6 `/48`), `"none"` (`Unavailable`), or `"full"` |
| `VISITOR_IP_RETENTION_DAYS` | `"90"` | Read-time visitor IP redaction window in days (`1`–`365`) |

### 4. Grant Admin Access (Optional)

To grant a user access to `/admin`:
1. Add their Firebase Auth UID to `ADMIN_UIDS` in your server environment.
2. In Firebase Console → Firestore, create `/adminRoles/<uid>`:
   ```json
   {
     "uid": "<uid>",
     "role": "admin",
     "active": true
   }
   ```

### 5. Run Locally

```bash
npm run dev
```

The app and Express API run together on `http://localhost:3000`.

---

## Scripts & Verification

```bash
# Start development server (Express + Vite middleware on port 3000)
npm run dev

# TypeScript check
npm run lint

# Run all unit and integration tests (49 tests)
npx tsx --test firestore.rules.test.ts src/utils/*.test.ts server/*.test.ts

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
| `GET /r/:shortCode` | Public | Resolves active short link (`302`), records click asynchronously |
| `POST /api/links` | Verified User | Creates a validated short link + public route |
| `PATCH /api/links/:linkId` | Verified Owner | Updates destination URL, alias, tags, or active status |
| `GET /api/admin/session` | Admin | Verifies admin authorization for the signed-in user |
| `GET /api/admin/overview` | Admin | Platform totals, recent users, links, and audit activity |
| `GET /api/admin/users` | Admin | Paginated user search and management |
| `PATCH /api/admin/users/:uid/status` | Admin | Enable or disable a user account |
| `DELETE /api/admin/users/:uid` | Admin | Deletes user's Firestore profile, links, routes, and clicks |
| `GET /api/admin/links` | Admin | Paginated platform link search and moderation |
| `PATCH /api/admin/links/:ownerId/:linkId/status` | Admin | Disable or re-enable a link as administrator |
| `DELETE /api/admin/links/:ownerId/:linkId` | Admin | Permanently deletes a link, route, and click history |
| `POST /api/admin/links/:ownerId/:linkId/visitor-records` | Admin | Audited visitor-record inspection (redacts expired IPs) |
| `GET /api/admin/analytics` | Admin | Anonymized platform-wide analytics (no visitor IPs) |
| `GET /api/admin/audit-logs` | Admin | Paginated immutable security audit logs |
| `GET /api/admin/settings` | Admin | Active authorization and privacy policy summary |

---

## Notes on Free / Starter Tier vs. Upgraded Cloud Projects

- **Automatic Firestore TTL Deletion:** Cloud Firestore TTL policies require an enabled Cloud Billing account (Firebase Blaze plan). On free/Spark or Starter Tier projects, TinyRoute enforces IP masking (`VISITOR_IP_MODE="masked"` or `"none"`) and read-time IP redaction (`VISITOR_IP_RETENTION_DAYS`) for both owners and admins. If you upgrade to Blaze, `firestore.rules.proposed` includes optional `expiresAt` validation ready for a Firestore TTL policy on the `clicks` collection group.
- **Firebase Admin SDK Migration:** `server/firestoreBackend.ts` includes a `createFirebaseAdminRedirectBackend` adapter and `firestore.rules.proposed` provides a hardened ruleset for deployments on user-owned GCP projects with IAM permissions (`roles/datastore.user`).

---

## Security & Privacy Notes

- Never commit `.env` or private service account keys to Git.
- Never prefix `ADMIN_UIDS` with `VITE_` or expose admin allowlists in client code.
- Firebase web config values in `firebase-applet-config.json` are public client identifiers; security is enforced by Firebase Auth, server-side token checks, and `firestore.rules`.
