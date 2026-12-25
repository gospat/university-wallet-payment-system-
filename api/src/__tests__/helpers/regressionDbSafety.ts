/**
 * ============================================================================
 * P1 REGRESSION DATABASE — CONNECT-FREE SAFETY GUARD
 * ============================================================================
 * Single source of truth for "is this database target safe to mutate?".
 *
 * The guard is deliberately PURE: it parses and validates configuration only.
 * It NEVER opens a socket, NEVER performs DNS resolution and NEVER connects to
 * the endpoint it is judging — so the safety tests that exercise it cannot
 * touch a prohibited (production / remote / shared) database even in theory.
 *
 * Isolation model (non-negotiable):
 *   1. An EXPLICIT, independently configured DSN is required
 *      (`P1_REGRESSION_DATABASE_URL`). It is NEVER derived from, and never
 *      allowed to equal, the application `DATABASE_URL`.
 *   2. The operator must explicitly acknowledge that the target is a newly
 *      provisioned, DEDICATED, DISPOSABLE database
 *      (`P1_REGRESSION_DB_DISPOSABLE=1`). Without that acknowledgement an
 *      otherwise-plausible name is still refused — a name check alone is not
 *      proof of disposability.
 *   3. The endpoint must be strictly LOCAL (loopback host or an approved local
 *      unix socket directory). Remote hosts, tunnel hostnames and sockets
 *      outside the approved directories are refused.
 *   4. The schema name must be a dedicated disposable schema
 *      (`*_regression` / `*_regression_tests`) and must never look like
 *      production.
 *   5. The account must be a dedicated, non-privileged login (root / admin /
 *      mysql / sa … are refused). Privilege confinement to the disposable
 *      schema is enforced server-side by the provisioning step and evidenced
 *      separately via `SHOW GRANTS`.
 *
 * Every refusal message is constructed WITHOUT the DSN so a connection string
 * (or any credential) can never be surfaced by a failing safety check.
 * ============================================================================
 */

import path from 'path';

export class RegressionSafetyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RegressionSafetyError';
  }
}

export interface RegressionTarget {
  /** The validated DSN. MUST NEVER be logged, printed or attached to an error. */
  readonly url: string;
  readonly host: string;
  readonly port: string | null;
  readonly database: string;
  readonly user: string;
  readonly socket: string | null;
}

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]', '0.0.0.0']);

/** Hostnames that are host-side aliases for a container/VM/forwarded endpoint. */
const FORWARDED_HOSTS = new Set([
  'host.docker.internal',
  'gateway.docker.internal',
  'docker.for.mac.host.internal',
  'docker.for.win.localhost',
  'kubernetes.docker.internal',
]);

const DISPOSABLE_DB_RE = /_(regression|regression_tests)$/;
const PRODUCTIONISH_DB_RE = /(^|[_-])prod/i;

/** Accounts whose privileges are (almost) never confined to one disposable schema. */
const PRIVILEGED_USERS = new Set([
  'root',
  'mysql',
  'admin',
  'administrator',
  'superuser',
  'sa',
  'sysadmin',
  'dba',
]);

/** Directories under which a unix socket is accepted as a LOCAL endpoint. */
const APPROVED_SOCKET_DIRS = ['/tmp', '/var/run', '/run', '/private/tmp', '/opt/homebrew/var/mysql'];

/** Redact a DSN down to a non-secret summary (scheme + host + schema only). */
export function describeUrlSafely(raw: string): string {
  try {
    const u = new URL(raw);
    const db = decodeURIComponent(u.pathname.replace(/^\//, ''));
    const port = u.port ? `:${u.port}` : '';
    return `${u.protocol}//${u.hostname}${port}/${db}`;
  } catch {
    return '<unparseable-url>';
  }
}

function normalizeUrl(raw: string): string {
  return raw.trim().replace(/\/+$/, '');
}

function extractDatabase(raw: string): string {
  try {
    return decodeURIComponent(new URL(raw).pathname.replace(/^\//, ''));
  } catch {
    return '';
  }
}

/**
 * Resolve and validate the regression target from an environment bag.
 * Throws `RegressionSafetyError` (message free of any secret) on any violation.
 */
export function resolveRegressionTarget(
  env: Record<string, string | undefined> = process.env,
): RegressionTarget {
  // (0) Production must never be a target.
  if (env.NODE_ENV === 'production') {
    throw new RegressionSafetyError(
      'REFUSED: NODE_ENV=production — the regression harness never runs against production.',
    );
  }

  // (1) Explicit, independently configured DSN is mandatory.
  const raw = env.P1_REGRESSION_DATABASE_URL;
  if (!raw || !raw.trim()) {
    throw new RegressionSafetyError(
      'REFUSED: P1_REGRESSION_DATABASE_URL is not set — an explicit, independently configured regression DSN is required.',
    );
  }

  // (2) Explicit disposability acknowledgement is mandatory.
  if (env.P1_REGRESSION_DB_DISPOSABLE !== '1') {
    throw new RegressionSafetyError(
      'REFUSED: P1_REGRESSION_DB_DISPOSABLE=1 is required — the target must be explicitly acknowledged as a newly provisioned, dedicated, disposable database.',
    );
  }

  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new RegressionSafetyError(
      'REFUSED: P1_REGRESSION_DATABASE_URL is not a parseable connection URL.',
    );
  }
  if (!/^mysql:$/i.test(u.protocol)) {
    throw new RegressionSafetyError(
      `REFUSED: the regression target must be a mysql:// URL (got "${u.protocol}//").`,
    );
  }

  const host = u.hostname;
  const port = u.port || null;
  const socket = u.searchParams.get('socket');
  const database = extractDatabase(raw);
  const user = decodeURIComponent(u.username || '');

  // (3) Never reuse / derive from the application DSN.
  const appRaw = env.DATABASE_URL;
  if (appRaw && appRaw.trim()) {
    const appDb = extractDatabase(appRaw);
    if (database && appDb && database === appDb) {
      throw new RegressionSafetyError(
        `REFUSED: the regression schema "${database}" is the application DATABASE_URL schema — refusing to mutate a shared application database.`,
      );
    }
    if (normalizeUrl(raw) === normalizeUrl(appRaw)) {
      throw new RegressionSafetyError(
        'REFUSED: P1_REGRESSION_DATABASE_URL is identical to the application DATABASE_URL.',
      );
    }
  }

  // (4) Endpoint must be strictly local.
  const hostLc = host.toLowerCase();
  if (FORWARDED_HOSTS.has(hostLc)) {
    throw new RegressionSafetyError(
      `REFUSED: host "${host}" is a forwarded/container-tunnel endpoint — refusing.`,
    );
  }
  const isLoopback = LOOPBACK_HOSTS.has(hostLc);
  if (!isLoopback) {
    throw new RegressionSafetyError(
      `REFUSED: non-local host "${host}" — refusing a remote database endpoint.`,
    );
  }
  if (isLoopback && socket) {
    const dir = path.dirname(socket);
    const approved = path.isAbsolute(socket) && APPROVED_SOCKET_DIRS.some(
      (d) => dir === d || dir.startsWith(d + path.sep),
    );
    if (!approved) {
      throw new RegressionSafetyError(
        'REFUSED: the unix socket path is outside the approved local socket directories — unsafe socket configuration.',
      );
    }
  }

  // (5) Schema must be a dedicated disposable schema.
  if (!database) {
    throw new RegressionSafetyError('REFUSED: the regression DSN has no database/schema name.');
  }
  if (PRODUCTIONISH_DB_RE.test(database)) {
    throw new RegressionSafetyError(
      `REFUSED: schema "${database}" looks like a production schema.`,
    );
  }
  if (!DISPOSABLE_DB_RE.test(database)) {
    throw new RegressionSafetyError(
      `REFUSED: schema "${database}" is not a dedicated disposable schema (must end in _regression or _regression_tests).`,
    );
  }

  // (6) Account must be a dedicated, non-privileged login.
  if (!user) {
    throw new RegressionSafetyError(
      'REFUSED: the regression DSN carries no username — an explicit, restricted regression account is required.',
    );
  }
  if (PRIVILEGED_USERS.has(user.toLowerCase())) {
    throw new RegressionSafetyError(
      `REFUSED: the account "${user}" is a privileged/shared login — a dedicated, schema-scoped regression account is required.`,
    );
  }

  return { url: raw, host, port, database, user, socket };
}

/** True when the opt-in flag enables the real-MySQL regression suite. */
export function isRegressionEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.P1_REAL_DB_REGRESSION === '1' && env.NODE_ENV !== 'production';
}
