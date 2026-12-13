# TinyRoute Firestore Security Specification

## 1. Data Invariants

1. **User Isolation & PII Protection**: `/users/{userId}` documents contain user email PII and are strictly readable/writable only by the verified owner (`request.auth.uid == userId`). Blanket `list` queries on `/users` are denied.
2. **Owner-Scoped Links**: `/users/{userId}/links/{linkId}` documents are readable, listable (`resource.data.ownerId == request.auth.uid`), creatable, updatable, and deletable only by the verified owner, except for an atomic `+1` click increment paired with a validated click event.
3. **Atomic Global Alias Uniqueness**: Every link created in `/users/{userId}/links/{linkId}` MUST atomically create its matching `/publicRoutes/{shortCodeLower}` document in the same batch (`existsAfter`), preventing duplicate aliases globally and preventing orphaned routes.
4. **No Public Route Enumeration**: `/publicRoutes/{shortCodeLower}` permits single-document `get` by exact short code for real HTTP redirects, and strictly forbids `list` queries.
5. **Private Click Analytics**: `/users/{userId}/links/{linkId}/clicks/{clickId}` events are readable/listable ONLY by the verified link owner (`userId == request.auth.uid && resource.data.ownerId == request.auth.uid`). Public redirect writes are accepted ONLY if the referenced `publicRoute` exists, is active (`isActive == true`), matches `(userId, linkId)`, uses `request.time`, and conforms strictly to allowed enums (no raw IP addresses or extra fields).
6. **Temporal & Structural Integrity**: All `createdAt`, `updatedAt`, and `clickedAt` timestamps MUST equal `request.time`. All string fields enforce `.size()` limits, `tags` arrays are capped at 10 items, and `affectedKeys().hasOnly(...)` blocks shadow updates.

## 2. The "Dirty Dozen" Adversarial Payloads (Must Return PERMISSION_DENIED)

1. **Cross-User Profile Read (PII Leak)**: Authenticated User B attempts `get` on `/users/userA`.
2. **User Collection Scraping**: Authenticated User A attempts `list` on `/users`.
3. **Unverified Email Link Creation**: Authenticated user with `email_verified: false` attempts to `create` `/users/userA/links/link1`.
4. **Identity Spoofing on Create**: Verified User A attempts to create `/users/userA/links/link1` with `ownerId: "userB"`.
5. **Shadow Field Injection on Create**: Verified User A creates a link with extra ghost field `isAdmin: true`.
6. **Malicious Scheme Injection**: Verified User A attempts to create a link with `originalUrl: "javascript:alert(1)"`.
7. **Orphaned Public Route**: Verified User A attempts to create `/publicRoutes/myalias` without atomically creating `/users/userA/links/{linkId}`.
8. **Public Route Enumeration**: Anonymous or authenticated caller attempts `list` on `/publicRoutes`.
9. **Click Counter Forgery**: Verified User A attempts to update `totalClicks` from `0` to `99999` on their own link.
10. **Immutable Field Tampering**: Verified User A attempts to modify `createdAt` or `ownerId` during a link update.
11. **Inactive Link Click Injection**: Public caller attempts to create a click event in `/users/userA/links/pausedLink/clicks/c1` while `isActive == false`.
12. **Unauthorized Analytics Read**: Authenticated User B attempts `list` or `get` on `/users/userA/links/link1/clicks`.
