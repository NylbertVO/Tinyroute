import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';

const UID_REGEX = /^[a-zA-Z0-9_-]{1,128}$/;
const GOOGLE_CERTS_URL =
  'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';

interface CertCache {
  certs: Record<string, string>;
  expiresAt: number;
}

let certCache: CertCache | null = null;

export interface VerifiedFirebaseToken {
  uid: string;
  email: string;
  emailVerified: boolean;
  name?: string;
}

export interface AdminAuthContext {
  uid: string;
  email: string;
  idToken: string;
}

export interface AdminRequest extends Request {
  adminAuth?: AdminAuthContext;
}

/**
 * Parses a comma/whitespace-separated ADMIN_UIDS server environment value
 * into a validated Set of authorized Firebase UIDs.
 * Never falls back to any hardcoded UID.
 */
export function parseAdminUidAllowlist(rawValue: string | undefined): Set<string> {
  const result = new Set<string>();
  if (!rawValue) return result;
  for (const part of rawValue.split(/[\s,;]+/)) {
    const trimmed = part.trim();
    if (trimmed && UID_REGEX.test(trimmed)) {
      result.add(trimmed);
    }
  }
  return result;
}

/**
 * Extracts a Bearer token from an Authorization header.
 */
export function extractBearerToken(
  authHeader: string | undefined,
): string | null {
  if (!authHeader || typeof authHeader !== 'string') return null;
  const match = /^Bearer\s+([A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+)$/.exec(
    authHeader.trim(),
  );
  return match ? match[1] : null;
}

function decodeBase64UrlJson<T>(segment: string): T {
  const padded = segment.replace(/-/g, '+').replace(/_/g, '/');
  const buf = Buffer.from(padded, 'base64');
  return JSON.parse(buf.toString('utf8')) as T;
}

function parseMaxAgeSeconds(cacheControl: string | null): number {
  if (!cacheControl) return 3600;
  const match = /max-age=(\d+)/i.exec(cacheControl);
  if (!match) return 3600;
  const parsed = Number(match[1]);
  return Number.isFinite(parsed) && parsed > 60 ? parsed : 3600;
}

/**
 * Thrown when Google's public X.509 token-signing certificates cannot be fetched
 * (e.g. network timeout or upstream 5xx), so callers return HTTP 503 instead of
 * misclassifying an upstream outage as an invalid client token (HTTP 401).
 */
export class TokenVerificationServiceError extends Error {
  constructor(message = 'Authentication verification service is temporarily unavailable.') {
    super(message);
    this.name = 'TokenVerificationServiceError';
  }
}

async function fetchGooglePublicCerts(
  forceRefresh = false,
): Promise<Record<string, string>> {
  const now = Date.now();
  if (!forceRefresh && certCache && certCache.expiresAt > now) {
    return certCache.certs;
  }

  let res: globalThis.Response;
  try {
    res = await fetch(GOOGLE_CERTS_URL, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(8_000),
    });
  } catch (error) {
    const isTimeout =
      error instanceof Error &&
      (error.name === 'TimeoutError' || error.name === 'AbortError');
    throw new TokenVerificationServiceError(
      isTimeout
        ? 'Timed out fetching Firebase token signing keys.'
        : 'Network error fetching Firebase token signing keys.',
    );
  }

  if (!res.ok) {
    throw new TokenVerificationServiceError(
      `Unable to fetch Firebase token signing keys (${res.status})`,
    );
  }

  let certs: Record<string, string>;
  try {
    certs = (await res.json()) as Record<string, string>;
  } catch {
    throw new TokenVerificationServiceError(
      'Received malformed Firebase token signing key response.',
    );
  }

  const maxAge = parseMaxAgeSeconds(res.headers.get('cache-control'));
  certCache = {
    certs,
    expiresAt: now + maxAge * 1000,
  };
  return certs;
}

/**
 * Cryptographically verifies a Firebase Auth ID token using RS256 and Google's
 * official public X.509 certificates (no IAM / firebase-admin required).
 */
export async function verifyFirebaseIdToken(
  idToken: string,
  projectId: string,
  options?: {
    certsOverride?: Record<string, string>;
    fetchCerts?: (forceRefresh: boolean) => Promise<Record<string, string>>;
    nowSeconds?: number;
  },
): Promise<VerifiedFirebaseToken> {
  const segments = idToken.split('.');
  if (segments.length !== 3) {
    throw new Error('Malformed authentication token.');
  }

  const [headerSeg, payloadSeg, sigSeg] = segments;
  let header: { alg?: string; kid?: string };
  let payload: {
    aud?: string;
    iss?: string;
    sub?: string;
    exp?: number;
    iat?: number;
    auth_time?: number;
    email?: string;
    email_verified?: boolean;
    name?: string;
  };

  try {
    header = decodeBase64UrlJson(headerSeg);
    payload = decodeBase64UrlJson(payloadSeg);
  } catch {
    throw new Error('Unable to parse authentication token.');
  }

  if (header.alg !== 'RS256' || !header.kid) {
    throw new Error('Unsupported token signing algorithm.');
  }

  const loadCerts = options?.fetchCerts ?? fetchGooglePublicCerts;
  let cert = options?.certsOverride?.[header.kid];
  if (!cert && !options?.certsOverride) {
    let certs = await loadCerts(false);
    cert = certs[header.kid];
    if (!cert) {
      certs = await loadCerts(true);
      cert = certs[header.kid];
    }
  }
  if (!cert) {
    throw new Error('Token signing certificate not recognized.');
  }

  const signatureBytes = Buffer.from(
    sigSeg.replace(/-/g, '+').replace(/_/g, '/'),
    'base64',
  );
  const verifier = crypto.createVerify('RSA-SHA256');
  verifier.update(`${headerSeg}.${payloadSeg}`);
  verifier.end();
  const signatureValid = verifier.verify(cert, signatureBytes);
  if (!signatureValid) {
    throw new Error('Invalid token signature.');
  }

  const nowSec = options?.nowSeconds ?? Math.floor(Date.now() / 1000);
  const expectedIssuer = `https://securetoken.google.com/${projectId}`;

  if (payload.aud !== projectId) {
    throw new Error('Token audience mismatch.');
  }
  if (payload.iss !== expectedIssuer) {
    throw new Error('Token issuer mismatch.');
  }
  if (typeof payload.sub !== 'string' || !UID_REGEX.test(payload.sub)) {
    throw new Error('Invalid token subject.');
  }
  if (typeof payload.exp !== 'number' || payload.exp <= nowSec) {
    throw new Error('Authentication token has expired.');
  }
  if (typeof payload.iat !== 'number' || payload.iat > nowSec + 300) {
    throw new Error('Token issued-at timestamp is invalid.');
  }
  if (
    typeof payload.auth_time === 'number' &&
    payload.auth_time > nowSec + 300
  ) {
    throw new Error('Token auth_time is invalid.');
  }

  return {
    uid: payload.sub,
    email: typeof payload.email === 'string' ? payload.email : '',
    emailVerified: payload.email_verified === true,
    name: typeof payload.name === 'string' ? payload.name : undefined,
  };
}

export class FirestoreAuthTokenError extends Error {
  constructor(message = 'Invalid or expired authentication token.') {
    super(message);
    this.name = 'FirestoreAuthTokenError';
  }
}

/**
 * Checks whether the verified caller has an active /adminRoles/{uid} document
 * in Firestore (evaluated under Firestore Security Rules with their own ID token).
 */
export async function checkFirestoreAdminRole(
  firestoreApiBase: string,
  uid: string,
  idToken: string,
): Promise<boolean> {
  const url = `${firestoreApiBase}/adminRoles/${encodeURIComponent(uid)}`;
  const res = await fetch(url, {
    method: 'GET',
    headers: {
      Accept: 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    signal: AbortSignal.timeout(10_000),
  });

  if (res.status === 401) {
    throw new FirestoreAuthTokenError();
  }
  if (res.status === 404 || res.status === 403) {
    return false;
  }
  if (!res.ok) {
    throw new Error(`Admin role verification failed (${res.status})`);
  }

  const body = (await res.json()) as {
    fields?: {
      active?: { booleanValue?: boolean };
      role?: { stringValue?: string };
      uid?: { stringValue?: string };
    };
  };

  return (
    body.fields?.active?.booleanValue === true &&
    body.fields?.role?.stringValue === 'admin' &&
    (!body.fields?.uid?.stringValue || body.fields.uid.stringValue === uid)
  );
}

/**
 * Checks whether the verified caller's /users/{uid} profile is active (not disabled).
 * Returns true if the profile document does not exist yet or status !== 'disabled'.
 */
export async function checkFirestoreAccountActive(
  firestoreApiBase: string,
  uid: string,
  idToken: string,
): Promise<boolean> {
  const url = `${firestoreApiBase}/users/${encodeURIComponent(uid)}`;
  const res = await fetch(url, {
    method: 'GET',
    headers: {
      Accept: 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    signal: AbortSignal.timeout(10_000),
  });

  if (res.status === 401) {
    throw new FirestoreAuthTokenError();
  }
  if (res.status === 404) {
    return true;
  }
  if (res.status === 403) {
    return false;
  }
  if (!res.ok) {
    throw new Error(`Account status check failed (${res.status})`);
  }

  const body = (await res.json()) as {
    fields?: {
      status?: { stringValue?: string };
    };
  };

  return body.fields?.status?.stringValue !== 'disabled';
}

export interface RequireAdminOverrides {
  verifyToken?: (
    idToken: string,
    projectId: string,
  ) => Promise<VerifiedFirebaseToken>;
  checkAdminRole?: (
    firestoreApiBase: string,
    uid: string,
    idToken: string,
  ) => Promise<boolean>;
  checkAccountActive?: (
    firestoreApiBase: string,
    uid: string,
    idToken: string,
  ) => Promise<boolean>;
  getAdminUidsRaw?: () => string | undefined;
}

/**
 * Express middleware enforcing Firebase ID token verification (RS256 signature &
 * expiry — note: token revocation checks require Firebase Admin Auth IAM
 * `roles/firebaseauth.viewer`, which is unavailable on Starter Tier projects),
 * verified email, server-side ADMIN_UIDS allowlist membership, active user status,
 * AND active Firestore /adminRoles/{uid}.
 *
 * Returns uniform 403 error responses to avoid revealing whether a caller UID
 * appears in ADMIN_UIDS or whether /adminRoles/{uid} exists.
 */
export function createRequireAdminMiddleware(
  projectId: string,
  firestoreApiBase: string,
  overrides: RequireAdminOverrides = {},
) {
  const verifyTokenFn = overrides.verifyToken ?? verifyFirebaseIdToken;
  const checkAdminRoleFn = overrides.checkAdminRole ?? checkFirestoreAdminRole;
  const checkAccountActiveFn =
    overrides.checkAccountActive ?? checkFirestoreAccountActive;
  const getAdminUidsRaw =
    overrides.getAdminUidsRaw ?? (() => process.env.ADMIN_UIDS);

  return async (
    req: AdminRequest,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    const idToken = extractBearerToken(req.headers.authorization);
    if (!idToken) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }

    let decoded: VerifiedFirebaseToken;
    try {
      decoded = await verifyTokenFn(idToken, projectId);
    } catch (error) {
      if (error instanceof TokenVerificationServiceError) {
        console.error('Admin token verification service error:', error.message);
        res.status(503).json({
          error:
            'Authentication verification service is temporarily unavailable. Please try again shortly.',
        });
        return;
      }
      res.status(401).json({ error: 'Invalid or expired authentication token.' });
      return;
    }

    if (!decoded.emailVerified) {
      res.status(403).json({ error: 'Administrator access denied.' });
      return;
    }

    const allowlist = parseAdminUidAllowlist(getAdminUidsRaw());
    if (allowlist.size === 0 || !allowlist.has(decoded.uid)) {
      res.status(403).json({ error: 'Administrator access denied.' });
      return;
    }

    try {
      const [hasRoleDoc, accountActive] = await Promise.all([
        checkAdminRoleFn(firestoreApiBase, decoded.uid, idToken),
        checkAccountActiveFn(firestoreApiBase, decoded.uid, idToken),
      ]);
      if (!hasRoleDoc || !accountActive) {
        res.status(403).json({ error: 'Administrator access denied.' });
        return;
      }
    } catch (error) {
      if (error instanceof FirestoreAuthTokenError) {
        res
          .status(401)
          .json({ error: 'Invalid or expired authentication token.' });
        return;
      }
      console.error('Admin role check error:', error);
      res
        .status(503)
        .json({ error: 'Unable to verify administrator privileges right now.' });
      return;
    }

    req.adminAuth = {
      uid: decoded.uid,
      email: decoded.email || 'admin@tinyroute.local',
      idToken,
    };
    next();
  };
}
