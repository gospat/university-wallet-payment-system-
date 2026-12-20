/**
 * CSRF DEFENCE-IN-DEPTH — origin-allowlist guard for the cookie path
 * =====================================================================
 * `app.ts` mounts `cookieParser()`, and CodeQL's `js/missing-token-validation`
 * query cannot see this codebase's custom, ORIGIN-BASED CSRF control — so it
 * reports the cookie middleware as "unprotected". This suite locks the ACTUAL
 * control that makes that alert a false positive, so a regression that removes
 * it is caught by tests even though the static analyser cannot model it.
 *
 * The guard is mounted (routes/auth.ts) on the only two cookie-consuming,
 * state-changing routes — `POST /api/v1/auth/refresh` and
 * `POST /api/v1/auth/logout`. The refresh cookie is additionally HttpOnly +
 * SameSite=Lax + path-scoped to `/api/v1/auth`, an independent second layer.
 * Both layers are asserted here.
 */
import express from 'express';
import request from 'supertest';
import cookieParser from 'cookie-parser';
import { csrfOriginGuard } from '../middlewares/csrfOrigin';
import {
  refreshCookieOptions,
  setRefreshCookie,
  REFRESH_COOKIE_NAME,
  REFRESH_COOKIE_PATH,
} from '../utils/authCookies';

const ALLOWED_ORIGIN = 'https://portal.bells.edu.ng';
const FOREIGN_ORIGIN = 'https://evil.example';

const ORIGINAL_ENV = {
  NODE_ENV: process.env.NODE_ENV,
  FRONTEND_BASE_URL: process.env.FRONTEND_BASE_URL,
  CORS_ORIGIN: process.env.CORS_ORIGIN,
};

// The guard is belt-and-braces behind SameSite=Lax, so it must work regardless
// of NODE_ENV — pin a deterministic allowlist (explicit frontend origin, no
// CORS_ORIGIN drift) so the assertions never depend on ambient env.
beforeEach(() => {
  process.env.NODE_ENV = 'test';
  process.env.FRONTEND_BASE_URL = ALLOWED_ORIGIN;
  delete process.env.CORS_ORIGIN;
});

afterEach(() => {
  // `maxWorkers: 1` shares a single process across files — never leak env.
  process.env.NODE_ENV = ORIGINAL_ENV.NODE_ENV as string;
  if (ORIGINAL_ENV.FRONTEND_BASE_URL === undefined) delete process.env.FRONTEND_BASE_URL;
  else process.env.FRONTEND_BASE_URL = ORIGINAL_ENV.FRONTEND_BASE_URL;
  if (ORIGINAL_ENV.CORS_ORIGIN === undefined) delete process.env.CORS_ORIGIN;
  else process.env.CORS_ORIGIN = ORIGINAL_ENV.CORS_ORIGIN;
});

// Mirror the production wiring: cookieParser + the guard ahead of the two
// cookie-consuming, state-changing handlers.
function buildProbe(): express.Express {
  const app = express();
  app.use(express.json());
  app.use(cookieParser());
  app.post('/api/v1/auth/refresh', csrfOriginGuard, (_req, res) => res.status(200).json({ ok: true }));
  app.post('/api/v1/auth/logout', csrfOriginGuard, (_req, res) => res.status(200).json({ ok: true }));
  return app;
}

describe('csrfOriginGuard — origin allowlist on the cookie path', () => {
  it('rejects a foreign Origin with 403 on /auth/refresh', async () => {
    const res = await request(buildProbe())
      .post('/api/v1/auth/refresh')
      .set('Origin', FOREIGN_ORIGIN)
      .send({});
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ status: 'fail', message: 'Request blocked.' });
  });

  it('rejects a foreign Origin with 403 on /auth/logout', async () => {
    const res = await request(buildProbe())
      .post('/api/v1/auth/logout')
      .set('Origin', FOREIGN_ORIGIN)
      .send({});
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ status: 'fail', message: 'Request blocked.' });
  });

  it('allows an allowlisted Origin through the guard', async () => {
    const res = await request(buildProbe())
      .post('/api/v1/auth/refresh')
      .set('Origin', ALLOWED_ORIGIN)
      .send({});
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
  });

  it('allows a request with no Origin (server-to-server / non-browser caller)', async () => {
    const res = await request(buildProbe()).post('/api/v1/auth/refresh').send({});
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
  });
});

describe('refresh cookie — independent HttpOnly + SameSite=Lax + path-scoped layer', () => {
  it('uses HttpOnly, SameSite=Lax and the narrow /api/v1/auth path', () => {
    const opts = refreshCookieOptions();
    expect(opts.httpOnly).toBe(true);
    expect(opts.sameSite).toBe('lax');
    expect(opts.path).toBe(REFRESH_COOKIE_PATH);
    expect(REFRESH_COOKIE_PATH).toBe('/api/v1/auth');
  });

  it('emits the cookie with those attributes on the wire', async () => {
    const app = express();
    app.get('/issue', (_req, res) => {
      setRefreshCookie(res, 'synthetic-refresh-token');
      res.status(204).end();
    });
    const res = await request(app).get('/issue');
    const header = String(res.headers['set-cookie']);
    expect(header).toContain(`${REFRESH_COOKIE_NAME}=`);
    expect(header).toMatch(/HttpOnly/i);
    expect(header).toMatch(/SameSite=Lax/i);
    expect(header).toContain(`Path=${REFRESH_COOKIE_PATH}`);
  });
});
