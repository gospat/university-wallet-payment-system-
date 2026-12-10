// =============================================================================
// STUDENT IMPORT RETRY CONTRACT — regression tests (Independent review #3, P1).
//
// Defect: the queue-unavailable path (a controlled 503) told the admin
// "your upload is saved — please retry", but `startImport()` had ALREADY created
// `StudentImport.importNumber = uploadId` and `ImportRun.uuid = uploadId` (both
// UNIQUE). A second `startImport()` for the same upload therefore re-created the
// same unique records → duplicate-key crash, or (worse) a duplicate run if the
// constraint were ever relaxed.
//
// Required contract proven here:
//   upload → durable stage → confirm → create/reuse ONE durable run →
//   queue unavailable → controlled 503 → same stage/run retryable →
//   retry → re-enqueue the EXISTING run → no duplicate StudentImport / ImportRun
//   / ImportRows → stage becomes CONSUMED only after successful queue acceptance.
//   Plus: two CONCURRENT retries must not duplicate anything.
//
// DB-backed specs run against the test/dev DB and report as SKIPPED (never
// silently passed) when no DB is reachable.
// =============================================================================

import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

import prisma from '../config/database';
import { Role } from '@prisma/client';
import { BulkStudentUploadService } from '../services/studentImport';
import { loadStage, STAGE_PENDING, STAGE_CONSUMED } from '../services/studentUploadStageStore';
import { enqueueStudentImport } from '../queues/studentImportQueue';

// Deterministic queue result. Default = queued:false (the retryable path).
jest.mock('../queues/studentImportQueue', () => ({
  enqueueStudentImport: jest.fn(async () => ({ jobId: null, queued: false })),
  inspectStudentImportJob: jest.fn(async () => ({ jobId: 'student-import-0', reachable: true, exists: false, state: 'missing' })),
  shutdownStudentImportQueue: jest.fn(async () => {}),
}));

const enqueueMock = enqueueStudentImport as unknown as jest.Mock;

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
const TAG = `retry-${RUN}`;
const ADMIN_EMAIL = `retry-admin-${RUN}@university.edu.ng`;
const TMP_DIR = path.join(os.tmpdir(), `retry-contract-${RUN}`);
const TEST_TIMEOUT = 120_000;

const CSV_HEADER = 'email,firstName,lastName,matricNumber,phoneNumber';
let adminId: number;

function writeCsv(name: string, lines: string[]): string {
  fs.mkdirSync(TMP_DIR, { recursive: true });
  const p = path.join(TMP_DIR, name);
  fs.writeFileSync(p, [CSV_HEADER, ...lines].join('\n') + '\n', 'utf-8');
  return p;
}

/** 2 valid rows + 1 invalid (problem) row → 3 ImportRows. */
function sampleCsv(name: string): string {
  return writeCsv(name, [
    `retry-${TAG}-a@university.edu.ng,Ada,Okafor,${TAG}-M1,08030000001`,
    `retry-${TAG}-b@university.edu.ng,Chidi,Eze,${TAG}-M2,08030000002`,
    `not-an-email,Bad,Row,${TAG}-M3,08030000003`,
  ]);
}

async function stageSample(name: string) {
  return BulkStudentUploadService.stageUpload({ filePath: sampleCsv(name), fileName: 'retry.csv', actorId: adminId });
}

async function countsForUpload(uploadId: string) {
  const [batches, runs, rows] = await Promise.all([
    prisma.studentImport.count({ where: { importNumber: uploadId } }),
    prisma.importRun.count({ where: { uuid: uploadId } }),
    prisma.importRow.count({ where: { importRun: { uuid: uploadId } } }),
  ]);
  return { batches, runs, rows };
}

describe('Student import retry contract (Independent review #3)', () => {
  beforeAll(async () => {
    if (!DB_AVAILABLE) return;
    const admin = await prisma.user.create({
      data: {
        email: ADMIN_EMAIL,
        password: '$2b$10$testpasswordhashxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx',
        firstName: 'Retry',
        lastName: 'Admin',
        role: Role.ADMIN,
      },
      select: { id: true },
    });
    adminId = admin.id;
  });

  afterEach(async () => {
    if (!DB_AVAILABLE) return;
    const stages = await prisma.studentUploadStage.findMany({ where: { actorId: adminId }, select: { uploadId: true } });
    await prisma.importRun.deleteMany({ where: { createdById: adminId } });
    await prisma.studentImport.deleteMany({ where: { uploadedById: adminId } });
    await prisma.studentUploadStage.deleteMany({ where: { actorId: adminId } });
    await prisma.auditLog.deleteMany({ where: { userId: adminId } });
    for (const s of stages) {
      try { fs.unlinkSync(path.join(process.cwd(), 'tmp', 'uploads', `${s.uploadId}-errors.csv`)); } catch { /* absent */ }
    }
    enqueueMock.mockReset();
    enqueueMock.mockResolvedValue({ jobId: null, queued: false });
  });

  afterAll(async () => {
    if (!DB_AVAILABLE) return;
    await prisma.auditLog.deleteMany({ where: { userId: adminId } });
    await prisma.user.deleteMany({ where: { id: adminId } });
    try { fs.rmSync(TMP_DIR, { recursive: true, force: true }); } catch { /* absent */ }
  });

  dbIt('R1. queue-unavailable 503 preserves one durable run + rows, then a retry REUSES it (no duplicates) and consumes the stage', async () => {
    const { summary } = await stageSample('r1.csv');
    const uploadId = summary.uploadId;

    // --- First attempt: queue unavailable in production → controlled 503 -----
    enqueueMock.mockResolvedValueOnce({ jobId: null, queued: false });
    const prevEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    let firstRunId = -1;
    try {
      await expect(
        BulkStudentUploadService.startImport({ uploadId, actorId: adminId, strategy: 'SKIP' }),
      ).rejects.toMatchObject({ statusCode: 503 });
    } finally {
      process.env.NODE_ENV = prevEnv;
    }

    const afterFirst = await countsForUpload(uploadId);
    expect(afterFirst).toEqual({ batches: 1, runs: 1, rows: 3 });
    const run1 = await prisma.importRun.findUnique({ where: { uuid: uploadId }, select: { id: true, status: true } });
    expect(run1).not.toBeNull();
    expect(run1!.status).toBe('FAILED');
    firstRunId = run1!.id;

    // The stage is deliberately retained (retryable).
    const stageRow = await prisma.studentUploadStage.findUnique({ where: { uploadId } });
    expect(stageRow!.status).toBe(STAGE_PENDING);
    expect(await loadStage(uploadId)).not.toBeNull();

    // --- Retry attempt: queue now available → must REUSE the existing run ----
    enqueueMock.mockResolvedValueOnce({ jobId: String(firstRunId), queued: true });
    const retried = await BulkStudentUploadService.startImport({ uploadId, actorId: adminId, strategy: 'SKIP' });
    expect(retried.run.importRunId).toBe(firstRunId); // SAME durable run re-enqueued

    const afterRetry = await countsForUpload(uploadId);
    expect(afterRetry).toEqual({ batches: 1, runs: 1, rows: 3 }); // NO duplicates
    expect(retried.importNumber).toBe(uploadId);

    // Run reset to PENDING for the queued state, then the stage is CONSUMED.
    const run2 = await prisma.importRun.findUnique({ where: { uuid: uploadId }, select: { status: true } });
    expect(run2!.status).toBe('PENDING');
    const consumed = await prisma.studentUploadStage.findUnique({ where: { uploadId } });
    expect(consumed!.status).toBe(STAGE_CONSUMED);
    expect(await loadStage(uploadId)).toBeNull();
  }, TEST_TIMEOUT);

  dbIt('R2. two CONCURRENT retries re-enqueue the same run and create no duplicates', async () => {
    const { summary } = await stageSample('r2.csv');
    const uploadId = summary.uploadId;

    enqueueMock.mockResolvedValue({ jobId: '1', queued: true });
    const [a, b] = await Promise.all([
      BulkStudentUploadService.startImport({ uploadId, actorId: adminId, strategy: 'SKIP' }),
      BulkStudentUploadService.startImport({ uploadId, actorId: adminId, strategy: 'SKIP' }),
    ]);

    // Both retries resolved to the SAME run id.
    expect(a.run.importRunId).toBe(b.run.importRunId);

    const after = await countsForUpload(uploadId);
    expect(after).toEqual({ batches: 1, runs: 1, rows: 3 });
    expect(await prisma.studentUploadStage.findUnique({ where: { uploadId } }).then((s) => s!.status)).toBe(STAGE_CONSUMED);
  }, TEST_TIMEOUT);
});
