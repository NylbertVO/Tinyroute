import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertCircle, RefreshCw } from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type { AdminPlatformAnalyticsData } from '../../types/admin';
import { adminApi } from '../../utils/adminApi';
import { BreakdownCard, ClicksTimeChart } from '../../components/AnalyticsCharts';

export function AdminAnalyticsPage() {
  const [days, setDays] = useState(14);
  const [data, setData] = useState<AdminPlatformAnalyticsData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadRequestIdRef = useRef(0);

  const loadAnalytics = useCallback(async () => {
    const reqId = ++loadRequestIdRef.current;
    setLoading(true);
    setError(null);
    try {
      const res = await adminApi.getAnalytics(days);
      if (reqId !== loadRequestIdRef.current) return;
      setData(res);
    } catch (err) {
      if (reqId !== loadRequestIdRef.current) return;
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to load platform analytics.',
      );
    } finally {
      if (reqId === loadRequestIdRef.current) {
        setLoading(false);
      }
    }
  }, [days]);

  useEffect(() => {
    void loadAnalytics();
  }, [loadAnalytics]);

  const hasRegistrations = Boolean(
    data?.registrationsOverTime.some((p) => p.registrations > 0),
  );

  return (
    <div className="space-y-8">
      <header className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-zinc-950 sm:text-3xl dark:text-zinc-50">
            Platform analytics
          </h1>
          <p className="mt-1.5 text-sm text-zinc-600 dark:text-zinc-400">
            Aggregated click volume, registration trends, and top-performing links across TinyRoute.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <div className="inline-flex items-center gap-1 rounded-lg bg-zinc-100 p-1 dark:bg-zinc-900">
            {[7, 14, 30].map((d) => (
              <button
                key={d}
                type="button"
                onClick={() => setDays(d)}
                className={`h-8 rounded-md px-3 text-xs font-medium transition-colors ${
                  days === d
                    ? 'bg-white text-zinc-950 shadow-xs dark:bg-zinc-800 dark:text-zinc-50'
                    : 'text-zinc-600 hover:text-zinc-950 dark:text-zinc-400 dark:hover:text-zinc-100'
                }`}
              >
                {d}d
              </button>
            ))}
          </div>

          <button
            type="button"
            disabled={loading}
            onClick={() => void loadAnalytics()}
            className="inline-flex h-10 items-center justify-center gap-2 rounded-lg border border-zinc-200 bg-white px-3.5 text-sm font-medium text-zinc-700 transition-colors hover:bg-zinc-50 disabled:opacity-50 whitespace-nowrap shrink-0 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
          >
            <RefreshCw
              className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`}
              aria-hidden="true"
            />
            <span>Refresh</span>
          </button>
        </div>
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

      {loading && !data ? (
        <div className="space-y-6">
          <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            {Array.from({ length: 4 }).map((_, i) => (
              <div
                key={i}
                className="h-24 animate-pulse rounded-2xl border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900"
              />
            ))}
          </div>
          <div className="h-72 animate-pulse rounded-2xl border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900" />
        </div>
      ) : data ? (
        <>
          {/* KPI Grid */}
          <section className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            <div className="rounded-2xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-zinc-900">
              <p className="text-xs font-medium text-zinc-500 dark:text-zinc-400">
                Total clicks
              </p>
              <p className="mt-1.5 font-mono text-2xl font-semibold tabular-nums text-zinc-950 dark:text-zinc-50">
                {data.totalClicks}
              </p>
            </div>
            <div className="rounded-2xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-zinc-900">
              <p className="text-xs font-medium text-zinc-500 dark:text-zinc-400">
                Clicks today
              </p>
              <p className="mt-1.5 font-mono text-2xl font-semibold tabular-nums text-blue-600 dark:text-blue-400">
                {data.clicksToday}
              </p>
            </div>
            <div className="rounded-2xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-zinc-900">
              <p className="text-xs font-medium text-zinc-500 dark:text-zinc-400">
                Total links
              </p>
              <p className="mt-1.5 font-mono text-2xl font-semibold tabular-nums text-zinc-950 dark:text-zinc-50">
                {data.totalLinks}
              </p>
              <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
                {data.activeLinks} active · {data.disabledLinks} disabled
              </p>
            </div>
            <div className="rounded-2xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-zinc-900">
              <p className="text-xs font-medium text-zinc-500 dark:text-zinc-400">
                Registered users
              </p>
              <p className="mt-1.5 font-mono text-2xl font-semibold tabular-nums text-zinc-950 dark:text-zinc-50">
                {data.totalUsers}
              </p>
            </div>
          </section>

          {/* Daily Activity & User Registration Trends */}
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            <section className="rounded-2xl border border-zinc-200 bg-white p-5 sm:p-6 dark:border-zinc-800 dark:bg-zinc-900">
              <h2 className="mb-4 text-base font-semibold text-zinc-950 dark:text-zinc-50">
                Daily redirect clicks ({days}d)
              </h2>
              <ClicksTimeChart data={data.clicksOverTime} height={240} />
            </section>

            <section className="rounded-2xl border border-zinc-200 bg-white p-5 sm:p-6 dark:border-zinc-800 dark:bg-zinc-900">
              <h2 className="mb-4 text-base font-semibold text-zinc-950 dark:text-zinc-50">
                User registration trends ({days}d)
              </h2>
              {!hasRegistrations ? (
                <div className="flex h-[240px] flex-col items-center justify-center rounded-xl border border-dashed border-zinc-200 bg-zinc-50/70 px-6 text-center dark:border-zinc-800 dark:bg-zinc-950/40">
                  <p className="text-sm font-medium text-zinc-700 dark:text-zinc-300">
                    No new registrations in the last {days} days
                  </p>
                </div>
              ) : (
                <div className="w-full" style={{ height: 240 }}>
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart
                      data={data.registrationsOverTime}
                      margin={{ top: 8, right: 8, left: -20, bottom: 0 }}
                    >
                      <CartesianGrid
                        strokeDasharray="3 3"
                        vertical={false}
                        stroke="rgba(161, 161, 170, 0.25)"
                      />
                      <XAxis
                        dataKey="label"
                        tick={{ fontSize: 11, fill: '#71717a' }}
                        axisLine={false}
                        tickLine={false}
                        minTickGap={20}
                      />
                      <YAxis
                        allowDecimals={false}
                        tick={{ fontSize: 11, fill: '#71717a' }}
                        axisLine={false}
                        tickLine={false}
                      />
                      <Tooltip
                        contentStyle={{
                          borderRadius: '10px',
                          border: '1px solid #e4e4e7',
                          fontSize: '12px',
                        }}
                      />
                      <Bar
                        dataKey="registrations"
                        name="New users"
                        fill="#18181b"
                        radius={[6, 6, 0, 0]}
                        maxBarSize={28}
                      />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              )}
            </section>
          </div>

          {/* Most-Used Links */}
          <section className="rounded-2xl border border-zinc-200 bg-white p-5 sm:p-6 dark:border-zinc-800 dark:bg-zinc-900">
            <h2 className="mb-4 text-base font-semibold text-zinc-950 dark:text-zinc-50">
              Most-used links
            </h2>
            {data.mostUsedLinks.length === 0 ? (
              <p className="py-6 text-center text-sm text-zinc-500 dark:text-zinc-400">
                No links created yet.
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
                      <th scope="col" className="pb-2.5 text-right">
                        Clicks
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800">
                    {data.mostUsedLinks.map((link) => (
                      <tr key={`${link.ownerId}_${link.linkId}`}>
                        <td className="py-3 pr-4 font-mono text-xs font-semibold text-blue-600 whitespace-nowrap dark:text-blue-400">
                          /r/{link.shortCode}
                        </td>
                        <td className="max-w-sm truncate py-3 pr-4 text-xs text-zinc-600 dark:text-zinc-300">
                          {link.originalUrl}
                        </td>
                        <td className="py-3 pr-4 text-xs text-zinc-500 whitespace-nowrap dark:text-zinc-400">
                          {link.ownerEmail}
                        </td>
                        <td className="py-3 text-right font-mono text-xs font-semibold tabular-nums text-zinc-950 dark:text-zinc-50">
                          {link.totalClicks}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {/* Anonymized Platform Breakdowns */}
          <section className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
            <BreakdownCard title="Top referrers" items={data.referrers} />
            <BreakdownCard title="Devices" items={data.devices} />
            <BreakdownCard title="Browsers" items={data.browsers} />
            <BreakdownCard title="Operating systems" items={data.operatingSystems} />
            <BreakdownCard
              title="Regions"
              items={data.countries}
              footnote="Aggregated from edge proxy headers only. Raw visitor IPs are excluded from platform analytics."
            />
          </section>
        </>
      ) : null}
    </div>
  );
}
