// =============================================================================
// Paystack Helpers — HMAC signature verification, reference generators
// -----------------------------------------------------------------------------
//   - verifyHmac: compare x-paystack-signature header against raw body using
//     PAYSTACK_SECRET_KEY (or explicit PAYSTACK_WEBHOOK_SECRET if set) with
//     HMAC-SHA512 — as required by Paystack docs § "Verifying Webhook events".
//   - Reference generators (TR-1.8, §18): INV-YYYY-NNNNNN, PAY-YYYYMMDD-XXXXXX,
//     REC-YYYY-NNNNNN, VER-24-random-hex. All use crypto.randomInt/bytes for
//     collision resistance and are truncated to manageable lengths.
//
// IMPORTANT: verifyHmac MUST be run on the UNPARSED raw body (req.rawBody as
// Buffer), NOT JSON.stringify(req.body), because JSON.parse + serialize can
// re-order keys, re-encode unicode, or change whitespace which would produce
// a completely different HMAC digest (classic webhook verification bug).
// =============================================================================

import { createHmac, createHash, randomBytes } from 'crypto';

/**
 * Compare two signatures in constant time to avoid timing side-channels.
 * (Timing attacks on HMAC comparison: a malicious client could, in theory,
 *  measure microsecond differences per byte in the "bad signature" path
 *  and byte-by-byte brute-force the correct HMAC. Node's crypto.timingSafeEqual
 *  eliminates this class of bugs as long as both buffers have equal length.)
 */
export function constantTimeEqual(a: Buffer, b: Buffer): boolean {
  if (a.length !== b.length) return false;
  const { timingSafeEqual } = require('crypto');
  try {
    return timingSafeEqual(a, b);
  } catch {
    // Fallback for very old Node versions where timingSafeEqual throws.
    let diff = 0;
    for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
    return diff === 0;
  }
}

/**
 * Validate `x-paystack-signature` header against the raw request body.
 *
 * @param rawBody    - Raw, unmodified bytes of the Paystack request (Buffer
 *                     or utf-8 string). This MUST come from the `verify` hook
 *                     registered with express.json() — never re-serialize a
 *                     parsed body.
 * @param headerSig  - Value of the `x-paystack-signature` request header
 *                     (lower-case hex). Pass `undefined` if missing; the
 *                     function will return `false` rather than throwing.
 * @returns true if signature is valid, false otherwise.
 */
export function verifyPaystackHmac(
  rawBody: Buffer | string,
  headerSig?: string | undefined,
): boolean {
  if (!headerSig || headerSig.length !== 128) return false;
  const key =
    (process.env.PAYSTACK_WEBHOOK_SECRET && process.env.PAYSTACK_WEBHOOK_SECRET.trim()) ||
    process.env.PAYSTACK_SECRET_KEY ||
    '';
  if (!key) return false;

  const digest = createHmac('sha512', key)
    .update(typeof rawBody === 'string' ? Buffer.from(rawBody, 'utf8') : rawBody)
    .digest('hex');

  return constantTimeEqual(Buffer.from(digest, 'hex'), Buffer.from(headerSig, 'hex'));
}

// =============================================================================
// DETERMINISTIC WEBHOOK EVENT IDENTITY (P0 fix)
// -----------------------------------------------------------------------------
// The documented Paystack webhook envelope is `{ event, data }` — there is NO
// standard top-level event/delivery id. The previous implementation required a
// non-standard top-level `body.id` and ACKNOWLEDGED (HTTP 200) with processing
// SKIPPED whenever it was absent, silently discarding legitimate financial
// events (e.g. a real `charge.success`). That is a production money-loss bug.
//
// We therefore derive the idempotency key SERVER-SIDE from the EXACT verified
// raw request body: `ps_wh_v1_<sha256(rawBody)>`. Properties:
//   • identical retry (byte-identical body)  → IDENTICAL key → idempotent;
//   • changed payload (different status etc.) → DIFFERENT key → processed;
//   • the key is derived ONLY from already-signature-verified bytes, so a
//     client cannot forge/poison it without breaking the HMAC check first;
//   • BullMQ-safe charset (^[A-Za-z0-9_-]+$) and < 191 chars (MySQL default
//     VarChar length for the WebhookEvent.paystackEventId @unique column), so
//     the DB UNIQUE constraint remains the authoritative idempotency guard.
// =============================================================================
export function derivePaystackWebhookEventId(rawBody: Buffer | string): string {
  const bodyBuf = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(String(rawBody ?? ''), 'utf-8');
  const digest = createHash('sha256').update(bodyBuf).digest('hex');
  return `ps_wh_v1_${digest}`;
}

/** BullMQ-safe job id derived from the same deterministic identity (no colon). */
export function makePaystackWebhookJobId(paystackEventId: string): string {
  const safe = String(paystackEventId ?? '').replace(/[^A-Za-z0-9_-]/g, '-');
  return `paystack-webhook-${safe}`.slice(0, 180);
}

// =============================================================================
// PAYSTACK SIGNATURE VERIFICATION — dual scheme (modern + legacy)
// -----------------------------------------------------------------------------
// Legacy (DEPRECATED, still sent by existing Paystack webhook configs):
//   header `x-paystack-signature` = HMAC-SHA512(rawBody, SECRET) hex (128 chars).
//   Handled by verifyPaystackHmac() above. RETAINED until production is
//   independently verified to use the modern scheme — do NOT remove here.
//
// Modern (current Paystack scheme): header `Paystack-Signature` of the form
//   `t=<unix-seconds>,v1=<hex>,v1=<hex>...`
//   signed_payload = `${t}.${rawBody}`
//   expected       = HMAC-SHA512(signed_payload, SIGNING_SECRET) hex
//   where SIGNING_SECRET is the full `whsec_...` webhook signing secret
//   (NOT the API secret key). Multiple `v1` values are accepted so a secret
//   can be ROTATED without dropping deliveries. A ±300s timestamp tolerance
//   bounds replay.
// =============================================================================

export const PAYSTACK_SIGNATURE_TOLERANCE_SECONDS = 300;

export function getPaystackSigningSecret(): string {
  return (process.env.PAYSTACK_WEBHOOK_SIGNING_SECRET && process.env.PAYSTACK_WEBHOOK_SIGNING_SECRET.trim()) || '';
}

/** Parse a modern `t=...,v1=...` signature header. Returns null when malformed. */
export function parsePaystackSignatureHeader(
  header: string | undefined | null,
): { t: number; v1: string[] } | null {
  if (!header || typeof header !== 'string') return null;
  let t: number | null = null;
  const v1: string[] = [];
  for (const raw of header.split(',')) {
    const seg = raw.trim();
    if (!seg) continue;
    const eq = seg.indexOf('=');
    if (eq <= 0) return null; // malformed segment (no key/value boundary)
    const key = seg.slice(0, eq).trim();
    const val = seg.slice(eq + 1).trim();
    if (key === 't') {
      const n = Number(val);
      if (!Number.isFinite(n) || n <= 0) return null;
      t = n;
    } else if (key === 'v1') {
      if (val) v1.push(val);
    }
  }
  if (t === null || v1.length === 0) return null;
  return { t, v1 };
}

/**
 * Verify a modern `Paystack-Signature` header against the raw body.
 * Returns false (never throws) for a malformed header, a missing signing
 * secret, an out-of-tolerance timestamp, or a non-matching signature.
 */
export function verifyPaystackSignatureHeader(
  rawBody: Buffer | string,
  header: string | undefined | null,
  opts?: { now?: Date; toleranceSeconds?: number; signingSecretOverride?: string },
): boolean {
  const parsed = parsePaystackSignatureHeader(header);
  if (!parsed) return false;
  const key = opts?.signingSecretOverride ?? getPaystackSigningSecret();
  if (!key) return false;

  const nowSec = Math.floor((opts?.now?.getTime() ?? Date.now()) / 1000);
  const tolerance = opts?.toleranceSeconds ?? PAYSTACK_SIGNATURE_TOLERANCE_SECONDS;
  if (Math.abs(nowSec - parsed.t) > tolerance) return false;

  const bodyBuf = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(String(rawBody ?? ''), 'utf-8');
  const signedPayload = Buffer.concat([Buffer.from(`${parsed.t}.`, 'utf-8'), bodyBuf]);
  const expectedHex = createHmac('sha512', key).update(signedPayload).digest('hex');
  const expectedBuf = Buffer.from(expectedHex, 'hex');

  for (const candidate of parsed.v1) {
    if (!/^[0-9a-fA-F]+$/.test(candidate) || candidate.length % 2 !== 0) continue;
    const got = Buffer.from(candidate, 'hex');
    if (got.length === expectedBuf.length && constantTimeEqual(got, expectedBuf)) return true;
  }
  return false;
}

/**
 * Dual-scheme verification used by the webhook route. Accepts the request when
 * EITHER the modern `Paystack-Signature` OR the legacy `x-paystack-signature`
 * verifies. Modern is preferred; legacy is retained for backward compatibility
 * during the migration window.
 */
export function verifyPaystackWebhookSignature(opts: {
  rawBody: Buffer | string;
  modernHeader?: string | undefined | null;
  legacyHeader?: string | undefined | null;
  now?: Date;
}): { ok: boolean; scheme: 'modern' | 'legacy' | 'none' } {
  const modern = opts.modernHeader && String(opts.modernHeader).trim() ? String(opts.modernHeader) : '';
  if (modern) {
    if (verifyPaystackSignatureHeader(opts.rawBody, modern, { now: opts.now })) {
      return { ok: true, scheme: 'modern' };
    }
  }
  const legacy = opts.legacyHeader && String(opts.legacyHeader).trim() ? String(opts.legacyHeader) : '';
  if (legacy && verifyPaystackHmac(opts.rawBody, legacy)) {
    return { ok: true, scheme: 'legacy' };
  }
  return { ok: false, scheme: modern ? 'modern' : legacy ? 'legacy' : 'none' };
}

// =============================================================================
// Reference generators (§18)
// =============================================================================

const BASE36 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';

function randomBase36(len: number): string {
  let out = '';
  const bytes = randomBytes(len);
  for (let i = 0; i < len; i++) out += BASE36[bytes[i] % BASE36.length];
  return out;
}

function pad(n: number, width: number): string {
  const s = String(n);
  return s.length >= width ? s : '0'.repeat(width - s.length) + s;
}

/**
 * Invoice reference — INV/<fiscal-year>/<zero-padded 5-digit counter>
 * Yearly reset: counter starts at 00001 every year (INV/2026/00001, INV/2026/00002 …).
 * Example: INV/2026/00001
 *
 * The counter suffix is provided by the caller (usually from an idempotent
 * yearly-sequenced lookup via `MAX(id)` for the same year or a yearly counter).
 * We do NOT add random suffix bytes — this is a formal financial reference:
 * determinism + perfect sort order are more important than URL obscurity
 * for formal invoice numbers (auditors prefer contiguous, human-typable refs).
 */
export function generateInvoiceReference(nextId: number, year?: string): string {
  const trimmed = year != null ? String(year).trim() : '';
  const fiscal = trimmed.length > 0 ? trimmed : String(new Date().getFullYear());
  return `INV/${fiscal}/${pad(nextId, 5)}`;
}

/**
 * Payment attempt reference — PAY-<YYYYMMDD>-<6-random-base36>
 * Every attempt at paying the SAME invoice gets a NEW PAY- ref; this is how
 * we distinguish attempt 1 from attempt 2 on webhook retries.
 */
export function generatePaymentReference(now?: Date): string {
  const d = now ?? new Date();
  const yyyy = d.getFullYear();
  const mm = pad(d.getMonth() + 1, 2);
  const dd = pad(d.getDate(), 2);
  return `PAY-${yyyy}${mm}${dd}-${randomBase36(6)}`;
}

/**
 * Receipt reference — RCPT/<fiscal-year>/<zero-padded 5-digit counter>
 * Yearly reset: counter starts at 00001 every year (RCPT/2026/00001, RCPT/2026/00002 …).
 * Example: RCPT/2026/00001
 */
export function generateReceiptReference(nextId: number, year?: string): string {
  const fiscal = year ?? String(new Date().getFullYear());
  return `RCPT/${fiscal}/${pad(nextId, 5)}`;
}

/**
 * Import batch reference — IMP-<YYYYMM>-<4-random>
 * Example: IMP-202609-A1B2
 */
export function generateImportReference(now?: Date): string {
  const d = now ?? new Date();
  const yyyy = d.getFullYear();
  const mm = pad(d.getMonth() + 1, 2);
  return `IMP-${yyyy}${mm}-${randomBase36(4)}`;
}

/**
 * Public receipt verification token — 24 random hex chars (§33).
 * Short enough for a QR-code URL, long enough to resist brute-force guessing.
 * Example: VER-7A83F2C19E6B4D50A12F8CE2
 */
export function generateVerificationToken(): string {
  return `VER-${randomBytes(12).toString('hex').toUpperCase()}`;
}

/**
 * Kobo amount helpers (Paystack amounts are always subunits of the currency).
 * For NGN: 1 Naira = 100 Kobo. We use these helpers to make the conversion
 * explicit, because mixing Naira and Kobo arithmetic is a top cause of
 * 100× over/under-charge bugs.
 */
export const kobo = {
  fromNaira: (naira: number): number => Math.round(naira * 100),
  toNaira: (amountKobo: number): number => amountKobo / 100,
  equals: (k1: number, k2: number, toleranceKobo = 0): boolean =>
    Math.abs(k1 - k2) <= toleranceKobo,
};

/**
 * Extract clean typed metadata from a paystack-style metadata object
 * (Paystack only guarantees its metadata is a flat map — never trust deep
 * nesting without runtime type guards).
 */
export function readPaystackMetadata(md: any): {
  studentId?: number;
  matricNumber?: string;
  invoiceId?: string;
  feeId?: string;
  academicSession?: string;
  feeName?: string;
  raw: any;
} {
  const raw = md ?? {};
  const num = (v: any): number | undefined =>
    v === undefined || v === null || v === '' ? undefined : Number.isFinite(Number(v)) ? Number(v) : undefined;
  const str = (v: any): string | undefined => (v === undefined || v === null ? undefined : String(v));
  return {
    studentId: num(raw.student_id),
    matricNumber: str(raw.matric_number),
    invoiceId: str(raw.invoice_id),
    feeId: str(raw.fee_id),
    academicSession: str(raw.academic_session),
    feeName: str(raw.fee_name),
    raw,
  };
}
