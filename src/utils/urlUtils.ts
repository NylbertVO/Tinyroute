import type {
  LinkFilterType,
  LinkSortOrder,
  LinkStatusFilter,
  ShortLink,
  ValidationResult,
} from '../types/link';

export const SHORT_PATH_PREFIX = '/r/';
export const MAX_TAGS_PER_LINK = 10;
export const MAX_TAG_LENGTH = 32;

const RESERVED_ALIASES = new Set([
  'links',
  'my-links',
  'settings',
  'overview',
  'analytics',
  'login',
  'signup',
  'forgot-password',
  'verify-email',
  'api',
  'admin',
  'dashboard',
  'about',
  'help',
  'static',
  'r',
]);

// Excludes visually ambiguous characters (0, O, I, l, 1)
const CODE_ALPHABET =
  '23456789abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ';

export function getShortBaseOrigin(): string {
  if (typeof window !== 'undefined' && window.location?.origin) {
    return window.location.origin;
  }
  return 'https://tiny.route';
}

export function getShortDomainLabel(): string {
  if (typeof window !== 'undefined' && window.location?.host) {
    return `${window.location.host}${SHORT_PATH_PREFIX}`;
  }
  return `tiny.route${SHORT_PATH_PREFIX}`;
}

export function getDisplayShortUrl(shortCode: string): string {
  if (typeof window !== 'undefined' && window.location?.host) {
    return `${window.location.host}${SHORT_PATH_PREFIX}${shortCode}`;
  }
  return `tiny.route${SHORT_PATH_PREFIX}${shortCode}`;
}

export function getFullShortUrl(shortCode: string): string {
  return `${getShortBaseOrigin()}${SHORT_PATH_PREFIX}${shortCode}`;
}

function parseCanonicalIpv4Octets(host: string): number[] | null {
  const parts = host.split('.');
  if (parts.length !== 4 || !parts.every((p) => /^(?:0|[1-9]\d{0,2})$/.test(p))) {
    return null;
  }
  const nums = parts.map(Number);
  if (nums.some((n) => n < 0 || n > 255)) {
    return null;
  }
  return nums;
}

function isPrivateOrBlockedIpv4Octets(octets: number[]): boolean {
  if (octets.length !== 4 || octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b, c] = octets;
  if (a === 0) return true; // 0.0.0.0/8 "this network"
  if (a === 10) return true; // 10.0.0.0/8 RFC1918
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 RFC1918
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24 IETF protocol assignments
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 RFC1918
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 benchmarking
  if (a >= 224) return true; // 224.0.0.0/4 multicast + 240.0.0.0/4 reserved & broadcast
  return false;
}

function parseNonCanonicalIpv4Number(part: string): number | null {
  if (/^0x[0-9a-f]+$/i.test(part)) {
    const val = Number.parseInt(part.slice(2), 16);
    return Number.isSafeInteger(val) && val >= 0 ? val : null;
  }
  if (/^0[0-7]+$/.test(part)) {
    const val = Number.parseInt(part, 8);
    return Number.isSafeInteger(val) && val >= 0 ? val : null;
  }
  if (/^\d+$/.test(part)) {
    const val = Number.parseInt(part, 10);
    return Number.isSafeInteger(val) && val >= 0 ? val : null;
  }
  return null;
}

function tryDecodeAnyIpv4(host: string): number[] | null {
  const canonical = parseCanonicalIpv4Octets(host);
  if (canonical) return canonical;

  // Handle legacy/non-canonical IPv4 encodings (integer, hex, octal, shorthand like 127.1)
  const parts = host.split('.');
  if (parts.length < 1 || parts.length > 4) return null;
  const nums: number[] = [];
  for (const part of parts) {
    const parsed = parseNonCanonicalIpv4Number(part);
    if (parsed === null) return null;
    nums.push(parsed);
  }

  let ipInt: number;
  if (nums.length === 1) {
    if (nums[0] > 0xffffffff) return null;
    ipInt = nums[0];
  } else if (nums.length === 2) {
    if (nums[0] > 0xff || nums[1] > 0xffffff) return null;
    ipInt = (nums[0] * 0x1000000) + nums[1];
  } else if (nums.length === 3) {
    if (nums[0] > 0xff || nums[1] > 0xff || nums[2] > 0xffff) return null;
    ipInt = (nums[0] * 0x1000000) + (nums[1] * 0x10000) + nums[2];
  } else {
    if (nums.some((n) => n > 0xff)) return null;
    return nums;
  }

  return [
    (ipInt >>> 24) & 0xff,
    (ipInt >>> 16) & 0xff,
    (ipInt >>> 8) & 0xff,
    ipInt & 0xff,
  ];
}

function isPrivateOrBlockedIpv4(host: string): boolean {
  const octets = tryDecodeAnyIpv4(host);
  if (!octets) return false;
  return isPrivateOrBlockedIpv4Octets(octets);
}

/**
 * Expands any valid IPv6 literal (compressed, full, or dotted-quad embedded IPv4)
 * into 8 16-bit integer hextets. Returns null for malformed IPv6 addresses.
 */
export function expandIpv6ToHextets(rawAddr: string): number[] | null {
  const addr = rawAddr.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!addr || addr.includes('%')) return null;

  // Reject more than one '::' compression marker
  const doubleColonParts = addr.split('::');
  if (doubleColonParts.length > 2) return null;

  const parseSegment = (segment: string, allowTrailingIpv4: boolean): number[] | null => {
    if (!segment) return [];
    const tokens = segment.split(':');
    const out: number[] = [];

    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i];
      if (!tok) return null;
      if (tok.includes('.')) {
        if (!allowTrailingIpv4 || i !== tokens.length - 1) return null;
        const octets = parseCanonicalIpv4Octets(tok);
        if (!octets) return null;
        out.push((octets[0] << 8) | octets[1], (octets[2] << 8) | octets[3]);
      } else {
        if (!/^[0-9a-f]{1,4}$/.test(tok)) return null;
        out.push(Number.parseInt(tok, 16));
      }
    }
    return out;
  };

  if (doubleColonParts.length === 1) {
    const groups = parseSegment(doubleColonParts[0], true);
    return groups && groups.length === 8 ? groups : null;
  }

  const left = parseSegment(doubleColonParts[0], false);
  const right = parseSegment(doubleColonParts[1], true);
  if (!left || !right) return null;

  const missing = 8 - (left.length + right.length);
  if (missing < 1) return null;

  return [...left, ...Array.from({ length: missing }, () => 0), ...right];
}

function hasControlCharacters(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function hextetsToIpv4Octets(high: number, low: number): number[] {
  return [(high >> 8) & 0xff, high & 0xff, (low >> 8) & 0xff, low & 0xff];
}

function isPrivateOrBlockedIpv6(rawAddr: string): boolean {
  const h = expandIpv6ToHextets(rawAddr);
  // Fail closed if an IPv6 literal cannot be parsed cleanly
  if (!h) return true;

  const isAllZeroPrefix6 =
    h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0;

  // ::/128 (unspecified) and ::1/128 (loopback)
  if (isAllZeroPrefix6 && h[6] === 0 && (h[7] === 0 || h[7] === 1)) {
    return true;
  }

  // fe80::/10 (full link-local range: fe80:: through febf::)
  if ((h[0] & 0xffc0) === 0xfe80) return true;

  // fec0::/10 (deprecated site-local range: fec0:: through feff::)
  if ((h[0] & 0xffc0) === 0xfec0) return true;

  // fc00::/7 (unique local addresses: fc00:: through fdff::)
  if ((h[0] & 0xfe00) === 0xfc00) return true;

  // ff00::/8 (multicast)
  if ((h[0] & 0xff00) === 0xff00) return true;

  // 100::/64 (discard-only)
  if (h[0] === 0x0100 && h[1] === 0 && h[2] === 0 && h[3] === 0) return true;

  // 2001:db8::/32 (documentation)
  if (h[0] === 0x2001 && h[1] === 0x0db8) return true;

  // ::ffff:0:0/96 (IPv4-mapped IPv6, both dotted-quad and WHATWG hex canonical form)
  if (
    h[0] === 0 &&
    h[1] === 0 &&
    h[2] === 0 &&
    h[3] === 0 &&
    h[4] === 0 &&
    h[5] === 0xffff
  ) {
    return isPrivateOrBlockedIpv4Octets(hextetsToIpv4Octets(h[6], h[7]));
  }

  // ::ffff:0:0:0/96 (IPv4-translated SIIT)
  if (
    h[0] === 0 &&
    h[1] === 0 &&
    h[2] === 0 &&
    h[3] === 0 &&
    h[4] === 0xffff &&
    h[5] === 0
  ) {
    return isPrivateOrBlockedIpv4Octets(hextetsToIpv4Octets(h[6], h[7]));
  }

  // ::/96 (deprecated IPv4-compatible IPv6)
  if (isAllZeroPrefix6 && (h[6] !== 0 || h[7] > 1)) {
    return isPrivateOrBlockedIpv4Octets(hextetsToIpv4Octets(h[6], h[7]));
  }

  // 64:ff9b::/96 (well-known NAT64 prefix) & 64:ff9b:1::/48 (local-use NAT64)
  if (h[0] === 0x0064 && h[1] === 0xff9b) {
    if (h[2] === 0x0001) return true;
    if (h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0) {
      return isPrivateOrBlockedIpv4Octets(hextetsToIpv4Octets(h[6], h[7]));
    }
  }

  // 2002::/16 (6to4 embedding IPv4 in hextets 1..2)
  if (h[0] === 0x2002) {
    return isPrivateOrBlockedIpv4Octets(hextetsToIpv4Octets(h[1], h[2]));
  }

  return false;
}

const BLOCKED_EXACT_HOSTS = new Set([
  'localhost',
  'localhost.localdomain',
  'ip6-localhost',
  'ip6-loopback',
  'metadata',
  'metadata.goog',
  'metadata.google.internal',
  'metadata.aws.internal',
  'metadata.azure.internal',
  'instance-data',
  'kubernetes.default',
  'kubernetes.default.svc',
]);

const BLOCKED_HOST_SUFFIXES = [
  '.localhost',
  '.local',
  '.internal',
  '.localdomain',
  '.home.arpa',
  '.arpa',
  '.svc.cluster.local',
  '.cluster.local',
  '.lan',
  '.home',
  '.intranet',
  '.corp',
];

// Non-HTTP infrastructure ports commonly targeted for SSRF / protocol smuggling
const BLOCKED_DESTINATION_PORTS = new Set([
  '22',
  '23',
  '25',
  '110',
  '143',
  '445',
  '3306',
  '5432',
  '6379',
  '11211',
  '27017',
]);

// Unicode bidi overrides, zero-width spoofing chars, and line/paragraph separators
const SUSPICIOUS_UNICODE_REGEX =
  /[\u00AD\u061C\u200B-\u200F\u2028-\u202E\u2066-\u2069\uFEFF]/;

function hasMixedScriptConfusableLabel(rawHost: string): boolean {
  const labels = rawHost.replace(/\.+$/, '').split('.');
  for (const label of labels) {
    if (!label) continue;
    const hasLatin = /[A-Za-z]/.test(label);
    const hasCyrillic = /[\u0400-\u04FF]/.test(label);
    const hasGreek = /[\u0370-\u03FF]/.test(label);
    const scriptCount =
      (hasLatin ? 1 : 0) + (hasCyrillic ? 1 : 0) + (hasGreek ? 1 : 0);
    if (scriptCount > 1) {
      return true;
    }
  }
  return false;
}

function extractRawAuthorityHost(rawAuthority: string): string {
  if (rawAuthority.startsWith('[')) {
    const closeIdx = rawAuthority.indexOf(']');
    return closeIdx === -1 ? rawAuthority : rawAuthority.slice(0, closeIdx + 1);
  }
  const colonIdx = rawAuthority.lastIndexOf(':');
  if (colonIdx !== -1 && /^\d*$/.test(rawAuthority.slice(colonIdx + 1))) {
    return rawAuthority.slice(0, colonIdx);
  }
  return rawAuthority;
}

function normalizeHostForLoopCheck(host: string): string {
  return host.trim().toLowerCase().replace(/:(?:80|443)$/, '');
}

function decodePathnameSafely(pathname: string): string {
  try {
    return decodeURIComponent(pathname);
  } catch {
    return pathname;
  }
}

export function isBlockedDestinationHost(rawHostname: string): boolean {
  const unbracketed = rawHostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  const host = unbracketed.replace(/\.+$/, '');
  if (!host) return true;

  if (BLOCKED_EXACT_HOSTS.has(host)) {
    return true;
  }
  if (BLOCKED_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix))) {
    return true;
  }

  if (host.includes(':')) {
    return isPrivateOrBlockedIpv6(host);
  }

  if (isPrivateOrBlockedIpv4(host)) {
    return true;
  }

  return false;
}

/**
 * Validates that a user-entered destination URL is a valid public HTTP or HTTPS URL
 * with a properly formed hostname, no embedded credentials, no private/metadata hosts,
 * no obfuscated IPs or mixed-script homographs, and within Firestore schema bounds.
 * Safe for both client and server use.
 */
export function validateDestinationUrl(
  rawInput: string,
  options?: { disallowedHost?: string; disallowedHosts?: string[] },
): ValidationResult {
  const trimmed = rawInput.trim();

  if (!trimmed) {
    return {
      valid: false,
      error: 'Please enter a destination URL to shorten.',
    };
  }

  if (trimmed.length > 2048) {
    return {
      valid: false,
      error: 'Destination URLs must be 2,048 characters or fewer.',
    };
  }

  if (
    /\s/.test(trimmed) ||
    hasControlCharacters(trimmed) ||
    SUSPICIOUS_UNICODE_REGEX.test(trimmed)
  ) {
    return {
      valid: false,
      error:
        'URLs cannot contain spaces, control characters, or hidden spoofing characters. Check the address and try again.',
    };
  }

  // Reject backslashes before the path/query/hash (authority confusion) and raw '@' in authority
  const schemeMatch = /^([a-zA-Z][a-zA-Z0-9+.-]*):\/\/(.*)$/.exec(trimmed);
  if (!schemeMatch) {
    return {
      valid: false,
      error:
        'Enter a valid URL starting with https:// or http:// (for example, https://example.com/page).',
    };
  }

  const rawScheme = schemeMatch[1].toLowerCase();
  if (rawScheme !== 'http' && rawScheme !== 'https') {
    return {
      valid: false,
      error: 'Only http:// and https:// URLs are supported.',
    };
  }

  const afterScheme = schemeMatch[2];
  const authorityEnd = afterScheme.search(/[/?#]/);
  const rawAuthority =
    authorityEnd === -1 ? afterScheme : afterScheme.slice(0, authorityEnd);

  if (!rawAuthority || rawAuthority.includes('\\')) {
    return {
      valid: false,
      error:
        'Enter a valid URL starting with https:// or http:// (for example, https://example.com/page).',
    };
  }

  if (rawAuthority.includes('@')) {
    return {
      valid: false,
      error: 'URLs with embedded usernames or passwords are not permitted.',
    };
  }

  const rawHost = extractRawAuthorityHost(rawAuthority);
  if (!rawHost) {
    return {
      valid: false,
      error: 'The URL must include a valid domain name.',
    };
  }

  // Reject mixed-script confusable IDN homograph domains (e.g. Latin + Cyrillic in the same label)
  if (hasMixedScriptConfusableLabel(rawHost)) {
    return {
      valid: false,
      error:
        'Suspicious mixed-script domain names are not permitted. Check the URL and try again.',
    };
  }

  // Reject obfuscated non-canonical IPv4 encodings (hex, octal, integer, shorthand)
  const rawHostNoTrailingDot = rawHost.toLowerCase().replace(/\.+$/, '');
  if (
    !rawHostNoTrailingDot.includes(':') &&
    tryDecodeAnyIpv4(rawHostNoTrailingDot) !== null &&
    parseCanonicalIpv4Octets(rawHostNoTrailingDot) === null
  ) {
    return {
      valid: false,
      error:
        'Obfuscated IP addresses are not permitted. Enter a standard public domain name.',
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return {
      valid: false,
      error:
        'Enter a valid URL starting with https:// or http:// (for example, https://example.com/page).',
    };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return {
      valid: false,
      error: 'Only http:// and https:// URLs are supported.',
    };
  }

  if (parsed.username || parsed.password) {
    return {
      valid: false,
      error: 'URLs with embedded usernames or passwords are not permitted.',
    };
  }

  if (parsed.port && BLOCKED_DESTINATION_PORTS.has(parsed.port)) {
    return {
      valid: false,
      error: 'Destination URLs targeting restricted network service ports are not permitted.',
    };
  }

  const normalizedUrl = parsed.toString();
  if (normalizedUrl.length > 2048) {
    return {
      valid: false,
      error: 'Destination URLs must be 2,048 characters or fewer.',
    };
  }

  const hostname = parsed.hostname;
  if (!hostname) {
    return {
      valid: false,
      error: 'The URL must include a valid domain name.',
    };
  }

  if (isBlockedDestinationHost(hostname)) {
    return {
      valid: false,
      error:
        'Local, private network, and internal metadata addresses cannot be shortened.',
    };
  }

  // Reject raw IPv6 literals (not public DNS domains) and validate domain / public IPv4 structure
  if (hostname.includes(':')) {
    return {
      valid: false,
      error:
        'Enter a complete public domain name (for example, https://example.com).',
    };
  }

  const hasValidDot =
    hostname.includes('.') &&
    !hostname.startsWith('.') &&
    !hostname.endsWith('.') &&
    !hostname.includes('..');

  if (!hasValidDot || hostname.length > 253) {
    return {
      valid: false,
      error:
        'Enter a complete public domain name (for example, https://example.com).',
    };
  }

  // If not a public dotted-quad IPv4 address, verify every DNS label and the TLD are well-formed
  const isIpv4 = parseCanonicalIpv4Octets(hostname) !== null;
  if (!isIpv4) {
    const labels = hostname.split('.');
    const validLabels = labels.every((label) =>
      /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label),
    );
    const tld = labels[labels.length - 1] ?? '';
    const validTld =
      /^[a-z]{2,63}$/i.test(tld) || /^xn--[a-z0-9-]{1,59}$/i.test(tld);
    if (!validLabels || !validTld) {
      return {
        valid: false,
        error:
          'Enter a complete public domain name (for example, https://example.com).',
      };
    }
  }

  // Prevent redirect loops back into this app's own /r/ endpoint (including percent-encoded paths & default ports)
  const disallowed = new Set<string>();
  if (options?.disallowedHost) {
    disallowed.add(normalizeHostForLoopCheck(options.disallowedHost));
  }
  if (options?.disallowedHosts) {
    for (const h of options.disallowedHosts) {
      if (h) disallowed.add(normalizeHostForLoopCheck(h));
    }
  }
  if (
    disallowed.size === 0 &&
    typeof window !== 'undefined' &&
    window.location?.host
  ) {
    disallowed.add(normalizeHostForLoopCheck(window.location.host));
  }

  const normalizedPathname = decodePathnameSafely(parsed.pathname)
    .replace(/^\/+/, '/')
    .toLowerCase();
  if (
    disallowed.has(normalizeHostForLoopCheck(parsed.host)) &&
    normalizedPathname.startsWith(SHORT_PATH_PREFIX)
  ) {
    return {
      valid: false,
      error:
        'You cannot shorten a TinyRoute redirect URL into another TinyRoute link.',
    };
  }

  return {
    valid: true,
    normalized: normalizedUrl,
  };
}

/**
 * Defensive check for rendering untrusted/stored URLs in JSX anchor href attributes.
 * Permits only valid http:// or https:// URLs without control or bidi spoofing characters.
 */
export function isSafeHttpUrl(rawUrl: string | undefined): boolean {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  const trimmed = rawUrl.trim();
  if (
    !trimmed ||
    hasControlCharacters(trimmed) ||
    SUSPICIOUS_UNICODE_REGEX.test(trimmed)
  ) {
    return false;
  }
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * Validates an optional custom alias for format, length, reserved keywords,
 * and case-insensitive uniqueness among locally known links.
 * Server-side uniqueness is also atomically enforced via Firestore /publicRoutes.
 */
export function validateCustomAlias(
  rawAlias: string,
  existingLinks: ShortLink[],
  excludeId?: string,
): ValidationResult {
  const trimmed = rawAlias.trim();

  if (!trimmed) {
    return { valid: true, normalized: '' };
  }

  if (trimmed.length < 3 || trimmed.length > 32) {
    return {
      valid: false,
      error: 'Custom aliases must be between 3 and 32 characters long.',
    };
  }

  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]*[a-zA-Z0-9]$/.test(trimmed)) {
    return {
      valid: false,
      error:
        'Use only letters, numbers, hyphens (-), or underscores (_), starting and ending with a letter or number.',
    };
  }

  const lower = trimmed.toLowerCase();
  if (RESERVED_ALIASES.has(lower)) {
    return {
      valid: false,
      error: `"${trimmed}" is reserved. Choose a different custom alias.`,
    };
  }

  const duplicate = existingLinks.find(
    (link) =>
      link.id !== excludeId && link.shortCode.toLowerCase() === lower,
  );

  if (duplicate) {
    return {
      valid: false,
      error: `The alias "${trimmed}" is already in use. Choose another alias.`,
    };
  }

  return {
    valid: true,
    normalized: trimmed,
  };
}

/**
 * Generates a unique short code that does not collide with locally known codes.
 */
export function generateShortCode(
  existingLinks: ShortLink[],
  length = 6,
  randomFn: () => number = Math.random,
): string {
  const existingSet = new Set(
    existingLinks.map((link) => link.shortCode.toLowerCase()),
  );

  for (let attempt = 0; attempt < 200; attempt++) {
    let code = '';
    for (let i = 0; i < length; i++) {
      const idx = Math.floor(randomFn() * CODE_ALPHABET.length);
      code += CODE_ALPHABET[idx];
    }
    const lower = code.toLowerCase();
    if (!existingSet.has(lower) && !RESERVED_ALIASES.has(lower)) {
      return code;
    }
  }

  const fallbackSuffix = Date.now().toString(36).slice(-4);
  return `tr${fallbackSuffix}`;
}

/**
 * Normalizes a single tag string (trims, collapses whitespace, caps length).
 */
export function normalizeTag(rawTag: string): string {
  return rawTag
    .trim()
    .replace(/\s+/g, ' ')
    .slice(0, MAX_TAG_LENGTH);
}

/**
 * Parses and deduplicates a list or comma-separated string of tags,
 * strictly enforcing the blueprint cap of 10 tags <= 32 chars each.
 */
export function sanitizeTags(tags: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];

  for (const raw of tags) {
    const cleaned = normalizeTag(raw);
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(cleaned);
    if (result.length >= MAX_TAGS_PER_LINK) break;
  }

  return result;
}

export function collectAllTags(links: ShortLink[]): string[] {
  const map = new Map<string, string>();
  for (const link of links) {
    for (const tag of link.tags ?? []) {
      const key = tag.toLowerCase();
      if (!map.has(key)) {
        map.set(key, tag);
      }
    }
  }
  return Array.from(map.values()).sort((a, b) =>
    a.localeCompare(b, undefined, { sensitivity: 'base' }),
  );
}

export function extractHostname(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

export function formatCreatedDate(isoString: string): string {
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) {
    return 'Unknown date';
  }
  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  }).format(date);
}

export function formatDateTime(isoString: string): string {
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) {
    return 'Unknown time';
  }
  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(date);
}

export interface LinkQueryOptions {
  query: string;
  filter: LinkFilterType;
  status?: LinkStatusFilter;
  tag?: string;
  sort: LinkSortOrder;
}

/**
 * Filters and sorts links deterministically without mutating the source array.
 */
export function filterAndSortLinks(
  links: ShortLink[],
  options: LinkQueryOptions,
): ShortLink[] {
  const normalizedQuery = options.query.trim().toLowerCase();
  const normalizedTag = (options.tag ?? '').trim().toLowerCase();
  const statusFilter = options.status ?? 'all';

  const filtered = links.filter((link) => {
    if (options.filter === 'custom' && !link.isCustomAlias) {
      return false;
    }
    if (options.filter === 'auto' && link.isCustomAlias) {
      return false;
    }
    if (statusFilter === 'active' && !link.isActive) {
      return false;
    }
    if (statusFilter === 'inactive' && link.isActive) {
      return false;
    }
    if (
      normalizedTag &&
      !(link.tags ?? []).some((t) => t.toLowerCase() === normalizedTag)
    ) {
      return false;
    }
    if (!normalizedQuery) {
      return true;
    }
    const shortDisplay = getDisplayShortUrl(link.shortCode).toLowerCase();
    const matchesTag = (link.tags ?? []).some((t) =>
      t.toLowerCase().includes(normalizedQuery),
    );
    return (
      link.originalUrl.toLowerCase().includes(normalizedQuery) ||
      link.shortCode.toLowerCase().includes(normalizedQuery) ||
      shortDisplay.includes(normalizedQuery) ||
      matchesTag
    );
  });

  return [...filtered].sort((a, b) => {
    switch (options.sort) {
      case 'oldest':
        return (
          new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()
        );
      case 'most-clicks':
        if (b.totalClicks !== a.totalClicks) {
          return b.totalClicks - a.totalClicks;
        }
        return (
          new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
        );
      case 'alias-asc':
        return a.shortCode.localeCompare(b.shortCode, undefined, {
          sensitivity: 'base',
        });
      case 'alias-desc':
        return b.shortCode.localeCompare(a.shortCode, undefined, {
          sensitivity: 'base',
        });
      case 'newest':
      default:
        return (
          new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
        );
    }
  });
}
