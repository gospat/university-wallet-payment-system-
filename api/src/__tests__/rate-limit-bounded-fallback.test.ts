/**
 * rate-limit-bounded-fallback.test.ts (Package F / F2)
 * ---------------------------------------------------------------------------
 * F2 DEFECT: every Redis-backed limiter was configured with
 * `passOnStoreError: true`. For general read-only traffic that is a reasonable
 * availability trade-off, but on SECURITY-SENSITIVE surfaces (login, password
 * reset, change-password, payment mutations, high-risk admin mutations) a Redis
 * outage silently turned a bounded endpoint into an UNLIMITED one: the moment
 * the shared store started throwing, every credential-verification request
 * passed straight through with no limiting at all.
 *
 * FIX: `buildBoundedRateLimitStore()` wraps the primary store with an
 * always-present in-process MemoryStore. A runtime primary failure degrades to
 * BOUNDED process-local counting instead of failing open. The availability-first
 * limiters (general / webhook / public-receipt) intentionally keep the plain
 * `buildRateLimitStore()` fail-open behaviour.
 *
 * These tests prove the classification and the degraded-path behaviour. No DB,
 * no real Redis, no outbound network: `../config/redis` is mocked at the top of
 * the file so `getRedis()` NEVER constructs a real ioredis client here (that
 * would leak a live socket/handle into the shared Jest worker).
 */
import express from 'express';
import request from 'supertest';
import type { Store } from 'express-rate-limit';
import {
  BoundedFallbackStore,
  buildBoundedRateLimitStore,
  buildRateLimitStore,
} from '../utils/rateLimitStore';

/**
 * `../config/redis` is replaced for the WHOLE file. The factory returns a
 * getRedis() whose target is swapped per-test via this holder, so no real
 * ioredis client is ever created in this suite.
 */
const mockRedisHolder: { client: any } = { client: undefined };

jest.mock('../config/redis', () => ({
  __esModule: true,
  getRedis: jest.fn(() => mockRedisHolder.client),
}));

/** A primary store whose runtime operations always fail (simulates a Redis outage). */
function throwingPrimary(prefix: string): Store {
  const boom = (): never => {
    const err: any = new Error('simulated Redis transport failure');
    err.code = 'UNAVAIL';
    throw err;
  };
  return {
    prefix,
    localKeys: false,
    init() {
      /* noop */
    },
    async increment() {
      return boom();
    },
    async decrement() {
      boom();
    },
    async resetKey() {
      boom();
    },
  };
}

/** A primary store that behaves (simulates healthy Redis). */
function workingPrimary(prefix: string, counter: Map<string, number>): Store {
  return {
    prefix,
    localKeys: false,
    init() {
      /* noop */
    },
    async increment(key: string) {
      const n = (counter.get(key) ?? 0) + 1;
      counter.set(key, n);
      return { totalHits: n, resetTime: new Date(Date.now() + 60_000) };
    },
    async decrement(key: string) {
      counter.set(key, Math.max(0, (counter.get(key) ?? 0) - 1));
    },
    async resetKey(key: string) {
      counter.delete(key);
    },
  };
}

/**
 * A mock Redis that is `ready` at construction (so `buildRateLimitStore` builds
 * a real RedisStore) but whose EVALSHA/EVAL runtime path ALWAYS throws.
 * SCRIPT LOAD still succeeds so the store's constructor script loads resolve
 * (no unhandled rejections) and the failure is isolated to the request path.
 */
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
    on: jest.fn(),
    once: jest.fn(),
    quit: jest.fn().mockResolvedValue('OK'),
    disconnect: jest.fn(),
    set: jest.fn(),
    get: jest.fn(),
    del: jest.fn(),
    incr: jest.fn(),
    expire: jest.fn(),
  };
}

/** Build a tiny app whose only route is guarded by the supplied store. */
function appWithStore(store: Store, opts: { max: number; passOnStoreError: boolean }) {
  const rateLimit = require('express-rate-limit');
  const app = express();
  app.set('trust proxy', 1);
  app.use(
    rateLimit({
      store,
      max: opts.max,
      windowMs: 60_000,
      passOnStoreError: opts.passOnStoreError,
      standardHeaders: true,
      legacyHeaders: false,
      message: 'too many',
    }),
  );
  app.get('/x', (_req, res) => res.status(200).json({ ok: true }));
  return app;
}

async function hit(app: any, times: number): Promise<number[]> {
  const statuses: number[] = [];
  for (let i = 0; i < times; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    const res = await request(app).get('/x');
    statuses.push(res.status);
  }
  return statuses;
}

describe('F2 — bounded local fallback for security-sensitive limiters', () => {
  const createdStores: Store[] = [];
  let origError: typeof console.error;
  let origWarn: typeof console.warn;

  beforeAll(() => {
    origError = console.error;
    origWarn = console.warn;
    // Silence the expected express-rate-limit store-error logging in the degraded paths.
    // eslint-disable-next-line no-console
    console.error = () => {};
    // eslint-disable-next-line no-console
    console.warn = () => {};
  });

  afterEach(async () => {
    // Release every store's timers/handles so nothing survives this file.
    const pending = createdStores.splice(0);
    for (const store of pending) {
      // eslint-disable-next-line no-await-in-loop
      await Promise.resolve(store.shutdown?.()).catch(() => undefined);
    }
  });

  afterAll(() => {
    console.error = origError;
    console.warn = origWarn;
  });

  it('BoundedFallbackStore enforces a BOUNDED 429 when the primary store throws at runtime', async () => {
    const store = new BoundedFallbackStore('rl:auth:', throwingPrimary('rl:auth:'));
    createdStores.push(store);
    expect(store.localKeys).toBe(false); // a shared primary exists → mirrors cluster semantics

    const app = appWithStore(store, { max: 3, passOnStoreError: true });
    const statuses = await hit(app, 6);

    expect(statuses.slice(0, 3)).toEqual([200, 200, 200]);
    expect(statuses[3]).toBe(429);
    expect(statuses[5]).toBe(429);
  });

  it('BoundedFallbackStore still bounds when NO primary exists (Redis not ready at construction)', async () => {
    const store = new BoundedFallbackStore('rl:auth:', undefined);
    createdStores.push(store);
    expect(store.localKeys).toBe(true); // pure local store

    const app = appWithStore(store, { max: 2, passOnStoreError: true });
    const statuses = await hit(app, 5);
    expect(statuses.slice(0, 2)).toEqual([200, 200]);
    expect(statuses[2]).toBe(429);
    expect(statuses[4]).toBe(429);
  });

  it('BoundedFallbackStore delegates to the primary while it is healthy (no behaviour change)', async () => {
    const counter = new Map<string, number>();
    const primary = workingPrimary('rl:auth:', counter);
    const store = new BoundedFallbackStore('rl:auth:', primary);
    createdStores.push(store);

    const app = appWithStore(store, { max: 3, passOnStoreError: true });
    const statuses = await hit(app, 4);

    expect(statuses).toEqual([200, 200, 200, 429]);
    // The primary really served the requests (not the fallback).
    expect(Math.max(...counter.values())).toBe(4);
  });

  it('BoundedFallbackStore never throws and degrades once per minute (debounced warning)', async () => {
    const store = new BoundedFallbackStore('rl:auth:', throwingPrimary('rl:auth:'));
    createdStores.push(store);
    store.init({ windowMs: 60_000 });

    // 100 increments must all succeed via the fallback and must not throw.
    const results: number[] = [];
    for (let i = 0; i < 100; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      const r = await store.increment('1.2.3.4');
      results.push(r.totalHits);
    }
    expect(results[0]).toBe(1);
    expect(results[99]).toBe(100);
    // decrement / resetKey must also degrade without throwing.
    await expect(store.decrement('1.2.3.4')).resolves.toBeUndefined();
    await expect(store.resetKey('1.2.3.4')).resolves.toBeUndefined();
  });

  it('INTEGRATION — degraded Redis yields a bounded 429 through buildBoundedRateLimitStore (the fix)', async () => {
    mockRedisHolder.client = readyButRuntimeFailingRedis();

    const store = buildBoundedRateLimitStore('rl:auth:');
    createdStores.push(store);
    expect(store).toBeInstanceOf(BoundedFallbackStore);

    const app = appWithStore(store, { max: 3, passOnStoreError: true });
    const statuses = await hit(app, 6);

    expect(statuses.slice(0, 3)).toEqual([200, 200, 200]);
    expect(statuses[3]).toBe(429);
    expect(statuses[5]).toBe(429);
  });

  it('CONTROL — the OLD availability-first store + passOnStoreError:true fails OPEN on the same outage', async () => {
    mockRedisHolder.client = readyButRuntimeFailingRedis();

    const store = buildRateLimitStore('rl:auth:');
    // Redis was "ready" at construction → a real (shared) RedisStore was built.
    expect(store).toBeDefined();
    if (store) createdStores.push(store);

    const app = appWithStore(store as Store, { max: 3, passOnStoreError: true });
    const statuses = await hit(app, 6);

    // Pre-fix behaviour: every request passes through — an UNLIMITED surface.
    expect(statuses).toEqual([200, 200, 200, 200, 200, 200]);
  });
});

describe('F2 — endpoint classification wiring (static guard)', () => {
  it('security-sensitive limiters use the bounded store; availability-first ones keep the plain store', () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const fs = require('fs');
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const path = require('path');
    const src = fs.readFileSync(path.join(__dirname, '..', 'app.ts'), 'utf8');

    const bounded = [
      'rl:auth:',
      'rl:auth-chpw:',
      'rl:auth-reset:',
      'rl:payment:',
      'rl:admin-mut:',
      'rl:reports-export:',
    ];
    const availabilityFirst = ['rl:general:', 'rl:webhook:', 'rl:pub-rcpt:'];

    for (const prefix of bounded) {
      expect(src).toContain(`buildBoundedRateLimitStore('${prefix}')`);
      expect(src).not.toContain(`buildRateLimitStore('${prefix}')`);
    }
    for (const prefix of availabilityFirst) {
      expect(src).toContain(`buildRateLimitStore('${prefix}')`);
      expect(src).not.toContain(`buildBoundedRateLimitStore('${prefix}')`);
    }
  });
});
