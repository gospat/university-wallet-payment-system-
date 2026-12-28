// =============================================================================
// Student Import Queue — BullMQ driver for the chunked bulk-import engine.
//
// Mirrors the structure of queues/emailQueue.ts:
//   * a lazily-built producer Queue
//   * a dedicated worker Redis connection + Worker
//   * a graceful shutdown hook wired into server.ts
//
// If Redis is unavailable, the enqueue does NOT run the engine inline. Running
// an unbounded admin import inside the payment API process would let batch work
// compete with payment traffic (D2). Instead the enqueue reports `queued:false`
// and the caller preserves the fully persisted, retryable run and returns a
// controlled response.
// =============================================================================

import { Queue, Worker } from 'bullmq';
import Redis from 'ioredis';
import { createBullmqProducerConnection, createBullmqWorkerConnection } from '../config/redis';
import { runStudentImport } from '../services/studentImportRunner';
import { redactForLog } from '../utils/redact';

let _importQueue: Queue | null = null;
let _importProducerRedis: InstanceType<typeof Redis> | null = null;
let _importWorkerRedis: InstanceType<typeof Redis> | null = null;
let _importWorker: Worker | null = null;

export interface EnqueueStudentImportData {
  importRunId: number;
  strategy: 'SKIP' | 'UPDATE';
  actorId: number;
  ip?: string;
  userAgent?: string;
  sendCredentialEmails?: boolean;
  studentImportId?: number | null;
}

/**
 * The BullMQ states the recovery workflow reasons about. `missing` = no job for
 * the deterministic id; `unknown` = the producer Redis could not be reached,
 * so the queue state is INDETERMINATE (never conflate it with `missing`).
 */
export type StudentImportQueueState =
  | 'waiting'
  | 'waiting-children'
  | 'delayed'
  | 'prioritized'
  | 'active'
  | 'failed'
  | 'completed'
  | 'missing'
  | 'unknown';

export interface StudentImportQueueInspection {
  jobId: string;
  /** false when the producer Redis is unreachable (state is then `unknown`). */
  reachable: boolean;
  exists: boolean;
  state: StudentImportQueueState;
}

export type StudentImportEnqueueOutcome =
  | 'enqueued'
  | 'already-queued'
  | 'already-processing'
  | 'recovered-failed'
  | 'recovered-completed'
  | 'unavailable';

export interface EnqueueStudentImportResult {
  jobId: string | null;
  queued: boolean;
  outcome: StudentImportEnqueueOutcome;
  /** The queue state observed BEFORE any recovery (observability/tests). */
  observedState?: StudentImportQueueState;
}

/** States that mean "the logical execution is already scheduled" (no new work). */
const SCHEDULED_STATES = new Set<StudentImportQueueState>([
  'waiting',
  'waiting-children',
  'delayed',
  'prioritized',
]);

function normalizeQueueState(raw: string | null | undefined): StudentImportQueueState {
  switch (raw) {
    case 'waiting':
    case 'waiting-children':
    case 'delayed':
    case 'prioritized':
    case 'active':
    case 'failed':
    case 'completed':
      return raw;
    default:
      return 'unknown';
  }
}

/** Deterministic job options — identical for add and re-add so jobs are stable. */
function jobOptions(jobId: string) {
  return { jobId, removeOnComplete: true, removeOnFail: { count: 20 } } as const;
}

async function readJobState(q: Queue, jobId: string): Promise<StudentImportQueueInspection> {
  const job = await q.getJob(jobId);
  if (!job) return { jobId, reachable: true, exists: false, state: 'missing' };
  return { jobId, reachable: true, exists: true, state: normalizeQueueState(await job.getState()) };
}

function ensureQueue(): Queue | null {
  if (_importQueue) return _importQueue;
  try {
    if (!_importProducerRedis) {
      const LAZY = process.env.REDIS_LAZY_CONNECT === 'true' || process.env.QUEUE_DISABLE_WORKERS === 'true' || process.env.NODE_ENV === 'test';
      _importProducerRedis = createBullmqProducerConnection({
        maxRetriesPerRequest: LAZY ? 0 : 1,
        enableReadyCheck: !LAZY,
        connectTimeout: LAZY ? 400 : 1500,
        commandTimeout: LAZY ? 600 : 2000,
        lazyConnect: true,
        retryStrategy: () => null,
      });
      if (!LAZY) {
        _importProducerRedis.connect().catch(() => { /* inline fallback handles Redis down */ });
      }
    }
    const q = new Queue('student.import', {
      connection: _importProducerRedis,
      defaultJobOptions: {
        removeOnComplete: true,
        removeOnFail: { count: 20 },
      },
    });
    _importQueue = q;
    return q;
  } catch {
    return null;
  }
}

/**
 * Inspect the deterministic job for a run WITHOUT mutating anything. Never
 * throws: an unreachable producer Redis reports
 * `{ reachable: false, state: 'unknown' }` so the caller can treat the queue as
 * INDETERMINATE rather than assuming "missing".
 */
export async function inspectStudentImportJob(importRunId: number): Promise<StudentImportQueueInspection> {
  const jobId = makeStudentImportJobId(importRunId);
  if (process.env.NODE_ENV === 'test') {
    return { jobId, reachable: true, exists: false, state: 'missing' };
  }
  try {
    const q = ensureQueue();
    if (!q) return { jobId, reachable: false, exists: false, state: 'unknown' };
    return await readJobState(q, jobId);
  } catch {
    return { jobId, reachable: false, exists: false, state: 'unknown' };
  }
}

/** BullMQ v5 rejects integer-like custom job IDs. Keep IDs stable and namespaced. */
export function makeStudentImportJobId(importRunId: number): string {
  if (!Number.isSafeInteger(importRunId) || importRunId <= 0) {
    throw new Error('[studentImportQueue] importRunId must be a positive safe integer');
  }
  return `student-import-${importRunId}`;
}

/**
 * Convergent, idempotent enqueue for a student import run.
 *
 * IMPORTANT: `queue.add()` with the SAME deterministic id is NOT proof that new
 * work was queued. BullMQ keeps retained failed jobs (`removeOnFail`), so a
 * naive re-add would be a silent no-op. This function therefore INSPECTS the
 * existing job and acts on its state:
 *
 *   waiting / waiting-children / delayed / prioritized → already queued (no-op)
 *   active                                              → already processing (no-op)
 *   failed                                              → deliberate stale-failed recovery
 *                                                         (remove the retained
 *                                                          job, then re-add)
 *   completed                                            → only re-queued when the
 *                                                         caller has verified the
 *                                                         DB run is NOT complete
 *                                                         (`allowCompletedRequeue`)
 *   missing                                              → add the deterministic job
 *
 * SINGLE LOGICAL EXECUTION: this deterministic id is the layer that prevents two
 * workers from processing the same run at once — a second add cannot create a
 * second job while one already exists, and BullMQ delivers a given job to only
 * one worker at a time. The runner itself takes a PENDING-row snapshot and is
 * therefore NOT a mutual-exclusion lock on its own.
 *
 * In tests nothing is enqueued and nothing runs — the specs drive
 * runStudentImport() directly.
 */
export async function enqueueStudentImport(
  data: EnqueueStudentImportData,
  opts?: { allowCompletedRequeue?: boolean },
): Promise<EnqueueStudentImportResult> {
  if (process.env.NODE_ENV === 'test') {
    return { jobId: null, queued: false, outcome: 'unavailable' };
  }

  try {
    const q = ensureQueue();
    if (!q) {
      try { console.warn('[studentImportQueue] queue unavailable — reporting retryable (no inline fallback)'); } catch { /* mute */ }
      return { jobId: null, queued: false, outcome: 'unavailable' };
    }

    // A stable, namespaced ID keeps retries idempotent while satisfying
    // BullMQ v5, which rejects integer-like custom job IDs.
    const jobId = makeStudentImportJobId(data.importRunId);
    const observed = await readJobState(q, jobId);

    // Already scheduled → idempotent success; MUST NOT add a second job.
    if (SCHEDULED_STATES.has(observed.state)) {
      return { jobId, queued: true, outcome: 'already-queued', observedState: observed.state };
    }
    if (observed.state === 'active') {
      return { jobId, queued: true, outcome: 'already-processing', observedState: observed.state };
    }

    if (observed.state === 'failed') {
      // Stale retained FAILED job. Remove it first (a re-add with the same id
      // would otherwise be ignored), then re-add the deterministic job.
      try { await (await q.getJob(jobId))?.remove(); } catch { /* already gone */ }
      await q.add('import', data, jobOptions(jobId));
      return { jobId, queued: true, outcome: 'recovered-failed', observedState: observed.state };
    }

    if (observed.state === 'completed') {
      if (!opts?.allowCompletedRequeue) {
        // Never blindly delete a completed job without the caller's DB reconcile.
        return { jobId, queued: false, outcome: 'unavailable', observedState: observed.state };
      }
      // A COMPLETED queue job while the DB run is NOT complete is an
      // inconsistency. Only reached when the caller verified the run is not
      // COMPLETED; removing + re-adding lets the idempotent runner re-derive
      // the remaining PENDING rows.
      try { await (await q.getJob(jobId))?.remove(); } catch { /* already gone */ }
      await q.add('import', data, jobOptions(jobId));
      return { jobId, queued: true, outcome: 'recovered-completed', observedState: observed.state };
    }

    // missing (or reachable-but-unknown) → add the deterministic job.
    await q.add('import', data, jobOptions(jobId));
    return { jobId, queued: true, outcome: 'enqueued', observedState: observed.state };
  } catch (err) {
    try { console.warn('[studentImportQueue] enqueue failed:', redactForLog((err as Error)?.message ?? err, 300)); } catch { /* mute */ }
  }

  // D2: NO inline fallback. The caller preserves the fully persisted run + rows
  // and returns a controlled, retryable response instead of running the whole
  // import inside the payment API process.
  return { jobId: null, queued: false, outcome: 'unavailable' };
}

function createWorker(): Worker | null {
  if (process.env.NODE_ENV === 'test' || process.env.QUEUE_DISABLE_WORKERS === 'true') {
    return null;
  }
  try {
    // Dedicated worker Redis (maxRetriesPerRequest:null, no commandTimeout) —
    // required for BullMQ's long blocking reads.
    if (!_importWorkerRedis) {
      _importWorkerRedis = createBullmqWorkerConnection({
        lazyConnect: true,
        retryStrategy: (times) => Math.min(times * 200, 2000),
      });
      _importWorkerRedis.connect().catch(() => { /* worker retries via its own events */ });
    }
    const worker = new Worker('student.import', async (job) => {
      await runStudentImport({
        ...job.data,
        onProgress: (p) => job.updateProgress(p.percent),
      });
    }, {
      connection: _importWorkerRedis,
      concurrency: 1,
      // A 7,000-row run takes minutes, so the lock MUST be long enough to
      // outlive the whole run — otherwise BullMQ would consider the job stalled
      // and re-queue it mid-import.
      lockDuration: 300_000,
      attempts: 2,
      backoff: {
        type: 'exponential',
        delay: 5_000,
      },
    } as any);
    worker.on('failed', (job, err) => {
      try { console.error('[studentImportQueue] worker failed jobId=', job?.id, ':', redactForLog(err?.message ?? err, 300)); } catch { /* mute */ }
    });
    _importWorker = worker;
    return worker;
  } catch {
    return null;
  }
}

let _workerRef = createWorker();
void _workerRef;

/**
 * Close a module-owned ioredis client without arming ioredis's 2-second
 * socket-destroy timer.
 *
 * ioredis `AbstractConnector.disconnect()` unconditionally arms a NON-`unref`'d
 * `setTimeout(..., disconnectTimeout /* 2000ms *\/)` whenever the connector
 * still holds a `stream` reference, and relies on the socket's `close` event to
 * clear it. When a client has ALREADY ended (`status === 'end'`) its socket is
 * closed — but ioredis never nulls `connector.stream`, so the `close` listener
 * registered by the new `disconnect()` call never fires again and the timer
 * stays armed for the full 2s, needlessly keeping the event loop alive (seen as
 * Jest's "Jest did not exit one second after the test run has completed.").
 *
 * An already-ended client therefore needs NO further action; skipping the
 * redundant `quit()`/`disconnect()` is correct and avoids the stray timer.
 */
async function closeRedisQuietly(client: InstanceType<typeof Redis>): Promise<void> {
  const status: string = (client as unknown as { status?: string }).status ?? '';
  if (status === 'end') return;
  try {
    await client.quit();
  } catch {
    try { client.disconnect(false); } catch { /* ignore */ }
  }
}

/**
 * Graceful shutdown hook for the student-import worker + its two Redis
 * connections. Idempotent, never throws. Called on SIGTERM/SIGINT in server.ts.
 */
export async function shutdownStudentImportQueue(): Promise<void> {
  // (1) worker first — so new jobs stop being pulled mid-close.
  if (_importWorker) {
    const w = _importWorker;
    _importWorker = null;
    try { await w.close(); } catch { /* ignore */ }
  }

  // (2) queue producer
  if (_importQueue) {
    const q = _importQueue;
    _importQueue = null;
    try { await q.close(); } catch { /* ignore */ }
  }

  // (3) worker redis
  if (_importWorkerRedis) {
    const c = _importWorkerRedis;
    _importWorkerRedis = null;
    await closeRedisQuietly(c);
  }

  // (4) producer redis (import-private producer — separate from shared singleton)
  if (_importProducerRedis) {
    const c = _importProducerRedis;
    _importProducerRedis = null;
    await closeRedisQuietly(c);
  }
}
