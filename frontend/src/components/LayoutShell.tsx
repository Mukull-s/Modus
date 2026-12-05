import React, { useEffect, useState } from 'react';
import {
  Activity,
  ClipboardCheck,
  FileText,
  LayoutGrid,
  Menu,
  PhoneCall,
  ShieldCheck,
  X,
} from 'lucide-react';
import type { HealthResponse } from '../types/api';

export type NavRoute = 'overview' | 'calls' | 'audits' | 'reviews' | 'policies' | 'health';

interface LayoutShellProps {
  activeNav: NavRoute;
  onNavigate: (route: NavRoute) => void;
  health: HealthResponse | null;
  healthError?: string | null;
  pendingReviewsCount?: number;
  children: React.ReactNode;
}

const NAV_ITEMS: Array<{ id: NavRoute; label: string; icon: React.ComponentType<{ size?: number; strokeWidth?: number }> }> = [
  { id: 'overview', label: 'Overview', icon: LayoutGrid },
  { id: 'calls', label: 'Calls', icon: PhoneCall },
  { id: 'audits', label: 'Audits', icon: ClipboardCheck },
  { id: 'reviews', label: 'Reviews', icon: ShieldCheck },
  { id: 'policies', label: 'Policies', icon: FileText },
  { id: 'health', label: 'Health', icon: Activity },
];

const LOWER_CONTOUR_LINES = Array.from({ length: 42 }, (_, i) => {
  const offset = i * 4.5;
  const y0 = 920 - offset;
  const y1 = 680 - offset * 0.96;
  const y2 = 960 - offset * 1.02;
  const y3 = 650 - offset * 0.92;
  const y4 = 480 - offset * 0.88;
  return `M-120 ${y0} C 240 ${y1}, 520 ${y2}, 860 ${y3} C 1140 ${y4}, 1340 ${y4 - 90}, 1560 ${y4 - 160}`;
});

const UPPER_CONTOUR_LINES = Array.from({ length: 36 }, (_, i) => {
  const offset = i * 4.2;
  const xShift = offset * 1.05;
  return `M${620 + xShift} -80 C ${760 + xShift} 120, ${980 + xShift * 0.8} 240, ${1220 + xShift * 0.6} 180 C ${1380 + xShift * 0.4} 140, 1500 ${210 + offset * 0.7}, 1620 ${260 + offset * 0.8}`;
});

const MID_CONTOUR_LINES = Array.from({ length: 28 }, (_, i) => {
  const offset = i * 4.4;
  return `M-100 ${360 + offset} C 160 ${240 + offset * 0.92}, 360 ${420 + offset * 0.96}, 620 ${310 + offset * 0.88} C 820 ${220 + offset * 0.82}, 980 ${150 + offset * 0.75}, 1180 ${190 + offset * 0.78}`;
});

export function LayoutShell({
  activeNav,
  onNavigate,
  health,
  healthError,
  pendingReviewsCount,
  children,
}: LayoutShellProps) {
  const [mobileOpen, setMobileOpen] = useState(false);

  const systemSummary = (() => {
    if (healthError || !health) {
      return { dotClass: 'unknown', text: healthError ? 'API unreachable' : 'Checking status...' };
    }
    if (!health.checks.database.ok || !health.checks.redis.ok || health.status === 'degraded') {
      return { dotClass: 'err', text: 'Core dependency degraded' };
    }
    if (!health.checks.worker.ok) {
      return { dotClass: 'warn', text: 'Worker heartbeat unavailable' };
    }
    return { dotClass: 'ok', text: 'All systems operational' };
  })();

  const handleNav = (route: NavRoute) => {
    onNavigate(route);
    setMobileOpen(false);
  };

  useEffect(() => {
    if (!mobileOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMobileOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [mobileOpen]);

  return (
    <div className="app-shell">
      {/* Layered flowing contour ribbons + soft lavender wave washes matching reference texture */}
      <svg
        className="backdrop-contours"
        viewBox="0 0 1440 900"
        preserveAspectRatio="none"
        aria-hidden="true"
      >
        <defs>
          <linearGradient id="waveWashA" x1="0" y1="1" x2="1" y2="0">
            <stop offset="0%" stopColor="#E6DDFB" stopOpacity="0.48" />
            <stop offset="55%" stopColor="#EFEAFC" stopOpacity="0.26" />
            <stop offset="100%" stopColor="#F7F5FA" stopOpacity="0" />
          </linearGradient>
          <linearGradient id="waveWashB" x1="0.2" y1="0" x2="1" y2="0.8">
            <stop offset="0%" stopColor="#EAE2FC" stopOpacity="0.34" />
            <stop offset="100%" stopColor="#F7F5FA" stopOpacity="0" />
          </linearGradient>
        </defs>

        <path
          d="M-120 920 C 240 680, 520 960, 860 650 C 1140 480, 1340 390, 1560 320 L 1560 980 L -120 980 Z"
          fill="url(#waveWashA)"
        />
        <path
          d="M620 -80 C 760 120, 980 240, 1220 180 C 1380 140, 1500 210, 1620 260 L 1620 -80 Z"
          fill="url(#waveWashB)"
        />

        <g fill="none" stroke="#8565E0" strokeWidth="0.75">
          {LOWER_CONTOUR_LINES.map((d, idx) => (
            <path key={`lc-${idx}`} d={d} opacity={0.18 - idx * 0.0022} />
          ))}
          {UPPER_CONTOUR_LINES.map((d, idx) => (
            <path key={`uc-${idx}`} d={d} opacity={0.16 - idx * 0.002} />
          ))}
          {MID_CONTOUR_LINES.map((d, idx) => (
            <path key={`mc-${idx}`} d={d} opacity={0.12 - idx * 0.002} />
          ))}
        </g>
      </svg>
      <div className="backdrop-grain" aria-hidden="true" />

      <aside className={`sidebar ${mobileOpen ? 'open' : ''}`} aria-label="Primary navigation">
        <div>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <a
              href="/"
              className="brand"
              onClick={(e) => {
                e.preventDefault();
                handleNav('overview');
              }}
            >
              <span className="brand-mark" aria-hidden="true">
                <svg width="28" height="28" viewBox="0 0 28 28" fill="none">
                  <path
                    d="M14 3.2L24.2 21.8H18.8L14 13.1L9.2 21.8H3.8L14 3.2Z"
                    fill="url(#modusGrad)"
                  />
                  <path d="M14 14.5L17.4 21.8H10.6L14 14.5Z" fill="#B59DF8" />
                  <defs>
                    <linearGradient id="modusGrad" x1="4" y1="3" x2="24" y2="22" gradientUnits="userSpaceOnUse">
                      <stop stopColor="#7C56EE" />
                      <stop offset="1" stopColor="#5635C4" />
                    </linearGradient>
                  </defs>
                </svg>
              </span>
              <span>
                <div className="brand-name">Modus</div>
                <div className="brand-sub">AI Voice Audit</div>
              </span>
            </a>
            {mobileOpen && (
              <button
                type="button"
                className="btn btn-sm"
                aria-label="Close navigation"
                onClick={() => setMobileOpen(false)}
                style={{ marginBottom: 16 }}
              >
                <X size={15} />
              </button>
            )}
          </div>

          <nav className="nav-list">
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const isActive = activeNav === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  className={`nav-item ${isActive ? 'active' : ''}`}
                  onClick={() => handleNav(item.id)}
                  aria-current={isActive ? 'page' : undefined}
                >
                  <span className="nav-item-left">
                    <Icon size={16} strokeWidth={1.8} />
                    <span>{item.label}</span>
                  </span>
                  {item.id === 'reviews' && typeof pendingReviewsCount === 'number' && pendingReviewsCount > 0 && (
                    <span className="nav-badge tabular">{pendingReviewsCount}</span>
                  )}
                </button>
              );
            })}
          </nav>
        </div>

        <div className="sidebar-status-card">
          <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-primary)', marginBottom: 4 }}>
            System Status
          </div>
          <div className="sidebar-status-row">
            <span className={`status-dot ${systemSummary.dotClass}`} />
            <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>{systemSummary.text}</span>
          </div>
        </div>
      </aside>

      {mobileOpen && (
        <div
          aria-hidden="true"
          onClick={() => setMobileOpen(false)}
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(23,23,43,0.18)',
            zIndex: 15,
          }}
        />
      )}

      <main className="main-region">
        <div className="main-inner">
          <div className="mobile-topbar">
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => setMobileOpen(true)}
              aria-label="Open navigation"
            >
              <Menu size={16} />
              <span>Menu</span>
            </button>
            <span style={{ fontWeight: 600, fontSize: 14 }}>Modus · AI Voice Audit</span>
          </div>
          {children}
        </div>
      </main>
    </div>
  );
}
