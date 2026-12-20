/**
 * CREDENTIAL RESEND — DELIVERY HONESTY (§12, §13, §14)
 * =============================================================================
 * Exercises the REAL import-row credential-resend path end to end:
 *
 *   POST /admin/students/imports/rows/:id/resend-credentials
 *     → controllers/bulkUpload.resendImportRowCredentials (real)
 *     → BulkStudentUploadService.resendCredentialsForRow (real)
 *     → StudentService.sendCredentialEmail (real)
 *     → queues/emailQueue.dispatchEmail (mocked — no Redis/network)
 *
 * It proves the guarantees the production defect violated:
 *   · only a SUCCESSFULLY imported row with a LINKED student may resend
 *   · the email is addressed to the STUDENT, not the acting admin
 *   · the report is HONEST — "queued" is never presented as delivered, and
 *     `sent` is true only when the durable EmailDeliveryLog recorded SENT
 *   · the PLAINTEXT password NEVER appears in the HTTP response or in logs
 *   · the business idempotency key (the durable identity) may contain ':' while
 *     the derived BullMQ transport id is collision-safe and ':'-free
 *
 * No live DB, no Redis, no network, no production data.
 */

import express, { Request, Response, NextFunction } from 'express';
import request from 'supertest';
import { EmailDeliveryStatus } from '@prisma/client';

// ---------------------------------------------------------------------------
// emailQueue: keep the REAL makeEmailJobId (so we can prove the transport id is
// BullMQ-safe) but stub the network-touching dispatchEmail.
// ---------------------------------------------------------------------------
const dispatchEmailMock = jest.fn();
jest.mock('../queues/emailQueue', () => ({
  __esModule: true,
  dispatchEmail: (...args: any[]) => dispatchEmailMock(...args),
  makeEmailJobId: (jest.requireActual('../queues/emailQueue') as any).makeEmailJobId,
}));

// ---------------------------------------------------------------------------
// Mocked Prisma — a tiny stateful double for the tables the credential-resend
// path touches. password reset runs inside $transaction.
// ---------------------------------------------------------------------------
type StudentRow = {
  id: number;
  email: string;
  firstName: string;
  lastName: string;
  matricNumber: string | null;
  role: string;
};

const state = {
  students: {} as Record<number, StudentRow>,
  rows: {} as Record<number, { id: number; status: string; studentId: number | null }>,
  log: null as null | { id: string; status: EmailDeliveryStatus },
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
  emailDeliveryLog: {
    findFirst: jest.fn(() => Promise.resolve(state.log)),
  },
  importRow: {
    findUnique: jest.fn((a: any) => Promise.resolve(state.rows[a?.where?.id] ?? null)),
  },
  $transaction: jest.fn(async (fn: any) => fn(mockTx)),
};

jest.mock('../config/database', () => ({ __esModule: true, default: mockPrisma }));

import { BulkStudentUploadService } from '../services/studentImport';
import { resendImportRowCredentials } from '../controllers/bulkUpload';
import { makeEmailJobId } from '../queues/emailQueue';

const ACTOR_ID = 42; // the acting administrator
const STUDENT_ID = 11; // the credential recipient
const ROW_ID = 501;
const STUDENT_EMAIL = 'student11@uni.edu.ng';

function seedStudent(): void {
  state.students[STUDENT_ID] = {
    id: STUDENT_ID,
    email: STUDENT_EMAIL,
    firstName: 'Chidi',
    lastName: 'Okafor',
    matricNumber: 'BU/2026/0011',
    role: 'STUDENT',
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

const LAST_SUCCESS = () => {
  const calls = dispatchEmailMock.mock.calls;
  return calls[calls.length - 1]?.[0] as any;
};

beforeEach(() => {
  state.students = {};
  state.rows = {};
  state.log = null;
  state.updates = [];
  state.audits = [];
  dispatchEmailMock.mockReset();
  dispatchEmailMock.mockResolvedValue('queued');
  mockTx.user.update.mockClear();
  mockTx.refreshToken.updateMany.mockClear();
  mockTx.auditLog.create.mockClear();
  seedStudent();
  // A successfully imported row linked to the seeded student.
  state.rows[ROW_ID] = { id: ROW_ID, status: 'SUCCESS', studentId: STUDENT_ID };
});

describe('§12 import-row resend — eligibility boundaries', () => {
  it('rejects a row that does not exist (404)', async () => {
    const res = await request(app).post('/students/imports/rows/9999/resend-credentials');
    expect(res.status).toBe(404);
    expect(dispatchEmailMock).not.toHaveBeenCalled();
    expect(res.body.data).toBeUndefined();
  });

  it('rejects a non-SUCCESS row (400) and never attempts a send', async () => {
    state.rows[ROW_ID] = { id: ROW_ID, status: 'FAILED', studentId: null };
    const res = await request(app).post(`/students/imports/rows/${ROW_ID}/resend-credentials`);
    expect(res.status).toBe(400);
    expect(String(res.body.message)).toMatch(/successfully imported row/i);
    expect(dispatchEmailMock).not.toHaveBeenCalled();
  });

  it('rejects a SUCCESS row with no linked student (400)', async () => {
    state.rows[ROW_ID] = { id: ROW_ID, status: 'SUCCESS', studentId: null };
    const res = await request(app).post(`/students/imports/rows/${ROW_ID}/resend-credentials`);
    expect(res.status).toBe(400);
    expect(dispatchEmailMock).not.toHaveBeenCalled();
  });
});

describe('§12 import-row resend — recipient + honest reporting', () => {
  it('sends to the STUDENT (not the admin) and reports queue hand-off honestly', async () => {
    const res = await request(app).post(`/students/imports/rows/${ROW_ID}/resend-credentials`);
    expect(res.status).toBe(202);
    expect(res.body.status).toBe('success');

    // Recipient identity — never the acting administrator.
    const args = LAST_SUCCESS();
    expect(args.to).toBe(STUDENT_EMAIL);
    expect(args.recipientId).toBe(STUDENT_ID);
    expect(args.triggeredByAdminId).toBe(ACTOR_ID);
    expect(args.emailType).toBe('student_credentials');

    // The report must NOT conflate queue acceptance with delivery.
    expect(res.body.data).toMatchObject({ queued: true, sent: false, delivery: 'queued' });
    expect(String(res.body.data.message)).toMatch(/queued/i);
    expect(String(res.body.data.message)).toMatch(/not proof of delivery/i);
  });

  it('reports sent:true ONLY when the durable delivery log recorded SENT', async () => {
    state.log = { id: '9', status: EmailDeliveryStatus.SENT };
    const res = await request(app).post(`/students/imports/rows/${ROW_ID}/resend-credentials`);
    expect(res.status).toBe(202);
    expect(res.body.data).toMatchObject({ status: 'SENT', sent: true, deliveryLogId: '9' });
    expect(String(res.body.data.message)).toMatch(/accepted by the email provider/i);
  });

  it('stays honest when the queue is unavailable (inline fallback)', async () => {
    dispatchEmailMock.mockResolvedValue('inline');
    const res = await request(app).post(`/students/imports/rows/${ROW_ID}/resend-credentials`);
    expect(res.body.data).toMatchObject({ delivery: 'inline', queued: false, sent: false });
    expect(String(res.body.data.message)).toMatch(/inline fallback/i);
  });

  it('stays honest when the dispatch was deduped', async () => {
    dispatchEmailMock.mockResolvedValue('deduped');
    const res = await request(app).post(`/students/imports/rows/${ROW_ID}/resend-credentials`);
    expect(res.body.data).toMatchObject({ delivery: 'deduped', queued: false, sent: false });
    expect(String(res.body.data.message)).toMatch(/already covers this email/i);
  });
});

describe('§12 import-row resend — the plaintext password never leaks', () => {
  it('never returns the password in the HTTP body', async () => {
    const res = await request(app).post(`/students/imports/rows/${ROW_ID}/resend-credentials`);
    expect(res.status).toBe(202);
    // The initial password IS the surname, lowercased ("okafor").
    expect(JSON.stringify(res.body)).not.toContain('okafor');
    expect(res.body.data).not.toHaveProperty('temporaryPassword');
    expect(res.body.data).not.toHaveProperty('password');
  });

  it('never writes the password to logs — including on an unexpected dispatch throw', async () => {
    const spies = (['log', 'info', 'warn', 'error'] as const).map((m) =>
      jest.spyOn(console, m as any).mockImplementation(() => {}),
    );
    dispatchEmailMock.mockRejectedValue(new Error('boom unexpected transport failure'));

    const res = await request(app).post(`/students/imports/rows/${ROW_ID}/resend-credentials`);
    expect(res.status).toBe(202);
    // A thrown dispatch must NOT propagate and must NOT be reported as delivered.
    expect(res.body.data).toMatchObject({ queued: false, sent: false });

    const logged = spies
      .flatMap((s) => s.mock.calls.flat())
      .map((a) => (typeof a === 'string' ? a : JSON.stringify(a ?? '')))
      .join(' ');
    expect(logged).not.toContain('okafor');
    spies.forEach((s) => s.mockRestore());
  });
});

describe('§12 import-row resend — business vs transport identity', () => {
  it('keeps a colon-bearing business key while the derived BullMQ id is safe', async () => {
    await request(app).post(`/students/imports/rows/${ROW_ID}/resend-credentials`);
    const key = LAST_SUCCESS().idempotencyKey as string;

    // Business identity is the durable dedup key and MAY contain ':'.
    expect(key).toMatch(/^student-credentials:userId:11:resend:\d+$/);

    // ...but the transport job id handed to BullMQ must be ':'-free + bounded.
    const jobId = makeEmailJobId(key);
    expect(jobId).toMatch(/^email-[0-9a-f]{48}$/);
    expect(jobId).not.toContain(':');
  });

  it('produces distinct business keys across separate resends', async () => {
    await request(app).post(`/students/imports/rows/${ROW_ID}/resend-credentials`);
    await new Promise((r) => setTimeout(r, 2));
    await request(app).post(`/students/imports/rows/${ROW_ID}/resend-credentials`);
    const [a, b] = dispatchEmailMock.mock.calls.map((c) => c[0].idempotencyKey as string);
    expect(a).not.toBe(b);
    expect(makeEmailJobId(a)).not.toBe(makeEmailJobId(b));
  });
});

describe('§12 import-row resend — service passthrough honours the report', () => {
  it('resendCredentialsForRow returns the student id and never a password', async () => {
    const report = await BulkStudentUploadService.resendCredentialsForRow(ROW_ID, ACTOR_ID);
    expect(report).toMatchObject({ studentId: STUDENT_ID, queued: true, sent: false, delivery: 'queued' });
    expect(report).not.toHaveProperty('temporaryPassword');
    expect(JSON.stringify(report)).not.toContain('okafor');
  });
});
