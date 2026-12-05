import { Cpu, Database, HardDrive, Server } from 'lucide-react';
import type { HealthResponse } from '../types/api';

interface SystemHealthCardProps {
  health: HealthResponse | null;
  loading: boolean;
  error: string | null;
}

export function SystemHealthCard({ health, loading, error }: SystemHealthCardProps) {
  const apiUp = !error && health !== null;
  const dbOk = health?.checks.database.ok ?? null;
  const redisOk = health?.checks.redis.ok ?? null;
  const workerOk = health?.checks.worker.ok ?? null;

  const overallHealthy = apiUp && dbOk === true && redisOk === true && workerOk === true;
  const overallLabel = error
    ? 'Unavailable'
    : loading && !health
      ? 'Checking'
      : overallHealthy
        ? 'Healthy'
        : 'Degraded';

  const pillClass = error
    ? 'badge-flagged'
    : overallHealthy
      ? 'badge-passed'
      : 'badge-review';

  const rows = [
    {
      name: 'API',
      icon: Server,
      state: apiUp ? 'Operational' : error ? 'Unavailable' : 'Unknown',
      dot: apiUp ? 'ok' : error ? 'err' : 'unknown',
    },
    {
      name: 'Worker',
      icon: Cpu,
      state: workerOk === null ? 'Unknown' : workerOk ? 'Operational' : 'Unavailable',
      dot: workerOk === null ? 'unknown' : workerOk ? 'ok' : 'warn',
    },
    {
      name: 'PostgreSQL',
      icon: Database,
      state: dbOk === null ? 'Unknown' : dbOk ? 'Operational' : 'Unavailable',
      dot: dbOk === null ? 'unknown' : dbOk ? 'ok' : 'err',
    },
    {
      name: 'Redis',
      icon: HardDrive,
      state: redisOk === null ? 'Unknown' : redisOk ? 'Operational' : 'Unavailable',
      dot: redisOk === null ? 'unknown' : redisOk ? 'ok' : 'err',
    },
  ];

  return (
    <section className="card">
      <div className="panel-header" style={{ paddingBottom: 8 }}>
        <h2 className="panel-title">System Health</h2>
        <span className={`badge ${pillClass}`}>{overallLabel}</span>
      </div>
      <div className="panel-body">
        {rows.map((row) => {
          const Icon = row.icon;
          return (
            <div key={row.name} className="health-row">
              <span className="health-comp">
                <Icon size={14} strokeWidth={1.8} color="var(--text-secondary)" />
                <span>{row.name}</span>
              </span>
              <span className="health-state" style={{ color: 'var(--text-secondary)' }}>
                <span className={`status-dot ${row.dot}`} />
                <span>{row.state}</span>
              </span>
            </div>
          );
        })}
      </div>
    </section>
  );
}
