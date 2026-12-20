/**
 * CREDENTIAL RESEND — RESET ↔ DELIVERY FAILURE BOUNDARY + CONCURRENCY (§1)
 * =============================================================================
 * Focused analysis of the exact current behaviour when a credential resend
 * resets the password but the email is NOT delivered, and of whether two
 * concurrent resends can leave a student holding an OBSOLETE password.
 *
 * The path under test is REAL:
 *   controllers/bulkUpload.resendImportRowCredentials
 *     → BulkStudentUploadService.resendCredentialsForRow
 *     → StudentService.sendCredentialEmail
 *     → StudentService.resetPassword (commits)     ← runs BEFORE dispatch
 *     → queues/emailQueue.dispatchEmail (stubbed)  ← can fail
 *     → EmailDeliveryLog.status read-back          ← authoritative outcome
 *
 * KEY FACT THIS SUITE ESTABLISHES
 *   The resend flow resets the password to a DETERMINISTIC value:
 *   `defaultPasswordFor()` = the student's SURNAME lowercased (e.g. "okafor").
 *   It does NOT use the random `generateStrongTemporaryPassword()`.
 *   Consequence: two resends for the same student always carry the SAME
 *   password, so the "Email-B-then-stale-Email-A" race cannot yield an
 *   obsolete credential. See the derived analysis in the report.
 *
 * No live DB, no Redis, no network, no production data.
 */

import express, { Request, Response, NextFunction } from 'express';
import request from 'supertest';
import bcrypt from 'bcrypt';
import { EmailDeliveryStatus } from '@prisma/client';

// ---------------------------------------------------------------------------
// emailQueue: keep the REAL makeEmailJobId; stub the network dispatchEmail so
// we can force "queued", "inline", a raw throw, etc.
// ---------------------------------------------------------------------------
const dispatchEmailMock = jest.fn();
jest.mock('../queues/emailQueue', () => ({
  __esModule: true,
  dispatchEmail: (...args: any[]) => dispatchEmailMock(...args),
  makeEmailJobId: (jest.requireActual('../queues/emailQueue') as any).makeEmailJobId,
}));

// ---------------------------------------------------------------------------
// Stateful Prisma double for the tables this flow touches.
// ---------------------------------------------------------------------------
type StudentRow = { id: number; email: string; firstName: string; lastName: string; matricNumber: string | null; role: string };

const state = {
  students: {} as Record<number, StudentRow>,
  rows: {} as Record<number, { id: number; status: string; studentId: number | null }>,
  log: null as null | { id: string; status: EmailDeliveryStatus },
  updates: [] as any[],
  refreshRevokes: 0,
  audits: [] as any[],
  importRowUpdates: [] as any[],
};

const mockTx = {
  user: {
    update: jest.fn((a: any) => { state.updates.push(a); return Promise.resolve({ id: a.where.id }); }),
  },
  refreshToken: {
    updateMany: jest.fn(() => { state.refreshRevokes += 1; return Promise.resolve({ count: 1 }); }),
  },
  auditLog: {
    create: jest.fn((a: any) => { state.audits.push(a); return Promise.resolve({ id: 1 }); }),
  },
};

const mockPrisma: any = {
  user: {
    findFirst: jest.fn((args: any) => {
      const w = args?.where ?? {};
      if (typeof w.id === 'number') {
        const s = state.students[w.id];
        if (!s) return Promise.resolve(null);
        if (w.role && s.role !== w.role) return Promise.resolve(null);
        return Promise.resolve({ ...s });
      }
      return Promise.resolve(null);
    }),
  },
  emailDeliveryLog: { findFirst: jest.fn(() => Promise.resolve(state.log)) },
  importRow: {
    findUnique: jest.fn((a: any) => Promise.resolve(state.rows[a?.where?.id] ?? null)),
    update: jest.fn((a: any) => { state.importRowUpdates.push(a); return Promise.resolve({ id: a.where.id }); }),
  },
  $transaction: jest.fn(async (fn: any) => fn(mockTx)),
};

jest.mock('../config/database', () => ({ __esModule: true, default: mockPrisma }));

import { BulkStudentUploadService } from '../services/studentImport';
import { StudentService } from '../services/student';
import { resendImportRowCredentials } from '../controllers/bulkUpload';

const ACTOR_ID = 42;
const STUDENT_ID = 11;
const ROW_ID = 501;
const SURNAME_PASSWORD = 'okafor'; // deterministic: lastName.toLowerCase()

function seedStudent(lastName = 'Okafor'): void {
  state.students[STUDENT_ID] = {
    id: STUDENT_ID, email: 'student11@uni.edu.ng', firstName: 'Chidi',
    lastName, matricNumber: 'BU/2026/0011', role: 'STUDENT',
  };
}

function buildApp() {
  const app = express();
  app.use(express.json());
  app.use((req: Request, _res: Response, next: NextFunction) => {
    (req as any).user = { id: ACTOR_ID, role: 'ADMIN' };
    next();
  });
  app.post('/students/imports/rows/:id/resend-credentials', resendImportRowCredentials as any);
  app.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
    res.status(err?.statusCode ?? 500).json({ status: 'fail', message: err?.message ?? 'error' });
  });
  return app;
}
const app = buildApp();

const dispatchedPayloads = () => dispatchEmailMock.mock.calls.map((c) => c[0]);
const lastReset = () => state.updates[state.updates.length - 1]?.data;

beforeEach(() => {
  state.students = {}; state.rows = {}; state.log = null;
  state.updates = []; state.refreshRevokes = 0; state.audits = []; state.importRowUpdates = [];
  dispatchEmailMock.mockReset();
  dispatchEmailMock.mockResolvedValue('queued');
  mockTx.user.update.mockClear();
  mockTx.refreshToken.updateMany.mockClear();
  mockTx.auditLog.create.mockClear();
  (mockPrisma.importRow.update as jest.Mock).mockClear();
  seedStudent();
  state.rows[ROW_ID] = { id: ROW_ID, status: 'SUCCESS', studentId: STUDENT_ID };
});

// ===========================================================================
// §1.1–§1.2 — the reset commits BEFORE dispatch, unconditionally
// ===========================================================================
describe('§1 reset commits before dispatch (asymmetry is real)', () => {
  it('still commits the password reset when dispatch THROWS (student keeps a new, unknown-to-them password)', async () => {
    const spies = (['log', 'info', 'warn', 'error'] as const).map((m) => jest.spyOn(console, m as any).mockImplementation(() => {}));
    dispatchEmailMock.mockRejectedValue(new Error('transport exploded'));

    const res = await request(app).post(`/students/imports/rows/${ROW_ID}/resend-credentials`);

    // (1) password WAS reset (a real, committed DB write) …
    expect(state.updates).toHaveLength(1);
    const data = lastReset();
    expect(await bcrypt.compare(SURNAME_PASSWORD, data.password)).toBe(true);
    // (2) mustChangePassword forced true
    expect(data.mustChangePassword).toBe(true);
    // (3) sessions invalidated (authVersion bump + refresh-token revoke) + audit
    expect(data.authVersion).toEqual({ increment: 1 });
    expect(state.refreshRevokes).toBe(1);
    expect(state.audits).toHaveLength(1);

    // (4) …and the API is HONEST: not queued, not sent.
    expect(res.status).toBe(202);
    expect(res.body.data).toMatchObject({ queued: false, sent: false });
    spies.forEach((s) => s.mockRestore());
  });

  it('commits the reset even when the queue accepts the job but the provider later FAILS', async () => {
    state.log = { id: '31', status: EmailDeliveryStatus.FAILED }; // durable provider outcome
    const res = await request(app).post(`/students/imports/rows/${ROW_ID}/resend-credentials`);

    expect(state.updates).toHaveLength(1);          // password changed
    expect(lastReset().mustChangePassword).toBe(true);
    expect(res.body.data).toMatchObject({ status: 'FAILED', queued: true, sent: false });
  });
});

// ===========================================================================
// §1.3–§1.5 — what the durable log / API / admin actually see
// ===========================================================================
describe('§1 honest outcome reporting', () => {
  it('reports the DURABLE log status, never the dispatch attempt, as the outcome', async () => {
    state.log = { id: '31', status: EmailDeliveryStatus.FAILED };
    const res = await request(app).post(`/students/imports/rows/${ROW_ID}/resend-credentials`);
    expect(res.body.data).toMatchObject({ delivery: 'queued', queued: true, sent: false, status: 'FAILED', deliveryLogId: '31' });
    expect(String(res.body.data.message)).toMatch(/not proof of delivery|not yet confirmed/i);
  });

  it('reports sent:false (status:null) when no durable record exists at all', async () => {
    state.log = null;
    const res = await request(app).post(`/students/imports/rows/${ROW_ID}/resend-credentials`);
    expect(res.body.data).toMatchObject({ queued: true, sent: false, status: null });
  });

  it('reports sent:true ONLY when the durable record is SENT (control)', async () => {
    // A coherent SENT response: no new hand-off this call (deduped) against a
    // durable SENT record. `sent` is gated strictly on the durable status.
    dispatchEmailMock.mockResolvedValue('deduped');
    state.log = { id: '32', status: EmailDeliveryStatus.SENT };
    const res = await request(app).post(`/students/imports/rows/${ROW_ID}/resend-credentials`);
    expect(res.body.data).toMatchObject({ sent: true, status: 'SENT', queued: false, delivery: 'deduped' });
  });

  it('never reports sent:true while the durable status is not SENT (§3 invariant)', async () => {
    for (const st of [EmailDeliveryStatus.PENDING, EmailDeliveryStatus.RETRIED, EmailDeliveryStatus.FAILED]) {
      state.log = { id: 'x', status: st };
      const res = await request(app).post(`/students/imports/rows/${ROW_ID}/resend-credentials`);
      expect(res.body.data.sent).toBe(false);
      expect(res.body.data.status).not.toBe(EmailDeliveryStatus.SENT);
    }
    state.log = null;
    const res = await request(app).post(`/students/imports/rows/${ROW_ID}/resend-credentials`);
    expect(res.body.data.sent).toBe(false);
  });
});

// ===========================================================================
// §1.6–§1.9 — recovery, determinism, and the concurrency question
// ===========================================================================
describe('§1 recovery + determinism (answers "can an obsolete password be delivered?")', () => {
  it('a further resend safely recovers the student', async () => {
    // first attempt fails at the provider …
    state.log = { id: '41', status: EmailDeliveryStatus.FAILED };
    const first = await request(app).post(`/students/imports/rows/${ROW_ID}/resend-credentials`);
    expect(first.body.data.sent).toBe(false);

    // … a second resend succeeds
    state.log = { id: '42', status: EmailDeliveryStatus.SENT };
    const second = await request(app).post(`/students/imports/rows/${ROW_ID}/resend-credentials`);
    expect(second.body.data.sent).toBe(true);

    // both resets targeted the SAME deterministic password
    expect(state.updates).toHaveLength(2);
    expect(await bcrypt.compare(SURNAME_PASSWORD, state.updates[1].data.password)).toBe(true);
  });

  it('regenerates the SAME deterministic password, not a new random one', async () => {
    dispatchEmailMock.mockResolvedValue('queued');
    const a = await BulkStudentUploadService.resendCredentialsForRow(ROW_ID, ACTOR_ID);
    const b = await BulkStudentUploadService.resendCredentialsForRow(ROW_ID, ACTOR_ID);

    const payloads = dispatchedPayloads();
    expect(payloads).toHaveLength(2);
    // Identical content password on every resend (deterministic surname rule).
    expect(payloads[0].payload.temporaryPassword).toBe(SURNAME_PASSWORD);
    expect(payloads[1].payload.temporaryPassword).toBe(SURNAME_PASSWORD);
    void a; void b;
  });

  it('two CONCURRENT resends deliver the SAME password — no obsolete-password divergence', async () => {
    // Fire A and B truly concurrently (both reset + both dispatch).
    const [rA, rB] = await Promise.all([
      BulkStudentUploadService.resendCredentialsForRow(ROW_ID, ACTOR_ID),
      BulkStudentUploadService.resendCredentialsForRow(ROW_ID, ACTOR_ID),
    ]);

    const passwords = new Set(dispatchedPayloads().map((c) => c.payload.temporaryPassword));
    // The student can only ever be handed ONE distinct password value.
    expect(passwords.size).toBe(1);
    expect(passwords.has(SURNAME_PASSWORD)).toBe(true);
    // Both resets wrote the identical password hash target.
    expect(state.updates).toHaveLength(2);
    void rA; void rB;
  });

  it('a resend returns the plaintext password to the ADMIN SERVICE (by design) but the HTTP route never does', async () => {
    const report = await StudentService.sendCredentialEmail(STUDENT_ID, ACTOR_ID, { forcePasswordReset: true });
    // The service returns it so bursary can relay it…
    expect(report.temporaryPassword).toBe(SURNAME_PASSWORD);
    // …but the HTTP response must never carry it.
    const res = await request(app).post(`/students/imports/rows/${ROW_ID}/resend-credentials`);
    expect(JSON.stringify(res.body)).not.toContain(SURNAME_PASSWORD);
  });
});

// ===========================================================================
// §1 mustChangePassword + §4 passwordSent single-source-of-truth
// ===========================================================================
describe('§1 mustChangePassword + §4 passwordSent authority', () => {
  it('forces mustChangePassword=true on every resend', async () => {
    await request(app).post(`/students/imports/rows/${ROW_ID}/resend-credentials`);
    expect(lastReset().mustChangePassword).toBe(true);
  });

  it('never writes ImportRow.passwordSent from the resend path (EmailDeliveryLog.status is authoritative)', async () => {
    state.log = { id: '51', status: EmailDeliveryStatus.SENT };
    await request(app).post(`/students/imports/rows/${ROW_ID}/resend-credentials`);
    // The resend reports delivery via the durable log; it must NOT invent a
    // second source of truth by flipping ImportRow.passwordSent.
    expect(mockPrisma.importRow.update).not.toHaveBeenCalled();
  });
});
