import React, { useEffect, useId, useRef } from 'react';
import { X } from 'lucide-react';
import { cn } from '../lib/cn';

type ModalSize = 'sm' | 'md' | 'lg' | 'xl' | 'full';

const SIZE_CLASSES: Record<ModalSize, string> = {
  sm: 'max-w-sm',
  md: 'max-w-md',
  lg: 'max-w-2xl',
  xl: 'max-w-4xl',
  full: 'max-w-5xl',
};

const FOCUSABLE =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

interface ModalProps {
  isOpen: boolean;
  onClose: () => void;
  title?: string;
  description?: React.ReactNode;
  children: React.ReactNode;
  footer?: React.ReactNode;
  size?: ModalSize;
}

/**
 * Shared modal. Behaviour contract preserved from the previous implementation
 * (open-focus fires only on the false→true transition, Escape closes,
 * focus is restored on close); adds a focus trap, background scroll lock and a
 * non-abrupt enter transition.
 */
const Modal: React.FC<ModalProps> = ({
  isOpen,
  onClose,
  title,
  description,
  children,
  footer,
  size = 'md',
}) => {
  const titleId = useId();
  const descId = useId();
  const panelRef = useRef<HTMLDivElement | null>(null);
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const lastActiveRef = useRef<HTMLElement | null>(null);
  const didOpenRef = useRef(false);

  // Open-focus: fire ONLY on the false → true transition of isOpen.
  useEffect(() => {
    if (!isOpen) {
      didOpenRef.current = false;
      return;
    }
    if (didOpenRef.current) return;
    didOpenRef.current = true;
    lastActiveRef.current = document.activeElement as HTMLElement | null;
    requestAnimationFrame(() => {
      const dialogEl = panelRef.current;
      const firstInput = dialogEl?.querySelector<HTMLElement>(FOCUSABLE);
      if (firstInput && typeof firstInput.focus === 'function') {
        firstInput.focus({ preventScroll: true });
      } else {
        closeBtnRef.current?.focus?.();
      }
    });
  }, [isOpen]);

  // Close-restore: fire ONLY on the true → false transition of isOpen.
  useEffect(() => {
    if (isOpen) return;
    return () => {
      if (didOpenRef.current) {
        didOpenRef.current = false;
        requestAnimationFrame(() => {
          lastActiveRef.current?.focus?.();
          lastActiveRef.current = null;
        });
      }
    };
  }, [isOpen]);

  // Escape to close + Tab focus trap + background scroll lock.
  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
        return;
      }
      if (e.key !== 'Tab') return;
      const nodes = panelRef.current?.querySelectorAll<HTMLElement>(FOCUSABLE);
      if (!nodes || nodes.length === 0) return;
      const list = Array.from(nodes).filter((n) => n.offsetParent !== null);
      if (list.length === 0) return;
      const first = list[0];
      const last = list[list.length - 1];
      const active = document.activeElement as HTMLElement | null;
      if (e.shiftKey && active === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      document.body.style.overflow = prevOverflow;
    };
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  return (
    <div
      role="presentation"
      className="ds-fade-in fixed inset-0 flex items-end justify-center bg-ink-900/50 backdrop-blur-[2px] p-0 sm:items-center sm:p-4"
      style={{ zIndex: 'var(--z-modal)' }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={title ? titleId : undefined}
        aria-describedby={description ? descId : undefined}
        className={cn(
          'ds-scale-in relative flex max-h-[92vh] w-full flex-col overflow-hidden bg-surface shadow-modal',
          'rounded-t-panel sm:rounded-panel',
          SIZE_CLASSES[size],
        )}
      >
        {title !== undefined && title !== null ? (
          <div className="flex shrink-0 items-start justify-between gap-4 border-b border-line-100 px-5 py-4">
            <div className="min-w-0">
              <h3 id={titleId} className="text-section text-ink-900">{title}</h3>
              {description && (
                <p id={descId} className="mt-0.5 text-body-sm text-ink-500">{description}</p>
              )}
            </div>
            <button
              onClick={onClose}
              ref={closeBtnRef}
              aria-label="Close dialog"
              className="-mr-1 shrink-0 rounded-control p-2 text-ink-400 transition-colors duration-[var(--dur-micro)] hover:bg-line-100 hover:text-ink-600"
            >
              <X className="h-5 w-5" />
            </button>
          </div>
        ) : (
          <button
            onClick={onClose}
            ref={closeBtnRef}
            aria-label="Close dialog"
            className="absolute right-4 top-4 rounded-control p-2 text-ink-400 transition-colors hover:bg-line-100 hover:text-ink-600"
          >
            <X className="h-5 w-5" />
          </button>
        )}

        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-5">{children}</div>

        {footer && (
          <div className="flex shrink-0 items-center justify-end gap-3 border-t border-line-100 bg-surface-muted px-5 py-3.5">
            {footer}
          </div>
        )}
      </div>
    </div>
  );
};

export default Modal;
export { Modal };
