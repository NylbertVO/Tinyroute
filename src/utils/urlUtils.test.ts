import test from 'node:test';
import assert from 'node:assert/strict';
import QRCode from 'qrcode';
import {
  collectAllTags,
  expandIpv6ToHextets,
  filterAndSortLinks,
  generateShortCode,
  getDisplayShortUrl,
  getFullShortUrl,
  isBlockedDestinationHost,
  isSafeHttpUrl,
  sanitizeTags,
  validateCustomAlias,
  validateDestinationUrl,
} from './urlUtils';
import type { ShortLink } from '../types/link';

const sampleLinks: ShortLink[] = [
  {
    id: '1',
    ownerId: 'user-a',
    originalUrl: 'https://developer.mozilla.org/en-US/docs/Web/API',
    shortCode: 'mdn-api',
    shortCodeLower: 'mdn-api',
    isCustomAlias: true,
    isActive: true,
    tags: ['docs', 'engineering'],
    totalClicks: 14,
    createdAt: '2026-12-10T10:00:00.000Z',
    updatedAt: '2026-12-10T10:00:00.000Z',
  },
  {
    id: '2',
    ownerId: 'user-a',
    originalUrl: 'https://react.dev/reference/react',
    shortCode: 'r7K9pQ',
    shortCodeLower: 'r7k9pq',
    isCustomAlias: false,
    isActive: false,
    tags: ['docs'],
    totalClicks: 42,
    createdAt: '2026-12-12T12:00:00.000Z',
    updatedAt: '2026-12-12T12:00:00.000Z',
  },
  {
    id: '3',
    ownerId: 'user-a',
    originalUrl: 'http://example.com/pricing',
    shortCode: 'alpha-plan',
    shortCodeLower: 'alpha-plan',
    isCustomAlias: true,
    isActive: true,
    tags: ['marketing', 'launch'],
    totalClicks: 5,
    createdAt: '2026-12-11T09:00:00.000Z',
    updatedAt: '2026-12-11T09:00:00.000Z',
  },
];

test('validateDestinationUrl accepts valid HTTP/HTTPS and blocks unsafe schemes', () => {
  assert.equal(validateDestinationUrl('https://example.com/docs?q=1').valid, true);
  assert.equal(validateDestinationUrl('http://example.org/test').valid, true);
  assert.equal(validateDestinationUrl('https://medium.com/@author/post').valid, true);
  assert.equal(validateDestinationUrl('').valid, false);
  assert.equal(validateDestinationUrl('ftp://files.example.com').valid, false);
  assert.equal(validateDestinationUrl('javascript:alert(1)').valid, false);
  assert.equal(validateDestinationUrl('https://example').valid, false);
});

test('isSafeHttpUrl allows only http/https URLs without control characters', () => {
  assert.equal(isSafeHttpUrl('https://example.com/path?a=1#hash'), true);
  assert.equal(isSafeHttpUrl('http://example.org'), true);
  assert.equal(isSafeHttpUrl('javascript:alert(1)'), false);
  assert.equal(isSafeHttpUrl('JAVASCRIPT:alert(1)'), false);
  assert.equal(isSafeHttpUrl('data:text/html,<script>alert(1)</script>'), false);
  assert.equal(isSafeHttpUrl('vbscript:msgbox(1)'), false);
  assert.equal(isSafeHttpUrl('https://example.com/\nheader'), false);
  assert.equal(isSafeHttpUrl(''), false);
  assert.equal(isSafeHttpUrl(undefined), false);
});

test('validateDestinationUrl blocks localhost, private/metadata IPs, credentials, authority tricks, and self-redirect loops', () => {
  assert.equal(validateDestinationUrl('http://localhost:3000/admin').valid, false);
  assert.equal(validateDestinationUrl('http://localhost./admin').valid, false);
  assert.equal(validateDestinationUrl('http://127.0.0.1/secret').valid, false);
  assert.equal(validateDestinationUrl('http://127.1/secret').valid, false);
  assert.equal(validateDestinationUrl('http://2130706433/secret').valid, false);
  assert.equal(validateDestinationUrl('http://0x7f000001/secret').valid, false);
  assert.equal(validateDestinationUrl('http://0177.0.0.1/secret').valid, false);
  assert.equal(validateDestinationUrl('http://169.254.169.254/latest/meta-data/').valid, false);
  assert.equal(validateDestinationUrl('http://10.0.0.5/internal').valid, false);
  assert.equal(validateDestinationUrl('http://100.64.0.1/cgnat').valid, false);
  assert.equal(validateDestinationUrl('http://172.16.0.1/internal').valid, false);
  assert.equal(validateDestinationUrl('http://192.168.1.1/router').valid, false);
  assert.equal(validateDestinationUrl('http://224.0.0.1/multicast').valid, false);
  assert.equal(validateDestinationUrl('http://[::1]:8080/').valid, false);
  assert.equal(validateDestinationUrl('http://[::ffff:127.0.0.1]/').valid, false);
  assert.equal(validateDestinationUrl('http://[::ffff:169.254.169.254]/').valid, false);
  assert.equal(validateDestinationUrl('http://[fe81::1]/').valid, false);
  assert.equal(validateDestinationUrl('http://metadata.google.internal/computeMetadata/v1/').valid, false);
  assert.equal(validateDestinationUrl('http://metadata.goog/').valid, false);
  assert.equal(validateDestinationUrl('https://trusted.com@evil.example.com/phish').valid, false);
  assert.equal(validateDestinationUrl('https://@example.com/empty-userinfo').valid, false);
  assert.equal(validateDestinationUrl('https://user:pass@example.com/private').valid, false);
  assert.equal(validateDestinationUrl('https://evil.com\\@trusted.com/path').valid, false);
  assert.equal(validateDestinationUrl('https://example.com/path with spaces').valid, false);
  assert.equal(
    validateDestinationUrl('https://tiny.example.com/r/abc123', {
      disallowedHost: 'tiny.example.com',
    }).valid,
    false,
  );
  assert.equal(
    validateDestinationUrl('https://tiny.example.com/R/abc123', {
      disallowedHost: 'tiny.example.com',
    }).valid,
    false,
  );
  assert.equal(
    validateDestinationUrl('https://tiny.example.com///r/abc123', {
      disallowedHost: 'tiny.example.com',
    }).valid,
    false,
  );
  assert.equal(
    validateDestinationUrl('https://app.example.com/r/abc123', {
      disallowedHosts: ['localhost:3000', 'app.example.com'],
    }).valid,
    false,
  );
  assert.equal(
    validateDestinationUrl('https://tiny.example.com/docs', {
      disallowedHost: 'tiny.example.com',
    }).valid,
    true,
  );
});

test('isBlockedDestinationHost blocks canonical hex IPv4-mapped IPv6, full fe80::/10, NAT64, 6to4, and non-canonical IPv4', () => {
  // WHATWG URL canonicalizes [::ffff:127.0.0.1] -> [::ffff:7f00:1]
  assert.equal(isBlockedDestinationHost('[::ffff:7f00:1]'), true);
  assert.equal(isBlockedDestinationHost('[::ffff:a9fe:a9fe]'), true);
  assert.equal(isBlockedDestinationHost('[::ffff:a00:1]'), true);
  assert.equal(isBlockedDestinationHost('[::ffff:c0a8:101]'), true);
  assert.equal(isBlockedDestinationHost('[::ffff:127.0.0.1]'), true);
  assert.equal(isBlockedDestinationHost('[0:0:0:0:0:ffff:7f00:1]'), true);
  // Public IPv4-mapped IPv6 (e.g. 93.184.216.34 -> 5db8:d822) is NOT private
  assert.equal(isBlockedDestinationHost('[::ffff:5db8:d822]'), false);

  // Full IPv6 link-local range fe80::/10 (fe80:: through febf::)
  assert.equal(isBlockedDestinationHost('[fe80::1]'), true);
  assert.equal(isBlockedDestinationHost('[fe81::1]'), true);
  assert.equal(isBlockedDestinationHost('[fe9f::abcd]'), true);
  assert.equal(isBlockedDestinationHost('[fea0::1]'), true);
  assert.equal(isBlockedDestinationHost('[febf:ffff::1]'), true);
  // Site-local, ULA, multicast, loopback expanded, NAT64, 6to4
  assert.equal(isBlockedDestinationHost('[fec0::1]'), true);
  assert.equal(isBlockedDestinationHost('[fc00::1]'), true);
  assert.equal(isBlockedDestinationHost('[fd12:3456::1]'), true);
  assert.equal(isBlockedDestinationHost('[ff02::1]'), true);
  assert.equal(isBlockedDestinationHost('[0:0:0:0:0:0:0:1]'), true);
  assert.equal(isBlockedDestinationHost('[64:ff9b::7f00:1]'), true);
  assert.equal(isBlockedDestinationHost('[2002:7f00:0001::1]'), true);
  // Zone IDs and malformed IPv6 fail closed
  assert.equal(isBlockedDestinationHost('[fe80::1%25eth0]'), true);
  assert.equal(isBlockedDestinationHost('[::1::2]'), true);
  assert.equal(expandIpv6ToHextets('::1')?.[7], 1);

  // Public global IPv6 and public domain are allowed by host blocklist
  assert.equal(isBlockedDestinationHost('[2606:2800:220:1:248:1893:25c8:1946]'), false);
  assert.equal(isBlockedDestinationHost('example.com'), false);

  // Trailing dots and non-canonical IPv4
  assert.equal(isBlockedDestinationHost('localhost.'), true);
  assert.equal(isBlockedDestinationHost('metadata.google.internal.'), true);
  assert.equal(isBlockedDestinationHost('2130706433'), true);
  assert.equal(isBlockedDestinationHost('0x7f000001'), true);
  assert.equal(isBlockedDestinationHost('127.1'), true);
});

test('validateCustomAlias enforces format, reserved paths, and duplicate prevention', () => {
  assert.equal(validateCustomAlias('', sampleLinks).valid, true);
  assert.equal(validateCustomAlias('launch-2026', sampleLinks).valid, true);
  assert.equal(validateCustomAlias('ab', sampleLinks).valid, false);
  assert.equal(validateCustomAlias('-bad', sampleLinks).valid, false);
  assert.equal(validateCustomAlias('analytics', sampleLinks).valid, false);
  assert.equal(validateCustomAlias('MDN-API', sampleLinks).valid, false);
  assert.equal(validateCustomAlias('mdn-api', sampleLinks, '1').valid, true);
});

test('generateShortCode produces unique 6-character codes', () => {
  const code = generateShortCode(sampleLinks);
  assert.equal(code.length, 6);
  assert.equal(
    sampleLinks.some((l) => l.shortCodeLower === code.toLowerCase()),
    false,
  );
});

test('getFullShortUrl and getDisplayShortUrl use /r/ redirect path', () => {
  assert.equal(getDisplayShortUrl('launch'), 'tiny.route/r/launch');
  assert.equal(getFullShortUrl('launch'), 'https://tiny.route/r/launch');
});

test('sanitizeTags deduplicates, trims, and enforces max 10 tags', () => {
  const cleaned = sanitizeTags([
    '  Marketing ',
    'marketing',
    'Docs',
    '',
    'Launch',
    't4',
    't5',
    't6',
    't7',
    't8',
    't9',
    't10',
    't11',
  ]);
  assert.equal(cleaned.length, 10);
  assert.equal(cleaned[0], 'Marketing');
  assert.equal(cleaned[1], 'Docs');
});

test('collectAllTags returns sorted deduplicated tags across links', () => {
  assert.deepEqual(collectAllTags(sampleLinks), [
    'docs',
    'engineering',
    'launch',
    'marketing',
  ]);
});

test('filterAndSortLinks supports tag filtering, status filtering, and click sorting', () => {
  const byTag = filterAndSortLinks(sampleLinks, {
    query: '',
    filter: 'all',
    status: 'all',
    tag: 'docs',
    sort: 'most-clicks',
  });
  assert.deepEqual(
    byTag.map((l) => l.id),
    ['2', '1'],
  );

  const activeOnly = filterAndSortLinks(sampleLinks, {
    query: '',
    filter: 'all',
    status: 'active',
    tag: '',
    sort: 'newest',
  });
  assert.deepEqual(
    activeOnly.map((l) => l.id),
    ['3', '1'],
  );

  const searchByTag = filterAndSortLinks(sampleLinks, {
    query: 'engineering',
    filter: 'all',
    status: 'all',
    tag: '',
    sort: 'newest',
  });
  assert.deepEqual(
    searchByTag.map((l) => l.id),
    ['1'],
  );
});

test('QR code generation produces valid SVG markup for a short URL', async () => {
  const svg = await QRCode.toString(getFullShortUrl('mdn-api'), { type: 'svg' });
  assert.match(svg, /<svg[\s\S]*<\/svg>/);
});

test('validateDestinationUrl blocks mixed-script homographs, bidi overrides, obfuscated IPs, restricted ports, bad DNS labels, and encoded self-redirect loops', () => {
  // Mixed-script IDN homograph (Latin + Cyrillic 'а' U+0430)
  assert.equal(validateDestinationUrl('https://p\u0430ypal.com/login').valid, false);
  // Pure single-script IDN remains allowed
  assert.equal(validateDestinationUrl('https://münchen.de/info').valid, true);

  // Unicode bidi override & zero-width spoofing characters
  assert.equal(validateDestinationUrl('https://example.com/\u202Egpj.exe').valid, false);
  assert.equal(validateDestinationUrl('https://ex\u200Bample.com/page').valid, false);

  // Obfuscated public IPv4 (hex, decimal integer, octal, shorthand)
  assert.equal(validateDestinationUrl('http://0x08080808/').valid, false);
  assert.equal(validateDestinationUrl('http://134744072/').valid, false);
  assert.equal(validateDestinationUrl('http://010.010.010.010/').valid, false);

  // Dangerous non-HTTP service ports blocked; normal web ports allowed
  assert.equal(validateDestinationUrl('http://example.com:25/').valid, false);
  assert.equal(validateDestinationUrl('http://example.com:6379/').valid, false);
  assert.equal(validateDestinationUrl('https://example.com:8443/app').valid, true);

  // Invalid DNS labels (leading/trailing hyphen) and internal cluster hosts
  assert.equal(validateDestinationUrl('https://-bad.example.com/').valid, false);
  assert.equal(validateDestinationUrl('https://bad-.example.com/').valid, false);
  assert.equal(validateDestinationUrl('https://api.default.svc.cluster.local/').valid, false);
  assert.equal(validateDestinationUrl('http://metadata.aws.internal/').valid, false);

  // Percent-encoded /%72/ self-redirect loop and explicit default-port host normalization
  assert.equal(
    validateDestinationUrl('https://tiny.example.com/%72/abc123', {
      disallowedHost: 'tiny.example.com:443',
    }).valid,
    false,
  );
  assert.equal(
    validateDestinationUrl('https://tiny.example.com:443/%52/abc123', {
      disallowedHost: 'tiny.example.com',
    }).valid,
    false,
  );
});

