import { useEffect, useState, type ReactNode } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { adminApi } from '../utils/adminApi';

/**
 * Route guard for /admin/*.
 * Always verifies administrator privileges directly against the backend
 * (/api/admin/session) rather than trusting any frontend-only flag.
 */
export function AdminRoute({ children }: { children: ReactNode }) {
  const { user, authReady, isEmailVerified, accountStatus } = useAuth();
  const location = useLocation();
  const [status, setStatus] = useState<'checking' | 'allowed' | 'denied'>(
    'checking',
  );

  useEffect(() => {
    if (!authReady) return;
    if (!user || !isEmailVerified || accountStatus === 'disabled') {
      setStatus('denied');
      return;
    }

    let cancelled = false;
    setStatus('checking');

    adminApi
      .checkSession()
      .then((res) => {
        if (!cancelled) {
          setStatus(res.isAdmin === true ? 'allowed' : 'denied');
        }
      })
      .catch(() => {
        if (!cancelled) {
          setStatus('denied');
        }
      });

    return () => {
      cancelled = true;
    };
  }, [authReady, user, isEmailVerified, accountStatus]);

  if (!authReady || status === 'checking') {
    return (
      <div className="flex min-h-screen items-center justify-center bg-zinc-50 dark:bg-zinc-950">
        <div className="flex flex-col items-center gap-3">
          <div className="h-7 w-7 animate-spin rounded-full border-2 border-zinc-300 border-t-blue-600 dark:border-zinc-700 dark:border-t-blue-500" />
          <p className="text-xs font-medium text-zinc-500 dark:text-zinc-400">
            Verifying administrator session...
          </p>
        </div>
      </div>
    );
  }

  if (!user) {
    return <Navigate to="/login" state={{ from: location }} replace />;
  }

  if (status !== 'allowed') {
    return <Navigate to="/" replace />;
  }

  return <>{children}</>;
}
