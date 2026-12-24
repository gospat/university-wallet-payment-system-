import React from 'react';
import { Loader2, Inbox, AlertTriangle } from 'lucide-react';
import { cn } from '../../lib/cn';

/* ------------------------------- Spinner --------------------------------- */
export const Spinner: React.FC<{ className?: string; label?: string }> = ({
  className,
  label = 'Loading',
}) => (
  <Loader2 className={cn('h-5 w-5 animate-spin text-brand-500', className)} aria-label={label} />
);

/* ------------------------------- Skeleton -------------------------------- */
export const Skeleton: React.FC<React.HTMLAttributes<HTMLDivElement>> = ({
  className,
  ...rest
}) => (
  <div
    className={cn('animate-pulse rounded-control bg-line-100', className)}
    aria-hidden="true"
    {...rest}
  />
);

export const TableSkeleton: React.FC<{ rows?: number; cols?: number }> = ({
  rows = 6,
  cols = 5,
}) => (
  <div className="space-y-2 p-4" aria-busy="true" aria-label="Loading data">
    {Array.from({ length: rows }).map((_, r) => (
      <div key={r} className="flex items-center gap-4">
        {Array.from({ length: cols }).map((__, c) => (
          <Skeleton key={c} className={cn('h-4', c === 0 ? 'w-40' : 'flex-1')} />
        ))}
      </div>
    ))}
  </div>
);

/* ------------------------------ EmptyState ------------------------------- */
export interface EmptyStateProps {
  icon?: React.ReactNode;
  title: React.ReactNode;
  description?: React.ReactNode;
  action?: React.ReactNode;
  className?: string;
}

export const EmptyState: React.FC<EmptyStateProps> = ({
  icon,
  title,
  description,
  action,
  className,
}) => (
  <div
    className={cn(
      'flex flex-col items-center justify-center gap-3 px-6 py-12 text-center',
      className,
    )}
  >
    <div className="flex h-12 w-12 items-center justify-center rounded-full bg-line-100 text-ink-400">
      {icon ?? <Inbox className="h-6 w-6" aria-hidden="true" />}
    </div>
    <div className="space-y-1">
      <p className="text-card-title text-ink-900">{title}</p>
      {description && (
        <p className="mx-auto max-w-sm text-body-sm text-ink-500">{description}</p>
      )}
    </div>
    {action && <div className="mt-1">{action}</div>}
  </div>
);

/* ------------------------------ ErrorState ------------------------------- */
export const ErrorState: React.FC<EmptyStateProps> = ({
  title,
  description,
  action,
  className,
}) => (
  <EmptyState
    className={cn('text-danger', className)}
    icon={<AlertTriangle className="h-6 w-6 text-danger" aria-hidden="true" />}
    title={title}
    description={description}
    action={action}
  />
);
