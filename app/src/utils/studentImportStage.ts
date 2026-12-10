/**
 * Bulk student-import stage view model.
 *
 * `POST /admin/students/upload` responds with
 * `{ status, data: { summary, preview } }` where the counters live under
 * `summary` using API-side names (`totalRecords`, `validRecords`,
 * `invalidRecords`, `duplicateWithinFile`, `duplicateExistingDb`) and each sample
 * row has the shape `{ row, record }`.
 *
 * The bulk-upload preview step previously read un-nested names
 * (`totalRows`, `validCount`, …) straight off the response, so every counter
 * rendered as 0/"—" even though the file had parsed correctly, and the
 * "valid rows" table rendered the `{ row, record }` wrappers directly — printing
 * the wrapper keys as headers and the record as "[object Object]".
 *
 * These helpers flatten the summary once, at the API boundary, and derive the
 * preview-table columns, so the view reads one stable shape.
 */

export interface StudentImportValidRow {
  row: number;
  record: Record<string, unknown>;
}

export interface StudentImportProblemRow {
  row: number;
  record: Record<string, unknown>;
  errors: Array<{ code: string; field?: string; message?: string }>;
}

export interface StudentImportStage {
  uploadId: string | null;
  totalRows: number;
  validCount: number;
  problemCount: number;
  missingColumns: string[];
  withinFileDuplicateCount: number;
  dbDuplicateCount: number;
  preview: {
    validSample: StudentImportValidRow[];
    problemSample: StudentImportProblemRow[];
  };
}

/** Flatten the upload response envelope into the preview-step view model. */
export function normalizeStudentStage(payload: unknown): StudentImportStage {
  const root = (payload ?? {}) as Record<string, any>;
  const summary = (root.summary ?? {}) as Record<string, any>;
  const preview = (root.preview ?? {}) as Record<string, any>;

  return {
    uploadId: summary.uploadId ?? null,
    totalRows: Number(summary.totalRecords) || 0,
    validCount: Number(summary.validRecords) || 0,
    problemCount: Number(summary.invalidRecords) || 0,
    missingColumns: Array.isArray(summary.missingColumns) ? summary.missingColumns : [],
    withinFileDuplicateCount: Number(summary.duplicateWithinFile) || 0,
    dbDuplicateCount: Number(summary.duplicateExistingDb) || 0,
    preview: {
      validSample: Array.isArray(preview.validSample) ? preview.validSample : [],
      problemSample: Array.isArray(preview.problemSample) ? preview.problemSample : [],
    },
  };
}

/**
 * Column order for the "valid rows" preview table: the union of the normalised
 * record fields across the sample, in first-seen order. The spreadsheet row
 * number is rendered separately by the caller and is intentionally not part of
 * this list.
 */
export function validSampleColumns(rows: StudentImportValidRow[]): string[] {
  const cols: string[] = [];
  const seen = new Set<string>();
  for (const r of rows) {
    const record = r?.record;
    if (!record || typeof record !== 'object') continue;
    for (const key of Object.keys(record)) {
      if (!seen.has(key)) {
        seen.add(key);
        cols.push(key);
      }
    }
  }
  return cols;
}
