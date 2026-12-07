/**
 * Findings #1 + #2 — Paystack webhook identity & dual-scheme signature.
 *
 * #1 (P0): the documented Paystack envelope `{ event, data }` has NO standard
 *          top-level id. The identity MUST be derived server-side from the exact
 *          VERIFIED raw body (`ps_wh_v1_<sha256>`), so a real `charge.success`
 *          without a top-level id is still processed, exact retries are
 *          idempotent, and changed payloads differ.
 * #2 (P1): dual verification — modern `Paystack-Signature: t=..,v1=..` (HMAC-
 *          SHA512 over `${t}.${body}` with the `whsec_...` signing secret,
 *          ±300s tolerance, multiple v1 for rotation) AND the retained legacy
 *          `x-paystack-signature`. Legacy must NOT be removed.
 *
 * All functions here are pure/deterministic — no network, no DB.
 */
import { createHmac, createHash } from 'crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  derivePaystackWebhookEventId,
  makePaystackWebhookJobId,
  verifyPaystackHmac,
  parsePaystackSignatureHeader,
  verifyPaystackSignatureHeader,
  verifyPaystackWebhookSignature,
  PAYSTACK_SIGNATURE_TOLERANCE_SECONDS,
} from '../utils/paystack';

const SIGNING_SECRET = 'whsec_test_signing_secret_do_not_use_in_prod';
const API_SECRET = 'sk_test_api_secret_do_not_use_in_prod';

const envelope = (event: string, extra: Record<string, unknown> = {}) =>
  JSON.stringify({ event, data: { reference: 'PAY-20261207-ABC123', status: 'success', amount: 250000, ...extra } });

describe('Finding #1 — deterministic Paystack webhook event identity', () => {
  it('#1.1 a charge.success envelope WITHOUT a top-level id still yields a key (never skipped)', () => {
    const body = envelope('charge.success');
    // Sanity: no top-level id present.
    expect(JSON.parse(body).id).toBeUndefined();
    const key = derivePaystackWebhookEventId(body);
    expect(key).toMatch(/^ps_wh_v1_[0-9a-f]{64}$/);
  });

  it('#1.2 identical retry (byte-identical body) → IDENTICAL key', () => {
    const body = envelope('charge.success');
    expect(derivePaystackWebhookEventId(body)).toBe(derivePaystackWebhookEventId(body));
  });

  it('#1.3 changed payload → DIFFERENT key', () => {
    const a = derivePaystackWebhookEventId(envelope('charge.success'));
    const b = derivePaystackWebhookEventId(envelope('charge.success', { status: 'failed' }));
    expect(a).not.toBe(b);
  });

  it('#1.4 charge.failed and refund events get distinct keys', () => {
    const failed = derivePaystackWebhookEventId(envelope('charge.failed'));
    const refund = derivePaystackWebhookEventId(envelope('refund.processed'));
    expect(failed).not.toBe(refund);
  });

  it('#1.5 key is DB-column-safe (<=191 chars) and BullMQ-safe jobId derives from it', () => {
    const key = derivePaystackWebhookEventId(envelope('charge.success'));
    expect(key.length).toBeLessThanOrEqual(191);
    const jobId = makePaystackWebhookJobId(key);
    expect(jobId).not.toContain(':');          // BullMQ v5 forbids ':' in custom ids
    expect(jobId.length).toBeLessThanOrEqual(180);
    // Deterministic: same identity → same job id.
    expect(makePaystackWebhookJobId(key)).toBe(jobId);
    // Different identity → different job id.
    expect(makePaystackWebhookJobId(derivePaystackWebhookEventId(envelope('charge.failed')))).not.toBe(jobId);
  });

  it('#1.6 identity is a pure SHA-256 of the exact bytes (namespaced v1)', () => {
    const body = envelope('charge.success');
    const expected = `ps_wh_v1_${createHash('sha256').update(Buffer.from(body)).digest('hex')}`;
    expect(derivePaystackWebhookEventId(body)).toBe(expected);
  });
});

describe('Finding #2 — modern Paystack-Signature header parsing', () => {
  it('#2.1 parses t and multiple v1 values', () => {
    const parsed = parsePaystackSignatureHeader('t=1700000000,v1=aaaa,v1=bbbb');
    expect(parsed).toEqual({ t: 1700000000, v1: ['aaaa', 'bbbb'] });
  });

  it('#2.2 rejects malformed / missing / empty headers without throwing', () => {
    for (const bad of [undefined, null, '', 'garbage', 'v1=aaaa', 't=abc,v1=aaaa', 't=0,v1=aaaa', 't=1700000000']) {
      expect(parsePaystackSignatureHeader(bad as any)).toBeNull();
    }
  });
});

describe('Finding #2 — modern + legacy dual verification', () => {
  // `verifyPaystackWebhookSignature` (unlike the *Header functions) reads the
  // signing secret from the environment — set it for the lifetime of this block.
  const savedEnv = {
    signing: process.env.PAYSTACK_WEBHOOK_SIGNING_SECRET,
    wh: process.env.PAYSTACK_WEBHOOK_SECRET,
    key: process.env.PAYSTACK_SECRET_KEY,
  };
  beforeAll(() => {
    process.env.PAYSTACK_WEBHOOK_SIGNING_SECRET = SIGNING_SECRET;
    delete process.env.PAYSTACK_WEBHOOK_SECRET;
    process.env.PAYSTACK_SECRET_KEY = API_SECRET;
  });
  afterAll(() => {
    if (savedEnv.signing === undefined) delete process.env.PAYSTACK_WEBHOOK_SIGNING_SECRET; else process.env.PAYSTACK_WEBHOOK_SIGNING_SECRET = savedEnv.signing;
    if (savedEnv.wh === undefined) delete process.env.PAYSTACK_WEBHOOK_SECRET; else process.env.PAYSTACK_WEBHOOK_SECRET = savedEnv.wh;
    if (savedEnv.key === undefined) delete process.env.PAYSTACK_SECRET_KEY; else process.env.PAYSTACK_SECRET_KEY = savedEnv.key;
  });

  const now = new Date('2026-12-07T10:00:00Z');
  const nowSec = Math.floor(now.getTime() / 1000);
  const signModern = (body: string, secret: string, t = nowSec, v1Values?: string[]) => {
    const sig = createHmac('sha512', secret).update(Buffer.concat([Buffer.from(`${t}.`, 'utf-8'), Buffer.from(body)])).digest('hex');
    const vals = v1Values ?? [sig];
    return `t=${t},${vals.map((v) => `v1=${v}`).join(',')}`;
  };

  it('#2.3 modern header with correct whsec secret verifies', () => {
    const body = envelope('charge.success');
    const header = signModern(body, SIGNING_SECRET);
    expect(verifyPaystackSignatureHeader(body, header, { now, signingSecretOverride: SIGNING_SECRET })).toBe(true);
  });

  it('#2.4 wrong signing secret fails; ±300s tolerance rejects an old timestamp', () => {
    const body = envelope('charge.success');
    expect(verifyPaystackSignatureHeader(body, signModern(body, 'whsec_wrong'), { now, signingSecretOverride: SIGNING_SECRET })).toBe(false);
    const staleT = nowSec - (PAYSTACK_SIGNATURE_TOLERANCE_SECONDS + 10);
    expect(verifyPaystackSignatureHeader(body, signModern(body, SIGNING_SECRET, staleT), { now, signingSecretOverride: SIGNING_SECRET })).toBe(false);
  });

  it('#2.5 multiple v1 values allow secret ROTATION (any match wins)', () => {
    const body = envelope('charge.success');
    const correct = createHmac('sha512', SIGNING_SECRET).update(Buffer.concat([Buffer.from(`${nowSec}.`, 'utf-8'), Buffer.from(body)])).digest('hex');
    const header = signModern(body, SIGNING_SECRET, nowSec, ['deadbeef', correct]);
    expect(verifyPaystackSignatureHeader(body, header, { now, signingSecretOverride: SIGNING_SECRET })).toBe(true);
  });

  it('#2.6 malformed modern header is rejected (never throws)', () => {
    const body = envelope('charge.success');
    expect(verifyPaystackSignatureHeader(body, 'nonsense', { now, signingSecretOverride: SIGNING_SECRET })).toBe(false);
    expect(verifyPaystackSignatureHeader(body, `t=${nowSec},v1=xyz`, { now, signingSecretOverride: SIGNING_SECRET })).toBe(false);
  });

  it('#2.7 verifyPaystackWebhookSignature: modern ok → scheme modern', () => {
    const body = envelope('charge.success');
    const res = verifyPaystackWebhookSignature({ rawBody: body, modernHeader: signModern(body, SIGNING_SECRET), now });
    expect(res).toEqual({ ok: true, scheme: 'modern' });
  });

  it('#2.8 legacy x-paystack-signature is RETAINED and verifies (scheme legacy)', () => {
    const prevKey = process.env.PAYSTACK_SECRET_KEY;
    const prevWh = process.env.PAYSTACK_WEBHOOK_SECRET;
    try {
      delete process.env.PAYSTACK_WEBHOOK_SECRET;
      process.env.PAYSTACK_SECRET_KEY = API_SECRET;
      const body = envelope('charge.success');
      const legacySig = createHmac('sha512', API_SECRET).update(Buffer.from(body)).digest('hex');
      expect(verifyPaystackHmac(body, legacySig)).toBe(true);
      const res = verifyPaystackWebhookSignature({ rawBody: body, legacyHeader: legacySig, now });
      expect(res).toEqual({ ok: true, scheme: 'legacy' });
    } finally {
      if (prevKey === undefined) delete process.env.PAYSTACK_SECRET_KEY; else process.env.PAYSTACK_SECRET_KEY = prevKey;
      if (prevWh === undefined) delete process.env.PAYSTACK_WEBHOOK_SECRET; else process.env.PAYSTACK_WEBHOOK_SECRET = prevWh;
    }
  });

  it('#2.9 modern invalid + legacy valid → accepted via legacy (migration window)', () => {
    const prevKey = process.env.PAYSTACK_SECRET_KEY;
    try {
      process.env.PAYSTACK_SECRET_KEY = API_SECRET;
      const body = envelope('charge.success');
      const legacySig = createHmac('sha512', API_SECRET).update(Buffer.from(body)).digest('hex');
      const res = verifyPaystackWebhookSignature({ rawBody: body, modernHeader: 't=1,v1=deadbeef', legacyHeader: legacySig, now });
      expect(res.ok).toBe(true);
      expect(res.scheme).toBe('legacy');
    } finally {
      if (prevKey === undefined) delete process.env.PAYSTACK_SECRET_KEY; else process.env.PAYSTACK_SECRET_KEY = prevKey;
    }
  });

  it('#2.10 no credentials presented → not ok', () => {
    const body = envelope('charge.success');
    expect(verifyPaystackWebhookSignature({ rawBody: body, now })).toEqual({ ok: false, scheme: 'none' });
  });

  it('#2.11 .env.example distinguishes the API key from the modern signing secret', () => {
    const examplePath = path.join(__dirname, '..', '..', '.env.example');
    const text = fs.readFileSync(examplePath, 'utf-8');
    // All three names must be documented so operators do not conflate the
    // outgoing API key (sk_) with the whsec_ webhook signing secret.
    expect(text).toContain('PAYSTACK_SECRET_KEY=');
    expect(text).toContain('PAYSTACK_WEBHOOK_SIGNING_SECRET=');
    expect(text).toContain('PAYSTACK_WEBHOOK_SECRET=');
    expect(text).toMatch(/whsec_/);
    // The modern secret must be explicitly called out as NOT the API key.
    expect(text).toMatch(/NOT the same value[\s\S]+?as PAYSTACK_SECRET_KEY/);
  });
});
