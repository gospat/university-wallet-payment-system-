/**
 * Duration parsing for JWT lifetimes (Package F / F1).
 *
 * DEFECT (corrected): the access/refresh lifetimes were declared TWICE and could
 * drift apart whenever the environment overrode the defaults:
 *
 *   const ACCESS_EXPIRES_IN  = process.env.JWT_ACCESS_EXPIRES_IN  || '15m'; // -> JWT
 *   const ACCESS_EXPIRES_MS  = 15 * 60 * 1000;                              // -> DB / cookie / API
 *
 * Setting `JWT_ACCESS_EXPIRES_IN=30m` changed ONLY the token the JWT library
 * signed; the refresh-token DB row, the refresh cookie `maxAge` and the
 * `expiresInMs` value returned to the client still used the hard-coded 15m/7d
 * constants — i.e. the browser and the database disagreed with the token about
 * how long a session actually lasts.
 *
 * FIX: one config value is parsed ONCE into milliseconds, and EVERY derived
 * value — the refresh-token `expiresAt`, the refresh cookie `maxAge`, the API
 * `expiresInMs` metadata AND the seconds handed to `jsonwebtoken` — now comes
 * from that single parsed number.
 *
 * The accepted grammar deliberately mirrors the `ms` package that `jsonwebtoken`
 * uses internally, so the parsed value is identical to what the JWT library
 * would have enforced. `auth-session-timing.test.ts` proves that equivalence by
 * signing a probe token with `jsonwebtoken` and comparing `exp - iat` to the
 * parsed value.
 */

const UNIT_MS: Record<string, number> = {
  ms: 1,
  msec: 1,
  msecs: 1,
  millisecond: 1,
  milliseconds: 1,
  s: 1000,
  sec: 1000,
  secs: 1000,
  second: 1000,
  seconds: 1000,
  m: 60_000,
  min: 60_000,
  mins: 60_000,
  minute: 60_000,
  minutes: 60_000,
  h: 3_600_000,
  hr: 3_600_000,
  hrs: 3_600_000,
  hour: 3_600_000,
  hours: 3_600_000,
  d: 86_400_000,
  day: 86_400_000,
  days: 86_400_000,
  w: 604_800_000,
  week: 604_800_000,
  weeks: 604_800_000,
  y: 31_557_600_000, // 365.25 days, matching the `ms` package
  yr: 31_557_600_000,
  yrs: 31_557_600_000,
  year: 31_557_600_000,
  years: 31_557_600_000,
};

/**
 * Parse an `ms`-style duration string into a positive whole number of
 * milliseconds. Throws a descriptive, fail-fast error for anything that cannot
 * be interpreted — a bad `JWT_*_EXPIRES_IN` must stop the process at boot
 * rather than silently produce a mismatched session lifetime.
 */
export function parseDurationToMs(input: string, label: string): number {
  const raw = String(input ?? '').trim();
  if (!raw) throw new Error(`Invalid ${label}: value is empty.`);

  // A bare number is MILLISECONDS — exactly how `ms` (and therefore
  // `jsonwebtoken`'s string path) treats it.
  const match = /^(\d+(?:\.\d+)?)\s*([a-z]+)?$/i.exec(raw);
  if (!match) {
    throw new Error(`Invalid ${label} duration "${raw}". Expected a value such as "15m", "7d" or "1h".`);
  }

  const amount = Number(match[1]);
  const unit = (match[2] ?? 'ms').toLowerCase();
  const factor = UNIT_MS[unit];
  if (!factor) {
    throw new Error(`Invalid ${label} duration unit "${unit}" in "${raw}".`);
  }

  const ms = amount * factor;
  if (!Number.isFinite(ms) || ms <= 0) {
    throw new Error(`Invalid ${label} duration "${raw}": must be greater than zero.`);
  }

  return Math.round(ms);
}
