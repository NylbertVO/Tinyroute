import crypto from 'node:crypto';
import type { IncomingHttpHeaders } from 'node:http';

export interface RateLimitResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  retryAfterSeconds: number;
}

export interface RateLimiterOptions {
  maxRequests: number;
  windowMs: number;
  maxTrackedKeys?: number;
}

/**
 * Storage-agnostic rate limiter contract compatible with both the default
 * single-instance in-memory limiter and a future multi-instance Redis store.
 */
export interface RateLimitStore {
  check(rawKey: string, nowMs?: number): RateLimitResult | Promise<RateLimitResult>;
  clear?(): void | Promise<void>;
}

/**
 * Storage-agnostic click deduplication contract compatible with both the
 * default in-memory HMAC store and a future multi-instance Redis store.
 */
export interface ClickDedupStore {
  shouldRecordClick(input: ClickDedupInput): boolean | Promise<boolean>;
  clear?(): void | Promise<void>;
}

export function normalizeRateLimitKey(rawKey: string): string {
  const cleaned = rawKey.trim().toLowerCase().replace(/^::ffff:/, '');
  if (!cleaned) return 'unknown';
  if (cleaned.length <= 128) return cleaned;
  return `h:${crypto.createHash('sha256').update(cleaned).digest('base64url')}`;
}

/**
 * Bounded in-memory sliding-window rate limiter.
 * - Normalizes keys (trim, lowercase, strips ::ffff:) to prevent bucket-splitting bypasses.
 * - Prunes expired buckets before eviction so attackers rotating keys cannot easily
 *   evict active rate-limited buckets.
 * - Refreshes insertion order even on blocked attempts so actively throttled clients
 *   remain pinned in the map for the duration of their window.
 */
export class SlidingWindowRateLimiter implements RateLimitStore {
  private readonly maxRequests: number;
  private readonly windowMs: number;
  private readonly maxTrackedKeys: number;
  private readonly buckets = new Map<string, number[]>();
  private lastPruneAt = 0;

  constructor(options: RateLimiterOptions) {
    this.maxRequests = Math.max(1, Math.floor(options.maxRequests));
    this.windowMs = Math.max(1000, Math.floor(options.windowMs));
    this.maxTrackedKeys = Math.max(100, options.maxTrackedKeys ?? 10_000);
  }

  check(rawKey: string, nowMs: number = Date.now()): RateLimitResult {
    const key = normalizeRateLimitKey(rawKey);
    const cutoff = nowMs - this.windowMs;

    if (nowMs - this.lastPruneAt >= this.windowMs) {
      this.prune(cutoff);
      this.lastPruneAt = nowMs;
    }

    const existing = this.buckets.get(key) ?? [];
    const active = existing.filter((ts) => ts > cutoff);

    if (active.length >= this.maxRequests) {
      // Refresh LRU order on blocked hits so throttled keys cannot be flushed early
      this.buckets.delete(key);
      this.buckets.set(key, active);
      const oldestActive = active[0] ?? nowMs;
      const retryAfterMs = Math.max(1000, oldestActive + this.windowMs - nowMs);
      return {
        allowed: false,
        limit: this.maxRequests,
        remaining: 0,
        retryAfterSeconds: Math.ceil(retryAfterMs / 1000),
      };
    }

    active.push(nowMs);
    this.buckets.delete(key);
    this.buckets.set(key, active);

    if (this.buckets.size > this.maxTrackedKeys) {
      this.prune(cutoff);
      this.lastPruneAt = nowMs;
      while (this.buckets.size > this.maxTrackedKeys) {
        const evictKey = this.findEvictableKey();
        if (evictKey === undefined) break;
        this.buckets.delete(evictKey);
      }
    }

    return {
      allowed: true,
      limit: this.maxRequests,
      remaining: Math.max(0, this.maxRequests - active.length),
      retryAfterSeconds: 0,
    };
  }

  /**
   * Prefers evicting the oldest non-blocked bucket so key-flooding attacks
   * cannot evict actively throttled offenders.
   */
  private findEvictableKey(): string | undefined {
    let fallback: string | undefined;
    for (const [candidate, timestamps] of this.buckets.entries()) {
      if (fallback === undefined) fallback = candidate;
      if (timestamps.length < this.maxRequests) {
        return candidate;
      }
    }
    return fallback;
  }

  private prune(cutoff: number): void {
    for (const [key, timestamps] of this.buckets.entries()) {
      const active = timestamps.filter((ts) => ts > cutoff);
      if (active.length === 0) {
        this.buckets.delete(key);
      } else {
        this.buckets.set(key, active);
      }
    }
  }

  get trackedKeyCount(): number {
    return this.buckets.size;
  }

  clear(): void {
    this.buckets.clear();
  }
}

export interface ClickDedupInput {
  ip: string;
  userAgent: string;
  shortCodeLower: string;
  method: string;
  headers: IncomingHttpHeaders;
  nowMs?: number;
}

/**
 * Suppresses non-navigation requests (HEAD, browser prefetch/prerender) and
 * rapid duplicate clicks within a short TTL window. Uses a per-process HMAC
 * key so raw visitor IP addresses are never retained in memory.
 */
export class ClickDeduplicator implements ClickDedupStore {
  private readonly ttlMs: number;
  private readonly maxEntries: number;
  private readonly hmacKey: Buffer;
  private readonly seen = new Map<string, number>();
  private lastPruneAt = 0;

  constructor(options?: { ttlMs?: number; maxEntries?: number; hmacSecret?: string }) {
    this.ttlMs = Math.max(500, options?.ttlMs ?? 5000);
    this.maxEntries = Math.max(100, options?.maxEntries ?? 20_000);
    this.hmacKey = options?.hmacSecret
      ? crypto.createHash('sha256').update(options.hmacSecret).digest()
      : crypto.randomBytes(32);
  }

  shouldRecordClick(input: ClickDedupInput): boolean {
    if (input.method.toUpperCase() !== 'GET') {
      return false;
    }

    if (isPrefetchRequest(input.headers)) {
      return false;
    }

    const nowMs = input.nowMs ?? Date.now();
    if (nowMs - this.lastPruneAt >= this.ttlMs * 2) {
      this.prune(nowMs);
      this.lastPruneAt = nowMs;
    }

    const normalizedIp = normalizeRateLimitKey(input.ip);
    const normalizedUa = input.userAgent.trim().toLowerCase().slice(0, 200);
    const fingerprint = crypto
      .createHmac('sha256', this.hmacKey)
      .update(`${normalizedIp}|${normalizedUa}|${input.shortCodeLower.toLowerCase()}`)
      .digest('base64url');

    const expiresAt = this.seen.get(fingerprint);
    if (expiresAt !== undefined && expiresAt > nowMs) {
      return false;
    }

    this.seen.delete(fingerprint);
    this.seen.set(fingerprint, nowMs + this.ttlMs);

    if (this.seen.size > this.maxEntries) {
      this.prune(nowMs);
      this.lastPruneAt = nowMs;
      while (this.seen.size > this.maxEntries) {
        const oldestKey = this.seen.keys().next().value;
        if (oldestKey === undefined) break;
        this.seen.delete(oldestKey);
      }
    }

    return true;
  }

  private prune(nowMs: number): void {
    for (const [key, exp] of this.seen.entries()) {
      if (exp <= nowMs) {
        this.seen.delete(key);
      }
    }
  }

  get trackedEntryCount(): number {
    return this.seen.size;
  }

  clear(): void {
    this.seen.clear();
  }
}

/**
 * Minimal Redis client command subset (compatible with `ioredis` / `node-redis`)
 * so TinyRoute can switch to multi-instance Redis rate limiting and click
 * deduplication without rewriting route handlers or adding paid packages now.
 */
export interface RedisCommandClient {
  eval(script: string, numKeys: number, ...args: Array<string | number>): Promise<unknown>;
  set(
    key: string,
    value: string,
    mode: 'PX',
    ttlMs: number,
    condition: 'NX',
  ): Promise<string | null>;
}

const SLIDING_WINDOW_LUA = `
local key = KEYS[1]
local now = tonumber(ARGV[1])
local window = tonumber(ARGV[2])
local limit = tonumber(ARGV[3])
local member = ARGV[4]
local cutoff = now - window

redis.call('ZREMRANGEBYSCORE', key, '-inf', cutoff)
local count = redis.call('ZCARD', key)
if count >= limit then
  local oldest = redis.call('ZRANGE', key, 0, 0, 'WITHSCORES')
  local oldestScore = tonumber(oldest[2]) or now
  local retryMs = math.max(1000, (oldestScore + window) - now)
  return {0, 0, math.ceil(retryMs / 1000)}
end

redis.call('ZADD', key, now, member)
redis.call('PEXPIRE', key, window)
return {1, math.max(0, limit - (count + 1)), 0}
`;

export class RedisSlidingWindowRateLimiter implements RateLimitStore {
  private readonly client: RedisCommandClient;
  private readonly keyPrefix: string;
  private readonly maxRequests: number;
  private readonly windowMs: number;

  constructor(options: {
    client: RedisCommandClient;
    keyPrefix: string;
    maxRequests: number;
    windowMs: number;
  }) {
    this.client = options.client;
    this.keyPrefix = options.keyPrefix;
    this.maxRequests = Math.max(1, Math.floor(options.maxRequests));
    this.windowMs = Math.max(1000, Math.floor(options.windowMs));
  }

  async check(rawKey: string, nowMs: number = Date.now()): Promise<RateLimitResult> {
    const redisKey = `${this.keyPrefix}:${normalizeRateLimitKey(rawKey)}`;
    const member = `${nowMs}:${crypto.randomBytes(6).toString('hex')}`;
    const result = (await this.client.eval(
      SLIDING_WINDOW_LUA,
      1,
      redisKey,
      nowMs,
      this.windowMs,
      this.maxRequests,
      member,
    )) as [number, number, number];

    return {
      allowed: result[0] === 1,
      limit: this.maxRequests,
      remaining: Number(result[1] ?? 0),
      retryAfterSeconds: Number(result[2] ?? 0),
    };
  }
}

export class RedisClickDeduplicator implements ClickDedupStore {
  private readonly client: RedisCommandClient;
  private readonly keyPrefix: string;
  private readonly ttlMs: number;
  private readonly hmacKey: Buffer;

  constructor(options: {
    client: RedisCommandClient;
    keyPrefix?: string;
    ttlMs?: number;
    hmacSecret: string;
  }) {
    this.client = options.client;
    this.keyPrefix = options.keyPrefix ?? 'tinyroute:clickdedup';
    this.ttlMs = Math.max(500, options.ttlMs ?? 5000);
    this.hmacKey = crypto.createHash('sha256').update(options.hmacSecret).digest();
  }

  async shouldRecordClick(input: ClickDedupInput): Promise<boolean> {
    if (input.method.toUpperCase() !== 'GET') return false;
    if (isPrefetchRequest(input.headers)) return false;

    const normalizedIp = normalizeRateLimitKey(input.ip);
    const normalizedUa = input.userAgent.trim().toLowerCase().slice(0, 200);
    const fingerprint = crypto
      .createHmac('sha256', this.hmacKey)
      .update(`${normalizedIp}|${normalizedUa}|${input.shortCodeLower.toLowerCase()}`)
      .digest('base64url');

    const res = await this.client.set(
      `${this.keyPrefix}:${fingerprint}`,
      '1',
      'PX',
      this.ttlMs,
      'NX',
    );
    return res === 'OK';
  }
}

/**
 * Zero-dependency Upstash Redis REST adapter implementing `RedisCommandClient`.
 * Enables shared multi-instance rate limiting and click deduplication when
 * `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` are configured.
 */
export class UpstashRedisCommandClient implements RedisCommandClient {
  private readonly baseUrl: string;
  private readonly token: string;
  private readonly fetchImpl: typeof fetch;

  constructor(options: {
    url: string;
    token: string;
    fetchImpl?: typeof fetch;
  }) {
    this.baseUrl = options.url.replace(/\/+$/, '');
    this.token = options.token;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
  }

  private async runCommand(command: Array<string | number>): Promise<unknown> {
    const res = await this.fetchImpl(this.baseUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(command.map((arg) => String(arg))),
      signal: AbortSignal.timeout(3_000),
    });

    if (!res.ok) {
      throw new Error(`Upstash Redis HTTP ${res.status}`);
    }

    const body = (await res.json()) as { result?: unknown; error?: string };
    if (body.error) {
      throw new Error(`Upstash Redis error: ${body.error}`);
    }
    return body.result;
  }

  async eval(
    script: string,
    numKeys: number,
    ...args: Array<string | number>
  ): Promise<unknown> {
    return this.runCommand(['EVAL', script, numKeys, ...args]);
  }

  async set(
    key: string,
    value: string,
    mode: 'PX',
    ttlMs: number,
    condition: 'NX',
  ): Promise<string | null> {
    const result = await this.runCommand([
      'SET',
      key,
      value,
      mode,
      ttlMs,
      condition,
    ]);
    return typeof result === 'string' ? result : null;
  }
}

export function createUpstashRedisClientFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): UpstashRedisCommandClient | null {
  const rawUrl = env.UPSTASH_REDIS_REST_URL?.trim();
  const token = env.UPSTASH_REDIS_REST_TOKEN?.trim();
  if (!rawUrl || !token) return null;

  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') {
      console.error(
        'Ignoring UPSTASH_REDIS_REST_URL: distributed Redis REST endpoint must use https://.',
      );
      return null;
    }
  } catch {
    console.error('Ignoring invalid UPSTASH_REDIS_REST_URL configuration.');
    return null;
  }

  return new UpstashRedisCommandClient({ url: rawUrl, token });
}

/**
 * Wraps a distributed RateLimitStore with a bounded in-memory fallback so a
 * transient Redis outage degrades safely to per-instance throttling rather than
 * dropping legitimate redirects or API requests.
 */
export class ResilientRateLimitStore implements RateLimitStore {
  private readonly primary: RateLimitStore;
  private readonly fallback: RateLimitStore;
  private readonly label: string;

  constructor(
    primary: RateLimitStore,
    fallback: RateLimitStore,
    label: string,
  ) {
    this.primary = primary;
    this.fallback = fallback;
    this.label = label;
  }

  async check(rawKey: string, nowMs?: number): Promise<RateLimitResult> {
    try {
      return await this.primary.check(rawKey, nowMs);
    } catch (error) {
      console.error(
        `Distributed rate limiter "${this.label}" unavailable, using local fallback:`,
        error instanceof Error ? error.message : String(error),
      );
      return this.fallback.check(rawKey, nowMs);
    }
  }
}

export class ResilientClickDedupStore implements ClickDedupStore {
  private readonly primary: ClickDedupStore;
  private readonly fallback: ClickDedupStore;

  constructor(primary: ClickDedupStore, fallback: ClickDedupStore) {
    this.primary = primary;
    this.fallback = fallback;
  }

  async shouldRecordClick(input: ClickDedupInput): Promise<boolean> {
    try {
      return await this.primary.shouldRecordClick(input);
    } catch (error) {
      console.error(
        'Distributed click deduplicator unavailable, using local fallback:',
        error instanceof Error ? error.message : String(error),
      );
      return this.fallback.shouldRecordClick(input);
    }
  }
}

function headerToLowerString(value: string | string[] | undefined): string {
  if (!value) return '';
  return (Array.isArray(value) ? value.join(',') : value).toLowerCase();
}

export function isPrefetchRequest(headers: IncomingHttpHeaders): boolean {
  const purpose = headerToLowerString(headers['purpose']);
  const secPurpose = headerToLowerString(headers['sec-purpose']);
  const secFetchPurpose = headerToLowerString(headers['sec-fetch-purpose']);
  const xPurpose = headerToLowerString(headers['x-purpose']);
  const moz = headerToLowerString(headers['x-moz']);

  return (
    purpose.includes('prefetch') ||
    purpose.includes('preview') ||
    secPurpose.includes('prefetch') ||
    secPurpose.includes('prerender') ||
    secFetchPurpose.includes('prefetch') ||
    xPurpose.includes('preview') ||
    xPurpose.includes('instant') ||
    moz.includes('prefetch')
  );
}
