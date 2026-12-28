/**
 * @jest-environment node
 *
 * p1-general-ledger-route-contract.test.ts
 *
 * R-4 (/reports/general-ledger) ROUTE-BOUNDARY contract. Complements the
 * real-MySQL service contract in p1-reporting-db-regression.test.ts by pinning
 * the HTTP layer the approved Reports UI talks to. The R-4 defect was that the
 * route returned `total: data.rows.length` (the CURRENT PAGE size) and omitted
 * `totalPages`, so the client could never page past page 1.
 *
 * It uses the REAL zod validate middleware and the REAL express error handler.
 * Only the process boundaries are stubbed (auth, database, queue, aggregates),
 * so the suite is fully NON-DESTRUCTIVE and runs in the default test baseline.
 */

import express from 'express';
import request from 'supertest';

jest.mock('../config/database', () => ({
  __esModule: true,
  default: { $queryRaw: jest.fn(), $transaction: jest.fn() },
}));

jest.mock('../config/queue', () => ({
  __esModule: true,
  isValidCronExpression: jest.fn(() => true),
  dispatchJob: jest.fn(async () => {}),
  registerHandler: jest.fn(),
  REPORT_SCHEDULE_TZ: 'Africa/Lagos',
}));

jest.mock('../middlewares/auth', () => ({
  __esModule: true,
  protect: (req: any, _res: any, next: any) => {
    req.user = {
      id: 7, role: 'BURSARY', isSuperAdmin: false,
      permissions: ['REPORTS_VIEW_ACCOUNTING', 'REPORTS_EXPORT_EXCEL'],
    };
    next();
  },
  restrictTo: () => (_req: any, _res: any, next: any) => next(),
  requirePermission: () => (_req: any, _res: any, next: any) => next(),
}));

// The service is mocked to return a KNOWN multi-page population so the HTTP
// envelope can be asserted deterministically. TOTAL_POPULATION is deliberately
// NOT a multiple of any page size used below, so a "total = rows.length" bug
// would be caught.
const TOTAL_POPULATION = 13;

jest.mock('../services/reports/aggregates', () => {
  const g: any = globalThis as any;
  g.__r15 = { calls: [] as any[] };
  const gl = jest.fn(async (args: any) => {
    g.__r15.calls.push(args);
    const page = Number(args.page ?? 1);
    const pageSize = Number(args.pageSize ?? 50);
    const total = TOTAL_POPULATION;
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const start = (page - 1) * pageSize;
    const count = Math.max(0, Math.min(pageSize, total - start));
    const rows = Array.from({ length: count }, (_, i) => ({
      id: start + i + 1, entryType: 'PAYMENT_SUCCESS', amount: 100, debit: 100, credit: 0,
    }));
    return { rows, total, page, pageSize, totalPages, totalsByEntry: { PAYMENT_SUCCESS: { total: 1300, count: total } } };
  });
  g.__r15.fn = gl;
  const listFn = jest.fn(async () => []);
  const objFn = jest.fn(async () => ({}));
  return {
    __esModule: true,
    MAX_EXPORT_ROWS: 250000,
    AGGREGATE_MAX_PAGE_SIZE: 500,
    generalLedger: gl,
    outstandingDebtors: objFn,
    dashboardSummaryCards: objFn,
    dailyCollections: listFn,
    monthlyCollections: listFn,
    monthlyPayersRegister: objFn,
    revenueByBill: listFn,
    paymentRegister: objFn,
    studentStatement: objFn,
    billCollectionPerformance: listFn,
    hierarchicalRevenue: listFn,
    paymentGatewayReport: listFn,
    settlementReport: objFn,
    reconciliationExceptions: jest.fn(async () => ({ categories: [], totalCount: 0 })),
    refundReport: objFn,
    chargesAndFeeIncome: listFn,
    receiptRegister: objFn,
    transactionStatusMix: listFn,
    comparativeReports: objFn,
    reportDateRange: jest.fn(() => ({ fromInclusive: null, toExclusive: null })),
  };
});

jest.mock('../services/reportExport', () => ({
  __esModule: true,
  dispatchReportExport: jest.fn(async () => ({ status: 'ok' })),
}));

import reportsRouter from '../routes/reports';
import { globalErrorHandler } from '../middlewares/error';

const app = express();
app.use(express.json());
app.use('/api/v1/reports', reportsRouter);
app.use(globalErrorHandler);

const URL = '/api/v1/reports/general-ledger';
const r15 = (globalThis as any).__r15 as { calls: any[]; fn: jest.Mock };

beforeEach(() => { r15.calls.length = 0; r15.fn.mockClear(); });

describe('R-4 general-ledger route contract (authoritative total + totalPages)', () => {
  it('surfaces the AUTHORITATIVE total and totalPages — never the current page size', async () => {
    const res = await request(app).get(`${URL}?page=2&pageSize=3`);
    expect(res.status).toBe(200);
    const d = res.body.data;
    expect(d.rows).toHaveLength(3);          // page window
    expect(d.total).toBe(TOTAL_POPULATION);  // authoritative, not rows.length
    expect(d.total).toBeGreaterThan(d.rows.length);
    expect(d.totalPages).toBe(Math.ceil(TOTAL_POPULATION / 3));
    expect(d.page).toBe(2);
    expect(d.pageSize).toBe(3);
  });

  it('preserves page/pageSize on every page and partitions the population exactly', async () => {
    const seen: number[] = [];
    const totalPages = Math.ceil(TOTAL_POPULATION / 4);
    for (let p = 1; p <= totalPages; p++) {
      const res = await request(app).get(`${URL}?page=${p}&pageSize=4`);
      expect(res.status).toBe(200);
      const d = res.body.data;
      expect(d.total).toBe(TOTAL_POPULATION);
      expect(d.totalPages).toBe(totalPages);
      expect(d.page).toBe(p);
      expect(d.pageSize).toBe(4);
      for (const r of d.rows) seen.push(r.id);
    }
    expect(seen).toHaveLength(TOTAL_POPULATION);
    expect(new Set(seen).size).toBe(TOTAL_POPULATION);
  });

  it('returns summary totals (totalsByEntry) from the service unchanged', async () => {
    const res = await request(app).get(`${URL}?page=1&pageSize=5`);
    expect(res.status).toBe(200);
    expect(res.body.data.totalsByEntry.PAYMENT_SUCCESS).toEqual({ total: 1300, count: TOTAL_POPULATION });
  });

  it('passes filters and the validated sort/order through to the service', async () => {
    const res = await request(app).get(`${URL}?studentId=42&entryType=PAYMENT_SUCCESS&sort=amount&order=asc&session=2025/2026`);
    expect(res.status).toBe(200);
    expect(r15.calls[r15.calls.length - 1]).toMatchObject({
      studentId: 42, entryType: 'PAYMENT_SUCCESS', sort: 'amount', order: 'asc', session: '2025/2026',
    });
  });

  it('sort-injection is neutralised: an unknown sort falls back to the allowlisted default', async () => {
    const res = await request(app).get(`${URL}?sort=${encodeURIComponent('amount; DROP TABLE')}`);
    expect(res.status).toBe(200);
    expect(r15.calls[r15.calls.length - 1].sort).toBe('transactionDate');
  });

  it('rejects an out-of-range pageSize (>500) with 400 and never invokes the aggregator', async () => {
    const res = await request(app).get(`${URL}?pageSize=501`);
    expect(res.status).toBe(400);
    expect(r15.fn).not.toHaveBeenCalled();
  });

  it('rejects an invalid entryType with 400 and never invokes the aggregator', async () => {
    const res = await request(app).get(`${URL}?entryType=NOT_A_TYPE`);
    expect(res.status).toBe(400);
    expect(r15.fn).not.toHaveBeenCalled();
  });
});
