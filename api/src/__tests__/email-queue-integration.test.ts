// =============================================================================
// EMAIL QUEUE — REAL BullMQ + REAL Redis INTEGRATION PROOF (§10)
// =============================================================================
// Opt-in, infrastructure-gated suite: runs ONLY when EMAIL_QUEUE_INTEGRATION=1
// && NODE_ENV !== 'production'.
//
// WHY THIS SUITE EXISTS
//   The production defect — the admin "Resend Credentials" flow returning 202
//   but never delivering — was caused by passing a business idempotency key
//   containing ':' straight to BullMQ as `jobId`. Real BullMQ (5.81.5) THROWS
//   ("Custom Id cannot contain :") on `queue.add()`, which the email flow
//   swallowed into an inline fallback. Unit tests with a mocked Queue cannot
//   prove this; only real BullMQ against real Redis can. This suite drives the
//   REAL installed BullMQ + REAL exported dispatchEmail/makeEmailJobId against
//   a REAL Redis, with only Prisma doubled in-memory.
//
// SAFETY / ISOLATION
//   · It NEVER uses the app's configured REDIS_URL or the shared/default
//     localhost:6379 listener. An explicit P1_ISOLATED_REDIS_URL is required;
//     only a credential-free loopback endpoint on a non-default port is allowed.
//   · It uses a dedicated Redis logical DB (14) and OBLITERATES the `emails`
//     queue before/after, so it cannot disturb app data.
//   · Prisma is mocked in-memory — NO real database is touched.
//   · It flips NODE_ENV/REDIS_URL only for the duration of the suite and
//     restores them in afterAll (Jest reuses the worker process across files).
//   · Every Worker/Redis connection it opens is closed in afterEach/afterAll.
//
// TRUTHFULNESS
//   Gate OFF ⇒ the whole suite is SKIPPED (never reported as passing). Gate ON
//   but Redis unreachable ⇒ the specs FAIL loudly. Opting in without the
//   infrastructure must never look like a successful proof. Run locally with:
//     P1_ISOLATED_REDIS_URL=redis://127.0.0.1:16379 EMAIL_QUEUE_INTEGRATION=1 npx jest email-queue-integration
// =============================================================================

import { Queue, Worker } from 'bullmq';
import Redis from 'ioredis';
import { resolveIsolatedRedisUrl } from './helpers/isolatedRedis';

const enabled =
  process.env.EMAIL_QUEUE_INTEGRATION === '1' && process.env.NODE_ENV !== 'production';

const LOCAL_REDIS_URL = enabled
  ? resolveIsolatedRedisUrl(14)
  : 'redis://127.0.0.1:16379/14';
const QUEUE_NAME = 'emails';

/** Gate OFF ⇒ the suite is skipped (never counted as a pass). */
const describeLive = enabled ? describe : describe.skip;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function assertLoopback(url: string): void {
  const host = new URL(url).hostname;
  if (host !== '127.0.0.1' && host !== 'localhost' && host !== '::1') {
    throw new Error(`Refusing to run integration proof against non-loopback Redis host: ${host}`);
  }
}
assertLoopback(LOCAL_REDIS_URL);

// ---------------------------------------------------------------------------
// In-memory Prisma double for EmailDeliveryLog — the durable business-identity
// layer. Shared across the suite so the DB-authoritative dedup is exercised.
// ---------------------------------------------------------------------------
type LogRow = { id: bigint; idempotencyKey: string; status: string; lastError: string | null; retryAfter: Date | null };

const logStore: LogRow[] = [];
let nextLogId = 1n;

const prismaMock: any = {
  emailDeliveryLog: {
    findFirst: jest.fn((a: any) => {
      const key = a?.where?.idempotencyKey;
      const row = logStore.find((r) => r.idempotencyKey === key);
      return Promise.resolve(row ? { id: row.id, status: row.status } : null);
    }),
    create: jest.fn((a: any) => {
      const key = String(a?.data?.idempotencyKey);
      if (logStore.some((r) => r.idempotencyKey === key)) {
        const err: any = new Error('Unique constraint failed on the fields: (`idempotencyKey`)');
        err.code = 'P2002';
        return Promise.reject(err);
      }
      const row: LogRow = {
        id: nextLogId++,
        idempotencyKey: key,
        status: String(a?.data?.status ?? 'PENDING'),
        lastError: null,
        retryAfter: null,
      };
      logStore.push(row);
      return Promise.resolve({ id: row.id });
    }),
    update: jest.fn((a: any) => {
      const row = logStore.find((r) => r.id === a?.where?.id);
      if (row) Object.assign(row, a?.data ?? {});
      return Promise.resolve(row ? { id: row.id } : null);
    }),
    updateMany: jest.fn((a: any) => {
      const row = logStore.find((r) => r.idempotencyKey === a?.where?.idempotencyKey);
      if (row) Object.assign(row, a?.data ?? {});
      return Promise.resolve({ count: row ? 1 : 0 });
    }),
  },
};

jest.mock('../config/database', () => ({ __esModule: true, default: prismaMock }));

/** Poll until the deterministic job exists in `state`, or time out. */
async function waitForState(queue: Queue, jobId: string, state: string, timeoutMs = 10_000): Promise<boolean> {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const job = await queue.getJob(jobId);
    if (job && (await job.getState()) === state) return true;
    await sleep(50);
  }
  return false;
}

/** Poll until the deterministic job no longer exists (e.g. removed on complete). */
async function waitForGone(queue: Queue, jobId: string, timeoutMs = 10_000): Promise<boolean> {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    if (!(await queue.getJob(jobId))) return true;
    await sleep(50);
  }
  return false;
}

describeLive('Email queue — REAL BullMQ/Redis integration (opt-in: EMAIL_QUEUE_INTEGRATION=1)', () => {
  let ready = false;
  let emailMod!: typeof import('../queues/emailQueue');
  let control!: Queue;
  const conns: Redis[] = [];
  const workers: Worker[] = [];
  let savedEnv: Record<string, string | undefined> = {};
  let seq = 0;

  const newConn = (): Redis => {
    const c = new Redis(LOCAL_REDIS_URL, { maxRetriesPerRequest: null });
    conns.push(c);
    return c;
  };

  const makeWorker = (handler: (job: unknown) => Promise<unknown>): Worker => {
    const w = new Worker(QUEUE_NAME, handler as never, { connection: newConn(), concurrency: 1 });
    workers.push(w);
    return w;
  };

  const closeWorker = async (w: Worker): Promise<void> => {
    try {
      await w.close(true);
    } catch {
      /* already closing/closed */
    }
    const i = workers.indexOf(w);
    if (i >= 0) workers.splice(i, 1);
  };

  async function obliterate(): Promise<void> {
    try {
      await control.obliterate({ force: true });
    } catch {
      /* queue may be empty / already gone */
    }
  }

  /** A fresh colon-bearing business key per call. */
  const businessKey = () => `student-credentials:userId:${++seq}:resend:${Date.now()}`;

  beforeAll(async () => {
    if (!enabled) {
      console.warn('[EMAIL-QUEUE-INTEGRATION SKIP] EMAIL_QUEUE_INTEGRATION is not enabled.');
      return;
    }

    const probe = new Redis(LOCAL_REDIS_URL, { maxRetriesPerRequest: 1, retryStrategy: () => null });
    conns.push(probe);
    try {
      await probe.ping();
    } catch (e: any) {
      console.warn(
        '[EMAIL-QUEUE-INTEGRATION FATAL] Redis unreachable at',
        LOCAL_REDIS_URL,
        '—',
        e?.code || e?.message,
        '— the opted-in proof will FAIL rather than silently pass.',
      );
      return;
    }

    // Flip env for the REAL module so it stops short-circuiting under NODE_ENV=test.
    savedEnv = {
      NODE_ENV: process.env.NODE_ENV,
      REDIS_URL: process.env.REDIS_URL,
      QUEUE_DISABLE_WORKERS: process.env.QUEUE_DISABLE_WORKERS,
      REDIS_LAZY_CONNECT: process.env.REDIS_LAZY_CONNECT,
    };
    process.env.NODE_ENV = 'development';
    process.env.REDIS_URL = LOCAL_REDIS_URL;
    process.env.QUEUE_DISABLE_WORKERS = 'true'; // suppress the module's own worker
    process.env.REDIS_LAZY_CONNECT = 'true';

    // Fresh module registry so config/redis.ts reads the local REDIS_URL above.
    await jest.isolateModulesAsync(async () => {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      emailMod = require('../queues/emailQueue');
    });
    expect(typeof emailMod.dispatchEmail).toBe('function');
    expect(typeof emailMod.makeEmailJobId).toBe('function');

    control = new Queue(QUEUE_NAME, { connection: newConn() });
    await control.waitUntilReady();
    await obliterate();
    ready = true;
  }, 60_000);

  afterEach(async () => {
    for (const w of [...workers]) {
      await closeWorker(w);
    }
    workers.length = 0;
    logStore.length = 0;
    if (ready) await obliterate();
  }, 30_000);

  afterAll(async () => {
    for (const w of [...workers]) {
      try { await w.close(true); } catch { /* ignore */ }
    }
    try { await obliterate(); } catch { /* ignore */ }
    try { await control?.close(); } catch { /* ignore */ }
    try { await emailMod?.shutdownEmailQueue?.(); } catch { /* ignore */ }
    for (const c of conns) {
      try { c.disconnect(false); } catch { /* ignore */ }
    }
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }, 30_000);

  // Gate ON but Redis down ⇒ FAIL loudly, never silently pass.
  const itLive = (name: string, fn: () => Promise<void>, timeout?: number) =>
    it(name, async () => {
      if (!ready) {
        throw new Error(
          `[EMAIL-QUEUE-INTEGRATION] Redis unreachable at ${LOCAL_REDIS_URL}. Opted into the real BullMQ/Redis proof (EMAIL_QUEUE_INTEGRATION=1) without an available Redis — refusing to report a pass.`,
        );
      }
      await fn();
    }, timeout ?? 30_000);

  const args = (key: string) => ({
    emailType: 'student_credentials',
    recipientId: 11,
    reference: 'user:11:resend',
    to: 'student11@uni.edu.ng',
    idempotencyKey: key,
    payload: { userId: 11, firstName: 'Chidi', lastName: 'Okafor', email: 'student11@uni.edu.ng' },
  });

  // 1 ─────────────────────────────────────────────────────────────────────────
  itLive('1. the derived id is colon-free, bounded and ACCEPTED by real BullMQ', async () => {
    const key = businessKey();
    const jobId = emailMod.makeEmailJobId(key);
    expect(jobId).toMatch(/^email-[0-9a-f]{48}$/);
    expect(jobId.length).toBe(54);
    expect(jobId).not.toContain(':');

    await control.add('dispatch', { logIdempotencyKey: key }, { jobId });
    const job = await control.getJob(jobId);
    expect(job?.id).toBe(jobId);
    expect(await job!.getState()).toBe('waiting');
  });

  // 2 ─────────────────────────────────────────────────────────────────────────
  itLive('2. REGRESSION: real BullMQ REJECTS the raw colon-bearing key as jobId', async () => {
    const key = businessKey();
    await expect(control.add('dispatch', {}, { jobId: key })).rejects.toThrow(/cannot contain/i);
    // The queue is untouched by the rejected add.
    expect(await control.getJob(key)).toBeFalsy();
  });

  // 3 ─────────────────────────────────────────────────────────────────────────
  itLive('3. adding the same derived id while WAITING does not create a second job', async () => {
    const key = businessKey();
    const jobId = emailMod.makeEmailJobId(key);
    await control.add('dispatch', {}, { jobId });
    await control.add('dispatch', {}, { jobId });
    const waiting = (await control.getWaiting()).filter((j) => j.id === jobId);
    expect(waiting.length).toBe(1);
  });

  // 4 ─────────────────────────────────────────────────────────────────────────
  itLive('4. real dispatchEmail ENQUEUES under the derived id and preserves the business key', async () => {
    const key = businessKey();
    const outcome = await emailMod.dispatchEmail(args(key) as any);
    expect(outcome).toBe('queued');

    const jobId = emailMod.makeEmailJobId(key);
    const job = await control.getJob(jobId);
    expect(job?.id).toBe(jobId);
    // The DURABLE business identity (with ':') round-trips through Redis intact.
    expect(job!.data.logIdempotencyKey).toBe(key);
    expect((job!.data.logIdempotencyKey as string)).toContain(':');
  });

  // 5 ─────────────────────────────────────────────────────────────────────────
  itLive('5. a repeat dispatch is durably deduped — no second job is created', async () => {
    const key = businessKey();
    const first = await emailMod.dispatchEmail(args(key) as any);
    const second = await emailMod.dispatchEmail(args(key) as any);
    expect(first).toBe('queued');
    expect(second).toBe('deduped');

    const jobId = emailMod.makeEmailJobId(key);
    const waiting = (await control.getWaiting()).filter((j) => j.id === jobId);
    expect(waiting.length).toBe(1);
  });

  // 6 ─────────────────────────────────────────────────────────────────────────
  itLive('6. distinct business keys never collapse onto the same derived id (collision-free)', async () => {
    const keys = Array.from({ length: 1000 }, (_, i) => `k:${i}:v:${i * 7}`);
    const ids = keys.map((k) => emailMod.makeEmailJobId(k));
    expect(new Set(ids).size).toBe(ids.length);

    // And real BullMQ accepts a representative slice of them.
    const slice = ids.slice(0, 100);
    await Promise.all(slice.map((id) => control.add('dispatch', {}, { jobId: id })));
    const waiting = await control.getWaiting();
    const present = new Set(waiting.map((j) => j.id));
    for (const id of slice) expect(present.has(id)).toBe(true);
  }, 40_000);

  // 7 ─────────────────────────────────────────────────────────────────────────
  itLive('7. a retained FAILED job under the derived id is replaced by exactly one executable job', async () => {
    const key = businessKey();
    const jobId = emailMod.makeEmailJobId(key);

    // Seed a durable log row in FAILED state and a retained failed job.
    logStore.push({ id: nextLogId++, idempotencyKey: key.slice(0, 128), status: 'FAILED', lastError: 'x', retryAfter: null });
    await control.add('dispatch', {}, { jobId, removeOnFail: { count: 5 }, attempts: 1 });

    const failing = makeWorker(async () => { throw new Error('intentional-failure'); });
    await failing.waitUntilReady();
    expect(await waitForState(control, jobId, 'failed')).toBe(true);
    await closeWorker(failing);

    // Real dispatchEmail: DB says FAILED (→ reset to PENDING + enqueue) and the
    // retained failed transport job must be removed before re-adding.
    const outcome = await emailMod.dispatchEmail(args(key) as any);
    expect(outcome).toBe('queued');
    expect(await waitForState(control, jobId, 'waiting', 5000)).toBe(true);
    const waiting = (await control.getWaiting()).filter((j) => j.id === jobId);
    const active = (await control.getActive()).filter((j) => j.id === jobId);
    expect(waiting.length + active.length).toBe(1);
    expect(await control.getFailedCount()).toBe(0);
  }, 40_000);

  // 8 ─────────────────────────────────────────────────────────────────────────
  itLive('8. a live (WAITING) job under the derived id is reported deduped by real dispatchEmail', async () => {
    const key = businessKey();
    const jobId = emailMod.makeEmailJobId(key);

    // A live delivery already exists in the transport under this deterministic id.
    await control.add('dispatch', {}, { jobId });
    expect(await waitForState(control, jobId, 'waiting')).toBe(true);

    const outcome = await emailMod.dispatchEmail(args(key) as any);
    expect(outcome).toBe('deduped');
    expect((await control.getWaiting()).filter((j) => j.id === jobId).length).toBe(1);
  });

  // 9 ─────────────────────────────────────────────────────────────────────────
  itLive('9. pathological business keys still yield a bounded, BullMQ-acceptable id', async () => {
    const long = 'x:'.repeat(2500); // 5,000 chars of colons
    const weird = 'student-credentials:userId:1:resend:🙂:tab\t:newline\n';
    for (const key of [long, weird]) {
      const jobId = emailMod.makeEmailJobId(key);
      expect(jobId).toMatch(/^email-[0-9a-f]{48}$/);
      expect(jobId.length).toBe(54);
      await control.add('dispatch', {}, { jobId });
      expect(await control.getJob(jobId)).toBeTruthy();
    }
    // The raw long key would be an invalid id — it is never used verbatim.
    await expect(control.add('dispatch', {}, { jobId: long })).rejects.toThrow(/cannot contain/i);
  });

  // 10 ────────────────────────────────────────────────────────────────────────
  itLive('10. concurrent dispatch of the SAME key converges to one job', async () => {
    const key = businessKey();
    const results = await Promise.all([
      emailMod.dispatchEmail(args(key) as any),
      emailMod.dispatchEmail(args(key) as any),
    ]);
    // One may win the DB insert ('queued'); the other is durably deduped.
    expect(results.filter((r) => r === 'queued').length).toBeGreaterThanOrEqual(1);
    expect(results.every((r) => r === 'queued' || r === 'deduped')).toBe(true);

    const jobId = emailMod.makeEmailJobId(key);
    const waiting = (await control.getWaiting()).filter((j) => j.id === jobId);
    const active = (await control.getActive()).filter((j) => j.id === jobId);
    expect(waiting.length + active.length).toBe(1);
  }, 40_000);

  // 11 ────────────────────────────────────────────────────────────────────────
  itLive('11. a real Worker consumes the derived-id job (removeOnComplete deletes it)', async () => {
    const key = businessKey();
    const jobId = emailMod.makeEmailJobId(key);
    let consumed = 0;
    const worker = makeWorker(async () => { consumed += 1; return 'ok'; });
    await worker.waitUntilReady();

    const outcome = await emailMod.dispatchEmail(args(key) as any);
    expect(outcome).toBe('queued');
    // removeOnComplete:true ⇒ completion is proven by the job disappearing.
    expect(await waitForGone(control, jobId, 10_000)).toBe(true);
    expect(consumed).toBe(1);
    await closeWorker(worker);
  }, 40_000);

  // 12 ────────────────────────────────────────────────────────────────────────
  itLive('12. the mapping is non-lossy: keys differing only by separator stay distinct', async () => {
    const pairs: Array<[string, string]> = [
      ['a:b:c', 'a-b-c'],
      ['a:b:c', 'a:b:c '],
      ['x:1', 'x:01'],
    ];
    for (const [a, b] of pairs) {
      expect(emailMod.makeEmailJobId(a)).not.toBe(emailMod.makeEmailJobId(b));
    }
  });

  /** Seed a durable EmailDeliveryLog row for `key` in an explicit status. */
  const seedLog = (key: string, status: string) => {
    logStore.push({ id: nextLogId++, idempotencyKey: key.slice(0, 128), status, lastError: null, retryAfter: null });
  };

  // 13 ────────────────────────────────────────────────────────────────────────
  // §2 Case A — durable SENT + a COMPLETED BullMQ transport job. The database
  // business record is authoritative: a repeated dispatch MUST NOT deliver again
  // regardless of how the transport job ended.
  itLive('13. §2-A: durable SENT + COMPLETED job → repeat dispatch deduped, no provider delivery', async () => {
    const key = businessKey();
    const jobId = emailMod.makeEmailJobId(key);
    seedLog(key, 'SENT');

    // A retained COMPLETED job exists under the derived transport id.
    await control.add('dispatch', {}, { jobId, removeOnComplete: false });
    const worker = makeWorker(async () => 'ok');
    await worker.waitUntilReady();
    expect(await waitForState(control, jobId, 'completed')).toBe(true);
    await closeWorker(worker);

    const outcome = await emailMod.dispatchEmail(args(key) as any);
    expect(outcome).toBe('deduped');

    // No new delivery was enqueued; the completed job was left untouched.
    const live = (await control.getWaiting()).concat(await control.getActive()).filter((j) => j.id === jobId);
    expect(live.length).toBe(0);
    expect((await control.getJob(jobId)!.then((j) => j?.getState()))).toBe('completed');
  }, 40_000);

  // 14 ────────────────────────────────────────────────────────────────────────
  // §2 Case B — durable SENT + MISSING BullMQ job. Losing the transport job must
  // never resurrect a delivery for an already-SENT business key.
  itLive('14. §2-B: durable SENT + MISSING job → repeat dispatch does not recreate/send', async () => {
    const key = businessKey();
    const jobId = emailMod.makeEmailJobId(key);
    seedLog(key, 'SENT');

    // The transport job does not exist at all.
    expect(await control.getJob(jobId)).toBeFalsy();

    const outcome = await emailMod.dispatchEmail(args(key) as any);
    expect(outcome).toBe('deduped');
    // Still no transport job was created for a SENT business key.
    expect(await control.getJob(jobId)).toBeFalsy();
  });

  // 15 ────────────────────────────────────────────────────────────────────────
  // §2 Case C — durable SENT + FAILED BullMQ job. Transport says FAILED, but the
  // durable business record says SENT — the business record wins, no resend.
  itLive('15. §2-C: durable SENT + FAILED job → repeat dispatch does not resend on transport state', async () => {
    const key = businessKey();
    const jobId = emailMod.makeEmailJobId(key);
    seedLog(key, 'SENT');

    await control.add('dispatch', {}, { jobId, removeOnFail: { count: 5 }, attempts: 1 });
    const failing = makeWorker(async () => { throw new Error('intentional-failure'); });
    await failing.waitUntilReady();
    expect(await waitForState(control, jobId, 'failed')).toBe(true);
    await closeWorker(failing);

    const outcome = await emailMod.dispatchEmail(args(key) as any);
    expect(outcome).toBe('deduped');

    // The retained failed job was NOT removed and no new job was enqueued.
    expect((await control.getWaiting()).filter((j) => j.id === jobId).length).toBe(0);
    expect((await control.getJob(jobId)!.then((j) => j?.getState()))).toBe('failed');
  }, 40_000);

  // 16 ────────────────────────────────────────────────────────────────────────
  // §2 Case F — concurrent identical dispatch (real Redis). At most ONE provider
  // delivery is enqueued; the durable business record arbitrates the winner.
  itLive('16. §2-F: concurrent identical dispatch converges to at most one delivery', async () => {
    const key = businessKey();
    const results = await Promise.all([
      emailMod.dispatchEmail(args(key) as any),
      emailMod.dispatchEmail(args(key) as any),
    ]);
    expect(results.every((r) => r === 'queued' || r === 'deduped')).toBe(true);
    expect(results.filter((r) => r === 'queued').length).toBeLessThanOrEqual(1);

    const jobId = emailMod.makeEmailJobId(key);
    const waiting = (await control.getWaiting()).filter((j) => j.id === jobId);
    const active = (await control.getActive()).filter((j) => j.id === jobId);
    expect(waiting.length + active.length).toBeLessThanOrEqual(1);
  }, 40_000);
});
