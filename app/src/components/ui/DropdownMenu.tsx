import React, { useEffect, useRef, useState } from 'react';
import { MoreHorizontal } from 'lucide-react';
import { cn } from '../../lib/cn';

export interface MenuItem {
  id: string;
  label: React.ReactNode;
  icon?: React.ReactNode;
  onClick: () => void;
  danger?: boolean;
  disabled?: boolean;
}

export interface DropdownMenuProps {
  items: MenuItem[];
  align?: 'left' | 'right';
  triggerLabel?: string;
  trigger?: React.ReactNode;
  className?: string;
}

/** Compact overflow ("⋯") action menu used by data tables. */
export const DropdownMenu: React.FC<DropdownMenuProps> = ({
  items,
  align = 'right',
  triggerLabel = 'Row actions',
  trigger,
  className,
}) => {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!wrapRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <div ref={wrapRef} className={cn('relative inline-block text-left', className)}>
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={triggerLabel}
        onClick={() => setOpen((v) => !v)}
        className={cn(
          'inline-flex h-8 w-8 items-center justify-center rounded-control text-ink-500 ' +
            'transition-colors duration-[var(--dur-micro)] hover:bg-line-100 hover:text-ink-700',
          open && 'bg-line-100 text-ink-700',
        )}
      >
        {trigger ?? <MoreHorizontal className="h-4.5 w-4.5" />}
      </button>
      {open && (
        <div
          role="menu"
          className={cn(
            'ds-slide-down absolute z-[var(--z-drawer)] mt-1 min-w-44 overflow-hidden rounded-card ' +
              'border border-line-200 bg-surface py-1 shadow-dropdown',
            align === 'right' ? 'right-0' : 'left-0',
          )}
        >
          {items.map((it) => (
            <button
              key={it.id}
              role="menuitem"
              type="button"
              disabled={it.disabled}
              onClick={() => {
                setOpen(false);
                it.onClick();
              }}
              className={cn(
                'flex w-full items-center gap-2.5 px-3 py-2 text-left text-body-sm ' +
                  'transition-colors duration-[var(--dur-micro)] disabled:opacity-40 disabled:cursor-not-allowed',
                it.danger
                  ? 'text-danger hover:bg-danger-soft'
                  : 'text-ink-700 hover:bg-surface-muted',
              )}
            >
              {it.icon && <span className="shrink-0 text-ink-400">{it.icon}</span>}
              {it.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
};

export default DropdownMenu;
