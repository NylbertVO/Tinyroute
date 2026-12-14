import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  createRequireAdminMiddleware,
  extractBearerToken,
  parseAdminUidAllowlist,
  TokenVerificationServiceError,
  verifyFirebaseIdToken,
  type AdminRequest,
} from './adminAuth.ts';

function b64url(input: Buffer | string): string {
  return Buffer.from(input)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

function makeSignedToken(
  privateKey: crypto.KeyObject,
  header: Record<string, unknown>,
  payload: Record<string, unknown>,
): string {
  const h = b64url(JSON.stringify(header));
  const p = b64url(JSON.stringify(payload));
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(`${h}.${p}`);
  signer.end();
  const sig = b64url(signer.sign(privateKey));
  return `${h}.${p}.${sig}`;
}

test('parseAdminUidAllowlist parses comma/whitespace UIDs and rejects invalid values', () => {
  assert.equal(parseAdminUidAllowlist(undefined).size, 0);
  assert.equal(parseAdminUidAllowlist('').size, 0);

  const allow = parseAdminUidAllowlist('uid_123, uid-ABC_99  invalid!uid  ../etc');
  assert.equal(allow.size, 2);
  assert.equal(allow.has('uid_123'), true);
  assert.equal(allow.has('uid-ABC_99'), true);
  assert.equal(allow.has('invalid!uid'), false);
});

test('extractBearerToken extracts valid JWT bearer tokens and rejects malformed headers', () => {
  assert.equal(extractBearerToken(undefined), null);
  assert.equal(extractBearerToken('Basic abc'), null);
  assert.equal(extractBearerToken('Bearer not-a-jwt'), null);
  assert.equal(
    extractBearerToken('Bearer header123.payload456.sig789'),
    'header123.payload456.sig789',
  );
});

test('verifyFirebaseIdToken accepts valid RS256 Firebase ID token and rejects tampered/expired/wrong-project tokens', async () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
  });
  const pubPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const certs = { 'kid-1': pubPem };
  const projectId = 'tinyroute-test-proj';
  const now = 1_700_000_000;

  const validToken = makeSignedToken(
    privateKey,
    { alg: 'RS256', kid: 'kid-1', typ: 'JWT' },
    {
      aud: projectId,
      iss: `https://securetoken.google.com/${projectId}`,
      sub: 'adminUid001',
      exp: now + 3600,
      iat: now - 60,
      auth_time: now - 60,
      email: 'admin@example.com',
      email_verified: true,
    },
  );

  const verified = await verifyFirebaseIdToken(validToken, projectId, {
    certsOverride: certs,
    nowSeconds: now,
  });
  assert.equal(verified.uid, 'adminUid001');
  assert.equal(verified.email, 'admin@example.com');
  assert.equal(verified.emailVerified, true);

  // Tampered payload fails signature verification
  const [h, _p, s] = validToken.split('.');
  const tamperedPayload = b64url(
    JSON.stringify({
      aud: projectId,
      iss: `https://securetoken.google.com/${projectId}`,
      sub: 'attackerUid',
      exp: now + 3600,
      iat: now - 60,
      email_verified: true,
    }),
  );
  await assert.rejects(
    () =>
      verifyFirebaseIdToken(`${h}.${tamperedPayload}.${s}`, projectId, {
        certsOverride: certs,
        nowSeconds: now,
      }),
    /Invalid token signature/,
  );

  // Expired token rejected
  const expiredToken = makeSignedToken(
    privateKey,
    { alg: 'RS256', kid: 'kid-1' },
    {
      aud: projectId,
      iss: `https://securetoken.google.com/${projectId}`,
      sub: 'adminUid001',
      exp: now - 10,
      iat: now - 3600,
      email_verified: true,
    },
  );
  await assert.rejects(
    () =>
      verifyFirebaseIdToken(expiredToken, projectId, {
        certsOverride: certs,
        nowSeconds: now,
      }),
    /expired/i,
  );

  // Wrong audience rejected
  await assert.rejects(
    () =>
      verifyFirebaseIdToken(validToken, 'other-project', {
        certsOverride: certs,
        nowSeconds: now,
      }),
    /audience mismatch/i,
  );
});

test('verifyFirebaseIdToken propagates TokenVerificationServiceError when signing-cert fetch times out or fails', async () => {
  const { privateKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
  });
  const token = makeSignedToken(
    privateKey,
    { alg: 'RS256', kid: 'kid-timeout', typ: 'JWT' },
    {
      aud: 'tinyroute-test-proj',
      iss: 'https://securetoken.google.com/tinyroute-test-proj',
      sub: 'user_timeout_1',
      exp: 1_700_003_600,
      iat: 1_699_999_900,
      email_verified: true,
    },
  );

  await assert.rejects(
    () =>
      verifyFirebaseIdToken(token, 'tinyroute-test-proj', {
        fetchCerts: async () => {
          throw new TokenVerificationServiceError(
            'Timed out fetching Firebase token signing keys.',
          );
        },
        nowSeconds: 1_700_000_000,
      }),
    (err: unknown) =>
      err instanceof TokenVerificationServiceError &&
      /Timed out fetching Firebase token signing keys/.test(err.message),
  );
});

test('createRequireAdminMiddleware returns 503 on cert verification outage, 401 on invalid token, and 403 on unauthorized caller', async () => {
  const runMiddleware = async (
    mw: ReturnType<typeof createRequireAdminMiddleware>,
    authHeader?: string,
  ) => {
    let statusCode = 200;
    let body: unknown = null;
    let nextCalled = false;
    const req = {
      headers: authHeader ? { authorization: authHeader } : {},
    } as AdminRequest;
    const res = {
      status(code: number) {
        statusCode = code;
        return this;
      },
      json(payload: unknown) {
        body = payload;
        return this;
      },
    } as unknown as Parameters<typeof mw>[1];
    await mw(req, res, () => {
      nextCalled = true;
    });
    return { statusCode, body, nextCalled };
  };

  // 1. Certificate timeout / service outage -> HTTP 503 (never misclassified as 401)
  const outageMw = createRequireAdminMiddleware('proj', 'https://example.invalid', {
    verifyToken: async () => {
      throw new TokenVerificationServiceError('Timed out fetching signing keys.');
    },
    getAdminUidsRaw: () => 'admin_1',
  });
  const outageRes = await runMiddleware(outageMw, 'Bearer aaa.bbb.ccc');
  assert.equal(outageRes.statusCode, 503);
  assert.equal(outageRes.nextCalled, false);

  // 2. Genuine invalid token -> HTTP 401
  const invalidMw = createRequireAdminMiddleware('proj', 'https://example.invalid', {
    verifyToken: async () => {
      throw new Error('Invalid token signature.');
    },
    getAdminUidsRaw: () => 'admin_1',
  });
  const invalidRes = await runMiddleware(invalidMw, 'Bearer aaa.bbb.ccc');
  assert.equal(invalidRes.statusCode, 401);
  assert.equal(invalidRes.nextCalled, false);

  // 3. Valid token but not in ADMIN_UIDS -> HTTP 403
  const nonAdminMw = createRequireAdminMiddleware('proj', 'https://example.invalid', {
    verifyToken: async () => ({
      uid: 'regular_user',
      email: 'user@example.com',
      emailVerified: true,
    }),
    getAdminUidsRaw: () => 'admin_1',
  });
  const nonAdminRes = await runMiddleware(nonAdminMw, 'Bearer aaa.bbb.ccc');
  assert.equal(nonAdminRes.statusCode, 403);
  assert.equal(nonAdminRes.nextCalled, false);
});

