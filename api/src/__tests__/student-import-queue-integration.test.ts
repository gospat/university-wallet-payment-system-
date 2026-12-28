// =============================================================================
// STUDENT-IMPORT QUEUE — REAL BullMQ + REAL Redis INTEGRATION PROOF
// =============================================================================
// Opt-in, infrastructure-gated suite (mirrors c1c4_disposable_concurrency):
// runs ONLY when STUDENT_IMPORT_QUEUE_INTEGRATION=1 && NODE_ENV !== 'production'.
//
// WHY THIS SUITE EXISTS
//   `student-import-retry-recovery.test.ts` mocks `studentImportQueue` with an
//   in-memory convergent model. That is good unit coverage, but the recovery
//   guarantees that matter MOST live in real BullMQ semantics (duplicate-id
//   add is a silent no-op; retained failed jobs occupy the id; state
//   transitions while inspecting). This suite therefore drives the REAL
//   installed BullMQ (5.81.5) against a REAL Redis and the REAL exported
//   `enqueueStudentImport` / `inspectStudentImportJob` implementations.
//
// SAFETY / ISOLATION
//   · The suite NEVER uses the app's configured REDIS_URL or the shared/default
//     localhost:6379 listener. An explicit P1_ISOLATED_REDIS_URL is required;
//     only a credential-free loopback endpoint on a non-default port is allowed.
//   · It uses a dedicated Redis logical DB (15) and OBLITERATES the
//     `student.import` queue before/after, so it cannot disturb app data.
//   · It flips NODE_ENV/REDIS_URL only for the duration of the suite and
//     restores them in afterAll (Jest reuses the worker process across files).
//   · Every Worker/Redis connection it opens is closed in afterEach/afterAll.
//
// REALISM NOTES (learned from the real BullMQ implementation)
//   · The recovery implementation enqueues with `removeOnComplete: true`, so a
//     completed job is DELETED — completion of those jobs is proven by a
//     handler-invocation counter + observing the job disappear, NOT by reading
//     a `completed` state that no longer exists.
//   · Failed jobs are RETAINED (`removeOnFail: { count: 20 }`), so they stay
//     observable under the deterministic id.
//
// TRUTHFULNESS
//   When the gate is OFF the whole suite is registered as SKIPPED (it can never
//   be reported as passing). When the gate is ON but Redis is unreachable the
//   specs FAIL loudly rather than silently "passing" — opting in without the
//   infrastructure must never look like a successful proof. Run it locally with:
//     P1_ISOLATED_REDIS_URL=redis://127.0.0.1:16379 STUDENT_IMPORT_QUEUE_INTEGRATION=1 npx jest student-import-queue-integration
// =============================================================================

import { Queue, Worker } from 'bullmq';
import Redis from 'ioredis';
import { resolveIsolatedRedisUrl } from './helpers/isolatedRedis';

const enabled =
  process.env.STUDENT_IMPORT_QUEUE_INTEGRATION === '1' && process.env.NODE_ENV !== 'production';

// Dedicated logical DB on the explicitly authorized isolated Redis listener.
const LOCAL_REDIS_URL = enabled
  ? resolveIsolatedRedisUrl(15)
  : 'redis://127.0.0.1:16379/15';
const QUEUE_NAME = 'student.import';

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

/** Poll until the deterministic job reaches `state`, or time out. */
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

/** Poll a synchronous accessor until `pred` holds, returning the last value. */
async function waitForValue<T>(get: () => T, pred: (v: T) => boolean, timeoutMs = 10_000): Promise<T> {
  const t0 = Date.now();
  let last = get();
  while (Date.now() - t0 < timeoutMs) {
    last = get();
    if (pred(last)) return last;
    await sleep(50);
  }
  return last;
}

describeLive('Student-import queue — REAL BullMQ/Redis integration (opt-in: STUDENT_IMPORT_QUEUE_INTEGRATION=1)', () => {
  let ready = false;
  let queueMod!: typeof import('../queues/studentImportQueue');
  let control!: Queue;
  const conns: Redis[] = [];
  const workers: Worker[] = [];
  let savedEnv: Record<string, string | undefined> = {};

  // A unique, high importRunId band so this run can never collide with real runs.
  const BASE = 900_000_000 + (Math.floor(Date.now() / 1000) % 1_000_000);
  let seq = 0;
  const nextRunId = () => BASE + ++seq;

  /** A fresh Worker-safe (maxRetriesPerRequest:null) tracked connection. */
  const newConn = (): Redis => {
    const c = new Redis(LOCAL_REDIS_URL, { maxRetriesPerRequest: null });
    conns.push(c);
    return c;
  };

  /** Create a tracked Worker bound to a dedicated connection (closed per test). */
  const makeWorker = (
    handler: (job: unknown) => Promise<unknown>,
    opts: { concurrency?: number } = {},
  ): Worker => {
    const w = new Worker(QUEUE_NAME, handler as never, {
      connection: newConn(),
      concurrency: opts.concurrency ?? 1,
    });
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

  beforeAll(async () => {
    if (!enabled) {
      // Never reached when the suite is describe.skip'd; kept for safety.
      console.warn('[QUEUE-INTEGRATION SKIP] STUDENT_IMPORT_QUEUE_INTEGRATION is not enabled.');
      return;
    }

    const probe = new Redis(LOCAL_REDIS_URL, { maxRetriesPerRequest: 1, retryStrategy: () => null });
    conns.push(probe);
    try {
      await probe.ping();
    } catch (e: any) {
      console.warn(
        '[QUEUE-INTEGRATION FATAL] Redis unreachable at',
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
      queueMod = require('../queues/studentImportQueue');
    });
    expect(typeof queueMod.enqueueStudentImport).toBe('function');
    expect(typeof queueMod.inspectStudentImportJob).toBe('function');

    control = new Queue(QUEUE_NAME, { connection: newConn() });
    await control.waitUntilReady();
    await obliterate();
    ready = true;
  }, 60_000);

  afterEach(async () => {
    // Close every Worker created by the test so its handler can never consume a
    // later test's job (worker leakage was a real source of false results).
    for (const w of [...workers]) {
      await closeWorker(w);
    }
    workers.length = 0;
    if (ready) await obliterate();
  }, 30_000);

  afterAll(async () => {
    for (const w of [...workers]) {
      try { await w.close(true); } catch { /* ignore */ }
    }
    try { await obliterate(); } catch { /* ignore */ }
    try { await control?.close(); } catch { /* ignore */ }
    try { await queueMod?.shutdownStudentImportQueue?.(); } catch { /* ignore */ }
    // Close every connection this suite opened and AWAIT its terminal event so
    // the TCP socket is fully released before the worker process is asked to
    // exit — otherwise a socket that is still finishing its close keeps the
    // event loop alive and Jest reports "Jest did not exit" (Section 9). A
    // graceful `quit()` lets Redis end the session; `disconnect(false)` is the
    // fallback and also clears any pending ioredis reconnect timer.
    await Promise.all(
      conns.map(
        (c) =>
          new Promise<void>((resolve) => {
            if (c.status === 'end') return resolve();
            let settled = false;
            const done = () => {
              if (settled) return;
              settled = true;
              try { c.removeListener('end', done); c.removeListener('close', done); } catch { /* ignore */ }
              resolve();
            };
            try { c.once('end', done); c.once('close', done); } catch { /* ignore */ }
            try {
              void c.quit().catch(() => { try { c.disconnect(false); } catch { /* ignore */ } });
            } catch {
              try { c.disconnect(false); } catch { /* ignore */ }
            }
          }),
      ),
    );
    // Restore env for the next Jest file in this worker process.
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }, 30_000);

  // When the gate is ON but Redis is down, FAIL loudly — never silently pass.
  const itLive = (name: string, fn: () => Promise<void>, timeout?: number) =>
    it(name, async () => {
      if (!ready) {
        throw new Error(
          `[QUEUE-INTEGRATION] Redis unreachable at ${LOCAL_REDIS_URL}. Opted into the real BullMQ/Redis proof (STUDENT_IMPORT_QUEUE_INTEGRATION=1) without an available Redis — refusing to report a pass.`,
        );
      }
      await fn();
    }, timeout ?? 30_000);

  // ---------------------------------------------------------------------------
  // §1.1 deterministic ID works
  // ---------------------------------------------------------------------------
  itLive('1. deterministic student-import-<id> job ID is accepted by real BullMQ', async () => {
    const importRunId = nextRunId();
    const jobId = queueMod.makeStudentImportJobId(importRunId);
    expect(jobId).toBe(`student-import-${importRunId}`);

    await control.add('import', { importRunId }, { jobId });
    const job = await control.getJob(jobId);
    expect(job?.id).toBe(jobId);
    expect(await job!.getState()).toBe('waiting');
  });

  // ---------------------------------------------------------------------------
  // §1.2 adding same ID while WAITING does not create two jobs
  // ---------------------------------------------------------------------------
  itLive('2. adding the same ID while WAITING does not create a second job (silent no-op)', async () => {
    const importRunId = nextRunId();
    const jobId = queueMod.makeStudentImportJobId(importRunId);

    const first = await queueMod.enqueueStudentImport({ importRunId, strategy: 'SKIP', actorId: 1 });
    expect(first.queued).toBe(true);
    expect(first.outcome).toBe('enqueued');

    const second = await queueMod.enqueueStudentImport({ importRunId, strategy: 'SKIP', actorId: 1 });
    expect(second.queued).toBe(true);
    expect(second.outcome).toBe('already-queued');
    expect(second.observedState).toBe('waiting');

    expect((await control.getWaiting()).filter((j) => j.id === jobId).length).toBe(1);
  });

  // ---------------------------------------------------------------------------
  // §1.3 adding same ID while ACTIVE does not create independent work
  // ---------------------------------------------------------------------------
  itLive('3. adding the same ID while ACTIVE reports already-processing and runs the handler once', async () => {
    const importRunId = nextRunId();
    const jobId = queueMod.makeStudentImportJobId(importRunId);
    let invocations = 0;
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });

    const worker = makeWorker(async () => { invocations += 1; await gate; return 'ok'; });
    await worker.waitUntilReady();

    const first = await queueMod.enqueueStudentImport({ importRunId, strategy: 'SKIP', actorId: 1 });
    expect(first.outcome).toBe('enqueued');
    expect(await waitForState(control, jobId, 'active')).toBe(true);

    const second = await queueMod.enqueueStudentImport({ importRunId, strategy: 'SKIP', actorId: 1 });
    expect(second.queued).toBe(true);
    expect(second.outcome).toBe('already-processing');
    expect(second.observedState).toBe('active');
    const third = await queueMod.enqueueStudentImport({ importRunId, strategy: 'SKIP', actorId: 1 });
    expect(third.outcome).toBe('already-processing');

    release();
    // removeOnComplete:true ⇒ completion is proven by the job disappearing and
    // the handler having run exactly once (no independent second execution).
    await waitForValue(() => invocations, (v) => v >= 1, 8000);
    expect(await waitForGone(control, jobId, 8000)).toBe(true);
    expect(invocations).toBe(1);
    await closeWorker(worker);
  }, 40_000);

  // ---------------------------------------------------------------------------
  // §1.4 retained FAILED job occupies the deterministic ID
  // ---------------------------------------------------------------------------
  itLive('4. a retained FAILED job occupies the deterministic ID', async () => {
    const importRunId = nextRunId();
    const jobId = queueMod.makeStudentImportJobId(importRunId);
    await control.add('import', { importRunId }, { jobId, removeOnFail: { count: 20 }, attempts: 1 });

    const failing = makeWorker(async () => { throw new Error('intentional-failure'); });
    await failing.waitUntilReady();
    expect(await waitForState(control, jobId, 'failed')).toBe(true);
    await closeWorker(failing); // stop it before inspection so it cannot interfere

    const job = await control.getJob(jobId);
    expect(job).toBeTruthy();
    expect(await job!.getState()).toBe('failed');
    // The ID is occupied → an inspection by the implementation must see failed.
    const inspection = await queueMod.inspectStudentImportJob(importRunId);
    expect(inspection.state).toBe('failed');
    expect(inspection.exists).toBe(true);
  }, 40_000);

  // ---------------------------------------------------------------------------
  // §1.5 + §1.6 + §1.7 recovery removes FAILED and re-adds ONE executable job
  // ---------------------------------------------------------------------------
  itLive('5–7. recovery removes the retained FAILED job, re-adds exactly one executable job, consumed once', async () => {
    const importRunId = nextRunId();
    const jobId = queueMod.makeStudentImportJobId(importRunId);
    await control.add('import', { importRunId }, { jobId, removeOnFail: { count: 20 }, attempts: 1 });

    const failing = makeWorker(async () => { throw new Error('intentional-failure'); });
    await failing.waitUntilReady();
    expect(await waitForState(control, jobId, 'failed')).toBe(true);
    await closeWorker(failing);

    // REAL recovery implementation.
    const res = await queueMod.enqueueStudentImport({ importRunId, strategy: 'SKIP', actorId: 1 });
    expect(res.queued).toBe(true);
    expect(res.outcome).toBe('recovered-failed');
    expect(res.observedState).toBe('failed');

    // Exactly one executable (waiting) job now exists under the deterministic id.
    expect(await waitForState(control, jobId, 'waiting', 5000)).toBe(true);
    expect((await control.getWaiting()).filter((j) => j.id === jobId).length).toBe(1);
    expect(await control.getFailedCount()).toBe(0);

    // And it can actually be consumed — exactly once (removeOnComplete deletes it).
    let consumed = 0;
    const consumer = makeWorker(async () => { consumed += 1; return 'done'; });
    await consumer.waitUntilReady();
    await waitForValue(() => consumed, (v) => v >= 1, 8000);
    expect(await waitForGone(control, jobId, 8000)).toBe(true);

    // No second independent job for the same logical import.
    expect((await control.getWaiting()).filter((j) => j.id === jobId).length).toBe(0);
    expect((await control.getActive()).filter((j) => j.id === jobId).length).toBe(0);
    expect(consumed).toBe(1);
    await closeWorker(consumer);
  }, 50_000);

  // ---------------------------------------------------------------------------
  // §1.8 missing job can be re-enqueued
  // ---------------------------------------------------------------------------
  itLive('8. a MISSING job (no queue entry) is re-enqueued', async () => {
    const importRunId = nextRunId();
    const inspection = await queueMod.inspectStudentImportJob(importRunId);
    expect(inspection.state).toBe('missing');
    expect(inspection.exists).toBe(false);

    const res = await queueMod.enqueueStudentImport({ importRunId, strategy: 'UPDATE', actorId: 1 });
    expect(res.outcome).toBe('enqueued');
    expect(await control.getJob(queueMod.makeStudentImportJobId(importRunId))).toBeTruthy();
  });

  // ---------------------------------------------------------------------------
  // §1.9 completed-job behaviour matches the recovery implementation's assumptions
  // ---------------------------------------------------------------------------
  itLive('9. a retained COMPLETED job is not blindly requeued, and is reconciled only with allowCompletedRequeue', async () => {
    const importRunId = nextRunId();
    const jobId = queueMod.makeStudentImportJobId(importRunId);
    // removeOnComplete:false so the completed job is RETAINED and observable.
    await control.add('import', { importRunId }, { jobId, removeOnComplete: false });

    const worker = makeWorker(async () => 'ok');
    await worker.waitUntilReady();
    expect(await waitForState(control, jobId, 'completed')).toBe(true);
    await closeWorker(worker);

    const inspection = await queueMod.inspectStudentImportJob(importRunId);
    expect(inspection.state).toBe('completed');

    // Default: the implementation refuses to blindly delete/requeue a completed job.
    const noRequeue = await queueMod.enqueueStudentImport({ importRunId, strategy: 'SKIP', actorId: 1 });
    expect(noRequeue.queued).toBe(false);
    expect(noRequeue.outcome).toBe('unavailable');
    expect(noRequeue.observedState).toBe('completed');

    // With the caller's DB reconcile (run is NOT completed) → deliberate recovery.
    const requeue = await queueMod.enqueueStudentImport(
      { importRunId, strategy: 'SKIP', actorId: 1 },
      { allowCompletedRequeue: true },
    );
    expect(requeue.queued).toBe(true);
    expect(requeue.outcome).toBe('recovered-completed');
    expect(await waitForState(control, jobId, 'waiting', 5000)).toBe(true);
  }, 40_000);

  // ---------------------------------------------------------------------------
  // §1.10 inspection distinguishes MISSING from UNREACHABLE/indeterminate
  // ---------------------------------------------------------------------------
  itLive('10. inspection reports “unknown/indeterminate” (NOT missing) when Redis is unreachable', async () => {
    // Fresh module registry pointed at a dead endpoint — config/redis.ts reads
    // REDIS_URL at import, so this copy is independent of the live one.
    let isolated: { state: string; reachable: boolean; exists: boolean } | null = null;
    await jest.isolateModulesAsync(async () => {
      const prevUrl = process.env.REDIS_URL;
      const prevNodeEnv = process.env.NODE_ENV;
      process.env.REDIS_URL = 'redis://127.0.0.1:1/0'; // nothing listens on :1
      process.env.NODE_ENV = 'development';
      process.env.QUEUE_DISABLE_WORKERS = 'true';
      try {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const deadMod = require('../queues/studentImportQueue');
        isolated = await deadMod.inspectStudentImportJob(4242);
        // Close the dead-endpoint producers so no socket/timer leaks out.
        await deadMod.shutdownStudentImportQueue();
      } finally {
        process.env.REDIS_URL = prevUrl;
        process.env.NODE_ENV = prevNodeEnv;
      }
    });

    expect(isolated).not.toBeNull();
    expect(isolated!.reachable).toBe(false);
    expect(isolated!.state).toBe('unknown');
    expect(isolated!.state).not.toBe('missing');

    // Control: the live endpoint reports a genuine `missing`.
    const live = await queueMod.inspectStudentImportJob(nextRunId());
    expect(live.state).toBe('missing');
    expect(live.reachable).toBe(true);
  }, 40_000);

  // ---------------------------------------------------------------------------
  // §4 stale-job remove/re-add RACES
  // ---------------------------------------------------------------------------
  itLive('§4.a two simultaneous FAILED recoveries converge onto ONE logical job', async () => {
    const importRunId = nextRunId();
    const jobId = queueMod.makeStudentImportJobId(importRunId);
    await control.add('import', { importRunId }, { jobId, removeOnFail: { count: 20 }, attempts: 1 });

    const failing = makeWorker(async () => { throw new Error('intentional-failure'); });
    await failing.waitUntilReady();
    expect(await waitForState(control, jobId, 'failed')).toBe(true);
    await closeWorker(failing);

    // Both callers observe FAILED and both reach enqueue.
    const [a, b] = await Promise.all([
      queueMod.enqueueStudentImport({ importRunId, strategy: 'SKIP', actorId: 1 }),
      queueMod.enqueueStudentImport({ importRunId, strategy: 'SKIP', actorId: 2 }),
    ]);
    for (const r of [a, b]) expect(r.queued).toBe(true);

    // Deterministic id ⇒ one logical executable job, regardless of who "won".
    await waitForState(control, jobId, 'waiting', 5000);
    const waiting = (await control.getWaiting()).filter((j) => j.id === jobId);
    const active = (await control.getActive()).filter((j) => j.id === jobId);
    expect(waiting.length + active.length).toBe(1);

    let consumed = 0;
    const consumer = makeWorker(async () => { consumed += 1; return 'ok'; });
    await consumer.waitUntilReady();
    await waitForValue(() => consumed, (v) => v >= 1, 8000);
    expect(await waitForGone(control, jobId, 8000)).toBe(true);
    expect(consumed).toBe(1);
    await closeWorker(consumer);
  }, 50_000);

  itLive('§4.b job removed between the caller’s inspect and the enqueue → enqueue still converges (one job)', async () => {
    const importRunId = nextRunId();
    const jobId = queueMod.makeStudentImportJobId(importRunId);

    // Caller inspects a retained FAILED job …
    await control.add('import', { importRunId }, { jobId, removeOnFail: { count: 20 }, attempts: 1 });
    const failing = makeWorker(async () => { throw new Error('intentional-failure'); });
    await failing.waitUntilReady();
    expect(await waitForState(control, jobId, 'failed')).toBe(true);
    await closeWorker(failing);
    expect((await queueMod.inspectStudentImportJob(importRunId)).state).toBe('failed');

    // … but between that inspect and our enqueue, another actor removes it and
    // re-adds a WAITING job under the same deterministic id.
    const stale = await control.getJob(jobId);
    await stale!.remove();
    await control.add('import', { importRunId }, { jobId });

    const res = await queueMod.enqueueStudentImport({ importRunId, strategy: 'SKIP', actorId: 1 });
    // The implementation re-inspects inside enqueue and must NOT add a duplicate.
    expect(res.queued).toBe(true);
    expect(res.outcome).toBe('already-queued');
    expect((await control.getWaiting()).filter((j) => j.id === jobId).length).toBe(1);
  }, 50_000);

  itLive('§4.c WAITING → ACTIVE between the caller’s inspect and the enqueue yields already-processing', async () => {
    const importRunId = nextRunId();
    const jobId = queueMod.makeStudentImportJobId(importRunId);
    await control.add('import', { importRunId }, { jobId });
    expect((await queueMod.inspectStudentImportJob(importRunId)).state).toBe('waiting');

    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const worker = makeWorker(async () => { await gate; return 'ok'; });
    await worker.waitUntilReady();
    // The worker picks it up before our enqueue runs.
    expect(await waitForState(control, jobId, 'active')).toBe(true);

    const res = await queueMod.enqueueStudentImport({ importRunId, strategy: 'SKIP', actorId: 1 });
    expect(res.queued).toBe(true);
    expect(res.outcome).toBe('already-processing');

    release();
    // This job was added via control.add WITHOUT removeOnComplete, so it is
    // RETAINED and observable as completed (unlike the implementation's jobs).
    expect(await waitForState(control, jobId, 'completed', 8000)).toBe(true);
    await closeWorker(worker);
  }, 40_000);

  itLive('§4.d crash after stale-removal but before re-add leaves a recoverable state', async () => {
    const importRunId = nextRunId();
    const jobId = queueMod.makeStudentImportJobId(importRunId);
    await control.add('import', { importRunId }, { jobId, removeOnFail: { count: 20 }, attempts: 1 });

    const failing = makeWorker(async () => { throw new Error('intentional-failure'); });
    await failing.waitUntilReady();
    expect(await waitForState(control, jobId, 'failed')).toBe(true);
    await closeWorker(failing);

    // Simulate the crash window: the FAILED job is gone, but no replacement was
    // ever added (process died after removal, before re-add).
    await (await control.getJob(jobId))!.remove();
    expect((await queueMod.inspectStudentImportJob(importRunId)).state).toBe('missing');

    // A later retry finds `missing` and safely enqueues the deterministic job.
    const res = await queueMod.enqueueStudentImport({ importRunId, strategy: 'SKIP', actorId: 1 });
    expect(res.outcome).toBe('enqueued');
    expect(await waitForState(control, jobId, 'waiting', 5000)).toBe(true);
    expect((await control.getWaiting()).filter((j) => j.id === jobId).length).toBe(1);
  }, 50_000);

  itLive('§4.e Redis error after stale-removal but before re-add → honest `unavailable`, no duplicate, recoverable', async () => {
    const importRunId = nextRunId();
    const jobId = queueMod.makeStudentImportJobId(importRunId);
    await control.add('import', { importRunId }, { jobId, removeOnFail: { count: 20 }, attempts: 1 });

    const failing = makeWorker(async () => { throw new Error('intentional-failure'); });
    await failing.waitUntilReady();
    expect(await waitForState(control, jobId, 'failed')).toBe(true);
    await closeWorker(failing);

    // Stale removal succeeds (the FAILED job is gone) …
    await (await control.getJob(jobId))!.remove();
    expect(await control.getJob(jobId)).toBeFalsy();

    // … then the producer Redis becomes unreachable BEFORE the re-add. The
    // implementation must report `unavailable` (never a false success) and must
    // not leave a duplicate / partial job behind.
    let duringOutage: { queued: boolean; outcome: string } | null = null;
    await jest.isolateModulesAsync(async () => {
      const prevUrl = process.env.REDIS_URL;
      const prevNodeEnv = process.env.NODE_ENV;
      process.env.REDIS_URL = 'redis://127.0.0.1:1/0';
      process.env.NODE_ENV = 'development';
      process.env.QUEUE_DISABLE_WORKERS = 'true';
      try {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const deadMod = require('../queues/studentImportQueue');
        duringOutage = await deadMod.enqueueStudentImport({ importRunId, strategy: 'SKIP', actorId: 1 });
        await deadMod.shutdownStudentImportQueue();
        // The isolated registry owns SEPARATE copies of the shared infra
        // (config/redis singleton, config/queue producer/worker). Dispose them
        // too — otherwise a socket from the isolated module graph can outlive
        // the run and keep the worker process's event loop alive (§9).
        try { require('../config/redis').shutdownProducerRedis?.(); } catch { /* ignore */ }
        try { await require('../config/queue').shutdownQueue?.(); } catch { /* ignore */ }
      } finally {
        process.env.REDIS_URL = prevUrl;
        process.env.NODE_ENV = prevNodeEnv;
      }
    });

    expect(duringOutage!.outcome).toBe('unavailable');
    expect(duringOutage!.queued).toBe(false);
    expect(await control.getJob(jobId)).toBeFalsy(); // no duplicate/partial job created

    // Recoverable: once Redis is reachable again, a retry re-enqueues exactly one job.
    const res = await queueMod.enqueueStudentImport({ importRunId, strategy: 'SKIP', actorId: 1 });
    expect(res.outcome).toBe('enqueued');
    expect(await waitForState(control, jobId, 'waiting', 5000)).toBe(true);
    expect((await control.getWaiting()).filter((j) => j.id === jobId).length).toBe(1);
  }, 50_000);
});
