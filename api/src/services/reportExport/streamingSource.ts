// =============================================================================
// Bounded, paged report data source (Independent review #4, P1).
//
// DEFECT: the async report.export worker called fetchReportDataForExport(),
// which materialised the COMPLETE rows[] array (up to MAX_EXPORT_ROWS = 250,000
// objects) in the worker heap BEFORE the XLSX writer ran. Streaming the ZIP is
// NOT bounded DB streaming — the 250k-row dataset was fully resident.
//
// FIX: for the large, row-oriented report types, read the data in BOUNDED PAGES
// and hand each page to a streaming writer that commits + releases it before the
// next page is read. Only one page is ever resident. Grouped/small report types
// (which are inherently small) stay on the single-fetch path with a documented
// safe maximum.
//
// Ordering: every paged aggregator is invoked with a DETERMINISTIC order
// (paidAt/createdAt + a unique primary-key tiebreaker added in aggregates.ts), so
// a row can never be skipped or duplicated between pages for a static dataset.
// =============================================================================

import {
  MAX_EXPORT_ROWS,
  AGGREGATE_MAX_PAGE_SIZE,
  paymentRegister,
  outstandingDebtors,
  settlementReport,
  generalLedger,
  receiptRegister,
  monthlyPayersRegister,
} from '../reports/aggregates';
import type { ReportColumnsCatalogKey } from './catalog';

/**
 * Rows requested per page. Clamped to the aggregator ceiling so a single page is
 * always a small, releasable slice — and so the short-page end-of-data signal is
 * accurate (the aggregators cap pageSize at AGGREGATE_MAX_PAGE_SIZE).
 */
export const STREAM_PAGE_SIZE = Math.min(
  AGGREGATE_MAX_PAGE_SIZE,
  Math.max(50, Number(process.env.REPORT_STREAM_PAGE_SIZE ?? AGGREGATE_MAX_PAGE_SIZE) || AGGREGATE_MAX_PAGE_SIZE),
);

/** Absolute ceiling the streaming generator will never exceed. */
export const MAX_STREAM_ROWS = MAX_EXPORT_ROWS;

/**
 * Safe ceiling for report types that CANNOT be streamed (grouped/summary or
 * PDF-bound reports, which are inherently small). Anything above this is a bug
 * in the classification, so the worker fails loudly rather than OOM-ing.
 */
export const SAFE_MAX_SINGLE_FETCH_ROWS = Number(process.env.REPORT_MAX_SINGLE_FETCH_ROWS ?? 50_000);

type Filters = Record<string, any>;

interface PagedAggregateResult {
  rows: any[];
  total: number;
  pageSize?: number;
  summary?: Record<string, number | string>;
}

/** reportType → the paged aggregator that can read it a page at a time. */
const PAGED_AGGREGATORS: Record<string, (f: Filters) => Promise<PagedAggregateResult>> = {
  PAYMENT_REGISTER: (f) => paymentRegister(f) as unknown as Promise<PagedAggregateResult>,
  OUTSTANDING_DEBTORS: (f) => outstandingDebtors(f) as unknown as Promise<PagedAggregateResult>,
  SETTLEMENT: (f) => settlementReport(f) as unknown as Promise<PagedAggregateResult>,
  GENERAL_LEDGER: (f) => generalLedger(f) as unknown as Promise<PagedAggregateResult>,
  RECEIPT_REGISTER: (f) => receiptRegister(f) as unknown as Promise<PagedAggregateResult>,
  MONTHLY_COLLECTIONS: (f) => monthlyPayersRegister(f) as unknown as Promise<PagedAggregateResult>,
};

/** columnsKey for each streamable report type (mirrors fetchReportDataForExport). */
export const STREAM_COLUMNS_KEY: Record<string, ReportColumnsCatalogKey> = {
  PAYMENT_REGISTER: 'payment_register',
  OUTSTANDING_DEBTORS: 'debtors',
  SETTLEMENT: 'settlement',
  GENERAL_LEDGER: 'gl',
  RECEIPT_REGISTER: 'receipts',
  MONTHLY_COLLECTIONS: 'payers_register',
};

/**
 * Report types that are grouped / summarised / structurally small and therefore
 * cannot be paged row-by-row. They keep the single-fetch path, bounded by
 * SAFE_MAX_SINGLE_FETCH_ROWS. Listed explicitly so the classification is honest
 * and reviewable.
 */
export const NON_STREAMABLE_REPORT_TYPES: ReadonlySet<string> = new Set<string>([
  'DASHBOARD_SUMMARY',
  'DAILY_COLLECTIONS',
  'REVENUE_BY_BILL',
  'STUDENT_STATEMENT',
  'BILL_COLLECTION_PERFORMANCE',
  'HIERARCHICAL_REVENUE',
  'PAYMENT_GATEWAY',
  'RECONCILIATION_EXCEPTIONS',
  'REFUND',
  'CHARGES_FEE_INCOME',
  'TRANSACTION_STATUS',
  'COMPARATIVE',
  'EXPORT_CENTRE',
  'SCHEDULED',
  'AUDIT_TRAIL',
]);

/**
 * True when the report type can be read with bounded page iteration.
 * MONTHLY_COLLECTIONS is only streamable in its `payers` detail mode (the
 * monthly summary itself is a small grouped result).
 */
export function isStreamableReportType(reportType: string, filters: Filters): boolean {
  if (reportType === 'MONTHLY_COLLECTIONS') return filters?.detail === 'payers';
  return Object.prototype.hasOwnProperty.call(PAGED_AGGREGATORS, reportType);
}

export interface ReportRowPage {
  rows: any[];
  /** 1-based page index (for diagnostics/tests). */
  page: number;
  /** Exact total match count reported by the aggregator (authoritative end-of-data hint). */
  total: number;
  /** Aggregator summary — present on the FIRST page only, used for the Summary sheet. */
  summary?: Record<string, number | string>;
}

/**
 * Iterate a streamable report's rows in bounded pages. Each yielded page is
 * independent and can be written + released before the next page is read, so the
 * worker never holds the full dataset.
 *
 * Termination is driven by the aggregator's own end-of-data signal (a short
 * page) AND the hard cap, never by trusting `total` alone — so a moving target
 * can neither loop forever nor overrun MAX_STREAM_ROWS.
 */
export async function* streamReportRowPages(
  reportType: string,
  filters: Filters,
  cap: number = MAX_STREAM_ROWS,
): AsyncGenerator<ReportRowPage> {
  const agg = reportType === 'MONTHLY_COLLECTIONS'
    ? (filters?.detail === 'payers' ? PAGED_AGGREGATORS.MONTHLY_COLLECTIONS : undefined)
    : PAGED_AGGREGATORS[reportType];
  if (!agg) return;

  const f = filters ?? {};
  const hardCap = Math.max(0, Math.min(cap, MAX_STREAM_ROWS));
  const maxPages = Math.ceil(hardCap / STREAM_PAGE_SIZE) + 2; // safety bound

  let page = 1;
  let yielded = 0;
  while (yielded < hardCap && page <= maxPages) {
    const res = await agg({ ...f, page, pageSize: STREAM_PAGE_SIZE });
    const rows = Array.isArray(res?.rows) ? res.rows : [];
    const total = Number(res?.total ?? rows.length);
    if (rows.length === 0) break;

    // Trust the aggregator's OWN reported page size (it clamps to
    // AGGREGATE_MAX_PAGE_SIZE) as the effective page size, so the short-page
    // end-of-data signal is correct even if the request was capped.
    const effectivePageSize = Math.max(1, Number(res?.pageSize ?? STREAM_PAGE_SIZE) || STREAM_PAGE_SIZE);

    const remaining = hardCap - yielded;
    const slice = rows.length > remaining ? rows.slice(0, remaining) : rows;
    yield { rows: slice, page, total, summary: page === 1 ? res?.summary : undefined };
    yielded += slice.length;

    // Short page ⇒ last page (authoritative end-of-data signal).
    if (rows.length < effectivePageSize) break;
    page += 1;
  }
}
