/**
 * deploy-script-contract.test.ts  (finding #9)
 * ---------------------------------------------------------------------------
 * INDEPENDENT REVIEW #9 — "deploy.sh still does not represent real production."
 *
 * A structural contract test over the deploy script. Each assertion maps to one
 * of the corrections (a)–(g) required by the review. This is intentionally a
 * SOURCE-level check: it must fail if a future edit silently reintroduces an
 * invented path, a Node-20 allowance, a wrong frontend env var, a "success"
 * message after a failed health check, or a DB-dump-as-routine-rollback step.
 */

import fs from 'fs';
import path from 'path';

const DEPLOY = path.join(__dirname, '..', '..', '..', 'deploy.sh');
const src = fs.readFileSync(DEPLOY, 'utf8');

describe('finding #9 — deploy.sh represents real production', () => {
  it('(a) requires Node >= 22.12.0 and does not permit Node 20', () => {
    expect(src).toMatch(/REQUIRED_NODE_MAJOR=22/);
    expect(src).toMatch(/REQUIRED_NODE_MINOR=12/);
    // The minor-version comparison must exist (major===22 && minor<12 → die).
    expect(src).toMatch(/NODE_MINOR < REQUIRED_NODE_MINOR/);
    expect(src).not.toMatch(/REQUIRED_NODE_MAJOR=20/);
  });

  it('(b) uses the real frontend variable VITE_API_URL (not VITE_API_BASE_URL)', () => {
    expect(src).toMatch(/VITE_API_URL/);
    expect(src).not.toMatch(/VITE_API_BASE_URL/);
  });

  it('(c) makes STATIC_WEBROOT configurable with NO invented default path', () => {
    // Configurable, empty default.
    expect(src).toMatch(/STATIC_WEBROOT="\$\{STATIC_WEBROOT:-\}"/);
    // The previously invented path must NOT be assigned to STATIC_WEBROOT.
    expect(src).not.toMatch(/^STATIC_WEBROOT="\/var\/www\//m);
    // Publishing must be guarded on the variable being set.
    expect(src).toMatch(/if \[ -z "\$STATIC_WEBROOT" \]; then/);
  });

  it('(d) a failed post-restart health check terminates the deploy as failure', () => {
    // Failure branch must `die`, never merely warn.
    expect(src).toMatch(/Post-restart health check FAILED/);
    const healthFailBlock = src.slice(
      src.indexOf('if [ "$HTTP_CODE" != "200" ]; then'),
      src.indexOf('if [ "$HTTP_CODE" != "200" ]; then') + 400,
    );
    expect(healthFailBlock).toMatch(/\bdie\b/);
    expect(healthFailBlock).not.toMatch(/\bwarn\b[^\n]*Roll back/);
    // "DEPLOY COMPLETE" is printed only AFTER the health check section.
    expect(src.indexOf('DEPLOY COMPLETE')).toBeGreaterThan(src.indexOf('if [ "$HTTP_CODE" != "200" ]; then'));
  });

  it('(e) separates application rollback from database disaster recovery', () => {
    expect(src).toMatch(/APPLICATION ROLLBACK/);
    expect(src).toMatch(/DATABASE DISASTER RECOVERY/);
    // The routine rollback must NOT present a full-dump restore as a normal step.
    expect(src).not.toMatch(/If a migration was applied, restore the pre-migration backup/);
    // DB recovery must be explicitly decoupled from app rollback.
    expect(src).toMatch(/NOT a routine rollback/);
  });

  it('(f) preserves a rollback snapshot of previous builds + source SHA (not Git-only)', () => {
    expect(src).toMatch(/PREVIOUS_SHA="\$\(git rev-parse HEAD/);
    expect(src).toMatch(/ROLLBACK_ROOT=/);
    expect(src).toMatch(/cp -a "\$API_DIR\/dist" "\$ROLLBACK_ROOT\/api-dist"/);
    expect(src).toMatch(/cp -a "\$APP_DIR\/dist" "\$ROLLBACK_ROOT\/app-dist"/);
    expect(src).toMatch(/previous_source_sha=\$PREVIOUS_SHA/);
  });

  it('(g) preserves the production Chrome launch env without rotating it', () => {
    expect(src).toMatch(/PUPPETEER_EXECUTABLE_PATH/);
    expect(src).toMatch(/CHROME_DEVEL_SANDBOX/);
    // Must be preservation guidance, not an automatic write/rotation.
    expect(src).toMatch(/Preserving existing PUPPETEER_EXECUTABLE_PATH/);
    expect(src).toMatch(/MUST NOT be rotated/);
    // The script must not write into api/.env.
    expect(src).not.toMatch(/>>\s*"\$API_DIR\/\.env"/);
    expect(src).not.toMatch(/>\s*"\$API_DIR\/\.env"/);
  });
});
