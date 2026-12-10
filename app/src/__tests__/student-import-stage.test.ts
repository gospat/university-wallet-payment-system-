/**
 * Bulk student-import stage view model — response-envelope regression
 * =============================================================================
 * `POST /admin/students/upload` responds with `{ summary, preview }`. The
 * preview step previously read un-nested counters (`totalRows`, `validCount`,
 * …) straight off the response, so every summary tile rendered 0/"—" even
 * though the file had parsed correctly — while the "valid rows" table rendered
 * the raw `{ row, record }` wrappers, printing "row"/"record" headers and
 * "[object Object]" cells.
 */

import { describe, it, expect } from 'vitest';
import { normalizeStudentStage, validSampleColumns } from '../utils/studentImportStage';

// Mirror of the real API payload (counters under `summary`, sample rows wrapped).
const apiPayload = {
  summary: {
    uploadId: 'stage-abc-123',
    fileName: 'students.xlsx',
    createdAt: '2026-12-08T09:00:00.000Z',
    totalRecords: 4,
    validRecords: 2,
    invalidRecords: 1,
    missingColumns: ['studentCategory'],
    duplicateWithinFile: 1,
    duplicateExistingDb: 3,
  },
  preview: {
    validSample: [
      { row: 2, record: { matricNumber: 'BU/22/001', firstName: 'Ada', lastName: 'Obi' } },
      { row: 3, record: { matricNumber: 'BU/22/002', firstName: 'Bola', lastName: 'Eze' } },
    ],
    problemSample: [
      { row: 4, record: { matricNumber: '' }, errors: [{ code: 'MISSING_MATRIC', field: 'matricNumber', message: 'required' }] },
    ],
    errorPreviewPath: '/tmp/errors.csv',
  },
};

describe('normalizeStudentStage — flattens the { summary, preview } envelope', () => {
  it('exposes the summary counters under the names the preview step renders', () => {
    const stage = normalizeStudentStage(apiPayload);
    expect(stage.uploadId).toBe('stage-abc-123');
    expect(stage.totalRows).toBe(4);
    expect(stage.validCount).toBe(2);
    expect(stage.problemCount).toBe(1);
    expect(stage.withinFileDuplicateCount).toBe(1);
    expect(stage.dbDuplicateCount).toBe(3);
    expect(stage.missingColumns).toEqual(['studentCategory']);
  });

  it('regression: counters are NOT zeroed by reading the wrong level', () => {
    const stage = normalizeStudentStage(apiPayload);
    // Previously every one of these fell through to 0 because the UI read
    // `payload.totalRows` etc. instead of `payload.summary.totalRecords`.
    expect(stage.totalRows).not.toBe(0);
    expect(stage.validCount).not.toBe(0);
    expect(stage.problemCount).not.toBe(0);
    expect(stage.withinFileDuplicateCount).not.toBe(0);
    expect(stage.dbDuplicateCount).not.toBe(0);
    expect(stage.uploadId).not.toBeNull();
  });

  it('preserves the preview samples so the sample tables still render', () => {
    const stage = normalizeStudentStage(apiPayload);
    expect(stage.preview.validSample).toHaveLength(2);
    expect(stage.preview.validSample[0]).toEqual(apiPayload.preview.validSample[0]);
    expect(stage.preview.problemSample).toHaveLength(1);
  });

  it('is safe on a null / partial / malformed payload', () => {
    for (const bad of [null, undefined, {}, { summary: null }, { preview: null }, { summary: {}, preview: {} }]) {
      const stage = normalizeStudentStage(bad);
      expect(stage.uploadId).toBeNull();
      expect(stage.totalRows).toBe(0);
      expect(stage.validCount).toBe(0);
      expect(stage.problemCount).toBe(0);
      expect(stage.missingColumns).toEqual([]);
      expect(stage.preview.validSample).toEqual([]);
      expect(stage.preview.problemSample).toEqual([]);
    }
  });
});

describe('validSampleColumns — derives the sample table columns', () => {
  it('returns the record fields, never the wrapper keys', () => {
    const cols = validSampleColumns(apiPayload.preview.validSample);
    expect(cols).toEqual(['matricNumber', 'firstName', 'lastName']);
    expect(cols).not.toContain('row');
    expect(cols).not.toContain('record');
  });

  it('unions the fields across rows in first-seen order (sparse rows included)', () => {
    const cols = validSampleColumns([
      { row: 2, record: { matricNumber: 'A', email: 'a@x.io' } },
      { row: 3, record: { matricNumber: 'B', firstName: 'Bola' } },
    ]);
    expect(cols).toEqual(['matricNumber', 'email', 'firstName']);
  });

  it('tolerates a missing record and an empty sample', () => {
    expect(validSampleColumns([])).toEqual([]);
    expect(validSampleColumns([{ row: 2, record: undefined as any }])).toEqual([]);
  });
});
