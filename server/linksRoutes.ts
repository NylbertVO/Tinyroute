import crypto from 'node:crypto';
import express from 'express';
import {
  checkFirestoreAccountActive,
  extractBearerToken,
  FirestoreAuthTokenError,
  TokenVerificationServiceError,
  verifyFirebaseIdToken,
  type VerifiedFirebaseToken,
} from './adminAuth.ts';
import {
  SlidingWindowRateLimiter,
  type RateLimitStore,
} from './rateLimiter.ts';
import {
  generateShortCode,
  sanitizeTags,
  validateCustomAlias,
  validateDestinationUrl,
} from '../src/utils/urlUtils.ts';
import { parseVisitorIp } from '../src/utils/analyticsUtils.ts';
import type { ShortLink } from '../src/types/link.ts';

const VALID_ID_REGEX = /^[a-zA-Z0-9_-]{1,128}$/;

export interface StoredLinkRecord {
  id: string;
  ownerId: string;
  originalUrl: string;
  shortCode: string;
  shortCodeLower: string;
  isCustomAlias: boolean;
  isActive: boolean;
  disabledByAdmin: boolean;
  tags: string[];
  totalClicks: number;
  createdAt: string;
  updatedAt: string;
}

export interface LinksRouterOptions {
  projectId: string;
  docRoot: string;
  apiBase: string;
  apiKey: string;
  trustCloudflareHeader?: boolean;
  appUrl?: string;
  perUidLimiter?: RateLimitStore;
  perIpLimiter?: RateLimitStore;
  verifyToken?: (
    idToken: string,
    projectId: string,
  ) => Promise<VerifiedFirebaseToken>;
  checkAccountActive?: (
    firestoreApiBase: string,
    uid: string,
    idToken: string,
  ) => Promise<boolean>;
  routeExists?: (shortCodeLower: string) => Promise<boolean>;
  getOwnerLink?: (
    idToken: string,
    ownerId: string,
    linkId: string,
  ) => Promise<StoredLinkRecord | null>;
  commitLink?: (input: {
    idToken: string;
    linkId: string;
    ownerId: string;
    originalUrl: string;
    shortCode: string;
    shortCodeLower: string;
    isCustomAlias: boolean;
    tags: string[];
  }) => Promise<void>;
  commitLinkUpdate?: (input: {
    idToken: string;
    existing: StoredLinkRecord;
    originalUrl: string;
    shortCode: string;
    shortCodeLower: string;
    isCustomAlias: boolean;
    isActive: boolean;
    tags: string[];
  }) => Promise<void>;
}

function extractHost(rawUrl: string | undefined): string | undefined {
  if (!rawUrl) return undefined;
  try {
    return new URL(rawUrl).host.toLowerCase();
  } catch {
    return undefined;
  }
}

export class FirestoreWriteError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

interface FirestoreFieldVal {
  stringValue?: string;
  booleanValue?: boolean;
  integerValue?: string;
  timestampValue?: string;
  arrayValue?: { values?: Array<{ stringValue?: string }> };
}

export function createLinksRouter(options: LinksRouterOptions) {
  const router = express.Router();
  router.use(express.json({ limit: '16kb' }));

  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    next();
  });

  const perUidLimiter =
    options.perUidLimiter ??
    new SlidingWindowRateLimiter({
      maxRequests: 20,
      windowMs: 10 * 60 * 1000,
    });

  const perIpLimiter =
    options.perIpLimiter ??
    new SlidingWindowRateLimiter({
      maxRequests: 40,
      windowMs: 10 * 60 * 1000,
    });

  const verifyToken = options.verifyToken ?? verifyFirebaseIdToken;
  const checkAccountActive =
    options.checkAccountActive ?? checkFirestoreAccountActive;
  const appHost = extractHost(options.appUrl);

  const checkRouteExists =
    options.routeExists ??
    (async (shortCodeLower: string): Promise<boolean> => {
      const url = `${options.apiBase}/publicRoutes/${encodeURIComponent(shortCodeLower)}?key=${encodeURIComponent(options.apiKey)}`;
      const res = await fetch(url, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(8_000),
      });
      if (res.status === 404) return false;
      if (res.ok) return true;
      throw new Error(`Route lookup failed (${res.status})`);
    });

  const fetchOwnerLink =
    options.getOwnerLink ??
    (async (
      idToken: string,
      ownerId: string,
      linkId: string,
    ): Promise<StoredLinkRecord | null> => {
      const url = `${options.apiBase}/users/${encodeURIComponent(ownerId)}/links/${encodeURIComponent(linkId)}`;
      const res = await fetch(url, {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        signal: AbortSignal.timeout(10_000),
      });
      if (res.status === 401) {
        throw new FirestoreWriteError(
          401,
          'Invalid or expired authentication token.',
        );
      }
      if (res.status === 404) return null;
      if (res.status === 403) {
        throw new FirestoreWriteError(
          403,
          'You do not have permission to access this link.',
        );
      }
      if (!res.ok) {
        throw new Error(`Link lookup failed (${res.status})`);
      }

      const body = (await res.json()) as {
        fields?: Record<string, FirestoreFieldVal>;
        createTime?: string;
        updateTime?: string;
      };
      const f = body.fields ?? {};
      const shortCode = f.shortCode?.stringValue ?? '';
      const shortCodeLower =
        f.shortCodeLower?.stringValue ?? shortCode.toLowerCase();
      const rawTags = f.tags?.arrayValue?.values ?? [];

      return {
        id: f.id?.stringValue ?? linkId,
        ownerId: f.ownerId?.stringValue ?? ownerId,
        originalUrl: f.originalUrl?.stringValue ?? '',
        shortCode,
        shortCodeLower,
        isCustomAlias: f.isCustomAlias?.booleanValue === true,
        isActive: f.isActive?.booleanValue !== false,
        disabledByAdmin: f.disabledByAdmin?.booleanValue === true,
        tags: rawTags
          .map((v) => v.stringValue ?? '')
          .filter((t): t is string => t.length > 0),
        totalClicks: Number(f.totalClicks?.integerValue ?? '0'),
        createdAt:
          f.createdAt?.timestampValue ??
          body.createTime ??
          new Date().toISOString(),
        updatedAt:
          f.updatedAt?.timestampValue ??
          body.updateTime ??
          new Date().toISOString(),
      };
    });

  const commitLinkAtomically =
    options.commitLink ??
    (async (input: {
      idToken: string;
      linkId: string;
      ownerId: string;
      originalUrl: string;
      shortCode: string;
      shortCodeLower: string;
      isCustomAlias: boolean;
      tags: string[];
    }): Promise<void> => {
      const linkDocName = `${options.docRoot}/users/${input.ownerId}/links/${input.linkId}`;
      const routeDocName = `${options.docRoot}/publicRoutes/${input.shortCodeLower}`;

      const payload = {
        writes: [
          {
            update: {
              name: linkDocName,
              fields: {
                id: { stringValue: input.linkId },
                ownerId: { stringValue: input.ownerId },
                originalUrl: { stringValue: input.originalUrl },
                shortCode: { stringValue: input.shortCode },
                shortCodeLower: { stringValue: input.shortCodeLower },
                isCustomAlias: { booleanValue: input.isCustomAlias },
                isActive: { booleanValue: true },
                tags: {
                  arrayValue: {
                    values: input.tags.map((t) => ({ stringValue: t })),
                  },
                },
                totalClicks: { integerValue: '0' },
              },
            },
            updateTransforms: [
              { fieldPath: 'createdAt', setToServerValue: 'REQUEST_TIME' },
              { fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' },
            ],
            currentDocument: { exists: false },
          },
          {
            update: {
              name: routeDocName,
              fields: {
                shortCode: { stringValue: input.shortCode },
                shortCodeLower: { stringValue: input.shortCodeLower },
                originalUrl: { stringValue: input.originalUrl },
                linkId: { stringValue: input.linkId },
                ownerId: { stringValue: input.ownerId },
                isActive: { booleanValue: true },
                totalClicks: { integerValue: '0' },
              },
            },
            updateTransforms: [
              { fieldPath: 'createdAt', setToServerValue: 'REQUEST_TIME' },
              { fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' },
            ],
            currentDocument: { exists: false },
          },
        ],
      };

      const res = await fetch(`${options.apiBase}:commit`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${input.idToken}`,
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(10_000),
      });

      if (!res.ok) {
        const errText = await res.text();
        if (res.status === 401) {
          throw new FirestoreWriteError(
            401,
            'Invalid or expired authentication token.',
          );
        }
        if (res.status === 409 || errText.includes('ALREADY_EXISTS')) {
          throw new FirestoreWriteError(
            409,
            'That short code is already in use. Choose another alias.',
          );
        }
        if (res.status === 403 || errText.includes('PERMISSION_DENIED')) {
          throw new FirestoreWriteError(
            403,
            'Your account is not permitted to create links right now.',
          );
        }
        throw new FirestoreWriteError(
          res.status >= 500 ? 503 : 400,
          'Unable to save link right now. Please try again shortly.',
        );
      }
    });

  const commitLinkUpdateAtomically =
    options.commitLinkUpdate ??
    (async (input: {
      idToken: string;
      existing: StoredLinkRecord;
      originalUrl: string;
      shortCode: string;
      shortCodeLower: string;
      isCustomAlias: boolean;
      isActive: boolean;
      tags: string[];
    }): Promise<void> => {
      const linkDocName = `${options.docRoot}/users/${input.existing.ownerId}/links/${input.existing.id}`;
      const aliasChanged =
        input.shortCodeLower !== input.existing.shortCodeLower;

      const writes: unknown[] = [
        {
          update: {
            name: linkDocName,
            fields: {
              originalUrl: { stringValue: input.originalUrl },
              shortCode: { stringValue: input.shortCode },
              shortCodeLower: { stringValue: input.shortCodeLower },
              isCustomAlias: { booleanValue: input.isCustomAlias },
              isActive: { booleanValue: input.isActive },
              tags: {
                arrayValue: {
                  values: input.tags.map((t) => ({ stringValue: t })),
                },
              },
            },
          },
          updateMask: {
            fieldPaths: [
              'originalUrl',
              'shortCode',
              'shortCodeLower',
              'isCustomAlias',
              'isActive',
              'tags',
            ],
          },
          updateTransforms: [
            { fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' },
          ],
          currentDocument: { exists: true },
        },
      ];

      if (aliasChanged) {
        writes.push(
          {
            delete: `${options.docRoot}/publicRoutes/${input.existing.shortCodeLower}`,
          },
          {
            update: {
              name: `${options.docRoot}/publicRoutes/${input.shortCodeLower}`,
              fields: {
                shortCode: { stringValue: input.shortCode },
                shortCodeLower: { stringValue: input.shortCodeLower },
                originalUrl: { stringValue: input.originalUrl },
                linkId: { stringValue: input.existing.id },
                ownerId: { stringValue: input.existing.ownerId },
                isActive: { booleanValue: input.isActive },
                totalClicks: { integerValue: String(input.existing.totalClicks) },
              },
            },
            updateTransforms: [
              { fieldPath: 'createdAt', setToServerValue: 'REQUEST_TIME' },
              { fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' },
            ],
            currentDocument: { exists: false },
          },
        );
      } else {
        writes.push({
          update: {
            name: `${options.docRoot}/publicRoutes/${input.existing.shortCodeLower}`,
            fields: {
              originalUrl: { stringValue: input.originalUrl },
              shortCode: { stringValue: input.shortCode },
              isActive: { booleanValue: input.isActive },
            },
          },
          updateMask: {
            fieldPaths: ['originalUrl', 'shortCode', 'isActive'],
          },
          updateTransforms: [
            { fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' },
          ],
          currentDocument: { exists: true },
        });
      }

      const res = await fetch(`${options.apiBase}:commit`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${input.idToken}`,
        },
        body: JSON.stringify({ writes }),
        signal: AbortSignal.timeout(10_000),
      });

      if (!res.ok) {
        const errText = await res.text();
        if (res.status === 401) {
          throw new FirestoreWriteError(
            401,
            'Invalid or expired authentication token.',
          );
        }
        if (res.status === 409 || errText.includes('ALREADY_EXISTS')) {
          throw new FirestoreWriteError(
            409,
            `The alias "${input.shortCode}" is already taken. Choose another alias.`,
          );
        }
        if (res.status === 404 || errText.includes('NOT_FOUND')) {
          throw new FirestoreWriteError(
            404,
            'This link no longer exists or was already removed.',
          );
        }
        if (res.status === 403 || errText.includes('PERMISSION_DENIED')) {
          throw new FirestoreWriteError(
            403,
            'You do not have permission to update this link right now.',
          );
        }
        throw new FirestoreWriteError(
          res.status >= 500 ? 503 : 400,
          'Unable to update this link right now. Please try again shortly.',
        );
      }
    });

  function validateUrlForRequest(rawUrl: string, req: express.Request) {
    const reqHost = req.get('host')?.toLowerCase();
    const disallowedHosts = [reqHost, appHost].filter(
      (h): h is string => Boolean(h),
    );
    return validateDestinationUrl(rawUrl, { disallowedHosts });
  }

  /**
   * POST /api/links
   * Server-validated, rate-limited short link creation.
   * Forwards the verified caller's ID token to Firestore so Security Rules remain enforced.
   */
  router.post('/', async (req, res) => {
    const clientIp = parseVisitorIp(req.headers, req.ip, {
      trustCloudflareHeader: options.trustCloudflareHeader,
    });

    const ipRate = await perIpLimiter.check(clientIp);
    res.setHeader('RateLimit-Limit', String(ipRate.limit));
    res.setHeader('RateLimit-Remaining', String(ipRate.remaining));
    if (!ipRate.allowed) {
      res.setHeader('Retry-After', String(ipRate.retryAfterSeconds));
      return res.status(429).json({
        error: `Too many link requests. Please wait ${ipRate.retryAfterSeconds}s and try again.`,
      });
    }

    const idToken = extractBearerToken(req.headers.authorization);
    if (!idToken) {
      return res.status(401).json({ error: 'Authentication required.' });
    }

    let decoded: VerifiedFirebaseToken;
    try {
      decoded = await verifyToken(idToken, options.projectId);
    } catch (error) {
      if (error instanceof TokenVerificationServiceError) {
        return res.status(503).json({
          error:
            'Authentication verification service is temporarily unavailable. Please try again shortly.',
        });
      }
      return res
        .status(401)
        .json({ error: 'Invalid or expired authentication token.' });
    }

    if (!decoded.emailVerified) {
      return res.status(403).json({
        error: 'Verify your email address before creating short links.',
      });
    }

    try {
      const active = await checkAccountActive(
        options.apiBase,
        decoded.uid,
        idToken,
      );
      if (!active) {
        return res.status(403).json({
          error: 'Your account has been disabled and cannot create links.',
        });
      }
    } catch (error) {
      if (error instanceof FirestoreAuthTokenError) {
        return res
          .status(401)
          .json({ error: 'Invalid or expired authentication token.' });
      }
      return res.status(503).json({
        error: 'Unable to verify account status right now. Please try again shortly.',
      });
    }

    const uidRate = await perUidLimiter.check(decoded.uid);
    res.setHeader('RateLimit-Limit', String(uidRate.limit));
    res.setHeader('RateLimit-Remaining', String(uidRate.remaining));
    if (!uidRate.allowed) {
      res.setHeader('Retry-After', String(uidRate.retryAfterSeconds));
      return res.status(429).json({
        error: `Link rate limit reached. Please wait ${uidRate.retryAfterSeconds}s before trying again.`,
      });
    }

    const rawUrl =
      typeof req.body?.originalUrl === 'string' ? req.body.originalUrl : '';
    const rawAlias =
      typeof req.body?.customAlias === 'string' ? req.body.customAlias : '';
    const rawTags = Array.isArray(req.body?.tags)
      ? req.body.tags.filter((t: unknown): t is string => typeof t === 'string')
      : [];

    const urlCheck = validateUrlForRequest(rawUrl, req);
    if (!urlCheck.valid || !urlCheck.normalized) {
      return res
        .status(400)
        .json({ error: urlCheck.error ?? 'Invalid destination URL.' });
    }

    const aliasCheck = validateCustomAlias(rawAlias, []);
    if (!aliasCheck.valid) {
      return res
        .status(400)
        .json({ error: aliasCheck.error ?? 'Invalid custom alias.' });
    }

    const cleanTags = sanitizeTags(rawTags);
    const isCustomAlias = Boolean(aliasCheck.normalized);

    try {
      let shortCode = aliasCheck.normalized ?? '';
      let shortCodeLower = shortCode.toLowerCase();

      if (isCustomAlias) {
        const exists = await checkRouteExists(shortCodeLower);
        if (exists) {
          return res.status(409).json({
            error: `The alias "${shortCode}" is already taken. Choose another alias.`,
          });
        }
      } else {
        let allocated = false;
        for (let attempt = 0; attempt < 12; attempt++) {
          const candidate = generateShortCode([], 6);
          const candidateLower = candidate.toLowerCase();
          const exists = await checkRouteExists(candidateLower);
          if (!exists) {
            shortCode = candidate;
            shortCodeLower = candidateLower;
            allocated = true;
            break;
          }
        }
        if (!allocated) {
          return res.status(503).json({
            error: 'Could not allocate a unique short code. Please try again.',
          });
        }
      }

      const linkId = `lnk_${crypto.randomBytes(10).toString('hex')}`;
      await commitLinkAtomically({
        idToken,
        linkId,
        ownerId: decoded.uid,
        originalUrl: urlCheck.normalized,
        shortCode,
        shortCodeLower,
        isCustomAlias,
        tags: cleanTags,
      });

      const nowIso = new Date().toISOString();
      const created: ShortLink = {
        id: linkId,
        ownerId: decoded.uid,
        originalUrl: urlCheck.normalized,
        shortCode,
        shortCodeLower,
        isCustomAlias,
        isActive: true,
        tags: cleanTags,
        totalClicks: 0,
        createdAt: nowIso,
        updatedAt: nowIso,
      };

      return res.status(201).json({ link: created });
    } catch (error) {
      if (error instanceof FirestoreWriteError) {
        return res.status(error.status).json({ error: error.message });
      }
      console.error('Create link API error:', error);
      return res.status(503).json({
        error: 'Unable to save link right now. Please try again shortly.',
      });
    }
  });

  /**
   * PATCH /api/links/:linkId
   * Server-validated, rate-limited link update for destination URL, alias, tags, and active status.
   */
  router.patch('/:linkId', async (req, res) => {
    const clientIp = parseVisitorIp(req.headers, req.ip, {
      trustCloudflareHeader: options.trustCloudflareHeader,
    });

    const ipRate = await perIpLimiter.check(clientIp);
    res.setHeader('RateLimit-Limit', String(ipRate.limit));
    res.setHeader('RateLimit-Remaining', String(ipRate.remaining));
    if (!ipRate.allowed) {
      res.setHeader('Retry-After', String(ipRate.retryAfterSeconds));
      return res.status(429).json({
        error: `Too many link requests. Please wait ${ipRate.retryAfterSeconds}s and try again.`,
      });
    }

    const idToken = extractBearerToken(req.headers.authorization);
    if (!idToken) {
      return res.status(401).json({ error: 'Authentication required.' });
    }

    let decoded: VerifiedFirebaseToken;
    try {
      decoded = await verifyToken(idToken, options.projectId);
    } catch (error) {
      if (error instanceof TokenVerificationServiceError) {
        return res.status(503).json({
          error:
            'Authentication verification service is temporarily unavailable. Please try again shortly.',
        });
      }
      return res
        .status(401)
        .json({ error: 'Invalid or expired authentication token.' });
    }

    if (!decoded.emailVerified) {
      return res.status(403).json({
        error: 'Verify your email address before modifying links.',
      });
    }

    try {
      const active = await checkAccountActive(
        options.apiBase,
        decoded.uid,
        idToken,
      );
      if (!active) {
        return res.status(403).json({
          error: 'Your account has been disabled and cannot modify links.',
        });
      }
    } catch (error) {
      if (error instanceof FirestoreAuthTokenError) {
        return res
          .status(401)
          .json({ error: 'Invalid or expired authentication token.' });
      }
      return res.status(503).json({
        error: 'Unable to verify account status right now. Please try again shortly.',
      });
    }

    const uidRate = await perUidLimiter.check(decoded.uid);
    res.setHeader('RateLimit-Limit', String(uidRate.limit));
    res.setHeader('RateLimit-Remaining', String(uidRate.remaining));
    if (!uidRate.allowed) {
      res.setHeader('Retry-After', String(uidRate.retryAfterSeconds));
      return res.status(429).json({
        error: `Link rate limit reached. Please wait ${uidRate.retryAfterSeconds}s before trying again.`,
      });
    }

    const linkId = String(req.params.linkId ?? '').trim();
    if (!VALID_ID_REGEX.test(linkId)) {
      return res.status(400).json({ error: 'Invalid link identifier.' });
    }

    const rawUrl =
      typeof req.body?.originalUrl === 'string' ? req.body.originalUrl : '';
    const rawShortCode =
      typeof req.body?.shortCode === 'string' ? req.body.shortCode.trim() : '';
    const rawTags = Array.isArray(req.body?.tags)
      ? req.body.tags.filter((t: unknown): t is string => typeof t === 'string')
      : [];

    if (typeof req.body?.isActive !== 'boolean') {
      return res
        .status(400)
        .json({ error: 'Active status must be provided as a boolean.' });
    }
    const nextIsActive: boolean = req.body.isActive;

    const urlCheck = validateUrlForRequest(rawUrl, req);
    if (!urlCheck.valid || !urlCheck.normalized) {
      return res
        .status(400)
        .json({ error: urlCheck.error ?? 'Invalid destination URL.' });
    }

    if (!rawShortCode) {
      return res.status(400).json({ error: 'Short alias cannot be empty.' });
    }

    const aliasCheck = validateCustomAlias(rawShortCode, []);
    if (!aliasCheck.valid || !aliasCheck.normalized) {
      return res
        .status(400)
        .json({ error: aliasCheck.error ?? 'Invalid short alias.' });
    }

    const nextShortCode = aliasCheck.normalized;
    const nextShortCodeLower = nextShortCode.toLowerCase();
    const cleanTags = sanitizeTags(rawTags);

    try {
      const existing = await fetchOwnerLink(idToken, decoded.uid, linkId);
      if (!existing) {
        return res
          .status(404)
          .json({ error: 'This link no longer exists or was already removed.' });
      }

      if (existing.disabledByAdmin && nextIsActive) {
        return res.status(403).json({
          error:
            'This link was disabled by an administrator and cannot be re-enabled.',
        });
      }

      const aliasChanged = nextShortCodeLower !== existing.shortCodeLower;
      if (aliasChanged) {
        const exists = await checkRouteExists(nextShortCodeLower);
        if (exists) {
          return res.status(409).json({
            error: `The alias "${nextShortCode}" is already taken. Choose another alias.`,
          });
        }
      }

      const nextIsCustomAlias = existing.isCustomAlias || aliasChanged;

      await commitLinkUpdateAtomically({
        idToken,
        existing,
        originalUrl: urlCheck.normalized,
        shortCode: nextShortCode,
        shortCodeLower: nextShortCodeLower,
        isCustomAlias: nextIsCustomAlias,
        isActive: nextIsActive,
        tags: cleanTags,
      });

      const updated: ShortLink = {
        id: existing.id,
        ownerId: existing.ownerId,
        originalUrl: urlCheck.normalized,
        shortCode: nextShortCode,
        shortCodeLower: nextShortCodeLower,
        isCustomAlias: nextIsCustomAlias,
        isActive: nextIsActive,
        disabledByAdmin: existing.disabledByAdmin,
        tags: cleanTags,
        totalClicks: existing.totalClicks,
        createdAt: existing.createdAt,
        updatedAt: new Date().toISOString(),
      };

      return res.json({ link: updated });
    } catch (error) {
      if (error instanceof FirestoreWriteError) {
        return res.status(error.status).json({ error: error.message });
      }
      console.error('Update link API error:', error);
      return res.status(503).json({
        error: 'Unable to update this link right now. Please try again shortly.',
      });
    }
  });

  return router;
}
