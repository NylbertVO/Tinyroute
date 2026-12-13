import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const rules = fs.readFileSync(new URL('./firestore.rules', import.meta.url), 'utf8');
const blueprint = JSON.parse(
  fs.readFileSync(new URL('./firebase-blueprint.json', import.meta.url), 'utf8'),
);

test('firestore.rules starts with rules_version 2 and default-deny safety net', () => {
  assert.match(rules, /rules_version\s*=\s*'2';/);
  assert.match(rules, /match \/\{document=\*\*\}\s*\{\s*allow read, write: if false;\s*\}/);
});

test('every collection in firebase-blueprint.json has a matching rule block', () => {
  const paths = Object.keys(blueprint.firestore);
  assert.ok(paths.includes('/users/{userId}'));
  assert.ok(paths.includes('/users/{userId}/links/{linkId}'));
  assert.ok(paths.includes('/users/{userId}/clicks/{clickId}'));
  assert.ok(paths.includes('/publicRoutes/{shortCodeLower}'));
  assert.ok(paths.includes('/adminRoles/{adminUid}'));
  assert.ok(paths.includes('/adminAuditLogs/{logId}'));

  assert.match(rules, /match \/users\/\{userId\}/);
  assert.match(rules, /match \/links\/\{linkId\}/);
  assert.match(rules, /match \/clicks\/\{clickId\}/);
  assert.match(rules, /match \/publicRoutes\/\{shortCodeLower\}/);
  assert.match(rules, /match \/adminRoles\/\{adminUid\}/);
  assert.match(rules, /match \/adminAuditLogs\/\{logId\}/);
});

test('rules enforce PII isolation, admin-only listing, verified writes, and server timestamps', () => {
  assert.match(rules, /request\.auth\.token\.email_verified == true/);
  assert.match(rules, /match \/users\/\{userId\}[\s\S]*allow list: if isAdmin\(\);/);
  assert.match(rules, /match \/publicRoutes\/\{shortCodeLower\}[\s\S]*allow list: if isAdmin\(\);/);
  assert.match(rules, /incoming\(\)\.createdAt == request\.time/);
  assert.match(rules, /incoming\(\)\.updatedAt == request\.time/);
  assert.match(rules, /incoming\(\)\.clickedAt == request\.time/);
});

test('rules prevent self-promotion to admin and protect audit logs as append-only', () => {
  assert.match(
    rules,
    /match \/adminRoles\/\{adminUid\}[\s\S]*allow list: if false;[\s\S]*allow create, update, delete: if false;/,
  );
  assert.match(
    rules,
    /match \/adminAuditLogs\/\{logId\}[\s\S]*allow create: if isValidId\(logId\)[\s\S]*incoming\(\)\.adminUid == request\.auth\.uid[\s\S]*incoming\(\)\.timestamp == request\.time;[\s\S]*allow update, delete: if false;/,
  );
  assert.match(rules, /userId != request\.auth\.uid/);
  assert.match(rules, /isAccountActive\(userId\)/);
});

test('rules enforce atomic pairing between links, publicRoutes, and click events', () => {
  assert.match(rules, /existsAfter\(\/databases\/\$\(database\)\/documents\/publicRoutes\/\$\(incoming\(\)\.shortCodeLower\)\)/);
  assert.match(rules, /existsAfter\(\/databases\/\$\(database\)\/documents\/users\/\$\(userId\)\/clicks\/\$\(incoming\(\)\.lastClickId\)\)/);
  assert.match(rules, /incoming\(\)\.totalClicks == existing\(\)\.totalClicks \+ 1/);
});

test('rules enforce allowlist keys and schema validation on every entity', () => {
  assert.match(rules, /isValidUserProfile\(incoming\(\), userId\)/);
  assert.match(rules, /isValidShortLink\(incoming\(\), userId, linkId\)/);
  assert.match(rules, /isValidPublicRoute\(incoming\(\), shortCodeLower\)/);
  assert.match(rules, /isValidClickEvent\(incoming\(\), userId, clickId\)/);
  assert.match(rules, /isValidAuditLog\(incoming\(\), logId\)/);
  assert.match(rules, /affectedKeys\(\)\.hasOnly\(/);
});

test('rules tighten HTTP URL authority validation and keep visitorIp isolated to owner/admin clicks', () => {
  const urlRegexMatch = rules.match(/url\.matches\('([^']+)'\)/);
  assert.ok(urlRegexMatch, 'isValidHttpUrl must use url.matches');
  const jsRegex = new RegExp(urlRegexMatch[1].replace(/\\\\/g, '\\'));

  assert.equal(jsRegex.test('https://example.com/path?x=1#top'), true);
  assert.equal(jsRegex.test('https://medium.com/@author/post'), true);
  assert.equal(jsRegex.test('https://example.com?q=search'), true);
  assert.equal(jsRegex.test('https://trusted.com@evil.com/phish'), false);
  assert.equal(jsRegex.test('https://user:pass@example.com/x'), false);
  assert.equal(jsRegex.test('https://example.com/has space'), false);
  assert.equal(jsRegex.test('javascript:alert(1)'), false);

  // Ensure publicRoutes schema never allows visitorIp or email fields
  const publicRouteFn = rules.match(/function isValidPublicRoute[\s\S]*?\n    \}/);
  assert.ok(publicRouteFn);
  assert.equal(publicRouteFn[0].includes('visitorIp'), false);
  assert.equal(publicRouteFn[0].includes('email'), false);
});

test('firestore.rules.proposed denies forged clicks, locks click counters, closes publicRoutes get, validates all 10 tags, and validates visitorIp format', () => {
  const proposed = fs.readFileSync(
    new URL('./firestore.rules.proposed', import.meta.url),
    'utf8',
  );

  // 1. Unauthenticated/client click creation denied
  assert.match(
    proposed,
    /match \/clicks\/\{clickId\}[\s\S]*allow create: if false;/,
  );

  // 2. Unauthenticated click counter increments removed on both links and publicRoutes
  assert.equal(proposed.includes('existing().totalClicks + 1'), false);
  assert.match(
    proposed,
    /match \/links\/\{linkId\}[\s\S]*incoming\(\)\.totalClicks == existing\(\)\.totalClicks/,
  );
  assert.match(
    proposed,
    /match \/publicRoutes\/\{shortCodeLower\}[\s\S]*incoming\(\)\.totalClicks == existing\(\)\.totalClicks/,
  );

  // 3. Public unauthenticated get on /publicRoutes closed (only owner or admin)
  assert.match(
    proposed,
    /match \/publicRoutes\/\{shortCodeLower\}[\s\S]*allow get: if isValidShortCodeLower\(shortCodeLower\)\s*&& \(isAdmin\(\) \|\| \(isSignedIn\(\) && resource\.data\.ownerId == request\.auth\.uid\)\);/,
  );

  // 4. All 10 tag indices (0..9) validated
  for (let i = 0; i < 10; i++) {
    assert.ok(
      proposed.includes(`isValidTagAt(tags, ${i})`),
      `Expected isValidTagAt(tags, ${i}) in firestore.rules.proposed`,
    );
  }

  // 5. visitorIp format validated against IP/CIDR or Unavailable
  const ipRegexMatch = proposed.match(/ip\.matches\('([^']+)'\)/);
  assert.ok(ipRegexMatch, 'Expected visitorIp regex in firestore.rules.proposed');
  const ipRegex = new RegExp(ipRegexMatch[1].replace(/\\\\/g, '\\'));
  assert.equal(ipRegex.test('203.0.113.0/24'), true);
  assert.equal(ipRegex.test('2001:db8:85a3::/48'), true);
  assert.equal(ipRegex.test('198.51.100.42'), true);
  assert.equal(ipRegex.test('forged-text-payload'), false);
  assert.equal(ipRegex.test('<script>alert(1)</script>'), false);

  // 6. adminRoles non-writable & adminAuditLogs append-only preserved
  assert.match(
    proposed,
    /match \/adminRoles\/\{adminUid\}[\s\S]*allow create, update, delete: if false;/,
  );
  assert.match(
    proposed,
    /match \/adminAuditLogs\/\{logId\}[\s\S]*allow update, delete: if false;/,
  );
});
