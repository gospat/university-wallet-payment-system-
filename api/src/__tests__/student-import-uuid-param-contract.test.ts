/**
 * IMPORT-HISTORY ROUTE ↔ CONTROLLER PARAMETER CONTRACT
 * =====================================================================
 * Production defect: the import-run routes are declared with `:uuid`
 * (`/students/imports/:uuid`, `/:uuid/rows`, `/:uuid/credentials.csv`), so
 * Express exposes the value as `req.params.uuid`. The controllers validated a
 * schema keyed on `id` and read `req.params.id`, which is ALWAYS `undefined` on
 * a `:uuid` route. Result in production:
 *
 *   GET /api/v1/admin/students/imports/IMP-202612-5A89/rows?page=1&pageSize=50
 *   → HTTP 400 "Invalid URL params: id — Invalid input: expected string,
 *               received undefined"
 *
 * These tests mount the REAL controllers (and the REAL validateParams
 * middleware) on a minimal Express app, stubbing only the service layer, so the
 * genuine route-parameter → controller-parameter → service-argument flow is
 * exercised. Under the production bug every UUID read returns 400 before the
 * service is ever reached.
 */

import express, { NextFunction, Request, Response } from 'express';
import request from 'supertest';

import {
  getImportRun,
  listImportRunRows,
  downloadCredentialsCsv,
  resendImportRowCredentials,
  retryImportRun,
} from '../controllers/bulkUpload';
import { BulkStudentUploadService } from '../services/studentImport';

// Stub ONLY the service layer — the controllers and validators run for real.
jest.mock('../services/studentImport', () => ({
  BulkStudentUploadService: {
    getRun: jest.fn(),
    listRunRows: jest.fn(),
    buildCredentialsCsvForRun: jest.fn(),
    resendCredentialsForRow: jest.fn(),
    retryImportRun: jest.fn(),
  },
}));

const getRunMock = BulkStudentUploadService.getRun as unknown as jest.Mock;
const listRunRowsMock = BulkStudentUploadService.listRunRows as unknown as jest.Mock;
const buildCredentialsCsvForRunMock =
  BulkStudentUploadService.buildCredentialsCsvForRun as unknown as jest.Mock;
const resendCredentialsForRowMock =
  BulkStudentUploadService.resendCredentialsForRow as unknown as jest.Mock;
const retryImportRunMock = BulkStudentUploadService.retryImportRun as unknown as jest.Mock;

const ACTOR_ID = 42;
const RUN_UUID = 'IMP-202612-5A89';

function buildApp() {
  const app = express();
  // Stubbed authenticated administrator.
  app.use((req: Request, _res: Response, next: NextFunction) => {
    (req as any).user = { id: ACTOR_ID, role: 'ADMIN' };
    next();
  });
  // Mirror the production route registration ORDER: the more specific
  // `imports/rows/:id/...` MUST precede the generic `imports/:uuid`.
  app.post('/students/imports/rows/:id/resend-credentials', resendImportRowCredentials as any);
  app.get('/students/imports/:uuid/rows', listImportRunRows as any);
  app.get('/students/imports/:uuid/credentials.csv', downloadCredentialsCsv as any);
  app.get('/students/imports/:uuid', getImportRun as any);
  // The retry ACTION is a distinct 3-segment POST that must never be shadowed
  // by (nor shadow) the read routes above.
  app.post('/students/imports/:uuid/retry', retryImportRun as any);
  // Minimal error handler mirroring the production response shape.
  app.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
    res.status(err?.statusCode ?? 500).json({ status: 'fail', message: err?.message ?? 'error' });
  });
  return app;
}

describe('Import-history route ↔ controller UUID parameter contract', () => {
  const app = buildApp();

  beforeEach(() => {
    jest.clearAllMocks();
    getRunMock.mockResolvedValue({ uuid: RUN_UUID, totalRows: 1 });
    listRunRowsMock.mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 50 });
    buildCredentialsCsvForRunMock.mockResolvedValue({ fileName: `credentials-${RUN_UUID}.csv`, csv: 'reference,password' });
    resendCredentialsForRowMock.mockResolvedValue({ jobId: null, queued: false, studentId: 7 });
    retryImportRunMock.mockResolvedValue({ importRunId: 1, uuid: RUN_UUID, status: 'PENDING', action: 'enqueued', accepted: true });
  });

  it('GET /students/imports/:uuid — passes the UUID (never undefined) to the service', async () => {
    const res = await request(app).get(`/students/imports/${RUN_UUID}`);
    expect(res.status).toBe(200);
    expect(getRunMock).toHaveBeenCalledTimes(1);
    expect(getRunMock).toHaveBeenCalledWith(RUN_UUID, ACTOR_ID);
    // The exact production failure mode: id === undefined.
    expect(getRunMock.mock.calls[0][0]).not.toBeUndefined();
  });

  it('GET /students/imports/:uuid/rows — passes the UUID + paging to the service', async () => {
    const res = await request(app).get(`/students/imports/${RUN_UUID}/rows?page=1&pageSize=50`);
    expect(res.status).toBe(200);
    expect(listRunRowsMock).toHaveBeenCalledTimes(1);
    expect(listRunRowsMock).toHaveBeenCalledWith(RUN_UUID, {
      page: 1,
      pageSize: 50,
      status: undefined,
    });
    expect(listRunRowsMock.mock.calls[0][0]).not.toBeUndefined();
  });

  it('GET /students/imports/:uuid/credentials.csv — passes the UUID to the service', async () => {
    const res = await request(app).get(`/students/imports/${RUN_UUID}/credentials.csv`);
    expect(res.status).toBe(200);
    expect(buildCredentialsCsvForRunMock).toHaveBeenCalledTimes(1);
    expect(buildCredentialsCsvForRunMock).toHaveBeenCalledWith(RUN_UUID);
    expect(buildCredentialsCsvForRunMock.mock.calls[0][0]).not.toBeUndefined();
  });

  it('POST /students/imports/rows/:id/resend-credentials — keeps a numeric ImportRow id', async () => {
    const res = await request(app).post('/students/imports/rows/1/resend-credentials');
    expect(res.status).toBe(202);
    expect(resendCredentialsForRowMock).toHaveBeenCalledTimes(1);
    // The row endpoint genuinely addresses a numeric ImportRow id — unchanged.
    expect(resendCredentialsForRowMock).toHaveBeenCalledWith(1, ACTOR_ID);
    expect(typeof resendCredentialsForRowMock.mock.calls[0][0]).toBe('number');
  });

  it('a malformed (too short) UUID is rejected before the service is reached', async () => {
    const res = await request(app).get('/students/imports/ab');
    expect(res.status).toBe(400);
    expect(getRunMock).not.toHaveBeenCalled();
  });

  it('a missing UUID segment is not misrouted onto the run-detail controller', async () => {
    // `/students/imports/rows/1/resend-credentials` must match the row route,
    // NOT the generic `:uuid` route with uuid="rows".
    const res = await request(app).post('/students/imports/rows/1/resend-credentials');
    expect(res.status).toBe(202);
    expect(getRunMock).not.toHaveBeenCalled();
    expect(resendCredentialsForRowMock).toHaveBeenCalledWith(1, ACTOR_ID);
  });

  // -------------------------------------------------------------------------
  // POST /students/imports/:uuid/retry — the recovery ACTION route contract.
  // -------------------------------------------------------------------------

  it('POST /students/imports/:uuid/retry — passes the UUID (never a numeric id) to the service', async () => {
    const res = await request(app).post(`/students/imports/${RUN_UUID}/retry`);
    expect(res.status).toBe(202);
    expect(retryImportRunMock).toHaveBeenCalledTimes(1);
    // (uuid, actorId, ctx) — the uuid is threaded through verbatim.
    expect(retryImportRunMock.mock.calls[0][0]).toBe(RUN_UUID);
    expect(retryImportRunMock.mock.calls[0][1]).toBe(ACTOR_ID);
    expect(retryImportRunMock.mock.calls[0][0]).not.toBeUndefined();
  });

  it('POST /students/imports/:uuid/retry — IGNORES the browser body (no reconfiguration)', async () => {
    // A malicious/stale client must not be able to change the import semantics
    // via the retry request. The body is never forwarded to the service.
    const res = await request(app)
      .post(`/students/imports/${RUN_UUID}/retry`)
      .send({ sendCredentialEmails: true, strategy: 'UPDATE' });
    expect(res.status).toBe(202);
    const [argUuid, argActor, argCtx] = retryImportRunMock.mock.calls[0];
    expect(argUuid).toBe(RUN_UUID);
    expect(argActor).toBe(ACTOR_ID);
    // Only ip/userAgent recovery metadata is passed — never a preference.
    expect(Object.keys(argCtx).sort()).toEqual(['ip', 'userAgent']);
  });

  it('POST /students/imports/:uuid/retry — an idempotent no-op is reported 200, not 202', async () => {
    retryImportRunMock.mockResolvedValueOnce({
      importRunId: 1, uuid: RUN_UUID, status: 'PENDING', action: 'already-queued', accepted: false,
    });
    const res = await request(app).post(`/students/imports/${RUN_UUID}/retry`);
    expect(res.status).toBe(200);
    expect(res.body.data.action).toBe('already-queued');
  });

  it('POST /students/imports/:uuid/retry — a malformed (too short) UUID is rejected before the service', async () => {
    const res = await request(app).post('/students/imports/ab/retry');
    expect(res.status).toBe(400);
    expect(retryImportRunMock).not.toHaveBeenCalled();
  });

  it('POST /students/imports/:uuid/retry — does not shadow the resend-credentials row ACTION', async () => {
    const res = await request(app).post('/students/imports/rows/1/resend-credentials');
    expect(res.status).toBe(202);
    expect(retryImportRunMock).not.toHaveBeenCalled();
    expect(resendCredentialsForRowMock).toHaveBeenCalledWith(1, ACTOR_ID);
  });
});
