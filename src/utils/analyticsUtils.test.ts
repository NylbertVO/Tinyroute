import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyOwnerClickRetention,
  computeAnalyticsSummary,
  computeClickExpiresAt,
  computeRegistrationSeries,
  isVisitorIpExpired,
  maskVisitorIp,
  parseCountryHeader,
  parseReferrerHeader,
  parseUserAgent,
  parseVisitorIp,
  parseVisitorIpMode,
  parseVisitorIpRetentionDays,
  redactExpiredVisitorIp,
} from './analyticsUtils';
import type { ClickEvent, ShortLink } from '../types/link';

test('parseUserAgent classifies Desktop, Mobile, Tablet, and Bot clients accurately', () => {
  assert.deepEqual(
    parseUserAgent(
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
    ),
    { device: 'Desktop', browser: 'Chrome', os: 'macOS' },
  );

  assert.deepEqual(
    parseUserAgent(
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
    ),
    { device: 'Mobile', browser: 'Safari', os: 'iOS' },
  );

  assert.deepEqual(
    parseUserAgent(
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:128.0) Gecko/20100101 Firefox/128.0',
    ),
    { device: 'Desktop', browser: 'Firefox', os: 'Windows' },
  );

  assert.equal(parseUserAgent('curl/8.4.0').device, 'Bot');
  assert.deepEqual(parseUserAgent(undefined), {
    device: 'Unknown',
    browser: 'Unknown',
    os: 'Unknown',
  });
});

test('parseReferrerHeader strips paths/queries and returns Direct when absent or unsafe', () => {
  assert.equal(
    parseReferrerHeader('https://www.news.ycombinator.com/item?id=12345'),
    'news.ycombinator.com',
  );
  assert.equal(parseReferrerHeader(undefined), 'Direct');
  assert.equal(parseReferrerHeader('javascript:alert(1)'), 'Direct');
});

test('parseCountryHeader reads edge headers honestly without fabricating regions', () => {
  assert.equal(parseCountryHeader({ 'x-appengine-country': 'us' }), 'US');
  assert.equal(parseCountryHeader({ 'cf-ipcountry': 'SG' }), 'SG');
  assert.equal(parseCountryHeader({ 'x-appengine-country': 'ZZ' }), 'Unavailable');
  assert.equal(parseCountryHeader({}), 'Unavailable');
});

test('computeAnalyticsSummary aggregates real totals, clicks today, time series, and breakdowns', () => {
  const now = new Date('2026-12-13T15:00:00.000Z');
  const links: ShortLink[] = [
    {
      id: 'l1',
      ownerId: 'u1',
      originalUrl: 'https://example.com/a',
      shortCode: 'alpha',
      shortCodeLower: 'alpha',
      isCustomAlias: true,
      isActive: true,
      tags: ['launch'],
      totalClicks: 3,
      createdAt: '2026-12-10T10:00:00.000Z',
      updatedAt: '2026-12-13T10:00:00.000Z',
    },
    {
      id: 'l2',
      ownerId: 'u1',
      originalUrl: 'https://example.com/b',
      shortCode: 'beta',
      shortCodeLower: 'beta',
      isCustomAlias: false,
      isActive: false,
      tags: [],
      totalClicks: 1,
      createdAt: '2026-12-11T10:00:00.000Z',
      updatedAt: '2026-12-11T10:00:00.000Z',
    },
  ];

  const clicks: ClickEvent[] = [
    {
      id: 'c1',
      linkId: 'l1',
      ownerId: 'u1',
      shortCode: 'alpha',
      shortCodeLower: 'alpha',
      clickedAt: '2026-12-13T12:00:00.000Z',
      referrer: 'github.com',
      device: 'Desktop',
      browser: 'Chrome',
      os: 'macOS',
      country: 'US',
    },
    {
      id: 'c2',
      linkId: 'l1',
      ownerId: 'u1',
      shortCode: 'alpha',
      shortCodeLower: 'alpha',
      clickedAt: '2026-12-13T14:00:00.000Z',
      referrer: 'Direct',
      device: 'Mobile',
      browser: 'Safari',
      os: 'iOS',
      country: 'Unavailable',
    },
    {
      id: 'c3',
      linkId: 'l2',
      ownerId: 'u1',
      shortCode: 'beta',
      shortCodeLower: 'beta',
      clickedAt: '2026-12-11T14:00:00.000Z',
      referrer: 'Direct',
      device: 'Desktop',
      browser: 'Firefox',
      os: 'Windows',
      country: 'Unavailable',
    },
  ];

  const summary = computeAnalyticsSummary(links, clicks, 7, now);
  assert.equal(summary.totalLinks, 2);
  assert.equal(summary.activeLinks, 1);
  assert.equal(summary.totalClicks, 4);
  assert.equal(summary.clicksToday, 2);
  assert.equal(summary.clicksOverTime.length, 7);
  assert.equal(summary.topLinks[0].id, 'l1');
  assert.equal(summary.devices[0].label, 'Desktop');
  assert.equal(summary.devices[0].count, 2);
  assert.equal(summary.referrers[0].label, 'Direct');
});

test('parseVisitorIp trusts proxy-verified req.ip and ignores spoofed headers by default', () => {
  // Spoofed x-forwarded-for or cf-connecting-ip headers MUST NOT override req.ip by default
  assert.equal(
    parseVisitorIp(
      {
        'x-forwarded-for': '203.0.113.42, 10.0.0.1',
        'cf-connecting-ip': '198.51.100.7',
      },
      '::ffff:192.0.2.55',
    ),
    '192.0.2.55',
  );
  assert.equal(
    parseVisitorIp({ 'x-forwarded-for': '203.0.113.42' }, undefined),
    'Unavailable',
  );
  // Explicit opt-in for Cloudflare deployments uses cf-connecting-ip first
  assert.equal(
    parseVisitorIp(
      { 'cf-connecting-ip': '::ffff:198.51.100.7' },
      '192.0.2.55',
      { trustCloudflareHeader: true },
    ),
    '198.51.100.7',
  );
  assert.equal(parseVisitorIp({}, '::ffff:127.0.0.1'), '127.0.0.1');
  assert.equal(
    parseVisitorIp({}, '<script>alert(1)</script>'),
    'Unavailable',
  );
  assert.equal(parseVisitorIp({}), 'Unavailable');
});

test('computeRegistrationSeries aggregates actual user registration timestamps across N days', () => {
  const now = new Date('2026-12-13T15:00:00.000Z');
  const series = computeRegistrationSeries(
    [
      '2026-12-13T11:00:00.000Z',
      '2026-12-13T13:30:00.000Z',
      '2026-12-11T09:00:00.000Z',
      'not-a-date',
    ],
    7,
    now,
  );
  assert.equal(series.length, 7);
  const totalCounted = series.reduce((sum, p) => sum + p.registrations, 0);
  assert.equal(totalCounted, 3);
  assert.equal(series[series.length - 1].registrations, 2);
});

test('maskVisitorIp masks IPv4 to /24, IPv6 to /48, and supports full/none privacy modes', () => {
  assert.equal(parseVisitorIpMode(undefined), 'masked');
  assert.equal(parseVisitorIpMode('invalid'), 'masked');
  assert.equal(parseVisitorIpMode('full'), 'full');
  assert.equal(parseVisitorIpMode('none'), 'none');

  assert.equal(parseVisitorIpRetentionDays(undefined), 90);
  assert.equal(parseVisitorIpRetentionDays('30'), 30);
  assert.equal(parseVisitorIpRetentionDays('999'), 365);
  assert.equal(parseVisitorIpRetentionDays('-5'), 90);

  assert.equal(maskVisitorIp('203.0.113.42', 'masked'), '203.0.113.0/24');
  assert.equal(maskVisitorIp('::ffff:198.51.100.77', 'masked'), '198.51.100.0/24');
  assert.equal(
    maskVisitorIp('2001:0db8:85a3:0000:0000:8a2e:0370:7334', 'masked'),
    '2001:db8:85a3::/48',
  );
  assert.equal(maskVisitorIp('::1', 'masked'), '::/48');
  assert.equal(maskVisitorIp('203.0.113.42', 'full'), '203.0.113.42');
  assert.equal(maskVisitorIp('203.0.113.42', 'none'), 'Unavailable');
  assert.equal(maskVisitorIp('Unavailable', 'masked'), 'Unavailable');
  assert.equal(maskVisitorIp('<script>', 'masked'), 'Unavailable');
});

test('computeClickExpiresAt, isVisitorIpExpired, and redactExpiredVisitorIp enforce retention windows accurately', () => {
  const clickedAt = '2026-01-01T00:00:00.000Z';
  assert.equal(
    computeClickExpiresAt(clickedAt, 30),
    '2026-01-31T00:00:00.000Z',
  );
  // Clamps invalid / excessive retention days safely
  assert.equal(
    computeClickExpiresAt(clickedAt, 0),
    '2026-04-01T00:00:00.000Z',
  );
  assert.equal(
    computeClickExpiresAt(clickedAt, 999),
    '2027-01-01T00:00:00.000Z',
  );

  // Boundary checks around 30-day window
  assert.equal(
    isVisitorIpExpired(clickedAt, 30, new Date('2026-01-30T23:59:59.000Z')),
    false,
  );
  assert.equal(
    isVisitorIpExpired(clickedAt, 30, new Date('2026-01-31T00:00:00.000Z')),
    true,
  );
  assert.equal(
    isVisitorIpExpired('not-a-timestamp', 30, new Date('2026-06-01T00:00:00.000Z')),
    false,
  );

  // Read-time redaction preserves recent masked IPs and redacts expired ones
  assert.equal(
    redactExpiredVisitorIp(
      '203.0.113.0/24',
      clickedAt,
      30,
      new Date('2026-01-15T12:00:00.000Z'),
    ),
    '203.0.113.0/24',
  );
  assert.equal(
    redactExpiredVisitorIp(
      '203.0.113.0/24',
      clickedAt,
      30,
      new Date('2026-02-01T00:00:00.000Z'),
    ),
    'Expired (retention window elapsed)',
  );
  assert.equal(
    redactExpiredVisitorIp(
      'Unavailable',
      clickedAt,
      30,
      new Date('2026-06-01T00:00:00.000Z'),
    ),
    'Unavailable',
  );
  assert.equal(
    redactExpiredVisitorIp(
      undefined,
      clickedAt,
      30,
      new Date('2026-06-01T00:00:00.000Z'),
    ),
    'Not recorded',
  );
});

test('applyOwnerClickRetention redacts expired owner visitor IPs while preserving all non-IP analytics fields', () => {
  const now = new Date('2026-06-01T00:00:00.000Z');
  const link: ShortLink = {
    id: 'lnk_owner_1',
    ownerId: 'owner_1',
    originalUrl: 'https://example.com/article',
    shortCode: 'read',
    shortCodeLower: 'read',
    isCustomAlias: true,
    isActive: true,
    tags: ['blog'],
    totalClicks: 4,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-05-30T00:00:00.000Z',
  };
  const rawClicks: ClickEvent[] = [
    {
      id: 'clk_recent',
      linkId: 'lnk_owner_1',
      ownerId: 'owner_1',
      shortCode: 'read',
      shortCodeLower: 'read',
      clickedAt: '2026-05-25T12:00:00.000Z',
      referrer: 'news.ycombinator.com',
      device: 'Desktop',
      browser: 'Chrome',
      os: 'macOS',
      country: 'US',
      visitorIp: '203.0.113.0/24',
    },
    {
      id: 'clk_expired',
      linkId: 'lnk_owner_1',
      ownerId: 'owner_1',
      shortCode: 'read',
      shortCodeLower: 'read',
      clickedAt: '2026-04-01T08:30:00.000Z',
      referrer: 'github.com',
      device: 'Mobile',
      browser: 'Safari',
      os: 'iOS',
      country: 'DE',
      visitorIp: '198.51.100.0/24',
    },
    {
      id: 'clk_none',
      linkId: 'lnk_owner_1',
      ownerId: 'owner_1',
      shortCode: 'read',
      shortCodeLower: 'read',
      clickedAt: '2026-03-01T08:30:00.000Z',
      referrer: 'Direct',
      device: 'Desktop',
      browser: 'Firefox',
      os: 'Linux',
      country: 'Unavailable',
      visitorIp: 'Unavailable',
    },
    {
      id: 'clk_missing_ip',
      linkId: 'lnk_owner_1',
      ownerId: 'owner_1',
      shortCode: 'read',
      shortCodeLower: 'read',
      clickedAt: '2026-03-01T08:30:00.000Z',
      referrer: 'Direct',
      device: 'Bot',
      browser: 'Other',
      os: 'Other',
      country: 'Unavailable',
    },
  ];

  const redacted = applyOwnerClickRetention(rawClicks, 30, now);

  assert.equal(redacted[0].visitorIp, '203.0.113.0/24');
  assert.equal(redacted[1].visitorIp, 'Expired (retention window elapsed)');
  assert.equal(redacted[2].visitorIp, 'Unavailable');
  assert.equal(redacted[3].visitorIp, 'Not recorded');

  // Every non-IP field on the expired click remains untouched
  assert.deepEqual(
    { ...redacted[1], visitorIp: undefined },
    { ...rawClicks[1], visitorIp: undefined },
  );

  // Analytics aggregations remain completely unaffected by IP redaction
  const beforeSummary = computeAnalyticsSummary([link], rawClicks, 30, now);
  const afterSummary = computeAnalyticsSummary([link], redacted, 30, now);
  assert.equal(afterSummary.totalClicks, beforeSummary.totalClicks);
  assert.equal(afterSummary.clicksToday, beforeSummary.clicksToday);
  assert.deepEqual(afterSummary.devices, beforeSummary.devices);
  assert.deepEqual(afterSummary.browsers, beforeSummary.browsers);
  assert.deepEqual(afterSummary.operatingSystems, beforeSummary.operatingSystems);
  assert.deepEqual(afterSummary.referrers, beforeSummary.referrers);
  assert.deepEqual(afterSummary.countries, beforeSummary.countries);
});
