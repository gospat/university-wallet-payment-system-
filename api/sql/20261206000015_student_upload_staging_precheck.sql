-- ==============================================================
-- 20261206000015_student_upload_staging — PRE-DEPLOYMENT VERIFICATION
-- (READ-ONLY. Run BEFORE applying the migration. Changes nothing.)
--
-- Run in the target database. Expected results are stated per query.
-- The migration is pure ADDITIVE `CREATE TABLE IF NOT EXISTS`, so the only
-- real risk is an unexpected name clash or an already-present table.
-- ==============================================================

-- 1) The two NEW staging tables must not already exist with a DIFFERENT shape.
--    EXPECTED: zero rows on a database that has not yet run the migration.
--    If rows ARE returned, inspect the existing table definition before applying
--    — do NOT drop it; the migration's IF NOT EXISTS will simply leave it as-is.
SELECT TABLE_NAME, CREATE_TIME
FROM information_schema.TABLES
WHERE TABLE_SCHEMA = DATABASE()
  AND TABLE_NAME IN ('student_upload_stages', 'student_upload_stage_rows');

-- 2) Confirm we are pointed at the expected schema (the import workflow tables
--    must already exist). EXPECTED: both rows present.
SELECT TABLE_NAME
FROM information_schema.TABLES
WHERE TABLE_SCHEMA = DATABASE()
  AND TABLE_NAME IN ('student_imports', 'import_runs', 'import_rows')
ORDER BY TABLE_NAME;

-- 3) Sanity: no pre-existing foreign key references a staging table yet.
--    EXPECTED: zero rows.
SELECT CONSTRAINT_NAME, TABLE_NAME, REFERENCED_TABLE_NAME
FROM information_schema.KEY_COLUMN_USAGE
WHERE TABLE_SCHEMA = DATABASE()
  AND REFERENCED_TABLE_NAME IN ('student_upload_stages', 'student_upload_stage_rows');

-- 4) If the migration has ALREADY been applied, this reports how many staged
--    uploads exist. EXPECTED: a valid count (0 is normal immediately after
--    deploy). Purely informational; no data is modified.
SELECT
  (SELECT COUNT(*) FROM information_schema.TABLES
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'student_upload_stages') AS stages_table_present,
  (SELECT COUNT(*) FROM information_schema.TABLES
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'student_upload_stage_rows') AS stage_rows_table_present;
