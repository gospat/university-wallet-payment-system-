// =============================================================================
// Bulk Upload Service — Student CSV/XLSX import (7-step workflow §9-§11)
//
// Steps:
//   1. UPLOAD    : POST upload/students  → multipart file → returns { uploadId, summary }
//   2. PARSE     : (handled inside #1 by parseCsvOrXlsx)
//   3. VALIDATE  : column checks, type checks, email/phone regexes → invalidRows[]
//   4. DUP DETECT: within-file duplicates + vs-DB duplicates → duplicates[]
//   5. PREVIEW   : GET  uploads/:id → {summary, validRecords, problemRecords, errorCsvUrl}
//   6. CONFIRM   : POST uploads/:id/confirm { duplicateStrategy: 'SKIP'|'UPDATE'|'CANCEL' }
//                  → runs import, returns results.
//   7. AUDIT LOG : StudentImport batch + per-student STUDENT_CREATED/STUDENT_UPDATED.
//
// Staging state is NOT process-local. A parsed + validated upload is persisted
// durably in MySQL (see services/studentUploadStageStore.ts) keyed by
// `uploadId`, so a follow-up preview/confirm request survives an API restart
// and can be served by ANY instance. MySQL is authoritative for workflow
// state only — never for financial state.
// =============================================================================

import path from 'path';
import fs from 'fs';
import Papa from 'papaparse';
import * as XLSX from '../utils/xlsxAdapter';
import prisma from '../config/database';
import { AppError } from '../utils/AppError';
import { i18n } from '../i18n/en';
import { generateImportReference } from '../utils/paystack';
import { StudentService } from './student';
import { validateHierarchy } from './academic';
import { Prisma, EmailType } from '@prisma/client';
import { loadStudentCategoryIndex, resolveFromIndex } from './studentCategory';
import { buildCredentialsCsv } from './studentImportRunner';
import { enqueueStudentImport } from '../queues/studentImportQueue';
import {
  csvLineSafe,
  assertStudentImportWithinBounds,
  MAX_STUDENT_IMPORT_ROWS,
} from '../utils/security';
import {
  saveStage,
  loadStage,
  consumeStage,
  deleteStage,
} from './studentUploadStageStore';
const JSON_DB_NULL = Prisma.JsonNull;
// -----------------------------------------------------------------------------
// Types
// -----------------------------------------------------------------------------

export type DuplicateStrategy = 'SKIP' | 'UPDATE' | 'CANCEL';

export type RowErrorCode =
  | 'MISSING_REQUIRED'
  | 'INVALID_EMAIL'
  | 'INVALID_PHONE'
  | 'INVALID_LEVEL'
  | 'INVALID_YEAR'
  | 'INVALID_STUDENT_CATEGORY'
  | 'DUP_WITHIN_FILE'
  | 'DUP_EXISTING_DB'
  | 'WEAK_PASSWORD'
  | 'HIERARCHY_MISMATCH';

export interface ProblemRow {
  row: number;
  record: Record<string, any>;
  errors: Array<{ code: RowErrorCode; field: string; message: string }>;
}

export interface ValidRow {
  row: number;
  record: Record<string, any>;
}

export interface UploadStage {
  uploadId: string;
  fileName: string;
  actorId: number;
  createdAt: Date;
  /** Raw parsed row count (bounded by MAX_STUDENT_IMPORT_ROWS). */
  totalRecords: number;
  validRows: ValidRow[];
  problemRows: ProblemRow[];
  withinFileDuplicates: Array<{ keys: string[]; rows: number[]; record: Record<string, any> }>;
  dbDuplicates: Array<{ row: number; keys: string[]; existingUserId?: number; record: Record<string, any> }>;
  missingColumns: string[];
}

export interface UploadSummary {
  uploadId: string;
  fileName: string;
  createdAt: string;
  totalRecords: number;
  validRecords: number;
  invalidRecords: number;
  missingColumns: string[];
  duplicateWithinFile: number;
  duplicateExistingDb: number;
}

// -----------------------------------------------------------------------------
// Canonical column map: headers people commonly use in Nigerian university
// spreadsheets. We match case-insensitively and normalize to our schema keys.
// -----------------------------------------------------------------------------

const COLUMN_ALIASES: Record<string, string> = {
  email: 'email', 'e-mail': 'email', 'e mail': 'email',
  firstname: 'firstName', 'first_name': 'firstName', 'first': 'firstName',
  middlename: 'middleName', 'middle_name': 'middleName',
  lastname: 'lastName', 'last_name': 'lastName', 'surname': 'lastName',
  matricno: 'matricNumber', 'matric no': 'matricNumber', 'matric-number': 'matricNumber',
  matriculationno: 'matricNumber', 'matric_number': 'matricNumber', 'matric': 'matricNumber',
  matricnumber: 'matricNumber', matriculationnumber: 'matricNumber',
  regno: 'matricNumber', 'reg_no': 'matricNumber',
  formno: 'admissionNumber', 'form no': 'admissionNumber', 'admissionno': 'admissionNumber',
  jambno: 'jambNumber', 'jamb no': 'jambNumber', 'utmeno:': 'jambNumber',
  faculty: 'college', 'college': 'college', 'school': 'college',
  dept: 'department', 'department': 'department',
  programme: 'program', 'program': 'program', 'courseofstudy': 'program',
  programmeid: 'programmeId', 'programid': 'programmeId', 'programme_id': 'programmeId',
  programmecode: 'programmeCode', 'programcode': 'programmeCode', 'programme_code': 'programmeCode',
  collegecode: 'collegeCode', 'departmentcode': 'departmentCode',
  level: 'level', 'class': 'level', 'gradelevel': 'level',
  levelid: 'levelId', 'level_id': 'levelId',
  session: 'academicSession', 'academicsession': 'academicSession',
  academicsessionid: 'academicSessionId', 'sessionid': 'academicSessionId', 'session_id': 'academicSessionId', 'academicsession_id': 'academicSessionId',
  studenttype: 'studentType', 'typeofstudent': 'studentType',
  studentcategory: 'studentCategory', 'student_category': 'studentCategory',
  studentcategoryname: 'studentCategory', 'studentcategoryid': 'studentCategoryId',
  student_category_id: 'studentCategoryId', category: 'studentCategory', 'categoryid': 'studentCategoryId',
  entrymode: 'entryMode', 'entry_mode': 'entryMode', 'modeofentry': 'entryMode',
  admissionyear: 'admissionYear', 'set': 'admissionYear',
  graduationyear: 'graduationYear',
  phone: 'phoneNumber', 'phonenumber': 'phoneNumber', 'mobile': 'phoneNumber', 'tel': 'phoneNumber',
  address: 'address', 'residentialaddress': 'address', 'homeaddress': 'address',
  password: 'password', 'temporarypassword': 'password', 'defaultpassword': 'password',
};

type NormalizedKey = 'firstName' | 'lastName' | 'matricNumber' | 'program' | 'programmeId' | 'level' | 'levelId' | 'academicSession' | 'academicSessionId' | 'email' | 'phoneNumber';
const REQUIRED_COLUMNS: NormalizedKey[] = [
  'firstName',
  'lastName',
  'matricNumber',
  'email',
  'phoneNumber',
];

// -----------------------------------------------------------------------------
// Stage persistence lives in services/studentUploadStageStore.ts (MySQL).
// -----------------------------------------------------------------------------

function normalizeKey(raw: string): string {
  const k = String(raw).trim().toLowerCase().replace(/[-\s_]+/g, '');
  return COLUMN_ALIASES[k] ?? COLUMN_ALIASES[raw.trim().toLowerCase()] ?? raw.trim().replace(/\s+/g, '');
}

function normalize(rawRow: Record<string, any>): Record<string, any> {
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(rawRow ?? {})) {
    const key = normalizeKey(k);
    if (!key) continue;
    out[key] = typeof v === 'string' ? v.trim() : v;
  }
  return out;
}

// -----------------------------------------------------------------------------
// Step 2 — Parse CSV/XLSX into array-of-records using PapaParse or SheetJS
// -----------------------------------------------------------------------------
async function parseCsvOrXlsx(filePath: string, fileName: string): Promise<Record<string, any>[]> {
  const ext = path.extname(fileName).toLowerCase();
  let rows: Record<string, any>[];
  if (ext === '.csv') {
    rows = await new Promise<Record<string, any>[]>((resolve, reject) => {
      const stream = fs.createReadStream(filePath, 'utf-8');
      Papa.parse<Record<string, any>>(stream, {
        header: true,
        skipEmptyLines: true,
        worker: false,
        // Bound memory: never materialize more than the student row ceiling
        // (+1 to detect an over-limit file) so a huge CSV cannot exhaust the
        // process. The ceiling is the tighter student-import limit, not the
        // generic 200k workbook cap.
        preview: MAX_STUDENT_IMPORT_ROWS + 1,
        transformHeader: (h) => h,
        complete: (result) => {
          resolve(result.data as any[]);
        },
        error: (err) => reject(err),
      });
    });
  } else if (ext === '.xlsx') {
    const buf = await fs.promises.readFile(filePath);
    const wb = await XLSX.read(buf, { type: 'buffer', cellDates: true });
    // Our professional workbook ships a "Guide" sheet before the data sheet, so
    // reading SheetNames[0] would parse the instructions and fail. Prefer a
    // sheet named "Template"; otherwise take the first non-Guide sheet; only
    // fall back to the first sheet when nothing better exists.
    const sheetName =
      wb.SheetNames.find((n) => n.trim().toLowerCase() === 'template') ??
      wb.SheetNames.find((n) => !/^(guide|instructions?)$/i.test(n.trim())) ??
      wb.SheetNames[0];
    const sheet = sheetName ? wb.Sheets[sheetName] : undefined;
    if (!sheet) throw new AppError(i18n.errors.upload.unsupportedFormat, 400);
    rows = XLSX.utils.sheet_to_json(sheet, { defval: '', raw: true }) as any[];
  } else {
    throw new AppError(i18n.errors.upload.unsupportedFormat, 400);
  }
  // Enforce the student row/column ceiling before any validation/DB work begins.
  const columnCount = rows.reduce((m, r) => Math.max(m, Object.keys(r ?? {}).length), 0);
  assertStudentImportWithinBounds(rows.length, columnCount);
  return rows;
}

// -----------------------------------------------------------------------------
// Step 3-4 — Validate + detect duplicates. Does NOT touch the database beyond
// a single findMany to pre-load existing (email,matricNumber) pairs for the
// whole uploaded file.
// -----------------------------------------------------------------------------
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const NG_PHONE_RE = /^[+\d][\d\s()-]{7,}$/; // lenient: starts with digit/plus, 8+ chars

type FileDupKey = `${'email' | 'matric'}::${string}`;

/**
 * The first non-empty raw category value on a row. Accepts the new dynamic
 * columns (studentCategory / studentCategoryId) and the legacy `studentType`
 * column, so existing spreadsheets keep working without change.
 */
function rawCategoryOf(r: Record<string, any>): any {
  for (const v of [r.studentCategory, r.studentCategoryId, r.studentType]) {
    if (v !== undefined && v !== null && String(v).trim() !== '') return v;
  }
  return undefined;
}

async function validateRows(rawRows: Record<string, any>[]) {
  const rows = rawRows.map(normalize);
  // Compute intersection-based missing check (strict): require each *required column key* to be present
  // as a header in the file (first row determines headers; if absent entirely → flag).
  const firstRowKeys = new Set(Object.keys(rows[0] ?? {}));
  const missingHeaders = REQUIRED_COLUMNS.filter((c) => !firstRowKeys.has(c));

  // Dynamic student categories: load the (cached) index ONCE for the whole
  // file so a 7,000-row upload performs a single category query, not 7,000.
  // Only fetched when at least one row actually supplies a category value.
  const needsCategoryIndex = rows.some((r) => rawCategoryOf(r) !== undefined);
  const categoryIndex = needsCategoryIndex ? await loadStudentCategoryIndex() : null;

  const validRows: ValidRow[] = [];
  const problemRows: ProblemRow[] = [];
  const withinFileMap = new Map<FileDupKey, number[]>(); // key → row numbers
  const emails = new Set<string>();
  const matrics = new Set<string>();

  for (let i = 0; i < rows.length; i++) {
    const rowNum = i + 2; // human 1-indexed + header row
    const r = rows[i];
    const errs: ProblemRow['errors'] = [];

    // Required fields
    for (const req of REQUIRED_COLUMNS) {
      const v = r[req];
      if (v === undefined || v === null || v === '') {
        errs.push({ code: 'MISSING_REQUIRED', field: req, message: `${req} is required` });
      }
    }

    if (typeof r.email === 'string' && r.email && !EMAIL_RE.test(r.email)) {
      errs.push({ code: 'INVALID_EMAIL', field: 'email', message: 'invalid email format' });
    }
    if (typeof r.phoneNumber === 'string' && r.phoneNumber && !NG_PHONE_RE.test(r.phoneNumber)) {
      errs.push({ code: 'INVALID_PHONE', field: 'phoneNumber', message: 'invalid phone format' });
    }
    // Level validation: accept numeric levels (legacy) OR a level display name like "100 Level"
    if (r.level !== undefined && r.level !== null && r.level !== '') {
      const asText = String(r.level).toLowerCase().replace(/\s*level\s*$/i, '').trim();
      const n = Number(asText);
      if (!Number.isNaN(n) && (n < 100 || n > 1000)) {
        errs.push({ code: 'INVALID_LEVEL', field: 'level', message: 'level must be a number between 100 and 1000 (e.g. 100 or "100 Level")' });
      } else if (Number.isNaN(n) && !asText) {
        errs.push({ code: 'INVALID_LEVEL', field: 'level', message: 'invalid level format' });
      }
    }
    if (r.admissionYear !== undefined && r.admissionYear !== null && r.admissionYear !== '' && (Number.isNaN(Number(r.admissionYear)) || Number(r.admissionYear) < 1990 || Number(r.admissionYear) > 2100)) {
      errs.push({ code: 'INVALID_YEAR', field: 'admissionYear', message: `admissionYear must be a valid year 1990-2100` });
    }
    if (r.graduationYear !== undefined && r.graduationYear !== null && r.graduationYear !== '' && (Number.isNaN(Number(r.graduationYear)) || Number(r.graduationYear) < 1990 || Number(r.graduationYear) > 2100)) {
      errs.push({ code: 'INVALID_YEAR', field: 'graduationYear', message: `graduationYear must be a valid year 1990-2100` });
    }

    // Student category (dynamic, admin-managed). Previously an unrecognised
    // value was silently coerced to OTHER — the exact bug this guards against.
    // Now an unknown or deactivated category is a hard row error, and a valid
    // one is stamped onto the row as `studentCategoryId` so the FK link is
    // written at creation time (which also keeps the legacy enum mirror in step).
    const rawCategory = rawCategoryOf(r);
    if (rawCategory !== undefined) {
      const hit = categoryIndex ? resolveFromIndex(categoryIndex, rawCategory) : null;
      if (!hit) {
        errs.push({
          code: 'INVALID_STUDENT_CATEGORY',
          field: 'studentCategory',
          message: `unknown student category "${String(rawCategory)}". Add it under Students → Categories first, or use one of the existing categories`,
        });
      } else if (!hit.isActive) {
        errs.push({
          code: 'INVALID_STUDENT_CATEGORY',
          field: 'studentCategory',
          message: `student category "${hit.name}" is deactivated and cannot be used for new uploads`,
        });
      } else {
        r.studentCategoryId = hit.id;
      }
    }

    // New simplified bulk upload: if caller provides programmeId / levelId /
    // academicSessionId, SKIP validateHierarchy (we'll resolve at creation
    // time). Otherwise fall through to validateHierarchy against legacy
    // college/department/program name strings if ANY are provided.
    const idBasedHierarchy =
      (r.programmeId !== undefined && r.programmeId !== null && String(r.programmeId).trim() !== '') ||
      (r.programmeCode !== undefined && r.programmeCode !== null && String(r.programmeCode).trim() !== '') ||
      (r.levelId !== undefined && r.levelId !== null && String(r.levelId).trim() !== '') ||
      (r.academicSessionId !== undefined && r.academicSessionId !== null && String(r.academicSessionId).trim() !== '');
    if (!idBasedHierarchy) {
      const hasHierarchyFields =
        (r.college !== undefined && r.college !== null && r.college !== '') ||
        (r.department !== undefined && r.department !== null && r.department !== '') ||
        (r.program !== undefined && r.program !== null && r.program !== '') ||
        (r.level !== undefined && r.level !== null && r.level !== '') ||
        (r.academicSession !== undefined && r.academicSession !== null && r.academicSession !== '');
      if (hasHierarchyFields) {
        const hierarchyResult = await validateHierarchy({
          facultyName: r.college ? String(r.college) : undefined,
          departmentName: r.department ? String(r.department) : undefined,
          programmeName: r.program ? String(r.program) : undefined,
          levelName: r.level !== undefined && r.level !== null && r.level !== '' ? String(r.level) : undefined,
          sessionName: r.academicSession ? String(r.academicSession) : undefined,
        });
        if (!hierarchyResult.valid) {
          for (const herr of hierarchyResult.errors) {
            errs.push({
              code: 'HIERARCHY_MISMATCH',
              field: herr.field,
              message: herr.message,
            });
          }
        }
      }
    }

    // Track within-file dup keys
    if (typeof r.email === 'string' && r.email) {
      const k: FileDupKey = `email::${r.email.toLowerCase()}`;
      withinFileMap.set(k, [...(withinFileMap.get(k) ?? []), rowNum]);
      emails.add(r.email.toLowerCase());
    }
    if (typeof r.matricNumber === 'string' && r.matricNumber) {
      const k: FileDupKey = `matric::${r.matricNumber}`;
      withinFileMap.set(k, [...(withinFileMap.get(k) ?? []), rowNum]);
      matrics.add(r.matricNumber);
    }

    if (errs.length === 0) {
      validRows.push({ row: rowNum, record: r });
    } else {
      problemRows.push({ row: rowNum, record: r, errors: errs });
    }
  }

  // Within-file duplications: any key with count > 1 → mark all but first occurrence as problem rows.
  const withinFileDupes: UploadStage['withinFileDuplicates'] = [];
  for (const [key, rowNums] of withinFileMap) {
    if (rowNums.length > 1) {
      const rows1 = [...rowNums].sort((a, b) => a - b);
      withinFileDupes.push({
        keys: [key],
        rows: rows1,
        record: rows[rows1[0] - 2] ?? rows[0] ?? {},
      });
      for (const badRow of rows1.slice(1)) {
        const pr = problemRows.find((p) => p.row === badRow) ??
          (() => {
            const vr = validRows.find((v) => v.row === badRow)!;
            const p: ProblemRow = { row: vr.row, record: vr.record, errors: [] };
            problemRows.push(p);
            // remove from validRows
            const idx = validRows.indexOf(vr);
            if (idx >= 0) validRows.splice(idx, 1);
            return p;
          })();
        pr.errors.push({ code: 'DUP_WITHIN_FILE', field: key.startsWith('email') ? 'email' : 'matricNumber', message: `duplicate within file on row ${rows1[0]}` });
      }
    }
  }

  // DB duplicates: single query (select {id, email, matricNumber} where OR email IN or matricNumber IN)
  const dbDupes: UploadStage['dbDuplicates'] = [];
  if (emails.size || matrics.size) {
    const orArr: any[] = [];
    if (emails.size) {
      // MySQL + Prisma: use in() on email list, then post-filter case-insensitive
      // in-app via toLowerCase() on both sides so imports like "User@Example.Com"
      // still match "user@example.com" in the DB.  We avoid `mode:'insensitive'`
      // because it is a Prisma PostgreSQL-only filter arg and throws on MySQL.
      orArr.push({ email: { in: [...emails] } });
    }
    if (matrics.size) orArr.push({ matricNumber: { in: [...matrics] } });
    const query: any = orArr.length === 0
      ? { id: 0 }
      : orArr.length === 1
        ? orArr[0]
        : { OR: orArr };
    const existing = await prisma.user.findMany({
      where: query,
      select: { id: true, email: true, matricNumber: true, role: true },
    });
    const existingByEmail = new Map<string, number>();
    const existingByMatric = new Map<string, number>();
    for (const u of existing) {
      if (u.email) existingByEmail.set(String(u.email).toLowerCase(), u.id);
      if (u.matricNumber) existingByMatric.set(String(u.matricNumber), u.id);
    }
    // Post-apply the case-insensitive email matches for any email not found by
    // exact match (covers both mixed-case emails on upload AND on disk).
    if (emails.size) {
      for (const e of emails) {
        const el = String(e).toLowerCase();
        if (existingByEmail.has(el)) continue;
        const hit = existing.find(
          (u) => u.email && String(u.email).toLowerCase() === el,
        );
        if (hit) existingByEmail.set(el, hit.id);
      }
    }
    // Now mark dup validRows
    for (let i = validRows.length - 1; i >= 0; i--) {
      const vr = validRows[i];
      const r = vr.record;
      const hitEmail = r.email ? existingByEmail.get(String(r.email).toLowerCase()) : undefined;
      const hitMatric = r.matricNumber ? existingByMatric.get(String(r.matricNumber)) : undefined;
      const hit = hitEmail ?? hitMatric;
      if (hit) {
        dbDupes.push({
          row: vr.row, keys: [(hitEmail ? `email::${r.email}` : ''), (hitMatric ? `matric::${r.matricNumber}` : '')].filter(Boolean),
          existingUserId: hit, record: r,
        });
        // Move to problemRows
        problemRows.push({
          row: vr.row, record: r,
          errors: [{ code: 'DUP_EXISTING_DB', field: hitEmail ? 'email' : 'matricNumber', message: `${hitEmail ? 'email' : 'matric number'} already exists (user id=${hit})` }],
        });
        validRows.splice(i, 1);
      }
    }
  }

  return { validRows, problemRows, withinFileDupes, dbDupes, missingHeaders, rows };
}

/**
 * Deterministic on-disk location for a stage's error report. Derived purely
 * from the uploadId so it can be re-located after a restart (or on another
 * instance sharing the tmp volume) without persisting a filesystem path in the
 * database. purgeExpiredStages() removes this file when the stage expires.
 */
function errorCsvPathFor(uploadId: string): string {
  return path.join(process.cwd(), 'tmp', 'uploads', `${uploadId}-errors.csv`);
}

function writeErrorCsv(stage: UploadStage): string {
  const rows: unknown[][] = [['row', 'error_codes', 'error_messages', ...Object.keys(stage.problemRows[0]?.record ?? {})]];
  for (const pr of stage.problemRows) {
    rows.push([
      String(pr.row),
      pr.errors.map((e) => e.code).join(' | '),
      pr.errors.map((e) => `${e.field}:${e.message}`).join(' | '),
      ...Object.values(pr.record).map((v) => (v === null || v === undefined ? '' : String(v))),
    ]);
  }
  // SECURITY: route every cell through csvLineSafe so student-supplied values
  // beginning with = + - @ (or a DDE() payload) are neutralized (OWASP CSV
  // injection) instead of being exported as live formulas.
  const csv = rows.map((r) => csvLineSafe(r)).join('');
  const outPath = errorCsvPathFor(stage.uploadId);
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, csv, 'utf-8');
  return outPath;
}

/**
 * Resolve the error-CSV path for a loaded stage, regenerating the file when it
 * is missing (e.g. tmp was cleaned or the request landed on another instance).
 * Returns null when the stage has no problem rows.
 */
function ensureErrorCsv(stage: UploadStage): string | null {
  if (!stage.problemRows.length) return null;
  const outPath = errorCsvPathFor(stage.uploadId);
  if (!fs.existsSync(outPath)) writeErrorCsv(stage);
  return outPath;
}

// -----------------------------------------------------------------------------
// Finding #3 — idempotent retry contract.
//
// A queue-unavailable 503 intentionally PRESERVES the fully-persisted run so an
// admin can retry. That means a second startImport() for the same `uploadId`
// must REUSE the existing batch / run / rows instead of re-inserting them:
// `StudentImport.importNumber` and `ImportRun.uuid` are both UNIQUE (= uploadId),
// so a naive re-create crashes on a duplicate key. These helpers make the
// transition find-or-create (unique-constraint backed, so it is concurrency-safe
// even when two retries race: exactly one INSERT wins, the loser re-reads it).
// -----------------------------------------------------------------------------

function isUniqueConstraintViolation(err: unknown): boolean {
  return Boolean(err && typeof err === 'object' && (err as { code?: string }).code === 'P2002');
}

function buildImportRow(
  importRunId: number,
  record: Record<string, any>,
  rowNumber: number,
  status: 'PENDING' | 'FAILED',
  errorMessage: string | null,
): Prisma.ImportRowCreateManyInput {
  return {
    importRunId,
    rowNumber,
    firstName: String(record.firstName ?? ''),
    lastName: String(record.lastName ?? ''),
    email: (record.email ?? null) as string | null,
    matricNumber: String(record.matricNumber ?? ''),
    status,
    errorMessage,
    // Persist the full normalised record so the runner can rebuild the create
    // input faithfully (including studentCategoryId).
    payload: JSON.parse(JSON.stringify(record ?? {})) as Prisma.InputJsonValue,
  };
}

/**
 * Deterministic ImportRow set for a stage. A row can appear in validRows,
 * dbDuplicates AND problemRows; we build validRows + dbDuplicates as PENDING
 * first, then let problemRows override — EXCEPT a DUP_EXISTING_DB-only row,
 * which must stay PENDING so the SKIP/UPDATE strategy is honoured by the runner.
 * Exported (module-internal) so the idempotency test can assert row stability.
 */
export function buildStageImportRows(importRunId: number, stage: UploadStage): Prisma.ImportRowCreateManyInput[] {
  const byRow = new Map<number, Prisma.ImportRowCreateManyInput>();
  for (const vr of stage.validRows) byRow.set(vr.row, buildImportRow(importRunId, vr.record, vr.row, 'PENDING', null));
  for (const dup of stage.dbDuplicates) {
    if (!byRow.has(dup.row)) byRow.set(dup.row, buildImportRow(importRunId, dup.record, dup.row, 'PENDING', null));
  }
  for (const problem of stage.problemRows) {
    const codes = problem.errors.map((e) => e.code);
    const onlyDupExistingDb = codes.length > 0 && codes.every((c) => c === 'DUP_EXISTING_DB');
    if (onlyDupExistingDb) continue;
    const message = problem.errors.map((e) => `${e.code}: ${e.message}`).join(' | ');
    byRow.set(problem.row, buildImportRow(importRunId, problem.record, problem.row, 'FAILED', message.slice(0, 2000) || 'Invalid row'));
  }
  return [...byRow.values()];
}

/** Find-or-create the audited StudentImport batch keyed by importNumber=uploadId. */
async function findOrCreateImportBatch(
  uploadId: string,
  actorId: number,
  stage: UploadStage,
  strategy: 'SKIP' | 'UPDATE',
): Promise<{ id: number; importNumber: string; reused: boolean }> {
  const existing = await prisma.studentImport.findUnique({
    where: { importNumber: uploadId },
    select: { id: true, importNumber: true },
  });
  if (existing) return { ...existing, reused: true };
  try {
    const created = await prisma.studentImport.create({
      data: {
        importNumber: uploadId,
        uploadedById: actorId,
        fileName: stage.fileName,
        totalRecords: stage.totalRecords,
        duplicateStrategy: strategy,
        errorReport: { missingHeaders: stage.missingColumns } as any,
      },
      select: { id: true, importNumber: true },
    });
    return { ...created, reused: false };
  } catch (err) {
    if (isUniqueConstraintViolation(err)) {
      const raced = await prisma.studentImport.findUnique({
        where: { importNumber: uploadId },
        select: { id: true, importNumber: true },
      });
      if (raced) return { ...raced, reused: true };
    }
    throw err;
  }
}

/** Find-or-create the ImportRun keyed by uuid=uploadId. */
async function findOrCreateImportRun(
  uploadId: string,
  actorId: number,
  stage: UploadStage,
  strategy: 'SKIP' | 'UPDATE',
): Promise<{ id: number; uuid: string; totalRows: number; status: string; created: boolean }> {
  const existing = await prisma.importRun.findUnique({
    where: { uuid: uploadId },
    select: { id: true, uuid: true, totalRows: true, status: true },
  });
  if (existing) return { ...existing, created: false };
  try {
    const created = await prisma.importRun.create({
      data: {
        uuid: uploadId,
        fileName: stage.fileName,
        // The raw upload is removed from disk right after parsing and the
        // runner rebuilds every row from ImportRow.payload, so no source path
        // is persisted (durable staging never stored the file path either).
        filePath: '',
        createdById: actorId,
        totalRows: stage.totalRecords,
        strategy,
      },
      select: { id: true, uuid: true, totalRows: true, status: true },
    });
    return { ...created, created: true };
  } catch (err) {
    if (isUniqueConstraintViolation(err)) {
      const raced = await prisma.importRun.findUnique({
        where: { uuid: uploadId },
        select: { id: true, uuid: true, totalRows: true, status: true },
      });
      if (raced) return { ...raced, created: false };
    }
    throw err;
  }
}

/**
 * Idempotently persist the stage's ImportRows for a run. The
 * @@unique([importRunId, rowNumber]) constraint + skipDuplicates make a repeated
 * call (a retry, or two racing retries) a no-op rather than a duplicate insert.
 */
async function ensureImportRows(importRunId: number, stage: UploadStage): Promise<void> {
  const existing = await prisma.importRow.count({ where: { importRunId } });
  if (existing > 0) return;
  const rowData = buildStageImportRows(importRunId, stage);
  // Insert in 500-row slices so each INSERT statement stays small (target: 7,000 rows).
  for (let i = 0; i < rowData.length; i += 500) {
    await prisma.importRow.createMany({ data: rowData.slice(i, i + 500), skipDuplicates: true });
  }
}

// -----------------------------------------------------------------------------
// Public API
// -----------------------------------------------------------------------------

export class BulkStudentUploadService {
  static async stageUpload(opts: { filePath: string; fileName: string; actorId: number }): Promise<{
    summary: UploadSummary;
    preview: { validSample: ValidRow[]; problemSample: ProblemRow[]; errorPreviewPath: string | null };
  }> {
    const raw = await parseCsvOrXlsx(opts.filePath, opts.fileName);
    const validated = await validateRows(raw);
    const uploadId = generateImportReference();
    const stage: UploadStage = {
      uploadId,
      fileName: opts.fileName,
      actorId: opts.actorId,
      createdAt: new Date(),
      totalRecords: raw.length,
      validRows: validated.validRows,
      problemRows: validated.problemRows,
      withinFileDuplicates: validated.withinFileDupes,
      dbDuplicates: validated.dbDupes,
      missingColumns: validated.missingHeaders,
    };
    // Write the (deterministic) error report, then persist the stage durably in
    // MySQL so preview/confirm survive a restart or land on another instance.
    const errorCsvPath = ensureErrorCsv(stage);
    await saveStage(stage);

    const summary: UploadSummary = {
      uploadId,
      fileName: stage.fileName,
      createdAt: stage.createdAt.toISOString(),
      totalRecords: stage.totalRecords,
      validRecords: stage.validRows.length,
      invalidRecords: stage.problemRows.length,
      missingColumns: stage.missingColumns,
      duplicateWithinFile: stage.withinFileDuplicates.length,
      duplicateExistingDb: stage.dbDuplicates.length,
    };

    return {
      summary,
      preview: {
        validSample: stage.validRows.slice(0, 50),
        problemSample: stage.problemRows.slice(0, 50),
        errorPreviewPath: errorCsvPath,
      },
    };
  }

  static async preview(uploadId: string, actorId: number) {
    const stage = await loadStage(uploadId);
    if (!stage) throw new AppError('Upload session expired or not found. Re-upload the file.', 404);
    if (stage.actorId !== actorId) throw new AppError('You did not start this upload', 403);
    const summary: UploadSummary = {
      uploadId,
      fileName: stage.fileName,
      createdAt: stage.createdAt.toISOString(),
      totalRecords: stage.totalRecords,
      validRecords: stage.validRows.length,
      invalidRecords: stage.problemRows.length,
      missingColumns: stage.missingColumns,
      duplicateWithinFile: stage.withinFileDuplicates.length,
      duplicateExistingDb: stage.dbDuplicates.length,
    };
    return {
      summary,
      validRecords: stage.validRows,
      problemRecords: stage.problemRows,
      dbDuplicates: stage.dbDuplicates,
      withinFileDuplicates: stage.withinFileDuplicates,
      errorCsvPath: ensureErrorCsv(stage),
    };
  }

  /**
   * Start a background student import run.
   *
   * Persists the audited StudentImport batch + an ImportRun with one ImportRow
   * per uploaded record, then hands the actual row creation to the queued
   * runner. Invalid/problem rows are pre-created as FAILED so run totals and
   * progress are exact.
   */
  static async startImport(opts: {
    uploadId: string;
    actorId: number;
    strategy: DuplicateStrategy;
    ip?: string;
    userAgent?: string;
    sendCredentialEmails?: boolean;
  }): Promise<{
    importNumber: string;
    strategy: DuplicateStrategy;
    run: { importRunId: number; uuid: string; totalRows: number; status: 'PENDING'; sendCredentialEmails: boolean };
    summary: { total: number; valid: number; invalid: number; duplicateWithinFile: number; duplicateExistingDb: number };
  }> {
    const stage = await loadStage(opts.uploadId);
    if (!stage) throw new AppError('Upload session expired or not found. Re-upload the file.', 404);
    if (stage.actorId !== opts.actorId) throw new AppError('You did not start this upload', 403);
    if (!['SKIP', 'UPDATE', 'CANCEL'].includes(opts.strategy)) {
      throw new AppError('Invalid duplicateStrategy. Use SKIP | UPDATE | CANCEL.', 400);
    }
    // CANCEL is short-circuited by the caller (controller / confirmImport) and
    // must never reach the background runner.
    if (opts.strategy === 'CANCEL') {
      throw new AppError('Cannot start an import run with strategy CANCEL', 400);
    }

    const strategy: 'SKIP' | 'UPDATE' = opts.strategy;
    const sendCredentialEmails = Boolean(opts.sendCredentialEmails);

    // Finding #3: find-or-create so a retry after a queue-unavailable 503 (or
    // two racing retries) reuses the SAME durable StudentImport + ImportRun +
    // ImportRows instead of violating the UNIQUE importNumber / uuid constraints
    // and crashing. The unique constraints make this concurrency-safe.
    const importBatch = await findOrCreateImportBatch(opts.uploadId, opts.actorId, stage, strategy);
    const run = await findOrCreateImportRun(opts.uploadId, opts.actorId, stage, strategy);

    // Rows are idempotent: ensureImportRows is a no-op when the run already has
    // rows, and createMany+skipDuplicates covers a partial-crash re-run.
    await ensureImportRows(run.id, stage);

    // When re-enqueueing an EXISTING run that a prior failed enqueue marked
    // FAILED, reset it to PENDING so its state reflects "queued, not started".
    // The runner flips it to PROCESSING once the worker picks it up.
    if (run.status !== 'PENDING') {
      await prisma.importRun
        .update({ where: { id: run.id }, data: { status: 'PENDING', finishedAt: null } })
        .catch(() => { /* best-effort; the runner still works PENDING rows */ });
    }

    // D2: hand the run to the queue. If the queue is unavailable in production
    // we must NOT run the entire import inside the payment API process — that
    // would let an admin batch compete with payment traffic. Instead the fully
    // persisted (retryable) run + rows are preserved and a controlled 503 is
    // returned. In the test environment enqueue is a deliberate no-op.
    const enqueueResult = await enqueueStudentImport({
      importRunId: run.id,
      strategy,
      actorId: opts.actorId,
      ip: opts.ip,
      userAgent: opts.userAgent,
      sendCredentialEmails,
      studentImportId: importBatch.id,
    });

    if (!enqueueResult.queued && process.env.NODE_ENV !== 'test') {
      // Preserve the run (and its rows) so the admin can see it and retry.
      // The stage is deliberately NOT consumed, so a retry re-enqueues against
      // the same run (find-or-create above) rather than losing the upload.
      await prisma.importRun
        .update({ where: { id: run.id }, data: { status: 'FAILED', finishedAt: new Date() } })
        .catch(() => { /* best-effort; a PENDING run is still retryable */ });
      await prisma.auditLog
        .create({
          data: {
            action: i18n.auditActions.studentBulkImported,
            entityType: 'STUDENT_IMPORT',
            entityId: String(importBatch.id),
            userId: opts.actorId,
            oldValue: JSON_DB_NULL,
            newValue: {
              importNumber: importBatch.importNumber,
              strategy,
              queued: false,
              reason: 'queue-unavailable',
              totalRows: stage.totalRecords,
              file: stage.fileName,
            } as Prisma.InputJsonValue,
            ipAddress: opts.ip,
            userAgent: opts.userAgent,
          },
        })
        .catch(() => { /* audit is best-effort */ });
      throw new AppError(
        'The import queue is temporarily unavailable. Your upload is saved — please retry in a moment.',
        503,
      );
    }

    await prisma.auditLog.create({
      data: {
        action: i18n.auditActions.studentBulkImported,
        entityType: 'STUDENT_IMPORT',
        entityId: String(importBatch.id),
        userId: opts.actorId,
        oldValue: JSON_DB_NULL,
        newValue: {
          importNumber: importBatch.importNumber,
          strategy,
          queued: true,
          totalRows: stage.totalRecords,
          file: stage.fileName,
        } as Prisma.InputJsonValue,
        ipAddress: opts.ip,
        userAgent: opts.userAgent,
      },
    });

    // The run is fully persisted and enqueued. Mark the stage consumed so a
    // replayed confirm can never start the same import twice.
    await consumeStage(opts.uploadId);

    return {
      importNumber: importBatch.importNumber,
      strategy,
      run: {
        importRunId: run.id,
        uuid: run.uuid,
        totalRows: run.totalRows,
        status: 'PENDING' as const,
        sendCredentialEmails,
      },
      summary: {
        total: stage.totalRecords,
        valid: stage.validRows.length,
        invalid: stage.problemRows.length,
        duplicateWithinFile: stage.withinFileDuplicates.length,
        duplicateExistingDb: stage.dbDuplicates.length,
      },
    };
  }

  static async listRuns(opts: { page: number; pageSize: number }) {
    const { page, pageSize } = opts;
    const skip = (page - 1) * pageSize;
    const [items, total] = await Promise.all([
      prisma.importRun.findMany({
        orderBy: { startedAt: 'desc' },
        skip,
        take: pageSize,
        include: { _count: { select: { rows: true } } },
      }),
      prisma.importRun.count(),
    ]);
    return { items, total, page, pageSize };
  }

  static async getRun(uuid: string, actorId: number) {
    const run = await prisma.importRun.findUnique({ where: { uuid } });
    if (!run) throw new AppError('Import run not found', 404);
    void actorId; // reading history is not restricted to the creator
    const processedRows = run.successCount + run.failCount + run.skippedCount;
    const percent = run.totalRows > 0 ? Math.min(100, Math.round((processedRows / run.totalRows) * 100)) : 100;
    return {
      ...run,
      progress: {
        totalRows: run.totalRows,
        processedRows,
        successCount: run.successCount,
        failCount: run.failCount,
        skippedCount: run.skippedCount,
        percent,
      },
    };
  }

  static async listRunRows(
    uuid: string,
    opts: { page: number; pageSize: number; status?: 'PENDING' | 'SUCCESS' | 'FAILED' | 'SKIPPED' },
  ) {
    const run = await prisma.importRun.findUnique({ where: { uuid }, select: { id: true } });
    if (!run) throw new AppError('Import run not found', 404);

    const where: Prisma.ImportRowWhereInput = { importRunId: run.id };
    if (opts.status) where.status = opts.status;

    const skip = (opts.page - 1) * opts.pageSize;
    const [items, total] = await Promise.all([
      prisma.importRow.findMany({
        where,
        orderBy: { rowNumber: 'asc' },
        skip,
        take: opts.pageSize,
        // Never select `payload` (the raw upload) or `temporaryPassword` here.
        select: {
          id: true,
          importRunId: true,
          rowNumber: true,
          firstName: true,
          lastName: true,
          email: true,
          matricNumber: true,
          status: true,
          errorMessage: true,
          studentId: true,
          passwordSent: true,
        },
      }),
      prisma.importRow.count({ where }),
    ]);
    return { items, total, page: opts.page, pageSize: opts.pageSize };
  }

  static async buildCredentialsCsvForRun(uuid: string): Promise<{ fileName: string; csv: string }> {
    const run = await prisma.importRun.findUnique({ where: { uuid }, select: { id: true } });
    if (!run) throw new AppError('Import run not found', 404);

    const rows = await prisma.importRow.findMany({
      where: { importRunId: run.id, status: 'SUCCESS' },
      orderBy: { rowNumber: 'asc' },
      select: {
        rowNumber: true,
        firstName: true,
        lastName: true,
        email: true,
        matricNumber: true,
        studentId: true,
      },
    });
    return { fileName: `credentials-${uuid}.csv`, csv: buildCredentialsCsv(rows) };
  }

  /**
   * Resend credentials for a single successfully-imported row, reusing the
   * existing StudentService credential-resend mechanism.
   */
  static async resendCredentialsForRow(
    rowId: number,
    actorId: number,
  ): Promise<{ jobId: string | null; queued: boolean; studentId: number }> {
    const row = await prisma.importRow.findUnique({
      where: { id: rowId },
      select: { id: true, status: true, studentId: true },
    });
    if (!row) throw new AppError('Import row not found', 404);
    if (row.status !== 'SUCCESS' || !row.studentId) {
      throw new AppError('Credentials can only be resent for a successfully imported row', 400);
    }

    await StudentService.sendCredentialEmail(row.studentId, actorId, { forcePasswordReset: true });

    const lastLog = await prisma.emailDeliveryLog.findFirst({
      where: { recipientId: row.studentId, emailType: EmailType.STUDENT_CREDENTIALS },
      orderBy: { createdAt: 'desc' },
      select: { id: true, status: true },
    });

    return {
      jobId: lastLog?.id ? String(lastLog.id) : null,
      queued: true,
      studentId: row.studentId,
    };
  }

  /**
   * @deprecated The import no longer runs synchronously inside this call. It
   * now delegates to the background runner, so the numbers in the response are
   * no longer final. Retained for backward compatibility; CANCEL still
   * short-circuits exactly as before.
   */
  static async confirmImport(opts: {
    uploadId: string;
    actorId: number;
    strategy: DuplicateStrategy;
    ip?: string;
    userAgent?: string;
    sendCredentialEmails?: boolean;
  }) {
    const stage = await loadStage(opts.uploadId);
    if (!stage) throw new AppError('Upload session expired or not found. Re-upload the file.', 404);
    if (stage.actorId !== opts.actorId) throw new AppError('You did not start this upload', 403);
    if (!['SKIP', 'UPDATE', 'CANCEL'].includes(opts.strategy)) {
      throw new AppError('Invalid duplicateStrategy. Use SKIP | UPDATE | CANCEL.', 400);
    }

    if (opts.strategy === 'CANCEL') {
      await deleteStage(opts.uploadId);
      return {
        cancelled: true,
        strategy: 'CANCEL',
        summary: { cancelledRecords: stage.totalRecords },
      };
    }

    const started = await BulkStudentUploadService.startImport({
      uploadId: opts.uploadId,
      actorId: opts.actorId,
      strategy: opts.strategy,
      ip: opts.ip,
      userAgent: opts.userAgent,
      sendCredentialEmails: opts.sendCredentialEmails,
    });

    return {
      importNumber: started.importNumber,
      strategy: started.strategy,
      queued: true,
      run: started.run,
      summary: {
        total: started.summary.total,
        created: 0,
        updated: 0,
        skipped: 0,
        failed: 0,
        queued: true,
        perRowErrors: [],
      },
    };
  }
}
