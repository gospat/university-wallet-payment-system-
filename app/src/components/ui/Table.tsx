import React from 'react';
import { cn } from '../../lib/cn';

/** Scroll + elevation wrapper for data tables. */
export const TableWrap: React.FC<React.HTMLAttributes<HTMLDivElement>> = ({
  className,
  children,
  ...rest
}) => (
  <div
    className={cn(
      'relative overflow-hidden rounded-card border border-line-200 bg-surface shadow-card',
      className,
    )}
    {...rest}
  >
    <div className="overflow-x-auto">{children}</div>
  </div>
);

export const Table: React.FC<React.TableHTMLAttributes<HTMLTableElement>> = ({
  className,
  ...rest
}) => <table className={cn('min-w-full text-table', className)} {...rest} />;

export const THead: React.FC<React.HTMLAttributes<HTMLTableSectionElement>> = ({
  className,
  ...rest
}) => <thead className={cn('bg-surface-muted', className)} {...rest} />;

export const TBody: React.FC<React.HTMLAttributes<HTMLTableSectionElement>> = ({
  className,
  ...rest
}) => <tbody className={cn('divide-y divide-line-100', className)} {...rest} />;

export const TR: React.FC<React.HTMLAttributes<HTMLTableRowElement>> = ({
  className,
  ...rest
}) => (
  <tr
    className={cn('transition-colors duration-[var(--dur-micro)] hover:bg-surface-muted', className)}
    {...rest}
  />
);

export const TH: React.FC<React.ThHTMLAttributes<HTMLTableCellElement>> = ({
  className,
  ...rest
}) => (
  <th
    scope="col"
    className={cn(
      'whitespace-nowrap px-4 py-3 text-left text-badge font-semibold uppercase tracking-wide text-ink-500',
      className,
    )}
    {...rest}
  />
);

export const TD: React.FC<React.TdHTMLAttributes<HTMLTableCellElement>> = ({
  className,
  ...rest
}) => <td className={cn('px-4 py-3 align-middle text-ink-700', className)} {...rest} />;
