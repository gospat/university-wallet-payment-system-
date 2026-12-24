import React from 'react';
import { Info, CheckCircle2, AlertTriangle, XCircle } from 'lucide-react';
import { cn } from '../../lib/cn';

export type AlertTone = 'info' | 'success' | 'warning' | 'danger';

const TONES: Record<AlertTone, string> = {
  info: 'bg-info-soft text-info border-info-line',
  success: 'bg-success-soft text-success border-success-line',
  warning: 'bg-warning-soft text-warning border-warning-line',
  danger: 'bg-danger-soft text-danger border-danger-line',
};

/**
 * Icons are constructed at render time (not module scope) so importing this
 * component never dereferences an icon binding the environment has not provided.
 */
function toneIcon(tone: AlertTone): React.ReactNode {
  const cls = 'h-4.5 w-4.5';
  switch (tone) {
    case 'success':
      return <CheckCircle2 className={cls} aria-hidden="true" />;
    case 'warning':
      return <AlertTriangle className={cls} aria-hidden="true" />;
    case 'danger':
      return <XCircle className={cls} aria-hidden="true" />;
    default:
      return <Info className={cls} aria-hidden="true" />;
  }
}

export interface AlertProps extends Omit<React.HTMLAttributes<HTMLDivElement>, 'title'> {
  tone?: AlertTone;
  title?: React.ReactNode;
  icon?: React.ReactNode;
  action?: React.ReactNode;
}

export const Alert: React.FC<AlertProps> = ({
  tone = 'info',
  title,
  icon,
  action,
  className,
  children,
  ...rest
}) => {
  const t = TONES[tone];
  return (
    <div
      data-tone={tone}
      role={tone === 'danger' ? 'alert' : 'status'}
      className={cn('flex items-start gap-3 rounded-control border px-3.5 py-3', t, className)}
      {...rest}
    >
      <span className="mt-0.5 shrink-0">{icon ?? toneIcon(tone)}</span>
      <div className="min-w-0 flex-1 space-y-0.5">
        {title && <p className="text-body font-semibold">{title}</p>}
        {children && <div className="text-body-sm opacity-90">{children}</div>}
      </div>
      {action && <div className="shrink-0">{action}</div>}
    </div>
  );
};
