import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import {
  maskVisitorIp,
  parseCountryHeader,
  parseReferrerHeader,
  parseUserAgent,
  parseVisitorIp,
  parseVisitorIpMode,
  parseVisitorIpRetentionDays,
  type VisitorIpMode,
} from './src/utils/analyticsUtils.ts';
import { validateDestinationUrl } from './src/utils/urlUtils.ts';
import {
  createAdminRouter,
  type AdminRouterOptions,
} from './server/adminRoutes.ts';
import {
  createLinksRouter,
  type LinksRouterOptions,
} from './server/linksRoutes.ts';
import {
  StarterTierFirestoreBackend,
  type PublicRouteRecord,
  type RedirectFirestoreBackend,
} from './server/firestoreBackend.ts';
import {
  createAdminAuthDeletionHandler,
  createAdminLinksOperations,
  createAdminRedirectBackendFromRuntime,
  initFirebaseAdminRuntime,
  isFirebaseAdminEnabled,
  isFirebaseAdminTtlEnabled,
} from './server/firebaseAdmin.ts';
import {
  ClickDeduplicator,
  createUpstashRedisClientFromEnv,
  RedisClickDeduplicator,
  RedisSlidingWindowRateLimiter,
  ResilientClickDedupStore,
  ResilientRateLimitStore,
  SlidingWindowRateLimiter,
  type ClickDedupStore,
  type RateLimitStore,
  type RedisCommandClient,
} from './server/rateLimiter.ts';

export type { PublicRouteRecord };

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

interface FirebaseAppletConfig {
  projectId: string;
  apiKey: string;
  firestoreDatabaseId: string;
}

const firebaseConfig: FirebaseAppletConfig = JSON.parse(
  fs.readFileSync(path.join(__dirname, 'firebase-applet-config.json'), 'utf8'),
);

const SHORT_CODE_REGEX = /^[a-zA-Z0-9][a-zA-Z0-9_-]{1,30}[a-zA-Z0-9]$/;
const PORT = Number(process.env.PORT) || 3000;
const IS_PROD = process.env.NODE_ENV === 'production';

const FIRESTORE_DOC_ROOT = `projects/${firebaseConfig.projectId}/databases/${firebaseConfig.firestoreDatabaseId}/documents`;
const FIRESTORE_API_BASE = `https://firestore.googleapis.com/v1/${FIRESTORE_DOC_ROOT}`;

/**
 * Parses TRUST_PROXY_HOPS safely:
 * - Missing or empty -> defaults to 1 (single managed reverse proxy such as Cloud Run).
 * - Valid integer 0..5 -> uses exact integer.
 * - Any invalid, negative, fractional, non-numeric, or out-of-range value -> fails safe to 0
 *   so client-supplied X-Forwarded-For headers are never trusted on misconfiguration.
 */
export function parseTrustProxyHops(rawValue: string | undefined): number {
  if (rawValue === undefined || rawValue.trim() === '') {
    return 1;
  }
  const trimmed = rawValue.trim();
  if (!/^\d+$/.test(trimmed)) {
    return 0;
  }
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(parsed) || parsed < 0 || parsed > 5) {
    return 0;
  }
  return parsed;
}

function extractHost(rawUrl: string | undefined): string | undefined {
  if (!rawUrl) return undefined;
  try {
    return new URL(rawUrl).host.toLowerCase();
  } catch {
    return undefined;
  }
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function validateRedirectTarget(
  rawUrl: string,
  disallowedHosts?: string[],
): { valid: boolean; normalized?: string } {
  const result = validateDestinationUrl(rawUrl, { disallowedHosts });
  return { valid: result.valid, normalized: result.normalized };
}

export function isSafeRedirectUrl(
  rawUrl: string,
  disallowedHost?: string,
): boolean {
  return validateDestinationUrl(rawUrl, { disallowedHost }).valid;
}

async function recordRealClickWithRetry(
  backend: RedirectFirestoreBackend,
  route: PublicRouteRecord,
  req: express.Request,
  options: {
    trustCloudflareHeader: boolean;
    visitorIpMode: VisitorIpMode;
  },
): Promise<void> {
  const rawIp = parseVisitorIp(req.headers, req.ip, {
    trustCloudflareHeader: options.trustCloudflareHeader,
  });
  const storedVisitorIp = maskVisitorIp(rawIp, options.visitorIpMode);

  const metadata = {
    ua: parseUserAgent(req.headers['user-agent']),
    referrer: parseReferrerHeader(req.headers.referer),
    country: parseCountryHeader(req.headers),
    visitorIp: storedVisitorIp,
  };

  try {
    await backend.commitClickOnce(route, metadata);
  } catch (firstError) {
    const retryable =
      firstError instanceof Error &&
      ((firstError as Error & { retryable?: boolean }).retryable === true ||
        firstError.name === 'TypeError');
    if (!retryable) {
      console.error('Click analytics recording failed:', firstError);
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
    try {
      await backend.commitClickOnce(route, metadata);
    } catch (retryError) {
      console.error('Click analytics retry failed:', retryError);
    }
  }
}

export function renderStatusHtml(
  statusTitle: string,
  message: string,
  codeLabel: string,
): string {
  const safeTitle = escapeHtml(statusTitle);
  const safeMessage = escapeHtml(message);
  const safeCode = escapeHtml(codeLabel.slice(0, 32));
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${safeTitle} — TinyRoute</title>
    <style>
      body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; background: #fafafa; color: #09090b; display: flex; min-height: 100vh; align-items: center; justify-content: center; padding: 24px; }
      .card { max-width: 420px; width: 100%; background: #ffffff; border: 1px solid #e4e4e7; border-radius: 16px; padding: 28px; }
      .brand { font-size: 13px; font-weight: 700; letter-spacing: -0.01em; color: #52525b; margin: 0 0 12px; }
      h1 { font-size: 20px; margin: 0 0 8px; letter-spacing: -0.02em; }
      p { font-size: 14px; line-height: 1.6; color: #52525b; margin: 0 0 20px; }
      code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; background: #f4f4f5; padding: 2px 6px; border-radius: 6px; color: #18181b; }
      a { display: inline-flex; align-items: center; justify-content: center; height: 40px; padding: 0 16px; border-radius: 8px; background: #2563eb; color: #ffffff; text-decoration: none; font-size: 14px; font-weight: 500; }
      a:hover { background: #1d4ed8; }
    </style>
  </head>
  <body>
    <main class="card">
      <p class="brand">TinyRoute</p>
      <h1>${safeTitle}</h1>
      <p>${safeMessage} ${safeCode ? `<code>/r/${safeCode}</code>` : ''}</p>
      <a href="/">Go to TinyRoute</a>
    </main>
  </body>
</html>`;
}

const DEFAULT_CSP_FRAME_ANCESTORS =
  "'self' https://aistudio.google.com https://*.google.com https://*.usercontent.goog";

const API_CSP_HEADER = "default-src 'none'; frame-ancestors 'none'";
const REDIRECT_CSP_HEADER =
  "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

export function resolveCspFrameAncestors(rawValue: string | undefined): string {
  const trimmed = rawValue?.trim();
  if (!trimmed) return DEFAULT_CSP_FRAME_ANCESTORS;
  // Prevent header injection via newlines or semicolons
  if (/[\r\n;]/.test(trimmed)) return DEFAULT_CSP_FRAME_ANCESTORS;
  return trimmed;
}

export function buildAppCspHeader(options: {
  isProduction: boolean;
  frameAncestors: string;
}): string {
  const scriptSrc = options.isProduction
    ? "'self' https://apis.google.com https://www.gstatic.com https://www.google.com https://www.recaptcha.net"
    : "'self' 'unsafe-inline' https://apis.google.com https://www.gstatic.com https://www.google.com https://www.recaptcha.net";

  return [
    "default-src 'self'",
    "base-uri 'self'",
    "object-src 'none'",
    "form-action 'self'",
    `script-src ${scriptSrc}`,
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com data:",
    "img-src 'self' data: blob: https://*.googleusercontent.com https://www.gstatic.com",
    "connect-src 'self' https://*.googleapis.com https://*.firebaseio.com https://firestore.googleapis.com https://identitytoolkit.googleapis.com https://securetoken.googleapis.com https://www.googleapis.com https://www.google.com https://www.recaptcha.net wss://*.firebaseio.com",
    "frame-src 'self' https://*.firebaseapp.com https://*.web.app https://accounts.google.com https://www.google.com https://www.recaptcha.net",
    `frame-ancestors ${options.frameAncestors}`,
  ].join('; ');
}

export interface TinyRouteAppOptions {
  isProduction?: boolean;
  cspFrameAncestors?: string;
  trustProxyHops?: number;
  trustCloudflareHeader?: boolean;
  visitorIpMode?: VisitorIpMode;
  visitorIpRetentionDays?: number;
  appUrl?: string;
  enableFirebaseAdmin?: boolean;
  redisClient?: RedisCommandClient | null;
  redirectLimiter?: RateLimitStore;
  adminLimiter?: RateLimitStore;
  adminSessionLimiter?: RateLimitStore;
  adminMutationLimiter?: RateLimitStore;
  authLimiter?: RateLimitStore;
  authIpLimiter?: RateLimitStore;
  policyLimiter?: RateLimitStore;
  clickDeduplicator?: ClickDedupStore;
  redirectBackend?: RedirectFirestoreBackend;
  fetchPublicRoute?: (shortCodeLower: string) => Promise<PublicRouteRecord | null>;
  recordClick?: (
    route: PublicRouteRecord,
    req: express.Request,
    storedVisitorIp: string,
  ) => Promise<void>;
  linksRouterOverrides?: Partial<LinksRouterOptions>;
  adminRouterOverrides?: Partial<AdminRouterOptions>;
}

function buildRateLimitStore(
  redisClient: RedisCommandClient | null,
  config: {
    label: string;
    keyPrefix: string;
    maxRequests: number;
    windowMs: number;
  },
): RateLimitStore {
  const local = new SlidingWindowRateLimiter({
    maxRequests: config.maxRequests,
    windowMs: config.windowMs,
  });
  if (!redisClient) return local;
  const distributed = new RedisSlidingWindowRateLimiter({
    client: redisClient,
    keyPrefix: config.keyPrefix,
    maxRequests: config.maxRequests,
    windowMs: config.windowMs,
  });
  return new ResilientRateLimitStore(distributed, local, config.label);
}

export function createTinyRouteApp(options: TinyRouteAppOptions = {}) {
  const app = express();
  const isProduction = options.isProduction ?? IS_PROD;
  const frameAncestors = resolveCspFrameAncestors(
    options.cspFrameAncestors ?? process.env.CSP_FRAME_ANCESTORS,
  );
  const appCspHeader = buildAppCspHeader({ isProduction, frameAncestors });
  const trustProxyHops =
    options.trustProxyHops ?? parseTrustProxyHops(process.env.TRUST_PROXY_HOPS);
  const trustCloudflareHeader =
    options.trustCloudflareHeader ?? process.env.TRUST_CF_HEADER === 'true';
  const visitorIpMode =
    options.visitorIpMode ?? parseVisitorIpMode(process.env.VISITOR_IP_MODE);
  const configuredAppUrl = options.appUrl ?? process.env.APP_URL;
  const appHost = extractHost(configuredAppUrl);

  app.disable('x-powered-by');
  app.set('trust proxy', trustProxyHops);

  // Baseline security headers, route-scoped CSP, frame protection, and conditional HSTS
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader(
      'Permissions-Policy',
      'camera=(), microphone=(), geolocation=()',
    );
    res.setHeader('X-DNS-Prefetch-Control', 'off');
    res.setHeader('X-Permitted-Cross-Domain-Policies', 'none');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');

    const forwardedProto = String(req.headers['x-forwarded-proto'] ?? '')
      .split(',')[0]
      .trim()
      .toLowerCase();
    if (isProduction || req.secure || forwardedProto === 'https') {
      res.setHeader(
        'Strict-Transport-Security',
        'max-age=31536000; includeSubDomains',
      );
    }

    if (req.path.startsWith('/api/')) {
      res.setHeader('Content-Security-Policy', API_CSP_HEADER);
      res.setHeader('X-Frame-Options', 'DENY');
    } else if (req.path.startsWith('/r/')) {
      res.setHeader('Content-Security-Policy', REDIRECT_CSP_HEADER);
      res.setHeader('X-Frame-Options', 'DENY');
    } else {
      res.setHeader('Content-Security-Policy', appCspHeader);
      if (frameAncestors === "'none'") {
        res.setHeader('X-Frame-Options', 'DENY');
      }
    }

    next();
  });

  const redisClient: RedisCommandClient | null =
    options.redisClient !== undefined
      ? options.redisClient
      : createUpstashRedisClientFromEnv(process.env);

  const redirectLimiter: RateLimitStore =
    options.redirectLimiter ??
    buildRateLimitStore(redisClient, {
      label: 'redirect',
      keyPrefix: 'tinyroute:rl:redirect',
      maxRequests: 120,
      windowMs: 60 * 1000,
    });

  const adminLimiter: RateLimitStore =
    options.adminLimiter ??
    buildRateLimitStore(redisClient, {
      label: 'admin',
      keyPrefix: 'tinyroute:rl:admin',
      maxRequests: 60,
      windowMs: 60 * 1000,
    });

  const adminSessionLimiter: RateLimitStore =
    options.adminSessionLimiter ??
    buildRateLimitStore(redisClient, {
      label: 'admin-session',
      keyPrefix: 'tinyroute:rl:admin-session',
      maxRequests: 20,
      windowMs: 5 * 60 * 1000,
    });

  const adminMutationLimiter: RateLimitStore =
    options.adminMutationLimiter ??
    buildRateLimitStore(redisClient, {
      label: 'admin-mutation',
      keyPrefix: 'tinyroute:rl:admin-mutation',
      maxRequests: 30,
      windowMs: 5 * 60 * 1000,
    });

  const authIpLimiter: RateLimitStore =
    options.authIpLimiter ??
    buildRateLimitStore(redisClient, {
      label: 'auth-ip',
      keyPrefix: 'tinyroute:rl:auth-ip',
      maxRequests: 25,
      windowMs: 15 * 60 * 1000,
    });

  const authLimiter: RateLimitStore =
    options.authLimiter ??
    buildRateLimitStore(redisClient, {
      label: 'auth-account',
      keyPrefix: 'tinyroute:rl:auth-account',
      maxRequests: 10,
      windowMs: 15 * 60 * 1000,
    });

  const linksPerIpLimiter: RateLimitStore =
    options.linksRouterOverrides?.perIpLimiter ??
    buildRateLimitStore(redisClient, {
      label: 'links-ip',
      keyPrefix: 'tinyroute:rl:links-ip',
      maxRequests: 40,
      windowMs: 10 * 60 * 1000,
    });

  const linksPerUidLimiter: RateLimitStore =
    options.linksRouterOverrides?.perUidLimiter ??
    buildRateLimitStore(redisClient, {
      label: 'links-uid',
      keyPrefix: 'tinyroute:rl:links-uid',
      maxRequests: 20,
      windowMs: 10 * 60 * 1000,
    });

  const localDedup = new ClickDeduplicator({ ttlMs: 5000 });
  const clickDeduplicator: ClickDedupStore =
    options.clickDeduplicator ??
    (redisClient
      ? new ResilientClickDedupStore(
          new RedisClickDeduplicator({
            client: redisClient,
            ttlMs: 5000,
            hmacSecret:
              process.env.CLICK_DEDUP_HMAC_SECRET?.trim() ||
              crypto.randomBytes(32).toString('hex'),
          }),
          localDedup,
        )
      : localDedup);

  const firebaseAdminActive =
    options.enableFirebaseAdmin ?? isFirebaseAdminEnabled(process.env);
  const retentionDays =
    typeof options.visitorIpRetentionDays === 'number'
      ? parseVisitorIpRetentionDays(String(options.visitorIpRetentionDays))
      : parseVisitorIpRetentionDays(process.env.VISITOR_IP_RETENTION_DAYS);

  const adminRuntime = firebaseAdminActive
    ? initFirebaseAdminRuntime({
        projectId: firebaseConfig.projectId,
        firestoreDatabaseId: firebaseConfig.firestoreDatabaseId,
      })
    : null;

  const redirectBackend: RedirectFirestoreBackend =
    options.redirectBackend ??
    (adminRuntime
      ? createAdminRedirectBackendFromRuntime(adminRuntime.db, {
          enableTtl: isFirebaseAdminTtlEnabled(process.env),
          retentionDays,
        })
      : new StarterTierFirestoreBackend({
          docRoot: FIRESTORE_DOC_ROOT,
          apiBase: FIRESTORE_API_BASE,
          apiKey: firebaseConfig.apiKey,
        }));

  const fetchRoute =
    options.fetchPublicRoute ??
    ((codeLower: string) => redirectBackend.fetchPublicRoute(codeLower));

  const recordClick =
    options.recordClick ??
    ((route: PublicRouteRecord, req: express.Request) =>
      recordRealClickWithRetry(redirectBackend, route, req, {
        trustCloudflareHeader,
        visitorIpMode,
      }));

  const policyLimiter: RateLimitStore =
    options.policyLimiter ??
    buildRateLimitStore(redisClient, {
      label: 'policy',
      keyPrefix: 'tinyroute:rl:policy',
      maxRequests: 120,
      windowMs: 60 * 1000,
    });

  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok', service: 'tinyroute' });
  });

  app.get('/api/retention-policy', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const clientIp = parseVisitorIp(req.headers, req.ip, {
      trustCloudflareHeader,
    });
    const rate = await policyLimiter.check(clientIp);
    res.setHeader('RateLimit-Limit', String(rate.limit));
    res.setHeader('RateLimit-Remaining', String(rate.remaining));
    if (!rate.allowed) {
      res.setHeader('Retry-After', String(rate.retryAfterSeconds));
      return res.status(429).json({
        error: `Too many requests. Please wait ${rate.retryAfterSeconds}s and try again.`,
      });
    }
    const visitorIpRetentionDays =
      typeof options.visitorIpRetentionDays === 'number'
        ? parseVisitorIpRetentionDays(String(options.visitorIpRetentionDays))
        : parseVisitorIpRetentionDays(process.env.VISITOR_IP_RETENTION_DAYS);
    return res.json({ visitorIpRetentionDays });
  });

  // Server-side rate limiting for login, signup, and password-reset flows
  // Hashes any supplied email immediately so raw email addresses are never stored in memory/Redis
  const authJsonParser = express.json({ limit: '4kb' });
  app.post('/api/auth/check-rate-limit', authJsonParser, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const clientIp = parseVisitorIp(req.headers, req.ip, {
      trustCloudflareHeader,
    });
    const ipRate = await authIpLimiter.check(clientIp);
    if (!ipRate.allowed) {
      res.setHeader('RateLimit-Limit', String(ipRate.limit));
      res.setHeader('RateLimit-Remaining', '0');
      res.setHeader('Retry-After', String(ipRate.retryAfterSeconds));
      return res.status(429).json({
        error: `Too many authentication attempts. Please wait ${ipRate.retryAfterSeconds}s and try again.`,
      });
    }

    const rawAction = String(req.body?.action ?? 'login').trim().toLowerCase();
    const action =
      rawAction === 'signup' || rawAction === 'forgot' ? rawAction : 'login';
    const rawEmail =
      typeof req.body?.email === 'string'
        ? req.body.email.trim().toLowerCase().slice(0, 320)
        : '';
    const emailHash = rawEmail
      ? crypto.createHash('sha256').update(rawEmail).digest('base64url').slice(0, 24)
      : 'anon';

    const accountRate = await authLimiter.check(`${action}:${clientIp}:${emailHash}`);
    res.setHeader('RateLimit-Limit', String(accountRate.limit));
    res.setHeader('RateLimit-Remaining', String(accountRate.remaining));
    if (!accountRate.allowed) {
      res.setHeader('Retry-After', String(accountRate.retryAfterSeconds));
      return res.status(429).json({
        error: `Too many ${action === 'forgot' ? 'password reset' : action} attempts. Please wait ${accountRate.retryAfterSeconds}s and try again.`,
      });
    }

    return res.json({ allowed: true });
  });

  // Server-validated, rate-limited short link creation and editing API
  const adminLinksOps = adminRuntime
    ? createAdminLinksOperations(adminRuntime.db)
    : {};
  app.use(
    '/api/links',
    createLinksRouter({
      projectId: firebaseConfig.projectId,
      docRoot: FIRESTORE_DOC_ROOT,
      apiBase: FIRESTORE_API_BASE,
      apiKey: firebaseConfig.apiKey,
      trustCloudflareHeader,
      appUrl: configuredAppUrl,
      perIpLimiter: linksPerIpLimiter,
      perUidLimiter: linksPerUidLimiter,
      ...adminLinksOps,
      ...options.linksRouterOverrides,
    }),
  );

  // Protected Admin Panel API with per-IP rate limiting + Firebase ID token + ADMIN_UIDS + Firestore /adminRoles
  app.use('/api/admin', async (req, res, next) => {
    const clientIp = parseVisitorIp(req.headers, req.ip, {
      trustCloudflareHeader,
    });
    const rate = await adminLimiter.check(clientIp);
    res.setHeader('RateLimit-Limit', String(rate.limit));
    res.setHeader('RateLimit-Remaining', String(rate.remaining));
    if (!rate.allowed) {
      res.setHeader('Retry-After', String(rate.retryAfterSeconds));
      return res.status(429).json({
        error: `Too many administrative requests. Please wait ${rate.retryAfterSeconds}s and try again.`,
      });
    }
    return next();
  });

  app.use(
    '/api/admin',
    createAdminRouter({
      projectId: firebaseConfig.projectId,
      docRoot: FIRESTORE_DOC_ROOT,
      apiBase: FIRESTORE_API_BASE,
      apiKey: firebaseConfig.apiKey,
      trustCloudflareHeader,
      firebaseAdminEnabled: firebaseAdminActive,
      sessionLimiter: adminSessionLimiter,
      mutationLimiter: adminMutationLimiter,
      ...(adminRuntime
        ? { deleteAuthUser: createAdminAuthDeletionHandler(adminRuntime.auth) }
        : {}),
      ...options.adminRouterOverrides,
    }),
  );

  // Public short URL redirect endpoint with rate limiting, URL safety validation,
  // non-blocking analytics recording, privacy-preserving IP masking, and duplicate/prefetch suppression
  app.get('/r/:shortCode', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    const rawCode = String(req.params.shortCode ?? '').trim();

    const clientIp = parseVisitorIp(req.headers, req.ip, {
      trustCloudflareHeader,
    });
    const rate = await redirectLimiter.check(clientIp);
    res.setHeader('RateLimit-Limit', String(rate.limit));
    res.setHeader('RateLimit-Remaining', String(rate.remaining));
    if (!rate.allowed) {
      res.setHeader('Retry-After', String(rate.retryAfterSeconds));
      return res
        .status(429)
        .type('html')
        .send(
          renderStatusHtml(
            'Too many requests',
            `You are requesting links too quickly. Please wait ${rate.retryAfterSeconds} seconds before trying again for`,
            rawCode,
          ),
        );
    }

    if (!SHORT_CODE_REGEX.test(rawCode)) {
      return res
        .status(404)
        .type('html')
        .send(
          renderStatusHtml(
            'Short link not found',
            'This short code is invalid or no longer exists.',
            rawCode.slice(0, 32),
          ),
        );
    }

    try {
      const route = await fetchRoute(rawCode.toLowerCase());
      if (!route) {
        return res
          .status(404)
          .type('html')
          .send(
            renderStatusHtml(
              'Short link not found',
              'We could not find an active destination for',
              rawCode,
            ),
          );
      }

      if (!route.isActive) {
        return res
          .status(410)
          .type('html')
          .send(
            renderStatusHtml(
              'Link is paused',
              'The owner or platform administrator has deactivated this short link:',
              route.shortCode,
            ),
          );
      }

      const reqHost = req.get('host')?.toLowerCase();
      const disallowedHosts = [reqHost, appHost].filter(
        (h): h is string => Boolean(h),
      );
      const targetCheck = validateRedirectTarget(
        route.originalUrl,
        disallowedHosts,
      );
      if (!targetCheck.valid || !targetCheck.normalized) {
        return res
          .status(400)
          .type('html')
          .send(
            renderStatusHtml(
              'Invalid destination',
              'The destination URL for this link is not a permitted public HTTP or HTTPS address.',
              route.shortCode,
            ),
          );
      }

      // Issue redirect immediately for low latency; record analytics asynchronously
      const shouldRecord = await clickDeduplicator.shouldRecordClick({
        ip: clientIp,
        userAgent: String(req.headers['user-agent'] ?? ''),
        shortCodeLower: route.shortCodeLower,
        method: req.method,
        headers: req.headers,
      });

      if (shouldRecord) {
        const storedVisitorIp = maskVisitorIp(clientIp, visitorIpMode);
        void Promise.resolve(recordClick(route, req, storedVisitorIp)).catch(
          (analyticsError) => {
            console.error('Click analytics recording error:', analyticsError);
          },
        );
      }

      return res.redirect(302, targetCheck.normalized);
    } catch (error) {
      console.error('Redirect lookup error:', error);
      return res
        .status(503)
        .type('html')
        .send(
          renderStatusHtml(
            'Unable to resolve link',
            'TinyRoute could not reach the routing database. Please try again shortly.',
            rawCode,
          ),
        );
    }
  });

  // Explicit JSON 404 for unknown /api/* endpoints so they never fall through to SPA HTML
  app.all('/api/*', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    return res.status(404).json({ error: 'API endpoint not found.' });
  });

  // Safe JSON error handler for malformed JSON bodies or unexpected API errors
  app.use(
    (
      err: Error & { status?: number; type?: string },
      req: express.Request,
      res: express.Response,
      next: express.NextFunction,
    ) => {
      if (res.headersSent) {
        return next(err);
      }
      if (err.type === 'entity.parse.failed') {
        return res.status(400).json({ error: 'Malformed JSON request body.' });
      }
      if (err.type === 'entity.too.large') {
        return res.status(413).json({ error: 'Request payload is too large.' });
      }
      console.error('Unhandled server error:', err.message);
      if (req.path.startsWith('/api/')) {
        return res
          .status(500)
          .json({ error: 'An unexpected server error occurred.' });
      }
      return res
        .status(500)
        .type('html')
        .send(
          renderStatusHtml(
            'Something went wrong',
            'TinyRoute encountered an unexpected error processing your request.',
            '',
          ),
        );
    },
  );

  return app;
}

async function startServer() {
  const app = createTinyRouteApp();

  if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`TinyRoute server listening on http://0.0.0.0:${PORT}`);
  });
}

const isEntryPoint =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === path.resolve(__filename);

if (isEntryPoint) {
  void startServer();
}
