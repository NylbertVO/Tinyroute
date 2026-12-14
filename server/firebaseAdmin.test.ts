import test from 'node:test';
import assert from 'node:assert/strict';
import type { Firestore } from 'firebase-admin/firestore';
import {
  createAdminAuthDeletionHandler,
  createAdminLinksOperations,
  createAdminRedirectBackendFromRuntime,
  isFirebaseAdminEnabled,
  isFirebaseAdminTtlEnabled,
} from './firebaseAdmin.ts';
import { FirestoreWriteError } from './linksRoutes.ts';

function createFakeAdminFirestore(initialDocs: Record<string, Record<string, unknown>> = {}) {
  const store = new Map<string, Record<string, unknown>>(Object.entries(initialDocs));

  const fakeDb = {
    doc(path: string) {
      return {
        path,
        async get() {
          const data = store.get(path);
          return {
            exists: data !== undefined,
            data: () => data,
          };
        },
      };
    },
    batch() {
      const ops: Array<() => void> = [];
      return {
        create(ref: { path: string }, data: Record<string, unknown>) {
          ops.push(() => {
            if (store.has(ref.path)) {
              const err = new Error('ALREADY_EXISTS');
              (err as Error & { code?: number }).code = 6;
              throw err;
            }
            store.set(ref.path, { ...data });
          });
        },
        update(ref: { path: string }, data: Record<string, unknown>) {
          ops.push(() => {
            const existing = store.get(ref.path);
            if (!existing) {
              const err = new Error('NOT_FOUND');
              (err as Error & { code?: number }).code = 5;
              throw err;
            }
            store.set(ref.path, { ...existing, ...data });
          });
        },
        delete(ref: { path: string }) {
          ops.push(() => {
            store.delete(ref.path);
          });
        },
        async commit() {
          for (const op of ops) {
            op();
          }
        },
      };
    },
  };

  return { db: fakeDb as unknown as Firestore, store };
}

test('isFirebaseAdminEnabled and isFirebaseAdminTtlEnabled parse env flags strictly', () => {
  assert.equal(isFirebaseAdminEnabled({}), false);
  assert.equal(isFirebaseAdminEnabled({ FIREBASE_ADMIN_ENABLED: 'false' }), false);
  assert.equal(isFirebaseAdminEnabled({ FIREBASE_ADMIN_ENABLED: 'true' }), true);
  assert.equal(isFirebaseAdminEnabled({ FIREBASE_ADMIN_ENABLED: ' TRUE ' }), true);

  assert.equal(isFirebaseAdminTtlEnabled({}), false);
  assert.equal(isFirebaseAdminTtlEnabled({ ENABLE_FIRESTORE_TTL: 'true' }), true);
});

test('createAdminRedirectBackendFromRuntime resolves routes and commits clicks with optional TTL expiresAt', async () => {
  const { db, store } = createFakeAdminFirestore({
    'publicRoutes/launch': {
      shortCode: 'Launch',
      shortCodeLower: 'launch',
      originalUrl: 'https://example.com/launch',
      linkId: 'lnk_1',
      ownerId: 'uid_1',
      isActive: true,
      totalClicks: 2,
    },
    'users/uid_1/links/lnk_1': {
      id: 'lnk_1',
      ownerId: 'uid_1',
      totalClicks: 2,
    },
  });

  const backend = createAdminRedirectBackendFromRuntime(db, {
    enableTtl: true,
    retentionDays: 30,
  });
  assert.equal(backend.mode, 'firebase-admin-sdk');

  const route = await backend.fetchPublicRoute('launch');
  assert.ok(route);
  assert.equal(route.originalUrl, 'https://example.com/launch');

  await backend.commitClickOnce(route, {
    ua: { device: 'Desktop', browser: 'Chrome', os: 'macOS' },
    referrer: 'Direct',
    country: 'US',
    visitorIp: '203.0.113.0/24',
  });

  const clickEntries = Array.from(store.entries()).filter(([k]) =>
    k.startsWith('users/uid_1/clicks/'),
  );
  assert.equal(clickEntries.length, 1);
  assert.ok(clickEntries[0][1].expiresAt, 'expected expiresAt TTL timestamp on click');
  assert.equal(clickEntries[0][1].visitorIp, '203.0.113.0/24');
});

test('createAdminLinksOperations handles create, conflict 409, alias rename, and account status check', async () => {
  const { db, store } = createFakeAdminFirestore({
    'users/uid_active': { status: 'active' },
    'users/uid_disabled': { status: 'disabled' },
  });
  const ops = createAdminLinksOperations(db);

  assert.equal(await ops.checkAccountActive!('', 'uid_active', ''), true);
  assert.equal(await ops.checkAccountActive!('', 'uid_disabled', ''), false);
  assert.equal(await ops.routeExists!('mycode'), false);

  await ops.commitLink!({
    idToken: 'unused-in-admin-sdk',
    linkId: 'lnk_100',
    ownerId: 'uid_active',
    originalUrl: 'https://example.com/one',
    shortCode: 'MyCode',
    shortCodeLower: 'mycode',
    isCustomAlias: true,
    tags: ['docs'],
  });

  assert.equal(await ops.routeExists!('mycode'), true);
  const saved = await ops.getOwnerLink!('', 'uid_active', 'lnk_100');
  assert.ok(saved);
  assert.equal(saved.shortCode, 'MyCode');

  // Duplicate alias creation throws HTTP 409 FirestoreWriteError
  await assert.rejects(
    () =>
      ops.commitLink!({
        idToken: '',
        linkId: 'lnk_101',
        ownerId: 'uid_active',
        originalUrl: 'https://example.com/two',
        shortCode: 'MyCode',
        shortCodeLower: 'mycode',
        isCustomAlias: true,
        tags: [],
      }),
    (err: unknown) => err instanceof FirestoreWriteError && err.status === 409,
  );

  // Alias rename deletes old publicRoute and creates new one
  await ops.commitLinkUpdate!({
    idToken: '',
    existing: saved,
    originalUrl: 'https://example.com/updated',
    shortCode: 'NewCode',
    shortCodeLower: 'newcode',
    isCustomAlias: true,
    isActive: true,
    tags: ['docs', 'v2'],
  });
  assert.equal(store.has('publicRoutes/mycode'), false);
  assert.equal(store.has('publicRoutes/newcode'), true);
});

test('createAdminAuthDeletionHandler deletes users and handles auth/user-not-found idempotently', async () => {
  const deletedUids: string[] = [];
  const handler = createAdminAuthDeletionHandler({
    async deleteUser(uid: string) {
      if (uid === 'missing_uid') {
        const err = new Error('User not found');
        (err as Error & { code?: string }).code = 'auth/user-not-found';
        throw err;
      }
      if (uid === 'iam_denied') {
        const err = new Error('PERMISSION_DENIED');
        (err as Error & { code?: string }).code = 'auth/insufficient-permission';
        throw err;
      }
      deletedUids.push(uid);
    },
  });

  const okRes = await handler('uid_123');
  assert.deepEqual(okRes, { deleted: true, alreadyDeleted: false });
  assert.deepEqual(deletedUids, ['uid_123']);

  const idempotentRes = await handler('missing_uid');
  assert.deepEqual(idempotentRes, { deleted: true, alreadyDeleted: true });

  await assert.rejects(() => handler('iam_denied'), /PERMISSION_DENIED/);
});
