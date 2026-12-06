/**
 * UPLOAD / EXPORT HARDENING TESTS (Requirements 21 + 22)
 * =====================================================================
 * Exercises the REAL enforcement points without a database:
 *   · extension allow-list + magic-byte/content alignment  -> validateSpreadsheetBytes
 *   · row / column ceilings                                -> assertUploadWithinBounds
 *   · spreadsheet formula-injection neutralization         -> csvCellSafe / neutralizeSpreadsheetFormula
 *   · HTML escaping                                        -> escapeHtml
 *   · multipart controller: extension filter, content mismatch, size
 *     ceiling (413), traversal-safe temp handling, temp-file cleanup.
 *
 * The upload controller is mounted on a minimal Express app with a stubbed
 * user + stubbed import service, so no MySQL/Redis is touched.
 */

import express, { NextFunction, Request, Response } from 'express';
import request from 'supertest';
import fs from 'fs';
import os from 'os';
import path from 'path';

import { stageStudentUpload } from '../controllers/bulkUpload';
import { BulkStudentUploadService } from '../services/studentImport';
import {
  MAX_UPLOAD_COLUMNS,
  MAX_UPLOAD_ROWS,
  MAX_STUDENT_IMPORT_ROWS,
  assertStudentImportWithinBounds,
  assertUploadWithinBounds,
  csvCellSafe,
  csvLineSafe,
  escapeHtml,
  inspectZipArchive,
  neutralizeSpreadsheetFormula,
  validateSpreadsheetBytes,
} from '../utils/security';
import { AppError } from '../utils/AppError';
import * as XLSX from '../utils/xlsxAdapter';

// Only `BulkStudentUploadService.stageUpload` is consumed by the controller.
jest.mock('../services/studentImport', () => ({
  BulkStudentUploadService: {
    stageUpload: jest.fn(async () => ({ summary: { uploadId: 'up-test' }, preview: {} })),
  },
}));

const stageUploadMock = BulkStudentUploadService.stageUpload as unknown as jest.Mock;

const VALID_CSV = Buffer.from('email,firstName,lastName,matricNumber,phoneNumber\nx@y.z,A,B,M/1,08030000000\n');

/**
 * Build a minimal but structurally-valid ZIP central directory so the D4
 * archive inspection can be exercised without inflating anything. The buffer
 * begins with the local-file-header magic (PK\x03\x04) so the xlsx
 * magic-byte signature matches; the central directory + EOCD follow.
 */
function buildZip(
  entries: Array<{ name: string; uncompressedSize?: number; compressedSize?: number }>,
  opts?: { zip64EntryCount?: boolean; zip64Offset?: boolean },
): Buffer {
  const cdParts: Buffer[] = [];
  for (const e of entries) {
    const nameBuf = Buffer.from(e.name, 'utf8');
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0); // central-directory header signature
    cd.writeUInt32LE(e.compressedSize ?? 0, 20);
    cd.writeUInt32LE(e.uncompressedSize ?? 0, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt16LE(0, 30); // extra length
    cd.writeUInt16LE(0, 32); // comment length
    cdParts.push(cd, nameBuf);
  }
  const cd = Buffer.concat(cdParts);
  const prefix = Buffer.from([0x50, 0x4b, 0x03, 0x04]); // PK\x03\x04
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(opts?.zip64EntryCount ? 0xffff : entries.length, 10); // total entries
  eocd.writeUInt32LE(cd.length, 12); // central directory size
  eocd.writeUInt32LE(opts?.zip64Offset ? 0xffffffff : prefix.length, 16); // central directory offset
  return Buffer.concat([prefix, cd, eocd]);
}

async function buildRealXlsx(): Promise<Buffer> {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.aoa_to_sheet([
      ['email', 'firstName', 'lastName', 'matricNumber', 'phoneNumber'],
      ['x@y.z', 'A', 'B', 'M/1', '08030000000'],
    ]),
    'Template',
  );
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
}

function buildApp(): express.Express {
  const app = express();
  app.use((req: Request, _res: Response, next: NextFunction) => {
    (req as any).user = { id: 42, role: 'ADMIN' };
    next();
  });
  app.post('/upload', stageStudentUpload as any);
  // Minimal error handler mirroring the production response shape.
  app.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
    const status = err instanceof AppError ? err.statusCode : 500;
    res.status(status).json({ status: 'fail', message: err?.message ?? 'error' });
  });
  return app;
}

describe('Req 21c — extension allow-list & magic-byte/content alignment', () => {
  let tmpDir: string;
  let csvPath: string;
  let xlsxPath: string;
  let emptyPath: string;
  let junkPath: string;
  let olePath: string;
  let zipBombPath: string;
  let zip64Path: string;
  let tooManySheetsPath: string;
  let truncatedZipPath: string;

  beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'upload-hardening-'));
    csvPath = path.join(tmpDir, 'students.csv');
    xlsxPath = path.join(tmpDir, 'students.xlsx');
    emptyPath = path.join(tmpDir, 'empty.csv');
    junkPath = path.join(tmpDir, 'junk.bin');
    olePath = path.join(tmpDir, 'legacy.xls');
    zipBombPath = path.join(tmpDir, 'bomb.xlsx');
    zip64Path = path.join(tmpDir, 'zip64.xlsx');
    tooManySheetsPath = path.join(tmpDir, 'sheets.xlsx');
    truncatedZipPath = path.join(tmpDir, 'truncated.xlsx');

    fs.writeFileSync(csvPath, VALID_CSV);
    fs.writeFileSync(xlsxPath, await buildRealXlsx());
    fs.writeFileSync(emptyPath, Buffer.alloc(0));
    fs.writeFileSync(junkPath, Buffer.from([0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0xff, 0xfe]));
    // OLE2/BIFF header — a real legacy .xls container.
    fs.writeFileSync(olePath, Buffer.concat([Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), Buffer.alloc(64, 0x00)]));
    // Declares a single 300 MB expansion (over the 256 MB cap).
    fs.writeFileSync(zipBombPath, buildZip([{ name: 'xl/worksheets/sheet1.xml', uncompressedSize: 300 * 1024 * 1024 }]));
    // ZIP64 EOCD entry count marker.
    fs.writeFileSync(zip64Path, buildZip([{ name: 'xl/worksheets/sheet1.xml' }], { zip64EntryCount: true }));
    // 51 worksheet parts (over the 50 cap).
    fs.writeFileSync(
      tooManySheetsPath,
      buildZip(Array.from({ length: 51 }, (_, i) => ({ name: `xl/worksheets/sheet${i + 1}.xml` }))),
    );
    // Only the 8-byte magic: no central directory.
    fs.writeFileSync(truncatedZipPath, Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00, 0x00, 0x00, 0x00]));
  });

  afterAll(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('accepts a CSV whose declared extension matches its bytes', () => {
    expect(validateSpreadsheetBytes(csvPath, '.csv').ok).toBe(true);
  });

  it('accepts a real XLSX (ZIP) whose declared extension matches its bytes', () => {
    expect(validateSpreadsheetBytes(xlsxPath, '.xlsx').ok).toBe(true);
  });

  it('rejects when the declared extension does NOT match the content bytes (polyglot)', () => {
    const res = validateSpreadsheetBytes(xlsxPath, '.csv');
    expect(res.ok).toBe(false);
    expect(String(res.error)).toMatch(/mismatch/i);
  });

  it('rejects CSV bytes declared as XLSX', () => {
    expect(validateSpreadsheetBytes(csvPath, '.xlsx').ok).toBe(false);
  });

  it('rejects a cannot-be-parsed file with a .xlsx extension', () => {
    expect(validateSpreadsheetBytes(junkPath, '.xlsx').ok).toBe(false);
  });

  it('rejects a disallowed extension (.exe) regardless of content', () => {
    expect(validateSpreadsheetBytes(csvPath, '.exe').ok).toBe(false);
  });

  it('rejects an empty file', () => {
    const res = validateSpreadsheetBytes(emptyPath, '.csv');
    expect(res.ok).toBe(false);
  });

  it('rejects binary junk that matches no allow-listed signature', () => {
    expect(validateSpreadsheetBytes(junkPath, '.csv').ok).toBe(false);
  });

  // --- D5: legacy .xls support removed --------------------------------------
  it('rejects a legacy .xls (OLE2) file — format support removed (D5)', () => {
    expect(validateSpreadsheetBytes(olePath, '.xls').ok).toBe(false);
  });

  it('rejects OLE2 bytes even when declared as .xlsx', () => {
    expect(validateSpreadsheetBytes(olePath, '.xlsx').ok).toBe(false);
  });

  // --- D4: archive resource protection --------------------------------------
  it('rejects a truncated ZIP (no central directory)', () => {
    const res = validateSpreadsheetBytes(truncatedZipPath, '.xlsx');
    expect(res.ok).toBe(false);
    expect(String(res.error)).toMatch(/malformed|unsupported/i);
  });

  it('rejects a ZIP64 archive', () => {
    const res = validateSpreadsheetBytes(zip64Path, '.xlsx');
    expect(res.ok).toBe(false);
    expect(String(res.error)).toMatch(/ZIP64|too large/i);
  });

  it('rejects a zip-bomb (declared expansion over the cap) before decompression', () => {
    const res = validateSpreadsheetBytes(zipBombPath, '.xlsx');
    expect(res.ok).toBe(false);
    expect(String(res.error)).toMatch(/zip bomb|expands/i);
  });

  it('rejects a workbook with too many worksheets', () => {
    const res = validateSpreadsheetBytes(tooManySheetsPath, '.xlsx');
    expect(res.ok).toBe(false);
    expect(String(res.error)).toMatch(/worksheets/i);
  });

  it('inspectZipArchive returns entry/worksheet counts for a valid archive', () => {
    const zip = buildZip([
      { name: '[Content_Types].xml' },
      { name: 'xl/workbook.xml' },
      { name: 'xl/worksheets/sheet1.xml', uncompressedSize: 1024 },
    ]);
    const info = inspectZipArchive(zip);
    expect(info.entries).toBe(3);
    expect(info.worksheets).toBe(1);
    expect(info.totalUncompressedBytes).toBe(1024);
  });
});

describe('Req D3 — student import ceiling (10,000 records)', () => {
  it('exposes the documented 10,000-record ceiling', () => {
    expect(MAX_STUDENT_IMPORT_ROWS).toBe(10_000);
  });

  it('accepts counts exactly at the ceiling', () => {
    expect(() => assertStudentImportWithinBounds(MAX_STUDENT_IMPORT_ROWS, MAX_UPLOAD_COLUMNS)).not.toThrow();
  });

  it('rejects rows over the student ceiling with a 413', () => {
    try {
      assertStudentImportWithinBounds(MAX_STUDENT_IMPORT_ROWS + 1, 1);
      throw new Error('expected assertStudentImportWithinBounds to throw');
    } catch (e) {
      expect(e).toBeInstanceOf(AppError);
      expect((e as AppError).statusCode).toBe(413);
    }
  });

  it('rejects columns over the ceiling with a 413', () => {
    expect(() => assertStudentImportWithinBounds(1, MAX_UPLOAD_COLUMNS + 1)).toThrow(AppError);
  });

  it('rejects non-finite counts (fail closed)', () => {
    expect(() => assertStudentImportWithinBounds(Number.NaN, 1)).toThrow(AppError);
  });
});

describe('Req 21e — bounded row / column ceilings', () => {
  it('accepts counts exactly at the ceiling', () => {
    expect(() => assertUploadWithinBounds(MAX_UPLOAD_ROWS, MAX_UPLOAD_COLUMNS)).not.toThrow();
  });

  it('rejects rows over the ceiling with a 413', () => {
    try {
      assertUploadWithinBounds(MAX_UPLOAD_ROWS + 1, 1);
      throw new Error('expected assertUploadWithinBounds to throw');
    } catch (e) {
      expect(e).toBeInstanceOf(AppError);
      expect((e as AppError).statusCode).toBe(413);
    }
  });

  it('rejects columns over the ceiling with a 413', () => {
    try {
      assertUploadWithinBounds(1, MAX_UPLOAD_COLUMNS + 1);
      throw new Error('expected assertUploadWithinBounds to throw');
    } catch (e) {
      expect(e).toBeInstanceOf(AppError);
      expect((e as AppError).statusCode).toBe(413);
    }
  });

  it('rejects non-finite counts (fail closed)', () => {
    expect(() => assertUploadWithinBounds(Number.NaN, 1)).toThrow(AppError);
  });
});

describe('CSV / XLSX formula-injection neutralization', () => {
  // csvCellSafe ALSO performs CSV quoting, so a neutralized value may be
  // wrapped in double-quotes. Strip that wrapping before asserting the
  // apostrophe neutralizer is the first character of the field payload.
  const unwrapCsv = (v: string): string =>
    v.startsWith('"') && v.endsWith('"') ? v.slice(1, -1).replace(/""/g, '"') : v;

  it.each(['=1+1', '+cmd|calc', '-2+3', '@SUM(A1)', '\tDDE', '\rX', '|x', 'DDE("cmd")'])(
    'neutralizes formula trigger %p in csvCellSafe',
    (payload) => {
      const out = csvCellSafe(payload);
      expect(unwrapCsv(out).startsWith("'")).toBe(true);
    },
  );

  it('leaves an ordinary value unchanged (no spurious prefix)', () => {
    expect(csvCellSafe('Ada Okafor')).toBe('Ada Okafor');
  });

  it('neutralizeSpreadsheetFormula prefixes a trigger value without CSV quoting', () => {
    expect(neutralizeSpreadsheetFormula('=2+2')).toBe("'=2+2");
    expect(neutralizeSpreadsheetFormula('normal text')).toBe('normal text');
    expect(neutralizeSpreadsheetFormula(null)).toBe('');
  });

  it('csvLineSafe neutralizes every cell in a row and terminates with CRLF', () => {
    const line = csvLineSafe(['=HYPERLINK("x")', 'safe', '@bad']);
    expect(line.endsWith('\r\n')).toBe(true);
    expect(line).toContain("'=HYPERLINK");
    expect(line).toContain("'@bad");
  });
});

describe('Req 22 — HTML escaping helper', () => {
  it('escapes angle brackets, quotes and ampersands', () => {
    expect(escapeHtml('<script>alert("x")&\'</script>')).toBe(
      '&lt;script&gt;alert(&quot;x&quot;)&amp;&#39;&lt;/script&gt;',
    );
  });

  it('returns empty string for null/undefined', () => {
    expect(escapeHtml(null)).toBe('');
    expect(escapeHtml(undefined)).toBe('');
  });
});

describe('Req 21a/21b/21c/21f — multipart controller hardening (no DB)', () => {
  beforeEach(() => stageUploadMock.mockClear());

  it('rejects a disallowed file extension (extension allow-list)', async () => {
    const res = await request(buildApp())
      .post('/upload')
      .attach('file', VALID_CSV, 'students.txt');
    expect(res.status).toBe(400);
    expect(stageUploadMock).not.toHaveBeenCalled();
  });

  it('rejects a file whose bytes do not match its .csv extension', async () => {
    const res = await request(buildApp())
      .post('/upload')
      .attach('file', Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00, 0x00, 0x00, 0x00]), 'students.csv');
    expect(res.status).toBe(400);
    expect(stageUploadMock).not.toHaveBeenCalled();
  });

  it('rejects a legacy .xls upload at the extension allow-list (D5)', async () => {
    const res = await request(buildApp())
      .post('/upload')
      .attach('file', VALID_CSV, 'students.xls');
    expect(res.status).toBe(400);
    expect(stageUploadMock).not.toHaveBeenCalled();
  });

  it('accepts a valid CSV, stages it, then removes the temp file', async () => {
    const res = await request(buildApp())
      .post('/upload')
      .attach('file', VALID_CSV, 'students.csv');
    expect(res.status).toBe(200);
    expect(stageUploadMock).toHaveBeenCalledTimes(1);
    const arg = stageUploadMock.mock.calls[0][0] as { filePath: string; fileName: string };
    expect(path.isAbsolute(arg.filePath)).toBe(true);
    expect(fs.existsSync(arg.filePath)).toBe(false); // cleaned up in `finally`
  });

  it('does NOT derive the stored temp path from a client path-traversal filename', async () => {
    const res = await request(buildApp())
      .post('/upload')
      .attach('file', VALID_CSV, '../../../../etc/evil.csv');
    expect(res.status).toBe(200);
    const arg = stageUploadMock.mock.calls[0][0] as { filePath: string };
    expect(arg.filePath).not.toContain('..');
    expect(fs.existsSync(arg.filePath)).toBe(false);
  });

  it('rejects a file larger than the 20 MB cap with 413', async () => {
    const oversized = Buffer.alloc(20 * 1024 * 1024 + 1024, 0x61);
    const res = await request(buildApp())
      .post('/upload')
      .attach('file', oversized, 'big.csv');
    expect(res.status).toBe(413);
    expect(stageUploadMock).not.toHaveBeenCalled();
  }, 30000);
});
