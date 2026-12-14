import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ClickDeduplicator,
  RedisClickDeduplicator,
  RedisSlidingWindowRateLimiter,
  ResilientRateLimitStore,
  SlidingWindowRateLimiter,
  UpstashRedisCommandClient,
  createUpstashRedisClientFromEnv,
  isPrefetchRequest,
  normalizeRateLimitKey,
} from './rateLimiter.ts';
import { parseTrustProxyHops } from '../server.ts';

test('SlidingWindowRateLimiter enforces request limits and resets after window expires', () => {
  const limiter = new SlidingWindowRateLimiter({
    maxRequests: 3,
    windowMs: 10_000,
  });

  const t0 = 1_700_000_000_000;
  assert.equal(limiter.check('198.51.100.1', t0).allowed, true);
  assert.equal(limiter.check('198.51.100.1', t0 + 100).allowed, true);
  assert.equal(limiter.check('198.51.100.1', t0 + 200).allowed, true);

  const blocked = limiter.check('198.51.100.1', t0 + 300);
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.remaining, 0);
  assert.ok(blocked.retryAfterSeconds >= 9 && blocked.retryAfterSeconds <= 10);

  // Separate client key is unaffected
  assert.equal(limiter.check('198.51.100.2', t0 + 300).allowed, true);

  // After sliding window passes, requests succeed again
  assert.equal(limiter.check('198.51.100.1', t0 + 10_001).allowed, true);
});

test('SlidingWindowRateLimiter normalizes keys and resists bucket-eviction bypass attacks', () => {
  assert.equal(normalizeRateLimitKey('::ffff:203.0.113.5'), '203.0.113.5');
  assert.equal(normalizeRateLimitKey('  203.0.113.5  '), '203.0.113.5');

  const limiter = new SlidingWindowRateLimiter({
    maxRequests: 2,
    windowMs: 10_000,
    maxTrackedKeys: 100,
  });
  const t0 = 1_700_000_000_000;

  // Same client presenting IPv4 and IPv4-mapped IPv6 shares one bucket
  assert.equal(limiter.check('203.0.113.5', t0).allowed, true);
  assert.equal(limiter.check('::ffff:203.0.113.5', t0 + 10).allowed, true);
  assert.equal(limiter.check('203.0.113.5', t0 + 20).allowed, false);

  // Flooding with 150 distinct single-hit keys must not evict the actively blocked offender
  for (let i = 0; i < 150; i++) {
    limiter.check(`198.51.100.${i % 250}-${i}`, t0 + 50 + i);
  }
  assert.ok(limiter.trackedKeyCount <= 100);
  assert.equal(limiter.check('203.0.113.5', t0 + 500).allowed, false);
});

test('ClickDeduplicator blocks HEAD, prefetch headers, duplicate clicks within TTL, and prunes stale entries', () => {
  const dedup = new ClickDeduplicator({ ttlMs: 5000 });
  const t0 = 1_700_000_000_000;

  assert.equal(
    dedup.shouldRecordClick({
      ip: '203.0.113.10',
      userAgent: 'Mozilla/5.0 Chrome/126',
      shortCodeLower: 'launch',
      method: 'HEAD',
      headers: {},
      nowMs: t0,
    }),
    false,
  );

  assert.equal(
    dedup.shouldRecordClick({
      ip: '203.0.113.10',
      userAgent: 'Mozilla/5.0 Chrome/126',
      shortCodeLower: 'launch',
      method: 'GET',
      headers: { 'sec-purpose': 'prefetch;prerender' },
      nowMs: t0,
    }),
    false,
  );

  // First real click is recorded
  assert.equal(
    dedup.shouldRecordClick({
      ip: '203.0.113.10',
      userAgent: 'Mozilla/5.0 Chrome/126',
      shortCodeLower: 'launch',
      method: 'GET',
      headers: {},
      nowMs: t0,
    }),
    true,
  );

  // Immediate repeat within 5s TTL (even via ::ffff: prefix or different UA case) is deduplicated
  assert.equal(
    dedup.shouldRecordClick({
      ip: '::ffff:203.0.113.10',
      userAgent: 'mozilla/5.0 chrome/126',
      shortCodeLower: 'launch',
      method: 'GET',
      headers: {},
      nowMs: t0 + 1500,
    }),
    false,
  );

  // Different link or after TTL records normally
  assert.equal(
    dedup.shouldRecordClick({
      ip: '203.0.113.10',
      userAgent: 'Mozilla/5.0 Chrome/126',
      shortCodeLower: 'other-link',
      method: 'GET',
      headers: {},
      nowMs: t0 + 1500,
    }),
    true,
  );

  assert.equal(
    dedup.shouldRecordClick({
      ip: '203.0.113.10',
      userAgent: 'Mozilla/5.0 Chrome/126',
      shortCodeLower: 'launch',
      method: 'GET',
      headers: {},
      nowMs: t0 + 12_001,
    }),
    true,
  );
  // Stale entry from other-link was pruned automatically on periodic cleanup
  assert.equal(dedup.trackedEntryCount, 1);
});

test('Redis-compatible rate limiter and click deduplicator adapters issue atomic commands', async () => {
  const seenKeys = new Set<string>();
  const mockRedis = {
    async eval() {
      return [1, 4, 0];
    },
    async set(key: string) {
      if (seenKeys.has(key)) return null;
      seenKeys.add(key);
      return 'OK';
    },
  };

  const redisLimiter = new RedisSlidingWindowRateLimiter({
    client: mockRedis,
    keyPrefix: 'tr:test',
    maxRequests: 5,
    windowMs: 60_000,
  });
  const rate = await redisLimiter.check('203.0.113.9');
  assert.equal(rate.allowed, true);
  assert.equal(rate.remaining, 4);

  const redisDedup = new RedisClickDeduplicator({
    client: mockRedis,
    hmacSecret: 'test-secret',
    ttlMs: 5000,
  });
  assert.equal(
    await redisDedup.shouldRecordClick({
      ip: '203.0.113.9',
      userAgent: 'Chrome',
      shortCodeLower: 'promo',
      method: 'GET',
      headers: {},
    }),
    true,
  );
  assert.equal(
    await redisDedup.shouldRecordClick({
      ip: '203.0.113.9',
      userAgent: 'Chrome',
      shortCodeLower: 'promo',
      method: 'GET',
      headers: {},
    }),
    false,
  );
});

test('isPrefetchRequest identifies browser prefetch and preview headers', () => {
  assert.equal(isPrefetchRequest({ purpose: 'prefetch' }), true);
  assert.equal(isPrefetchRequest({ 'sec-purpose': 'prefetch' }), true);
  assert.equal(isPrefetchRequest({ 'sec-fetch-purpose': 'prefetch' }), true);
  assert.equal(isPrefetchRequest({ 'x-purpose': 'preview' }), true);
  assert.equal(isPrefetchRequest({ 'x-moz': 'prefetch' }), true);
  assert.equal(isPrefetchRequest({ accept: 'text/html' }), false);
});

test('parseTrustProxyHops defaults safely when missing and fails closed to 0 on invalid values', () => {
  assert.equal(parseTrustProxyHops(undefined), 1);
  assert.equal(parseTrustProxyHops(''), 1);
  assert.equal(parseTrustProxyHops('0'), 0);
  assert.equal(parseTrustProxyHops('1'), 1);
  assert.equal(parseTrustProxyHops('5'), 5);
  // Invalid / malicious / out-of-range values fail safe to 0 (do not trust proxy headers)
  assert.equal(parseTrustProxyHops('-1'), 0);
  assert.equal(parseTrustProxyHops('6'), 0);
  assert.equal(parseTrustProxyHops('abc'), 0);
  assert.equal(parseTrustProxyHops('2hops'), 0);
  assert.equal(parseTrustProxyHops('1.5'), 0);
  assert.equal(parseTrustProxyHops('true'), 0);
});

test('UpstashRedisCommandClient issues authenticated REST commands and createUpstashRedisClientFromEnv requires HTTPS', async () => {
  assert.equal(createUpstashRedisClientFromEnv({}), null);
  assert.equal(
    createUpstashRedisClientFromEnv({
      UPSTASH_REDIS_REST_URL: 'http://insecure.upstash.io',
      UPSTASH_REDIS_REST_TOKEN: 'tok',
    }),
    null,
  );
  assert.ok(
    createUpstashRedisClientFromEnv({
      UPSTASH_REDIS_REST_URL: 'https://redis.upstash.io',
      UPSTASH_REDIS_REST_TOKEN: 'tok',
    }),
  );

  const calls: Array<{ url: string; auth: string | null; body: string }> = [];
  const client = new UpstashRedisCommandClient({
    url: 'https://redis.upstash.io/',
    token: 'secret-token',
    fetchImpl: async (input, init) => {
      const headers = new Headers(init?.headers);
      calls.push({
        url: String(input),
        auth: headers.get('authorization'),
        body: String(init?.body ?? ''),
      });
      return new Response(JSON.stringify({ result: 'OK' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    },
  });

  const setResult = await client.set('k:1', '1', 'PX', 5000, 'NX');
  assert.equal(setResult, 'OK');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://redis.upstash.io');
  assert.equal(calls[0].auth, 'Bearer secret-token');
  assert.deepEqual(JSON.parse(calls[0].body), ['SET', 'k:1', '1', 'PX', '5000', 'NX']);
});

test('ResilientRateLimitStore falls back cleanly to local sliding window when Redis fails', async () => {
  const failingPrimary = {
    async check() {
      throw new Error('Redis connection timed out');
    },
  };
  const fallback = new SlidingWindowRateLimiter({ maxRequests: 1, windowMs: 60_000 });
  const store = new ResilientRateLimitStore(failingPrimary, fallback, 'test');

  const first = await store.check('203.0.113.5', 1000);
  assert.equal(first.allowed, true);
  const second = await store.check('203.0.113.5', 1001);
  assert.equal(second.allowed, false);
});

