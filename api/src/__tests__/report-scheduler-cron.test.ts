/**
 * @jest-environment node
 *
 * report-scheduler-cron.test.ts  (Package C4)
 *
 * DEFECT (corrected): `computeNextRunAt()` was a hand-rolled evaluator that
 *   (a) interpreted every cron field in the SERVER's process timezone — so a
 *       "06:00" schedule fired at whatever local hour the host happened to be,
 *       not 06:00 Africa/Lagos; and
 *   (b) coerced fields with naive `Number()` and unbounded setDate/setMonth
 *       increment loops — so list/range/step fields (`1,15`, `1,4,7,10`,
 *       `a-b`) produced wrong dates and malformed input could fail to converge.
 *
 * CORRECTED: delegate to the approved standards-compliant `cron-parser` with an
 * EXPLICIT `Africa/Lagos` timezone, shared with the HTTP validator via
 * `isValidCronExpression()`.
 *
 * These are deterministic, pure-function assertions with an injected `from`
 * instant — no DB, no Redis, no network, no wall-clock dependence.
 */

import {
  computeNextRunAt,
  isValidCronExpression,
  frequencyToCron,
  REPORT_SCHEDULE_TZ,
} from '../config/queue';

const iso = (d: Date | null) => (d ? d.toISOString() : null);

// Africa/Lagos is UTC+1 with NO daylight saving, so the Lagos↔UTC offset is a
// constant +1h. All expectations below are the UTC instants that correspond to
// the intended Lagos wall-clock times.

describe('Package C4 — frequencyToCron mapping', () => {
  it('maps the five built-in frequencies to their canonical 06:00 expressions', () => {
    expect(frequencyToCron('DAILY')).toBe('0 6 * * *');
    expect(frequencyToCron('weekly')).toBe('0 6 * * 1');
    expect(frequencyToCron('BIWEEKLY')).toBe('0 6 1,15 * *');
    expect(frequencyToCron('MONTHLY')).toBe('0 6 1 * *');
    expect(frequencyToCron('QUARTERLY')).toBe('0 6 1 1,4,7,10 *');
  });

  it('CUSTOM_CRON returns the raw expression, or null when absent', () => {
    expect(frequencyToCron('CUSTOM_CRON', '30 22 * * 5')).toBe('30 22 * * 5');
    expect(frequencyToCron('CUSTOM_CRON')).toBeNull();
  });

  it('returns null for unknown / empty frequencies', () => {
    expect(frequencyToCron('HOURLY')).toBeNull();
    expect(frequencyToCron('')).toBeNull();
  });
});

describe('Package C4 — computeNextRunAt evaluates in Africa/Lagos wall-clock', () => {
  it('defaults the schedule timezone to Africa/Lagos', () => {
    expect(REPORT_SCHEDULE_TZ).toBe('Africa/Lagos');
  });

  // 2026-03-10T00:00:00Z = 2026-03-10 01:00 Africa/Lagos (a Tuesday).
  const from = new Date('2026-03-10T00:00:00Z');

  it('DAILY → next 06:00 Lagos on the same day (05:00Z, proving UTC+1)', () => {
    expect(iso(computeNextRunAt('DAILY', undefined, from))).toBe('2026-03-10T05:00:00.000Z');
  });

  it('WEEKLY → next Monday 06:00 Lagos', () => {
    expect(iso(computeNextRunAt('WEEKLY', undefined, from))).toBe('2026-03-16T05:00:00.000Z');
  });

  it('BIWEEKLY → next 1st/15th 06:00 Lagos (list field honoured)', () => {
    expect(iso(computeNextRunAt('BIWEEKLY', undefined, from))).toBe('2026-03-15T05:00:00.000Z');
  });

  it('MONTHLY → next 1st 06:00 Lagos, crossing the month boundary', () => {
    expect(iso(computeNextRunAt('MONTHLY', undefined, from))).toBe('2026-04-01T05:00:00.000Z');
  });

  it('QUARTERLY → next 1st of Jan/Apr/Jul/Oct 06:00 Lagos', () => {
    expect(iso(computeNextRunAt('QUARTERLY', undefined, from))).toBe('2026-04-01T05:00:00.000Z');
  });

  it('CUSTOM_CRON → parsed with the same timezone and field semantics', () => {
    // Friday 22:30 Lagos == 21:30Z
    expect(iso(computeNextRunAt('CUSTOM_CRON', '30 22 * * 5', from))).toBe('2026-03-13T21:30:00.000Z');
  });

  it('handles the year boundary correctly', () => {
    const endOfYear = new Date('2026-12-31T20:00:00Z'); // 2026-12-31 21:00 Lagos
    expect(iso(computeNextRunAt('DAILY', undefined, endOfYear))).toBe('2027-01-01T05:00:00.000Z');
  });

  it('returns null (never throws) for unknown frequency / missing / malformed CUSTOM_CRON', () => {
    expect(computeNextRunAt('HOURLY', undefined, from)).toBeNull();
    expect(computeNextRunAt('CUSTOM_CRON', undefined, from)).toBeNull();
    expect(computeNextRunAt('CUSTOM_CRON', 'not a cron', from)).toBeNull();
  });
});

describe('Package C4 — isValidCronExpression (shared with the HTTP validator)', () => {
  it('accepts standards-compliant expressions (trimmed)', () => {
    expect(isValidCronExpression('0 6 * * *')).toBe(true);
    expect(isValidCronExpression('*/5 0-12 * * 1-5')).toBe(true);
    expect(isValidCronExpression('  30 22 1,15 * *  ')).toBe(true);
  });

  it('rejects empty / malformed / non-string input without throwing', () => {
    expect(isValidCronExpression('')).toBe(false);
    expect(isValidCronExpression('   ')).toBe(false);
    expect(isValidCronExpression(undefined)).toBe(false);
    expect(isValidCronExpression(null)).toBe(false);
    expect(isValidCronExpression('not a cron')).toBe(false);
    expect(isValidCronExpression('0 6 *')).toBe(false);
  });
});
