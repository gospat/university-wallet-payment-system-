// -----------------------------------------------------------------------------
// Centralized secret redaction (Package B2).
//
// ONE redaction policy shared by every error/diagnostic/log surface so that
// secrets, bearer tokens, provider keys, cookies, private keys and database
// connection strings can never be written to logs, audit rows, stored export
// error messages, or returned in user-facing error payloads.
//
// The payment service previously carried its own copy of SECRET_PATTERNS; those
// patterns now live HERE (moved verbatim) so there is a single source of truth.
// -----------------------------------------------------------------------------

/**
 * Secret-shaped substrings that must never survive into a log or diagnostic.
 * Kept verbatim from the original payment-service policy and extended with
 * database connection strings and PEM private keys (newline-capable).
 */
export const SECRET_PATTERNS: RegExp[] = [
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
  // Database / broker connection strings (user:password@host) — password is the leak.
  /(?:mysql|mariadb|postgres|postgresql|mongodb|redis|rediss|amqp|mssql|sqlserver):\/\/[^\s"'<>]+/gi,
  // PEM private keys (multi-line).
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
];

export const REDACTED = '[REDACTED]';

/**
 * Apply every secret pattern to a string. Length semantics are deliberately
 * left to the caller so existing diagnostic truncation behaviour is preserved.
 */
export function redactSecrets(input: unknown): string {
  let s = typeof input === 'string' ? input : String(input ?? '');
  for (const re of SECRET_PATTERNS) {
    s = s.replace(re, REDACTED);
  }
  return s;
}

/** Remove control characters that can break log parsing / terminal output. */
export function stripControlChars(s: string): string {
  return s.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '');
}

/** Redact + de-control + truncate arbitrary values for safe log emission. */
export function redactForLog(input: unknown, maxLen = 300): string {
  return stripControlChars(redactSecrets(input)).slice(0, maxLen);
}

export interface RedactedError {
  name: string;
  code?: string;
  httpStatus?: number;
  message: string;
  stack?: string;
}

/**
 * Build a log-safe projection of an arbitrary thrown value. Never returns the
 * raw error object, so callers cannot accidentally spread secrets into logs.
 */
export function redactErrorForLog(err: unknown): RedactedError {
  const e: any = err ?? {};
  const rawName = typeof e?.name === 'string' && e.name ? e.name : 'Error';
  const out: RedactedError = {
    name: stripControlChars(redactSecrets(rawName)).slice(0, 64) || 'Error',
    message: redactForLog(
      typeof e?.message === 'string' ? e.message : String(e?.message ?? err ?? 'unknown'),
      500,
    ),
  };
  if (typeof e?.code === 'string') {
    out.code = redactForLog(e.code, 64);
  } else if (typeof e?.code === 'number' && Number.isFinite(e.code)) {
    out.code = String(e.code);
  }
  const status = e?.statusCode ?? e?.status;
  if (typeof status === 'number' && Number.isFinite(status)) {
    out.httpStatus = status;
  }
  if (typeof e?.stack === 'string' && e.stack) {
    out.stack = stripControlChars(redactSecrets(e.stack)).slice(0, 800);
  }
  return out;
}
