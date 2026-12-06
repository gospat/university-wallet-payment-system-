/**
 * Cross-process rate-limit store selection and the BOUNDED PROCESS-LOCAL
 * FALLBACK store (Package F / F2).
 *
 * WHY THIS MODULE EXISTS
 * ----------------------
 * Every Redis-backed limiter was previously configured with
 * `passOnStoreError: true`. That is the right call for availability on general
 * read-only traffic, but for SECURITY-SENSITIVE surfaces it silently converts a
 * Redis outage into an *unlimited* credential-verification surface: the moment
 * the shared RedisStore starts throwing, every login / password-reset / MFA /
 * credential-change / payment-mutation request passes straight through with NO
 * limiting at all.
 *
 * `buildBoundedRateLimitStore()` wraps the chosen primary store (a RedisStore
 * when Redis is ready at construction, otherwise nothing) with an always-present
 * in-process `MemoryStore`. If the primary throws at runtime, the composite
 * transparently enforces the SAME `max` over the SAME `windowMs` using
 * process-local counters instead of failing open. The counters are per-process
 * (so N workers allow at most N×max in a degraded window, and the local budget
 * restarts when the outage begins) but are strictly BOUNDED — never unlimited.
 *
 * The primary store selection, its startup readiness rule and its `[rate-limit]`
 * diagnostic lines are unchanged from the previous in-app implementation.
 */
import { MemoryStore } from 'express-rate-limit';
import type { ClientRateLimitInfo, Store } from 'express-rate-limit';
import { RedisStore } from 'rate-limit-redis';
import { getRedis } from '../config/redis';

// 2.1 Rate Limit Redis-backed shared store (cluster-safe, survives worker reloads & restarts)
//    Falls back to the default in-memory MemoryStore only if Redis is temporarily unavailable
//    at construction. During operation the store's own retry path is honoured: Redis
//    transport errors propagate (NOSCRIPT lets rate-limit-redis reload the Lua script and
//    retry EVAL). If retries are exhausted we do NOT swallow the error — the caller decides
//    (see `passOnStoreError` in app.ts and the bounded fallback below).
//
// Production diagnostics have confirmed the basic RedisStore integration works as-is:
//   * ioredis.call(EVAL...)   -> returns [1, 60000] (exact Lua array shape)
//   * ioredis.call(SCRIPT LOAD) -> returns valid 40-hex SHA string
//   * EVALSHA increment / get() -> return valid arrays
//   * Eight concurrent RedisStore instances (one per limiter) all share correctly.
//
// Therefore we return the transport result directly. The ONLY historical defect was
// `catch { return undefined as any; }`: undefined went into parseScriptResponse(undefined)
// and threw `TypeError: Expected result to be array of values` on every request.
// We must NOT swallow Redis errors inside sendCommand; they must propagate so NOSCRIPT
// triggers the library's EVAL fallback and final failures fall into passOnStoreError.

/**
 * Build a rate-limit store (for a specific prefix).
 * - If Redis status==="ready" at construction -> RedisStore (shared, cluster-safe).
 * - If Redis is NOT ready -> undefined; express-rate-limit defaults to native
 *   in-memory MemoryStore (per process only, best effort).
 *
 * Startup readiness (c6d547e) preserved: RedisStore only created when redis.status is
 * genuinely 'ready', not merely 'connecting' / 'wait'.
 */
export function buildRateLimitStore(prefix: string, _defaultWindowMs = 60_000) {
  let redis: ReturnType<typeof getRedis> | null = null;
  try {
    redis = getRedis() || null;
  } catch {
    redis = null;
  }
  const st: string = (redis?.status as string) ?? '';
  const redisReadyNow = st === 'ready';
  const limiterName = prefix.padEnd(20, ' ');
  if (!redisReadyNow) {
    console.warn(
      `[rate-limit] limiter=${limiterName} store=MemoryStore — redis.status="${st}" at construction time. Counters are in-process only for this process lifetime (NOT shared across PM2 workers).`,
    );
    return undefined;
  }
  console.info(
    `[rate-limit] limiter=${limiterName} store=RedisStore  — redis.status="ready" at construction time. Counters are cluster-shared across workers and survive hot reloads.`,
  );
  const r = redis as any;
  return new RedisStore({
    prefix,
    sendCommand: async (...args: string[]) => {
      return await r.call(...args);
    },
  });
}

/**
 * A store that delegates to an optional PRIMARY store (Redis) and falls back to
 * a BOUNDED, process-local `MemoryStore` whenever the primary throws at runtime.
 *
 * It implements the express-rate-limit `Store` contract exactly, so it can be
 * used anywhere a store is accepted. `passOnStoreError: true` remains set on the
 * limiters as a last-resort safety net, but this composite normally never throws
 * — a Redis outage degrades to local counting rather than failing open.
 */
export class BoundedFallbackStore implements Store {
  public readonly prefix: string;
  /**
   * `false` when a shared primary exists (keys are cluster-shared), `true` for a
   * pure local store — this mirrors the underlying store's own semantics and
   * keeps express-rate-limit's double-count detection correct.
   */
  public readonly localKeys: boolean;

  private readonly primary?: Store;
  private readonly fallback: MemoryStore;
  private lastWarnAt = 0;

  constructor(prefix: string, primary: Store | undefined) {
    this.prefix = prefix;
    this.primary = primary;
    this.localKeys = primary === undefined;
    this.fallback = new MemoryStore();
  }

  init(options: any): void {
    // The local fallback must know the window length so its counters expire on
    // exactly the same schedule as the limiter's window.
    try {
      (this.fallback as any).init?.(options);
    } catch {
      /* a local-store init problem must never prevent the app from booting */
    }
    if (this.primary && typeof (this.primary as any).init === 'function') {
      try {
        (this.primary as any).init(options);
      } catch {
        /* primary init failures are surfaced at increment() time via fallback */
      }
    }
  }

  private warnDegraded(err: unknown): void {
    // Debounced: one line per limiter per minute so a sustained Redis outage
    // cannot flood the logs. SECURITY: only the error code/name is logged — never
    // request data, keys or secrets.
    const now = Date.now();
    if (now - this.lastWarnAt < 60_000) return;
    this.lastWarnAt = now;
    const code = (err as any)?.code ?? (err as any)?.name ?? 'store_error';
    console.warn(
      `[rate-limit] limiter=${this.prefix} primary store failed at runtime — enforcing a BOUNDED process-local fallback (err=${code}).`,
    );
  }

  async increment(key: string): Promise<ClientRateLimitInfo> {
    if (this.primary) {
      try {
        return await this.primary.increment(key);
      } catch (err) {
        this.warnDegraded(err);
      }
    }
    return this.fallback.increment(key);
  }

  async decrement(key: string): Promise<void> {
    if (this.primary) {
      try {
        await this.primary.decrement(key);
        return;
      } catch (err) {
        this.warnDegraded(err);
      }
    }
    await this.fallback.decrement(key);
  }

  async resetKey(key: string): Promise<void> {
    const tasks: Promise<unknown>[] = [];
    if (this.primary) {
      tasks.push(
        Promise.resolve(this.primary.resetKey(key)).catch((err) => this.warnDegraded(err)),
      );
    }
    tasks.push(Promise.resolve(this.fallback.resetKey(key)).catch(() => undefined));
    await Promise.all(tasks);
  }

  async resetAll(): Promise<void> {
    const tasks: Promise<unknown>[] = [];
    const primaryResetAll = (this.primary as any)?.resetAll;
    if (this.primary && typeof primaryResetAll === 'function') {
      tasks.push(Promise.resolve(primaryResetAll.call(this.primary)).catch((err) => this.warnDegraded(err)));
    }
    tasks.push(Promise.resolve((this.fallback as any).resetAll?.()).catch(() => undefined));
    await Promise.all(tasks);
  }

  async shutdown(): Promise<void> {
    const tasks: Promise<unknown>[] = [];
    const primaryShutdown = (this.primary as any)?.shutdown;
    if (this.primary && typeof primaryShutdown === 'function') {
      tasks.push(Promise.resolve(primaryShutdown.call(this.primary)).catch(() => undefined));
    }
    tasks.push(Promise.resolve((this.fallback as any).shutdown?.()).catch(() => undefined));
    await Promise.all(tasks);
  }
}

/**
 * Build a store for a SECURITY-SENSITIVE / resource-sensitive limiter: the
 * primary Redis store (when Redis is ready) wrapped so that a runtime Redis
 * failure degrades to BOUNDED process-local counting instead of failing open.
 *
 * Use plain `buildRateLimitStore` only for general read-only traffic, where an
 * availability-first (fail-open) policy is an accepted trade-off.
 */
export function buildBoundedRateLimitStore(prefix: string): Store {
  const primary = buildRateLimitStore(prefix);
  return new BoundedFallbackStore(prefix, primary);
}
