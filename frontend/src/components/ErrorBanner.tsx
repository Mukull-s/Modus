import { RefreshCw } from 'lucide-react';

interface ErrorBannerProps {
  title?: string;
  error: string;
  details?: string;
  recoveryHint?: string;
  onRetry?: () => void;
}

export function ErrorBanner({
  title = 'Unable to load data',
  error,
  details,
  recoveryHint,
  onRetry,
}: ErrorBannerProps) {
  return (
    <div className="alert-box alert-error error-banner-row" role="alert" aria-live="polite">
      <div style={{ flex: '1 1 240px' }}>
        <div style={{ fontWeight: 600 }}>{title}</div>
        <div style={{ marginTop: 2 }}>{error}</div>
        {recoveryHint && <div style={{ marginTop: 4, fontSize: 12.5 }}>{recoveryHint}</div>}
        {details && (
          <div className="mono" style={{ marginTop: 4, fontSize: 11.5, opacity: 0.85 }}>
            {details}
          </div>
        )}
      </div>
      {onRetry && (
        <button type="button" className="btn btn-sm" onClick={onRetry} style={{ flexShrink: 0 }}>
          <RefreshCw size={13} /> Retry
        </button>
      )}
    </div>
  );
}
