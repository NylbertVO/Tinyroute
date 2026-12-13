import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, Info } from 'lucide-react';
import { useLinks } from '../context/LinksContext';
import { computeAnalyticsSummary } from '../utils/analyticsUtils';
import { formatDateTime, getDisplayShortUrl } from '../utils/urlUtils';
import { BreakdownCard, ClicksTimeChart } from '../components/AnalyticsCharts';
import { EmptyState } from '../components/EmptyState';

const RANGE_OPTIONS = [
  { days: 7, label: '7 days' },
  { days: 14, label: '14 days' },
  { days: 30, label: '30 days' },
];

export function AnalyticsPage() {
  const { links, clicks, loadingLinks, loadingClicks } = useLinks();
  const [rangeDays, setRangeDays] = useState(14);

  const summary = useMemo(
    () => computeAnalyticsSummary(links, clicks, rangeDays),
    [links, clicks, rangeDays],
  );

  const loading = loadingLinks || loadingClicks;

  return (
    <div className="space-y-8">
      <header className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-zinc-950 sm:text-3xl dark:text-zinc-50">
            Analytics
          </h1>
          <p className="mt-1.5 text-sm text-zinc-600 dark:text-zinc-400">
            Real redirect performance recorded server-side across your short links.
          </p>
        </div>

        <div
          role="group"
          aria-label="Chart date range"
          className="inline-flex items-center gap-1 self-start rounded-lg bg-zinc-200/70 p-1 sm:self-auto dark:bg-zinc-900"
        >
          {RANGE_OPTIONS.map((opt) => (
            <button
              key={opt.days}
              type="button"
              aria-pressed={rangeDays === opt.days}
              onClick={() => setRangeDays(opt.days)}
              className={`h-8 rounded-md px-3 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                rangeDays === opt.days
                  ? 'bg-white text-zinc-950 shadow-xs dark:bg-zinc-800 dark:text-zinc-50'
                  : 'text-zinc-600 hover:text-zinc-950 dark:text-zinc-400 dark:hover:text-zinc-100'
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </header>

      {/* KPI Strip */}
      <section
        aria-label="Key metrics"
        className="grid grid-cols-2 gap-3 sm:grid-cols-4 sm:gap-4"
      >
        <div className="rounded-2xl border border-zinc-200 bg-white p-4 sm:p-5 dark:border-zinc-800 dark:bg-zinc-900">
          <p className="text-xs font-medium text-zinc-500 dark:text-zinc-400">
            Total links
          </p>
          <p className="mt-1.5 font-mono text-2xl font-semibold tabular-nums text-zinc-950 dark:text-zinc-50">
            {summary.totalLinks}
          </p>
        </div>
        <div className="rounded-2xl border border-zinc-200 bg-white p-4 sm:p-5 dark:border-zinc-800 dark:bg-zinc-900">
          <p className="text-xs font-medium text-zinc-500 dark:text-zinc-400">
            Active links
          </p>
          <p className="mt-1.5 font-mono text-2xl font-semibold tabular-nums text-zinc-950 dark:text-zinc-50">
            {summary.activeLinks}
          </p>
        </div>
        <div className="rounded-2xl border border-zinc-200 bg-white p-4 sm:p-5 dark:border-zinc-800 dark:bg-zinc-900">
          <p className="text-xs font-medium text-zinc-500 dark:text-zinc-400">
            Total clicks
          </p>
          <p className="mt-1.5 font-mono text-2xl font-semibold tabular-nums text-zinc-950 dark:text-zinc-50">
            {summary.totalClicks}
          </p>
        </div>
        <div className="rounded-2xl border border-zinc-200 bg-white p-4 sm:p-5 dark:border-zinc-800 dark:bg-zinc-900">
          <p className="text-xs font-medium text-zinc-500 dark:text-zinc-400">
            Clicks today
          </p>
          <p className="mt-1.5 font-mono text-2xl font-semibold tabular-nums text-zinc-950 dark:text-zinc-50">
            {summary.clicksToday}
          </p>
        </div>
      </section>

      {/* Clicks Over Time Chart */}
      <section
        aria-labelledby="clicks-over-time-heading"
        className="rounded-2xl border border-zinc-200 bg-white p-5 sm:p-6 dark:border-zinc-800 dark:bg-zinc-900"
      >
        <div className="mb-4 flex items-baseline justify-between gap-2">
          <h2
            id="clicks-over-time-heading"
            className="text-base font-semibold text-zinc-950 dark:text-zinc-50"
          >
            Clicks over time
          </h2>
          <span className="text-xs text-zinc-500 dark:text-zinc-400">
            Last {rangeDays} days
          </span>
        </div>

        {loading ? (
          <div className="h-60 w-full animate-pulse rounded-xl bg-zinc-100 dark:bg-zinc-800/60" />
        ) : (
          <ClicksTimeChart data={summary.clicksOverTime} />
        )}
      </section>

      {/* Top Performing Links */}
      <section aria-labelledby="top-links-heading" className="space-y-3">
        <div className="flex items-center justify-between">
          <h2
            id="top-links-heading"
            className="text-base font-semibold text-zinc-950 dark:text-zinc-50"
          >
            Top-performing links
          </h2>
          {links.length > 0 && (
            <Link
              to="/links"
              className="inline-flex items-center gap-1 text-xs font-medium text-zinc-600 hover:text-zinc-950 dark:text-zinc-400 dark:hover:text-zinc-100"
            >
              <span>All links</span>
              <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
            </Link>
          )}
        </div>

        {summary.topLinks.length === 0 ? (
          <EmptyState
            title="No links to compare yet"
            description="Shorten a URL on the Overview page to start tracking top-performing destinations."
          />
        ) : (
          <div className="divide-y divide-zinc-200 overflow-hidden rounded-2xl border border-zinc-200 bg-white dark:divide-zinc-800 dark:border-zinc-800 dark:bg-zinc-900">
            {summary.topLinks.map((link) => (
              <Link
                key={link.id}
                to={`/links/${link.id}`}
                className="flex items-center justify-between gap-4 px-5 py-3.5 transition-colors hover:bg-zinc-50 dark:hover:bg-zinc-800/50"
              >
                <div className="min-w-0 flex-1">
                  <p className="truncate font-mono text-sm font-semibold text-blue-600 dark:text-blue-400">
                    {getDisplayShortUrl(link.shortCode)}
                  </p>
                  <p className="mt-0.5 truncate text-xs text-zinc-500 dark:text-zinc-400">
                    {link.originalUrl}
                  </p>
                </div>
                <div className="shrink-0 text-right">
                  <p className="font-mono text-sm font-semibold tabular-nums text-zinc-950 dark:text-zinc-100">
                    {link.totalClicks}
                  </p>
                  <p className="text-xs text-zinc-500 dark:text-zinc-400">
                    {link.totalClicks === 1 ? 'click' : 'clicks'}
                  </p>
                </div>
              </Link>
            ))}
          </div>
        )}
      </section>

      {/* Breakdowns Grid */}
      <section
        aria-label="Traffic breakdowns"
        className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3"
      >
        <BreakdownCard title="Referring sources" items={summary.referrers} />
        <BreakdownCard title="Devices" items={summary.devices} />
        <BreakdownCard title="Browsers" items={summary.browsers} />
        <BreakdownCard title="Operating systems" items={summary.operatingSystems} />
        <BreakdownCard
          title="Regions"
          items={summary.countries}
          footnote="Regions are recorded only when supplied by hosting edge headers. Raw IP addresses are never stored."
        />
      </section>

      {/* Recent Click Activity */}
      <section aria-labelledby="recent-activity-heading" className="space-y-3">
        <h2
          id="recent-activity-heading"
          className="text-base font-semibold text-zinc-950 dark:text-zinc-50"
        >
          Recent click activity
        </h2>

        {summary.recentClicks.length === 0 ? (
          <div className="rounded-2xl border border-zinc-200 bg-white px-5 py-8 text-center text-sm text-zinc-500 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-400">
            No click events recorded yet. Visit any active short URL to see real-time click logs appear here.
          </div>
        ) : (
          <div className="overflow-x-auto rounded-2xl border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900">
            <table className="w-full min-w-[600px] border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-zinc-200 bg-zinc-50/80 text-xs font-medium text-zinc-500 dark:border-zinc-800 dark:bg-zinc-950/60 dark:text-zinc-400">
                  <th scope="col" className="px-4 py-3">
                    Time
                  </th>
                  <th scope="col" className="px-4 py-3">
                    Short link
                  </th>
                  <th scope="col" className="px-4 py-3">
                    Referrer
                  </th>
                  <th scope="col" className="px-4 py-3">
                    Client
                  </th>
                  <th scope="col" className="px-4 py-3">
                    Region
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
                {summary.recentClicks.map((click) => (
                  <tr key={click.id} className="hover:bg-zinc-50/60 dark:hover:bg-zinc-800/40">
                    <td className="px-4 py-3 text-xs tabular-nums text-zinc-500 whitespace-nowrap dark:text-zinc-400">
                      {formatDateTime(click.clickedAt)}
                    </td>
                    <td className="px-4 py-3 font-mono text-xs font-medium text-blue-600 dark:text-blue-400">
                      <Link to={`/links/${click.linkId}`} className="hover:underline">
                        /r/{click.shortCode}
                      </Link>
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

      <aside className="flex items-start gap-3 rounded-xl border border-zinc-200 bg-zinc-100/60 px-4 py-3.5 text-xs leading-relaxed text-zinc-600 dark:border-zinc-800 dark:bg-zinc-900/60 dark:text-zinc-400">
        <Info className="mt-0.5 h-4 w-4 shrink-0 text-zinc-500 dark:text-zinc-400" aria-hidden="true" />
        <p>
          Analytics reflect verified redirects through TinyRoute&apos;s server endpoint. TinyRoute never stores raw visitor IP addresses or fabricates missing traffic attributes.
        </p>
      </aside>
    </div>
  );
}
