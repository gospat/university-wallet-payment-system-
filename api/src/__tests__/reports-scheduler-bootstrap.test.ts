/**
 * Finding #5 — the scheduled-report consumer MUST be started by the production
 * boot path, NOT as an import-time side effect of a module the server never
 * imports.
 *
 * These tests prove:
 *   • importing `reportsSchedulerQueue` does NOT start a worker;
 *   • `bootstrapReportsScheduler()` starts the consumer (no HTTP request needed);
 *   • bootstrap is idempotent (exactly one worker);
 *   • `shutdownReportsSchedulerQueue()` closes it (graceful shutdown);
 *   • `server.ts` wires bootstrap into the boot sequence (before listen) and
 *     shutdown into the teardown path.
 */
import fs from 'node:fs';
import path from 'node:path';

const workerInstances: any[] = [];

jest.mock('bullmq', () => {
  class Worker {
    name: string; closed = false;
    handlers: Record<string, (...a: any[]) => void> = {};
    constructor(name: string, _processor: any, _opts: any) { this.name = name; workerInstances.push(this); }
    on(evt: string, cb: (...a: any[]) => void) { this.handlers[evt] = cb; return this; }
    async close() { this.closed = true; }
  }
  class Queue {
    name: string; closed = false;
    constructor(name: string, _opts: any) { this.name = name; }
    async close() { this.closed = true; }
    async add() { return { id: 'x' }; }
    async upsertJobScheduler() { return { id: 'x' }; }
  }
  return { __esModule: true, Queue, Worker };
});

const fakeRedis = () => ({
  connect: jest.fn(async () => undefined),
  quit: jest.fn(async () => 'OK'),
  disconnect: jest.fn(),
  on: jest.fn(),
  status: 'ready',
});

jest.mock('../config/redis', () => ({
  __esModule: true,
  createBullmqWorkerConnection: jest.fn(() => fakeRedis()),
  createBullmqProducerConnection: jest.fn(() => fakeRedis()),
  getRedis: jest.fn(() => null),
  connectRedis: jest.fn(async () => null),
  shutdownProducerRedis: jest.fn(async () => undefined),
}));

jest.mock('../config/database', () => ({
  __esModule: true,
  default: { scheduledReport: { findMany: jest.fn(async () => []) } },
}));

jest.mock('../config/queue', () => ({
  __esModule: true,
  scheduleRecurring: jest.fn(async () => undefined),
  computeNextRunAt: jest.fn(() => null),
  makeScheduledReportJobId: jest.fn((id: number) => `sched-report-${id}`),
  REPORT_SCHEDULE_TZ: 'Africa/Lagos',
}));

jest.mock('../queues/emailQueue', () => ({ __esModule: true, dispatchEmail: jest.fn() }));
jest.mock('../services/reportExport', () => ({ __esModule: true, dispatchReportExport: jest.fn() }));

const ORIGINAL_NODE_ENV = process.env.NODE_ENV;

beforeEach(() => {
  workerInstances.length = 0;
  process.env.NODE_ENV = 'production';
  delete process.env.QUEUE_DISABLE_WORKERS;
  delete process.env.REDIS_LAZY_CONNECT;
});

afterEach(() => {
  process.env.NODE_ENV = ORIGINAL_NODE_ENV;
});

describe('Finding #5 — scheduled-report consumer bootstrap', () => {
  it('#5.1 import does NOT start the consumer; explicit bootstrap does (no HTTP request)', () => {
    let mod: any;
    jest.isolateModules(() => { mod = require('../queues/reportsSchedulerQueue'); });
    // No import-time side effect: the worker is NOT created on import.
    expect(workerInstances).toHaveLength(0);
    expect(mod.isReportsSchedulerWorkerRunning()).toBe(false);

    const worker = mod.bootstrapReportsScheduler();
    // The explicit boot call starts the consumer — with no HTTP request involved.
    expect(workerInstances).toHaveLength(1);
    expect(workerInstances[0].name).toBe('report.scheduled');
    expect(worker).toBe(workerInstances[0]);
    expect(mod.isReportsSchedulerWorkerRunning()).toBe(true);
  });

  it('#5.2 bootstrap is idempotent — repeated calls create exactly one worker', () => {
    let mod: any;
    jest.isolateModules(() => { mod = require('../queues/reportsSchedulerQueue'); });
    const first = mod.bootstrapReportsScheduler();
    const second = mod.bootstrapReportsScheduler();
    expect(workerInstances).toHaveLength(1);
    expect(second).toBe(first);
  });

  it('#5.3 graceful shutdown closes the consumer', async () => {
    let mod: any;
    jest.isolateModules(() => { mod = require('../queues/reportsSchedulerQueue'); });
    mod.bootstrapReportsScheduler();
    expect(workerInstances).toHaveLength(1);
    await mod.shutdownReportsSchedulerQueue();
    expect(workerInstances[0].closed).toBe(true);
    expect(mod.isReportsSchedulerWorkerRunning()).toBe(false);
  });

  it('#5.4 server.ts boots the consumer before listen and shuts it down on teardown', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'server.ts'), 'utf8');
    const bootIdx = src.indexOf('bootstrapReportsScheduler()');
    const listenIdx = src.indexOf('httpServer.listen(');
    expect(bootIdx).toBeGreaterThan(-1);
    expect(listenIdx).toBeGreaterThan(-1);
    // Bootstrap runs as part of the boot function, BEFORE the HTTP server listens.
    expect(bootIdx).toBeLessThan(listenIdx);
    // Graceful shutdown closes the scheduler consumer.
    expect(src).toMatch(/shutdownReportsSchedulerQueue\(\)/);
  });
});
