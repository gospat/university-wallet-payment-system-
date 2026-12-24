import React from 'react';
import { Link } from 'react-router-dom';
import { ChevronRight } from 'lucide-react';
import { cn } from '../../lib/cn';

export interface Crumb {
  label: React.ReactNode;
  to?: string;
}

export const Breadcrumb: React.FC<{ items: Crumb[]; className?: string }> = ({
  items,
  className,
}) => {
  if (!items.length) return null;
  return (
    <nav aria-label="Breadcrumb" className={cn('flex items-center gap-1.5 text-caption', className)}>
      <ol className="flex flex-wrap items-center gap-1.5">
        {items.map((c, i) => {
          const last = i === items.length - 1;
          return (
            <li key={i} className="flex items-center gap-1.5">
              {c.to && !last ? (
                <Link to={c.to} className="text-ink-500 transition-colors hover:text-brand-600">
                  {c.label}
                </Link>
              ) : (
                <span className={cn(last ? 'font-medium text-ink-700' : 'text-ink-500')}>
                  {c.label}
                </span>
              )}
              {!last && <ChevronRight className="h-3.5 w-3.5 text-ink-400" aria-hidden="true" />}
            </li>
          );
        })}
      </ol>
    </nav>
  );
};

export interface PageHeaderProps {
  breadcrumb?: Crumb[];
  title: React.ReactNode;
  description?: React.ReactNode;
  actions?: React.ReactNode;
  tabs?: React.ReactNode;
  className?: string;
}

/** Reusable page header: breadcrumb → title → description → actions (+ tabs). */
export const PageHeader: React.FC<PageHeaderProps> = ({
  breadcrumb,
  title,
  description,
  actions,
  tabs,
  className,
}) => (
  <header className={cn('space-y-4', className)}>
    <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
      <div className="min-w-0 space-y-1.5">
        {breadcrumb && breadcrumb.length > 0 && <Breadcrumb items={breadcrumb} />}
        <h1 className="text-page-title text-ink-900">{title}</h1>
        {description && <p className="max-w-2xl text-body-sm text-ink-500">{description}</p>}
      </div>
      {actions && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
    </div>
    {tabs && <div className="-mb-px">{tabs}</div>}
  </header>
);

export default PageHeader;
