/**
 * error-redaction-sweep.test.ts  (finding #8)
 * ---------------------------------------------------------------------------
 * INDEPENDENT REVIEW #8 — "Central error redaction still bypassed."
 *
 * A STRUCTURAL sweep over the COMPLETE API (excluding tests). It parses every
 * `console.(error|warn|info|log)` call — including MULTI-LINE calls — and fails
 * if ANY production logging path emits error detail WITHOUT routing it through
 * the centralized redactor in `utils/redact`.
 *
 * Forbidden (must be routed through redactForLog()/redactErrorForLog()):
 *   · a raw provider / database / Axios error OBJECT as an argument
 *     (e.g. `console.warn('x', err)` / `console.warn('x', emailError)`)
 *   · a raw error-detail accessor: `.message`, `.stack`, `.code`, `.response`,
 *     `.config`, `.cause`, `.errors` (these can carry provider/DB internals,
 *     request URLs, tokens or field values)
 *
 * Allowed:
 *   · redactForLog(...) / redactErrorForLog(...)
 *   · console calls that carry NO error detail (plain status messages)
 *   · String(err) / JSON.stringify(err) around an error OBJECT (object, not a
 *     raw message accessor)
 */

import fs from 'fs';
import path from 'path';

const SRC_ROOT = path.join(__dirname, '..');

/** Recursively collect .ts source files, excluding test directories. */
function collectSourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === '__tests__' || entry.name === 'node_modules' || entry.name === 'dist') continue;
      collectSourceFiles(full, out);
    } else if (entry.isFile() && entry.name.endsWith('.ts') && !entry.name.endsWith('.d.ts')) {
      out.push(full);
    }
  }
  return out;
}

/** Extract a balanced-parenthesis call argument list starting at `openParenIdx`. */
function extractCallArgs(src: string, openParenIdx: number): string {
  let depth = 0;
  let quote: string | null = null;
  for (let i = openParenIdx; i < src.length; i++) {
    const ch = src[i];
    if (quote) {
      if (ch === '\\') { i++; continue; }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') { quote = ch; continue; }
    if (ch === '(') depth++;
    else if (ch === ')') {
      depth--;
      if (depth === 0) return src.slice(openParenIdx, i + 1);
    }
  }
  return src.slice(openParenIdx);
}

const CONSOLE_CALL = /console\.(error|warn|info|log)\s*\(/g;
const REDACTOR = /redactForLog\s*\(|redactErrorForLog\s*\(/;
// Raw error-detail accessor that leaks message/code/stack/HTTP response bodies.
const ERROR_DETAIL = /\.(message|stack|code|response|config|cause|errors|meta)\b/;
// A bare error-ish identifier passed straight as an argument.
const RAW_IDENT =
  /[,(]\s*(?:err|error|e|lastErr|exception|thrown|reason|_puppeteerLoadFailed|[A-Za-z0-9_]*[Ee]rr(?:or)?)\s*[,)]/;

interface Violation { file: string; line: number; call: string; }

/** Statement-level scan: every console.* call whose args are not redacted. */
function scanFile(file: string, src: string): Violation[] {
  const out: Violation[] = [];
  CONSOLE_CALL.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = CONSOLE_CALL.exec(src)) !== null) {
    const openParenIdx = m.index + m[0].length - 1;
    const args = extractCallArgs(src, openParenIdx);
    if (REDACTOR.test(args)) continue;
    // Error detail (message/code/stack/...) OR a bare error identifier.
    const detail = ERROR_DETAIL.test(args);
    const bareIdent = RAW_IDENT.test(args.replace(/\s+/g, ' '));
    const objectOnly = /String\s*\(|JSON\.stringify\s*\(/.test(args);
    if (detail || (bareIdent && !objectOnly)) {
      const line = src.slice(0, m.index).split('\n').length;
      out.push({ file, line, call: args.replace(/\s+/g, ' ').slice(0, 160) });
    }
  }
  return out;
}

describe('finding #8 — no production path logs raw error detail', () => {
  const files = collectSourceFiles(SRC_ROOT);

  it('scans the complete API source (non-test) tree', () => {
    expect(files.length).toBeGreaterThan(50);
  });

  it('every console.* error log routes error detail through the redactor', () => {
    const violations: Violation[] = [];
    for (const file of files) {
      violations.push(...scanFile(file, fs.readFileSync(file, 'utf8')));
    }
    const rendered = violations.map(
      (v) => `${path.relative(SRC_ROOT, v.file)}:${v.line} → ${v.call}`,
    );
    expect(rendered).toEqual([]);
  });

  it('the critical production files import the centralized redactor', () => {
    const critical = [
      'routes/webhooks.ts',
      'config/queue.ts',
      'config/redis.ts',
      'server.ts',
      'middlewares/error.ts',
      'queues/reportsSchedulerQueue.ts',
      'queues/reportExportQueue.ts',
    ];
    for (const rel of critical) {
      const src = fs.readFileSync(path.join(SRC_ROOT, rel), 'utf8');
      expect(src).toMatch(/from '\.\.?\/(utils\/)?redact'|from '\.\/utils\/redact'/);
    }
  });
});
