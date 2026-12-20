import { Queue, Worker } from 'bullmq';
import crypto from 'crypto';
import Redis from 'ioredis';
import { createBullmqProducerConnection, createBullmqWorkerConnection } from '../config/redis';
import { JobTopic } from '../config/queue';
import prisma from '../config/database';
import {
  sendEmail,
  renderPaymentSuccessful,
  renderPaymentInitiated,
  renderPaymentFailed,
  renderPaymentReversed,
  renderRefundStatusChanged,
  renderPasswordReset,
  renderPaymentReminder,
  renderStudentBillAssigned,
  renderStudentAccountCreatedConfigurable,
} from '../services/email';
import { sanitizeEmailPayload, getResolvedTemplateByKey } from '../services/emailTemplate';
import { escapeHtml } from '../utils/security';
import { EmailProviderType, EmailDeliveryStatus, EmailType } from '@prisma/client';
import { selectEmailProvider, hasResendConfigured, hasSmtpConfigured } from '../services/emailProviders';
import { redactForLog } from '../utils/redact';

export const queueCaptures: any[] = [];

const _seen = new Set<string>();

export function clearCapturesForTests(): void {
  queueCaptures.length = 0;
  _seen.clear();
}

let _emailQueue: Queue | null = null;
let _emailProducerRedis: InstanceType<typeof Redis> | null = null;
let _emailWorkerRedis: InstanceType<typeof Redis> | null = null;
let _emailWorker: Worker | null = null;

function ensureQueue(): Queue | null {
  if (_emailQueue) return _emailQueue;
  // Build an email-private PRODUCER Redis with short commandTimeout so user
  // flows fail fast and fall back to inlineFallbackSend if Redis is stuck.
  // Reuses env REDIS_URL including the /2 db path — matches other queues.
  try {
    if (!_emailProducerRedis) {
      const LAZY = process.env.REDIS_LAZY_CONNECT === 'true' || process.env.QUEUE_DISABLE_WORKERS === 'true' || process.env.NODE_ENV === 'test';
      _emailProducerRedis = createBullmqProducerConnection({
        maxRetriesPerRequest: LAZY ? 0 : 1,
        enableReadyCheck: !LAZY,
        connectTimeout: LAZY ? 400 : 1500,
        commandTimeout: LAZY ? 600 : 2000,
        lazyConnect: true,
        retryStrategy: () => null,
      });
      if (!LAZY) {
        _emailProducerRedis.connect().catch(() => { /* inline fallback handles Redis down */ });
      }
    }
    const q = new Queue('emails', {
      connection: _emailProducerRedis,
      defaultJobOptions: {
        removeOnComplete: true,
        removeOnFail: { count: 5 },
      },
    });
    _emailQueue = q;
    return q;
  } catch {
    return null;
  }
}

function resolveProviderType(forceSmtp?: boolean): EmailProviderType {
  if (forceSmtp) {
    return hasSmtpConfigured() ? EmailProviderType.SMTP : EmailProviderType.MOCK;
  }
  if (hasResendConfigured()) return EmailProviderType.RESEND;
  if (hasSmtpConfigured()) return EmailProviderType.SMTP;
  return EmailProviderType.MOCK;
}

function normalizeEmailType(t: string): EmailType {
  switch (String(t).toUpperCase().replace(/[^A-Z_]/g, '_')) {
    case 'STUDENT_CREDENTIALS':
    case 'STUDENT_ACCOUNT_CREATED':
      return EmailType.STUDENT_CREDENTIALS;
    case 'PASSWORD_RESET':
      return EmailType.PASSWORD_RESET;
    case 'PAYMENT_SUCCESSFUL':
    case 'PAYMENT_SUCCESS':
      return EmailType.PAYMENT_SUCCESSFUL;
    case 'FEE_ASSIGNED':
    case 'FEE_ASSIGNMENT':
      return EmailType.FEE_ASSIGNED;
    case 'BILL_CREATED':
      return EmailType.BILL_CREATED;
    case 'REFUND_REQUESTED':
      return EmailType.REFUND_REQUESTED;
    case 'REFUND_APPROVED':
      return EmailType.REFUND_APPROVED;
    case 'REFUND_REJECTED':
      return EmailType.REFUND_REJECTED;
    default:
      return EmailType.OTHER;
  }
}

export interface DispatchEmailArgs {
  emailType: string;
  recipientId?: number | string;
  reference?: string;
  to: string;
  payload: any;
  idempotencyKey?: string;
  triggeredByAdminId?: number;
  studentImportId?: number;
  forceSmtp?: boolean;
}

interface PendingLogResult {
  id: bigint;
  enqueue: boolean;
}

async function createPendingDeliveryLog(
  args: DispatchEmailArgs,
  idempotencyKey: string,
  provider: EmailProviderType,
): Promise<PendingLogResult | null> {
  const trimmedKey = idempotencyKey.slice(0, 128);
  try {
    const emailType = normalizeEmailType(args.emailType);
    const summary = sanitizeEmailPayload({ ...(args.payload || {}), emailType: args.emailType });
    const recipientIdNum = args.recipientId !== undefined && args.recipientId !== null
      ? Number(args.recipientId)
      : null;

    // 1. Check persistent idempotency state FIRST — the database
    //    idempotencyKey is the source of truth for dedup.
    const existing = await prisma.emailDeliveryLog.findFirst({
      where: { idempotencyKey: trimmedKey },
      select: { id: true, status: true },
    });

    if (existing) {
      const st = String(existing.status);
      // Already queued / sent / retrying: do NOT enqueue another copy.
      if (st === EmailDeliveryStatus.PENDING || st === EmailDeliveryStatus.SENT || st === EmailDeliveryStatus.RETRIED) {
        return { id: existing.id, enqueue: false };
      }
      // FAILED: allow a fresh retry attempt. Reset to PENDING.
      if (st === EmailDeliveryStatus.FAILED) {
        await prisma.emailDeliveryLog.update({
          where: { id: existing.id },
          data: { status: EmailDeliveryStatus.PENDING, lastError: null, retryAfter: null },
        }).catch(() => { /* row may have been updated concurrently; proceed */ });
        return { id: existing.id, enqueue: true };
      }
      // Unknown status: be conservative, do not enqueue a duplicate.
      return { id: existing.id, enqueue: false };
    }

    // 2. No existing row — create it. Catch P2002 specifically because a
    //    concurrent dispatch may have inserted the same idempotencyKey
    //    between our findFirst and create. In that case, quietly return the
    //    winner's row and suppress the enqueue (it is already being handled).
    try {
      const row = await prisma.emailDeliveryLog.create({
        data: {
          emailType,
          toAddress: String(args.to).slice(0, 254),
          recipientId: Number.isFinite(recipientIdNum) && recipientIdNum !== null ? recipientIdNum : null,
          triggeredByAdminId: args.triggeredByAdminId ?? null,
          studentImportId: args.studentImportId ?? null,
          idempotencyKey: trimmedKey,
          provider,
          status: EmailDeliveryStatus.PENDING,
          attempts: 0,
          payloadSummary: summary as any,
        },
        select: { id: true },
      });
      return { id: row.id, enqueue: true };
    } catch (createErr: any) {
      if (createErr?.code === 'P2002') {
        const winner = await prisma.emailDeliveryLog.findFirst({
          where: { idempotencyKey: trimmedKey },
          select: { id: true },
        });
        if (winner) return { id: winner.id, enqueue: false };
      }
      throw createErr;
    }
  } catch (err: any) {
    // P2002 is an expected idempotency outcome, never an operational error.
    if (err?.code !== 'P2002') {
      try { console.warn('[emailQueue] createPendingDeliveryLog failed:', redactForLog(err?.code || err?.message || err, 300)); } catch {}
    }
    return null;
  }
}

// =============================================================================
// BullMQ job-ID derivation for the email queue.
// -----------------------------------------------------------------------------
// BullMQ v5 REJECTS custom job ids that contain ':' (it reserves ':' for its own
// key structure). Historically the email flows passed the raw business
// idempotency key straight in as `jobId`, and every business key we generate
// contains ':' — e.g. `student-credentials:userId:11:resend:<ts>`, or the
// built-in default `${emailType}:${reference}:${recipientId}`. Consequently
// `queue.add()` THREW ("Custom Id cannot contain :") on a real Redis and every
// email silently fell through to inline delivery. That is the production
// incident this helper fixes.
//
// Two identity layers are kept deliberately separate:
//   A. Business idempotency identity → `EmailDeliveryLog.idempotencyKey`
//      (UNIQUE, authoritative, may contain ':'). Unchanged by this fix.
//   B. BullMQ transport identity     → this helper's output. Colon-free,
//      bounded, deterministic and collision-resistant, derived from (A) via a
//      SHA-256 hash so two different business keys can never collapse onto the
//      same job id.
// =============================================================================
const EMAIL_JOB_ID_PREFIX = 'email-';
// 48 hex chars = 192 bits of the SHA-256 digest — collision-resistance is more
// than sufficient while keeping the id comfortably bounded (6 + 48 = 54 chars).
const EMAIL_JOB_ID_HASH_HEX_LEN = 48;

/**
 * Canonical, deterministic, BullMQ-safe email job id derived from a business
 * idempotency key. Contract:
 *   • deterministic       — same input ⇒ same output
 *   • BullMQ-safe         — matches /^[A-Za-z0-9_-]+$/ (contains no ':')
 *   • bounded             — fixed `<prefix><48 hex>` length
 *   • collision-resistant — truncated SHA-256 (192-bit)
 *   • opacity-preserving  — no plaintext of the key is embedded
 * Throws on empty/non-string input (callers always supply a non-empty key).
 */
export function makeEmailJobId(idempotencyKey: string): string {
  if (typeof idempotencyKey !== 'string' || idempotencyKey.length === 0) {
    throw new Error('makeEmailJobId: idempotencyKey must be a non-empty string');
  }
  const digest = crypto.createHash('sha256').update(idempotencyKey, 'utf-8').digest('hex');
  return `${EMAIL_JOB_ID_PREFIX}${digest.slice(0, EMAIL_JOB_ID_HASH_HEX_LEN)}`;
}

/**
 * What actually happened at DISPATCH time. This is deliberately NOT a proof of
 * provider delivery — it only describes how the request left the API:
 *   • 'queued'  — handed to BullMQ for asynchronous worker delivery
 *   • 'inline'  — BullMQ unavailable, inline fallback attempted instead
 *   • 'deduped' — a durable delivery log already covered this key; no new send
 *   • 'skipped' — test-mode capture (no real transport)
 * Provider-level outcome (SENT/FAILED) is tracked separately on
 * `EmailDeliveryLog.status`.
 */
export type EmailDispatchOutcome = 'queued' | 'inline' | 'deduped' | 'skipped';

export async function dispatchEmail(args: DispatchEmailArgs): Promise<EmailDispatchOutcome> {
  const { emailType, recipientId, reference, to, payload } = args;
  const idempotencyKey =
    args.idempotencyKey ?? `${emailType}:${reference || 'noref'}:${recipientId || to}`;

  if (process.env.NODE_ENV === 'test') {
    if (_seen.has(idempotencyKey)) {
      return 'deduped';
    }
    _seen.add(idempotencyKey);
    queueCaptures.push({
      idempotencyKey,
      emailType,
      recipientId,
      reference,
      to,
      payload,
      at: new Date().toISOString(),
    });
    return 'skipped';
  }

  const provider = resolveProviderType(Boolean(args.forceSmtp));
  const logResult = await createPendingDeliveryLog(args, idempotencyKey, provider);
  // Dedup decision is authoritative: if the persistent log says no enqueue,
  // do not enqueue / send a duplicate.
  if (logResult && logResult.enqueue === false) {
    return 'deduped';
  }

  try {
    const q = ensureQueue();
    if (q) {
      // Derive the BullMQ-safe transport id from — but never equal to — the
      // business idempotency key.
      const jobId = makeEmailJobId(idempotencyKey);

      // BullMQ THROWS when a custom job id already exists. Because the id is now
      // DETERMINISTIC from the business key, two legitimate situations can
      // collide with an existing job:
      //   (1) a retried email (DB log FAILED → reset to PENDING) meeting the
      //       RETAINED failed job (removeOnFail: { count: 5 });
      //   (2) a duplicate in-flight dispatch meeting an ACTIVE/WAITING job.
      // Inspect the existing job first so we neither double-enqueue a live
      // delivery nor let a validation/duplicate error fall through to an
      // uncontrolled duplicate inline send. `getJob` is optional-chained so a
      // partially-mocked Queue in unit tests behaves as "no existing job".
      let existingState: string | null = null;
      try {
        const existing = await (q as any).getJob?.(jobId);
        if (existing) existingState = await existing.getState();
      } catch {
        // Redis hiccup while reading state → fall through to add(); if that
        // also fails the catch below performs the inline fallback.
        existingState = null;
      }
      if (existingState && !['failed', 'completed', 'unknown'].includes(existingState)) {
        // waiting | active | delayed | prioritized | waiting-children → a live
        // delivery already exists for this key. The DB log is authoritative;
        // this is the transport belt that prevents double sends.
        return 'deduped';
      }
      if (existingState) {
        // Terminal (failed/completed) stale job → drop it so the retry can be
        // re-enqueued to the worker rather than degrading to inline.
        try { await (await (q as any).getJob?.(jobId))?.remove(); } catch { /* already gone */ }
      }

      await q.add(
        'dispatch',
        { emailType, recipientId, reference, to, payload, logIdempotencyKey: idempotencyKey, forceSmtp: Boolean(args.forceSmtp) },
        {
          jobId,
          removeOnComplete: true,
          removeOnFail: { count: 5 },
        },
      );
      return 'queued';
    }
    // BullMQ unavailable → inline fallback with 3 retries via setTimeout sync call.
    // Use process.nextTick to avoid blocking the HTTP create flow.
    process.nextTick(() => {
      inlineFallbackSend({
        emailType,
        recipientId,
        reference,
        to,
        payload,
        logIdempotencyKey: idempotencyKey,
        forceSmtp: Boolean(args.forceSmtp),
        attempt: 0,
      });
    });
    return 'inline';
  } catch (err) {
    try { console.warn('[emailQueue] enqueue failed, fallback inline send:', redactForLog((err as Error)?.message ?? err, 300)); } catch {}
    process.nextTick(() => {
      inlineFallbackSend({
        emailType,
        recipientId,
        reference,
        to,
        payload,
        logIdempotencyKey: idempotencyKey,
        forceSmtp: Boolean(args.forceSmtp),
        attempt: 0,
      });
    });
    return 'inline';
  }
}

const MAX_ATTEMPTS = 3;

async function updateLogStatusByKey(idempotencyKey: string, patch: {
  status: EmailDeliveryStatus;
  attempts?: number;
  lastError?: string | null;
  resendMessageId?: string | null;
  smtpMessageId?: string | null;
  retryAfter?: Date | null;
}): Promise<void> {
  try {
    const trimmed = idempotencyKey.slice(0, 128);
    const data: any = {
      status: patch.status,
    };
    if (patch.attempts !== undefined) data.attempts = patch.attempts;
    if (patch.lastError !== undefined) data.lastError = patch.lastError ? String(patch.lastError).slice(0, 2000) : null;
    if ('resendMessageId' in patch) data.resendMessageId = patch.resendMessageId || null;
    if ('smtpMessageId' in patch) data.smtpMessageId = patch.smtpMessageId ? String(patch.smtpMessageId).slice(0, 400) : null;
    if ('retryAfter' in patch) data.retryAfter = patch.retryAfter ?? null;
    await prisma.emailDeliveryLog.updateMany({
      where: { idempotencyKey: trimmed },
      data,
    });
  } catch (e: any) {
    try { console.warn('[emailQueue] updateLogStatusByKey:', redactForLog(e?.code || e?.message || e, 300)); } catch {}
  }
}

async function renderByEmailType(
  emailTypeRaw: string,
  payload: any,
): Promise<{ rendered: ReturnType<typeof renderPaymentSuccessful>; senderName?: string; senderAddress?: string; replyToAddress?: string }> {
  const emailType = String(emailTypeRaw).toUpperCase();
  const p = payload || {};

  if (emailType === 'STUDENT_CREDENTIALS' || emailType === 'STUDENT_ACCOUNT_CREATED') {
    const out = await renderStudentAccountCreatedConfigurable({
      studentName: p.studentName || `${p.firstName || ''} ${p.lastName || ''}`.trim() || 'Student',
      matricNumber: p.matricNumber || '',
      email: p.email || '',
      temporaryPassword: p.temporaryPassword || '',
    }, { templateKey: p.templateKey || 'student_credentials' });
    return {
      rendered: out.rendered,
      senderName: out.senderName,
      senderAddress: out.senderAddress,
      replyToAddress: out.replyToAddress ? String(out.replyToAddress) : undefined,
    };
  }
  if (emailType === 'PAYMENT_SUCCESSFUL' || emailType === 'PAYMENT_SUCCESS') {
    return {
      rendered: renderPaymentSuccessful({
        studentName: p.studentName,
        feeName: p.feeName,
        amountNgnNumber: Number(p.amountNgnNumber ?? p.amount ?? 0),
        reference: p.reference,
        receiptNumber: p.receiptNumber,
        receiptDownloadUrl: p.receiptDownloadUrl,
      }),
    };
  }
  if (emailType === 'PAYMENT_INITIATED') {
    return {
      rendered: renderPaymentInitiated({
        studentName: p.studentName,
        feeName: p.feeName,
        amountNgnNumber: Number(p.amountNgnNumber ?? p.amount ?? 0),
        reference: p.reference,
      }),
    };
  }
  if (emailType === 'PAYMENT_FAILED') {
    return {
      rendered: renderPaymentFailed({
        studentName: p.studentName,
        reference: p.reference,
        attemptDate: p.attemptDate || new Date().toISOString(),
      }),
    };
  }
  if (emailType === 'PAYMENT_REVERSED') {
    return {
      rendered: renderPaymentReversed({
        studentName: p.studentName,
        reference: p.reference,
        amountNgnNumber: Number(p.amountNgnNumber ?? p.amount ?? 0),
        reversedAt: p.reversedAt || new Date().toISOString(),
      }),
    };
  }
  if (emailType === 'REFUND_REQUESTED' || emailType === 'REFUND_APPROVED' || emailType === 'REFUND_REJECTED' || emailType === 'REFUND_STATUS') {
    return {
      rendered: renderRefundStatusChanged({
        studentName: p.studentName,
        reference: p.reference,
        refundStatus: p.refundStatus || emailType.replace('REFUND_', ''),
        amountNgnNumber: Number(p.amountNgnNumber ?? p.amount ?? 0),
      }),
    };
  }
  if (emailType === 'PASSWORD_RESET') {
    return {
      rendered: renderPasswordReset({
        userFirstname: p.userFirstname || p.firstName || p.studentName || 'User',
        resetUrl: p.resetUrl,
        expiresMinutes: Number(p.expiresMinutes || 60),
      }),
    };
  }
  if (emailType === 'PAYMENT_REMINDER') {
    return {
      rendered: renderPaymentReminder({
        studentName: p.studentName,
        feeName: p.feeName,
        amountNgnNumber: Number(p.amountNgnNumber ?? p.amount ?? 0),
        dueDate: p.dueDate || new Date().toISOString(),
        invoiceUrl: p.invoiceUrl,
        daysLeft: Number(p.daysLeft ?? 0),
      }),
    };
  }
  if (emailType === 'BILL_CREATED' || emailType === 'FEE_ASSIGNED' || emailType === 'STUDENT_BILL_ASSIGNED') {
    return {
      rendered: renderStudentBillAssigned({
        student: p.student,
        fee: p.fee,
        invoice: p.invoice,
        assignment: p.assignment,
        noteToStudent: p.noteToStudent ?? null,
      }),
    };
  }
  // OTHER / FALLBACK: minimal generic notification
  const subject = p.subject || 'Notification from the University';
  const body = p.body || p.message || 'You have a new notification. Please log in to the portal.';
  const url = p.url || '';
  const rendered = {
    subject,
    html: `<p>${escapeHtml(String(body)).replace(/\n/g, '<br>')}</p>` + (url ? `<p><a href="${escapeHtml(url)}">${escapeHtml(url)}</a></p>` : ''),
    text: `${body}${url ? `\n\nLink: ${url}` : ''}`,
  };
  return { rendered };
}

function backoffDelayMs(attempt: number): number {
  const n = Math.min(Math.max(0, attempt), 5);
  return Math.min(60_000, 1000 * Math.pow(2, n));
}

type InlineArgs = {
  emailType: string;
  recipientId?: number | string;
  reference?: string;
  to: string;
  payload: any;
  logIdempotencyKey: string;
  forceSmtp: boolean;
  attempt: number;
};

async function inlineFallbackSend(args: InlineArgs): Promise<void> {
  try {
    await attemptDeliveryOnce({
      emailType: args.emailType,
      to: args.to,
      payload: args.payload,
      logIdempotencyKey: args.logIdempotencyKey,
      forceSmtp: args.forceSmtp,
      currentAttempt: args.attempt,
      scheduleRetry: (nextAttempt, delayMs, retryAfter) => {
        setTimeout(() => {
          inlineFallbackSend({ ...args, attempt: nextAttempt });
        }, delayMs);
        void retryAfter;
      },
    });
  } catch (err: any) {
    try { console.warn('[emailQueue] inlineFallbackSend fatal:', redactForLog(err?.message ?? err, 300)); } catch {}
  }
}

type ScheduleRetry = (nextAttempt: number, delayMs: number, retryAfter: Date) => void;

async function attemptDeliveryOnce(opts: {
  emailType: string;
  to: string;
  payload: any;
  logIdempotencyKey: string;
  forceSmtp: boolean;
  currentAttempt: number;
  scheduleRetry?: ScheduleRetry;
}): Promise<'sent' | 'retrying' | 'failed'> {
  const { emailType, to, payload, logIdempotencyKey, forceSmtp, currentAttempt } = opts;
  let renderedResult;
  try {
    renderedResult = await renderByEmailType(emailType, payload);
  } catch (renderErr: any) {
    const msg = `render failed: ${String(renderErr?.message || renderErr).slice(0, 1800)}`;
    await updateLogStatusByKey(logIdempotencyKey, {
      status: EmailDeliveryStatus.FAILED,
      attempts: currentAttempt + 1,
      lastError: msg,
      retryAfter: null,
    });
    return 'failed';
  }
  const provider = selectEmailProvider(forceSmtp);
  let from = { name: 'University Bursary', address: 'noreply@university.edu.ng' };
  let replyTo: string | undefined;
  try {
    const tmpl = await getResolvedTemplateByKey('student_credentials');
    from = { name: renderedResult.senderName || tmpl.senderName, address: renderedResult.senderAddress || tmpl.senderAddress };
    replyTo = renderedResult.replyToAddress ?? (tmpl.replyToAddress ? String(tmpl.replyToAddress) : undefined);
  } catch {
    if (renderedResult.senderName && renderedResult.senderAddress) {
      from = { name: renderedResult.senderName, address: renderedResult.senderAddress };
      replyTo = renderedResult.replyToAddress;
    }
  }

  try {
    const attachments = Array.isArray(payload?._attachments) && payload._attachments.length > 0
      ? payload._attachments.map((a: any) => ({
          filename: a.filename,
          content: typeof a.content === 'string' && a._base64 ? Buffer.from(a.content, 'base64') : a.content,
          contentType: a.contentType,
        }))
      : undefined;
    const result = await sendEmail({
      to,
      rendered: renderedResult.rendered,
      forceSmtp,
      fromOverride: from,
      replyToOverride: replyTo,
      attachments,
    } as any);

    const nextAttemptCount = currentAttempt + 1;
    if (result?.success) {
      const patch: any = {
        status: EmailDeliveryStatus.SENT,
        attempts: nextAttemptCount,
        lastError: null,
        retryAfter: null,
      };
      if (result.provider === 'resend' && result.messageId) patch.resendMessageId = result.messageId;
      if (result.provider === 'smtp' && result.messageId) patch.smtpMessageId = result.messageId;
      await updateLogStatusByKey(logIdempotencyKey, patch);
      return 'sent';
    }

    const errMsg = (result?.error || 'provider returned success=false').slice(0, 2000);
    if (nextAttemptCount < MAX_ATTEMPTS && opts.scheduleRetry) {
      const delay = backoffDelayMs(currentAttempt);
      const retryAfter = new Date(Date.now() + delay);
      await updateLogStatusByKey(logIdempotencyKey, {
        status: EmailDeliveryStatus.RETRIED,
        attempts: nextAttemptCount,
        lastError: errMsg,
        retryAfter,
      });
      opts.scheduleRetry(nextAttemptCount, delay, retryAfter);
      return 'retrying';
    }
    // Max attempts reached → FAILED
    await updateLogStatusByKey(logIdempotencyKey, {
      status: EmailDeliveryStatus.FAILED,
      attempts: nextAttemptCount,
      lastError: errMsg,
      retryAfter: null,
    });
    return 'failed';
  } catch (sendErr: any) {
    const nextAttemptCount = currentAttempt + 1;
    const errMsg = String(sendErr?.message || sendErr).slice(0, 2000);
    if (nextAttemptCount < MAX_ATTEMPTS && opts.scheduleRetry) {
      const delay = backoffDelayMs(currentAttempt);
      const retryAfter = new Date(Date.now() + delay);
      await updateLogStatusByKey(logIdempotencyKey, {
        status: EmailDeliveryStatus.RETRIED,
        attempts: nextAttemptCount,
        lastError: errMsg,
        retryAfter,
      });
      opts.scheduleRetry(nextAttemptCount, delay, retryAfter);
      return 'retrying';
    }
    await updateLogStatusByKey(logIdempotencyKey, {
      status: EmailDeliveryStatus.FAILED,
      attempts: nextAttemptCount,
      lastError: errMsg,
      retryAfter: null,
    });
    return 'failed';
  }
}

function createWorker(): Worker | null {
  if (process.env.NODE_ENV === 'test' || process.env.QUEUE_DISABLE_WORKERS === 'true') {
    return null;
  }
  try {
    // BullMQ Worker REQUIRES maxRetriesPerRequest = null (emits warning
    // otherwise every blocking BRPOP) — and MUST NOT have a commandTimeout
    // because BRPOP commands are *supposed* to block for 30s by default.
    // Use a dedicated worker Redis client, NEVER the producer/singleton.
    if (!_emailWorkerRedis) {
      _emailWorkerRedis = createBullmqWorkerConnection({
        lazyConnect: true,
        retryStrategy: (times) => Math.min(times * 200, 2000),
      });
      _emailWorkerRedis.connect().catch(() => { /* worker retries via its own events */ });
    }
    const worker = new Worker('emails', async (job) => {
      const { emailType, to, payload, logIdempotencyKey, forceSmtp } = job.data || {};
      const currentAttempt = (job.attemptsMade as number) || 0;
      await attemptDeliveryOnce({
        emailType,
        to,
        payload,
        logIdempotencyKey: logIdempotencyKey || `${emailType}:${job.id}`,
        forceSmtp: Boolean(forceSmtp),
        currentAttempt,
      });
    }, {
      connection: _emailWorkerRedis,
      concurrency: 4,
      attempts: MAX_ATTEMPTS,
      backoff: {
        type: 'exponential',
        delay: 1000,
      },
    } as any);
    worker.on('failed', (job, err) => {
      try { console.error('[emailQueue] worker failed jobId=', job?.id, ':', redactForLog(err?.message ?? err, 300)); } catch {}
    });
    _emailWorker = worker;
    return worker;
  } catch {
      return null;
  }
}

let _workerRef = createWorker();
void _workerRef;

/**
 * Graceful shutdown hook for the email worker + its two Redis connections.
 * Idempotent, never throws. Called on SIGTERM/SIGINT in server.ts.
 */
export async function shutdownEmailQueue(): Promise<void> {
  // (1) worker first — so new jobs stop being pulled mid-close.
  if (_emailWorker) {
    const w = _emailWorker;
    _emailWorker = null;
    try { await w.close(); } catch { /* ignore */ }
  }

  // (2) queue producer
  if (_emailQueue) {
    const q = _emailQueue;
    _emailQueue = null;
    try { await q.close(); } catch { /* ignore */ }
  }

  // (3) worker redis
  if (_emailWorkerRedis) {
    const c = _emailWorkerRedis;
    _emailWorkerRedis = null;
    try { await c.quit(); } catch { try { c.disconnect(false); } catch { /* ignore */ } }
  }

  // (4) producer redis (email-private producer — separate from shared singleton)
  if (_emailProducerRedis) {
    const c = _emailProducerRedis;
    _emailProducerRedis = null;
    try { await c.quit(); } catch { try { c.disconnect(false); } catch { /* ignore */ } }
  }
}

export const EMAIL_TOPIC: JobTopic = 'email.send';
