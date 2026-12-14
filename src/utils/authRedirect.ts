/**
 * Sanitizes post-authentication redirect paths from router location state so
 * users are always returned to a safe in-app route and never bounced to
 * external origins, protocol-relative URLs, backslash-prefixed paths, or auth
 * loop routes.
 */
const AUTH_LOOP_PATHS = new Set(['/login', '/signup', '/forgot-password']);

function hasControlCharacters(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

export function sanitizeAuthRedirectPath(rawPath: unknown): string {
  if (typeof rawPath !== 'string') return '/';
  const trimmed = rawPath.trim();
  if (!trimmed.startsWith('/')) return '/';
  if (trimmed.startsWith('//') || trimmed.includes('\\')) return '/';
  if (hasControlCharacters(trimmed)) return '/';
  if (AUTH_LOOP_PATHS.has(trimmed.toLowerCase())) return '/';
  return trimmed;
}
