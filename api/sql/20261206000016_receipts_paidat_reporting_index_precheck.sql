-- ==============================================================
-- 20261206000016_receipts_paidat_reporting_index — PRE-DEPLOYMENT VERIFICATION
-- (READ-ONLY. Run BEFORE applying the migration. Changes nothing.)
--
-- Run in the target database. Expected results are stated per query.
-- The migration is a single ADDITIVE secondary index, so the only real risks
-- are an unexpected name clash or a very large `receipts` table (build time).
-- ==============================================================

-- 1) Does `receipts_paidAt_idx` already exist with a DIFFERENT shape.
--    EXPECTED: zero rows on a database that has not yet run the migration.
--    If a row IS returned, inspect the definition before applying - the
--    migration's information_schema guard will otherwise skip the ADD.
SELECT INDEX_NAME, NON_UNIQUE, GROUP_CONCAT(COLUMN_NAME ORDER BY SEQ_IN_INDEX) AS cols
FROM information_schema.STATISTICS
WHERE TABLE_SCHEMA = DATABASE()
  AND TABLE_NAME = 'receipts'
  AND INDEX_NAME = 'receipts_paidAt_idx'
GROUP BY INDEX_NAME, NON_UNIQUE;

-- 2) Confirm the table exists and get a size/time estimate for the index build.
--    EXPECTED: one row for `receipts`. Larger TABLE_ROWS => longer build.
SELECT TABLE_NAME, TABLE_ROWS, ROUND(DATA_LENGTH / 1024 / 1024, 1) AS data_mb
FROM information_schema.TABLES
WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'receipts';

-- 3) Show the CURRENT indexes on `receipts` so the only existing paidAt-related
--    index (the composite studentId+paidAt) is visible before the change.
--    EXPECTED: lists the existing indexes, including receipts_studentId_paidAt_idx.
SELECT INDEX_NAME, GROUP_CONCAT(COLUMN_NAME ORDER BY SEQ_IN_INDEX) AS cols
FROM information_schema.STATISTICS
WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'receipts'
GROUP BY INDEX_NAME
ORDER BY INDEX_NAME;

-- 4) After applying the migration, re-run (1) to confirm `receipts_paidAt_idx`
--    is present and covers exactly (`paidAt`).
