import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  buildAppCspHeader,
  createTinyRouteApp,
  parseTrustProxyHops,
  resolveCspFrameAncestors,
  type PublicRouteRecord,
} from '../server.ts';
import { TokenVerificationServiceError } from './adminAuth.ts';
import { ClickDeduplicator, SlidingWindowRateLimiter } from './rateLimiter.ts';

async function startTestServer(app: ReturnType<typeof createTinyRouteApp>) {
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;
  return {
    baseUrl,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

test('Security headers, health endpoint, and unauthorized admin/link API rejection', async () => {
  const app = createTinyRouteApp({
    trustProxyHops: 0,
    fetchPublicRoute: async () => null,
  });
  const srv = await startTestServer(app);

  try {
    const health = await fetch(`${srv.baseUrl}/api/health`);
    assert.equal(health.status, 200);
    assert.equal(health.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(
      health.headers.get('referrer-policy'),
      'strict-origin-when-cross-origin',
    );
    assert.equal(health.headers.get('x-powered-by'), null);
    assert.equal(health.headers.get('x-frame-options'), 'DENY');
    assert.equal(
      health.headers.get('content-security-policy'),
      "default-src 'none'; frame-ancestors 'none'",
    );

    // Unauthenticated access to admin API must fail with 401
    const adminRes = await fetch(`${srv.baseUrl}/api/admin/overview`);
    assert.equal(adminRes.status, 401);

    // Malformed token to admin API must fail with 401
    const badAdminRes = await fetch(`${srv.baseUrl}/api/admin/users`, {
      headers: { Authorization: 'Bearer not-a-jwt' },
    });
    assert.equal(badAdminRes.status, 401);

    // Unauthenticated link creation must fail with 401
    const linkRes = await fetch(`${srv.baseUrl}/api/links`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ originalUrl: 'https://example.com' }),
    });
    assert.equal(linkRes.status, 401);
  } finally {
    await srv.close();
  }
});

test('POST /api/links validates URLs, enforces email verification, alias uniqueness, and rate limits', async () => {
  const committed: Array<{ shortCodeLower: string; originalUrl: string }> = [];
  const existingCodes = new Set<string>(['taken-alias']);

  const app = createTinyRouteApp({
    trustProxyHops: 0,
    linksRouterOverrides: {
      perUidLimiter: new SlidingWindowRateLimiter({
        maxRequests: 3,
        windowMs: 60_000,
      }),
      perIpLimiter: new SlidingWindowRateLimiter({
        maxRequests: 20,
        windowMs: 60_000,
      }),
      verifyToken: async (token) => {
        if (token === 'valid.token.verified') {
          return {
            uid: 'user_abc123',
            email: 'owner@example.com',
            emailVerified: true,
          };
        }
        if (token === 'valid.token.unverified') {
          return {
            uid: 'user_unverified',
            email: 'unverified@example.com',
            emailVerified: false,
          };
        }
        if (token === 'valid.token.disabled') {
          return {
            uid: 'user_disabled',
            email: 'disabled@example.com',
            emailVerified: true,
          };
        }
        throw new Error('bad token');
      },
      checkAccountActive: async (_apiBase, uid) => uid !== 'user_disabled',
      routeExists: async (codeLower) => existingCodes.has(codeLower),
      commitLink: async (input) => {
        existingCodes.add(input.shortCodeLower);
        committed.push({
          shortCodeLower: input.shortCodeLower,
          originalUrl: input.originalUrl,
        });
      },
    },
  });

  const srv = await startTestServer(app);
  try {
    // 1. Unverified email blocked with 403
    const unverifiedRes = await fetch(`${srv.baseUrl}/api/links`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer valid.token.unverified',
      },
      body: JSON.stringify({ originalUrl: 'https://example.com' }),
    });
    assert.equal(unverifiedRes.status, 403);

    // 1b. Disabled account blocked with 403
    const disabledRes = await fetch(`${srv.baseUrl}/api/links`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer valid.token.disabled',
      },
      body: JSON.stringify({ originalUrl: 'https://example.com' }),
    });
    assert.equal(disabledRes.status, 403);

    // 2. Private / metadata SSRF URL rejected with 400
    const ssrfRes = await fetch(`${srv.baseUrl}/api/links`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer valid.token.verified',
      },
      body: JSON.stringify({
        originalUrl: 'http://169.254.169.254/latest/meta-data/',
      }),
    });
    assert.equal(ssrfRes.status, 400);

    // 3. Duplicate alias rejected with 409
    const dupRes = await fetch(`${srv.baseUrl}/api/links`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer valid.token.verified',
      },
      body: JSON.stringify({
        originalUrl: 'https://example.com/launch',
        customAlias: 'Taken-Alias',
      }),
    });
    assert.equal(dupRes.status, 409);

    // 4. Valid link created with 201
    const okRes = await fetch(`${srv.baseUrl}/api/links`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer valid.token.verified',
      },
      body: JSON.stringify({
        originalUrl: 'https://example.com/product',
        customAlias: 'Launch-2026',
        tags: ['marketing', 'Marketing', 'launch'],
      }),
    });
    assert.equal(okRes.status, 201);
    const body = (await okRes.json()) as {
      link: { shortCode: string; tags: string[] };
    };
    assert.equal(body.link.shortCode, 'Launch-2026');
    assert.deepEqual(body.link.tags, ['marketing', 'launch']);
    assert.equal(committed.length, 1);

    // 5. Fourth request for same UID hits per-UID rate limit (429 + Retry-After)
    const rateRes = await fetch(`${srv.baseUrl}/api/links`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer valid.token.verified',
      },
      body: JSON.stringify({ originalUrl: 'https://example.com/over-limit' }),
    });
    assert.equal(rateRes.status, 429);
    assert.ok(Number(rateRes.headers.get('retry-after')) >= 1);
  } finally {
    await srv.close();
  }
});

test('Public redirects resolve active links fast, block disabled/deleted/unsafe links, deduplicate clicks, and enforce rate limits', async () => {
  const routes = new Map<string, PublicRouteRecord>([
    [
      'active-demo',
      {
        shortCode: 'active-demo',
        shortCodeLower: 'active-demo',
        originalUrl: 'https://example.com/destination',
        linkId: 'lnk_1',
        ownerId: 'owner_1',
        isActive: true,
        totalClicks: 0,
      },
    ],
    [
      'paused-demo',
      {
        shortCode: 'paused-demo',
        shortCodeLower: 'paused-demo',
        originalUrl: 'https://example.com/paused',
        linkId: 'lnk_2',
        ownerId: 'owner_1',
        isActive: false,
        totalClicks: 0,
      },
    ],
    [
      'unsafe-demo',
      {
        shortCode: 'unsafe-demo',
        shortCodeLower: 'unsafe-demo',
        originalUrl: 'http://127.0.0.1:8080/internal',
        linkId: 'lnk_3',
        ownerId: 'owner_1',
        isActive: true,
        totalClicks: 0,
      },
    ],
  ]);

  let recordedClicks = 0;
  const app = createTinyRouteApp({
    trustProxyHops: 0,
    redirectLimiter: new SlidingWindowRateLimiter({
      maxRequests: 6,
      windowMs: 60_000,
    }),
    clickDeduplicator: new ClickDeduplicator({ ttlMs: 5000 }),
    fetchPublicRoute: async (codeLower) => routes.get(codeLower) ?? null,
    recordClick: async () => {
      // Simulate slow analytics write to prove redirect does not block
      await new Promise((resolve) => setTimeout(resolve, 60));
      recordedClicks += 1;
    },
  });

  const srv = await startTestServer(app);
  try {
    // 1. Active link redirects immediately (302) without waiting for slow analytics write
    const start = Date.now();
    const activeRes = await fetch(`${srv.baseUrl}/r/active-demo`, {
      redirect: 'manual',
    });
    const elapsedMs = Date.now() - start;
    assert.equal(activeRes.status, 302);
    assert.equal(
      activeRes.headers.get('location'),
      'https://example.com/destination',
    );
    assert.ok(elapsedMs < 55, `Expected non-blocking redirect (<55ms), took ${elapsedMs}ms`);

    // 2. Immediate duplicate click still redirects 302 but does not record a second click
    const dupClickRes = await fetch(`${srv.baseUrl}/r/active-demo`, {
      redirect: 'manual',
    });
    assert.equal(dupClickRes.status, 302);

    // 3. Disabled link returns 410 Gone
    const pausedRes = await fetch(`${srv.baseUrl}/r/paused-demo`, {
      redirect: 'manual',
    });
    assert.equal(pausedRes.status, 410);

    // 4. Deleted / missing link returns 404 Not Found
    const missingRes = await fetch(`${srv.baseUrl}/r/deleted-link`, {
      redirect: 'manual',
    });
    assert.equal(missingRes.status, 404);

    // 5. Unsafe internal destination returns 400 Bad Request
    const unsafeRes = await fetch(`${srv.baseUrl}/r/unsafe-demo`, {
      redirect: 'manual',
    });
    assert.equal(unsafeRes.status, 400);

    // 6. Malformed short code returns 404 with escaped HTML (no XSS)
    const xssRes = await fetch(`${srv.baseUrl}/r/%3Cscript%3E`, {
      redirect: 'manual',
    });
    assert.equal(xssRes.status, 404);
    const xssHtml = await xssRes.text();
    assert.equal(xssHtml.includes('<script>'), false);

    // 7. Seventh request within window hits redirect rate limit (429 + Retry-After)
    const rateRes = await fetch(`${srv.baseUrl}/r/active-demo`, {
      redirect: 'manual',
    });
    assert.equal(rateRes.status, 429);
    assert.ok(Number(rateRes.headers.get('retry-after')) >= 1);

    // Wait for async click write to settle and confirm deduplication worked (only 1 recorded)
    await new Promise((resolve) => setTimeout(resolve, 90));
    assert.equal(recordedClicks, 1);
  } finally {
    await srv.close();
  }
});

test('PATCH /api/links/:linkId enforces auth, URL safety, admin-disabled locks, alias conflicts, and rate limits', async () => {
  const existingCodes = new Set<string>(['my-link', 'taken-code', 'locked-link']);
  const linksById = new Map([
    [
      'lnk_editable',
      {
        id: 'lnk_editable',
        ownerId: 'owner_1',
        originalUrl: 'https://example.com/old',
        shortCode: 'my-link',
        shortCodeLower: 'my-link',
        isCustomAlias: true,
        isActive: true,
        disabledByAdmin: false,
        tags: ['old'],
        totalClicks: 12,
        createdAt: '2026-12-01T00:00:00.000Z',
        updatedAt: '2026-12-01T00:00:00.000Z',
      },
    ],
    [
      'lnk_admin_locked',
      {
        id: 'lnk_admin_locked',
        ownerId: 'owner_1',
        originalUrl: 'https://example.com/flagged',
        shortCode: 'locked-link',
        shortCodeLower: 'locked-link',
        isCustomAlias: true,
        isActive: false,
        disabledByAdmin: true,
        tags: [],
        totalClicks: 4,
        createdAt: '2026-12-01T00:00:00.000Z',
        updatedAt: '2026-12-01T00:00:00.000Z',
      },
    ],
  ]);

  const app = createTinyRouteApp({
    trustProxyHops: 0,
    adminLimiter: new SlidingWindowRateLimiter({
      maxRequests: 2,
      windowMs: 60_000,
    }),
    linksRouterOverrides: {
      perUidLimiter: new SlidingWindowRateLimiter({
        maxRequests: 5,
        windowMs: 60_000,
      }),
      perIpLimiter: new SlidingWindowRateLimiter({
        maxRequests: 20,
        windowMs: 60_000,
      }),
      verifyToken: async (token) => {
        if (token === 'owner.token.verified') {
          return {
            uid: 'owner_1',
            email: 'owner@example.com',
            emailVerified: true,
          };
        }
        if (token === 'owner.token.disabled') {
          return {
            uid: 'owner_disabled',
            email: 'disabled-owner@example.com',
            emailVerified: true,
          };
        }
        throw new Error('invalid');
      },
      checkAccountActive: async (_apiBase, uid) => uid !== 'owner_disabled',
      routeExists: async (codeLower) => existingCodes.has(codeLower),
      getOwnerLink: async (_token, ownerId, linkId) => {
        const rec = linksById.get(linkId);
        return rec && rec.ownerId === ownerId ? rec : null;
      },
      commitLinkUpdate: async (input) => {
        existingCodes.delete(input.existing.shortCodeLower);
        existingCodes.add(input.shortCodeLower);
      },
    },
  });

  const srv = await startTestServer(app);
  try {
    // 1. Unauthenticated update rejected with 401
    const unauth = await fetch(`${srv.baseUrl}/api/links/lnk_editable`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        originalUrl: 'https://example.com/new',
        shortCode: 'my-link',
        tags: [],
        isActive: true,
      }),
    });
    assert.equal(unauth.status, 401);

    // 1b. Disabled account blocked with 403
    const disabledPatch = await fetch(`${srv.baseUrl}/api/links/lnk_editable`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer owner.token.disabled',
      },
      body: JSON.stringify({
        originalUrl: 'https://example.com/new',
        shortCode: 'my-link',
        tags: [],
        isActive: true,
      }),
    });
    assert.equal(disabledPatch.status, 403);

    // 2. Credential phishing URL rejected with 400
    const credUrl = await fetch(`${srv.baseUrl}/api/links/lnk_editable`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer owner.token.verified',
      },
      body: JSON.stringify({
        originalUrl: 'https://google.com@evil.example.com/phish',
        shortCode: 'my-link',
        tags: [],
        isActive: true,
      }),
    });
    assert.equal(credUrl.status, 400);

    // 3. Re-enabling an admin-disabled link blocked with 403
    const lockedRes = await fetch(`${srv.baseUrl}/api/links/lnk_admin_locked`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer owner.token.verified',
      },
      body: JSON.stringify({
        originalUrl: 'https://example.com/flagged',
        shortCode: 'locked-link',
        tags: [],
        isActive: true,
      }),
    });
    assert.equal(lockedRes.status, 403);

    // 4. Changing to an already-taken alias blocked with 409
    const conflictRes = await fetch(`${srv.baseUrl}/api/links/lnk_editable`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer owner.token.verified',
      },
      body: JSON.stringify({
        originalUrl: 'https://example.com/new',
        shortCode: 'Taken-Code',
        tags: ['launch'],
        isActive: true,
      }),
    });
    assert.equal(conflictRes.status, 409);

    // 5. Missing link returns 404
    const missingRes = await fetch(`${srv.baseUrl}/api/links/lnk_deleted`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer owner.token.verified',
      },
      body: JSON.stringify({
        originalUrl: 'https://example.com/new',
        shortCode: 'fresh-code',
        tags: [],
        isActive: true,
      }),
    });
    assert.equal(missingRes.status, 404);

    // 6. Valid update succeeds with 200 and preserves click count
    const okRes = await fetch(`${srv.baseUrl}/api/links/lnk_editable`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer owner.token.verified',
      },
      body: JSON.stringify({
        originalUrl: 'https://example.com/updated',
        shortCode: 'new-alias',
        tags: ['docs', 'Docs', 'release'],
        isActive: true,
      }),
    });
    assert.equal(okRes.status, 200);
    const updatedBody = (await okRes.json()) as {
      link: { shortCode: string; totalClicks: number; tags: string[] };
    };
    assert.equal(updatedBody.link.shortCode, 'new-alias');
    assert.equal(updatedBody.link.totalClicks, 12);
    assert.deepEqual(updatedBody.link.tags, ['docs', 'release']);

    // 7. Sixth request for same UID hits per-UID rate limit (429)
    const rateRes = await fetch(`${srv.baseUrl}/api/links/lnk_editable`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer owner.token.verified',
      },
      body: JSON.stringify({
        originalUrl: 'https://example.com/over-limit',
        shortCode: 'new-alias',
        tags: [],
        isActive: true,
      }),
    });
    assert.equal(rateRes.status, 429);

    // 8. Admin API enforces per-IP rate limiting (3rd request -> 429 + Retry-After)
    assert.equal((await fetch(`${srv.baseUrl}/api/admin/overview`)).status, 401);
    assert.equal((await fetch(`${srv.baseUrl}/api/admin/overview`)).status, 401);
    const adminRateRes = await fetch(`${srv.baseUrl}/api/admin/overview`);
    assert.equal(adminRateRes.status, 429);
    assert.ok(Number(adminRateRes.headers.get('retry-after')) >= 1);

    // 9. Malformed JSON returns safe 400 error without stack traces
    const badJson = await fetch(`${srv.baseUrl}/api/links`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{bad-json',
    });
    assert.equal(badJson.status, 400);
    const badJsonBody = (await badJson.json()) as { error: string };
    assert.equal(badJsonBody.error, 'Malformed JSON request body.');
  } finally {
    await srv.close();
  }
});

test('Admin session hides allowlist configuration, rejects disabled/non-admin callers uniformly, and audits visitor record access', async () => {
  const auditEvents: Array<{ action: string; targetId: string; reason?: string }> = [];

  const app = createTinyRouteApp({
    trustProxyHops: 0,
    adminRouterOverrides: {
      getAdminUidsRaw: () => 'admin_active,admin_disabled,admin_norole',
      verifyToken: async (token) => {
        if (token === 'tok.admin.active') {
          return {
            uid: 'admin_active',
            email: 'admin@example.com',
            emailVerified: true,
          };
        }
        if (token === 'tok.admin.disabled') {
          return {
            uid: 'admin_disabled',
            email: 'disabled-admin@example.com',
            emailVerified: true,
          };
        }
        if (token === 'tok.admin.norole') {
          return {
            uid: 'admin_norole',
            email: 'norole@example.com',
            emailVerified: true,
          };
        }
        if (token === 'tok.regular.user') {
          return {
            uid: 'regular_user',
            email: 'user@example.com',
            emailVerified: true,
          };
        }
        throw new Error('invalid token');
      },
      checkAdminRole: async (_apiBase, uid) =>
        uid === 'admin_active' || uid === 'admin_disabled',
      checkAccountActive: async (_apiBase, uid) => uid !== 'admin_disabled',
      firestoreClient: {
        listUsers: async () => [],
        getUser: async () => null,
        listPublicRoutes: async () => [],
        getPublicRoute: async () => null,
        listLinkVisitorRecords: async () => [
          {
            id: 'clk_1',
            linkId: 'lnk_1',
            ownerId: 'owner_1',
            shortCode: 'demo',
            shortCodeLower: 'demo',
            clickedAt: '2026-12-10T00:00:00.000Z',
            referrer: 'Direct',
            device: 'Desktop',
            browser: 'Chrome',
            os: 'Linux',
            country: 'US',
            visitorIp: '203.0.113.0/24',
          },
        ],
        listPlatformClicksAnonymized: async () => [],
        setUserStatus: async () => {},
        setLinkModerationStatus: async () => {},
        deleteLinkAsAdmin: async () => 0,
        removeUserAccountData: async () => ({
          deletedLinks: 0,
          deletedClicks: 0,
        }),
        writeAuditLog: async (_token, entry) => {
          auditEvents.push({
            action: entry.action,
            targetId: entry.targetId,
            reason: entry.reason,
          });
          return `audit_${auditEvents.length}`;
        },
        listAuditLogs: async () => [],
      },
    },
  });

  const srv = await startTestServer(app);
  try {
    // 1. Non-admin session response must NOT expose allowlistConfigured
    const nonAdminSession = await fetch(`${srv.baseUrl}/api/admin/session`, {
      headers: { Authorization: 'Bearer tok.regular.user' },
    });
    assert.equal(nonAdminSession.status, 200);
    const nonAdminBody = (await nonAdminSession.json()) as Record<string, unknown>;
    assert.deepEqual(nonAdminBody, { isAdmin: false });
    assert.equal('allowlistConfigured' in nonAdminBody, false);

    // 2. Disabled admin and missing-role admin both get { isAdmin: false }
    const disabledSession = await fetch(`${srv.baseUrl}/api/admin/session`, {
      headers: { Authorization: 'Bearer tok.admin.disabled' },
    });
    assert.deepEqual(await disabledSession.json(), { isAdmin: false });

    const noRoleSession = await fetch(`${srv.baseUrl}/api/admin/session`, {
      headers: { Authorization: 'Bearer tok.admin.norole' },
    });
    assert.deepEqual(await noRoleSession.json(), { isAdmin: false });

    // 3. Active verified admin gets { isAdmin: true, uid, email } without allowlistConfigured
    const activeSession = await fetch(`${srv.baseUrl}/api/admin/session`, {
      headers: { Authorization: 'Bearer tok.admin.active' },
    });
    assert.equal(activeSession.status, 200);
    const activeBody = (await activeSession.json()) as Record<string, unknown>;
    assert.deepEqual(activeBody, {
      isAdmin: true,
      uid: 'admin_active',
      email: 'admin@example.com',
    });
    assert.equal('allowlistConfigured' in activeBody, false);

    // 4. Unauthorized callers receive uniform 403 message (no allowlist/role enumeration)
    const deniedRegular = await fetch(`${srv.baseUrl}/api/admin/overview`, {
      headers: { Authorization: 'Bearer tok.regular.user' },
    });
    const deniedNoRole = await fetch(`${srv.baseUrl}/api/admin/overview`, {
      headers: { Authorization: 'Bearer tok.admin.norole' },
    });
    const deniedDisabled = await fetch(`${srv.baseUrl}/api/admin/overview`, {
      headers: { Authorization: 'Bearer tok.admin.disabled' },
    });
    assert.equal(deniedRegular.status, 403);
    assert.equal(deniedNoRole.status, 403);
    assert.equal(deniedDisabled.status, 403);
    const msgRegular = ((await deniedRegular.json()) as { error: string }).error;
    const msgNoRole = ((await deniedNoRole.json()) as { error: string }).error;
    const msgDisabled = ((await deniedDisabled.json()) as { error: string }).error;
    assert.equal(msgRegular, 'Administrator access denied.');
    assert.equal(msgNoRole, msgRegular);
    assert.equal(msgDisabled, msgRegular);

    // 5. Non-admin cannot access visitor records
    const deniedVisitor = await fetch(
      `${srv.baseUrl}/api/admin/links/owner_1/lnk_1/visitor-records`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer tok.regular.user',
        },
        body: JSON.stringify({ shortCode: 'demo', reason: 'Investigating abuse' }),
      },
    );
    assert.equal(deniedVisitor.status, 403);

    // 6. Active admin must supply an investigation reason >= 5 chars
    const shortReason = await fetch(
      `${srv.baseUrl}/api/admin/links/owner_1/lnk_1/visitor-records`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer tok.admin.active',
        },
        body: JSON.stringify({ shortCode: 'demo', reason: 'abc' }),
      },
    );
    assert.equal(shortReason.status, 400);
    assert.equal(auditEvents.length, 0);

    // 7. Active admin with valid reason writes audit log and receives records
    const okVisitor = await fetch(
      `${srv.baseUrl}/api/admin/links/owner_1/lnk_1/visitor-records`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer tok.admin.active',
        },
        body: JSON.stringify({
          shortCode: 'demo',
          reason: 'Investigating phishing report #42',
        }),
      },
    );
    assert.equal(okVisitor.status, 200);
    const visitorBody = (await okVisitor.json()) as {
      auditLogId: string;
      records: Array<{ visitorIp: string }>;
    };
    assert.equal(visitorBody.auditLogId, 'audit_1');
    assert.equal(visitorBody.records.length, 1);
    assert.equal(visitorBody.records[0].visitorIp, '203.0.113.0/24');
    assert.equal(auditEvents.length, 1);
    assert.equal(auditEvents[0].action, 'SENSITIVE_VISITOR_RECORDS_ACCESSED');
  } finally {
    await srv.close();
  }
});

test('Redirect endpoint blocks IPv4-mapped IPv6, fe80::/10, and APP_URL self-loops, masks visitor IPs by default, and fails safe on invalid TRUST_PROXY_HOPS', async () => {
  const routes = new Map<string, PublicRouteRecord>([
    [
      'ipv4-mapped',
      {
        shortCode: 'ipv4-mapped',
        shortCodeLower: 'ipv4-mapped',
        originalUrl: 'http://[::ffff:127.0.0.1]/admin',
        linkId: 'lnk_v6m',
        ownerId: 'secret_owner_uid_999',
        isActive: true,
        totalClicks: 0,
      },
    ],
    [
      'ipv6-linklocal',
      {
        shortCode: 'ipv6-linklocal',
        shortCodeLower: 'ipv6-linklocal',
        originalUrl: 'http://[fe81::1]/internal',
        linkId: 'lnk_fe81',
        ownerId: 'secret_owner_uid_999',
        isActive: true,
        totalClicks: 0,
      },
    ],
    [
      'app-self-loop',
      {
        shortCode: 'app-self-loop',
        shortCodeLower: 'app-self-loop',
        originalUrl: 'https://tiny.example.com/r/other',
        linkId: 'lnk_loop',
        ownerId: 'secret_owner_uid_999',
        isActive: true,
        totalClicks: 0,
      },
    ],
    [
      'public-ok',
      {
        shortCode: 'public-ok',
        shortCodeLower: 'public-ok',
        originalUrl: 'https://example.org/landing',
        linkId: 'lnk_pub',
        ownerId: 'secret_owner_uid_999',
        isActive: true,
        totalClicks: 5,
      },
    ],
  ]);

  const storedIps: string[] = [];

  const app = createTinyRouteApp({
    // Invalid TRUST_PROXY_HOPS fails safe to 0 so X-Forwarded-For is ignored
    trustProxyHops: parseTrustProxyHops('invalid-hops'),
    appUrl: 'https://tiny.example.com',
    fetchPublicRoute: async (codeLower) => routes.get(codeLower) ?? null,
    recordClick: async (_route, _req, storedVisitorIp) => {
      storedIps.push(storedVisitorIp);
    },
  });

  const srv = await startTestServer(app);
  try {
    // 1. IPv4-mapped IPv6 loopback blocked with 400
    const v6Mapped = await fetch(`${srv.baseUrl}/r/ipv4-mapped`, {
      redirect: 'manual',
    });
    assert.equal(v6Mapped.status, 400);
    const v6MappedText = await v6Mapped.text();
    assert.equal(v6MappedText.includes('secret_owner_uid_999'), false);

    // 2. fe81::1 (fe80::/10 link-local) blocked with 400
    const fe81 = await fetch(`${srv.baseUrl}/r/ipv6-linklocal`, {
      redirect: 'manual',
    });
    assert.equal(fe81.status, 400);

    // 3. APP_URL self-redirect loop blocked with 400
    const selfLoop = await fetch(`${srv.baseUrl}/r/app-self-loop`, {
      redirect: 'manual',
    });
    assert.equal(selfLoop.status, 400);

    // 4. Valid public link redirects 302, ignores spoofed X-Forwarded-For, and masks IP to /24
    const ok = await fetch(`${srv.baseUrl}/r/public-ok`, {
      redirect: 'manual',
      headers: {
        'X-Forwarded-For': '198.51.100.77',
      },
    });
    assert.equal(ok.status, 302);
    assert.equal(ok.headers.get('location'), 'https://example.org/landing');
    const okText = await ok.text();
    assert.equal(okText.includes('secret_owner_uid_999'), false);
    assert.equal(okText.includes('lnk_pub'), false);

    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.deepEqual(storedIps, ['127.0.0.0/24']);
  } finally {
    await srv.close();
  }
});

test('GET /api/admin/overview aggregates real platform data and propagates Firestore 401, 403, and 503 statuses instead of masking them as 500', async () => {
  const { AdminFirestoreError } = await import('./adminFirestore.ts');
  const { FirestoreAuthTokenError } = await import('./adminAuth.ts');

  type Mode = 'ok' | 'perm_denied' | 'token_expired_overview' | 'token_expired_auth' | 'unavailable';
  let mode: Mode = 'ok';

  const app = createTinyRouteApp({
    trustProxyHops: 0,
    adminRouterOverrides: {
      getAdminUidsRaw: () => 'admin_1',
      verifyToken: async (token) => {
        if (token === 'tok.admin.ok') {
          return {
            uid: 'admin_1',
            email: 'admin@example.com',
            emailVerified: true,
          };
        }
        throw new Error('bad token');
      },
      checkAdminRole: async () => {
        if (mode === 'token_expired_auth') {
          throw new FirestoreAuthTokenError();
        }
        return true;
      },
      checkAccountActive: async () => true,
      firestoreClient: {
        listUsers: async () => {
          if (mode === 'token_expired_overview') {
            throw new AdminFirestoreError({
              status: 401,
              operation: 'query',
              collectionPath: 'users',
              firestoreStatus: 'UNAUTHENTICATED',
              message: 'Expired token',
            });
          }
          if (mode === 'unavailable') {
            throw new AdminFirestoreError({
              status: 503,
              operation: 'query',
              collectionPath: 'users',
              firestoreStatus: 'UNAVAILABLE',
              message: 'Upstream timeout',
              retryable: true,
            });
          }
          return [
            {
              uid: 'admin_1',
              email: 'admin@example.com',
              displayName: 'Admin',
              status: 'active',
              disabledAt: null,
              disabledBy: null,
              disabledReason: null,
              createdAt: '2026-12-01T00:00:00.000Z',
              updatedAt: '2026-12-01T00:00:00.000Z',
            },
            {
              uid: 'user_2',
              email: 'user2@example.com',
              displayName: 'User Two',
              status: 'disabled',
              disabledAt: '2026-12-05T00:00:00.000Z',
              disabledBy: 'admin_1',
              disabledReason: 'Spam',
              createdAt: '2026-12-02T00:00:00.000Z',
              updatedAt: '2026-12-05T00:00:00.000Z',
            },
          ];
        },
        getUser: async () => null,
        listPublicRoutes: async () => [
          {
            shortCode: 'Docs',
            shortCodeLower: 'docs',
            originalUrl: 'https://example.com/docs',
            linkId: 'lnk_1',
            ownerId: 'admin_1',
            isActive: true,
            disabledByAdmin: false,
            totalClicks: 42,
            createdAt: '2026-12-03T00:00:00.000Z',
            updatedAt: '2026-12-03T00:00:00.000Z',
          },
          {
            shortCode: 'Old',
            shortCodeLower: 'old',
            originalUrl: 'https://example.com/old',
            linkId: 'lnk_2',
            ownerId: 'user_2',
            isActive: false,
            disabledByAdmin: true,
            totalClicks: 8,
            createdAt: '2026-12-04T00:00:00.000Z',
            updatedAt: '2026-12-04T00:00:00.000Z',
          },
        ],
        getPublicRoute: async () => null,
        listLinkVisitorRecords: async () => [],
        listPlatformClicksAnonymized: async () => [],
        setUserStatus: async () => {},
        setLinkModerationStatus: async () => {},
        deleteLinkAsAdmin: async () => 0,
        removeUserAccountData: async () => ({
          deletedLinks: 0,
          deletedClicks: 0,
        }),
        writeAuditLog: async () => 'aud_1',
        listAuditLogs: async () => {
          if (mode === 'perm_denied') {
            throw new AdminFirestoreError({
              status: 403,
              operation: 'query',
              collectionPath: 'adminAuditLogs',
              firestoreStatus: 'PERMISSION_DENIED',
              message: 'Missing or insufficient permissions.',
            });
          }
          return [];
        },
      },
    },
  });

  const srv = await startTestServer(app);
  try {
    // 1. Happy path returns live aggregated platform stats
    mode = 'ok';
    const okRes = await fetch(`${srv.baseUrl}/api/admin/overview`, {
      headers: { Authorization: 'Bearer tok.admin.ok' },
    });
    assert.equal(okRes.status, 200);
    const okBody = (await okRes.json()) as {
      stats: {
        totalUsers: number;
        disabledUsers: number;
        totalLinks: number;
        activeLinks: number;
        disabledLinks: number;
        totalClicks: number;
      };
    };
    assert.deepEqual(okBody.stats, {
      totalUsers: 2,
      disabledUsers: 1,
      totalLinks: 2,
      activeLinks: 1,
      disabledLinks: 1,
      totalClicks: 50,
    });

    // 2. Firestore 403 PERMISSION_DENIED returns HTTP 403 naming the denied collection
    mode = 'perm_denied';
    const permRes = await fetch(`${srv.baseUrl}/api/admin/overview`, {
      headers: { Authorization: 'Bearer tok.admin.ok' },
    });
    assert.equal(permRes.status, 403);
    const permBody = (await permRes.json()) as { error: string };
    assert.match(permBody.error, /adminAuditLogs/);
    assert.match(permBody.error, /Firestore Security Rules/);

    // 3. Firestore 401 during overview query returns HTTP 401 (enabling client token refresh retry)
    mode = 'token_expired_overview';
    const unauthOverview = await fetch(`${srv.baseUrl}/api/admin/overview`, {
      headers: { Authorization: 'Bearer tok.admin.ok' },
    });
    assert.equal(unauthOverview.status, 401);

    // 4. Firestore 401 during requireAdmin role check returns HTTP 401 (enabling client token refresh retry)
    mode = 'token_expired_auth';
    const unauthRole = await fetch(`${srv.baseUrl}/api/admin/overview`, {
      headers: { Authorization: 'Bearer tok.admin.ok' },
    });
    assert.equal(unauthRole.status, 401);

    // 5. Firestore 503 / network timeout returns HTTP 503 (enabling client idempotent GET retry)
    mode = 'unavailable';
    const unavailRes = await fetch(`${srv.baseUrl}/api/admin/overview`, {
      headers: { Authorization: 'Bearer tok.admin.ok' },
    });
    assert.equal(unavailRes.status, 503);
  } finally {
    await srv.close();
  }
});

test('StarterTierFirestoreBackend click commit stays compatible with active firestore.rules and preserves atomic totalClicks increments', async () => {
  const { StarterTierFirestoreBackend } = await import('./firestoreBackend.ts');
  const originalFetch = globalThis.fetch;
  interface CommitPayload {
    writes?: Array<{
      update?: { name?: string; fields?: Record<string, unknown> };
      updateTransforms?: Array<{
        fieldPath?: string;
        setToServerValue?: string;
        increment?: { integerValue?: string };
      }>;
    }>;
  }
  const capturedBodies: CommitPayload[] = [];

  globalThis.fetch = (async (_input, init) => {
    capturedBodies.push(JSON.parse(String(init?.body ?? '{}')) as CommitPayload);
    return new Response(JSON.stringify({ writeResults: [{}, {}, {}] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;

  try {
    const backend = new StarterTierFirestoreBackend({
      docRoot: 'projects/test-proj/databases/(default)/documents',
      apiBase: 'https://firestore.googleapis.com/v1/projects/test-proj/databases/(default)/documents',
      apiKey: 'test-api-key',
    });

    await backend.commitClickOnce(
      {
        shortCode: 'Demo',
        shortCodeLower: 'demo',
        originalUrl: 'https://example.com',
        linkId: 'lnk_1',
        ownerId: 'owner_1',
        isActive: true,
        totalClicks: 0,
      },
      {
        ua: { device: 'Desktop', browser: 'Chrome', os: 'Linux' },
        referrer: 'Direct',
        country: 'US',
        visitorIp: '203.0.113.0/24',
      },
    );

    const capturedBody = capturedBodies[0];
    assert.ok(capturedBody?.writes && capturedBody.writes.length === 3);
    const clickWrite = capturedBody.writes[0];
    const clickFieldKeys = Object.keys(clickWrite.update?.fields ?? {}).sort();
    // Active firestore.rules `isValidClickEvent` strictly enforces hasOnly(...) without `expiresAt`
    assert.equal(clickFieldKeys.includes('expiresAt'), false);
    assert.deepEqual(clickFieldKeys, [
      'browser',
      'country',
      'device',
      'id',
      'linkId',
      'os',
      'ownerId',
      'referrer',
      'shortCode',
      'shortCodeLower',
      'visitorIp',
    ]);
    assert.equal(
      clickWrite.updateTransforms?.some(
        (t) => t.fieldPath === 'clickedAt' && t.setToServerValue === 'REQUEST_TIME',
      ),
      true,
    );

    // Atomic click counter increments remain intact on both link and publicRoute docs
    assert.equal(
      capturedBody.writes[1].updateTransforms?.some(
        (t) => t.fieldPath === 'totalClicks' && t.increment?.integerValue === '1',
      ),
      true,
    );
    assert.equal(
      capturedBody.writes[2].updateTransforms?.some(
        (t) => t.fieldPath === 'totalClicks' && t.increment?.integerValue === '1',
      ),
      true,
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Admin visitor records redact expired IPs past VISITOR_IP_RETENTION_DAYS and /api/admin/settings reports Starter Tier TTL limitation accurately', async () => {
  const prevRetention = process.env.VISITOR_IP_RETENTION_DAYS;
  process.env.VISITOR_IP_RETENTION_DAYS = '30';

  const recentIso = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString();
  const expiredIso = new Date(Date.now() - 45 * 24 * 60 * 60 * 1000).toISOString();

  const app = createTinyRouteApp({
    trustProxyHops: 0,
    adminRouterOverrides: {
      getAdminUidsRaw: () => 'admin_1',
      verifyToken: async (token) => {
        if (token === 'tok.admin.ok') {
          return {
            uid: 'admin_1',
            email: 'admin@example.com',
            emailVerified: true,
          };
        }
        throw new Error('bad token');
      },
      checkAdminRole: async () => true,
      checkAccountActive: async () => true,
      firestoreClient: {
        listUsers: async () => [],
        getUser: async () => null,
        listPublicRoutes: async () => [],
        getPublicRoute: async () => null,
        listLinkVisitorRecords: async () => [
          {
            id: 'clk_recent',
            linkId: 'lnk_1',
            ownerId: 'owner_1',
            shortCode: 'demo',
            shortCodeLower: 'demo',
            clickedAt: recentIso,
            referrer: 'Direct',
            device: 'Desktop',
            browser: 'Chrome',
            os: 'macOS',
            country: 'US',
            visitorIp: '203.0.113.0/24',
          },
          {
            id: 'clk_expired',
            linkId: 'lnk_1',
            ownerId: 'owner_1',
            shortCode: 'demo',
            shortCodeLower: 'demo',
            clickedAt: expiredIso,
            referrer: 'github.com',
            device: 'Mobile',
            browser: 'Safari',
            os: 'iOS',
            country: 'DE',
            visitorIp: '198.51.100.0/24',
          },
        ],
        listPlatformClicksAnonymized: async () => [],
        setUserStatus: async () => {},
        setLinkModerationStatus: async () => {},
        deleteLinkAsAdmin: async () => 0,
        removeUserAccountData: async () => ({
          deletedLinks: 0,
          deletedClicks: 0,
        }),
        writeAuditLog: async () => 'aud_retention_1',
        listAuditLogs: async () => [],
      },
    },
  });

  const srv = await startTestServer(app);
  try {
    const inspectRes = await fetch(
      `${srv.baseUrl}/api/admin/links/owner_1/lnk_1/visitor-records`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer tok.admin.ok',
        },
        body: JSON.stringify({
          shortCode: 'demo',
          reason: 'Abuse investigation check',
        }),
      },
    );
    assert.equal(inspectRes.status, 200);
    const inspectBody = (await inspectRes.json()) as {
      records: Array<{ id: string; visitorIp?: string; country: string }>;
    };
    assert.equal(inspectBody.records.length, 2);
    assert.equal(inspectBody.records[0].visitorIp, '203.0.113.0/24');
    assert.equal(
      inspectBody.records[1].visitorIp,
      'Expired (retention window elapsed)',
    );
    // Non-IP analytics remain preserved
    assert.equal(inspectBody.records[1].country, 'DE');

    const settingsRes = await fetch(`${srv.baseUrl}/api/admin/settings`, {
      headers: { Authorization: 'Bearer tok.admin.ok' },
    });
    assert.equal(settingsRes.status, 200);
    const settingsBody = (await settingsRes.json()) as {
      privacyPolicy: { ownerAccess: string };
    };
    assert.match(settingsBody.privacyPolicy.ownerAccess, /30 days/);
    assert.match(
      settingsBody.privacyPolicy.ownerAccess,
      /Firestore TTL.*AI Studio Starter Tier/i,
    );
  } finally {
    if (prevRetention === undefined) {
      delete process.env.VISITOR_IP_RETENTION_DAYS;
    } else {
      process.env.VISITOR_IP_RETENTION_DAYS = prevRetention;
    }
    await srv.close();
  }
});

test('GET /api/retention-policy returns clamped VISITOR_IP_RETENTION_DAYS for owner-side expired IP redaction without exposing secrets', async () => {
  const { applyOwnerClickRetention } = await import(
    '../src/utils/analyticsUtils.ts'
  );
  const prevRetention = process.env.VISITOR_IP_RETENTION_DAYS;

  const app = createTinyRouteApp({ trustProxyHops: 0 });
  const srv = await startTestServer(app);
  try {
    // 1. Default when unset -> 90 days
    delete process.env.VISITOR_IP_RETENTION_DAYS;
    const defRes = await fetch(`${srv.baseUrl}/api/retention-policy`);
    assert.equal(defRes.status, 200);
    assert.equal(defRes.headers.get('cache-control'), 'no-store');
    const defBody = (await defRes.json()) as Record<string, unknown>;
    assert.deepEqual(defBody, { visitorIpRetentionDays: 90 });

    // 2. Clamping excessive / invalid values
    process.env.VISITOR_IP_RETENTION_DAYS = '999';
    const maxBody = (await (
      await fetch(`${srv.baseUrl}/api/retention-policy`)
    ).json()) as { visitorIpRetentionDays: number };
    assert.equal(maxBody.visitorIpRetentionDays, 365);

    process.env.VISITOR_IP_RETENTION_DAYS = '-5';
    const invalidBody = (await (
      await fetch(`${srv.baseUrl}/api/retention-policy`)
    ).json()) as { visitorIpRetentionDays: number };
    assert.equal(invalidBody.visitorIpRetentionDays, 90);

    // 3. Configured 30-day window drives owner-side redaction while preserving non-IP fields
    process.env.VISITOR_IP_RETENTION_DAYS = '30';
    const cfgBody = (await (
      await fetch(`${srv.baseUrl}/api/retention-policy`)
    ).json()) as { visitorIpRetentionDays: number };
    assert.equal(cfgBody.visitorIpRetentionDays, 30);

    const now = new Date('2026-06-01T00:00:00.000Z');
    const ownerClicks = applyOwnerClickRetention(
      [
        {
          id: 'clk_owner_fresh',
          linkId: 'lnk_1',
          ownerId: 'owner_1',
          shortCode: 'demo',
          shortCodeLower: 'demo',
          clickedAt: '2026-05-27T00:00:00.000Z',
          referrer: 'Direct',
          device: 'Desktop',
          browser: 'Chrome',
          os: 'macOS',
          country: 'US',
          visitorIp: '203.0.113.0/24',
        },
        {
          id: 'clk_owner_old',
          linkId: 'lnk_1',
          ownerId: 'owner_1',
          shortCode: 'demo',
          shortCodeLower: 'demo',
          clickedAt: '2026-04-15T00:00:00.000Z',
          referrer: 'github.com',
          device: 'Mobile',
          browser: 'Safari',
          os: 'iOS',
          country: 'JP',
          visitorIp: '198.51.100.0/24',
        },
      ],
      cfgBody.visitorIpRetentionDays,
      now,
    );

    assert.equal(ownerClicks[0].visitorIp, '203.0.113.0/24');
    assert.equal(
      ownerClicks[1].visitorIp,
      'Expired (retention window elapsed)',
    );
    assert.equal(ownerClicks[1].referrer, 'github.com');
    assert.equal(ownerClicks[1].country, 'JP');
  } finally {
    if (prevRetention === undefined) {
      delete process.env.VISITOR_IP_RETENTION_DAYS;
    } else {
      process.env.VISITOR_IP_RETENTION_DAYS = prevRetention;
    }
    await srv.close();
  }
});

test('Security headers, unknown /api/* JSON 404 fallback, uppercase/multi-slash self-loops, fractional pagination, and Firestore 401 link mutation propagation', async () => {
  const { FirestoreWriteError } = await import('./linksRoutes.ts');

  const routes = new Map<string, PublicRouteRecord>([
    [
      'upper-loop',
      {
        shortCode: 'upper-loop',
        shortCodeLower: 'upper-loop',
        originalUrl: 'https://tiny.example.com/R/other',
        linkId: 'lnk_u',
        ownerId: 'owner_1',
        isActive: true,
        totalClicks: 0,
      },
    ],
    [
      'slash-loop',
      {
        shortCode: 'slash-loop',
        shortCodeLower: 'slash-loop',
        originalUrl: 'https://tiny.example.com///r/other',
        linkId: 'lnk_s',
        ownerId: 'owner_1',
        isActive: true,
        totalClicks: 0,
      },
    ],
  ]);

  let simulateWrite401 = false;

  const app = createTinyRouteApp({
    trustProxyHops: 0,
    appUrl: 'https://tiny.example.com',
    fetchPublicRoute: async (codeLower) => routes.get(codeLower) ?? null,
    linksRouterOverrides: {
      verifyToken: async () => ({
        uid: 'owner_1',
        email: 'owner@example.com',
        emailVerified: true,
      }),
      checkAccountActive: async () => true,
      routeExists: async () => false,
      getOwnerLink: async () => {
        if (simulateWrite401) {
          throw new FirestoreWriteError(401, 'Invalid or expired authentication token.');
        }
        return null;
      },
      commitLink: async () => {
        if (simulateWrite401) {
          throw new FirestoreWriteError(401, 'Invalid or expired authentication token.');
        }
      },
    },
    adminRouterOverrides: {
      getAdminUidsRaw: () => 'admin_1',
      verifyToken: async (token) => {
        if (token === 'tok.admin.ok') {
          return {
            uid: 'admin_1',
            email: 'admin@example.com',
            emailVerified: true,
          };
        }
        throw new Error('bad token');
      },
      checkAdminRole: async () => true,
      checkAccountActive: async () => true,
      firestoreClient: {
        listUsers: async () => [
          {
            uid: 'u1',
            email: 'a@example.com',
            displayName: 'A',
            status: 'active',
            disabledAt: null,
            disabledBy: null,
            disabledReason: null,
            createdAt: '2026-12-01T00:00:00.000Z',
            updatedAt: '2026-12-01T00:00:00.000Z',
          },
          {
            uid: 'u2',
            email: 'b@example.com',
            displayName: 'B',
            status: 'active',
            disabledAt: null,
            disabledBy: null,
            disabledReason: null,
            createdAt: '2026-12-02T00:00:00.000Z',
            updatedAt: '2026-12-02T00:00:00.000Z',
          },
        ],
        getUser: async () => null,
        listPublicRoutes: async () => [],
        getPublicRoute: async () => null,
        listLinkVisitorRecords: async () => [],
        listPlatformClicksAnonymized: async () => [],
        setUserStatus: async () => {},
        setLinkModerationStatus: async () => {},
        deleteLinkAsAdmin: async () => 0,
        removeUserAccountData: async () => ({ deletedLinks: 0, deletedClicks: 0 }),
        writeAuditLog: async () => 'aud_1',
        listAuditLogs: async () => [],
      },
    },
  });

  const srv = await startTestServer(app);
  try {
    // 1. Extra security headers present on API responses
    const health = await fetch(`${srv.baseUrl}/api/health`);
    assert.equal(health.status, 200);
    assert.equal(health.headers.get('x-permitted-cross-domain-policies'), 'none');
    assert.equal(
      health.headers.get('cross-origin-opener-policy'),
      'same-origin-allow-popups',
    );

    // 2. Unknown /api/* routes return JSON 404 with no-store (never SPA HTML)
    const unknownGet = await fetch(`${srv.baseUrl}/api/does-not-exist`);
    assert.equal(unknownGet.status, 404);
    assert.match(unknownGet.headers.get('content-type') ?? '', /application\/json/);
    assert.equal(unknownGet.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await unknownGet.json(), { error: 'API endpoint not found.' });

    const unknownPost = await fetch(`${srv.baseUrl}/api/health`, { method: 'POST' });
    assert.equal(unknownPost.status, 404);
    assert.deepEqual(await unknownPost.json(), { error: 'API endpoint not found.' });

    // 3. Uppercase /R/ and multi-slash ///r/ self-redirect loops blocked on /r/:shortCode and POST /api/links
    const upperRes = await fetch(`${srv.baseUrl}/r/upper-loop`, { redirect: 'manual' });
    assert.equal(upperRes.status, 400);
    const slashRes = await fetch(`${srv.baseUrl}/r/slash-loop`, { redirect: 'manual' });
    assert.equal(slashRes.status, 400);

    const createUpperLoop = await fetch(`${srv.baseUrl}/api/links`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer tok.owner.ok',
      },
      body: JSON.stringify({ originalUrl: 'https://tiny.example.com/R/abc123' }),
    });
    assert.equal(createUpperLoop.status, 400);

    // 4. Firestore 401 on POST/PATCH /api/links returns HTTP 401 so client auto-refreshes token
    simulateWrite401 = true;
    const post401 = await fetch(`${srv.baseUrl}/api/links`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer tok.owner.ok',
      },
      body: JSON.stringify({ originalUrl: 'https://example.com/ok' }),
    });
    assert.equal(post401.status, 401);

    const patch401 = await fetch(`${srv.baseUrl}/api/links/lnk_1`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer tok.owner.ok',
      },
      body: JSON.stringify({
        originalUrl: 'https://example.com/ok',
        shortCode: 'valid-code',
        tags: [],
        isActive: true,
      }),
    });
    assert.equal(patch401.status, 401);

    // 5. Fractional pagination and analytics day params are safely floored to integers
    const fracUsers = await fetch(
      `${srv.baseUrl}/api/admin/users?page=1.9&pageSize=7.8`,
      { headers: { Authorization: 'Bearer tok.admin.ok' } },
    );
    assert.equal(fracUsers.status, 200);
    const fracUsersBody = (await fracUsers.json()) as {
      page: number;
      pageSize: number;
      items: unknown[];
    };
    assert.equal(fracUsersBody.page, 1);
    assert.equal(fracUsersBody.pageSize, 7);
    assert.equal(fracUsersBody.items.length, 2);

    const fracAnalytics = await fetch(
      `${srv.baseUrl}/api/admin/analytics?days=14.9`,
      { headers: { Authorization: 'Bearer tok.admin.ok' } },
    );
    assert.equal(fracAnalytics.status, 200);
    const fracAnalyticsBody = (await fracAnalytics.json()) as {
      clicksOverTime: unknown[];
      registrationsOverTime: unknown[];
    };
    assert.equal(fracAnalyticsBody.clicksOverTime.length, 14);
    assert.equal(fracAnalyticsBody.registrationsOverTime.length, 14);

    // 6. Admin settings accurately reports read-time IP redaction for both owners and admins
    const settingsRes = await fetch(`${srv.baseUrl}/api/admin/settings`, {
      headers: { Authorization: 'Bearer tok.admin.ok' },
    });
    assert.equal(settingsRes.status, 200);
    const settingsBody = (await settingsRes.json()) as {
      privacyPolicy: { ownerAccess: string };
    };
    assert.match(settingsBody.privacyPolicy.ownerAccess, /link-owner views and admin inspections/i);
  } finally {
    await srv.close();
  }
});

test('Cert-fetch timeouts return 503 (not 401), retention-policy enforces 429 rate limit, and CSP/HSTS/frame headers apply per route', async () => {
  const policyLimiter = new SlidingWindowRateLimiter({
    maxRequests: 2,
    windowMs: 60_000,
  });

  const app = createTinyRouteApp({
    isProduction: true,
    cspFrameAncestors: "'none'",
    trustProxyHops: 0,
    policyLimiter,
    visitorIpRetentionDays: 30,
    fetchPublicRoute: async () => null,
    linksRouterOverrides: {
      verifyToken: async (tok) => {
        if (tok === 'tok.cert.timeout') {
          throw new TokenVerificationServiceError('Signing key fetch timed out.');
        }
        throw new Error('Invalid token signature.');
      },
    },
    adminRouterOverrides: {
      verifyToken: async (tok) => {
        if (tok === 'tok.cert.timeout') {
          throw new TokenVerificationServiceError('Signing key fetch timed out.');
        }
        throw new Error('Invalid token signature.');
      },
      getAdminUidsRaw: () => 'admin_1',
    },
  });
  const srv = await startTestServer(app);

  try {
    // 1. Certificate timeout returns HTTP 503 (NOT 401) across /api/links, /api/admin/session, and /api/admin/overview
    const postLinkTimeout = await fetch(`${srv.baseUrl}/api/links`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer tok.cert.timeout',
      },
      body: JSON.stringify({ originalUrl: 'https://example.com/a' }),
    });
    assert.equal(postLinkTimeout.status, 503);

    const patchLinkTimeout = await fetch(`${srv.baseUrl}/api/links/lnk_1`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer tok.cert.timeout',
      },
      body: JSON.stringify({
        originalUrl: 'https://example.com/a',
        shortCode: 'alpha1',
        tags: [],
        isActive: true,
      }),
    });
    assert.equal(patchLinkTimeout.status, 503);

    const adminSessionTimeout = await fetch(`${srv.baseUrl}/api/admin/session`, {
      headers: { Authorization: 'Bearer tok.cert.timeout' },
    });
    assert.equal(adminSessionTimeout.status, 503);

    const adminTimeout = await fetch(`${srv.baseUrl}/api/admin/overview`, {
      headers: { Authorization: 'Bearer tok.cert.timeout' },
    });
    assert.equal(adminTimeout.status, 503);

    // Genuine invalid token still returns HTTP 401
    const invalidTokenRes = await fetch(`${srv.baseUrl}/api/links`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer tok.invalid.sig',
      },
      body: JSON.stringify({ originalUrl: 'https://example.com/a' }),
    });
    assert.equal(invalidTokenRes.status, 401);

    // 2. GET /api/retention-policy enforces rate limit (429 + Retry-After)
    const p1 = await fetch(`${srv.baseUrl}/api/retention-policy`);
    assert.equal(p1.status, 200);
    const p2 = await fetch(`${srv.baseUrl}/api/retention-policy`);
    assert.equal(p2.status, 200);
    const p3 = await fetch(`${srv.baseUrl}/api/retention-policy`);
    assert.equal(p3.status, 429);
    assert.ok(Number(p3.headers.get('retry-after')) >= 1);

    // 3. CSP, HSTS, and X-Frame-Options headers verified across API, redirect, and SPA routes
    assert.equal(
      p1.headers.get('content-security-policy'),
      "default-src 'none'; frame-ancestors 'none'",
    );
    assert.equal(p1.headers.get('x-frame-options'), 'DENY');
    assert.equal(
      p1.headers.get('strict-transport-security'),
      'max-age=31536000; includeSubDomains',
    );

    const redirect404 = await fetch(`${srv.baseUrl}/r/does-not-exist`);
    assert.equal(redirect404.status, 404);
    assert.equal(redirect404.headers.get('x-frame-options'), 'DENY');
    assert.match(
      redirect404.headers.get('content-security-policy') ?? '',
      /frame-ancestors 'none'/,
    );

    const prodCsp = buildAppCspHeader({
      isProduction: true,
      frameAncestors: resolveCspFrameAncestors(undefined),
    });
    assert.doesNotMatch(prodCsp, /script-src[^;]*'unsafe-inline'/);
    assert.match(prodCsp, /object-src 'none'/);
    assert.match(prodCsp, /frame-ancestors 'self' https:\/\/aistudio\.google\.com/);
    // Rejects header-injection attempts in CSP_FRAME_ANCESTORS
    assert.match(
      resolveCspFrameAncestors("'none'; script-src *"),
      /aistudio\.google\.com/,
    );
  } finally {
    await srv.close();
  }
});

test('Real linksRoutes Firestore HTTP fetch maps upstream 401 to 401 and AbortSignal timeout to 503', async () => {
  const originalFetch = globalThis.fetch;
  const app = createTinyRouteApp({
    trustProxyHops: 0,
    fetchPublicRoute: async () => null,
    linksRouterOverrides: {
      verifyToken: async () => ({
        uid: 'owner_fetch_1',
        email: 'owner@example.com',
        emailVerified: true,
      }),
      checkAccountActive: async () => true,
      routeExists: async () => false,
    },
  });
  const srv = await startTestServer(app);

  let mode: '401' | 'timeout' = '401';
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input.toString();
    if (url.startsWith(srv.baseUrl)) {
      return originalFetch(input, init);
    }
    if (mode === '401') {
      return new Response(JSON.stringify({ error: { status: 'UNAUTHENTICATED' } }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    const timeoutErr = new Error('The operation timed out');
    timeoutErr.name = 'TimeoutError';
    throw timeoutErr;
  }) as typeof globalThis.fetch;

  try {
    // Real commitLinkAtomically HTTP 401 -> 401
    mode = '401';
    const commit401 = await originalFetch(`${srv.baseUrl}/api/links`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer tok.real.fetch',
      },
      body: JSON.stringify({
        originalUrl: 'https://example.com/docs',
        customAlias: 'real-fetch-401',
      }),
    });
    assert.equal(commit401.status, 401);

    // Real fetchOwnerLink HTTP 401 -> 401
    const patch401 = await originalFetch(`${srv.baseUrl}/api/links/lnk_real_1`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer tok.real.fetch',
      },
      body: JSON.stringify({
        originalUrl: 'https://example.com/docs',
        shortCode: 'real-fetch-401',
        tags: [],
        isActive: true,
      }),
    });
    assert.equal(patch401.status, 401);

    // Real commitLinkAtomically TimeoutError -> 503
    mode = 'timeout';
    const commitTimeout = await originalFetch(`${srv.baseUrl}/api/links`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer tok.real.fetch',
      },
      body: JSON.stringify({
        originalUrl: 'https://example.com/docs',
        customAlias: 'real-fetch-timeout',
      }),
    });
    assert.equal(commitTimeout.status, 503);
  } finally {
    globalThis.fetch = originalFetch;
    await srv.close();
  }
});

test('Auth pre-flight rate limiting, admin session/mutation throttling, mandatory audit failure 500, and Admin Auth user deletion', async () => {
  let failAuditWrite = false;
  let failAuthDelete = false;
  const deletedAuthUids: string[] = [];
  const auditLogsWritten: Array<{ action: string; result: string; details?: string }> = [];

  const app = createTinyRouteApp({
    trustProxyHops: 0,
    authIpLimiter: new SlidingWindowRateLimiter({ maxRequests: 10, windowMs: 60_000 }),
    authLimiter: new SlidingWindowRateLimiter({ maxRequests: 2, windowMs: 60_000 }),
    adminSessionLimiter: new SlidingWindowRateLimiter({ maxRequests: 2, windowMs: 60_000 }),
    adminMutationLimiter: new SlidingWindowRateLimiter({ maxRequests: 5, windowMs: 60_000 }),
    fetchPublicRoute: async () => null,
    adminRouterOverrides: {
      getAdminUidsRaw: () => 'admin_1',
      firebaseAdminEnabled: true,
      verifyToken: async () => ({
        uid: 'admin_1',
        email: 'admin@example.com',
        emailVerified: true,
      }),
      checkAdminRole: async () => true,
      checkAccountActive: async () => true,
      deleteAuthUser: async (uid: string) => {
        if (failAuthDelete) {
          throw new Error('PERMISSION_DENIED: roles/firebaseauth.admin required');
        }
        deletedAuthUids.push(uid);
        return { deleted: true, alreadyDeleted: false };
      },
      firestoreClient: {
        listUsers: async () => [],
        getUser: async (_tok, uid) => ({
          uid,
          email: `${uid}@example.com`,
          displayName: 'Target User',
          status: 'active',
          disabledAt: null,
          disabledBy: null,
          disabledReason: null,
          createdAt: '2026-12-01T00:00:00.000Z',
          updatedAt: '2026-12-01T00:00:00.000Z',
        }),
        listPublicRoutes: async () => [],
        getPublicRoute: async () => null,
        listLinkVisitorRecords: async () => [],
        listPlatformClicksAnonymized: async () => [],
        setUserStatus: async () => undefined,
        setLinkModerationStatus: async () => undefined,
        deleteLinkAsAdmin: async () => 0,
        removeUserAccountData: async () => ({ deletedLinks: 2, deletedClicks: 4 }),
        writeAuditLog: async (_tok, entry) => {
          if (failAuditWrite) {
            throw new Error('Firestore audit write unavailable');
          }
          auditLogsWritten.push({
            action: entry.action,
            result: entry.result,
            details: entry.details,
          });
          return `aud_${auditLogsWritten.length}`;
        },
        listAuditLogs: async () => [],
      },
    },
  });

  const srv = await startTestServer(app);
  try {
    // 1. POST /api/auth/check-rate-limit enforces 429 + RateLimit headers
    const a1 = await fetch(`${srv.baseUrl}/api/auth/check-rate-limit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'login', email: 'alice@example.com' }),
    });
    assert.equal(a1.status, 200);
    assert.equal(a1.headers.get('ratelimit-limit'), '2');

    const a2 = await fetch(`${srv.baseUrl}/api/auth/check-rate-limit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'login', email: 'alice@example.com' }),
    });
    assert.equal(a2.status, 200);

    const a3 = await fetch(`${srv.baseUrl}/api/auth/check-rate-limit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'login', email: 'alice@example.com' }),
    });
    assert.equal(a3.status, 429);
    assert.ok(Number(a3.headers.get('retry-after')) >= 1);

    // 2. GET /api/admin/session enforces dedicated stricter session limiter
    const s1 = await fetch(`${srv.baseUrl}/api/admin/session`, {
      headers: { Authorization: 'Bearer tok.admin.ok' },
    });
    assert.equal(s1.status, 200);
    const s2 = await fetch(`${srv.baseUrl}/api/admin/session`, {
      headers: { Authorization: 'Bearer tok.admin.ok' },
    });
    assert.equal(s2.status, 200);
    const s3 = await fetch(`${srv.baseUrl}/api/admin/session`, {
      headers: { Authorization: 'Bearer tok.admin.ok' },
    });
    assert.equal(s3.status, 429);

    // 3. DELETE /api/admin/users/:uid aborts cleanly if Admin Auth deletion fails (logs failure audit)
    failAuthDelete = true;
    const delFail = await fetch(`${srv.baseUrl}/api/admin/users/user_target_1`, {
      method: 'DELETE',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer tok.admin.ok',
      },
      body: JSON.stringify({ confirmUid: 'user_target_1', reason: 'Abuse' }),
    });
    assert.equal(delFail.status, 503);
    assert.equal(deletedAuthUids.length, 0);
    assert.equal(auditLogsWritten.at(-1)?.result, 'failure');

    // 4. DELETE /api/admin/users/:uid deletes Firebase Auth account + Firestore data + writes audit log
    failAuthDelete = false;
    const delOk = await fetch(`${srv.baseUrl}/api/admin/users/user_target_1`, {
      method: 'DELETE',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer tok.admin.ok',
      },
      body: JSON.stringify({ confirmUid: 'user_target_1', reason: 'Abuse' }),
    });
    assert.equal(delOk.status, 200);
    const delBody = (await delOk.json()) as {
      ok: boolean;
      authAccountDeleted: boolean;
      auditLogId: string;
    };
    assert.equal(delBody.ok, true);
    assert.equal(delBody.authAccountDeleted, true);
    assert.ok(delBody.auditLogId);
    assert.deepEqual(deletedAuthUids, ['user_target_1']);
    assert.equal(auditLogsWritten.at(-1)?.result, 'success');

    // 5. Mandatory audit logging never silently returns 200 when audit persistence fails
    failAuditWrite = true;
    const unauditedRes = await fetch(
      `${srv.baseUrl}/api/admin/users/user_target_2/status`,
      {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer tok.admin.ok',
        },
        body: JSON.stringify({ status: 'disabled', reason: 'Spam' }),
      },
    );
    assert.equal(unauditedRes.status, 500);
    const unauditedBody = (await unauditedRes.json()) as { auditFailed?: boolean };
    assert.equal(unauditedBody.auditFailed, true);
  } finally {
    await srv.close();
  }
});






