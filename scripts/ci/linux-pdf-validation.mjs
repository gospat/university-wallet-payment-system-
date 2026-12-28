#!/usr/bin/env node
// =============================================================================
// Isolated release validation — REAL LINUX PDF RENDER VALIDATION
// =============================================================================
// Renders a genuine bursary report PDF through the APPLICATION'S OWN hardened
// report pipeline (`generatePdfReport`) using a REAL Chromium on the Linux
// runner. The sandbox / TLS / SSRF controls owned by `pdfLauncher` are reused —
// this script never launches its own weakened browser.
//
// Verified:
//   · valid `%PDF-` signature + `%%EOF` trailer (a real PDF, not HTML)
//   · readable document contents (pdftotext extraction)
//   · expected financial totals present in the rendered document
//   · download-handling contract (application/pdf + .pdf filename)
//   · browser + temporary-resource cleanup (no leftover render profile dirs)
//
// TRUTHFULNESS: a missing Chromium, a skipped render or an unreadable PDF all
// exit non-zero. An unmatched test pattern is never counted as success.
// =============================================================================
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');
const API_DIR = path.join(REPO_ROOT, 'api');
const OUT_DIR = process.env.PDF_OUT_DIR || path.join(REPO_ROOT, 'artifacts', 'linux-pdf');

// Synthetic but distinctive values so extraction can be asserted unambiguously.
// 987654 (`TotalDebtors`) is NOT money-shaped → rendered verbatim.
// 1234567.89 (`TotalOutstandingAmount`) IS money-shaped → rendered ₦1,234,567.89.
const TOTAL_DEBTORS = 987654;
const TOTAL_OUTSTANDING = 1234567.89;
const TOTAL_OUTSTANDING_DISPLAY = '1,234,567.89';
const REPORT_UUID = 'VAL-ISOLATED-0001';
const REPORT_NAME = 'Outstanding Debtors (Isolated Validation)';

const failures = [];
function check(ok, label) {
  if (ok) console.log(`  ✓ ${label}`);
  else {
    console.error(`  ✗ ${label}`);
    failures.push(label);
  }
}

function leftoverPdfProfileDirs() {
  try {
    return fs.readdirSync('/tmp').filter((n) => n.startsWith('uni-pdf-'));
  } catch {
    return [];
  }
}

function extractText(pdfPath) {
  // poppler-utils provides pdftotext. Installed by the workflow; absence is a
  // hard failure (we must not silently skip the content check).
  const raw = execFileSync('pdftotext', ['-layout', pdfPath, '-'], { encoding: 'utf8' });
  return raw;
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });

  const distPdf = path.join(API_DIR, 'dist', 'services', 'reportExport', 'pdf.js');
  if (!fs.existsSync(distPdf)) {
    console.error(`[pdf] FATAL: compiled report pipeline not found at ${distPdf} — build the API first`);
    process.exit(2);
  }

  const mod = await import(pathToFileURL(distPdf).href);
  const generatePdfReport = mod.generatePdfReport ?? mod.default?.generatePdfReport;
  const pdfContentType = mod.pdfContentType ?? mod.default?.pdfContentType;
  if (typeof generatePdfReport !== 'function') {
    console.error('[pdf] FATAL: generatePdfReport is not exported from the compiled report pipeline');
    process.exit(2);
  }

  // ---- 0. Cleanup baseline ------------------------------------------------
  const before = leftoverPdfProfileDirs();
  console.log(`[pdf] pre-render leftover /tmp/uni-pdf-* dirs = ${before.length}`);

  const generatedBy = { name: 'Isolated CI Validator', email: 'ci-validator@synthetic.invalid' };
  const summaryHtml = `<table><thead><tr><th>Metric</th><th>Value</th></tr></thead><tbody>
    <tr><td>Total Debtors</td><td class="num">${TOTAL_DEBTORS}</td></tr>
    <tr><td>Total Outstanding Amount</td><td class="num">₦${TOTAL_OUTSTANDING_DISPLAY}</td></tr>
    <tr><td>Fully Settled (PAID) Excluded</td><td class="num">1</td></tr>
  </tbody></table>`;
  const detailedHtml = `<table><thead><tr><th>Invoice</th><th>Status</th><th>Outstanding</th></tr></thead><tbody>
    <tr><td>INV-VAL-0001</td><td>UNPAID</td><td class="num">₦${TOTAL_OUTSTANDING_DISPLAY}</td></tr>
  </tbody></table>`;

  // ---- 1. Render the real PDF --------------------------------------------
  console.log('[pdf] rendering PDF through the hardened report pipeline…');
  const started = Date.now();
  const result = await generatePdfReport({
    reportName: REPORT_NAME,
    reportType: 'OUTSTANDING_DEBTORS',
    reportUuid: REPORT_UUID,
    generatedBy,
    dateRange: { start: new Date('2026-01-01'), end: new Date('2026-12-31') },
    filtersSummary: 'Status=UNPAID · Session=2026/2027',
    summaryHtml,
    detailedHtml,
  });
  const elapsedMs = Date.now() - started;

  const buffer = result?.buffer;
  check(Buffer.isBuffer(buffer) && buffer.length > 0, `render returned a non-empty buffer (${buffer?.length ?? 0} bytes, ${elapsedMs}ms)`);
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) throw new Error('render produced no buffer');

  // ---- 2. Signature + trailer --------------------------------------------
  check(buffer.subarray(0, 5).toString('latin1') === '%PDF-', 'valid %PDF- signature');
  const tail = buffer.subarray(Math.max(0, buffer.length - 2048)).toString('latin1');
  check(tail.includes('%%EOF'), 'valid %%EOF trailer');
  check(result.pageCount >= 1, `pageCount reported (${result.pageCount})`);

  // ---- 3. Persist + extract ----------------------------------------------
  const pdfPath = path.join(OUT_DIR, `${REPORT_NAME.replace(/[^\w]+/g, '_')}_${REPORT_UUID}.pdf`);
  fs.writeFileSync(pdfPath, buffer);
  console.log(`[pdf] wrote ${path.relative(REPO_ROOT, pdfPath)}`);

  let text = '';
  try {
    text = extractText(pdfPath);
  } catch (err) {
    check(false, `pdftotext extraction succeeded (${err?.message})`);
  }
  const compact = text.replace(/\s+/g, '');
  // Extraction may reflow spacing/kerning, so compare on an alphanumeric-only
  // projection for identity strings, while keeping exact matches for the
  // numbers that were rendered verbatim.
  const alnum = (s) => String(s).replace(/[^a-z0-9]/gi, '').toLowerCase();
  check(compact.length > 0, `pdftotext produced readable text (${compact.length} chars)`);
  check(alnum(text).includes('bellsuniversityoftechnology'), 'brand header present in rendered document');
  check(alnum(text).includes(alnum(REPORT_UUID)), `report UUID present in rendered document (${REPORT_UUID})`);
  check(compact.includes(String(TOTAL_DEBTORS)), `expected non-money total present (${TOTAL_DEBTORS})`);
  check(
    compact.includes(TOTAL_OUTSTANDING_DISPLAY) || alnum(text).includes(alnum(TOTAL_OUTSTANDING_DISPLAY)),
    `expected financial total present (${TOTAL_OUTSTANDING_DISPLAY})`,
  );

  // ---- 4. Download-handling contract -------------------------------------
  if (typeof pdfContentType === 'function') {
    const ct = pdfContentType();
    check(ct.contentType === 'application/pdf', `download content-type is application/pdf (${ct.contentType})`);
    const fname = ct.filename(REPORT_NAME, REPORT_UUID);
    check(/\.pdf$/.test(fname), `download filename ends with .pdf (${fname})`);
  } else {
    check(false, 'pdfContentType() export available for download-handling verification');
  }

  // ---- 5. Cleanup --------------------------------------------------------
  // generatePdfReport awaits closeBrowserSafe() in its finally block, which
  // closes the browser and removes the isolated profile dir.
  await new Promise((r) => setTimeout(r, 1500));
  const after = leftoverPdfProfileDirs();
  const leaked = after.filter((d) => !before.includes(d));
  check(leaked.length === 0, `no leftover Chromium profile dirs after render (leaked: ${leaked.join(', ') || 'none'})`);

  if (failures.length) {
    console.error(`\n[pdf] FAILED (${failures.length})`);
    for (const f of failures) console.error(`   ✗ ${f}`);
    process.exit(1);
  }
  console.log('\n[pdf] RESULT: PASS — real Linux PDF render validated');
}

main().catch((err) => {
  console.error('[pdf] FATAL:', err?.stack || err?.message || err);
  process.exit(1);
});
