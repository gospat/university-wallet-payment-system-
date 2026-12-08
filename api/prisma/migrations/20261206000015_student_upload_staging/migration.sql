-- ==============================================================
-- 20261206000015_student_upload_staging
-- Durable, restart-safe staging for the student bulk-import workflow
-- (Package D1 — "Remove process-local student-upload staging").
--
-- WHY: the parsed + validated upload used to live in a process-local
-- `Map<string, UploadStage>`. That is not durable and prevents safe horizontal
-- scaling: an upload could be lost on API restart or when the follow-up
-- "preview"/"confirm" request was routed to a different instance.
--
-- This migration adds two NEW, ADDITIVE tables that hold only workflow/staging
-- state:
--   * student_upload_stages      — one row per staged upload (header + summary)
--   * student_upload_stage_rows  — the staged rows (VALID / PROBLEM / DB_DUP /
--                                  WITHIN_DUP) reconstructed for preview+confirm
--
-- SAFETY:
--   * EVERYTHING here is ADDITIVE and IDEMPOTENT (`CREATE TABLE IF NOT EXISTS`),
--     safe to run repeatedly and safe on a database that already has them.
--   * No existing table/column is dropped, renamed or reordered.
--   * No payment, receipt, settlement, invoice, GL, refund or balance data is
--     read or written. No financial state is touched.
--   * No destructive or rewriting DDL: both statements are pure CREATE TABLE.
--   * Expected locking: negligible. Creating an empty table takes a brief
--     metadata lock only; there are no existing rows to rewrite and no
--     table rebuild. Expected duration: sub-second on any realistic schema.
-- ==============================================================

-- CreateTable: student_upload_stages -----------------------------------------
CREATE TABLE IF NOT EXISTS `student_upload_stages` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `uploadId` VARCHAR(64) NOT NULL,
    `fileName` VARCHAR(255) NOT NULL,
    `actorId` INTEGER NOT NULL,
    `status` VARCHAR(16) NOT NULL DEFAULT 'PENDING',
    `totalRecords` INTEGER NOT NULL DEFAULT 0,
    `validRecords` INTEGER NOT NULL DEFAULT 0,
    `invalidRecords` INTEGER NOT NULL DEFAULT 0,
    `duplicateWithinFile` INTEGER NOT NULL DEFAULT 0,
    `duplicateExistingDb` INTEGER NOT NULL DEFAULT 0,
    `missingColumns` JSON NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `expiresAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `student_upload_stages_uploadId_key`(`uploadId`),
    INDEX `student_upload_stages_actorId_idx`(`actorId`),
    INDEX `student_upload_stages_expiresAt_idx`(`expiresAt`),
    INDEX `student_upload_stages_status_idx`(`status`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable: student_upload_stage_rows -------------------------------------
CREATE TABLE IF NOT EXISTS `student_upload_stage_rows` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `stageId` INTEGER NOT NULL,
    `rowNumber` INTEGER NOT NULL,
    `kind` VARCHAR(24) NOT NULL,
    `record` JSON NOT NULL,
    `errors` JSON NULL,
    `keys` JSON NULL,
    `existingUserId` INTEGER NULL,

    INDEX `student_upload_stage_rows_stageId_idx`(`stageId`),
    PRIMARY KEY (`id`),
    CONSTRAINT `student_upload_stage_rows_stageId_fkey` FOREIGN KEY (`stageId`) REFERENCES `student_upload_stages`(`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
