import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ChevronLeft, ChevronRight, Plus, Search, Tag, X } from 'lucide-react';
import type {
  LinkFilterType,
  LinkSortOrder,
  LinkStatusFilter,
  ShortLink,
} from '../types/link';
import { useLinks } from '../context/LinksContext';
import { LinkActionButtons } from '../components/LinkActionButtons';
import { EditLinkModal } from '../components/EditLinkModal';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { QrCodeModal } from '../components/QrCodeModal';
import { EmptyState } from '../components/EmptyState';
import {
  collectAllTags,
  filterAndSortLinks,
  formatCreatedDate,
  getDisplayShortUrl,
} from '../utils/urlUtils';

const FILTER_OPTIONS: { value: LinkFilterType; label: string }[] = [
  { value: 'all', label: 'All types' },
  { value: 'custom', label: 'Custom alias' },
  { value: 'auto', label: 'Auto-generated' },
];

const STATUS_OPTIONS: { value: LinkStatusFilter; label: string }[] = [
  { value: 'all', label: 'All statuses' },
  { value: 'active', label: 'Active' },
  { value: 'inactive', label: 'Paused' },
];

export function MyLinksPage() {
  const { links, loadingLinks, deleteLink } = useLinks();
  const navigate = useNavigate();

  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<LinkFilterType>('all');
  const [status, setStatus] = useState<LinkStatusFilter>('all');
  const [selectedTag, setSelectedTag] = useState('');
  const [sort, setSort] = useState<LinkSortOrder>('newest');
  const [editingLink, setEditingLink] = useState<ShortLink | null>(null);
  const [deletingLink, setDeletingLink] = useState<ShortLink | null>(null);
  const [qrLink, setQrLink] = useState<ShortLink | null>(null);
  const [page, setPage] = useState(1);

  const PAGE_SIZE = 20;

  const allTags = useMemo(() => collectAllTags(links), [links]);

  const visibleLinks = useMemo(
    () =>
      filterAndSortLinks(links, {
        query,
        filter,
        status,
        tag: selectedTag,
        sort,
      }),
    [links, query, filter, status, selectedTag, sort],
  );

  const totalPages = Math.max(1, Math.ceil(visibleLinks.length / PAGE_SIZE));
  const currentPage = Math.min(page, totalPages);
  const pagedLinks = useMemo(() => {
    const start = (currentPage - 1) * PAGE_SIZE;
    return visibleLinks.slice(start, start + PAGE_SIZE);
  }, [visibleLinks, currentPage]);

  useEffect(() => {
    setPage(1);
  }, [query, filter, status, selectedTag, sort]);

  const hasActiveFilters =
    query.trim().length > 0 ||
    filter !== 'all' ||
    status !== 'all' ||
    selectedTag.length > 0;

  const resetFilters = () => {
    setQuery('');
    setFilter('all');
    setStatus('all');
    setSelectedTag('');
  };

  return (
    <div className="space-y-6">
      {/* Page Header */}
      <header className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-zinc-950 sm:text-3xl dark:text-zinc-50">
            My Links
          </h1>
          <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
            <span className="font-mono tabular-nums font-medium text-zinc-900 dark:text-zinc-200">
              {links.length}
            </span>{' '}
            {links.length === 1 ? 'saved link' : 'saved links'} synced to your account.
          </p>
        </div>

        <Link
          to="/"
          state={{ focusInput: true }}
          className="inline-flex h-10 items-center justify-center gap-1.5 rounded-lg bg-blue-600 px-4 text-sm font-medium text-white transition-colors hover:bg-blue-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2 whitespace-nowrap shrink-0 dark:focus-visible:ring-offset-zinc-950"
        >
          <Plus className="h-4 w-4" aria-hidden="true" />
          <span>New short link</span>
        </Link>
      </header>

      {/* Search, Filter, Tag, and Sort Controls */}
      <section
        aria-label="Search and filter links"
        className="space-y-3 rounded-2xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900"
      >
        <div className="flex flex-col gap-3 md:flex-row md:items-center">
          <div className="relative min-w-0 flex-1">
            <label htmlFor="links-search-input" className="sr-only">
              Search by destination URL, short alias, or tag
            </label>
            <Search
              className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-zinc-400"
              aria-hidden="true"
            />
            <input
              id="links-search-input"
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search URLs, aliases, or tags..."
              className="block h-10 w-full rounded-lg border border-zinc-200 bg-zinc-50/70 pr-9 pl-10 text-sm text-zinc-950 placeholder:text-zinc-400 transition-colors focus:bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-100 dark:placeholder:text-zinc-500"
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery('')}
                aria-label="Clear search query"
                className="absolute top-1/2 right-2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-md text-zinc-400 hover:bg-zinc-200/70 hover:text-zinc-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            )}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <label
              htmlFor="links-sort-select"
              className="text-xs font-medium text-zinc-500 whitespace-nowrap dark:text-zinc-400"
            >
              Sort by
            </label>
            <select
              id="links-sort-select"
              value={sort}
              onChange={(e) => setSort(e.target.value as LinkSortOrder)}
              className="h-10 flex-1 rounded-lg border border-zinc-200 bg-white px-3 text-sm text-zinc-900 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 sm:flex-initial dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-100"
            >
              <option value="newest">Newest first</option>
              <option value="oldest">Oldest first</option>
              <option value="most-clicks">Most clicks</option>
              <option value="alias-asc">Alias (A–Z)</option>
              <option value="alias-desc">Alias (Z–A)</option>
            </select>
          </div>
        </div>

        {/* Type & Status Filters */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-zinc-100 pt-3 dark:border-zinc-800/80">
          <div className="flex flex-wrap items-center gap-2">
            <div
              role="group"
              aria-label="Filter by alias type"
              className="inline-flex flex-wrap items-center gap-1 rounded-lg bg-zinc-100 p-1 dark:bg-zinc-950"
            >
              {FILTER_OPTIONS.map((opt) => {
                const active = filter === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setFilter(opt.value)}
                    className={`h-8 rounded-md px-3 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 whitespace-nowrap shrink-0 ${
                      active
                        ? 'bg-white text-zinc-950 shadow-xs dark:bg-zinc-800 dark:text-zinc-50'
                        : 'text-zinc-600 hover:text-zinc-950 dark:text-zinc-400 dark:hover:text-zinc-100'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>

            <div
              role="group"
              aria-label="Filter by status"
              className="inline-flex flex-wrap items-center gap-1 rounded-lg bg-zinc-100 p-1 dark:bg-zinc-950"
            >
              {STATUS_OPTIONS.map((opt) => {
                const active = status === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setStatus(opt.value)}
                    className={`h-8 rounded-md px-3 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 whitespace-nowrap shrink-0 ${
                      active
                        ? 'bg-white text-zinc-950 shadow-xs dark:bg-zinc-800 dark:text-zinc-50'
                        : 'text-zinc-600 hover:text-zinc-950 dark:text-zinc-400 dark:hover:text-zinc-100'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>

          <p className="text-xs tabular-nums text-zinc-500 dark:text-zinc-400">
            Showing {visibleLinks.length} of {links.length}
          </p>
        </div>

        {/* Tag Filter Bar */}
        {allTags.length > 0 && (
          <div
            role="group"
            aria-label="Filter by tag"
            className="flex flex-wrap items-center gap-1.5 border-t border-zinc-100 pt-3 dark:border-zinc-800/80"
          >
            <span className="mr-1 inline-flex items-center gap-1 text-xs font-medium text-zinc-500 dark:text-zinc-400">
              <Tag className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Tags:</span>
            </span>
            <button
              type="button"
              aria-pressed={selectedTag === ''}
              onClick={() => setSelectedTag('')}
              className={`h-7 rounded-md px-2.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                selectedTag === ''
                  ? 'bg-zinc-950 text-white dark:bg-zinc-100 dark:text-zinc-950'
                  : 'bg-zinc-100 text-zinc-600 hover:text-zinc-950 dark:bg-zinc-800 dark:text-zinc-300 dark:hover:text-zinc-50'
              }`}
            >
              All tags
            </button>
            {allTags.map((tag) => {
              const active = selectedTag.toLowerCase() === tag.toLowerCase();
              return (
                <button
                  key={tag}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setSelectedTag(active ? '' : tag)}
                  className={`h-7 rounded-md px-2.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                    active
                      ? 'bg-blue-600 text-white'
                      : 'bg-zinc-100 text-zinc-700 hover:bg-zinc-200/80 hover:text-zinc-950 dark:bg-zinc-800 dark:text-zinc-300 dark:hover:bg-zinc-700 dark:hover:text-zinc-50'
                  }`}
                >
                  {tag}
                </button>
              );
            })}
          </div>
        )}
      </section>

      {/* Links List */}
      {loadingLinks ? (
        <div className="divide-y divide-zinc-200 overflow-hidden rounded-2xl border border-zinc-200 bg-white dark:divide-zinc-800 dark:border-zinc-800 dark:bg-zinc-900">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="space-y-2 px-5 py-4">
              <div className="h-4 w-52 animate-pulse rounded bg-zinc-200 dark:bg-zinc-800" />
              <div className="h-3.5 w-96 max-w-full animate-pulse rounded bg-zinc-100 dark:bg-zinc-800/70" />
            </div>
          ))}
        </div>
      ) : links.length === 0 ? (
        <EmptyState
          title="No saved links yet"
          description="Create your first short link from the Overview dashboard and manage all your destinations here."
          actionLabel="Go to Overview"
          onAction={() => navigate('/', { state: { focusInput: true } })}
        />
      ) : visibleLinks.length === 0 ? (
        <EmptyState
          title="No matching links"
          description={
            hasActiveFilters
              ? 'No saved links match your current search, status, or tag filters.'
              : 'Try adjusting your filters.'
          }
          actionLabel="Clear filters"
          onAction={resetFilters}
        />
      ) : (
        <>
          {/* Desktop Table (lg+) */}
          <div className="hidden overflow-hidden rounded-2xl border border-zinc-200 bg-white lg:block dark:border-zinc-800 dark:bg-zinc-900">
            <table className="w-full table-fixed border-collapse text-left">
              <thead>
                <tr className="border-b border-zinc-200 bg-zinc-50/80 text-xs font-medium text-zinc-500 dark:border-zinc-800 dark:bg-zinc-950/60 dark:text-zinc-400">
                  <th scope="col" className="w-[24%] px-5 py-3">
                    Short URL
                  </th>
                  <th scope="col" className="w-[30%] px-3 py-3">
                    Destination URL
                  </th>
                  <th scope="col" className="w-[10%] px-3 py-3 text-right">
                    Clicks
                  </th>
                  <th scope="col" className="w-[12%] px-3 py-3">
                    Created
                  </th>
                  <th scope="col" className="w-[24%] px-5 py-3 text-right">
                    Actions
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
                {pagedLinks.map((link) => {
                  const displayShort = getDisplayShortUrl(link.shortCode);
                  return (
                    <tr
                      key={link.id}
                      data-testid="links-table-row"
                      className="transition-colors hover:bg-zinc-50/70 dark:hover:bg-zinc-800/40"
                    >
                      <td className="px-5 py-3.5 align-middle">
                        <div className="min-w-0">
                          <Link
                            to={`/links/${link.id}`}
                            className="block truncate font-mono text-sm font-semibold text-blue-600 hover:underline dark:text-blue-400"
                          >
                            {displayShort}
                          </Link>
                          <p className="mt-0.5 truncate text-xs text-zinc-500 dark:text-zinc-400">
                            <span
                              className={
                                link.isActive
                                  ? 'text-emerald-700 dark:text-emerald-400'
                                  : link.disabledByAdmin
                                    ? 'text-red-700 dark:text-red-400'
                                    : 'text-amber-700 dark:text-amber-400'
                              }
                            >
                              {link.isActive
                                ? 'Active'
                                : link.disabledByAdmin
                                  ? 'Disabled by admin'
                                  : 'Paused'}
                            </span>
                            {link.tags.length > 0 && (
                              <span> · {link.tags.join(', ')}</span>
                            )}
                          </p>
                        </div>
                      </td>
                      <td className="px-3 py-3.5 align-middle">
                        <p
                          className="truncate text-sm text-zinc-700 dark:text-zinc-300"
                          title={link.originalUrl}
                        >
                          {link.originalUrl}
                        </p>
                      </td>
                      <td className="px-3 py-3.5 text-right align-middle">
                        <span className="font-mono text-sm font-medium tabular-nums text-zinc-900 dark:text-zinc-100">
                          {link.totalClicks}
                        </span>
                      </td>
                      <td className="px-3 py-3.5 align-middle">
                        <span className="text-xs tabular-nums text-zinc-500 whitespace-nowrap dark:text-zinc-400">
                          {formatCreatedDate(link.createdAt)}
                        </span>
                      </td>
                      <td className="px-5 py-3.5 align-middle">
                        <LinkActionButtons
                          link={link}
                          onEdit={setEditingLink}
                          onDelete={setDeletingLink}
                          onShowQr={setQrLink}
                          compact
                        />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Mobile & Tablet Cards (<lg) */}
          <div className="space-y-3 lg:hidden">
            {pagedLinks.map((link) => {
              const displayShort = getDisplayShortUrl(link.shortCode);
              return (
                <article
                  key={link.id}
                  data-testid="links-mobile-card"
                  className="rounded-2xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900"
                >
                  <div className="min-w-0 space-y-1">
                    <Link
                      to={`/links/${link.id}`}
                      className="block truncate font-mono text-sm font-semibold text-blue-600 hover:underline dark:text-blue-400"
                    >
                      {displayShort}
                    </Link>
                    <p
                      className="break-all text-sm text-zinc-700 line-clamp-2 dark:text-zinc-300"
                      title={link.originalUrl}
                    >
                      {link.originalUrl}
                    </p>
                    <p className="pt-0.5 text-xs tabular-nums text-zinc-500 dark:text-zinc-400">
                      <span
                        className={
                          link.isActive
                            ? 'font-medium text-emerald-700 dark:text-emerald-400'
                            : link.disabledByAdmin
                              ? 'font-medium text-red-700 dark:text-red-400'
                              : 'font-medium text-amber-700 dark:text-amber-400'
                        }
                      >
                        {link.isActive
                          ? 'Active'
                          : link.disabledByAdmin
                            ? 'Disabled by admin'
                            : 'Paused'}
                      </span>
                      {' · '}
                      <span className="font-mono">{link.totalClicks}</span>{' '}
                      {link.totalClicks === 1 ? 'click' : 'clicks'}
                      {' · '}
                      {formatCreatedDate(link.createdAt)}
                    </p>
                    {link.tags.length > 0 && (
                      <p className="text-xs text-zinc-500 dark:text-zinc-400">
                        Tags: {link.tags.join(' · ')}
                      </p>
                    )}
                  </div>

                  <div className="mt-3.5 border-t border-zinc-100 pt-3 dark:border-zinc-800">
                    <LinkActionButtons
                      link={link}
                      onEdit={setEditingLink}
                      onDelete={setDeletingLink}
                      onShowQr={setQrLink}
                    />
                  </div>
                </article>
              );
            })}
          </div>

          {totalPages > 1 && (
            <nav
              aria-label="Links pagination"
              className="flex items-center justify-between rounded-2xl border border-zinc-200 bg-white px-4 py-3 text-xs text-zinc-600 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-400"
            >
              <span className="tabular-nums">
                Page {currentPage} of {totalPages}
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={currentPage <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  className="inline-flex h-8 items-center gap-1 rounded-lg border border-zinc-200 bg-white px-2.5 text-xs font-medium text-zinc-700 transition-colors hover:bg-zinc-50 disabled:opacity-40 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-200 dark:hover:bg-zinc-800"
                >
                  <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Previous</span>
                </button>
                <button
                  type="button"
                  disabled={currentPage >= totalPages}
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  className="inline-flex h-8 items-center gap-1 rounded-lg border border-zinc-200 bg-white px-2.5 text-xs font-medium text-zinc-700 transition-colors hover:bg-zinc-50 disabled:opacity-40 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-200 dark:hover:bg-zinc-800"
                >
                  <span>Next</span>
                  <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>
            </nav>
          )}
        </>
      )}

      <QrCodeModal link={qrLink} onClose={() => setQrLink(null)} />
      <EditLinkModal link={editingLink} onClose={() => setEditingLink(null)} />

      <ConfirmDialog
        open={Boolean(deletingLink)}
        title="Delete short link?"
        description={
          deletingLink
            ? `This will permanently delete /r/${deletingLink.shortCode}, stop redirects immediately, and remove its recorded click history.`
            : ''
        }
        confirmLabel="Delete link"
        onCancel={() => setDeletingLink(null)}
        onConfirm={async () => {
          if (deletingLink) {
            await deleteLink(deletingLink.id);
            setDeletingLink(null);
          }
        }}
      />
    </div>
  );
}
