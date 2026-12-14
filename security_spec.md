# TinyRoute Firestore Security Specification

## 1. Data Invariants

1. **User Isolation & PII Protection**: `/users/{userId}` documents contain user email PII and are readable/writable only by the verified owner (`request.auth.uid == userId`) or an active verified administrator (`isAdmin()`). Blanket `list` queries on `/users` are restricted to active administrators (`isAdmin()`). Owners cannot self-elevate or un-disable their own `status`.
2. **Owner-Scoped Links & Immutable Click Counters**: `/users/{userId}/links/{linkId}` documents are readable, listable, creatable, updatable, and deletable only by the active verified owner (or active administrator for moderation). Client writes **cannot** modify `totalClicks` (`incoming().totalClicks == existing().totalClicks`, and `totalClicks == 0` on create). Only trusted server-side Firebase Admin SDK operations increment `totalClicks` during verified redirects.
3. **Every Tag Validated (`0..9`)**: `tags` arrays are capped at 10 items and **every** index (`0` through `9`) is validated via `isValidTagAt(tags, idx)` to enforce string type and `1..32` character length (preventing invalid tags from hiding past `tags[0]`).
4. **No Public Data Exposure on `/publicRoutes/{shortCodeLower}`**: Direct public/anonymous `get` and `list` queries on `/publicRoutes/{shortCodeLower}` are **denied** (`allow get: if isOwner(resource.data.ownerId) || isAdmin()`, `allow list: if isAdmin()`). Public redirects (`GET /r/:shortCode`) resolve destinations server-side via the Firebase Admin SDK and emit only an HTTP `302 Location` header—never exposing `ownerId`, internal `linkId`, or click counts publicly.
5. **Atomic Global Alias Uniqueness**: Every link created in `/users/{userId}/links/{linkId}` MUST atomically create its matching `/publicRoutes/{shortCodeLower}` document in the same batch (`existsAfter`), preventing duplicate aliases globally and preventing orphaned routes.
6. **Zero Client-Side Click Forgery**: `/users/{userId}/clicks/{clickId}` explicitly sets `allow create: if false` and `allow update: if false`. Click records are created exclusively by the trusted Express backend via the Firebase Admin SDK, preventing fake click injection and analytics poisoning. Owners and active admins may read/delete click records for their own links (or during user/link cleanup).
7. **Strict Admin Role & Append-Only Audit Logs**:
   - `/adminRoles/{uid}` is strictly non-writable from clients (`allow write: if false`) and readable only by the matching authenticated user or an active administrator.
   - `/adminAuditLogs/{logId}` is append-only (`allow update, delete: if false`), readable and creatable only by active administrators (`isAdmin()`), with strict schema, enum, and `request.time` validation.
8. **Temporal, URL & Structural Integrity**: All `createdAt`, `updatedAt`, and `clickedAt` timestamps MUST equal `request.time`. Destination URLs must pass `isValidHttpUrl` (`http://` or `https://`, `<= 2048` chars, no whitespace or backslashes). All collections enforce strict `hasOnly(...)` key allowlists to block shadow fields.

## 2. Adversarial Security Matrix (Verified in `firestore.rules.test.ts` via Firebase Emulator Suite)

All payloads below MUST fail with `PERMISSION_DENIED` when executed against `firestore.rules` in the Firebase Firestore Emulator (`npm run test:rules`):

1. **Cross-User Profile Read (PII Leak)**: Authenticated User B attempts `get` on `/users/userA`.
2. **User Collection Scraping**: Standard verified User A attempts `list` on `/users`.
3. **Unverified Email Link Creation**: Authenticated user with `email_verified: false` attempts to `create` `/users/userA/links/link1`.
4. **Disabled Account Mutation**: User with `/users/{uid}.status == "disabled"` attempts to create or update a link.
5. **Identity Spoofing on Create**: Verified User A attempts to create `/users/userA/links/link1` with `ownerId: "userB"`.
6. **Shadow Field Injection**: Verified User A creates a link with extra ghost field `isAdmin: true`.
7. **Malicious Scheme & Backslash Injection**: Verified User A attempts to create a link with `originalUrl: "javascript:alert(1)"`, `"data:text/html,..."`, or `"https://evil.com\\@example.com"`.
8. **Invalid Secondary Tag Bypass**: Verified User A submits `tags: ["valid", "", "ok"]` or a >32-char tag at index `>= 1` (indices `0..9` all enforced).
9. **Orphaned Public Route**: Verified User A attempts to create `/publicRoutes/myalias` without atomically creating `/users/userA/links/{linkId}`.
10. **Public Route Exposure & Enumeration**: Anonymous user or non-owner User B attempts `get` or `list` on `/publicRoutes/{shortCodeLower}`.
11. **Fake Click Creation**: Anonymous user, non-owner, or link owner attempts to `create` `/users/userA/clicks/fake1`.
12. **Click Counter Forgery**: Anonymous user, non-owner, or link owner attempts to increment `totalClicks` on `/users/userA/links/{linkId}` or `/publicRoutes/{shortCodeLower}`.
13. **Immutable Field Tampering**: Verified User A attempts to modify `createdAt`, `ownerId`, or `totalClicks` during a link update.
14. **Self-Elevation & Audit Log Tampering**: Standard user attempts to write `/adminRoles/{uid}` or read/write `/adminAuditLogs`; admin attempts to `update` or `delete` an existing `/adminAuditLogs/{logId}` entry.
15. **Unauthorized Analytics Read**: Authenticated User B attempts `get` or `list` on `/users/userA/clicks`.
