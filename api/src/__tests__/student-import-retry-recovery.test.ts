// =============================================================================
// FAILED STUDENT-IMPORT RECOVERY — durable, idempotent, convergent state machine.
// (PR #23 acceptance coverage — §11 incident shape + §12 crash-window matrix.)
//
// The recovery workflow must survive a crash at EVERY meaningful boundary
// between: DB claim → queue inspection → stale-job removal → queue insertion →
// audit creation → API response. It never uses a distributed transaction between
// MySQL and Redis/BullMQ; instead it is an idempotent, convergent procedure where
//
//   · MySQL is authoritative for BUSINESS STATE (which rows are still PENDING);
//   · BullMQ is authoritative for EXECUTION (whether work is scheduled/running).
//
// The specs below drive the REAL `BulkStudentUploadService.retryImportRun`
// against the REAL test/dev DB, while modelling the BullMQ queue with an
// in-memory convergent fake that reproduces the two properties we depend on:
//   1. `queue.add()` with a duplicate deterministic id is a silent no-op;
//   2. a state transition is atomic per call (no interleaving inside a call).
//
// DB-backed specs run against the test/dev DB and are reported as SKIPPED
// (never silently passed) when no DB is reachable.
// =============================================================================

import { execFileSync } from 'child_process';

import prisma from '../config/database';
import { Role } from '@prisma/client';
import { BulkStudentUploadService } from '../services/studentImport';
import { runStudentImport } from '../services/studentImportRunner';

// The queue module is fully mocked; the runner (`studentImportRunner`) is REAL
// and decoupled from the queue, so a recovered job can be driven directly.
jest.mock('../queues/studentImportQueue', () => ({
  enqueueStudentImport: jest.fn(),
  inspectStudentImportJob: jest.fn(),
  shutdownStudentImportQueue: jest.fn(async () => {}),
}));

import { enqueueStudentImport, inspectStudentImportJob } from '../queues/studentImportQueue';

const enqueueMock = enqueueStudentImport as unknown as jest.Mock;
const inspectMock = inspectStudentImportJob as unknown as jest.Mock;

// ---------------------------------------------------------------------------
// DB availability probe — resolved SYNCHRONOUSLY at collection time.
// ---------------------------------------------------------------------------
function probeDbSync(): boolean {
  if (!process.env.DATABASE_URL) return false;
  const script =
    "const {PrismaClient}=require('@prisma/client');" +
    "const p=new PrismaClient();" +
    "p.$queryRawUnsafe('SELECT 1').then(()=>p.$disconnect())" +
    ".then(()=>process.exit(0)).catch(()=>process.exit(1));";
  try {
    execFileSync(process.execPath, ['-e', script], { stdio: 'ignore', env: process.env, timeout: 20000 });
    return true;
  } catch {
    return false;
  }
}
const DB_AVAILABLE = probeDbSync();
const dbIt: jest.It = DB_AVAILABLE ? it : it.skip;

const RUN = Date.now();
const TAG = `rire-${RUN}`;
const ADMIN_EMAIL = `retry-recovery-admin-${RUN}@university.edu.ng`;
const TEST_TIMEOUT = 120_000;

let adminId: number;
let seq = 0;

// ===========================================================================
// In-memory convergent BullMQ model
// ===========================================================================
type FakeState = 'waiting' | 'waiting-children' | 'delayed' | 'prioritized' | 'active' | 'failed' | 'completed';

/** Deterministic job registry: importRunId → current state. */
const fakeQueue = new Map<number, FakeState>();
/** Number of jobs ACTUALLY created (i.e. NOT idempotent no-ops). */
let jobsCreated = 0;

const SCHEDULED: FakeState[] = ['waiting', 'waiting-children', 'delayed', 'prioritized'];

function blankQueueModel() {
  fakeQueue.clear();
  jobsCreated = 0;
}

/** Reproduces `inspectStudentImportJob`: absent → `missing`. */
function installQueueModel() {
  inspectMock.mockImplementation(async (importRunId: number) => {
    const state = fakeQueue.get(importRunId);
    if (!state) return { jobId: `student-import-${importRunId}`, reachable: true, exists: false, state: 'missing' };
    return { jobId: `student-import-${importRunId}`, reachable: true, exists: true, state };
  });
  // Reproduces `enqueueStudentImport`: a duplicate deterministic id is a no-op.
  enqueueMock.mockImplementation(async (data: { importRunId: number }) => {
    const id = data.importRunId;
    const jobId = `student-import-${id}`;
    const state = fakeQueue.get(id);
    if (state && SCHEDULED.includes(state)) {
      return { jobId, queued: true, outcome: 'already-queued', observedState: state };
    }
    if (state === 'active') {
      return { jobId, queued: true, outcome: 'already-processing', observedState: state };
    }
    if (state === 'failed') {
      fakeQueue.set(id, 'waiting');
      jobsCreated++;
      return { jobId, queued: true, outcome: 'recovered-failed', observedState: 'failed' };
    }
    if (state === 'completed') {
      fakeQueue.set(id, 'waiting');
      jobsCreated++;
      return { jobId, queued: true, outcome: 'recovered-completed', observedState: 'completed' };
    }
    // missing → create the deterministic job.
    fakeQueue.set(id, 'waiting');
    jobsCreated++;
    return { jobId, queued: true, outcome: 'enqueued', observedState: 'missing' };
  });
}

// ===========================================================================
// Fixtures
// ===========================================================================
function payloadFor(n: number) {
  return {
    firstName: `Ri${n}`,
    lastName: `Rec${n}`,
    matricNumber: `${TAG}-M${n}`,
    email: `${TAG}-${n}@university.edu.ng`,
    phoneNumber: '08030000000',
  };
}

/**
 * Build the ORIGINAL INCIDENT SHAPE (production incident `IMP-202612-5A89`):
 * a StudentImport + an ImportRun (FAILED by default) + its ImportRows, all
 * already durable, and NO deterministic BullMQ job.
 */
async function mkIncident(opts: {
  runStatus?: 'PENDING' | 'PROCESSING' | 'COMPLETED' | 'FAILED';
  strategy?: 'SKIP' | 'UPDATE';
  sendCredentialEmails?: boolean;
  rows?: Array<{ rowNumber: number; status: 'PENDING' | 'SUCCESS' | 'FAILED' | 'SKIPPED' }>;
} = {}) {
  const uuid = `${TAG}-IMP-${++seq}`;
  const strategy = opts.strategy ?? 'SKIP';
  const rows = opts.rows ?? [{ rowNumber: 1, status: 'PENDING' as const }];
  const runStatus = opts.runStatus ?? 'FAILED';

  const batch = await prisma.studentImport.create({
    data: {
      importNumber: uuid,
      uploadedById: adminId,
      fileName: 'incident.csv',
      totalRecords: rows.length,
      duplicateStrategy: strategy,
    },
    select: { id: true, importNumber: true },
  });

  const run = await prisma.importRun.create({
    data: {
      uuid,
      fileName: 'incident.csv',
      filePath: '',
      createdById: adminId,
      totalRows: rows.length,
      strategy,
      status: runStatus,
      sendCredentialEmails: opts.sendCredentialEmails ?? false,
      finishedAt: runStatus === 'FAILED' ? new Date() : null,
    },
    select: { id: true, uuid: true },
  });

  await prisma.importRow.createMany({
    data: rows.map((r) => {
      const p = payloadFor(r.rowNumber);
      return {
        importRunId: run.id,
        rowNumber: r.rowNumber,
        firstName: p.firstName,
        lastName: p.lastName,
        email: p.email,
        matricNumber: p.matricNumber,
        status: r.status,
        payload: p,
      };
    }),
  });

  return { uuid, batch, run };
}

async function countsFor(uuid: string, runId: number) {
  const [batches, runs, rows] = await Promise.all([
    prisma.studentImport.count({ where: { importNumber: uuid } }),
    prisma.importRun.count({ where: { uuid } }),
    prisma.importRow.count({ where: { importRunId: runId } }),
  ]);
  return { batches, runs, rows };
}

async function runStatus(runId: number) {
  const r = await prisma.importRun.findUnique({ where: { id: runId }, select: { status: true } });
  return r!.status;
}

describe('Failed student-import recovery — durable + convergent state machine', () => {
  beforeAll(async () => {
    if (!DB_AVAILABLE) return;
    const admin = await prisma.user.create({
      data: {
        email: ADMIN_EMAIL,
        password: '$2b$10$testpasswordhashxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx',
        firstName: 'Retry',
        lastName: 'Recovery',
        role: Role.ADMIN,
      },
      select: { id: true },
    });
    adminId = admin.id;
  });

  beforeEach(() => {
    installQueueModel();
  });

  afterEach(async () => {
    if (!DB_AVAILABLE) return;
    // Students first (import_rows.studentId is ON DELETE SET NULL), then the
    // runs (cascade-delete rows), then the StudentImport rows (FK → User).
    await prisma.user.deleteMany({ where: { email: { startsWith: TAG } } });
    await prisma.importRun.deleteMany({ where: { uuid: { startsWith: TAG } } });
    await prisma.studentImport.deleteMany({ where: { importNumber: { startsWith: TAG } } });
    await prisma.auditLog.deleteMany({ where: { userId: adminId } });
    jest.restoreAllMocks();
    jest.clearAllMocks();
    blankQueueModel();
  });

  afterAll(async () => {
    if (!DB_AVAILABLE) return;
    await prisma.user.deleteMany({ where: { email: { startsWith: TAG } } });
    await prisma.importRun.deleteMany({ where: { uuid: { startsWith: TAG } } });
    await prisma.studentImport.deleteMany({ where: { importNumber: { startsWith: TAG } } });
    await prisma.auditLog.deleteMany({ where: { userId: adminId } });
    await prisma.user.deleteMany({ where: { id: adminId } });
  });

  // =========================================================================
  // §11 — THE ORIGINAL INCIDENT SHAPE
  // =========================================================================
  dbIt(
    '§11. the original incident shape (IMP-202612-5A89) recovers IN PLACE and processes the PENDING row exactly once',
    async () => {
      const { uuid, batch, run } = await mkIncident({
        runStatus: 'FAILED',
        strategy: 'SKIP',
        sendCredentialEmails: true,
      });

      // Baseline incident state: FAILED run, one PENDING row, NO deterministic job.
      expect(fakeQueue.has(run.id)).toBe(false);
      expect(await runStatus(run.id)).toBe('FAILED');

      const res = await BulkStudentUploadService.retryImportRun(uuid, adminId);

      // Reuse: SAME ImportRun / uuid, durable semantics preserved.
      expect(res.importRunId).toBe(run.id);
      expect(res.uuid).toBe(uuid);
      expect(res.status).toBe('PENDING');
      expect(res.pendingRows).toBe(1);
      expect(res.action).toBe('enqueued');
      expect(res.queueState).toBe('missing');
      expect(res.sendCredentialEmails).toBe(true); // durable ORIGINAL preference
      expect(res.accepted).toBe(true);

      // Exactly ONE deterministic job created, carrying the durable semantics.
      expect(jobsCreated).toBe(1);
      expect(fakeQueue.get(run.id)).toBe('waiting');
      expect(enqueueMock).toHaveBeenCalledTimes(1);
      const [enqData, enqOpts] = enqueueMock.mock.calls[0] as [any, any];
      expect(enqData).toMatchObject({ importRunId: run.id, strategy: 'SKIP', sendCredentialEmails: true });
      expect(enqOpts).toMatchObject({ allowCompletedRequeue: true });

      // NO duplicates anywhere; uuid + strategy preserved on the durable run.
      expect(await countsFor(uuid, run.id)).toEqual({ batches: 1, runs: 1, rows: 1 });
      const stored = await prisma.importRun.findUnique({ where: { id: run.id } });
      expect(stored!.uuid).toBe(uuid);
      expect(stored!.strategy).toBe('SKIP');
      expect(stored!.sendCredentialEmails).toBe(true);
      expect(stored!.status).toBe('PENDING');

      // The recovered job processes the PENDING row exactly once.
      const done = await runStudentImport({
        importRunId: run.id,
        strategy: 'SKIP',
        actorId: adminId,
        sendCredentialEmails: true,
        studentImportId: batch.id,
      });
      expect(done).toMatchObject({ status: 'COMPLETED', totalRows: 1, successCount: 1, failCount: 0 });
      expect(await prisma.user.count({ where: { email: { startsWith: TAG } } })).toBe(1);
      const row = await prisma.importRow.findFirst({ where: { importRunId: run.id } });
      expect(row!.status).toBe('SUCCESS');
      // §13 CONTRACT CORRECTION: `passwordSent` means provider-CONFIRMED delivery,
      // not "credential email requested". The import engine dispatches the email
      // asynchronously and cannot observe provider acceptance at row-write time, so
      // a successful row leaves it false until a delivery log records SENT.
      expect(row!.passwordSent).toBe(false);

      // A duplicate delivery of the SAME job is a no-op — never double-imports.
      const again = await runStudentImport({
        importRunId: run.id,
        strategy: 'SKIP',
        actorId: adminId,
        sendCredentialEmails: true,
      });
      expect(again).toMatchObject({ status: 'COMPLETED', successCount: 1 });
      expect(await prisma.user.count({ where: { email: { startsWith: TAG } } })).toBe(1);
    },
    TEST_TIMEOUT,
  );

  // =========================================================================
  // §12 — CRASH-WINDOW REGRESSION MATRIX
  // =========================================================================

  // (1) DB PENDING + no BullMQ job → recover by enqueueing.
  dbIt('§12.1 DB PENDING + no job → recovers by enqueueing the deterministic job', async () => {
    const { uuid, run } = await mkIncident({ runStatus: 'PENDING', rows: [{ rowNumber: 1, status: 'PENDING' }] });
    expect(fakeQueue.has(run.id)).toBe(false);

    const res = await BulkStudentUploadService.retryImportRun(uuid, adminId);
    expect(res).toMatchObject({ action: 'enqueued', accepted: true, status: 'PENDING', queueState: 'missing' });
    expect(jobsCreated).toBe(1);
    expect(fakeQueue.get(run.id)).toBe('waiting');
  }, TEST_TIMEOUT);

  // (2) DB PENDING + waiting job → already queued (idempotent, no second add).
  dbIt('§12.2 DB PENDING + waiting job → idempotent already-queued (no second add)', async () => {
    const { uuid, run } = await mkIncident({ runStatus: 'PENDING' });
    fakeQueue.set(run.id, 'waiting');

    const res = await BulkStudentUploadService.retryImportRun(uuid, adminId);
    expect(res).toMatchObject({ action: 'already-queued', accepted: false, status: 'PENDING', queueState: 'waiting' });
    expect(jobsCreated).toBe(0);
    expect(enqueueMock).not.toHaveBeenCalled();
  }, TEST_TIMEOUT);

  // (2b) delayed / prioritized must be treated as already-scheduled too.
  dbIt('§12.2b DB PENDING + delayed job → idempotent already-queued', async () => {
    const { uuid, run } = await mkIncident({ runStatus: 'PENDING' });
    fakeQueue.set(run.id, 'delayed');

    const res = await BulkStudentUploadService.retryImportRun(uuid, adminId);
    expect(res).toMatchObject({ action: 'already-queued', accepted: false, queueState: 'delayed' });
    expect(enqueueMock).not.toHaveBeenCalled();
  }, TEST_TIMEOUT);

  // (3) DB PENDING + active job → already processing (never duplicate work).
  dbIt('§12.3 DB PENDING + active job → already-processing (no duplicate work)', async () => {
    const { uuid, run } = await mkIncident({ runStatus: 'PENDING' });
    fakeQueue.set(run.id, 'active');

    const res = await BulkStudentUploadService.retryImportRun(uuid, adminId);
    expect(res).toMatchObject({ action: 'already-processing', accepted: false, status: 'PROCESSING', queueState: 'active' });
    expect(enqueueMock).not.toHaveBeenCalled();
  }, TEST_TIMEOUT);

  // (4) DB FAILED + retained failed job → deliberate stale-failed recovery.
  dbIt('§12.4 DB FAILED + retained failed job → deliberate stale-failed recovery (recovered)', async () => {
    const { uuid, run } = await mkIncident({ runStatus: 'FAILED' });
    fakeQueue.set(run.id, 'failed');

    const res = await BulkStudentUploadService.retryImportRun(uuid, adminId);
    expect(res).toMatchObject({ action: 'recovered', accepted: true, status: 'PENDING', queueState: 'failed' });
    expect(jobsCreated).toBe(1);
    expect(fakeQueue.get(run.id)).toBe('waiting');
    expect(await runStatus(run.id)).toBe('PENDING');
  }, TEST_TIMEOUT);

  // (4b) DB FAILED + queue COMPLETED (an inconsistency) → reconciled deliberately.
  dbIt('§12.4b DB FAILED + queue COMPLETED → reconciled (remove stale completed job, re-add)', async () => {
    const { uuid, run } = await mkIncident({ runStatus: 'FAILED' });
    fakeQueue.set(run.id, 'completed');

    const res = await BulkStudentUploadService.retryImportRun(uuid, adminId);
    expect(res).toMatchObject({ action: 'recovered', accepted: true, queueState: 'completed' });
    expect(jobsCreated).toBe(1);
    expect(fakeQueue.get(run.id)).toBe('waiting');
  }, TEST_TIMEOUT);

  // (5) DB FAILED + no job → claim + enqueue.
  dbIt('§12.5 DB FAILED + no job → claims and enqueues the deterministic job', async () => {
    const { uuid, run } = await mkIncident({ runStatus: 'FAILED' });
    const res = await BulkStudentUploadService.retryImportRun(uuid, adminId);
    expect(res).toMatchObject({ action: 'enqueued', accepted: true, status: 'PENDING', queueState: 'missing' });
    expect(jobsCreated).toBe(1);
  }, TEST_TIMEOUT);

  // (6) simultaneous FAILED retries → converge onto ONE logical execution.
  dbIt('§12.6 simultaneous FAILED retries converge onto ONE logical execution', async () => {
    const { uuid, run } = await mkIncident({ runStatus: 'FAILED' });

    const [a, b] = await Promise.all([
      BulkStudentUploadService.retryImportRun(uuid, adminId),
      BulkStudentUploadService.retryImportRun(uuid, adminId),
    ]);

    // Exactly ONE job was created; the loser converged idempotently.
    expect(jobsCreated).toBe(1);
    expect(fakeQueue.get(run.id)).toBe('waiting');
    const actions = [a.action, b.action].sort();
    expect(actions).toEqual(['already-queued', 'enqueued']);
    expect([a.accepted, b.accepted].filter(Boolean).length).toBe(1);
    expect(await countsFor(uuid, run.id)).toEqual({ batches: 1, runs: 1, rows: 1 });
  }, TEST_TIMEOUT);

  // (7) process-equivalent failure AFTER the DB claim but BEFORE queue insertion.
  dbIt('§12.7 failure after the DB claim but before queue insertion leaves a RECOVERABLE PENDING run', async () => {
    const { uuid, run } = await mkIncident({ runStatus: 'FAILED' });
    // The claim succeeds, then the enqueue "crashes" (no job inserted).
    enqueueMock.mockResolvedValueOnce({ jobId: null, queued: false, outcome: 'unavailable' });

    await expect(BulkStudentUploadService.retryImportRun(uuid, adminId)).rejects.toMatchObject({
      statusCode: 503,
    });

    // The claim stands (FAILED → PENDING) and NO job exists — the exact
    // "PENDING + no job" recoverable state that must not become a dead end.
    expect(await runStatus(run.id)).toBe('PENDING');
    expect(fakeQueue.has(run.id)).toBe(false);
  }, TEST_TIMEOUT);

  // (8) retry AFTER (7) → converges by enqueueing.
  dbIt('§12.8 retry after the §12.7 failure converges by enqueueing the deterministic job', async () => {
    const { uuid, run } = await mkIncident({ runStatus: 'FAILED' });
    enqueueMock.mockResolvedValueOnce({ jobId: null, queued: false, outcome: 'unavailable' });
    await expect(BulkStudentUploadService.retryImportRun(uuid, adminId)).rejects.toMatchObject({ statusCode: 503 });
    expect(fakeQueue.has(run.id)).toBe(false);

    // Second attempt: the run is now PENDING + no job → recoverable.
    const res = await BulkStudentUploadService.retryImportRun(uuid, adminId);
    expect(res).toMatchObject({ action: 'enqueued', accepted: true, status: 'PENDING' });
    expect(jobsCreated).toBe(1);
    expect(fakeQueue.get(run.id)).toBe('waiting');
    expect(await countsFor(uuid, run.id)).toEqual({ batches: 1, runs: 1, rows: 1 });
  }, TEST_TIMEOUT);

  // (9) enqueue succeeds but the AUDIT path fails before the response.
  dbIt('§12.9 an audit failure after a successful enqueue never creates independent work', async () => {
    const { uuid, run } = await mkIncident({ runStatus: 'FAILED' });
    const auditSpy = jest.spyOn(prisma.auditLog, 'create').mockRejectedValueOnce(new Error('audit down'));

    const res = await BulkStudentUploadService.retryImportRun(uuid, adminId);
    // Audit is best-effort: the retry still succeeds and exactly one job exists.
    expect(res).toMatchObject({ action: 'enqueued', accepted: true });
    expect(jobsCreated).toBe(1);
    expect(fakeQueue.get(run.id)).toBe('waiting');

    auditSpy.mockRestore();
  }, TEST_TIMEOUT);

  // (10) the client retries after that ambiguous response.
  dbIt('§12.10 a client retry after the §12.9 ambiguous response finds the existing job (no new work)', async () => {
    const { uuid, run } = await mkIncident({ runStatus: 'FAILED' });
    const auditSpy = jest.spyOn(prisma.auditLog, 'create').mockRejectedValueOnce(new Error('audit down'));
    const first = await BulkStudentUploadService.retryImportRun(uuid, adminId);
    expect(first.accepted).toBe(true);
    auditSpy.mockRestore();

    // Client never saw the response → retries. The job already exists.
    const second = await BulkStudentUploadService.retryImportRun(uuid, adminId);
    expect(second).toMatchObject({ action: 'already-queued', accepted: false });
    expect(jobsCreated).toBe(1); // STILL one logical execution
    expect(fakeQueue.get(run.id)).toBe('waiting');
  }, TEST_TIMEOUT);

  // =========================================================================
  // §3 — ORPHANED PROCESSING (explicit, documented safe recovery)
  // =========================================================================
  dbIt('§3.P DB PROCESSING + no job (orphan) → documented safe recovery re-enqueues the idempotent runner', async () => {
    const { uuid, run } = await mkIncident({ runStatus: 'PROCESSING' });
    expect(fakeQueue.has(run.id)).toBe(false);

    // A live worker would hold the job in state 'active'; absence proves NO
    // worker holds it. The runner guards on COMPLETED and works ONLY PENDING
    // rows, so re-enqueueing RESUMES the legitimate work — it can never
    // recreate a terminal row. This is an explicit recovery decision.
    const res = await BulkStudentUploadService.retryImportRun(uuid, adminId);
    expect(res).toMatchObject({ action: 'enqueued', accepted: true, queueState: 'missing' });
    expect(jobsCreated).toBe(1);
  }, TEST_TIMEOUT);

  dbIt('§3.A DB PROCESSING + active job → already-processing (no re-enqueue)', async () => {
    const { uuid, run } = await mkIncident({ runStatus: 'PROCESSING' });
    fakeQueue.set(run.id, 'active');
    const res = await BulkStudentUploadService.retryImportRun(uuid, adminId);
    expect(res).toMatchObject({ action: 'already-processing', accepted: false });
    expect(enqueueMock).not.toHaveBeenCalled();
  }, TEST_TIMEOUT);

  // =========================================================================
  // §5 — RETRY ELIGIBILITY (central, server-authoritative)
  // =========================================================================
  dbIt('§5.1 COMPLETED runs are NEVER retryable (409)', async () => {
    const { uuid, run } = await mkIncident({
      runStatus: 'COMPLETED',
      rows: [{ rowNumber: 1, status: 'SUCCESS' }],
    });
    await expect(BulkStudentUploadService.retryImportRun(uuid, adminId)).rejects.toMatchObject({ statusCode: 409 });
    expect(enqueueMock).not.toHaveBeenCalled();
    expect(await runStatus(run.id)).toBe('COMPLETED');
  }, TEST_TIMEOUT);

  dbIt('§5.2 FAILED with no PENDING rows is NOT retryable (409) — nothing to resume', async () => {
    const { uuid } = await mkIncident({ runStatus: 'FAILED', rows: [{ rowNumber: 1, status: 'FAILED' }] });
    await expect(BulkStudentUploadService.retryImportRun(uuid, adminId)).rejects.toMatchObject({ statusCode: 409 });
    expect(enqueueMock).not.toHaveBeenCalled();
  }, TEST_TIMEOUT);

  dbIt('§5.3 FAILED ImportRows are TERMINAL — a retry resumes only the PENDING rows', async () => {
    // Row 1 = a pre-FAILED (permanently-invalid) row; Row 2 = still PENDING.
    // Row 1's payload is otherwise valid, so if it were (wrongly) reprocessed a
    // student WOULD be created — this proves it is never touched.
    const { uuid, run } = await mkIncident({
      runStatus: 'FAILED',
      rows: [
        { rowNumber: 1, status: 'FAILED' },
        { rowNumber: 2, status: 'PENDING' },
      ],
    });

    await BulkStudentUploadService.retryImportRun(uuid, adminId);
    expect(jobsCreated).toBe(1);

    const done = await runStudentImport({ importRunId: run.id, strategy: 'SKIP', actorId: adminId });
    expect(done).toMatchObject({ totalRows: 2, successCount: 1 });

    // Only row 2 became a student; row 1 stays terminally FAILED.
    expect(await prisma.user.count({ where: { email: { startsWith: TAG } } })).toBe(1);
    const rows = await prisma.importRow.findMany({
      where: { importRunId: run.id },
      orderBy: { rowNumber: 'asc' },
      select: { rowNumber: true, status: true },
    });
    expect(rows).toEqual([
      { rowNumber: 1, status: 'FAILED' },
      { rowNumber: 2, status: 'SUCCESS' },
    ]);
  }, TEST_TIMEOUT);

  dbIt('§5.4 a retry on an unknown uuid is a 404', async () => {
    await expect(
      BulkStudentUploadService.retryImportRun(`${TAG}-does-not-exist`, adminId),
    ).rejects.toMatchObject({ statusCode: 404 });
    expect(enqueueMock).not.toHaveBeenCalled();
  }, TEST_TIMEOUT);

  // =========================================================================
  // §3 — INDETERMINATE QUEUE (Redis unreachable) never reports success
  // =========================================================================
  dbIt('§3.U an unreachable queue (state unknown) returns a controlled 503 and stays recoverable', async () => {
    const { uuid, run } = await mkIncident({ runStatus: 'FAILED' });
    inspectMock.mockResolvedValueOnce({ jobId: `student-import-${run.id}`, reachable: false, exists: false, state: 'unknown' });

    await expect(BulkStudentUploadService.retryImportRun(uuid, adminId)).rejects.toMatchObject({ statusCode: 503 });
    expect(enqueueMock).not.toHaveBeenCalled();
    // Never conflated with "missing": the run stays retryable for a later attempt.
    expect(await runStatus(run.id)).toBe('PENDING');
  }, TEST_TIMEOUT);

  // =========================================================================
  // §1 — DURABLE credential-email preference (no browser override)
  // =========================================================================
  dbIt('§1. the retry re-uses the DURABLE preference and never reconfigures it', async () => {
    const { uuid, run } = await mkIncident({ runStatus: 'FAILED', sendCredentialEmails: false });
    // The service signature takes NO preference argument — semantics come only
    // from the durable run. Prove the durable value flows to the queue.
    const res = await BulkStudentUploadService.retryImportRun(uuid, adminId);
    expect(res.sendCredentialEmails).toBe(false);
    const [enqData] = enqueueMock.mock.calls[0] as [any];
    expect(enqData.sendCredentialEmails).toBe(false);
    expect(await prisma.importRun.findUnique({ where: { id: run.id } }).then((r) => r!.sendCredentialEmails)).toBe(false);
  }, TEST_TIMEOUT);

  dbIt('§1.H a historical row inserted WITHOUT the column defaults to NO credential emails', async () => {
    // Prove the migration's backward-compatibility at the DB level: a row
    // inserted the way a pre-migration row would have been (the column absent
    // from the INSERT) must receive the conservative default `false`, so a
    // historical import can never trigger unexpected credential emails.
    const uuid = `${TAG}-HIST-${++seq}`;
    await prisma.$executeRaw`
      INSERT INTO import_runs (uuid, fileName, filePath, createdById, status)
      VALUES (${uuid}, 'historical.csv', '', ${adminId}, 'FAILED')`;
    const stored = await prisma.importRun.findUnique({ where: { uuid }, select: { sendCredentialEmails: true } });
    expect(stored!.sendCredentialEmails).toBe(false);
  }, TEST_TIMEOUT);
});
