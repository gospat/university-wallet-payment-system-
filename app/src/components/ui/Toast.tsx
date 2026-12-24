import React, { createContext, useCallback, useContext, useMemo, useRef, useState } from 'react';
import { CheckCircle2, AlertTriangle, XCircle, Info, X } from 'lucide-react';
import { cn } from '../../lib/cn';

export type ToastTone = 'success' | 'error' | 'warning' | 'info';

export interface ToastInput {
  title: React.ReactNode;
  description?: React.ReactNode;
  tone?: ToastTone;
  duration?: number;
}

interface ToastRecord extends ToastInput {
  id: number;
}

interface ToastApi {
  push: (t: ToastInput) => void;
  success: (title: React.ReactNode, description?: React.ReactNode) => void;
  error: (title: React.ReactNode, description?: React.ReactNode) => void;
  warning: (title: React.ReactNode, description?: React.ReactNode) => void;
  info: (title: React.ReactNode, description?: React.ReactNode) => void;
}

const ToastContext = createContext<ToastApi | null>(null);

const TONE_META: Record<ToastTone, { accent: string }> = {
  success: { accent: 'border-l-success' },
  error: { accent: 'border-l-danger' },
  warning: { accent: 'border-l-warning' },
  info: { accent: 'border-l-info' },
};

/**
 * Icons are constructed at render time (not module scope) so importing this
 * module never dereferences an icon binding the environment has not provided.
 */
function toastIcon(tone: ToastTone): React.ReactNode {
  switch (tone) {
    case 'success':
      return <CheckCircle2 className="h-5 w-5 text-success" />;
    case 'error':
      return <XCircle className="h-5 w-5 text-danger" />;
    case 'warning':
      return <AlertTriangle className="h-5 w-5 text-warning" />;
    default:
      return <Info className="h-5 w-5 text-info" />;
  }
}

export const ToastProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [toasts, setToasts] = useState<ToastRecord[]>([]);
  const seq = useRef(0);

  const remove = useCallback((id: number) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const push = useCallback(
    (t: ToastInput) => {
      const id = ++seq.current;
      const record: ToastRecord = { id, tone: 'info', duration: 4500, ...t };
      setToasts((prev) => [...prev, record]);
      if (record.duration && record.duration > 0) {
        window.setTimeout(() => remove(id), record.duration);
      }
    },
    [remove],
  );

  const api = useMemo<ToastApi>(
    () => ({
      push,
      success: (title, description) => push({ title, description, tone: 'success' }),
      error: (title, description) => push({ title, description, tone: 'error', duration: 6500 }),
      warning: (title, description) => push({ title, description, tone: 'warning' }),
      info: (title, description) => push({ title, description, tone: 'info' }),
    }),
    [push],
  );

  return (
    <ToastContext.Provider value={api}>
      {children}
      <div
        className="pointer-events-none fixed bottom-4 right-4 flex w-[calc(100vw-2rem)] max-w-sm flex-col gap-2"
        style={{ zIndex: 'var(--z-toast)' }}
        aria-live="polite"
        aria-atomic="false"
      >
        {toasts.map((t) => {
          const tone = t.tone ?? 'info';
          return (
            <div
              key={t.id}
              role="status"
              className={cn(
                'ds-toast-in pointer-events-auto flex items-start gap-3 rounded-card border border-line-200 ' +
                  'border-l-4 bg-surface px-4 py-3 shadow-toast',
                TONE_META[tone].accent,
              )}
            >
              <span className="mt-0.5 shrink-0">{toastIcon(tone)}</span>
              <div className="min-w-0 flex-1">
                <p className="text-body font-semibold text-ink-900">{t.title}</p>
                {t.description && (
                  <p className="mt-0.5 text-body-sm text-ink-500">{t.description}</p>
                )}
              </div>
              <button
                onClick={() => remove(t.id)}
                aria-label="Dismiss notification"
                className="-mr-1 shrink-0 rounded-control p-1 text-ink-400 transition-colors hover:bg-line-100 hover:text-ink-600"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          );
        })}
      </div>
    </ToastContext.Provider>
  );
};

export function useToast(): ToastApi {
  const ctx = useContext(ToastContext);
  if (!ctx) {
    // Fail safe: no provider mounted → no-op so callers never crash.
    const noop = () => {};
    return { push: noop, success: noop, error: noop, warning: noop, info: noop };
  }
  return ctx;
}
