import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Eye,
  RefreshCw,
  Search,
  ShieldBan,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import type {
  AdminUserDetailResponse,
  AdminUserRecord,
  PaginatedResponse,
} from '../../types/admin';
import { adminApi } from '../../utils/adminApi';
import { useAuth } from '../../context/AuthContext';
import { useLinks } from '../../context/LinksContext';
import { formatCreatedDate, formatDateTime } from '../../utils/urlUtils';
import { PaginationControls } from '../../components/admin/PaginationControls';

export function AdminUsersPage() {
  const { user: currentAdmin } = useAuth();
  const { showToast } = useLinks();

  const [query, setQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'disabled'>(
    'all',
  );
  const [page, setPage] = useState(1);
  const [data, setData] = useState<PaginatedResponse<AdminUserRecord> | null>(
    null,
  );
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // User detail modal
  const [detailUid, setDetailUid] = useState<string | null>(null);
  const [detail, setDetail] = useState<AdminUserDetailResponse | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);

  // Disable/enable confirmation modal
  const [statusTarget, setStatusTarget] = useState<AdminUserRecord | null>(null);
  const [statusReason, setStatusReason] = useState('');
  const [statusBusy, setStatusBusy] = useState(false);

  // Remove account confirmation modal
  const [removeTarget, setRemoveTarget] = useState<AdminUserRecord | null>(null);
  const [confirmUidInput, setConfirmUidInput] = useState('');
  const [removeReason, setRemoveReason] = useState('');
  const [removeBusy, setRemoveBusy] = useState(false);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedQuery(query.trim());
      setPage(1);
    }, 220);
    return () => window.clearTimeout(timer);
  }, [query]);

  const loadRequestIdRef = useRef(0);

  const loadUsers = useCallback(async () => {
    const reqId = ++loadRequestIdRef.current;
    setLoading(true);
    setError(null);
    try {
      const res = await adminApi.listUsers({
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
        err instanceof Error ? err.message : 'Unable to load users.',
      );
    } finally {
      if (reqId === loadRequestIdRef.current) {
        setLoading(false);
      }
    }
  }, [debouncedQuery, statusFilter, page]);

  useEffect(() => {
    void loadUsers();
  }, [loadUsers]);

  const openDetail = async (uid: string) => {
    setDetailUid(uid);
    setDetail(null);
    setDetailLoading(true);
    try {
      const res = await adminApi.getUserDetail(uid);
      setDetail(res);
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : 'Could not load user details.',
        'error',
      );
      setDetailUid(null);
    } finally {
      setDetailLoading(false);
    }
  };

  const handleConfirmStatus = async () => {
    if (!statusTarget) return;
    const nextStatus = statusTarget.status === 'disabled' ? 'active' : 'disabled';
    setStatusBusy(true);
    try {
      await adminApi.updateUserStatus(statusTarget.uid, {
        status: nextStatus,
        reason: statusReason.trim() || undefined,
      });
      showToast(
        nextStatus === 'disabled'
          ? `Disabled account ${statusTarget.email}`
          : `Re-enabled account ${statusTarget.email}`,
        'success',
      );
      setStatusTarget(null);
      setStatusReason('');
      await loadUsers();
      if (detailUid === statusTarget.uid) {
        await openDetail(statusTarget.uid);
      }
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : 'Account update failed.',
        'error',
      );
    } finally {
      setStatusBusy(false);
    }
  };

  const handleConfirmRemove = async () => {
    if (!removeTarget) return;
    setRemoveBusy(true);
    try {
      const res = await adminApi.removeUser(removeTarget.uid, {
        confirmUid: confirmUidInput.trim(),
        reason: removeReason.trim() || undefined,
      });
      showToast(
        res.authAccountDeleted
          ? `Removed ${removeTarget.email} (Auth account & ${res.deletedLinks} links deleted).`
          : `Removed ${removeTarget.email} (${res.deletedLinks} links removed). ${res.authNote}`,
        'info',
      );
      setRemoveTarget(null);
      setConfirmUidInput('');
      setRemoveReason('');
      if (detailUid === removeTarget.uid) {
        setDetailUid(null);
        setDetail(null);
      }
      await loadUsers();
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : 'Unable to remove account.',
        'error',
      );
    } finally {
      setRemoveBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <header className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-zinc-950 sm:text-3xl dark:text-zinc-50">
            Users
          </h1>
          <p className="mt-1.5 text-sm text-zinc-600 dark:text-zinc-400">
            Search registered accounts, inspect link counts, and moderate account status.
          </p>
        </div>

        <button
          type="button"
          disabled={loading}
          onClick={() => void loadUsers()}
          className="inline-flex h-10 items-center justify-center gap-2 rounded-lg border border-zinc-200 bg-white px-3.5 text-sm font-medium text-zinc-700 transition-colors hover:bg-zinc-50 disabled:opacity-50 whitespace-nowrap shrink-0 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
        >
          <RefreshCw
            className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`}
            aria-hidden="true"
          />
          <span>Refresh</span>
        </button>
      </header>

      {/* Search & Status Filter */}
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
            placeholder="Search by email, display name, or UID..."
            aria-label="Search users"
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

      {/* Users Table */}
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
            No registered users match your current search or filter.
          </div>
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[740px] border-collapse text-left text-sm">
                <thead>
                  <tr className="border-b border-zinc-200 bg-zinc-50/80 text-xs font-medium text-zinc-500 dark:border-zinc-800 dark:bg-zinc-950/60 dark:text-zinc-400">
                    <th scope="col" className="px-4 py-3">
                      User
                    </th>
                    <th scope="col" className="px-4 py-3">
                      UID
                    </th>
                    <th scope="col" className="px-4 py-3">
                      Status
                    </th>
                    <th scope="col" className="px-4 py-3 text-right">
                      Links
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
                  {data.items.map((u) => {
                    const isSelf = u.uid === currentAdmin?.uid;
                    return (
                      <tr key={u.uid}>
                        <td className="px-4 py-3.5">
                          <p className="font-medium text-zinc-950 dark:text-zinc-100">
                            {u.displayName}
                            {isSelf && (
                              <span className="ml-2 text-xs font-normal text-blue-600 dark:text-blue-400">
                                (You)
                              </span>
                            )}
                          </p>
                          <p className="text-xs text-zinc-500 dark:text-zinc-400">
                            {u.email}
                          </p>
                        </td>
                        <td className="px-4 py-3.5 font-mono text-xs text-zinc-500 whitespace-nowrap dark:text-zinc-400">
                          {u.uid}
                        </td>
                        <td className="px-4 py-3.5 text-xs font-medium whitespace-nowrap">
                          <span
                            className={
                              u.status === 'disabled'
                                ? 'text-red-600 dark:text-red-400'
                                : 'text-emerald-700 dark:text-emerald-400'
                            }
                          >
                            {u.status === 'disabled' ? 'Disabled' : 'Active'}
                          </span>
                        </td>
                        <td className="px-4 py-3.5 text-right font-mono text-xs tabular-nums text-zinc-900 dark:text-zinc-100">
                          {u.linkCount}
                        </td>
                        <td className="px-4 py-3.5 text-right font-mono text-xs tabular-nums text-zinc-600 dark:text-zinc-300">
                          {u.totalClicks}
                        </td>
                        <td className="px-4 py-3.5 text-xs tabular-nums text-zinc-500 whitespace-nowrap dark:text-zinc-400">
                          {formatCreatedDate(u.createdAt)}
                        </td>
                        <td className="px-4 py-3.5 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => void openDetail(u.uid)}
                              aria-label={`View details for ${u.email}`}
                              title="View details"
                              className="inline-flex h-9 w-9 items-center justify-center rounded-lg text-zinc-500 transition-colors hover:bg-zinc-100 hover:text-zinc-950 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
                            >
                              <Eye className="h-4 w-4" aria-hidden="true" />
                            </button>

                            {!isSelf && (
                              <>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setStatusTarget(u);
                                    setStatusReason('');
                                  }}
                                  aria-label={
                                    u.status === 'disabled'
                                      ? `Enable ${u.email}`
                                      : `Disable ${u.email}`
                                  }
                                  title={
                                    u.status === 'disabled'
                                      ? 'Enable account'
                                      : 'Disable account'
                                  }
                                  className="inline-flex h-9 w-9 items-center justify-center rounded-lg text-zinc-500 transition-colors hover:bg-zinc-100 hover:text-zinc-950 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
                                >
                                  {u.status === 'disabled' ? (
                                    <ShieldCheck
                                      className="h-4 w-4 text-emerald-600 dark:text-emerald-400"
                                      aria-hidden="true"
                                    />
                                  ) : (
                                    <ShieldBan
                                      className="h-4 w-4 text-amber-600 dark:text-amber-400"
                                      aria-hidden="true"
                                    />
                                  )}
                                </button>

                                <button
                                  type="button"
                                  onClick={() => {
                                    setRemoveTarget(u);
                                    setConfirmUidInput('');
                                    setRemoveReason('');
                                  }}
                                  aria-label={`Remove account ${u.email}`}
                                  title="Remove account data"
                                  className="inline-flex h-9 w-9 items-center justify-center rounded-lg text-zinc-500 transition-colors hover:bg-red-50 hover:text-red-600 dark:text-zinc-400 dark:hover:bg-red-950/50 dark:hover:text-red-400"
                                >
                                  <Trash2 className="h-4 w-4" aria-hidden="true" />
                                </button>
                              </>
                            )}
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

      {/* User Detail Modal */}
      {detailUid && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-zinc-950/50 p-4 backdrop-blur-[2px]"
          role="dialog"
          aria-modal="true"
          aria-label="User details"
        >
          <div className="max-h-[85vh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-zinc-200 bg-white p-6 shadow-2xl dark:border-zinc-800 dark:bg-zinc-900">
            <div className="flex items-start justify-between gap-4">
              <div>
                <h2 className="text-lg font-semibold text-zinc-950 dark:text-zinc-50">
                  {detail?.user.displayName ?? 'User details'}
                </h2>
                <p className="mt-0.5 text-sm text-zinc-500 dark:text-zinc-400">
                  {detail?.user.email ?? detailUid}
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setDetailUid(null);
                  setDetail(null);
                }}
                aria-label="Close user details"
                className="inline-flex h-9 w-9 items-center justify-center rounded-lg text-zinc-500 hover:bg-zinc-100 hover:text-zinc-950 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            {detailLoading || !detail ? (
              <div className="mt-6 space-y-3">
                <div className="h-20 animate-pulse rounded-xl bg-zinc-100 dark:bg-zinc-800" />
                <div className="h-32 animate-pulse rounded-xl bg-zinc-100 dark:bg-zinc-800" />
              </div>
            ) : (
              <div className="mt-5 space-y-5">
                <dl className="grid grid-cols-1 gap-3 rounded-xl border border-zinc-200 bg-zinc-50/70 p-4 text-xs sm:grid-cols-2 dark:border-zinc-800 dark:bg-zinc-950/60">
                  <div>
                    <dt className="text-zinc-500 dark:text-zinc-400">Firebase UID</dt>
                    <dd className="mt-1 break-all font-mono text-zinc-900 dark:text-zinc-100">
                      {detail.user.uid}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-zinc-500 dark:text-zinc-400">Account status</dt>
                    <dd className="mt-1 font-medium">
                      <span
                        className={
                          detail.user.status === 'disabled'
                            ? 'text-red-600 dark:text-red-400'
                            : 'text-emerald-700 dark:text-emerald-400'
                        }
                      >
                        {detail.user.status === 'disabled' ? 'Disabled' : 'Active'}
                      </span>
                    </dd>
                  </div>
                  <div>
                    <dt className="text-zinc-500 dark:text-zinc-400">Registered</dt>
                    <dd className="mt-1 tabular-nums text-zinc-900 dark:text-zinc-100">
                      {formatDateTime(detail.user.createdAt)}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-zinc-500 dark:text-zinc-400">
                      Links / Total clicks
                    </dt>
                    <dd className="mt-1 font-mono tabular-nums text-zinc-900 dark:text-zinc-100">
                      {detail.user.linkCount} links · {detail.user.totalClicks} clicks
                    </dd>
                  </div>
                  {detail.user.disabledReason && (
                    <div className="sm:col-span-2">
                      <dt className="text-zinc-500 dark:text-zinc-400">
                        Moderation reason
                      </dt>
                      <dd className="mt-1 text-zinc-800 dark:text-zinc-200">
                        {detail.user.disabledReason}
                      </dd>
                    </div>
                  )}
                </dl>

                <div>
                  <h3 className="text-sm font-semibold text-zinc-950 dark:text-zinc-50">
                    Shortened links ({detail.links.length})
                  </h3>
                  {detail.links.length === 0 ? (
                    <p className="mt-2 text-xs text-zinc-500 dark:text-zinc-400">
                      This user has not created any short links yet.
                    </p>
                  ) : (
                    <div className="mt-2 divide-y divide-zinc-200 rounded-xl border border-zinc-200 dark:divide-zinc-800 dark:border-zinc-800">
                      {detail.links.slice(0, 20).map((link) => (
                        <div
                          key={link.linkId}
                          className="flex items-center justify-between gap-3 px-3.5 py-2.5 text-xs"
                        >
                          <div className="min-w-0">
                            <p className="font-mono font-medium text-blue-600 dark:text-blue-400">
                              /r/{link.shortCode}
                            </p>
                            <p className="truncate text-zinc-500 dark:text-zinc-400">
                              {link.originalUrl}
                            </p>
                          </div>
                          <div className="text-right shrink-0">
                            <p className="font-mono tabular-nums text-zinc-900 dark:text-zinc-100">
                              {link.totalClicks} clicks
                            </p>
                            <p
                              className={
                                link.isActive
                                  ? 'text-emerald-700 dark:text-emerald-400'
                                  : 'text-amber-700 dark:text-amber-400'
                              }
                            >
                              {link.isActive ? 'Active' : 'Disabled'}
                            </p>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Enable / Disable User Modal */}
      {statusTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-zinc-950/50 p-4 backdrop-blur-[2px]"
          role="dialog"
          aria-modal="true"
          aria-label="Update account status"
        >
          <div className="w-full max-w-md rounded-2xl border border-zinc-200 bg-white p-6 shadow-2xl dark:border-zinc-800 dark:bg-zinc-900">
            <h2 className="text-lg font-semibold text-zinc-950 dark:text-zinc-50">
              {statusTarget.status === 'disabled'
                ? 'Re-enable user account?'
                : 'Disable user account?'}
            </h2>
            <p className="mt-2 text-sm text-zinc-600 dark:text-zinc-400">
              {statusTarget.status === 'disabled'
                ? `Re-enabling ${statusTarget.email} will restore their access to TinyRoute and link management.`
                : `Disabling ${statusTarget.email} immediately blocks workspace access and prevents creating or editing links in Firestore.`}
            </p>

            <div className="mt-4">
              <label
                htmlFor="user-status-reason"
                className="block text-xs font-medium text-zinc-700 dark:text-zinc-300"
              >
                Audit reason (optional)
              </label>
              <input
                id="user-status-reason"
                type="text"
                maxLength={300}
                value={statusReason}
                onChange={(e) => setStatusReason(e.target.value)}
                placeholder="e.g., Policy violation or abuse review"
                className="mt-1.5 h-10 w-full rounded-lg border border-zinc-200 bg-white px-3 text-sm text-zinc-950 placeholder:text-zinc-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-100"
              />
            </div>

            <div className="mt-6 flex justify-end gap-2">
              <button
                type="button"
                disabled={statusBusy}
                onClick={() => setStatusTarget(null)}
                className="inline-flex h-10 items-center justify-center rounded-lg border border-zinc-200 bg-white px-4 text-sm font-medium text-zinc-700 hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={statusBusy}
                onClick={() => void handleConfirmStatus()}
                className={`inline-flex h-10 items-center justify-center rounded-lg px-4 text-sm font-medium text-white disabled:opacity-50 ${
                  statusTarget.status === 'disabled'
                    ? 'bg-blue-600 hover:bg-blue-700'
                    : 'bg-red-600 hover:bg-red-700'
                }`}
              >
                {statusBusy
                  ? 'Saving...'
                  : statusTarget.status === 'disabled'
                    ? 'Enable account'
                    : 'Disable account'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Remove Account Explicit Confirmation Modal */}
      {removeTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-zinc-950/50 p-4 backdrop-blur-[2px]"
          role="dialog"
          aria-modal="true"
          aria-label="Remove account confirmation"
        >
          <div className="w-full max-w-md rounded-2xl border border-zinc-200 bg-white p-6 shadow-2xl dark:border-zinc-800 dark:bg-zinc-900">
            <h2 className="text-lg font-semibold text-zinc-950 dark:text-zinc-50">
              Permanently remove user data?
            </h2>
            <p className="mt-2 text-sm text-zinc-600 dark:text-zinc-400">
              This removes <strong className="text-zinc-950 dark:text-zinc-100">{removeTarget.email}</strong>&apos;s Firestore profile, all{' '}
              {removeTarget.linkCount} shortened links, public redirect routes, and click history. To also remove the Firebase Auth login record, delete the user in Firebase Console.
            </p>

            <div className="mt-4 space-y-3">
              <div>
                <label
                  htmlFor="confirm-remove-uid"
                  className="block text-xs font-medium text-zinc-700 dark:text-zinc-300"
                >
                  Type UID <span className="font-mono text-zinc-950 dark:text-zinc-100">{removeTarget.uid}</span> to confirm
                </label>
                <input
                  id="confirm-remove-uid"
                  type="text"
                  value={confirmUidInput}
                  onChange={(e) => setConfirmUidInput(e.target.value)}
                  placeholder={removeTarget.uid}
                  className="mt-1.5 h-10 w-full rounded-lg border border-zinc-200 bg-white px-3 font-mono text-xs text-zinc-950 placeholder:text-zinc-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-100"
                />
              </div>

              <div>
                <label
                  htmlFor="remove-user-reason"
                  className="block text-xs font-medium text-zinc-700 dark:text-zinc-300"
                >
                  Audit reason (optional)
                </label>
                <input
                  id="remove-user-reason"
                  type="text"
                  maxLength={300}
                  value={removeReason}
                  onChange={(e) => setRemoveReason(e.target.value)}
                  placeholder="e.g., User deletion request or abuse enforcement"
                  className="mt-1.5 h-10 w-full rounded-lg border border-zinc-200 bg-white px-3 text-sm text-zinc-950 placeholder:text-zinc-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-100"
                />
              </div>
            </div>

            <div className="mt-6 flex justify-end gap-2">
              <button
                type="button"
                disabled={removeBusy}
                onClick={() => setRemoveTarget(null)}
                className="inline-flex h-10 items-center justify-center rounded-lg border border-zinc-200 bg-white px-4 text-sm font-medium text-zinc-700 hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={removeBusy || confirmUidInput.trim() !== removeTarget.uid}
                onClick={() => void handleConfirmRemove()}
                className="inline-flex h-10 items-center justify-center rounded-lg bg-red-600 px-4 text-sm font-medium text-white hover:bg-red-700 disabled:cursor-not-allowed disabled:opacity-40"
              >
                {removeBusy ? 'Removing...' : 'Remove user data'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
