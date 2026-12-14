import { useEffect, useState, type FormEvent } from 'react';
import { Link, Navigate, useLocation } from 'react-router-dom';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Link2,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { sanitizeAuthRedirectPath } from '../utils/authRedirect';

type AuthMode = 'login' | 'signup' | 'forgot';

interface AuthPageProps {
  mode: AuthMode;
}

function GoogleIcon() {
  return (
    <svg className="h-4 w-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
      <path
        fill="#4285F4"
        d="M23.49 12.27c0-.79-.07-1.54-.2-2.27H12v4.3h6.44a5.5 5.5 0 0 1-2.39 3.61v3h3.87c2.26-2.08 3.57-5.15 3.57-8.64Z"
      />
      <path
        fill="#34A853"
        d="M12 24c3.24 0 5.95-1.07 7.93-2.91l-3.87-3c-1.07.72-2.45 1.14-4.06 1.14-3.12 0-5.77-2.11-6.71-4.95H1.29v3.1A12 12 0 0 0 12 24Z"
      />
      <path
        fill="#FBBC05"
        d="M5.29 14.28A7.21 7.21 0 0 1 4.91 12c0-.79.14-1.56.38-2.28v-3.1H1.29A12 12 0 0 0 0 12c0 1.94.46 3.77 1.29 5.38l4-3.1Z"
      />
      <path
        fill="#EA4335"
        d="M12 4.77c1.76 0 3.34.61 4.58 1.8l3.44-3.44C17.94 1.19 15.23 0 12 0A12 12 0 0 0 1.29 6.62l4 3.1c.94-2.84 3.59-4.95 6.71-4.95Z"
      />
    </svg>
  );
}

export function AuthPage({ mode }: AuthPageProps) {
  const {
    user,
    authReady,
    signInWithGoogle,
    signInWithEmail,
    signUpWithEmail,
    sendPasswordReset,
  } = useAuth();
  const location = useLocation();
  const fromPath = sanitizeAuthRedirectPath(
    (location.state as { from?: { pathname?: string } } | null)?.from?.pathname,
  );

  const [displayName, setDisplayName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [googleBusy, setGoogleBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  useEffect(() => {
    setError(null);
    setSuccessMsg(null);
    setPassword('');
  }, [mode]);

  if (authReady && user) {
    return <Navigate to={fromPath} replace />;
  }

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setSuccessMsg(null);

    if (!email.trim()) {
      setError('Please enter your email address.');
      return;
    }

    if (mode !== 'forgot' && password.length < 6) {
      setError('Password must be at least 6 characters long.');
      return;
    }

    setSubmitting(true);
    try {
      // Server-side rate-limit pre-flight check (fails open only on network error)
      try {
        const rateRes = await fetch('/api/auth/check-rate-limit', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: mode, email: email.trim().toLowerCase() }),
        });
        if (rateRes.status === 429) {
          const data = (await rateRes.json().catch(() => ({}))) as {
            error?: string;
          };
          setError(
            data.error ?? 'Too many authentication attempts. Please wait and try again.',
          );
          return;
        }
      } catch {
        // Proceed to Firebase Auth if pre-flight endpoint is temporarily unreachable
      }

      if (mode === 'login') {
        const res = await signInWithEmail(email, password);
        if (!res.ok) setError(res.error ?? 'Sign-in failed.');
        return;
      }

      if (mode === 'signup') {
        const res = await signUpWithEmail(email, password, displayName);
        if (!res.ok) {
          setError(res.error ?? 'Could not create account.');
        }
        return;
      }

      const res = await sendPasswordReset(email);
      if (res.ok) {
        setSuccessMsg(
          `If an account exists for ${email.trim()}, password reset instructions have been sent. Check your inbox.`,
        );
      } else {
        setError(res.error ?? 'Could not send reset email.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleGoogle = async () => {
    setError(null);
    setSuccessMsg(null);
    setGoogleBusy(true);
    try {
      const res = await signInWithGoogle();
      if (!res.ok) {
        setError(res.error ?? 'Google sign-in failed.');
      }
    } finally {
      setGoogleBusy(false);
    }
  };

  const title =
    mode === 'signup'
      ? 'Create your account'
      : mode === 'forgot'
        ? 'Reset your password'
        : 'Sign in to TinyRoute';

  const subtitle =
    mode === 'signup'
      ? 'Start shortening URLs with QR codes, tags, and real click analytics.'
      : mode === 'forgot'
        ? 'Enter your account email and we will send a password reset link.'
        : 'Short links. Simple control. Access your links and live click analytics.';

  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-zinc-50 px-4 py-10 dark:bg-zinc-950">
      <div className="w-full max-w-md">
        {/* Brand Header */}
        <div className="mb-8 flex flex-col items-center text-center">
          <div className="inline-flex items-center gap-2.5 text-zinc-950 dark:text-zinc-50">
            <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-zinc-950 text-white dark:bg-zinc-100 dark:text-zinc-950">
              <Link2 className="h-4.5 w-4.5" aria-hidden="true" />
            </span>
            <span className="font-[var(--font-display)] text-xl font-bold tracking-tight">
              TinyRoute
            </span>
          </div>
          <h1 className="mt-5 text-2xl font-bold tracking-tight text-zinc-950 dark:text-zinc-50">
            {title}
          </h1>
          <p className="mt-1.5 max-w-sm text-sm text-zinc-600 dark:text-zinc-400">
            {subtitle}
          </p>
        </div>

        {/* Auth Card */}
        <div className="rounded-2xl border border-zinc-200 bg-white p-6 sm:p-7 dark:border-zinc-800 dark:bg-zinc-900">
          {mode !== 'forgot' && (
            <>
              <button
                type="button"
                disabled={googleBusy || submitting}
                onClick={handleGoogle}
                className="inline-flex h-11 w-full items-center justify-center gap-2.5 rounded-lg border border-zinc-200 bg-white px-4 text-sm font-medium text-zinc-900 transition-colors hover:bg-zinc-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 disabled:opacity-60 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100 dark:hover:bg-zinc-800"
              >
                <GoogleIcon />
                <span>
                  {googleBusy ? 'Connecting to Google...' : 'Continue with Google'}
                </span>
              </button>

              <div className="my-5 flex items-center gap-3">
                <div className="h-px flex-1 bg-zinc-200 dark:bg-zinc-800" />
                <span className="text-xs text-zinc-400 dark:text-zinc-500">
                  or with email
                </span>
                <div className="h-px flex-1 bg-zinc-200 dark:bg-zinc-800" />
              </div>
            </>
          )}

          {error && (
            <div
              role="alert"
              className="mb-4 flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs leading-relaxed text-red-700 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-300"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{error}</span>
            </div>
          )}

          {successMsg && (
            <div
              role="status"
              className="mb-4 flex items-start gap-2 rounded-lg border border-blue-200 bg-blue-50 px-3.5 py-2.5 text-xs leading-relaxed text-blue-800 dark:border-blue-900/60 dark:bg-blue-950/40 dark:text-blue-200"
            >
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{successMsg}</span>
            </div>
          )}

          <form onSubmit={handleSubmit} noValidate className="space-y-4">
            {mode === 'signup' && (
              <div>
                <label
                  htmlFor="auth-name"
                  className="block text-sm font-medium text-zinc-800 dark:text-zinc-200"
                >
                  Full name
                </label>
                <input
                  id="auth-name"
                  type="text"
                  autoComplete="name"
                  maxLength={120}
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  placeholder="Alex Rivera"
                  className="mt-1.5 block h-11 w-full rounded-lg border border-zinc-200 bg-white px-3.5 text-sm text-zinc-950 placeholder:text-zinc-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-100 dark:placeholder:text-zinc-500"
                />
              </div>
            )}

            <div>
              <label
                htmlFor="auth-email"
                className="block text-sm font-medium text-zinc-800 dark:text-zinc-200"
              >
                Email address
              </label>
              <input
                id="auth-email"
                type="email"
                autoComplete="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@company.com"
                className="mt-1.5 block h-11 w-full rounded-lg border border-zinc-200 bg-white px-3.5 text-sm text-zinc-950 placeholder:text-zinc-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-100 dark:placeholder:text-zinc-500"
              />
            </div>

            {mode !== 'forgot' && (
              <div>
                <div className="flex items-baseline justify-between">
                  <label
                    htmlFor="auth-password"
                    className="block text-sm font-medium text-zinc-800 dark:text-zinc-200"
                  >
                    Password
                  </label>
                  {mode === 'login' && (
                    <Link
                      to="/forgot-password"
                      className="text-xs font-medium text-blue-600 hover:text-blue-700 dark:text-blue-400 dark:hover:text-blue-300"
                    >
                      Forgot password?
                    </Link>
                  )}
                </div>
                <input
                  id="auth-password"
                  type="password"
                  autoComplete={
                    mode === 'signup' ? 'new-password' : 'current-password'
                  }
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••"
                  className="mt-1.5 block h-11 w-full rounded-lg border border-zinc-200 bg-white px-3.5 text-sm text-zinc-950 placeholder:text-zinc-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-100 dark:placeholder:text-zinc-500"
                />
              </div>
            )}

            <button
              type="submit"
              disabled={submitting || googleBusy}
              className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-lg bg-blue-600 px-4 text-sm font-medium text-white transition-colors hover:bg-blue-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2 disabled:opacity-60 dark:focus-visible:ring-offset-zinc-900"
            >
              <span>
                {submitting
                  ? 'Please wait...'
                  : mode === 'signup'
                    ? 'Create account'
                    : mode === 'forgot'
                      ? 'Send reset link'
                      : 'Sign in'}
              </span>
              {!submitting && <ArrowRight className="h-4 w-4" aria-hidden="true" />}
            </button>
          </form>
        </div>

        {/* Footer switch */}
        <p className="mt-5 text-center text-sm text-zinc-600 dark:text-zinc-400">
          {mode === 'login' ? (
            <>
              New to TinyRoute?{' '}
              <Link
                to="/signup"
                className="font-medium text-zinc-950 underline underline-offset-4 hover:text-blue-600 dark:text-zinc-100 dark:hover:text-blue-400"
              >
                Create an account
              </Link>
            </>
          ) : mode === 'signup' ? (
            <>
              Already have an account?{' '}
              <Link
                to="/login"
                className="font-medium text-zinc-950 underline underline-offset-4 hover:text-blue-600 dark:text-zinc-100 dark:hover:text-blue-400"
              >
                Sign in
              </Link>
            </>
          ) : (
            <Link
              to="/login"
              className="inline-flex items-center gap-1.5 font-medium text-zinc-950 hover:text-blue-600 dark:text-zinc-100 dark:hover:text-blue-400"
            >
              <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Back to sign in</span>
            </Link>
          )}
        </p>
      </div>
    </div>
  );
}
