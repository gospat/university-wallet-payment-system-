-- ==============================================================
-- 20261020000014_receipt_transaction_unique
-- ==============================================================
-- Enforce the financial invariant:
--     ONE successful payment transaction -> AT MOST ONE receipt.
--
-- Rationale
--   Receipt idempotency was previously keyed on `invoiceId OR transactionId`,
--   which allowed a SECOND partial payment against the same invoice to reuse
--   the receipt already issued for the FIRST transaction. Receipt idempotency
--   must be keyed on `transactionId` ONLY (an invoice legitimately has several
--   receipts when settled by several transactions). This migration makes the
--   invariant authoritative at the database level so that concurrent
--   verifications cannot both create a receipt for the same transaction.
--
-- Change (ORDER MATTERS -- see "Why ADD before DROP" below)
--   1. ADD UNIQUE INDEX `receipts_transactionId_key` (`transactionId`) (when no
--      single-column unique index on `transactionId` already exists).
--   2. DROP the legacy NON-UNIQUE index `receipts_transactionId_idx` (when it
--      still exists) -- it is fully superseded by the new unique index.
--
-- Why ADD before DROP
--   `receipts_transactionId_fkey` (transactionId -> transactions.id) requires a
--   backing index on `transactionId`. InnoDB binds the FK to an existing index
--   and REFUSES to drop that index while it is the FK's only candidate, failing
--   with ERROR 1553 "Cannot drop index ... needed in a foreign key constraint".
--   The unique index must therefore be created FIRST so that a valid backing
--   index always exists when the legacy index is dropped. The end state is
--   identical either way, only the statement order changes. Verified on an
--   isolated database -- the previous DROP-before-ADD order fails with 1553, the
--   ADD-before-DROP order succeeds.
--
-- Safety
--   * Additive intent: no column added, dropped, renamed or retyped, and no row
--     value is read, written, merged, deleted or rewritten. Amounts, ledger
--     entries, settlements and reconciliation are untouched.
--   * If ANY duplicate `transactionId` already exists in `receipts`, the
--     ADD UNIQUE INDEX statement FAILS ATOMICALLY and the migration aborts.
--     This is intentional fail-safe behaviour -- DO NOT clean, delete, merge or
--     rewrite receipts to force the constraint. STOP, report the offending rows
--     (api/sql/20261020000014_receipt_transaction_unique_precheck.sql) and
--     obtain a data-remediation decision first.
--   * Idempotent: safe whether the target index is entirely absent, already
--     present, or present under a different name. Prisma Migrate splits this
--     file on the statement delimiter, so every statement below is standalone
--     and delimiter-terminated and no delimiter character appears inside a
--     comment or string. MySQL has no DROP INDEX IF EXISTS / ADD INDEX IF NOT
--     EXISTS, so both steps are probed through information_schema and executed
--     via SET @ddl / PREPARE / EXECUTE -- the established guard of this repo
--     (see 20261016000011 and 20261019000013). SIGNAL is deliberately NOT used
--     (MySQL rejects it in the prepared-statement protocol, ERROR 1295).
--
-- Expected MySQL / InnoDB DDL implications (production, MySQL 8, InnoDB)
--   * ADD UNIQUE INDEX `receipts_transactionId_key`:
--       ALGORITHM=INPLACE, LOCK=NONE -- online DDL, the index is built while
--       concurrent DML is permitted. InnoDB still validates the uniqueness of
--       every key during the build, so the build FAILS if duplicates exist.
--       Duration scales with the number of rows in `receipts`, not row width.
--       innodb_online_alter_log_max_size applies, so deploy in a low-traffic
--       window and confirm the row count first.
--   * DROP INDEX `receipts_transactionId_idx`:
--       ALGORITHM=INPLACE, LOCK=NONE -- metadata-only for a secondary index,
--       no table rebuild, typically sub-second, concurrent reads/writes allowed.
--       Run only AFTER the unique index above exists (see "Why ADD before DROP").
--   * No explicit ALGORITHM=/LOCK= clause is specified, so the server may fall
--     back to a copy algorithm on older or edge configurations. Verify with the
--     pre-deployment plan below before applying to production.
--
-- Pre-deployment verification (run against a RESTORED COPY, never live prod)
--   1. Run api/sql/20261020000014_receipt_transaction_unique_precheck.sql --
--      every result set MUST be empty.
--   2. SHOW INDEX FROM `receipts` WHERE Column_name = 'transactionId' to
--      confirm the current non-unique index name.
--   3. SELECT COUNT(*) FROM `receipts` to size the index build.
--   4. Take a verified backup (api/scripts/backup.sh) before applying.
--
-- Rollback
--   * ALTER TABLE `receipts` DROP INDEX `receipts_transactionId_key`
--   * Optionally restore the non-unique index with
--     CREATE INDEX `receipts_transactionId_idx` ON `receipts`(`transactionId`)
--   * Rollback is metadata-only and does not affect receipt rows. Rolling back
--     RE-INTRODUCES the risk of duplicate receipts per transaction, so pair it
--     with the prior application build.
--
-- NOTE: This migration is created and tested on isolated databases only. It is
-- NOT applied to production during this remediation task (see approval item 3).
-- ==============================================================

-- ------------------------------------------------------------------
-- 1. Add UNIQUE `receipts_transactionId_key` when no single-column unique
--    index on `transactionId` already exists. MUST run before the DROP in
--    step 2 so the foreign key `receipts_transactionId_fkey` always has a
--    valid backing index (otherwise ERROR 1553).
-- ------------------------------------------------------------------
SET @txn_unique_present = (
    SELECT COUNT(*)
    FROM (
        SELECT INDEX_NAME
        FROM information_schema.STATISTICS
        WHERE TABLE_SCHEMA = DATABASE()
          AND TABLE_NAME = 'receipts'
          AND NON_UNIQUE = 0
        GROUP BY INDEX_NAME
        HAVING COUNT(*) = 1
           AND SUM(COLUMN_NAME = 'transactionId') = 1
    ) AS existing_unique
);
SET @ddl = IF(@txn_unique_present = 0,
    'ALTER TABLE `receipts` ADD UNIQUE INDEX `receipts_transactionId_key` (`transactionId`)',
    'SELECT 1');
PREPARE s FROM @ddl;
EXECUTE s;
DEALLOCATE PREPARE s;

-- ------------------------------------------------------------------
-- 2. Drop the legacy non-unique `receipts_transactionId_idx` when present.
--    Runs AFTER step 1, so `receipts_transactionId_key` now backs the FK.
-- ------------------------------------------------------------------
SET @legacy_idx_present = (
    SELECT COUNT(*)
    FROM information_schema.STATISTICS
    WHERE TABLE_SCHEMA = DATABASE()
      AND TABLE_NAME = 'receipts'
      AND INDEX_NAME = 'receipts_transactionId_idx'
);
SET @ddl = IF(@legacy_idx_present > 0,
    'ALTER TABLE `receipts` DROP INDEX `receipts_transactionId_idx`',
    'SELECT 1');
PREPARE s FROM @ddl;
EXECUTE s;
DEALLOCATE PREPARE s;
