// =============================================================================
// PaymentService — FEE_PAYMENT orchestration (Task 12.2)
// -----------------------------------------------------------------------------
//   - initiatePayment(studentId, invoiceId, optionalPartialAmount?)
//       Rejects FR-G2: standalone `amount` field 400.
//       Expects `invoiceId` in body; optionalPartialAmount (if provided) is
//       treated as a PARTIAL payment. payableAmount = min(partial, balance).
//       Creates PENDING Transaction with PAY-YYYYMMDD-XXXXXX reference via
//       generatePaymentReference (§18).
//   - verifyPayment(paystackReference)
//       Atomic Prisma.$transaction:
//         1. Paystack verifyTransaction → amount kobo compare tolerance 1 kobo.
//         2. UNDERPAID/OVERPAID → Transaction UNDERPAID/OVERPAID; no ledger; no receipt; audit PAYMENT_UNDERPAID / PAYMENT_OVERPAID.
//         3. MATCH: updateMany Transaction WHERE status=PENDING → SUCCESS (race-safe).
//         4. Invoice amountPaid + balance; status PAID / PARTIALLY_PAID.
//         5. GeneralLedger double-entry (CASH_CLEARING debit, STUDENT_RECEIVABLE credit;
//            SERVICE_CHARGE_INCOME credit; UNIVERSITY_EXPENSES_FEE debit for gatewayFee).
//         6. Receipt row creation (generateReceiptReference counter + verificationToken).
//         7. Wallet credit backward-compat (wallet flow still works).
// =============================================================================
import * as crypto from 'crypto';
import { z } from 'zod';
import { Prisma, TransactionType, TransactionStatus, Role, PaymentGateway, InvoiceStatus } from '@prisma/client';
import prisma from '../config/database';
import { AppError } from '../utils/AppError';
import { computePaymentBreakdown } from './paystack';
import { generatePaymentReference, generateVerificationToken, kobo, readPaystackMetadata, generateReceiptReference } from '../utils/paystack';
import { nextYearlyCounter, yearFromSession } from '../utils/yearlyCounter';
import { i18n } from '../i18n/en';
import { dispatchEmail } from '../queues/emailQueue';
import { AdminNotificationService } from './adminNotification';
import { SystemSettingsService } from './systemSettings';
import { getPaymentProvider, getActiveGatewaySetting } from './payment/providerFactory';
import { gatewayLabel, VerifyPaymentOptions, PaymentBreakdown, AlatpayPublicCheckout } from './payment/types';
import { parseAlatpayCustomerMetadata, makeAlatpayWebhookJobId, isBullmqSafeJobId, isAlatpayUuid } from '../utils/alatpay';
import { getRedis } from '../config/redis';
import {
  acquireInvoiceOperationLock,
  releaseInvoiceOperationLockByToken,
  releaseInvoiceOperationLock,
} from '../utils/invoiceLock';

type ReqLike = any;

const JSON_DB_NULL = Prisma.JsonNull;

// Task-4 deduplication: initiatePayment lock per (studentId, invoiceId).
// Uses Redis SET NX EX with best-effort; falls back to in-process Map if Redis
// unavailable or command throws. Locks short (3s) because it's just there to
// serialize parallel Pay-Now double-clicks / tab races / page refreshes that
// would otherwise both pass the pending-count guard before any row persists.
let INITIATE_LOCK_TTL_SEC: number = Number(process.env.INITIATE_LOCK_TTL_SEC_OVERRIDE) || (process.env.NODE_ENV === 'test' ? 0 : 3);
export function _testOverrideInitiateLockTtl(sec: number): void { INITIATE_LOCK_TTL_SEC = Math.max(0, sec); }
const AUTH_SUCCESS_SET = new Set(['success', 'successful', 'completed', 'paid']);
const AUTH_TERMINAL_FAILURE_SET = new Set(['failed', 'declined', 'rejected', 'expired', 'abandoned', 'cancelled', 'canceled']);
const NON_TERMINAL_SET = new Set(['pending', 'processing', 'initiated', 'queued', 'unknown', '', 'unrecognized', 'ambiguous']);

export type ProviderClassifyKind = 'AUTH_SUCCESS' | 'AUTH_FAILURE_TERMINAL' | 'NON_TERMINAL' | 'TRANSPORT_EXCEPTION';

export function classifyProviderVerify(
  rawStatus: unknown,
  didThrow?: { error: boolean },
): {
  kind: ProviderClassifyKind;
  writtenStatus: TransactionStatus | null;
  normalizedRaw: string;
} {
  if (didThrow?.error) {
    return { kind: 'TRANSPORT_EXCEPTION', writtenStatus: null, normalizedRaw: '__transport_exception__' };
  }
  let normalized: string;
  if (rawStatus === null || rawStatus === undefined) {
    normalized = '';
  } else if (typeof rawStatus === 'string') {
    normalized = rawStatus.trim().toLowerCase();
  } else if (typeof (rawStatus as any).status === 'string') {
    normalized = String((rawStatus as any).status).trim().toLowerCase();
  } else {
    normalized = String(rawStatus).trim().toLowerCase();
  }
  if (AUTH_SUCCESS_SET.has(normalized)) {
    return { kind: 'AUTH_SUCCESS', writtenStatus: TransactionStatus.SUCCESS, normalizedRaw: normalized };
  }
  if (rawStatus != null && typeof rawStatus === 'object' && (rawStatus as any).status === TransactionStatus.SUCCESS) {
    return { kind: 'AUTH_SUCCESS', writtenStatus: TransactionStatus.SUCCESS, normalizedRaw: normalized };
  }
  if (AUTH_TERMINAL_FAILURE_SET.has(normalized)) {
    return { kind: 'AUTH_FAILURE_TERMINAL', writtenStatus: TransactionStatus.FAILED, normalizedRaw: normalized };
  }
  if (NON_TERMINAL_SET.has(normalized)) {
    return { kind: 'NON_TERMINAL', writtenStatus: null, normalizedRaw: normalized };
  }
  return { kind: 'NON_TERMINAL', writtenStatus: null, normalizedRaw: normalized };
}

const COMPARE_DELETE_LUA = `
  if redis.call('GET', KEYS[1]) == ARGV[1] then
    return redis.call('DEL', KEYS[1])
  else
    return 0
  end
`;

type FallbackInitiateLock = { token: string; expireAtMs: number };
const _fallbackInitiateLocks = new Map<string, FallbackInitiateLock>();

/** ONLY to be used by Jest tests to reset the in-process degraded dedup lock map between test runs. */
export function _testResetInitiateLocks() {
  _fallbackInitiateLocks.clear();
}

export async function releaseInitiateDedupeLock(
  studentId: number,
  invoiceId: number,
  ownerToken: string | null | undefined,
): Promise<boolean> {
  if (ownerToken == null) return false;
  const key = `initiates:lock:${studentId}:${invoiceId}`;
  try {
    const r = getRedis();
    if (r && typeof r.call === 'function' && INITIATE_LOCK_TTL_SEC > 0) {
      const evalRes: any = await r.call('EVAL', COMPARE_DELETE_LUA, 1, key, ownerToken);
      return evalRes === 1 || evalRes === true || (typeof evalRes === 'string' && Number(evalRes) === 1);
    }
  } catch {
    /* fall through */
  }
  if (INITIATE_LOCK_TTL_SEC === 0) return true;
  const existing = _fallbackInitiateLocks.get(key);
  if (existing && existing.token === ownerToken) {
    _fallbackInitiateLocks.delete(key);
    return true;
  }
  return false;
}

export async function acquireInitiateDedupeLock(
  studentId: number,
  invoiceId: number
): Promise<boolean> {
  const key = `initiates:lock:${studentId}:${invoiceId}`;
  if (INITIATE_LOCK_TTL_SEC === 0) return true;
  if (_fallbackInitiateLocks.has(key)) return false;
  const res = await acquireInitiateDedupeLockWithOwner(studentId, invoiceId);
  return res.ok;
}

export async function acquireInitiateDedupeLockWithOwner(
  studentId: number,
  invoiceId: number,
): Promise<{ ok: boolean; ownerToken: string | null; acquiredAtMs?: number; ttlMs?: number }> {
  const key = `initiates:lock:${studentId}:${invoiceId}`;
  const acquiredAtMs = Date.now();
  const ttlMs = (INITIATE_LOCK_TTL_SEC > 0 ? INITIATE_LOCK_TTL_SEC : 1) * 1000;
  const ownerToken =
    (crypto as any).randomUUID != null
      ? (crypto as any).randomUUID()
      : `lock:${acquiredAtMs}:${Math.random().toString(36).slice(2, 14)}`;
  try {
    const r = getRedis();
    if (r && typeof r.call === 'function' && INITIATE_LOCK_TTL_SEC > 0) {
      const result: any = await r.call('SET', key, ownerToken, 'NX', 'EX', INITIATE_LOCK_TTL_SEC);
      if (result === 'OK' || result === 'SET' || result === true || result === 1) {
        return { ok: true, ownerToken, acquiredAtMs, ttlMs };
      }
      return { ok: false, ownerToken: null };
    }
  } catch {
    /* fall through to degraded in-process map */
  }
  if (INITIATE_LOCK_TTL_SEC === 0) {
    return { ok: true, ownerToken: `bypass:${ownerToken}`, acquiredAtMs, ttlMs };
  }
  const now = Date.now();
  for (const [k, v] of _fallbackInitiateLocks.entries()) {
    if (v.expireAtMs < now) _fallbackInitiateLocks.delete(k);
  }
  const existing = _fallbackInitiateLocks.get(key);
  if (existing && existing.expireAtMs > now) {
    return { ok: false, ownerToken: null };
  }
  const expireAtMs = now + ttlMs;
  _fallbackInitiateLocks.set(key, { token: ownerToken, expireAtMs });
  return { ok: true, ownerToken, acquiredAtMs, ttlMs };
}

// ---------------------------------------------------------------------------
// Zod schemas
// ---------------------------------------------------------------------------
export const InitiatePaymentSchema = z
  .object({
    invoiceId: z.coerce.number().int().positive(),
    partialAmount: z.union([z.number().positive(), z.string().refine((s) => Number(s) > 0, { message: 'positive numeric required' }).transform((s) => Number(s))]).optional(),
    email: z.string().trim().max(255).email().optional(),
    idempotencyKey: z.string().min(1).max(128).trim().optional(),
  })
  .strict()
  .refine((v) => !('amount' in (v as any)), {
    message: i18n.errors.payment?.amountFieldNotAllowed ?? 'Field "amount" is not allowed. Use partialAmount for partial payments.',
    path: ['amount'],
  });

export type InitiatePaymentInput = z.infer<typeof InitiatePaymentSchema>;

async function writeAudit(req: ReqLike | undefined, data: { action: string; entityType: 'TRANSACTION' | 'RECEIPT' | 'INVOICE' | 'GENERAL_LEDGER' | 'WEBHOOK_EVENT' | 'FEE_ASSIGNMENT'; entityId: string | number; oldValue?: any; newValue?: any; details?: any; }) {
  const userId = (req as any)?.user?.id ?? null;
  const ipAddress = (req as any)?.ip ?? (req as any)?.headers?.['x-forwarded-for']?.split(',')[0] ?? null;
  const userAgent = (req as any)?.headers?.['user-agent'] ?? null;
  try {
    await prisma.auditLog.create({
      data: {
        action: data.action,
        entityType: data.entityType,
        entityId: String(data.entityId),
        userId,
        ipAddress: ipAddress ? String(ipAddress).slice(0, 64) : null,
        userAgent: userAgent ? String(userAgent).slice(0, 512) : null,
        oldValue: data.oldValue === undefined || data.oldValue === null ? JSON_DB_NULL : (data.oldValue as Prisma.InputJsonValue),
        newValue: data.newValue === undefined || data.newValue === null ? JSON_DB_NULL : (data.newValue as Prisma.InputJsonValue),
        details: data.details === undefined || data.details === null ? JSON_DB_NULL : (data.details as Prisma.InputJsonValue),
      },
    });
  } catch {
    /* audit must never break request */
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
function money(n: number | Prisma.Decimal): number {
  return Number(Number(n).toFixed(2));
}

type SafeDiagnostic = {
  at: string;
  provider: PaymentGateway | null;
  errorClass: string;
  httpCode: number | null;
  safeCode: string | null;
  sanitizedMessage: string;
};

const SECRET_PATTERNS = [
  /sk[_-][A-Za-z0-9_-]{8,}/gi,
  /pk[_-][A-Za-z0-9_-]{8,}/gi,
  /Bearer\s+[A-Za-z0-9_\-.]{8,}/gi,
  /Basic\s+[A-Za-z0-9+/=]{8,}/gi,
  /Authorization:?\s*[^\s,;]{4,}/gi,
  /(password|secret|token|apikey|api[_-]?key|webhook[_-]?secret|jwt[_-]?secret)\s*[:=]\s*[^\s,;&]{4,}/gi,
  /(alatpay|paystack)\s*(secret|key|private)\s*[:=]\s*[A-Za-z0-9]{8,}/gi,
  /[A-Za-z0-9]{32,}/g,
  /https?:\/\/[^\s"'<>]*(token|key|secret|auth|password|access_token|signature)=[^\s"'<>]+/gi,
  /cookie:?\s*[^\n]{8,}/gi,
];

const NETWORK_CODE_ALLOWLIST = new Set<string>([
  'ECONNRESET', 'ECONNREFUSED', 'ECONNABORTED',
  'ETIMEDOUT', 'ENOTFOUND', 'EAI_AGAIN',
  'EPIPE', 'ESOCKETTIMEDOUT',
]);

const ERROR_CLASS_ALLOWLIST = new Set<string>([
  'Error', 'AppError',
  'TypeError', 'RangeError', 'ReferenceError', 'SyntaxError',
  'EvalError', 'URIError', 'AggregateError',
  'AxiosError', 'FetchError', 'AbortError', 'TimeoutError',
  'PrismaClientKnownRequestError',
  'PrismaClientUnknownRequestError',
  'PrismaClientValidationError',
  'PrismaClientInitializationError',
  'PrismaClientRustPanicError',
]);

const SAFE_FRIENDLY_TOKENS = new Map<string, string>();
SAFE_FRIENDLY_TOKENS.set('ECONNRESET', 'network-connection-reset');
SAFE_FRIENDLY_TOKENS.set('ECONNREFUSED', 'network-connection-refused');
SAFE_FRIENDLY_TOKENS.set('ECONNABORTED', 'network-connection-aborted');
SAFE_FRIENDLY_TOKENS.set('ETIMEDOUT', 'network-timeout');
SAFE_FRIENDLY_TOKENS.set('ENOTFOUND', 'network-dns-resolution-failed');
SAFE_FRIENDLY_TOKENS.set('EAI_AGAIN', 'network-dns-temporary-failure');
SAFE_FRIENDLY_TOKENS.set('EPIPE', 'network-broken-pipe');
SAFE_FRIENDLY_TOKENS.set('ESOCKETTIMEDOUT', 'network-socket-timeout');

const UNKNOWN_SAFE_CODE = 'UNKNOWN_PROVIDER_ERROR';
const UNKNOWN_ERROR_CLASS = 'ControlledError';

function sanitizeStringForDiagnostic(input: any): string {
  if (input === null || input === undefined) return '';
  let s = typeof input === 'string' ? input : String(input);
  s = s.slice(0, 240);
  for (const re of SECRET_PATTERNS) {
    s = s.replace(re, '[REDACTED]');
  }
  s = s.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '');
  return s;
}

function safeDiagnosticFromError(err: any, provider: PaymentGateway | null): SafeDiagnostic {
  const nameRaw: string =
    (err && (err.name ?? err.constructor?.name)) ?? 'Error';
  const errorClassSanitized = sanitizeStringForDiagnostic(nameRaw).trim();
  const errorClass =
    ERROR_CLASS_ALLOWLIST.has(errorClassSanitized)
      ? errorClassSanitized
      : UNKNOWN_ERROR_CLASS;

  const codeStrRaw: string | null =
    typeof err?.code === 'string' ? err.code : null;
  const codeNum: number | null =
    typeof err?.code === 'number' && Number.isFinite(err.code) && err.code >= 100 && err.code < 600
      ? err.code
      : null;
  const httpCode: number | null =
    codeNum
      ?? (typeof err?.statusCode === 'number' && Number.isFinite(err.statusCode) && err.statusCode >= 100 && err.statusCode < 600 ? err.statusCode : null)
      ?? (typeof err?.httpCode === 'number' && Number.isFinite(err.httpCode) && err.httpCode >= 100 && err.httpCode < 600 ? err.httpCode : null)
      ?? (typeof err?.status === 'number' && Number.isFinite(err.status) && err.status >= 100 && err.status < 600 ? err.status : null);

  let safeCode: string | null = null;
  if (codeStrRaw !== null && NETWORK_CODE_ALLOWLIST.has(codeStrRaw)) {
    safeCode = codeStrRaw;
  } else if (httpCode !== null) {
    safeCode = `HTTP_${httpCode}`;
  } else if (codeStrRaw !== null && /^\d{3}$/.test(codeStrRaw)) {
    const n = Number(codeStrRaw);
    if (n >= 100 && n < 600) safeCode = `HTTP_${n}`;
  }
  if (safeCode === null) {
    safeCode = UNKNOWN_SAFE_CODE;
  }

  const rawMessage = typeof (err && (err.message ?? String(err))) === 'string'
    ? String(err.message ?? err)
    : 'unknown';
  let msg = rawMessage.slice(0, 220);
  for (const re of SECRET_PATTERNS) {
    msg = msg.replace(re, '[REDACTED]');
  }
  msg = msg.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '');
  const token =
    (codeStrRaw && NETWORK_CODE_ALLOWLIST.has(codeStrRaw) && SAFE_FRIENDLY_TOKENS.has(codeStrRaw))
      ? SAFE_FRIENDLY_TOKENS.get(codeStrRaw)!
      : null;
  if (token) msg = `${token} — ${msg}`;
  const sanitizedMessage = msg.slice(0, 180) || 'diagnostic redacted';
  return {
    at: new Date().toISOString(),
    provider,
    errorClass: errorClass.slice(0, 64) || UNKNOWN_ERROR_CLASS,
    httpCode,
    safeCode: safeCode.slice(0, 64) || UNKNOWN_SAFE_CODE,
    sanitizedMessage,
  };
}

/**
 * Provider-neutral conservative retry policy (Blocker fix 1/2/3):
 *
 * FINANCIAL INVARIANT — Elapsed time alone must NEVER produce FAILED / SUCCESS /
 * UNDERPAID / OVERPAID / REVERSED for ANY payment gateway.
 *   UNKNOWN != FAILED.
 *   TIMEOUT != FAILED.
 *   NO CALLBACK != FAILED.
 *   NETWORK ERROR != FAILED.
 *   RETRY != FAILED.
 *
 * Exact policy for existing unresolved PENDING on same (student, invoice):
 *
 *  1. MAX_UNRESOLVED_PENDING_PER_INVOICE = 2 ceiling (any age, any gateway).
 *     Prevents unlimited duplicate PENDING accumulation.
 *  2. Age < 5 minutes → block duplicate with 425 regardless of gateway.
 *     UX: student should wait.
 *  3. Age >= 5 minutes:
 *       NO TERMINAL STATUS WRITE EVER.
 *       Never infer gateway from activeGateway if persisted gateway is NULL.
 *       Never treat an existing stored alatpayFinalTransactionId as proof
 *       of failure; it's only a correlation handle for verification.
 *       Block new initiation with a 409. Student may trigger the
 *       authoritative reverification workflow (POST /payments/:id/reverify)
 *       separately; initiatePayment is NEVER the path for re-verification.
 *
 * SUCCESS / UNDERPAID / OVERPAID / REVERSED rows never match this block
 * because the Promise.all query filters status = PENDING only.
 */
/**
 * classifyPendingForRetry — Simplified student retry policy.
 *
 * The caller (initiatePayment) already enforces two hard ceilings BEFORE
 * invoking this function:
 *   1. MAX_UNRESOLVED_PENDING_PER_INVOICE = 2 (any age, any gateway) —
 *      prevents unlimited duplicate PENDING accumulation.
 *   2. Age < 5 minutes → block duplicate with 425 (student should wait).
 *
 * After those ceilings pass, a previous PENDING attempt must NOT permanently
 * prevent the student from trying payment again. The previous attempt remains
 * in transaction history; double-credit is prevented inside verifyPayment
 * (receipt findFirst by invoiceId/transactionId + invoice already-paid
 * reconciliation exception). UNKNOWN != FAILED: we never terminalize a
 * PENDING row from age alone.
 */
function classifyPendingForRetry(
  _pendingGateway: string | null,
  _activeGateway: PaymentGateway,
  _hasTrustedAlatpayFinalUuid: boolean,
): { blockInitiation: false } {
  return { blockInitiation: false };
}



// ---------------------------------------------------------------------------
// Public service
// ---------------------------------------------------------------------------
export class PaymentService {
  static async initiatePayment(studentId: number, payload: InitiatePaymentInput, req?: ReqLike) {
    // 1. Validate student + role
    const user = await prisma.user.findFirst({
      where: { id: studentId, role: Role.STUDENT },
      select: { id: true, email: true, firstName: true, lastName: true, matricNumber: true },
    });
    if (!user) throw new AppError(i18n.errors.auth.userNotFound, 404);
    const customerEmail = (payload as any).email?.trim() || user.email;

    // 2. Fetch invoice + enforce ownership (STUDENT cannot pay others' invoices).
    const inv: any = await prisma.invoice.findFirst({
      where: { id: payload.invoiceId, studentId },
      select: {
        id: true, invoiceNumber: true, studentId: true, amountDue: true, amountPaid: true,
        status: true, dueDate: true, session: true, semester: true, feeId: true, isActive: true,
        fee: { select: { id: true, name: true, feeCode: true, categoryId: true, college: true, department: true, program: true, level: true, studentType: true } },
      },
    });
    if (!inv) throw new AppError(i18n.errors.invoice.notFound, 404);
    if (inv.isActive === false) {
      throw new AppError(
        'Payment for this invoice is currently disabled. Please contact the Bursary.',
        403,
      );
    }
    if (inv.status === 'PAID' || inv.status === 'CANCELLED' || inv.status === 'REFUNDED' || inv.status === 'REVERSED') {
      throw new AppError(i18n.errors.invoice.alreadyPaid, 409);
    }
    const balance = money(Number(inv.amountDue) - Number(inv.amountPaid));
    if (balance <= 0) throw new AppError(i18n.errors.invoice.alreadyPaid, 409);

  const activeGateway = await getActiveGatewaySetting();
  const provider = getPaymentProvider(activeGateway);

  // Task-4: concurrent double-click / tab / refresh race protection. Serialize
  // all initiation attempts for the same (student, invoice) using a short
  // Redis/in-process lock. Otherwise two parallel requests can both see
  // count=0 and create two PENDING provider transactions. A 429 is returned
  // for the losing request instead of a duplicate.
  const dedupeLockRes = await (false ? acquireInitiateDedupeLock(studentId, inv.id) : acquireInitiateDedupeLockWithOwner(studentId, inv.id)) as any;
  const dedupeLockOk = dedupeLockRes.ok;
  const dedupeLockToken = dedupeLockRes.ownerToken;
  if (!dedupeLockOk) {
    throw new AppError(
      'Another payment initiation request is currently in progress for this invoice. Please wait a moment and try again.',
      429,
    );
  }
  let dedupeLockReleased = false;
  let opLockReleased = false;
  let txRow: any = null;
  let invOpLock: any = null;
  let invOpLockToken: string | null = null;
  try {

    // Pre-lock sanity check — run the unresolved-age policy BEFORE acquiring the
    // invoice operational lock so the 425/409 responses return without a lock
    // contention. HOWEVER: because this check is OUTSIDE the database row
    // lock and outside the invoice operational lock it is NOT authoritative
    // for concurrency. An identical strict recheck is performed INSIDE the
    // locked prisma.$transaction below.
    {
      const FIVE_MINUTES_MS = 5 * 60 * 1000;
      const MAX_UNRESOLVED_PER_INVOICE = 2;
      const UNRESOLVED: TransactionStatus[] = [TransactionStatus.PENDING, TransactionStatus.PROCESSING];
      const [existingPending, pendingCount] = await Promise.all([
        prisma.transaction.findFirst({
          where: {
            invoiceId: inv.id,
            status: { in: UNRESOLVED },
            userId: studentId,
          },
          orderBy: { createdAt: 'desc' },
          select: { id: true, createdAt: true, status: true, gateway: true, alatpayFinalTransactionId: true },
        }),
        prisma.transaction.count({
          where: {
            invoiceId: inv.id,
            status: { in: UNRESOLVED },
            userId: studentId,
          },
        }),
      ]);
      // Release the student+invoice dedupe lock as soon as this pending-age
      // duplicate check completes (it is NOT a gatekeeper for subsequent
      // mutation; the row-level operational lock and InnoDB FOR UPDATE are).
      try {
        if (!dedupeLockReleased) {
          dedupeLockReleased = true;
          await releaseInitiateDedupeLock(studentId, inv.id, dedupeLockToken);
        }
      } catch {
        /* best-effort release */
      }
      if (pendingCount >= MAX_UNRESOLVED_PER_INVOICE) {
        throw new AppError(
          'Multiple previous payment attempts are still awaiting confirmation for this invoice. Please wait for reconciliation, verify any existing attempt using its reference, or contact support before starting another payment.',
          409,
        );
      }
      if (existingPending) {
        const createdAtTime = existingPending.createdAt.getTime();
        const nowTime = Date.now();
        const ageMs = nowTime - createdAtTime;
        const pendingGateway = (existingPending as any).gateway as string | null;
        const hasTrustedAlatpayFinalUuid = isAlatpayUuid((existingPending as any).alatpayFinalTransactionId);
        if (ageMs < FIVE_MINUTES_MS) {
          throw new AppError(
            'Payment already in progress. Please wait 5 minutes before retrying or check status.',
            425,
          );
        }
        const policy = classifyPendingForRetry(pendingGateway, activeGateway, hasTrustedAlatpayFinalUuid);
        if (policy.blockInitiation) {
          const isAlatpay = pendingGateway === PaymentGateway.ALATPAY;
          const isPaystack = pendingGateway === PaymentGateway.PAYSTACK;
          const gwLabel =
            isAlatpay ? 'ALATPay' : isPaystack ? 'Paystack' : 'an earlier';
          const finalUuidHint =
            isAlatpay && hasTrustedAlatpayFinalUuid
              ? ' (its final provider transaction identifier has been captured; use the Check Status / Re-verify action on this payment to obtain an authoritative result.)'
              : isAlatpay
                ? ' (the final provider transaction identifier is not yet recorded locally; confirmation is still pending.)'
                : '';
          throw new AppError(
            `A ${gwLabel} payment attempt from ${Math.round(ageMs / 60000)} minutes ago is still awaiting confirmation and has not been authoritatively settled. Please verify that attempt using its transaction reference${finalUuidHint}, or contact support. Another payment will not be started automatically.`,
            409,
          );
        }
      }
    }

    // Invoice-level operational lock: serializes the mutation phase against
    // cancelInvoice/cancelTransaction (SC6 safety).
    invOpLock = await acquireInvoiceOperationLock(inv.id, 8_000);
    invOpLockToken = null;
    if (invOpLock.ok) {
      invOpLockToken = invOpLock.token;
    }
    if (!invOpLock.ok) {
      throw new AppError(
        'Another operation (invoice cancellation, reconciliation, or payment) is in progress for this invoice. Please wait a moment and try again.',
        429,
      );
    }

  // 6. Create reference & pending Transaction — with gateway explicitly set.
  const paymentRef = generatePaymentReference();
  // These values are computed INSIDE the prisma.$transaction (after FOR UPDATE
  // row lock and invRelock authoritative re-read) so we NEVER use an invoice
  // balance obtained BEFORE the lock was acquired (E1 fix).
  let authoritativePayable = 0;
  let authoritativeBreakdown: PaymentBreakdown | null = null;
  let authoritativeExpected = 0;
  const breakdownMustExist: () => PaymentBreakdown = () => {
    if (authoritativeBreakdown == null) {
      throw new AppError(
        'Internal initialization state error — locked payment breakdown was not computed. Please try again.',
        500,
      );
    }
    return authoritativeBreakdown;
  };
  txRow = await prisma.$transaction(async (tx) => {
      if (process.env.NODE_ENV !== 'test') {
        try {
          // Acquire an InnoDB row lock for the invoice row BEFORE any status
          // reads or writes. $executeRawUnsafe with the parameter-binding
          // overload (sql string + positional bindings array) sends the id
          // through MySQL2 prepared-statement parameterization → safe.
          const boundInvoiceId: number = Number(inv.id);
          const lockRes: any = await tx.$executeRawUnsafe(
            'SELECT id FROM invoices WHERE id = ? FOR UPDATE',
            boundInvoiceId,
          );
          void lockRes;
        } catch (err: any) {
          // FAIL CLOSED.
          const msg: string = (err && typeof err.message === 'string') ? err.message : String(err);
          throw new AppError(
            `Unable to obtain database row lock for invoice ${inv.id} during payment initialization (${msg.slice(0, 120)}). Please try again.`,
            500,
          );
        }
      }
      // =======================================================================
      // E1: AUTHORITATIVE RE-READ + RECHECK + RECALCULATION UNDER LOCK.
      // All prior reads (inv.amountDue/amountPaid, pendingCount, existingPending)
      // were performed before the InnoDB row lock and may be STALE because a
      // concurrent verifyPayment / cancelInvoice / cancelTransaction could have
      // committed new state to the DB between then and now.
      // The values below are the ONLY ones used for mutation.
      // =======================================================================
      const invRelock = await tx.invoice.findUnique({
        where: { id: inv.id },
        select: {
          id: true,
          status: true,
          amountDue: true,
          amountPaid: true,
          invoiceNumber: true,
          session: true,
          semester: true,
          feeId: true,
          isActive: true,
          fee: { select: { id: true, name: true, feeCode: true, categoryId: true } },
        },
      });
      if (!invRelock) throw new AppError(i18n.errors.invoice.notFound, 404);
      if (invRelock.isActive === false) {
        throw new AppError(
          'Payment for this invoice is currently disabled. Please contact the Bursary.',
          403,
        );
      }
      if (
        invRelock.status === 'PAID' ||
        invRelock.status === 'CANCELLED' ||
        invRelock.status === 'REFUNDED' ||
        invRelock.status === 'REVERSED'
      ) {
        throw new AppError(
          `Invoice status changed to ${invRelock.status} while payment was being initialized. Please refresh and try again.`,
          409,
        );
      }
      const balanceRelock = money(Number(invRelock.amountDue) - Number(invRelock.amountPaid));
      if (balanceRelock <= 0) throw new AppError(i18n.errors.invoice.alreadyPaid, 409);

      // E1 (continued): RECHECK unresolved pending attempts UNDER LOCK.
      // A concurrent initiatePayment on the same (student, invoice) that raced
      // through the pre-lock pending-ceiling check (because neither had
      // written a PENDING row yet) is now serialized here by the FOR UPDATE
      // lock — whichever transaction commits second will see the first
      // transaction's PENDING row in this re-count and block appropriately.
      const FIVE_MINUTES_MS_RECHECK = 5 * 60 * 1000;
      const MAX_UNRESOLVED_PER_INVOICE_RECHECK = 2;
      const UNRESOLVED_RECHECK: TransactionStatus[] = [TransactionStatus.PENDING, TransactionStatus.PROCESSING];
      const [pendingRelock, pendingCountRelock] = await Promise.all([
        tx.transaction.findFirst({
          where: {
            invoiceId: inv.id,
            status: { in: UNRESOLVED_RECHECK },
            userId: studentId,
          },
          orderBy: { createdAt: 'desc' },
          select: { id: true, createdAt: true, status: true, gateway: true, alatpayFinalTransactionId: true },
        }),
        tx.transaction.count({
          where: {
            invoiceId: inv.id,
            status: { in: UNRESOLVED_RECHECK },
            userId: studentId,
          },
        }),
      ]);
      if (pendingCountRelock >= MAX_UNRESOLVED_PER_INVOICE_RECHECK) {
        throw new AppError(
          'Multiple previous payment attempts are still awaiting confirmation for this invoice. Please wait for reconciliation, verify any existing attempt using its reference, or contact support before starting another payment.',
          409,
        );
      }
      if (pendingRelock) {
        const createdAtRelock = pendingRelock.createdAt.getTime();
        const nowRelock = Date.now();
        const ageMsRelock = nowRelock - createdAtRelock;
        const pendingGatewayRelock = (pendingRelock as any).gateway as string | null;
        // UNKNOWN != FAILED safeguard: NEVER terminalize from age alone.
        // Strictly reuse classifyPendingForRetry so behavior is identical to
        // the pre-lock policy path but we block here under lock.
        const hasTrustedAlatpayFinalUuidRelock = isAlatpayUuid((pendingRelock as any).alatpayFinalTransactionId);
        if (ageMsRelock < FIVE_MINUTES_MS_RECHECK) {
          throw new AppError(
            'Payment already in progress. Please wait 5 minutes before retrying or check status.',
            425,
          );
        }
        const policyRelock = classifyPendingForRetry(pendingGatewayRelock, activeGateway, hasTrustedAlatpayFinalUuidRelock);
        if (policyRelock.blockInitiation) {
          const isAlatpayRelock = pendingGatewayRelock === PaymentGateway.ALATPAY;
          const isPaystackRelock = pendingGatewayRelock === PaymentGateway.PAYSTACK;
          const gwLabelRelock =
            isAlatpayRelock ? 'ALATPay' : isPaystackRelock ? 'Paystack' : 'an earlier';
          const finalUuidHintRelock =
            isAlatpayRelock && hasTrustedAlatpayFinalUuidRelock
              ? ' (its final provider transaction identifier has been captured; use the Check Status / Re-verify action on this payment to obtain an authoritative result.)'
              : isAlatpayRelock
                ? ' (the final provider transaction identifier is not yet recorded locally; confirmation is still pending.)'
                : '';
          throw new AppError(
            `A ${gwLabelRelock} payment attempt from ${Math.round(ageMsRelock / 60000)} minutes ago is still awaiting confirmation and has not been authoritatively settled. Please verify that attempt using its transaction reference${finalUuidHintRelock}, or contact support. Another payment will not be started automatically.`,
            409,
          );
        }
      }

      // E1 (continued): AUTHORITATIVE PAYABLE + BREAKDOWN RECALCULATION.
      // payable, partial amount clamp, service charge, gateway fee and
      // expectedAmount are ALL recomputed here from balanceRelock (obtained
      // under FOR UPDATE lock) instead of the stale pre-lock `balance`.
      let payableRelock = balanceRelock;
      if (payload.partialAmount !== undefined && payload.partialAmount !== null) {
        const pa = money(Number(payload.partialAmount));
        if (pa <= 0) throw new AppError(i18n.errors.payment.invalidPartialAmount, 400);
        payableRelock = pa > balanceRelock ? balanceRelock : pa;
      }
      const breakdownRelock = computePaymentBreakdown(payableRelock);
      const expectedAmountRelock = breakdownRelock.totalAmount;
      // Stash outside $transaction so the provider.initialize call (below)
      // and response body (below) can use authoritative locked values instead
      // of any stale pre-lock computation.
      authoritativePayable = payableRelock;
      authoritativeBreakdown = breakdownRelock;
      authoritativeExpected = expectedAmountRelock;

      return await tx.transaction.create({
      data: {
        reference: paymentRef,
        userId: studentId,
        invoiceId: inv.id,
        type: TransactionType.FEE_PAYMENT,
        gateway: activeGateway,
        status: TransactionStatus.PENDING,
        expectedAmount: expectedAmountRelock,
        amount: 0,
        description: `${invRelock.fee?.name ?? 'Fee payment'} — ${invRelock.session ?? ''} ${invRelock.semester ?? ''}`.trim(),
        metadata: {
          invoiceNumber: invRelock.invoiceNumber,
          fee: {
            id: invRelock.feeId,
            name: invRelock.fee?.name ?? null,
            feeCode: invRelock.fee?.feeCode ?? null,
            categoryId: invRelock.fee?.categoryId ?? null,
          },
          student: {
            id: studentId,
            name: `${user.firstName ?? ''} ${user.lastName ?? ''}`.trim(),
            matricNumber: user.matricNumber ?? null,
          },
          session: invRelock.session ?? null,
          semester: invRelock.semester ?? null,
          amount: {
            base: breakdownRelock.baseAmount,
            serviceCharge: breakdownRelock.serviceCharge,
            gatewayFee: breakdownRelock.gatewayFee,
            total: breakdownRelock.totalAmount,
            serviceChargeMode: breakdownRelock.serviceChargeMode,
            gatewayFeeMode: breakdownRelock.gatewayFeeMode,
          },
        } as Prisma.InputJsonValue,
      },
    });
  });

    try {
      // 7. Initialize through the pre-resolved provider — use the authoritative
      // locked breakdown computed INSIDE prisma.$transaction (NOT any stale
      // pre-lock breakdown).
      const lockedBreakdown = breakdownMustExist();
      const callback = `${process.env.FRONTEND_BASE_URL ?? 'http://localhost:5174'}/student/payments/callback/${paymentRef}`;
      const init = await provider.initialize(customerEmail, lockedBreakdown.baseAmount, {
        firstName: user.firstName ?? 'Student',
        lastName: user.lastName ?? 'Student',
        phone: undefined,
        reference: paymentRef,
        callbackUrl: callback,
        feePurpose: 'INVOICE_PAYMENT',
        metadata: {
          student_id: studentId,
          invoice_id: inv.invoiceNumber,
          fee_id: inv.feeId,
          academic_session: inv.session ?? undefined,
          fee_name: inv.fee?.name ?? undefined,
          transaction_id: txRow.id,
          idempotency_key: (payload as any).idempotencyKey ?? undefined,
        },
      });

      // 8. Update Transaction row with provider ref + channel columns
      //    (gateway was already written on initial create, so we update it here
      //     too purely for idempotent defensive clarity — it would be the same value.)
      const gatewayRef = init.providerReference ?? paymentRef;
      const gatewayChannel = (init.channelsUsed?.[0] as any) ?? null;
      const gatewayData: Record<string, any> = {
        gateway: activeGateway,
      };
      if (activeGateway === PaymentGateway.PAYSTACK) {
        (gatewayData as any).paystackReference = gatewayRef;
        (gatewayData as any).paystackChannel = gatewayChannel;
        const existingMeta =
          txRow.metadata && typeof txRow.metadata === 'object'
            ? (txRow.metadata as Record<string, any>)
            : {};
        (gatewayData as any).metadata = {
          ...existingMeta,
          paystack: {
            access_code: init?.access_code ?? null,
            authorization_url: init?.checkoutUrl ?? init?.authorization_url ?? null,
            paystack_reference: gatewayRef,
            channels_used: init?.channelsUsed ?? null,
          },
        } as Prisma.InputJsonValue;
      } else {
        const orderReference = init?.orderReference ?? `WEMA-${paymentRef}`;
        const initPaymentRef = init?.initPaymentReference ?? gatewayRef;
        (gatewayData as any).alatpayReference = gatewayRef;
        (gatewayData as any).alatpaySessionId = init?.sessionId ?? null;
        (gatewayData as any).alatpayOrderReference = orderReference;
        (gatewayData as any).alatpayInitPaymentReference = initPaymentRef;
        if (init?.checkoutUrl) {
          (gatewayData as any).alatpayCheckoutUrl = init.checkoutUrl;
        }
        const existingMeta =
          txRow.metadata && typeof txRow.metadata === 'object'
            ? (txRow.metadata as Record<string, any>)
            : {};
        (gatewayData as any).metadata = {
          ...existingMeta,
          alatpay: {
            checkout_url: init?.checkoutUrl ?? null,
            session_id: init?.sessionId ?? null,
            order_reference: orderReference,
            init_payment_reference: initPaymentRef,
            provider_reference: gatewayRef,
            channels_used: init?.channelsUsed ?? null,
          },
          gatewayMeta: {
            name: activeGateway,
            checkout_url: init?.checkoutUrl ?? null,
            providerReference: gatewayRef,
            channel: gatewayChannel,
          },
        } as Prisma.InputJsonValue;
      }

      await prisma.transaction.update({
        where: { id: txRow.id },
        data: gatewayData,
      });

      writeAudit(req, {
        action: i18n.auditActions.paymentInitiated,
        entityType: 'TRANSACTION',
        entityId: txRow.id,
        newValue: {
          id: txRow.id,
          reference: paymentRef,
          invoiceId: inv.id,
          baseAmount: lockedBreakdown.baseAmount,
          expectedAmount: lockedBreakdown.totalAmount,
          gateway: activeGateway,
        },
        details: { studentId, invoiceNumber: inv.invoiceNumber },
      });

      const base: {
        authorization_url: string | null;
        checkout_url: string | null;
        access_code: string | null;
        payment_reference: string;
        expected_amount: number;
        fee_breakdown: PaymentBreakdown;
        gateway: PaymentGateway;
        gateway_label: string;
        checkout_popup_mode?: 'alatpay_native_modal_v1';
        alatpay_public_checkout?: any;
        alatpay_refs?: any;
      } = {
        authorization_url: init?.checkoutUrl ?? init?.authorization_url ?? null,
        checkout_url: init?.checkoutUrl ?? init?.authorization_url ?? null,
        access_code: init?.access_code ?? init?.sessionId ?? null,
        payment_reference: paymentRef,
        expected_amount: authoritativeExpected,
        fee_breakdown: lockedBreakdown,
        gateway: activeGateway,
        gateway_label: gatewayLabel(activeGateway, gatewayChannel),
      };
      if (
        activeGateway === PaymentGateway.ALATPAY &&
        init &&
        typeof init === 'object' &&
        (init as any).alatpayPublicCheckout &&
        process.env.ALATPAY_USE_POPUP_CHECKOUT === 'true'
      ) {
        const alatpayPublicCheckout = (init as any).alatpayPublicCheckout;
        base.checkout_popup_mode = 'alatpay_native_modal_v1';
        base.alatpay_public_checkout = alatpayPublicCheckout;
        base.alatpay_refs = {
          order_reference: (init as any).orderReference ?? null,
          init_payment_reference: (init as any).initPaymentReference ?? null,
        };
      }
      return base;
    } catch (err) {
      // -----------------------------------------------------------------------
      // Ambiguous provider initialization exception classification:
      // TODAY's provider abstraction does NOT reliably distinguish explicit
      // authoritative provider rejection from transport/system failure.
      // (ALATPAY all errors -> AppError(msg, 502); PAYSTACK all errors ->
      //  AppError(msg, 500/400/401/404); no HTTP 402 DECLINED semantic / typed
      //  rejection subtype in either abstraction.)
      // THEREFORE fail closed: DB row status remains PENDING.
      //   underpaidReason is financially semantic and reserved for actual
      //     underpayments in verifyPayment; it is NOT used for initialization
      //     diagnostics.
      //   Diagnostics are kept ONLY in (a) metadata (strict safe shape,
      //     genuinely redacted, no raw exception object) and
      //     (b) a controlled description prefix.
      //   Audit action = PAYMENT_INITIATION_UNCERTAIN (non-terminal), never
      //     PAYMENT_FAILED (terminal).
      // -----------------------------------------------------------------------
      const diag = safeDiagnosticFromError(err, activeGateway);
      if (txRow && txRow.id != null) {
        try {
          const existingMeta =
            txRow.metadata && typeof txRow.metadata === 'object'
              ? (txRow.metadata as Record<string, any>)
              : {};
          const updatedMeta: Record<string, any> = {
            ...existingMeta,
            initiateTransportFailed: {
              at: diag.at,
              provider: diag.provider,
              errorClass: diag.errorClass,
              httpCode: diag.httpCode,
              safeCode: diag.safeCode,
              sanitizedMessage: diag.sanitizedMessage,
            },
          };
          await prisma.transaction.update({
            where: { id: txRow.id },
            data: {
              gateway: activeGateway,
              description: `[provider-init-failed ambiguous, status preserved PENDING] ${diag.sanitizedMessage}`,
              metadata: updatedMeta as Prisma.InputJsonValue,
            },
          });
        } catch (persistErr) {
          console.warn('[initiatePayment:catch] best-effort persist failure (ignored, will propagate original error instead):', (persistErr as Error)?.message);
        }
        try {
          writeAudit(req, {
            action: i18n.auditActions.paymentInitiationUncertain,
            entityType: 'TRANSACTION',
            entityId: txRow.id,
            oldValue: { status: 'PENDING' },
            newValue: {
              gateway: activeGateway,
              status: 'PENDING (initiate ambiguous; not authoritative terminal)',
              diagnostic: {
                errorClass: diag.errorClass,
                httpCode: diag.httpCode,
                safeCode: diag.safeCode,
                sanitizedMessage: diag.sanitizedMessage,
              },
            },
          });
        } catch (auditErr) {
          console.warn('[initiatePayment:catch] audit write failed (ignored):', (auditErr as Error)?.message);
        }
      }
      throw err;
    }
    } finally {
      if (!dedupeLockReleased) {
        dedupeLockReleased = true;
        try { await releaseInitiateDedupeLock(studentId, inv.id, dedupeLockToken); } catch { /* best-effort */ }
      }
      if (!opLockReleased) {
        opLockReleased = true;
        try {
          await releaseInvoiceOperationLockByToken(inv.id, invOpLockToken, {
            acquiredAtMs: invOpLock.ok ? invOpLock.acquiredAtMs : undefined,
            ttlMs: invOpLock.ok ? invOpLock.ttlMs : undefined,
            opName: 'initiatePayment',
          });
        } catch (err) {
          // If safe CAS-token release fails, we MUST NOT perform an ownerless
          // delete of the lock because another caller may have legitimately
          // re-acquired it after our TTL expired. Instead log and allow TTL
          // to auto-expire. This preserves the invariant that a delayed
          // releaser never removes a new owner's lock.
          console.warn(
            '[payment.ts:initiatePayment] Safe CAS release invoice lock failed for invId='
              + String(inv.id)
              + '; allowing TTL auto-expiry (ownerless release intentionally skipped). Details: '
              + String((err as Error)?.message ?? err).slice(0, 160),
          );
        }
      }
    }
  }

  static async locateAlatpayTransactionFromWebhook(input: {
    transaction_id_from_metadata?: number | string | null;
    bells_payment_reference?: string | null;
    order_reference?: string | null;
    init_payment_reference?: string | null;
    session_id?: string | null;
    final_transaction_id?: string | null;
  }): Promise<{ id: number; reference: string; gateway: PaymentGateway } | { ambiguity: true; diagnostic: string } | { notFound: true; diagnostic: string }> {
    const {
      transaction_id_from_metadata: metaTxId,
      bells_payment_reference: bellsRef,
      order_reference: orderRef,
      init_payment_reference: initRef,
      session_id: sessionId,
      final_transaction_id: finalTxId,
    } = input;

    const numericTxId =
      metaTxId !== undefined && metaTxId !== null && metaTxId !== '' && Number.isFinite(Number(metaTxId))
        ? Number(metaTxId)
        : undefined;

    // Priority A: internal transaction_id from metadata (strongest)
    if (numericTxId) {
      const row = await prisma.transaction.findUnique({
        where: { id: numericTxId },
        select: { id: true, reference: true, gateway: true, alatpayOrderReference: true, alatpayInitPaymentReference: true, alatpayFinalTransactionId: true, alatpaySessionId: true },
      });
      if (row) {
        if (row.gateway !== PaymentGateway.ALATPAY) {
          return { notFound: true, diagnostic: `metadata tx #${numericTxId} gateway=${row.gateway} not ALATPAY` };
        }
        const failures: string[] = [];
        if (!!bellsRef && typeof bellsRef === 'string' && row.reference !== bellsRef) {
          failures.push(`bells_reference webhook=${bellsRef} stored=${row.reference}`);
        }
        if (!!orderRef && typeof orderRef === 'string' && !!row.alatpayOrderReference && row.alatpayOrderReference !== orderRef) {
          failures.push(`order_reference webhook=${orderRef} stored=${row.alatpayOrderReference}`);
        }
        if (!!initRef && typeof initRef === 'string' && !!row.alatpayInitPaymentReference && row.alatpayInitPaymentReference !== initRef) {
          failures.push(`init_payment_reference webhook=${initRef} stored=${row.alatpayInitPaymentReference}`);
        }
        if (!!sessionId && typeof sessionId === 'string' && !!row.alatpaySessionId && row.alatpaySessionId !== sessionId) {
          failures.push(`session_id webhook=${sessionId} stored=${row.alatpaySessionId}`);
        }
        if (!!finalTxId && typeof finalTxId === 'string' && !!row.alatpayFinalTransactionId && row.alatpayFinalTransactionId !== finalTxId) {
          failures.push(`final_transaction_id webhook=${finalTxId} stored=${row.alatpayFinalTransactionId}`);
        }
        if (failures.length === 0) return { id: row.id, reference: row.reference, gateway: row.gateway };
        return {
          notFound: true,
          diagnostic: `metadata tx #${numericTxId} contradictory breadcrumbs: ${failures.join(' | ')}`,
        } as { notFound: true; diagnostic: string };
      }
    }

    // Priority B: Bells internal reference (PAY-XXXX)
    if (bellsRef && typeof bellsRef === 'string') {
      const rows = await prisma.transaction.findMany({
        where: { reference: bellsRef, gateway: PaymentGateway.ALATPAY },
        select: { id: true, reference: true, gateway: true },
        orderBy: [{ updatedAt: 'desc' }],
        take: 5,
      });
      if (rows.length === 1) return { id: rows[0].id, reference: rows[0].reference, gateway: rows[0].gateway };
      if (rows.length > 1) return { ambiguity: true, diagnostic: `multiple matches for Bells reference ${bellsRef} (${rows.length})` };
    }

    // Priority C: stored init/session/order reference
    const tierCClauses: Prisma.TransactionWhereInput[] = [];
    if (orderRef) tierCClauses.push({ alatpayOrderReference: orderRef });
    if (initRef) tierCClauses.push({ alatpayInitPaymentReference: initRef });
    if (sessionId) tierCClauses.push({ alatpaySessionId: sessionId });
    if (orderRef) tierCClauses.push({ alatpayReference: orderRef });
    if (initRef) tierCClauses.push({ alatpayReference: initRef });
    if (tierCClauses.length > 0) {
      const rows = await prisma.transaction.findMany({
        where: { AND: [{ gateway: PaymentGateway.ALATPAY }, { OR: tierCClauses }] },
        select: { id: true, reference: true, gateway: true },
        orderBy: [{ updatedAt: 'desc' }],
        take: 10,
      });
      if (rows.length === 1) return { id: rows[0].id, reference: rows[0].reference, gateway: rows[0].gateway };
      if (rows.length > 1) return { ambiguity: true, diagnostic: `ambiguous tier C matches order/init/session (${rows.length})` };
    }

    // Priority D: final provider transaction UUID if already known
    if (finalTxId) {
      const rows = await prisma.transaction.findMany({
        where: {
          AND: [
            { gateway: PaymentGateway.ALATPAY },
            {
              OR: [
                { alatpayFinalTransactionId: finalTxId },
                { alatpayReference: finalTxId },
              ],
            },
          ],
        },
        select: { id: true, reference: true, gateway: true },
        orderBy: [{ updatedAt: 'desc' }],
        take: 10,
      });
      if (rows.length === 1) return { id: rows[0].id, reference: rows[0].reference, gateway: rows[0].gateway };
      if (rows.length > 1) return { ambiguity: true, diagnostic: `ambiguous tier D matches for finalTxId ${finalTxId} (${rows.length})` };
    }

    return { notFound: true, diagnostic: 'no Bells transaction matched any correlation tier (A->B->C->D)' };
  }

  private static pickAlatpayBestMatch<T extends { id: number; status: any; updatedAt: any; alatpayReference?: string | null }>(
    rows: T[],
    lookupRef: string
  ): T | null {
    if (!rows || rows.length === 0) return null;
    const scoreStatus = (s: any): number => {
      if (s === TransactionStatus.SUCCESS) return 20000000;
      if (s === TransactionStatus.PENDING) return 10000000;
      return 0;
    };
    const sorted = [...rows].sort((a, b) => {
      const tA = a.updatedAt ? new Date(a.updatedAt as any).getTime() : 0;
      const tB = b.updatedAt ? new Date(b.updatedAt as any).getTime() : 0;
      if (tB !== tA) return tB - tA;
      const sA = scoreStatus(a.status);
      const sB = scoreStatus(b.status);
      if (sA !== sB) return sB - sA;
      return 0;
    });
    if (sorted.length > 1 && lookupRef) {
      const top = sorted[0];
      const topUpdatedAt = top.updatedAt ? new Date(top.updatedAt as any).getTime() : 0;
      const topStatusScore = scoreStatus(top.status);
      const tied = sorted.filter(r => {
        const u = r.updatedAt ? new Date(r.updatedAt as any).getTime() : 0;
        const s = scoreStatus(r.status);
        return u === topUpdatedAt && s === topStatusScore;
      });
      if (tied.length > 1) {
        const ids = tied.map(t => t.id);
        const refs = tied
          .map(t => (t as any).alatpayReference || (t as any).paystackReference || (t as any).reference || '')
          .filter(Boolean);
        console.error(JSON.stringify({
          level: 'error',
          msg: 'Duplicate ALATPAY transaction matches for lookup ref — tie-break chose first.',
          lookupRef: lookupRef,
          duplicateCount: tied.length,
          duplicateIds: ids,
          duplicateReferences: refs,
          pickedId: tied[0].id,
          at: new Date().toISOString(),
        }, null, 2));
      }
    }
    return sorted[0];
  }

  // -----------------------------------------------------------------------
  // Verify payment — called both by GET /student/payments/verify/:ref AND
  // by the Paystack / ALAT Pay webhook handler. Idempotent (safe to call twice).
  // -----------------------------------------------------------------------
  static async verifyPayment(paystackOrPaymentRef: string, opts: VerifyPaymentOptions = {}) {
    const ref = paystackOrPaymentRef;
    if (!opts.expectedTransactionId && (!ref || !String(ref).trim())) {
      throw new AppError(i18n.errors.paystack.verifyFailed, 400);
    }

    // 0. Determine which provider + gateway this tx uses — pre-fetch the row
    const lookupWhere: Prisma.TransactionWhereInput = opts.expectedTransactionId
      ? { id: Number(opts.expectedTransactionId) }
      : {
          OR: [
            { reference: ref },
            { paystackReference: ref },
            { alatpayReference: ref },
            { alatpayOrderReference: ref },
            { alatpayInitPaymentReference: ref },
            { alatpayFinalTransactionId: ref },
          ],
        };
    const preRows = await prisma.transaction.findMany({
      where: lookupWhere,
      orderBy: [{ updatedAt: 'desc' }],
      select: {
        id: true, gateway: true, reference: true, paystackReference: true, alatpayReference: true,
        alatpayOrderReference: true, alatpayInitPaymentReference: true, alatpayFinalTransactionId: true,
        alatpayCheckoutUrl: true, alatpaySessionId: true, metadata: true, status: true, updatedAt: true,
        expectedAmount: true, amount: true,
      },
    });
    const preTx = PaymentService.pickAlatpayBestMatch(preRows, ref);
    if (!preTx) throw new AppError(i18n.errors.payment.transactionNotFound, 404);
    const txGateway: PaymentGateway = preTx.gateway ?? PaymentGateway.ALATPAY;
    const normalizationExpectedNaira = money(Number(preTx.expectedAmount ?? 0));
    const normalizationExpectedKobo = Math.round(normalizationExpectedNaira * 100);
    const provider = getPaymentProvider(txGateway);
    // Pass the correct-looking ref to the provider:
    // Split lookup ref vs provider verify ref. Explicit override wins.
    let providerRefToVerify: string;
    if (opts.providerReference && String(opts.providerReference).trim()) {
      providerRefToVerify = String(opts.providerReference).trim();
    } else if (txGateway === PaymentGateway.PAYSTACK) {
      providerRefToVerify = preTx.paystackReference ?? preTx.reference ?? ref;
    } else {
      providerRefToVerify =
        preTx.alatpayFinalTransactionId ??
        preTx.alatpayReference ??
        preTx.alatpayInitPaymentReference ??
        preTx.reference ??
        ref;
    }

    // 1. Call provider verify (transport exceptions classified separately).
    let verifyResult: any = null;
    let providerTransportThrew = false;
    let providerRawStatus: unknown = '';
    try {
      verifyResult = await provider.verify(providerRefToVerify);
      providerRawStatus = verifyResult?.providerStatus ?? (verifyResult as any)?.status ?? '';
    } catch {
      providerTransportThrew = true;
    }
    const classify = classifyProviderVerify(
      providerTransportThrew ? '__transport_exception__' : (verifyResult?.providerStatus ?? (verifyResult as any)?.status ?? ''),
      { error: providerTransportThrew },
    );
    const providerRef = verifyResult ? String(verifyResult.providerReference ?? providerRefToVerify) : providerRefToVerify;
    let paidMinor = verifyResult ? Number(verifyResult.paidAmountMinor) : 0;
    let paidNaira = verifyResult ? Number(verifyResult.paidAmountNaira) : 0;
    const channel = verifyResult?.channel;
    const paidAt = verifyResult?.paidAt ?? new Date();
    const providerStatus = classify.normalizedRaw;
    const rawPayload = verifyResult?.raw ?? {};
    void verifyResult;

    // ============================================================
    // 1a. ALATPay gross-vs-fee normalization (customer-borne fee).
    //     Normalization is ONLY applied when ONE of these equations
    //     matches within the standard 1-kobo tolerance:
    //       a) providerGrossAmountNaira == expectedAmount
    //       b) providerGrossAmountNaira - providerFeeAmountNaira == expectedAmount
    //     If case (b) matches: effective paid amount = gross - fee, so the
    //     ₦0.75 customer surcharge does NOT create an overpaid state and
    //     is NOT treated as a university GATEWAY_FEE_EXPENSE. The raw
    //     gross/fee values remain preserved separately inside metadata
    //     for audit (metadata.alatpay.gross_amount_naira + fee_amount).
    //     Otherwise (no equation match) we keep the provider raw amount
    //     and let the existing underpaid/overpaid fail-closed path run.
    // ============================================================
    type AlatpayNormalization = {
      kind: 'exact' | 'gross_minus_fee' | 'none';
      grossNaira: number;
      feeNaira: number;
      grossMinor: number;
      feeMinor: number;
    };
    let alatpayNormalization: AlatpayNormalization | null = null;
    if (
      txGateway === PaymentGateway.ALATPAY &&
      verifyResult != null &&
      typeof verifyResult === 'object' &&
      Number.isFinite(Number(verifyResult.providerGrossAmountNaira))
    ) {
      const grossNaira = money(Number(verifyResult.providerGrossAmountNaira));
      const feeNaira = money(Number((verifyResult as any).providerFeeAmountNaira ?? 0));
      const grossMinor = Math.round(grossNaira * 100);
      const feeMinor = Math.round(feeNaira * 100);
      // NOTE: we compare against normalizationExpectedKobo computed from
      // preTx.expectedAmount so normalization is deterministic and does
      // not require later assignment of outerExpectedKobo.
      const grossMatchesExpected = Math.abs(grossMinor - normalizationExpectedKobo) <= 1;
      const grossMinusFeeMinor = grossMinor - feeMinor;
      const grossMinusFeeMatches = Math.abs(grossMinusFeeMinor - normalizationExpectedKobo) <= 1;
      if (grossMatchesExpected) {
        // Do not subtract fee when gross already matches expected (test case #2).
        alatpayNormalization = { kind: 'exact', grossNaira, feeNaira, grossMinor, feeMinor };
        paidMinor = grossMinor;
        paidNaira = grossNaira;
      } else if (grossMinusFeeMatches && feeMinor >= 0) {
        // Legitimate customer-borne fee scenario (test case #1).
        alatpayNormalization = { kind: 'gross_minus_fee', grossNaira, feeNaira, grossMinor, feeMinor };
        const effectiveMinor = grossMinor - feeMinor;
        paidMinor = effectiveMinor;
        paidNaira = money(effectiveMinor / 100);
      } else {
        alatpayNormalization = { kind: 'none', grossNaira, feeNaira, grossMinor, feeMinor };
      }
    }

    // 1b. Handle provider-specific metadata reads (paystack still may pass transaction_id via metadata)
    let transactionId: number | undefined;
    if (txGateway === PaymentGateway.PAYSTACK) {
      const md = readPaystackMetadata(rawPayload.metadata);
      transactionId = md.raw?.transaction_id ? Number(md.raw.transaction_id) : undefined;
    } else {
      const customerMeta = rawPayload.Customer?.Metadata ?? rawPayload.customer?.metadata ?? null;
      if (customerMeta && typeof customerMeta === 'string') {
        try {
          const parsed = JSON.parse(customerMeta);
          if (parsed && Number.isFinite(Number(parsed.transaction_id))) {
            transactionId = Number(parsed.transaction_id);
          }
        } catch {
          /* ignore */
        }
      } else if (customerMeta && typeof customerMeta === 'object' && Number.isFinite(Number((customerMeta as any).transaction_id))) {
        transactionId = Number((customerMeta as any).transaction_id);
      }
    }

    // 2. Find pending transaction (by paymentRef OR providerRef OR id).
    const explicitTxId = opts.expectedTransactionId && Number.isFinite(Number(opts.expectedTransactionId))
      ? Number(opts.expectedTransactionId)
      : (transactionId && Number.isFinite(transactionId) ? transactionId : undefined);
    const txWhere: Prisma.TransactionWhereInput = explicitTxId
      ? { id: explicitTxId }
      : {
          OR: [
            { reference: ref },
            { reference: providerRef },
            { paystackReference: ref },
            { paystackReference: providerRef },
            { alatpayReference: ref },
            { alatpayReference: providerRef },
            { alatpayOrderReference: ref },
            { alatpayOrderReference: providerRef },
            { alatpayInitPaymentReference: ref },
            { alatpayInitPaymentReference: providerRef },
            { alatpayFinalTransactionId: ref },
            { alatpayFinalTransactionId: providerRef },
          ],
        };
    const initialRows: any[] = await prisma.transaction.findMany({
      where: txWhere,
      orderBy: [{ updatedAt: 'desc' }],
      select: {
        id: true, reference: true, status: true, userId: true, invoiceId: true,
        expectedAmount: true, amount: true, metadata: true, gateway: true,
        paystackReference: true, alatpayReference: true, updatedAt: true,
        alatpayOrderReference: true, alatpayInitPaymentReference: true, alatpayFinalTransactionId: true,
        alatpayCheckoutUrl: true, alatpaySessionId: true,
        user: { select: { id: true, email: true, firstName: true, lastName: true, matricNumber: true, role: true } },
      },
    });
    const initialTx: any = PaymentService.pickAlatpayBestMatch(initialRows, ref);
    if (!initialTx) throw new AppError(i18n.errors.payment.transactionNotFound, 404);
    if (opts.assertStudentId !== undefined && Number(initialTx.userId) !== Number(opts.assertStudentId)) {
      throw new AppError(i18n.errors.payment.notYourPayment, 404);
    }
    if (initialTx.user?.role !== Role.STUDENT) throw new AppError(i18n.errors.auth.notPermitted, 403);

    // Hoist expected amount values so post-commit hooks (B4.1/B5.1) can reference
    // them without relying on $transaction-inner declarations.
    const outerExpectedNaira = money(Number(initialTx.expectedAmount ?? 0));
    const outerExpectedKobo = kobo.fromNaira(outerExpectedNaira);

    // ---------------------------------------------------------------------
    // 3. Atomic $transaction: everything after this is idempotent/race-safe.
    // ---------------------------------------------------------------------
    const result = await prisma.$transaction(async (tx) => {
      const originalStatusFromInitialTx: TransactionStatus = (initialTx.status as TransactionStatus) ?? TransactionStatus.PENDING;

      // 3a. Lock transaction row (FOR UPDATE emulation: updateMany WHERE status=PENDING
      //     with set status = PROCESSING; if 0 rows changed the tx is already done).
      const pendingUpdate = await tx.transaction.updateMany({
        where: { id: initialTx.id, status: TransactionStatus.PENDING },
        data: { status: TransactionStatus.PROCESSING },
      });
      const alreadyProcessed = pendingUpdate.count === 0;

      // 3b. Reload latest row
      const latest: any = await tx.transaction.findUnique({
        where: { id: initialTx.id },
        select: {
          id: true, reference: true, status: true, userId: true, invoiceId: true,
          expectedAmount: true, amount: true, metadata: true, gateway: true,
          alatpayOrderReference: true, alatpayInitPaymentReference: true, alatpayFinalTransactionId: true,
          alatpayCheckoutUrl: true, alatpaySessionId: true,
          invoice: {
            select: {
              id: true, invoiceNumber: true, amountDue: true, amountPaid: true, status: true,
              session: true, semester: true, studentId: true,
              fee: { select: { id: true, name: true, feeCode: true } },
            },
          },
          user: { select: { id: true, email: true, firstName: true, lastName: true, matricNumber: true } },
        },
      });
      if (!latest) throw new AppError(i18n.errors.payment.transactionNotFound, 404);

      // FR-2: isAlreadySettled — idempotency guard for late-success propagation.
      async function isAlreadySettled(txPrisma: any, txRow: any): Promise<boolean> {
        if (!txRow) return false;
        const existingReceipt = await txPrisma.receipt.findFirst({ where: { transactionId: txRow.id } });
        if (existingReceipt) return true;
        const existingGl = await txPrisma.generalLedger.findFirst({ where: { transactionId: txRow.id } });
        if (existingGl) return true;
        return false;
      }

      // 3c. Expected amount + delta ONLY computed inside AUTH_SUCCESS branch.
      const expectedNaira = money(Number(latest.expectedAmount ?? 0));
      const expectedKobo = kobo.fromNaira(expectedNaira);
      let deltaKobo = 0;
      let underOrOver: 'UNDERPAID' | 'OVERPAID' | null = null;

      const amountBreakdown = latest.metadata?.amount ?? {};
      const baseAmount = money(Number(amountBreakdown.base ?? 0));

      void Number(amountBreakdown.serviceCharge ?? 0);
      void Number(amountBreakdown.gatewayFee ?? 0);

      // =============================================================
      // BRANCH-A: TRANSPORT_EXCEPTION — write NOTHING terminal.
      // If we flipped PENDING→PROCESSING, revert to original non-terminal status.
      // =============================================================
      if (classify.kind === 'TRANSPORT_EXCEPTION') {
        if (!alreadyProcessed) {
          const revertStatus: TransactionStatus = originalStatusFromInitialTx ?? TransactionStatus.PENDING;
          await tx.transaction.update({
            where: { id: latest.id },
            data: { status: revertStatus },
          });
        }
        const finalTx = await tx.transaction.findUnique({ where: { id: latest.id } });
        return {
          verified: false,
          status: finalTx?.status,
          amount_expected_kobo: expectedKobo,
          amount_paid_kobo: paidMinor,
          delta_kobo: 0,
          reason: `${txGateway} transport exception during verify — no terminal status written`,
        };
      }

      // =============================================================
      // BRANCH-B: NON_TERMINAL — write NOTHING terminal. Revert PROCESSING strand.
      // =============================================================
      if (classify.kind === 'NON_TERMINAL') {
        if (!alreadyProcessed) {
          const revertStatus: TransactionStatus =
            (originalStatusFromInitialTx && originalStatusFromInitialTx !== TransactionStatus.PROCESSING)
              ? originalStatusFromInitialTx
              : (classify.normalizedRaw === 'processing' ? TransactionStatus.PROCESSING : TransactionStatus.PENDING);
          await tx.transaction.update({
            where: { id: latest.id },
            data: { status: revertStatus },
          });
        }
        const finalTx = await tx.transaction.findUnique({ where: { id: latest.id } });
        return {
          verified: false,
          status: finalTx?.status,
          amount_expected_kobo: expectedKobo,
          amount_paid_kobo: paidMinor,
          delta_kobo: 0,
          reason: `${txGateway} non-terminal status: ${classify.normalizedRaw} — status preserved non-terminal`,
        };
      }

      // =============================================================
      // BRANCH-C: AUTH_FAILURE_TERMINAL — ONLY write FAILED here.
      // =============================================================
      if (classify.kind === 'AUTH_FAILURE_TERMINAL') {
        if (!alreadyProcessed) {
          const updateData: Record<string, any> = {
            status: TransactionStatus.FAILED,
            amount: paidNaira,
            underpaidReason: `${txGateway} status: ${classify.normalizedRaw}`.slice(0, 190),
          };
          if (txGateway === PaymentGateway.PAYSTACK) {
            updateData.paystackReference = providerRef;
            updateData.paystackChannel = channel;
          } else {
            updateData.alatpayReference = providerRef;
            if (isAlatpayUuid(providerRef)) {
              updateData.alatpayFinalTransactionId = providerRef;
            }
          }
          await tx.transaction.update({
            where: { id: latest.id },
            data: updateData,
          });
        }
        const finalTx = await tx.transaction.findUnique({ where: { id: latest.id } });
        await writeAudit(opts.req, {
          action: i18n.auditActions.paymentFailed,
          entityType: 'TRANSACTION',
          entityId: latest.id,
          oldValue: { status: 'PENDING' },
          newValue: { status: finalTx?.status, providerStatus: classify.normalizedRaw, paidNaira, gateway: txGateway },
        });
        return {
          verified: false,
          status: finalTx?.status,
          amount_expected_kobo: expectedKobo,
          amount_paid_kobo: paidMinor,
          delta_kobo: 0,
          reason: `${txGateway} status: ${classify.normalizedRaw}`,
        };
      }

      // =============================================================
      // BRANCH-D: AUTH_SUCCESS — proceed, NOW compute deltaKobo + UNDER/OVER branch.
      // =============================================================
      deltaKobo = Math.abs(paidMinor - expectedKobo);
      underOrOver =
        deltaKobo > 1
          ? paidMinor < expectedKobo
            ? 'UNDERPAID'
            : 'OVERPAID'
          : null;

      // --- UNDERPAID / OVERPAID SUB-BRANCH (no ledger, no receipt, ONLY inside AUTH_SUCCESS) ---
      if (underOrOver) {
        if (!alreadyProcessed) {
          const updateData: Record<string, any> = {
            status: underOrOver as any,
            amount: paidNaira,
            underpaidReason: `Amount mismatch: expected ${expectedKobo}kobo, got ${paidMinor}kobo (delta ${deltaKobo}kobo)`.slice(0, 190),
          };
          if (txGateway === PaymentGateway.PAYSTACK) {
            updateData.paystackReference = providerRef;
            updateData.paystackChannel = channel;
          } else {
            updateData.alatpayReference = providerRef;
            if (isAlatpayUuid(providerRef)) {
              updateData.alatpayFinalTransactionId = providerRef;
            }
          }
          await tx.transaction.update({
            where: { id: latest.id },
            data: updateData,
          });
        }
        const finalTx = await tx.transaction.findUnique({ where: { id: latest.id } });
        await writeAudit(opts.req, {
          action:
            underOrOver === 'UNDERPAID'
              ? i18n.auditActions.paymentUnderpaid ?? 'PAYMENT_UNDERPAID'
              : i18n.auditActions.paymentOverpaid ?? 'PAYMENT_OVERPAID',
          entityType: 'TRANSACTION',
          entityId: latest.id,
          oldValue: { status: 'PENDING', expectedKobo },
          newValue: { status: finalTx?.status, paidMinor, deltaKobo },
        });
        return {
          verified: false,
          status: finalTx?.status,
          amount_expected_kobo: expectedKobo,
          amount_paid_kobo: paidMinor,
          delta_kobo: deltaKobo,
          reason: `amount mismatch (${deltaKobo} kobo)`,
        };
      }

      // --- SUCCESS PATH (amount matches exactly within tolerance) -----------
      // FR-2 late-success propagation: do NOT discard late AUTH_SUCCESS on
      // already-processed rows unless we have already settled.
      const settled = await isAlreadySettled(tx, latest);
      const txnSuccess =
        classify.kind === 'AUTH_SUCCESS' ||
        (verifyResult && (verifyResult as any).status === TransactionStatus.SUCCESS);
      const txCancelledLocal =
        latest.status === TransactionStatus.CANCELLED &&
        latest.invoice?.status === InvoiceStatus.CANCELLED;
      const shouldContinueLateSuccess =
        classify.kind === 'AUTH_SUCCESS' && !settled && !txCancelledLocal &&
        latest.status !== TransactionStatus.SUCCESS;
      const shouldContinueCancelledLateSuccess =
        txnSuccess && latest.status === TransactionStatus.CANCELLED;
      if (
        alreadyProcessed && latest.status !== TransactionStatus.PROCESSING &&
        !shouldContinueLateSuccess &&
        !shouldContinueCancelledLateSuccess
      ) {
        const receiptRow = await tx.receipt.findFirst({ where: { transactionId: latest.id } });
        return {
          verified: true,
          status: latest.status,
          transaction: latest,
          invoice: latest.invoice,
          receipt: receiptRow ?? null,
        };
      }
      if (settled && !txCancelledLocal) {
        const receiptRow = await tx.receipt.findFirst({ where: { transactionId: latest.id } });
        return {
          verified: true,
          status: latest.status ?? TransactionStatus.SUCCESS,
          transaction: latest,
          invoice: latest.invoice,
          receipt: receiptRow ?? null,
        };
      }

      // Phase-2a (LOCAL CANCELLED tx): FR-2 late-success rule — if BOTH
      // tx.status=CANCELLED AND invoice.status=CANCELLED: preserve CANCELLED
      // status, write reconciliation exception audit, NO financial posting.
      // (We handle this BEFORE the generic tx.status=SUCCESS write so we never
      // flip a locally-CANCELLED tx to SUCCESS.)
      if (txCancelledLocal) {
        const CANCELLED_PRESERVED_STR: string = 'CANCELLED';
        const existingMetaLocal =
          latest.metadata && typeof latest.metadata === 'object'
            ? (latest.metadata as Record<string, any>)
            : {};
        const metaPreserveCancelled: Record<string, any> = {
          amount: paidNaira,
          metadata: {
            ...existingMetaLocal,
            gatewayMeta: {
              ...(existingMetaLocal.gatewayMeta ?? {}),
              verified_at: paidAt.toISOString(),
              provider_status_late: providerStatus,
              provider_ref_late: providerRef,
              paid_naira_late: paidNaira,
              cancelled_tx_preserved: true,
            },
          } as Prisma.InputJsonValue,
        };
        if (txGateway === PaymentGateway.PAYSTACK) {
          metaPreserveCancelled.paystackReference = providerRef;
        } else {
          metaPreserveCancelled.alatpayReference = providerRef;
          if (isAlatpayUuid(providerRef)) {
            metaPreserveCancelled.alatpayFinalTransactionId = providerRef;
          }
        }
        await tx.transaction.update({
          where: { id: latest.id },
          data: metaPreserveCancelled,
        });
        await tx.auditLog.create({
          data: {
            userId: (opts.req as any)?.user?.id ?? null,
            action: 'PAYMENT_SUCCESS_ON_CANCELLED_INVOICE',
            entityType: 'TRANSACTION',
            entityId: String(latest.id),
            oldValue: {
              status: CANCELLED_PRESERVED_STR,
              invoiceStatus: 'CANCELLED',
              invoiceId: latest.invoice?.id,
            } as Prisma.InputJsonValue,
            newValue: {
              status: CANCELLED_PRESERVED_STR,
              providerRef,
              paidNaira,
              txGateway,
              note: 'tx.status preserved CANCELLED (administratively cancelled local tx). Late provider SUCCESS evidence recorded in metadata only.',
            } as Prisma.InputJsonValue,
            details: {
              code: 'CANCELLED_INVOICE_LATE_SUCCESS',
              note:
                'Provider reported SUCCESS but the Bells transaction AND invoice were both already CANCELLED locally. Transaction status intentionally preserved as CANCELLED (no flip to SUCCESS); no invoice settlement/receipt/ledger posted. Requires Bursary reconciliation review.',
              invoiceId: latest.invoice?.id,
              invoiceNumber: latest.invoice?.invoiceNumber,
              transactionId: latest.id,
              reference: latest.reference,
              providerRef,
              paidAt: paidAt.toISOString(),
              paidNaira,
              txStatusPreserved: CANCELLED_PRESERVED_STR,
            } as Prisma.InputJsonValue,
            ipAddress: opts.req?.ip ?? (opts.req?.headers?.['x-forwarded-for'] as string | undefined)?.split(',')[0] ?? null,
            userAgent: opts.req?.headers?.['user-agent'] ?? null,
          },
        });
        const auditForTx = await tx.transaction.findUnique({
          where: { id: latest.id },
        });
        return {
          verified: true,
          status: CANCELLED_PRESERVED_STR,
          reportedStatus: CANCELLED_PRESERVED_STR,
          transaction: auditForTx ?? latest,
          invoice: latest.invoice,
          receipt: null,
          reconciliationException: true,
          reconciliationExceptionKind: 'CANCELLED_INVOICE_LATE_SUCCESS',
          noLedgerPosted: true,
          noReceiptIssued: true,
          noInvoiceAmountPosted: true,
        };
      }

      // 5. Mark SUCCESS — write provider-specific columns (only for non-CANCELLED-local tx)
      const existingMeta =
        latest.metadata && typeof latest.metadata === 'object'
          ? (latest.metadata as Record<string, any>)
          : {};
      const updateSuccessData: Record<string, any> = {
        status: TransactionStatus.SUCCESS,
        amount: paidNaira,
        metadata: { ...existingMeta, gatewayMeta: { ...(existingMeta.gatewayMeta ?? {}), verified_at: paidAt.toISOString() } } as Prisma.InputJsonValue,
      };
      const paystackCardType = rawPayload.authorization?.card_type ?? rawPayload.authorization?.card_brand ?? null;
      const paystackBank = rawPayload.authorization?.bank ?? null;
      if (txGateway === PaymentGateway.PAYSTACK) {
        updateSuccessData.paystackReference = providerRef;
        updateSuccessData.paystackChannel = channel;
        const existingPaystackMeta =
          existingMeta.paystack && typeof existingMeta.paystack === 'object'
            ? (existingMeta.paystack as Record<string, any>)
            : {};
        (updateSuccessData.metadata as any).paystack = {
          ...existingPaystackMeta,
          paid_at: paidAt.toISOString(),
          paid_kobo: paidMinor,
          channel,
          ip_address: rawPayload.ip_address ?? null,
          currency: rawPayload.currency ?? 'NGN',
        };
      } else {
        updateSuccessData.alatpayReference = providerRef;
        if (isAlatpayUuid(providerRef)) {
          updateSuccessData.alatpayFinalTransactionId = providerRef;
        }
        if (latest.alatpayFinalTransactionId && !updateSuccessData.alatpayFinalTransactionId) {
          updateSuccessData.alatpayFinalTransactionId = latest.alatpayFinalTransactionId;
        }
        const existingAlatMeta =
          existingMeta.alatpay && typeof existingMeta.alatpay === 'object'
            ? (existingMeta.alatpay as Record<string, any>)
            : {};
        const latestRow = latest as any;
        (updateSuccessData.metadata as any).alatpay = {
          ...existingAlatMeta,
          init_payment_reference: latestRow?.alatpayInitPaymentReference ?? latestRow?.metadata?.alatpay?.init_payment_reference ?? existingAlatMeta.init_payment_reference ?? null,
          order_reference: latestRow?.alatpayOrderReference ?? latestRow?.metadata?.alatpay?.order_reference ?? existingAlatMeta.order_reference ?? null,
          session_id: latestRow?.alatpaySessionId ?? latestRow?.metadata?.alatpay?.session_id ?? existingAlatMeta.session_id ?? null,
          checkout_url: latestRow?.alatpayCheckoutUrl ?? latestRow?.metadata?.alatpay?.checkout_url ?? existingAlatMeta.checkout_url ?? null,
          final_transaction_id: updateSuccessData.alatpayFinalTransactionId ?? providerRef ?? null,
          paid_at: paidAt.toISOString(),
          paid_minor: paidMinor,
          paid_naira: paidNaira,
          channel,
          currency: verifyResult?.currency ?? 'NGN',
          fee_amount: verifyResult?.expectedGatewayFeeNaira ?? null,
          gross_amount_naira: alatpayNormalization ? alatpayNormalization.grossNaira : null,
          provider_fee_amount_naira: alatpayNormalization ? alatpayNormalization.feeNaira : (verifyResult?.providerFeeAmountNaira ?? null),
          normalization_kind: alatpayNormalization ? alatpayNormalization.kind : null,
          provider_status: providerStatus,
        };
      }
      await tx.transaction.update({
        where: { id: latest.id },
        data: updateSuccessData,
      });

      // Phase-2b: Invoice.status=CANCELLED but tx.status != CANCELLED (e.g. tx
      // is still FAILED/UNDERPAID/PROCESSING from earlier — late provider
      // SUCCESS evidence). Write tx SUCCESS, record reconciliation exception
      // audit, NO financial posting to cancelled invoice.
      if (latest.invoice?.status === InvoiceStatus.CANCELLED) {
        await tx.auditLog.create({
          data: {
            userId: (opts.req as any)?.user?.id ?? null,
            action: 'PAYMENT_SUCCESS_ON_CANCELLED_INVOICE',
            entityType: 'TRANSACTION',
            entityId: String(latest.id),
            oldValue: {
              status: String(latest.status),
              invoiceStatus: 'CANCELLED',
              invoiceId: latest.invoice.id,
            } as Prisma.InputJsonValue,
            newValue: {
              status: TransactionStatus.SUCCESS,
              providerRef,
              paidNaira,
              txGateway,
            } as Prisma.InputJsonValue,
            details: {
              code: 'CANCELLED_INVOICE_LATE_SUCCESS',
              note:
                'Provider reported SUCCESS on an administratively CANCELLED invoice. Transaction is recorded SUCCESS for audit, but no invoice settlement/receipt/ledger is posted. Requires Bursary reconciliation review.',
              invoiceId: latest.invoice.id,
              invoiceNumber: latest.invoice.invoiceNumber,
              transactionId: latest.id,
              reference: latest.reference,
              providerRef,
              paidAt: paidAt.toISOString(),
              paidNaira,
            } as Prisma.InputJsonValue,
            ipAddress: opts.req?.ip ?? (opts.req?.headers?.['x-forwarded-for'] as string | undefined)?.split(',')[0] ?? null,
            userAgent: opts.req?.headers?.['user-agent'] ?? null,
          },
        });
        const auditForTx = await tx.transaction.findUnique({
          where: { id: latest.id },
        });
        return {
          verified: true,
          status: TransactionStatus.SUCCESS,
          transaction: auditForTx ?? latest,
          invoice: latest.invoice,
          receipt: null,
          reconciliationException: true,
          reconciliationExceptionKind: 'CANCELLED_INVOICE_LATE_SUCCESS',
          noLedgerPosted: true,
          noReceiptIssued: true,
          noInvoiceAmountPosted: true,
        };
      }

      // 6. Update invoice
      if (latest.invoice) {
        const invoiceId = latest.invoice.id;
        const before = {
          amountDue: money(Number(latest.invoice.amountDue)),
          amountPaid: money(Number(latest.invoice.amountPaid)),
          status: latest.invoice.status,
        };

        // --- LATE SUCCESS ON ALREADY-PAID INVOICE (double-credit guard) ---
        // If a different payment attempt already settled this invoice
        // (amountPaid >= amountDue OR status PAID), a second authoritative
        // provider SUCCESS represents real additional money received but must
        // NOT silently double-credit the invoice. Preserve the transaction as
        // SUCCESS for audit, record a reconciliation exception, and skip all
        // financial posting (invoice amountPaid, receipt, GL). Admin/Bursary
        // reconcile the extra funds manually.
        const invoiceAlreadySettled =
          before.amountPaid >= before.amountDue ||
          String(before.status) === InvoiceStatus.PAID;
        if (invoiceAlreadySettled) {
          await tx.auditLog.create({
            data: {
              userId: (opts.req as any)?.user?.id ?? null,
              action: 'PAYMENT_SUCCESS_ON_PAID_INVOICE',
              entityType: 'TRANSACTION',
              entityId: String(latest.id),
              oldValue: {
                status: String(latest.status),
                invoiceStatus: String(before.status),
                invoiceAmountPaid: before.amountPaid,
                invoiceAmountDue: before.amountDue,
                invoiceId,
              } as Prisma.InputJsonValue,
              newValue: {
                status: TransactionStatus.SUCCESS,
                providerRef,
                paidNaira,
                txGateway,
              } as Prisma.InputJsonValue,
              details: {
                code: 'PAID_INVOICE_LATE_SUCCESS',
                note:
                  'Provider reported SUCCESS but this invoice was already settled by a prior payment attempt. Transaction is recorded SUCCESS for audit; no invoice credit, receipt, or ledger was posted to prevent double-crediting. The additional funds require Bursary reconciliation.',
                invoiceId,
                invoiceNumber: latest.invoice.invoiceNumber,
                transactionId: latest.id,
                reference: latest.reference,
                providerRef,
                paidAt: paidAt.toISOString(),
                paidNaira,
              } as Prisma.InputJsonValue,
              ipAddress: opts.req?.ip ?? (opts.req?.headers?.['x-forwarded-for'] as string | undefined)?.split(',')[0] ?? null,
              userAgent: opts.req?.headers?.['user-agent'] ?? null,
            },
          });
          const auditForTx = await tx.transaction.findUnique({
            where: { id: latest.id },
          });
          return {
            verified: true,
            status: TransactionStatus.SUCCESS,
            transaction: auditForTx ?? latest,
            invoice: latest.invoice,
            receipt: null,
            reconciliationException: true,
            reconciliationExceptionKind: 'PAID_INVOICE_LATE_SUCCESS',
            noLedgerPosted: true,
            noReceiptIssued: true,
            noInvoiceAmountPosted: true,
          };
        }

        // --- PARTIAL INVOICE LATE SUCCESS / OVER-CREDIT GUARD ---
        // If a prior payment attempt already partially credited this invoice
        // (amountPaid > 0 but < amountDue), and this new authoritative SUCCESS
        // would push amountPaid beyond amountDue, we MUST NOT over-credit.
        // remainingBalance = amountDue - amountPaid. If baseAmount >
        // remainingBalance, posting would create amountPaid > amountDue.
        // Preserve the SUCCESS tx for audit, flag reconciliation exception,
        // and skip ALL financial posting (invoice credit, receipt, GL).
        // Admin/Bursary reconcile the partial overpayment manually.
        const remainingBalance = +(before.amountDue - before.amountPaid).toFixed(2);
        if (baseAmount > remainingBalance + 0.001) {
          await tx.auditLog.create({
            data: {
              userId: (opts.req as any)?.user?.id ?? null,
              action: 'PAYMENT_SUCCESS_OVER_REMAINING_BALANCE',
              entityType: 'TRANSACTION',
              entityId: String(latest.id),
              oldValue: {
                status: String(latest.status),
                invoiceStatus: String(before.status),
                invoiceAmountPaid: before.amountPaid,
                invoiceAmountDue: before.amountDue,
                invoiceRemainingBalance: remainingBalance,
                invoiceId,
              } as Prisma.InputJsonValue,
              newValue: {
                status: TransactionStatus.SUCCESS,
                providerRef,
                paidNaira,
                baseAmount,
                txGateway,
              } as Prisma.InputJsonValue,
              details: {
                code: 'PARTIAL_INVOICE_OVERPAYMENT',
                note:
                  'Provider reported SUCCESS but this invoice was already partially paid by a prior attempt, and this payment would push amountPaid beyond amountDue. Transaction is recorded SUCCESS for audit; no invoice credit, receipt, or ledger was posted to prevent over-crediting. The overpayment requires Bursary reconciliation.',
                invoiceId,
                invoiceNumber: latest.invoice.invoiceNumber,
                transactionId: latest.id,
                reference: latest.reference,
                providerRef,
                paidAt: paidAt.toISOString(),
                paidNaira,
                baseAmount,
                invoiceAmountDue: before.amountDue,
                invoiceAmountPaid: before.amountPaid,
                invoiceRemainingBalance: remainingBalance,
                overpaymentAmount: +(baseAmount - remainingBalance).toFixed(2),
              } as Prisma.InputJsonValue,
              ipAddress: opts.req?.ip ?? (opts.req?.headers?.['x-forwarded-for'] as string | undefined)?.split(',')[0] ?? null,
              userAgent: opts.req?.headers?.['user-agent'] ?? null,
            },
          });
          const auditForTx = await tx.transaction.findUnique({
            where: { id: latest.id },
          });
          return {
            verified: true,
            status: TransactionStatus.SUCCESS,
            transaction: auditForTx ?? latest,
            invoice: latest.invoice,
            receipt: null,
            reconciliationException: true,
            reconciliationExceptionKind: 'PARTIAL_INVOICE_OVERPAYMENT',
            noLedgerPosted: true,
            noReceiptIssued: true,
            noInvoiceAmountPosted: true,
          };
        }

        const newAmountPaid = +(before.amountPaid + baseAmount).toFixed(2);
        const balanceAfter = +(before.amountDue - newAmountPaid).toFixed(2);
        let newStatus: any = latest.invoice.status;
        let newPaidAt: Date | null = (latest.invoice as any).paidAt ?? null;
        if (balanceAfter === 0) {
          newStatus = 'PAID';
          newPaidAt = (paidAt as any) ?? new Date();
        } else if (newAmountPaid > 0 && balanceAfter > 0) {
          newStatus = 'PARTIALLY_PAID';
          if (!newPaidAt) newPaidAt = (paidAt as any) ?? new Date();
        } else {
          newStatus = before.status;
        }
        const invoicePatch: any = { amountPaid: newAmountPaid, status: newStatus };
        if (newPaidAt) invoicePatch.paidAt = newPaidAt;
        await tx.invoice.update({
          where: { id: invoiceId },
          data: invoicePatch,
        });
        writeAudit(opts.req, {
          action: i18n.auditActions.invoiceGenerated, // generic invoice update event
          entityType: 'INVOICE',
          entityId: invoiceId,
          oldValue: before,
          newValue: { amountPaid: newAmountPaid, balance: balanceAfter, status: newStatus },
          details: { transactionId: latest.id },
        });

        // --- DIRECT BILL SETTLEMENT FIX (structural) ----------------------------
        // If this invoice PAID (balance=0) and there exists an ACTIVE STUDENT-target
        // FeeAssignment for (studentId, feeId) pair -> mark assignment settled
        // (isActive=false + settledAt=now) so admin direct-bill log correctly
        // reflects it was paid; this is also a safety net for catalogue filter.
        if (balanceAfter === 0 && latest.invoice.fee?.id != null && latest.invoice.studentId != null) {
          const asgUpdate = await tx.feeAssignment.updateMany({
            where: {
              assignmentType: 'STUDENT' as any,
              targetStudentId: Number(latest.invoice.studentId),
              feeId: Number(latest.invoice.fee.id),
              isActive: true,
            },
            data: {
              isActive: false,
              settledAt: new Date(),
            },
          });
          if (asgUpdate.count > 0) {
            // Best-effort audit trail (non-fatal if writeAudit fails here — receipt/
            // transaction/invoice already recorded).
            try {
              await writeAudit(opts.req, {
                action: 'DIRECT_BILL_SETTLED' as any,
                entityType: 'FEE_ASSIGNMENT',
                entityId: 0, // updateMany doesn't return IDs; details carry invoiceId/feeId/studentId
                newValue: {
                  settled: true,
                  invoiceId,
                  feeId: Number(latest.invoice.fee.id),
                  studentId: Number(latest.invoice.studentId),
                  assignmentsSettled: asgUpdate.count,
                },
                details: {
                  settlementSource: 'verifyPayment',
                  transactionId: latest.id,
                  settledAt: new Date().toISOString(),
                },
              });
            } catch {
              /* swallow audit write failures on auxiliary path */
            }
          }
        }
      }

      // 7a. YEARLY-SEQUENCED Receipt counter: RCPT/<YYYY>/00001 (resets Jan 1)
      //     Invariant: ONE successful payment transaction → AT MOST ONE receipt.
      //     An invoice may legitimately have MULTIPLE receipts when several
      //     successful transactions settle it (partial payments: e.g. ₦200k +
      //     ₦300k against a ₦500k invoice). Receipt idempotency is therefore
      //     keyed on transactionId ONLY — never on invoiceId — so a later partial
      //     payment cannot silently reuse an earlier transaction's receipt.
      //     Backed by the DB UNIQUE(receipts.transactionId) constraint.
      const existingReceiptForTx: any = await tx.receipt.findFirst({
        where: { transactionId: latest.id },
      });
      let receiptRow: any;
      let receiptNumber: string | null = null;
      const convenienceFee = money(Number((amountBreakdown as any).convenienceFee ?? 0));
      const serviceChargeRow = money(Number(amountBreakdown.serviceCharge ?? 0));
      const gatewayFeeRow = money(Number(amountBreakdown.gatewayFee ?? 0));
      const totalAmount = money(baseAmount + convenienceFee + serviceChargeRow + gatewayFeeRow);
      const invariantTxAmount = money(Number(paidNaira ?? latest.amount ?? totalAmount));
      if (Math.abs(totalAmount - invariantTxAmount) > 0.02) {
        throw new AppError(
          `Receipt totalAmount invariant failed (${totalAmount.toFixed(2)} vs tx ${invariantTxAmount.toFixed(2)})`,
          500,
        );
      }
      if (existingReceiptForTx) {
        receiptRow = existingReceiptForTx;
        receiptNumber = existingReceiptForTx.receiptNumber;
      } else {
        const fiscalYear = yearFromSession(
          (latest.invoice?.session as string | undefined | null)
          ?? (latest.metadata?.session as string | undefined | null)
          ?? (latest.user as any)?.academicSession as string | undefined | null
          ?? ''
        );
        const receiptSeq = await (tx as any).counter.upsert({
          where: { id: `receipt_seq_${fiscalYear}` },
          update: { value: { increment: 1 } },
          create: { id: `receipt_seq_${fiscalYear}`, value: 1 },
          select: { value: true },
        });
        const seqValue = Number(receiptSeq.value ?? 1);
        receiptNumber = generateReceiptReference(seqValue, fiscalYear);

        const verificationToken = generateVerificationToken();
        const qrUrl = `${process.env.APP_BASE_URL ?? 'http://localhost:3001'}/public/verify-receipt/${verificationToken}`;
        const paystackRef = txGateway === PaymentGateway.PAYSTACK ? providerRef : latest.paystackReference ?? null;
        const methodDetail = paystackCardType ? paystackCardType : paystackBank ? paystackBank : (txGateway === PaymentGateway.ALATPAY ? (channel ?? 'ALAT Pay') : channel);

        receiptRow = await tx.receipt.create({
          data: {
            receiptNumber: receiptNumber!,
            verificationToken,
            transactionId: latest.id,
            invoiceId: latest.invoiceId ?? null,
            studentId: latest.userId,
            paidAmount: baseAmount,
            convenienceFee,
            serviceCharge: serviceChargeRow,
            gatewayFee: gatewayFeeRow,
            totalAmount,
            paystackReference: paystackRef,
            paymentChannel: gatewayLabel(txGateway, channel),
            paymentMethodDetail: methodDetail,
            paidAt,
            qrCodeData: qrUrl,
          },
        });
        writeAudit(opts.req, {
          action: i18n.auditActions.receiptGenerated,
          entityType: 'RECEIPT',
          entityId: receiptRow.id,
          newValue: {
            receiptNumber,
            paidAmount: baseAmount,
            convenienceFee,
            serviceCharge: serviceChargeRow,
            gatewayFee: gatewayFeeRow,
            totalAmount,
            studentId: latest.userId,
            gateway: txGateway,
          },
          details: { transactionId: latest.id, yearlySequence: seqValue, invariantTxAmount },
        });
      } // close receipt creation else block

      // 7c. TASK H11 — DOUBLE-ENTRY GENERAL LEDGER (balanced DR = CR exactly)
      //     Event: PAYMENT_SUCCESS
      //     (1) Dr CASH_CLEARING           = totalAmount
      //     (2) Cr STUDENT_RECEIVABLE      = baseAmount
      //     (3) Cr CONVENIENCE_FEE_INCOME  = convenienceFee (if >0)
      //     (4) Cr SERVICE_CHARGE_INCOME   = serviceChargeRow
      //     (5) Dr GATEWAY_FEE_EXPENSE     = gatewayFeeRow  (contra: net cash clearing is base+convenience+service)
      //     Check: totalDebits  = CASH_CLEARING(totalAmount) + GATEWAY_FEE_EXPENSE(gatewayFeeRow)
      //            totalCredits = STUDENT_RECEIVABLE(baseAmount) + CONVENIENCE_FEE_INCOME(convenienceFee)
      //                           + SERVICE_CHARGE_INCOME(serviceChargeRow)
      //                           + GATEWAY_FEE contra credit (gatewayFeeRow)  [paid to provider]
      //     To keep equation DR=CR exactly we write CASH_CLEARING NET of gatewayFee:
      //       Dr CASH_CLEARING (totalAmount - gatewayFeeRow)  ... net cash to us
      //       Dr GATEWAY_FEE_EXPENSE  gatewayFeeRow           ... expense borne
      //       Cr STUDENT_RECEIVABLE    baseAmount
      //       Cr CONVENIENCE_FEE_INCOME convenienceFee
      //       Cr SERVICE_CHARGE_INCOME  serviceChargeRow
      //     => DR = (totalAmount - gatewayFee) + gatewayFee = totalAmount ; CR = base + convenience + service = totalAmount ✓
      try {
        const glTransactionDate = paidAt ?? new Date();
        const glEntries: Array<any> = [];
        const glDrCashClearingNet = money(totalAmount - gatewayFeeRow);
        if (glDrCashClearingNet > 0) {
          glEntries.push({
            transactionDate: glTransactionDate,
            entryType: 'PAYMENT_SUCCESS' as any,
            description: `Payment received (gateway net) — ${latest.reference}`,
            amount: glDrCashClearingNet,
            currency: 'NGN',
            account: 'CASH_CLEARING',
            counterpartyAccount: 'STUDENT_RECEIVABLE',
            transactionId: latest.id,
            receiptId: receiptRow.id,
            userId: latest.userId,
            invoiceId: latest.invoiceId ?? undefined,
            meta: { side: 'DEBIT', gateway: txGateway, providerRef } as any,
          });
        }
        if (gatewayFeeRow > 0) {
          glEntries.push({
            transactionDate: glTransactionDate,
            entryType: 'GATEWAY_FEE_EXPENSE' as any,
            description: `Payment gateway fee — ${txGateway} — ${latest.reference}`,
            amount: gatewayFeeRow,
            currency: 'NGN',
            account: 'GATEWAY_FEE_EXPENSE',
            counterpartyAccount: 'CASH_CLEARING',
            transactionId: latest.id,
            receiptId: receiptRow.id,
            userId: latest.userId,
            invoiceId: latest.invoiceId ?? undefined,
            meta: { side: 'DEBIT', gateway: txGateway, providerRef } as any,
          });
        }
        if (baseAmount > 0) {
          glEntries.push({
            transactionDate: glTransactionDate,
            entryType: 'PAYMENT_SUCCESS' as any,
            description: `Student fee applied to receivable — ${latest.reference}`,
            amount: baseAmount,
            currency: 'NGN',
            account: 'STUDENT_RECEIVABLE',
            counterpartyAccount: 'CASH_CLEARING',
            transactionId: latest.id,
            receiptId: receiptRow.id,
            userId: latest.userId,
            invoiceId: latest.invoiceId ?? undefined,
            meta: { side: 'CREDIT', gateway: txGateway, providerRef } as any,
          });
        }
        if (convenienceFee > 0) {
          glEntries.push({
            transactionDate: glTransactionDate,
            entryType: 'CONVENIENCE_FEE_INCOME' as any,
            description: `Convenience fee income — ${latest.reference}`,
            amount: convenienceFee,
            currency: 'NGN',
            account: 'CONVENIENCE_FEE_INCOME',
            counterpartyAccount: 'CASH_CLEARING',
            transactionId: latest.id,
            receiptId: receiptRow.id,
            userId: latest.userId,
            invoiceId: latest.invoiceId ?? undefined,
            meta: { side: 'CREDIT', gateway: txGateway, providerRef } as any,
          });
        }
        if (serviceChargeRow > 0) {
          glEntries.push({
            transactionDate: glTransactionDate,
            entryType: 'SERVICE_CHARGE_INCOME' as any,
            description: `University service charge income — ${latest.reference}`,
            amount: serviceChargeRow,
            currency: 'NGN',
            account: 'SERVICE_CHARGE_INCOME',
            counterpartyAccount: 'CASH_CLEARING',
            transactionId: latest.id,
            receiptId: receiptRow.id,
            userId: latest.userId,
            invoiceId: latest.invoiceId ?? undefined,
            meta: { side: 'CREDIT', gateway: txGateway, providerRef } as any,
          });
        }
        if (glEntries.length > 0) {
          // Sanity: sum DEBITS === sum CREDITS (within 0.01)
          let sumDr = 0;
          let sumCr = 0;
          for (const e of glEntries) {
            const side: string = (e.meta as any)?.side ?? '';
            if (side === 'DEBIT') sumDr += Number(e.amount);
            else if (side === 'CREDIT') sumCr += Number(e.amount);
          }
          const drift = Math.abs(sumDr - sumCr);
          if (drift > 0.02) {
            console.warn('[verifyPayment:GL] drift=' + drift.toFixed(2) + ' sumDr=' + sumDr.toFixed(2) + ' sumCr=' + sumCr.toFixed(2));
          }
          await (tx as any).generalLedger.createMany({ data: glEntries, skipDuplicates: true });
        }
      } catch (glErr) {
        console.warn('[verifyPayment:GL] GL write failed (non-fatal, tx already committed inner):', (glErr as Error)?.message?.slice(0, 200));
      }

      // 8. Audit paymentVerified success
      await writeAudit(opts.req, {
        action: i18n.auditActions.paymentVerified,
        entityType: 'TRANSACTION',
        entityId: latest.id,
        oldValue: { status: 'PENDING' },
        newValue: {
          status: 'SUCCESS',
          amountPaid: paidNaira,
          providerRef,
          gateway: txGateway,
          invoice: latest.invoice?.invoiceNumber,
          receipt: receiptNumber,
        },
      });

      const finalInvoice = latest.invoice
        ? await tx.invoice.findUnique({ where: { id: latest.invoice.id } })
        : null;
      return {
        verified: true,
        status: TransactionStatus.SUCCESS,
        transaction: latest,
        invoice: finalInvoice,
        receipt: receiptRow,
      };
    }, { timeout: 30000 });

    // ---- POST-COMMIT HOOKS (B4.1, B5.1) — NEVER inside $transaction ----
    try {
      if (result && typeof result === 'object') {
        const status: string | undefined = (result as any).status;
        const verified: boolean = (result as any).verified === true;
        const tx = (result as any).transaction ?? initialTx;
        const receiptRow = (result as any).receipt;
        const finalInvoice = (result as any).invoice;

        const amountNgn = tx ? Number(tx.amount ?? paidNaira) : paidNaira;
        const expectedNgn = tx ? Number(tx.expectedAmount ?? outerExpectedNaira) : outerExpectedNaira;

        // Build common student info
        const studentUser = tx?.user ?? initialTx?.user;
        const studentId = studentUser?.id ?? initialTx?.userId;
        const studentEmail = studentUser?.email;
        const studentName = [studentUser?.firstName, studentUser?.middleName, studentUser?.lastName]
          .filter(Boolean)
          .join(' ')
          .trim();
        const feeName =
          finalInvoice?.fee?.name ??
          tx?.invoice?.fee?.name ??
          tx?.metadata?.fee?.name ??
          'Fee Payment';
        const reference = tx?.reference ?? initialTx?.reference;
        const receiptNumber = receiptRow?.receiptNumber ?? null;
        const receiptDownloadUrl = receiptRow?.verificationToken
          ? `${process.env.APP_BASE_URL ?? 'http://localhost:3001'}/public/verify-receipt/${receiptRow.verificationToken}`
          : null;

        // SUCCESS PATH
        if (verified && status === TransactionStatus.SUCCESS) {
          // B4.1: FIRE-AND-FORGET PaymentSuccessful email
          if (studentEmail && reference) {
            try {
              void dispatchEmail({
                emailType: 'PaymentSuccessful',
                to: studentEmail,
                reference,
                recipientId: studentId,
                payload: {
                  studentName,
                  feeName,
                  amountNgn,
                  reference,
                  receiptNumber,
                  receiptDownloadUrl,
                },
              });
            } catch (emailErr) {
              console.warn('[verifyPayment:post-commit] dispatchEmail failed:', (emailErr as Error)?.message);
            }
          }

          // B5.1: LARGE_PAYMENT threshold notif (fire-and-forget)
          try {
            const threshold = await SystemSettingsService.getLargePaymentThreshold();
            void AdminNotificationService.emitLargePayment(
              {
                id: tx?.id ?? initialTx?.id,
                reference,
                amount: amountNgn,
                userId: studentId,
              },
              amountNgn,
              threshold,
            );
          } catch (notifErr) {
            console.warn('[verifyPayment:post-commit] emitLargePayment failed:', (notifErr as Error)?.message);
          }
        }

        // UNDERPAID / OVERPAID anomaly notifications
        if (status === 'UNDERPAID' || (verified === false && paidMinor > 0 && paidMinor < outerExpectedKobo)) {
          try {
            void AdminNotificationService.emitAnomaly('UNDERPAID', {
              id: tx?.id ?? initialTx?.id,
              reference,
              amount: amountNgn,
              expectedAmount: expectedNgn,
              underpaidReason: (result as any).reason ?? null,
              userId: studentId,
            });
          } catch (notifErr) {
            console.warn('[verifyPayment:post-commit] emitAnomaly UNDERPAID failed:', (notifErr as Error)?.message);
          }
        } else if (status === 'OVERPAID' || (verified === false && paidMinor > outerExpectedKobo)) {
          try {
            void AdminNotificationService.emitAnomaly('OVERPAID', {
              id: tx?.id ?? initialTx?.id,
              reference,
              amount: amountNgn,
              expectedAmount: expectedNgn,
              underpaidReason: (result as any).reason ?? null,
              userId: studentId,
            });
          } catch (notifErr) {
            console.warn('[verifyPayment:post-commit] emitAnomaly OVERPAID failed:', (notifErr as Error)?.message);
          }
        }

        // FAILED/CANCELLED notif
        if (
          status === TransactionStatus.FAILED ||
          status === TransactionStatus.CANCELLED ||
          (verified === false && status !== TransactionStatus.SUCCESS)
        ) {
          try {
            void AdminNotificationService.emitFailedPayment({
              id: tx?.id ?? initialTx?.id,
              reference,
              underpaidReason: (result as any).reason ?? null,
              userId: studentId,
            });
          } catch (notifErr) {
            console.warn('[verifyPayment:post-commit] emitFailedPayment failed:', (notifErr as Error)?.message);
          }
        }
      }
    } catch (outerErr) {
      console.warn('[verifyPayment:post-commit] hook error (swallowed):', (outerErr as Error)?.message);
    }

    return result;
  }

  // ---------------------------------------------------------------------------
  // reconcilePendingAlatpayBatch — bounded safe fallback reconciliation.
  // Scans pending ALATPAY transactions older than minAgeMs (default 2 min).
  // Only dispatches a per-transaction recon job when there is a stored final
  // provider transaction UUID (strict v4 UUID match). We deliberately DO NOT
  // attempt to invent or guess a final UUID from order/session/init refs or
  // by enumerating ALATPay merchant transactions. This conservative approach
  // keeps the fallback bounded and trustworthy: if a final UUID was never
  // stored at initiate (because the popup never completed its last postMessage
  // or the student closed early), we simply keep that row PENDING — as if the
  // student never finished the payment flow. Idempotency is preserved via the
  // BullMQ safe jobId per (tx, finalUuid) stable dedup on dispatch plus the
  // existing verifyPayment internal atomicity.
  // ---------------------------------------------------------------------------
  static async reconcilePendingAlatpayBatch(opts: { minAgeMs?: number; limit?: number } = {}): Promise<{
    scanned: number;
    totalEnqueued: number;
    skippedNoId: number;
    skippedTerminal: number;
  }> {
    const minAgeMs = Number(opts.minAgeMs) > 0 ? Number(opts.minAgeMs) : 2 * 60 * 1000;
    const limit = Math.max(1, Math.min(500, Number(opts.limit) || 20));
    const cutoff = new Date(Date.now() - minAgeMs);
    const rows = await prisma.transaction.findMany({
      where: {
        gateway: PaymentGateway.ALATPAY,
        status: TransactionStatus.PENDING,
        createdAt: { lte: cutoff },
      },
      orderBy: [{ updatedAt: 'asc' }],
      take: limit,
      select: {
        id: true, reference: true, status: true, expectedAmount: true,
        alatpayFinalTransactionId: true, alatpayOrderReference: true,
        alatpayInitPaymentReference: true, alatpaySessionId: true,
      },
    });
    const { dispatchJob } = await import('../config/queue');
    // Canonical strict UUID-v4 helper: typeof s==='string' + trim + /^[0-9a-f]{8}-[0-9a-f]{4}-4xxx-[89ab]xxx-xxx{12}$/i
    // (imported from utils/alatpay.ts). Replaces previous inline regex to
    // eliminate validator duplication / inconsistency drift (Blocker 4).
    let totalEnqueued = 0;
    let skippedNoId = 0;
    let skippedTerminal = 0;
    const noStoredFinalUuidTxSample: string[] = [];
    for (const tx of rows) {
      const finalTxId =
        typeof tx.alatpayFinalTransactionId === 'string' && isAlatpayUuid(tx.alatpayFinalTransactionId)
          ? tx.alatpayFinalTransactionId.trim()
          : null;
      if (!finalTxId) {
        skippedNoId++;
        // IMPORTANT (production lesson, incident PAY-20261008-HQ13D2 / tx id 42):
        //   At this point tx.alatpayFinalTransactionId is NULL. The browser/callback
        //   never fired (student closed popup or lost connectivity) AND the ALATPAY
        //   webhook has also not delivered yet. The provider-side transaction IS
        //   settled on ALATPAY's dashboard but we have no stored trustworthy identifier
        //   to reach it with.
        //
        // The provider API (/transactions/{uuid}) ONLY accepts a final UUID. Using:
        //   - alatpayOrderReference (WEMA-PAY-xxx shape) → provider responds 404
        //   - alatpayInitPaymentReference (payk_xxx shape) → provider responds 404
        //   - alatpaySessionId → wrong identifier type
        //   - amount + student info → guessing = finance data loss (forbidden).
        //
        // THEREFORE: this worker MUST NOT invent a UUID or do a weak lookup by amount/
        // student identity. It MUST skip and log the transaction so ops can identify:
        //   (a) whether webhook configuration is broken (primary fix path), or
        //   (b) whether the student needs to be advised to complete callback redirect.
        if (noStoredFinalUuidTxSample.length < 5) {
          noStoredFinalUuidTxSample.push(
            `txId=${tx.id} ref=${String(tx.reference || '').slice(0, 24)} status=${String(tx.status || '')} ` +
            `orderRef=(${!!tx.alatpayOrderReference}) initRef=(${!!tx.alatpayInitPaymentReference}) sessionId=(${!!tx.alatpaySessionId})`,
          );
        }
        continue;
      }
      if (tx.status !== TransactionStatus.PENDING) {
        skippedTerminal++;
        continue;
      }
      try {
        // BullMQ-safe per-attempt unique reconciliation job id (no colons).
        // The format alatpay_recon_tx_<id>_<uuidHead8> plus <ts36>_<nonce8> tail.
        let safeJobId: string;
        try {
          safeJobId = makeAlatpayWebhookJobId(`recon:tx:${tx.id}:${finalTxId.slice(0, 8)}`);
          if (!isBullmqSafeJobId(safeJobId)) throw new Error('predicate-fail');
        } catch {
          // Belt: always have a fallback with conservative chars
          safeJobId = 'alatpay_recon_tx_' + tx.id + '_' + finalTxId.slice(0, 8) + '_' +
            Date.now().toString(36) + '_' + crypto.randomBytes(3).toString('hex');
        }
        await dispatchJob(
          'alatpay.recon',
          { transactionId: tx.id, providerReference: finalTxId, expectedAmount: Number(tx.expectedAmount || 0) },
          {
            deduplicate: true,
            jobId: safeJobId,
            priority: 'low',
            retries: 3,
          },
        );
        totalEnqueued++;
      } catch {
        // sync degraded path — dispatchJob sync fallback already runs handler
        // inline when Redis unavailable; if THAT also throws we silently skip
        // to next row (BullMQ retries will pick up the tx on next interval).
      }
    }
    // Structured log at WARN level: only printed when at least 1 tx has no stored final UUID
    // so that operators can tell at a glance whether webhook/callback capture is failing broadly.
    if (skippedNoId > 0) {
      console.warn(
        `[recon.scheduler] FINAL_UUID_NOT_CAPTURED=${skippedNoId}/${rows.length} pending ALATPAY tx have NO stored alatpayFinalTransactionId. ` +
        'Automatic server-side reconciliation CANNOT resolve these without a trustworthy provider reference. ' +
        'Primary mitigation: ensure ALATPAY dashboard webhook URL is correctly configured + HMAC secret matches env. ' +
        'Secondary: advise student to complete popup redirect OR open status-callback URL so browser SDK emits final UUID. ' +
        'Primary provider verification by worker only: when final UUID stored, enqueue proceeds. ' +
        `Total scanned=${rows.length}; total enqueued=${totalEnqueued}; skipped-terminal=${skippedTerminal}. ` +
        `Sample pending tx lacking final UUID: ${noStoredFinalUuidTxSample.join('; ') || '(none logged)'}`,
      );
    } else if (rows.length > 0) {
      console.info(
        `[recon.scheduler] enqueued ${totalEnqueued} / total scanned ${rows.length} pending ALATPAY tx. ` +
        `skipped-terminal=${skippedTerminal}. All scanned pending rows had stored final UUID.`,
      );
    }
    return { scanned: rows.length, totalEnqueued, skippedNoId, skippedTerminal };
  }
}

export class ConfirmPayloadService {
  static async getConfirmPayload(studentId: number, invoiceId: number) {
    const inv: any = await prisma.invoice.findFirst({
      where: { id: invoiceId, studentId },
      select: {
        id: true,
        amountDue: true,
        amountPaid: true,
        session: true,
        semester: true,
        fee: { select: { name: true } },
        student: {
          select: {
            firstName: true,
            lastName: true,
            middleName: true,
            matricNumber: true,
          },
        },
      },
    });
    if (!inv) throw new AppError(i18n.errors.invoice.notFound, 404);

    const studentNameParts = [inv.student?.firstName, inv.student?.middleName, inv.student?.lastName]
      .filter(Boolean) as string[];
    const studentName = studentNameParts.join(' ').trim();

    const amountDueNum = Number(inv.amountDue ?? 0);
    const amountPaidNum = Number(inv.amountPaid ?? 0);
    const serverComputedAmount = money(amountDueNum - amountPaidNum);

    return {
      invoiceId: Number(inv.id),
      feeName: inv.fee?.name ?? 'Fee',
      session: inv.session ?? '',
      semester: inv.semester ?? undefined,
      studentName,
      matricNumber: inv.student?.matricNumber ?? null,
      serverComputedAmount,
    };
  }
}

export default PaymentService;
