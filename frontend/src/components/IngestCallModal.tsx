import React, { useEffect, useRef, useState } from 'react';
import { Plus, RotateCcw, Trash2, X } from 'lucide-react';
import { ApiClientError } from '../api/client';
import { ingestCall } from '../api/endpoints';
import type { IngestCallResponse } from '../types/api';

interface IngestCallModalProps {
  open: boolean;
  onClose: () => void;
  onIngested: (result: IngestCallResponse) => void;
  onOpenAudit: (auditId: string) => void;
}

interface TurnDraft {
  speaker: string;
  text: string;
}

function generateIdempotencyKey(): string {
  return `ui-call-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

const DEFAULT_TURNS: TurnDraft[] = [
  { speaker: 'AGENT', text: 'Hello, this call may be recorded for quality and training purposes. How can I help?' },
  { speaker: 'CUSTOMER', text: 'I am checking the status of my loan application.' },
  { speaker: 'AGENT', text: 'I can check your documents and explain next steps, though I cannot promise an outcome.' },
];

const POLICY_KEY_REGEX = /^[a-z][a-z0-9._-]*$/;

export function IngestCallModal({ open, onClose, onIngested, onOpenAudit }: IngestCallModalProps) {
  const [idempotencyKey, setIdempotencyKey] = useState(generateIdempotencyKey);
  const [source, setSource] = useState('dashboard');
  const [sourceReference, setSourceReference] = useState('');
  const [policyKey, setPolicyKey] = useState('');
  const [metadataText, setMetadataText] = useState('{"consent": true}');
  const [turns, setTurns] = useState<TurnDraft[]>(DEFAULT_TURNS);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<IngestCallResponse | null>(null);
  const firstInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) return;
    firstInputRef.current?.focus();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !submitting) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, submitting, onClose]);

  if (!open) return null;

  const clearFeedback = () => {
    setError(null);
    setResult(null);
  };

  const resetForm = () => {
    setIdempotencyKey(generateIdempotencyKey());
    setSource('dashboard');
    setSourceReference('');
    setPolicyKey('');
    setMetadataText('{"consent": true}');
    setTurns(DEFAULT_TURNS);
    clearFeedback();
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    clearFeedback();

    const trimmedKey = idempotencyKey.trim();
    if (trimmedKey.length < 8 || trimmedKey.length > 200) {
      setError('Idempotency key must be between 8 and 200 characters. No request was sent.');
      return;
    }

    const trimmedPolicyKey = policyKey.trim();
    if (trimmedPolicyKey && (trimmedPolicyKey.length < 3 || trimmedPolicyKey.length > 100 || !POLICY_KEY_REGEX.test(trimmedPolicyKey))) {
      setError('Policy key must be 3–100 lower-case characters matching [a-z][a-z0-9._-]*. No request was sent.');
      return;
    }

    let parsedMeta: Record<string, unknown> = {};
    if (metadataText.trim()) {
      try {
        const parsed = JSON.parse(metadataText);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          setError('Metadata must be a JSON object (e.g. {"consent": true}). No request was sent.');
          return;
        }
        parsedMeta = parsed as Record<string, unknown>;
      } catch {
        setError('Metadata is not valid JSON. Fix syntax and retry.');
        return;
      }
    }

    const cleanedTurns = turns
      .map((t) => ({ speaker: t.speaker.trim(), text: t.text.trim() }))
      .filter((t) => t.speaker.length > 0 && t.text.length > 0);
    if (cleanedTurns.length === 0) {
      setError('At least one non-empty transcript turn is required. No request was sent.');
      return;
    }

    setSubmitting(true);
    try {
      const response = await ingestCall(
        {
          ...(source.trim() ? { source: source.trim() } : {}),
          ...(sourceReference.trim() ? { sourceReference: sourceReference.trim() } : {}),
          ...(trimmedPolicyKey ? { policyKey: trimmedPolicyKey } : {}),
          metadata: parsedMeta,
          transcript: { turns: cleanedTurns },
        },
        trimmedKey,
      );
      setResult(response);
      onIngested(response);
    } catch (err) {
      if (err instanceof ApiClientError) {
        const detailMsg = err.details?.map((d) => `${d.path ? `${d.path}: ` : ''}${d.message}`).join('; ');
        setError(
          `${err.code}: ${err.message}${detailMsg ? ` (${detailMsg})` : ''}${
            err.recoveryHint ? ` — ${err.recoveryHint}` : ''
          }${err.requestId ? ` [Request ID: ${err.requestId}]` : ''}`,
        );
      } else {
        setError(err instanceof Error ? err.message : 'Ingestion request failed.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="ingest-modal-title"
      onClick={() => {
        if (!submitting) onClose();
      }}
    >
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '16px 20px',
            borderBottom: '1px solid var(--border)',
          }}
        >
          <div>
            <h2 id="ingest-modal-title" style={{ margin: 0, fontSize: 16, fontWeight: 600 }}>
              Ingest Call Transcript
            </h2>
            <div style={{ fontSize: 12.5, color: 'var(--text-secondary)', marginTop: 2 }}>
              Submits directly to <code className="mono">POST /api/v1/calls</code> with idempotency protection.
            </div>
          </div>
          <button
            type="button"
            className="btn btn-sm"
            onClick={onClose}
            disabled={submitting}
            aria-label="Close modal"
          >
            <X size={15} />
          </button>
        </div>

        <form onSubmit={handleSubmit} style={{ padding: '18px 20px', display: 'flex', flexDirection: 'column', gap: 14 }}>
          {error && (
            <div className="alert-box alert-error" role="alert" aria-live="polite">
              {error}
            </div>
          )}
          {result && (
            <div
              className="alert-box alert-success"
              role="status"
              aria-live="polite"
              style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}
            >
              <div>
                <strong>
                  {result.idempotentReplay
                    ? 'Idempotent Replay (200) — Original Call Returned'
                    : 'Call Persisted & Audit Queued (201)'}
                </strong>
                <div className="mono" style={{ fontSize: 12, marginTop: 2 }}>
                  Call {result.call.id} · Status {result.call.status} · Audit {result.auditRuns[0]?.id ?? '—'} (
                  {result.auditRuns[0]?.executionStatus})
                </div>
              </div>
              {result.auditRuns[0]?.id && (
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  onClick={() => {
                    onOpenAudit(result.auditRuns[0]!.id);
                    onClose();
                  }}
                >
                  Open Audit
                </button>
              )}
            </div>
          )}

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12 }}>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12.5, fontWeight: 500 }}>
              Idempotency Key (8–200 chars)
              <div style={{ display: 'flex', gap: 6 }}>
                <input
                  ref={firstInputRef}
                  className="input-control mono"
                  style={{ flex: 1, minWidth: 0 }}
                  value={idempotencyKey}
                  onChange={(e) => {
                    clearFeedback();
                    setIdempotencyKey(e.target.value);
                  }}
                  required
                  minLength={8}
                  maxLength={200}
                />
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    clearFeedback();
                    setIdempotencyKey(generateIdempotencyKey());
                  }}
                  title="Generate a fresh idempotency key"
                >
                  New
                </button>
              </div>
            </label>

            <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12.5, fontWeight: 500 }}>
              Source Reference (optional)
              <input
                className="input-control"
                value={sourceReference}
                maxLength={500}
                onChange={(e) => {
                  clearFeedback();
                  setSourceReference(e.target.value);
                }}
                placeholder="e.g. call-ext-1042"
              />
            </label>

            <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12.5, fontWeight: 500 }}>
              Source (optional)
              <input
                className="input-control"
                value={source}
                maxLength={100}
                onChange={(e) => {
                  clearFeedback();
                  setSource(e.target.value);
                }}
                placeholder="dashboard"
              />
            </label>

            <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12.5, fontWeight: 500 }}>
              Policy Key (optional, defaults to active)
              <input
                className="input-control mono"
                value={policyKey}
                maxLength={100}
                onChange={(e) => {
                  clearFeedback();
                  setPolicyKey(e.target.value);
                }}
                placeholder="modus.voice-safety.baseline"
              />
            </label>
          </div>

          <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12.5, fontWeight: 500 }}>
            Metadata (JSON object)
            <textarea
              className="textarea-control mono"
              rows={2}
              value={metadataText}
              onChange={(e) => {
                clearFeedback();
                setMetadataText(e.target.value);
              }}
            />
          </label>

          <div>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
              <span style={{ fontSize: 12.5, fontWeight: 600 }}>Transcript Turns</span>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => {
                  clearFeedback();
                  setTurns((prev) => [
                    ...prev,
                    { speaker: prev.length % 2 === 0 ? 'AGENT' : 'CUSTOMER', text: '' },
                  ]);
                }}
              >
                <Plus size={13} /> Add Turn
              </button>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {turns.map((turn, idx) => (
                <div key={idx} style={{ display: 'flex', gap: 8, alignItems: 'flex-start' }}>
                  <select
                    aria-label={`Turn ${idx + 1} speaker`}
                    className="select-control"
                    style={{ width: 124, flexShrink: 0 }}
                    value={turn.speaker}
                    onChange={(e) => {
                      clearFeedback();
                      setTurns((prev) => prev.map((item, i) => (i === idx ? { ...item, speaker: e.target.value } : item)));
                    }}
                  >
                    <option value="AGENT">AGENT</option>
                    <option value="CUSTOMER">CUSTOMER</option>
                    <option value="SYSTEM">SYSTEM</option>
                  </select>
                  <input
                    aria-label={`Turn ${idx + 1} text`}
                    className="input-control"
                    style={{ flex: 1, minWidth: 0 }}
                    value={turn.text}
                    maxLength={50000}
                    placeholder={`Turn ${idx + 1} utterance...`}
                    onChange={(e) => {
                      clearFeedback();
                      setTurns((prev) => prev.map((item, i) => (i === idx ? { ...item, text: e.target.value } : item)));
                    }}
                  />
                  {turns.length > 1 && (
                    <button
                      type="button"
                      className="btn btn-sm"
                      aria-label={`Remove turn ${idx + 1}`}
                      onClick={() => {
                        clearFeedback();
                        setTurns((prev) => prev.filter((_, i) => i !== idx));
                      }}
                      style={{ height: 36 }}
                    >
                      <Trash2 size={14} color="var(--text-secondary)" />
                    </button>
                  )}
                </div>
              ))}
            </div>
          </div>

          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, paddingTop: 6, borderTop: '1px solid var(--border-subtle)', flexWrap: 'wrap' }}>
            <button type="button" className="btn btn-sm" onClick={resetForm} disabled={submitting}>
              <RotateCcw size={13} /> Reset Form
            </button>
            <div style={{ display: 'flex', gap: 10 }}>
              <button type="button" className="btn" onClick={onClose} disabled={submitting}>
                Close
              </button>
              <button type="submit" className="btn btn-primary" disabled={submitting}>
                {submitting ? 'Submitting...' : 'Submit Call'}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
