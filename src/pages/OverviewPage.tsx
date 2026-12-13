import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { AlertCircle, ArrowRight } from 'lucide-react';
import type { ShortLink } from '../types/link';
import { useLinks } from '../context/LinksContext';
import { UrlShortenerForm } from '../components/UrlShortenerForm';
import { LinkActionButtons } from '../components/LinkActionButtons';
import { EditLinkModal } from '../components/EditLinkModal';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { QrCodeModal } from '../components/QrCodeModal';
import { EmptyState } from '../components/EmptyState';
import { computeAnalyticsSummary } from '../utils/analyticsUtils';
import {
  formatCreatedDate,
  getDisplayShortUrl,
} from '../utils/urlUtils';

const RECENT_LIMIT = 5;
const EXAMPLE_URL = 'https://developer.mozilla.org/en-US/docs/Web/JavaScript';

export function OverviewPage() {
  const { links, clicks, loadingLinks, dataError, deleteLink } = useLinks();
  const location = useLocation();
  const urlInputRef = useRef<HTMLInputElement | null>(null);

  const [urlDraft, setUrlDraft] = useState<string | undefined>();
  const [editingLink, setEditingLink] = useState<ShortLink | null>(null);
  const [deletingLink, setDeletingLink] = useState<ShortLink | null>(null);
  const [qrLink, setQrLink] = useState<ShortLink | null>(null);

  useEffect(() => {
    const navState = location.state as { focusInput?: boolean } | null;
    if (navState?.focusInput) {
      urlInputRef.current?.focus();
    }
  }, [location.state]);

  const recentLinks = useMemo(() => links.slice(0, RECENT_LIMIT), [links]);
  const summary = useMemo(
    () => computeAnalyticsSummary(links, clicks, 14),
    [links, clicks],
  );

  return (
    <div className="space-y-8">
      {/* Header & Summary */}
      <header className="flex flex-col gap-5 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-xs font-medium text-zinc-500 dark:text-zinc-400">
            TinyRoute · Short links. Simple control.
          </p>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-zinc-950 sm:text-3xl dark:text-zinc-50">
            Overview
          </h1>
          <p className="mt-1.5 text-sm text-zinc-600 dark:text-zinc-400">
            Shorten URLs, assign tags, download QR codes, and monitor live redirects.
          </p>
        </div>

        <div className="flex items-center gap-6 border-t border-zinc-200 pt-4 sm:border-t-0 sm:pt-0 dark:border-zinc-800">
          <div>
            <p className="text-xs text-zinc-500 dark:text-zinc-400">
              Saved links
            </p>
            <p
              data-testid="total-saved-links"
              className="mt-0.5 font-mono text-2xl font-semibold tabular-nums text-zinc-950 dark:text-zinc-50"
            >
              {summary.totalLinks}
            </p>
          </div>
          <div className="h-8 w-px bg-zinc-200 dark:bg-zinc-800" aria-hidden="true" />
          <div>
            <p className="text-xs text-zinc-500 dark:text-zinc-400">
              Total clicks
            </p>
            <p
              data-testid="total-clicks-count"
              className="mt-0.5 font-mono text-2xl font-semibold tabular-nums text-zinc-950 dark:text-zinc-50"
            >
              {summary.totalClicks}
            </p>
          </div>
          <div className="h-8 w-px bg-zinc-200 dark:bg-zinc-800" aria-hidden="true" />
          <div>
            <p className="text-xs text-zinc-500 dark:text-zinc-400">Today</p>
            <p className="mt-0.5 font-mono text-2xl font-semibold tabular-nums text-zinc-950 dark:text-zinc-50">
              {summary.clicksToday}
            </p>
          </div>
        </div>
      </header>

      {dataError && (
        <div
          role="alert"
          className="flex items-center gap-2.5 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-300"
        >
          <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{dataError}</span>
        </div>
      )}

      {/* Primary URL Shortener */}
      <UrlShortenerForm
        urlInputRef={urlInputRef}
        initialUrlDraft={urlDraft}
        onDraftConsumed={() => setUrlDraft(undefined)}
      />

      {/* Recent Links Section */}
      <section aria-labelledby="recent-links-heading" className="space-y-4">
        <div className="flex items-center justify-between gap-4">
          <div>
            <h2
              id="recent-links-heading"
              className="text-base font-semibold text-zinc-950 dark:text-zinc-50"
            >
              Recent links
            </h2>
            <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
              {loadingLinks
                ? 'Loading your saved links...'
                : links.length === 0
                  ? 'Your shortened links will appear here as you create them.'
                  : `Showing ${recentLinks.length} of ${links.length} saved ${links.length === 1 ? 'link' : 'links'}`}
            </p>
          </div>

          {links.length > 0 && (
            <Link
              to="/links"
              className="inline-flex h-9 items-center gap-1.5 rounded-lg px-3 text-sm font-medium text-zinc-700 transition-colors hover:bg-zinc-100 hover:text-zinc-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 whitespace-nowrap shrink-0 dark:text-zinc-300 dark:hover:bg-zinc-900 dark:hover:text-zinc-50"
            >
              <span>Manage all</span>
              <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </Link>
          )}
        </div>

        {loadingLinks ? (
          <div className="divide-y divide-zinc-200 overflow-hidden rounded-2xl border border-zinc-200 bg-white dark:divide-zinc-800 dark:border-zinc-800 dark:bg-zinc-900">
            {[0, 1, 2].map((idx) => (
              <div key={idx} className="space-y-2 px-5 py-4">
                <div className="h-4 w-48 animate-pulse rounded bg-zinc-200 dark:bg-zinc-800" />
                <div className="h-3.5 w-80 max-w-full animate-pulse rounded bg-zinc-100 dark:bg-zinc-800/70" />
              </div>
            ))}
          </div>
        ) : recentLinks.length === 0 ? (
          <EmptyState
            title="No saved links yet"
            description="Paste any HTTP or HTTPS address above to generate a live short link with QR code and click tracking."
            actionLabel="Focus URL input"
            onAction={() => urlInputRef.current?.focus()}
            secondaryLabel="Try example URL"
            onSecondaryAction={() => setUrlDraft(EXAMPLE_URL)}
          />
        ) : (
          <div className="divide-y divide-zinc-200 overflow-hidden rounded-2xl border border-zinc-200 bg-white dark:divide-zinc-800 dark:border-zinc-800 dark:bg-zinc-900">
            {recentLinks.map((link) => {
              const displayShort = getDisplayShortUrl(link.shortCode);
              return (
                <article
                  key={link.id}
                  data-testid="recent-link-row"
                  className="flex flex-col gap-3 px-4 py-4 transition-colors hover:bg-zinc-50/70 sm:px-5 md:flex-row md:items-center md:justify-between dark:hover:bg-zinc-800/40"
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                      <Link
                        to={`/links/${link.id}`}
                        className="font-mono text-sm font-semibold text-blue-600 hover:underline dark:text-blue-400"
                      >
                        {displayShort}
                      </Link>
                      <span className="text-xs text-zinc-400 dark:text-zinc-500" aria-hidden="true">
                        ·
                      </span>
                      <span className="font-mono text-xs tabular-nums text-zinc-600 dark:text-zinc-300">
                        {link.totalClicks}{' '}
                        {link.totalClicks === 1 ? 'click' : 'clicks'}
                      </span>
                      <span className="text-xs text-zinc-400 dark:text-zinc-500" aria-hidden="true">
                        ·
                      </span>
                      <span
                        className={`text-xs font-medium ${
                          link.isActive
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : link.disabledByAdmin
                              ? 'text-red-700 dark:text-red-400'
                              : 'text-amber-700 dark:text-amber-400'
                        }`}
                      >
                        {link.isActive
                          ? 'Active'
                          : link.disabledByAdmin
                            ? 'Disabled by admin'
                            : 'Paused'}
                      </span>
                      <span className="text-xs text-zinc-400 dark:text-zinc-500" aria-hidden="true">
                        ·
                      </span>
                      <span className="text-xs tabular-nums text-zinc-500 dark:text-zinc-400">
                        {formatCreatedDate(link.createdAt)}
                      </span>
                    </div>
                    <p
                      className="truncate text-sm text-zinc-600 dark:text-zinc-300"
                      title={link.originalUrl}
                    >
                      {link.originalUrl}
                    </p>
                    {link.tags.length > 0 && (
                      <p className="text-xs text-zinc-500 dark:text-zinc-400">
                        Tags: {link.tags.join(' · ')}
                      </p>
                    )}
                  </div>

                  <div className="shrink-0">
                    <div className="hidden md:block">
                      <LinkActionButtons
                        link={link}
                        onEdit={setEditingLink}
                        onDelete={setDeletingLink}
                        onShowQr={setQrLink}
                        compact
                      />
                    </div>
                    <div className="md:hidden">
                      <LinkActionButtons
                        link={link}
                        onEdit={setEditingLink}
                        onDelete={setDeletingLink}
                        onShowQr={setQrLink}
                      />
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>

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
