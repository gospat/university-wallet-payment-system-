/**
 * EMAIL DISPATCH — DURABLE SENT IS AUTHORITATIVE OVER TRANSPORT (§2, §3)
 * =============================================================================
 * The credential-resend fix removes terminal BullMQ jobs before re-adding
 * legitimate retry work. This suite proves that doing so can NEVER cause a
 * second provider delivery for a business idempotency key whose durable
 * `EmailDeliveryLog.status` is already SENT — i.e. BullMQ is transport, the DB
 * business record is truth.
 *
 * It drives the REAL `dispatchEmail` + REAL `createPendingDeliveryLog` against
 * a stateful in-memory EmailDeliveryLog. `bullmq` is mocked so transport state
 * (missing / completed / failed / live) can be set deterministically.
 *
 * CASES
 *   A  durable SENT  + completed job  → no provider delivery
 *   B  durable SENT  + job missing    → no provider delivery
 *   C  durable SENT  + failed job     → no provider delivery
 *   D  durable FAILED + failed job    → exactly one intentional retry
 *   E  durable PENDING + stale terminal job → deterministic (documented) no-op
 *   F  concurrent identical dispatch  → at most one provider delivery
 *
 * No live DB, no Redis, no network, no production data.
 */

const mockQueueAdd = jest.fn();
const mockQueueGetJob = jest.fn();
jest.mock('bullmq', () => ({
  Queue: jest.fn().mockImplementation(() => ({
    add: mockQueueAdd,
    getJob: mockQueueGetJob,
    close: jest.fn().mockResolvedValue(undefined),
  })),
  Worker: jest.fn(),
}));

jest.mock('../config/redis', () => ({
  createBullmqProducerConnection: jest.fn(() => ({ connect: jest.fn().mockResolvedValue(undefined) })),
  createBullmqWorkerConnection: jest.fn(() => ({})),
}));

// ---- in-memory EmailDeliveryLog store (mirrors prisma semantics) -----------
type LogRow = { id: bigint; idempotencyKey: string; status: string; attempts: number; lastError?: any; retryAfter?: any };
let store: LogRow[] = [];
let nextId = 1;

const find = (key: string) => {
  const r = store.find((x) => x.idempotencyKey === key);
  return r ? { ...r } : null;
};

const prismaMock: any = {
  emailDeliveryLog: {
    findFirst: jest.fn((args: any) => Promise.resolve(find(args.where.idempotencyKey))),
    create: jest.fn((args: any) => {
      const key = args.data.idempotencyKey;
      if (store.some((r) => r.idempotencyKey === key)) {
        const e: any = new Error('Unique constraint failed');
        e.code = 'P2002';
        return Promise.reject(e);
      }
      const row: LogRow = { id: BigInt(nextId++), ...args.data };
      store.push(row);
      return Promise.resolve({ id: row.id });
    }),
    update: jest.fn((args: any) => {
      const r = store.find((x) => x.id === args.where.id);
      if (r) Object.assign(r, args.data);
      return Promise.resolve(r ?? { id: args.where.id });
    }),
    updateMany: jest.fn((args: any) => {
      const key = args.where.idempotencyKey;
      let count = 0;
      store.forEach((r) => { if (r.idempotencyKey === key) { Object.assign(r, args.data); count += 1; } });
      return Promise.resolve({ count });
    }),
  },
};

jest.mock('../config/database', () => ({ __esModule: true, default: prismaMock }));

import { dispatchEmail, makeEmailJobId, EmailDispatchOutcome } from '../queues/emailQueue';

const KEY = 'student-credentials:userId:11:resend:1735689600000';
const SENT_DATE = { id: BigInt(1), idempotencyKey: KEY, status: 'SENT', attempts: 1 };
const FAILED_DATE = { id: BigInt(2), idempotencyKey: KEY, status: 'FAILED', attempts: 3 };
const PENDING_DATE = { id: BigInt(3), idempotencyKey: KEY, status: 'PENDING', attempts: 0 };

const baseArgs = {
  emailType: 'student_credentials',
  recipientId: 11,
  reference: 'user:11:resend',
  to: 'synthetic.student@example.test',
  payload: { studentName: 'Synthetic Student', matricNumber: '2000/0001' },
  idempotencyKey: KEY,
};

const observedOutcomes = new Set<EmailDispatchOutcome>();

beforeEach(() => {
  jest.clearAllMocks();
  store = [];
  nextId = 1;
  mockQueueAdd.mockResolvedValue({});
  mockQueueGetJob.mockResolvedValue(null);
  process.env.NODE_ENV = 'development'; // bypass in-memory test-mode capture
});

// This suite flips NODE_ENV to bypass the in-memory test-mode capture. Restore
// it after every test: with `maxWorkers: 1` all files share one process, so a
// leaked 'development' would change lazy-Redis/connection behaviour for every
// later suite and produce non-deterministic cross-file failures.
afterEach(() => {
  process.env.NODE_ENV = 'test';
});

const track = (o: EmailDispatchOutcome) => { observedOutcomes.add(o); return o; };

// ===========================================================================
// Cases A–C — durable SENT wins regardless of transport state
// ===========================================================================
describe('§2 durable SENT prevents any further provider delivery', () => {
  it('Case A — SENT + completed job → deduped, no new job', async () => {
    store = [{ ...SENT_DATE }];
    mockQueueGetJob.mockResolvedValue({ getState: async () => 'completed', remove: jest.fn() });

    expect(track(await dispatchEmail(baseArgs))).toBe('deduped');
    expect(mockQueueAdd).not.toHaveBeenCalled();
    expect(prismaMock.emailDeliveryLog.update).not.toHaveBeenCalled(); // SENT is never reset
    expect(store[0].status).toBe('SENT');
  });

  it('Case B — SENT + job MISSING → deduped, no re-creation', async () => {
    store = [{ ...SENT_DATE }];
    mockQueueGetJob.mockResolvedValue(null);
    expect(track(await dispatchEmail(baseArgs))).toBe('deduped');
    expect(mockQueueAdd).not.toHaveBeenCalled();
    expect(store[0].status).toBe('SENT');
  });

  it('Case C — SENT + FAILED job → deduped (transport failure is irrelevant)', async () => {
    store = [{ ...SENT_DATE }];
    mockQueueGetJob.mockResolvedValue({ getState: async () => 'failed', remove: jest.fn() });
    expect(track(await dispatchEmail(baseArgs))).toBe('deduped');
    expect(mockQueueAdd).not.toHaveBeenCalled();
    expect(store[0].status).toBe('SENT');
  });

  it('SENT + RETRIED are treated identically (both block a duplicate)', async () => {
    store = [{ id: BigInt(9), idempotencyKey: KEY, status: 'RETRIED', attempts: 1 }];
    expect(track(await dispatchEmail(baseArgs))).toBe('deduped');
    expect(mockQueueAdd).not.toHaveBeenCalled();
  });
});

// ===========================================================================
// Case D — a FAILED durable record IS an intended retry
// ===========================================================================
describe('§2 durable FAILED follows explicit retry semantics', () => {
  it('Case D — FAILED + failed job → resets to PENDING and enqueues exactly once', async () => {
    store = [{ ...FAILED_DATE }];
    const remove = jest.fn().mockResolvedValue(undefined);
    mockQueueGetJob.mockResolvedValue({ getState: async () => 'failed', remove });

    expect(track(await dispatchEmail(baseArgs))).toBe('queued');
    expect(store[0].status).toBe('PENDING');       // reset for the retry
    expect(remove).toHaveBeenCalledTimes(1);       // stale terminal job dropped
    expect(mockQueueAdd).toHaveBeenCalledTimes(1); // exactly one new job
    expect(mockQueueAdd.mock.calls[0][2].jobId).toBe(makeEmailJobId(KEY));
  });
});

// ===========================================================================
// Case E — PENDING is treated as in-flight (deterministic, documented)
// ===========================================================================
describe('§2 durable PENDING + stale terminal transport job', () => {
  it('Case E — PENDING short-circuits BEFORE transport inspection → deduped (documented)', async () => {
    store = [{ ...PENDING_DATE }];
    mockQueueGetJob.mockResolvedValue({ getState: async () => 'failed', remove: jest.fn() });

    expect(track(await dispatchEmail(baseArgs))).toBe('deduped');
    // The DB check runs first, so a stale terminal job is not even inspected.
    expect(mockQueueGetJob).not.toHaveBeenCalled();
    expect(mockQueueAdd).not.toHaveBeenCalled();
    // Documented residual: a PENDING row whose job vanished stays PENDING and is
    // never auto-requeued by a duplicate dispatch (it is treated as in-flight).
    expect(store[0].status).toBe('PENDING');
  });
});

// ===========================================================================
// Case F — concurrent identical dispatch → at most one delivery
// ===========================================================================
describe('§2 concurrent identical dispatch', () => {
  it('Case F — two simultaneous dispatches of the same key → exactly one job', async () => {
    // Both callers observe "no row yet"; the second create collides (P2002),
    // then re-reads the winner's row and suppresses its own enqueue.
    (prismaMock.emailDeliveryLog.findFirst as jest.Mock)
      .mockResolvedValueOnce(null) // A: initial probe
      .mockResolvedValueOnce(null) // B: initial probe
      .mockImplementation((args: any) => Promise.resolve(find(args.where.idempotencyKey))); // B re-read
    (prismaMock.emailDeliveryLog.create as jest.Mock)
      .mockImplementationOnce((args: any) => {
        const row: LogRow = { id: BigInt(nextId++), ...args.data };
        store.push(row);
        return Promise.resolve({ id: row.id });
      })
      .mockRejectedValueOnce(Object.assign(new Error('dup'), { code: 'P2002' }));

    const outcomes = (await Promise.all([
      dispatchEmail(baseArgs),
      dispatchEmail(baseArgs),
    ])).map(track).sort();

    expect(outcomes).toEqual(['deduped', 'queued']);
    expect(mockQueueAdd).toHaveBeenCalledTimes(1); // at most one provider delivery
  });
});

// ===========================================================================
// §3 — outcome vocabulary contract
// ===========================================================================
describe('§3 dispatch outcome vocabulary is exactly {queued, inline, deduped, skipped}', () => {
  it('every observed outcome is one of the four documented values (never "sent")', () => {
    for (const o of observedOutcomes) {
      expect(['queued', 'inline', 'deduped', 'skipped']).toContain(o);
      expect(o).not.toBe('sent');
    }
    expect(observedOutcomes.size).toBeGreaterThan(0);
  });

  it('NODE_ENV=test capture returns "skipped" — still not a delivery claim', async () => {
    process.env.NODE_ENV = 'test';
    const outcome = await dispatchEmail({ ...baseArgs, idempotencyKey: 'test-mode:key:1' });
    expect(outcome).toBe('skipped');
    expect(mockQueueAdd).not.toHaveBeenCalled();
  });
});
