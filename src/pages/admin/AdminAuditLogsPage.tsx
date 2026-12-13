import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertCircle, RefreshCw, Search } from 'lucide-react';
import type {
  AdminAuditLogEntry,
  AuditAction,
  PaginatedResponse,
} from '../../types/admin';
import { adminApi } from '../../utils/adminApi';
import { formatDateTime } from '../../utils/urlUtils';
import { PaginationControls } from '../../components/admin/PaginationControls';

const ACTION_OPTIONS: { value: 'all' | AuditAction; label: string }[] = [
  { value: 'all', label: 'All actions' },
  { value: 'USER_DISABLED', label: 'Account disabled' },
  { value: 'USER_ENABLED', label: 'Account enabled' },
  { value: 'USER_REMOVED', label: 'Account removed' },
  { value: 'LINK_DISABLED', label: 'Link disabled' },
  { value: 'LINK_ENABLED', label: 'Link enabled' },
  { value: 'LINK_DELETED', label: 'Link deleted' },
  {
    value: 'SENSITIVE_VISITOR_RECORDS_ACCESSED',
    label: 'Visitor records inspected',
  },
];

const ACTION_LABEL_MAP = Object.fromEntries(
  ACTION_OPTIONS.map((o) => [o.value, o.label]),
);

export function AdminAuditLogsPage() {
  const [query, setQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [actionFilter, setActionFilter] = useState<'all' | AuditAction>('all');
  const [resultFilter, setResultFilter] = useState<'all' | 'success' | 'failure'>(
    'all',
  );
  const [page, setPage] = useState(1);
  const [data, setData] =
    useState<PaginatedResponse<AdminAuditLogEntry> | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedQuery(query.trim());
      setPage(1);
    }, 220);
    return () => window.clearTimeout(timer);
  }, [query]);

  const loadRequestIdRef = useRef(0);

  const loadLogs = useCallback(async () => {
    const reqId = ++loadRequestIdRef.current;
    setLoading(true);
    setError(null);
    try {
      const res = await adminApi.listAuditLogs({
        q: debouncedQuery,
        action: actionFilter,
        result: resultFilter,
        page,
        pageSize: 20,
      });
      if (reqId !== loadRequestIdRef.current) return;
      setData(res);
    } catch (err) {
      if (reqId !== loadRequestIdRef.current) return;
      setError(
        err instanceof Error ? err.message : 'Unable to load audit logs.',
      );
    } finally {
      if (reqId === loadRequestIdRef.current) {
        setLoading(false);
      }
    }
  }, [debouncedQuery, actionFilter, resultFilter, page]);

  useEffect(() => {
    void loadLogs();
  }, [loadLogs]);

  return (
    <div className="space-y-6">
      <header className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-zinc-950 sm:text-3xl dark:text-zinc-50">
            Activity logs
          </h1>
          <p className="mt-1.5 text-sm text-zinc-600 dark:text-zinc-400">
            Immutable security and administrative audit trail protected against modification or deletion.
          </p>
        </div>

        <button
          type="button"
          disabled={loading}
          onClick={() => void loadLogs()}
          className="inline-flex h-10 items-center justify-center gap-2 rounded-lg border border-zinc-200 bg-white px-3.5 text-sm font-medium text-zinc-700 transition-colors hover:bg-zinc-50 disabled:opacity-50 whitespace-nowrap shrink-0 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
        >
          <RefreshCw
            className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`}
            aria-hidden="true"
          />
          <span>Refresh</span>
        </button>
      </header>

      {/* Filters */}
      <div className="flex flex-col gap-3 md:flex-row md:items-center">
        <div className="relative flex-1">
          <Search
            className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-400"
            aria-hidden="true"
          />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search by admin UID, target ID, or reason..."
            aria-label="Search audit logs"
            className="h-10 w-full rounded-lg border border-zinc-200 bg-white pl-10 pr-3.5 text-sm text-zinc-950 placeholder:text-zinc-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-100 dark:placeholder:text-zinc-500"
          />
        </div>

        <select
          aria-label="Filter by action"
          value={actionFilter}
          onChange={(e) => {
            setActionFilter(e.target.value as 'all' | AuditAction);
            setPage(1);
          }}
          className="h-10 rounded-lg border border-zinc-200 bg-white px-3 text-sm text-zinc-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-100"
        >
          {ACTION_OPTIONS.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </select>

        <select
          aria-label="Filter by result"
          value={resultFilter}
          onChange={(e) => {
            setResultFilter(e.target.value as 'all' | 'success' | 'failure');
            setPage(1);
          }}
          className="h-10 rounded-lg border border-zinc-200 bg-white px-3 text-sm text-zinc-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-100"
        >
          <option value="all">All results</option>
          <option value="success">Success</option>
          <option value="failure">Failure</option>
        </select>
      </div>

      {error && (
        <div
          role="alert"
          className="flex items-start gap-2.5 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-300"
        >
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}

      {/* Logs Table */}
      <div className="overflow-hidden rounded-2xl border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900">
        {loading && !data ? (
          <div className="space-y-3 p-5">
            {Array.from({ length: 6 }).map((_, i) => (
              <div
                key={i}
                className="h-12 animate-pulse rounded-lg bg-zinc-100 dark:bg-zinc-800"
              />
            ))}
          </div>
        ) : !data || data.items.length === 0 ? (
          <div className="px-6 py-12 text-center text-sm text-zinc-500 dark:text-zinc-400">
            No administrative audit events recorded yet.
          </div>
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[780px] border-collapse text-left text-sm">
                <thead>
                  <tr className="border-b border-zinc-200 bg-zinc-50/80 text-xs font-medium text-zinc-500 dark:border-zinc-800 dark:bg-zinc-950/60 dark:text-zinc-400">
                    <th scope="col" className="px-4 py-3">
                      Timestamp
                    </th>
                    <th scope="col" className="px-4 py-3">
                      Action
                    </th>
                    <th scope="col" className="px-4 py-3">
                      Administrator
                    </th>
                    <th scope="col" className="px-4 py-3">
                      Target
                    </th>
                    <th scope="col" className="px-4 py-3">
                      Reason / Details
                    </th>
                    <th scope="col" className="px-4 py-3 text-right">
                      Result
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
                  {data.items.map((log) => (
                    <tr key={log.id}>
                      <td className="px-4 py-3.5 text-xs tabular-nums text-zinc-500 whitespace-nowrap dark:text-zinc-400">
                        {formatDateTime(log.timestamp)}
                      </td>
                      <td className="px-4 py-3.5 text-xs font-semibold text-zinc-950 whitespace-nowrap dark:text-zinc-100">
                        {ACTION_LABEL_MAP[log.action] ?? log.action}
                      </td>
                      <td className="px-4 py-3.5 text-xs">
                        <p className="text-zinc-900 dark:text-zinc-100">
                          {log.adminEmail}
                        </p>
                        <p className="font-mono text-[11px] text-zinc-400 dark:text-zinc-500">
                          {log.adminUid}
                        </p>
                      </td>
                      <td className="px-4 py-3.5 text-xs">
                        <p className="font-medium text-zinc-800 dark:text-zinc-200">
                          {log.targetLabel || log.targetId}
                        </p>
                        <p className="font-mono text-[11px] text-zinc-400 dark:text-zinc-500">
                          {log.targetType} · {log.targetId}
                        </p>
                      </td>
                      <td className="max-w-xs px-4 py-3.5 text-xs text-zinc-600 dark:text-zinc-400">
                        {log.reason && (
                          <p className="font-medium text-zinc-800 dark:text-zinc-200">
                            {log.reason}
                          </p>
                        )}
                        {log.details && <p className="mt-0.5">{log.details}</p>}
                        {!log.reason && !log.details && '—'}
                      </td>
                      <td className="px-4 py-3.5 text-right text-xs font-medium whitespace-nowrap">
                        <span
                          className={
                            log.result === 'success'
                              ? 'text-emerald-700 dark:text-emerald-400'
                              : 'text-red-600 dark:text-red-400'
                          }
                        >
                          {log.result === 'success' ? 'Success' : 'Failure'}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <PaginationControls
              page={data.page}
              totalPages={data.totalPages}
              total={data.total}
              pageSize={data.pageSize}
              onPageChange={setPage}
            />
          </>
        )}
      </div>
    </div>
  );
}
