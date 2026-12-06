import fs from 'node:fs';
import prisma from '../config/database';
import { registerHandler } from '../config/queue';
import { fetchReportDataForExport } from '../services/reportExport';
import { EXPORT_COLUMN_CATALOG, type Column } from '../services/reportExport/catalog';
import { generateXlsxReportToFile } from '../services/reportExport/xlsx';
import {
  generatePdfReport, rowsToTableHtml, summaryToHtml, buildFiltersSummaryString,
} from '../services/reportExport/pdf';
import {
  reportArtifactPath, reportDownloadUrl, resolveReportStorageDir,
} from '../services/reportExport/storage';
import { AppError } from '../utils/AppError';
import { redactForLog } from '../utils/redact';

const prismaAny = prisma as any;

// =============================================================================
// report.export background worker (Package C1)
// -----------------------------------------------------------------------------
// Canonical async export contract. Before this module existed:
//   • dispatchReportExport() dispatched topic `'reports.export'` (a typo),
//   • no handler was EVER registered for any report-export topic, and
//   • the dispatcher silently swallowed the "no handler" error and re-ran the
//     entire export SYNCHRONOUSLY inside the HTTP request (memory + latency
//     blow-up on large datasets).
// This worker makes the async path real: it is registered at boot (imported by
// app.ts), fetches through the SAME bounded aggregators as the sync path, and
// persists a durable artifact the download endpoint can stream.
// =============================================================================

export interface ReportExportJobPayload {
  reportType: string;
  reportName: string;
  format: 'XLSX' | 'PDF';
  filters: any;
  generatedBy: { id: number; name: string; email: string };
  scheduledReportId?: number;
  preassignedReportUuid: string;
}

export interface ReportExportJobResult {
  reportUuid: string;
  rowCount: number;
  fileSizeBytes: number;
  storagePath: string;
}

const ARTIFACT_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

async function markStatus(reportUuid: string, patch: Record<string, unknown>): Promise<void> {
  try {
    await prismaAny.reportExport.update({ where: { reportUuid }, data: patch });
  } catch (err) {
    // eslint-disable-next-line no-console
    console.warn(`[report.export] status update failed uuid=${reportUuid}: ${redactForLog((err as any)?.message ?? err, 200)}`);
  }
}

/**
 * Execute one asynchronous report export end-to-end:
 *   PENDING → PROCESSING → fetch (bounded) → generate artifact to disk →
 *   COMPLETED (storagePath + downloadUrl + counts) | FAILED (redacted error).
 * Throws on failure so BullMQ applies its retry/backoff policy.
 */
export async function runReportExportJob(payload: ReportExportJobPayload): Promise<ReportExportJobResult> {
  const reportUuid = String(payload?.preassignedReportUuid || '');
  if (!reportUuid) throw new AppError('report export job missing preassignedReportUuid', 500);
  const format: 'XLSX' | 'PDF' = payload.format === 'PDF' ? 'PDF' : 'XLSX';

  await markStatus(reportUuid, { status: 'PROCESSING' });

  try {
    // Bounded read: aggregators cap rows at MAX_EXPORT_ROWS internally.
    const { rows, summary, columnsKey } = await fetchReportDataForExport(payload.reportType, payload.filters ?? {});
    const columns = (EXPORT_COLUMN_CATALOG[columnsKey] ?? []) as Column[];

    resolveReportStorageDir();
    const destPath = reportArtifactPath(reportUuid, format);

    let rowCount = 0;
    let fileSizeBytes = 0;

    if (format === 'XLSX') {
      const res = await generateXlsxReportToFile(
        payload.reportName,
        [{
          sheetName: String(payload.reportName || 'Report').slice(0, 28),
          columns: columns.map((c: Column) => ({
            header: c.header,
            key: c.key,
            width: ('width' in c ? (c as any).width : undefined),
            isMoney: c.isMoney === true,
            isDate: false,
          })),
          summary,
          filters: payload.filters ?? {},
          rowsPromise: async (_cap: number) => rows,
        }],
        destPath,
        { reportUuid, reportType: payload.reportType },
      );
      rowCount = res.rowCount;
      fileSizeBytes = res.fileSizeBytes;
    } else {
      const { buffer, fileSizeBytes: pdfSize } = await generatePdfReport({
        reportName: payload.reportName,
        reportType: payload.reportType,
        reportUuid,
        generatedBy: { name: payload.generatedBy?.name ?? 'Bursary Admin', email: payload.generatedBy?.email ?? '' },
        dateRange: { start: payload.filters?.dateFrom ?? null, end: payload.filters?.dateTo ?? null },
        filtersSummary: buildFiltersSummaryString(payload.filters ?? {}),
        filtersRaw: payload.filters ?? {},
        summaryHtml: summaryToHtml(summary),
        detailedHtml: rowsToTableHtml(rows, columns.map((c: Column) => ({
          key: c.key, header: c.header,
          isMoney: c.isMoney === true,
          isNum: c.isMoney === true || (c as any).isNum === true,
          isMonospace: (c as any).isMonospace === true,
        }))),
      });
      await fs.promises.writeFile(destPath, buffer);
      rowCount = rows.length;
      fileSizeBytes = pdfSize;
    }

    await prismaAny.reportExport.update({
      where: { reportUuid },
      data: {
        status: 'COMPLETED',
        rowCount,
        fileSizeBytes: BigInt(fileSizeBytes),
        storagePath: destPath,
        downloadUrl: reportDownloadUrl(reportUuid),
        errorMessage: null,
        expiresAt: new Date(Date.now() + ARTIFACT_TTL_MS),
      },
    });

    // eslint-disable-next-line no-console
    console.log(`[report.export] completed uuid=${reportUuid} type=${payload.reportType} rows=${rowCount} bytes=${fileSizeBytes}`);
    return { reportUuid, rowCount, fileSizeBytes, storagePath: destPath };
  } catch (err: any) {
    const msg = redactForLog(err?.message ?? err, 1000);
    await markStatus(reportUuid, { status: 'FAILED', errorMessage: `report.export worker failed: ${msg}` });
    // eslint-disable-next-line no-console
    console.error(`[report.export] FAILED uuid=${reportUuid} err=${msg}`);
    throw err;
  }
}

let _registered = false;

/**
 * Register the canonical `report.export` handler exactly once. Safe to call
 * multiple times (idempotent); importing this module registers automatically.
 */
export function registerReportExportWorker(): void {
  if (_registered) return;
  _registered = true;
  registerHandler('report.export', async (payload) => {
    await runReportExportJob(payload as ReportExportJobPayload);
  });
}

// Auto-register on module import so the boot path (app.ts) wires the worker.
registerReportExportWorker();
