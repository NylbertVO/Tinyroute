import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type { BreakdownItem, TimeSeriesPoint } from '../types/link';
import { useLinks } from '../context/LinksContext';

interface ClicksTimeChartProps {
  data: TimeSeriesPoint[];
  height?: number;
}

export function ClicksTimeChart({ data, height = 240 }: ClicksTimeChartProps) {
  const { resolvedTheme } = useLinks();
  const isDark = resolvedTheme === 'dark';

  const hasAnyClicks = data.some((point) => point.clicks > 0);

  if (!hasAnyClicks) {
    return (
      <div
        style={{ height }}
        className="flex flex-col items-center justify-center rounded-xl border border-dashed border-zinc-200 bg-zinc-50/50 px-4 text-center dark:border-zinc-800 dark:bg-zinc-950/40"
      >
        <p className="text-sm font-medium text-zinc-700 dark:text-zinc-300">
          No redirect clicks recorded in this period
        </p>
        <p className="mt-1 max-w-sm text-xs text-zinc-500 dark:text-zinc-400">
          Open or share any active short link to start collecting real click activity.
        </p>
      </div>
    );
  }

  return (
    <div style={{ width: '100%', height }}>
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart
          data={data}
          margin={{ top: 8, right: 8, left: -18, bottom: 0 }}
        >
          <defs>
            <linearGradient id="tinyrouteClicksFill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="5%" stopColor="#2563eb" stopOpacity={0.22} />
              <stop offset="95%" stopColor="#2563eb" stopOpacity={0} />
            </linearGradient>
          </defs>
          <CartesianGrid
            strokeDasharray="3 3"
            vertical={false}
            stroke={isDark ? '#27272a' : '#e4e4e7'}
          />
          <XAxis
            dataKey="label"
            tick={{ fontSize: 11, fill: isDark ? '#a1a1aa' : '#71717a' }}
            tickLine={false}
            axisLine={false}
            minTickGap={20}
          />
          <YAxis
            allowDecimals={false}
            tick={{ fontSize: 11, fill: isDark ? '#a1a1aa' : '#71717a' }}
            tickLine={false}
            axisLine={false}
          />
          <Tooltip
            contentStyle={{
              backgroundColor: isDark ? '#18181b' : '#ffffff',
              borderColor: isDark ? '#27272a' : '#e4e4e7',
              borderRadius: '10px',
              fontSize: '12px',
              color: isDark ? '#f4f4f5' : '#09090b',
            }}
            labelStyle={{ fontWeight: 600, marginBottom: '2px' }}
          />
          <Area
            type="monotone"
            dataKey="clicks"
            name="Clicks"
            stroke="#2563eb"
            strokeWidth={2}
            fill="url(#tinyrouteClicksFill)"
            activeDot={{ r: 4, fill: '#2563eb' }}
          />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}

interface BreakdownCardProps {
  title: string;
  items: BreakdownItem[];
  emptyMessage?: string;
  footnote?: string;
}

export function BreakdownCard({
  title,
  items,
  emptyMessage = 'No data recorded yet.',
  footnote,
}: BreakdownCardProps) {
  return (
    <div className="rounded-2xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-zinc-900">
      <h3 className="text-sm font-semibold text-zinc-950 dark:text-zinc-50">
        {title}
      </h3>

      {items.length === 0 ? (
        <p className="mt-4 text-xs text-zinc-500 dark:text-zinc-400">
          {emptyMessage}
        </p>
      ) : (
        <ul className="mt-4 space-y-3">
          {items.slice(0, 6).map((item) => (
            <li key={item.label} className="space-y-1">
              <div className="flex items-baseline justify-between gap-2 text-xs">
                <span className="truncate font-medium text-zinc-800 dark:text-zinc-200">
                  {item.label}
                </span>
                <span className="shrink-0 font-mono tabular-nums text-zinc-500 dark:text-zinc-400">
                  {item.count} ({item.percentage}%)
                </span>
              </div>
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-zinc-100 dark:bg-zinc-800">
                <div
                  className="h-full rounded-full bg-blue-600 dark:bg-blue-500"
                  style={{ width: `${Math.max(4, item.percentage)}%` }}
                />
              </div>
            </li>
          ))}
        </ul>
      )}

      {footnote && (
        <p className="mt-4 border-t border-zinc-100 pt-3 text-xs leading-relaxed text-zinc-500 dark:border-zinc-800 dark:text-zinc-400">
          {footnote}
        </p>
      )}
    </div>
  );
}
