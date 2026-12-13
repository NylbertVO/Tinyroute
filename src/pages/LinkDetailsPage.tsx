import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  ArrowLeft,
  Check,
  Copy,
  ExternalLink,
  Pause,
  Pencil,
  Play,
  Trash2,
} from 'lucide-react';
import { useLinks } from '../context/LinksContext';
import {
  computeAnalyticsSummary,
  redactExpiredVisitorIp,
} from '../utils/analyticsUtils';
import { copyTextToClipboard } from '../utils/clipboard';
import {
  formatCreatedDate,
  formatDateTime,
  getDisplayShortUrl,
  getFullShortUrl,
  isSafeHttpUrl,
} from '../utils/urlUtils';
import { BreakdownCard, ClicksTimeChart } from '../components/AnalyticsCharts';
import { QrCodePreview } from '../components/QrCodeModal';
import { EditLinkModal } from '../components/EditLinkModal';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { EmptyState } from '../components/EmptyState';

export function LinkDetailsPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const {
    links,
    clicks,
    visitorIpRetentionDays,
    loadingLinks,
    toggleLinkActive,
    deleteLink,
    showToast,
  } = useLinks();

  const [rangeDays, setRangeDays] = useState(14);
  const [copied, setCopied] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [toggling, setToggling] = useState(false);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const link = useMemo(
    () => links.find((item) => item.id === id) ?? null,
    [links, id],
  );

  const linkClicks = useMemo(
    () => (link ? clicks.filter((c) => c.linkId === link.id) : []),
    [clicks, link],
  );

  const summary = useMemo(
    () =>
      link
        ? computeAnalyticsSummary([link], linkClicks, rangeDays)
        : null,
    [link, linkClicks, rangeDays],
  );

  if (loadingLinks) {
    return (
      <div className="space-y-6">
        <div className="h-6 w-32 animate-pulse rounded bg-zinc-200 dark:bg-zinc-800" />
        <div className="h-36 animate-pulse rounded-2xl bg-zinc-100 dark:bg-zinc-900" />
        <div className="h-64 animate-pulse rounded-2xl bg-zinc-100 dark:bg-zinc-900" />
      </div>
    );
  }

  if (!link || !summary) {
    return (
      <div className="space-y-6">
        <Link
          to="/links"
          className="inline-flex items-center gap-1.5 text-sm font-medium text-zinc-600 hover:text-zinc-950 dark:text-zinc-400 dark:hover:text-zinc-100"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          <span>Back to My Links</span>
        </Link>
        <EmptyState
          title="Link not found"
          description="This short link does not exist or may have been deleted."
          actionLabel="Return to My Links"
          onAction={() => navigate('/links')}
        />
      </div>
    );
  }

  const fullShortUrl = getFullShortUrl(link.shortCode);
  const displayShort = getDisplayShortUrl(link.shortCode);

  const handleCopy = async () => {
    const ok = await copyTextToClipboard(fullShortUrl);
    if (ok) {
      setCopied(true);
      showToast(`Copied ${displayShort}`, 'success');
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => setCopied(false), 1800);
    }
  };

  const handleToggle = async () => {
    setToggling(true);
    try {
      await toggleLinkActive(link);
    } finally {
      setToggling(false);
    }
  };

  return (
    <div className="space-y-8">
      {/* Breadcrumb & Header */}
      <div className="space-y-4">
        <Link
          to="/links"
          className="inline-flex items-center gap-1.5 text-xs font-medium text-zinc-500 transition-colors hover:text-zinc-950 dark:text-zinc-400 dark:hover:text-zinc-100"
        >
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
          <span>My Links</span>
        </Link>

        <header className="flex flex-col gap-4 rounded-2xl border border-zinc-200 bg-white p-5 sm:p-6 dark:border-zinc-800 dark:bg-zinc-900">
          <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
            <div className="min-w-0 flex-1 space-y-1.5">
              <div className="flex flex-wrap items-center gap-2 text-xs text-zinc-500 dark:text-zinc-400">
                <span
                  className={`font-medium ${
                    link.isActive
                      ? 'text-emerald-700 dark:text-emerald-400'
                      : link.disabledByAdmin
                        ? 'text-red-700 dark:text-red-400'
                        : 'text-amber-700 dark:text-amber-400'
                  }`}
                >
                  {link.isActive
                    ? 'Active redirect'
                    : link.disabledByAdmin
                      ? 'Disabled by admin'
                      : 'Paused'}
                </span>
                <span aria-hidden="true">·</span>
                <span className="tabular-nums">
                  Created {formatCreatedDate(link.createdAt)}
                </span>
                <span aria-hidden="true">·</span>
                <span>
                  {link.isCustomAlias ? 'Custom alias' : 'Auto-generated'}
                </span>
              </div>

              <h1 className="break-all font-mono text-xl font-bold tracking-tight text-blue-600 sm:text-2xl dark:text-blue-400">
                {displayShort}
              </h1>

              <p className="break-all text-sm text-zinc-600 dark:text-zinc-300">
                Destination:{' '}
                {isSafeHttpUrl(link.originalUrl) ? (
                  <a
                    href={link.originalUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="underline decoration-zinc-300 underline-offset-4 hover:text-zinc-950 dark:decoration-zinc-700 dark:hover:text-zinc-50"
                  >
                    {link.originalUrl}
                  </a>
                ) : (
                  <span>{link.originalUrl}</span>
                )}
              </p>

              {link.tags.length > 0 && (
                <p className="pt-1 text-xs text-zinc-500 dark:text-zinc-400">
                  Tags: {link.tags.join(' · ')}
                </p>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={handleCopy}
                className="inline-flex h-10 items-center justify-center gap-1.5 rounded-lg bg-zinc-950 px-3.5 text-sm font-medium text-white transition-colors hover:bg-zinc-800 whitespace-nowrap shrink-0 dark:bg-zinc-100 dark:text-zinc-950 dark:hover:bg-zinc-200"
              >
                {copied ? (
                  <>
                    <Check className="h-4 w-4" aria-hidden="true" />
                    <span>Copied</span>
                  </>
                ) : (
                  <>
                    <Copy className="h-4 w-4" aria-hidden="true" />
                    <span>Copy short URL</span>
                  </>
                )}
              </button>

              <a
                href={fullShortUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex h-10 items-center justify-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-3.5 text-sm font-medium text-zinc-700 transition-colors hover:bg-zinc-50 whitespace-nowrap shrink-0 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
              >
                <ExternalLink className="h-4 w-4" aria-hidden="true" />
                <span>Test redirect</span>
              </a>

              <button
                type="button"
                disabled={toggling || Boolean(link.disabledByAdmin && !link.isActive)}
                title={
                  link.disabledByAdmin && !link.isActive
                    ? 'Disabled by administrator'
                    : undefined
                }
                onClick={handleToggle}
                className="inline-flex h-10 items-center justify-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-3.5 text-sm font-medium text-zinc-700 transition-colors hover:bg-zinc-50 disabled:cursor-not-allowed disabled:opacity-50 whitespace-nowrap shrink-0 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
              >
                {link.isActive ? (
                  <>
                    <Pause className="h-4 w-4" aria-hidden="true" />
                    <span>Pause</span>
                  </>
                ) : (
                  <>
                    <Play className="h-4 w-4" aria-hidden="true" />
                    <span>Activate</span>
                  </>
                )}
              </button>

              <button
                type="button"
                onClick={() => setEditOpen(true)}
                aria-label={`Edit ${displayShort}`}
                className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-zinc-200 bg-white text-zinc-700 transition-colors hover:bg-zinc-50 shrink-0 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
              >
                <Pencil className="h-4 w-4" aria-hidden="true" />
              </button>

              <button
                type="button"
                onClick={() => setDeleteOpen(true)}
                aria-label={`Delete ${displayShort}`}
                className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-zinc-200 bg-white text-zinc-700 transition-colors hover:border-red-200 hover:bg-red-50 hover:text-red-600 shrink-0 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:border-red-900/60 dark:hover:bg-red-950/50 dark:hover:text-red-400"
              >
                <Trash2 className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
          </div>
        </header>
      </div>

      {/* Main Split: Analytics + QR Code */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Left: Metrics & Chart */}
        <div className="space-y-6 lg:col-span-8">
          <div className="grid grid-cols-2 gap-4">
            <div className="rounded-2xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-zinc-900">
              <p className="text-xs font-medium text-zinc-500 dark:text-zinc-400">
                Total clicks
              </p>
              <p className="mt-1.5 font-mono text-2xl font-semibold tabular-nums text-zinc-950 dark:text-zinc-50">
                {link.totalClicks}
              </p>
            </div>
            <div className="rounded-2xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-zinc-900">
              <p className="text-xs font-medium text-zinc-500 dark:text-zinc-400">
                Clicks today
              </p>
              <p className="mt-1.5 font-mono text-2xl font-semibold tabular-nums text-zinc-950 dark:text-zinc-50">
                {summary.clicksToday}
              </p>
            </div>
          </div>

          <section className="rounded-2xl border border-zinc-200 bg-white p-5 sm:p-6 dark:border-zinc-800 dark:bg-zinc-900">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-base font-semibold text-zinc-950 dark:text-zinc-50">
                Click activity
              </h2>
              <div className="inline-flex items-center gap-1 rounded-lg bg-zinc-100 p-1 dark:bg-zinc-950">
                {[7, 14, 30].map((d) => (
                  <button
                    key={d}
                    type="button"
                    onClick={() => setRangeDays(d)}
                    className={`h-7 rounded-md px-2.5 text-xs font-medium transition-colors ${
                      rangeDays === d
                        ? 'bg-white text-zinc-950 shadow-xs dark:bg-zinc-800 dark:text-zinc-50'
                        : 'text-zinc-600 hover:text-zinc-950 dark:text-zinc-400 dark:hover:text-zinc-100'
                    }`}
                  >
                    {d}d
                  </button>
                ))}
              </div>
            </div>

            <ClicksTimeChart data={summary.clicksOverTime} height={220} />
          </section>
        </div>

        {/* Right: QR Code Card */}
        <aside className="rounded-2xl border border-zinc-200 bg-white p-5 sm:p-6 lg:col-span-4 dark:border-zinc-800 dark:bg-zinc-900">
          <h2 className="text-base font-semibold text-zinc-950 dark:text-zinc-50">
            QR code
          </h2>
          <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
            Download a crisp PNG or SVG linking directly to this short URL.
          </p>
          <div className="mt-5">
            <QrCodePreview shortCode={link.shortCode} compact />
          </div>
        </aside>
      </div>

      {/* Traffic Breakdowns */}
      <section className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
        <BreakdownCard title="Referrers" items={summary.referrers} />
        <BreakdownCard title="Devices" items={summary.devices} />
        <BreakdownCard title="Browsers" items={summary.browsers} />
        <BreakdownCard title="Operating systems" items={summary.operatingSystems} />
        <BreakdownCard
          title="Regions"
          items={summary.countries}
          footnote="Populated only when supplied by edge proxy headers; otherwise labeled Unavailable."
        />
      </section>

      {/* Per-Link Click History */}
      <section className="space-y-3">
        <div className="flex flex-col gap-1 sm:flex-row sm:items-baseline sm:justify-between">
          <h2 className="text-base font-semibold text-zinc-950 dark:text-zinc-50">
            Click history &amp; visitor records
          </h2>
          <p className="text-xs text-zinc-500 dark:text-zinc-400">
            Visitor IP records are private to your account and never exposed publicly.
          </p>
        </div>

        {linkClicks.length === 0 ? (
          <div className="rounded-2xl border border-zinc-200 bg-white px-5 py-8 text-center text-sm text-zinc-500 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-400">
            No clicks recorded for this link yet. Click &ldquo;Test redirect&rdquo; above to log your first real click.
          </div>
        ) : (
          <div className="overflow-x-auto rounded-2xl border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900">
            <table className="w-full min-w-[640px] border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-zinc-200 bg-zinc-50/80 text-xs font-medium text-zinc-500 dark:border-zinc-800 dark:bg-zinc-950/60 dark:text-zinc-400">
                  <th scope="col" className="px-4 py-3">
                    Timestamp
                  </th>
                  <th scope="col" className="px-4 py-3">
                    Visitor IP
                  </th>
                  <th scope="col" className="px-4 py-3">
                    Referrer
                  </th>
                  <th scope="col" className="px-4 py-3">
                    Device / Browser / OS
                  </th>
                  <th scope="col" className="px-4 py-3">
                    Region
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
                {linkClicks.slice(0, 30).map((click) => (
                  <tr key={click.id}>
                    <td className="px-4 py-3 text-xs tabular-nums text-zinc-500 whitespace-nowrap dark:text-zinc-400">
                      {formatDateTime(click.clickedAt)}
                    </td>
                    <td className="px-4 py-3 font-mono text-xs tabular-nums text-zinc-700 whitespace-nowrap dark:text-zinc-300">
                      {redactExpiredVisitorIp(
                        click.visitorIp,
                        click.clickedAt,
                        visitorIpRetentionDays,
                      )}
                    </td>
                    <td className="px-4 py-3 text-xs text-zinc-700 dark:text-zinc-300">
                      {click.referrer}
                    </td>
                    <td className="px-4 py-3 text-xs text-zinc-600 dark:text-zinc-400">
                      {click.device} · {click.browser} · {click.os}
                    </td>
                    <td className="px-4 py-3 text-xs text-zinc-500 dark:text-zinc-400">
                      {click.country}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <EditLinkModal
        link={editOpen ? link : null}
        onClose={() => setEditOpen(false)}
      />

      <ConfirmDialog
        open={deleteOpen}
        title="Delete short link?"
        description={`This will permanently delete /r/${link.shortCode}, stop redirects immediately, and remove its recorded click history.`}
        confirmLabel="Delete link"
        onCancel={() => setDeleteOpen(false)}
        onConfirm={async () => {
          await deleteLink(link.id);
          setDeleteOpen(false);
          navigate('/links');
        }}
      />
    </div>
  );
}
