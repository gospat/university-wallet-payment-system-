import React from 'react';
import { cn } from '../../lib/cn';

export interface TabItem {
  id: string;
  label: React.ReactNode;
  count?: number;
  disabled?: boolean;
}

export interface TabsProps {
  items: TabItem[];
  value: string;
  onChange: (id: string) => void;
  variant?: 'underline' | 'pill';
  className?: string;
}

/** Accessible tab bar (roving selection via buttons; arrow keys supported). */
export const Tabs: React.FC<TabsProps> = ({
  items,
  value,
  onChange,
  variant = 'underline',
  className,
}) => {
  const onKeyDown = (e: React.KeyboardEvent, idx: number) => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    e.preventDefault();
    const dir = e.key === 'ArrowRight' ? 1 : -1;
    const next = items[(idx + dir + items.length) % items.length];
    if (next && !next.disabled) onChange(next.id);
  };

  return (
    <div
      role="tablist"
      className={cn(
        'flex items-center gap-1 overflow-x-auto',
        variant === 'underline' && 'border-b border-line-200',
        variant === 'pill' && 'rounded-control bg-surface-muted p-1',
        className,
      )}
    >
      {items.map((it, idx) => {
        const active = it.id === value;
        return (
          <button
            key={it.id}
            role="tab"
            type="button"
            aria-selected={active}
            disabled={it.disabled}
            tabIndex={active ? 0 : -1}
            onClick={() => !it.disabled && onChange(it.id)}
            onKeyDown={(e) => onKeyDown(e, idx)}
            className={cn(
              'inline-flex shrink-0 items-center gap-2 whitespace-nowrap text-body font-medium ' +
                'transition-colors duration-[var(--dur-micro)] disabled:opacity-40 disabled:cursor-not-allowed',
              variant === 'underline' &&
                cn(
                  '-mb-px border-b-2 px-3.5 py-2.5',
                  active
                    ? 'border-brand-500 text-brand-700'
                    : 'border-transparent text-ink-500 hover:text-ink-700',
                ),
              variant === 'pill' &&
                cn(
                  'rounded-control px-3.5 py-1.5',
                  active ? 'bg-surface text-brand-700 shadow-card' : 'text-ink-500 hover:text-ink-700',
                ),
            )}
          >
            {it.label}
            {typeof it.count === 'number' && (
              <span
                className={cn(
                  'rounded-badge px-1.5 py-0.5 text-badge',
                  active ? 'bg-brand-50 text-brand-700' : 'bg-line-100 text-ink-500',
                )}
              >
                {it.count}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
};

export default Tabs;
