// =============================================================================
// Isolated release validation — BASELINE PROVISIONING VERIFICATION
// =============================================================================
// Confirms that, after baseline DDL + migration resolution + `migrate deploy`:
//   * every expected migration record is present AND successful in
//     `_prisma_migrations` (no failed / rolled-back / unfinished records);
//   * the canonical migration-seeded reference data is present and active.
// Fails loudly (non-zero exit) on ANY mismatch — never a silent pass.
//
// Reads the disposable DSN from TARGET_DATABASE_URL. Read-only: it issues only
// SELECT statements. Never mutates, never touches a production endpoint.
// =============================================================================
import { createRequire } from 'node:module';
import path from 'node:path';

const apiDir = process.argv[2] || path.resolve(process.cwd(), 'api');
const dsn = process.env.TARGET_DATABASE_URL;
if (!dsn) {
  console.error('[verify] TARGET_DATABASE_URL is required');
  process.exit(2);
}

// Resolve @prisma/client from the API package (single install).
const requireFromApi = createRequire(path.join(apiDir, 'package.json'));
const { PrismaClient } = requireFromApi('@prisma/client');

// The authoritative migration chain, in order (directory names).
const EXPECTED_MIGRATIONS = [
  '0000_init_baseline',
  '0001_audit_gl_counter_receipts',
  '0002_reports_settlement_reportexport',
  '0003_add_fee_assignment_settled_at',
  '0004_alatpay_reference_lifecycle',
  '20261010000005_add_cancelled_to_transaction_status',
  '20261012000006_add_invoice_is_active',
  '20261015000007_student_categories',
  '20261016000008_student_import_queue',
  '20261016000009_fix_student_category_fk_and_import_runs_path',
  '20261016000010_fix_student_category_fk_relationship_guard',
  '20261016000011_staff_access_hierarchy',
  '20261018000012_add_auth_version',
  '20261019000013_add_mfa',
  '20261020000014_receipt_transaction_unique',
  '20261206000015_student_upload_staging',
  '20261206000016_receipts_paidat_reporting_index',
  '20261210000017_import_run_send_credential_emails',
];

const CANONICAL_CATEGORIES = [
  'UNDERGRADUATE',
  'POSTGRADUATE',
  'TOP_UP',
  'PART_TIME',
  'JUPEB',
  'OTHER',
];

const prisma = new PrismaClient({ datasources: { db: { url: dsn } } });

function fail(msg) {
  console.error(`[verify] FAIL: ${msg}`);
  process.exitCode = 1;
}

try {
  const rows = await prisma.$queryRawUnsafe(
    'SELECT migration_name, finished_at, rolled_back_at FROM _prisma_migrations',
  );
  const applied = new Set(rows.filter((r) => r.finished_at && !r.rolled_back_at).map((r) => r.migration_name));

  console.log(`[verify] migration records total=${rows.length} applied=${applied.size}`);
  for (const name of EXPECTED_MIGRATIONS) {
    if (!applied.has(name)) fail(`migration not applied: ${name}`);
  }
  const unexpected = [...applied].filter((n) => !EXPECTED_MIGRATIONS.includes(n));
  if (unexpected.length) fail(`unexpected applied migrations: ${unexpected.join(', ')}`);
  if (applied.size !== EXPECTED_MIGRATIONS.length) {
    fail(`expected ${EXPECTED_MIGRATIONS.length} applied migrations, found ${applied.size}`);
  }
  const unfinished = rows.filter((r) => !r.finished_at || r.rolled_back_at);
  if (unfinished.length) fail(`unfinished/rolled-back migration records: ${unfinished.length}`);

  const cats = await prisma.studentCategory.findMany({
    where: { code: { in: CANONICAL_CATEGORIES } },
    select: { code: true, isActive: true },
  });
  const activeCats = new Set(cats.filter((c) => c.isActive).map((c) => c.code));
  console.log(`[verify] canonical student_categories active=${activeCats.size}/${CANONICAL_CATEGORIES.length}`);
  for (const code of CANONICAL_CATEGORIES) {
    if (!activeCats.has(code)) fail(`canonical reference data missing/inactive: student_categories(${code})`);
  }

  if (process.exitCode && process.exitCode !== 0) {
    console.error('[verify] RESULT: FAILED');
  } else {
    console.log(`[verify] RESULT: PASS (${EXPECTED_MIGRATIONS.length} migrations, ${CANONICAL_CATEGORIES.length} canonical categories)`);
  }
} catch (err) {
  fail(`verification error: ${err instanceof Error ? err.message : String(err)}`);
} finally {
  await prisma.$disconnect();
}
