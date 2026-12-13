import { useState, type ReactNode } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { CheckCircle2, LogOut, Mail, RefreshCw, ShieldBan } from 'lucide-react';
import { useAuth } from '../context/AuthContext';

export function ProtectedRoute({ children }: { children: ReactNode }) {
  const {
    user,
    authReady,
    isEmailVerified,
    accountStatus,
    disabledReason,
    sendVerification,
    refreshAuthUser,
    logout,
  } = useAuth();
  const location = useLocation();
  const [sending, setSending] = useState(false);
  const [checking, setChecking] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);

  if (!authReady) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-zinc-50 dark:bg-zinc-950">
        <div className="flex flex-col items-center gap-3">
          <div className="h-7 w-7 animate-spin rounded-full border-2 border-zinc-300 border-t-blue-600 dark:border-zinc-700 dark:border-t-blue-500" />
          <p className="text-xs font-medium text-zinc-500 dark:text-zinc-400">
            Loading workspace...
          </p>
        </div>
      </div>
    );
  }

  if (!user) {
    return <Navigate to="/login" state={{ from: location }} replace />;
  }

  if (!isEmailVerified) {
    const handleResend = async () => {
      setSending(true);
      setFeedback(null);
      try {
        const res = await sendVerification();
        setFeedback(
          res.ok
            ? 'Verification email sent. Check your inbox and spam folder.'
            : (res.error ?? 'Could not send verification email.'),
        );
      } catch {
        setFeedback('Could not send verification email right now. Please try again.');
      } finally {
        setSending(false);
      }
    };

    const handleRefresh = async () => {
      setChecking(true);
      setFeedback(null);
      try {
        const verified = await refreshAuthUser();
        if (!verified) {
          setFeedback('Email is not verified yet. Click the link in your inbox first.');
        }
      } catch {
        setFeedback(
          'Unable to check verification status right now. Check your connection and try again.',
        );
      } finally {
        setChecking(false);
      }
    };

    return (
      <div className="flex min-h-screen items-center justify-center bg-zinc-50 p-4 dark:bg-zinc-950">
        <div className="w-full max-w-md rounded-2xl border border-zinc-200 bg-white p-6 sm:p-8 dark:border-zinc-800 dark:bg-zinc-900">
          <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-blue-50 text-blue-600 dark:bg-blue-950/60 dark:text-blue-400">
            <Mail className="h-5 w-5" aria-hidden="true" />
          </div>
          <h1 className="mt-4 text-xl font-bold tracking-tight text-zinc-950 dark:text-zinc-50">
            Verify your email
          </h1>
          <p className="mt-2 text-sm leading-relaxed text-zinc-600 dark:text-zinc-400">
            We sent a verification link to{' '}
            <strong className="font-medium text-zinc-950 dark:text-zinc-100">
              {user.email}
            </strong>
            . Confirm your address to create and manage short links securely.
          </p>

          {feedback && (
            <p
              role="status"
              className="mt-4 rounded-lg border border-zinc-200 bg-zinc-50 px-3.5 py-2.5 text-xs text-zinc-700 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-300"
            >
              {feedback}
            </p>
          )}

          <div className="mt-6 space-y-2.5">
            <button
              type="button"
              disabled={checking}
              onClick={handleRefresh}
              className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-lg bg-blue-600 px-4 text-sm font-medium text-white transition-colors hover:bg-blue-700 disabled:opacity-60"
            >
              {checking ? (
                <RefreshCw className="h-4 w-4 animate-spin" aria-hidden="true" />
              ) : (
                <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
              )}
              <span>I&apos;ve verified my email</span>
            </button>

            <button
              type="button"
              disabled={sending}
              onClick={handleResend}
              className="inline-flex h-10 w-full items-center justify-center rounded-lg border border-zinc-200 bg-white px-4 text-sm font-medium text-zinc-700 transition-colors hover:bg-zinc-50 disabled:opacity-60 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
            >
              {sending ? 'Sending...' : 'Resend verification email'}
            </button>

            <button
              type="button"
              onClick={() => void logout()}
              className="inline-flex h-10 w-full items-center justify-center gap-1.5 rounded-lg px-4 text-sm font-medium text-zinc-500 transition-colors hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
            >
              <LogOut className="h-4 w-4" aria-hidden="true" />
              <span>Sign out</span>
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (accountStatus === 'disabled') {
    return (
      <div className="flex min-h-screen items-center justify-center bg-zinc-50 p-4 dark:bg-zinc-950">
        <div className="w-full max-w-md rounded-2xl border border-zinc-200 bg-white p-6 sm:p-8 dark:border-zinc-800 dark:bg-zinc-900">
          <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-red-50 text-red-600 dark:bg-red-950/60 dark:text-red-400">
            <ShieldBan className="h-5 w-5" aria-hidden="true" />
          </div>
          <h1 className="mt-4 text-xl font-bold tracking-tight text-zinc-950 dark:text-zinc-50">
            Account disabled
          </h1>
          <p className="mt-2 text-sm leading-relaxed text-zinc-600 dark:text-zinc-400">
            Your TinyRoute account ({user.email}) has been disabled by an administrator. You cannot create or manage links while this restriction is active.
          </p>
          {disabledReason && (
            <p className="mt-3 rounded-lg border border-zinc-200 bg-zinc-50 px-3.5 py-2.5 text-xs text-zinc-700 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-300">
              Reason: {disabledReason}
            </p>
          )}
          <div className="mt-6">
            <button
              type="button"
              onClick={() => void logout()}
              className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-lg bg-zinc-950 px-4 text-sm font-medium text-white transition-colors hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-950 dark:hover:bg-zinc-200"
            >
              <LogOut className="h-4 w-4" aria-hidden="true" />
              <span>Sign out</span>
            </button>
          </div>
        </div>
      </div>
    );
  }

  return <>{children}</>;
}
