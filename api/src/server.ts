import './config/loadEnv';
import dotenv from 'dotenv';
import fs from 'fs';
import path from 'path';
import http from 'node:http';
import { z } from 'zod';
import { seedPermissions } from './services/permissionSeed';
import { shutdownQueue } from './config/queue';
import { shutdownEmailQueue } from './queues/emailQueue';
import { shutdownStudentImportQueue } from './queues/studentImportQueue';
import { bootstrapReportsScheduler, shutdownReportsSchedulerQueue } from './queues/reportsSchedulerQueue';
import { connectRedis, shutdownProducerRedis } from './config/redis';
import { redactErrorForLog, redactForLog } from './utils/redact';
import {
  runProductionGuardrails,
  printStartupGuardrailBanners,
  type GuardrailResult,
} from './config/productionGuardrails';

export type { GuardrailResult };
export { runProductionGuardrails };

// -----------------------------------------------------------------------------
// Disk hygiene — removes stale uploaded files in api/tmp/uploads older than
// the configured maximum age.  Runs:
//   (a) once shortly after boot
//   (b) every 6 hours afterwards
// Uses Node's built-in setInterval — no extra cron dependency needed.
// -----------------------------------------------------------------------------
const TMP_UPLOAD_DIR = path.resolve(__dirname, '..', 'tmp', 'uploads');
const TMP_MAX_AGE_MS = 24 * 60 * 60 * 1000; // 24 hours
const TMP_SWEEP_INTERVAL_MS = 6 * 60 * 60 * 1000; // every 6 hours

function purgeStaleTmpUploads(): { removed: number; skipped: number } {
  if (!fs.existsSync(TMP_UPLOAD_DIR)) return { removed: 0, skipped: 0 };
  const cutoffMs = Date.now() - TMP_MAX_AGE_MS;
  let removed = 0;
  let skipped = 0;
  for (const entry of fs.readdirSync(TMP_UPLOAD_DIR, { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const full = path.join(TMP_UPLOAD_DIR, entry.name);
    try {
      const st = fs.statSync(full);
      if (st.mtimeMs < cutoffMs) {
        fs.unlinkSync(full);
        removed++;
      }
    } catch {
      skipped++;
    }
  }
  if (removed > 0 || process.env.NODE_ENV !== 'production') {
    console.log(`[tmp-cleanup] dir=${TMP_UPLOAD_DIR} removed=${removed} skipped=${skipped}`);
  }
  return { removed, skipped };
}

function scheduleTmpUploadPurge() {
  // First run ~30s after boot, then every 6 hours.
  setTimeout(() => {
    try { purgeStaleTmpUploads(); } catch {}
  }, 30_000);
  const interval = setInterval(() => {
    try { purgeStaleTmpUploads(); } catch {}
  }, TMP_SWEEP_INTERVAL_MS);
  interval.unref?.();
}

// @ts-ignore - polyfill BigInt JSON serialization (Prisma/MySQL BIGINT → Node BigInt)
if (typeof (BigInt.prototype as any).toJSON !== 'function') {
  // @ts-ignore
  BigInt.prototype.toJSON = function (): number {
    const asNum = Number(this);
    if (!Number.isSafeInteger(asNum)) {
      return Number(this.toString().slice(0, 15));
    }
    return asNum;
  };
}

// dotenv + expandDollarVars are loaded eagerly in ./config/loadEnv ABOVE
// (before importing app -> routes -> controllers -> auth.ts which
// validates JWT_REFRESH_SECRET at module-level).

if (process.env.REDIS_LAZY_CONNECT === 'true' && !process.env.QUEUE_DISABLE_WORKERS) {
  process.env.QUEUE_DISABLE_WORKERS = 'true';
}

const envSchema = z.object({
  NODE_ENV: z.string().optional(),
  PORT: z.coerce.number().int().positive().optional(),
  DATABASE_URL: z.string().min(1),
  JWT_SECRET: z.string().min(32),
  PAYSTACK_SECRET_KEY: z.string().min(1),
  PAYSTACK_CALLBACK_URL: z.string().url().optional(),
  ENCRYPTION_KEY: z
    .string()
    .regex(/^[0-9a-fA-F]{64}$/, 'ENCRYPTION_KEY must be 32 bytes hex (64 chars)'),
  CORS_ORIGIN: z.string().optional(),
  METRICS_TOKEN: z.string().min(16).optional(),
  ALATPAY_MODE: z.enum(['sandbox', 'prod']).optional().default('sandbox'),
  ALATPAY_SANDBOX_SECRET_KEY: z.string().optional(),
  ALATPAY_PROD_SECRET_KEY: z.string().optional(),
  ALATPAY_PUBLIC_KEY: z.string().optional(),
  ALATPAY_BUSINESS_ID: z.string().optional(),
  ALATPAY_WEBHOOK_SECRET: z.string().optional(),
  ALATPAY_BASE_URL: z.string().url().optional(),
});

envSchema.parse(process.env);

// -----------------------------------------------------------------------------
// Production hardening guardrails IIFE — delegates to pure module at
// ./config/productionGuardrails.ts (which is safe to import in Jest tests —
// no side effects). This IIFE performs only the startup side effects:
//   (a) banner printing (loudspeaker warnings on every prod boot)
//   (b) FATAL misconfiguration → process.exit(2)
// The IIFE is intentionally ONLY run when NODE_ENV === "production".
//
// Invariant:
//   • NO silent upgrade of test/sandbox → live.  Payment modes are reported
//     INDEPENDENTLY for Paystack AND Alatpay.  If either provider is live,
//     the banner EXPLICITLY calls out that real Naira charges may flow
//     through that provider.
//   • The banner does NOT print "NO REAL-MONEY POSSIBLE" derived from the
//     (empty) warning array; instead it reads result.summary fields.
// -----------------------------------------------------------------------------
(function applyProductionGuardrails() {
  if (process.env.NODE_ENV !== 'production') return;
  const result = runProductionGuardrails();

  // Banner first, even when fatal problems exist — operator needs to see
  // payment modes on their screen before the process exits.
  try { printStartupGuardrailBanners(result); } catch {
    // banner printing must never kill the process by itself
  }

  // FATAL PROBLEMS → HARD EXIT. Always, no exceptions.
  if (result.fatalProblems.length > 0) {
    console.error('\n============================================================');
    console.error('  🛑  PAYMENT API REFUSED TO START — PRODUCTION MISCONFIGURATION');
    console.error('============================================================\n');
    for (const [i, p] of result.fatalProblems.entries()) {
      console.error(`  [${i + 1}/${result.fatalProblems.length}] ${p}\n`);
    }
    console.error('  Fix the problems above, then restart systemd / the server.');
    console.error('  (If this is a DEVELOPMENT environment, export NODE_ENV=development)\n');
    process.exit(2);
  }
})();

const port = process.env.PORT ? Number(process.env.PORT) : 3001;

let httpServer: http.Server | null = null;

async function bootstrap() {
  // ---------------------------------------------------------------------------
  // Step 0: Establish the shared Redis connection BEFORE importing app.ts.
  //
  // Why this order matters:
  //   api/src/app.ts constructs 8 express-rate-limit limiters at module-import
  //   time. Each limiter calls buildRateLimitStore(prefix) which checks
  //   getRedis().status === 'ready'. If we import app.ts before Redis
  //   handshake completion, ALL limiters permanently fall back to MemoryStore for the
  //   process lifetime — even if Redis becomes healthy 100ms later.
  //
  // connectRedis() from config/redis.ts now represents TRUE READINESS: it
  // waits until the client emits "ready" (handshake + AUTH/SELECT finished) OR a
  // terminal failure. It DOES NOT short-circuit on status="connecting".
  //
  // Bounded outer wait (NEVER infinite): we also race connectRedis() against
  // an outer 4000ms (50ms test) wall-clock timer so a genuine Redis outage
  // cannot indefinitely block the HTTP server from starting with MemoryStore.
  // ---------------------------------------------------------------------------
  const REDIS_CONNECT_WAIT_MS = process.env.NODE_ENV === 'test' ? 50 : 4000;
  type ConnectResult =
    | { kind: 'redis'; client: any; timedOut: false }
    | { kind: 'timeout'; afterMs: number };

  const waitForConnectTimeout = async (): Promise<ConnectResult> => {
    try {
      const client = await connectRedis(REDIS_CONNECT_WAIT_MS);
      return { kind: 'redis', client, timedOut: false };
    } catch {
      return { kind: 'redis', client: null, timedOut: false };
    }
  };

  let result: ConnectResult;
  try {
    const t0 = Date.now();
    const waitTimeout = new Promise<ConnectResult>((resolve) =>
      setTimeout(() => resolve({ kind: 'timeout', afterMs: REDIS_CONNECT_WAIT_MS }), REDIS_CONNECT_WAIT_MS),
    );
    result = await Promise.race([waitForConnectTimeout(), waitTimeout]);
    const elapsed = Date.now() - t0;

    if (result.kind === 'redis' && result.client) {
      const st: string = (result.client.status as string) ?? '';
      if (st === 'ready') {
        console.log(
          `[startup] Redis shared connection: ready (status="ready", waited=${elapsed}ms). All 8 rate-limit stores will use RedisStore.`,
        );
      } else {
        // connectRedis() settled but did NOT reach "ready" — ioredis stopped retrying or hit terminal failure. NOT an outer race timeout (elapsed < cap).
        console.warn(
          `[startup] Redis shared connection: NOT ready after connect() settled (status="${st}", waited=${elapsed}ms). Rate-limit stores will fall back to in-process MemoryStore for this process lifetime.`,
        );
      }
    } else if (result.kind === 'redis') {
      // connectRedis() threw (should not — it catches internally, but be defensive).
      console.warn(
        `[startup] Redis shared connection: connect attempt threw an unexpected exception after ${elapsed}ms. Rate-limit stores will fall back to in-process MemoryStore for this process lifetime.`,
      );
    } else if (result.kind === 'timeout') {
      // The OUTER bounded wall-clock timeout really DID fire. Elapsed should be at or after the cap.
      console.warn(
        `[startup] Redis shared connection: timed out after ${elapsed}ms (bounded wall-clock cap ${REDIS_CONNECT_WAIT_MS}ms). Rate-limit stores will fall back to in-process MemoryStore for this process lifetime.`,
      );
    } else {
      console.warn(
        `[startup] Redis shared connection: unexpected race had no outcome after ${elapsed}ms. Rate-limit stores will fall back to in-process MemoryStore for this process lifetime.`,
      );
    }
  } catch (redisErr: unknown) {
    // Top-level defensive (shouldn't happen — connectRedis() never rejects).
    const msg = redisErr instanceof Error ? redisErr.message : String(redisErr);
    console.warn(
      `[startup] Redis shared connection: connect() failed (${msg}). Rate-limit stores will fall back to in-process MemoryStore for this process lifetime.`,
    );
    result = { kind: 'redis', client: null, timedOut: false };
  }

  // ---------------------------------------------------------------------------
  // Step 1: NOW dynamically import Express app — Redis pre-connect is done.
  // All 8 buildRateLimitStore(prefix) calls inside app.ts evaluate AFTER
  // we've attempted connection, so the ready-state check now has a chance
  // to be true in healthy deployments.
  // ---------------------------------------------------------------------------
  const { default: app } = await import('./app');

  try {
    await seedPermissions();
    console.log('Permissions seed applied (idempotent)');
  } catch (err) {
    console.warn('Permissions seed skipped:', redactForLog(err instanceof Error ? err.message : String(err), 200));
  }
  scheduleTmpUploadPurge();

  // ---------------------------------------------------------------------------
  // Scheduled-report consumer bootstrap (independent-review #5).
  //
  // The report.scheduled BullMQ worker is created HERE, explicitly, from the
  // production boot path. It is NOT created as an import-time side effect of a
  // module the server never imported (the previous defect). Runs after the
  // Redis connect attempt above so the worker/producer clients have a chance
  // to be ready. Idempotent; resyncs every active schedule's repeat job.
  // ---------------------------------------------------------------------------
  try {
    const worker = bootstrapReportsScheduler();
    console.log(
      worker
        ? '[startup] Scheduled-report consumer: started (report.scheduled worker registered) + schedules resynced.'
        : '[startup] Scheduled-report consumer: NOT started (workers disabled or test env) — schedules will not auto-run.',
    );
  } catch (schedErr) {
    console.warn('[startup] Scheduled-report consumer bootstrap failed:', redactErrorForLog(schedErr));
  }

  httpServer = http.createServer(app);
  const alatpayNativeModalMode = process.env.ALATPAY_USE_POPUP_CHECKOUT === 'true';
  console.log(
    `[startup] ALATPAY_USE_POPUP_CHECKOUT = ${alatpayNativeModalMode ? 'ENABLED (official ALATPay native modal/popup JS integration; payment-link fallback disabled when mode is active)' : 'DISABLED (legacy hosted Payment-Link mode for ALATPay)'}`,
  );
  httpServer.listen(port, () => {
    console.log(`Server running on port ${port}`);
  });
}

bootstrap();

// -----------------------------------------------------------------------------
// Graceful shutdown: idempotent single-run handler for SIGTERM (systemd stop,
// deploy restart) and SIGINT (Ctrl-C on dev). Systemd default timeout is 90s
// but PM2/other supervisors often use 30s; we hard cap at 25s so the process
// always exits cleanly under its own power before a SIGKILL arrives.
//
// Installed version: bullmq@5.81.5, ioredis@5.11.1.
// BullMQ v5 close order (documented best practices for v4 and v5):
//   1. stop accepting HTTP -> new job dispatches won't be added
//   2. general topic queue workers + email worker stop polling for new jobs
//      (Worker.close() for BullMQ v5 — blocks until in-flight job finishes)
//   3. producers (Queue.close) stop -> no new Redis writes
//   4. close all Redis sockets cleanly via QUIT (graceful) / DISC fallback
//
// Worker Redis sockets are opened with maxRetriesPerRequest:null and NO
// commandTimeout — required for BullMQ v5's 30s default BRPOPLPUSH blocking
// read loop; a 2s commandTimeout was the root cause of prior Command timed
// out spam in journalctl (fixed in config/redis.ts createBullmqWorkerConnection).
// -----------------------------------------------------------------------------
let shutdownInProgress = false;

async function performGracefulShutdown(signal: 'SIGTERM' | 'SIGINT'): Promise<void> {
  if (shutdownInProgress) return;
  shutdownInProgress = true;
  console.log(`[shutdown] ${signal} received — draining workers then exiting.`);

  // Safety net: force-exit if shutdown doesn't complete in 25s
  const forceTimer = setTimeout(() => {
    console.error('[shutdown] timed out after 25s — force-exit code=143');
    process.exit(143);
  }, 25000);
  forceTimer.unref?.();

  try {
    // Step 1: stop accepting new HTTP requests. Let in-flight requests finish
    // (server.close stops accepting, does NOT drop active keepalive sockets).
    if (httpServer) {
      await new Promise<void>((resolve) => {
        // server.close(cb) may take seconds for keepalive; timeout resolve if hung
        const hung = setTimeout(() => resolve(), 10000);
        hung.unref?.();
        try {
          httpServer?.close(() => { clearTimeout(hung); resolve(); });
        } catch {
          clearTimeout(hung);
          resolve();
        }
      });
      httpServer = null;
      console.log('[shutdown] HTTP server — no longer accepting new connections.');
    }

    // Step 2: close both worker pools first (stop polling for jobs)
    try { await shutdownQueue(); } catch (e) { try { console.warn('[shutdown] shutdownQueue:', redactErrorForLog(e)); } catch {} }
    try { await shutdownEmailQueue(); } catch (e) { try { console.warn('[shutdown] shutdownEmailQueue:', redactErrorForLog(e)); } catch {} }
    try { await shutdownStudentImportQueue(); } catch (e) { try { console.warn('[shutdown] shutdownStudentImportQueue:', redactErrorForLog(e)); } catch {} }
    try { await shutdownReportsSchedulerQueue(); } catch (e) { try { console.warn('[shutdown] shutdownReportsSchedulerQueue:', redactErrorForLog(e)); } catch {} }

    // Step 3: close the shared singleton producer Redis (used outside queues,
    // e.g. rate-limiter store)
    try { await shutdownProducerRedis(); } catch (e) { try { console.warn('[shutdown] shutdownProducerRedis:', redactErrorForLog(e)); } catch {} }

    console.log('[shutdown] clean exit code=0');
    clearTimeout(forceTimer);
    process.exit(0);
  } catch (rootErr) {
    console.error('[shutdown] fatal during drain — force-exit code=143:', redactErrorForLog(rootErr));
    clearTimeout(forceTimer);
    process.exit(143);
  }
}

// Only attach production-env signal handlers once and NOT in Jest tests —
// Jest installs its own signal handlers that conflict with user listeners.
if (process.env.NODE_ENV !== 'test') {
  process.once('SIGTERM', () => void performGracefulShutdown('SIGTERM'));
  process.once('SIGINT', () => void performGracefulShutdown('SIGINT'));
}

process.on('unhandledRejection', (err) => {
  const msg = err instanceof Error ? err.message : String(err ?? '');
  const errCode = (err as any)?.code;
  const errName = (err as any)?.name;
  const nestedErrors: unknown[] = (err as any)?.errors ?? [];
  const hasNestedConnRefused = nestedErrors.some(
    (e: any) => e?.code === 'ECONNREFUSED' || String(e?.message ?? '').includes('ECONNREFUSED'),
  );
  const isRedisOrNetwork =
    msg.includes('ECONNREFUSED') ||
    msg.includes('Connection is closed') ||
    msg.includes('Connection timeout') ||
    msg.includes('Redis') ||
    msg.includes('ioredis') ||
    msg.includes('AggregateError') ||
    errCode === 'ECONNREFUSED' ||
    errCode === 'EPIPE' ||
    errCode === 'ECONNRESET' ||
    errName === 'AggregateError' ||
    hasNestedConnRefused;
  if (isRedisOrNetwork) {
    if (!(globalThis as any).__redisWarned) {
      (globalThis as any).__redisWarned = true;
      console.warn('[runtime] Redis is not running — queue/emails will use sync degraded mode (no further warnings will be logged).');
    }
  } else {
    console.error('Unhandled Rejection', redactErrorForLog(err));
    process.exit(1);
  }
});
