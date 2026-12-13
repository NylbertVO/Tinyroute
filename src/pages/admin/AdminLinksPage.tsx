import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  ExternalLink,
  Pause,
  Play,
  RefreshCw,
  Search,
  ShieldAlert,
  Trash2,
  X,
} from 'lucide-react';
import type {
  AdminLinkRecord,
  AdminVisitorRecordsResponse,
  PaginatedResponse,
} from '../../types/admin';
import { adminApi } from '../../utils/adminApi';
import { useLinks } from '../../context/LinksContext';
import {
  formatCreatedDate,
  formatDateTime,
  getFullShortUrl,
  isSafeHttpUrl,
} from '../../utils/urlUtils';
import { ConfirmDialog } from '../../components/ConfirmDialog';
import { PaginationControls } from '../../components/admin/PaginationControls';

export function AdminLinksPage() {
  const { showToast } = useLinks();

  const [query, setQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'disabled'>(
    'all',
  );
  const [page, setPage] = useState(1);
  const [data, setData] = useState<PaginatedResponse<AdminLinkRecord> | null>(
    null,
  );
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);

  // Delete confirmation dialog
  const [deleteTarget, setDeleteTarget] = useState<AdminLinkRecord | null>(null);

  // Audited visitor records inspection modal
  const [inspectTarget, setInspectTarget] = useState<AdminLinkRecord | null>(
    null,
  );
  const [inspectReason, setInspectReason] = useState('');
  const [inspectLoading, setInspectLoading] = useState(false);
  const [inspectError, setInspectError] = useState<string | null>(null);
  const [visitorData, setVisitorData] =
    useState<AdminVisitorRecordsResponse | null>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedQuery(query.trim());
      setPage(1);
    }, 220);
    return () => window.clearTimeout(timer);
  }, [query]);

  const loadRequestIdRef = useRef(0);

  const loadLinks = useCallback(async () => {
    const reqId = ++loadRequestIdRef.current;
    setLoading(true);
    setError(null);
    try {
      const res = await adminApi.listLinks({
        q: debouncedQuery,
        status: statusFilter,
        page,
        pageSize: 15,
      });
      if (reqId !== loadRequestIdRef.current) return;
      setData(res);
    } catch (err) {
      if (reqId !== loadRequestIdRef.current) return;
      setError(
        err instanceof Error ? err.message : 'Unable to load platform links.',
      );
    } finally {
      if (reqId === loadRequestIdRef.current) {
        setLoading(false);
      }
    }
  }, [debouncedQuery, statusFilter, page]);

  useEffect(() => {
    void loadLinks();
  }, [loadLinks]);

  const handleToggleLink = async (link: AdminLinkRecord) => {
    const key = `${link.ownerId}_${link.linkId}`;
    setBusyKey(key);
    try {
      await adminApi.updateLinkStatus(link.ownerId, link.linkId, {
        shortCodeLower: link.shortCodeLower,
        isActive: !link.isActive,
      });
      showToast(
        link.isActive
          ? `Disabled /r/${link.shortCode}`
          : `Re-enabled /r/${link.shortCode}`,
        'success',
      );
      await loadLinks();
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : 'Unable to update link.',
        'error',
      );
    } finally {
      setBusyKey(null);
    }
  };

  const handleDeleteLink = async () => {
    if (!deleteTarget) return;
    const target = deleteTarget;
    setDeleteTarget(null);
    const key = `${target.ownerId}_${target.linkId}`;
    setBusyKey(key);
    try {
      await adminApi.deleteLink(target.ownerId, target.linkId, {
        shortCodeLower: target.shortCodeLower,
      });
      showToast(`Deleted /r/${target.shortCode}`, 'info');
      await loadLinks();
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : 'Unable to delete link.',
        'error',
      );
    } finally {
      setBusyKey(null);
    }
  };

  const handleAuthorizedInspect = async () => {
    if (!inspectTarget) return;
    if (inspectReason.trim().length < 5) {
      setInspectError(
        'Enter an investigation reason (at least 5 characters) before viewing visitor IP records.',
      );
      return;
    }

    setInspectLoading(true);
    setInspectError(null);
    try {
      const res = await adminApi.inspectVisitorRecords(
        inspectTarget.ownerId,
        inspectTarget.linkId,
        {
          shortCode: inspectTarget.shortCode,
          reason: inspectReason.trim(),
        },
      );
      setVisitorData(res);
      showToast('Access logged in Security Audit Logs.', 'info');
    } catch (err) {
      setInspectError(
        err instanceof Error ? err.message : 'Unable to load visitor records.',
      );
    } finally {
      setInspectLoading(false);
    }
  };

  return (
    <div className="space-y-6">
      <header className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-zinc-950 sm:text-3xl dark:text-zinc-50">
            Platform links
          </h1>
          <p className="mt-1.5 text-sm text-zinc-600 dark:text-zinc-400">
            Search all shortened URLs, disable abusive destinations, and perform audited visitor reviews.
          </p>
        </div>

        <button
          type="button"
          disabled={loading}
          onClick={() => void loadLinks()}
          className="inline-flex h-10 items-center justify-center gap-2 rounded-lg border border-zinc-200 bg-white px-3.5 text-sm font-medium text-zinc-700 transition-colors hover:bg-zinc-50 disabled:opacity-50 whitespace-nowrap shrink-0 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
        >
          <RefreshCw
            className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`}
            aria-hidden="true"
          />
          <span>Refresh</span>
        </button>
      </header>

      {/* Search & Filter */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="relative flex-1 sm:max-w-md">
          <Search
            className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-400"
            aria-hidden="true"
          />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search by short code, destination URL, or owner..."
            aria-label="Search platform links"
            className="h-10 w-full rounded-lg border border-zinc-200 bg-white pl-10 pr-3.5 text-sm text-zinc-950 placeholder:text-zinc-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-100 dark:placeholder:text-zinc-500"
          />
        </div>

        <div className="inline-flex items-center gap-1 rounded-lg bg-zinc-100 p-1 self-start dark:bg-zinc-900">
          {(['all', 'active', 'disabled'] as const).map((st) => (
            <button
              key={st}
              type="button"
              onClick={() => {
                setStatusFilter(st);
                setPage(1);
              }}
              className={`h-8 rounded-md px-3 text-xs font-medium capitalize transition-colors ${
                statusFilter === st
                  ? 'bg-white text-zinc-950 shadow-xs dark:bg-zinc-800 dark:text-zinc-50'
                  : 'text-zinc-600 hover:text-zinc-950 dark:text-zinc-400 dark:hover:text-zinc-100'
              }`}
            >
              {st}
            </button>
          ))}
        </div>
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

      {/* Links Table */}
      <div className="overflow-hidden rounded-2xl border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900">
        {loading && !data ? (
          <div className="space-y-3 p-5">
            {Array.from({ length: 5 }).map((_, i) => (
              <div
                key={i}
                className="h-12 animate-pulse rounded-lg bg-zinc-100 dark:bg-zinc-800"
              />
            ))}
          </div>
        ) : !data || data.items.length === 0 ? (
          <div className="px-6 py-12 text-center text-sm text-zinc-500 dark:text-zinc-400">
            No shortened links match your current search or filter.
          </div>
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[820px] border-collapse text-left text-sm">
                <thead>
                  <tr className="border-b border-zinc-200 bg-zinc-50/80 text-xs font-medium text-zinc-500 dark:border-zinc-800 dark:bg-zinc-950/60 dark:text-zinc-400">
                    <th scope="col" className="px-4 py-3">
                      Short code
                    </th>
                    <th scope="col" className="px-4 py-3">
                      Original URL
                    </th>
                    <th scope="col" className="px-4 py-3">
                      Owner
                    </th>
                    <th scope="col" className="px-4 py-3">
                      Status
                    </th>
                    <th scope="col" className="px-4 py-3 text-right">
                      Clicks
                    </th>
                    <th scope="col" className="px-4 py-3">
                      Created
                    </th>
                    <th scope="col" className="px-4 py-3 text-right">
                      Actions
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
                  {data.items.map((link) => {
                    const rowKey = `${link.ownerId}_${link.linkId}`;
                    const isBusy = busyKey === rowKey;
                    return (
                      <tr key={rowKey}>
                        <td className="px-4 py-3.5 font-mono text-xs font-semibold text-blue-600 whitespace-nowrap dark:text-blue-400">
                          /r/{link.shortCode}
                        </td>
                        <td className="max-w-xs truncate px-4 py-3.5 text-xs text-zinc-700 dark:text-zinc-300">
                          {isSafeHttpUrl(link.originalUrl) ? (
                            <a
                              href={link.originalUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex max-w-full items-center gap-1 hover:underline"
                            >
                              <span className="truncate">{link.originalUrl}</span>
                              <ExternalLink
                                className="h-3 w-3 shrink-0 text-zinc-400"
                                aria-hidden="true"
                              />
                            </a>
                          ) : (
                            <span className="truncate">{link.originalUrl}</span>
                          )}
                        </td>
                        <td className="px-4 py-3.5 text-xs text-zinc-600 whitespace-nowrap dark:text-zinc-400">
                          <p className="font-medium text-zinc-900 dark:text-zinc-100">
                            {link.ownerEmail}
                          </p>
                          <p className="font-mono text-[11px] text-zinc-400 dark:text-zinc-500">
                            {link.ownerId.slice(0, 14)}…
                          </p>
                        </td>
                        <td className="px-4 py-3.5 text-xs font-medium whitespace-nowrap">
                          <span
                            className={
                              link.isActive
                                ? 'text-emerald-700 dark:text-emerald-400'
                                : link.disabledByAdmin
                                  ? 'text-red-600 dark:text-red-400'
                                  : 'text-amber-700 dark:text-amber-400'
                            }
                          >
                            {link.isActive
                              ? 'Active'
                              : link.disabledByAdmin
                                ? 'Admin disabled'
                                : 'Paused'}
                          </span>
                        </td>
                        <td className="px-4 py-3.5 text-right font-mono text-xs tabular-nums text-zinc-900 dark:text-zinc-100">
                          {link.totalClicks}
                        </td>
                        <td className="px-4 py-3.5 text-xs tabular-nums text-zinc-500 whitespace-nowrap dark:text-zinc-400">
                          {formatCreatedDate(link.createdAt)}
                        </td>
                        <td className="px-4 py-3.5 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => {
                                setInspectTarget(link);
                                setInspectReason('');
                                setInspectError(null);
                                setVisitorData(null);
                              }}
                              aria-label={`Inspect visitor records for /r/${link.shortCode}`}
                              title="Inspect visitor records (audited)"
                              className="inline-flex h-9 w-9 items-center justify-center rounded-lg text-zinc-500 transition-colors hover:bg-zinc-100 hover:text-zinc-950 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
                            >
                              <ShieldAlert
                                className="h-4 w-4"
                                aria-hidden="true"
                              />
                            </button>

                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleToggleLink(link)}
                              aria-label={
                                link.isActive
                                  ? `Disable /r/${link.shortCode}`
                                  : `Re-enable /r/${link.shortCode}`
                              }
                              title={
                                link.isActive
                                  ? 'Disable link'
                                  : 'Re-enable link'
                              }
                              className="inline-flex h-9 w-9 items-center justify-center rounded-lg text-zinc-500 transition-colors hover:bg-zinc-100 hover:text-zinc-950 disabled:opacity-40 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
                            >
                              {link.isActive ? (
                                <Pause
                                  className="h-4 w-4 text-amber-600 dark:text-amber-400"
                                  aria-hidden="true"
                                />
                              ) : (
                                <Play
                                  className="h-4 w-4 text-emerald-600 dark:text-emerald-400"
                                  aria-hidden="true"
                                />
                              )}
                            </button>

                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => setDeleteTarget(link)}
                              aria-label={`Delete /r/${link.shortCode}`}
                              title="Delete link"
                              className="inline-flex h-9 w-9 items-center justify-center rounded-lg text-zinc-500 transition-colors hover:bg-red-50 hover:text-red-600 disabled:opacity-40 dark:text-zinc-400 dark:hover:bg-red-950/50 dark:hover:text-red-400"
                            >
                              <Trash2 className="h-4 w-4" aria-hidden="true" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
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

      {/* Audited Visitor Records Inspection Modal */}
      {inspectTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-zinc-950/50 p-4 backdrop-blur-[2px]"
          role="dialog"
          aria-modal="true"
          aria-label="Inspect visitor records"
        >
          <div className="max-h-[85vh] w-full max-w-3xl overflow-y-auto rounded-2xl border border-zinc-200 bg-white p-6 shadow-2xl dark:border-zinc-800 dark:bg-zinc-900">
            <div className="flex items-start justify-between gap-4">
              <div>
                <h2 className="text-lg font-semibold text-zinc-950 dark:text-zinc-50">
                  Abuse investigation — /r/{inspectTarget.shortCode}
                </h2>
                <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
                  Owner: {inspectTarget.ownerEmail} · {getFullShortUrl(inspectTarget.shortCode)}
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setInspectTarget(null);
                  setVisitorData(null);
                  setInspectError(null);
                }}
                aria-label="Close visitor inspection"
                className="inline-flex h-9 w-9 items-center justify-center rounded-lg text-zinc-500 hover:bg-zinc-100 hover:text-zinc-950 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            {!visitorData ? (
              <div className="mt-5 space-y-4">
                <div className="rounded-xl border border-amber-200 bg-amber-50/70 p-4 text-xs leading-relaxed text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-200">
                  Visitor IP records are sensitive privacy data restricted to abuse investigation and platform security. Proceeding will write a permanent entry to the immutable Security Audit Log recording your UID, target link, timestamp, and reason.
                </div>

                {inspectError && (
                  <p
                    role="alert"
                    className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-300"
                  >
                    {inspectError}
                  </p>
                )}

                <div>
                  <label
                    htmlFor="inspect-reason"
                    className="block text-xs font-medium text-zinc-700 dark:text-zinc-300"
                  >
                    Investigation reason (required)
                  </label>
                  <input
                    id="inspect-reason"
                    type="text"
                    maxLength={300}
                    value={inspectReason}
                    onChange={(e) => setInspectReason(e.target.value)}
                    placeholder="e.g., Phishing report #481 or suspicious bot spike review"
                    className="mt-1.5 h-10 w-full rounded-lg border border-zinc-200 bg-white px-3 text-sm text-zinc-950 placeholder:text-zinc-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-100"
                  />
                </div>

                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setInspectTarget(null)}
                    className="inline-flex h-10 items-center justify-center rounded-lg border border-zinc-200 bg-white px-4 text-sm font-medium text-zinc-700 hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={inspectLoading}
                    onClick={() => void handleAuthorizedInspect()}
                    className="inline-flex h-10 items-center justify-center rounded-lg bg-blue-600 px-4 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
                  >
                    {inspectLoading
                      ? 'Logging & loading...'
                      : 'Log access & view records'}
                  </button>
                </div>
              </div>
            ) : (
              <div className="mt-5 space-y-4">
                <p className="text-xs text-zinc-500 dark:text-zinc-400">
                  Audit log ID:{' '}
                  <span className="font-mono text-zinc-900 dark:text-zinc-100">
                    {visitorData.auditLogId}
                  </span>{' '}
                  · {visitorData.records.length}{' '}
                  {visitorData.records.length === 1 ? 'record' : 'records'} found
                </p>

                {visitorData.records.length === 0 ? (
                  <p className="rounded-xl border border-zinc-200 p-6 text-center text-sm text-zinc-500 dark:border-zinc-800 dark:text-zinc-400">
                    No click events recorded for this link yet.
                  </p>
                ) : (
                  <div className="overflow-x-auto rounded-xl border border-zinc-200 dark:border-zinc-800">
                    <table className="w-full min-w-[600px] border-collapse text-left text-xs">
                      <thead>
                        <tr className="border-b border-zinc-200 bg-zinc-50 text-zinc-500 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-400">
                          <th scope="col" className="px-3.5 py-2.5">
                            Timestamp
                          </th>
                          <th scope="col" className="px-3.5 py-2.5">
                            Visitor IP
                          </th>
                          <th scope="col" className="px-3.5 py-2.5">
                            Referrer
                          </th>
                          <th scope="col" className="px-3.5 py-2.5">
                            Client
                          </th>
                          <th scope="col" className="px-3.5 py-2.5">
                            Region
                          </th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
                        {visitorData.records.slice(0, 50).map((r) => (
                          <tr key={r.id}>
                            <td className="px-3.5 py-2.5 tabular-nums text-zinc-500 whitespace-nowrap dark:text-zinc-400">
                              {formatDateTime(r.clickedAt)}
                            </td>
                            <td className="px-3.5 py-2.5 font-mono text-zinc-900 whitespace-nowrap dark:text-zinc-100">
                              {r.visitorIp || 'Not recorded'}
                            </td>
                            <td className="px-3.5 py-2.5 text-zinc-700 dark:text-zinc-300">
                              {r.referrer}
                            </td>
                            <td className="px-3.5 py-2.5 text-zinc-600 dark:text-zinc-400">
                              {r.device} · {r.browser} · {r.os}
                            </td>
                            <td className="px-3.5 py-2.5 text-zinc-500 dark:text-zinc-400">
                              {r.country}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title="Delete platform link?"
        description={
          deleteTarget
            ? `Permanently delete /r/${deleteTarget.shortCode} (owned by ${deleteTarget.ownerEmail}) and remove its redirect route and click history. This action is recorded in the audit log.`
            : ''
        }
        confirmLabel="Delete link"
        onCancel={() => setDeleteTarget(null)}
        onConfirm={() => void handleDeleteLink()}
      />
    </div>
  );
}
