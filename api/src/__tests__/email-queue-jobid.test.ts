// =============================================================================
// EMAIL QUEUE — BullMQ job-id derivation + dispatch identity (spec §6/§9/§11)
// -----------------------------------------------------------------------------
// Production incident (PR #23 follow-up): the credential-resend flow returned
// HTTP 202 / "queued" but the email never arrived because the shared email queue
// passed a business idempotency key straight in as BullMQ's custom `jobId`:
//
//   [emailQueue] enqueue failed, fallback inline send: Custom Id cannot contain :
//
// Every business key contains ':' (e.g. `student-credentials:userId:11:resend:<ts>`
// or the built-in default `${emailType}:${reference}:${recipientId}`), so
// `queue.add()` THREW and the flow silently degraded to an inline send.
//
// These specs pin the correction:
//   • ONE canonical, deterministic, colon-free, bounded, non-lossy `makeEmailJobId`
//   • `dispatchEmail` derives the BullMQ id from — but never equal to — the key
//   • the ORIGINAL business key stays authoritative in `EmailDeliveryLog`
//   • duplicate/live and retained-terminal jobs are handled, never double-sent
//   • an enqueue failure degrades to inline WITHOUT throwing
//
// The real Redis/BullMQ behaviour is proven separately in
// `email-queue-integration.test.ts` (gated by EMAIL_QUEUE_INTEGRATION=1).
// =============================================================================

// ---- BullMQ is fully mocked here; real Redis is exercised by the gated suite -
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
  // Must expose connect() so ensureQueue() does not fall back to null.
  createBullmqProducerConnection: jest.fn(() => ({ connect: jest.fn().mockResolvedValue(undefined) })),
  createBullmqWorkerConnection: jest.fn(() => ({})),
}));

jest.mock('../config/database', () => ({
  __esModule: true,
  default: {
    emailDeliveryLog: {
      findFirst: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn(),
    },
  },
}));

import prisma from '../config/database';
import { dispatchEmail, makeEmailJobId, EmailDispatchOutcome } from '../queues/emailQueue';

// A representative production-shaped business idempotency key.
const COLON_KEY = 'student-credentials:userId:11:resend:1735689600000';

const baseArgs = {
  emailType: 'student_credentials',
  recipientId: 11,
  reference: 'user:11:resend',
  to: 'synthetic.student@example.test',
  payload: { studentName: 'Synthetic Student', matricNumber: '2000/0001' },
  idempotencyKey: COLON_KEY,
};

beforeEach(() => {
  jest.clearAllMocks();
  mockQueueAdd.mockResolvedValue({});
  mockQueueGetJob.mockResolvedValue(null);
  (prisma.emailDeliveryLog.findFirst as jest.Mock).mockResolvedValue(null);
  (prisma.emailDeliveryLog.create as jest.Mock).mockResolvedValue({ id: BigInt(1) });
  (prisma.emailDeliveryLog.update as jest.Mock).mockResolvedValue({ id: BigInt(1) });
  process.env.NODE_ENV = 'test';
});

afterEach(() => {
  process.env.NODE_ENV = 'test';
});

// ===========================================================================
// makeEmailJobId — the single canonical helper (spec §6/§9)
// ===========================================================================
describe('makeEmailJobId — canonical, BullMQ-safe email job id', () => {
  it('is deterministic (same key ⇒ same id)', () => {
    expect(makeEmailJobId(COLON_KEY)).toBe(makeEmailJobId(COLON_KEY));
  });

  it('is BullMQ-safe: matches /^email-[0-9a-f]{48}$/ and contains no ":"', () => {
    const id = makeEmailJobId(COLON_KEY);
    expect(id).toMatch(/^email-[0-9a-f]{48}$/);
    expect(id).not.toContain(':');
  });

  it('is bounded to a fixed length regardless of key length', () => {
    const short = makeEmailJobId('a');
    const long = makeEmailJobId('x'.repeat(5000));
    expect(short.length).toBe(long.length);
    expect(short.length).toBe('email-'.length + 48);
  });

  it('different keys ⇒ different job ids', () => {
    expect(makeEmailJobId('a:b:c')).not.toBe(makeEmailJobId('a:b:d'));
  });

  it('is NOT a lossy transform: keys a naive ":"→"-" replace would collapse stay distinct', () => {
    // `a:b:c`.replace(/:/g,'-') === 'a-b-c' === `a-b-c`.replace(...) — a lossy
    // transform would map these onto the SAME BullMQ id. The hash must not.
    expect(makeEmailJobId('a:b:c')).not.toBe(makeEmailJobId('a-b-c'));
    expect(makeEmailJobId('student-credentials:userId:11:resend:1'))
      .not.toBe(makeEmailJobId('student-credentials-userId-11-resend-1'));
  });

  it('rejects empty / non-string input', () => {
    expect(() => makeEmailJobId('')).toThrow();
    expect(() => makeEmailJobId(undefined as unknown as string)).toThrow();
    expect(() => makeEmailJobId(null as unknown as string)).toThrow();
  });
});

// ===========================================================================
// dispatchEmail — colon keys must enqueue (regression for the production throw)
// ===========================================================================
describe('dispatchEmail — BullMQ job id + business identity', () => {
  beforeEach(() => {
    // Bypass the in-memory test-mode dedup so the real DB + queue path runs.
    process.env.NODE_ENV = 'development';
  });

  it('enqueues a colon-containing business key with a BullMQ-safe jobId', async () => {
    const outcome: EmailDispatchOutcome = await dispatchEmail(baseArgs);

    expect(outcome).toBe('queued');
    expect(mockQueueAdd).toHaveBeenCalledTimes(1);

    const [jobName, jobData, jobOpts] = mockQueueAdd.mock.calls[0];
    expect(jobName).toBe('dispatch');
    expect(jobOpts.jobId).toMatch(/^email-[0-9a-f]{48}$/);
    expect(jobOpts.jobId).not.toContain(':');
    // The BullMQ id is derived from, never equal to, the business key.
    expect(jobOpts.jobId).not.toBe(COLON_KEY);
    // The worker still receives the ORIGINAL business key for its log write-back.
    expect(jobData.logIdempotencyKey).toBe(COLON_KEY);
    expect(jobData.emailType).toBe('student_credentials');
  });

  it('keeps the ORIGINAL business key as EmailDeliveryLog.idempotencyKey', async () => {
    await dispatchEmail(baseArgs);
    expect(prisma.emailDeliveryLog.create).toHaveBeenCalledTimes(1);
    const arg = (prisma.emailDeliveryLog.create as jest.Mock).mock.calls[0][0];
    // DB identity is authoritative and unchanged — NOT the hashed job id.
    expect(arg.data.idempotencyKey).toBe(COLON_KEY);
    expect(arg.data.idempotencyKey).toContain(':');
    expect(arg.data.idempotencyKey).not.toMatch(/^email-[0-9a-f]{48}$/);
  });

  it('does not collapse two different keys onto one queued job id', async () => {
    await dispatchEmail({ ...baseArgs, idempotencyKey: 'student-credentials:userId:11:resend:1' });
    await dispatchEmail({ ...baseArgs, idempotencyKey: 'student-credentials:userId:11:resend:2' });
    const ids = mockQueueAdd.mock.calls.map((c) => c[2].jobId);
    expect(ids[0]).not.toBe(ids[1]);
  });

  it('returns "deduped" (no add) when a LIVE duplicate job already exists', async () => {
    mockQueueGetJob.mockResolvedValue({ getState: async () => 'active' });
    const outcome = await dispatchEmail(baseArgs);
    expect(outcome).toBe('deduped');
    expect(mockQueueAdd).not.toHaveBeenCalled();
  });

  it('removes a retained TERMINAL (failed) job and re-enqueues', async () => {
    const remove = jest.fn().mockResolvedValue(undefined);
    mockQueueGetJob.mockResolvedValue({ getState: async () => 'failed', remove });
    const outcome = await dispatchEmail(baseArgs);
    expect(outcome).toBe('queued');
    expect(remove).toHaveBeenCalledTimes(1);
    expect(mockQueueAdd).toHaveBeenCalledTimes(1);
  });

  it('degrades to inline WITHOUT throwing when enqueue fails (never the old colon crash)', async () => {
    mockQueueAdd.mockRejectedValueOnce(new Error('Custom Id cannot contain :'));
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const outcome = await dispatchEmail(baseArgs);
    expect(outcome).toBe('inline');
    // The failure is surfaced (redacted) rather than swallowed silently.
    expect(warn).toHaveBeenCalled();
    const logged = warn.mock.calls.map((c) => String(c.join(' '))).join('\n');
    expect(logged).toContain('[emailQueue] enqueue failed');
    // No plaintext credential material may appear in the log.
    expect(logged).not.toMatch(/temporaryPassword|password/i);
    warn.mockRestore();
    // Drain the process.nextTick inline fallback so it completes inside the
    // test environment (avoids a post-teardown dynamic-import warning).
    await new Promise((r) => setTimeout(r, 50));
  });
});
