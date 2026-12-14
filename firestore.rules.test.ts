import test, { after, before, beforeEach } from 'node:test';
import fs from 'node:fs';
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  increment,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';

const PROJECT_ID = 'tinyroute-rules-test';
const RULES_SOURCE = fs.readFileSync(
  new URL('./firestore.rules', import.meta.url),
  'utf8',
);

function parseEmulatorHost(): { host: string; port: number } {
  const raw = process.env.FIRESTORE_EMULATOR_HOST?.trim();
  if (!raw) {
    throw new Error(
      'FIRESTORE_EMULATOR_HOST is not set. Run Firestore rules tests inside the Firebase Emulator Suite using: npm run test:rules',
    );
  }
  const [host, portStr] = raw.split(':');
  const port = Number.parseInt(portStr ?? '8080', 10);
  return { host: host || '127.0.0.1', port: Number.isFinite(port) ? port : 8080 };
}

let testEnv: RulesTestEnvironment;

before(async () => {
  const { host, port } = parseEmulatorHost();
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: {
      host,
      port,
      rules: RULES_SOURCE,
    },
  });
});

beforeEach(async () => {
  await testEnv.clearFirestore();
});

after(async () => {
  if (testEnv) {
    await testEnv.cleanup();
  }
});

async function seedFixtureData() {
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    const now = Timestamp.now();

    await setDoc(doc(db, 'users', 'alice'), {
      uid: 'alice',
      email: 'alice@example.com',
      displayName: 'Alice',
      status: 'active',
      createdAt: now,
      updatedAt: now,
    });

    await setDoc(doc(db, 'users', 'bob'), {
      uid: 'bob',
      email: 'bob@example.com',
      displayName: 'Bob',
      status: 'active',
      createdAt: now,
      updatedAt: now,
    });

    await setDoc(doc(db, 'users', 'disabledUser'), {
      uid: 'disabledUser',
      email: 'disabled@example.com',
      displayName: 'Disabled User',
      status: 'disabled',
      disabledBy: 'admin1',
      disabledReason: 'Policy violation',
      disabledAt: now,
      createdAt: now,
      updatedAt: now,
    });

    await setDoc(doc(db, 'users', 'admin1'), {
      uid: 'admin1',
      email: 'admin@example.com',
      displayName: 'Platform Admin',
      status: 'active',
      createdAt: now,
      updatedAt: now,
    });

    await setDoc(doc(db, 'adminRoles', 'admin1'), {
      uid: 'admin1',
      role: 'admin',
      active: true,
    });

    await setDoc(doc(db, 'adminRoles', 'inactiveAdmin'), {
      uid: 'inactiveAdmin',
      role: 'admin',
      active: false,
    });

    await setDoc(doc(db, 'users', 'alice', 'links', 'lnk_active'), {
      id: 'lnk_active',
      ownerId: 'alice',
      originalUrl: 'https://example.com/docs',
      shortCode: 'Docs01',
      shortCodeLower: 'docs01',
      isCustomAlias: true,
      isActive: true,
      tags: ['docs', 'launch'],
      totalClicks: 5,
      createdAt: now,
      updatedAt: now,
    });

    await setDoc(doc(db, 'publicRoutes', 'docs01'), {
      shortCode: 'Docs01',
      shortCodeLower: 'docs01',
      originalUrl: 'https://example.com/docs',
      linkId: 'lnk_active',
      ownerId: 'alice',
      isActive: true,
      totalClicks: 5,
      createdAt: now,
      updatedAt: now,
    });

    await setDoc(doc(db, 'users', 'alice', 'links', 'lnk_mod'), {
      id: 'lnk_mod',
      ownerId: 'alice',
      originalUrl: 'https://example.com/paused',
      shortCode: 'Paused1',
      shortCodeLower: 'paused1',
      isCustomAlias: true,
      isActive: false,
      disabledByAdmin: true,
      tags: ['review'],
      totalClicks: 1,
      createdAt: now,
      updatedAt: now,
    });

    await setDoc(doc(db, 'publicRoutes', 'paused1'), {
      shortCode: 'Paused1',
      shortCodeLower: 'paused1',
      originalUrl: 'https://example.com/paused',
      linkId: 'lnk_mod',
      ownerId: 'alice',
      isActive: false,
      disabledByAdmin: true,
      totalClicks: 1,
      createdAt: now,
      updatedAt: now,
    });

    await setDoc(doc(db, 'users', 'alice', 'clicks', 'clk_001'), {
      id: 'clk_001',
      linkId: 'lnk_active',
      ownerId: 'alice',
      shortCode: 'Docs01',
      shortCodeLower: 'docs01',
      clickedAt: now,
      referrer: 'github.com',
      device: 'Desktop',
      browser: 'Chrome',
      os: 'macOS',
      country: 'US',
      visitorIp: '203.0.113.0/24',
    });

    await setDoc(doc(db, 'adminAuditLogs', 'aud_001'), {
      id: 'aud_001',
      adminUid: 'admin1',
      adminEmail: 'admin@example.com',
      action: 'LINK_DISABLED',
      targetType: 'link',
      targetId: 'lnk_mod',
      targetLabel: '/r/paused1',
      result: 'success',
      timestamp: now,
    });
  });
}

function verifiedContext(uid: string) {
  return testEnv.authenticatedContext(uid, {
    email: `${uid}@example.com`,
    email_verified: true,
  });
}

function unverifiedContext(uid: string) {
  return testEnv.authenticatedContext(uid, {
    email: `${uid}@example.com`,
    email_verified: false,
  });
}

// -----------------------------------------------------------------------------
// 1. Anonymous user restrictions, fake click prevention, & public data closure
// -----------------------------------------------------------------------------

test('anonymous user is denied reading profiles, links, clicks, publicRoutes, adminRoles, and auditLogs', async () => {
  await seedFixtureData();
  const anonDb = testEnv.unauthenticatedContext().firestore();

  await assertFails(getDoc(doc(anonDb, 'users', 'alice')));
  await assertFails(getDocs(collection(anonDb, 'users')));
  await assertFails(getDoc(doc(anonDb, 'users', 'alice', 'links', 'lnk_active')));
  await assertFails(getDoc(doc(anonDb, 'users', 'alice', 'clicks', 'clk_001')));
  await assertFails(getDoc(doc(anonDb, 'publicRoutes', 'docs01')));
  await assertFails(getDoc(doc(anonDb, 'publicRoutes', 'paused1')));
  await assertFails(getDocs(collection(anonDb, 'publicRoutes')));
  await assertFails(getDoc(doc(anonDb, 'adminRoles', 'admin1')));
  await assertFails(getDoc(doc(anonDb, 'adminAuditLogs', 'aud_001')));
});

test('anonymous user cannot forge click events or increment totalClicks counters', async () => {
  await seedFixtureData();
  const anonDb = testEnv.unauthenticatedContext().firestore();

  // Direct fake click creation must be denied
  await assertFails(
    setDoc(doc(anonDb, 'users', 'alice', 'clicks', 'clk_forged'), {
      id: 'clk_forged',
      linkId: 'lnk_active',
      ownerId: 'alice',
      shortCode: 'Docs01',
      shortCodeLower: 'docs01',
      clickedAt: serverTimestamp(),
      referrer: 'evil.example',
      device: 'Desktop',
      browser: 'Chrome',
      os: 'Linux',
      country: 'US',
      visitorIp: '198.51.100.0/24',
    }),
  );

  // Direct counter increment on link must be denied
  await assertFails(
    updateDoc(doc(anonDb, 'users', 'alice', 'links', 'lnk_active'), {
      totalClicks: increment(1),
      lastClickId: 'clk_forged',
      updatedAt: serverTimestamp(),
    }),
  );

  // Direct counter increment on publicRoute must be denied
  await assertFails(
    updateDoc(doc(anonDb, 'publicRoutes', 'docs01'), {
      totalClicks: increment(1),
      lastClickId: 'clk_forged',
      updatedAt: serverTimestamp(),
    }),
  );

  // Even a paired batch of fake click + link increment + route increment must fail
  const forgedBatch = writeBatch(anonDb);
  forgedBatch.set(doc(anonDb, 'users', 'alice', 'clicks', 'clk_batch_forged'), {
    id: 'clk_batch_forged',
    linkId: 'lnk_active',
    ownerId: 'alice',
    shortCode: 'Docs01',
    shortCodeLower: 'docs01',
    clickedAt: serverTimestamp(),
    referrer: 'Direct',
    device: 'Desktop',
    browser: 'Chrome',
    os: 'Linux',
    country: 'US',
    visitorIp: '198.51.100.0/24',
  });
  forgedBatch.update(doc(anonDb, 'users', 'alice', 'links', 'lnk_active'), {
    totalClicks: increment(1),
    lastClickId: 'clk_batch_forged',
    updatedAt: serverTimestamp(),
  });
  forgedBatch.update(doc(anonDb, 'publicRoutes', 'docs01'), {
    totalClicks: increment(1),
    lastClickId: 'clk_batch_forged',
    updatedAt: serverTimestamp(),
  });
  await assertFails(forgedBatch.commit());
});

// -----------------------------------------------------------------------------
// 2. Unverified users & disabled accounts
// -----------------------------------------------------------------------------

test('unverified user can create own active profile but cannot create links or set disabled status', async () => {
  await seedFixtureData();
  const newUserDb = unverifiedContext('charlie').firestore();

  // Can create own profile
  await assertSucceeds(
    setDoc(doc(newUserDb, 'users', 'charlie'), {
      uid: 'charlie',
      email: 'charlie@example.com',
      displayName: 'Charlie',
      status: 'active',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    }),
  );

  // Cannot create a link before email verification
  const batch = writeBatch(newUserDb);
  batch.set(doc(newUserDb, 'users', 'charlie', 'links', 'lnk_new'), {
    id: 'lnk_new',
    ownerId: 'charlie',
    originalUrl: 'https://example.com/start',
    shortCode: 'Start1',
    shortCodeLower: 'start1',
    isCustomAlias: true,
    isActive: true,
    tags: ['test'],
    totalClicks: 0,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
  batch.set(doc(newUserDb, 'publicRoutes', 'start1'), {
    shortCode: 'Start1',
    shortCodeLower: 'start1',
    originalUrl: 'https://example.com/start',
    linkId: 'lnk_new',
    ownerId: 'charlie',
    isActive: true,
    totalClicks: 0,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
  await assertFails(batch.commit());
});

test('disabled account cannot create links even with verified email', async () => {
  await seedFixtureData();
  const disabledDb = verifiedContext('disabledUser').firestore();

  const batch = writeBatch(disabledDb);
  batch.set(doc(disabledDb, 'users', 'disabledUser', 'links', 'lnk_dis'), {
    id: 'lnk_dis',
    ownerId: 'disabledUser',
    originalUrl: 'https://example.com/blocked',
    shortCode: 'Blk123',
    shortCodeLower: 'blk123',
    isCustomAlias: true,
    isActive: true,
    tags: [],
    totalClicks: 0,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
  batch.set(doc(disabledDb, 'publicRoutes', 'blk123'), {
    shortCode: 'Blk123',
    shortCodeLower: 'blk123',
    originalUrl: 'https://example.com/blocked',
    linkId: 'lnk_dis',
    ownerId: 'disabledUser',
    isActive: true,
    totalClicks: 0,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
  await assertFails(batch.commit());
});

// -----------------------------------------------------------------------------
// 3. Verified owner permissions, counter lock, click forgery denial, & ALL-tag validation
// -----------------------------------------------------------------------------

test('verified owner can atomically create/read/list/update own links but cannot manipulate totalClicks or forge clicks', async () => {
  await seedFixtureData();
  const aliceDb = verifiedContext('alice').firestore();

  // Owner can read own profile, link, publicRoute, and clicks
  await assertSucceeds(getDoc(doc(aliceDb, 'users', 'alice')));
  await assertSucceeds(getDoc(doc(aliceDb, 'users', 'alice', 'links', 'lnk_active')));
  await assertSucceeds(getDoc(doc(aliceDb, 'publicRoutes', 'docs01')));
  await assertSucceeds(
    getDocs(
      query(
        collection(aliceDb, 'users', 'alice', 'links'),
        where('ownerId', '==', 'alice'),
      ),
    ),
  );
  await assertSucceeds(
    getDocs(
      query(
        collection(aliceDb, 'users', 'alice', 'clicks'),
        where('ownerId', '==', 'alice'),
      ),
    ),
  );

  // Owner can atomically create link + publicRoute with up to 10 valid tags
  const tenValidTags = [
    'tag0',
    'tag1',
    'tag2',
    'tag3',
    'tag4',
    'tag5',
    'tag6',
    'tag7',
    'tag8',
    'tag9',
  ];
  const createBatch = writeBatch(aliceDb);
  createBatch.set(doc(aliceDb, 'users', 'alice', 'links', 'lnk_ten'), {
    id: 'lnk_ten',
    ownerId: 'alice',
    originalUrl: 'https://example.com/ten-tags',
    shortCode: 'TenTag1',
    shortCodeLower: 'tentag1',
    isCustomAlias: true,
    isActive: true,
    tags: tenValidTags,
    totalClicks: 0,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
  createBatch.set(doc(aliceDb, 'publicRoutes', 'tentag1'), {
    shortCode: 'TenTag1',
    shortCodeLower: 'tentag1',
    originalUrl: 'https://example.com/ten-tags',
    linkId: 'lnk_ten',
    ownerId: 'alice',
    isActive: true,
    totalClicks: 0,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
  await assertSucceeds(createBatch.commit());

  // Owner CANNOT inflate totalClicks on own link or publicRoute
  await assertFails(
    updateDoc(doc(aliceDb, 'users', 'alice', 'links', 'lnk_active'), {
      totalClicks: 99999,
      updatedAt: serverTimestamp(),
    }),
  );
  await assertFails(
    updateDoc(doc(aliceDb, 'users', 'alice', 'links', 'lnk_active'), {
      totalClicks: increment(1),
      updatedAt: serverTimestamp(),
    }),
  );
  await assertFails(
    updateDoc(doc(aliceDb, 'publicRoutes', 'docs01'), {
      totalClicks: 99999,
      updatedAt: serverTimestamp(),
    }),
  );

  // Owner CANNOT forge click records even in their own clicks subcollection
  await assertFails(
    setDoc(doc(aliceDb, 'users', 'alice', 'clicks', 'clk_owner_fake'), {
      id: 'clk_owner_fake',
      linkId: 'lnk_active',
      ownerId: 'alice',
      shortCode: 'Docs01',
      shortCodeLower: 'docs01',
      clickedAt: serverTimestamp(),
      referrer: 'Direct',
      device: 'Desktop',
      browser: 'Chrome',
      os: 'macOS',
      country: 'US',
      visitorIp: '203.0.113.0/24',
    }),
  );

  // Owner CANNOT re-enable a link disabled by an administrator
  await assertFails(
    updateDoc(doc(aliceDb, 'users', 'alice', 'links', 'lnk_mod'), {
      isActive: true,
      updatedAt: serverTimestamp(),
    }),
  );

  // Owner CANNOT self-promote to admin
  await assertFails(
    setDoc(doc(aliceDb, 'adminRoles', 'alice'), {
      uid: 'alice',
      role: 'admin',
      active: true,
    }),
  );
});

test('rules validate EVERY tag element (indices 0..9), not just the first tag', async () => {
  await seedFixtureData();
  const aliceDb = verifiedContext('alice').firestore();

  const badTagPayloads: Array<{ label: string; tags: unknown[] }> = [
    { label: 'empty string at index 0', tags: [''] },
    { label: 'empty string at index 1', tags: ['valid', ''] },
    { label: 'overlong string at index 5', tags: ['a', 'b', 'c', 'd', 'e', 'x'.repeat(33)] },
    { label: 'non-string integer at index 9', tags: ['t0', 't1', 't2', 't3', 't4', 't5', 't6', 't7', 't8', 12345] },
    { label: '11 tags exceeds cap of 10', tags: ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9', '10'] },
  ];

  for (let i = 0; i < badTagPayloads.length; i++) {
    const code = `badtag${i}`;
    const linkId = `lnk_badtag_${i}`;
    const batch = writeBatch(aliceDb);
    batch.set(doc(aliceDb, 'users', 'alice', 'links', linkId), {
      id: linkId,
      ownerId: 'alice',
      originalUrl: 'https://example.com/tags',
      shortCode: code,
      shortCodeLower: code,
      isCustomAlias: true,
      isActive: true,
      tags: badTagPayloads[i].tags,
      totalClicks: 0,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    batch.set(doc(aliceDb, 'publicRoutes', code), {
      shortCode: code,
      shortCodeLower: code,
      originalUrl: 'https://example.com/tags',
      linkId,
      ownerId: 'alice',
      isActive: true,
      totalClicks: 0,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    await assertFails(batch.commit());
  }
});

test('rules reject dangerous URL schemes, credentials in authority, shadow fields, and orphaned publicRoutes', async () => {
  await seedFixtureData();
  const aliceDb = verifiedContext('alice').firestore();

  const badUrls = [
    'javascript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'https://trusted.com@evil.com/phish',
    'https://evil.com\\@trusted.com/',
  ];

  for (let i = 0; i < badUrls.length; i++) {
    const code = `badurl${i}`;
    const linkId = `lnk_badurl_${i}`;
    const batch = writeBatch(aliceDb);
    batch.set(doc(aliceDb, 'users', 'alice', 'links', linkId), {
      id: linkId,
      ownerId: 'alice',
      originalUrl: badUrls[i],
      shortCode: code,
      shortCodeLower: code,
      isCustomAlias: true,
      isActive: true,
      tags: [],
      totalClicks: 0,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    batch.set(doc(aliceDb, 'publicRoutes', code), {
      shortCode: code,
      shortCodeLower: code,
      originalUrl: badUrls[i],
      linkId,
      ownerId: 'alice',
      isActive: true,
      totalClicks: 0,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    await assertFails(batch.commit());
  }

  // Shadow field injection
  const shadowBatch = writeBatch(aliceDb);
  shadowBatch.set(doc(aliceDb, 'users', 'alice', 'links', 'lnk_shadow'), {
    id: 'lnk_shadow',
    ownerId: 'alice',
    originalUrl: 'https://example.com/ok',
    shortCode: 'Shad0w',
    shortCodeLower: 'shad0w',
    isCustomAlias: true,
    isActive: true,
    tags: [],
    totalClicks: 0,
    isAdmin: true,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
  shadowBatch.set(doc(aliceDb, 'publicRoutes', 'shad0w'), {
    shortCode: 'Shad0w',
    shortCodeLower: 'shad0w',
    originalUrl: 'https://example.com/ok',
    linkId: 'lnk_shadow',
    ownerId: 'alice',
    isActive: true,
    totalClicks: 0,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
  await assertFails(shadowBatch.commit());

  // Orphaned publicRoute without link document
  await assertFails(
    setDoc(doc(aliceDb, 'publicRoutes', 'orphan1'), {
      shortCode: 'Orphan1',
      shortCodeLower: 'orphan1',
      originalUrl: 'https://example.com/orphan',
      linkId: 'lnk_missing',
      ownerId: 'alice',
      isActive: true,
      totalClicks: 0,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    }),
  );
});

// -----------------------------------------------------------------------------
// 4. Unauthorized cross-user access isolation
// -----------------------------------------------------------------------------

test('authenticated user Bob cannot read, list, modify, or delete Alice data or publicRoutes', async () => {
  await seedFixtureData();
  const bobDb = verifiedContext('bob').firestore();

  await assertFails(getDoc(doc(bobDb, 'users', 'alice')));
  await assertFails(getDocs(collection(bobDb, 'users')));
  await assertFails(getDoc(doc(bobDb, 'users', 'alice', 'links', 'lnk_active')));
  await assertFails(
    getDocs(
      query(
        collection(bobDb, 'users', 'alice', 'links'),
        where('ownerId', '==', 'alice'),
      ),
    ),
  );
  await assertFails(getDoc(doc(bobDb, 'users', 'alice', 'clicks', 'clk_001')));
  await assertFails(getDoc(doc(bobDb, 'publicRoutes', 'docs01')));
  await assertFails(getDocs(collection(bobDb, 'publicRoutes')));
  await assertFails(
    updateDoc(doc(bobDb, 'users', 'alice', 'links', 'lnk_active'), {
      originalUrl: 'https://evil.example/hijack',
      updatedAt: serverTimestamp(),
    }),
  );
  await assertFails(deleteDoc(doc(bobDb, 'users', 'alice', 'links', 'lnk_active')));
  await assertFails(deleteDoc(doc(bobDb, 'publicRoutes', 'docs01')));
  await assertFails(getDoc(doc(bobDb, 'adminAuditLogs', 'aud_001')));
});

// -----------------------------------------------------------------------------
// 5. Authorized admin operations & audit log immutability
// -----------------------------------------------------------------------------

test('verified active admin can moderate users/links and append immutable audit logs, but cannot self-disable or edit/delete audit logs', async () => {
  await seedFixtureData();
  const adminDb = verifiedContext('admin1').firestore();

  // Admin can list users, publicRoutes, and auditLogs
  await assertSucceeds(getDocs(collection(adminDb, 'users')));
  await assertSucceeds(getDocs(collection(adminDb, 'publicRoutes')));
  await assertSucceeds(getDocs(collection(adminDb, 'adminAuditLogs')));
  await assertSucceeds(getDoc(doc(adminDb, 'users', 'alice', 'clicks', 'clk_001')));

  // Admin can disable another user & create audit log atomically
  const disableBatch = writeBatch(adminDb);
  disableBatch.update(doc(adminDb, 'users', 'bob'), {
    status: 'disabled',
    disabledBy: 'admin1',
    disabledReason: 'Abuse',
    disabledAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
  disableBatch.set(doc(adminDb, 'adminAuditLogs', 'aud_disable_bob'), {
    id: 'aud_disable_bob',
    adminUid: 'admin1',
    adminEmail: 'admin1@example.com',
    action: 'USER_DISABLED',
    targetType: 'user',
    targetId: 'bob',
    targetLabel: 'bob@example.com',
    reason: 'Abuse',
    result: 'success',
    timestamp: serverTimestamp(),
  });
  await assertSucceeds(disableBatch.commit());

  // Admin CANNOT disable or delete their own account
  await assertFails(
    updateDoc(doc(adminDb, 'users', 'admin1'), {
      status: 'disabled',
      disabledBy: 'admin1',
      disabledAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    }),
  );
  await assertFails(deleteDoc(doc(adminDb, 'users', 'admin1')));

  // Admin CANNOT update or delete existing audit logs (append-only)
  await assertFails(
    updateDoc(doc(adminDb, 'adminAuditLogs', 'aud_001'), {
      reason: 'Tampered',
    }),
  );
  await assertFails(deleteDoc(doc(adminDb, 'adminAuditLogs', 'aud_001')));

  // Inactive admin or unverified admin is denied
  const inactiveAdminDb = verifiedContext('inactiveAdmin').firestore();
  await assertFails(getDocs(collection(inactiveAdminDb, 'users')));
  await assertFails(getDocs(collection(inactiveAdminDb, 'adminAuditLogs')));

  const unverifiedAdminDb = unverifiedContext('admin1').firestore();
  await assertFails(getDocs(collection(unverifiedAdminDb, 'users')));
  await assertFails(getDocs(collection(unverifiedAdminDb, 'adminAuditLogs')));
});
