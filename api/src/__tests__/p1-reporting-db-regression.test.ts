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
  // R-5: dedicated student whose ONLY invoices are non-collectible (their
  // obligation grain would otherwise register as outstanding).
  s4Matric: `${TAG}-S4`,
  // R-1: dedicated student that owns the GL-imbalance fixture matrix, so the
  // baseline ledger stays isolated for the DEFECT-005 summary assertions.
  sGlMatric: `${TAG}-SGL`,
  // R-4: dedicated student that owns the GL-pagination fixture set.
  sGlPageMatric: `${TAG}-SGLP`,
  inv: {
    i1: { due: 300000, paid: 0, status: 'UNPAID', dueDate: '2025-01-31' }, // g1 S1/F1  → NEVER
    i2: { due: 100000, paid: 100000, status: 'PAID', dueDate: '2025-01-31' }, // fully paid → EXCLUDED (0 outstanding)
    i3: { due: 150000, paid: 50000, status: 'PARTIALLY_PAID', dueDate: '2025-02-28' }, // g2 S1/F2 → PARTIAL
    i4: { due: 200000, paid: 0, status: 'UNPAID', dueDate: '2025-01-31' }, // g3 S2/F1 → NEVER
    i5: { due: 55000, paid: 0, status: 'UNPAID', dueDate: '2025-03-31' }, // g4 S2/F1 (2nd obligation, differs by dueDate) → NEVER
    i6: { due: 1000.55, paid: 0.25, status: 'UNPAID', dueDate: null }, // g5 S3/F1 (NULL dueDate + decimal money) → PARTIAL
  },
  gl: { paymentSuccess: 200000, gatewayFeeExpense: 3000, totalRows: 4 },
  // R-4: GL-pagination fixture set — 8 balanced legs (4 Dr + 4 Cr, net 0 so it
  // never registers as a GL_IMBALANCE exception) on a dedicated student.
  // `sum` = SUM(gl.amount) over ALL legs (both sides): 4×1000..4000 Dr + the
  // matching Cr = 2 × 10000 = 20000 (the summary total is a gross leg sum, not
  // a net).
  glPage: { rows: 8, sum: 20000 },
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

// R-1: independently hand-computed debit/credit/imbalance expectations for the
// GL-imbalance fixture matrix (all amounts are absolute naira values).
const IMBALANCE_EXPECT = {
  // Balanced multi-leg that the FORMER account-name heuristic mis-flagged: the
  // Dr CASH_CLEARING leg matched no name pattern (silently dropped) and the Cr
  // STUDENT_RECEIVABLE leg matched '%RECEIVABLE%' (counted as a debit). Truth: 0.
  BALANCED: { debit: 100000, credit: 100000, imbalance: 0, unknownSideCount: 0 },
  // True imbalance, caught under both schemes.
  IMB: { debit: 50000, credit: 40000, imbalance: 10000, unknownSideCount: 0 },
  // True imbalance the FORMER heuristic MISSED (both accounts match no pattern).
  FALSE_NEG: { debit: 30000, credit: 20000, imbalance: 10000, unknownSideCount: 0 },
  // KNOWN legs balance exactly; a single side-less entry must still raise.
  MISSING: { debit: 20000, credit: 20000, imbalance: 0, unknownSideCount: 1 },
  // KNOWN legs balance exactly; a single malformed side must still raise.
  MALFORMED: { debit: 30000, credit: 30000, imbalance: 0, unknownSideCount: 1 },
} as const;

/** Fixture ids captured in beforeAll for use across tests. */
const IDS: {
  s1?: number;
  s4?: number;
  /** R-4 GL-pagination fixture student. */
  sGlPage?: number;
  /** R-1 GL-imbalance matrix transaction ids, keyed by expectation scenario. */
  glTx?: { bal: number; imb: number; fn: number; missing: number; malformed: number };
} = {};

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
    IDS.s1 = s1.id;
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

    // ---- R-5: non-collectible invoice fixtures ----------------------------
    // A DEDICATED student whose ONLY obligations are non-collectible. Each has
    // outstanding > 0 at the row grain, so pre-fix they would register as debt;
    // the collectible-eligibility gate (isActive + non-terminal status) must
    // exclude ALL of them — without excluding the still-collectible S1/S2/S3.
    const s4 = await ownPrisma.user.create({
      data: {
        email: `${EMAIL_PREFIX}s4@regression.test`, password: 'x', firstName: 'P1Ineligible', lastName: 'Delta',
        matricNumber: FX.s4Matric, college: 'Management', department: 'Accounting',
        program: 'B.Sc. Accounting', level: 100, role: 'STUDENT',
      },
    });
    IDS.s4 = s4.id;
    const mkInvElig = (
      n: string,
      v: { due: number; paid: number; status: string; dueDate: string | null; isActive: boolean },
    ) =>
      ownPrisma.invoice.create({
        data: {
          invoiceNumber: n, studentId: s4.id, feeId: fee1.id, amountDue: v.due, amountPaid: v.paid,
          status: v.status as any, session: '2024/2025',
          dueDate: v.dueDate ? new Date(`${v.dueDate}T00:00:00.000Z`) : null,
          isActive: v.isActive,
        },
      });
    await mkInvElig(`${TAG}-INV-C1`, { due: 120000, paid: 0, status: 'CANCELLED', dueDate: '2025-01-31', isActive: true }); // cancelled + unpaid
    await mkInvElig(`${TAG}-INV-C2`, { due: 90000, paid: 30000, status: 'CANCELLED', dueDate: '2025-01-31', isActive: true }); // cancelled + partial
    await mkInvElig(`${TAG}-INV-R1`, { due: 80000, paid: 50000, status: 'REFUNDED', dueDate: '2025-02-28', isActive: true }); // refunded + partial
    await mkInvElig(`${TAG}-INV-V1`, { due: 40000, paid: 20000, status: 'REVERSED', dueDate: '2025-02-28', isActive: true }); // reversed + partial
    await mkInvElig(`${TAG}-INV-I1`, { due: 60000, paid: 0, status: 'UNPAID', dueDate: '2025-03-31', isActive: false }); // deactivated / superseded
    // R-5 (PAID edge): a PAID invoice whose PERSISTED amountDue (75000) exceeds
    // its amountPaid (25000) — an inconsistent historical record leaving a
    // POSITIVE stored outstanding (50000). The canonical payment gate
    // (payment.ts L431) refuses any payment against a PAID invoice, so this must
    // NOT be reported as collectible debt even though `outstanding > 0`. This
    // record is PRESERVED (never mutated) and disclosed as a reconciliation
    // anomaly; only the collectible-eligibility projection excludes it.
    await mkInvElig(`${TAG}-INV-P1`, { due: 75000, paid: 25000, status: 'PAID', dueDate: '2025-04-30', isActive: true }); // PAID + inconsistent amounts

    // ---- R-1: GL imbalance fixture matrix ---------------------------------
    // A DEDICATED student owns every ledger leg so DEFECT-005's scoped
    // generalLedger({ studentId: s1 }) assertion keeps its baseline population.
    const sGl = await ownPrisma.user.create({
      data: {
        email: `${EMAIL_PREFIX}sgl@regression.test`, password: 'x', firstName: 'P1Ledger', lastName: 'Epsilon',
        matricNumber: FX.sGlMatric, college: 'Management', department: 'Finance',
        program: 'B.Sc. Finance', level: 300, role: 'STUDENT',
      },
    });
    // status FAILED: exercises the GL-imbalance branch without registering as a
    // SUCCESS_WITHOUT_RECEIPT / AWAITING_SETTLEMENT exception (keeps DEFECT-004
    // assertions exact).
    const mkTxFailed = (ref: string) =>
      ownPrisma.transaction.create({
        data: { reference: ref, userId: sGl.id, amount: 100000, type: 'FEE_PAYMENT', status: 'FAILED', gateway: 'PAYSTACK' },
      });
    const glLeg = (
      txId: number, entryType: string, account: string, amount: number, meta: any, userId: number = sGl.id,
    ) =>
      ownPrisma.generalLedger.create({
        data: { entryType: entryType as any, amount, account, transactionId: txId, userId, meta },
      });
    const txBal = await mkTxFailed(`${TAG}-TXN-BAL`);
    const txImb = await mkTxFailed(`${TAG}-TXN-IMB`);
    const txFn = await mkTxFailed(`${TAG}-TXN-FN`);
    const txMissing = await mkTxFailed(`${TAG}-TXN-MISS`);
    const txMalformed = await mkTxFailed(`${TAG}-TXN-MALF`);
    ownedTxnIds.push(txBal.id, txImb.id, txFn.id, txMissing.id, txMalformed.id);
    IDS.glTx = {
      bal: txBal.id, imb: txImb.id, fn: txFn.id, missing: txMissing.id, malformed: txMalformed.id,
    };

    // (1) BALANCED multi-leg the OLD account-name heuristic mis-flagged.
    await glLeg(txBal.id, 'PAYMENT_SUCCESS', 'CASH_CLEARING', 98500, { side: 'DEBIT' });
    await glLeg(txBal.id, 'GATEWAY_FEE_EXPENSE', 'GATEWAY_FEE_EXPENSE', 1500, { side: 'DEBIT' });
    await glLeg(txBal.id, 'PAYMENT_SUCCESS', 'STUDENT_RECEIVABLE', 100000, { side: 'CREDIT' });
    // (2) TRUE imbalance (Dr 50000 vs Cr 40000).
    await glLeg(txImb.id, 'PAYMENT_SUCCESS', 'STUDENT_RECEIVABLE', 50000, { side: 'DEBIT' });
    await glLeg(txImb.id, 'PAYMENT_SUCCESS', 'CASH_CLEARING', 40000, { side: 'CREDIT' });
    // (3) TRUE imbalance the OLD heuristic MISSED (both accounts match no pattern).
    await glLeg(txFn.id, 'PAYMENT_SUCCESS', 'CASH_CLEARING', 30000, { side: 'DEBIT' });
    await glLeg(txFn.id, 'PAYMENT_SUCCESS', 'CASH_CLEARING', 20000, { side: 'CREDIT' });
    // (4) KNOWN legs balance exactly; a side-less entry must still raise.
    await glLeg(txMissing.id, 'PAYMENT_SUCCESS', 'STUDENT_RECEIVABLE', 20000, { side: 'DEBIT' });
    await glLeg(txMissing.id, 'PAYMENT_SUCCESS', 'CASH_CLEARING', 20000, { side: 'CREDIT' });
    await glLeg(txMissing.id, 'GATEWAY_FEE_EXPENSE', 'GATEWAY_FEE_EXPENSE', 20000, {});
    // (5) KNOWN legs balance exactly; a malformed side must still raise.
    await glLeg(txMalformed.id, 'PAYMENT_SUCCESS', 'STUDENT_RECEIVABLE', 30000, { side: 'DEBIT' });
    await glLeg(txMalformed.id, 'PAYMENT_SUCCESS', 'CASH_CLEARING', 30000, { side: 'CREDIT' });
    await glLeg(txMalformed.id, 'GATEWAY_FEE_EXPENSE', 'GATEWAY_FEE_EXPENSE', 30000, { side: 'SIDEWAYS' });

    // ---- R-4: GL pagination fixture set (dedicated student) ---------------
    // 8 balanced legs (4 Dr + 4 Cr, net 0) so the set exercises multi-page
    // pagination WITHOUT registering as a GL_IMBALANCE exception.
    const sGlPage = await ownPrisma.user.create({
      data: {
        email: `${EMAIL_PREFIX}sglp@regression.test`, password: 'x', firstName: 'P1Ledger', lastName: 'Zeta',
        matricNumber: FX.sGlPageMatric, college: 'Management', department: 'Finance',
        program: 'B.Sc. Finance', level: 200, role: 'STUDENT',
      },
    });
    IDS.sGlPage = sGlPage.id;
    const txPage = await ownPrisma.transaction.create({
      data: {
        reference: `${TAG}-TXN-PAGE`, userId: sGlPage.id, amount: 10000,
        type: 'FEE_PAYMENT', status: 'FAILED', gateway: 'PAYSTACK',
      },
    });
    ownedTxnIds.push(txPage.id);
    const pageAmounts = [1000, 2000, 3000, 4000];
    for (const a of pageAmounts) {
      await glLeg(txPage.id, 'PAYMENT_SUCCESS', `ACCT_PAGE_DR_${a}`, a, { side: 'DEBIT' }, sGlPage.id);
      await glLeg(txPage.id, 'PAYMENT_SUCCESS', `ACCT_PAGE_CR_${a}`, a, { side: 'CREDIT' }, sGlPage.id);
    }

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
    // SCOPED to the baseline student: the R-1 matrix deliberately owns its own
    // ledger legs (on a dedicated student), so the DEFECT-005 population must be
    // isolated to s1's four balanced legs to stay meaningful.
    const out = await aggregates.generalLedger({ studentId: IDS.s1 });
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

  // -------------------------------------------------------------------------
  // R-5 — Outstanding Debtors must report ONLY collectible obligations
  // -------------------------------------------------------------------------
  it('R-5: cancelled / refunded / reversed / deactivated invoices are excluded from every tab and the export', async () => {
    const nonCollectibleNumbers = [
      `${TAG}-INV-C1`, // CANCELLED, unpaid (outstanding 120000)
      `${TAG}-INV-C2`, // CANCELLED, partial (outstanding 60000)
      `${TAG}-INV-R1`, // REFUNDED, partial (outstanding 30000)
      `${TAG}-INV-V1`, // REVERSED, partial (outstanding 20000)
      `${TAG}-INV-I1`, // UNPAID but isActive=false (outstanding 60000)
      `${TAG}-INV-P1`, // PAID but amountDue>amountPaid (outstanding 50000, inconsistent)
    ];

    // Pre-condition: each fixture genuinely carries a positive row-grain
    // outstanding, so its exclusion can only be the eligibility gate — never
    // because the obligation is already zero.
    const nonCollectible = await ownPrisma.invoice.findMany({
      where: { invoiceNumber: { in: nonCollectibleNumbers } },
      select: { invoiceNumber: true, status: true, isActive: true, amountDue: true, amountPaid: true },
    });
    expect(nonCollectible).toHaveLength(6);
    for (const inv of nonCollectible as any[]) {
      expect(Number(inv.amountDue) - Number(inv.amountPaid)).toBeGreaterThan(0);
    }
    const active = (nonCollectible as any[]).filter((i) => i.invoiceNumber !== `${TAG}-INV-I1`);
    expect(active.every((i) => ['CANCELLED', 'REFUNDED', 'REVERSED', 'PAID'].includes(i.status))).toBe(true);
    expect((nonCollectible as any[]).find((i) => i.invoiceNumber === `${TAG}-INV-I1`).isActive).toBe(false);
    // The inconsistent PAID record is preserved verbatim (never mutated).
    const paidInconsistent = (nonCollectible as any[]).find((i) => i.invoiceNumber === `${TAG}-INV-P1`);
    expect(paidInconsistent.status).toBe('PAID');
    expect(Number(paidInconsistent.amountDue) - Number(paidInconsistent.amountPaid)).toBe(50000);

    // The ineligible student must NOT surface on ANY tab, and no terminal-status
    // obligation may appear in the population.
    for (const tab of ['ALL', 'PARTIAL', 'NEVER'] as const) {
      const out = await aggregates.outstandingDebtors({ tab });
      expect(out.rows.some((r: any) => r.matricNumber === FX.s4Matric)).toBe(false);
      expect(out.rows.some((r: any) => r.studentId === IDS.s4)).toBe(false);
      for (const terminal of ['PAID', 'CANCELLED', 'REFUNDED', 'REVERSED']) {
        expect(out.rows.some((r: any) => r.invoiceStatus === terminal)).toBe(false);
      }
      // S1/S2/S3 population is byte-for-byte the pre-R-5 baseline (no collateral
      // exclusion of still-collectible obligations).
      expect(out.total).toBe(EXPECT[tab].total);
      expect(out.summary.debtorCount).toBe(EXPECT[tab].debtorCount);
      expect(out.summary.totalExpected).toBe(EXPECT[tab].expected);
      expect(out.summary.totalPaid).toBe(EXPECT[tab].paid);
      expect(out.summary.totalOutstanding).toBe(EXPECT[tab].outstanding);
    }

    // The XLSX/PDF export path draws from the SAME grouped projection, so it
    // must exclude the ineligible obligations identically.
    const { fetchReportDataForExport } = await import('../services/reportExport');
    const exported = await fetchReportDataForExport('OUTSTANDING_DEBTORS', { tab: 'ALL' });
    expect(exported.rows).toHaveLength(EXPECT.ALL.total);
    expect((exported.rows as any[]).some((r: any) => r.matricNumber === FX.s4Matric)).toBe(false);
    expect((exported.summary as any).totalOutstanding).toBe(EXPECT.ALL.outstanding);
    expect((exported.summary as any).debtorCount).toBe(EXPECT.ALL.debtorCount);
  });

  // -------------------------------------------------------------------------
  // R-5 (PAID edge) — a PAID invoice is NEVER collectible debt, regardless of
  // stored amount consistency, because the canonical payment gate refuses any
  // payment against a PAID invoice. This pins the exact eligibility correction.
  // -------------------------------------------------------------------------
  it('R-5: PAID invoices are excluded from collectible debt (settled + inconsistent)', async () => {
    // (a) FULLY SETTLED PAID (i2: due 100000 = paid 100000 → outstanding 0):
    //     excluded. (b) INCONSISTENT PAID (INV-P1: due 75000 > paid 25000 →
    //     positive stored outstanding 50000): excluded BY STATUS, not by amount.
    const paidInvoices = await ownPrisma.invoice.findMany({
      where: { invoiceNumber: { in: [`${TAG}-INV-2`, `${TAG}-INV-P1`] } },
      select: { invoiceNumber: true, status: true, amountDue: true, amountPaid: true },
    });
    expect(paidInvoices).toHaveLength(2);
    expect(paidInvoices.every((i: any) => i.status === 'PAID')).toBe(true);
    const inconsistent = (paidInvoices as any[]).find((i) => i.invoiceNumber === `${TAG}-INV-P1`);
    expect(Number(inconsistent.amountDue) - Number(inconsistent.amountPaid)).toBe(50000); // positive stored outstanding

    const out = await aggregates.outstandingDebtors({ tab: 'ALL' });
    // No PAID obligation appears anywhere in the collectible population.
    expect(out.rows.some((r: any) => r.invoiceStatus === 'PAID')).toBe(false);
    // The inconsistent PAID record (s4 / INV-P1) is not surfaced as debt on
    // any tab — the record itself is preserved untouched (asserted above).
    for (const tab of ['ALL', 'PARTIAL', 'NEVER'] as const) {
      const t = await aggregates.outstandingDebtors({ tab });
      expect(t.rows.some((r: any) => r.studentId === IDS.s4)).toBe(false);
      expect(t.summary.totalOutstanding).toBe(EXPECT[tab].outstanding);
    }
    // Active unpaid / partially-paid obligations remain collectible (unchanged).
    expect(out.total).toBe(EXPECT.ALL.total);
    expect(out.summary.totalOutstanding).toBe(EXPECT.ALL.outstanding);
  });

  // -------------------------------------------------------------------------
  // Section 8 — Outstanding Debtors response must stay backward compatible:
  // legacy aliases (expected/paid/program) equal the canonical fields
  // (dueAmount/paidAmount/programme) so no consumer sees an inconsistent amount.
  // -------------------------------------------------------------------------
  it('Section 8: debtors rows expose backward-compatible aliases identical to the canonical fields', async () => {
    const out = await aggregates.outstandingDebtors({ tab: 'ALL' });
    expect(out.rows.length).toBeGreaterThan(0);
    for (const r of out.rows as any[]) {
      expect(r.expected).toBe(r.dueAmount);
      expect(r.paid).toBe(r.paidAmount);
      expect(r.program).toBe(r.programme);
    }
    // Aliases must not be reintroduced as a source of truth for the summary:
    // the summary totals remain keyed on the canonical summary contract.
    expect(out.summary).toHaveProperty('totalExpected');
    expect(out.summary).toHaveProperty('totalPaid');
  });

  // -------------------------------------------------------------------------
  // R-1 — GL imbalance must use the AUTHORITATIVE meta.side, never account names
  // -------------------------------------------------------------------------
  it('R-1: GL imbalance classifies known / unknown side exactly, verified independently', async () => {
    const glTx = IDS.glTx!;

    // ---- Independent recomputation straight from the persisted ledger legs ---
    // (never from account-name heuristics) — this is what makes the expectations
    // meaningful rather than a restatement of the service's own SQL.
    const legs = await ownPrisma.generalLedger.findMany({
      where: { transactionId: { in: [glTx.bal, glTx.imb, glTx.fn, glTx.missing, glTx.malformed] } },
      select: { transactionId: true, amount: true, meta: true },
    });
    const recomputed = new Map<number, { debit: number; credit: number; unknown: number }>();
    for (const l of legs as any[]) {
      const side = String((l.meta as any)?.side ?? '').toUpperCase();
      const acc = recomputed.get(Number(l.transactionId)) ?? { debit: 0, credit: 0, unknown: 0 };
      if (side === 'DEBIT') acc.debit += Number(l.amount);
      else if (side === 'CREDIT') acc.credit += Number(l.amount);
      else acc.unknown += 1;
      recomputed.set(Number(l.transactionId), acc);
    }
    const scenarioOf: Array<[number, keyof typeof IMBALANCE_EXPECT]> = [
      [glTx.bal, 'BALANCED'], [glTx.imb, 'IMB'], [glTx.fn, 'FALSE_NEG'],
      [glTx.missing, 'MISSING'], [glTx.malformed, 'MALFORMED'],
    ];
    for (const [id, scenario] of scenarioOf) {
      const acc = recomputed.get(id)!;
      const exp = IMBALANCE_EXPECT[scenario];
      expect(acc.debit).toBeCloseTo(exp.debit, 2);
      expect(acc.credit).toBeCloseTo(exp.credit, 2);
      expect(acc.debit - acc.credit).toBeCloseTo(exp.imbalance, 2);
      expect(acc.unknown).toBe(exp.unknownSideCount);
    }

    // ---- Service output must match the independent recomputation ------------
    const out = await aggregates.reconciliationExceptions({ kind: 'GL_IMBALANCE' });
    const cat = out.categories.find((c: any) => c.kind === 'GL_IMBALANCE');
    expect(cat).toBeTruthy();
    const byTx = new Map<number, any>();
    for (const r of cat.rows as any[]) byTx.set(Number(r.transactionId), r);

    const check = (id: number, exp: { debit: number; credit: number; imbalance: number; unknownSideCount: number }) => {
      const r = byTx.get(id);
      expect(r).toBeTruthy();
      expect(Number(r.debitTotal)).toBeCloseTo(exp.debit, 2);
      expect(Number(r.creditTotal)).toBeCloseTo(exp.credit, 2);
      expect(Number(r.imbalance)).toBeCloseTo(exp.imbalance, 2);
      expect(Number(r.unknownSideCount)).toBe(exp.unknownSideCount);
    };
    check(glTx.imb, IMBALANCE_EXPECT.IMB);
    check(glTx.fn, IMBALANCE_EXPECT.FALSE_NEG);
    check(glTx.missing, IMBALANCE_EXPECT.MISSING);
    check(glTx.malformed, IMBALANCE_EXPECT.MALFORMED);

    // Exactly the four genuinely-imbalanced / unknown-side fixtures raise; the
    // BALANCED multi-leg (the former heuristic's false positive) never does.
    const flaggedOwned = [glTx.bal, glTx.imb, glTx.fn, glTx.missing, glTx.malformed]
      .filter((id) => byTx.has(id))
      .sort((a, b) => a - b);
    expect(flaggedOwned).toEqual(
      [glTx.imb, glTx.fn, glTx.missing, glTx.malformed].sort((a, b) => a - b),
    );
    expect(byTx.has(glTx.bal)).toBe(false);
  });

  // -------------------------------------------------------------------------
  // R-4 — General Ledger must page the AUTHORITATIVE population
  // -------------------------------------------------------------------------
  it('R-4: generalLedger paginates the authoritative population (total/totalPages/partition/summary independent of page)', async () => {
    const pageSize = 3;
    // Pre-condition: the pagination fixture set is present and owned by the
    // dedicated student (guards against a silent fixture failure).
    const legCount = await ownPrisma.generalLedger.count({ where: { userId: IDS.sGlPage } });
    expect(legCount).toBe(FX.glPage.rows);
    const first = await aggregates.generalLedger({ studentId: IDS.sGlPage, page: 1, pageSize });
    // Authoritative service total + derived page count (never the page row count).
    expect(first.total).toBe(FX.glPage.rows);
    expect(first.totalPages).toBe(Math.ceil(FX.glPage.rows / pageSize));
    expect(first.page).toBe(1);
    expect(first.pageSize).toBe(pageSize);
    expect(first.rows).toHaveLength(pageSize);

    // Summary totals are computed over the WHOLE filtered population and are
    // therefore identical on every page.
    expect(first.totalsByEntry.PAYMENT_SUCCESS.count).toBe(FX.glPage.rows);
    expect(first.totalsByEntry.PAYMENT_SUCCESS.total).toBe(FX.glPage.sum);

    const seenIds: number[] = [];
    for (let p = 1; p <= first.totalPages; p++) {
      const pg = await aggregates.generalLedger({ studentId: IDS.sGlPage, page: p, pageSize });
      expect(pg.total).toBe(first.total);
      expect(pg.page).toBe(p);
      expect(pg.pageSize).toBe(pageSize);
      expect(pg.totalsByEntry.PAYMENT_SUCCESS.count).toBe(FX.glPage.rows);
      for (const r of pg.rows as any[]) seenIds.push(r.id);
    }
    // Exact partition of the population across pages: no duplicate / missing rows.
    expect(seenIds).toHaveLength(FX.glPage.rows);
    expect(new Set(seenIds).size).toBe(FX.glPage.rows);

    // Stable ordering (transactionDate DESC, id DESC) is identical paged vs unpaged.
    const full = await aggregates.generalLedger({ studentId: IDS.sGlPage, page: 1, pageSize: 50 });
    const fullIds = (full.rows as any[]).map((r) => r.id);
    expect(fullIds).toEqual([...fullIds].sort((a, b) => b - a));
    expect(seenIds).toEqual(fullIds);

    // Out-of-range page returns no rows yet a truthful authoritative total.
    const beyond = await aggregates.generalLedger({ studentId: IDS.sGlPage, page: 99, pageSize });
    expect(beyond.rows).toHaveLength(0);
    expect(beyond.total).toBe(FX.glPage.rows);
    expect(beyond.page).toBe(99);

    // A different pageSize partitions the same population (2 pages of 5+3).
    const ps5 = await aggregates.generalLedger({ studentId: IDS.sGlPage, page: 1, pageSize: 5 });
    expect(ps5.total).toBe(FX.glPage.rows);
    expect(ps5.totalPages).toBe(2);
    expect(ps5.rows).toHaveLength(5);
  });
});
