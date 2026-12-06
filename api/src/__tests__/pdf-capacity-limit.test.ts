import fs from 'node:fs';
import path from 'node:path';
import { BoundedSemaphore, pdfRenderLimiter } from '../services/pdfLauncher';
import { AppError } from '../utils/AppError';

// =============================================================================
// Package J — bounded PDF/render capacity.
//   Chromium must never be spawned without a finite concurrency gate. These are
//   pure/structural tests — they never launch a browser.
// =============================================================================

const API_SRC = path.join(__dirname, '..');
const readSrc = (rel: string) => fs.readFileSync(path.join(API_SRC, rel), 'utf8');

describe('J — bounded PDF render concurrency (pdfLauncher.ts)', () => {
  it('J.1 allows up to maxConcurrent concurrent acquires, then queues', async () => {
    const sem = new BoundedSemaphore(2, 5, 1000);
    const r1 = await sem.acquire();
    const r2 = await sem.acquire();
    expect(sem.inFlight).toBe(2);
    expect(sem.queued).toBe(0);
    // Third acquire is queued, not admitted.
    const p3 = sem.acquire();
    await Promise.resolve();
    expect(sem.queued).toBe(1);
    expect(sem.inFlight).toBe(2);
    r1();
    const r3 = await p3;
    expect(sem.inFlight).toBe(2); // slot handed off, never exceeded
    r2();
    r3();
    expect(sem.inFlight).toBe(0);
  });

  it('J.2 rejects immediately with HTTP 503 when the queue is full (bounded memory)', async () => {
    const sem = new BoundedSemaphore(1, 1, 1000);
    const r1 = await sem.acquire();
    const p2 = sem.acquire(); // occupies the single queue slot
    await Promise.resolve();
    await expect(sem.acquire()).rejects.toMatchObject({ statusCode: 503 });
    expect(sem.queued).toBe(1); // the rejected acquire never entered the queue
    r1();
    const r2 = await p2;
    r2();
    expect(sem.inFlight).toBe(0);
    expect(sem.queued).toBe(0);
  });

  it('J.3 a queued acquire times out with HTTP 503 and leaves the queue (no leak)', async () => {
    const sem = new BoundedSemaphore(1, 5, 25);
    const r1 = await sem.acquire();
    await expect(sem.acquire()).rejects.toMatchObject({ statusCode: 503, status: 'error' });
    expect(sem.queued).toBe(0);
    r1();
    expect(sem.inFlight).toBe(0);
  });

  it('J.4 the release function is idempotent (double-release never over-releases)', async () => {
    const sem = new BoundedSemaphore(1, 5, 1000);
    const r1 = await sem.acquire();
    expect(sem.inFlight).toBe(1);
    r1();
    r1(); // second call is a no-op
    expect(sem.inFlight).toBe(0);
    // A fresh acquire must still succeed (counter was not driven negative).
    const r2 = await sem.acquire();
    expect(sem.inFlight).toBe(1);
    r2();
    expect(sem.inFlight).toBe(0);
  });

  it('J.5 the shared limiter is exported with finite, positive bounds', () => {
    expect(pdfRenderLimiter).toBeInstanceOf(BoundedSemaphore);
    expect(pdfRenderLimiter.maxConcurrent).toBeGreaterThanOrEqual(1);
    expect(pdfRenderLimiter.maxQueue).toBeGreaterThanOrEqual(1);
    expect(pdfRenderLimiter.acquireTimeoutMs).toBeGreaterThan(0);
    // Bounds are finite numbers (guards against NaN/Infinity config).
    expect(Number.isFinite(pdfRenderLimiter.maxConcurrent)).toBe(true);
    expect(Number.isFinite(pdfRenderLimiter.maxQueue)).toBe(true);
    expect(Number.isFinite(pdfRenderLimiter.acquireTimeoutMs)).toBe(true);
  });

  it('J.6 the launcher acquires a bounded slot BEFORE puppeteer.launch and releases it in cleanup', () => {
    const launcher = readSrc('services/pdfLauncher.ts');
    // Still exactly ONE browser launch (unchanged B1 invariant).
    expect(launcher.match(/await\s+puppeteer\.launch\s*\(/g)).toHaveLength(1);
    const acquireAt = launcher.indexOf('pdfRenderLimiter.acquire()');
    const launchAt = launcher.indexOf('await puppeteer.launch(');
    expect(acquireAt).toBeGreaterThan(-1);
    expect(launchAt).toBeGreaterThan(-1);
    expect(acquireAt).toBeLessThan(launchAt);
    // The slot is released from cleanup(), which both callers invoke in finally.
    expect(launcher).toMatch(/releaseSlot\(\)/);
  });

  it('J.7 a 503 from the limiter is an operational AppError (never a crash/500 leak)', async () => {
    const sem = new BoundedSemaphore(1, 1, 1000);
    const r1 = await sem.acquire();
    const p2 = sem.acquire();
    await Promise.resolve();
    let caught: unknown;
    try {
      await sem.acquire();
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(AppError);
    expect((caught as AppError).isOperational).toBe(true);
    r1();
    (await p2)();
  });
});
