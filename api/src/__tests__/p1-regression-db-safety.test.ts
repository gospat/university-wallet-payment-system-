/**
 * ============================================================================
 * P1 REGRESSION DATABASE — SAFETY-PROTECTION TESTS (ALWAYS-ON)
 * ============================================================================
 * These tests prove the isolation guard REFUSES every unsafe target. They are
 * deliberately UNGATED (they run in the default, non-destructive test command)
 * and are PURE: they only exercise `resolveRegressionTarget()` with synthetic
 * environment bags. They never open a socket, never resolve DNS and never
 * connect to any endpoint — least of all a prohibited one.
 *
 * Coverage (§3):
 *   • production environment configuration
 *   • missing regression connection configuration
 *   • remote database endpoints
 *   • application DATABASE_URL reuse
 *   • non-disposable and shared database schemas
 *   • existing databases that have not been verified as disposable
 *   • unsafe socket / forwarded connection configurations
 *   • insufficiently restricted database credentials
 *   • no secret (DSN / credential) is ever surfaced by a refusal
 *   • an authorised disposable configuration is ACCEPTED
 * ============================================================================
 */

import {
  RegressionSafetyError,
  resolveRegressionTarget,
  describeUrlSafely,
  isRegressionEnabled,
} from './helpers/regressionDbSafety';
import { resolveIsolatedRedisUrl } from './helpers/isolatedRedis';

const APP_URL = 'mysql://bells_p1:app-secret-pw@localhost/bells_p1_remediation?socket=/tmp/mysql.sock';
const GOOD_URL = 'mysql://p1reg:reg-secret-pw@localhost/bells_p1_regression?socket=/tmp/mysql.sock';

function env(overrides: Record<string, string | undefined> = {}): Record<string, string | undefined> {
  return {
    NODE_ENV: 'test',
    P1_REAL_DB_REGRESSION: '1',
    P1_REGRESSION_DATABASE_URL: GOOD_URL,
    P1_REGRESSION_DB_DISPOSABLE: '1',
    DATABASE_URL: APP_URL,
    ...overrides,
  };
}

describe('P1 regression DB safety guard (pure — never connects)', () => {
  it('ACCEPTS an authorised disposable target and exposes only safe fields', () => {
    const t = resolveRegressionTarget(env());
    expect(t.database).toBe('bells_p1_regression');
    expect(t.host).toBe('localhost');
    expect(t.user).toBe('p1reg');
    expect(t.socket).toBe('/tmp/mysql.sock');
    // `describeUrlSafely` never reveals the credential.
    expect(describeUrlSafely(t.url)).toBe('mysql://localhost/bells_p1_regression');
    expect(describeUrlSafely(t.url)).not.toContain('reg-secret-pw');
  });

  it('REFUSES a production environment configuration', () => {
    expect(() => resolveRegressionTarget(env({ NODE_ENV: 'production' }))).toThrow(
      /NODE_ENV=production/,
    );
  });

  it('REFUSES a missing regression connection configuration', () => {
    expect(() =>
      resolveRegressionTarget(env({ P1_REGRESSION_DATABASE_URL: undefined })),
    ).toThrow(/P1_REGRESSION_DATABASE_URL is not set/);
    expect(() => resolveRegressionTarget(env({ P1_REGRESSION_DATABASE_URL: '   ' }))).toThrow(
      /P1_REGRESSION_DATABASE_URL is not set/,
    );
  });

  it('REFUSES a remote database endpoint', () => {
    expect(() =>
      resolveRegressionTarget(
        env({ P1_REGRESSION_DATABASE_URL: 'mysql://p1reg:pw@db.staging.example.com/bells_p1_regression' }),
      ),
    ).toThrow(/remote database endpoint/);
  });

  it('REFUSES reusing the application DATABASE_URL schema', () => {
    // Same schema name as the application DSN, even under a different host string.
    expect(() =>
      resolveRegressionTarget(env({ DATABASE_URL: 'mysql://app:pw@localhost/bells_p1_regression' })),
    ).toThrow(/shared application database/);

    // The EXACT same DSN is also refused.
    expect(() =>
      resolveRegressionTarget(
        env({
          DATABASE_URL: GOOD_URL,
          P1_REGRESSION_DATABASE_URL: GOOD_URL,
        }),
      ),
    ).toThrow(/REFUSED/);
  });

  it('REFUSES non-disposable and shared database schemas', () => {
    expect(() =>
      resolveRegressionTarget(env({ P1_REGRESSION_DATABASE_URL: 'mysql://p1reg:pw@localhost/bells_app' })),
    ).toThrow(/not a dedicated disposable schema/);

    // The pre-existing shared test DB is NOT a disposable target.
    expect(() =>
      resolveRegressionTarget(
        env({ P1_REGRESSION_DATABASE_URL: 'mysql://p1reg:pw@localhost/bells_p1_remediation_tests' }),
      ),
    ).toThrow(/not a dedicated disposable schema/);
  });

  it('REFUSES an existing database that has not been verified as disposable', () => {
    // Name looks disposable, but the explicit acknowledgement is absent.
    expect(() =>
      resolveRegressionTarget(env({ P1_REGRESSION_DB_DISPOSABLE: undefined })),
    ).toThrow(/P1_REGRESSION_DB_DISPOSABLE=1 is required/);
    expect(() => resolveRegressionTarget(env({ P1_REGRESSION_DB_DISPOSABLE: '0' }))).toThrow(
      /P1_REGRESSION_DB_DISPOSABLE=1 is required/,
    );
  });

  it('REFUSES unsafe socket and forwarded connection configurations', () => {
    // Socket outside the approved local directories.
    expect(() =>
      resolveRegressionTarget(
        env({ P1_REGRESSION_DATABASE_URL: 'mysql://p1reg:pw@localhost/bells_p1_regression?socket=/home/evil/mysql.sock' }),
      ),
    ).toThrow(/unsafe socket configuration/);

    // Forwarded / container-tunnel hostname.
    expect(() =>
      resolveRegressionTarget(
        env({ P1_REGRESSION_DATABASE_URL: 'mysql://p1reg:pw@host.docker.internal/bells_p1_regression' }),
      ),
    ).toThrow(/forwarded\/container-tunnel endpoint/);
  });

  it('REFUSES insufficiently restricted database credentials', () => {
    expect(() =>
      resolveRegressionTarget(env({ P1_REGRESSION_DATABASE_URL: 'mysql://root:pw@localhost/bells_p1_regression' })),
    ).toThrow(/privileged\/shared login/);
    expect(() =>
      resolveRegressionTarget(env({ P1_REGRESSION_DATABASE_URL: 'mysql://admin:pw@localhost/bells_p1_regression' })),
    ).toThrow(/privileged\/shared login/);
    // A DSN with no username at all is also refused.
    expect(() =>
      resolveRegressionTarget(env({ P1_REGRESSION_DATABASE_URL: 'mysql://localhost/bells_p1_regression' })),
    ).toThrow(/no username/);
  });

  it('REFUSES a non-mysql protocol and an unparseable DSN', () => {
    expect(() =>
      resolveRegressionTarget(env({ P1_REGRESSION_DATABASE_URL: 'postgres://p1reg:pw@localhost/bells_p1_regression' })),
    ).toThrow(/must be a mysql:\/\/ URL/);
    expect(() =>
      resolveRegressionTarget(env({ P1_REGRESSION_DATABASE_URL: 'not a url at all' })),
    ).toThrow(/not a parseable connection URL/);
  });

  it('NEVER leaks a DSN or credential in a refusal message', () => {
    const cases: Array<Record<string, string | undefined>> = [
      { P1_REGRESSION_DATABASE_URL: 'mysql://p1reg:super-secret@db.staging.example.com/bells_p1_regression' },
      { P1_REGRESSION_DATABASE_URL: 'mysql://root:super-secret@localhost/bells_p1_regression' },
      { P1_REGRESSION_DATABASE_URL: 'mysql://p1reg:super-secret@localhost/bells_app' },
      { P1_REGRESSION_DATABASE_URL: 'mysql://p1reg:super-secret@localhost/bells_p1_regression?socket=/home/evil/x.sock' },
    ];
    for (const override of cases) {
      let message = '';
      try {
        resolveRegressionTarget(env(override));
      } catch (e) {
        message = (e as Error).message;
      }
      expect(message).toMatch(/REFUSED/);
      expect(message).not.toContain('super-secret');
      expect(message).not.toContain('mysql://');
    }
  });

  it('isRegressionEnabled honours the opt-in flag and refuses production', () => {
    expect(isRegressionEnabled({ P1_REAL_DB_REGRESSION: '1', NODE_ENV: 'test' })).toBe(true);
    expect(isRegressionEnabled({ P1_REAL_DB_REGRESSION: '1', NODE_ENV: 'production' })).toBe(false);
    expect(isRegressionEnabled({ NODE_ENV: 'test' })).toBe(false);
  });

  it('exposes a typed RegressionSafetyError', () => {
    try {
      resolveRegressionTarget(env({ NODE_ENV: 'production' }));
      throw new Error('expected a refusal');
    } catch (e) {
      expect(e).toBeInstanceOf(RegressionSafetyError);
    }
  });
});

describe('P1 BullMQ integration Redis safety guard (pure — never connects)', () => {
  it('accepts an explicit loopback server and assigns only the suite-owned logical DB', () => {
    const env = { P1_ISOLATED_REDIS_URL: 'redis://127.0.0.1:16379' };
    expect(resolveIsolatedRedisUrl(14, env)).toBe('redis://127.0.0.1:16379/14');
    expect(resolveIsolatedRedisUrl(15, env)).toBe('redis://127.0.0.1:16379/15');
  });

  it('refuses missing, remote, default-port, credentialed, or preselected-DB targets without connecting', () => {
    expect(() => resolveIsolatedRedisUrl(14, {})).toThrow(/is required/);
    expect(() =>
      resolveIsolatedRedisUrl(14, { P1_ISOLATED_REDIS_URL: 'redis://cache.example.com:16379' }),
    ).toThrow(/loopback host/);
    expect(() =>
      resolveIsolatedRedisUrl(14, { P1_ISOLATED_REDIS_URL: 'redis://127.0.0.1:6379' }),
    ).toThrow(/non-default port/);
    expect(() =>
      resolveIsolatedRedisUrl(14, { P1_ISOLATED_REDIS_URL: 'redis://:synthetic-secret@127.0.0.1:16379' }),
    ).toThrow(/credentials/);
    expect(() =>
      resolveIsolatedRedisUrl(14, { P1_ISOLATED_REDIS_URL: 'redis://127.0.0.1:16379/15' }),
    ).toThrow(/logical DB/);
  });
});
