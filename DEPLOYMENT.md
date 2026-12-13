# TinyRoute — Deployment & Production Readiness Guide

This guide documents how TinyRoute is architected today, which hosting topologies fit without changing the application structure, how to configure Firebase and environment variables, and how to build and verify a production bundle.

---

## 1. Inspected Application Architecture

TinyRoute is a single-service full-stack TypeScript application:

- **Frontend (`src/`)**: React 19 + TypeScript + Vite + Tailwind CSS v4 SPA.
  - Firebase Web SDK (`firebase/auth` + `firebase/firestore`) handles authentication (Google Sign-In, Email/Password, verification, password reset) and live user-scoped Firestore subscriptions (`users/{uid}/links`, `users/{uid}/clicks`).
  - Admin Panel (`/admin/*`) is code-split via `React.lazy` + `Suspense` so standard users never download administrative views.
- **Backend (`server.ts`, `server/*`)**: Express 4 server on Node.js (`PORT`, default `3000`).
  - Serves the static Vite production build (`dist/`) in `NODE_ENV=production` (or Vite middleware in development).
  - Handles public short-link redirects (`GET /r/:shortCode`) with non-blocking click analytics, duplicate/prefetch suppression, URL safety checks, and IP rate limiting.
  - Handles server-validated, rate-limited link creation (`POST /api/links`) verifying Firebase ID tokens cryptographically (RS256 against Google's official X.509 certificates) and committing atomically to Firestore under the caller's verified token.
  - Handles protected Admin Panel endpoints (`GET/PATCH/DELETE/POST /api/admin/*`) enforcing ID token verification, verified email, server-side `ADMIN_UIDS` allowlist, and active Firestore `/adminRoles/{uid}` membership.
- **Database (`Cloud Firestore`)**:
  - Client configuration lives in `firebase-applet-config.json` (public Firebase client keys; security is enforced by `firestore.rules`).
  - Collections: `/users/{uid}`, `/users/{uid}/links/{linkId}`, `/users/{uid}/clicks/{clickId}`, `/publicRoutes/{shortCodeLower}`, `/adminRoles/{uid}`, `/adminAuditLogs/{logId}`.

---

## 2. Recommended Hosting Topologies

Because TinyRoute runs an Express server for `/r/:shortCode`, `/api/links`, and `/api/admin/*` alongside the Vite SPA build, **do not host it as a static-only site** without running the Express backend.

### Option A — Single-Container Node.js Service (Recommended)
Deploy the built Node.js + Express app as a single service that serves both `dist/` and `/r/*` + `/api/*` under one domain:
- **Suitable platforms**: Google Cloud Run, Render Web Service, Railway, Fly.io, or a VPS behind Nginx/Caddy.
- **Why this fits best**:
  - Same-origin `/api/*` and `/r/:shortCode` (no CORS complexity or split-domain redirects).
  - Clean single-process deployment via `npm run build` followed by `NODE_ENV=production npm start`.
- **Reverse-proxy note**: Set `TRUST_PROXY_HOPS=1` when behind a single managed load balancer (Cloud Run, Render, Railway, Fly.io). Set `TRUST_PROXY_HOPS=0` if exposed directly without a proxy.

### Option B — Split Frontend CDN + Separate Express Backend
If you later decide to host `dist/` on Firebase Hosting or Cloudflare Pages and run Express separately (e.g., on Cloud Run):
- Route `/r/*` and `/api/*` at the edge/reverse proxy (for example, Firebase Hosting rewrites to Cloud Run) to the Express backend so short links and API routes remain on the same origin.

---

## 3. Environment Variables

Configure these variables via your hosting provider's Secrets / Environment Variables panel (never commit `.env` files to source control, and never prefix server secrets with `VITE_`):

| Variable | Required | Default | Purpose |
| --- | --- | --- | --- |
| `NODE_ENV` | Production | `development` | Set to `production` to serve prebuilt `dist/` assets instead of Vite dev middleware. |
| `PORT` | Optional | `3000` | Port Express listens on (`0.0.0.0`). |
| `APP_URL` | Recommended | — | Public canonical origin (e.g. `https://links.yourdomain.com`) used to block self-redirect loops. |
| `ADMIN_UIDS` | For Admin Panel | `""` | Comma-separated list of authorized Firebase Auth UIDs permitted to access `/admin` and `/api/admin/*`. Leave empty to disable Admin Panel access completely. |
| `TRUST_PROXY_HOPS` | Recommended | `1` | Integer `0–5` passed to Express `trust proxy`. Missing/empty defaults to `1`; invalid values fail safe to `0`. |
| `TRUST_CF_HEADER` | Optional | `false` | Set to `true` **only** if all origin traffic is strictly restricted to Cloudflare proxy IPs. |
| `VISITOR_IP_MODE` | Optional | `masked` | `masked` (default, IPv4 `/24` & IPv6 `/48`), `full`, or `none` (`Unavailable`). |
| `VISITOR_IP_RETENTION_DAYS` | Optional | `90` | Documented retention target (`1–365` days) for private click records. |

See `.env.example` for documented placeholders.

---

## 4. Firebase Console Configuration Checklist

Before opening TinyRoute to production users, complete these steps in the Firebase Console for your project (`firebase-applet-config.json`):

1. **Authentication Providers** (`Authentication -> Sign-in method`):
   - Enable **Google** sign-in.
   - Enable **Email/Password** sign-in (required for email signup, verification, and password reset).
2. **Authorized Domains** (`Authentication -> Settings -> Authorized domains`):
   - Add your production domain(s) so Google OAuth popups and email verification/reset links succeed.
3. **Deploy Firestore Security Rules**:
   - Ensure `firestore.rules` is deployed to the configured Firestore database (`firestoreDatabaseId` in `firebase-applet-config.json`).
   - Verify `/adminRoles/{uid}` remains non-writable from clients.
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

## 5. Upgrading to Firebase Admin SDK (Hardened Firestore Rules)

AI Studio Starter Tier projects are Google-hosted and cannot grant IAM roles to server-side service accounts. When you upgrade to a **user-owned Google Cloud project with Billing enabled**:

1. Grant least-privilege IAM roles to the Cloud Run / server runtime service account (using Application Default Credentials — never embed static service account JSON keys):
   - `roles/datastore.user` — required for server-side Firestore reads/writes (`publicRoutes`, `clicks`, `links`).
   - `roles/firebaseauth.viewer` — optional, required if you enable ID token revocation checks (`verifyIdToken(token, true)`).
   - `roles/firebaseauth.admin` — optional, required if you want the Admin Panel to also delete Firebase Auth login accounts.
2. Install `firebase-admin` on the backend and wire `createFirebaseAdminRedirectBackend(...)` in `server/firestoreBackend.ts` into `server.ts` (and route alias-existence checks in `server/linksRoutes.ts` through the Admin SDK).
3. Only after verifying the Admin SDK backend works end-to-end, replace `firestore.rules` with `firestore.rules.proposed` and publish it. That locks down unauthenticated click creation, click counter increments, and public `/publicRoutes` reads.

---

## 6. Production Build & Pre-Launch Verification

Run these commands locally or in CI before deploying:

```bash
# 1. Install dependencies
npm ci

# 2. Validate TypeScript types & lint Firestore Security Rules
npm run lint
npx eslint firestore.rules

# 3. Run automated unit, security, and HTTP integration tests
npx tsx --test src/utils/urlUtils.test.ts src/utils/analyticsUtils.test.ts server/adminAuth.test.ts server/rateLimiter.test.ts server/integration.test.ts firestore.rules.test.ts

# 4. Build optimized production frontend bundle into dist/
npm run build

# 5. Start the production server
NODE_ENV=production PORT=3000 npm start
```

> **Note on scaling**: In-memory sliding-window rate limits (`server/rateLimiter.ts`) and click deduplication apply per server instance. For multi-instance horizontal scaling, inject `RedisSlidingWindowRateLimiter` and `RedisClickDeduplicator` from `server/rateLimiter.ts` backed by Redis / Memorystore so limits and deduplication apply globally across replicas.
