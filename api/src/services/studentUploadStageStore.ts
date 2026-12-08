// =============================================================================
// Durable student-upload staging store (Package D1).
//
// The student bulk-import workflow previously kept its parsed + validated
// upload in a process-local `Map`. That is not durable and breaks horizontal
// scaling: a follow-up "preview"/"confirm" request could land on another
// instance (or after a restart) and find nothing.
//
// This store makes MySQL authoritative for the staging state. There is NO
// in-process cache here — every read goes to the database — so the workflow is
// correct across restarts and across instances by construction.
//
// Scope guards (deliberate):
//   * Only workflow/staging rows are stored. No raw file bytes, no financial
//     state. The raw multipart file is still removed from disk right after
//     parsing (see controllers/bulkUpload.ts).
//   * Rows are bounded by the caller's row ceiling (see MAX_STUDENT_IMPORT_ROWS)
//     so a single stage can never grow unbounded.
//   * Every stage carries an immutable `expiresAt`; expired stages are purged
//     (rows cascade-delete) and their on-disk error CSV is removed.
// =============================================================================

import prisma from '../config/database';
import { Prisma } from '@prisma/client';
import path from 'path';
import fs from 'fs';
import type { UploadStage, ValidRow, ProblemRow } from './studentImport';

/** How long a staged upload stays confirmable before it is purged. */
export const STAGE_TTL_MS = 60 * 60 * 1000; // 1 hour

/** Lifecycle states persisted on `student_upload_stages.status`. */
export const STAGE_PENDING = 'PENDING';
export const STAGE_CONSUMED = 'CONSUMED';
export const STAGE_EXPIRED = 'EXPIRED';

type StageRowKind = 'VALID' | 'PROBLEM' | 'DB_DUP' | 'WITHIN_DUP';

/**
 * Persist a freshly staged upload. Delete-first makes it idempotent: staging the
 * same `uploadId` twice leaves exactly one stage behind (the rows cascade).
 */
export async function saveStage(stage: UploadStage): Promise<void> {
  await prisma.studentUploadStage.deleteMany({ where: { uploadId: stage.uploadId } });

  const header = await prisma.studentUploadStage.create({
    data: {
      uploadId: stage.uploadId,
      fileName: stage.fileName,
      actorId: stage.actorId,
      status: STAGE_PENDING,
      totalRecords: stage.totalRecords,
      validRecords: stage.validRows.length,
      invalidRecords: stage.problemRows.length,
      duplicateWithinFile: stage.withinFileDuplicates.length,
      duplicateExistingDb: stage.dbDuplicates.length,
      missingColumns: (stage.missingColumns ?? []) as Prisma.InputJsonValue,
      expiresAt: new Date(Date.now() + STAGE_TTL_MS),
    },
    select: { id: true },
  });

  const rows: Prisma.StudentUploadStageRowCreateManyInput[] = [];
  for (const vr of stage.validRows) {
    rows.push({ stageId: header.id, rowNumber: vr.row, kind: 'VALID', record: toJson(vr.record) });
  }
  for (const pr of stage.problemRows) {
    rows.push({
      stageId: header.id,
      rowNumber: pr.row,
      kind: 'PROBLEM',
      record: toJson(pr.record),
      errors: toJson(pr.errors),
    });
  }
  for (const dup of stage.dbDuplicates) {
    rows.push({
      stageId: header.id,
      rowNumber: dup.row,
      kind: 'DB_DUP',
      record: toJson(dup.record),
      keys: toJson(dup.keys),
      existingUserId: dup.existingUserId ?? null,
    });
  }
  for (const dup of stage.withinFileDuplicates) {
    rows.push({
      stageId: header.id,
      rowNumber: dup.rows?.[0] ?? 0,
      kind: 'WITHIN_DUP',
      record: toJson(dup.record),
      keys: toJson(dup.keys),
    });
  }

  // Insert in small slices so each statement stays well under MySQL limits even
  // at the 10,000-row ceiling.
  for (let i = 0; i < rows.length; i += 500) {
    await prisma.studentUploadStageRow.createMany({ data: rows.slice(i, i + 500) });
  }
}

/**
 * Load a still-confirmable stage. Returns `null` for unknown, consumed or
 * expired stages (an expired stage is lazily marked EXPIRED and purged).
 */
export async function loadStage(uploadId: string): Promise<UploadStage | null> {
  const header = await prisma.studentUploadStage.findUnique({
    where: { uploadId },
    include: { rows: true },
  });
  if (!header) return null;
  if (header.status !== STAGE_PENDING) return null;
  if (header.expiresAt.getTime() <= Date.now()) {
    await prisma.studentUploadStage
      .update({ where: { id: header.id }, data: { status: STAGE_EXPIRED } })
      .catch(() => { /* best-effort; the next purge removes it */ });
    return null;
  }

  const validRows: ValidRow[] = [];
  const problemRows: ProblemRow[] = [];
  const withinFileDuplicates: UploadStage['withinFileDuplicates'] = [];
  const dbDuplicates: UploadStage['dbDuplicates'] = [];

  for (const row of header.rows) {
    const kind = row.kind as StageRowKind;
    const record = (row.record ?? {}) as Record<string, any>;
    if (kind === 'VALID') {
      validRows.push({ row: row.rowNumber, record });
    } else if (kind === 'PROBLEM') {
      problemRows.push({ row: row.rowNumber, record, errors: (row.errors ?? []) as ProblemRow['errors'] });
    } else if (kind === 'DB_DUP') {
      dbDuplicates.push({
        row: row.rowNumber,
        keys: (row.keys ?? []) as string[],
        existingUserId: row.existingUserId ?? undefined,
        record,
      });
    } else if (kind === 'WITHIN_DUP') {
      withinFileDuplicates.push({
        keys: (row.keys ?? []) as string[],
        rows: [row.rowNumber],
        record,
      });
    }
  }

  const missingColumns = Array.isArray(header.missingColumns)
    ? (header.missingColumns as string[])
    : [];

  return {
    uploadId: header.uploadId,
    fileName: header.fileName,
    actorId: header.actorId,
    createdAt: header.createdAt,
    totalRecords: header.totalRecords,
    validRows,
    problemRows,
    withinFileDuplicates,
    dbDuplicates,
    missingColumns,
  };
}

/**
 * Mark a stage as consumed once its import has been enqueued, so a replayed
 * confirm can never start the same import twice.
 */
export async function consumeStage(uploadId: string): Promise<void> {
  await prisma.studentUploadStage.updateMany({
    where: { uploadId, status: STAGE_PENDING },
    data: { status: STAGE_CONSUMED },
  });
}

/** Hard-delete a stage and its rows (used when the admin cancels an upload). */
export async function deleteStage(uploadId: string): Promise<void> {
  await prisma.studentUploadStage.deleteMany({ where: { uploadId } });
}

/**
 * Purge stages whose TTL has elapsed and remove their on-disk error CSVs.
 * Rows cascade-delete with their parent stage. Returns the number of stages
 * removed. Best-effort and safe to call opportunistically.
 */
export async function purgeExpiredStages(now: Date = new Date()): Promise<number> {
  const expired = await prisma.studentUploadStage.findMany({
    where: { expiresAt: { lt: now } },
    select: { uploadId: true },
  });
  if (expired.length === 0) return 0;
  const ids = expired.map((e) => e.uploadId);
  const removed = await prisma.studentUploadStage.deleteMany({
    where: { uploadId: { in: ids } },
  });
  // Best-effort removal of the per-stage error CSV, if one was written.
  for (const id of ids) {
    try {
      fs.unlinkSync(path.join(process.cwd(), 'tmp', 'uploads', `${id}-errors.csv`));
    } catch {
      // No error CSV, or already removed.
    }
  }
  return removed.count;
}

function toJson(value: unknown): Prisma.InputJsonValue {
  return JSON.parse(JSON.stringify(value ?? {}));
}
