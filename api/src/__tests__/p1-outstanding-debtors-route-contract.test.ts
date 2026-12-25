/**
 * @jest-environment node
 *
 * p1-outstanding-debtors-route-contract.test.ts
 *
 * R8 (/reports/outstanding-debtors) ROUTE-BOUNDARY contract. This complements
 * the real-MySQL service contract in p1-reporting-db-regression.test.ts by
 * pinning the HTTP layer that the approved Reports UI actually talks to:
 *
 *   • the R8 query vocabulary is VALIDATED (tab in ALL|PARTIAL|NEVER; the
 *     paymentStatus aliases PARTIAL|UNPAID; numeric, non-negative outstanding
 *     boundaries) — an invalid parameter is a 400, never a silently-coerced run;
 *   • valid parameters are passed through to the canonical aggregator unchanged
 *     (including minOutstanding/maxOutstanding = 0, which is a REAL boundary).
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
      id: 7, role: 'ADMIN', isSuperAdmin: true,
      permissions: ['REPORTS_VIEW_OUTSTANDING', 'REPORTS_EXPORT_EXCEL'],
    };
    next();
  },
  restrictTo: () => (_req: any, _res: any, next: any) => next(),
  requirePermission: () => (_req: any, _res: any, next: any) => next(),
}));

jest.mock('../services/reports/aggregates', () => {
  const g: any = globalThis as any;
  g.__r8 = { calls: [] as any[] };
  const fn = jest.fn(async (args: any) => {
    g.__r8.calls.push(args);
    return {
      rows: [], total: 0, page: 1, pageSize: 50, totalPages: 1, tab: 'ALL',
      summary: { debtorCount: 0, totalExpected: 0, totalPaid: 0, totalOutstanding: 0 },
    };
  });
  g.__r8.fn = fn;
  const listFn = jest.fn(async () => []);
  const objFn = jest.fn(async () => ({}));
  return {
    __esModule: true,
    MAX_EXPORT_ROWS: 250000,
    AGGREGATE_MAX_PAGE_SIZE: 500,
    outstandingDebtors: fn,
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
    generalLedger: objFn,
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

const URL = '/api/v1/reports/outstanding-debtors';

const r8 = (globalThis as any).__r8 as { calls: any[]; fn: jest.Mock };

beforeEach(() => {
  r8.calls.length = 0;
  r8.fn.mockClear();
});

describe('R8 outstanding-debtors route contract (query validation + passthrough)', () => {
  it('accepts a canonical tab query and passes it through unchanged', async () => {
    const res = await request(app).get(`${URL}?tab=PARTIAL`);
    expect(res.status).toBe(200);
    expect(r8.calls).toHaveLength(1);
    expect(r8.calls[0]).toMatchObject({ tab: 'PARTIAL' });
  });

  it('accepts the paymentStatus vocabulary (PARTIAL / UNPAID) and passes it through', async () => {
    const p = await request(app).get(`${URL}?paymentStatus=PARTIAL`);
    expect(p.status).toBe(200);
    expect(r8.calls[r8.calls.length - 1]).toMatchObject({ paymentStatus: 'PARTIAL' });

    const u = await request(app).get(`${URL}?paymentStatus=UNPAID`);
    expect(u.status).toBe(200);
    expect(r8.calls[r8.calls.length - 1]).toMatchObject({ paymentStatus: 'UNPAID' });
  });

  it('passes numeric min/max outstanding boundaries (including 0) through', async () => {
    const res = await request(app).get(`${URL}?minOutstanding=0&maxOutstanding=100000`);
    expect(res.status).toBe(200);
    expect(r8.calls[r8.calls.length - 1]).toMatchObject({ minOutstanding: 0, maxOutstanding: 100000 });
  });

  it('rejects an invalid tab with 400 and never invokes the aggregator', async () => {
    const res = await request(app).get(`${URL}?tab=BOGUS`);
    expect(res.status).toBe(400);
    expect(r8.fn).not.toHaveBeenCalled();
  });

  it('rejects an invalid paymentStatus alias with 400 and never invokes the aggregator', async () => {
    const res = await request(app).get(`${URL}?paymentStatus=SUCCESS`);
    expect(res.status).toBe(400);
    expect(r8.fn).not.toHaveBeenCalled();
  });

  it('rejects a negative outstanding boundary with 400 and never invokes the aggregator', async () => {
    const res = await request(app).get(`${URL}?minOutstanding=-1`);
    expect(res.status).toBe(400);
    expect(r8.fn).not.toHaveBeenCalled();
  });

  it('rejects a non-numeric outstanding boundary with 400 and never invokes the aggregator', async () => {
    const res = await request(app).get(`${URL}?maxOutstanding=abc`);
    expect(res.status).toBe(400);
    expect(r8.fn).not.toHaveBeenCalled();
  });
});
