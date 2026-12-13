import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertCircle, ArrowUpRight, RefreshCw } from 'lucide-react';
import type { AdminOverviewData } from '../../types/admin';
import { adminApi } from '../../utils/adminApi';
import { formatCreatedDate, formatDateTime } from '../../utils/urlUtils';

const ACTION_LABELS: Record<string, string> = {
  USER_DISABLED: 'Account disabled',
  USER_ENABLED: 'Account enabled',
  USER_REMOVED: 'Account removed',
  LINK_DISABLED: 'Link disabled',
  LINK_ENABLED: 'Link enabled',
  LINK_DELETED: 'Link deleted',
  SENSITIVE_VISITOR_RECORDS_ACCESSED: 'Visitor records inspected',
};

export function AdminOverviewPage() {
  const [data, setData] = useState<AdminOverviewData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadOverview = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await adminApi.getOverview();
      setData(res);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to load platform overview.',
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  return (
    <div className="space-y-8">
      <header className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-zinc-950 sm:text-3xl dark:text-zinc-50">
            Admin overview
          </h1>
          <p className="mt-1.5 text-sm text-zinc-600 dark:text-zinc-400">
            Live platform totals, recent registrations, and verified administrative activity.
          </p>
        </div>

        <button
          type="button"
          disabled={loading}
          onClick={() => void loadOverview()}
          className="inline-flex h-10 items-center justify-center gap-2 rounded-lg border border-zinc-200 bg-white px-3.5 text-sm font-medium text-zinc-700 transition-colors hover:bg-zinc-50 disabled:opacity-50 whitespace-nowrap shrink-0 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
        >
          <RefreshCw
            className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`}
            aria-hidden="true"
          />
          <span>Refresh</span>
        </button>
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

      {/* KPI Strip */}
      <section aria-label="Platform metrics">
        {loading && !data ? (
          <div className="grid grid-cols-2 gap-4 lg:grid-cols-5">
            {Array.from({ length: 5 }).map((_, i) => (
              <div
                key={i}
                className="h-24 animate-pulse rounded-2xl border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900"
              />
            ))}
          </div>
        ) : data ? (
          <div className="grid grid-cols-2 gap-4 lg:grid-cols-5">
            <div className="rounded-2xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-zinc-900">
              <p className="text-xs font-medium text-zinc-500 dark:text-zinc-400">
                Registered users
              </p>
              <p className="mt-1.5 font-mono text-2xl font-semibold tabular-nums text-zinc-950 dark:text-zinc-50">
                {data.stats.totalUsers}
              </p>
              {data.stats.disabledUsers > 0 && (
                <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
                  {data.stats.disabledUsers} disabled
                </p>
              )}
            </div>

            <div className="rounded-2xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-zinc-900">
              <p className="text-xs font-medium text-zinc-500 dark:text-zinc-400">
                Shortened links
              </p>
              <p className="mt-1.5 font-mono text-2xl font-semibold tabular-nums text-zinc-950 dark:text-zinc-50">
                {data.stats.totalLinks}
              </p>
            </div>

            <div className="rounded-2xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-zinc-900">
              <p className="text-xs font-medium text-zinc-500 dark:text-zinc-400">
                Recorded clicks
              </p>
              <p className="mt-1.5 font-mono text-2xl font-semibold tabular-nums text-zinc-950 dark:text-zinc-50">
                {data.stats.totalClicks}
              </p>
            </div>

            <div className="rounded-2xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-zinc-900">
              <p className="text-xs font-medium text-zinc-500 dark:text-zinc-400">
                Active links
              </p>
              <p className="mt-1.5 font-mono text-2xl font-semibold tabular-nums text-emerald-700 dark:text-emerald-400">
                {data.stats.activeLinks}
              </p>
            </div>

            <div className="col-span-2 rounded-2xl border border-zinc-200 bg-white p-5 lg:col-span-1 dark:border-zinc-800 dark:bg-zinc-900">
              <p className="text-xs font-medium text-zinc-500 dark:text-zinc-400">
                Disabled links
              </p>
              <p className="mt-1.5 font-mono text-2xl font-semibold tabular-nums text-amber-700 dark:text-amber-400">
                {data.stats.disabledLinks}
              </p>
            </div>
          </div>
        ) : null}
      </section>

      {data && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          {/* Recent Registrations */}
          <section className="rounded-2xl border border-zinc-200 bg-white p-5 sm:p-6 dark:border-zinc-800 dark:bg-zinc-900">
            <div className="mb-4 flex items-center justify-between gap-2">
              <h2 className="text-base font-semibold text-zinc-950 dark:text-zinc-50">
                Recent registrations
              </h2>
              <Link
                to="/admin/users"
                className="inline-flex items-center gap-1 text-xs font-medium text-blue-600 hover:text-blue-700 dark:text-blue-400 dark:hover:text-blue-300"
              >
                <span>View all</span>
                <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
              </Link>
            </div>

            {data.recentRegistrations.length === 0 ? (
              <p className="py-6 text-center text-sm text-zinc-500 dark:text-zinc-400">
                No registered users yet.
              </p>
            ) : (
              <div className="divide-y divide-zinc-100 dark:divide-zinc-800">
                {data.recentRegistrations.map((u) => (
                  <div
                    key={u.uid}
                    className="flex items-center justify-between gap-3 py-3 first:pt-0 last:pb-0"
                  >
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium text-zinc-950 dark:text-zinc-100">
                        {u.displayName}
                      </p>
                      <p className="truncate text-xs text-zinc-500 dark:text-zinc-400">
                        {u.email}
                      </p>
                    </div>
                    <div className="text-right shrink-0">
                      <p className="font-mono text-xs tabular-nums text-zinc-700 dark:text-zinc-300">
                        {u.linkCount} {u.linkCount === 1 ? 'link' : 'links'}
                      </p>
                      <p className="text-xs tabular-nums text-zinc-400 dark:text-zinc-500">
                        {formatCreatedDate(u.createdAt)}
                      </p>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* Recent Administrative Activity */}
          <section className="rounded-2xl border border-zinc-200 bg-white p-5 sm:p-6 dark:border-zinc-800 dark:bg-zinc-900">
            <div className="mb-4 flex items-center justify-between gap-2">
              <h2 className="text-base font-semibold text-zinc-950 dark:text-zinc-50">
                Recent platform activity
              </h2>
              <Link
                to="/admin/logs"
                className="inline-flex items-center gap-1 text-xs font-medium text-blue-600 hover:text-blue-700 dark:text-blue-400 dark:hover:text-blue-300"
              >
                <span>Audit logs</span>
                <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
              </Link>
            </div>

            {data.recentActivity.length === 0 ? (
              <p className="py-6 text-center text-sm text-zinc-500 dark:text-zinc-400">
                No administrative actions recorded yet. Moderation events and audited inspections will appear here.
              </p>
            ) : (
              <div className="divide-y divide-zinc-100 dark:divide-zinc-800">
                {data.recentActivity.map((entry) => (
                  <div
                    key={entry.id}
                    className="flex items-start justify-between gap-3 py-3 first:pt-0 last:pb-0"
                  >
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-zinc-950 dark:text-zinc-100">
                        {ACTION_LABELS[entry.action] ?? entry.action}
                      </p>
                      <p className="truncate text-xs text-zinc-500 dark:text-zinc-400">
                        {entry.targetLabel || entry.targetId} · by{' '}
                        {entry.adminEmail}
                      </p>
                    </div>
                    <span className="text-xs tabular-nums text-zinc-400 whitespace-nowrap shrink-0 dark:text-zinc-500">
                      {formatDateTime(entry.timestamp)}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      )}

      {/* Recently Created Platform Links */}
      {data && (
        <section className="rounded-2xl border border-zinc-200 bg-white p-5 sm:p-6 dark:border-zinc-800 dark:bg-zinc-900">
          <div className="mb-4 flex items-center justify-between gap-2">
            <h2 className="text-base font-semibold text-zinc-950 dark:text-zinc-50">
              Latest shortened links
            </h2>
            <Link
              to="/admin/links"
              className="inline-flex items-center gap-1 text-xs font-medium text-blue-600 hover:text-blue-700 dark:text-blue-400 dark:hover:text-blue-300"
            >
              <span>Manage links</span>
              <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
            </Link>
          </div>

          {data.recentLinks.length === 0 ? (
            <p className="py-6 text-center text-sm text-zinc-500 dark:text-zinc-400">
              No shortened links have been created on the platform yet.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[600px] border-collapse text-left text-sm">
                <thead>
                  <tr className="border-b border-zinc-200 text-xs font-medium text-zinc-500 dark:border-zinc-800 dark:text-zinc-400">
                    <th scope="col" className="pb-2.5 pr-4">
                      Short code
                    </th>
                    <th scope="col" className="pb-2.5 pr-4">
                      Destination
                    </th>
                    <th scope="col" className="pb-2.5 pr-4">
                      Owner
                    </th>
                    <th scope="col" className="pb-2.5 pr-4">
                      Status
                    </th>
                    <th scope="col" className="pb-2.5 text-right">
                      Clicks
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800">
                  {data.recentLinks.map((link) => (
                    <tr key={`${link.ownerId}_${link.linkId}`}>
                      <td className="py-3 pr-4 font-mono text-xs font-semibold text-blue-600 whitespace-nowrap dark:text-blue-400">
                        /r/{link.shortCode}
                      </td>
                      <td className="max-w-xs truncate py-3 pr-4 text-xs text-zinc-600 dark:text-zinc-300">
                        {link.originalUrl}
                      </td>
                      <td className="py-3 pr-4 text-xs text-zinc-500 whitespace-nowrap dark:text-zinc-400">
                        {link.ownerEmail}
                      </td>
                      <td className="py-3 pr-4 text-xs font-medium whitespace-nowrap">
                        <span
                          className={
                            link.isActive
                              ? 'text-emerald-700 dark:text-emerald-400'
                              : 'text-amber-700 dark:text-amber-400'
                          }
                        >
                          {link.isActive ? 'Active' : 'Disabled'}
                        </span>
                      </td>
                      <td className="py-3 text-right font-mono text-xs tabular-nums text-zinc-900 dark:text-zinc-100">
                        {link.totalClicks}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
