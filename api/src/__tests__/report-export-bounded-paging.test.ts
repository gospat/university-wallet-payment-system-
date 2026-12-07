/**
 * @jest-environment node
 *
 * report-export-bounded-paging.test.ts  (Independent review #4, P1)
 *
 * Proves the memory fix for large asynchronous report exports:
 *
 *   DEFECT — `runReportExportJob` called `fetchReportDataForExport()`, which
 *   materialised the COMPLETE rows[] array (up to MAX_EXPORT_ROWS = 250,000
 *   objects) in the worker heap BEFORE the XLSX writer ran. Streaming the ZIP is
 *   NOT bounded DB streaming: the 250k-row dataset was fully resident.
 *
 *   FIX — for the large, row-oriented report types the worker now reads the data
 *   in BOUNDED PAGES (one page at a time, deterministic order) and writes each
 *   page straight into a streaming XLSX ZIP, releasing it before the next page.
 *
 * These tests assert the OBSERVABLE contract of that fix:
 *   1. a large streamable report is read in MULTIPLE pages — never a single
 *      MAX_EXPORT_ROWS fetch;
 *   2. every requested page size is the bounded STREAM_PAGE_SIZE (never the cap);
 *   3. grouped/non-streamable report types stay on the single-fetch path.
 */

// ---------------------------------------------------------------------------
// Mocks (hoisted). Only process boundaries are stubbed — the real worker, the
// real bounded generator and the real streaming XLSX writer are exercised.
// ---------------------------------------------------------------------------

jest.mock('../config/queue', () => ({
  __esModule: true,
  registerHandler: jest.fn(),
  dispatchJob: jest.fn(),
  isValidCronExpression: jest.fn(() => true),
  REPORT_SCHEDULE_TZ: 'Africa/Lagos',
}));

jest.mock('../config/database', () => {
  const g: any = globalThis as any;
  g.__updates = [];
  return {
    __esModule: true,
    default: {
      reportExport: {
        update: jest.fn(async ({ where, data }: any) => {
          g.__updates.push({ where, data });
          return data;
        }),
        findUnique: jest.fn(async () => null),
      },
    },
  };
});

// Aggregator stand-in that serves genuinely BOUNDED pages: it returns at most the
// requested `pageSize` rows and records every page size + page index requested.
jest.mock('../services/reports/aggregates', () => {
  const g: any = globalThis as any;
  g.__paging = { pageSizes: [] as number[], pages: [] as number[], total: 1250 };
  const paymentRegister = jest.fn(async (args: any) => {
    const pageSize = Number(args?.pageSize ?? 0);
    const page = Number(args?.page ?? 1);
    g.__paging.pageSizes.push(pageSize);
    g.__paging.pages.push(page);
    const total = g.__paging.total;
    const start = (page - 1) * pageSize;
    const count = Math.max(0, Math.min(pageSize, total - start));
    const rows = Array.from({ length: count }, (_, i) => ({ id: start + i + 1, totalAmount: 100 }));
    return {
      rows, total, page, pageSize,
      totalPages: Math.max(1, Math.ceil(total / pageSize)),
      summary: page === 1 ? { Gross: total * 100 } : undefined,
    };
  });
  const listFn = jest.fn(async () => []);
  const objFn = jest.fn(async () => ({}));
  return {
    __esModule: true,
    MAX_EXPORT_ROWS: 250000,
    AGGREGATE_MAX_PAGE_SIZE: 500,
    paymentRegister,
    outstandingDebtors: objFn,
    settlementReport: objFn,
    generalLedger: objFn,
    receiptRegister: objFn,
    monthlyPayersRegister: objFn,
    dashboardSummaryCards: objFn,
    dailyCollections: listFn,
    monthlyCollections: listFn,
    revenueByBill: listFn,
    studentStatement: objFn,
    billCollectionPerformance: listFn,
    hierarchicalRevenue: listFn,
    paymentGatewayReport: listFn,
    reconciliationExceptions: jest.fn(async () => ({ categories: [], totalCount: 0 })),
    refundReport: objFn,
    chargesAndFeeIncome: listFn,
    transactionStatusMix: listFn,
    comparativeReports: objFn,
    reportDateRange: jest.fn(() => ({ fromInclusive: null, toExclusive: null })),
  };
});

// Single-fetch dispatcher (used ONLY by the non-streamable path now).
jest.mock('../services/reportExport', () => ({
  __esModule: true,
  fetchReportDataForExport: jest.fn(async () => ({
    rows: [{ metric: 'A', value: 1 }], summary: { X: 1 }, columnsKey: 'key_value',
  })),
  countReportRowsForExport: jest.fn(async () => 1),
  SYNC_ROWS_THRESHOLD: 5000,
}));

jest.mock('../services/reportExport/pdf', () => ({
  __esModule: true,
  generatePdfReport: jest.fn(),
  pdfContentType: jest.fn(() => ({ contentType: 'application/pdf', filename: (n: string) => `${n}.pdf` })),
  rowsToTableHtml: jest.fn(() => ''),
  summaryToHtml: jest.fn(() => ''),
  buildFiltersSummaryString: jest.fn(() => ''),
}));

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runReportExportJob } from '../queues/reportExportQueue';
import { STREAM_PAGE_SIZE, MAX_STREAM_ROWS } from '../services/reportExport/streamingSource';
import { fetchReportDataForExport } from '../services/reportExport';

const g = globalThis as any;
const fetchMock = fetchReportDataForExport as unknown as jest.Mock;

let tmpDir: string;

beforeAll(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'report-paging-test-'));
  process.env.REPORT_EXPORT_DIR = tmpDir;
});

afterAll(() => {
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
  delete process.env.REPORT_EXPORT_DIR;
});

beforeEach(() => {
  jest.clearAllMocks();
  g.__paging.pageSizes = [];
  g.__paging.pages = [];
  g.__paging.total = 1250;
});

const basePayload = {
  reportName: 'Payment Register',
  format: 'XLSX' as const,
  filters: {},
  generatedBy: { id: 7, name: 'Ada Obi', email: 'ada@bells.edu.ng' },
};

describe('#4 — large streamable export is read in bounded pages', () => {
  it('request MULTIPLE bounded pages and never one MAX_EXPORT_ROWS fetch', async () => {
    g.__paging.total = 1250; // 500 + 500 + 250

    const res = await runReportExportJob({
      ...basePayload,
      reportType: 'PAYMENT_REGISTER',
      preassignedReportUuid: 'uuid-paging-1',
    });

    // Every matched row was exported.
    expect(res.rowCount).toBe(1250);

    // More than one page was requested (the whole dataset was NOT fetched once).
    expect(g.__paging.pages.length).toBeGreaterThanOrEqual(3);
    expect(g.__paging.pages).toEqual([1, 2, 3]);

    // EVERY requested page size is the bounded STREAM_PAGE_SIZE — never the
    // 250,000-row hard cap.
    expect(new Set(g.__paging.pageSizes)).toEqual(new Set([STREAM_PAGE_SIZE]));
    expect(g.__paging.pageSizes).not.toContain(MAX_STREAM_ROWS);
    expect(Math.max(...g.__paging.pageSizes)).toBeLessThan(MAX_STREAM_ROWS);

    // The artifact was written to disk.
    expect(fs.existsSync(res.storagePath)).toBe(true);
    expect(fs.statSync(res.storagePath).size).toBeGreaterThan(0);
    expect(res.fileSizeBytes).toBeGreaterThan(0);
  });

  it('STREAM_PAGE_SIZE is bounded by the aggregator page ceiling', () => {
    expect(STREAM_PAGE_SIZE).toBeGreaterThan(0);
    expect(STREAM_PAGE_SIZE).toBeLessThanOrEqual(500);
  });
});

describe('#4 — non-streamable report types stay on the single-fetch path', () => {
  it('does NOT page a grouped/small report; uses fetchReportDataForExport once', async () => {
    const res = await runReportExportJob({
      ...basePayload,
      reportType: 'DASHBOARD_SUMMARY',
      reportName: 'Dashboard Summary',
      preassignedReportUuid: 'uuid-paging-2',
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    // The bounded paged generator was never invoked for this type.
    expect(g.__paging.pages).toEqual([]);
    expect(res.rowCount).toBe(1);
    expect(fs.existsSync(res.storagePath)).toBe(true);
  });
});
