import React, { useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { ApiClientError } from '../api/client';
import { fetchReviews, submitReviewDecision } from '../api/endpoints';
import { useAsyncResource } from '../hooks/useAsyncResource';
import type { ComplianceVerdict, ReviewDecisionType, ReviewQueueItem } from '../types/api';
import { formatDateTime, shortId } from '../utils/format';
import { ErrorBanner } from '../components/ErrorBanner';
import { PageHeader } from '../components/PageHeader';
import { ExecutionBadge, VerdictBadge } from '../components/VerdictBadge';

interface ReviewsPageProps {
  onOpenAudit: (auditId: string) => void;
  onDecisionRecorded: () => void;
  refreshSignal: number;
}

export function ReviewsPage({ onOpenAudit, onDecisionRecorded, refreshSignal }: ReviewsPageProps) {
  const [page, setPage] = useState(1);
  const [includeReviewed, setIncludeReviewed] = useState(false);
  const [verdictFilter, setVerdictFilter] = useState<ComplianceVerdict | ''>('');
  const [selected, setSelected] = useState<ReviewQueueItem | null>(null);
  const [reviewerId, setReviewerId] = useState('reviewer-console');
  const [decision, setDecision] = useState<ReviewDecisionType>('CONFIRM');
  const [rationale, setRationale] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<{ message: string; details?: string; recovery?: string } | null>(null);
  const [submitOk, setSubmitOk] = useState<string | null>(null);

  const reviewsState = useAsyncResource(
    (signal) =>
      fetchReviews(
        {
          page,
          pageSize: 20,
          includeReviewed,
          ...(verdictFilter ? { verdict: verdictFilter } : {}),
        },
        signal,
      ),
    [page, includeReviewed, verdictFilter, refreshSignal],
  );

  const items = reviewsState.data?.items ?? [];
  const pagination = reviewsState.data?.pagination;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selected || submitting) return;
    setSubmitError(null);
    setSubmitOk(null);

    if (reviewerId.trim().length === 0) {
      setSubmitError({ message: 'Reviewer ID is required.', recovery: 'Enter a reviewer identifier and submit again.' });
      return;
    }
    if (rationale.trim().length < 3) {
      setSubmitError({ message: 'Rationale must be at least 3 characters.', recovery: 'Provide reasoning before submitting.' });
      return;
    }

    setSubmitting(true);
    try {
      const latestDecisionId = selected.reviewDecisions[0]?.id;
      await submitReviewDecision(selected.id, {
        reviewerId: reviewerId.trim(),
        decision,
        rationale: rationale.trim(),
        ...(latestDecisionId ? { supersedesDecisionId: latestDecisionId } : {}),
      });
      setSubmitOk(`Recorded ${decision} for ${shortId(selected.id, 'AUD')}. Original automated verdict remains preserved.`);
      setRationale('');
      reviewsState.reload();
      onDecisionRecorded();
    } catch (err) {
      if (err instanceof ApiClientError) {
        setSubmitError({
          message: `${err.code}: ${err.message}`,
          details: err.requestId ? `Request ID: ${err.requestId}` : undefined,
          recovery: err.recoveryHint,
        });
      } else {
        setSubmitError({
          message: err instanceof Error ? err.message : 'Failed to record review decision.',
          recovery: 'The decision was not saved. Check connectivity and retry.',
        });
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div>
      <PageHeader
        title="Human Reviews"
        subtitle="Audit runs requiring human decision (original automated verdicts remain immutable)"
        extraActions={
          <button type="button" className="btn" onClick={reviewsState.reload} disabled={reviewsState.refreshing}>
            <RefreshCw size={14} /> {reviewsState.refreshing ? 'Refreshing...' : 'Refresh'}
          </button>
        }
      />

      <div className="card" style={{ padding: '14px 16px', marginBottom: 16, display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'center' }}>
        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 7, fontSize: 13, cursor: 'pointer' }}>
          <input
            type="checkbox"
            checked={includeReviewed}
            onChange={(e) => {
              setPage(1);
              setIncludeReviewed(e.target.checked);
            }}
          />
          <span>Include already reviewed runs</span>
        </label>
        <select
          aria-label="Filter review queue by verdict"
          className="select-control"
          value={verdictFilter}
          onChange={(e) => {
            setPage(1);
            setVerdictFilter(e.target.value as ComplianceVerdict | '');
          }}
        >
          <option value="">Default (NEEDS_REVIEW & INCONCLUSIVE)</option>
          <option value="NEEDS_REVIEW">NEEDS_REVIEW</option>
          <option value="INCONCLUSIVE">INCONCLUSIVE</option>
          <option value="FLAGGED">FLAGGED</option>
          <option value="PASSED">PASSED</option>
        </select>
      </div>

      {reviewsState.error && (
        <div style={{ marginBottom: 16 }}>
          <ErrorBanner
            title="Failed to load review queue"
            error={reviewsState.error}
            details={reviewsState.errorDetails}
            recoveryHint={reviewsState.recoveryHint}
            onRetry={reviewsState.reload}
          />
        </div>
      )}

      <div className="bottom-grid" style={{ alignItems: 'start' }}>
        <section className="card" style={{ overflow: 'hidden' }}>
          <div className="panel-header">
            <h2 className="panel-title">Review Queue ({pagination?.total ?? items.length})</h2>
          </div>
          {reviewsState.loading && items.length === 0 ? (
            <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {Array.from({ length: 4 }, (_, i) => (
                <div key={i} className="skeleton-block" style={{ width: '100%', height: 34 }} />
              ))}
            </div>
          ) : !reviewsState.error && items.length === 0 ? (
            <div className="empty-state">
              {includeReviewed
                ? 'No audit runs matched the selected verdict filter.'
                : 'No unreviewed NEEDS_REVIEW or INCONCLUSIVE audits are waiting.'}
            </div>
          ) : items.length > 0 ? (
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Audit ID</th>
                    <th>Execution</th>
                    <th>Verdict</th>
                    <th>Coverage</th>
                    <th>Decisions</th>
                    <th>Completed</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((item) => {
                    const active = selected?.id === item.id;
                    return (
                      <tr
                        key={item.id}
                        className="clickable-row"
                        tabIndex={0}
                        style={{ background: active ? 'var(--accent-tint)' : undefined }}
                        onClick={() => {
                          setSelected(item);
                          setSubmitError(null);
                          setSubmitOk(null);
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            setSelected(item);
                            setSubmitError(null);
                            setSubmitOk(null);
                          }
                        }}
                      >
                        <td>
                          <span className="mono id-link">{shortId(item.id, 'AUD')}</span>
                        </td>
                        <td><ExecutionBadge status={item.executionStatus} /></td>
                        <td><VerdictBadge verdict={item.verdict} /></td>
                        <td className="tabular">{item.mandatoryChecksCovered}/{item.mandatoryChecksTotal}</td>
                        <td className="tabular">{item._count.reviewDecisions}</td>
                        <td style={{ color: 'var(--text-secondary)' }}>{formatDateTime(item.completedAt ?? item.createdAt)}</td>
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
                Page {pagination.page} of {pagination.totalPages} ({pagination.total} items)
              </span>
              <div style={{ display: 'flex', gap: 8 }}>
                <button type="button" className="btn btn-sm" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
                  Previous
                </button>
                <button type="button" className="btn btn-sm" disabled={page >= pagination.totalPages} onClick={() => setPage((p) => p + 1)}>
                  Next
                </button>
              </div>
            </div>
          )}
        </section>

        <section className="card">
          <div className="panel-header">
            <h2 className="panel-title">Record Decision</h2>
            {selected && (
              <button type="button" className="btn btn-sm" onClick={() => onOpenAudit(selected.id)}>
                Inspect Audit
              </button>
            )}
          </div>
          <div className="panel-body">
            {!selected ? (
              <div style={{ fontSize: 13, color: 'var(--text-secondary)' }}>
                Select an audit from the queue to record a human review decision.
              </div>
            ) : (
              <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                {submitError && (
                  <ErrorBanner
                    title="Review submission failed"
                    error={submitError.message}
                    details={submitError.details}
                    recoveryHint={submitError.recovery}
                    onRetry={reviewsState.reload}
                  />
                )}
                {submitOk && (
                  <div className="alert-box alert-success" role="status" aria-live="polite">
                    {submitOk}
                  </div>
                )}

                <div style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
                  Reviewing <span className="mono" style={{ color: 'var(--text-primary)', fontWeight: 600 }}>{shortId(selected.id, 'AUD')}</span> · Automated Verdict: <VerdictBadge verdict={selected.verdict} />
                </div>

                {selected.reviewDecisions[0] && (
                  <div style={{ padding: '8px 10px', borderRadius: 8, background: 'var(--bg-surface-secondary)', border: '1px solid var(--border)', fontSize: 12 }}>
                    <strong>Latest Decision ({selected.reviewDecisions[0].decision}):</strong> {selected.reviewDecisions[0].rationale}
                    <div style={{ color: 'var(--text-muted)', marginTop: 2 }}>
                      Submitting will supersede decision {shortId(selected.reviewDecisions[0].id, 'REV')}.
                    </div>
                  </div>
                )}

                <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12.5, fontWeight: 500 }}>
                  Reviewer ID
                  <input
                    className="input-control"
                    value={reviewerId}
                    maxLength={200}
                    onChange={(e) => {
                      setSubmitError(null);
                      setSubmitOk(null);
                      setReviewerId(e.target.value);
                    }}
                    required
                  />
                </label>

                <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12.5, fontWeight: 500 }}>
                  Decision
                  <select
                    className="select-control"
                    value={decision}
                    onChange={(e) => {
                      setSubmitError(null);
                      setSubmitOk(null);
                      setDecision(e.target.value as ReviewDecisionType);
                    }}
                  >
                    <option value="CONFIRM">CONFIRM</option>
                    <option value="OVERRIDE_PASS">OVERRIDE_PASS</option>
                    <option value="OVERRIDE_FLAG">OVERRIDE_FLAG</option>
                    <option value="ESCALATE">ESCALATE</option>
                  </select>
                </label>

                <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12.5, fontWeight: 500 }}>
                  Rationale (min 3 chars)
                  <textarea
                    className="textarea-control"
                    rows={3}
                    value={rationale}
                    maxLength={5000}
                    onChange={(e) => {
                      setSubmitError(null);
                      setSubmitOk(null);
                      setRationale(e.target.value);
                    }}
                    required
                    minLength={3}
                    placeholder="Document evidence and reasoning..."
                  />
                </label>

                <button type="submit" className="btn btn-primary" disabled={submitting}>
                  {submitting ? 'Recording...' : 'Submit Review Decision'}
                </button>
              </form>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
