# TinyRoute — Deployment & Production Readiness Guide

This guide documents TinyRoute's full-stack architecture, environment variables, Firebase Admin SDK and hardened Firestore Rules migration steps, distributed rate limiting, and pre-launch verification commands.

---

## 1. Inspected Application Architecture

TinyRoute is a single-service full-stack TypeScript application:

- **Frontend (`src/`)**: React 19 + TypeScript + Vite + Tailwind CSS v4 SPA.
  - Firebase Web SDK (`firebase/auth` + `firebase/firestore`) handles authentication (Google Sign-In, Email/Password, verification, password reset) and live owner-scoped Firestore subscriptions (`users/{uid}/links`, `users/{uid}/clicks`).
  - Admin Panel (`/admin/*`) is code-split via `React.lazy` + `Suspense` so standard users never download administrative views.
- **Backend (`server.ts`, `server/*`)**: Express 4 server on Node.js (`PORT`, default `3000`).
  - Serves the static Vite production build (`dist/`) in `NODE_ENV=production` (or Vite middleware in development).
  - Handles public short-link redirects (`GET /r/:shortCode`) with non-blocking click analytics, duplicate/prefetch suppression, URL safety checks, and IP rate limiting.
  - Handles pre-flight auth rate limiting (`POST /api/auth/check-rate-limit`), server-validated link creation/updates (`POST /api/links`, `PATCH /api/links/:linkId`), and protected Admin Panel endpoints (`GET/PATCH/DELETE/POST /api/admin/*`).
  - Supports **Firebase Admin SDK** (`server/firebaseAdmin.ts`) via Application Default Credentials (ADC) when `FIREBASE_ADMIN_ENABLED="true"` for trusted server-side redirect resolution, click writes, atomic counter updates, alias uniqueness checks, and Firebase Auth account deletion.
- **Database (`Cloud Firestore`)**:
  - Client configuration lives in `firebase-applet-config.json` (public Firebase client keys; security is enforced by `firestore.rules`).
  - Collections: `/users/{uid}`, `/users/{uid}/links/{linkId}`, `/users/{uid}/clicks/{clickId}`, `/publicRoutes/{shortCodeLower}`, `/adminRoles/{uid}`, `/adminAuditLogs/{logId}`.

---

## 2. Recommended Hosting Topologies

Because TinyRoute runs an Express server for `/r/:shortCode`, `/api/auth/check-rate-limit`, `/api/links`, and `/api/admin/*` alongside the Vite SPA build, **do not host it as a static-only site** without running the Express backend.

### Option A — Single-Container Node.js Service (Recommended)
Deploy the built Node.js + Express app as a single service that serves both `dist/` and `/r/*` + `/api/*` under one domain:
- **Suitable platforms**: Google Cloud Run, Render Web Service, Railway, Fly.io, or a VPS behind Nginx/Caddy.
- **Why this fits best**:
  - Same-origin `/api/*` and `/r/:shortCode` (no CORS complexity or split-domain redirects).
  - Native Application Default Credentials (ADC) on Google Cloud Run for `FIREBASE_ADMIN_ENABLED="true"` without static key files.
  - Clean single-process deployment via `npm run build` followed by `NODE_ENV=production npm start`.
- **Reverse-proxy note**: Set `TRUST_PROXY_HOPS=1` when behind a single managed load balancer (Cloud Run, Render, Railway, Fly.io). Set `TRUST_PROXY_HOPS=0` if exposed directly without a proxy.

### Option B — Split Frontend CDN + Separate Express Backend
If you host `dist/` on Firebase Hosting or Cloudflare Pages and run Express separately (e.g., on Cloud Run):
- Route `/r/*` and `/api/*` at the edge/reverse proxy (for example, Firebase Hosting rewrites to Cloud Run) so short links and API routes remain on the same origin.

---

## 3. Environment Variables

Configure these variables via your hosting provider's Secrets / Environment Variables panel (never commit `.env` files to source control, and never prefix server secrets with `VITE_`):

| Variable | Required | Default | Purpose |
| --- | --- | --- | --- |
| `NODE_ENV` | Production | `development` | Set to `production` to serve prebuilt `dist/` assets instead of Vite dev middleware. |
| `PORT` | Optional | `3000` | Port Express listens on (`0.0.0.0`). |
| `APP_URL` | Recommended | — | Public canonical origin (e.g. `https://links.yourdomain.com`) used to block self-redirect loops. |
| `ADMIN_UIDS` | For Admin Panel | `""` | Comma-separated list of authorized Firebase Auth UIDs permitted to access `/admin` and `/api/admin/*`. Leave empty to disable Admin Panel access completely. |
| `FIREBASE_ADMIN_ENABLED` | Production Hardening | `"false"` | Set to `"true"` on a user-owned GCP project (ADC) to route redirects, click writes, alias uniqueness checks, and Auth account deletion through Firebase Admin SDK. |
| `ENABLE_FIRESTORE_TTL` | Optional | `"false"` | Set to `"true"` alongside `FIREBASE_ADMIN_ENABLED="true"` and a Firestore TTL policy on `clicks.expiresAt` to automatically expire click records. |
| `TRUST_PROXY_HOPS` | Recommended | `1` | Integer `0–5` passed to Express `trust proxy`. Missing/empty defaults to `1`; invalid values fail closed to `0`. |
| `TRUST_CF_HEADER` | Optional | `"false"` | Set to `"true"` **only** if all origin traffic is strictly restricted to Cloudflare proxy IPs. |
| `VISITOR_IP_MODE` | Optional | `"masked"` | `"masked"` (default, IPv4 `/24` & IPv6 `/48`), `"full"`, or `"none"` (`Unavailable`). |
| `VISITOR_IP_RETENTION_DAYS` | Optional | `90` | Retention window (`1–365` days) for read-time IP redaction and optional TTL `expiresAt`. |
| `UPSTASH_REDIS_REST_URL` | Multi-Instance | `""` | Optional HTTPS Upstash Redis REST endpoint for distributed rate limiting & click deduplication. |
| `UPSTASH_REDIS_REST_TOKEN` | Multi-Instance | `""` | Bearer token for Upstash Redis REST API (server-side secret only). |
| `CLICK_DEDUP_HMAC_SECRET` | Multi-Instance | ephemeral | Optional shared 32+ char HMAC-SHA256 secret for consistent click dedup keys across instances. |
| `CSP_FRAME_ANCESTORS` | Optional | AI Studio defaults | Set to `"'none'"` for standalone public deployments outside AI Studio preview (also emits `X-Frame-Options: DENY`). |

See `.env.example` for documented placeholders.

---

## 4. Firebase Console Configuration Checklist

Before opening TinyRoute to production users, complete these steps in the Firebase Console for your project (`firebase-applet-config.json`):

1. **Authentication Providers** (`Authentication -> Sign-in method`):
   - Enable **Google** sign-in.
   - Enable **Email/Password** sign-in (required for email signup, verification, and password reset).
2. **Authorized Domains** (`Authentication -> Settings -> Authorized domains`):
   - Add your production domain(s) so Google OAuth popups and email verification/reset links succeed.
3. **API Key Restrictions** (Google Cloud Console -> APIs & Services -> Credentials):
   - Restrict the public Firebase browser API key to your production HTTP referrers and only required APIs (Identity Toolkit API, Token Service API, Cloud Firestore API, Firebase Installations API).
4. **Provision Authorized Administrators** (dual-layer enforcement):
   - Copy the administrator's Firebase Auth UID from `Authentication -> Users`.
   - Set `ADMIN_UIDS="<your-admin-uid>"` in your server environment/secrets.
   - Create a Firestore document at `/adminRoles/<your-admin-uid>` in the Firebase Console with:
     ```json
     {
       "uid": "<your-admin-uid>",
       "role": "admin",
       "active": true
     }
     ```
   - Never grant admin access through a client-writable field.

---

## 5. Activating Firebase Admin SDK & Deploying Hardened `firestore.rules`

`firestore.rules` in this repository is hardened to:
- Block all client/unauthenticated click creation (`allow create: if false` on `/users/{uid}/clicks/{clickId}`).
- Lock `totalClicks` counters against client modification (`incoming().totalClicks == existing().totalClicks`).
- Close direct public `get` reads on `/publicRoutes/{shortCodeLower}` (`ownerId` / `linkId` / `totalClicks` are no longer publicly readable via Firestore REST).
- Validate **every** tag index (`0..9`), URL syntax (no backslashes/whitespace), and `visitorIp` format.

> **Important Migration Order**: Do **not** deploy the hardened `firestore.rules` while `FIREBASE_ADMIN_ENABLED` is `"false"` on AI Studio Starter Tier, or public `/r/:shortCode` redirects will fail with `PERMISSION_DENIED`.

Follow this exact rollout sequence on a **user-owned Google Cloud project** (e.g., Cloud Run):

1. **Grant Least-Privilege IAM Roles** to your runtime service account (using Application Default Credentials — never embed static service account JSON key files):
   - `roles/datastore.user` — required for server-side Firestore reads/writes (`/publicRoutes`, `/users/{uid}/links`, `/users/{uid}/clicks`).
   - `roles/firebaseauth.admin` — required so `DELETE /api/admin/users/:uid` safely deletes the Firebase Authentication account before purging Firestore records.
2. **Enable Admin SDK & Distributed Rate Limiting**:
   - Set `FIREBASE_ADMIN_ENABLED="true"` (and optionally `ENABLE_FIRESTORE_TTL="true"` after creating a Firestore TTL policy on `clicks.expiresAt`).
   - Configure `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN`, and `CLICK_DEDUP_HMAC_SECRET` for multi-instance deployments.
3. **Verify Redirects, Link Creation & Admin User Deletion** against staging before publishing rules.
4. **Deploy Hardened Rules**:
   ```bash
   firebase deploy --only firestore:rules
   ```

---

## 6. Production Build & Pre-Launch Verification

Run these commands locally or in CI before deploying:

```bash
# 1. Install dependencies
npm ci

# 2. Separate static checks: TypeScript, linter, and Firestore rules linter
npm run typecheck
npm run lint
npm run lint:rules

# 3. Run unit, security, and HTTP integration tests (60 tests)
npm test

# 4. Run Firebase Emulator Suite Firestore security rules tests (requires Java 11+ JRE & firebase-tools)
npm run test:rules

# 5. Build optimized production frontend bundle into dist/
npm run build

# 6. Start the production server
NODE_ENV=production PORT=3000 npm start
```
