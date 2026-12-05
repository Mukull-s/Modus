import { useEffect, useState } from 'react';
import { RefreshCw, Search } from 'lucide-react';
import { fetchAudits, fetchPolicies } from '../api/endpoints';
import { useAsyncResource } from '../hooks/useAsyncResource';
import type { AuditExecutionStatus, ComplianceVerdict, MetricsWindow } from '../types/api';
import { formatDateTime, shortId, windowBoundsIso } from '../utils/format';
import { ErrorBanner } from '../components/ErrorBanner';
import { PageHeader } from '../components/PageHeader';
import { ExecutionBadge, VerdictBadge } from '../components/VerdictBadge';

interface AuditsPageProps {
  windowValue: MetricsWindow;
  onWindowChange: (value: MetricsWindow) => void;
  onIngestClick: () => void;
  onOpenAudit: (id: string) => void;
  refreshSignal: number;
}

export function AuditsPage({
  windowValue,
  onWindowChange,
  onIngestClick,
  onOpenAudit,
  refreshSignal,
}: AuditsPageProps) {
  const [page, setPage] = useState(1);
  const [verdict, setVerdict] = useState<ComplianceVerdict | ''>('');
  const [executionStatus, setExecutionStatus] = useState<AuditExecutionStatus | ''>('');
  const [policyVersionId, setPolicyVersionId] = useState('');
  const [searchInput, setSearchInput] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');

  useEffect(() => {
    const t = window.setTimeout(() => {
      setPage(1);
      setDebouncedSearch(searchInput.trim());
    }, 250);
    return () => window.clearTimeout(t);
  }, [searchInput]);

  const policiesState = useAsyncResource((signal) => fetchPolicies({ page: 1, pageSize: 50 }, signal), [refreshSignal]);
  const policyVersionOptions = (policiesState.data?.items ?? []).flatMap((p) =>
    p.versions.map((v) => ({ id: v.id, label: `${p.key} · v${v.version} (${v.status})` })),
  );

  const auditsState = useAsyncResource(
    (signal) => {
      const bounds = windowBoundsIso(windowValue);
      return fetchAudits(
        {
          page,
          pageSize: 15,
          ...(verdict ? { verdict } : {}),
          ...(executionStatus ? { executionStatus } : {}),
          ...(policyVersionId ? { policyVersionId } : {}),
          ...(debouncedSearch ? { search: debouncedSearch } : {}),
          ...(bounds.after ? { executedAfter: bounds.after } : {}),
          ...(bounds.before ? { executedBefore: bounds.before } : {}),
        },
        signal,
      );
    },
    [page, verdict, executionStatus, policyVersionId, debouncedSearch, windowValue, refreshSignal],
  );

  const hasFilters =
    verdict !== '' || executionStatus !== '' || policyVersionId !== '' || searchInput.trim() !== '';

  const clearFilters = () => {
    setPage(1);
    setVerdict('');
    setExecutionStatus('');
    setPolicyVersionId('');
    setSearchInput('');
    setDebouncedSearch('');
  };

  const items = auditsState.data?.items ?? [];
  const pagination = auditsState.data?.pagination;

  return (
    <div>
      <PageHeader
        title="Audits"
        subtitle="Filterable audit execution runs, mandatory coverage, and compliance verdicts"
        windowValue={windowValue}
        onWindowChange={(w) => {
          setPage(1);
          onWindowChange(w);
        }}
        onIngestClick={onIngestClick}
        extraActions={
          <button type="button" className="btn" onClick={auditsState.reload} disabled={auditsState.refreshing}>
            <RefreshCw size={14} /> {auditsState.refreshing ? 'Refreshing...' : 'Refresh'}
          </button>
        }
      />

      <div className="card" style={{ padding: '14px 16px', marginBottom: 16, display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
        <div style={{ position: 'relative', flex: '1 1 220px' }}>
          <Search size={14} style={{ position: 'absolute', left: 11, top: 11, color: 'var(--text-muted)' }} />
          <input
            aria-label="Search audits by UUID or sourceReference"
            className="input-control"
            style={{ width: '100%', paddingLeft: 32 }}
            placeholder="Search audit UUID, call UUID, or sourceReference..."
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
          />
        </div>
        <select
          aria-label="Filter by compliance verdict"
          className="select-control"
          value={verdict}
          onChange={(e) => {
            setPage(1);
            setVerdict(e.target.value as ComplianceVerdict | '');
          }}
        >
          <option value="">All Verdicts</option>
          <option value="PASSED">PASSED</option>
          <option value="FLAGGED">FLAGGED</option>
          <option value="NEEDS_REVIEW">NEEDS_REVIEW</option>
          <option value="INCONCLUSIVE">INCONCLUSIVE</option>
        </select>
        <select
          aria-label="Filter by execution status"
          className="select-control"
          value={executionStatus}
          onChange={(e) => {
            setPage(1);
            setExecutionStatus(e.target.value as AuditExecutionStatus | '');
          }}
        >
          <option value="">All Execution States</option>
          <option value="COMPLETED">COMPLETED</option>
          <option value="PARTIAL">PARTIAL</option>
          <option value="FAILED">FAILED</option>
          <option value="QUEUED">QUEUED</option>
          <option value="RUNNING">RUNNING</option>
          <option value="RETRY_WAIT">RETRY_WAIT</option>
          <option value="CANCELLED">CANCELLED</option>
        </select>
        <select
          aria-label="Filter by policy version"
          className="select-control"
          value={policyVersionId}
          onChange={(e) => {
            setPage(1);
            setPolicyVersionId(e.target.value);
          }}
        >
          <option value="">All Policy Versions</option>
          {policyVersionOptions.map((opt) => (
            <option key={opt.id} value={opt.id}>
              {opt.label}
            </option>
          ))}
        </select>
        {hasFilters && (
          <button type="button" className="btn btn-sm" onClick={clearFilters}>
            Clear filters
          </button>
        )}
      </div>

      {auditsState.error && (
        <div style={{ marginBottom: 16 }}>
          <ErrorBanner
            title="Failed to load audits"
            error={auditsState.error}
            details={auditsState.errorDetails}
            recoveryHint={auditsState.recoveryHint}
            onRetry={auditsState.reload}
          />
        </div>
      )}

      <div className="card" style={{ overflow: 'hidden' }}>
        {auditsState.loading && items.length === 0 ? (
          <div className="panel-body" style={{ paddingTop: 18, display: 'flex', flexDirection: 'column', gap: 10 }}>
            {Array.from({ length: 6 }, (_, i) => (
              <div key={i} className="skeleton-block" style={{ width: '100%', height: 34 }} />
            ))}
          </div>
        ) : !auditsState.error && items.length === 0 ? (
          <div className="empty-state">
            <div>{hasFilters ? 'No audit runs matched the selected filters.' : 'No audit runs found in this window.'}</div>
            {hasFilters ? (
              <button type="button" className="btn btn-sm" style={{ marginTop: 12 }} onClick={clearFilters}>
                Clear filters
              </button>
            ) : (
              <button type="button" className="btn btn-sm btn-primary" style={{ marginTop: 12 }} onClick={onIngestClick}>
                + Ingest Call
              </button>
            )}
          </div>
        ) : items.length > 0 ? (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Audit ID</th>
                  <th>Call ID</th>
                  <th>Execution</th>
                  <th>Verdict</th>
                  <th>Coverage</th>
                  <th>Policy Version</th>
                  <th>Executed At</th>
                </tr>
              </thead>
              <tbody>
                {items.map((item) => (
                  <tr
                    key={item.id}
                    className="clickable-row"
                    tabIndex={0}
                    onClick={() => onOpenAudit(item.id)}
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
                      <span className="mono">{shortId(item.callId, 'CALL')}</span>
                    </td>
                    <td>
                      <ExecutionBadge status={item.executionStatus} />
                    </td>
                    <td>
                      <VerdictBadge verdict={item.verdict} />
                    </td>
                    <td className="tabular">
                      {item.mandatoryChecksCovered}/{item.mandatoryChecksTotal} ({item.coveragePercent.toFixed(0)}%)
                    </td>
                    <td style={{ color: 'var(--text-secondary)' }}>
                      {item.policyVersion.policy.key} v{item.policyVersion.version}
                    </td>
                    <td style={{ color: 'var(--text-secondary)' }}>
                      {formatDateTime(item.completedAt ?? item.createdAt)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}

        {pagination && pagination.totalPages > 1 && (
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '12px 16px', borderTop: '1px solid var(--border-subtle)', fontSize: 12.5, color: 'var(--text-secondary)' }}>
            <span>
              Page {pagination.page} of {pagination.totalPages} ({pagination.total} audits)
            </span>
            <div style={{ display: 'flex', gap: 8 }}>
              <button type="button" className="btn btn-sm" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
                Previous
              </button>
              <button
                type="button"
                className="btn btn-sm"
                disabled={page >= pagination.totalPages}
                onClick={() => setPage((p) => p + 1)}
              >
                Next
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
