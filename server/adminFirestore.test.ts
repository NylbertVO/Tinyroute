import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AdminFirestoreClient,
  AdminFirestoreError,
} from './adminFirestore.ts';

const DOC_ROOT = 'projects/demo-proj/databases/demo-db/documents';
const API_BASE = `https://firestore.googleapis.com/v1/${DOC_ROOT}`;

test('AdminFirestoreClient queries root collections via POST :runQuery with __name__ ordering, API key, and handles empty collections', async () => {
  const calls: Array<{ url: string; method: string; body: unknown }> = [];

  const mockFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ url, method, body });

    const collectionId = (
      body as { structuredQuery?: { from?: Array<{ collectionId: string }> } }
    )?.structuredQuery?.from?.[0]?.collectionId;

    if (collectionId === 'users') {
      return new Response(
        JSON.stringify([
          {
            document: {
              name: `${DOC_ROOT}/users/uid_1`,
              fields: {
                uid: { stringValue: 'uid_1' },
                email: { stringValue: 'alice@example.com' },
                displayName: { stringValue: 'Alice' },
                status: { stringValue: 'active' },
                createdAt: { timestampValue: '2026-12-01T10:00:00.000Z' },
                updatedAt: { timestampValue: '2026-12-01T10:00:00.000Z' },
              },
            },
          },
        ]),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }

    // Empty collection response shape from Firestore :runQuery
    return new Response(
      JSON.stringify([{ readTime: '2026-12-13T00:00:00.000Z' }]),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  };

  const client = new AdminFirestoreClient({
    docRoot: DOC_ROOT,
    apiBase: API_BASE,
    apiKey: 'AIzaTestKey123',
    fetchImpl: mockFetch,
  });

  const users = await client.listUsers('tok.1.2');
  const logs = await client.listAuditLogs('tok.1.2');

  assert.equal(users.length, 1);
  assert.equal(users[0].uid, 'uid_1');
  assert.equal(users[0].email, 'alice@example.com');
  assert.deepEqual(logs, []);

  assert.equal(calls.length, 2);
  assert.equal(calls[0].method, 'POST');
  assert.equal(calls[0].url, `${API_BASE}:runQuery?key=AIzaTestKey123`);
  assert.deepEqual(calls[0].body, {
    structuredQuery: {
      from: [{ collectionId: 'users' }],
      orderBy: [{ field: { fieldPath: '__name__' }, direction: 'ASCENDING' }],
      limit: 200,
    },
  });
});

test('AdminFirestoreClient paginates :runQuery with __name__ referenceValue cursor and supports subcollection parent paths', async () => {
  const calls: Array<{ url: string; body: Record<string, unknown> }> = [];

  const mockFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<
      string,
      unknown
    >;
    calls.push({ url, body });

    const sq = body.structuredQuery as {
      from?: Array<{ collectionId: string }>;
      startAt?: { values: Array<{ referenceValue: string }>; before: boolean };
    };

    if (sq.from?.[0]?.collectionId === 'publicRoutes') {
      if (!sq.startAt) {
        // Return full page of 200 routes to trigger cursor pagination
        const page1 = Array.from({ length: 200 }, (_, i) => {
          const code = `code${String(i).padStart(3, '0')}`;
          return {
            document: {
              name: `${DOC_ROOT}/publicRoutes/${code}`,
              fields: {
                shortCode: { stringValue: code },
                shortCodeLower: { stringValue: code },
                originalUrl: { stringValue: `https://example.com/${code}` },
                linkId: { stringValue: `lnk_${i}` },
                ownerId: { stringValue: 'owner_1' },
                isActive: { booleanValue: true },
                totalClicks: { integerValue: '1' },
              },
            },
          };
        });
        return new Response(JSON.stringify(page1), { status: 200 });
      }
      // Second page returns 1 route -> terminates pagination
      return new Response(
        JSON.stringify([
          {
            document: {
              name: `${DOC_ROOT}/publicRoutes/code200`,
              fields: {
                shortCode: { stringValue: 'code200' },
                shortCodeLower: { stringValue: 'code200' },
                originalUrl: { stringValue: 'https://example.com/code200' },
                linkId: { stringValue: 'lnk_200' },
                ownerId: { stringValue: 'owner_1' },
                isActive: { booleanValue: false },
                totalClicks: { integerValue: '3' },
              },
            },
          },
        ]),
        { status: 200 },
      );
    }

    // Subcollection clicks query
    return new Response(
      JSON.stringify([
        {
          document: {
            name: `${DOC_ROOT}/users/owner_1/clicks/clk_9`,
            fields: {
              id: { stringValue: 'clk_9' },
              linkId: { stringValue: 'lnk_1' },
              ownerId: { stringValue: 'owner_1' },
              shortCode: { stringValue: 'demo' },
              shortCodeLower: { stringValue: 'demo' },
              clickedAt: { timestampValue: '2026-12-10T00:00:00.000Z' },
              visitorIp: { stringValue: '203.0.113.0/24' },
            },
          },
        },
      ]),
      { status: 200 },
    );
  };

  const client = new AdminFirestoreClient({
    docRoot: DOC_ROOT,
    apiBase: API_BASE,
    fetchImpl: mockFetch,
  });

  const routes = await client.listPublicRoutes('tok.1.2');
  assert.equal(routes.length, 201);
  assert.equal(routes[200].shortCodeLower, 'code200');
  assert.deepEqual(
    (calls[1].body.structuredQuery as { startAt?: unknown }).startAt,
    {
      values: [{ referenceValue: `${DOC_ROOT}/publicRoutes/code199` }],
      before: false,
    },
  );

  const clicks = await client.listLinkVisitorRecords(
    'tok.1.2',
    'owner_1',
    'lnk_1',
    true,
  );
  assert.equal(clicks.length, 1);
  assert.equal(clicks[0].visitorIp, '203.0.113.0/24');
  assert.equal(calls[2].url, `${API_BASE}/users/owner_1:runQuery`);
});

test('AdminFirestoreClient parses array and object Firestore errors into typed AdminFirestoreError', async () => {
  const errorResponses: Array<() => Promise<Response>> = [
    async () =>
      new Response(
        JSON.stringify([
          {
            error: {
              code: 403,
              status: 'PERMISSION_DENIED',
              message: 'Missing or insufficient permissions.',
            },
          },
        ]),
        { status: 403 },
      ),
    async () =>
      new Response(
        JSON.stringify({
          error: {
            code: 401,
            status: 'UNAUTHENTICATED',
            message: 'Invalid authentication credentials.',
          },
        }),
        { status: 401 },
      ),
    async () => {
      throw new TypeError('fetch failed');
    },
  ];

  let idx = 0;
  const client = new AdminFirestoreClient({
    docRoot: DOC_ROOT,
    apiBase: API_BASE,
    fetchImpl: async () => errorResponses[idx++](),
  });

  await assert.rejects(
    () => client.listAuditLogs('tok.1.2'),
    (err: unknown) => {
      assert.ok(err instanceof AdminFirestoreError);
      assert.equal(err.status, 403);
      assert.equal(err.firestoreStatus, 'PERMISSION_DENIED');
      assert.equal(err.collectionPath, 'adminAuditLogs');
      assert.equal(err.retryable, false);
      return true;
    },
  );

  await assert.rejects(
    () => client.listUsers('tok.1.2'),
    (err: unknown) => {
      assert.ok(err instanceof AdminFirestoreError);
      assert.equal(err.status, 401);
      assert.equal(err.firestoreStatus, 'UNAUTHENTICATED');
      assert.equal(err.collectionPath, 'users');
      return true;
    },
  );

  await assert.rejects(
    () => client.listPublicRoutes('tok.1.2'),
    (err: unknown) => {
      assert.ok(err instanceof AdminFirestoreError);
      assert.equal(err.status, 503);
      assert.equal(err.firestoreStatus, 'UNAVAILABLE');
      assert.equal(err.retryable, true);
      return true;
    },
  );
});

test('AdminFirestoreClient.deleteLinkAsAdmin chunks >400 click deletes into bounded Firestore commits', async () => {
  const commitBatches: Array<Array<{ delete?: string }>> = [];
  let queryPage = 0;

  const mockFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    const body = init?.body ? JSON.parse(String(init.body)) : {};

    if (url.includes(':runQuery')) {
      queryPage += 1;
      const start = (queryPage - 1) * 200;
      const count = queryPage <= 2 ? 200 : 50; // Total 450 matching clicks across 3 pages
      const rows = Array.from({ length: count }, (_, idx) => {
        const n = start + idx;
        return {
          document: {
            name: `${DOC_ROOT}/users/owner_1/clicks/clk_${String(n).padStart(4, '0')}`,
            fields: {
              linkId: { stringValue: 'lnk_big' },
            },
          },
        };
      });
      return new Response(JSON.stringify(rows), { status: 200 });
    }

    if (url.includes(':commit')) {
      commitBatches.push((body as { writes: Array<{ delete?: string }> }).writes);
      return new Response(JSON.stringify({ writeResults: [] }), { status: 200 });
    }

    return new Response('unexpected', { status: 500 });
  };

  const client = new AdminFirestoreClient({
    docRoot: DOC_ROOT,
    apiBase: API_BASE,
    fetchImpl: mockFetch,
  });

  const deletedClicks = await client.deleteLinkAsAdmin(
    'tok.admin',
    'owner_1',
    'lnk_big',
    'big-link',
  );

  assert.equal(deletedClicks, 450);
  assert.equal(commitBatches.length, 2);
  // First batch: link doc + publicRoute doc + 398 clicks = 400 writes
  assert.equal(commitBatches[0].length, 400);
  assert.equal(commitBatches[0][0].delete, `${DOC_ROOT}/users/owner_1/links/lnk_big`);
  assert.equal(commitBatches[0][1].delete, `${DOC_ROOT}/publicRoutes/big-link`);
  // Second batch: remaining 52 clicks
  assert.equal(commitBatches[1].length, 52);
});

