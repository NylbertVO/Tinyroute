import { useEffect, useState } from 'react';
import { AlertCircle, ShieldCheck } from 'lucide-react';
import type { AdminSettingsInfo } from '../../types/admin';
import { adminApi } from '../../utils/adminApi';

export function AdminSettingsPage() {
  const [info, setInfo] = useState<AdminSettingsInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    adminApi
      .getSettings()
      .then((res) => {
        if (!cancelled) setInfo(res);
      })
      .catch((err) => {
        if (!cancelled) {
          setError(
            err instanceof Error
              ? err.message
              : 'Unable to load administrator settings.',
          );
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <div className="space-y-8">
      <header>
        <h1 className="text-2xl font-bold tracking-tight text-zinc-950 sm:text-3xl dark:text-zinc-50">
          Admin settings
        </h1>
        <p className="mt-1.5 text-sm text-zinc-600 dark:text-zinc-400">
          Review active administrator authorization, privacy safeguards, and audit log policies.
        </p>
      </header>

      {error && (
        <div
          role="alert"
          className="flex items-start gap-2.5 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-300"
        >
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}

      {loading && !info ? (
        <div className="space-y-4">
          <div className="h-44 animate-pulse rounded-2xl border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900" />
          <div className="h-56 animate-pulse rounded-2xl border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900" />
        </div>
      ) : info ? (
        <>
          <section className="rounded-2xl border border-zinc-200 bg-white p-5 sm:p-6 dark:border-zinc-800 dark:bg-zinc-900">
            <div className="flex items-center gap-2.5">
              <ShieldCheck
                className="h-5 w-5 text-blue-600 dark:text-blue-400"
                aria-hidden="true"
              />
              <h2 className="text-base font-semibold text-zinc-950 dark:text-zinc-50">
                Administrator authorization
              </h2>
            </div>

            <dl className="mt-4 divide-y divide-zinc-100 text-sm dark:divide-zinc-800">
              <div className="flex flex-col gap-1 py-3 sm:flex-row sm:justify-between">
                <dt className="text-zinc-500 dark:text-zinc-400">
                  Signed-in administrator
                </dt>
                <dd className="font-medium text-zinc-950 dark:text-zinc-100">
                  {info.currentAdminEmail}
                </dd>
              </div>
              <div className="flex flex-col gap-1 py-3 sm:flex-row sm:justify-between">
                <dt className="text-zinc-500 dark:text-zinc-400">
                  Verified Firebase UID
                </dt>
                <dd className="font-mono text-xs text-zinc-900 dark:text-zinc-100">
                  {info.currentAdminUid}
                </dd>
              </div>
              <div className="flex flex-col gap-1 py-3 sm:flex-row sm:justify-between">
                <dt className="text-zinc-500 dark:text-zinc-400">
                  Allowlisted administrator UIDs
                </dt>
                <dd className="font-mono text-xs font-medium text-zinc-950 dark:text-zinc-100">
                  {info.configuredAdminCount} configured via server environment
                </dd>
              </div>
              <div className="flex flex-col gap-1 py-3 sm:flex-row sm:justify-between">
                <dt className="text-zinc-500 dark:text-zinc-400">
                  Firebase project
                </dt>
                <dd className="font-mono text-xs text-zinc-900 dark:text-zinc-100">
                  {info.projectId}
                </dd>
              </div>
            </dl>
          </section>

          <section className="rounded-2xl border border-zinc-200 bg-white p-5 sm:p-6 dark:border-zinc-800 dark:bg-zinc-900">
            <h2 className="text-base font-semibold text-zinc-950 dark:text-zinc-50">
              Privacy, visitor IP &amp; governance policies
            </h2>

            <dl className="mt-4 divide-y divide-zinc-100 text-sm dark:divide-zinc-800">
              <div className="py-3">
                <dt className="font-medium text-zinc-900 dark:text-zinc-100">
                  Link-owner visitor records
                </dt>
                <dd className="mt-1 text-xs leading-relaxed text-zinc-600 dark:text-zinc-400">
                  {info.privacyPolicy.ownerAccess}
                </dd>
              </div>
              <div className="py-3">
                <dt className="font-medium text-zinc-900 dark:text-zinc-100">
                  Administrative visitor IP access
                </dt>
                <dd className="mt-1 text-xs leading-relaxed text-zinc-600 dark:text-zinc-400">
                  {info.privacyPolicy.adminAccess}
                </dd>
              </div>
              <div className="py-3">
                <dt className="font-medium text-zinc-900 dark:text-zinc-100">
                  Public redirect data minimization
                </dt>
                <dd className="mt-1 text-xs leading-relaxed text-zinc-600 dark:text-zinc-400">
                  {info.privacyPolicy.publicExposure}
                </dd>
              </div>
              <div className="py-3">
                <dt className="font-medium text-zinc-900 dark:text-zinc-100">
                  Audit log immutability
                </dt>
                <dd className="mt-1 text-xs leading-relaxed text-zinc-600 dark:text-zinc-400">
                  {info.privacyPolicy.auditRetention}
                </dd>
              </div>
              <div className="py-3">
                <dt className="font-medium text-zinc-900 dark:text-zinc-100">
                  Account removal scope
                </dt>
                <dd className="mt-1 text-xs leading-relaxed text-zinc-600 dark:text-zinc-400">
                  {info.privacyPolicy.authAccountDeletionNote}
                </dd>
              </div>
            </dl>
          </section>
        </>
      ) : null}
    </div>
  );
}
