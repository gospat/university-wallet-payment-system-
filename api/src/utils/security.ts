// Centralized security utilities — one source of truth.
// All repeated validation/sanitization patterns across the API MUST live here.

import crypto from 'crypto';
import fs from 'fs';
import { AppError } from './AppError';

const CSV_FORMULA_TRIGGER = /^[=+\-@\t\r|%]/;
const CSV_DDE_TRIGGER = /^DDE\s*\(/i;

/**
 * Neutralize spreadsheet formula-injection for a SINGLE cell value WITHOUT the
 * CSV-level quoting performed by `csvCellSafe` (use for XLSX/ExcelJS cells and
 * any non-CSV sink). A value beginning with = + - @, tab, CR, |, or a DDE()
 * payload is prefixed with a literal apostrophe so Excel/Sheets/LibreOffice
 * render it as inert text instead of executing it.
 */
export function neutralizeSpreadsheetFormula(value: unknown): string {
  let s: string;
  if (value === null || value === undefined) s = '';
  else if (typeof value === 'object') s = JSON.stringify(value);
  else s = String(value);
  if (s.length > 0 && (CSV_FORMULA_TRIGGER.test(s) || CSV_DDE_TRIGGER.test(s))) {
    s = "'" + s;
  }
  return s;
}

// --- Upload bounds ---------------------------------------------------------

/** Hard ceiling on the number of data rows accepted from one uploaded file. */
export const MAX_UPLOAD_ROWS = 200_000;
/** Hard ceiling on the number of columns accepted from one uploaded file. */
export const MAX_UPLOAD_COLUMNS = 200;

/**
 * Operational ceiling for a NORMAL admin student bulk upload (Package D3).
 *
 * The browser upload path is not a data-migration tool. Historical/legacy
 * migrations must use a dedicated migration workflow, so normal admin uploads
 * are capped at a size the current in-memory spreadsheet parser can serve
 * comfortably. Enforced SERVER-SIDE; the frontend may warn but never decides.
 */
export const MAX_STUDENT_IMPORT_ROWS = 10_000;

/**
 * XLSX (ZIP) archive resource limits (Package D4). Applied to the archive's
 * central directory BEFORE the workbook is handed to the parser, so a
 * decompression bomb is rejected without ever being decompressed. Fails closed.
 */
export const MAX_XLSX_ENTRIES = 2_048;
export const MAX_XLSX_UNCOMPRESSED_BYTES = 256 * 1024 * 1024;
export const MAX_XLSX_WORKSHEETS = 50;

/**
 * Bound the size of an uploaded spreadsheet AFTER parsing (row/column count).
 * Complements the compressed-size cap enforced at the multipart layer so a
 * malicious 1,000,000-row CSV/XLSX (or a decompression bomb) is rejected with a
 * clear 413 instead of exhausting API memory. Fails CLOSED.
 */
export function assertUploadWithinBounds(rowCount: number, columnCount: number): void {
  if (!Number.isFinite(rowCount) || rowCount > MAX_UPLOAD_ROWS) {
    throw new AppError(
      `This file has too many rows (${rowCount}). The maximum is ${MAX_UPLOAD_ROWS.toLocaleString()} rows per upload. Split it into smaller files and try again.`,
      413,
    );
  }
  if (!Number.isFinite(columnCount) || columnCount > MAX_UPLOAD_COLUMNS) {
    throw new AppError(
      `This file has too many columns (${columnCount}). The maximum is ${MAX_UPLOAD_COLUMNS} columns per upload.`,
      413,
    );
  }
}

/**
 * Enforce the operationally-safe STUDENT import ceiling. Distinct from the
 * memory-safety cap above: this is the "normal admin upload" limit (D3).
 */
export function assertStudentImportWithinBounds(rowCount: number, columnCount: number): void {
  if (!Number.isFinite(rowCount) || rowCount > MAX_STUDENT_IMPORT_ROWS) {
    throw new AppError(
      `This file has too many rows (${rowCount}). A normal student upload is limited to ${MAX_STUDENT_IMPORT_ROWS.toLocaleString()} records. For larger historical imports, contact the system administrator to use the dedicated data-migration workflow.`,
      413,
    );
  }
  if (!Number.isFinite(columnCount) || columnCount > MAX_UPLOAD_COLUMNS) {
    throw new AppError(
      `This file has too many columns (${columnCount}). The maximum is ${MAX_UPLOAD_COLUMNS} columns per upload.`,
      413,
    );
  }
}

// --- XLSX (ZIP) archive inspection -----------------------------------------

export interface ZipInspection {
  /** Number of entries recorded in the archive central directory. */
  entries: number;
  /** Sum of the (declared) uncompressed sizes of every entry, in bytes. */
  totalUncompressedBytes: number;
  /** Number of `xl/worksheets/sheetN.xml` parts (worksheet count). */
  worksheets: number;
}

const EOCD_SIG = 0x06054b50;
const CDH_SIG = 0x02014b50;
const ZIP64_MARKER_16 = 0xffff;
const ZIP64_MARKER_32 = 0xffffffff;

function findEndOfCentralDirectory(buf: Buffer): number {
  // The EOCD record is 22 bytes + up to 65,535 bytes of trailing comment.
  const min = Math.max(0, buf.length - 22 - 0xffff);
  for (let i = buf.length - 22; i >= min; i--) {
    if (buf.readUInt32LE(i) === EOCD_SIG) return i;
  }
  return -1;
}

/**
 * Inspect an XLSX archive's central directory WITHOUT decompressing it.
 *
 * Rejects (fails closed, as an AppError) when:
 *   * the archive is malformed / truncated / not a ZIP;
 *   * it uses ZIP64 (unbounded / oversized — never needed for a valid upload);
 *   * it declares more entries than MAX_XLSX_ENTRIES;
 *   * its total uncompressed size exceeds MAX_XLSX_UNCOMPRESSED_BYTES;
 *   * it declares more worksheets than MAX_XLSX_WORKSHEETS.
 *
 * A well-formed, ordinary spreadsheet passes untouched.
 */
export function inspectZipArchive(buf: Buffer): ZipInspection {
  const malformed = (detail: string): AppError =>
    new AppError(`Malformed or unsupported spreadsheet archive (${detail}). Please re-export the file as .xlsx and try again.`, 400);

  if (buf.length < 22) throw malformed('too small');
  const eocd = findEndOfCentralDirectory(buf);
  if (eocd < 0) throw malformed('no end-of-central-directory record');

  const totalEntries = buf.readUInt16LE(eocd + 10);
  const cdSize = buf.readUInt32LE(eocd + 12);
  const cdOffset = buf.readUInt32LE(eocd + 16);

  if (totalEntries === ZIP64_MARKER_16 || cdOffset === ZIP64_MARKER_32 || cdSize === ZIP64_MARKER_32) {
    throw new AppError(
      'This spreadsheet archive is too large (ZIP64) to be accepted for a normal upload. Please split it into smaller files.',
      413,
    );
  }
  if (totalEntries > MAX_XLSX_ENTRIES) {
    throw new AppError(
      `This spreadsheet archive contains too many parts (${totalEntries}). The maximum is ${MAX_XLSX_ENTRIES}.`,
      413,
    );
  }
  if (cdOffset + cdSize > buf.length) throw malformed('central directory out of bounds');

  let entries = 0;
  let totalUncompressedBytes = 0;
  let worksheets = 0;
  let p = cdOffset;

  while (entries < totalEntries) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== CDH_SIG) {
      throw malformed('truncated central directory');
    }
    const compressedSize = buf.readUInt32LE(p + 20);
    const uncompressedSize = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);

    if (uncompressedSize === ZIP64_MARKER_32 || compressedSize === ZIP64_MARKER_32) {
      throw new AppError(
        'This spreadsheet archive is too large (ZIP64) to be accepted for a normal upload. Please split it into smaller files.',
        413,
      );
    }

    totalUncompressedBytes += uncompressedSize;
    if (totalUncompressedBytes > MAX_XLSX_UNCOMPRESSED_BYTES) {
      throw new AppError(
        `This spreadsheet expands to more than ${Math.floor(MAX_XLSX_UNCOMPRESSED_BYTES / (1024 * 1024))} MB when unpacked and is not accepted. This usually means the file is corrupt or a zip bomb.`,
        413,
      );
    }

    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    if (/^xl\/worksheets\/sheet\d+\.xml$/i.test(name)) {
      worksheets += 1;
      if (worksheets > MAX_XLSX_WORKSHEETS) {
        throw new AppError(
          `This workbook has too many worksheets (${worksheets}). The maximum is ${MAX_XLSX_WORKSHEETS}.`,
          413,
        );
      }
    }

    entries += 1;
    p += 46 + nameLen + extraLen + commentLen;
  }

  return { entries, totalUncompressedBytes, worksheets };
}


// --- HTML escaping ---------------------------------------------------------

/**
 * Escape a value for safe interpolation into an HTML context (element text or a
 * double/single-quoted attribute). Centralized so every server-rendered email /
 * template escapes user-, student- and admin-controlled values identically.
 */
export function escapeHtml(value: unknown): string {
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function randomHex(n: number): string {
  return crypto.randomBytes(n).toString('hex');
}

/**
 * Neutralize CSV formula-injection vectors (OWASP CSV Injection).
 * Prefixes trigger chars (= + - @ \t \r | % DDE(...)) with a SAFE apostrophe '
 * that Excel/Sheets/LibreOffice render as literal text prefix (no execution).
 *
 * Also performs standard CSV quoting: doubles internal quotes and wraps
 * values containing comma/quote/newline in double-quotes.
 */
export function csvCellSafe(value: unknown): string {
  let s: string;
  if (value === null || value === undefined) s = '';
  else if (typeof value === 'object') s = JSON.stringify(value);
  else s = String(value);

  if (s.length > 0 && (CSV_FORMULA_TRIGGER.test(s) || CSV_DDE_TRIGGER.test(s))) {
    s = "'" + s;
  }

  if (/[",\n\r]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export function csvLineSafe(cells: unknown[]): string {
  return cells.map(csvCellSafe).join(',') + '\r\n';
}

// --- Allowlisted file signatures ---------------------------------------------------------

type SignatureCheck = { mime: string; ext: string; check: (buffer: Buffer) => boolean };

const SIGNATURES: SignatureCheck[] = [
  {
    mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    ext: 'xlsx',
    check: (b) => b.length >= 4 && b[0] === 0x50 && b[1] === 0x4b && b[2] === 0x03 && b[3] === 0x04,
  },
  {
    mime: 'text/csv',
    ext: 'csv',
    check: (b) => {
      if (b.length === 0) return false;
      // Accept UTF-8 BOM (EF BB BF) or printable ASCII start / printable start
      let offset = 0;
      if (b.length >= 3 && b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) offset = 3;
      // Quick sanity: first non-empty line either contains a comma, starts with # comment,
      // or the first 64 bytes are printable CSV characters (no binary).
      const head = b.slice(offset, offset + 128);
      for (let i = 0; i < head.length; i++) {
        const c = head[i];
        // Tab, CR, LF, space, printable ASCII, and UTF-8 continuation bytes all permitted.
        const isPrintable = (c >= 0x20 && c <= 0x7e) || c === 0x09 || c === 0x0a || c === 0x0d || c >= 0x80;
        if (!isPrintable) return false;
      }
      return true;
    },
  },
];

/**
 * Accepted spreadsheet kinds. Legacy `.xls` (BIFF/OLE2) is intentionally NOT
 * supported: the parser path is XLSX (Office Open XML) only, so advertising
 * `.xls` would accept files the parser cannot reliably read. (Package D5.)
 */
export type FileKind = 'csv' | 'xlsx';

export interface FileValidation {
  ok: boolean;
  mime?: string;
  ext?: string;
  error?: string;
}

/** Upper bound on how much of an XLSX archive we will read to inspect it. */
const MAX_ARCHIVE_SCAN_BYTES = 64 * 1024 * 1024;

/**
 * Magic-byte + extension alignment validation for uploaded spreadsheets.
 * Blocks polyglot attacks (e.g. "harmless.csv.php" or "image.php.xlsx" with wrong bytes).
 * Reads up to 16KB from start of file — enough to catch ZIP headers (XLSX) / CSV charset.
 *
 * For XLSX it additionally inspects the ZIP central directory (see
 * `inspectZipArchive`) so a decompression bomb / malformed archive is rejected
 * BEFORE the workbook is decompressed. Fails closed.
 */
export function validateSpreadsheetBytes(filepath: string, declaredExtLower: string, allowedKinds: FileKind[] = ['csv', 'xlsx']): FileValidation {
  let head: Buffer;
  try {
    const fd = fs.openSync(filepath, 'r');
    try {
      const size = fs.fstatSync(fd).size;
      head = Buffer.alloc(Math.min(16 * 1024, size));
      fs.readSync(fd, head, 0, head.length, 0);
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return { ok: false, error: 'File not accessible for validation. Please re-upload.' };
  }
  if (head.length === 0) return { ok: false, error: 'Empty file. Please upload a non-empty CSV or XLSX file.' };

  const matched = SIGNATURES.filter((sig) => allowedKinds.includes(sig.ext as FileKind)).find((sig) => sig.check(head));
  if (!matched) {
    return {
      ok: false,
      error: `Unsupported file content. File extension "${declaredExtLower}" does not match its content bytes. Please upload a valid CSV or XLSX file.`,
    };
  }
  // Cross-check declared extension against actual bytes (no "file.csv.exe" tricks, no polyglots).
  const extMatches = declaredExtLower === `.${matched.ext}` || declaredExtLower === matched.ext;
  if (!extMatches) {
    return {
      ok: false,
      error: `File type mismatch. File claims extension "${declaredExtLower}" but its bytes are ${matched.ext.toUpperCase()}. Rename or re-export the file.`,
    };
  }
  if (matched.ext === 'xlsx') {
    let full: Buffer;
    try {
      const stat = fs.statSync(filepath);
      if (stat.size > MAX_ARCHIVE_SCAN_BYTES) {
        return { ok: false, error: 'File is too large to validate. Please upload a smaller XLSX file.' };
      }
      full = fs.readFileSync(filepath);
    } catch {
      return { ok: false, error: 'File not accessible for validation. Please re-upload.' };
    }
    try {
      inspectZipArchive(full);
    } catch (e) {
      return { ok: false, error: e instanceof AppError ? e.message : 'Malformed spreadsheet archive.' };
    }
  }
  return { ok: true, mime: matched.mime, ext: matched.ext };
}

// --- Secure prototype-safe property access -------------------------------------------------

/**
 * Mitigate prototype-pollution fallout when reading user-provided object property names.
 * Prefer hasOwn over in-operator when bracket-accessing req.body/query objects.
 */
export function safeGet<T = unknown>(obj: Record<string, unknown> | null | undefined, key: string | number | symbol): T | undefined {
  if (!obj || typeof obj !== 'object') return undefined;
  const k = String(key);
  if (!Object.prototype.hasOwnProperty.call(obj, k)) return undefined;
  // Reject dunder-proto / constructor / prototype poisoning outright.
  if (k === '__proto__' || k === 'constructor' || k === 'prototype') return undefined;
  return (obj as any)[k] as T;
}

export function hasOwn(obj: unknown, key: string | number | symbol): boolean {
  return !!obj && typeof obj === 'object' && Object.prototype.hasOwnProperty.call(obj, key as string);
}

// --- Helpers: Trust Proxy / Forwarded IP parsing -------------------------------------------

/**
 * Authoritative client IP (same rule as utils/http.ts `reqIp`).
 *
 * SECURITY: do NOT read `X-Forwarded-For` directly. Its left-most value is
 * attacker-controlled, so trusting it allows source-IP spoofing (bypassing
 * IP rate limits, poisoning audit logs / security alerts). `req.ip` is the
 * Express-derivative of the socket address + the app's `trust proxy` setting.
 */
export function realClientIp(req: { ip?: string; headers?: Record<string, string | string[] | undefined> }): string {
  return (req.ip ?? '').toString().slice(0, 64);
}

// --- Export integrity (HMAC-SHA256) -------------------------------------------------------

export function hmacIntegrity(input: string | Buffer): string {
  const key = process.env.AUDIT_INTEGRITY_SECRET || process.env.JWT_SECRET || '';
  const hmac = crypto.createHmac('sha256', key);
  hmac.update(input);
  return hmac.digest('hex');
}

const UTF8_BOM = '\uFEFF';

export function appendCsvIntegrityTrailer(csvContent: string): string {
  let content = csvContent;
  if (content.length === 0 || content.charCodeAt(0) !== 0xFEFF) {
    content = UTF8_BOM + content;
  }
  const byteCount = Buffer.byteLength(content, 'utf8');
  const hash = hmacIntegrity(Buffer.from(content, 'utf8'));
  const line1 = `#_integrity:algo=HMAC-SHA256,length=${byteCount}\r\n`;
  const line2 = `#_integrity:hash=${hash}\r\n`;
  return content + line1 + line2;
}

export function verifyCsvIntegrity(content: string): { ok: boolean; byteCount?: number; hash?: string; reason?: string } {
  if (!content || content.length < 2) {
    return { ok: false, reason: 'Content too short' };
  }
  const lines = content.split(/\r?\n/);
  const lastTwo: string[] = [];
  for (let i = lines.length - 1; i >= 0 && lastTwo.length < 2; i--) {
    if (lines[i].trim().length > 0) {
      lastTwo.unshift(lines[i]);
    }
  }
  if (lastTwo.length < 2) {
    return { ok: false, reason: 'Integrity trailer lines not found' };
  }
  const metaMatch = lastTwo[0].match(/^#_integrity:algo=([^,]+),length=(\d+)\s*$/);
  const hashMatch = lastTwo[1].match(/^#_integrity:hash=([0-9a-f]{64})\s*$/i);
  if (!metaMatch || !hashMatch) {
    return { ok: false, reason: 'Integrity trailer format invalid' };
  }
  const algo = metaMatch[1];
  const byteCount = parseInt(metaMatch[2], 10);
  const statedHash = hashMatch[1].toLowerCase();
  if (algo !== 'HMAC-SHA256') {
    return { ok: false, reason: `Unsupported algo: ${algo}` };
  }
  const contentBuf = Buffer.from(content, 'utf8');
  if (byteCount > contentBuf.length) {
    return { ok: false, byteCount, hash: statedHash, reason: 'Byte count exceeds content length' };
  }
  const actualPayload = contentBuf.slice(0, byteCount);
  const actualHash = hmacIntegrity(actualPayload);
  if (actualHash !== statedHash) {
    return { ok: false, byteCount, hash: statedHash, reason: `Hash mismatch (expected ${statedHash}, got ${actualHash})` };
  }
  return { ok: true, byteCount, hash: statedHash };
}
