/**
 * R-3 — MySQL SEARCH COMPATIBILITY: endpoint contract for every affected route
 * =============================================================================
 * `mode: 'insensitive'` is a PostgreSQL-only Prisma option. On MySQL the client
 * REJECTS it with a PrismaClientValidationError ("Unknown argument `mode`"),
 * which surfaced as HTTP 500 on the administrative / bursary search paths.
 *
 * This suite mounts the REAL routers (src/routes/admin.ts, src/routes/bursary.ts)
 * with the REAL authorization middlewares (protect / restrictTo / requirePermission)
 * and the REAL query validation, doubling ONLY Prisma. The double:
 *   · DEEP-SCANS every query argument for a `mode` key, and
 *   · THROWS a PrismaClientValidationError-shaped error if one is present,
 *     exactly reproducing the MySQL rejection.
 *
 * Consequence: any regression that reintroduces `mode:'insensitive'` turns the
 * affected request into HTTP 500 and fails this suite. Every asserted request
 * therefore simultaneously proves (a) no `mode` reaches Prisma and (b) no HTTP
 * 500 / raw Prisma error escapes to the caller.
 *
 * No live DB, no Redis, no network, no production data.
 *
 * Affected routes covered (7):
 *   ADMIN  GET /admin/payments              (VIEW_PAYMENTS)
 *   ADMIN  GET /admin/receipts              (VIEW_RECEIPTS)
 *   ADMIN  GET /admin/receipts/export.csv   (VIEW_RECEIPTS)
 *   ADMIN  GET /admin/email-delivery-logs   (VIEW_EMAIL_DELIVERY_LOGS)
 *   BURSARY GET /bursary/payments           (VIEW_PAYMENTS)
 *   BURSARY GET /bursary/receipts           (VIEW_RECEIPTS)
 *   BURSARY GET /bursary/receipts/export.csv(VIEW_RECEIPTS)
 */

import express, { Request, Response, NextFunction } from 'express';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import fs from 'fs';
import path from 'path';
import { Role, AccountStatus } from '@prisma/client';

// ---------------------------------------------------------------------------
// Prisma double — records every query and rejects any `mode` argument.
// ---------------------------------------------------------------------------
type PrismaCall = { model: string; op: string; args: any };
const prismaCalls: PrismaCall[] = [];
const modeViolations: Array<{ model: string; op: string; modePath: string }> = [];

function findModePath(node: any, p: string): string | null {
  if (node === null || node === undefined) return null;
  if (typeof node !== 'object') return null;
  if (Array.isArray(node)) {
    for (let i = 0; i < node.length; i += 1) {
      const hit = findModePath(node[i], `${p}[${i}]`);
      if (hit) return hit;
    }
    return null;
  }
  for (const key of Object.keys(node)) {
    if (key === 'mode') return `${p}.mode`;
    const hit = findModePath((node as any)[key], `${p}.${key}`);
    if (hit) return hit;
  }
  return null;
}

function recordOrThrow(model: string, op: string, args: any) {
  const modePath = findModePath(args, '$');
  if (modePath) {
    modeViolations.push({ model, op, modePath });
    const err: any = new Error(
      `Invalid \`prisma.${model}.${op}()\` invocation: Unknown argument \`mode\` at ${modePath}. ` +
        '`mode` is a PostgreSQL-only option and is rejected by the MySQL client.',
    );
    err.name = 'PrismaClientValidationError';
    throw err;
  }
  prismaCalls.push({ model, op, args });
}

const ROWS = {
  transactions: [
    {
      id: 1,
      reference: 'REF-1',
      amount: 1000,
      status: 'SUCCESS',
      createdAt: new Date('2026-01-02T03:04:05Z'),
      user: { id: 10, firstName: 'Chidi', lastName: 'Okafor', email: 'chidi@uni.edu.ng', matricNumber: 'BU/2026/1' },
      invoice: { id: 5, invoiceNumber: 'INV-1', fee: { id: 3, name: 'Tuition', feeCode: 'FEE-1' } },
      receipts: [],
    },
  ],
  receipts: [
    {
      id: 1,
      receiptNumber: 'RCP-1',
      verificationToken: 'tok-1',
      paidAt: new Date('2026-01-02T03:04:05Z'),
      paidAmount: 1000,
      isVoided: false,
      student: { id: 10, firstName: 'Chidi', lastName: 'Okafor', email: 'chidi@uni.edu.ng', matricNumber: 'BU/2026/1' },
      invoice: { id: 5, invoiceNumber: 'INV-1', fee: { id: 3, name: 'Tuition', feeCode: 'FEE-1' } },
      transaction: { reference: 'REF-1', paystackChannel: 'card', gateway: 'PAYSTACK', type: 'PAYMENT', amount: 1000, status: 'SUCCESS', createdAt: new Date('2026-01-02T03:04:05Z') },
    },
  ],
  emailLogs: [
    {
      id: 1,
      toAddress: 'chidi@uni.edu.ng',
      emailType: 'CREDENTIALS',
      status: 'SENT',
      createdAt: new Date('2026-01-02T03:04:05Z'),
      recipient: { id: 10, email: 'chidi@uni.edu.ng', firstName: 'Chidi', lastName: 'Okafor', matricNumber: 'BU/2026/1' },
      triggeredByAdmin: null,
      studentImport: null,
    },
  ],
};

const state = {
  users: {} as Record<number, any>,
  rolePerms: {} as Record<string, string[]>,
};

const mockPrisma: any = {
  user: {
    findUnique: jest.fn((a: any) => Promise.resolve(state.users[a?.where?.id] ?? null)),
    findFirst: jest.fn(() => Promise.resolve(null)),
  },
  rolePermission: {
    findMany: jest.fn((a: any) =>
      Promise.resolve((state.rolePerms[String(a?.where?.role)] ?? []).map((key) => ({ permission: { key } }))),
    ),
  },
  // ADMIN baseline is treated as seeded ⇒ stored perms honoured literally.
  counter: { findUnique: jest.fn(() => Promise.resolve({ id: RBAC_ADMIN_INIT_SENTINEL_ID })) },
  userPermissionProfile: { findUnique: jest.fn(() => Promise.resolve(null)) },
  transaction: {
    findMany: jest.fn((a: any) => {
      recordOrThrow('transaction', 'findMany', a);
      return Promise.resolve(ROWS.transactions);
    }),
    count: jest.fn((a: any) => {
      recordOrThrow('transaction', 'count', a);
      return Promise.resolve(ROWS.transactions.length);
    }),
  },
  receipt: {
    findMany: jest.fn((a: any) => {
      recordOrThrow('receipt', 'findMany', a);
      return Promise.resolve(ROWS.receipts);
    }),
    count: jest.fn((a: any) => {
      recordOrThrow('receipt', 'count', a);
      return Promise.resolve(ROWS.receipts.length);
    }),
  },
  emailDeliveryLog: {
    findMany: jest.fn((a: any) => {
      recordOrThrow('emailDeliveryLog', 'findMany', a);
      return Promise.resolve(ROWS.emailLogs);
    }),
    count: jest.fn((a: any) => {
      recordOrThrow('emailDeliveryLog', 'count', a);
      return Promise.resolve(ROWS.emailLogs.length);
    }),
  },
  $transaction: jest.fn(async (fn: any) => fn({})),
};

jest.mock('../config/database', () => ({ __esModule: true, default: mockPrisma }));
jest.mock('../controllers/admin', () => ({ getDashboardStats: jest.fn(), addStudent: jest.fn() }));
jest.mock('../controllers/bulkUpload', () => ({
  confirmStudentUpload: jest.fn(),
  downloadCredentialsCsv: jest.fn(),
  downloadErrorCsv: jest.fn(),
  getImportRun: jest.fn(),
  listImportRunRows: jest.fn(),
  listImportRuns: jest.fn(),
  previewStudentUpload: jest.fn(),
  resendImportRowCredentials: jest.fn(),
  retryImportRun: jest.fn(),
  stageStudentUpload: jest.fn(),
}));
jest.mock('../controllers/refunds', () => ({
  adminListRefunds: jest.fn(),
  adminApproveRefund: jest.fn(),
  adminRejectRefund: jest.fn(),
  bursaryListRefunds: jest.fn(),
  bursaryRequestRefund: jest.fn(),
}));
jest.mock('../controllers/payments', () => ({
  getTransactionForVerify: jest.fn(),
  lookupTransactionForVerify: jest.fn(),
  verifyPaymentByTransactionId: jest.fn(),
}));
jest.mock('../services/refund', () => ({ RefundService: { assertTransactionMutable: jest.fn() } }));
jest.mock('../services/search', () => ({ AdminSearchService: {} }));
jest.mock('../services/systemSettings', () => ({ SystemSettingsService: {} }));
jest.mock('../services/adminNotification', () => ({ AdminNotificationService: {} }));
jest.mock('../services/transactionCancellation', () => {
  const { z } = jest.requireActual('zod');
  return {
    CancelTransactionBodySchema: z.object({}).passthrough(),
    TransactionCancellationService: {},
  };
});
jest.mock('../queues/emailQueue', () => ({
  __esModule: true,
  dispatchEmail: jest.fn(),
  makeEmailJobId: (jest.requireActual('../queues/emailQueue') as any).makeEmailJobId,
}));

import adminRouter from '../routes/admin';
import bursaryRouter from '../routes/bursary';
import { globalErrorHandler } from '../middlewares/error';
import { bumpRolePermsVersion } from '../services/permissionResolver';
import { RBAC_ADMIN_INIT_SENTINEL_ID } from '../services/permissionSeed';

const API = '/api/v1';

const token = (id: number, role: Role) =>
  jwt.sign(
    { id, role, email: `${role.toLowerCase()}${id}@uni.edu.ng`, permissions: [], type: 'access', jti: `${id}-${Date.now()}` },
    process.env.JWT_SECRET as string,
    { expiresIn: '15m' },
  );
const auth = (id: number, role: Role) => ({ Authorization: `Bearer ${token(id, role)}` });

const ADMIN_ID = 7001;
const BURSARY_ID = 7002;
const STUDENT_ID = 7003;

const ADMIN = auth(ADMIN_ID, Role.ADMIN);
const BURSARY = auth(BURSARY_ID, Role.BURSARY);

const app = express();
app.use(express.json());
app.use(`${API}/admin`, adminRouter);
app.use(`${API}/bursary`, bursaryRouter);
app.use(globalErrorHandler as unknown as (err: any, req: Request, res: Response, next: NextFunction) => void);

const setUser = (id: number, role: Role) => {
  state.users[id] = {
    id,
    email: `${role.toLowerCase()}${id}@uni.edu.ng`,
    role,
    accountStatus: AccountStatus.ACTIVE,
    isSuperAdmin: false,
    mustChangePassword: false,
    mfaEnabled: false,
    authVersion: 0,
  };
};

const setRolePerms = (role: Role, keys: string[]) => {
  state.rolePerms[role] = keys;
  bumpRolePermsVersion();
};

beforeEach(() => {
  state.users = {};
  state.rolePerms = {};
  prismaCalls.length = 0;
  modeViolations.length = 0;
  (mockPrisma.user.findUnique as jest.Mock).mockClear();
  bumpRolePermsVersion();

  setUser(ADMIN_ID, Role.ADMIN);
  setUser(BURSARY_ID, Role.BURSARY);
  setUser(STUDENT_ID, Role.STUDENT);
  setRolePerms(Role.ADMIN, ['VIEW_PAYMENTS', 'VIEW_RECEIPTS', 'VIEW_EMAIL_DELIVERY_LOGS']);
  setRolePerms(Role.BURSARY, ['VIEW_PAYMENTS', 'VIEW_RECEIPTS', 'VIEW_EMAIL_DELIVERY_LOGS']);
});

// ---------------------------------------------------------------------------
// Search-input battery — the exact classes R-3 must survive on MySQL.
// ---------------------------------------------------------------------------
const SEARCH_INPUTS: Array<{ label: string; value: string }> = [
  { label: 'lowercase name', value: 'okafor' },
  { label: 'uppercase name', value: 'OKAFOR' },
  { label: 'mixed-case name', value: 'OkAfOr' },
  { label: 'lowercase matric', value: 'bu/2026/1' },
  { label: 'uppercase matric', value: 'BU/2026/1' },
  { label: 'feeCode', value: 'FEE-1' },
  { label: 'reference', value: 'ref-1' },
  { label: 'email fragment', value: '@uni.edu.ng' },
  { label: 'apostrophe', value: "o'connor" },
  { label: 'sql-like wildcards', value: '100%_off' },
  { label: 'injection-shaped literal', value: "'; DROP TABLE payments; --" },
  { label: 'unicode + emoji', value: 'çàé中🚀' },
  { label: 'leading/trailing whitespace', value: '  spaced  ' },
  { label: 'max length (200)', value: 'a'.repeat(200) },
];

/** Routes that share the `q` search parameter (JSON list endpoints). */
const JSON_LIST_ENDPOINTS: Array<{ name: string; url: string; headers: Record<string, string>; body: 'items' | 'rows' }> = [
  { name: 'ADMIN GET /admin/payments', url: `${API}/admin/payments`, headers: ADMIN, body: 'items' },
  { name: 'ADMIN GET /admin/receipts', url: `${API}/admin/receipts`, headers: ADMIN, body: 'items' },
  { name: 'ADMIN GET /admin/email-delivery-logs', url: `${API}/admin/email-delivery-logs`, headers: ADMIN, body: 'rows' },
  { name: 'BURSARY GET /bursary/payments', url: `${API}/bursary/payments`, headers: BURSARY, body: 'items' },
  { name: 'BURSARY GET /bursary/receipts', url: `${API}/bursary/receipts`, headers: BURSARY, body: 'items' },
];

const CSV_ENDPOINTS: Array<{ name: string; url: string; headers: Record<string, string> }> = [
  { name: 'ADMIN GET /admin/receipts/export.csv', url: `${API}/admin/receipts/export.csv`, headers: ADMIN },
  { name: 'BURSARY GET /bursary/receipts/export.csv', url: `${API}/bursary/receipts/export.csv`, headers: BURSARY },
];

function expectNoRawPrismaLeak(res: request.Response) {
  const serialized = JSON.stringify(res.body ?? {}) + String(res.text ?? '');
  expect(serialized).not.toMatch(/PrismaClientValidationError/);
  expect(serialized).not.toMatch(/Unknown argument .?mode/i);
  expect(serialized).not.toMatch(/@prisma\/client/);
}

describe('R-3 static guard — no active mode:\'insensitive\' expression remains', () => {
  const SOURCES = [
    '../routes/admin.ts',
    '../routes/bursary.ts',
    '../services/student.ts',
    '../services/studentImport.ts',
  ];
  const MODE_RE = /mode\s*:\s*['"]insensitive['"]/;

  it.each(SOURCES)('%s contains no active mode:\'insensitive\' (only explanatory comments)', (rel) => {
    const file = path.resolve(__dirname, rel);
    const lines = fs.readFileSync(file, 'utf8').split('\n');
    const offenders: string[] = [];
    lines.forEach((line, idx) => {
      const m = MODE_RE.exec(line);
      if (!m) return;
      const commentAt = line.indexOf('//');
      const isCommentOnly = commentAt !== -1 && commentAt < (m.index ?? 0);
      if (!isCommentOnly) offenders.push(`line ${idx + 1}: ${line.trim()}`);
    });
    expect(offenders).toEqual([]);
  });
});

describe('R-3 search endpoints — case/partial/wildcard/empty/whitespace/special inputs', () => {
  it.each(JSON_LIST_ENDPOINTS)('$name — q battery never 500s and never emits mode', async (ep) => {
    for (const input of SEARCH_INPUTS) {
      const res = await request(app).get(ep.url).query({ q: input.value }).set(ep.headers as any);
      expect([200, 400]).toContain(res.status);
      expectNoRawPrismaLeak(res);
      if (res.status === 200) {
        expect(res.body?.status).toBe('success');
        expect(res.body?.data).toHaveProperty(ep.body);
      }
    }
    // The double throws on any `mode`; a regression would fail the loop above.
    expect(modeViolations).toEqual([]);
    expect(prismaCalls.some((c) => c.op === 'findMany')).toBe(true);
  });

  it.each(CSV_ENDPOINTS)('$name — q battery never 500s; always serves CSV', async (ep) => {
    for (const input of SEARCH_INPUTS) {
      const csv = await request(app).get(ep.url).query({ q: input.value }).set(ep.headers as any);
      expect([200, 400]).toContain(csv.status);
      expectNoRawPrismaLeak(csv);
      if (csv.status === 200) {
        expect(String(csv.headers['content-type'] ?? '')).toMatch(/text\/csv/);
        expect(String(csv.text ?? '').length).toBeGreaterThan(0);
      }
      // `format` is NOT part of the validated query schema, so validateQuery
      // strips it before the handler runs; the endpoint therefore always serves
      // CSV regardless of ?format=json. Asserted here so the contract is pinned.
      const withFormat = await request(app).get(ep.url).query({ q: input.value, format: 'json' }).set(ep.headers as any);
      expect([200, 400]).toContain(withFormat.status);
      expectNoRawPrismaLeak(withFormat);
      if (withFormat.status === 200) {
        expect(String(withFormat.headers['content-type'] ?? '')).toMatch(/text\/csv/);
      }
    }
    expect(modeViolations).toEqual([]);
  });

  it('empty and whitespace-only q fall through to an unfiltered listing (200, no OR search)', async () => {
    for (const value of ['', '   ']) {
      const res = await request(app).get(`${API}/admin/payments`).query({ q: value }).set(ADMIN as any);
      expect(res.status).toBe(200);
      // No resolvedPrisma call may carry an OR search clause for a blank query.
      const searches = prismaCalls.filter((c) => c.model === 'transaction' && c.op === 'findMany');
      expect(searches.length).toBeGreaterThan(0);
      expect(searches[searches.length - 1].args.where?.OR).toBeUndefined();
    }
  });

  it('email-delivery-logs toAddressContains battery never 500s (incl. blank/whitespace)', async () => {
    const values = [...SEARCH_INPUTS.map((i) => i.value), '', '   '];
    for (const value of values) {
      const res = await request(app)
        .get(`${API}/admin/email-delivery-logs`)
        .query({ toAddressContains: value.slice(0, 254) })
        .set(ADMIN as any);
      expect([200, 400]).toContain(res.status);
      expectNoRawPrismaLeak(res);
    }
    expect(modeViolations).toEqual([]);
  });

  it('pagination + search is honoured (page/pageSize preserved, totalPages returned)', async () => {
    const res = await request(app)
      .get(`${API}/admin/payments`)
      .query({ q: 'okafor', page: 2, pageSize: 10 })
      .set(ADMIN as any);
    expect(res.status).toBe(200);
    expect(res.body.data.page).toBe(2);
    expect(res.body.data.pageSize).toBe(10);
    expect(res.body.data).toHaveProperty('totalPages');
  });

  it('invalid enum filters are rejected as 400 (not 500) by query validation', async () => {
    const cases: Array<[string, Record<string, string>]> = [
      [`${API}/admin/payments`, { status: 'BOGUS' }],
      [`${API}/admin/payments`, { gateway: 'BOGUS' }],
      [`${API}/admin/receipts`, { isVoided: 'maybe' }],
      [`${API}/bursary/payments`, { status: 'BOGUS' }],
      [`${API}/bursary/receipts`, { isVoided: 'maybe' }],
    ];
    for (const [url, q] of cases) {
      const headers = url.includes('/bursary/') ? BURSARY : ADMIN;
      const res = await request(app).get(url).query(q).set(headers as any);
      expect(res.status).toBe(400);
      expectNoRawPrismaLeak(res);
    }
  });

  it('authorization boundaries hold on the search routes', async () => {
    // Unauthenticated
    expect((await request(app).get(`${API}/admin/payments`)).status).toBe(401);
    expect((await request(app).get(`${API}/bursary/payments`)).status).toBe(401);
    // STUDENT is never admitted to the ADMIN router
    expect((await request(app).get(`${API}/admin/payments`).set(auth(STUDENT_ID, Role.STUDENT) as any)).status).toBe(403);
    // Capability missing → 403 (not 500)
    setRolePerms(Role.ADMIN, ['MANAGE_USERS']);
    expect((await request(app).get(`${API}/admin/payments`).query({ q: 'okafor' }).set(ADMIN as any)).status).toBe(403);
  });
});
