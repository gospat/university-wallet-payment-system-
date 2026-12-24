import React from 'react';
import { Link } from 'react-router-dom';
import UniversityLogo from '../ui/UniversityLogo';
import { cn } from '../../lib/cn';

/**
 * SHARED AUTH SHELL — one login design language for Student / Admin / Bursary.
 * ---------------------------------------------------------------------------
 * Provides the page chrome (institutional background, Bells brand mark, the
 * single elevated card, and the copyright footer) that all three login surfaces
 * — and the shared two-factor step — render inside. Role differentiation is
 * restrained and expressed only through the portal accent (see `AuthHeading`).
 */

export type AuthAccent = 'brand' | 'navy' | 'gold';

const ACCENT_CHIP: Record<AuthAccent, string> = {
  brand: 'bg-brand-50 text-brand-600',
  navy: 'bg-line-100 text-navy-700',
  gold: 'bg-gold-50 text-gold-600',
};

export interface AuthLayoutProps {
  children: React.ReactNode;
  /** Brand mark links back here (portal chooser / login root). */
  homeHref?: string;
  /** Footer note; defaults to the institutional copyright line. */
  footer?: React.ReactNode;
  className?: string;
}

export const AuthLayout: React.FC<AuthLayoutProps> = ({
  children,
  homeHref = '/',
  footer,
  className,
}) => (
  <div
    className={cn(
      'relative flex min-h-screen items-center justify-center overflow-hidden bg-page px-4 py-10',
      className,
    )}
  >
    {/* Restrained institutional wash — no loud gradients. */}
    <div
      aria-hidden="true"
      className="pointer-events-none absolute inset-x-0 top-0 h-56 bg-gradient-to-b from-brand-50/70 to-transparent"
    />
    <div className="relative w-full max-w-[26rem]">
      <div className="mb-6 flex justify-center">
        <Link to={homeHref} className="inline-flex items-center gap-3">
          <UniversityLogo size="lg" showName nameVariant="brand" />
        </Link>
      </div>

      <div className="rounded-panel border border-line-200 bg-surface p-6 shadow-modal sm:p-8">
        {children}
      </div>

      <p className="mt-6 text-center text-caption text-ink-500">
        {footer ?? (
          <>&copy; {new Date().getFullYear()} Bells University of Technology. All rights reserved.</>
        )}
      </p>
    </div>
  </div>
);

export interface AuthHeadingProps {
  icon: React.ReactNode;
  title: React.ReactNode;
  description?: React.ReactNode;
  accent?: AuthAccent;
}

/** Centred portal heading: accent icon chip → title → supporting copy. */
export const AuthHeading: React.FC<AuthHeadingProps> = ({
  icon,
  title,
  description,
  accent = 'brand',
}) => (
  <div className="mb-6 text-center">
    <span
      className={cn(
        'mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-control',
        ACCENT_CHIP[accent],
      )}
    >
      {icon}
    </span>
    <h1 className="text-page-title text-ink-900">{title}</h1>
    {description && (
      <p className="mx-auto mt-1.5 max-w-xs text-body-sm text-ink-500">{description}</p>
    )}
  </div>
);

export default AuthLayout;
