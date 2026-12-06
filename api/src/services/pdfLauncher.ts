import fs from 'node:fs';
import { AppError } from '../utils/AppError';
import { redactErrorForLog, redactForLog } from '../utils/redact';

// -----------------------------------------------------------------------------
// Shared hardened Chromium/Puppeteer launcher (Package B1).
//
// ONE launch pipeline used by ALL server-side PDF rendering (student receipts
// AND bursary report exports). Centralising it guarantees:
//   • the Chromium user-namespace sandbox is ALWAYS enabled — the prohibited
//     switches below can never be introduced by a future caller;
//   • PUPPETEER_EXECUTABLE_PATH is validated (X_OK) before use;
//   • each render gets an isolated, cleaned-up --user-data-dir;
//   • the browser is always closed (callers use closeBrowserSafe in finally);
//   • a bounded protocolTimeout prevents a hung render from wedging a worker.
//
// The default is for puppeteer to be present in production dependencies.
// Defense-in-depth: we NEVER `import puppeteer from 'puppeteer'` statically.
// We load it lazily with an ASYNC dynamic import() so this works on:
//   • Puppeteer 24 (CommonJS — both static import and require() work)
//   • Puppeteer 25+ (PURE ESM ONLY, `type: module` — sync require() throws
//     ERR_REQUIRE_ESM; dynamic import() works in BOTH CommonJS output from our
//     tsconfig AND ESM environments).
// If puppeteer is genuinely absent, the responsible route returns a descriptive
// HTTP 503 AppError — the rest of the server keeps running.
// -----------------------------------------------------------------------------
type PuppeteerApi = { launch: (opts?: unknown) => Promise<any> };

let _puppeteerPromise: Promise<PuppeteerApi> | null = null;
let _puppeteerApi: PuppeteerApi | null = null;
let _puppeteerLoadFailed: Error | null = null;
let _headlessShellWarned = false;
let _sandboxHomeRedirected = false;
let _headlessShellCopyPath: string | null = null;
let _executableLoggedOnce = false;

/**
 * Chromium switches that DISABLE or WEAKEN the renderer sandbox. Their presence
 * in launch args is a production security defect and MUST fail closed. This list
 * is the single source of truth enforced by assertNoProhibitedChromiumArgs().
 */
export const SANDBOX_PROHIBITED_ARGS: readonly string[] = Object.freeze([
  '--no-sandbox',
  '--disable-setuid-sandbox',
  '--single-process',
  '--disable-web-security',
  '--allow-running-insecure-content',
  '--ignore-certificate-errors',
]);

/**
 * Throw if any prohibited sandbox-disabling switch is present. Matches both the
 * bare switch and the `=value` form so `--no-sandbox=true` is rejected too.
 */
export function assertNoProhibitedChromiumArgs(args: readonly string[]): void {
  for (const bad of SANDBOX_PROHIBITED_ARGS) {
    for (const a of args) {
      if (a === bad || a.startsWith(`${bad}=`)) {
        throw new AppError(
          `Prohibited Chromium switch "${bad}" must never be used — the renderer sandbox must remain enabled.`,
          500,
        );
      }
    }
  }
}

function ensureSandboxHomeRedirected() {
  if (_sandboxHomeRedirected) return;
  try {
    fs.mkdirSync('/tmp/uni-wallet-crashpad', { recursive: true });
    const tmpHome = fs.mkdtempSync('/tmp/uni-wallet-home-') + '/home';
    fs.mkdirSync(tmpHome + '/Library/Application Support/Google/Chrome for Testing/Crashpad/new', { recursive: true });
    fs.mkdirSync(tmpHome + '/Library/Caches', { recursive: true });
    fs.mkdirSync(tmpHome + '/.cache', { recursive: true });
    process.env.HOME = tmpHome;
    _sandboxHomeRedirected = true;
  } catch (_) { /* ignore — proceed with original HOME */ }
}

export function resolveChromiumExecutable(): string | null {
  if (_headlessShellCopyPath) return _headlessShellCopyPath;
  // 0. PUPPETEER_EXECUTABLE_PATH override (production host-specific path):
  const envOverride = process.env.PUPPETEER_EXECUTABLE_PATH ?? (process as any).env?.PUPPETEER_EXECUTABLE_PATH ?? null;
  if (envOverride && typeof envOverride === 'string' && envOverride.trim()) {
    try {
      fs.accessSync(envOverride.trim(), fs.constants.X_OK);
      _headlessShellCopyPath = envOverride.trim();
      if (!_headlessShellWarned) {
        _headlessShellWarned = true;
        console.info(`[pdfLauncher] Using PUPPETEER_EXECUTABLE_PATH=${_headlessShellCopyPath} (env override).`);
      }
      return _headlessShellCopyPath;
    } catch (_) {
      console.warn(`[pdfLauncher] PUPPETEER_EXECUTABLE_PATH="${envOverride}" is not executable; continuing fallback detection.`);
    }
  }
  const platform = process.platform; // darwin (macOS), linux (Ubuntu), win32
  // 1. Linux/Ubuntu — check common apt-installed Chromium/Chrome executables
  //    (prefer google-chrome-stable when available, otherwise chromium-browser
  //     on 20.04/LTS, chromium on 22.04+/jammy, then puppeteer cache path).
  if (platform === 'linux') {
    const linuxCandidates: string[] = [
      '/opt/google/chrome/google-chrome',
      '/usr/bin/google-chrome-stable',
      '/usr/bin/google-chrome',
      '/usr/bin/chromium-browser',
      '/usr/bin/chromium',
      '/snap/bin/chromium',
      process.env.HOME ? `${process.env.HOME}/.cache/puppeteer/chrome/linux-129.0.6629.0/chrome-linux64/chrome` : '',
      process.env.HOME ? `${process.env.HOME}/.cache/puppeteer/chrome-headless-shell/linux-129.0.6629.0/chrome-headless-shell-linux64/chrome-headless-shell` : '',
    ].filter(Boolean) as string[];
    for (const bin of linuxCandidates) {
      try {
        fs.accessSync(bin, fs.constants.X_OK);
        _headlessShellCopyPath = bin;
        if (!_headlessShellWarned) {
          _headlessShellWarned = true;
          console.info(`[pdfLauncher] Using system Chromium/Chrome at ${bin} (Linux Ubuntu).`);
        }
        return bin;
      } catch (_) { /* try next */ }
    }
    // No executable found. Puppeteer will attempt to use its own downloaded
    // chrome via the puppeteer.launch() default search paths. If that also
    // fails, the caller will receive a clear 503 error containing install
    // instructions (see loadPuppeteer / render catch paths).
    return null;
  }
  // 2. Windows — common Chrome install locations.
  if (platform === 'win32') {
    const winCandidates: string[] = [
      `${process.env['ProgramFiles'] ?? 'C:\\Program Files'}\\Google\\Chrome\\Application\\chrome.exe`,
      `${process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)'}\\Google\\Chrome\\Application\\chrome.exe`,
      `${process.env['LOCALAPPDATA'] ?? `${process.env['USERPROFILE'] ?? 'C:\\Users\\Default'}\\AppData\\Local`}\\Google\\Chrome\\Application\\chrome.exe`,
    ];
    for (const bin of winCandidates) {
      try {
        fs.accessSync(bin, fs.constants.X_OK);
        _headlessShellCopyPath = bin;
        return bin;
      } catch (_) { /* try next */ }
    }
    return null;
  }
  // 3. macOS (darwin): copy-to-tmp approach with user-specific cache paths.
  //    DO NOT hardcode the developer home directory path — resolve via HOME.
  const home = process.env.HOME ?? '/Users/';
  const macBaseCandidates = home ? [
    `${home}/Library/Caches/puppeteer/chrome-headless-shell`,
    `${home}/.cache/puppeteer/chrome-headless-shell`,
    `/Users/Shared/.cache/puppeteer/chrome-headless-shell`,
  ] : [];
  const macCandidates: string[] = [];
  for (const base of macBaseCandidates) {
    try {
      const entries = fs.readdirSync(base);
      for (const arch of entries) {
        const archDir = `${base}/${arch}`;
        try {
          const builds = fs.readdirSync(archDir);
          for (const build of builds) {
            const binDir = `${archDir}/${build}`;
            // mac-arm64 build layout: chrome-headless-shell-mac-arm64/chrome-headless-shell
            try {
              const subFiles = fs.readdirSync(binDir);
              const exe = subFiles.find((f: string) => f === 'chrome-headless-shell' || f.endsWith('/chrome-headless-shell'));
              if (exe) {
                const fullBin = `${binDir}/${exe}`;
                try { fs.accessSync(fullBin, fs.constants.X_OK); macCandidates.push(fullBin); } catch {
                  const canonical = `${binDir}/chrome-headless-shell`;
                  try { fs.accessSync(canonical, fs.constants.X_OK); macCandidates.push(canonical); } catch { /* skip */ }
                }
              } else {
                const canonical = `${binDir}/chrome-headless-shell`;
                try { fs.accessSync(canonical, fs.constants.X_OK); macCandidates.push(canonical); } catch { /* skip */ }
              }
            } catch { /* not a directory */ }
          }
        } catch { /* skip */ }
      }
    } catch { /* dir missing */ }
  }
  for (const src of macCandidates) {
    try {
      const chsDir = fs.mkdtempSync('/tmp/uni-chs-');
      const dst = chsDir + '/chrome-headless-shell';
      fs.cpSync(src, dst, { recursive: true });
      const bin = dst + '/chrome-headless-shell';
      try { fs.chmodSync(bin, 0o755); } catch {}
      const dylibs = fs.readdirSync(dst).filter((f: string) => f.endsWith('.dylib'));
      for (const d of dylibs) { try { fs.chmodSync(dst + '/' + d, 0o755); } catch {} }
      try { fs.accessSync(bin, fs.constants.X_OK); } catch (e: any) {
        try { fs.rmSync(chsDir, { recursive: true, force: true }); } catch {}
        continue;
      }
      _headlessShellCopyPath = bin;
      if (!_headlessShellWarned) {
        _headlessShellWarned = true;
        console.info(`[pdfLauncher] Using chrome-headless-shell at ${bin} (macOS one-time copy to /tmp).`);
      }
      return bin;
    } catch (_) { /* try next */ }
  }
  return null;
}

async function loadPuppeteer(): Promise<PuppeteerApi> {
  // Fast path: already resolved
  if (_puppeteerApi) return _puppeteerApi;

  // Re-use a pending dynamic import so multiple concurrent PDF requests
  // don't each trigger separate import() evals on first boot.
  if (_puppeteerPromise) return _puppeteerPromise;

  _puppeteerPromise = (async (): Promise<PuppeteerApi> => {
    try {
      let ns: any;
      // Puppeteer 23+ ships PURE ESM only. TypeScript --module commonjs will
      // statically-transform `await import('puppeteer')` into
      //   Promise.resolve().then(() => __importStar(require('puppeteer')))
      // which still triggers ERR_REQUIRE_ESM at runtime. To force Node's REAL
      // ESM dynamic-loader path (skipping the CJS require() entry), evaluate
      // import() inside a new Function. TS cannot see inside the string; Node
      // parses it at runtime and uses the correct loader.
      const dynamicImport = new Function('spec', 'return import(spec)') as (s: string) => Promise<any>;
      ns = await dynamicImport('puppeteer');
      const resolved: PuppeteerApi =
        ns && ns.default && typeof ns.default.launch === 'function'
          ? ns.default
          : ns && typeof ns.launch === 'function'
          ? ns
          : (() => { throw new Error('puppeteer exports invalid shape, missing launch()'); })();
      _puppeteerApi = resolved;
      _puppeteerLoadFailed = null;
      return resolved;
    } catch (err) {
      _puppeteerLoadFailed = err instanceof Error ? err : new Error(String(err));
      // Always print a REDACTED puppeteer load failure so local devs can debug
      // missing Chrome / ESM interop without leaking env/secret material.
      console.error(
        '[pdfLauncher] Puppeteer failed to load. PDF endpoints will return 503. ' +
          'Install puppeteer@~25.12.0 and ensure Chrome headless is downloaded locally.',
      );
      console.error('[pdfLauncher] Puppeteer load error:', redactErrorForLog(_puppeteerLoadFailed));
      if (_puppeteerLoadFailed && typeof (_puppeteerLoadFailed as any).cause !== 'undefined') {
        console.error('[pdfLauncher] Puppeteer load error (cause):', redactErrorForLog((_puppeteerLoadFailed as any).cause));
      }
      throw new AppError(
        'PDF generation failed: Puppeteer is not installed. ' +
          'Run `PUPPETEER_SKIP_DOWNLOAD=true npm install puppeteer@~25.12.0` and restart, ' +
          'or use the HTML download button on the page as a fallback. ' +
          '(Server debug message: ' + redactForLog(_puppeteerLoadFailed.message, 200) + ')',
        503,
      );
    }
  })();
  return _puppeteerPromise;
}

/**
 * Diagnostics helper — async, resolves when the lazy import completes.
 * Exposed for tests / health readouts; never leaks credential data.
 */
export async function isPuppeteerAvailable(): Promise<boolean> {
  if (_puppeteerApi) return true;
  if (_puppeteerLoadFailed) return false;
  try {
    await loadPuppeteer();
    return true;
  } catch {
    return false;
  }
}

export interface HardenedBrowser {
  browser: any;
  userDataDir: string;
  cleanup: () => void;
}

/**
 * Launch one sandbox-preserving Chromium instance with an isolated profile.
 * Callers MUST call closeBrowserSafe(browser, cleanup) in a finally block.
 */
export async function launchHardenedBrowser(): Promise<HardenedBrowser> {
  ensureSandboxHomeRedirected();
  const executablePath = resolveChromiumExecutable();
  const puppeteer = await loadPuppeteer();
  const userDataDir = `/tmp/uni-pdf-${process.pid}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  fs.mkdirSync(userDataDir, { recursive: true });
  fs.mkdirSync('/tmp/uni-wallet-crashpad', { recursive: true });
  const cleanup = () => {
    try { fs.rmSync(userDataDir, { recursive: true, force: true, maxRetries: 3 }); } catch (_) { /* ignore */ }
  };

  // IMPORTANT: Chromium user-namespace sandbox MUST remain enabled.
  //   - NEVER add --no-sandbox or --disable-setuid-sandbox (production security rule).
  //   - Ubuntu 24.04 + snap/chromium (Chromium 155) works with default sandbox enabled.
  //   - --disable-dev-shm-usage is retained because container-style /dev/shm is often too small
  //     (64 MB on default Docker/systemd slices) and would cause shared-memory OOM renders.
  //   - executablePath precedence:
  //       1. PUPPETEER_EXECUTABLE_PATH env override (X_OK verified)
  //       2. platform auto-discovery list (includes /snap/bin/chromium for Ubuntu snap)
  //       3. undefined (Puppeteer will attempt its own downloaded chrome path as last resort)
  const chromeArgs = [
    '--disable-breakpad',
    '--disable-crash-reporter',
    '--crash-dumps-dir=/tmp/uni-wallet-crashpad',
    '--disable-metrics',
    '--disable-metrics-repo',
    '--disable-sync',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-features=VizDisplayCompositor,Translate',
    '--hide-scrollbars',
    '--mute-audio',
    '--allow-file-access-from-files',
    '--disable-dev-shm-usage',
    `--user-data-dir=${userDataDir}`,
  ];
  // Fail closed if a prohibited sandbox-disabling switch ever slips in.
  assertNoProhibitedChromiumArgs(chromeArgs);

  if (!_executableLoggedOnce) {
    _executableLoggedOnce = true;
    console.info(
      '[pdfLauncher] Launching Puppeteer with Chromium sandbox ENABLED (no no-sandbox flags in use). ' +
      `executablePath=${executablePath ? '"' + executablePath + '"' : '(auto, puppeteer default download)'} ` +
      `node=${process.version} platform=${process.platform}`,
    );
  }

  if (!executablePath) {
    // Fail server-side early with structured guidance; do not let students see internal path.
    console.error(
      '[pdfLauncher] FATAL: No Chromium/Chrome executable found. ' +
      'Install chromium-browser/chromium/google-chrome-stable on the server (e.g. `sudo snap install chromium` on Ubuntu) ' +
      'or set PUPPETEER_EXECUTABLE_PATH to the absolute path of a valid sandboxed Chromium binary with +x permission. ' +
      'Puppeteer will still attempt its default chrome search as a last-resort fallback.',
    );
  }

  // NOTE: headless 'shell' is for chrome-headless-shell which has the same
  // PDF rendering pipeline as regular chrome. On a standard ubuntu snap
  // chromium install we get a full Chromium binary — headless:true works just
  // as well and is the mode the ops team manually validated on 2026-10-08.
  const headlessMode = executablePath?.includes('chrome-headless-shell') ? ('shell' as const) : true;

  // SINGLE STRICT LAUNCH — no fallback to reduced sandbox modes of any kind.
  // If sandbox launch fails, throw so logs contain the real (redacted) error and
  // the user sees a generic 500 "Failed to … PDF".
  const launchOpts: any = {
    headless: headlessMode,
    executablePath: executablePath ?? undefined,
    ignoreHTTPSErrors: true,
    protocolTimeout: 60000,
    args: chromeArgs,
  };
  let browser: any = null;
  try {
    browser = await puppeteer.launch(launchOpts);
  } catch (err) {
    cleanup();
    throw err;
  }
  return { browser, userDataDir, cleanup };
}

/**
 * Close the browser AND remove the isolated profile. Never throws — safe to
 * call from a finally block on both the success and failure paths.
 */
export async function closeBrowserSafe(browser: any, cleanup?: () => void): Promise<void> {
  try { if (browser) await browser.close(); } catch (_) { /* ignore */ }
  try { if (cleanup) cleanup(); } catch (_) { /* ignore */ }
}
