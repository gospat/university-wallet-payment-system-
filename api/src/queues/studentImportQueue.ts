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
 * Enqueue a student import run.
 *
 * In tests nothing is enqueued and nothing runs — the specs drive
 * runStudentImport() directly.
 */
/** BullMQ v5 rejects integer-like custom job IDs. Keep IDs stable and namespaced. */
export function makeStudentImportJobId(importRunId: number): string {
  if (!Number.isSafeInteger(importRunId) || importRunId <= 0) {
    throw new Error('[studentImportQueue] importRunId must be a positive safe integer');
  }
  return `student-import-${importRunId}`;
}

export async function enqueueStudentImport(
  data: EnqueueStudentImportData,
): Promise<{ jobId: string | null; queued: boolean }> {
  if (process.env.NODE_ENV === 'test') {
    return { jobId: null, queued: false };
  }

  try {
    const q = ensureQueue();
    if (q) {
      // A stable, namespaced ID keeps retries idempotent while satisfying
      // BullMQ v5, which rejects integer-like custom job IDs.
      const jobId = makeStudentImportJobId(data.importRunId);
      await q.add('import', data, {
        jobId,
        removeOnComplete: true,
        removeOnFail: { count: 20 },
      });
      return { jobId, queued: true };
    }
    try { console.warn('[studentImportQueue] queue unavailable — reporting retryable (no inline fallback)'); } catch { /* mute */ }
  } catch (err) {
    try { console.warn('[studentImportQueue] enqueue failed:', redactForLog((err as Error)?.message ?? err, 300)); } catch { /* mute */ }
  }

  // D2: NO inline fallback. The caller preserves the fully persisted run + rows
  // and returns a controlled, retryable response instead of running the whole
  // import inside the payment API process.
  return { jobId: null, queued: false };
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
    try { await c.quit(); } catch { try { c.disconnect(false); } catch { /* ignore */ } }
  }

  // (4) producer redis (import-private producer — separate from shared singleton)
  if (_importProducerRedis) {
    const c = _importProducerRedis;
    _importProducerRedis = null;
    try { await c.quit(); } catch { try { c.disconnect(false); } catch { /* ignore */ } }
  }
}
