/**
 * Suggested-password helper — cryptographic randomness.
 * ---------------------------------------------------------------------------
 * Parity with the server-side generator (api/src/services/student.ts
 * `generateStrongTemporaryPassword`) so a client-suggested credential obeys
 * the same rules as a server-issued one:
 *   • guarantees at least 1 uppercase, 1 lowercase, 1 digit and 1 symbol;
 *   • fills the remainder from the combined pool;
 *   • Fisher-Yates shuffled.
 *
 * Randomness comes from the Web Crypto API (`crypto.getRandomValues`) with
 * rejection sampling to avoid modulo bias — never `Math.random()`.
 */
const UPPERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
const LOWERS = 'abcdefghijkmnpqrstuvwxyz';
const DIGITS = '23456789';
const SYMS = '!@#$%^&*';
const ALL = UPPERS + LOWERS + DIGITS + SYMS;

/**
 * Uniform integer in [0, max) with no modulo bias: draws above the largest
 * exact multiple of `max` are rejected and redrawn.
 */
function randomIndex(max: number): number {
  const limit = Math.floor(0x100000000 / max) * max;
  const buf = new Uint32Array(1);
  let value = buf[0];
  do {
    crypto.getRandomValues(buf);
    value = buf[0];
  } while (value >= limit);
  return value % max;
}

export function generateStrongPassword(length = 14): string {
  const pick = (pool: string): string => pool[randomIndex(pool.length)];
  const chars = [pick(UPPERS), pick(LOWERS), pick(DIGITS), pick(SYMS)];
  for (let i = 4; i < length; i++) chars.push(pick(ALL));
  for (let i = chars.length - 1; i > 0; i--) {
    const j = randomIndex(i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join('');
}
