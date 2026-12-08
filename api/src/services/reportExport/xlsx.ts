import fs from 'node:fs';
import { finished } from 'node:stream/promises';
import { MAX_EXPORT_ROWS } from '../reports/aggregates';
import { buildFiltersSummaryString } from './pdf';
import { neutralizeSpreadsheetFormula } from '../../utils/security';

type ReportExportFormat = 'XLSX' | 'PDF';
type ReportType = string;

const ExcelJS: any = require('exceljs');

export interface XlsxSheetConfig {
  sheetName: string;
  columns: Array<{ header: string; key: string; width?: number; numFmt?: string; isDate?: boolean; isMoney?: boolean }>;
  summary?: Record<string, number | string>;
  filters?: Record<string, any>;
  rowsPromise: (yieldCap: number) => Promise<Array<Record<string, any>>>;
}

export interface XlsxExportResult {
  buffer: Buffer;
  rowCount: number;
  fileSizeBytes: number;
  reportUuid: string;
}

export interface XlsxStreamPage {
  rows: Array<Record<string, any>>;
  summary?: Record<string, number | string>;
}

export interface XlsxStreamSheetConfig {
  sheetName: string;
  columns: Array<{ header: string; key: string; width?: number; numFmt?: string; isDate?: boolean; isMoney?: boolean }>;
  filters?: Record<string, any>;
  /** Produces bounded pages of rows; each page is written then released. */
  rowPages: (yieldCap: number) => AsyncIterable<XlsxStreamPage>;
}

const MONEY_FMT = '₦#,##0.00;[Red]-₦#,##0.00';
const DATE_FMT = 'yyyy-mm-dd hh:mm';
const NUMBER_FMT = '#,##0.00';
const HEADER_FILL = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0A3D0A' } } as const;
const HEADER_FONT = { name: 'Calibri', size: 11, bold: true, color: { argb: 'FFFFFFFF' } } as const;

function sanitizeCellValue(raw: any): any {
  if (raw === null || raw === undefined) return '';
  if (typeof raw === 'bigint') return Number(raw);
  if (raw instanceof Date) return raw;
  if (typeof raw === 'object') {
    try {
      return JSON.stringify(raw);
    } catch {
      return String(raw);
    }
  }
  if (typeof raw === 'number') {
    if (Number.isFinite(raw)) return raw;
    return Number(raw) || 0;
  }
  // SECURITY: a string cell beginning with = + - @ / tab / CR (or a DDE()
  // payload) would be executed as a formula when opened in Excel. Prefix a
  // literal apostrophe so exported report data is always inert text.
  return neutralizeSpreadsheetFormula(raw);
}

function isMoneyKey(k: string): boolean {
  return /(_amt|_pct|amount|fee|charge|balance|refund|net|gross|collectionPct|paid|due|outstanding|collected|expected|debit|credit|variance)$/i.test(k);
}
function isDateKey(k: string): boolean {
  return /(date|at|time)$/i.test(k);
}

/** Pure: the Summary-sheet header block rows. */
function summaryHeaderBlock(reportName: string, opts?: { reportUuid?: string; reportType?: ReportType }): Array<{ k: string; v: any }> {
  return [
    { k: 'Institution', v: 'BELLS UNIVERSITY OF TECHNOLOGY' },
    { k: 'Department', v: 'BURSARY DEPARTMENT' },
    { k: 'Report Name', v: reportName },
    { k: 'Report Type', v: opts?.reportType ?? '' },
    { k: 'Report UUID', v: opts?.reportUuid ?? '' },
    { k: 'Generated At', v: new Date() },
    { k: 'Row Cap Applied', v: `MAX_EXPORT_ROWS = ${MAX_EXPORT_ROWS.toLocaleString()}` },
  ];
}

/** Pure: the filter snapshot rows for the Summary sheet. */
function summaryFilterRows(filters: Record<string, any>): Array<{ k: string; v: string }> {
  const filtersStr = buildFiltersSummaryString(filters);
  if (filtersStr) {
    return filtersStr.split(' · ').map((p) => {
      const [eqL, eqR] = p.split('=');
      return { k: `  Filter · ${eqL ?? ''}`, v: eqR ?? '' };
    });
  }
  return [{ k: '  Filter Set', v: 'No filters applied (full dataset)' }];
}

/** Pure: the Summary-sheet metric rows. */
function summaryMetricRows(summary: Record<string, number | string>): Array<{ k: string; v: any; isNumber: boolean }> {
  return Object.entries(summary).map(([k, v]) => {
    const displayV = typeof v === 'number' && !Number.isInteger(v) ? Number((v as number).toFixed(2)) : v;
    return { k: `  ${k}`, v: sanitizeCellValue(displayV), isNumber: typeof v === 'number' };
  });
}

/** Pure: the Detailed-sheet column definitions (header + width + style). */
function detailColumnDefs(
  columns: Array<{ header: string; key: string; width?: number; numFmt?: string; isDate?: boolean; isMoney?: boolean }>,
): any[] {
  return columns.map((c) => {
    const hasMoney = c.isMoney === true || isMoneyKey(c.key);
    const hasDate = c.isDate === true || isDateKey(c.key);
    const numFmt = c.numFmt ?? (hasMoney ? MONEY_FMT : hasDate ? DATE_FMT : undefined);
    const alignment = hasMoney || /(count|pct|percent|ratio|id)$/i.test(c.key)
      ? { horizontal: 'right' }
      : { vertical: 'middle', wrapText: true };
    return {
      header: c.header,
      key: c.key,
      width: c.width ?? (hasMoney ? 18 : 22),
      style: { font: { name: 'Calibri', size: 11 }, numFmt, alignment },
    };
  });
}

function detailHeaderStyle(row: any): void {
  row.font = { ...HEADER_FONT };
  row.fill = HEADER_FILL;
  row.height = 28;
  row.alignment = { vertical: 'middle', wrapText: true };
}

async function buildXlsxWorkbook(
  reportName: string,
  sheets: XlsxSheetConfig[],
  opts?: { reportUuid?: string; reportType?: ReportType },
): Promise<{ workbook: any; totalRows: number; reportUuid: string }> {
  const reportUuid = opts?.reportUuid ?? '';
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'University Payment Platform';
  workbook.created = new Date();
  workbook.modified = new Date();
  let totalRows = 0;
  const firstSheet = sheets[0];

  // =========================================================================
  // SHEET 1 — Summary (header metrics + filter snapshot)
  // =========================================================================
  const summaryWs = workbook.addWorksheet('Summary', {
    properties: { defaultRowHeight: 18, defaultColWidth: 36 },
  });
  summaryWs.columns = [
    { header: 'Field', key: 'k', width: 42, style: { font: { name: 'Calibri', size: 11, bold: true } } },
    { header: 'Value', key: 'v', width: 60, style: { font: { name: 'Calibri', size: 11 } } },
  ];
  summaryWs.getRow(1).font = { name: 'Calibri', size: 12, bold: true, color: { argb: 'FFFFFFFF' } };
  summaryWs.getRow(1).fill = HEADER_FILL;
  summaryWs.getRow(1).height = 30;

  for (const row of summaryHeaderBlock(reportName, opts)) {
    const safeRow = { k: sanitizeCellValue(row.k), v: sanitizeCellValue(row.v) };
    const excelRow = summaryWs.addRow(safeRow);
    if (row.k === 'Generated At') {
      excelRow.getCell(2).numFmt = DATE_FMT;
    }
  }

  summaryWs.addRow({ k: '── Applied Filters ──', v: '' });
  const filters = firstSheet?.filters ?? {};
  for (const r of summaryFilterRows(filters)) {
    summaryWs.addRow({ k: sanitizeCellValue(r.k), v: sanitizeCellValue(r.v) });
  }

  if (firstSheet?.summary && Object.keys(firstSheet.summary).length > 0) {
    summaryWs.addRow({ k: '', v: '' });
    summaryWs.addRow({ k: sanitizeCellValue('── Summary Metrics ──'), v: sanitizeCellValue('') });
    const titleRowIdx = summaryWs.rowCount;
    summaryWs.getRow(titleRowIdx).font = { bold: true, color: { argb: 'FF0A3D0A' } };

    for (const m of summaryMetricRows(firstSheet.summary)) {
      const r = summaryWs.addRow({ k: sanitizeCellValue(m.k), v: m.v });
      if (m.isNumber) {
        const cell = r.getCell(2);
        cell.numFmt = isMoneyKey(m.k) ? MONEY_FMT : NUMBER_FMT;
        cell.alignment = { horizontal: 'right' };
      }
    }
  }

  // =========================================================================
  // SHEET 2 — Detailed (data rows)
  // =========================================================================
  for (const sheetCfg of sheets) {
    const ws = workbook.addWorksheet('Detailed', {
      properties: { defaultRowHeight: 18, defaultColWidth: 20 },
      views: [{ state: 'frozen', ySplit: 1 }],
    });

    const columns = detailColumnDefs(sheetCfg.columns);
    ws.columns = columns;

    detailHeaderStyle(ws.getRow(1));

    const cap = MAX_EXPORT_ROWS;
    const rows = await sheetCfg.rowsPromise(cap);
    const cappedRows = rows.slice(0, cap);

    for (const row of cappedRows) {
      const typedRow: Record<string, any> = {};
      for (const c of columns) {
        typedRow[c.key] = sanitizeCellValue(row?.[c.key]);
      }
      ws.addRow(typedRow);
      totalRows += 1;
    }
  }

  return { workbook, totalRows, reportUuid };
}

/**
 * In-memory generation — used ONLY for the bounded synchronous path
 * (≤ SYNC_ROWS_THRESHOLD rows). Returns a Buffer for the HTTP response.
 */
export async function generateXlsxReport(
  reportName: string,
  sheets: XlsxSheetConfig[],
  opts?: { reportUuid?: string; reportType?: ReportType },
): Promise<XlsxExportResult> {
  const { workbook, totalRows, reportUuid } = await buildXlsxWorkbook(reportName, sheets, opts);
  // Standard Workbook.writeBuffer() — no StreamBuf/pipe API issues.
  const buffer: Buffer = await workbook.xlsx.writeBuffer();
  return {
    buffer,
    rowCount: totalRows,
    fileSizeBytes: buffer.length,
    reportUuid,
  };
}

/**
 * Memory-safe streaming generation (Package C3) — used by the background
 * report-export worker for small/non-streamable datasets. ExcelJS streams the
 * OOXML ZIP straight to the destination file instead of materialising the whole
 * workbook (and its deflate buffer) in the Node heap.
 */
export async function generateXlsxReportToFile(
  reportName: string,
  sheets: XlsxSheetConfig[],
  destPath: string,
  opts?: { reportUuid?: string; reportType?: ReportType },
): Promise<{ rowCount: number; fileSizeBytes: number; reportUuid: string }> {
  const { workbook, totalRows, reportUuid } = await buildXlsxWorkbook(reportName, sheets, opts);
  const stream = fs.createWriteStream(destPath);
  try {
    await workbook.xlsx.write(stream);
    await finished(stream);
  } catch (err) {
    try { stream.destroy(); } catch { /* ignore */ }
    try { if (fs.existsSync(destPath)) fs.unlinkSync(destPath); } catch { /* ignore */ }
    throw err;
  }
  const fileSizeBytes = fs.statSync(destPath).size;
  return { rowCount: totalRows, fileSizeBytes, reportUuid };
}

/**
 * TRULY bounded streaming generation (Package C3 fix, Independent review #4).
 *
 * Uses ExcelJS's streaming `WorkbookWriter` so each row is written to the ZIP
 * and COMMITTED (released from the worksheet) immediately — neither the full
 * dataset (from the DB) nor the full worksheet (in ExcelJS) is ever resident.
 * Rows arrive from `rowPages`, a bounded async generator: the first page is
 * pulled up front (so the Summary sheet can render its metrics), then each page
 * is written and released before the next is requested.
 */
export async function generateXlsxReportToFileStreaming(
  reportName: string,
  sheet: XlsxStreamSheetConfig,
  destPath: string,
  opts?: { reportUuid?: string; reportType?: ReportType },
): Promise<{ rowCount: number; fileSizeBytes: number; reportUuid: string }> {
  const reportUuid = opts?.reportUuid ?? '';
  const workbook = new ExcelJS.stream.xlsx.WorkbookWriter({
    filename: destPath,
    useStyles: true,
    useSharedStrings: false,
  });
  workbook.creator = 'University Payment Platform';
  workbook.created = new Date();

  let totalRows = 0;
  const iterator = sheet.rowPages(MAX_EXPORT_ROWS)[Symbol.asyncIterator]();

  try {
    // Pre-pull the first page so the Summary sheet can render the aggregator's
    // metrics; the same page is then written to the Detailed sheet (no refetch).
    const first = await iterator.next();
    const firstPage: XlsxStreamPage | null = first.done ? null : first.value;

    // --- Summary sheet -----------------------------------------------------
    const summaryWs = workbook.addWorksheet('Summary', {
      properties: { defaultRowHeight: 18, defaultColWidth: 36 },
    });
    summaryWs.columns = [
      { header: 'Field', key: 'k', width: 42 },
      { header: 'Value', key: 'v', width: 60 },
    ];
    const hdr = summaryWs.getRow(1);
    hdr.font = { name: 'Calibri', size: 12, bold: true, color: { argb: 'FFFFFFFF' } };
    hdr.fill = HEADER_FILL;
    hdr.height = 30;
    hdr.commit();
    for (const row of summaryHeaderBlock(reportName, opts)) {
      const excelRow = summaryWs.addRow({ k: sanitizeCellValue(row.k), v: sanitizeCellValue(row.v) });
      if (row.k === 'Generated At') excelRow.getCell(2).numFmt = DATE_FMT;
      excelRow.commit();
    }
    summaryWs.addRow({ k: '── Applied Filters ──', v: '' }).commit();
    for (const r of summaryFilterRows(sheet.filters ?? {})) {
      summaryWs.addRow({ k: sanitizeCellValue(r.k), v: sanitizeCellValue(r.v) }).commit();
    }
    const summary = firstPage?.summary;
    if (summary && Object.keys(summary).length > 0) {
      summaryWs.addRow({ k: '', v: '' }).commit();
      const title = summaryWs.addRow({ k: sanitizeCellValue('── Summary Metrics ──'), v: '' });
      title.font = { bold: true, color: { argb: 'FF0A3D0A' } };
      title.commit();
      for (const m of summaryMetricRows(summary)) {
        const r = summaryWs.addRow({ k: sanitizeCellValue(m.k), v: m.v });
        if (m.isNumber) {
          const cell = r.getCell(2);
          cell.numFmt = isMoneyKey(m.k) ? MONEY_FMT : NUMBER_FMT;
          cell.alignment = { horizontal: 'right' };
        }
        r.commit();
      }
    }
    summaryWs.commit();

    // --- Detailed sheet ----------------------------------------------------
    const ws = workbook.addWorksheet('Detailed', {
      properties: { defaultRowHeight: 18, defaultColWidth: 20 },
      views: [{ state: 'frozen', ySplit: 1 }],
    });
    const columns = detailColumnDefs(sheet.columns);
    ws.columns = columns;
    detailHeaderStyle(ws.getRow(1));
    ws.getRow(1).commit();

    const writePage = (page: XlsxStreamPage) => {
      for (const row of page.rows) {
        const typedRow: Record<string, any> = {};
        for (const c of columns) typedRow[c.key] = sanitizeCellValue(row?.[c.key]);
        ws.addRow(typedRow).commit();
        totalRows += 1;
      }
    };

    if (firstPage) {
      writePage(firstPage);
      for (;;) {
        const n = await iterator.next();
        if (n.done) break;
        writePage(n.value);
      }
    }
    ws.commit();

    await workbook.commit();
  } catch (err) {
    try { if (fs.existsSync(destPath)) fs.unlinkSync(destPath); } catch { /* ignore */ }
    throw err;
  }

  const fileSizeBytes = fs.statSync(destPath).size;
  return { rowCount: totalRows, fileSizeBytes, reportUuid };
}

export function xlsxContentType(): {
  type: ReportExportFormat;
  contentType: string;
  filename: (reportName: string, uuid: string) => string;
} {
  return {
    type: 'XLSX' as ReportExportFormat,
    contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    filename: (n, u) => `${n.replace(/[^\w\- ]+/g, '').replace(/\s+/g, '_')}_${u.slice(0, 8)}.xlsx`,
  };
}
