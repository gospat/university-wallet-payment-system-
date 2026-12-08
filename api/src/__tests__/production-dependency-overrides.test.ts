/**
 * @jest-environment node
 *
 * Production dependency override contract.
 *
 * CI's authoritative `npm audit --omit=dev --audit-level=high` gate fails if a
 * production dependency resolves to a version affected by a known advisory.
 * This test locks the override that remediates the reachable high-severity
 * finding reported on the hardening PR:
 *
 *   unzipper <=0.12.3 — Zip Slip Arbitrary File Write via Sibling-Prefix Path
 *   Validation Bypass (GHSA-2756-j7rr-9464), reached transitively via
 *   `exceljs@4.4.0` (which still declares `unzipper: "^0.10.11"`).
 *
 * `exceljs` is a RUNTIME production dependency (spreadsheet import/export), so
 * it cannot be removed — the fix is a targeted, non-major `overrides` pin to the
 * patched `unzipper` line. `npm audit fix --force` (which downgrades exceljs to
 * a breaking 1.7.0) must NOT be used.
 *
 * Purely structural: reads config + the resolved install. No network, no DB.
 */
import fs from 'node:fs';
import path from 'node:path';

const API_ROOT = path.join(__dirname, '..', '..');

interface PackageJson {
  dependencies?: Record<string, string>;
  overrides?: Record<string, string>;
}

const pkg: PackageJson = JSON.parse(
  fs.readFileSync(path.join(API_ROOT, 'package.json'), 'utf-8'),
) as PackageJson;

describe('production dependency override contract', () => {
  it('keeps exceljs as a runtime production dependency', () => {
    // The override only makes sense while exceljs is still installed directly.
    expect(pkg.dependencies?.exceljs).toBeDefined();
  });

  it('pins unzipper to a patched (>=0.12.4) range through overrides', () => {
    const range = pkg.overrides?.unzipper;
    expect(typeof range).toBe('string');
    // Must be the 0.12.x line; anything in ^0.10.x resolves to the vulnerable
    // 0.10.14 that exceljs's own range would otherwise select.
    expect(range).toMatch(/\^?0\.12\.(4|5)/);
    expect(range).not.toMatch(/0\.10\./);
  });

  it('resolves the installed unzipper to a version that includes the Zip Slip fix', () => {
    // Resolved from the installed tree (CI installs via `npm ci` from the
    // lockfile, so this asserts the lockfile-resolved version too).
    const installed = require('unzipper/package.json') as { version: string };
    const [major, minor, patch] = installed.version.split('.').map(Number);
    const atLeastFix =
      major > 0 || minor > 12 || (minor === 12 && patch >= 4);
    expect(atLeastFix).toBe(true);
  });
});
