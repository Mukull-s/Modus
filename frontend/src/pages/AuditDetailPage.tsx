import React, { useState } from 'react';
import { ArrowLeft, RefreshCw, RotateCcw } from 'lucide-react';
import { ApiClientError } from '../api/client';
import {
  fetchAuditDetail,
  fetchAuditFindings,
  fetchCallDetail,
  triggerAuditReplay,
} from '../api/endpoints';
import { useAsyncResource } from '../hooks/useAsyncResource';
import type { EvidenceSpan, TranscriptTurn } from '../types/api';
import { formatDateTime, shortId } from '../utils/format';
import { ErrorBanner } from '../components/ErrorBanner';
import { ExecutionBadge, SeverityBadge, VerdictBadge } from '../components/VerdictBadge';

interface AuditDetailPageProps {
  auditId: string;
  onBack: () => void;
  onOpenAudit: (id: string) => void;
  refreshSignal: number;
}

function renderTurnWithHighlights(turn: TranscriptTurn, spans: EvidenceSpan[]): React.ReactNode {
  const raw = spans
    .filter((s) => s.turnIndex === turn.index && s.startOffset >= 0 && s.endOffset > s.startOffset && s.endOffset <= turn.text.length)
    .sort((a, b) => a.startOffset - b.startOffset || a.endOffset - b.endOffset);

  if (raw.length === 0) {
    return turn.text;
  }

  // Merge overlapping spans cleanly so nested/duplicate marks never slice twice.
  const merged: Array<{ start: number; end: number; label: string }> = [];
  for (const span of raw) {
    const prev = merged[merged.length - 1];
    if (prev && span.startOffset <= prev.end) {
      prev.end = Math.max(prev.end, span.endOffset);
      prev.label = `${prev.label}, [${span.startOffset}..${span.endOffset}]`;
    } else {
      merged.push({ start: span.startOffset, end: span.endOffset, label: `UTF-16 [${span.startOffset}..${span.endOffset}]` });
    }
  }

  const parts: React.ReactNode[] = [];
  let cursor = 0;
  merged.forEach((interval, idx) => {
    if (interval.start > cursor) {
      parts.push(<span key={`plain-${idx}`}>{turn.text.slice(cursor, interval.start)}</span>);
    }
    parts.push(
      <mark key={`mark-${idx}`} className="evidence-highlight" title={interval.label}>
        {turn.text.slice(interval.start, interval.end)}
      </mark>,
    );
    cursor = interval.end;
  });
  if (cursor < turn.text.length) {
    parts.push(<span key="tail">{turn.text.slice(cursor)}</span>);
  }
  return parts;
}

export function AuditDetailPage({
  auditId,
  onBack,
  onOpenAudit,
  refreshSignal,
}: AuditDetailPageProps) {
  const [replaying, setReplaying] = useState(false);
  const [replayError, setReplayError] = useState<{ message: string; details?: string; recovery?: string } | null>(null);
  const [replayNotice, setReplayNotice] = useState<{ id: string } | null>(null);

  const bundle = useAsyncResource(async (signal) => {
    const [detail, findings] = await Promise.all([
      fetchAuditDetail(auditId, signal),
      fetchAuditFindings(auditId, { page: 1, pageSize: 100 }, signal),
    ]);
    const callDetail = await fetchCallDetail(detail.audit.callId, signal);
    return { detail, findings, callDetail };
  }, [auditId, refreshSignal]);

  const handleReplay = async () => {
    if (replaying) return;
    setReplaying(true);
    setReplayError(null);
    setReplayNotice(null);
    try {
      const res = await triggerAuditReplay(auditId);
      setReplayNotice({ id: res.replay.id });
      bundle.reload();
    } catch (err) {
      if (err instanceof ApiClientError) {
        setReplayError({
          message: `${err.code}: ${err.message}`,
          details: err.requestId ? `Request ID: ${err.requestId}` : undefined,
          recovery: err.recoveryHint,
        });
      } else {
        setReplayError({
          message: err instanceof Error ? err.message : 'Replay failed.',
          recovery: 'The original audit was not modified. Check API health and retry.',
        });
      }
    } finally {
      setReplaying(false);
    }
  };

  if (bundle.loading && !bundle.data) {
    return (
      <div>
        <button type="button" className="btn btn-sm" onClick={onBack} style={{ marginBottom: 14 }}>
          <ArrowLeft size={14} /> Back to Audits
        </button>
        <div className="kpi-grid">
          {Array.from({ length: 4 }, (_, i) => (
            <div key={i} className="card kpi-card">
              <div className="skeleton-block" style={{ width: '50%', height: 14 }} />
              <div className="skeleton-block" style={{ width: '75%', height: 24, marginTop: 8 }} />
            </div>
          ))}
        </div>
        <div className="card panel-body" style={{ paddingTop: 20, display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div className="skeleton-block" style={{ width: '100%', height: 180 }} />
        </div>
      </div>
    );
  }

  if (bundle.error || !bundle.data) {
    return (
      <div>
        <button type="button" className="btn" onClick={onBack} style={{ marginBottom: 14 }}>
          <ArrowLeft size={14} /> Back to Audits
        </button>
        <ErrorBanner
          title="Could not load audit details"
          error={bundle.error ?? 'Audit could not be loaded.'}
          details={bundle.errorDetails}
          recoveryHint={bundle.recoveryHint}
          onRetry={bundle.reload}
        />
      </div>
    );
  }

  const { detail, findings, callDetail } = bundle.data;
  const audit = detail.audit;
  const isFinal = ['COMPLETED', 'PARTIAL', 'FAILED', 'CANCELLED'].includes(audit.executionStatus);
  const allSpans = findings.items.flatMap((f) => f.evidence);

  return (
    <div>
      <div className="page-header">
        <div>
          <button type="button" className="btn btn-sm" onClick={onBack} style={{ marginBottom: 10 }}>
            <ArrowLeft size={14} /> Back to Audits
          </button>
          <h1 className="page-title" style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <span>Audit</span>
            <span className="mono" style={{ color: 'var(--accent)', fontSize: 21 }}>{shortId(audit.id, 'AUD')}</span>
          </h1>
          <p className="page-subtitle">{detail.summary}</p>
        </div>
        <div className="header-controls">
          <button type="button" className="btn" onClick={bundle.reload} disabled={bundle.refreshing}>
            <RefreshCw size={14} /> {bundle.refreshing ? 'Refreshing...' : 'Refresh'}
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={!isFinal || replaying}
            onClick={handleReplay}
            title={isFinal ? 'Queue a fresh audit run without modifying this run' : 'Only finalized runs can be replayed'}
          >
            <RotateCcw size={14} /> {replaying ? 'Queuing Replay...' : 'Replay Audit'}
          </button>
        </div>
      </div>

      {replayError && (
        <div style={{ marginBottom: 14 }}>
          <ErrorBanner
            title="Replay failed"
            error={replayError.message}
            details={replayError.details}
            recoveryHint={replayError.recovery}
          />
        </div>
      )}
      {replayNotice && (
        <div
          className="alert-box alert-success"
          role="status"
          aria-live="polite"
          style={{ marginBottom: 14, display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}
        >
          <span>Replay run queued: <code className="mono">{replayNotice.id}</code> (original run preserved immutably)</span>
          <button type="button" className="btn btn-sm btn-primary" onClick={() => onOpenAudit(replayNotice.id)}>
            Open Replay Run
          </button>
        </div>
      )}

      <div className="kpi-grid" style={{ marginBottom: 18 }}>
        <div className="card kpi-card">
          <div className="kpi-label">Execution Status</div>
          <div style={{ marginTop: 4 }}><ExecutionBadge status={audit.executionStatus} /></div>
          <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>Attempt {audit.attempt} · {formatDateTime(audit.completedAt ?? audit.createdAt)}</div>
        </div>
        <div className="card kpi-card">
          <div className="kpi-label">Compliance Verdict</div>
          <div style={{ marginTop: 4 }}><VerdictBadge verdict={audit.verdict} /></div>
          <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
            Coverage {audit.mandatoryChecksCovered}/{audit.mandatoryChecksTotal} ({audit.coveragePercent.toFixed(1)}%)
          </div>
        </div>
        <div className="card kpi-card">
          <div className="kpi-label">Policy Version</div>
          <div style={{ fontSize: 15, fontWeight: 600, marginTop: 2 }}>
            {audit.policyVersion.policy.key} v{audit.policyVersion.version}
          </div>
          <div className="mono" style={{ fontSize: 11, color: 'var(--text-muted)', wordBreak: 'break-all' }}>
            {audit.policyVersion.status} · {audit.policyVersion.contentHash.slice(0, 16)}…
          </div>
        </div>
        <div className="card kpi-card">
          <div className="kpi-label">Evaluator & Call</div>
          <div style={{ fontSize: 14, fontWeight: 600, marginTop: 2 }}>
            {audit.evaluatorName} v{audit.evaluatorVersion}
          </div>
          <div className="mono" style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
            Call {shortId(audit.callId, 'CALL')} · {audit._count.replays} replay(s)
          </div>
        </div>
      </div>

      <div className="card" style={{ padding: '14px 18px', marginBottom: 18 }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 16, justifyContent: 'space-between', alignItems: 'center' }}>
          <div>
            <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-secondary)', marginBottom: 6 }}>
              Reason Codes
            </div>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              {audit.reasonCodes.length > 0 ? (
                audit.reasonCodes.map((code) => (
                  <span key={code} className="badge badge-neutral mono">{code}</span>
                ))
              ) : (
                <span style={{ fontSize: 12.5, color: 'var(--text-muted)' }}>
                  {isFinal ? 'No reason codes recorded.' : 'Pending audit completion.'}
                </span>
              )}
            </div>
          </div>
          <div className="mono" style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
            Prompt: {audit.promptVersion} · Config: {audit.configHash.slice(0, 14)}…
            {audit.replayOf && (
              <>
                {' · '}
                <button
                  type="button"
                  onClick={() => onOpenAudit(audit.replayOf!.id)}
                  style={{ border: 'none', background: 'transparent', color: 'var(--accent)', cursor: 'pointer', padding: 0, font: 'inherit', textDecoration: 'underline' }}
                >
                  Replay of {shortId(audit.replayOf.id, 'AUD')}
                </button>
              </>
            )}
          </div>
        </div>
        {audit.failureCode && (
          <div className="alert-box alert-error" style={{ marginTop: 12 }}>
            <strong>{audit.failureCode}:</strong> {audit.failureMessage ?? 'Execution failure recorded.'}
          </div>
        )}
      </div>

      <div className="charts-grid" style={{ alignItems: 'start' }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
          <section className="card" style={{ overflow: 'hidden' }}>
            <div className="panel-header">
              <h2 className="panel-title">Check Evaluations ({audit.results.length})</h2>
            </div>
            {audit.results.length === 0 ? (
              <div className="empty-state">No per-check results persisted yet.</div>
            ) : (
              <div className="table-wrap">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Check</th>
                      <th>Mode</th>
                      <th>Severity</th>
                      <th>Status</th>
                      <th>Covered</th>
                    </tr>
                  </thead>
                  <tbody>
                    {audit.results.map((r) => (
                      <tr key={r.id}>
                        <td>
                          <div className="mono" style={{ fontWeight: 600, fontSize: 12.5 }}>{r.checkKey}</div>
                          {r.reasoning && (
                            <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 2 }}>{r.reasoning}</div>
                          )}
                        </td>
                        <td className="mono" style={{ fontSize: 11.5 }}>{r.mode}</td>
                        <td><SeverityBadge severity={r.severity} /></td>
                        <td>
                          <span
                            className={`badge ${
                              r.status === 'PASS'
                                ? 'badge-passed'
                                : r.status === 'FAIL' || r.status === 'ERROR'
                                  ? 'badge-flagged'
                                  : 'badge-review'
                            }`}
                          >
                            {r.status}
                          </span>
                        </td>
                        <td>{r.covered ? 'Yes' : 'No'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section className="card">
            <div className="panel-header">
              <h2 className="panel-title">Findings & Evidence ({findings.pagination.total})</h2>
              {findings.pagination.total > findings.items.length && (
                <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                  Showing {findings.items.length} of {findings.pagination.total}
                </span>
              )}
            </div>
            <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              {findings.items.length === 0 ? (
                <div style={{ fontSize: 13, color: 'var(--text-secondary)' }}>No confirmed findings recorded.</div>
              ) : (
                findings.items.map((finding) => (
                  <div
                    key={finding.id}
                    style={{ border: '1px solid var(--border)', borderRadius: 10, padding: '12px 14px', background: 'var(--bg-surface-secondary)' }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      <span className="mono" style={{ fontWeight: 600, fontSize: 12.5 }}>{finding.checkKey}</span>
                      <div style={{ display: 'flex', gap: 6 }}>
                        <span className="badge badge-neutral mono">{finding.source}</span>
                        <SeverityBadge severity={finding.severity} />
                      </div>
                    </div>
                    <div style={{ fontSize: 13, fontWeight: 600, marginTop: 6 }}>{finding.title}</div>
                    <div style={{ fontSize: 12.5, color: 'var(--text-secondary)', marginTop: 3 }}>{finding.description}</div>

                    {finding.evidence.length > 0 ? (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 10 }}>
                        {finding.evidence.map((ev) => (
                          <div key={ev.id} style={{ padding: '8px 10px', borderRadius: 8, background: '#FFFFFF', border: '1px solid var(--border)' }}>
                            <div style={{ fontSize: 13, fontWeight: 500 }}>
                              <mark className="evidence-highlight">{ev.excerpt}</mark>
                            </div>
                            <div className="mono" style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 4 }}>
                              Turn {ev.turnIndex} · UTF-16 [{ev.startOffset}..{ev.endOffset}] · Valid: {String(ev.valid)} · SHA-256 {ev.contentHash.slice(0, 16)}…
                            </div>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <div style={{ fontSize: 12, color: 'var(--warning)', marginTop: 8 }}>
                        Evidence unavailable: {finding.evidenceUnavailableReason ?? 'No reason recorded.'}
                      </div>
                    )}
                  </div>
                ))
              )}
            </div>
          </section>

          <section className="card">
            <div className="panel-header">
              <h2 className="panel-title">Provider Runs & Human Reviews</h2>
            </div>
            <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {audit.providerRuns.length === 0 ? (
                <div style={{ fontSize: 12.5, color: 'var(--text-muted)' }}>No semantic provider runs recorded.</div>
              ) : (
                audit.providerRuns.map((pr) => (
                  <div key={pr.id} style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12.5, borderBottom: '1px solid var(--border-subtle)', paddingBottom: 8 }}>
                    <div>
                      <strong>{pr.provider}</strong> ({pr.model}) · <span className="mono">{pr.status}</span>
                      {pr.errorMessage && <div style={{ color: 'var(--critical)', fontSize: 12 }}>{pr.errorMessage}</div>}
                    </div>
                    <div className="tabular mono" style={{ color: 'var(--text-secondary)' }}>{pr.latencyMs} ms</div>
                  </div>
                ))
              )}

              {audit.reviewDecisions.length > 0 && (
                <div style={{ marginTop: 6 }}>
                  <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-secondary)', marginBottom: 6 }}>
                    Human Review Decisions (automated verdict preserved)
                  </div>
                  {audit.reviewDecisions.map((rev) => (
                    <div key={rev.id} style={{ padding: '8px 10px', borderRadius: 8, border: '1px solid var(--border)', marginBottom: 6 }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12.5 }}>
                        <strong>{rev.decision}</strong>
                        <span style={{ color: 'var(--text-muted)' }}>{rev.reviewerId} · {formatDateTime(rev.createdAt)}</span>
                      </div>
                      <div style={{ fontSize: 12.5, color: 'var(--text-secondary)', marginTop: 3 }}>{rev.rationale}</div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </section>
        </div>

        <section className="card">
          <div className="panel-header">
            <h2 className="panel-title">Transcript Context</h2>
            <span className="mono" style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
              {callDetail.call.transcript.turns.length} turns
            </span>
          </div>
          <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {callDetail.call.transcript.turns.map((turn) => (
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
                  Turn #{turn.index} · {turn.speaker}
                </div>
                <div style={{ fontSize: 13, color: 'var(--text-primary)' }}>
                  {renderTurnWithHighlights(turn, allSpans)}
                </div>
              </div>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}
