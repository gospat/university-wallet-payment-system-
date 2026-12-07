import fs from 'node:fs';
import path from 'node:path';
import {
  SANDBOX_PROHIBITED_ARGS,
  assertNoProhibitedChromiumArgs,
  closeBrowserSafe,
} from '../services/pdfLauncher';
import {
  SECRET_PATTERNS,
  REDACTED,
  redactSecrets,
  stripControlChars,
  redactForLog,
  redactErrorForLog,
} from '../utils/redact';
import { AppError } from '../utils/AppError';

// =============================================================================
// Package B — Pre-deployment hardening (PDF/application security)
//   B1: ONE shared hardened Chromium launcher — sandbox can never be weakened.
//   B2: Centralized safe error redaction — no secret reaches logs/audit/JSON.
//
// These are pure/structural tests: they never launch a browser. The goal is to
// prove the sandbox-disabling switches are structurally impossible to introduce
// and that the redaction policy actually strips real secret shapes.
// =============================================================================

const API_SRC = path.join(__dirname, '..');
const readSrc = (rel: string) => fs.readFileSync(path.join(API_SRC, rel), 'utf8');

describe('B1 — Shared hardened Chromium launcher (pdfLauncher.ts)', () => {
  it('B1.1 SANDBOX_PROHIBITED_ARGS covers every sandbox-weakening switch', () => {
    for (const bad of [
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--single-process',
      '--disable-web-security',
      '--allow-running-insecure-content',
      '--ignore-certificate-errors',
    ]) {
      expect(SANDBOX_PROHIBITED_ARGS).toContain(bad);
    }
  });

  it('B1.2 assertNoProhibitedChromiumArgs throws for each prohibited switch (bare form)', () => {
    for (const bad of SANDBOX_PROHIBITED_ARGS) {
      expect(() => assertNoProhibitedChromiumArgs(['--disable-dev-shm-usage', bad])).toThrow(AppError);
    }
  });

  it('B1.3 assertNoProhibitedChromiumArgs throws for the =value form (--no-sandbox=true)', () => {
    expect(() => assertNoProhibitedChromiumArgs(['--no-sandbox=true'])).toThrow(AppError);
    expect(() => assertNoProhibitedChromiumArgs(['--disable-setuid-sandbox=1'])).toThrow(AppError);
  });

  it('B1.4 assertNoProhibitedChromiumArgs accepts a clean, sandbox-safe arg set', () => {
    expect(() =>
      assertNoProhibitedChromiumArgs([
        '--disable-dev-shm-usage',
        '--user-data-dir=/tmp/uni-pdf-123',
        '--mute-audio',
      ]),
    ).not.toThrow();
  });

  it('B1.5 the shared launcher source contains exactly ONE puppeteer.launch call', () => {
    const launcher = readSrc('services/pdfLauncher.ts');
    const calls = launcher.match(/await\s+puppeteer\.launch\s*\(/g);
    expect(calls).toHaveLength(1);
  });

  it('B1.6 neither PDF caller constructs its own puppeteer.launch (must delegate to the shared launcher)', () => {
    const receipt = readSrc('services/receipt.ts');
    const reportPdf = readSrc('services/reportExport/pdf.ts');
    expect(receipt).not.toMatch(/await\s+puppeteer\.launch\s*\(/);
    expect(reportPdf).not.toMatch(/await\s+puppeteer\.launch\s*\(/);
    // Both must route through the hardened launcher.
    expect(receipt).toMatch(/launchHardenedBrowser/);
    expect(reportPdf).toMatch(/launchHardenedBrowser/);
  });

  it('B1.7 reportExport/pdf.ts no longer hard-codes any insecure Chromium flag', () => {
    const reportPdf = readSrc('services/reportExport/pdf.ts');
    // No literal disabled-sandbox switch anywhere in the file (code or comment
    // tokens would still be a regression signal for this file).
    expect(reportPdf).not.toMatch(/['"]--no-sandbox['"]/);
    expect(reportPdf).not.toMatch(/['"]--disable-setuid-sandbox['"]/);
    expect(reportPdf).not.toMatch(/['"]--single-process['"]/);
  });

  it('B1.8 the launcher validates PUPPETEER_EXECUTABLE_PATH with an X_OK check', () => {
    const launcher = readSrc('services/pdfLauncher.ts');
    expect(launcher).toMatch(/PUPPETEER_EXECUTABLE_PATH/);
    expect(launcher).toMatch(/X_OK/);
  });

  it('B1.9 closeBrowserSafe NEVER throws, even when browser.close() and cleanup() both throw', async () => {
    const browser = { close: () => { throw new Error('close boom'); } };
    const cleanup = () => { throw new Error('cleanup boom'); };
    await expect(closeBrowserSafe(browser, cleanup)).resolves.toBeUndefined();
    // Also tolerant of a null browser.
    await expect(closeBrowserSafe(null, undefined)).resolves.toBeUndefined();
  });
});

describe('B2 — Centralized secret redaction (utils/redact.ts)', () => {
  it('B2.1 redactSecrets strips provider-style sk-/pk- keys', () => {
    expect(redactSecrets('key=sk_live_abcdefghijklmnopqrst end')).not.toContain('sk_live');
    expect(redactSecrets('key=sk_live_abcdefghijklmnopqrst end')).toContain(REDACTED);
    expect(redactSecrets('pk_test_abcdefghijklmnop')).not.toContain('pk_test_abcdefghijklmnop');
  });

  it('B2.2 redactSecrets strips Bearer and Basic authorization values', () => {
    const bearer = redactSecrets('Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig');
    expect(bearer).not.toContain('eyJhbGciOiJIUzI1NiJ9');
    const basic = redactSecrets('Authorization: Basic dXNlcjpwYXNzd29yZA==');
    expect(basic).not.toContain('dXNlcjpwYXNzd29yZA');
  });

  it('B2.3 redactSecrets strips cookie headers', () => {
    expect(redactSecrets('cookie: session=abcdef1234567890')).not.toContain('abcdef1234567890');
  });

  it('B2.4 redactSecrets strips password/secret/token key=value pairs', () => {
    expect(redactSecrets('password=hunter2secret')).not.toContain('hunter2secret');
    expect(redactSecrets('jwt_secret=supersecretvalue')).not.toContain('supersecretvalue');
    expect(redactSecrets('webhook_secret=whsec_abc123def456')).not.toContain('whsec_abc123def456');
  });

  it('B2.5 redactSecrets strips database/broker connection strings', () => {
    const dsn = 'DATABASE_URL=mysql://admin:S3cr3tP@ss@db.internal:3306/unipay';
    const out = redactSecrets(dsn);
    expect(out).not.toContain('S3cr3tP@ss');
    expect(out).toContain(REDACTED);
    expect(redactSecrets('redis://:topsecretpw@cache:6379')).not.toContain('topsecretpw');
  });

  it('B2.6 redactSecrets strips multi-line PEM private keys', () => {
    const pem = [
      'boot:',
      '-----BEGIN RSA PRIVATE KEY-----',
      'MIIEowIBAAKCAQEAabc123def456',
      'xyz789',
      '-----END RSA PRIVATE KEY-----',
      'done',
    ].join('\n');
    const out = redactSecrets(pem);
    expect(out).not.toContain('MIIEowIBAAKCAQEAabc123def456');
    expect(out).not.toContain('BEGIN RSA PRIVATE KEY');
    expect(out).toContain(REDACTED);
  });

  it('B2.7 redactSecrets strips long opaque token runs (>= 32 alphanumeric chars)', () => {
    const longTok = 'a1b2c3d4e5f6g7h8i9j0k1l2m3n4o5p6';
    expect(redactSecrets(`token=${longTok}`)).not.toContain(longTok);
  });

  it('B2.8 redactSecrets is idempotent and tolerant of non-string input', () => {
    const once = redactSecrets('password=abc12345');
    expect(redactSecrets(once)).toEqual(once);
    expect(redactSecrets(undefined)).toEqual('');
    expect(redactSecrets(12345)).toEqual('12345');
  });

  it('B2.9 stripControlChars removes C0 control characters used for log injection', () => {
    const dirty = 'line1\u0000\u0007\u001b[31mline2\u007f';
    const clean = stripControlChars(dirty);
    expect(clean).not.toMatch(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/);
    expect(clean).toContain('line1');
    expect(clean).toContain('line2');
  });

  it('B2.10 redactForLog redacts AND truncates to the requested max length', () => {
    const out = redactForLog('password=abc12345', 4);
    expect(out).toHaveLength(4);
    // Default max length is 300 (use a non-secret-shaped filler so truncation,
    // not redaction, is what is measured).
    expect(redactForLog('.'.repeat(1000)).length).toBe(300);
  });

  it('B2.11 redactErrorForLog returns a safe projection that never carries secret material', () => {
    const err: any = new Error('failed calling https://api.paystack.co with Bearer sk_live_abcdefghijklmnop');
    err.statusCode = 502;
    err.code = 'PROVIDER_ERROR';
    err.stack = 'Error: boom\n  at x (secret=abcdef123456)';

    const red = redactErrorForLog(err);
    expect(red.name).toBe('Error');
    expect(red.httpStatus).toBe(502);
    expect(red.code).toBe('PROVIDER_ERROR');
    expect(red.message).not.toContain('sk_live_abcdefghijklmnop');
    expect(red.message).toContain(REDACTED);
    // Returned object must not expose the raw error instance.
    expect((red as any).stack == null || !red.stack!.includes('abcdef123456')).toBe(true);
  });

  it('B2.12 redactErrorForLog handles non-Error thrown values without throwing', () => {
    expect(redactErrorForLog('plain string failure').name).toBe('Error');
    expect(redactErrorForLog(null).message.length).toBeGreaterThan(0);
    expect(redactErrorForLog(undefined).name).toBe('Error');
  });

  it('B2.13 the redaction policy has a single source of truth (SECRET_PATTERNS exported once)', () => {
    expect(Array.isArray(SECRET_PATTERNS)).toBe(true);
    expect(SECRET_PATTERNS.length).toBeGreaterThanOrEqual(12);
  });

  it('B2.14 payment service imports SECRET_PATTERNS from utils/redact (no local duplicate)', () => {
    const payment = readSrc('services/payment.ts');
    // SECRET_PATTERNS must be imported from the central redactor. Other named
    // imports from the same module (e.g. redactForLog, added by finding #8) are
    // permitted — only a LOCAL redefinition is forbidden.
    expect(payment).toMatch(/import\s*\{[^}]*\bSECRET_PATTERNS\b[^}]*\}\s*from\s*'\.\.\/utils\/redact'/);
    // No second local definition of the array.
    const localDefs = payment.match(/const\s+SECRET_PATTERNS\s*=\s*\[/g);
    expect(localDefs).toBeNull();
  });

  it('B2.15 the global error handler routes production logging through the central redactor', () => {
    const errorMw = readSrc('middlewares/error.ts');
    expect(errorMw).toMatch(/import\s*\{\s*redactErrorForLog\s*\}\s*from\s*'\.\.\/utils\/redact'/);
    expect(errorMw).toMatch(/redactErrorForLog\(err\)/);
    // Must not log the raw error object in production.
    expect(errorMw).not.toMatch(/console\.error\(\s*'ERROR 💥'\s*,\s*err\s*\)/);
  });

  it('B2.16 report-export audit + stored failure messages route through redactForLog', () => {
    const idx = readSrc('services/reportExport/index.ts');
    expect(idx).toMatch(/import\s*\{\s*redactForLog\s*\}\s*from\s*'\.\.\/\.\.\/utils\/redact'/);
    expect(idx).toMatch(/redactForLog\(/);
  });

  it('B2.17 the launcher redacts its own load-failure diagnostics', () => {
    const launcher = readSrc('services/pdfLauncher.ts');
    expect(launcher).toMatch(/redactErrorForLog\(/);
    expect(launcher).toMatch(/redactForLog\(/);
  });
});
