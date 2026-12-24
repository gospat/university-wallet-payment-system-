import React from 'react';
import { cn } from '../../lib/cn';

export type BadgeTone =
  | 'neutral'
  | 'brand'
  | 'success'
  | 'warning'
  | 'danger'
  | 'info'
  | 'gold';

const TONES: Record<BadgeTone, string> = {
  neutral: 'bg-line-100 text-ink-600 ring-line-200',
  brand: 'bg-brand-50 text-brand-700 ring-brand-100',
  success: 'bg-success-soft text-success ring-success-line',
  warning: 'bg-warning-soft text-warning ring-warning-line',
  danger: 'bg-danger-soft text-danger ring-danger-line',
  info: 'bg-info-soft text-info ring-info-line',
  gold: 'bg-gold-50 text-gold-600 ring-gold-100',
};

export function badgeClasses(tone: BadgeTone = 'neutral', className?: string): string {
  return cn(
    'inline-flex items-center gap-1 rounded-badge px-2 py-0.5 text-badge uppercase ' +
      'tracking-wide ring-1 ring-inset',
    TONES[tone],
    className,
  );
}

export interface BadgeProps extends React.HTMLAttributes<HTMLSpanElement> {
  tone?: BadgeTone;
  dot?: boolean;
}

export const Badge: React.FC<BadgeProps> = ({
  tone = 'neutral',
  dot = false,
  className,
  children,
  ...rest
}) => (
  <span className={badgeClasses(tone, className)} {...rest}>
    {dot && <span className="h-1.5 w-1.5 rounded-full bg-current opacity-70" aria-hidden="true" />}
    {children}
  </span>
);

/**
 * Financial/entity status → semantic tone. Status semantics are presentation
 * only; the underlying status strings are unchanged.
 */
const STATUS_TONE: Record<string, BadgeTone> = {
  PAID: 'success',
  SUCCESS: 'success',
  SUCCESSFUL: 'success',
  COMPLETED: 'success',
  ACTIVE: 'success',
  RESOLVED: 'success',
  HEALTHY: 'success',
  PARTIALLY_PAID: 'warning',
  PENDING: 'warning',
  PENDING_REVIEW: 'warning',
  UNPAID: 'neutral',
  DRAFT: 'neutral',
  INACTIVE: 'neutral',
  OVERDUE: 'danger',
  FAILED: 'danger',
  ERROR: 'danger',
  EXCEPTION: 'danger',
  REJECTED: 'danger',
  CANCELLED: 'neutral',
  CANCELED: 'neutral',
  REFUNDED: 'info',
  REVERSED: 'info',
  PROCESSING: 'info',
};

export function statusTone(status?: string | null): BadgeTone {
  if (!status) return 'neutral';
  return STATUS_TONE[String(status).toUpperCase()] ?? 'neutral';
}

export interface StatusBadgeProps extends Omit<BadgeProps, 'tone' | 'children'> {
  status?: string | null;
  label?: string;
}

export const StatusBadge: React.FC<StatusBadgeProps> = ({ status, label, ...rest }) => (
  <Badge tone={statusTone(status)} {...rest}>
    {label ?? status ?? 'UNKNOWN'}
  </Badge>
);
