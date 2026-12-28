/* eslint-disable @typescript-eslint/no-var-requires */
/**
 * =============================================================================
 * GLOBAL JEST AFTER-ENV TEARDOWN — shared connection disposal
 * =============================================================================
 * Registered via `setupFilesAfterEnv`, so it runs in the SAME module registry
 * as each test file (Jest gives every file its own registry, but reuses ONE
 * worker process — `maxWorkers: 1` / `--runInBand`).
 *
 * WHY THIS EXISTS
 *   Several production modules memoise long-lived Redis / BullMQ connections in
 *   module scope:
 *     · config/redis.ts          — the shared ioredis singleton (`getRedis()`)
 *     · config/queue.ts          — the producer + worker connections and the
 *                                  per-topic Queue/Worker registries
 *     · queues/emailQueue.ts     — the `emails` producer/worker/redis
 *     · queues/studentImportQueue.ts     — the `student.import` set
 *     · queues/reportsSchedulerQueue.ts  — the `report.scheduled` set
 *
 *   When a suite imports app.ts (8 express-rate-limit stores call
 *   buildRateLimitStore -> getRedis()) or any queue service, those TCP sockets
 *   stay open for the lifetime of the worker process. The final test file's
 *   sockets then keep the Node event loop alive and Jest reports:
 *     "Jest did not exit one second after the test run has completed."
 *
 *   Closing the connections the CURRENT file actually created lets the process
 *   exit NATURALLY. This deliberately does NOT use `--forceExit` (that would
 *   only conceal the leak) and it never OPENS a connection — every module below
 *   creates its clients lazily, so a `require` for a file that never used it
 *   simply resolves to empty registries and the matching shutdown is a no-op.
 * =============================================================================
 */

type Closer = () => Promise<void> | void;

function collect(moduleId: string, exportName: string, closers: Closer[]): void {
  let mod: Record<string, unknown> | null = null;
  try {
    mod = require(moduleId) as Record<string, unknown>;
  } catch {
    // Module never loaded by this suite (or absent) — nothing to dispose.
    return;
  }
  const fn = mod && mod[exportName];
  if (typeof fn === 'function') {
    closers.push(() => (fn as () => Promise<void>)());
  }
}

afterAll(async () => {
  const closers: Closer[] = [];

  collect('../../config/redis', 'shutdownProducerRedis', closers);
  collect('../../config/queue', 'shutdownQueue', closers);
  collect('../../queues/emailQueue', 'shutdownEmailQueue', closers);
  collect('../../queues/studentImportQueue', 'shutdownStudentImportQueue', closers);
  collect('../../queues/reportsSchedulerQueue', 'shutdownReportsSchedulerQueue', closers);

  // Best-effort, parallel, and never throws — a disposal failure must not turn
  // a green suite red. Any connection left open will still surface as a real
  // "Jest did not exit" warning rather than being silently swallowed.
  await Promise.all(closers.map((close) => Promise.resolve().then(close).catch(() => {})));
});
