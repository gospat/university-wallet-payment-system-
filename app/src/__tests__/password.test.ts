/**
 * Suggested-password helper — cryptographic randomness contract.
 * =============================================================================
 * The admin "create student" widget pre-fills a strong temporary password and
 * offers a re-roll. That helper previously drew from `Math.random()`, which is
 * not a cryptographically secure source. These tests prove the replacement
 * (`crypto.getRandomValues`, rejection-sampled to avoid modulo bias) still
 * produces credentials that satisfy the application's existing password policy:
 *   • length (default 14, honours a custom length);
 *   • at least one uppercase, lowercase, digit and symbol;
 *   • characters drawn only from the intended unambiguous pools;
 *   • high distinctness across iterations (not a fixed constant);
 *   • no dependency on `Math.random()`.
 *
 * No assertion depends on a specific random value.
 */

import { describe, it, expect, vi } from 'vitest';
import { generateStrongPassword } from '../utils/password';

const UPPER = /[A-Z]/;
const LOWER = /[a-z]/;
const DIGIT = /[0-9]/;
const SYMBOL = /[!@#$%^&*]/;
const ALLOWED_CHARS = /^[ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789!@#$%^&*]+$/;
const AMBIGUOUS_CHARS = /[01IOlo]/;

describe('generateStrongPassword — cryptographic suggested passwords', () => {
  it('satisfies the password policy across many iterations', () => {
    for (let i = 0; i < 500; i++) {
      const pw = generateStrongPassword();
      expect(pw).toHaveLength(14);
      expect(pw).toMatch(UPPER);
      expect(pw).toMatch(LOWER);
      expect(pw).toMatch(DIGIT);
      expect(pw).toMatch(SYMBOL);
      // App policy minimum (client: >= 8, API: min(8)).
      expect(pw.length).toBeGreaterThanOrEqual(8);
    }
  });

  it('draws only from the intended unambiguous character pools', () => {
    for (let i = 0; i < 200; i++) {
      const pw = generateStrongPassword();
      expect(pw).toMatch(ALLOWED_CHARS);
      expect(pw).not.toMatch(AMBIGUOUS_CHARS);
    }
  });

  it('honours a custom length while keeping every class guarantee', () => {
    const pw = generateStrongPassword(24);
    expect(pw).toHaveLength(24);
    expect(pw).toMatch(UPPER);
    expect(pw).toMatch(LOWER);
    expect(pw).toMatch(DIGIT);
    expect(pw).toMatch(SYMBOL);
    expect(pw).toMatch(ALLOWED_CHARS);
  });

  it('produces distinct values (not a fixed constant)', () => {
    const seen = new Set(Array.from({ length: 50 }, () => generateStrongPassword()));
    expect(seen.size).toBeGreaterThan(45);
  });

  it('does not rely on Math.random()', () => {
    const spy = vi.spyOn(Math, 'random');
    try {
      generateStrongPassword();
      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });
});
