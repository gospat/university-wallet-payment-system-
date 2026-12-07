/**
 * Finding #10 — async report artifact storage is INSTANCE-LOCAL (single-host).
 * Finding #11 — checked-in Nginx files are honest reference templates, not a
 *               byte-identical copy of production.
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  isReportStorageShared,
  resolveReportStorageDir,
  reportArtifactPath,
  reportDownloadUrl,
} from '../services/reportExport/storage';

const REPO_ROOT = path.join(__dirname, '..', '..', '..');
const readRepo = (rel: string) => fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');

describe('Finding #10 — report artifact storage honesty (single-host)', () => {
  it('#10.1 storage is explicitly NOT shared across instances', () => {
    // Honest capability flag: this deployment is single-host only.
    expect(isReportStorageShared()).toBe(false);
    const src = fs.readFileSync(path.join(__dirname, '..', 'services', 'reportExport', 'storage.ts'), 'utf8');
    expect(src).toMatch(/SINGLE-HOST ASSUMPTION/);
    expect(src).toMatch(/INSTANCE-LOCAL/);
    expect(src).toMatch(/NOT horizontally durable/);
  });

  it('#10.2 storage dir defaults under tmp/reports and honours REPORT_EXPORT_DIR', () => {
    const prev = process.env.REPORT_EXPORT_DIR;
    try {
      delete process.env.REPORT_EXPORT_DIR;
      const def = resolveReportStorageDir();
      expect(def.endsWith(path.join('tmp', 'reports'))).toBe(true);

      const custom = fs.mkdtempSync(path.join(require('os').tmpdir(), 'uni-rpt-'));
      process.env.REPORT_EXPORT_DIR = custom;
      expect(resolveReportStorageDir()).toBe(path.resolve(custom));
    } finally {
      if (prev === undefined) delete process.env.REPORT_EXPORT_DIR; else process.env.REPORT_EXPORT_DIR = prev;
    }
  });

  it('#10.3 artifact path is path-traversal safe by construction', () => {
    const dir = resolveReportStorageDir();
    const p = reportArtifactPath('../../etc/passwd', 'XLSX');
    expect(p.startsWith(dir)).toBe(true);
    expect(p.includes('..')).toBe(false);
    expect(p.endsWith('.xlsx')).toBe(true);
  });

  it('#10.4 download URL is server-relative and encodes the uuid', () => {
    expect(reportDownloadUrl('abc-123')).toBe('/api/v1/reports/download/abc-123');
  });
});

describe('Finding #11 — Nginx configs are honest templates', () => {
  const apiConf = () => readRepo('nginx/paymentapi.bellsuniversity.edu.ng.conf');
  const spaConf = () => readRepo('nginx/payment.bellsuniversity.edu.ng.conf');

  it('#11.1 both configs state they are NOT byte-identical to production', () => {
    for (const conf of [apiConf(), spaConf()]) {
      expect(conf).toMatch(/REFERENCE TEMPLATE/);
      expect(conf).toMatch(/NOT BYTE-IDENTICAL TO PRODUCTION/);
      expect(conf).toMatch(/nginx -T/);
    }
  });

  it('#11.2 stale PM2 reference removed from the API proxy config (systemd is authoritative)', () => {
    expect(apiConf()).not.toMatch(/PM2/);
    expect(apiConf()).toMatch(/SYSTEMD/);
  });

  it('#11.3 production-divergent values are flagged for independent comparison', () => {
    expect(spaConf()).toMatch(/PRODUCTION-DIVERGENT/);
  });
});
