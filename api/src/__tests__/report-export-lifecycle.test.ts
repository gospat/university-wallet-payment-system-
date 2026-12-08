/**
 * @jest-environment node
 *
 * report-export-lifecycle.test.ts  (Packages C1 / C2 / C3)
 *
 * Proves the COMPLETE report-export lifecycle required by the remediation
 * approval §10:
 *
 *   HTTP request → threshold decision → queue.add (canonical topic)
 *     → worker receives → handler executes → bounded DB reads
 *     → export generated → ReportExport state updated
 *     → download available → failure/retry state recorded
 *
 * and that a LARGE report never silently falls back to synchronous generation.
 *
 * DEFECTS (corrected):
 *   C1 — the dispatcher pushed to topic `'reports.export'` (a typo) with NO
 *        handler ever registered, then caught the "no handler" error and
 *        re-ran the entire export INLINE on the request thread.
 *   C2 — the cap/threshold decision ran only AFTER the whole dataset was
 *        materialised in memory.
 *   C3 — the XLSX writer built a whole in-memory buffer (writeBuffer) with no
 *        streaming path for large exports.
 *
 * Strategy: the real route handlers, the real dispatcher and the real worker
 * are exercised. Only the process boundaries are mocked — the database, the
 * queue transport, auth/validation middlewares and the puppeteer PDF renderer.
 */

import express from 'express';
import request from 'supertest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// ---------------------------------------------------------------------------
// In-memory Prisma stand-in (stateful so create→update→findUnique compose).
// ---------------------------------------------------------------------------
jest.mock('../config/database', () => {
  const g: any = globalThis as any;
  g.__db = { reports: new Map<string, any>(), nextId: 1 };
  const reportExport = {
    create: jest.fn(async ({ data }: any) => {
      const rec: any = { id: g.__db.nextId++, createdAt: new Date(), ...data };
      g.__db.reports.set(data.reportUuid, rec);
      return rec;
    }),
    update: jest.fn(async ({ where, data }: any) => {
      const rec: any = g.__db.reports.get(where.reportUuid) ?? { reportUuid: where.reportUuid };
      Object.assign(rec, data);
      g.__db.reports.set(where.reportUuid, rec);
      return rec;
    }),
    findUnique: jest.fn(async ({ where }: any) => g.__db.reports.get(where.reportUuid) ?? null),
    findMany: jest.fn(async () => []),
    count: jest.fn(async () => 0),
  };
  const scheduledReport = { count: jest.fn(async () => 0), findMany: jest.fn(async () => []) };
  const user = {
    findUnique: jest.fn(async () => ({
      id: 7, firstName: 'Ada', middleName: null, lastName: 'Obi', email: 'ada@bells.edu.ng',
    })),
  };
  return { __esModule: true, default: { reportExport, scheduledReport, user, $transaction: jest.fn() } };
});

// ---------------------------------------------------------------------------
// Queue transport stand-in. dispatchJob records the enqueued job (it does NOT
// run the handler inline — faithful to BullMQ, where the worker runs later).
// registerHandler records the handler (used by the auto-registering worker).
// ---------------------------------------------------------------------------
jest.mock('../config/queue', () => {
  const g: any = globalThis as any;
  g.__queueHandlers = new Map<string, (p: any) => any>();
  g.__queuePending = [] as Array<{ topic: string; payload: any; opts: any }>;
  return {
    __esModule: true,
    dispatchJob: jest.fn(async (topic: string, payload: any, opts: any) => {
      if (!g.__queueHandlers.has(topic)) throw new Error(`no handler registered for topic=${topic}`);
      g.__queuePending.push({ topic, payload, opts });
    }),
    registerHandler: jest.fn((topic: string, h: (p: any) => any) => { g.__queueHandlers.set(topic, h); }),
    isValidCronExpression: jest.fn(() => true),
    REPORT_SCHEDULE_TZ: 'Africa/Lagos',
  };
});

// Auth + validation shims: inject an admin and pass through.
jest.mock('../middlewares/auth', () => ({
  __esModule: true,
  protect: (req: any, _res: any, next: any) => {
    req.user = {
      id: 7, role: 'ADMIN', isSuperAdmin: true,
      permissions: [
        'REPORTS_VIEW_ACCOUNTING', 'REPORTS_VIEW_COLLECTIONS',
        'REPORTS_EXPORT_EXCEL', 'REPORTS_EXPORT_PDF',
      ],
    };
    next();
  },
  restrictTo: () => (_req: any, _res: any, next: any) => next(),
  requirePermission: () => (_req: any, _res: any, next: any) => next(),
}));

jest.mock('../middlewares/validate', () => ({
  __esModule: true,
  validateBody: () => (_r: any, _s: any, n: any) => n(),
  validateQuery: () => (_r: any, _s: any, n: any) => n(),
  validateParams: () => (_r: any, _s: any, n: any) => n(),
}));

// Puppeteer-backed PDF renderer is out of scope here (XLSX path under test).
jest.mock('../services/reportExport/pdf', () => ({
  __esModule: true,
  generatePdfReport: jest.fn(),
  pdfContentType: jest.fn(() => ({ contentType: 'application/pdf', filename: (n: string) => `${n}.pdf` })),
  rowsToTableHtml: jest.fn(() => ''),
  summaryToHtml: jest.fn(() => ''),
  buildFiltersSummaryString: jest.fn(() => ''),
}));

// Aggregator stand-in with a pageSize-aware payment register so the C2 count
// probe (pageSize:1) and the full fetch (pageSize:MAX_EXPORT_ROWS) are separable.
jest.mock('../services/reports/aggregates', () => {
  const g: any = globalThis as any;
  g.__agg = { paymentRegisterTotal: 3, throwOnFullFetch: false, fullFetchCalls: 0, countCalls: 0 };
  const paymentRegister = jest.fn(async (args: any) => {
    if (Number(args?.pageSize) === 1) {
      g.__agg.countCalls += 1;
      return { rows: [], total: g.__agg.paymentRegisterTotal, page: 1, pageSize: 1, totalPages: 1, summary: {} };
    }
    g.__agg.fullFetchCalls += 1;
    if (g.__agg.throwOnFullFetch) throw new Error('simulated aggregate failure');
    return {
      rows: Array.from({ length: 3 }, (_, i) => ({ id: i + 1, amount: 100 })),
      total: g.__agg.paymentRegisterTotal,
      page: 1, pageSize: args?.pageSize, totalPages: 1,
      summary: { Gross: 300 },
    };
  });
  const listFn = jest.fn(async () => []);
  const objFn = jest.fn(async () => ({}));
  return {
    __esModule: true,
    MAX_EXPORT_ROWS: 250000,
    AGGREGATE_MAX_PAGE_SIZE: 500,
    paymentRegister,
    dashboardSummaryCards: jest.fn(async () => ({})),
    dailyCollections: listFn,
    monthlyCollections: listFn,
    monthlyPayersRegister: objFn,
    revenueByBill: listFn,
    studentStatement: objFn,
    billCollectionPerformance: listFn,
    outstandingDebtors: objFn,
    hierarchicalRevenue: listFn,
    paymentGatewayReport: listFn,
    settlementReport: objFn,
    reconciliationExceptions: jest.fn(async () => ({ categories: [], totalCount: 0 })),
    refundReport: objFn,
    chargesAndFeeIncome: listFn,
    generalLedger: objFn,
    receiptRegister: objFn,
    transactionStatusMix: listFn,
    comparativeReports: objFn,
    reportDateRange: jest.fn(() => ({ fromInclusive: null, toExclusive: null })),
  };
});

// Imported AFTER the mocks above (jest hoists jest.mock calls).
import reportsRouter from '../routes/reports';
import { dispatchJob } from '../config/queue';
import prisma from '../config/database';
import '../queues/reportExportQueue'; // auto-registers the canonical report.export handler

const g = globalThis as any;
const dispatchMock = dispatchJob as unknown as jest.Mock;
const reportExportMock = (prisma as any).reportExport;

function onlyRecord(): any {
  return Array.from(g.__db.reports.values())[0];
}

/** Emulate the BullMQ worker draining the enqueued jobs (the async hop). */
async function runWorkerJobs(): Promise<void> {
  const jobs = (g.__queuePending as any[]).splice(0);
  for (const j of jobs) {
    const h = g.__queueHandlers.get(j.topic);
    if (!h) throw new Error(`no handler for topic=${j.topic}`);
    await h(j.payload);
  }
}

let tmpDir: string;

beforeAll(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'report-export-test-'));
  process.env.REPORT_EXPORT_DIR = tmpDir;
});

afterAll(() => {
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
  delete process.env.REPORT_EXPORT_DIR;
});

beforeEach(() => {
  jest.clearAllMocks();
  g.__db.reports.clear();
  g.__db.nextId = 1;
  g.__queuePending.length = 0;
  g.__agg.paymentRegisterTotal = 3;
  g.__agg.throwOnFullFetch = false;
  g.__agg.fullFetchCalls = 0;
  g.__agg.countCalls = 0;
});

function buildApp() {
  const app = express();
  app.use(express.json());
  app.use('/api/v1/reports', reportsRouter);
  return app;
}

const EXPORT_URL = '/api/v1/reports/payment-register/export?format=xlsx';

describe('Package C1/C2 — large export is queued on the canonical topic', () => {
  it('routes a >threshold report to the canonical `report.export` topic with requireAsync', async () => {
    g.__agg.paymentRegisterTotal = 6000;
    const app = buildApp();

    const res = await request(app).post(EXPORT_URL).send({});
    expect(res.status).toBe(202);
    expect(res.body.status).toBe('queued');
    expect(String(res.body.data?.jobId)).toContain('report-export-PAYMENT_REGISTER-7');

    // Canonical topic (NOT the previous 'reports.export' typo) + no sync fallback.
    expect(dispatchMock).toHaveBeenCalledTimes(1);
    const [topic, , opts] = dispatchMock.mock.calls[0];
    expect(topic).toBe('report.export');
    expect(opts).toMatchObject({ requireAsync: true });

    // C2: the queue decision came from the cheap count probe — the full dataset
    // was NOT materialised on the request thread.
    expect(g.__agg.countCalls).toBe(1);
    expect(g.__agg.fullFetchCalls).toBe(0);

    // QUEUED (with row count + job id) recorded before the worker ever runs.
    const rec = onlyRecord();
    expect(rec.status).toBe('QUEUED');
    expect(Number(rec.rowCount)).toBe(6000);
    expect(String(rec.jobId)).toContain('report-export-PAYMENT_REGISTER-7');
  });
});

describe('Package C1/C3 — worker executes end-to-end and the artifact is downloadable', () => {
  it('completes the full lifecycle and serves the persisted file from the download endpoint', async () => {
    g.__agg.paymentRegisterTotal = 6000;
    const app = buildApp();

    const res = await request(app).post(EXPORT_URL).send({});
    expect(res.status).toBe(202);
    const uuid = Array.from(g.__db.reports.keys())[0];
    expect(uuid).toBeTruthy();

    // worker receives → handler executes → bounded DB read happens IN THE WORKER
    await runWorkerJobs();
    expect(g.__agg.fullFetchCalls).toBe(1);

    // State machine recorded on the single canonical audit row.
    const statuses = reportExportMock.update.mock.calls
      .map((c: any[]) => c[0]?.data?.status)
      .filter(Boolean);
    expect(statuses).toEqual(expect.arrayContaining(['QUEUED', 'PROCESSING', 'COMPLETED']));

    const rec = g.__db.reports.get(uuid);
    expect(rec.status).toBe('COMPLETED');
    expect(Number(rec.rowCount)).toBe(3);
    expect(Number(rec.fileSizeBytes)).toBeGreaterThan(0);
    expect(rec.storagePath).toBeTruthy();
    expect(rec.downloadUrl).toBe(`/api/v1/reports/download/${uuid}`);

    // The artifact exists on disk with non-zero size.
    expect(fs.existsSync(rec.storagePath)).toBe(true);
    expect(fs.statSync(rec.storagePath).size).toBeGreaterThan(0);

    // Download available: the endpoint streams the persisted artifact.
    const dl = await request(app).get(`/api/v1/reports/download/${uuid}`);
    expect(dl.status).toBe(200);
    expect(String(dl.headers['content-type'])).toContain('spreadsheetml');
    expect(Number(dl.headers['content-length'])).toBeGreaterThan(0);
  });

  it('records FAILED and rethrows (so BullMQ retries) when generation fails', async () => {
    g.__agg.paymentRegisterTotal = 6000;
    g.__agg.throwOnFullFetch = true;
    const app = buildApp();

    const res = await request(app).post(EXPORT_URL).send({});
    expect(res.status).toBe(202); // enqueue itself succeeded
    const uuid = Array.from(g.__db.reports.keys())[0];

    await expect(runWorkerJobs()).rejects.toThrow(/simulated aggregate failure/);

    const rec = g.__db.reports.get(uuid);
    expect(rec.status).toBe('FAILED');
    expect(String(rec.errorMessage)).toContain('report.export worker failed');
  });
});

describe('Package C1/C2 — guard rails around the async path', () => {
  it('does NOT silently fall back to sync when the queue is unavailable (503)', async () => {
    g.__agg.paymentRegisterTotal = 6000;
    dispatchMock.mockImplementationOnce(async () => { throw new Error('redis down'); });
    const app = buildApp();

    const res = await request(app).post(EXPORT_URL).send({});
    expect(res.status).toBe(503);

    // Never rendered inline on the request thread.
    expect(g.__agg.fullFetchCalls).toBe(0);

    const rec = onlyRecord();
    expect(rec.status).toBe('FAILED');
    expect(String(rec.errorMessage)).toMatch(/queue unavailable/i);
  });

  it('enforces the hard cap (413) from the pre-count without materialising rows', async () => {
    g.__agg.paymentRegisterTotal = 300000; // > MAX_EXPORT_ROWS (250000)
    const app = buildApp();

    const res = await request(app).post(EXPORT_URL).send({});
    expect(res.status).toBe(413);
    expect(dispatchMock).not.toHaveBeenCalled();
    expect(g.__agg.fullFetchCalls).toBe(0);

    const rec = onlyRecord();
    expect(rec.status).toBe('FAILED');
    expect(String(rec.errorMessage)).toContain('MAX_EXPORT_ROWS');
  });

  it('still generates a SMALL report synchronously (below the threshold)', async () => {
    g.__agg.paymentRegisterTotal = 3;
    const app = buildApp();

    const res = await request(app).post(EXPORT_URL).send({});
    expect(res.status).toBe(200);
    expect(String(res.headers['content-type'])).toContain('spreadsheetml');
    expect(res.headers['x-report-uuid']).toBeTruthy();
    expect(dispatchMock).not.toHaveBeenCalled();
    expect(g.__agg.fullFetchCalls).toBe(1);
  });
});
