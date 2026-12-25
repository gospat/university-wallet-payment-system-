/**
 * ============================================================================
 * P1 POST-STAGING RELEASE BLOCKER — REAL-MYSQL REGRESSION COVERAGE (OPT-IN)
 * ============================================================================
 * Exercises the four P1 staging blockers against a REAL MySQL server (never a
 * Prisma mock), so the regression is pinned at the SQL/compatibility layer
 * that actually failed in staging:
 *
 *   DEFECT-001  StudentService.search()      — Prisma `mode:'insensitive'` is a
 *                                              PostgreSQL-only option; MySQL
 *                                              throws PrismaClientValidationError.
 *   DEFECT-004  reconciliationExceptions()   — physical table is `audit_logs`,
 *                                              not the model name `AuditLog`.
 *   DEFECT-005  generalLedger()              — `amount` exists on GeneralLedger,
 *                                              transactions AND fees, so the
 *                                              summary SUM must be alias-qualified
 *                                              (bare SUM(amount) => MySQL 1052).
 *   DEFECT-006  outstandingDebtors()         — the count/summary/rows queries
 *                                              must share ONE grouped projection
 *                                              whose aggregation aliases exist in
 *                                              the SELECT list (strict MySQL).
 *
 * ---------------------------------------------------------------------------
 * GATING
 * ---------------------------------------------------------------------------
 * Runs ONLY when BOTH hold:
 *     P1_REAL_DB_REGRESSION === '1'   AND   NODE_ENV !== 'production'
 * Without the flag this file is a no-op (`describe.skip`) and the default Jest
 * baseline is completely unaffected — the default test command is
 * NON-DESTRUCTIVE.
 *
 * ---------------------------------------------------------------------------
 * ISOLATION (non-negotiable — see helpers/regressionDbSafety.ts)
 * ---------------------------------------------------------------------------
 *   1. An EXPLICIT, independently configured DSN is REQUIRED
 *      (`P1_REGRESSION_DATABASE_URL`). It is NEVER derived from the
 *      application `DATABASE_URL` and may never equal it.
 *   2. The operator must explicitly acknowledge a newly provisioned, DEDICATED,
 *      DISPOSABLE target (`P1_REGRESSION_DB_DISPOSABLE=1`).
 *   3. The endpoint must be strictly LOCAL (loopback host or an approved local
 *      unix socket directory). Remote hosts / forwarded tunnel hostnames are
 *      refused.
 *   4. The schema must be a dedicated disposable schema (`*_regression`).
 *   5. The account must be a dedicated, non-privileged login; privileges are
 *      confined to the disposable schema server-side (`SHOW GRANTS` evidence).
 *
 * If the suite is enabled but the configuration is missing/unsafe the guard
 * throws BEFORE any database mutation — the suite FAILS SAFELY (never a silent
 * pass, never a partial destructive write).
 *
 * ---------------------------------------------------------------------------
 * PROVISIONING & CLEANUP
 * ---------------------------------------------------------------------------
 *   • The disposable schema is provisioned from the repository's AUTHORITATIVE
 *     Prisma MIGRATIONS (`prisma migrate deploy`) — never `db push`, never
 *     `--accept-data-loss`. `db push` would ALSO drop the migration-seeded
 *     reference data (e.g. the canonical `student_categories`), so migration
 *     provisioning is what makes the expectations meaningful.
 *   • Required migration-seeded reference data is VERIFIED after provisioning.
 *   • Fixtures use a per-run UNIQUE tag (`P1REG-<run>`); cleanup removes ONLY
 *     rows this suite owns (matched by that tag). No unrestricted
 *     cross-table `deleteMany()` is ever issued.
 *   • `process.env.DATABASE_URL` is saved and RESTORED after the suite.
 *   • Every Prisma client (the suite's own + the app singleton) is disconnected
 *     and queue/redis handles are shut down, so the suite leaves no open
 *     handles.
 *   • The DSN / credentials are NEVER printed — captured provisioning errors
 *     are passed through `redactSecrets()`.
 *
 * The application service modules are imported AFTER the disposable DSN is
 * exported into `process.env.DATABASE_URL`, because `config/database.ts` binds
 * its singleton PrismaClient at module-evaluation time.
 * ============================================================================
 */

import { execFileSync } from 'child_process';
import path from 'path';
import { redactSecrets } from '../utils/redact';
import {
  isRegressionEnabled,
  resolveRegressionTarget,
  type RegressionTarget,
} from './helpers/regressionDbSafety';

const ENABLED = isRegressionEnabled();

const API_DIR = path.resolve(__dirname, '..', '..');
const PRISMA_BIN = path.join(API_DIR, 'node_modules', 'prisma', 'build', 'index.js');

/** Required migration-seeded reference data (migration 20261015000007). */
const CANONICAL_CATEGORY_CODES = [
  'UNDERGRADUATE',
  'POSTGRADUATE',
  'TOP_UP',
  'PART_TIME',
  'JUPEB',
  'OTHER',
] as const;

/** Per-run unique fixture tag so cleanup only ever removes rows we own. */
const RUN = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
const TAG = `P1REG-${RUN}`;
const EMAIL_PREFIX = `p1reg.${RUN}.`;

// ---------------------------------------------------------------------------
// Deterministic fixture model (independently hand-computed expectations)
// ---------------------------------------------------------------------------
const FX = {
  s1Matric: `${TAG}-S1`,
  s2Matric: `${TAG}-S2`,
  s3Matric: `${TAG}-S3`,
  inv: {
    i1: { due: 300000, paid: 0, status: 'UNPAID', dueDate: '2025-01-31' }, // g1 S1/F1  → NEVER
    i2: { due: 100000, paid: 100000, status: 'PAID', dueDate: '2025-01-31' }, // fully paid → EXCLUDED (0 outstanding)
    i3: { due: 150000, paid: 50000, status: 'PARTIALLY_PAID', dueDate: '2025-02-28' }, // g2 S1/F2 → PARTIAL
    i4: { due: 200000, paid: 0, status: 'UNPAID', dueDate: '2025-01-31' }, // g3 S2/F1 → NEVER
    i5: { due: 55000, paid: 0, status: 'UNPAID', dueDate: '2025-03-31' }, // g4 S2/F1 (2nd obligation, differs by dueDate) → NEVER
    i6: { due: 1000.55, paid: 0.25, status: 'UNPAID', dueDate: null }, // g5 S3/F1 (NULL dueDate + decimal money) → PARTIAL
  },
  gl: { paymentSuccess: 200000, gatewayFeeExpense: 3000, totalRows: 4 },
  cancelledInvoiceNumber: `${TAG}-CANCELLED`,
  cancelledPaidNaira: 12345.67,
} as const;

// Grouped expectations (five obligations have outstanding > 0; i2 excluded).
//   ALL     : g1+g2+g3+g4+g5  (S1,S2,S3)
//   PARTIAL : g2+g5           (paid>0 && paid<due)
//   NEVER   : g1+g3+g4        (paid === 0)
const EXPECT = {
  ALL: { total: 5, debtorCount: 3, expected: 706000.55, paid: 50000.25, outstanding: 656000.3 },
  PARTIAL: { total: 2, debtorCount: 2, expected: 151000.55, paid: 50000.25, outstanding: 101000.3 },
  NEVER: { total: 3, debtorCount: 2, expected: 555000, paid: 0, outstanding: 555000 },
} as const;

const describeDb = ENABLED ? describe : describe.skip;

/** Run a Prisma CLI command, redacting every captured byte stream. */
function runPrisma(args: string[], env: NodeJS.ProcessEnv): void {
  try {
    execFileSync(process.execPath, [PRISMA_BIN, ...args], {
      cwd: API_DIR,
      env,
      stdio: 'pipe',
    });
  } catch (err: any) {
    const combined = `${err?.message ?? ''} ${err?.stdout ? String(err.stdout) : ''} ${
      err?.stderr ? String(err.stderr) : ''
    }`;
    // Defence in depth: never let a DSN survive into the thrown message.
    throw new Error(`prisma ${args.join(' ')} failed: ${redactSecrets(combined).slice(0, 800)}`);
  }
}

describeDb('P1 real-MySQL reporting regression (opt-in: P1_REAL_DB_REGRESSION=1)', () => {
  let ownPrisma: any = null;
  let appPrisma: any = null;
  let studentService: any = null;
  let aggregates: any = null;
  let target: RegressionTarget | null = null;
  let originalDatabaseUrl: string | undefined;
  const ownedTxnIds: number[] = [];

  /** Delete ONLY the rows this suite created (matched by the per-run tag). */
  async function cleanupOwnedFixtures(): Promise<void> {
    if (!ownPrisma) return;
    await ownPrisma.receipt.deleteMany({ where: { receiptNumber: { startsWith: TAG } } });
    if (ownedTxnIds.length > 0) {
      await ownPrisma.generalLedger.deleteMany({ where: { transactionId: { in: ownedTxnIds } } });
    }
    await ownPrisma.auditLog.deleteMany({ where: { entityId: { startsWith: TAG } } });
    await ownPrisma.transaction.deleteMany({ where: { reference: { startsWith: TAG } } });
    await ownPrisma.invoice.deleteMany({ where: { invoiceNumber: { startsWith: TAG } } });
    await ownPrisma.fee.deleteMany({ where: { feeCode: { startsWith: TAG } } });
    await ownPrisma.feeCategory.deleteMany({ where: { code: { startsWith: TAG } } });
    await ownPrisma.user.deleteMany({ where: { email: { startsWith: EMAIL_PREFIX } } });
  }

  beforeAll(async () => {
    // SAFE-FAIL: validate configuration BEFORE any mutation. A missing/unsafe
    // configuration throws here and fails the suite without touching any DB.
    target = resolveRegressionTarget();

    // Provision the disposable schema from the AUTHORITATIVE migrations.
    // (No `db push`; no `--accept-data-loss`.)
    runPrisma(['migrate', 'deploy'], { ...process.env, DATABASE_URL: target.url });

    const { PrismaClient } = await import('@prisma/client');
    ownPrisma = new PrismaClient({ datasources: { db: { url: target.url } } });

    // Reference data that ONLY the migration chain seeds must be present.
    const cats = await ownPrisma.studentCategory.findMany({
      where: { code: { in: CANONICAL_CATEGORY_CODES as unknown as string[] } },
      select: { code: true, isActive: true },
    });
    const present = new Set(cats.filter((c: any) => c.isActive).map((c: any) => c.code));
    for (const code of CANONICAL_CATEGORY_CODES) {
      if (!present.has(code)) {
        throw new Error(
          `[P1-DB] migration-seeded reference data missing: student_categories(${code}) not active after migrate deploy`,
        );
      }
    }

    // Idempotency: remove any leftovers from a previous interrupted run.
    await cleanupOwnedFixtures();

    // ---- Seed fixtures (all identifiers carry the per-run tag) --------------
    const admin = await ownPrisma.user.create({
      data: {
        email: `${EMAIL_PREFIX}admin@regression.test`, password: 'x', firstName: 'P1', lastName: 'Admin',
        role: 'ADMIN',
      },
    });
    const s1 = await ownPrisma.user.create({
      data: {
        email: `${EMAIL_PREFIX}s1@regression.test`, password: 'x', firstName: 'P1Student', lastName: 'Alpha',
        matricNumber: FX.s1Matric, college: 'Science', department: 'Computer Science',
        program: 'B.Sc. Computer Science', level: 300, role: 'STUDENT',
      },
    });
    const s2 = await ownPrisma.user.create({
      data: {
        email: `${EMAIL_PREFIX}s2@regression.test`, password: 'x', firstName: 'P1Student', lastName: 'Beta',
        matricNumber: FX.s2Matric, college: 'Engineering', department: 'Electrical',
        program: 'B.Eng.', level: 200, role: 'STUDENT',
      },
    });

    const s3 = await ownPrisma.user.create({
      data: {
        email: `${EMAIL_PREFIX}s3@regression.test`, password: 'x', firstName: 'P1Debtor', lastName: 'Gamma',
        matricNumber: FX.s3Matric, college: 'Science', department: 'Physics',
        program: 'B.Sc. Physics', level: 100, role: 'STUDENT',
      },
    });

    const cat = await ownPrisma.feeCategory.create({
      data: { name: `${TAG} Category`, code: `${TAG}-CAT`, createdById: admin.id },
    });
    const fee1 = await ownPrisma.fee.create({
      data: {
        feeCode: `${TAG}-FEE1`, name: 'Tuition', categoryId: cat.id, amount: 300000,
        academicSession: '2024/2025', createdById: admin.id,
      },
    });
    const fee2 = await ownPrisma.fee.create({
      data: {
        feeCode: `${TAG}-FEE2`, name: 'Hostel', categoryId: cat.id, amount: 150000,
        academicSession: '2024/2025', createdById: admin.id,
      },
    });

    const mkInv = (
      n: string,
      studentId: number,
      feeId: number,
      v: { due: number; paid: number; status: string; dueDate: string | null },
    ) =>
      ownPrisma.invoice.create({
        data: {
          invoiceNumber: n, studentId, feeId, amountDue: v.due, amountPaid: v.paid,
          status: v.status as any, session: '2024/2025',
          dueDate: v.dueDate ? new Date(`${v.dueDate}T00:00:00.000Z`) : null,
        },
      });
    await mkInv(`${TAG}-INV-1`, s1.id, fee1.id, FX.inv.i1);
    await mkInv(`${TAG}-INV-2`, s1.id, fee1.id, FX.inv.i2);
    await mkInv(`${TAG}-INV-3`, s1.id, fee2.id, FX.inv.i3);
    await mkInv(`${TAG}-INV-4`, s2.id, fee1.id, FX.inv.i4);
    await mkInv(`${TAG}-INV-5`, s2.id, fee1.id, FX.inv.i5);
    await mkInv(`${TAG}-INV-6`, s3.id, fee1.id, FX.inv.i6);

    // Transactions: one SUCCESS deliberately WITHOUT a receipt (DEFECT-004a).
    const tPaid = await ownPrisma.transaction.create({
      data: {
        reference: `${TAG}-TXN-1`, userId: s1.id, amount: 100000, type: 'FEE_PAYMENT',
        status: 'SUCCESS', gateway: 'PAYSTACK',
      },
    });
    const tNoRcpt = await ownPrisma.transaction.create({
      data: {
        reference: `${TAG}-TXN-NORCPT`, userId: s1.id, amount: 70000, type: 'FEE_PAYMENT',
        status: 'SUCCESS', gateway: 'PAYSTACK',
      },
    });
    ownedTxnIds.push(tPaid.id, tNoRcpt.id);
    await ownPrisma.receipt.create({
      data: {
        receiptNumber: `${TAG}-RCPT-1`, verificationToken: `${TAG}-VT-1`, transactionId: tPaid.id,
        studentId: s1.id, paidAmount: 100000, totalAmount: 100000, paidAt: new Date(),
      },
    });

    // GeneralLedger: balanced per-tx (net 0 => no GL_IMBALANCE row) but with a
    // GATEWAY_FEE_EXPENSE bucket, exercising the DEFECT-005 summary SUM.
    const gl = (entryType: string, amount: number, account: string, side: string) =>
      ownPrisma.generalLedger.create({
        data: {
          entryType: entryType as any, amount, account, transactionId: tPaid.id, userId: s1.id,
          meta: { side },
        },
      });
    await gl('PAYMENT_SUCCESS', 100000, 'INCOME_TUITION', 'CREDIT');
    await gl('PAYMENT_SUCCESS', 100000, 'RECEIVABLE_TUITION', 'DEBIT');
    await gl('GATEWAY_FEE_EXPENSE', 1500, 'EXPENSE_GATEWAY_FEE', 'DEBIT');
    await gl('GATEWAY_FEE_EXPENSE', 1500, 'PAYABLE_GATEWAY', 'CREDIT');

    // Audit record for the DEFECT-004 (l) CANCELLED_INVOICE_LATE_SUCCESS branch.
    await ownPrisma.auditLog.create({
      data: {
        action: 'PAYMENT_SUCCESS_ON_CANCELLED_INVOICE',
        entityType: 'Invoice', entityId: TAG,
        details: {
          transactionId: 999, invoiceId: 55, invoiceNumber: FX.cancelledInvoiceNumber,
          reference: `${TAG}-REF-LATE`, providerRef: `${TAG}-PSK-LATE`,
          paidAt: '2025-06-01T10:00:00.000Z', paidNaira: FX.cancelledPaidNaira, note: 'late success',
        },
      },
    });

    // Bind the app singleton PrismaClient (module-eval time) to the disposable
    // DB, then import the services that use it.
    originalDatabaseUrl = process.env.DATABASE_URL;
    process.env.DATABASE_URL = target.url;
    const dbModule = await import('../config/database');
    appPrisma = dbModule.default;
    studentService = (await import('../services/student')).StudentService;
    aggregates = await import('../services/reports/aggregates');
  }, 180000);

  afterAll(async () => {
    try {
      await cleanupOwnedFixtures();
    } catch {
      /* best-effort owned-fixture cleanup */
    }
    try {
      if (ownPrisma) await ownPrisma.$disconnect();
    } catch {
      /* ignore */
    }
    try {
      if (appPrisma) await appPrisma.$disconnect();
    } catch {
      /* ignore */
    }
    // Close queue / redis handles so the suite leaves no open handles behind.
    try {
      const { shutdownQueue } = await import('../config/queue');
      await shutdownQueue();
    } catch {
      /* ignore */
    }
    try {
      const { shutdownProducerRedis } = await import('../config/redis');
      await shutdownProducerRedis();
    } catch {
      /* ignore */
    }
    // Restore the environment exactly as it was found.
    if (originalDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = originalDatabaseUrl;
  }, 60000);

  // -------------------------------------------------------------------------
  // DEFECT-001 — StudentService.search() must not emit mode:'insensitive'
  // -------------------------------------------------------------------------
  it('DEFECT-001: student text search runs on MySQL (no mode:insensitive) and is case-insensitive', async () => {
    const res = await studentService.search({
      q: 'p1student', page: 1, pageSize: 25, sort: 'firstName', order: 'asc',
    });
    expect(res.total).toBe(2);
    expect(res.items).toHaveLength(2);
    const names = res.items.map((i: any) => `${i.firstName} ${i.lastName}`).sort();
    expect(names).toEqual(['P1Student Alpha', 'P1Student Beta']);
  });

  it('DEFECT-001: free-text column filters (college/department/program) also succeed on MySQL', async () => {
    const byDept = await studentService.search({
      department: 'computer', page: 1, pageSize: 25, sort: 'createdAt', order: 'desc',
    });
    expect(byDept.total).toBe(1);
    expect(byDept.items[0].matricNumber).toBe(FX.s1Matric);

    const byCollege = await studentService.search({
      college: 'engineer', page: 1, pageSize: 25, sort: 'createdAt', order: 'desc',
    });
    expect(byCollege.total).toBe(1);
    expect(byCollege.items[0].matricNumber).toBe(FX.s2Matric);
  });

  // -------------------------------------------------------------------------
  // DEFECT-004 — reconciliationExceptions() must read the physical `audit_logs`
  // -------------------------------------------------------------------------
  it('DEFECT-004: reconciliation exception queries execute against physical tables', async () => {
    const out = await aggregates.reconciliationExceptions({});
    expect(out).toBeTruthy();
    expect(Array.isArray(out.categories)).toBe(true);

    const late = out.categories.find((c: any) => c.kind === 'CANCELLED_INVOICE_LATE_SUCCESS');
    expect(late).toBeTruthy();
    expect(late.count).toBe(1);
    expect(late.rows[0].invoiceNumber).toBe(FX.cancelledInvoiceNumber);
    expect(Number(late.rows[0].paidNaira)).toBeCloseTo(FX.cancelledPaidNaira, 2);

    const noReceipt = out.categories.find((c: any) => c.kind === 'SUCCESS_NO_RECEIPT');
    expect(noReceipt.count).toBe(1);
  });

  // -------------------------------------------------------------------------
  // DEFECT-005 — generalLedger() summary SUM must be alias-qualified
  // -------------------------------------------------------------------------
  it('DEFECT-005: general ledger rows + entryType summary compute on MySQL', async () => {
    const out = await aggregates.generalLedger({});
    expect(out.rows).toHaveLength(FX.gl.totalRows);
    expect(out.total).toBe(FX.gl.totalRows);

    expect(out.totalsByEntry.PAYMENT_SUCCESS.total).toBe(FX.gl.paymentSuccess);
    expect(out.totalsByEntry.PAYMENT_SUCCESS.count).toBe(2);
    expect(out.totalsByEntry.GATEWAY_FEE_EXPENSE.total).toBe(FX.gl.gatewayFeeExpense);
    expect(out.totalsByEntry.GATEWAY_FEE_EXPENSE.count).toBe(2);
    // All six enum buckets always present, zero-valued when empty.
    for (const k of ['REFUND_ISSUED', 'CONVENIENCE_FEE_INCOME', 'SERVICE_CHARGE_INCOME', 'WALLET_CREDIT']) {
      expect(out.totalsByEntry[k]).toEqual({ total: 0, count: 0 });
    }
  });

  // -------------------------------------------------------------------------
  // DEFECT-006 — outstandingDebtors() grouped query / count grain parity
  // -------------------------------------------------------------------------
  it('DEFECT-006: outstanding debtors ALL/PARTIAL/NEVER tabs reconcile (rows==count, summary==population)', async () => {
    for (const tab of ['ALL', 'PARTIAL', 'NEVER'] as const) {
      const out = await aggregates.outstandingDebtors({ tab });
      expect(out.tab).toBe(tab);
      expect(out.total).toBe(EXPECT[tab].total);
      expect(out.rows).toHaveLength(EXPECT[tab].total);
      expect(out.summary.debtorCount).toBe(EXPECT[tab].debtorCount);
      expect(out.summary.totalExpected).toBe(EXPECT[tab].expected);
      expect(out.summary.totalPaid).toBe(EXPECT[tab].paid);
      expect(out.summary.totalOutstanding).toBe(EXPECT[tab].outstanding);
      // Displayed footer must equal the sum of the visible rows (same grain).
      const rowOutstanding = out.rows.reduce((s: number, r: any) => s + r.outstanding, 0);
      expect(rowOutstanding).toBeCloseTo(EXPECT[tab].outstanding, 2);
      const rowExpected = out.rows.reduce((s: number, r: any) => s + r.dueAmount, 0);
      const rowPaid = out.rows.reduce((s: number, r: any) => s + r.paidAmount, 0);
      expect(rowExpected).toBeCloseTo(EXPECT[tab].expected, 2);
      expect(rowPaid).toBeCloseTo(EXPECT[tab].paid, 2);
    }
  });

  it('DEFECT-006: paymentStatus vocabulary (PARTIAL/UNPAID) resolves to the same tabs', async () => {
    const partial = await aggregates.outstandingDebtors({ paymentStatus: 'PARTIAL' } as any);
    expect(partial.tab).toBe('PARTIAL');
    expect(partial.total).toBe(EXPECT.PARTIAL.total);
    expect(partial.summary.totalOutstanding).toBe(EXPECT.PARTIAL.outstanding);

    const unpaid = await aggregates.outstandingDebtors({ paymentStatus: 'UNPAID' } as any);
    expect(unpaid.tab).toBe('NEVER');
    expect(unpaid.total).toBe(EXPECT.NEVER.total);
    expect(unpaid.summary.totalOutstanding).toBe(EXPECT.NEVER.outstanding);
  });

  it('DEFECT-006: explicit non-ALL tab outranks paymentStatus; tab=ALL defers to paymentStatus (documented precedence)', async () => {
    // Conflicting selectors: an explicit PARTIAL/NEVER tab always wins.
    const neverWins = await aggregates.outstandingDebtors({ tab: 'NEVER', paymentStatus: 'PARTIAL' } as any);
    expect(neverWins.tab).toBe('NEVER');
    expect(neverWins.total).toBe(EXPECT.NEVER.total);

    const partialWins = await aggregates.outstandingDebtors({ tab: 'PARTIAL', paymentStatus: 'UNPAID' } as any);
    expect(partialWins.tab).toBe('PARTIAL');
    expect(partialWins.total).toBe(EXPECT.PARTIAL.total);

    // tab=ALL is the (route) default and defers to the payment-status vocabulary.
    const allDefers = await aggregates.outstandingDebtors({ tab: 'ALL', paymentStatus: 'UNPAID' } as any);
    expect(allDefers.tab).toBe('NEVER');
    expect(allDefers.total).toBe(EXPECT.NEVER.total);
  });

  it('DEFECT-006: zero-outstanding excluded; multi-obligation / multi-due-date / NULL-due-date / decimal rows group exactly', async () => {
    const out = await aggregates.outstandingDebtors({ tab: 'ALL' });
    // The fully-paid invoice (i2, 100000) is excluded: every row has outstanding > 0.
    expect(out.rows.every((r: any) => r.outstanding > 0)).toBe(true);
    expect(out.rows.some((r: any) => r.outstanding === 0)).toBe(false);

    // Multiple obligations belonging to ONE student (S1: g1 NEVER + g2 PARTIAL).
    const s1 = out.rows.filter((r: any) => r.matricNumber === FX.s1Matric);
    expect(s1).toHaveLength(2);
    expect(s1.map((r: any) => r.paymentStatus).sort()).toEqual(['PARTIAL', 'UNPAID']);

    // Multiple due dates on one student+bill (S2: g3 / g4 differ ONLY by dueDate).
    const s2 = out.rows.filter((r: any) => r.matricNumber === FX.s2Matric);
    expect(s2).toHaveLength(2);
    expect(new Set(s2.map((r: any) => r.dueDate)).size).toBe(2);

    // NULL due date still groups + aggregates; decimals survive the round-trip.
    const s3 = out.rows.filter((r: any) => r.matricNumber === FX.s3Matric);
    expect(s3).toHaveLength(1);
    expect(s3[0].dueDate).toBeNull();
    expect(s3[0].dueAmount).toBe(1000.55);
    expect(s3[0].paidAmount).toBe(0.25);
    expect(s3[0].outstanding).toBe(1000.3);
    expect(s3[0].paymentStatus).toBe('PARTIAL');
  });

  it('DEFECT-006: min/max outstanding boundaries are inclusive; a boundary of exactly 0 is honoured', async () => {
    const gte = await aggregates.outstandingDebtors({ tab: 'ALL', minOutstanding: 200000 });
    expect(gte.total).toBe(2);
    expect(gte.rows.map((r: any) => r.outstanding).sort((a: number, b: number) => a - b)).toEqual([200000, 300000]);
    expect(gte.summary.totalOutstanding).toBe(500000);

    const lte = await aggregates.outstandingDebtors({ tab: 'ALL', maxOutstanding: 55000 });
    expect(lte.total).toBe(2);
    expect(lte.rows.map((r: any) => r.outstanding).sort((a: number, b: number) => a - b)).toEqual([1000.3, 55000]);

    // Inclusive equality on BOTH edges (an exact-boundary obligation is included).
    const eq = await aggregates.outstandingDebtors({ tab: 'ALL', minOutstanding: 100000, maxOutstanding: 100000 });
    expect(eq.total).toBe(1);
    expect(eq.rows[0].outstanding).toBe(100000);

    // maxOutstanding = 0 is a REAL filter (selects nothing), NOT an "unset" sentinel.
    const zeroMax = await aggregates.outstandingDebtors({ tab: 'ALL', maxOutstanding: 0 });
    expect(zeroMax.total).toBe(0);
    expect(zeroMax.rows).toHaveLength(0);
    expect(zeroMax.summary).toEqual({ debtorCount: 0, totalExpected: 0, totalPaid: 0, totalOutstanding: 0 });

    // minOutstanding = 0 is the trivial lower bound (no-op) → full population.
    const zeroMin = await aggregates.outstandingDebtors({ tab: 'ALL', minOutstanding: 0 });
    expect(zeroMin.total).toBe(EXPECT.ALL.total);
  });

  it('DEFECT-006: pagination partitions the population exactly across every page (no duplicate/missing rows) and reconciles with the summary', async () => {
    const pageSize = 2;
    const first = await aggregates.outstandingDebtors({ tab: 'ALL', page: 1, pageSize });
    expect(first.total).toBe(EXPECT.ALL.total);
    expect(first.totalPages).toBe(3); // 5 obligations / pageSize 2

    const seen: string[] = [];
    let sumOutstanding = 0;
    let sumExpected = 0;
    let sumPaid = 0;
    for (let p = 1; p <= first.totalPages; p++) {
      const page = await aggregates.outstandingDebtors({ tab: 'ALL', page: p, pageSize });
      for (const r of page.rows as any[]) {
        seen.push(`${r.studentId}|${r.billId}|${r.session}|${r.invoiceStatus}|${r.dueDate}`);
        sumOutstanding += r.outstanding;
        sumExpected += r.dueAmount;
        sumPaid += r.paidAmount;
      }
    }
    // No duplicate rows, no missing rows: exactly `total` distinct obligation keys.
    expect(seen).toHaveLength(EXPECT.ALL.total);
    expect(new Set(seen).size).toBe(EXPECT.ALL.total);
    // Population totals over ALL pages equal the single-query summary (same grain).
    const full = await aggregates.outstandingDebtors({ tab: 'ALL', page: 1, pageSize: 500 });
    expect(sumOutstanding).toBeCloseTo(full.summary.totalOutstanding, 2);
    expect(sumExpected).toBeCloseTo(full.summary.totalExpected, 2);
    expect(sumPaid).toBeCloseTo(full.summary.totalPaid, 2);
    expect(full.summary.debtorCount).toBe(EXPECT.ALL.debtorCount);
    expect(new Set(full.rows.map((r: any) => r.studentId)).size).toBe(EXPECT.ALL.debtorCount);
  });

  it('DEFECT-006: R8 XLSX export contains the projected rows and the correct financial totals', async () => {
    const { fetchReportDataForExport } = await import('../services/reportExport');
    const { generateXlsxReport } = await import('../services/reportExport/xlsx');
    const { EXPORT_COLUMN_CATALOG } = await import('../services/reportExport/catalog');
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const ExcelJS: any = require('exceljs');

    const { rows, summary, columnsKey } = await fetchReportDataForExport('OUTSTANDING_DEBTORS', { tab: 'ALL' });
    expect(columnsKey).toBe('debtors');
    expect(rows).toHaveLength(EXPECT.ALL.total);
    // The export summary IS the outstandingDebtors() summary (same source of truth).
    expect((summary as any).totalOutstanding).toBe(EXPECT.ALL.outstanding);
    expect((summary as any).debtorCount).toBe(EXPECT.ALL.debtorCount);

    const columns = EXPORT_COLUMN_CATALOG[columnsKey];
    const { buffer, rowCount } = await generateXlsxReport(
      'R8_Outstanding_Debtors',
      [{
        sheetName: 'Detailed',
        columns: columns as any,
        summary: summary as any,
        filters: { tab: 'ALL' },
        rowsPromise: async (cap: number) => rows.slice(0, cap),
      }],
      { reportType: 'OUTSTANDING_DEBTORS' },
    );
    expect(rowCount).toBe(EXPECT.ALL.total);

    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buffer);
    const ws = wb.getWorksheet('Detailed');
    expect(ws).toBeTruthy();

    // Header row matches the canonical `debtors` column catalog EXACTLY (order + labels).
    const headerVals = (ws.getRow(1).values as any[]).slice(1);
    expect(headerVals).toEqual(columns.map((c: any) => c.header));

    const colIdx: Record<string, number> = {};
    (columns as any[]).forEach((c: any, i: number) => { colIdx[c.key] = i + 1; });
    const cellOf = (r: number, key: string) => ws.getRow(r).getCell(colIdx[key]).value;

    // The decimal + NULL-due-date obligation row carries the exact money values.
    let s3Row = -1;
    for (let r = 2; r <= ws.rowCount; r++) {
      if (String(cellOf(r, 'matricNumber')) === FX.s3Matric) { s3Row = r; break; }
    }
    expect(s3Row).toBeGreaterThan(1);
    expect(Number(cellOf(s3Row, 'dueAmount'))).toBe(1000.55);
    expect(Number(cellOf(s3Row, 'paidAmount'))).toBe(0.25);
    expect(Number(cellOf(s3Row, 'outstanding'))).toBe(1000.3);
    expect(String(cellOf(s3Row, 'paymentStatus'))).toBe('PARTIAL');

    // Workbook financial totals equal the population totals (not merely "a file exists").
    let sumDue = 0; let sumPaid = 0; let sumOut = 0; let dataRows = 0;
    for (let r = 2; r <= ws.rowCount; r++) {
      const due = Number(cellOf(r, 'dueAmount'));
      const paid = Number(cellOf(r, 'paidAmount'));
      const out = Number(cellOf(r, 'outstanding'));
      if (Number.isFinite(due) && Number.isFinite(out)) { sumDue += due; sumPaid += paid; sumOut += out; dataRows++; }
    }
    expect(dataRows).toBe(EXPECT.ALL.total);
    expect(sumDue).toBeCloseTo(EXPECT.ALL.expected, 2);
    expect(sumPaid).toBeCloseTo(EXPECT.ALL.paid, 2);
    expect(sumOut).toBeCloseTo(EXPECT.ALL.outstanding, 2);

    // The Summary sheet labels the same metrics (values flow from the same summary).
    const sumWs = wb.getWorksheet('Summary');
    const labels: string[] = [];
    sumWs.eachRow((row: any) => { labels.push(String(row.getCell(1).value ?? '')); });
    expect(labels.join('|')).toContain('totalOutstanding');
    expect(labels.join('|')).toContain('debtorCount');
  });
});
