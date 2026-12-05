import { useEffect, useState } from 'react';
import { RefreshCw, Search, X } from 'lucide-react';
import { ApiClientError } from '../api/client';
import { fetchCallDetail, fetchCalls } from '../api/endpoints';
import { useAsyncResource } from '../hooks/useAsyncResource';
import type { CallDetailResponse, CallStatus, ComplianceVerdict, MetricsWindow } from '../types/api';
import { formatDateTime, shortId, windowBoundsIso } from '../utils/format';
import { ErrorBanner } from '../components/ErrorBanner';
import { PageHeader } from '../components/PageHeader';
import { CallStatusBadge, ExecutionBadge, VerdictBadge } from '../components/VerdictBadge';

interface CallsPageProps {
  windowValue: MetricsWindow;
  onWindowChange: (value: MetricsWindow) => void;
  onIngestClick: () => void;
  onOpenAudit: (auditId: string) => void;
  refreshSignal: number;
}

export function CallsPage({
  windowValue,
  onWindowChange,
  onIngestClick,
  onOpenAudit,
  refreshSignal,
}: CallsPageProps) {
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState<CallStatus | ''>('');
  const [verdict, setVerdict] = useState<ComplianceVerdict | ''>('');
  const [sourceReferenceInput, setSourceReferenceInput] = useState('');
  const [debouncedRef, setDebouncedRef] = useState('');
  const [selectedCall, setSelectedCall] = useState<CallDetailResponse['call'] | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);

  useEffect(() => {
    const t = window.setTimeout(() => {
      setPage(1);
      setDebouncedRef(sourceReferenceInput.trim());
    }, 250);
    return () => window.clearTimeout(t);
  }, [sourceReferenceInput]);

  useEffect(() => {
    if (!selectedCall && !detailLoading && !detailError) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setSelectedCall(null);
        setDetailError(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selectedCall, detailLoading, detailError]);

  const callsState = useAsyncResource(
    (signal) => {
      const bounds = windowBoundsIso(windowValue);
      return fetchCalls(
        {
          page,
          pageSize: 15,
          ...(status ? { status } : {}),
          ...(verdict ? { verdict } : {}),
          ...(debouncedRef ? { sourceReference: debouncedRef } : {}),
          ...(bounds.after ? { receivedAfter: bounds.after } : {}),
          ...(bounds.before ? { receivedBefore: bounds.before } : {}),
        },
        signal,
      );
    },
    [page, status, verdict, debouncedRef, windowValue, refreshSignal],
  );

  const openCallDrawer = async (id: string) => {
    setDetailLoading(true);
    setDetailError(null);
    try {
      const res = await fetchCallDetail(id);
      setSelectedCall(res.call);
    } catch (err) {
      if (err instanceof ApiClientError) {
        setDetailError(`${err.code}: ${err.message}${err.requestId ? ` [${err.requestId}]` : ''}`);
      } else {
        setDetailError(err instanceof Error ? err.message : 'Failed to load call detail.');
      }
    } finally {
      setDetailLoading(false);
    }
  };

  const hasFilters = status !== '' || verdict !== '' || sourceReferenceInput.trim() !== '';
  const clearFilters = () => {
    setPage(1);
    setStatus('');
    setVerdict('');
    setSourceReferenceInput('');
    setDebouncedRef('');
  };

  const items = callsState.data?.items ?? [];
  const pagination = callsState.data?.pagination;

  return (
    <div>
      <PageHeader
        title="Calls"
        subtitle="Ingested call records, transcript hashes, and linked audit runs"
        windowValue={windowValue}
        onWindowChange={(w) => {
          setPage(1);
          onWindowChange(w);
        }}
        onIngestClick={onIngestClick}
        extraActions={
          <button type="button" className="btn" onClick={callsState.reload} disabled={callsState.refreshing}>
            <RefreshCw size={14} /> {callsState.refreshing ? 'Refreshing...' : 'Refresh'}
          </button>
        }
      />

      <div className="card" style={{ padding: '14px 16px', marginBottom: 16, display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
        <div style={{ position: 'relative', flex: '1 1 220px' }}>
          <Search size={14} style={{ position: 'absolute', left: 11, top: 11, color: 'var(--text-muted)' }} />
          <input
            aria-label="Filter calls by exact sourceReference"
            className="input-control"
            style={{ width: '100%', paddingLeft: 32 }}
            placeholder="Exact sourceReference filter..."
            value={sourceReferenceInput}
            onChange={(e) => setSourceReferenceInput(e.target.value)}
          />
        </div>
        <select
          aria-label="Filter by ingestion status"
          className="select-control"
          value={status}
          onChange={(e) => {
            setPage(1);
            setStatus(e.target.value as CallStatus | '');
          }}
        >
          <option value="">All Ingestion Statuses</option>
          <option value="PERSISTED">PERSISTED</option>
          <option value="VALIDATED">VALIDATED</option>
          <option value="RECEIVED">RECEIVED</option>
          <option value="REJECTED">REJECTED</option>
        </select>
        <select
          aria-label="Filter by audit verdict"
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
        {hasFilters && (
          <button type="button" className="btn btn-sm" onClick={clearFilters}>
            Clear filters
          </button>
        )}
      </div>

      {callsState.error && (
        <div style={{ marginBottom: 16 }}>
          <ErrorBanner
            title="Failed to load calls"
            error={callsState.error}
            details={callsState.errorDetails}
            recoveryHint={callsState.recoveryHint}
            onRetry={callsState.reload}
          />
        </div>
      )}

      <div className="card" style={{ overflow: 'hidden' }}>
        {callsState.loading && items.length === 0 ? (
          <div className="panel-body" style={{ paddingTop: 18, display: 'flex', flexDirection: 'column', gap: 10 }}>
            {Array.from({ length: 6 }, (_, i) => (
              <div key={i} className="skeleton-block" style={{ width: '100%', height: 34 }} />
            ))}
          </div>
        ) : !callsState.error && items.length === 0 ? (
          <div className="empty-state">
            <div>{hasFilters ? 'No calls matched the active filters.' : 'No calls have been ingested yet.'}</div>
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
                  <th>Call ID</th>
                  <th>Source Reference</th>
                  <th>Ingestion Status</th>
                  <th>Received At</th>
                  <th>Latest Audit</th>
                  <th>Verdict</th>
                </tr>
              </thead>
              <tbody>
                {items.map((call) => {
                  const latest = call.auditRuns[0];
                  return (
                    <tr
                      key={call.id}
                      className="clickable-row"
                      tabIndex={0}
                      onClick={() => void openCallDrawer(call.id)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          void openCallDrawer(call.id);
                        }
                      }}
                    >
                      <td>
                        <span className="mono id-link">{shortId(call.id, 'CALL')}</span>
                      </td>
                      <td>{call.sourceReference ?? <span style={{ color: 'var(--text-muted)' }}>—</span>}</td>
                      <td>
                        <CallStatusBadge status={call.status} />
                      </td>
                      <td style={{ color: 'var(--text-secondary)' }}>{formatDateTime(call.receivedAt)}</td>
                      <td>
                        {latest ? (
                          <button
                            type="button"
                            className="btn btn-sm"
                            onClick={(e) => {
                              e.stopPropagation();
                              onOpenAudit(latest.id);
                            }}
                          >
                            <span className="mono">{shortId(latest.id, 'AUD')}</span>
                          </button>
                        ) : (
                          '—'
                        )}
                      </td>
                      <td>
                        {latest ? (
                          <div style={{ display: 'inline-flex', gap: 6, flexWrap: 'wrap' }}>
                            <VerdictBadge verdict={latest.verdict} />
                            {latest.executionStatus !== 'COMPLETED' && (
                              <ExecutionBadge status={latest.executionStatus} />
                            )}
                          </div>
                        ) : (
                          '—'
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : null}

        {pagination && pagination.totalPages > 1 && (
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '12px 16px', borderTop: '1px solid var(--border-subtle)', fontSize: 12.5, color: 'var(--text-secondary)' }}>
            <span>
              Page {pagination.page} of {pagination.totalPages} ({pagination.total} calls)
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

      {(selectedCall || detailLoading || detailError) && (
        <div
          className="drawer-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="Call and transcript detail"
          onClick={() => {
            setSelectedCall(null);
            setDetailError(null);
          }}
        >
          <div className="drawer-card" onClick={(e) => e.stopPropagation()}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
              <h2 style={{ margin: 0, fontSize: 16, fontWeight: 600 }}>Call & Transcript Detail</h2>
              <button
                type="button"
                className="btn btn-sm"
                aria-label="Close call detail drawer"
                onClick={() => {
                  setSelectedCall(null);
                  setDetailError(null);
                }}
              >
                <X size={15} />
              </button>
            </div>
            {detailLoading && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div className="skeleton-block" style={{ width: '100%', height: 76 }} />
                <div className="skeleton-block" style={{ width: '100%', height: 64 }} />
                <div className="skeleton-block" style={{ width: '100%', height: 64 }} />
              </div>
            )}
            {detailError && <ErrorBanner title="Could not load call" error={detailError} />}
            {selectedCall && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
                <div className="card" style={{ padding: 14, background: 'var(--bg-surface-secondary)' }}>
                  <div className="mono" style={{ fontSize: 12, color: 'var(--text-secondary)' }}>ID: {selectedCall.id}</div>
                  <div className="mono" style={{ fontSize: 11.5, color: 'var(--text-muted)', marginTop: 3 }}>
                    Idempotency Key: {selectedCall.idempotencyKey}
                  </div>
                  <div style={{ display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                    <CallStatusBadge status={selectedCall.status} />
                    <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                      Received {formatDateTime(selectedCall.receivedAt)}
                    </span>
                  </div>
                  <div className="mono" style={{ fontSize: 11.5, color: 'var(--text-muted)', marginTop: 8, wordBreak: 'break-all' }}>
                    Transcript SHA-256: {selectedCall.transcriptHash}
                  </div>
                </div>

                <div>
                  <h3 style={{ margin: '0 0 8px', fontSize: 13.5, fontWeight: 600 }}>Metadata</h3>
                  <pre
                    className="mono"
                    style={{
                      margin: 0,
                      padding: 10,
                      borderRadius: 8,
                      border: '1px solid var(--border)',
                      background: 'var(--bg-surface-secondary)',
                      fontSize: 11.5,
                      overflowX: 'auto',
                    }}
                  >
                    {JSON.stringify(selectedCall.metadata, null, 2)}
                  </pre>
                </div>

                <div>
                  <h3 style={{ margin: '0 0 8px', fontSize: 13.5, fontWeight: 600 }}>Stored Transcript</h3>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    {selectedCall.transcript.turns.map((turn) => (
                      <div
                        key={turn.index}
                        style={{
                          padding: '10px 12px',
                          borderRadius: 10,
                          border: '1px solid var(--border)',
                          background: turn.speaker === 'AGENT' ? '#FFFFFF' : 'var(--bg-surface-secondary)',
                        }}
                      >
                        <div style={{ fontSize: 11, fontWeight: 600, color: turn.speaker === 'AGENT' ? 'var(--accent)' : 'var(--text-secondary)', marginBottom: 3 }}>
                          #{turn.index} · {turn.speaker}
                        </div>
                        <div style={{ fontSize: 13, color: 'var(--text-primary)' }}>{turn.text}</div>
                      </div>
                    ))}
                  </div>
                </div>

                <div>
                  <h3 style={{ margin: '0 0 8px', fontSize: 13.5, fontWeight: 600 }}>
                    Audit Runs ({selectedCall.auditRuns.length})
                  </h3>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    {selectedCall.auditRuns.map((run) => (
                      <div
                        key={run.id}
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          padding: '10px 12px',
                          border: '1px solid var(--border)',
                          borderRadius: 10,
                          gap: 8,
                          flexWrap: 'wrap',
                        }}
                      >
                        <div>
                          <div className="mono" style={{ fontSize: 12.5, fontWeight: 600 }}>
                            {shortId(run.id, 'AUD')}
                          </div>
                          <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                            {run.policyVersion.policy.key} v{run.policyVersion.version} · {run._count.findings} findings
                          </div>
                        </div>
                        <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                          <ExecutionBadge status={run.executionStatus} />
                          <VerdictBadge verdict={run.verdict} />
                          <button type="button" className="btn btn-sm" onClick={() => onOpenAudit(run.id)}>
                            Inspect
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
