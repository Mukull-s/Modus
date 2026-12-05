import { Calendar, Plus } from 'lucide-react';
import type { MetricsWindow } from '../types/api';

interface PageHeaderProps {
  title: string;
  subtitle: string;
  windowValue?: MetricsWindow;
  onWindowChange?: (value: MetricsWindow) => void;
  onIngestClick?: () => void;
  extraActions?: React.ReactNode;
}

export function PageHeader({
  title,
  subtitle,
  windowValue,
  onWindowChange,
  onIngestClick,
  extraActions,
}: PageHeaderProps) {
  return (
    <header className="page-header">
      <div>
        <h1 className="page-title">{title}</h1>
        <p className="page-subtitle">{subtitle}</p>
      </div>
      <div className="header-controls">
        {extraActions}
        {windowValue && onWindowChange && (
          <label className="date-select-wrap" aria-label="Date range">
            <Calendar size={15} strokeWidth={1.8} />
            <select
              value={windowValue}
              onChange={(e) => onWindowChange(e.target.value as MetricsWindow)}
            >
              <option value="24h">Last 24 hours</option>
              <option value="7d">Last 7 days</option>
              <option value="30d">Last 30 days</option>
              <option value="all">All time</option>
            </select>
          </label>
        )}
        {onIngestClick && (
          <button type="button" className="btn btn-primary" onClick={onIngestClick}>
            <Plus size={15} strokeWidth={2.2} />
            <span>Ingest Call</span>
          </button>
        )}
      </div>
    </header>
  );
}
