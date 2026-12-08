/**
 * Cross-process rate-limit store selection and the STRICTLY BOUNDED
 * PROCESS-LOCAL FALLBACK store (Package F / F2, hardened for finding #7).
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
 * process-local counters instead of failing open.
 *
 * FINDING #7 DEFECT (this revision): the previous fallback kept an UNBOUNDED
 * process-local `MemoryStore`. An outage combined with many unique source IPs
 * (or many unique limiter keys) grew that map without limit — a memory-exhaustion
 * vector. The fallback is now STRICTLY BOUNDED:
 *   · a hard maximum number of local keys (`fallbackMaxKeys`, default 10_000,
 *     overridable via RATE_LIMIT_FALLBACK_MAX_KEYS);
 *   · deterministic LRU eviction once the cap is reached (finite memory, never
 *     unlimited, safe under a flood of unique IPs);
 *   · the counters still expire on the limiter's own window schedule;
 *   · degraded-mode metrics + a debounced warning (never request data/keys);
 *   · AUTOMATIC RECOVERY to the primary Redis store as soon as it succeeds again;
 *   · if the bounded local fallback ITSELF throws, the error is re-thrown so a
 *     security-sensitive limiter configured with `passOnStoreError: false`
 *     FAILS CLOSED instead of silently allowing the request.
 *
 * The primary store selection, its startup readiness rule and its `[rate-limit]`
 * diagnostic lines are unchanged from the previous in-app implementation.
 */
import { MemoryStore } from 'express-rate-limit';
import type { ClientRateLimitInfo, Store } from 'express-rate-limit';
import { Counter, Gauge } from 'prom-client';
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

/** Hard ceiling on the number of process-local fallback keys held per limiter. */
export const DEFAULT_FALLBACK_MAX_KEYS = (() => {
  const raw = Number(process.env.RATE_LIMIT_FALLBACK_MAX_KEYS ?? '');
  return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : 10_000;
})();

// ---------------------------------------------------------------------------
// Degraded-mode observability (prom-client).
//
// Registered once per process. prom-client throws on duplicate metric
// registration, so a module re-evaluation under test is guarded by try/catch and
// the handles simply stay null on failure (metrics are best-effort telemetry,
// never a correctness dependency).
// ---------------------------------------------------------------------------
let degradedCounter: Counter<string> | null = null;
let capacityEvictionCounter: Counter<string> | null = null;
let modeGauge: Gauge<string> | null = null;
try {
  degradedCounter = new Counter({
    name: 'ratelimit_fallback_degraded_total',
    help: 'Times a limiter degraded to the bounded process-local fallback (primary store failed).',
    labelNames: ['limiter'],
  });
  capacityEvictionCounter = new Counter({
    name: 'ratelimit_fallback_capacity_evictions_total',
    help: 'Local fallback keys evicted because the bounded key cap was reached.',
    labelNames: ['limiter'],
  });
  modeGauge = new Gauge({
    name: 'ratelimit_fallback_mode',
    help: '1 when a limiter is counting on the bounded local fallback, 0 when on the primary store.',
    labelNames: ['limiter'],
  });
} catch {
  degradedCounter = null;
  capacityEvictionCounter = null;
  modeGauge = null;
}

function incMetric(counter: Counter<string> | null, limiter: string): void {
  try {
    counter?.inc({ limiter });
  } catch {
    /* telemetry must never break request handling */
  }
}
function setModeGauge(limiter: string, degraded: boolean): void {
  try {
    modeGauge?.set({ limiter }, degraded ? 1 : 0);
  } catch {
    /* ignore */
  }
}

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
 * a STRICTLY BOUNDED, process-local `MemoryStore` whenever the primary throws at
 * runtime.
 *
 * Memory is finite: the number of distinct fallback keys is capped at
 * `maxKeys`; once reached, the least-recently-used key is evicted deterministically
 * (and its counter reset), so a flood of unique source IPs can never grow the map
 * without limit. If the bounded `MemoryStore` itself throws, the error is
 * re-thrown so the (security-sensitive) limiter fails closed.
 *
 * It implements the express-rate-limit `Store` contract exactly.
 */
export class BoundedFallbackStore implements Store {
  public readonly prefix: string;
  /**
   * `false` when a shared primary exists (keys are cluster-shared), `true` for a
   * pure local store — this mirrors the underlying store's own semantics and
   * keeps express-rate-limit's double-count detection correct.
   */
  public readonly localKeys: boolean;
  /** Maximum number of distinct keys held in the process-local fallback. */
  public readonly maxKeys: number;

  private readonly primary?: Store;
  private readonly fallback: MemoryStore;
  /** Insertion-ordered (LRU) census of the keys currently counted locally. */
  private readonly localKeyOrder = new Map<string, true>();
  private degraded = false;
  private lastWarnAt = 0;
  private evictions = 0;

  constructor(prefix: string, primary: Store | undefined, maxKeys: number = DEFAULT_FALLBACK_MAX_KEYS) {
    this.prefix = prefix;
    this.primary = primary;
    this.localKeys = primary === undefined;
    this.fallback = new MemoryStore();
    this.maxKeys = Number.isFinite(maxKeys) && maxKeys > 0 ? Math.floor(maxKeys) : DEFAULT_FALLBACK_MAX_KEYS;
    setModeGauge(prefix, this.localKeys);
  }

  /** Current number of process-local counter keys (test/diagnostic accessor). */
  get localKeyCount(): number {
    return this.localKeyOrder.size;
  }

  /** True while counting on the bounded local fallback because the primary failed. */
  get isDegraded(): boolean {
    return this.degraded;
  }

  /** Total deterministic evictions performed because the cap was reached. */
  get evictionCount(): number {
    return this.evictions;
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

  private markDegraded(err: unknown, reason: 'primary_failed' | 'store_disabled' = 'primary_failed'): void {
    const wasDegraded = this.degraded;
    this.degraded = true;
    setModeGauge(this.prefix, true);
    if (!wasDegraded) incMetric(degradedCounter, this.prefix);
    // Debounced: one line per limiter per minute so a sustained outage cannot
    // flood the logs. SECURITY: only the error code/name is logged — never
    // request data, keys or secrets.
    const now = Date.now();
    if (now - this.lastWarnAt < 60_000) return;
    this.lastWarnAt = now;
    const code = (err as any)?.code ?? (err as any)?.name ?? 'store_error';
    console.warn(
      `[rate-limit] limiter=${this.prefix} ${reason === 'store_disabled' ? 'no shared primary' : 'primary store failed at runtime'} — enforcing a STRICTLY BOUNDED process-local fallback (maxKeys=${this.maxKeys}, err=${code}).`,
    );
  }

  private markRecovered(): void {
    if (!this.degraded) return;
    this.degraded = false;
    setModeGauge(this.prefix, this.localKeys);
    console.info(`[rate-limit] limiter=${this.prefix} primary store recovered — resumed shared (Redis) counting.`);
  }

  /**
   * Deterministic LRU touch + cap enforcement for the local key census. Keeps the
   * in-process key count strictly ≤ maxKeys, evicting the least-recently-used key
   * (and resetting its counter) once the cap is reached.
   */
  private touchLocalKey(key: string): void {
    if (this.localKeyOrder.has(key)) this.localKeyOrder.delete(key);
    this.localKeyOrder.set(key, true);
    while (this.localKeyOrder.size > this.maxKeys) {
      const oldest = this.localKeyOrder.keys().next();
      if (oldest.done) break;
      const victim = oldest.value;
      if (victim === key) break; // never evict the key we are about to count
      this.localKeyOrder.delete(victim);
      try {
        void (this.fallback as any).resetKey?.(victim);
      } catch {
        /* ignore */
      }
      this.evictions += 1;
      incMetric(capacityEvictionCounter, this.prefix);
    }
  }

  async increment(key: string): Promise<ClientRateLimitInfo> {
    if (this.primary) {
      try {
        const info = await this.primary.increment(key);
        this.markRecovered();
        return info;
      } catch (err) {
        this.markDegraded(err);
      }
    } else if (!this.degraded) {
      this.markDegraded(undefined, 'store_disabled');
    }
    this.touchLocalKey(key);
    // If the bounded local fallback itself throws, re-throw: a security-sensitive
    // limiter (passOnStoreError:false) then FAILS CLOSED rather than allowing.
    return this.fallback.increment(key);
  }

  async decrement(key: string): Promise<void> {
    this.touchLocalKey(key);
    if (this.primary) {
      try {
        await this.primary.decrement(key);
        this.markRecovered();
        return;
      } catch (err) {
        this.markDegraded(err);
      }
    }
    await this.fallback.decrement(key);
  }

  async resetKey(key: string): Promise<void> {
    this.localKeyOrder.delete(key);
    const tasks: Promise<unknown>[] = [];
    if (this.primary) {
      tasks.push(
        Promise.resolve(this.primary.resetKey(key)).catch((err) => this.markDegraded(err)),
      );
    }
    tasks.push(Promise.resolve(this.fallback.resetKey(key)).catch(() => undefined));
    await Promise.all(tasks);
  }

  async resetAll(): Promise<void> {
    this.localKeyOrder.clear();
    const tasks: Promise<unknown>[] = [];
    const primaryResetAll = (this.primary as any)?.resetAll;
    if (this.primary && typeof primaryResetAll === 'function') {
      tasks.push(Promise.resolve(primaryResetAll.call(this.primary)).catch((err) => this.markDegraded(err)));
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
 * failure degrades to STRICTLY BOUNDED process-local counting instead of failing
 * open.
 *
 * Use plain `buildRateLimitStore` only for general read-only traffic, where an
 * availability-first (fail-open) policy is an accepted trade-off.
 */
export function buildBoundedRateLimitStore(prefix: string, maxKeys: number = DEFAULT_FALLBACK_MAX_KEYS): Store {
  const primary = buildRateLimitStore(prefix);
  return new BoundedFallbackStore(prefix, primary, maxKeys);
}
