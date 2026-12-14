import type {
  AnalyticsSummary,
  BreakdownItem,
  BrowserCategory,
  ClickEvent,
  DeviceCategory,
  OsCategory,
  ShortLink,
  TimeSeriesPoint,
} from '../types/link';
import type { RegistrationSeriesPoint } from '../types/admin';

export interface ParsedUserAgent {
  device: DeviceCategory;
  browser: BrowserCategory;
  os: OsCategory;
}

/**
 * Privacy-preserving User-Agent classifier returning broad categories only.
 */
export function parseUserAgent(uaRaw: string | undefined): ParsedUserAgent {
  const ua = (uaRaw ?? '').trim();
  if (!ua) {
    return { device: 'Unknown', browser: 'Unknown', os: 'Unknown' };
  }

  let device: DeviceCategory = 'Desktop';
  if (/bot|crawl|spider|slurp|facebookexternalhit|preview|curl|wget/i.test(ua)) {
    device = 'Bot';
  } else if (/ipad|tablet|playbook|silk|(android(?!.*mobi))/i.test(ua)) {
    device = 'Tablet';
  } else if (
    /mobile|iphone|ipod|android.*mobile|blackberry|iemobile|opera mini/i.test(ua)
  ) {
    device = 'Mobile';
  }

  let browser: BrowserCategory = 'Other';
  if (/edg\//i.test(ua)) {
    browser = 'Edge';
  } else if (/firefox|fxios/i.test(ua)) {
    browser = 'Firefox';
  } else if (/chrome|crios/i.test(ua) && !/edg\//i.test(ua)) {
    browser = 'Chrome';
  } else if (/safari/i.test(ua) && !/chrome|crios|android/i.test(ua)) {
    browser = 'Safari';
  }

  let os: OsCategory = 'Other';
  if (/iphone|ipad|ipod/i.test(ua)) {
    os = 'iOS';
  } else if (/android/i.test(ua)) {
    os = 'Android';
  } else if (/windows/i.test(ua)) {
    os = 'Windows';
  } else if (/mac os x|macintosh/i.test(ua)) {
    os = 'macOS';
  } else if (/linux/i.test(ua)) {
    os = 'Linux';
  }

  return { device, browser, os };
}

/**
 * Extracts a clean referring hostname without query strings or paths,
 * or returns 'Direct' when no valid HTTP referrer is supplied.
 */
export function parseReferrerHeader(referer: string | undefined): string {
  if (!referer) return 'Direct';
  try {
    const parsed = new URL(referer);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return 'Direct';
    }
    const host = parsed.hostname.replace(/^www\./, '').slice(0, 250);
    return host || 'Direct';
  } catch {
    return 'Direct';
  }
}

/**
 * Reads country code strictly from trusted edge/hosting headers when provided.
 * Never performs raw-IP lookup or fabricates location data.
 */
export function parseCountryHeader(
  headers: Record<string, string | string[] | undefined>,
): string {
  const candidates = [
    headers['x-appengine-country'],
    headers['cf-ipcountry'],
    headers['x-vercel-ip-country'],
    headers['x-country-code'],
  ];

  for (const raw of candidates) {
    const val = Array.isArray(raw) ? raw[0] : raw;
    if (val && /^[A-Z]{2}$/i.test(val.trim()) && val.trim().toUpperCase() !== 'ZZ' && val.trim().toUpperCase() !== 'XX') {
      return val.trim().toUpperCase();
    }
  }

  return 'Unavailable';
}

export type VisitorIpMode = 'masked' | 'full' | 'none';

export function parseVisitorIpMode(raw: string | undefined): VisitorIpMode {
  const normalized = (raw ?? '').trim().toLowerCase();
  if (normalized === 'full') return 'full';
  if (normalized === 'none') return 'none';
  return 'masked';
}

export function parseVisitorIpRetentionDays(raw: string | undefined): number {
  const trimmed = (raw ?? '').trim();
  if (!trimmed || !/^\d+$/.test(trimmed)) return 90;
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isFinite(parsed) || parsed < 1) return 90;
  return Math.min(parsed, 365);
}

const MS_PER_DAY = 24 * 60 * 60 * 1000;

/**
 * Computes the UTC ISO-8601 expiry timestamp for a click record given a
 * retention period in days (clamped to 1..365). Ready for Firestore TTL
 * once running on a billing-enabled (Blaze) project with TTL-compatible rules.
 */
export function computeClickExpiresAt(
  clickedAt: Date | string,
  retentionDays: number,
): string {
  const baseDate = clickedAt instanceof Date ? clickedAt : new Date(clickedAt);
  const baseMs = Number.isNaN(baseDate.getTime()) ? Date.now() : baseDate.getTime();
  const safeDays =
    Number.isFinite(retentionDays) && retentionDays >= 1
      ? Math.min(Math.floor(retentionDays), 365)
      : 90;
  return new Date(baseMs + safeDays * MS_PER_DAY).toISOString();
}

/**
 * Returns true if the click timestamp is older than the configured visitor IP
 * retention window. Invalid timestamps are treated as not expired so callers
 * do not corrupt unexpected records silently.
 */
export function isVisitorIpExpired(
  clickedAt: Date | string,
  retentionDays: number,
  now: Date = new Date(),
): boolean {
  const baseDate = clickedAt instanceof Date ? clickedAt : new Date(clickedAt);
  if (Number.isNaN(baseDate.getTime())) return false;
  const expiresMs = new Date(computeClickExpiresAt(baseDate, retentionDays)).getTime();
  return now.getTime() >= expiresMs;
}

/**
 * Redacts a visitor IP at read time once the click record exceeds the
 * configured retention window, while keeping non-IP analytics intact.
 */
export function redactExpiredVisitorIp(
  visitorIp: string | undefined,
  clickedAt: Date | string,
  retentionDays: number,
  now: Date = new Date(),
): string {
  if (!visitorIp || visitorIp === 'Unavailable' || visitorIp === 'Not recorded') {
    return visitorIp || 'Not recorded';
  }
  if (isVisitorIpExpired(clickedAt, retentionDays, now)) {
    return 'Expired (retention window elapsed)';
  }
  return visitorIp;
}

/**
 * Applies read-time visitor IP retention redaction across owner click records
 * while preserving every non-IP analytics field unchanged.
 */
export function applyOwnerClickRetention(
  clicks: ClickEvent[],
  retentionDays: number,
  now: Date = new Date(),
): ClickEvent[] {
  return clicks.map((click) => ({
    ...click,
    visitorIp: redactExpiredVisitorIp(
      click.visitorIp,
      click.clickedAt,
      retentionDays,
      now,
    ),
  }));
}

/**
 * Masks an IPv4 address to /24 (e.g. 203.0.113.0/24) or an IPv6 address to /48
 * (e.g. 2001:db8:85a3::/48) to reduce stored personal data while keeping
 * network-level analytics and abuse-investigation utility.
 */
export function maskVisitorIp(
  rawIp: string | undefined,
  mode: VisitorIpMode = 'masked',
): string {
  if (mode === 'none') return 'Unavailable';
  const cleaned = (rawIp ?? '').trim().replace(/^::ffff:/i, '').trim();
  if (!cleaned || cleaned === 'Unavailable') return 'Unavailable';
  if (!/^[0-9a-fA-F:.]{2,64}$/.test(cleaned)) return 'Unavailable';

  if (mode === 'full') {
    return cleaned.slice(0, 64);
  }

  // IPv4 masking -> /24 subnet
  const ipv4Parts = cleaned.split('.');
  if (
    ipv4Parts.length === 4 &&
    ipv4Parts.every((p) => /^\d{1,3}$/.test(p) && Number(p) <= 255)
  ) {
    return `${Number(ipv4Parts[0])}.${Number(ipv4Parts[1])}.${Number(ipv4Parts[2])}.0/24`;
  }

  // IPv6 masking -> /48 prefix
  if (cleaned.includes(':')) {
    const doubleParts = cleaned.toLowerCase().split('::');
    if (doubleParts.length > 2) return 'Unavailable';
    const left = doubleParts[0] ? doubleParts[0].split(':') : [];
    const right = doubleParts[1] ? doubleParts[1].split(':') : [];
    if (
      left.some((g) => !/^[0-9a-f]{1,4}$/.test(g)) ||
      right.some((g) => !/^[0-9a-f]{1,4}$/.test(g))
    ) {
      return 'Unavailable';
    }
    let hextets: string[];
    if (doubleParts.length === 1) {
      if (left.length !== 8) return 'Unavailable';
      hextets = left;
    } else {
      const missing = 8 - (left.length + right.length);
      if (missing < 1) return 'Unavailable';
      hextets = [...left, ...Array.from({ length: missing }, () => '0'), ...right];
    }

    const prefix = hextets
      .slice(0, 3)
      .map((g) => Number.parseInt(g, 16).toString(16));
    if (prefix.every((g) => g === '0')) {
      return '::/48';
    }
    return `${prefix.join(':')}::/48`;
  }

  return 'Unavailable';
}

/**
 * Extracts a sanitized visitor IP string from the server's trusted proxy-resolved
 * client IP (`req.ip`). Never trusts arbitrary client-supplied X-Forwarded-For or
 * CF-Connecting-IP headers unless explicitly opted in via `trustCloudflareHeader`.
 * Strips IPv4-mapped IPv6 prefixes (::ffff:) and caps length to 64 characters.
 * Stored strictly in owner-private click subcollections, never exposed publicly.
 */
export function parseVisitorIp(
  headers: Record<string, string | string[] | undefined>,
  trustedReqIp?: string,
  options?: { trustCloudflareHeader?: boolean; mode?: VisitorIpMode },
): string {
  const cfIpRaw = options?.trustCloudflareHeader
    ? headers['cf-connecting-ip']
    : undefined;
  const cfIp = Array.isArray(cfIpRaw) ? cfIpRaw[0] : cfIpRaw;

  const candidate = (cfIp || trustedReqIp || '').trim();
  if (!candidate) return 'Unavailable';

  const normalized = candidate.replace(/^::ffff:/i, '').trim();
  // Allow only valid IPv4/IPv6 characters to prevent header injection
  if (!/^[0-9a-fA-F:.]{2,64}$/.test(normalized)) {
    return 'Unavailable';
  }
  const sanitized = normalized.slice(0, 64);
  if (options?.mode) {
    return maskVisitorIp(sanitized, options.mode);
  }
  return sanitized;
}

function toUtcDateKey(date: Date): string {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function toLocalDateKey(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function buildBreakdown(values: string[]): BreakdownItem[] {
  const total = values.length;
  if (total === 0) return [];

  const counts = new Map<string, number>();
  for (const val of values) {
    const key = val || 'Unknown';
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }

  return Array.from(counts.entries())
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([label, count]) => ({
      label,
      count,
      percentage: Math.round((count / total) * 100),
    }));
}

/**
 * Computes real analytics summaries from saved links and recorded ClickEvents.
 * Never fabricates clicks or metrics.
 */
export function computeAnalyticsSummary(
  links: ShortLink[],
  clicks: ClickEvent[],
  days = 14,
  now: Date = new Date(),
): AnalyticsSummary {
  const totalLinks = links.length;
  const activeLinks = links.filter((l) => l.isActive).length;
  const totalClicks = links.reduce((sum, l) => sum + (l.totalClicks ?? 0), 0);

  const todayKey = toLocalDateKey(now);
  let clicksToday = 0;

  // Build trailing N-day calendar buckets
  const bucketCounts = new Map<string, number>();
  const seriesOrder: { dateKey: string; label: string }[] = [];
  const labelFmt = new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
  });

  for (let offset = days - 1; offset >= 0; offset--) {
    const dayDate = new Date(now);
    dayDate.setHours(0, 0, 0, 0);
    dayDate.setDate(dayDate.getDate() - offset);
    const key = toLocalDateKey(dayDate);
    bucketCounts.set(key, 0);
    seriesOrder.push({ dateKey: key, label: labelFmt.format(dayDate) });
  }

  const sortedClicks = [...clicks].sort(
    (a, b) => new Date(b.clickedAt).getTime() - new Date(a.clickedAt).getTime(),
  );

  for (const click of sortedClicks) {
    const dt = new Date(click.clickedAt);
    if (Number.isNaN(dt.getTime())) continue;
    const key = toLocalDateKey(dt);
    if (key === todayKey) {
      clicksToday += 1;
    }
    if (bucketCounts.has(key)) {
      bucketCounts.set(key, (bucketCounts.get(key) ?? 0) + 1);
    }
  }

  const clicksOverTime: TimeSeriesPoint[] = seriesOrder.map((entry) => ({
    dateKey: entry.dateKey,
    label: entry.label,
    clicks: bucketCounts.get(entry.dateKey) ?? 0,
  }));

  const topLinks = [...links]
    .sort((a, b) => {
      if (b.totalClicks !== a.totalClicks) {
        return b.totalClicks - a.totalClicks;
      }
      return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
    })
    .slice(0, 5);

  return {
    totalLinks,
    activeLinks,
    totalClicks,
    clicksToday,
    clicksOverTime,
    topLinks,
    recentClicks: sortedClicks.slice(0, 20),
    devices: buildBreakdown(sortedClicks.map((c) => c.device)),
    browsers: buildBreakdown(sortedClicks.map((c) => c.browser)),
    operatingSystems: buildBreakdown(sortedClicks.map((c) => c.os)),
    referrers: buildBreakdown(sortedClicks.map((c) => c.referrer)),
    countries: buildBreakdown(sortedClicks.map((c) => c.country)),
  };
}

/**
 * Builds a trailing N-day calendar series of actual user registrations.
 */
export function computeRegistrationSeries(
  createdAtTimestamps: string[],
  days = 14,
  now: Date = new Date(),
): RegistrationSeriesPoint[] {
  const bucketCounts = new Map<string, number>();
  const seriesOrder: { dateKey: string; label: string }[] = [];
  const labelFmt = new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
  });

  for (let offset = days - 1; offset >= 0; offset--) {
    const dayDate = new Date(now);
    dayDate.setHours(0, 0, 0, 0);
    dayDate.setDate(dayDate.getDate() - offset);
    const key = toLocalDateKey(dayDate);
    bucketCounts.set(key, 0);
    seriesOrder.push({ dateKey: key, label: labelFmt.format(dayDate) });
  }

  for (const iso of createdAtTimestamps) {
    const dt = new Date(iso);
    if (Number.isNaN(dt.getTime())) continue;
    const key = toLocalDateKey(dt);
    if (bucketCounts.has(key)) {
      bucketCounts.set(key, (bucketCounts.get(key) ?? 0) + 1);
    }
  }

  return seriesOrder.map((entry) => ({
    dateKey: entry.dateKey,
    label: entry.label,
    registrations: bucketCounts.get(entry.dateKey) ?? 0,
  }));
}

export { toUtcDateKey };
