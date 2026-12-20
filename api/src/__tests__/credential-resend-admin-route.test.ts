/**
 * CREDENTIAL RESEND — GENERAL ADMIN ROUTE (§12, §13, §14)
 * =============================================================================
 * Mounts the REAL admin router (src/routes/admin.ts) with the REAL authorization
 * middlewares (protect / restrictTo / requirePermission) and the REAL
 * StudentService.sendCredentialEmail. Only the network-touching queue dispatch
 * and Prisma are doubled. No live DB, no Redis, no network, no production data.
 *
 * Proves the general flow, which MUST obey the same delivery guarantees as the
 * import-row flow (credential-resend-delivery.test.ts):
 *
 *   POST /admin/users/:id/resend-credentials
 *     · requires an authenticated ADMIN holding RESEND_CREDENTIALS
 *     · a role/capability outsider is denied
 *     · addresses the email to the TARGET student
 *     · reports honestly (queued ≠ delivered; sent only when the durable log
 *       recorded SENT)
 *     · never returns or logs the plaintext password
 *     · preserves the durable colon-bearing business key
 */

import express, { Request, Response, NextFunction } from 'express';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { Role, AccountStatus, EmailDeliveryStatus } from '@prisma/client';

const dispatchEmailMock = jest.fn();
jest.mock('../queues/emailQueue', () => ({
  __esModule: true,
  dispatchEmail: (...args: any[]) => dispatchEmailMock(...args),
  makeEmailJobId: (jest.requireActual('../queues/emailQueue') as any).makeEmailJobId,
}));

// ---------------------------------------------------------------------------
// Mocked Prisma — just enough for the middlewares (protect + requirePermission)
// and the real credential-resend service.
// ---------------------------------------------------------------------------
const state = {
  users: {} as Record<number, any>,
  rolePerms: {} as Record<string, string[]>,
  students: {} as Record<number, any>,
  log: null as any,
  updates: [] as any[],
  audits: [] as any[],
};

const mockTx = {
  user: {
    update: jest.fn((a: any) => {
      state.updates.push(a);
      return Promise.resolve({ id: a.where.id });
    }),
  },
  refreshToken: { updateMany: jest.fn(() => Promise.resolve({ count: 1 })) },
  auditLog: {
    create: jest.fn((a: any) => {
      state.audits.push(a);
      return Promise.resolve({ id: 1 });
    }),
  },
};

const mockPrisma: any = {
  user: {
    findUnique: jest.fn((a: any) => Promise.resolve(state.users[a?.where?.id] ?? null)),
    findFirst: jest.fn((a: any) => {
      const w = a?.where ?? {};
      if (typeof w.id === 'number') {
        const s = state.students[w.id];
        if (!s) return Promise.resolve(null);
        if (w.role && s.role !== w.role) return Promise.resolve(null);
        return Promise.resolve({ ...s });
      }
      return Promise.resolve(null);
    }),
  },
  rolePermission: {
    findMany: jest.fn((a: any) =>
      Promise.resolve(
        (state.rolePerms[String(a?.where?.role)] ?? []).map((key) => ({ permission: { key } })),
      ),
    ),
  },
  // The ADMIN baseline HAS been seeded ⇒ a stored, non-empty baseline is honoured
  // literally (no silent full-registry escalation).
  counter: { findUnique: jest.fn(() => Promise.resolve({ id: RBAC_ADMIN_INIT_SENTINEL_ID })) },
  userPermissionProfile: { findUnique: jest.fn(() => Promise.resolve(null)) },
  emailDeliveryLog: { findFirst: jest.fn(() => Promise.resolve(state.log)) },
  $transaction: jest.fn(async (fn: any) => fn(mockTx)),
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

import adminRouter from '../routes/admin';
import { bumpRolePermsVersion } from '../services/permissionResolver';
import { ALL_PERMISSION_KEYS, RBAC_ADMIN_INIT_SENTINEL_ID } from '../services/permissionSeed';
import { makeEmailJobId } from '../queues/emailQueue';

const API = '/api/v1';

const token = (id: number, role: Role) =>
  jwt.sign(
    { id, role, email: `${role.toLowerCase()}${id}@uni.edu.ng`, permissions: [], type: 'access', jti: `${id}-${Date.now()}` },
    process.env.JWT_SECRET as string,
    { expiresIn: '15m' },
  );
const auth = (id: number, role: Role) => ({ Authorization: `Bearer ${token(id, role)}` });

const ADMIN_ID = 9001; // plain ADMIN (not flagged)
const BURSARY_ID = 9003;
const STUDENT_ACTOR_ID = 9004;

const ADMIN = auth(ADMIN_ID, Role.ADMIN);
const BURSARY = auth(BURSARY_ID, Role.BURSARY);
const STUDENT_ACTOR = auth(STUDENT_ACTOR_ID, Role.STUDENT);

const app = express();
app.use(express.json());
app.use(`${API}/admin`, adminRouter);
app.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
  res.status(err?.statusCode ?? err?.status ?? 500).json({ status: 'error', message: err?.message ?? 'error' });
});

const setUser = (id: number, role: Role, opts: { isSuperAdmin?: boolean } = {}) => {
  state.users[id] = {
    id,
    email: `${role.toLowerCase()}${id}@uni.edu.ng`,
    role,
    accountStatus: AccountStatus.ACTIVE,
    isSuperAdmin: opts.isSuperAdmin ?? false,
    mustChangePassword: false,
    mfaEnabled: false,
    authVersion: 0,
  };
};

const setStudent = (id: number, lastName = 'Okafor') => {
  state.students[id] = {
    id,
    email: `student${id}@uni.edu.ng`,
    firstName: 'Chidi',
    lastName,
    matricNumber: `BU/2026/${id}`,
    role: 'STUDENT',
  };
};

const setRolePerms = (role: Role, keys: string[]) => {
  state.rolePerms[role] = keys;
  bumpRolePermsVersion();
};

const resend = (targetId: number, headers: Record<string, string>) =>
  request(app).post(`${API}/admin/users/${targetId}/resend-credentials`).set(headers as any);

beforeEach(() => {
  state.users = {};
  state.rolePerms = {};
  state.students = {};
  state.log = null;
  state.updates = [];
  state.audits = [];
  dispatchEmailMock.mockReset();
  dispatchEmailMock.mockResolvedValue('queued');
  mockTx.user.update.mockClear();
  mockTx.refreshToken.updateMany.mockClear();
  mockTx.auditLog.create.mockClear();
  bumpRolePermsVersion();

  setUser(ADMIN_ID, Role.ADMIN);
  setUser(BURSARY_ID, Role.BURSARY);
  setUser(STUDENT_ACTOR_ID, Role.STUDENT);
  // Default: the plain ADMIN has the RESEND_CREDENTIALS capability.
  setRolePerms(Role.ADMIN, ['RESEND_CREDENTIALS']);
});

describe('§12 admin resend route — authorization boundaries', () => {
  it('rejects an unauthenticated request (401)', async () => {
    const res = await request(app).post(`${API}/admin/users/11/resend-credentials`);
    expect(res.status).toBe(401);
    expect(dispatchEmailMock).not.toHaveBeenCalled();
  });

  it('rejects a STUDENT (role boundary, 403)', async () => {
    setStudent(11);
    const res = await resend(11, STUDENT_ACTOR as any);
    expect(res.status).toBe(403);
    expect(dispatchEmailMock).not.toHaveBeenCalled();
  });

  it('rejects a BURSARY caller (role boundary, 403)', async () => {
    setStudent(11);
    const res = await resend(11, BURSARY as any);
    expect(res.status).toBe(403);
    expect(dispatchEmailMock).not.toHaveBeenCalled();
  });

  it('rejects a plain ADMIN WITHOUT the RESEND_CREDENTIALS capability (403)', async () => {
    setStudent(11);
    setRolePerms(Role.ADMIN, ['MANAGE_USERS']); // capability intentionally absent
    const res = await resend(11, ADMIN as any);
    expect(res.status).toBe(403);
    expect(dispatchEmailMock).not.toHaveBeenCalled();
  });

  it('admits a plain ADMIN holding RESEND_CREDENTIALS', async () => {
    setStudent(11);
    const res = await resend(11, ADMIN as any);
    expect(res.status).toBe(202);
  });
});

describe('§12 admin resend route — recipient + honest reporting', () => {
  it('addresses the email to the target student and reports the queue hand-off honestly', async () => {
    setStudent(11);
    const res = await resend(11, ADMIN as any);
    expect(res.status).toBe(202);
    const args = dispatchEmailMock.mock.calls[0][0];
    expect(args.to).toBe('student11@uni.edu.ng');
    expect(args.recipientId).toBe(11);
    expect(args.triggeredByAdminId).toBe(ADMIN_ID);
    expect(res.body.data).toMatchObject({ queued: true, sent: false, delivery: 'queued' });
    expect(String(res.body.data.message)).toMatch(/queued/i);
  });

  it('reports sent:true only on a provider-confirmed durable log', async () => {
    setStudent(12);
    state.log = { id: '21', status: EmailDeliveryStatus.SENT };
    const res = await resend(12, ADMIN as any);
    expect(res.body.data).toMatchObject({ status: 'SENT', sent: true, deliveryLogId: '21' });
  });

  it('stays honest when the queue degraded to the inline fallback', async () => {
    setStudent(13);
    dispatchEmailMock.mockResolvedValue('inline');
    const res = await resend(13, ADMIN as any);
    expect(res.body.data).toMatchObject({ delivery: 'inline', queued: false, sent: false });
  });

  it('never returns the plaintext password in the response body', async () => {
    setStudent(14, 'Adebayo');
    const res = await resend(14, ADMIN as any);
    expect(res.status).toBe(202);
    expect(JSON.stringify(res.body)).not.toContain('adebayo');
    expect(res.body.data).not.toHaveProperty('temporaryPassword');
    expect(res.body.data).not.toHaveProperty('password');
  });
});

describe('§12 admin resend route — durable identity + repeat safety', () => {
  it('keeps the colon-bearing business key while the derived BullMQ id is safe', async () => {
    setStudent(11);
    await resend(11, ADMIN as any);
    const key = dispatchEmailMock.mock.calls[0][0].idempotencyKey as string;
    expect(key).toMatch(/^student-credentials:userId:11:resend:\d+$/);
    const jobId = makeEmailJobId(key);
    expect(jobId).toMatch(/^email-[0-9a-f]{48}$/);
    expect(jobId).not.toContain(':');
  });

  it('is safe to repeat: two requests to the same target both succeed', async () => {
    setStudent(11);
    const first = await resend(11, ADMIN as any);
    const second = await resend(11, ADMIN as any);
    expect(first.status).toBe(202);
    expect(second.status).toBe(202);
    expect(dispatchEmailMock).toHaveBeenCalledTimes(2);
    const keys = dispatchEmailMock.mock.calls.map((c) => c[0].idempotencyKey as string);
    expect(keys.every((k) => /^student-credentials:userId:11:resend:\d+$/.test(k))).toBe(true);
  });

  it('sanity: the canonical registry is non-empty (fixture integrity)', () => {
    expect(ALL_PERMISSION_KEYS).toContain('RESEND_CREDENTIALS');
  });
});

// §7 — provider-outcome honesty, concurrency, log hygiene and rate limiting for
// the general admin resend route. Fresh (actor,target) keys are used so the
// shared in-memory rate-limit store is unaffected by the authorization specs.
const RATE_ACTOR_ID = 9500;
const RATE_TARGET_ID = 99;

describe('§7 admin resend route — provider outcome + concurrency + rate limit', () => {
  it('reports a provider FAILURE honestly (durable FAILED → sent:false)', async () => {
    setStudent(21);
    state.log = { id: '31', status: EmailDeliveryStatus.FAILED };
    const res = await resend(21, ADMIN as any);
    expect(res.status).toBe(202);
    expect(res.body.data).toMatchObject({ status: 'FAILED', sent: false });
  });

  it('never reports sent:true while the durable status is not SENT (§3 invariant)', async () => {
    const cases: Array<[number, EmailDeliveryStatus]> = [
      [24, EmailDeliveryStatus.PENDING],
      [25, EmailDeliveryStatus.RETRIED],
      [26, EmailDeliveryStatus.FAILED],
    ];
    for (const [id, status] of cases) {
      setStudent(id);
      state.log = { id: String(id), status };
      const res = await resend(id, ADMIN as any);
      expect(res.body.data.sent).toBe(false);
    }
  });

  it('two CONCURRENT resends both succeed and target the same student', async () => {
    setStudent(22);
    const [a, b] = await Promise.all([resend(22, ADMIN as any), resend(22, ADMIN as any)]);
    expect(a.status).toBe(202);
    expect(b.status).toBe(202);
    expect(dispatchEmailMock).toHaveBeenCalledTimes(2);
    const recipients = dispatchEmailMock.mock.calls.map((c) => c[0].to);
    expect(recipients.every((r) => r === 'student22@uni.edu.ng')).toBe(true);
    // The plaintext password is never echoed to the client on either leg.
    expect(JSON.stringify(a.body)).not.toContain('okafor');
    expect(JSON.stringify(b.body)).not.toContain('okafor');
  });

  it('never writes the plaintext password to logs', async () => {
    setStudent(23, 'Adebayo');
    const spies = (['log', 'info', 'warn', 'error'] as const).map((m) =>
      jest.spyOn(console, m as any).mockImplementation(() => {}),
    );
    const res = await resend(23, ADMIN as any);
    expect(res.status).toBe(202);
    const logged = spies
      .flatMap((s) => s.mock.calls.flat())
      .map((x) => (typeof x === 'string' ? x : JSON.stringify(x ?? '')))
      .join(' ');
    expect(logged).not.toContain('adebayo');
    spies.forEach((s) => s.mockRestore());
  });

  it('rate limits the 6th resend within the window for one (actor,target) with 429', async () => {
    setUser(RATE_ACTOR_ID, Role.ADMIN);
    setStudent(RATE_TARGET_ID);
    const actor = auth(RATE_ACTOR_ID, Role.ADMIN);
    const statuses: number[] = [];
    for (let i = 0; i < 6; i += 1) {
      const r = await request(app)
        .post(`${API}/admin/users/${RATE_TARGET_ID}/resend-credentials`)
        .set(actor as any);
      statuses.push(r.status);
    }
    expect(statuses.slice(0, 5).every((s) => s === 202)).toBe(true);
    expect(statuses[5]).toBe(429);
  });
});
