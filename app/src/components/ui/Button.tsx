import React from 'react';
import { Loader2 } from 'lucide-react';
import { cn } from '../../lib/cn';

export type ButtonVariant =
  | 'primary'
  | 'secondary'
  | 'tertiary'
  | 'ghost'
  | 'destructive'
  | 'link';
export type ButtonSize = 'sm' | 'md' | 'lg' | 'icon';
/** Restrained per-role accent for the primary action (Student/Admin/Bursary). */
export type ButtonAccent = 'brand' | 'navy' | 'gold';

const BASE =
  'inline-flex items-center justify-center gap-2 rounded-control font-medium ' +
  'transition-[background-color,color,box-shadow,border-color,opacity] ' +
  'duration-[var(--dur-micro)] ease-standard select-none whitespace-nowrap ' +
  'focus-visible:outline-none focus-visible:ring-2 ' +
  'disabled:opacity-50 disabled:cursor-not-allowed disabled:pointer-events-none';

const ACCENT_PRIMARY: Record<ButtonAccent, string> = {
  brand: 'bg-brand-500 text-white hover:bg-brand-600 active:bg-brand-700 shadow-sm',
  navy: 'bg-navy-800 text-white hover:bg-navy-900 active:bg-navy-900 shadow-sm',
  gold: 'bg-gold-500 text-white hover:bg-gold-600 active:bg-gold-600 shadow-sm',
};

const ACCENT_FOCUS: Record<ButtonAccent, string> = {
  brand: 'focus-visible:ring-brand-500/40',
  navy: 'focus-visible:ring-navy-700/40',
  gold: 'focus-visible:ring-gold-500/40',
};

const VARIANTS: Record<ButtonVariant, string> = {
  // `primary` is resolved from ACCENT_PRIMARY so the role accent is honoured.
  primary: '',
  secondary:
    'bg-white text-ink-700 border border-line-300 hover:bg-surface-muted active:bg-line-100 shadow-sm',
  tertiary: 'bg-brand-50 text-brand-700 hover:bg-brand-100 active:bg-brand-200',
  ghost: 'bg-transparent text-ink-600 hover:bg-line-100 active:bg-line-200',
  destructive: 'bg-danger text-white hover:opacity-90 active:opacity-100 shadow-sm',
  link: 'bg-transparent text-brand-600 hover:text-brand-700 underline-offset-2 hover:underline !px-0 !h-auto',
};

const SIZES: Record<ButtonSize, string> = {
  sm: 'h-8 px-3 text-body-sm',
  md: 'h-10 px-4 text-body',
  lg: 'h-11 px-5 text-body',
  icon: 'h-10 w-10 p-0',
};

export function buttonClasses(
  variant: ButtonVariant = 'primary',
  size: ButtonSize = 'md',
  className?: string,
  accent: ButtonAccent = 'brand',
): string {
  const variantCls = variant === 'primary' ? ACCENT_PRIMARY[accent] : VARIANTS[variant];
  return cn(BASE, ACCENT_FOCUS[accent], variantCls, SIZES[size], className);
}

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  accent?: ButtonAccent;
  loading?: boolean;
  leadingIcon?: React.ReactNode;
  trailingIcon?: React.ReactNode;
  fullWidth?: boolean;
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  (
    {
      variant = 'primary',
      size = 'md',
      accent = 'brand',
      loading = false,
      leadingIcon,
      trailingIcon,
      fullWidth,
      className,
      children,
      disabled,
      type = 'button',
      ...rest
    },
    ref,
  ) => {
    return (
      <button
        ref={ref}
        type={type}
        disabled={disabled || loading}
        aria-busy={loading || undefined}
        className={cn(
          buttonClasses(variant, size, className, accent),
          fullWidth && 'w-full',
        )}
        {...rest}
      >
        {loading ? (
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
        ) : (
          leadingIcon
        )}
        {children}
        {!loading && trailingIcon}
      </button>
    );
  },
);

Button.displayName = 'Button';

export default Button;
