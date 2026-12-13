import test from 'node:test';
import assert from 'node:assert/strict';
import { sanitizeAuthRedirectPath } from './authRedirect';

test('sanitizeAuthRedirectPath allows safe in-app routes and rejects external, protocol-relative, backslash, control-char, and auth-loop paths', () => {
  assert.equal(sanitizeAuthRedirectPath('/links'), '/links');
  assert.equal(sanitizeAuthRedirectPath('/links/lnk_123'), '/links/lnk_123');
  assert.equal(sanitizeAuthRedirectPath('/admin/users'), '/admin/users');
  assert.equal(sanitizeAuthRedirectPath('/analytics'), '/analytics');

  // Unsafe or non-in-app paths default back to '/'
  assert.equal(sanitizeAuthRedirectPath(undefined), '/');
  assert.equal(sanitizeAuthRedirectPath(null), '/');
  assert.equal(sanitizeAuthRedirectPath(''), '/');
  assert.equal(sanitizeAuthRedirectPath('https://evil.example/phish'), '/');
  assert.equal(sanitizeAuthRedirectPath('//evil.example/phish'), '/');
  assert.equal(sanitizeAuthRedirectPath('/\\evil.example'), '/');
  assert.equal(sanitizeAuthRedirectPath('/links\r\nSet-Cookie: a=b'), '/');
  assert.equal(sanitizeAuthRedirectPath('/login'), '/');
  assert.equal(sanitizeAuthRedirectPath('/signup'), '/');
  assert.equal(sanitizeAuthRedirectPath('/forgot-password'), '/');
  assert.equal(sanitizeAuthRedirectPath('/LOGIN'), '/');
});
