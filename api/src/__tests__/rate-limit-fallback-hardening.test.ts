/**
 * rate-limit-fallback-hardening.test.ts  (finding #7)
 * ---------------------------------------------------------------------------
 * INDEPENDENT REVIEW #7 — "Rate-limit fallback not strictly bounded."
 *
 * PREVIOUS STATE (rejected): `BoundedFallbackStore` wrapped an UNBOUNDED
 * process-local `MemoryStore`. During a Redis outage a flood of unique source
 * IPs (or unique limiter keys) grew that map without limit — a memory-exhaustion
 * vector — and every security-sensitive limiter still carried
 * `passOnStoreError: true`, so a *final* store failure would still fail OPEN.
 *
 * FIX UNDER TEST:
 *   · the local fallback is capped at `maxKeys` (default 10_000) with
 *     deterministic LRU eviction → strictly FINITE memory;
 *   · degraded-mode metrics + debounced warning + AUTOMATIC recovery to Redis;
 *   · security-sensitive limiters set `passOnStoreError: false` so that if the
 *     bounded fallback ITSELF throws the request FAILS CLOSED;
 *   · the four `routes/auth.ts` route-level controls (forgot by IP, forgot by
 *     email, reset by IP, MFA challenge by IP) now use `buildBoundedRateLimitStore`.
 *
 * No real DB, no real Redis, no outbound network: `../config/redis` is mocked.
 */
export {};

type AnyFn = (...args: any[]) => any;

/** Controls `getRedis()` for the whole file (set per-test before booting). */
const mockRedisHolder: { client: any } = { client: undefined };
jest.mock('../config/redis', () => ({
  __esModule: true,
  getRedis: jest.fn(() => mockRedisHolder.client),
}));

// routes/auth.ts controllers — inert, so the limiter is the only thing that can
// produce a 429 and no request ever reaches a DB-backed controller.
jest.mock('../controllers/auth', () => {
  const handler: AnyFn = (_req: any, res: any) => res.status(200).json({ ok: true });
  const arr: AnyFn[] = [(_req: any, res: any) => res.status(200).json({ ok: true })];
  return {
    login: handler, refresh: arr, logout: arr, logoutAll: handler, me: handler,
    changePassword: arr, forgotPassword: handler, resetPassword: arr,
    mfaChallenge: arr, mfaSetup: handler, mfaEnable: arr, mfaDisable: arr,
    mfaStatus: handler, mfaRegenerateRecoveryCodes: arr,
  };
});
jest.mock('../middlewares/auth', () => ({
  protect: (_r: any, _s: any, n: any) => n(),
  protectSelfService: (_r: any, _s: any, n: any) => n(),
  restrictTo: () => (_r: any, _s: any, n: any) => n(),
  requirePermission: () => (_r: any, _s: any, n: any) => n(),
  requireSuperAdmin: (_r: any, _s: any, n: any) => n(),
  superAdminOnly: (_r: any, _s: any, n: any) => n(),
  bursarOrAdminOnly: (_r: any, _s: any, n: any) => n(),
  verifyRecaptchaOrBypass: (_r: any, _s: any, n: any) => n(),
}));
jest.mock('../middlewares/validate', () => ({
  validateBody: () => (_r: any, _s: any, n: any) => n(),
  validateParams: () => (_r: any, _s: any, n: any) => n(),
  validateQuery: () => (_r: any, _s: any, n: any) => n(),
}));

import express from 'express';
import request from 'supertest';
import type { Store } from 'express-rate-limit';
import { BoundedFallbackStore } from '../utils/rateLimitStore';

// ---------------------------------------------------------------------------
// Store doubles
// ---------------------------------------------------------------------------
function boom(): never {
  const err: any = new Error('simulated Redis transport failure');
  err.code = 'UNAVAIL';
  throw err;
}
function throwingPrimary(prefix: string): Store {
  return {
    prefix, localKeys: false, init() {},
    async increment() { return boom(); },
    async decrement() { boom(); },
    async resetKey() { boom(); },
  };
}
/** Fails for the first `failFor` increments, then succeeds (Redis recovery). */
function flakyPrimary(prefix: string, failFor: number): Store {
  let calls = 0;
  const counts = new Map<string, number>();
  return {
    prefix, localKeys: false, init() {},
    async increment(key: string) {
      calls += 1;
      if (calls <= failFor) boom();
      const n = (counts.get(key) ?? 0) + 1;
      counts.set(key, n);
      return { totalHits: n, resetTime: new Date(Date.now() + 60_000) };
    },
    async decrement() {},
    async resetKey() {},
  };
}
function workingPrimary(prefix: string, counter: Map<string, number>): Store {
  return {
    prefix, localKeys: false, init() {},
    async increment(key: string) {
      const n = (counter.get(key) ?? 0) + 1;
      counter.set(key, n);
      return { totalHits: n, resetTime: new Date(Date.now() + 60_000) };
    },
    async decrement(key: string) { counter.set(key, Math.max(0, (counter.get(key) ?? 0) - 1)); },
    async resetKey(key: string) { counter.delete(key); },
  };
}
function readyButRuntimeFailingRedis() {
  const SHA = 'a'.repeat(40);
  return {
    status: 'ready',
    call: jest.fn(async (...argsIn: string[]) => {
      const cmd0 = String(argsIn[0] ?? '').toUpperCase();
      if (cmd0 === 'SCRIPT') return SHA;
      const err: any = new Error('ERR simulated runtime Redis failure');
      err.code = 'UNAVAIL';
      throw err;
    }),
    on: jest.fn(), once: jest.fn(),
    quit: jest.fn().mockResolvedValue('OK'), disconnect: jest.fn(),
    set: jest.fn(), get: jest.fn(), del: jest.fn(), incr: jest.fn(), expire: jest.fn(),
  };
}

function appWith(store: Store, opts: { max: number; passOnStoreError: boolean }) {
  const rateLimit = require('express-rate-limit');
  const app = express();
  app.set('trust proxy', 1);
  app.use(rateLimit({
    store, max: opts.max, windowMs: 60_000, passOnStoreError: opts.passOnStoreError,
    standardHeaders: true, legacyHeaders: false, message: 'too many',
  }));
  app.get('/x', (_req, res) => res.status(200).json({ ok: true }));
  app.use((err: any, _req: any, res: any, _next: any) => res.status(500).json({ error: 'store failure' }));
  return app;
}
async function hit(app: any, times: number): Promise<number[]> {
  const out: number[] = [];
  for (let i = 0; i < times; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    out.push((await request(app).get('/x')).status);
  }
  return out;
}

// ---------------------------------------------------------------------------
describe('finding #7 — BoundedFallbackStore is strictly bounded', () => {
  let origWarn: typeof console.warn;
  let origInfo: typeof console.info;
  beforeAll(() => {
    origWarn = console.warn; origInfo = console.info;
    console.warn = () => {}; console.info = () => {};
  });
  afterAll(() => { console.warn = origWarn; console.info = origInfo; });

  it('Redis healthy → delegates to the primary (no regression)', async () => {
    const counter = new Map<string, number>();
    const store = new BoundedFallbackStore('rl:t:', workingPrimary('rl:t:', counter));
    const statuses = await hit(appWith(store, { max: 3, passOnStoreError: false }), 4);
    expect(statuses).toEqual([200, 200, 200, 429]);
    expect(store.isDegraded).toBe(false);
    expect(Math.max(...counter.values())).toBe(4);
  });

  it('Redis runtime failure → BOUNDED local 429 (never unlimited)', async () => {
    const store = new BoundedFallbackStore('rl:t:', throwingPrimary('rl:t:'));
    const statuses = await hit(appWith(store, { max: 3, passOnStoreError: false }), 6);
    expect(statuses.slice(0, 3)).toEqual([200, 200, 200]);
    expect(statuses[3]).toBe(429);
    expect(store.isDegraded).toBe(true);
  });

  it('Redis RECOVERY → automatically resumes primary counting', async () => {
    const store = new BoundedFallbackStore('rl:t:', flakyPrimary('rl:t:', 2));
    store.init({ windowMs: 60_000 });
    await store.increment('k');           // primary fails → degrade
    await store.increment('k');           // primary fails → still degraded
    expect(store.isDegraded).toBe(true);
    const info = await store.increment('k'); // primary succeeds → recover
    expect(store.isDegraded).toBe(false);
    expect(info.totalHits).toBe(1);       // served by the (recovered) primary
  });

  it('fallback key-cap exhaustion → memory strictly bounded + deterministic eviction', async () => {
    const MAX = 5;
    const store = new BoundedFallbackStore('rl:t:', undefined, MAX);
    store.init({ windowMs: 60_000 });
    for (let i = 0; i < 200; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      await store.increment(`ip-${i}`);
      expect(store.localKeyCount).toBeLessThanOrEqual(MAX); // NEVER exceeds the cap
    }
    expect(store.localKeyCount).toBe(MAX);
    expect(store.evictionCount).toBe(200 - MAX);
    expect(store.maxKeys).toBe(MAX);
  });

  it('bounded fallback store EXCEPTION → FAILS CLOSED (denies, never allows)', async () => {
    const store = new BoundedFallbackStore('rl:t:', throwingPrimary('rl:t:'));
    // Force the *local* fallback itself to throw (a final store failure).
    (store as any).fallback = {
      init() {},
      async increment() { throw new Error('local memory store failure'); },
      async decrement() {},
      async resetKey() {},
      async resetAll() {},
    };
    const statuses = await hit(appWith(store, { max: 3, passOnStoreError: false }), 2);
    // Denied (500 via the error path) — NOT 200, i.e. it did NOT fail open.
    expect(statuses.every((s) => s !== 200)).toBe(true);
    expect(statuses[0]).toBe(500);
  });
});

// ---------------------------------------------------------------------------
describe('finding #7 — real security surfaces stay BOUNDED under a Redis outage', () => {
  let origWarn: typeof console.warn;
  let origInfo: typeof console.info;
  let origError: typeof console.error;
  beforeAll(() => {
    origWarn = console.warn; origInfo = console.info; origError = console.error;
    console.warn = () => {}; console.info = () => {}; console.error = () => {};
  });
  afterAll(() => { console.warn = origWarn; console.info = origInfo; console.error = origError; });

  /** Boot the REAL limiters (from app.ts) + the REAL auth router on a fresh app. */
  function bootRealSurfaces() {
    jest.resetModules();
    const { authLimiter, paymentLimiter } = require('../app');
    const authRouter = require('../routes/auth').default;
    const app = express();
    app.set('trust proxy', 1);
    app.use(express.json());
    const ok = (_req: any, res: any) => res.status(200).json({ ok: true });
    // app.ts-mounted limiters on their real paths.
    app.post('/api/v1/auth/login', authLimiter, ok);
    app.post('/api/v1/students/payments/initiate', paymentLimiter, ok);
    // routes/auth.ts route-level controls.
    app.use('/api/v1/auth', authRouter);
    return app;
  }
  const IP = '10.20.30.40';
  async function drive(server: any, path: string, body: any, times: number): Promise<number[]> {
    const out: number[] = [];
    for (let i = 0; i < times; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      out.push((await request(server).post(path).set('X-Forwarded-For', IP).send(body)).status);
    }
    return out;
  }
  /** One long-lived HTTP server per test (avoids supertest's per-request listen flakiness). */
  async function driveOnNewServer(app: any, path: string, body: any, times: number): Promise<number[]> {
    const server = app.listen(0);
    try {
      return await drive(server, path, body, times);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }

  beforeEach(() => { mockRedisHolder.client = readyButRuntimeFailingRedis(); });

  it('login (rl:auth:, max 12) → 13th request is 429, not unlimited', async () => {
    const statuses = await driveOnNewServer(bootRealSurfaces(), '/api/v1/auth/login', { identifier: 'a@b.c', password: 'x' }, 13);
    expect(statuses.slice(0, 12).every((s) => s !== 429)).toBe(true);
    expect(statuses[12]).toBe(429);
  }, 20000);

  it('forgot-password (rl:forgot-email:, max 3) → 4th request is 429', async () => {
    const statuses = await driveOnNewServer(bootRealSurfaces(), '/api/v1/auth/forgot-password', { email: 'student@bells.edu.ng' }, 4);
    expect(statuses.slice(0, 3).every((s) => s !== 429)).toBe(true);
    expect(statuses[3]).toBe(429);
  }, 20000);

  it('reset-password (rl:reset-ip:, max 20) → 21st request is 429', async () => {
    const statuses = await driveOnNewServer(bootRealSurfaces(), '/api/v1/auth/reset-password', { token: 't', password: 'X'.repeat(8) }, 21);
    expect(statuses.slice(0, 20).every((s) => s !== 429)).toBe(true);
    expect(statuses[20]).toBe(429);
  }, 20000);

  it('mfa/challenge (rl:mfa-challenge:, max 20) → 21st request is 429', async () => {
    const statuses = await driveOnNewServer(bootRealSurfaces(), '/api/v1/auth/mfa/challenge', { challengeToken: 't', code: '123456' }, 21);
    expect(statuses.slice(0, 20).every((s) => s !== 429)).toBe(true);
    expect(statuses[20]).toBe(429);
  }, 20000);

  it('payment mutation (rl:payment:, max 15) → 16th request is 429', async () => {
    const statuses = await driveOnNewServer(bootRealSurfaces(), '/api/v1/students/payments/initiate', { invoiceId: 1 }, 16);
    expect(statuses.slice(0, 15).every((s) => s !== 429)).toBe(true);
    expect(statuses[15]).toBe(429);
  }, 20000);
});

// ---------------------------------------------------------------------------
describe('finding #7 — wiring is honest (sensitive = bounded + fail-closed)', () => {
  const appSrc = require('fs').readFileSync(require('path').join(__dirname, '..', 'app.ts'), 'utf8');
  const authSrc = require('fs').readFileSync(require('path').join(__dirname, '..', 'routes', 'auth.ts'), 'utf8');

  const sensitiveAppPrefixes = [
    'rl:auth:', 'rl:auth-chpw:', 'rl:auth-reset:',
    'rl:payment:', 'rl:admin-mut:', 'rl:reports-export:',
  ];
  const availabilityFirst = ['rl:general:', 'rl:webhook:', 'rl:pub-rcpt:'];
  const sensitiveAuthPrefixes = ['rl:forgot-email:', 'rl:forgot-ip:', 'rl:reset-ip:', 'rl:mfa-challenge:'];

  it('app.ts sensitive limiters use the bounded store', () => {
    for (const p of sensitiveAppPrefixes) {
      expect(appSrc).toContain(`buildBoundedRateLimitStore('${p}')`);
      expect(appSrc).not.toContain(`buildRateLimitStore('${p}')`);
    }
    for (const p of availabilityFirst) {
      expect(appSrc).toContain(`buildRateLimitStore('${p}')`);
      expect(appSrc).not.toContain(`buildBoundedRateLimitStore('${p}')`);
    }
  });

  it('no security-sensitive limiter sets passOnStoreError:true (they fail closed)', () => {
    // Count bounded stores vs fail-closed flags: every bounded limiter must be paired.
    const boundedCount = sensitiveAppPrefixes.filter((p) => appSrc.includes(`buildBoundedRateLimitStore('${p}')`)).length
      + sensitiveAuthPrefixes.filter((p) => authSrc.includes(`buildBoundedRateLimitStore('${p}')`)).length;
    const failClosedCount = (appSrc.match(/passOnStoreError:\s*false/g) || []).length
      + (authSrc.match(/passOnStoreError:\s*false/g) || []).length;
    expect(boundedCount).toBe(sensitiveAppPrefixes.length + sensitiveAuthPrefixes.length);
    expect(failClosedCount).toBeGreaterThanOrEqual(boundedCount);
  });

  it('routes/auth.ts forgot/reset/MFA controls use the bounded store', () => {
    for (const p of sensitiveAuthPrefixes) {
      expect(authSrc).toContain(`buildBoundedRateLimitStore('${p}')`);
    }
  });
});
