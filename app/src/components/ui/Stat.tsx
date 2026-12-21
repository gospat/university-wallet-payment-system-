import React from 'react';
import { cn } from '../../lib/cn';

export interface StatProps {
  label: React.ReactNode;
  value: React.ReactNode;
  hint?: React.ReactNode;
  icon?: React.ReactNode;
  tone?: 'neutral' | 'brand' | 'success' | 'warning' | 'danger' | 'gold';
  className?: string;
}

const TONE_ICON: Record<NonNullable<StatProps['tone']>, string> = {
  neutral: 'bg-line-100 text-ink-500',
  brand: 'bg-brand-50 text-brand-600',
  success: 'bg-success-soft text-success',
  warning: 'bg-warning-soft text-warning',
  danger: 'bg-danger-soft text-danger',
  gold: 'bg-gold-50 text-gold-600',
};

/** Compact metric tile for dashboards. */
export const Stat: React.FC<StatProps> = ({
  label,
  value,
  hint,
  icon,
  tone = 'neutral',
  className,
}) => (
  <div className={cn('rounded-card border border-line-200 bg-surface p-4 shadow-card', className)}>
    <div className="flex items-start justify-between gap-3">
      <p className="text-body-sm font-medium text-ink-500">{label}</p>
      {icon && (
        <span
          className={cn(
            'flex h-8 w-8 shrink-0 items-center justify-center rounded-control',
            TONE_ICON[tone],
          )}
        >
          {icon}
        </span>
      )}
    </div>
    <p className="mt-2 text-page-title font-semibold tabular-nums text-ink-900">{value}</p>
    {hint && <p className="mt-1 text-caption text-ink-500">{hint}</p>}
  </div>
);

export default Stat;
