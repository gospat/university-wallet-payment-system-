import express from 'express';
import rateLimit from 'express-rate-limit';
import { buildBoundedRateLimitStore } from '../utils/rateLimitStore';
import {
  login,
  refresh,
  logout,
  logoutAll,
  me,
  changePassword,
  forgotPassword,
  resetPassword,
  mfaChallenge,
  mfaSetup,
  mfaEnable,
  mfaDisable,
  mfaStatus,
  mfaRegenerateRecoveryCodes,
} from '../controllers/auth';
import { z } from 'zod';
import { validateBody } from '../middlewares/validate';
import { protectSelfService } from '../middlewares/auth';
import { csrfOriginGuard } from '../middlewares/csrfOrigin';
import { reqIp } from '../utils/http';
import { Role } from '@prisma/client';

const router = express.Router();

const loginSchema = z.object({
  identifier: z.preprocess(
    (v) => (typeof v === 'string' ? v.trim() : String(v ?? '').trim()),
    z.string().min(1, 'Email or matric number is required').max(255),
  ),
  password: z.string().min(1).max(128).trim(),
  audience: z.enum([Role.ADMIN, Role.BURSARY, Role.STUDENT]).optional(),
}).strict();

const forgotPasswordSchema = z.object({
  email: z.string().trim().max(255).email(),
});

const forgotLimiterByEmail = rateLimit({
  // SECURITY (finding #7): shared Redis when available, strictly-bounded local
  // fallback on a Redis outage, FAIL CLOSED if that fallback itself errors.
  store: buildBoundedRateLimitStore('rl:forgot-email:'),
  windowMs: 15 * 60 * 1000,
  max: 3,
  standardHeaders: true,
  legacyHeaders: false,
  passOnStoreError: false,
  keyGenerator: (req) => {
    const e = String((req as any).body?.email || 'unknown').trim().toLowerCase();
    return `forgot-by-email:${e}`;
  },
  skipFailedRequests: false,
  skipSuccessfulRequests: false,
  message: { status: 'fail', message: 'Too many password reset requests for this email. Please try again in 15 minutes.' },
});

const forgotLimiterByIp = rateLimit({
  store: buildBoundedRateLimitStore('rl:forgot-ip:'),
  windowMs: 60 * 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  passOnStoreError: false,
  keyGenerator: (req) => `forgot-by-ip:${reqIp(req as any) || 'anon'}`,
  skipFailedRequests: false,
  skipSuccessfulRequests: false,
  message: { status: 'fail', message: 'Too many password reset requests from this IP. Please try again in an hour.' },
});

// The reset token is a signed, 15-minute, single-use JWT with a 128-bit random
// id, so guessing one is infeasible — but an unlimited endpoint is still a free
// oracle for replay/DoS attempts. Throttle the redemption surface per IP.
const resetLimiterByIp = rateLimit({
  store: buildBoundedRateLimitStore('rl:reset-ip:'),
  windowMs: 60 * 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  passOnStoreError: false,
  keyGenerator: (req) => `reset-by-ip:${reqIp(req as any) || 'anon'}`,
  message: { status: 'fail', message: 'Too many password reset attempts from this IP. Please try again in an hour.' },
});

// Second-factor challenge redemption is a credential-verification surface: a
// signed, single-use, 5-minute challenge token PLUS a short numeric / recovery
// code. Throttle per IP to blunt code-guessing and replay floods.
const mfaChallengeLimiterByIp = rateLimit({
  store: buildBoundedRateLimitStore('rl:mfa-challenge:'),
  windowMs: 15 * 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  passOnStoreError: false,
  keyGenerator: (req) => `mfa-challenge-by-ip:${reqIp(req as any) || 'anon'}`,
  message: { status: 'fail', message: 'Too many authentication attempts from this IP. Please try again later.' },
});

// ---------------------------------------------------------------------------
// PUBLIC SELF-SIGNUP — REMOVED (§ requirement 2)
// ---------------------------------------------------------------------------
// Anonymous account creation is not permitted. The endpoint is answered with a
// plain 404 (never 403/410) so it reveals nothing about prior state and cannot
// be used for account enumeration. Accounts are created only by authorised
// administrators through the admin / student-import surface.
router.post('/signup', (_req, res) => {
  res.status(404).json({ status: 'fail', message: 'Not found.' });
});

router.post('/login', validateBody(loginSchema), login);
// Cookie-based refresh → defence-in-depth CSRF origin check.
router.post('/refresh', csrfOriginGuard, ...(refresh as any[]));
router.post('/forgot-password', forgotLimiterByIp, forgotLimiterByEmail, validateBody(forgotPasswordSchema), forgotPassword);
router.post('/reset-password', resetLimiterByIp, ...(resetPassword as any[]));
// Complete a TOTP MFA challenge: PUBLIC, authorised solely by a short-lived,
// single-use challenge token (never a session). No refresh cookie is set until
// the second factor is verified.
router.post('/mfa/challenge', mfaChallengeLimiterByIp, ...(mfaChallenge as any[]));

// ---------------------------------------------------------------------------
// SELF-SERVICE SURFACE — `protectSelfService`, NOT `protect`.
// ---------------------------------------------------------------------------
// A student still holding the predictable bootstrap credential is in a
// restricted first-login state. `protect()` blocks that state with 403
// PASSWORD_CHANGE_REQUIRED, so only this minimal surface (identity, password
// change, logout) is mounted behind the authentication-only middleware. Every
// other authenticated route in the application stays behind `protect()`.
router.use(protectSelfService);
router.get('/me', me);
// Cookie-based logout → defence-in-depth CSRF origin check.
router.post('/logout', csrfOriginGuard, ...(logout as any[]));
router.post('/logout-all', logoutAll);
router.patch('/change-password', ...(changePassword as any[]));

// MFA self-service (authentication only) — reachable by a staff account that is
// REQUIRED to enrol but has not yet done so (protect() would 403 it).
router.get('/mfa/status', mfaStatus);
router.post('/mfa/setup', mfaSetup);
router.post('/mfa/enable', ...(mfaEnable as any[]));
router.post('/mfa/disable', ...(mfaDisable as any[]));
router.post('/mfa/recovery-codes/regenerate', ...(mfaRegenerateRecoveryCodes as any[]));

export default router;
