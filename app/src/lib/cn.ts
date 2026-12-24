import { clsx, type ClassValue } from 'clsx';

/**
 * Conditional className joiner for the Bells design system.
 * Wraps clsx (already a project dependency) so primitives share one helper.
 */
export function cn(...inputs: ClassValue[]): string {
  return clsx(inputs);
}
