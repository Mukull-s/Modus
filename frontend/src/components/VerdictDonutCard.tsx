import { Cell, Pie, PieChart, ResponsiveContainer, Tooltip } from 'recharts';
import type { AuditMetricsResponse } from '../types/api';

const VERDICT_META = [
  { key: 'PASSED', label: 'PASSED', color: '#16865A' },
  { key: 'FLAGGED', label: 'FLAGGED', color: '#C74343' },
  { key: 'NEEDS_REVIEW', label: 'NEEDS_REVIEW', color: '#C28A24' },
  { key: 'INCONCLUSIVE', label: 'INCONCLUSIVE', color: '#6541D9' },
] as const;

export function VerdictDonutCard({
  metrics,
  loading = false,
  error = null,
}: {
  metrics: AuditMetricsResponse | null;
  loading?: boolean;
  error?: string | null;
}) {
  const verdicts = metrics?.verdicts;
  const total = verdicts?.finalizedTotal ?? 0;

  const slices = VERDICT_META.map((item) => {
    const value = verdicts ? verdicts[item.key] : 0;
    const pct = total > 0 ? (value / total) * 100 : 0;
    return {
      ...item,
      value,
      pct,
    };
  });

  const chartData = total > 0 ? slices.filter((s) => s.value > 0) : [{ key: 'EMPTY', label: 'No data', value: 1, color: '#E9E5F0', pct: 0 }];

  return (
    <section className="card">
      <div className="panel-header">
        <h2 className="panel-title">Audit Verdicts</h2>
        <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
          {error
            ? 'Unavailable'
            : loading && !metrics
              ? 'Loading…'
              : total > 0
                ? `${total.toLocaleString()} finalized`
                : 'No finalized runs'}
        </span>
      </div>
      {error && !metrics ? (
        <div className="empty-state">Verdict breakdown is unavailable because metrics failed to load.</div>
      ) : loading && !metrics ? (
        <div className="panel-body" style={{ display: 'flex', alignItems: 'center', gap: 22, minHeight: 196 }}>
          <div className="skeleton-block" style={{ width: 148, height: 148, borderRadius: '999px', flexShrink: 0 }} />
          <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div className="skeleton-block" style={{ width: '90%', height: 18 }} />
            <div className="skeleton-block" style={{ width: '82%', height: 18 }} />
            <div className="skeleton-block" style={{ width: '86%', height: 18 }} />
            <div className="skeleton-block" style={{ width: '78%', height: 18 }} />
          </div>
        </div>
      ) : (
        <div
          className="panel-body"
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 18,
            minHeight: 196,
            flexWrap: 'wrap',
          }}
        >
        <div style={{ position: 'relative', width: 162, height: 162, flexShrink: 0, margin: '0 auto' }}>
          <ResponsiveContainer width="100%" height="100%">
            <PieChart>
              <Pie
                data={chartData}
                dataKey="value"
                nameKey="label"
                cx="50%"
                cy="50%"
                innerRadius={52}
                outerRadius={74}
                paddingAngle={total > 0 ? 2 : 0}
                strokeWidth={0}
              >
                {chartData.map((entry) => (
                  <Cell key={entry.key} fill={entry.color} />
                ))}
              </Pie>
              {total > 0 && (
                <Tooltip
                  formatter={(value: number, name: string) => [
                    `${value} (${total > 0 ? ((value / total) * 100).toFixed(1) : '0.0'}%)`,
                    name,
                  ]}
                  contentStyle={{
                    borderRadius: 10,
                    border: '1px solid #E9E5F0',
                    fontSize: 12,
                    boxShadow: '0 8px 20px rgba(23,23,43,0.08)',
                  }}
                />
              )}
            </PieChart>
          </ResponsiveContainer>
          <div
            style={{
              position: 'absolute',
              inset: 0,
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              pointerEvents: 'none',
            }}
          >
            <div className="tabular" style={{ fontSize: 22, fontWeight: 700, color: 'var(--text-primary)', lineHeight: 1.1 }}>
              {total.toLocaleString()}
            </div>
            <div style={{ fontSize: 11.5, color: 'var(--text-secondary)', marginTop: 2 }}>Audits</div>
          </div>
        </div>

        <div style={{ flex: 1, minWidth: 190, display: 'flex', flexDirection: 'column', gap: 10 }}>
          {slices.map((item) => (
            <div
              key={item.key}
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 10,
                fontSize: 12.5,
              }}
            >
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, color: 'var(--text-primary)', fontWeight: 500 }}>
                <span style={{ width: 8, height: 8, borderRadius: 999, background: item.color }} />
                <span>{item.label}</span>
              </span>
              <span className="tabular" style={{ color: 'var(--text-secondary)' }}>
                <strong style={{ color: 'var(--text-primary)', fontWeight: 600 }}>{item.value.toLocaleString()}</strong>{' '}
                ({item.pct.toFixed(1)}%)
              </span>
            </div>
          ))}
        </div>
      </div>
      )}
    </section>
  );
}
