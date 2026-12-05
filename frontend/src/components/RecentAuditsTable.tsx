import { ArrowRight, MoreVertical } from 'lucide-react';
import type { AuditListItem } from '../types/api';
import { formatRelativeTime, shortId } from '../utils/format';
import { ErrorBanner } from './ErrorBanner';
import { ExecutionBadge, VerdictBadge } from './VerdictBadge';

interface RecentAuditsTableProps {
  items: AuditListItem[];
  loading: boolean;
  refreshing?: boolean;
  error: string | null;
  errorDetails?: string;
  recoveryHint?: string;
  onRetry: () => void;
  onOpenAudit: (id: string) => void;
  onViewAll: () => void;
  onIngestClick?: () => void;
}

export function RecentAuditsTable({
  items,
  loading,
  refreshing = false,
  error,
  errorDetails,
  recoveryHint,
  onRetry,
  onOpenAudit,
  onViewAll,
  onIngestClick,
}: RecentAuditsTableProps) {
  return (
    <section className="card" style={{ overflow: 'hidden' }}>
      <div className="panel-header">
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <h2 className="panel-title">Recent Audits</h2>
          {refreshing && (
            <span style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>Updating…</span>
          )}
        </div>
        <button
          type="button"
          onClick={onViewAll}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 5,
            border: 'none',
            background: 'transparent',
            color: 'var(--accent)',
            fontSize: 13,
            fontWeight: 600,
            cursor: 'pointer',
          }}
        >
          <span>View All</span>
          <ArrowRight size={14} />
        </button>
      </div>

      {error ? (
        <div className="panel-body">
          <ErrorBanner
            title="Failed to load recent audits"
            error={error}
            details={errorDetails}
            recoveryHint={recoveryHint}
            onRetry={onRetry}
          />
        </div>
      ) : loading && items.length === 0 ? (
        <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {Array.from({ length: 5 }, (_, i) => (
            <div key={i} className="skeleton-block" style={{ width: '100%', height: 34 }} />
          ))}
        </div>
      ) : items.length === 0 ? (
        <div className="empty-state">
          <div>No audit runs found for the selected time window.</div>
          {onIngestClick && (
            <button type="button" className="btn btn-sm btn-primary" style={{ marginTop: 12 }} onClick={onIngestClick}>
              + Ingest Call
            </button>
          )}
        </div>
      ) : (
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Audit ID</th>
                <th>Call ID</th>
                <th>Verdict</th>
                <th>Policy Version</th>
                <th>Executed At</th>
                <th style={{ textAlign: 'right' }}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <tr
                  key={item.id}
                  className="clickable-row"
                  onClick={() => onOpenAudit(item.id)}
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      onOpenAudit(item.id);
                    }
                  }}
                >
                  <td>
                    <span className="mono id-link">{shortId(item.id, 'AUD')}</span>
                  </td>
                  <td>
                    <span className="mono" style={{ color: 'var(--text-primary)' }}>
                      {shortId(item.callId, 'CALL')}
                    </span>
                  </td>
                  <td>
                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                      <VerdictBadge verdict={item.verdict} />
                      {item.executionStatus !== 'COMPLETED' && (
                        <ExecutionBadge status={item.executionStatus} />
                      )}
                    </div>
                  </td>
                  <td className="tabular" style={{ color: 'var(--text-secondary)' }}>
                    v{item.policyVersion.version}
                  </td>
                  <td style={{ color: 'var(--text-secondary)' }}>
                    {formatRelativeTime(item.completedAt ?? item.createdAt)}
                  </td>
                  <td style={{ textAlign: 'right' }}>
                    <button
                      type="button"
                      className="btn btn-sm"
                      title="Open audit details"
                      aria-label={`Open details for audit ${item.id}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        onOpenAudit(item.id);
                      }}
                      style={{ border: 'none', background: 'transparent', padding: '0 6px' }}
                    >
                      <MoreVertical size={15} color="var(--text-secondary)" />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
