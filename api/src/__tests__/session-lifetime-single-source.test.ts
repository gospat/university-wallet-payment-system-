/**
 * session-lifetime-single-source.test.ts (Package F / F1)
 * ---------------------------------------------------------------------------
 * F1 DEFECT: the JWT string durations (`JWT_ACCESS_EXPIRES_IN` /
 * `JWT_REFRESH_EXPIRES_IN`) and the millisecond constants that fed the
 * refresh-token DB row, the refresh cookie `maxAge` and the API `expiresInMs`
 * metadata were declared INDEPENDENTLY. Overriding the env var therefore
 * changed only the signed JWT while the database row, the cookie and the API
 * session metadata silently kept the old hard-coded lifetime — so the browser,
 * the database and the token could disagree about how long a session lasts.
 *
 * FIX: a single `parseDurationToMs(env, label)` call per lifetime, evaluated
 * once at module load; every derived value is computed from that one number.
 *
 * These tests PROVE the single source of truth by overriding the env values to
 * non-default durations and asserting that ALL of the following move together:
 *   1. access JWT `exp - iat`
 *   2. refresh JWT `exp - iat`
 *   3. refresh-token DB row `expiresAt`
 *   4. refresh cookie `maxAge`  (via `SessionTiming.REFRESH_EXPIRES_MS`)
 *   5. API response `expiresInMs`
 *
 * Everything runs against mocks — no DB, no Redis, no network, no payments.
 */
import jwt from 'jsonwebtoken';

const ORIGINAL_ENV = {
  JWT_SECRET: process.env.JWT_SECRET,
  JWT_REFRESH_SECRET: process.env.JWT_REFRESH_SECRET,
  JWT_ACCESS_EXPIRES_IN: process.env.JWT_ACCESS_EXPIRES_IN,
  JWT_REFRESH_EXPIRES_IN: process.env.JWT_REFRESH_EXPIRES_IN,
};

interface LoadedModules {
  auth: any;
  cookies: any;
  getCapturedExpiresAt: () => Date | undefined;
}

/**
 * Load a FRESH copy of `services/auth` + `utils/authCookies` after applying the
 * requested env values, so the module-level `parseDurationToMs` calls read the
 * overridden values. `undefined` means "unset" (exercise the built-in default).
 */
function loadModules(access: string | undefined, refresh: string | undefined): LoadedModules {
  jest.resetModules();

  process.env.JWT_SECRET = 'unit-access-secret-unit-access-secret';
  process.env.JWT_REFRESH_SECRET = 'unit-refresh-secret-unit-refresh-secret';
  if (access === undefined) delete process.env.JWT_ACCESS_EXPIRES_IN;
  else process.env.JWT_ACCESS_EXPIRES_IN = access;
  if (refresh === undefined) delete process.env.JWT_REFRESH_EXPIRES_IN;
  else process.env.JWT_REFRESH_EXPIRES_IN = refresh;

  let capturedExpiresAt: Date | undefined;
  const refreshTokenCreate = jest.fn(async (args: any) => {
    capturedExpiresAt = args?.data?.expiresAt;
    return { id: 1 };
  });

  jest.doMock('../config/database', () => ({
    __esModule: true,
    default: {
      user: {
        findUnique: jest.fn(async () => ({
          id: 7,
          email: 'student@example.edu.ng',
          firstName: 'Ada',
          middleName: null,
          lastName: 'Obi',
          role: 'STUDENT',
          isSuperAdmin: false,
          matricNumber: '2024/0001',
          college: 'COL',
          department: 'DEP',
          program: 'PROG',
          level: '100',
          academicSession: '2025/2026',
          accountStatus: 'ACTIVE',
          mustChangePassword: false,
          lastLoginAt: null,
          createdAt: new Date(),
          updatedAt: new Date(),
          authVersion: 0,
        })),
      },
      refreshToken: { create: refreshTokenCreate },
      auditLog: { create: jest.fn(async () => ({})) },
    },
  }));

  jest.doMock('../services/permissionResolver', () => ({
    __esModule: true,
    resolveEffectivePermissionsForUser: jest.fn(async () => []),
  }));

  return {
    auth: require('../services/auth'),
    cookies: require('../utils/authCookies'),
    getCapturedExpiresAt: () => capturedExpiresAt,
  };
}

describe('F1 — one parsed session-lifetime value drives every derived lifetime', () => {
  afterEach(() => {
    process.env.JWT_SECRET = ORIGINAL_ENV.JWT_SECRET;
    process.env.JWT_REFRESH_SECRET = ORIGINAL_ENV.JWT_REFRESH_SECRET;
    if (ORIGINAL_ENV.JWT_ACCESS_EXPIRES_IN === undefined) delete process.env.JWT_ACCESS_EXPIRES_IN;
    else process.env.JWT_ACCESS_EXPIRES_IN = ORIGINAL_ENV.JWT_ACCESS_EXPIRES_IN;
    if (ORIGINAL_ENV.JWT_REFRESH_EXPIRES_IN === undefined) delete process.env.JWT_REFRESH_EXPIRES_IN;
    else process.env.JWT_REFRESH_EXPIRES_IN = ORIGINAL_ENV.JWT_REFRESH_EXPIRES_IN;
  });

  it('env override "33s"/"2d" drives JWT exp, DB expiresAt, cookie maxAge and expiresInMs consistently', async () => {
    const ACCESS_MS = 33_000;
    const REFRESH_MS = 2 * 24 * 60 * 60 * 1000; // 172_800_000

    const { auth, cookies, getCapturedExpiresAt } = loadModules('33s', '2d');

    // The parsed source of truth itself.
    expect(auth.SessionTiming.ACCESS_EXPIRES_MS).toBe(ACCESS_MS);
    expect(auth.SessionTiming.REFRESH_EXPIRES_MS).toBe(REFRESH_MS);

    const before = Date.now();
    const result = await auth.AuthService.issueVerifiedSession(7);
    const after = Date.now();

    // (5) API metadata lifetime.
    expect(result.expiresInMs).toBe(ACCESS_MS);

    // (1) access JWT lifetime.
    const access = jwt.decode(result.accessToken) as any;
    expect(access.type).toBe('access');
    expect(access.exp - access.iat).toBe(ACCESS_MS / 1000);

    // (2) refresh JWT lifetime.
    const refresh = jwt.decode(result.refreshToken) as any;
    expect(refresh.type).toBe('refresh');
    expect(refresh.exp - refresh.iat).toBe(REFRESH_MS / 1000);

    // (3) refresh-token DB row lifetime.
    const dbExpiresAt = getCapturedExpiresAt();
    expect(dbExpiresAt).toBeInstanceOf(Date);
    const dbDelta = (dbExpiresAt as Date).getTime() - before;
    expect(dbDelta).toBeGreaterThanOrEqual(REFRESH_MS);
    expect(dbDelta).toBeLessThanOrEqual(REFRESH_MS + (after - before) + 1_000);

    // (4) refresh cookie lifetime.
    expect(cookies.refreshCookieOptions().maxAge).toBe(REFRESH_MS);
  });

  it('built-in defaults (no env override) resolve to 15m / 7d everywhere', async () => {
    const ACCESS_MS = 15 * 60 * 1000; // 900_000
    const REFRESH_MS = 7 * 24 * 60 * 60 * 1000; // 604_800_000

    const { auth, cookies } = loadModules(undefined, undefined);

    expect(auth.SessionTiming.ACCESS_EXPIRES_MS).toBe(ACCESS_MS);
    expect(auth.SessionTiming.REFRESH_EXPIRES_MS).toBe(REFRESH_MS);

    const result = await auth.AuthService.issueVerifiedSession(7);
    expect(result.expiresInMs).toBe(ACCESS_MS);

    const access = jwt.decode(result.accessToken) as any;
    expect(access.exp - access.iat).toBe(900);
    const refresh = jwt.decode(result.refreshToken) as any;
    expect(refresh.exp - refresh.iat).toBe(604_800);

    expect(cookies.refreshCookieOptions().maxAge).toBe(REFRESH_MS);
  });

  it('an invalid duration fails fast at module load — no silent fallback to a stale lifetime', () => {
    jest.resetModules();
    process.env.JWT_SECRET = 'unit-access-secret-unit-access-secret';
    process.env.JWT_REFRESH_SECRET = 'unit-refresh-secret-unit-refresh-secret';
    process.env.JWT_ACCESS_EXPIRES_IN = 'fifteen-minutes';
    delete process.env.JWT_REFRESH_EXPIRES_IN;

    expect(() => require('../services/auth')).toThrow(/JWT_ACCESS_EXPIRES_IN/);
  });
});
