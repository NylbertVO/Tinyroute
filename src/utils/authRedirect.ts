/**
 * Sanitizes post-authentication redirect paths from router location state so
 * users are always returned to a safe in-app route and never bounced to
 * external origins, protocol-relative URLs, backslash-prefixed paths, or auth
 * loop routes.
 */
const AUTH_LOOP_PATHS = new Set(['/login', '/signup', '/forgot-password']);

export function sanitizeAuthRedirectPath(rawPath: unknown): string {
  if (typeof rawPath !== 'string') return '/';
  const trimmed = rawPath.trim();
  if (!trimmed.startsWith('/')) return '/';
  if (trimmed.startsWith('//') || trimmed.includes('\\')) return '/';
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) return '/';
  if (AUTH_LOOP_PATHS.has(trimmed.toLowerCase())) return '/';
  return trimmed;
}
