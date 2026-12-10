// =============================================================================
// DURABLE STUDENT-IMPORT STAGING — regression tests (Package D1 + D2).
//
// The student bulk-import workflow used to keep its parsed + validated upload
// in a PROCESS-LOCAL `Map`. That is not durable and breaks horizontal scaling:
// a follow-up preview/confirm request could land on a different instance (or
// after a restart) and find nothing.
//
// These specs prove the replacement contract:
//
//   D1  staging state lives in MySQL, not in the process:
//        · stageUpload persists a header + one row per staged record
//        · a FRESH, isolated module instance (empty in-process state) can
//          reconstruct `preview` and start the import — i.e. any instance can
//          serve the request
//        · the stage is CONSUMED after enqueue, so a replayed confirm is
//          rejected (404) and can never double-import
//        · the error-CSV path is re-derivable after the file is removed
//        · ownership (actorId) is enforced from persisted state
//        · CANCEL hard-deletes the stage
//
//   D2  when the queue is unavailable in production the import is NOT run
//       inline: the fully persisted (retryable) run is preserved, the stage is
//       retained, `queued:false` is audited and a controlled 503 is returned.
//
// Pure tests always run. DB-backed tests execute against the test/dev DB and
// are reported as SKIPPED (never silently passed) when no DB is reachable.
// =============================================================================

import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

import prisma from '../config/database';
import { Role } from '@prisma/client';
import { BulkStudentUploadService } from '../services/studentImport';
import {
  loadStage,
  STAGE_PENDING,
  STAGE_CONSUMED,
  STAGE_TTL_MS,
} from '../services/studentUploadStageStore';
import { enqueueStudentImport } from '../queues/studentImportQueue';

// Control the queue result deterministically. Default = NOT queued, which the
// service tolerates only in the test environment (see startImport). D2 flips
// NODE_ENV=production to exercise the controlled-503 branch.
jest.mock('../queues/studentImportQueue', () => ({
  enqueueStudentImport: jest.fn(async () => ({ jobId: null, queued: false })),
  inspectStudentImportJob: jest.fn(async () => ({ jobId: 'student-import-0', reachable: true, exists: false, state: 'missing' })),
  shutdownStudentImportQueue: jest.fn(async () => {}),
}));

const enqueueMock = enqueueStudentImport as unknown as jest.Mock;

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
const TAG = `durable-${RUN}`;
const ADMIN_EMAIL = `durable-admin-${RUN}@university.edu.ng`;
const TMP_DIR = path.join(os.tmpdir(), `durable-staging-${RUN}`);
const TEST_TIMEOUT = 120_000;

const CSV_HEADER = 'email,firstName,lastName,matricNumber,phoneNumber';

let adminId: number;

function writeCsv(name: string, lines: string[]): string {
  fs.mkdirSync(TMP_DIR, { recursive: true });
  const p = path.join(TMP_DIR, name);
  fs.writeFileSync(p, [CSV_HEADER, ...lines].join('\n') + '\n', 'utf-8');
  return p;
}

/** One valid row and one row with an invalid email (a problem row). */
function sampleCsv(name: string): string {
  return writeCsv(name, [
    `durable-${TAG}-ok@university.edu.ng,Ada,Okafor,${TAG}-M1,08030000001`,
    `not-an-email,Bad,Row,${TAG}-M2,08030000002`,
  ]);
}

/**
 * Run `fn` against a FRESH, isolated module graph — a brand-new copy of the
 * service with EMPTY in-process state, exactly like a restarted API process (or
 * a different instance behind the load balancer). Any reliance on process-local
 * staging would make this fail; reading from MySQL makes it pass.
 */
function withIsolated<T>(
  fn: (svc: typeof BulkStudentUploadService, freshPrisma: typeof prisma) => Promise<T>,
): Promise<T> {
  let result!: T;
  return jest
    .isolateModulesAsync(async () => {
      const freshPrisma = require('../config/database').default;
      const svc = require('../services/studentImport').BulkStudentUploadService;
      try {
        result = await fn(svc, freshPrisma);
      } finally {
        await freshPrisma.$disconnect().catch(() => { /* isolated pool */ });
      }
    })
    .then(() => result);
}

async function stageSample(name: string) {
  return BulkStudentUploadService.stageUpload({ filePath: sampleCsv(name), fileName: 'durable.csv', actorId: adminId });
}

// ===========================================================================
// P — pure helpers
// ===========================================================================
describe('Durable student staging — pure helpers', () => {
  it('P1. the stage TTL is a positive, finite window', () => {
    expect(Number.isFinite(STAGE_TTL_MS)).toBe(true);
    expect(STAGE_TTL_MS).toBeGreaterThan(0);
  });
});

// ===========================================================================
// D1 — durable, restart-safe staging
// ===========================================================================
describe('Durable student staging — MySQL is authoritative (D1)', () => {
  beforeAll(async () => {
    if (!DB_AVAILABLE) return;
    const admin = await prisma.user.create({
      data: {
        email: ADMIN_EMAIL,
        password: '$2b$10$testpasswordhashxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx',
        firstName: 'Durable',
        lastName: 'Admin',
        role: Role.ADMIN,
      },
      select: { id: true },
    });
    adminId = admin.id;
  });

  afterEach(async () => {
    if (!DB_AVAILABLE) return;
    const stages = await prisma.studentUploadStage.findMany({
      where: { actorId: adminId },
      select: { uploadId: true },
    });
    await prisma.importRun.deleteMany({ where: { createdById: adminId } });
    await prisma.studentImport.deleteMany({ where: { uploadedById: adminId } });
    await prisma.studentUploadStage.deleteMany({ where: { actorId: adminId } });
    await prisma.auditLog.deleteMany({ where: { userId: adminId } });
    for (const s of stages) {
      try { fs.unlinkSync(path.join(process.cwd(), 'tmp', 'uploads', `${s.uploadId}-errors.csv`)); } catch { /* absent */ }
    }
  });

  afterAll(async () => {
    if (!DB_AVAILABLE) return;
    await prisma.auditLog.deleteMany({ where: { userId: adminId } });
    await prisma.user.deleteMany({ where: { id: adminId } });
    try { fs.rmSync(TMP_DIR, { recursive: true, force: true }); } catch { /* absent */ }
  });

  dbIt('D1-1. stageUpload persists a header + one row per staged record in MySQL', async () => {
    const { summary } = await stageSample('d1-1.csv');
    expect(summary.totalRecords).toBe(2);
    expect(summary.validRecords).toBe(1);
    expect(summary.invalidRecords).toBe(1);

    const header = await prisma.studentUploadStage.findUnique({
      where: { uploadId: summary.uploadId },
      include: { rows: true },
    });
    expect(header).not.toBeNull();
    expect(header!.status).toBe(STAGE_PENDING);
    expect(header!.totalRecords).toBe(2);
    expect(header!.validRecords).toBe(1);
    expect(header!.invalidRecords).toBe(1);
    expect(header!.expiresAt.getTime()).toBeGreaterThan(Date.now());

    const kinds = header!.rows.map((r) => r.kind).sort();
    expect(kinds).toEqual(['PROBLEM', 'VALID']);
  }, TEST_TIMEOUT);

  dbIt('D1-2. a FRESH isolated instance reconstructs the preview from MySQL alone', async () => {
    const { summary } = await stageSample('d1-2.csv');

    const seen = await withIsolated((svc) => svc.preview(summary.uploadId, adminId));

    expect(seen.summary.uploadId).toBe(summary.uploadId);
    expect(seen.summary.totalRecords).toBe(2);
    expect(seen.validRecords).toHaveLength(1);
    expect(seen.problemRecords).toHaveLength(1);
    expect(seen.problemRecords[0].errors[0].code).toBe('INVALID_EMAIL');
  }, TEST_TIMEOUT);

  dbIt('D1-3. a FRESH isolated instance can start the import and consumes the stage', async () => {
    const { summary } = await stageSample('d1-3.csv');

    const started = await withIsolated((svc) =>
      svc.startImport({ uploadId: summary.uploadId, actorId: adminId, strategy: 'SKIP' }),
    );
    expect(started.summary.total).toBe(2);
    expect(started.summary.valid).toBe(1);

    const run = await prisma.importRun.findUnique({
      where: { uuid: summary.uploadId },
      include: { rows: true },
    });
    expect(run).not.toBeNull();
    expect(run!.rows.filter((r) => r.status === 'PENDING')).toHaveLength(1);
    expect(run!.rows.filter((r) => r.status === 'FAILED')).toHaveLength(1);

    // The stage is CONSUMED (not deleted) so the workflow is replay-safe.
    const stageRow = await prisma.studentUploadStage.findUnique({ where: { uploadId: summary.uploadId } });
    expect(stageRow!.status).toBe(STAGE_CONSUMED);
    expect(await loadStage(summary.uploadId)).toBeNull();
  }, TEST_TIMEOUT);

  dbIt('D1-4. a replayed confirm/preview after enqueue is rejected (no double import)', async () => {
    const { summary } = await stageSample('d1-4.csv');
    await BulkStudentUploadService.startImport({ uploadId: summary.uploadId, actorId: adminId, strategy: 'SKIP' });

    await expect(
      BulkStudentUploadService.startImport({ uploadId: summary.uploadId, actorId: adminId, strategy: 'SKIP' }),
    ).rejects.toMatchObject({ statusCode: 404 });
    await expect(
      BulkStudentUploadService.preview(summary.uploadId, adminId),
    ).rejects.toMatchObject({ statusCode: 404 });
  }, TEST_TIMEOUT);

  dbIt('D1-5. the error CSV is re-derivable after the file is removed', async () => {
    const { summary, preview } = await stageSample('d1-5.csv');
    const csvPath = preview.errorPreviewPath!;
    expect(csvPath).toBeTruthy();
    expect(fs.existsSync(csvPath)).toBe(true);

    fs.unlinkSync(csvPath);
    expect(fs.existsSync(csvPath)).toBe(false);

    const again = await BulkStudentUploadService.preview(summary.uploadId, adminId);
    expect(again.errorCsvPath).toBe(csvPath);
    expect(fs.existsSync(csvPath)).toBe(true);
    expect(fs.readFileSync(csvPath, 'utf-8')).toContain('INVALID_EMAIL');
  }, TEST_TIMEOUT);

  dbIt('D1-6. ownership is enforced from persisted state (wrong actor → 403)', async () => {
    const { summary } = await stageSample('d1-6.csv');
    const stranger = adminId + 999_999;

    await expect(
      BulkStudentUploadService.preview(summary.uploadId, stranger),
    ).rejects.toMatchObject({ statusCode: 403 });
    await expect(
      BulkStudentUploadService.startImport({ uploadId: summary.uploadId, actorId: stranger, strategy: 'SKIP' }),
    ).rejects.toMatchObject({ statusCode: 403 });
  }, TEST_TIMEOUT);

  dbIt('D1-7. CANCEL hard-deletes the stage', async () => {
    const { summary } = await stageSample('d1-7.csv');
    const res = await BulkStudentUploadService.confirmImport({
      uploadId: summary.uploadId,
      actorId: adminId,
      strategy: 'CANCEL',
    });
    expect(res.cancelled).toBe(true);
    expect(res.summary.cancelledRecords).toBe(2);
    expect(await prisma.studentUploadStage.findUnique({ where: { uploadId: summary.uploadId } })).toBeNull();
  }, TEST_TIMEOUT);

  dbIt('D2-1. queue-unavailable in production preserves the run, retains the stage and returns a controlled 503', async () => {
    const { summary } = await stageSample('d2-1.csv');
    enqueueMock.mockResolvedValueOnce({ jobId: null, queued: false });

    const prevEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      await expect(
        BulkStudentUploadService.startImport({ uploadId: summary.uploadId, actorId: adminId, strategy: 'SKIP' }),
      ).rejects.toMatchObject({ statusCode: 503 });
    } finally {
      process.env.NODE_ENV = prevEnv;
    }

    // The run (and its rows) is preserved so the admin can retry.
    const run = await prisma.importRun.findUnique({
      where: { uuid: summary.uploadId },
      include: { rows: true },
    });
    expect(run).not.toBeNull();
    expect(run!.status).toBe('FAILED');
    expect(run!.finishedAt).not.toBeNull();
    expect(run!.rows.length).toBeGreaterThan(0);

    // The stage is deliberately NOT consumed → a retry re-enqueues the same run.
    const stageRow = await prisma.studentUploadStage.findUnique({ where: { uploadId: summary.uploadId } });
    expect(stageRow!.status).toBe(STAGE_PENDING);
    expect(await loadStage(summary.uploadId)).not.toBeNull();

    // The failure is audited with an explicit `queued:false` + reason.
    const audit = await prisma.auditLog.findFirst({
      where: { userId: adminId, entityType: 'STUDENT_IMPORT', action: 'STUDENT_BULK_IMPORTED' },
      orderBy: { id: 'desc' },
    });
    expect(audit).not.toBeNull();
    expect((audit!.newValue as any).queued).toBe(false);
    expect((audit!.newValue as any).reason).toBe('queue-unavailable');
  }, TEST_TIMEOUT);
});
