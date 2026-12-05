import React from 'react';
import { ArrowDownRight, ArrowUpRight } from 'lucide-react';

interface KpiCardProps {
  label: string;
  value: string;
  loading?: boolean;
  icon: React.ReactNode;
  iconTone: 'violet' | 'green' | 'red';
  deltaPercent?: number | null;
  deltaUnit?: string;
  deltaInvertTone?: boolean;
  footnote?: string;
  tooltip?: string;
}

export function KpiCard({
  label,
  value,
  loading = false,
  icon,
  iconTone,
  deltaPercent,
  deltaUnit = '%',
  deltaInvertTone = false,
  footnote,
  tooltip,
}: KpiCardProps) {
  const showDelta = !loading && typeof deltaPercent === 'number' && Number.isFinite(deltaPercent);
  const isPositive = showDelta && deltaPercent >= 0;
  const pillClass = !showDelta
    ? 'neutral'
    : deltaInvertTone
      ? isPositive
        ? 'down'
        : 'up'
      : isPositive
        ? 'up'
        : 'down';

  return (
    <div className="card kpi-card" title={tooltip}>
      <div className="kpi-top">
        <div className={`kpi-icon-box ${iconTone}`}>{icon}</div>
        <div>
          <div className="kpi-label">{label}</div>
          {loading ? (
            <div className="skeleton-block" style={{ width: 84, height: 28, marginTop: 4 }} aria-label={`Loading ${label}`} />
          ) : (
            <div className="kpi-value tabular">{value}</div>
          )}
        </div>
      </div>
      <div className="kpi-footer">
        {loading ? (
          <span className="skeleton-block" style={{ width: 112, height: 18 }} />
        ) : showDelta ? (
          <span className={`trend-pill ${pillClass} tabular`}>
            {isPositive ? <ArrowUpRight size={13} /> : <ArrowDownRight size={13} />}
            {isPositive ? '+' : ''}
            {deltaPercent.toFixed(1)}
            {deltaUnit}
          </span>
        ) : (
          <span className="trend-pill neutral">{footnote ?? 'Current period'}</span>
        )}
        {!loading && showDelta && footnote && (
          <span style={{ fontSize: 11.5, color: 'var(--text-muted)', textAlign: 'right' }}>
            {footnote}
          </span>
        )}
      </div>
    </div>
  );
}
