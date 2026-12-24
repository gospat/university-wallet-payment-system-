import React from 'react';
import { Link } from 'react-router-dom';
import UniversityLogo from './ui/UniversityLogo';

type PortalNavbarProps = {
  brand: string;
  userText: string;
  onLogout: () => void;
  tabs?: Array<{ label: string; active: boolean; onClick?: () => void; to?: string; }>;
};

const PortalNavbar: React.FC<PortalNavbarProps> = ({ brand, userText, onLogout, tabs }) => {
  return (
    <nav className="bg-surface border-b border-line-200">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="flex flex-col md:flex-row md:items-center md:justify-between md:h-20 gap-0 md:gap-4 pt-3 md:pt-0">
          <div className="flex items-center h-14 md:h-20 shrink-0 min-w-0">
            <Link to="/student/dashboard" className="flex items-center gap-3 min-w-0">
              <UniversityLogo size="sm" />
              <span className="text-lg font-bold text-[var(--brand-primary,#0e74cc)] truncate">
                {brand}
              </span>
            </Link>
          </div>
          {tabs && tabs.length > 0 && (
            <div className="flex items-center gap-1 overflow-x-auto -mx-4 px-4 md:mx-0 md:px-0 pb-2 md:pb-0">
              {tabs.map((t) => {
                const base =
                  'inline-flex items-center px-4 py-2 text-sm font-medium rounded-control whitespace-nowrap';
                const cls = t.active
                  ? `${base} bg-brand-50 text-brand-700 border border-brand-200`
                  : `${base} text-ink-600 hover:bg-surface-muted hover:text-ink-900`;
                if (t.to) {
                  return (
                    <Link key={t.label} to={t.to} className={cls}>{t.label}</Link>
                  );
                }
                return (
                  <button key={t.label} onClick={t.onClick} className={cls} type="button">
                    {t.label}
                  </button>
                );
              })}
            </div>
          )}
          <div className="hidden md:flex items-center gap-4 h-16 shrink-0">
            <span className="text-ink-700 font-medium truncate max-w-[16rem]">{userText}</span>
            <button
              onClick={onLogout}
              className="text-sm text-danger hover:opacity-80 font-medium"
            >
              Logout
            </button>
          </div>
          <div className="md:hidden flex items-center justify-between pb-3">
            <span className="text-ink-700 font-medium truncate max-w-[70%]">{userText}</span>
            <button
              onClick={onLogout}
              className="text-sm text-danger hover:opacity-80 font-medium"
            >
              Logout
            </button>
          </div>
        </div>
      </div>
    </nav>
  );
};

export default PortalNavbar;
