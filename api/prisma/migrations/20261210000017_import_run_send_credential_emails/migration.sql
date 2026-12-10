-- ==============================================================
-- 20261210000017_import_run_send_credential_emails
-- Failed Student Import Recovery (PR #23, Option B — durable credential-email
-- preference).
--
-- WHY: the administrator's "email credentials" choice on confirm was only ever
-- held in the BullMQ job payload (`job.data.sendCredentialEmails`). Once the
-- durable staging record (student_upload_stages) is consumed, that choice has
-- no durable home — so a RETRY of an already-confirmed run could not reproduce
-- the ORIGINAL import's semantics. This column stores the confirmed choice on
-- the authoritative `import_runs` row so a retry always re-uses it and the
-- browser can never change it.
--
-- SAFETY:
--   * Purely ADDITIVE DDL: ONE new column `import_runs.sendCredentialEmails`.
--     No existing column, index, constraint or row is dropped, renamed or
--     retyped. No unrelated schema change.
--   * NOT NULL with a conservative DEFAULT (0 / FALSE), so the ALTER
--     instantiates EVERY existing row as "do not email credentials" in one
--     online-safe step with no data backfill.
--   * BACKWARD COMPATIBILITY (documented): imports created BEFORE this
--     migration did not persist a preference, so they resolve to `false`. This
--     is deliberately the conservative value — recovering/retrying a historical
--     run can therefore NEVER cause unexpected credential emails.
--   * No payment / transaction / receipt / invoice / refund / settlement /
--     ledger / reconciliation / webhook table is read or modified.
--   * Idempotent: guarded on information_schema, so running it twice is a no-op.
--
-- Rollback: `ALTER TABLE `import_runs` DROP COLUMN `sendCredentialEmails`;`
--           (additive-only, no business data loss). If the migration is recorded
--           but must be re-run, use
--           `prisma migrate resolve --rolled-back 20261210000017_import_run_send_credential_emails`.
-- ==============================================================

-- Add `import_runs.sendCredentialEmails` only when it is still missing.
-- NOT NULL + DEFAULT 0 so every existing (historical) run is immediately valid
-- and resolves to the conservative "no credential emails" value.
SET @ddl = (SELECT IF(COUNT(*) = 0,
    'ALTER TABLE `import_runs` ADD COLUMN `sendCredentialEmails` TINYINT(1) NOT NULL DEFAULT 0',
    'SELECT 1')
    FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE()
      AND TABLE_NAME = 'import_runs'
      AND COLUMN_NAME = 'sendCredentialEmails');
PREPARE s FROM @ddl;
EXECUTE s;
DEALLOCATE PREPARE s;
