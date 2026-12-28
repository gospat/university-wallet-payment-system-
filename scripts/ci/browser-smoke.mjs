#!/usr/bin/env node
// =============================================================================
// Isolated release validation — AUTHENTICATED BROWSER SMOKE (Linux runner)
// =============================================================================
// A SHORT authenticated smoke against the isolated development runtime:
//   · Student portal  (includes the mandatory first-login password change)
//   · Administrative portal
//   · Bursary portal
//   · Restricted-permission boundary (a student must NOT reach /admin/*)
//   · Affected reporting pages + search routes render without an error boundary
//
// SCOPE: this is NOT the full 572-screenshot responsive review. It proves that
// authentication, role landing, the password-change gate and the reporting/
// search routes are functional end-to-end against a real API + real database.
//
// ISOLATION: synthetic users seeded by `prisma db seed` into a DISPOSABLE
// database. The API is started with all external integrations disabled
// (QUEUE_DISABLE_WORKERS=true, synthetic provider keys) so no real payment or
// email can be emitted. Chromium runs with the renderer sandbox ENABLED — no
// prohibited weakening switch (--no-sandbox / --disable-setuid-sandbox / …) is
// ever passed.
//
// TRUTHFULNESS: any failed assertion exits non-zero. Never a silent pass.
// =============================================================================
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');
const API_DIR = path.join(REPO_ROOT, 'api');

function required(name) {
  const v = process.env[name];
  if (!v || !String(v).trim()) {
    console.error(`[smoke] FATAL: ${name} is required`);
    process.exit(2);
  }
  return String(v).trim();
}

const APP_URL = required('SMOKE_APP_URL').replace(/\/+$/, ''); // http://127.0.0.1:5173
const API_BASE = required('SMOKE_API_BASE').replace(/\/+$/, ''); // http://127.0.0.1:3001/api/v1
const OUT_DIR = process.env.SMOKE_OUT_DIR || path.join(REPO_ROOT, 'artifacts', 'browser-smoke');

const ACCOUNTS = {
  admin: {
    identifier: process.env.SEED_ADMIN_EMAIL || 'admin@university.edu.ng',
    password: required('SEED_ADMIN_PASSWORD'),
    loginPath: '/admin/login',
    identifierSelector: '#admin-identifier',
    landing: '/admin/dashboard',
    routes: ['/admin/reports/centre', '/admin/students', '/admin/payments'],
  },
  bursary: {
    identifier: process.env.SEED_BURSARY_EMAIL || 'finance@university.edu.ng',
    password: required('SEED_BURSARY_PASSWORD'),
    loginPath: '/bursary/login',
    identifierSelector: '#bursary-identifier',
    landing: '/bursary/dashboard',
    routes: ['/bursary/reports/centre', '/bursary/students', '/bursary/payments'],
  },
  student: {
    identifier: process.env.SEED_STUDENT_EMAIL || 'student1@university.edu.ng',
    password: required('SEED_STUDENT_PASSWORD'),
    loginPath: '/student/login',
    identifierSelector: '#student-identifier',
    landing: '/student/dashboard',
    // 33 chars, upper+lower+digit+symbol → passes the gate's strength rules and
    // the API min-8 policy while differing from the temporary password.
    newPassword: process.env.SMOKE_STUDENT_NEW_PASSWORD || 'Bells-Ci-Synthetic-2026!x',
    routes: ['/student/payments', '/student/receipts'],
  },
};

// Error-boundary / crash markers that must never appear on a healthy page.
const ERROR_MARKERS = [
  'Something went wrong',
  'Application error',
  'Unhandled Runtime Error',
  'Cannot read properties of undefined',
];

const failures = [];
function check(ok, label) {
  if (ok) {
    console.log(`  ✓ ${label}`);
  } else {
    console.error(`  ✗ ${label}`);
    failures.push(label);
  }
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function waitForHttp(url, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs;
  let lastErr = null;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url, { redirect: 'manual' });
      if (res.status >= 200 && res.status < 500) return res.status;
      lastErr = new Error(`HTTP ${res.status}`);
    } catch (err) {
      lastErr = err;
    }
    await sleep(1000);
  }
  throw new Error(`${label} did not become reachable at ${url} within ${timeoutMs}ms (${lastErr?.message})`);
}

async function loadPuppeteer() {
  const requireFromApi = createRequire(path.join(API_DIR, 'package.json'));
  const entry = requireFromApi.resolve('puppeteer');
  const ns = await import(pathToFileURL(entry).href);
  const api = ns?.default && typeof ns.default.launch === 'function' ? ns.default : ns;
  if (typeof api.launch !== 'function') throw new Error('puppeteer did not export launch()');
  return api;
}

function assertNoProhibitedChromiumArgs(args) {
  const prohibited = [
    '--no-sandbox',
    '--disable-setuid-sandbox',
    '--single-process',
    '--disable-web-security',
    '--allow-running-insecure-content',
    '--ignore-certificate-errors',
  ];
  for (const bad of prohibited) {
    for (const a of args) {
      if (a === bad || a.startsWith(`${bad}=`)) {
        throw new Error(`Prohibited Chromium switch "${bad}" must never be used — the sandbox must stay enabled.`);
      }
    }
  }
}

async function clickByText(page, text) {
  const clicked = await page.evaluate((t) => {
    const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
    const els = Array.from(document.querySelectorAll('button, a, [role="button"]'));
    const el = els.find((e) => norm(e.textContent).includes(t));
    if (!el) return false;
    el.click();
    return true;
  }, text);
  if (!clicked) throw new Error(`no clickable element containing text "${text}"`);
}

async function pageText(page) {
  return page.evaluate(() => document.body?.innerText || '');
}

async function screenshot(page, name) {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const file = path.join(OUT_DIR, `${name}.png`);
  await page.screenshot({ path: file, fullPage: false });
  console.log(`  · screenshot ${path.relative(REPO_ROOT, file)}`);
}

async function waitForPath(page, prefix, timeoutMs = 30000) {
  await page.waitForFunction(
    (p) => window.location.pathname.startsWith(p),
    { timeout: timeoutMs, polling: 250 },
    prefix,
  );
}

/**
 * Log in through the real portal UI. `passwordOverride` is used for the second
 * student login (after the mandatory password change).
 */
async function login(page, account, passwordOverride) {
  await page.goto(`${APP_URL}${account.loginPath}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForSelector(account.identifierSelector, { timeout: 30000 });
  await page.waitForSelector('input[type="password"]', { timeout: 30000 });
  await page.click(account.identifierSelector);
  await page.type(account.identifierSelector, account.identifier, { delay: 5 });
  await page.click('input[type="password"]');
  await page.type('input[type="password"]', passwordOverride || account.password, { delay: 5 });
  // Each portal's primary action is a form submit button, but the visible label
  // differs per portal (Admin: "Secure Login", Bursary: "Login to Finance",
  // Student: "Access Portal"). Target the submit control directly so the smoke
  // is not coupled to any single portal's copy.
  const submitSelector = 'form button[type="submit"]';
  await page.waitForSelector(submitSelector, { timeout: 30000 });
  await page.click(submitSelector);
  await waitForPath(page, account.landing, 45000);
}

/** Drive the mandatory first-login password change gate (student only). */
async function completeMandatoryPasswordChange(page, account) {
  const gateVisible = async () => (await pageText(page)).includes('Action required — set your password');
  await page.waitForFunction(
    () => (document.body?.innerText || '').includes('Action required — set your password'),
    { timeout: 30000, polling: 250 },
  );
  check(await gateVisible(), 'student mandatory password-change gate is shown');

  const fields = await page.$$('input[type="password"]');
  check(fields.length >= 3, `password-change gate exposes 3 password fields (found ${fields.length})`);
  if (fields.length < 3) throw new Error('password-change gate did not expose the expected fields');

  await fields[0].click();
  await fields[0].type(account.password, { delay: 5 });
  await fields[1].click();
  await fields[1].type(account.newPassword, { delay: 5 });
  await fields[2].click();
  await fields[2].type(account.newPassword, { delay: 5 });
  await clickByText(page, 'Update password');

  await page.waitForFunction(
    () => !(document.body?.innerText || '').includes('Action required — set your password'),
    { timeout: 30000, polling: 250 },
  );
  check(true, 'student password change accepted — gate released');
}

async function assertHealthyPage(page, label) {
  const text = await pageText(page);
  const marker = ERROR_MARKERS.find((m) => text.includes(m));
  check(!marker, `${label} rendered without an error boundary${marker ? ` (found "${marker}")` : ''}`);
  return text;
}

async function main() {
  // ---- 0. Infrastructure readiness -----------------------------------------
  console.log('[smoke] waiting for API readiness…');
  await waitForHttp(`${API_BASE}/health`, 90000, 'API /health');
  check(true, `API health reachable at ${API_BASE}/health`);
  console.log('[smoke] waiting for frontend dev server…');
  await waitForHttp(`${APP_URL}/`, 120000, 'frontend');
  check(true, `frontend reachable at ${APP_URL}`);

  // ---- 1. Launch Chromium (sandbox ENABLED) --------------------------------
  const puppeteer = await loadPuppeteer();
  const args = [
    '--disable-dev-shm-usage',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-features=VizDisplayCompositor,Translate',
  ];
  assertNoProhibitedChromiumArgs(args);
  const browser = await puppeteer.launch({
    headless: true,
    executablePath: process.env.PUPPETEER_EXECUTABLE_PATH || undefined,
    args,
    protocolTimeout: 90000,
  });
  console.log(`[smoke] Chromium launched (sandbox enabled) executablePath=${process.env.PUPPETEER_EXECUTABLE_PATH || '(bundled)'}`);

  try {
    // ---- 2. Administrative portal -----------------------------------------
    console.log('\n[smoke] ADMIN portal');
    {
      const page = await browser.newPage();
      await page.setViewport({ width: 1440, height: 900 });
      await login(page, ACCOUNTS.admin);
      check(true, 'admin login landed on /admin/dashboard');
      await screenshot(page, '01-admin-dashboard');
      for (const route of ACCOUNTS.admin.routes) {
        await page.goto(`${APP_URL}${route}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
        await sleep(800);
        await assertHealthyPage(page, `admin ${route}`);
        await screenshot(page, `02-admin-${route.replace(/[^\w]+/g, '_')}`);
      }
      await page.close();
    }

    // ---- 3. Bursary portal -----------------------------------------------
    console.log('\n[smoke] BURSARY portal');
    {
      const page = await browser.newPage();
      await page.setViewport({ width: 1440, height: 900 });
      await login(page, ACCOUNTS.bursary);
      check(true, 'bursary login landed on /bursary/dashboard');
      await screenshot(page, '03-bursary-dashboard');
      for (const route of ACCOUNTS.bursary.routes) {
        await page.goto(`${APP_URL}${route}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
        await sleep(800);
        await assertHealthyPage(page, `bursary ${route}`);
        await screenshot(page, `04-bursary-${route.replace(/[^\w]+/g, '_')}`);
      }
      await page.close();
    }

    // ---- 4. Student portal + mandatory password change + restrictions -----
    console.log('\n[smoke] STUDENT portal');
    {
      const page = await browser.newPage();
      await page.setViewport({ width: 1280, height: 900 });
      await login(page, ACCOUNTS.student);
      check(true, 'student login landed on /student/dashboard');
      await screenshot(page, '05-student-gate');

      await completeMandatoryPasswordChange(page, ACCOUNTS.student);
      await screenshot(page, '06-student-dashboard');

      for (const route of ACCOUNTS.student.routes) {
        await page.goto(`${APP_URL}${route}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
        await sleep(800);
        await assertHealthyPage(page, `student ${route}`);
        await screenshot(page, `07-student-${route.replace(/[^\w]+/g, '_')}`);
      }

      // ---- 5. Restricted-permission boundary ------------------------------
      await page.goto(`${APP_URL}/admin/dashboard`, { waitUntil: 'domcontentloaded', timeout: 60000 });
      await sleep(1200);
      const adminPath = await page.evaluate(() => window.location.pathname);
      check(adminPath !== '/admin/dashboard', `student is denied /admin/dashboard (landed on ${adminPath})`);
      await screenshot(page, '08-student-denied-admin');
      await page.close();
    }

    // ---- 6. Re-login with the NEW password proves the change persisted ----
    console.log('\n[smoke] STUDENT re-login with rotated password');
    {
      const page = await browser.newPage();
      await login(page, ACCOUNTS.student, ACCOUNTS.student.newPassword);
      const text = await pageText(page);
      check(
        !text.includes('Action required — set your password'),
        'rotated password authenticates and the change gate no longer blocks',
      );
      await screenshot(page, '09-student-relogin');
      await page.close();
    }
  } finally {
    await browser.close();
  }

  // ---- 7. Verdict ---------------------------------------------------------
  if (failures.length) {
    console.error(`\n[smoke] FAILED (${failures.length})`);
    for (const f of failures) console.error(`   ✗ ${f}`);
    process.exit(1);
  }
  console.log('\n[smoke] RESULT: PASS — authenticated browser smoke completed');
}

main().catch((err) => {
  console.error('[smoke] FATAL:', err?.stack || err?.message || err);
  process.exit(1);
});
