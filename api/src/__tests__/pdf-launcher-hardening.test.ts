/**
 * Finding #12 — PDF launcher cleanup contract.
 *
 * The independent review required, for the shared Chromium/Puppeteer launcher:
 *   • retain the production PUPPETEER_EXECUTABLE_PATH override (X_OK validated);
 *   • retain CHROME_DEVEL_SANDBOX in the browser process env when the host sets it;
 *   • keep ZERO sandbox-disabling switches (no `--no-sandbox`, etc.);
 *   • do NOT weaken TLS/certificate verification unnecessarily;
 *   • keep the bounded browser-concurrency gate;
 *   • never change proven production Chrome/SUID-helper paths automatically.
 *
 * These are source-contract + behavioural assertions so a future edit cannot
 * silently re-introduce a weakened launcher.
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  SANDBOX_PROHIBITED_ARGS,
  assertNoProhibitedChromiumArgs,
  BoundedSemaphore,
  pdfRenderLimiter,
  resolveChromiumExecutable,
} from '../services/pdfLauncher';

const launcherSrc = fs.readFileSync(
  path.join(__dirname, '..', 'services', 'pdfLauncher.ts'),
  'utf8',
);

describe('Finding #12 — PDF launcher hardening', () => {
  it('#12.1 TLS certificate verification is NOT disabled by default', () => {
    // Safe default: ignoreHTTPSErrors comes from an env flag that defaults to false.
    expect(launcherSrc).toMatch(/envFlag\(\s*'PDF_IGNORE_HTTPS_ERRORS'\s*,\s*false\s*\)/);
    expect(launcherSrc).toMatch(/ignoreHTTPSErrors:\s*ignoreHttpsErrors/);
    // The previous unconditional bypass MUST NOT return.
    expect(launcherSrc).not.toMatch(/ignoreHTTPSErrors:\s*true/);
  });

  it('#12.2 browser process explicitly inherits the launcher environment', () => {
    // The env object is passed to puppeteer.launch()...
    expect(launcherSrc).toMatch(/env:\s*browserEnv/);
    // ...built from process.env (so PUPPETEER_EXECUTABLE_PATH / CHROME_DEVEL_SANDBOX reach the browser)...
    expect(launcherSrc).toMatch(/browserEnv[\s\S]{0,40}\{\s*\.\.\.\(process\.env/);
    // ...and CHROME_DEVEL_SANDBOX is preserved explicitly when set.
    expect(launcherSrc).toMatch(/browserEnv\.CHROME_DEVEL_SANDBOX\s*=\s*process\.env\.CHROME_DEVEL_SANDBOX/);
  });

  it('#12.3 SANDBOX_PROHIBITED_ARGS blocks every sandbox/TLS weakening switch', () => {
    // Behavioural: each prohibited switch (bare and =value form) must fail closed.
    for (const bad of SANDBOX_PROHIBITED_ARGS) {
      expect(() => assertNoProhibitedChromiumArgs([bad])).toThrow();
      expect(() => assertNoProhibitedChromiumArgs([`${bad}=whatever`])).toThrow();
    }
    // TLS/cert bypass must be classed as prohibited too.
    expect(SANDBOX_PROHIBITED_ARGS).toContain('--ignore-certificate-errors');
    expect(SANDBOX_PROHIBITED_ARGS).toContain('--no-sandbox');
    expect(SANDBOX_PROHIBITED_ARGS).toContain('--disable-setuid-sandbox');
    // Safe switches must NOT throw.
    expect(() => assertNoProhibitedChromiumArgs(['--disable-dev-shm-usage', '--hide-scrollbars'])).not.toThrow();
  });

  it('#12.4 real launch args contain no prohibited switch', () => {
    const argsBuild = launcherSrc.match(/(?:const|let)\s+chromeArgs\s*=\s*\[[\s\S]*?\];/);
    expect(argsBuild).not.toBeNull();
    for (const bad of SANDBOX_PROHIBITED_ARGS) {
      expect(argsBuild![0]).not.toContain(bad);
    }
    // --disable-dev-shm-usage is intentionally retained (small container /dev/shm).
    expect(argsBuild![0]).toContain('--disable-dev-shm-usage');
  });

  it('#12.5 bounded browser-concurrency gate retained', () => {
    expect(pdfRenderLimiter).toBeInstanceOf(BoundedSemaphore);
    expect(pdfRenderLimiter.maxConcurrent).toBeGreaterThan(0);
    expect(pdfRenderLimiter.maxQueue).toBeGreaterThan(0);
    expect(launcherSrc).toMatch(/pdfRenderLimiter\.acquire\(\)/);
  });

  it('#12.6 PUPPETEER_EXECUTABLE_PATH override retained and X_OK validated', () => {
    expect(launcherSrc).toMatch(/process\.env\.PUPPETEER_EXECUTABLE_PATH/);
    expect(launcherSrc).toMatch(/fs\.constants\.X_OK/);
    // Behavioural: an executable env override is honoured.
    const prev = process.env.PUPPETEER_EXECUTABLE_PATH;
    try {
      process.env.PUPPETEER_EXECUTABLE_PATH = process.execPath; // the running node binary: guaranteed +x
      expect(resolveChromiumExecutable()).toBe(process.execPath);
    } finally {
      if (prev === undefined) delete process.env.PUPPETEER_EXECUTABLE_PATH;
      else process.env.PUPPETEER_EXECUTABLE_PATH = prev;
    }
  });

  it('#12.7 single strict launch call with bounded protocolTimeout', () => {
    const realLaunchCalls = launcherSrc.match(/await\s+puppeteer\.launch\s*\(/g);
    expect(realLaunchCalls).toHaveLength(1);
    expect(launcherSrc).toMatch(/protocolTimeout:\s*60000/);
    // No reduced-sandbox fallback branch of any kind.
    expect(launcherSrc).not.toMatch(/fallbackArgs|_sandboxMode|_sandboxWarned|_isSandboxRootError/);
  });
});
