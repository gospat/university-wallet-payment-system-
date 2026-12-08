import fs from 'fs';
import path from 'path';

// =============================================================================
// Package E3 — reports/DB scalability: receipts(paidAt) reporting index.
//
// Static migration-hygiene checks (no DB required). Mirrors the established
// TR-50.6 / TR-50.7 pattern used for the earlier additive migrations: the
// change must be purely additive + idempotent, must not mutate financial rows,
// must ship a read-only pre-deployment precheck, and the Prisma schema must
// declare the matching index so `prisma migrate` cannot drift.
// =============================================================================
describe('E3 — receipts(paidAt) reporting index (migration hygiene)', () => {
  const migrationsDir = path.join(__dirname, '..', '..', 'prisma', 'migrations');
  const read = (p: string): string => {
    try {
      return fs.readFileSync(p, 'utf8');
    } catch {
      return '';
    }
  };

  it('E3.1 the migration is a single additive, idempotent ADD INDEX and mutates NO financial rows', () => {
    const sql = read(
      path.join(migrationsDir, '20261206000016_receipts_paidat_reporting_index', 'migration.sql'),
    );
    expect(sql).toBeTruthy();
    // Adds a plain secondary index on receipts.paidAt, guarded on information_schema.
    expect(sql).toMatch(/ALTER TABLE `receipts` ADD INDEX `receipts_paidAt_idx` \(`paidAt`\)/);
    expect(sql).toMatch(/information_schema\.STATISTICS/);
    // No destructive / financial-data statements of any kind (including comments).
    expect(sql).not.toMatch(/\bDELETE\s+FROM\b/i);
    expect(sql).not.toMatch(/\bUPDATE\s+`?receipts`?/i);
    expect(sql).not.toMatch(/\bINSERT\s+INTO\b/i);
    expect(sql).not.toMatch(/\bDROP\s+TABLE\b/i);
    expect(sql).not.toMatch(/\bTRUNCATE\b/i);
    // Executable statements only contain ADD INDEX — the up-migration never
    // drops anything (a DROP INDEX rollback may be mentioned in a comment).
    const executable = sql
      .split('\n')
      .filter((l) => !l.trim().startsWith('--'))
      .join('\n');
    expect(executable).not.toMatch(/\bDROP\b/i);
    // Prisma Migrate splits migration files on ';' — no comment line may contain one.
    const commentSemicolons = sql
      .split('\n')
      .filter((l) => l.trim().startsWith('--') && l.includes(';'));
    expect(commentSemicolons).toEqual([]);
  });

  it('E3.2 the Prisma schema declares the matching @@index([paidAt]) so migrate cannot drift', () => {
    const schema = read(path.join(migrationsDir, '..', 'schema.prisma'));
    expect(schema).toBeTruthy();
    expect(schema).toMatch(/@@index\(\[paidAt\]\)/);
  });

  it('E3.3 the pre-deployment precheck script is present and read-only', () => {
    const precheck = read(
      path.join(
        __dirname,
        '..',
        '..',
        'sql',
        '20261206000016_receipts_paidat_reporting_index_precheck.sql',
      ),
    );
    expect(precheck).toBeTruthy();
    // Read-only: no mutation statements.
    expect(precheck).not.toMatch(/\bUPDATE\s+/i);
    expect(precheck).not.toMatch(/\bDELETE\s+FROM\b/i);
    expect(precheck).not.toMatch(/\bINSERT\s+INTO\b/i);
    expect(precheck).not.toMatch(/\bDROP\s+/i);
    // Covers the index under test and the current-index inspection.
    expect(precheck).toMatch(/receipts_paidAt_idx/);
    expect(precheck).toMatch(/information_schema/);
  });
});
