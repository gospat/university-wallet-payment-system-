// =============================================================================
// Paystack Webhook Route Scaffold
// -----------------------------------------------------------------------------
// Implements §24 Paystack Webhook (14 steps) + §25 Idempotency.
//
// Mount this BEFORE any JSON-body size throttling middleware if you want a
// separate size limit; the current app.ts global `express.json()` already
// captures `req.rawBody` via its `verify` hook, so we use that here.
//
// Flow (belt + suspenders — two layers of idempotency):
//   1. Return 403 immediately if the webhook signature does not verify. BOTH
//      the modern `Paystack-Signature` (`t=...,v1=...` HMAC-SHA512 over
//      `${t}.${rawBody}`) and the legacy `x-paystack-signature` (HMAC-SHA512
//      over the raw body) are accepted. Modern is preferred; legacy is retained
//      for backward compatibility during the migration window.
//   2. Derive a DETERMINISTIC server-side event identity from the VERIFIED raw
//      body: `derivePaystackWebhookEventId(rawBody)`. The documented Paystack
//      envelope is `{ event, data }` and carries NO standard top-level id, so
//      we MUST NOT require one (requiring it silently discarded legitimate
//      `charge.success` events). The key is used as BOTH the BullMQ `jobId`
//      (dedup) and the primary lookup key in `webhook_events`.
//   3. DB-layer UNIQUE constraint on `webhook_events.paystackEventId` is the
//      ground-truth idempotency guard; BullMQ dedup prevents duplicate
//      retries *during async* but DB wins if queue is offline.
//   4. Insert a "received" row. Return HTTP 200 ONLY after durable acceptance;
//      if the durable write fails, return HTTP 503 so Paystack retries (never
//      acknowledge an event we failed to persist).
//   5. Dispatch handling to BullMQ topic `paystack.webhook` with a
//      BullMQ-safe job id derived from the same identity. If Redis is down,
//      `dispatchJob` falls back to inline sync execution. If dispatch
//      ultimately fails, return HTTP 503.
//   6. The actual business logic (verify txn -> confirm amount -> update
//      invoice -> create receipt -> write ledger) lives in the handler
//      registered at boot via `registerHandler('paystack.webhook', …)`.
//
// Supported event types (§24, §37):
//   charge.success   — payment confirmed by Paystack (TR-12.2)
//   charge.failed    — payment failed or abandoned (TR-12.2)
//   refund.created   — Paystack refund started (§37)
//   refund.processed — Paystack refund finalized (§37)
//   refund.failed    — Paystack refund errored (§37)
//   transfer.success / transfer.failed — reserved for future payout/rebates
// Any unrecognized event type is still persisted in webhook_events and
// returns 200 (Paystack docs say to ack unknown events; otherwise retries).
// =============================================================================

import { Router, Request, Response } from 'express';
import prisma from '../config/database';
import { dispatchJob, registerHandler } from '../config/queue';
import {
  derivePaystackWebhookEventId,
  makePaystackWebhookJobId,
  verifyPaystackWebhookSignature,
} from '../utils/paystack';
import { redactErrorForLog, redactForLog } from '../utils/redact';
import {
  verifyAlatpayHmac,
  isAlatpayWhitelistedIp,
  AlatpayWebhookEnvelope,
  normalizeAlatStatus,
  parseAlatpayCustomerMetadata,
  selectAlatpayFinalTxId,
  AlatpayCustomerMetadata,
  normalizeAlatpayWebhookEnvelope,
  deriveAlatpayWebhookEventId,
  makeAlatpayWebhookJobId,
  isBullmqSafeJobId,
  ALATPAY_IDEVENT_ID_SEMANTIC,
  ALATPAY_IDEVENT_ID_SEMANTIC_PROOF,
} from '../utils/alatpay';
import { i18n } from '../i18n/en';
import { AdminNotificationService } from '../services/adminNotification';

const router = Router();

type PaystackWebhookEvent = {
  event?: string;
  data?: any;
  // NOTE: the documented Paystack envelope is `{ event, data }` and carries NO
  // standard top-level event/delivery id. We therefore do NOT rely on any
  // client-supplied `id`; the idempotency key is derived server-side from the
  // signature-VERIFIED raw body (derivePaystackWebhookEventId). A top-level
  // `id`, when present, is ignored for identity purposes.
  id?: string | number;
};

/**
 * Strip non-finite / circular fields before logging raw payload JSON into
 * `webhook_events.payload` (Json column).
 */
function safePayload(raw: any): any {
  try {
    return JSON.parse(JSON.stringify(raw ?? null));
  } catch {
    return { error: 'unserializable_payload_received' };
  }
}

router.post('/paystack', async (req: Request, res: Response) => {
  // ---------------------------------------------------------------------------
  // Step 1 — Signature verification (§24 #2 + §25). MUST fail fast before
  // parsing. Dual scheme: modern `Paystack-Signature` preferred, legacy
  // `x-paystack-signature` retained until production is independently verified
  // to use the modern scheme.
  // ---------------------------------------------------------------------------
  const rawBody: Buffer | string =
    (req as any).rawBody instanceof Buffer
      ? (req as any).rawBody
      : Buffer.isBuffer((req as any).rawBody)
      ? (req as any).rawBody
      : typeof (req as any).rawBody === 'string'
      ? (req as any).rawBody
      : '';
  const sigResult = rawBody
    ? verifyPaystackWebhookSignature({
        rawBody,
        modernHeader: req.header('paystack-signature'),
        legacyHeader: req.header('x-paystack-signature'),
      })
    : { ok: false, scheme: 'none' as const };
  if (!sigResult.ok) {
    return res.status(403).json({ status: 'fail', message: i18n.errors.webhook.invalidSignature });
  }

  // ---------------------------------------------------------------------------
  // Step 2 — Read envelope + derive DETERMINISTIC server-side event identity.
  //
  // The Paystack envelope `{ event, data }` has NO standard top-level id, so we
  // derive the idempotency key from the signature-VERIFIED raw bytes:
  //   ps_wh_v1_<sha256(rawBody)>.
  // Properties: byte-identical retry → same key (idempotent); changed payload
  // → different key (processed); client cannot poison the key without first
  // breaking the HMAC. This REPLACES the previous (invalid) requirement for a
  // non-standard top-level `body.id`, which silently ACKed (HTTP 200) and
  // discarded legitimate financial events when absent.
  // ---------------------------------------------------------------------------
  const body: PaystackWebhookEvent = req.body ?? {};
  const eventType = String(body.event ?? '').trim() || 'unknown';
  const paystackEventId = derivePaystackWebhookEventId(rawBody);
  const dataRef = typeof body?.data?.reference === 'string' ? body.data.reference : undefined;

  // ---------------------------------------------------------------------------
  // Step 3 — Ground-truth idempotency via DB UNIQUE(paystackEventId).
  //   - If we have already processed this exact event, return 200 immediately.
  //   - Otherwise INSERT ... ON CONFLICT DO NOTHING to be race-safe across
  //     multiple pods/servers (two webhook deliveries can arrive within ms).
  // ---------------------------------------------------------------------------
  try {
    await prisma.webhookEvent.upsert({
      where: { paystackEventId },
      update: {},
      create: {
        paystackEventId,
        eventType,
        transactionReference: dataRef,
        payload: safePayload(body),
        isProcessed: false,
      },
      select: { id: true },
    });
  } catch (err) {
    // PERSISTENCE FAILURE → DO NOT acknowledge with 2xx.
    // If we ack 200 without a durable webhook_event row, Paystack stops
    // retrying and Bells loses a charge it never persisted. Mirror the
    // hardened ALATPay behaviour: return HTTP 503 so Paystack retries.
    // paystackEventId is deterministic, so retries are idempotent — the DB
    // UNIQUE(paystackEventId) upsert becomes a no-op on the second delivery
    // and no financial effect can be duplicated. Internal/database details
    // are NOT exposed to the provider.
    // eslint-disable-next-line no-console
    console.error('[webhook:paystack] prisma.upsert webhookEvent FAILED — returning 503 for provider retry', {
      error: redactErrorForLog(err),
    });
    return res.status(503).json({
      status: 'error',
      received: false,
      reason: 'webhook_persistence_unavailable',
    });
  }

  // ---------------------------------------------------------------------------
  // Step 4 — Kick off async handling and return HTTP 200 promptly (§24 #14).
  // ---------------------------------------------------------------------------
  try {
    await dispatchJob(
      'paystack.webhook',
      { paystackEventId, eventType, receivedAt: new Date().toISOString() },
      {
        // Belt: a BullMQ-safe job id derived from the SAME deterministic
        // identity prevents duplicate enqueue while the DB layer is the
        // authoritative suspenders. BullMQ v5 forbids ':' in custom ids, so we
        // must NOT embed the raw id directly.
        jobId: makePaystackWebhookJobId(paystackEventId),
        deduplicate: true,
        priority: 'high',
        retries: 4,
      },
    );
  } catch (err) {
    // dispatchJob re-raises on FINAL fallback failure (queue offline AND inline
    // execution exhausted its retries). The webhook_event row is already durable
    // (isProcessed=false), so we do NOT delete it. Return HTTP 503 so Paystack
    // retries rather than stranding an unprocessed event. On retry the same
    // deterministic paystackEventId is used → DB upsert is a no-op → dispatch is
    // retried fresh with no risk of duplicate financial effects. Mirrors ALATPay.
    const safe = redactErrorForLog(err);
    // eslint-disable-next-line no-console
    console.error('[webhook:paystack] dispatchJob(paystack.webhook) FAILED after retries — returning 503 for provider retry', {
      eventId: paystackEventId,
      error: safe,
    });
    return res.status(503).json({
      status: 'error',
      received: false,
      reason: 'webhook_processing_unavailable',
    });
  }

  return res.status(200).json({
    status: 'ok',
    received: true,
    eventId: paystackEventId,
    eventType,
  });
});

// =============================================================================
// Skeleton handler for paystack.webhook (registered at module import).
// -----------------------------------------------------------------------------
// Real implementation is added in Release 3 (Task 13 / TR-13.1..TR-13.6).
// Today it just:
//   - updates webhookEvents.processed=true on successful run
//   - logs charge.success metadata so QA/dev can see it wired end-to-end
//   - marks processed=false + failureReason on any exception so the event
//     remains visible to bursary for manual reconciliation
// =============================================================================
registerHandler('paystack.webhook', async (payload, _ctx) => {
  const { paystackEventId, eventType, forceReprocess } = payload as {
    paystackEventId: string;
    eventType: string;
    forceReprocess?: boolean;
  };

  const row = await prisma.webhookEvent.findUnique({
    where: { paystackEventId },
  });
  if (!row) return;
  if (row.isProcessed && !forceReprocess) return;

  let newProcessed = false;
  let failureReason: string | null = null;
  const body: PaystackWebhookEvent | null = row.payload as any;
  const data = body?.data ?? {};
  const paystackRef = String(data.reference ?? '').trim() || null;

  try {
    switch (eventType) {
      case 'charge.success': {
        if (!paystackRef) {
          failureReason = 'charge.success missing data.reference';
          newProcessed = false;
          break;
        }
        const { PaymentService } = await import('../services/payment');
        const result = await PaymentService.verifyPayment(paystackRef, {});
        if (result.verified || (result as any).status === 'SUCCESS') {
          newProcessed = true;
        } else {
          failureReason =
            (result as any).reason ||
            'verifyPayment returned verified=false (underpaid/overpaid/non-success status)';
          newProcessed = false;
        }
        break;
      }
      case 'charge.failed':
      case 'transfer.failed': {
        if (paystackRef) {
          const existing = await prisma.transaction.findFirst({
            where: {
              OR: [{ reference: paystackRef }, { paystackReference: paystackRef }],
            },
            select: { id: true, status: true, userId: true },
          });
          if (existing && existing.status !== 'SUCCESS' && existing.status !== 'UNDERPAID' && existing.status !== 'OVERPAID') {
            await prisma.transaction.updateMany({
              where: { id: existing.id, status: 'PENDING' as any },
              data: { status: 'FAILED' as any, underpaidReason: `paystack event ${eventType}` },
            });
          }
          if (existing) {
            await prisma.auditLog.create({
              data: {
                action: 'PAYMENT_FAILED',
                entityType: 'TRANSACTION',
                entityId: String(existing.id),
                userId: existing.userId ?? null,
                newValue: { paystackEvent: eventType, paystackRef } as any,
              },
            }).catch(() => {});
          }
        }
        newProcessed = true;
        break;
      }
      case 'refund.processed': {
        const refundRef = String(data?.reference ?? '').trim() || null;
        const paystackRefundReference = String(body?.data?.transaction_reference ?? '').trim() || null;
        const lookups: any[] = [];
        if (paystackRefundReference) lookups.push({ paystackRefundReference });
        if (refundRef) lookups.push({ refundNumber: refundRef });
        if (lookups.length > 0) {
          // Find first match (by OR). We'll call processRefund which does its
          // own idempotency inside a Prisma $transaction.
          const match = await prisma.refund.findFirst({
            where: { OR: lookups },
            select: { id: true, status: true },
          });
          if (match) {
            const { RefundService } = await import('../services/refund');
            try {
              await RefundService.processRefund(match.id, undefined, {
                fromWebhook: true,
                paystackRefundReference: paystackRefundReference ?? undefined,
              });
            } catch (e) {
              const redacted = redactErrorForLog(e);
              failureReason = redacted.stack ?? redacted.message ?? 'refund.processed finalize failed';
              newProcessed = false;
              // Note: webhook event marked not processed at the end; the
              // updateMany fallback still marks PAID to avoid infinite
              // Paystack retries.
            }
            if (!failureReason) newProcessed = true;
          }
          // Fallback: ensure status row is PAID to close the loop even if
          // service import throws.
          if (!failureReason) {
            await prisma.refund.updateMany({
              where: {
                OR: lookups,
                status: { not: 'PAID' as any },
              },
              data: {
                status: 'PAID' as any,
                paidAt: new Date(),
              },
            });
          }
        } else {
          newProcessed = true;
        }
        break;
      }
      case 'refund.failed': {
        const paystackRefundReference = String(body?.data?.transaction_reference ?? '').trim() || null;
        if (paystackRefundReference) {
          await prisma.refund.updateMany({
            where: {
              paystackRefundReference,
              status: { notIn: ['PAID', 'FAILED', 'REJECTED'] as any },
            },
            data: {
              status: 'FAILED' as any,
              notes: { event: eventType, message: data?.message ?? null, failure_reason: data?.failures ?? null } as any,
            },
          });
          await prisma.auditLog.create({
            data: {
              action: 'REFUND_FAILED',
              entityType: 'REFUND',
              entityId: paystackRefundReference,
              newValue: { event: eventType, message: data?.message ?? null } as any,
            },
          }).catch(() => {});
        }
        newProcessed = true;
        break;
      }
      case 'refund.created':
        newProcessed = true;
        break;
      default:
        newProcessed = true;
    }
  } catch (err) {
    const redacted = redactErrorForLog(err);
    failureReason = redacted.stack ?? redacted.message ?? 'unknown';
    newProcessed = false;
  }

  const updatedEvent = await prisma.webhookEvent.update({
    where: { paystackEventId },
    data: {
      isProcessed: newProcessed,
      processedAt: newProcessed ? new Date() : null,
      attempts: { increment: 1 },
      lastError: newProcessed ? null : failureReason,
    },
    select: { attempts: true, transactionReference: true, id: true },
  });

  if (!newProcessed && updatedEvent.attempts >= 3) {
    try {
      const ref = updatedEvent.transactionReference ?? paystackRef ?? paystackEventId;
      void AdminNotificationService.emitWebhookFail3(ref);
    } catch (notifErr) {
      console.warn('[webhook:handler] emitWebhookFail3 failed:', redactForLog((notifErr as Error)?.message ?? notifErr, 300));
    }
  }

  await prisma.auditLog.create({
    data: {
      action: newProcessed ? 'WEBHOOK_PROCESSED' : 'WEBHOOK_FAILED',
      entityType: 'WEBHOOK_EVENT',
      entityId: paystackEventId,
      newValue: { eventType, processed: newProcessed, failure: failureReason ?? null } as any,
    },
  }).catch(() => {});
});

// =============================================================================
// ALAT Pay Webhook Route Scaffold
// -----------------------------------------------------------------------------
// Security (defense in depth, 4 layers):
//   1. Warn-only IP whitelist: ALAT outgoing webhook IP = 74.178.162.156
//      (docs: Webhook Validation page, IP Whitelisting section)
//   2. HMAC-SHA256 signature over raw body via x-signature header
//      (header = Base64(HMAC-SHA-256(raw_body, WEBHOOK_SECRET)))
//   3. DB UNIQUE(alatpayEventId) — ground-truth idempotency guard
//   4. BullMQ jobId = alatpayEventId — in-memory dedup for fast path
//
// ALAT retry schedule (from docs: Implementing Webhook Retries):
//   Attempt 1: at delivery.  Attempt 2: +30min.  Attempt 3: +1h.  Attempt 4: +24h.
// Any non-2xx response triggers retries → we ALWAYS return 200 unless HMAC fails.
//
// Status mapping (from setup-webhook-url sample payload): "completed" = SUCCESS.
// Value.Data.Status ∈ { completed, failed, pending, cancelled, ... }
// =============================================================================

function extractAlatpayEventId(body: AlatpayWebhookEnvelope): string | null {
  const id = body?.Value?.Data?.Id ?? (body as any)?.Value?.Data?.id ?? (body as any)?.id ?? (body as any)?.Id;
  if (id === null || id === undefined) return null;
  const s = String(id).trim();
  return s.length === 0 ? null : s;
}

router.post('/alatpay', async (req: Request, res: Response) => {
  // ---------------------------------------------------------------------------
  // Step 1 — IP whitelist WARN-only layer (non-blocking; HMAC alone is
  // authoritative for accept/reject decisions).
  // ---------------------------------------------------------------------------
  try {
    const clientIp =
      (req.headers['x-forwarded-for'] as string)?.split(',')[0]?.trim() ??
      (req.headers['x-real-ip'] as string) ??
      (req.socket?.remoteAddress as string) ??
      req.ip ??
      null;
    if (!isAlatpayWhitelistedIp(clientIp)) {
      // eslint-disable-next-line no-console
      console.warn(
        '[webhook:alatpay] IP not in ALAT official whitelist 74.178.162.156 — still validating signature. IP=' + clientIp,
      );
    }
  } catch {
    /* ignore */
  }

  // ---------------------------------------------------------------------------
  // Step 2 — HMAC signature verification (AUTHORITATIVE).
  // HMAC is the authoritative accept/reject decision. We:
  //   - accept signature header names: x-alatpay-signature, alatpay-signature, x-signature (compat)
  //   - if signature is missing/invalid: return HTTP 403 with { message: 'Invalid HMAC' } and STOP processing
  //   - if signature is valid: continue processing
  // IP whitelist check remains WARN-only; HMAC failure hard-blocks.
  // ---------------------------------------------------------------------------
  const rawBody: Buffer | string =
    (req as any).rawBody instanceof Buffer
      ? (req as any).rawBody
      : typeof (req as any).rawBody === 'string'
      ? (req as any).rawBody
      : '';
  const signature =
    req.header('x-alatpay-signature') ??
    req.header('alatpay-signature') ??
    req.header('x-signature') ??
    undefined;
  const bodyLen = Buffer.isBuffer(rawBody) ? rawBody.length : String(rawBody ?? '').length;
  if (!signature || !verifyAlatpayHmac(rawBody, signature)) {
    // eslint-disable-next-line no-console
    console.warn(
      `[webhook:alatpay] signature ${signature ? 'INVALID' : 'MISSING'} — REJECTING with 403. bodyLen=${bodyLen} headers.sig=${signature ? 'present' : 'none'}`,
    );
    return res.status(403).json({ message: 'Invalid HMAC' });
  }
  // eslint-disable-next-line no-console
  console.info(`[webhook:alatpay] signature VALID. bodyLen=${bodyLen}`);

  // ---------------------------------------------------------------------------
  // Step 3 — Parse envelope + extract event/transaction references.
  // Support both legacy { Value: { Data: {...} } } and documented lowercase
  // { data: { id, status, ... } } envelope shapes via canonical normalizer.
  // ---------------------------------------------------------------------------
  const body: AlatpayWebhookEnvelope = req.body ?? {};
  const norm = normalizeAlatpayWebhookEnvelope(body);
  // =========================================================================
  // ISSUE: alatpay data.id / Value.Data.Id semantic = ASSUMPTION A
  // (transaction ID, per /transactions/{id} endpoint working evidence).
  // NOT PROVEN to be a UNIQUE DELIVERY/EVENT ID.
  // THUS: we CANNOT use data.id directly as UNIQUE key alatpayEventId in
  // webhook_events because a later status transition (pending→completed)
  // sharing the same trans UUID would be suppressed (update: {}) AND BullMQ
  // dedup would ignore the job, leaving the student PENDING forever.
  // FIX — derive alatpayEventId from the HMAC-AUTHENTICATED raw request
  // body + signature header using HMAC(webhook_secret, "v1|len(body)|len(sig)|body|sig")
  // → base64url of 43 chars. This:
  //    • keeps byte-identical retries IDEMPOTENT (same key);
  //    • allows status transitions through (body JSON differs → new key);
  //    • keyed HMAC prevents attacker poisoning of UNIQUE constraint;
  //    • NO DB MIGRATION — alatpayEventId UNIQUE(String?) schema already
  //      accepts arbitrary strings up to its size (255 or default; 43+5=48
  //      chars is well below limit).
  // Constants ALATPAY_IDEVENT_ID_SEMANTIC* = exported from utils/alatpay.ts
  // with the full proof statement. Operator may inspect them for audit.
  // =========================================================================
  // (ALATPAY_IDEVENT_ID_SEMANTIC, ALATPAY_IDEVENT_ID_SEMANTIC_PROOF imported
  //  but intentionally referenced here with void to silence unused-import
  //  warnings; the canonical comment block above re-states the design so
  //  maintainers don't need to cross files.)
  void ALATPAY_IDEVENT_ID_SEMANTIC;
  void ALATPAY_IDEVENT_ID_SEMANTIC_PROOF;
  let alatpayEventId: string;
  try {
    alatpayEventId = deriveAlatpayWebhookEventId(rawBody, signature);
  } catch (err) {
    // Event-key derivation only throws when ALATPAY_WEBHOOK_SECRET env is
    // missing (derive no longer generates synthetic fallback secrets — fail
    // closed). 503 so provider retries with the same payload → safe.
    // eslint-disable-next-line no-console
    console.error('[webhook:alatpay] deriveAlatpayWebhookEventId failed (secret missing/config)', {
      error: redactErrorForLog(err),
    });
    return res.status(503).json({
      status: 'error',
      received: false,
      reason: 'webhook_persistence_unavailable',
    });
  }
  // The STABLE provider transaction UUID remains norm.Id (still data.id or
  // Value.Data.Id). Used for provider verify, correlation, logs. Distinct
  // from alatpayEventId idempotency key now.
  const providerTransUuid: string | null = norm.Id ?? null;
  // Event type mapping (FAIL-OPEN for pending/unknown — they must NEVER become FAILED automatically):
  //   SUCCESS/COMPLETED/PAID          → charge.success   → provider verify required; money moves only after server-side confirm
  //   FAILED/DECLINED/REJECTED/CANCELLED/CANCELED/EXPIRED  → charge.failed    → confirmed failures only; mark tx FAILED
  //   PENDING/PROCESSING/INITIATED/anything else           → charge.unknown   → ack; status UNCHANGED (never auto-FAIL!)
  const normalizedStatus = normalizeAlatStatus(norm.Status);
  const rawStatusLower = String(norm.Status ?? '').trim().toLowerCase();
  let eventType: 'charge.success' | 'charge.failed' | 'charge.unknown';
  if (normalizedStatus === 'success') {
    eventType = 'charge.success';
  } else if (
    normalizedStatus === 'failed' ||
    rawStatusLower === 'failed' ||
    rawStatusLower === 'declined' ||
    rawStatusLower === 'rejected' ||
    rawStatusLower === 'cancelled' ||
    rawStatusLower === 'canceled' ||
    rawStatusLower === 'expired'
  ) {
    eventType = 'charge.failed';
  } else {
    // pending, processing, initiated, empty, null, or anything unrecognized →
    // DO NOT mark our Bells tx as FAILED. Keep status unchanged; server-side
    // reconcile/reverify webhooks or explicit provider confirmations can resolve later.
    eventType = 'charge.unknown';
  }
  const orderId = norm.OrderId ?? undefined;
  const customerTxId = norm.Customer?.TransactionId ?? undefined;
  const transactionRef =
    orderId ?? customerTxId ?? (providerTransUuid ? providerTransUuid : undefined);

  if (!alatpayEventId || alatpayEventId.length < 8) {
    // eslint-disable-next-line no-console
    console.warn('[webhook:alatpay] event id derivation failed (unexpected) — 503 to force provider retry.');
    return res.status(503).json({
      status: 'error',
      received: false,
      reason: 'webhook_persistence_unavailable',
    });
  }

  // ---------------------------------------------------------------------------
  // Step 4 — DB idempotency guard (UNIQUE alatpayEventId).
  // ---------------------------------------------------------------------------
  try {
    await prisma.webhookEvent.upsert({
      where: { alatpayEventId },
      update: {},
      create: {
        paystackEventId: null,
        alatpayEventId,
        eventType,
        transactionReference: transactionRef,
        payload: safePayload(body),
        isProcessed: false,
      },
      select: { id: true },
    });
  } catch (err) {
    // PERSISTENCE FAILURE → DO NOT return HTTP 200.
    // If we ack 200 without a durable webhook_event row, the provider may stop
    // retrying and the callback final UUID is lost → exactly the production
    // incident (tx PENDING forever, recon cannot recover).
    // Return HTTP 503 so ALATPay retries; deterministic alatpayEventId means
    // retries are idempotent and will use the same event key.
    // eslint-disable-next-line no-console
    console.error('[webhook:alatpay] prisma.upsert webhookEvent FAILED — returning 503 for provider retry', {
      error: redactErrorForLog(err),
    });
    return res.status(503).json({
      status: 'error',
      received: false,
      reason: 'webhook_persistence_unavailable',
    });
  }

  // ---------------------------------------------------------------------------
  // Step 5 — Kick off async handling via BullMQ dedup job + return 200 fast.
  //
  // BullMQ jobId policy:
  //   - BullMQ v5 disallows colons in custom job IDs. The DB event id format
  //     "awv1:{base64url}" contains colons → UNSAFE to embed directly.
  //   - STABLE jobIds (per event) are also UNSAFE here: BullMQ retains failed
  //     jobs (removeOnFail: 5000). If a previous dispatch ended in failed job
  //     state AND the provider retries after 503, reusing the same stable id
  //     would cause JobIdAlreadyExistsError / dispatch failure, stranding the
  //     unprocessed event.
  //   - Therefore: use a per-attempt unique BullMQ-safe jobId with a timestamp
  //     + random nonce via makeAlatpayWebhookJobId. Database alatpayEventId
  //     @unique remains the canonical dedup key (worker checks isProcessed
  //     before any financial action). Two parallel HTTP arrivals → two
  //     separate BullMQ jobs, but the worker will race + one early-returns,
  //     so no double credit.
  // ---------------------------------------------------------------------------
  try {
    let safeJobId = makeAlatpayWebhookJobId(alatpayEventId);
    if (!isBullmqSafeJobId(safeJobId)) {
      // Belt: never pass unsafe id to BullMQ. Re-munge deterministically.
      const buf = Buffer.from(safeJobId, 'utf-8').toString('base64url');
      safeJobId = 'alatpay_wh_' + Date.now().toString(36) + '_' + buf.slice(0, 40);
    }
    await dispatchJob(
      'alatpay.webhook',
      { alatpayEventId, eventType, receivedAt: new Date().toISOString() },
      {
        jobId: safeJobId,
        deduplicate: true,
        priority: 'high',
        retries: 4,
      },
    );
  } catch (err) {
    // DISPATCH FAILURE → DO NOT return HTTP 200.
    // The DB row has been written (isProcessed=false, which is correct — we
    // never set it to true from the route). But if no BullMQ job exists AND
    // there is no guaranteed unprocessed-event sweeper (today there is NOT),
    // then returning 200 would strand the event. Return 503 so provider may
    // retry: on retry alatpayEventId is identical (deterministic) so DB
    // upsert is a no-op and dispatch is attempted fresh; no double credit
    // can occur because of idempotent keys AND handler's verifyPayment
    // authoritativeness.
    // eslint-disable-next-line no-console
    console.error('[webhook:alatpay] dispatchJob(alatpay.webhook) FAILED after retries. Returning 503 for provider retry.', {
      eventId: alatpayEventId,
      error: redactErrorForLog(err),
    });
    return res.status(503).json({
      status: 'error',
      received: false,
      reason: 'webhook_persistence_unavailable',
    });
  }

  return res.status(200).json({
    status: 'ok',
    received: true,
    eventId: alatpayEventId,
    eventType,
    transactionRef,
  });
});

// =============================================================================
// ALAT Pay webhook handler — registered at module import.
// -----------------------------------------------------------------------------
// Correlation (A -> B -> C -> D):
//   A) internal transaction_id from Customer.Metadata (strongest)
//   B) Bells internal payment reference (PAY-XXXX) — may come from:
//        - Metadata.bells_payment_reference  OR
//        - OrderId with WEMA- prefix stripped
//   C) stored init/session/order reference (WEMA-/paykXXX)
//   D) final provider transaction UUID if already persisted
//
// After locating a single unambiguous Bells transaction, the AUTHORITATIVE
// verify ref (for AlatpayProvider.verify) is the FINAL provider transaction
// UUID (Value.Data.Id or Customer.TransactionId-UUID-shape), NOT the OrderId
// nor the init paymentReference.
//
// Provider server-side verification remains authoritative; webhook Status
// alone never writes SUCCESS.
// =============================================================================
registerHandler('alatpay.webhook', async (payload, _ctx) => {
  const { alatpayEventId, eventType, forceReprocess } = payload as {
    alatpayEventId: string;
    eventType: string;
    forceReprocess?: boolean;
  };
  const row = await prisma.webhookEvent.findUnique({
    where: { alatpayEventId },
  });
  if (!row) return;
  if (row.isProcessed && !forceReprocess) return;

  let newProcessed = false;
  let failureReason: string | null = null;
  const envelope: AlatpayWebhookEnvelope | null = row.payload as any;
  const norm = normalizeAlatpayWebhookEnvelope(envelope ?? {});

  // 1. Extract raw fields (use canonical normalizer — supports both
  //    Value.Data.Id/Status/OrderId/Customer AND documented lowercase data.id/status/orderId/customer)
  const dataId = norm.Id;
  const orderIdRaw = norm.OrderId;
  const customerTxIdRaw = norm.Customer?.TransactionId ?? null;
  const sessionIdRaw = norm.SessionId;
  // Final authoritative ALATPAY transaction UUID for /transactions/{id} verify.
  // STRICT: only UUID-v4 shaped values are accepted. WEMA order refs, payk...
  // init/session refs, event identifiers, and short non-UUID strings are all
  // explicitly rejected. The verify endpoint only accepts the UUID form we
  // confirmed in production. Falls back only if explicitly UUID-shaped.
  const customerTxIdUuid: string | null =
    customerTxIdRaw && typeof customerTxIdRaw === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(customerTxIdRaw.trim())
      ? customerTxIdRaw.trim()
      : null;
  const finalTxId: string | null =
    selectAlatpayFinalTxId(envelope, customerTxIdUuid) ?? customerTxIdUuid;

  // 2. Parse Customer.Metadata safely (object or string JSON)
  const customerMeta: AlatpayCustomerMetadata | null = parseAlatpayCustomerMetadata(norm.Customer?.Metadata ?? null);
  const metaTxId = customerMeta?.transaction_id ?? null;
  const metaBellsRef = customerMeta?.bells_payment_reference ?? null;

  // 3. Bells reference from metadata or by stripping WEMA- prefix from orderId
  const inferredBellsRef: string | null =
    (metaBellsRef && typeof metaBellsRef === 'string' ? metaBellsRef : null) ||
    (orderIdRaw && orderIdRaw.startsWith('WEMA-') ? orderIdRaw.slice('WEMA-'.length) : null);

  // 4. Locate Bells transaction deterministically (ties -> ambiguity, no money touched)
  const { PaymentService } = await import('../services/payment');
  const locate = await PaymentService.locateAlatpayTransactionFromWebhook({
    transaction_id_from_metadata: metaTxId,
    bells_payment_reference: inferredBellsRef,
    order_reference: orderIdRaw,
    init_payment_reference: customerTxIdRaw && !/^[0-9a-fA-F-]{8}-[0-9a-fA-F]{4}-/.test(customerTxIdRaw) ? customerTxIdRaw : null,
    session_id: sessionIdRaw,
    final_transaction_id: finalTxId,
  });

  // Sanitized diagnostic (never include customer PII/secrets)
  const diag = (reason: string) =>
    `[alatpay webhook ${eventType}] ${reason}; eventId=${alatpayEventId.slice(0, 40)} orderId=${orderIdRaw ? `${orderIdRaw.slice(0, 40)}` : 'null'} finalTxIdPresent=${!!finalTxId}`;

  try {
    switch (eventType) {
      case 'charge.success': {
        if ('ambiguity' in locate) {
          failureReason = diag(`correlation ambiguous: ${locate.diagnostic}; retry skipped to prevent double credit`);
          newProcessed = false;
          break;
        }
        if ('notFound' in locate) {
          failureReason = diag(`no Bells transaction found: ${locate.diagnostic}`);
          newProcessed = false;
          break;
        }
        // Authoritative verify reference: the actual final ALATPAY transaction UUID.
        // If for any reason we don't have a final UUID, we CANNOT safely call verify,
        // because OrderId and init paymentReference are not valid for /transactions/{uuid}.
        const providerVerifyRef = finalTxId;
        if (!providerVerifyRef || !String(providerVerifyRef).trim()) {
          failureReason = diag('missing authoritative final provider transaction UUID; cannot safely call /transactions verify endpoint');
          newProcessed = false;
          break;
        }
        const result = await PaymentService.verifyPayment(locate.reference, {
          providerReference: providerVerifyRef,
          expectedTransactionId: locate.id,
        });
        if (result.verified || (result as any).status === 'SUCCESS') {
          newProcessed = true;
        } else {
          failureReason =
            (result as any).reason ||
            'verifyPayment returned verified=false (underpaid/overpaid/non-success status)';
          newProcessed = false;
        }
        break;
      }
      case 'charge.failed': {
        // SAFETY: Only mark FAILED when provider status is explicitly a
        // confirmed failure/cancellation (FAILED/DECLINED/REJECTED/CANCELLED/EXPIRED).
        // NEVER downgrade SUCCESS, UNDERPAID, OVERPAID, REVERSED. Also never mark
        // anything without an exact single correlated Bells transaction.
        if ('ambiguity' in locate) {
          failureReason = diag(`correlation ambiguous for charge.failed: ${locate.diagnostic}; deliberately not marking FAILED to prevent double-bookkeeping`);
          newProcessed = false;
          break;
        }
        if ('notFound' in locate) {
          // unknown order = no record to update, still ack event processed
          newProcessed = true;
          break;
        }
        const existing = await prisma.transaction.findUnique({
          where: { id: locate.id },
          select: { id: true, status: true, userId: true },
        });
        if (!existing) {
          newProcessed = true;
          break;
        }
        // NEVER DOWNGRADE terminal success rows
        if (
          existing.status === 'SUCCESS' ||
          existing.status === 'UNDERPAID' ||
          existing.status === 'OVERPAID' ||
          existing.status === 'REVERSED'
        ) {
          newProcessed = true;
          break;
        }
        await prisma.transaction.updateMany({
          where: { id: existing.id, status: 'PENDING' as any },
          data: { status: 'FAILED' as any, underpaidReason: `alatpay event ${eventType} / ${norm.Status ?? 'unknown'}`.slice(0, 190) },
        });
        await prisma.auditLog
          .create({
            data: {
              action: 'PAYMENT_FAILED',
              entityType: 'TRANSACTION',
              entityId: String(existing.id),
              userId: existing.userId ?? null,
              newValue: {
                alatpayEvent: eventType,
                rawStatus: norm.Status ?? null,
                finalTxIdPresent: !!finalTxId,
                orderId: orderIdRaw?.slice(0, 80) ?? null,
              } as any,
            },
          })
          .catch(() => {});
        newProcessed = true;
        break;
      }
      case 'charge.unknown': {
        // Provider sent pending / processing / initiated / null / empty / unrecognized status.
        // NEVER mark a Bells transaction FAILED based on this class of webhook event.
        // ACK the event (to avoid provider retries) but leave the transaction status
        // UNCHANGED. Subsequent explicit provider verify (reverify endpoint, reconcile
        // worker, or a later confirmed charge.success / charge.failed webhook) can resolve.
        // SUCCESS transactions remain SUCCESS (preserved). PENDING stay PENDING.
        failureReason =
          diag(
            `provider status=${JSON.stringify(norm.Status ?? null)} is not a confirmed success nor confirmed failure. ` +
            `Acking webhook; leaving transaction status UNCHANGED (not FAILED, not SUCCESS). ` +
            `correlation=${'ambiguity' in locate ? 'AMBIGUOUS' : 'notFound' in locate ? 'NOT_FOUND' : 'FOUND id=' + locate.id}`,
          );
        newProcessed = true;
        break;
      }
      default:
        // Unknown event — still ack, never touch money
        newProcessed = true;
    }
  } catch (err) {
    const redacted = redactErrorForLog(err);
    failureReason = redacted.stack ?? redacted.message ?? 'unknown';
    newProcessed = false;
  }

  const updatedEvent = await prisma.webhookEvent.update({
    where: { alatpayEventId },
    data: {
      isProcessed: newProcessed,
      processedAt: newProcessed ? new Date() : null,
      attempts: { increment: 1 },
      lastError: newProcessed ? null : failureReason,
      transactionReference:
        'id' in locate && locate.reference ? locate.reference : row.transactionReference ?? undefined,
    },
    select: { attempts: true, transactionReference: true, id: true },
  });

  if (!newProcessed && updatedEvent.attempts >= 3) {
    try {
      const ref = updatedEvent.transactionReference ?? ('id' in locate ? locate.reference : null) ?? alatpayEventId;
      void AdminNotificationService.emitWebhookFail3(ref);
    } catch (notifErr) {
      console.warn('[webhook:alatpay handler] emitWebhookFail3 failed:', redactForLog((notifErr as Error)?.message ?? notifErr, 300));
    }
  }

  await prisma.auditLog
    .create({
      data: {
        action: newProcessed ? 'WEBHOOK_PROCESSED' : 'WEBHOOK_FAILED',
        entityType: 'WEBHOOK_EVENT',
        entityId: alatpayEventId,
        newValue: {
          provider: 'ALATPAY',
          eventType,
          processed: newProcessed,
          failure: failureReason ?? null,
          correlation: 'id' in locate ? { tier: 'located', id: locate.id, ref: locate.reference.slice(0, 40) } : locate,
          finalTxIdPresent: !!finalTxId,
        } as any,
      },
    })
    .catch(() => {});
});

// =============================================================================
// ALATPAY FALLBACK RECONCILIATION WORKER (safe bounded background only)
// -----------------------------------------------------------------------------
// Trigger paths:
//   1. Periodic scheduled job every 10 minutes  (alatpay.recon.schedule)
//      Dispatches per-transaction recon jobs only when:
//        - tx.gateway == ALATPAY
//        - tx.status is still PENDING/INITIATED
//        - tx.createdAt is older than 2 minutes (allow webhook/callback)
//        - tx has a stored final_transaction_id (v4 UUID) OR stored order_ref
//      Max batch: 20 transactions per interval (bounded).
//
//   2. On-demand reverification (Task 3) may dispatch alatpay.recon directly.
//
// Worker only trusts:
//   - FINAL PROVIDER TRANSACTION UUID (strict v4 UUID) for /transactions/{uuid}
//   - existing stored reference association from initiate payload
//   - authenticated ownership check on backend (tx.userId check inside handler)
//
// Never invent provider UUIDs from OrderId/WEMA reference/amount alone.
// If no trustworthy final UUID is associated with the pending transaction,
// log SKIP and keep the transaction pending (do not invent success).
// =============================================================================
registerHandler('alatpay.recon.schedule', async (_payload, ctx) => {
  try {
    const { PaymentService } = await import('../services/payment');
    if (typeof (PaymentService as any).reconcilePendingAlatpayBatch !== 'function') {
      console.warn('[alatpay.recon.schedule] reconcilePendingAlatpayBatch not available; skip batch.');
      return;
    }
    const { totalEnqueued, skippedNoId, scanned } = await (PaymentService as any).reconcilePendingAlatpayBatch({
      minAgeMs: 2 * 60 * 1000,
      limit: 20,
    });
    console.info(
      `[alatpay.recon.schedule] scanned=${scanned} enqueued=${totalEnqueued} skippedNoFinalId=${skippedNoId} attempt=${ctx.attempt}`,
    );
  } catch (err) {
    console.error('[alatpay.recon.schedule] failed:', redactForLog((err as Error)?.message ?? err, 300));
  }
});

registerHandler('alatpay.recon', async (payload, ctx) => {
  const p = payload as any;
  const txId: number = Number(p?.transactionId);
  if (!Number.isFinite(txId) || txId <= 0) return;
  const refOverride: string | undefined =
    typeof p?.providerReference === 'string' && (p as any).providerReference.trim()
      ? (p as any).providerReference.trim()
      : undefined;
  try {
    const tx = await prisma.transaction.findUnique({
      where: { id: txId },
      select: {
        id: true, reference: true, status: true, gateway: true, expectedAmount: true,
        alatpayFinalTransactionId: true, alatpayOrderReference: true,
        alatpayInitPaymentReference: true, alatpaySessionId: true, updatedAt: true,
      },
    });
    if (!tx) return;
    if (tx.gateway !== 'ALATPAY') return;
    if (tx.status === 'SUCCESS' || tx.status === 'OVERPAID' || tx.status === 'UNDERPAID' || tx.status === 'REVERSED') return;
    const finalTxId: string | null =
      refOverride && typeof refOverride === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(refOverride.trim())
        ? refOverride.trim()
        : (tx.alatpayFinalTransactionId as any) ?? null;
    if (!finalTxId) {
      console.info(
        `[alatpay.recon] SKIP_NO_FINAL_UUID tx=${tx.id} ref=${tx.reference.slice(0, 40)} attempt=${ctx.attempt}`,
      );
      return;
    }
    const { PaymentService } = await import('../services/payment');
    const result = await PaymentService.verifyPayment(tx.reference, {
      providerReference: finalTxId,
      expectedTransactionId: tx.id,
    });
    const ok = !!result.verified || (result as any).status === 'SUCCESS';
    console.info(
      `[alatpay.recon] TX${tx.id} verified=${ok} status=${(result as any).status || 'unknown'} finalTxId=${finalTxId.slice(0, 40)} attempt=${ctx.attempt}`,
    );
    // Attempt-0 also log the correlation success/failure for bursary audit:
    try {
      await prisma.auditLog.create({
        data: {
          action: ok ? 'RECONCILED_SUCCESS' : 'RECONCILE_NO_CHANGE',
          entityType: 'TRANSACTION',
          entityId: String(tx.id),
          newValue: {
            provider: 'ALATPAY',
            finalTxId,
            verifyResultStatus: (result as any).status || null,
            verified: ok,
            reason: (result as any).reason || null,
            jobAttempt: ctx.attempt,
          } as any,
        },
      });
    } catch { /* ignore */ }
  } catch (err) {
    console.error(`[alatpay.recon] tx=${txId} error attempt=${ctx.attempt}:`, redactForLog((err as Error)?.message ?? err, 300));
    throw err; // allow BullMQ retry (topic: 3 retries + backoff)
  }
});

// -----------------------------------------------------------------------------
// Boot: enqueue a single schedule-repeat job when Redis is available.
// Uses a singleton repeat key so restarts do not duplicate the schedule.
// Fallback: schedule a Node setTimeout every 10 minutes if Redis is down.
// -----------------------------------------------------------------------------
(function bootstrapAlatpayReconScheduler() {
  if (process.env.NODE_ENV === 'test' || process.env.QUEUE_DISABLE_WORKERS === 'true') return;
  const schedule = async () => {
    try {
      await dispatchJob(
        'alatpay.recon.schedule' as any,
        { boot: new Date().toISOString() },
        { deduplicate: true, priority: 'low', retries: 0 },
      );
    } catch (_) { /* sync fallback runs via setInterval below if Redis unavailable */ }
  };
  // Initial run ~1 minute after process start.
  const initialDelay = 60 * 1000;
  const intervalMs = 10 * 60 * 1000;
  setTimeout(() => { void schedule(); }, initialDelay).unref?.();
  setInterval(() => { void schedule(); }, intervalMs).unref?.();
})();

export default router;
