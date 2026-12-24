import React from 'react';
import { cn } from '../../lib/cn';

const CONTROL =
  'w-full rounded-control border border-line-300 bg-white text-ink-900 ' +
  'placeholder:text-ink-400 text-body transition-[border-color,box-shadow] ' +
  'duration-[var(--dur-micro)] ease-standard ' +
  'focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500/25 ' +
  'disabled:bg-surface-muted disabled:text-ink-500 disabled:cursor-not-allowed';

const CONTROL_INVALID =
  'border-danger focus:border-danger focus:ring-danger/25';

export function controlClasses(opts?: {
  invalid?: boolean;
  className?: string;
}): string {
  return cn(CONTROL, 'h-10 px-3', opts?.invalid && CONTROL_INVALID, opts?.className);
}

export interface FieldProps {
  label?: React.ReactNode;
  htmlFor?: string;
  required?: boolean;
  helper?: React.ReactNode;
  error?: React.ReactNode;
  className?: string;
  children: React.ReactNode;
}

/** Label + control + helper/error block used by all form primitives. */
export const Field: React.FC<FieldProps> = ({
  label,
  htmlFor,
  required,
  helper,
  error,
  className,
  children,
}) => (
  <div className={cn('space-y-1.5', className)}>
    {label && (
      <label htmlFor={htmlFor} className="block text-label text-ink-700">
        {label}
        {required && <span className="ml-0.5 text-danger" aria-hidden="true">*</span>}
      </label>
    )}
    {children}
    {error ? (
      <p className="text-helper text-danger" role="alert">{error}</p>
    ) : helper ? (
      <p className="text-helper text-ink-500">{helper}</p>
    ) : null}
  </div>
);

export interface InputProps
  extends React.InputHTMLAttributes<HTMLInputElement> {
  invalid?: boolean;
  leadingIcon?: React.ReactNode;
}

export const Input = React.forwardRef<HTMLInputElement, InputProps>(
  ({ invalid, leadingIcon, className, ...rest }, ref) => {
    if (leadingIcon) {
      return (
        <div className="relative">
          <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-400">
            {leadingIcon}
          </span>
          <input
            ref={ref}
            className={cn(controlClasses({ invalid }), 'pl-10', className)}
            aria-invalid={invalid || undefined}
            {...rest}
          />
        </div>
      );
    }
    return (
      <input
        ref={ref}
        className={cn(controlClasses({ invalid }), className)}
        aria-invalid={invalid || undefined}
        {...rest}
      />
    );
  },
);
Input.displayName = 'Input';

export const Textarea = React.forwardRef<
  HTMLTextAreaElement,
  React.TextareaHTMLAttributes<HTMLTextAreaElement> & { invalid?: boolean }
>(({ invalid, className, rows = 4, ...rest }, ref) => (
  <textarea
    ref={ref}
    rows={rows}
    className={cn(controlClasses({ invalid }), 'h-auto py-2 leading-5', className)}
    aria-invalid={invalid || undefined}
    {...rest}
  />
));
Textarea.displayName = 'Textarea';

export const Select = React.forwardRef<
  HTMLSelectElement,
  React.SelectHTMLAttributes<HTMLSelectElement> & { invalid?: boolean }
>(({ invalid, className, children, ...rest }, ref) => (
  <select
    ref={ref}
    className={cn(controlClasses({ invalid }), 'pr-9 appearance-none bg-no-repeat', className)}
    style={{
      backgroundImage:
        "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='16' height='16' viewBox='0 0 24 24' fill='none' stroke='%2364748b' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m6 9 6 6 6-6'/%3E%3C/svg%3E\")",
      backgroundPosition: 'right 0.75rem center',
    }}
    aria-invalid={invalid || undefined}
    {...rest}
  >
    {children}
  </select>
));
Select.displayName = 'Select';
