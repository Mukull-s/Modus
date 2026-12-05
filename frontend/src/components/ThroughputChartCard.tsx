import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type { AuditMetricsResponse } from '../types/api';
import { formatBucketLabel, formatDateTime } from '../utils/format';

export function ThroughputChartCard({
  metrics,
  loading = false,
  error = null,
}: {
  metrics: AuditMetricsResponse | null;
  loading?: boolean;
  error?: string | null;
}) {
  const buckets = metrics?.throughput.buckets ?? [];
  const granularity = metrics?.throughput.granularity ?? 'hour';
  const rate = metrics?.throughput.measuredAuditsPerSecond ?? 0;

  const chartData = buckets.map((b) => ({
    timestamp: b.timestamp,
    label: formatBucketLabel(b.timestamp, granularity),
    count: b.count,
  }));

  return (
    <section className="card">
      <div className="panel-header">
        <h2 className="panel-title">Audit Throughput</h2>
        <span
          className="tabular"
          style={{
            background: error && !metrics ? 'var(--neutral-bg)' : 'var(--accent-tint)',
            color: error && !metrics ? 'var(--neutral-text)' : 'var(--accent)',
            padding: '3px 10px',
            borderRadius: 999,
            fontSize: 12,
            fontWeight: 600,
          }}
        >
          {error && !metrics
            ? 'Unavailable'
            : loading && !metrics
              ? 'Loading…'
              : `${rate.toFixed(rate >= 1 ? 2 : 3)} audits/s`}
        </span>
      </div>
      <div className="panel-body" style={{ height: 196 }}>
        {error && !metrics ? (
          <div className="empty-state" style={{ padding: '56px 16px' }}>
            Throughput data is unavailable because metrics failed to load.
          </div>
        ) : loading && !metrics ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12, paddingTop: 12 }}>
            <div className="skeleton-block" style={{ width: '100%', height: 140, borderRadius: 10 }} />
          </div>
        ) : chartData.length === 0 ? (
          <div className="empty-state" style={{ padding: '56px 16px' }}>
            No completed audit throughput recorded in this window yet.
          </div>
        ) : (
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={chartData} margin={{ top: 8, right: 8, left: -18, bottom: 0 }}>
              <defs>
                <linearGradient id="modusThroughputFill" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#6541D9" stopOpacity={0.22} />
                  <stop offset="100%" stopColor="#6541D9" stopOpacity={0.01} />
                </linearGradient>
              </defs>
              <CartesianGrid stroke="#EFEBF6" strokeDasharray="3 3" vertical={false} />
              <XAxis
                dataKey="label"
                tick={{ fill: '#8A889E', fontSize: 11 }}
                axisLine={false}
                tickLine={false}
                minTickGap={22}
              />
              <YAxis
                allowDecimals={false}
                tick={{ fill: '#8A889E', fontSize: 11 }}
                axisLine={false}
                tickLine={false}
              />
              <Tooltip
                formatter={(value: number) => [`${value} audits`, 'Processed']}
                labelFormatter={(_label: string, payload) => {
                  const rawTs = payload?.[0]?.payload?.timestamp as string | undefined;
                  return rawTs ? formatDateTime(rawTs) : _label;
                }}
                contentStyle={{
                  borderRadius: 10,
                  border: '1px solid #E9E5F0',
                  fontSize: 12,
                  boxShadow: '0 8px 20px rgba(23,23,43,0.08)',
                }}
              />
              <Area
                type="monotone"
                dataKey="count"
                stroke="#6541D9"
                strokeWidth={2}
                fill="url(#modusThroughputFill)"
                activeDot={{ r: 4, fill: '#6541D9', stroke: '#FFFFFF', strokeWidth: 2 }}
              />
            </AreaChart>
          </ResponsiveContainer>
        )}
      </div>
    </section>
  );
}
