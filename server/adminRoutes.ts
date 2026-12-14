import express from 'express';
import {
  checkFirestoreAccountActive,
  checkFirestoreAdminRole,
  createRequireAdminMiddleware,
  extractBearerToken,
  FirestoreAuthTokenError,
  parseAdminUidAllowlist,
  TokenVerificationServiceError,
  verifyFirebaseIdToken,
  type AdminRequest,
  type RequireAdminOverrides,
} from './adminAuth.ts';
import {
  AdminFirestoreClient,
  AdminFirestoreError,
  type AuditLogInput,
  type RawPublicRouteDoc,
  type RawUserDoc,
} from './adminFirestore.ts';
import {
  SlidingWindowRateLimiter,
  type RateLimitStore,
} from './rateLimiter.ts';
import {
  computeAnalyticsSummary,
  computeRegistrationSeries,
  parseVisitorIp,
  parseVisitorIpMode,
  parseVisitorIpRetentionDays,
  redactExpiredVisitorIp,
} from '../src/utils/analyticsUtils.ts';
import type {
  AdminLinkRecord,
  AdminOverviewData,
  AdminPlatformAnalyticsData,
  AdminSettingsInfo,
  AdminUserRecord,
  AuditAction,
} from '../src/types/admin.ts';
import type { ShortLink } from '../src/types/link.ts';

const VALID_ID_REGEX = /^[a-zA-Z0-9_-]{1,128}$/;
const VALID_SHORT_CODE_LOWER = /^[a-z0-9][a-z0-9_-]{1,30}[a-z0-9]$/;

function paginate<T>(items: T[], rawPage: unknown, rawPageSize: unknown) {
  const parsedSize = Math.floor(Number(rawPageSize));
  const pageSize = Math.min(
    Math.max(Number.isFinite(parsedSize) && parsedSize > 0 ? parsedSize : 15, 5),
    100,
  );
  const total = items.length;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const parsedPage = Math.floor(Number(rawPage));
  const page = Math.min(
    Math.max(Number.isFinite(parsedPage) && parsedPage > 0 ? parsedPage : 1, 1),
    totalPages,
  );
  const start = (page - 1) * pageSize;
  return {
    items: items.slice(start, start + pageSize),
    total,
    page,
    pageSize,
    totalPages,
  };
}

function enrichUsers(
  users: RawUserDoc[],
  routes: RawPublicRouteDoc[],
): AdminUserRecord[] {
  const statsByOwner = new Map<
    string,
    { linkCount: number; activeLinkCount: number; totalClicks: number }
  >();

  for (const r of routes) {
    const cur = statsByOwner.get(r.ownerId) ?? {
      linkCount: 0,
      activeLinkCount: 0,
      totalClicks: 0,
    };
    cur.linkCount += 1;
    if (r.isActive) cur.activeLinkCount += 1;
    cur.totalClicks += r.totalClicks;
    statsByOwner.set(r.ownerId, cur);
  }

  return users
    .map((u) => {
      const s = statsByOwner.get(u.uid) ?? {
        linkCount: 0,
        activeLinkCount: 0,
        totalClicks: 0,
      };
      return {
        uid: u.uid,
        email: u.email,
        displayName: u.displayName,
        ...(u.photoURL ? { photoURL: u.photoURL } : {}),
        status: u.status,
        disabledAt: u.disabledAt,
        disabledBy: u.disabledBy,
        disabledReason: u.disabledReason,
        createdAt: u.createdAt,
        updatedAt: u.updatedAt,
        linkCount: s.linkCount,
        activeLinkCount: s.activeLinkCount,
        totalClicks: s.totalClicks,
      };
    })
    .sort(
      (a, b) =>
        new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
    );
}

function enrichLinks(
  routes: RawPublicRouteDoc[],
  users: RawUserDoc[],
): AdminLinkRecord[] {
  const userMap = new Map<string, RawUserDoc>();
  for (const u of users) {
    userMap.set(u.uid, u);
  }

  return routes
    .map((r) => {
      const owner = userMap.get(r.ownerId);
      return {
        linkId: r.linkId,
        ownerId: r.ownerId,
        ownerEmail: owner?.email ?? 'Unknown owner',
        ownerName: owner?.displayName ?? 'TinyRoute User',
        shortCode: r.shortCode,
        shortCodeLower: r.shortCodeLower,
        originalUrl: r.originalUrl,
        isActive: r.isActive,
        disabledByAdmin: r.disabledByAdmin,
        totalClicks: r.totalClicks,
        createdAt: r.createdAt,
        updatedAt: r.updatedAt,
      };
    })
    .sort(
      (a, b) =>
        new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
    );
}

const COLLECTION_LABELS: Record<string, string> = {
  users: 'users',
  publicRoutes: 'publicRoutes',
  adminAuditLogs: 'adminAuditLogs',
  clicks: 'clicks (collection group)',
};

function sanitizeCollectionLabel(collectionPath: string | undefined): string {
  if (!collectionPath) return 'Firestore';
  if (COLLECTION_LABELS[collectionPath]) {
    return COLLECTION_LABELS[collectionPath];
  }
  if (/^users\/[^/]+\/clicks$/.test(collectionPath)) {
    return 'users/{uid}/clicks';
  }
  if (/^users\/[^/]+\/links$/.test(collectionPath)) {
    return 'users/{uid}/links';
  }
  return 'Firestore';
}

function sendAdminFirestoreError(
  res: express.Response,
  error: unknown,
  fallbackMessage: string,
  logContext: string,
) {
  if (error instanceof AdminFirestoreError) {
    console.error(`${logContext}:`, {
      status: error.status,
      firestoreStatus: error.firestoreStatus,
      operation: error.operation,
      collection: sanitizeCollectionLabel(error.collectionPath),
      message: error.message,
    });

    if (error.status === 401) {
      return res
        .status(401)
        .json({ error: 'Invalid or expired authentication token.' });
    }
    if (error.status === 403) {
      const colLabel = sanitizeCollectionLabel(error.collectionPath);
      const detail =
        error.operation === 'commit'
          ? `${fallbackMessage} Firestore denied this administrative write. Verify that the deployed Firestore Security Rules match firestore.rules and that your /adminRoles/{uid} document is active.`
          : `${fallbackMessage} Firestore denied administrator access to "${colLabel}". Verify that the deployed Firestore Security Rules match firestore.rules and that /adminRoles/{uid} is active in the configured database.`;
      return res.status(403).json({ error: detail });
    }
    if (error.status === 429) {
      return res.status(429).json({
        error: `${fallbackMessage} Firestore rate limit or quota exceeded — please wait a moment and retry.`,
      });
    }
    if (error.retryable || error.status >= 500) {
      return res.status(503).json({
        error: `${fallbackMessage} Firestore is temporarily unavailable — please retry shortly.`,
      });
    }
    return res.status(500).json({ error: fallbackMessage });
  }

  console.error(`${logContext}:`, error);
  return res.status(500).json({ error: fallbackMessage });
}

export interface AdminRouterOptions extends RequireAdminOverrides {
  projectId: string;
  docRoot: string;
  apiBase: string;
  apiKey?: string;
  trustCloudflareHeader?: boolean;
  firebaseAdminEnabled?: boolean;
  sessionLimiter?: RateLimitStore;
  mutationLimiter?: RateLimitStore;
  deleteAuthUser?: (
    uid: string,
  ) => Promise<{ deleted: boolean; alreadyDeleted?: boolean }>;
  firestoreClient?: Pick<
    AdminFirestoreClient,
    | 'listUsers'
    | 'getUser'
    | 'listPublicRoutes'
    | 'getPublicRoute'
    | 'listLinkVisitorRecords'
    | 'listPlatformClicksAnonymized'
    | 'setUserStatus'
    | 'setLinkModerationStatus'
    | 'deleteLinkAsAdmin'
    | 'removeUserAccountData'
    | 'writeAuditLog'
    | 'listAuditLogs'
  >;
}

export function createAdminRouter(options: AdminRouterOptions) {
  const router = express.Router();
  router.use(express.json({ limit: '64kb' }));

  // Prevent browser/proxy caching of sensitive admin API responses
  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    next();
  });

  const isRealFirestoreClient = !options.firestoreClient;
  const firestore =
    options.firestoreClient ??
    new AdminFirestoreClient({
      docRoot: options.docRoot,
      apiBase: options.apiBase,
      apiKey: options.apiKey,
    });

  const trustCloudflareHeader = options.trustCloudflareHeader ?? false;
  const sessionLimiter: RateLimitStore =
    options.sessionLimiter ??
    new SlidingWindowRateLimiter({
      maxRequests: 20,
      windowMs: 5 * 60 * 1000,
    });
  const mutationLimiter: RateLimitStore =
    options.mutationLimiter ??
    new SlidingWindowRateLimiter({
      maxRequests: 30,
      windowMs: 5 * 60 * 1000,
    });

  const verifyTokenFn = options.verifyToken ?? verifyFirebaseIdToken;
  const checkAdminRoleFn = options.checkAdminRole ?? checkFirestoreAdminRole;
  const checkAccountActiveFn =
    options.checkAccountActive ?? checkFirestoreAccountActive;
  const getAdminUidsRaw =
    options.getAdminUidsRaw ?? (() => process.env.ADMIN_UIDS);

  /**
   * Ensures a mandatory audit log entry is persisted with one transient retry.
   * Throws an AuditPersistenceError if audit logging cannot be guaranteed so
   * sensitive operations can never silently complete unaudited.
   */
  async function writeMandatoryAuditLog(
    idToken: string,
    entry: AuditLogInput,
  ): Promise<string> {
    try {
      return await firestore.writeAuditLog(idToken, entry);
    } catch (firstError) {
      try {
        return await firestore.writeAuditLog(idToken, entry);
      } catch (retryError) {
        console.error('[CRITICAL SECURITY AUDIT FAILURE]', {
          action: entry.action,
          targetType: entry.targetType,
          targetId: entry.targetId,
          adminUid: entry.adminUid,
          firstError:
            firstError instanceof Error ? firstError.message : String(firstError),
          retryError:
            retryError instanceof Error ? retryError.message : String(retryError),
        });
        const auditErr = new Error(
          'Action completed, but mandatory security audit logging failed. Review server logs immediately.',
        );
        (auditErr as Error & { auditFailed?: boolean }).auditFailed = true;
        throw auditErr;
      }
    }
  }

  async function tryWriteFailureAuditLog(
    idToken: string,
    entry: Omit<AuditLogInput, 'result'>,
  ): Promise<void> {
    try {
      await firestore.writeAuditLog(idToken, {
        ...entry,
        result: 'failure',
      });
    } catch (auditErr) {
      console.error('Secondary failure audit log write failed:', {
        action: entry.action,
        targetId: entry.targetId,
        error: auditErr instanceof Error ? auditErr.message : String(auditErr),
      });
    }
  }

  /**
   * GET /api/admin/session
   * Verifies Firebase ID token and checks server-side ADMIN_UIDS + active account + Firestore /adminRoles/{uid}.
   * Protected by a dedicated tighter rate limiter to deter token probing.
   * Never leaks allowlist configuration status, other admin UIDs, or platform data to non-admins.
   */
  router.get('/session', async (req, res) => {
    const clientIp = parseVisitorIp(req.headers, req.ip, {
      trustCloudflareHeader,
    });
    const sessionRate = await sessionLimiter.check(clientIp);
    res.setHeader('RateLimit-Limit', String(sessionRate.limit));
    res.setHeader('RateLimit-Remaining', String(sessionRate.remaining));
    if (!sessionRate.allowed) {
      res.setHeader('Retry-After', String(sessionRate.retryAfterSeconds));
      return res.status(429).json({
        error: `Too many session verification attempts. Please wait ${sessionRate.retryAfterSeconds}s and try again.`,
      });
    }

    const idToken = extractBearerToken(req.headers.authorization);
    if (!idToken) {
      return res.status(401).json({ error: 'Authentication required.' });
    }

    let decoded;
    try {
      decoded = await verifyTokenFn(idToken, options.projectId);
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

    const allowlist = parseAdminUidAllowlist(getAdminUidsRaw());

    if (!decoded.emailVerified || !allowlist.has(decoded.uid)) {
      return res.json({ isAdmin: false });
    }

    try {
      const [roleActive, accountActive] = await Promise.all([
        checkAdminRoleFn(options.apiBase, decoded.uid, idToken),
        checkAccountActiveFn(options.apiBase, decoded.uid, idToken),
      ]);
      if (!roleActive || !accountActive) {
        return res.json({ isAdmin: false });
      }

      return res.json({
        isAdmin: true,
        uid: decoded.uid,
        email: decoded.email,
      });
    } catch (error) {
      if (error instanceof FirestoreAuthTokenError) {
        return res
          .status(401)
          .json({ error: 'Invalid or expired authentication token.' });
      }
      console.error('Admin session verification error:', error);
      return res.status(503).json({
        error: 'Unable to verify administrator session.',
      });
    }
  });

  // All routes below strictly require verified admin privileges
  const requireAdmin = createRequireAdminMiddleware(
    options.projectId,
    options.apiBase,
    {
      verifyToken: verifyTokenFn,
      checkAdminRole: checkAdminRoleFn,
      checkAccountActive: checkAccountActiveFn,
      getAdminUidsRaw,
    },
  );
  router.use(requireAdmin);

  // Tighter rate limiting on all mutating or sensitive POST/PATCH/DELETE admin operations
  router.use(async (req: AdminRequest, res, next) => {
    if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') {
      return next();
    }
    const clientIp = parseVisitorIp(req.headers, req.ip, {
      trustCloudflareHeader,
    });
    const adminUid = req.adminAuth?.uid ?? 'unknown';
    const rate = await mutationLimiter.check(`${adminUid}:${clientIp}`);
    res.setHeader('RateLimit-Limit', String(rate.limit));
    res.setHeader('RateLimit-Remaining', String(rate.remaining));
    if (!rate.allowed) {
      res.setHeader('Retry-After', String(rate.retryAfterSeconds));
      return res.status(429).json({
        error: `Too many administrative actions. Please wait ${rate.retryAfterSeconds}s and try again.`,
      });
    }
    return next();
  });

  /**
   * GET /api/admin/overview
   */
  router.get('/overview', async (req: AdminRequest, res) => {
    try {
      const { idToken } = req.adminAuth!;
      const [rawUsers, rawRoutes, auditLogs] = await Promise.all([
        firestore.listUsers(idToken),
        firestore.listPublicRoutes(idToken),
        firestore.listAuditLogs(idToken),
      ]);

      const users = enrichUsers(rawUsers, rawRoutes);
      const links = enrichLinks(rawRoutes, rawUsers);

      const activeLinks = links.filter((l) => l.isActive).length;
      const disabledLinks = links.length - activeLinks;
      const disabledUsers = users.filter((u) => u.status === 'disabled').length;
      const totalClicks = links.reduce((sum, l) => sum + l.totalClicks, 0);

      const payload: AdminOverviewData = {
        stats: {
          totalUsers: users.length,
          disabledUsers,
          totalLinks: links.length,
          activeLinks,
          disabledLinks,
          totalClicks,
        },
        recentRegistrations: users.slice(0, 6),
        recentActivity: auditLogs.slice(0, 8),
        recentLinks: links.slice(0, 6),
      };

      return res.json(payload);
    } catch (error) {
      return sendAdminFirestoreError(
        res,
        error,
        'Unable to load platform overview data.',
        'Admin overview error',
      );
    }
  });

  /**
   * GET /api/admin/users
   */
  router.get('/users', async (req: AdminRequest, res) => {
    try {
      const { idToken } = req.adminAuth!;
      const q = String(req.query.q ?? '').trim().toLowerCase();
      const statusFilter = String(req.query.status ?? 'all').toLowerCase();

      const [rawUsers, rawRoutes] = await Promise.all([
        firestore.listUsers(idToken),
        firestore.listPublicRoutes(idToken),
      ]);

      let users = enrichUsers(rawUsers, rawRoutes);

      if (statusFilter === 'active' || statusFilter === 'disabled') {
        users = users.filter((u) => u.status === statusFilter);
      }

      if (q) {
        users = users.filter(
          (u) =>
            u.uid.toLowerCase().includes(q) ||
            u.email.toLowerCase().includes(q) ||
            u.displayName.toLowerCase().includes(q),
        );
      }

      return res.json(paginate(users, req.query.page, req.query.pageSize));
    } catch (error) {
      return sendAdminFirestoreError(
        res,
        error,
        'Unable to load registered users.',
        'Admin users list error',
      );
    }
  });

  /**
   * GET /api/admin/users/:uid
   */
  router.get('/users/:uid', async (req: AdminRequest, res) => {
    const uid = String(req.params.uid ?? '').trim();
    if (!VALID_ID_REGEX.test(uid)) {
      return res.status(400).json({ error: 'Invalid user UID.' });
    }

    try {
      const { idToken } = req.adminAuth!;
      const [userDoc, rawRoutes] = await Promise.all([
        firestore.getUser(idToken, uid),
        firestore.listPublicRoutes(idToken),
      ]);

      if (!userDoc) {
        return res.status(404).json({ error: 'User account not found.' });
      }

      const ownerRoutes = rawRoutes.filter((r) => r.ownerId === uid);
      const [enrichedUser] = enrichUsers([userDoc], ownerRoutes);
      const userLinks = enrichLinks(ownerRoutes, [userDoc]);

      return res.json({
        user: enrichedUser,
        links: userLinks,
      });
    } catch (error) {
      return sendAdminFirestoreError(
        res,
        error,
        'Unable to load user details.',
        'Admin user detail error',
      );
    }
  });

  /**
   * PATCH /api/admin/users/:uid/status
   */
  router.patch('/users/:uid/status', async (req: AdminRequest, res) => {
    const targetUid = String(req.params.uid ?? '').trim();
    const { uid: adminUid, email: adminEmail, idToken } = req.adminAuth!;

    if (!VALID_ID_REGEX.test(targetUid)) {
      return res.status(400).json({ error: 'Invalid user UID.' });
    }
    if (targetUid === adminUid) {
      return res
        .status(400)
        .json({ error: 'You cannot disable or modify your own administrator account.' });
    }

    const nextStatus = req.body?.status;
    if (nextStatus !== 'active' && nextStatus !== 'disabled') {
      return res
        .status(400)
        .json({ error: 'Status must be "active" or "disabled".' });
    }

    const reason =
      typeof req.body?.reason === 'string'
        ? req.body.reason.trim().slice(0, 300)
        : '';
    const action: AuditAction =
      nextStatus === 'disabled' ? 'USER_DISABLED' : 'USER_ENABLED';

    try {
      const targetUser = await firestore.getUser(idToken, targetUid);
      if (!targetUser) {
        return res.status(404).json({ error: 'User account not found.' });
      }

      const auditPayload: AuditLogInput = {
        adminUid,
        adminEmail,
        action,
        targetType: 'user',
        targetId: targetUid,
        targetLabel: targetUser.email || targetUid,
        reason: reason || undefined,
        result: 'success',
        details:
          nextStatus === 'disabled'
            ? 'Account suspended via Firestore moderation controls.'
            : 'Account re-enabled via Firestore moderation controls.',
      };

      // Real AdminFirestoreClient commits status update + audit log atomically in one batch;
      // custom/mock clients without atomic audit return fall back to mandatory retry-verified logging.
      const atomicAuditLogId = await firestore.setUserStatus(
        idToken,
        targetUid,
        adminUid,
        nextStatus,
        reason,
        isRealFirestoreClient ? auditPayload : undefined,
      );

      const auditLogId =
        typeof atomicAuditLogId === 'string' && atomicAuditLogId.length > 0
          ? atomicAuditLogId
          : await writeMandatoryAuditLog(idToken, auditPayload);

      return res.json({
        ok: true,
        uid: targetUid,
        status: nextStatus,
        auditLogId,
      });
    } catch (error) {
      if ((error as Error & { auditFailed?: boolean })?.auditFailed) {
        return res.status(500).json({
          error: (error as Error).message,
          auditFailed: true,
        });
      }
      await tryWriteFailureAuditLog(idToken, {
        adminUid,
        adminEmail,
        action,
        targetType: 'user',
        targetId: targetUid,
        targetLabel: targetUid,
        reason: reason || undefined,
        details: 'Account status update failed.',
      });
      return sendAdminFirestoreError(
        res,
        error,
        'Unable to update user account status.',
        'Admin set user status error',
      );
    }
  });

  /**
   * DELETE /api/admin/users/:uid
   * Removes user's Firebase Authentication account (when Admin Auth SDK is enabled)
   * and Firestore profile, links, public routes, and click history with mandatory auditing.
   */
  router.delete('/users/:uid', async (req: AdminRequest, res) => {
    const targetUid = String(req.params.uid ?? '').trim();
    const { uid: adminUid, email: adminEmail, idToken } = req.adminAuth!;

    if (!VALID_ID_REGEX.test(targetUid)) {
      return res.status(400).json({ error: 'Invalid user UID.' });
    }
    if (targetUid === adminUid) {
      return res
        .status(400)
        .json({ error: 'You cannot remove your own administrator account.' });
    }

    const confirmUid =
      typeof req.body?.confirmUid === 'string' ? req.body.confirmUid.trim() : '';
    if (confirmUid !== targetUid) {
      return res.status(400).json({
        error: 'Explicit UID confirmation is required before removing an account.',
      });
    }

    const reason =
      typeof req.body?.reason === 'string'
        ? req.body.reason.trim().slice(0, 300)
        : '';

    let targetLabel = targetUid;
    try {
      const targetUser = await firestore.getUser(idToken, targetUid);
      if (!targetUser) {
        return res.status(404).json({ error: 'User account not found.' });
      }
      targetLabel = targetUser.email || targetUid;

      // When Firebase Admin Auth is available, delete the Authentication identity FIRST
      // so the user cannot sign in or recreate documents during Firestore cleanup.
      let authAccountDeleted = false;
      if (options.deleteAuthUser) {
        try {
          const authResult = await options.deleteAuthUser(targetUid);
          authAccountDeleted = authResult.deleted;
        } catch (authError) {
          console.error('Admin Auth account deletion failed:', authError);
          await tryWriteFailureAuditLog(idToken, {
            adminUid,
            adminEmail,
            action: 'USER_REMOVED',
            targetType: 'user',
            targetId: targetUid,
            targetLabel,
            reason: reason || undefined,
            details:
              'Aborted user removal because Firebase Authentication account deletion failed.',
          });
          return res.status(503).json({
            error:
              'Unable to delete the user Firebase Authentication account. Firestore records were left intact; verify Admin Auth IAM permissions (roles/firebaseauth.admin) and retry.',
          });
        }
      }

      const auditBase: AuditLogInput = {
        adminUid,
        adminEmail,
        action: 'USER_REMOVED',
        targetType: 'user',
        targetId: targetUid,
        targetLabel,
        reason: reason || undefined,
        result: 'success',
      };

      const removed = await firestore.removeUserAccountData(
        idToken,
        targetUid,
        isRealFirestoreClient
          ? {
              ...auditBase,
              details: authAccountDeleted
                ? 'Removed Firebase Auth account and Firestore user data atomically.'
                : undefined,
            }
          : undefined,
      );

      const auditLogId =
        typeof removed.auditLogId === 'string' && removed.auditLogId.length > 0
          ? removed.auditLogId
          : await writeMandatoryAuditLog(idToken, {
              ...auditBase,
              details: `${authAccountDeleted ? 'Deleted Firebase Auth account and ' : 'Removed '}Firestore profile, ${removed.deletedLinks} links, and ${removed.deletedClicks} click records.`,
            });

      return res.json({
        ok: true,
        uid: targetUid,
        deletedLinks: removed.deletedLinks,
        deletedClicks: removed.deletedClicks,
        auditLogId,
        authAccountDeleted,
        authNote: authAccountDeleted
          ? 'Removed Firebase Authentication login identity and all Firestore profile data, links, and click records.'
          : 'All Firestore profile data, links, and click records were removed. Automatic Firebase Auth deletion requires FIREBASE_ADMIN_ENABLED=true on a user-owned GCP project with roles/firebaseauth.admin; otherwise delete the login identity in Firebase Console -> Authentication.',
      });
    } catch (error) {
      if ((error as Error & { auditFailed?: boolean })?.auditFailed) {
        return res.status(500).json({
          error: (error as Error).message,
          auditFailed: true,
        });
      }
      await tryWriteFailureAuditLog(idToken, {
        adminUid,
        adminEmail,
        action: 'USER_REMOVED',
        targetType: 'user',
        targetId: targetUid,
        targetLabel,
        reason: reason || undefined,
        details: 'User account removal failed.',
      });
      return sendAdminFirestoreError(
        res,
        error,
        'Unable to remove user account data.',
        'Admin remove user error',
      );
    }
  });

  /**
   * GET /api/admin/links
   */
  router.get('/links', async (req: AdminRequest, res) => {
    try {
      const { idToken } = req.adminAuth!;
      const q = String(req.query.q ?? '').trim().toLowerCase();
      const statusFilter = String(req.query.status ?? 'all').toLowerCase();

      const [rawUsers, rawRoutes] = await Promise.all([
        firestore.listUsers(idToken),
        firestore.listPublicRoutes(idToken),
      ]);

      let links = enrichLinks(rawRoutes, rawUsers);

      if (statusFilter === 'active') {
        links = links.filter((l) => l.isActive);
      } else if (statusFilter === 'disabled') {
        links = links.filter((l) => !l.isActive);
      }

      if (q) {
        links = links.filter(
          (l) =>
            l.shortCode.toLowerCase().includes(q) ||
            l.originalUrl.toLowerCase().includes(q) ||
            l.ownerEmail.toLowerCase().includes(q) ||
            l.ownerId.toLowerCase().includes(q),
        );
      }

      return res.json(paginate(links, req.query.page, req.query.pageSize));
    } catch (error) {
      return sendAdminFirestoreError(
        res,
        error,
        'Unable to load platform links.',
        'Admin links list error',
      );
    }
  });

  /**
   * PATCH /api/admin/links/:ownerId/:linkId/status
   */
  router.patch(
    '/links/:ownerId/:linkId/status',
    async (req: AdminRequest, res) => {
      const ownerId = String(req.params.ownerId ?? '').trim();
      const linkId = String(req.params.linkId ?? '').trim();
      const { uid: adminUid, email: adminEmail, idToken } = req.adminAuth!;

      if (!VALID_ID_REGEX.test(ownerId) || !VALID_ID_REGEX.test(linkId)) {
        return res.status(400).json({ error: 'Invalid link identifiers.' });
      }

      const shortCodeLower = String(req.body?.shortCodeLower ?? '')
        .trim()
        .toLowerCase();
      if (!VALID_SHORT_CODE_LOWER.test(shortCodeLower)) {
        return res.status(400).json({ error: 'Invalid short code.' });
      }

      if (typeof req.body?.isActive !== 'boolean') {
        return res
          .status(400)
          .json({ error: 'Boolean isActive field is required.' });
      }

      const isActive: boolean = req.body.isActive;
      const reason =
        typeof req.body?.reason === 'string'
          ? req.body.reason.trim().slice(0, 300)
          : '';
      const action: AuditAction = isActive ? 'LINK_ENABLED' : 'LINK_DISABLED';

      try {
        const routeDoc = await firestore.getPublicRoute(idToken, shortCodeLower);
        if (!routeDoc) {
          return res.status(404).json({ error: 'Short link route not found.' });
        }
        if (routeDoc.ownerId !== ownerId || routeDoc.linkId !== linkId) {
          return res.status(409).json({
            error: 'Short code does not match the specified link owner or ID.',
          });
        }

        const auditPayload: AuditLogInput = {
          adminUid,
          adminEmail,
          action,
          targetType: 'link',
          targetId: linkId,
          targetLabel: `/r/${shortCodeLower}`,
          reason: reason || undefined,
          result: 'success',
          details: isActive
            ? 'Link re-enabled by administrator.'
            : 'Link disabled by administrator for moderation.',
        };

        const atomicAuditLogId = await firestore.setLinkModerationStatus(
          idToken,
          ownerId,
          linkId,
          shortCodeLower,
          isActive,
          isRealFirestoreClient ? auditPayload : undefined,
        );

        const auditLogId =
          typeof atomicAuditLogId === 'string' && atomicAuditLogId.length > 0
            ? atomicAuditLogId
            : await writeMandatoryAuditLog(idToken, auditPayload);

        return res.json({
          ok: true,
          linkId,
          shortCodeLower,
          isActive,
          disabledByAdmin: !isActive,
          auditLogId,
        });
      } catch (error) {
        if ((error as Error & { auditFailed?: boolean })?.auditFailed) {
          return res.status(500).json({
            error: (error as Error).message,
            auditFailed: true,
          });
        }
        await tryWriteFailureAuditLog(idToken, {
          adminUid,
          adminEmail,
          action,
          targetType: 'link',
          targetId: linkId,
          targetLabel: `/r/${shortCodeLower}`,
          reason: reason || undefined,
          details: 'Link moderation status update failed.',
        });
        return sendAdminFirestoreError(
          res,
          error,
          'Unable to update link status.',
          'Admin link status error',
        );
      }
    },
  );

  /**
   * DELETE /api/admin/links/:ownerId/:linkId
   */
  router.delete('/links/:ownerId/:linkId', async (req: AdminRequest, res) => {
    const ownerId = String(req.params.ownerId ?? '').trim();
    const linkId = String(req.params.linkId ?? '').trim();
    const { uid: adminUid, email: adminEmail, idToken } = req.adminAuth!;

    if (!VALID_ID_REGEX.test(ownerId) || !VALID_ID_REGEX.test(linkId)) {
      return res.status(400).json({ error: 'Invalid link identifiers.' });
    }

    const shortCodeLower = String(req.body?.shortCodeLower ?? '')
      .trim()
      .toLowerCase();
    if (!VALID_SHORT_CODE_LOWER.test(shortCodeLower)) {
      return res.status(400).json({ error: 'Invalid short code.' });
    }

    const reason =
      typeof req.body?.reason === 'string'
        ? req.body.reason.trim().slice(0, 300)
        : '';

    try {
      const routeDoc = await firestore.getPublicRoute(idToken, shortCodeLower);
      if (!routeDoc) {
        return res.status(404).json({ error: 'Short link route not found.' });
      }
      if (routeDoc.ownerId !== ownerId || routeDoc.linkId !== linkId) {
        return res.status(409).json({
          error: 'Short code does not match the specified link owner or ID.',
        });
      }

      const auditBase: AuditLogInput = {
        adminUid,
        adminEmail,
        action: 'LINK_DELETED',
        targetType: 'link',
        targetId: linkId,
        targetLabel: `/r/${shortCodeLower}`,
        reason: reason || undefined,
        result: 'success',
      };

      const removedClicks = await firestore.deleteLinkAsAdmin(
        idToken,
        ownerId,
        linkId,
        shortCodeLower,
        isRealFirestoreClient ? auditBase : undefined,
      );

      if (!isRealFirestoreClient) {
        await writeMandatoryAuditLog(idToken, {
          ...auditBase,
          details: `Deleted link, public route, and ${removedClicks} click records.`,
        });
      }

      return res.json({
        ok: true,
        linkId,
        shortCodeLower,
        removedClicks,
      });
    } catch (error) {
      if ((error as Error & { auditFailed?: boolean })?.auditFailed) {
        return res.status(500).json({
          error: (error as Error).message,
          auditFailed: true,
        });
      }
      await tryWriteFailureAuditLog(idToken, {
        adminUid,
        adminEmail,
        action: 'LINK_DELETED',
        targetType: 'link',
        targetId: linkId,
        targetLabel: `/r/${shortCodeLower}`,
        reason: reason || undefined,
        details: 'Administrative link deletion failed.',
      });
      return sendAdminFirestoreError(
        res,
        error,
        'Unable to delete link.',
        'Admin delete link error',
      );
    }
  });

  /**
   * POST /api/admin/links/:ownerId/:linkId/visitor-records
   * Explicitly audited administrative access to visitor IP records for abuse investigation.
   */
  router.post(
    '/links/:ownerId/:linkId/visitor-records',
    async (req: AdminRequest, res) => {
      const ownerId = String(req.params.ownerId ?? '').trim();
      const linkId = String(req.params.linkId ?? '').trim();
      const shortCode = String(req.body?.shortCode ?? '').trim().slice(0, 32);
      const reason =
        typeof req.body?.reason === 'string'
          ? req.body.reason.trim().slice(0, 300)
          : '';
      const { uid: adminUid, email: adminEmail, idToken } = req.adminAuth!;

      if (!VALID_ID_REGEX.test(ownerId) || !VALID_ID_REGEX.test(linkId)) {
        return res.status(400).json({ error: 'Invalid link identifiers.' });
      }
      if (reason.length < 5) {
        return res.status(400).json({
          error:
            'Provide an investigation reason (at least 5 characters) before accessing visitor IP records.',
        });
      }

      try {
        // Log administrative access BEFORE returning sensitive visitor records
        const auditLogId = await firestore.writeAuditLog(idToken, {
          adminUid,
          adminEmail,
          action: 'SENSITIVE_VISITOR_RECORDS_ACCESSED',
          targetType: 'visitor_records',
          targetId: linkId,
          targetLabel: shortCode ? `/r/${shortCode}` : linkId,
          reason,
          result: 'success',
          details: `Authorized admin reviewed visitor records for owner ${ownerId}.`,
        });

        const rawRecords = await firestore.listLinkVisitorRecords(
          idToken,
          ownerId,
          linkId,
          true,
        );
        const retentionDays = parseVisitorIpRetentionDays(
          process.env.VISITOR_IP_RETENTION_DAYS,
        );
        const records = rawRecords.map((record) => ({
          ...record,
          visitorIp: redactExpiredVisitorIp(
            record.visitorIp,
            record.clickedAt,
            retentionDays,
          ),
        }));

        return res.json({
          linkId,
          ownerId,
          shortCode,
          auditLogId,
          records,
        });
      } catch (error) {
        return sendAdminFirestoreError(
          res,
          error,
          'Unable to retrieve visitor records.',
          'Admin visitor records access error',
        );
      }
    },
  );

  /**
   * GET /api/admin/analytics
   * Platform-wide aggregated analytics (never exposes visitor IP addresses).
   */
  router.get('/analytics', async (req: AdminRequest, res) => {
    try {
      const { idToken } = req.adminAuth!;
      const parsedDays = Math.floor(Number(req.query.days));
      const days = Math.min(
        Math.max(Number.isFinite(parsedDays) && parsedDays > 0 ? parsedDays : 14, 7),
        30,
      );

      const [rawUsers, rawRoutes, platformClicks] = await Promise.all([
        firestore.listUsers(idToken),
        firestore.listPublicRoutes(idToken),
        firestore.listPlatformClicksAnonymized(idToken),
      ]);

      const enrichedLinks = enrichLinks(rawRoutes, rawUsers);
      const asShortLinks: ShortLink[] = rawRoutes.map((r) => ({
        id: r.linkId,
        ownerId: r.ownerId,
        originalUrl: r.originalUrl,
        shortCode: r.shortCode,
        shortCodeLower: r.shortCodeLower,
        isCustomAlias: false,
        isActive: r.isActive,
        disabledByAdmin: r.disabledByAdmin,
        tags: [],
        totalClicks: r.totalClicks,
        createdAt: r.createdAt,
        updatedAt: r.updatedAt,
      }));

      const summary = computeAnalyticsSummary(
        asShortLinks,
        platformClicks,
        days,
      );
      const registrationsOverTime = computeRegistrationSeries(
        rawUsers.map((u) => u.createdAt),
        days,
      );

      const mostUsedLinks = [...enrichedLinks]
        .sort((a, b) => b.totalClicks - a.totalClicks)
        .slice(0, 10);

      const payload: AdminPlatformAnalyticsData = {
        totalUsers: rawUsers.length,
        totalLinks: enrichedLinks.length,
        activeLinks: summary.activeLinks,
        disabledLinks: enrichedLinks.length - summary.activeLinks,
        totalClicks: summary.totalClicks,
        clicksToday: summary.clicksToday,
        clicksOverTime: summary.clicksOverTime,
        registrationsOverTime,
        mostUsedLinks,
        devices: summary.devices,
        browsers: summary.browsers,
        operatingSystems: summary.operatingSystems,
        referrers: summary.referrers,
        countries: summary.countries,
      };

      return res.json(payload);
    } catch (error) {
      return sendAdminFirestoreError(
        res,
        error,
        'Unable to load platform analytics.',
        'Admin analytics error',
      );
    }
  });

  /**
   * GET /api/admin/audit-logs
   */
  router.get('/audit-logs', async (req: AdminRequest, res) => {
    try {
      const { idToken } = req.adminAuth!;
      const q = String(req.query.q ?? '').trim().toLowerCase();
      const actionFilter = String(req.query.action ?? 'all').toUpperCase();
      const resultFilter = String(req.query.result ?? 'all').toLowerCase();

      let logs = await firestore.listAuditLogs(idToken);

      if (actionFilter !== 'ALL') {
        logs = logs.filter((l) => l.action === actionFilter);
      }
      if (resultFilter === 'success' || resultFilter === 'failure') {
        logs = logs.filter((l) => l.result === resultFilter);
      }
      if (q) {
        logs = logs.filter(
          (l) =>
            l.adminUid.toLowerCase().includes(q) ||
            l.adminEmail.toLowerCase().includes(q) ||
            l.targetId.toLowerCase().includes(q) ||
            l.targetLabel.toLowerCase().includes(q) ||
            (l.reason ?? '').toLowerCase().includes(q),
        );
      }

      return res.json(paginate(logs, req.query.page, req.query.pageSize));
    } catch (error) {
      return sendAdminFirestoreError(
        res,
        error,
        'Unable to load audit logs.',
        'Admin audit logs error',
      );
    }
  });

  /**
   * GET /api/admin/settings
   */
  router.get('/settings', (req: AdminRequest, res) => {
    const { uid, email } = req.adminAuth!;
    const allowlist = parseAdminUidAllowlist(getAdminUidsRaw());
    const ipMode = parseVisitorIpMode(process.env.VISITOR_IP_MODE);
    const retentionDays = parseVisitorIpRetentionDays(
      process.env.VISITOR_IP_RETENTION_DAYS,
    );

    const ipModeDescription =
      ipMode === 'masked'
        ? 'Masked subnet storage (IPv4 /24, IPv6 /48) is active by default to minimize personal data.'
        : ipMode === 'none'
          ? 'Visitor IP recording is disabled (stored as Unavailable).'
          : 'Full sanitized visitor IP recording is active via VISITOR_IP_MODE=full.';

    const ttlEnabled = process.env.ENABLE_FIRESTORE_TTL === 'true';
    const ttlNote = ttlEnabled
      ? 'Firestore TTL expiresAt stamping is active via ENABLE_FIRESTORE_TTL=true alongside read-time redaction.'
      : 'Automatic Firestore TTL deletion is not enabled on AI Studio Starter Tier (enable ENABLE_FIRESTORE_TTL=true and a Firestore TTL policy on a user-owned GCP project); expired visitor IPs are redacted at read time in both link-owner views and admin inspections.';

    const payload: AdminSettingsInfo = {
      currentAdminUid: uid,
      currentAdminEmail: email,
      configuredAdminCount: allowlist.size,
      projectId: options.projectId,
      privacyPolicy: {
        ownerAccess: `Link owners can view click analytics and visitor IP records strictly for their own links. ${ipModeDescription} Configured retention window: ${retentionDays} days. ${ttlNote}`,
        adminAccess:
          'Administrators cannot view visitor IP records by default; inspecting records for abuse investigation requires an explicit reason and writes an immutable audit log entry first.',
        publicExposure: options.firebaseAdminEnabled
          ? 'Public redirect lookups (/publicRoutes) are resolved exclusively by the server via Firebase Admin SDK; direct public reads are blocked in firestore.rules so ownerId, linkId, and click totals are never exposed publicly.'
          : 'Public redirect routes (/publicRoutes) never contain visitor IPs or user emails. Enable FIREBASE_ADMIN_ENABLED=true on a user-owned GCP project and deploy the hardened firestore.rules to close direct public reads.',
        auditRetention:
          'Audit logs in /adminAuditLogs are append-only, committed atomically alongside sensitive admin mutations, and cannot be edited or deleted through client or API rules.',
        authAccountDeletionNote: options.deleteAuthUser
          ? 'Firebase Admin Auth is active: removing a user deletes both their Firebase Authentication login identity and all Firestore profile data, links, public routes, and click records.'
          : 'Removing a user in the Admin Panel deletes all Firestore profile data, links, public routes, and click history immediately. Automatic Firebase Auth deletion activates when FIREBASE_ADMIN_ENABLED=true is configured on a user-owned GCP project with roles/firebaseauth.admin.',
      },
    };

    return res.json(payload);
  });

  return router;
}
