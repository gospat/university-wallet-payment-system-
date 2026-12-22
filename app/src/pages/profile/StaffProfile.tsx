import React, { useEffect, useMemo, useState } from 'react';
import { useLocation } from 'react-router-dom';
import PortalShell from '../../components/PortalShell';
import { useAuth } from '../../context/AuthContext';
import { i18n } from '../../i18n/en';
import api from '../../services/api';
import {
  UserCircle2,
  KeyRound,
  Mail,
  ShieldCheck,
  Clock,
  CalendarClock,
} from 'lucide-react';
import PasswordInput, { scorePassword } from '../../components/ui/PasswordInput';
import MfaEnrollmentPanel from '../../components/security/MfaEnrollmentPanel';
import {
  PageHeader,
  Card,
  CardHeader,
  CardTitle,
  CardBody,
  Badge,
  Alert,
  Button,
  Spinner,
} from '../../components/ui';
import type { BadgeTone } from '../../components/ui';

/**
 * Shared self-service "My Profile" page for the STAFF portals (ADMIN + BURSARY).
 * ---------------------------------------------------------------------------
 * Reuses the existing student-profile pattern (app/src/pages/student/Profile.tsx)
 * and the existing authenticated backend surface:
 *   • GET   /auth/me              — current authenticated user (read-only display)
 *   • PATCH /auth/change-password — self-service password change
 *
 * SECURITY — the page is deliberately "self only":
 *   • The role and the displayed record are derived from `useAuth()` and from
 *     GET /auth/me, which resolves the user FROM THE BEARER TOKEN. No `userId`
 *     is ever accepted from the browser, so a BURSARY (or ADMIN) user can only
 *     ever read and change their OWN account.
 *   • Role, account status and permissions are displayed read-only and cannot be
 *     edited here — those are administrator-managed.
 *   • Nothing sensitive is rendered: no password hash, no tokens, no refresh
 *     tokens, no internal permission IDs.
 *
 * This is a PERSONAL ACCOUNT capability, not an operational RBAC capability:
 * it requires no permission on the backend and no permission guard is applied
 * to /admin/profile or /bursary/profile. Any authenticated ADMIN/BURSARY
 * session — including one whose permission set is empty (`permissions: []`) —
 * may open it, view its own details and change its own password.
 */

type StaffRole = 'ADMIN' | 'BURSARY';

/** Safe subset of the authenticated user returned by GET /auth/me (safeUserSelect). */
type StaffUser = {
  id?: number;
  email?: string;
  firstName?: string;
  middleName?: string | null;
  lastName?: string;
  phoneNumber?: string | null;
  role?: string;
  accountStatus?: string | null;
  lastLoginAt?: string | null;
  createdAt?: string | null;
  updatedAt?: string | null;
};

const ROLE_FRIENDLY: Record<string, string> = {
  ADMIN: 'Administrator',
  BURSARY: 'Bursary',
};

const ACCOUNT_STATUS_TONE: Record<string, BadgeTone> = {
  ACTIVE: 'success',
  SUSPENDED: 'warning',
  GRADUATED: 'info',
  WITHDRAWN: 'neutral',
};

const formatDateTime = (value?: string | null): string => {
  if (!value) return '—';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
};

const titleCaseStatus = (status: string): string =>
  status ? status.charAt(0).toUpperCase() + status.slice(1).toLowerCase() : '—';

const StaffProfile: React.FC = () => {
  const { user, logout } = useAuth();
  const location = useLocation();

  const role: StaffRole = user?.role === 'BURSARY' ? 'BURSARY' : 'ADMIN';
  const brand =
    role === 'ADMIN'
      ? i18n.portals.admin.dashboardBrand
      : i18n.portals.bursary.dashboardBrand;

  const userText = useMemo(() => {
    const base =
      `${user?.firstName ?? ''} ${user?.lastName ?? ''}`.trim() || user?.email || 'Staff';
    return role === 'ADMIN' ? i18n.portals.admin.dashboardGreeting(base) : `Bursary: ${base}`;
  }, [role, user]);

  // ---------------------------------------------------------------------------
  // Account information — read from the AUTHENTICATED current-user endpoint.
  // /auth/me takes NO identifier: it resolves the target from the session token.
  // ---------------------------------------------------------------------------
  const [profile, setProfile] = useState<StaffUser | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await api.get('/auth/me');
        const data = res?.data?.data?.user ?? res?.data?.user ?? null;
        if (!cancelled) setProfile(data);
      } catch (err: any) {
        if (!cancelled) {
          const msg = err?.response?.data?.message || err?.message;
          setLoadError(typeof msg === 'string' ? msg : 'Unable to load your account details.');
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Fall back to the session user while /auth/me is in flight (or if it failed).
  const source: StaffUser = profile ?? (user as StaffUser | null) ?? {};

  const fullName = useMemo(() => {
    const parts = [source.firstName, source.middleName, source.lastName].filter(Boolean);
    return parts.join(' ').trim() || '—';
  }, [source.firstName, source.middleName, source.lastName]);

  const roleKey = String(source.role ?? role).toUpperCase();
  const roleFriendly = ROLE_FRIENDLY[roleKey] ?? roleKey;
  const accountStatus = String(source.accountStatus ?? '').toUpperCase();
  const initials =
    `${source.firstName?.[0] ?? ''}${source.lastName?.[0] ?? ''}`.toUpperCase() ||
    (source.email?.[0] ?? 'S').toUpperCase();

  // Exactly the fields required for the profile — nothing sensitive or internal.
  const accountRows: Array<{ label: string; value: React.ReactNode }> = [
    { label: 'Full Name', value: fullName },
    { label: 'First Name', value: source.firstName || '—' },
    ...(source.middleName ? [{ label: 'Middle Name', value: source.middleName }] : []),
    { label: 'Last Name', value: source.lastName || '—' },
    { label: 'Email Address', value: source.email || '—' },
    { label: 'Role', value: roleFriendly },
    {
      label: 'Account Status',
      value: (
        <Badge tone={ACCOUNT_STATUS_TONE[accountStatus] ?? 'neutral'}>
          {titleCaseStatus(accountStatus)}
        </Badge>
      ),
    },
    { label: 'Last Login', value: source.lastLoginAt ? formatDateTime(source.lastLoginAt) : 'Never' },
    { label: 'Account Created', value: formatDateTime(source.createdAt) },
    { label: 'Last Account Update', value: formatDateTime(source.updatedAt) },
  ];

  // ---------------------------------------------------------------------------
  // Self-service password change — the EXISTING authenticated endpoint.
  // ---------------------------------------------------------------------------
  const [currentPw, setCurrentPw] = useState('');
  const [newPw, setNewPw] = useState('');
  const [confirmPw, setConfirmPw] = useState('');
  const [changing, setChanging] = useState(false);
  const [pwFeedback, setPwFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const newStrength = scorePassword(newPw);

  const onChangePassword = async () => {
    setPwFeedback(null);

    if (!currentPw) {
      setPwFeedback({ type: 'err', text: 'Please enter your current password.' });
      return;
    }
    if (newPw.length < 8) {
      setPwFeedback({ type: 'err', text: 'New password must be at least 8 characters.' });
      return;
    }
    if (newPw === currentPw) {
      setPwFeedback({ type: 'err', text: 'New password must differ from your current password.' });
      return;
    }
    if (newPw !== confirmPw) {
      setPwFeedback({ type: 'err', text: 'New password and confirmation do not match.' });
      return;
    }

    setChanging(true);
    try {
      await api.patch('/auth/change-password', {
        currentPassword: currentPw,
        newPassword: newPw,
      });
      setCurrentPw('');
      setNewPw('');
      setConfirmPw('');
      setPwFeedback({ type: 'ok', text: 'Password changed successfully.' });
    } catch (err: any) {
      const msg = err?.response?.data?.message || err?.message;
      setPwFeedback({
        type: 'err',
        text: typeof msg === 'string' ? msg : 'Unable to change your password.',
      });
    } finally {
      setChanging(false);
    }
  };

  return (
    <PortalShell
      role={role}
      activePath={location.pathname}
      brand={brand}
      userText={userText}
      userEmail={user?.email}
      onLogout={logout}
      userPermissions={user?.permissions as string[] | undefined}
      navCounters={{}}
      showGlobalSearch
    >
      <div className="w-full space-y-6">
        <PageHeader
          title={
            <span className="inline-flex items-center gap-2">
              <UserCircle2
                className={`h-6 w-6 ${role === 'BURSARY' ? 'text-gold-600' : 'text-ink-700'}`}
                aria-hidden="true"
              />
              My Profile
            </span>
          }
        />

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <div className="lg:col-span-2 space-y-6">
            {/* ---------------- Account Information (read-only) ---------------- */}
            <Card>
              <CardHeader>
                <CardTitle>
                  <span className="inline-flex items-center gap-2">
                    <Mail className="h-5 w-5 text-brand-600" aria-hidden="true" /> Account Information
                  </span>
                </CardTitle>
              </CardHeader>
              <CardBody>
                {loading ? (
                  <div className="flex h-32 items-center justify-center gap-2 text-ink-400">
                    <Spinner /> Loading your account…
                  </div>
                ) : (
                  <>
                    {loadError && (
                      <Alert tone="warning" className="mb-4">
                        {loadError}
                      </Alert>
                    )}
                    <dl className="grid grid-cols-1 gap-3 md:grid-cols-2">
                      {accountRows.map((row) => (
                        <div
                          key={row.label}
                          className="rounded-control border border-line-100 bg-surface-muted px-3 py-2"
                        >
                          <dt className="text-caption font-semibold uppercase tracking-wider text-ink-500">
                            {row.label}
                          </dt>
                          <dd className="mt-0.5 truncate font-medium text-ink-900">{row.value}</dd>
                        </div>
                      ))}
                    </dl>
                    <Alert tone="info" className="mt-4">
                      Your role, account status and permissions are managed by an administrator and
                      cannot be changed from this page.
                    </Alert>
                  </>
                )}
              </CardBody>
            </Card>

            {/* ------------------------- Change Password ------------------------ */}
            <Card>
              <CardHeader>
                <CardTitle>
                  <span className="inline-flex items-center gap-2">
                    <KeyRound className="h-5 w-5 text-brand-600" aria-hidden="true" /> Change Password
                  </span>
                </CardTitle>
              </CardHeader>
              <CardBody>
                <p className="mb-5 text-body-sm text-ink-500">
                  You must confirm your current password before setting a new one.
                </p>

                <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
                  <PasswordInput
                    label="Current Password"
                    value={currentPw}
                    onChange={(e) => setCurrentPw(e.target.value)}
                    autoComplete="current-password"
                    inputClassName="px-3 py-2"
                  />
                  <PasswordInput
                    label="New Password"
                    value={newPw}
                    onChange={(e) => setNewPw(e.target.value)}
                    autoComplete="new-password"
                    strength={newStrength.level}
                    showStrengthBar
                    strengthHint={newStrength.hint ?? null}
                    inputClassName="px-3 py-2"
                  />
                  <PasswordInput
                    label="Confirm New Password"
                    value={confirmPw}
                    onChange={(e) => setConfirmPw(e.target.value)}
                    autoComplete="new-password"
                    matchOk={!!confirmPw && confirmPw === newPw}
                    mismatch={!!confirmPw && confirmPw !== newPw}
                    strengthHint={
                      confirmPw ? (confirmPw === newPw ? undefined : 'Passwords do not match.') : null
                    }
                    inputClassName="px-3 py-2"
                  />
                </div>

                <div className="mt-5 flex flex-wrap items-center gap-3">
                  <Button
                    accent="navy"
                    onClick={onChangePassword}
                    disabled={changing || (!!confirmPw && confirmPw !== newPw)}
                    loading={changing}
                    leadingIcon={<KeyRound className="h-4 w-4" />}
                  >
                    {changing ? 'Updating…' : 'Update Password'}
                  </Button>
                </div>
                {pwFeedback && (
                  <Alert tone={pwFeedback.type === 'ok' ? 'success' : 'danger'} className="mt-3">
                    {pwFeedback.text}
                  </Alert>
                )}
              </CardBody>
            </Card>

            {/* --------------------- Two-Factor Authentication ------------------- */}
            <MfaEnrollmentPanel />
          </div>

          {/* ------------------------------ Summary ------------------------------ */}
          <aside className="space-y-6">
            <Card>
              <CardBody>
                <div className="flex items-center gap-3">
                  <div
                    className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-full text-sm font-bold ${
                      role === 'BURSARY' ? 'bg-gold-50 text-gold-600' : 'bg-line-100 text-ink-700'
                    }`}
                  >
                    {initials}
                  </div>
                  <div className="min-w-0">
                    <div className="truncate text-base font-bold text-ink-900">{fullName}</div>
                    <div className="truncate text-caption text-ink-500">
                      {source.email || user?.email || '—'}
                    </div>
                  </div>
                </div>

                <div className="mt-4 flex flex-wrap gap-2">
                  <span className="inline-flex items-center gap-1.5 rounded-badge border border-line-200 bg-surface-muted px-2.5 py-1 text-badge font-semibold text-ink-700">
                    <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" /> {roleFriendly}
                  </span>
                  <Badge tone={ACCOUNT_STATUS_TONE[accountStatus] ?? 'neutral'}>
                    {titleCaseStatus(accountStatus)}
                  </Badge>
                </div>

                <dl className="mt-5 space-y-3 text-sm">
                  <div className="flex items-center justify-between gap-3">
                    <dt className="inline-flex items-center gap-1.5 text-ink-500">
                      <Clock className="h-3.5 w-3.5" aria-hidden="true" /> Last Login
                    </dt>
                    <dd className="text-right font-medium text-ink-900">
                      {source.lastLoginAt ? formatDateTime(source.lastLoginAt) : 'Never'}
                    </dd>
                  </div>
                  <div className="flex items-center justify-between gap-3">
                    <dt className="inline-flex items-center gap-1.5 text-ink-500">
                      <CalendarClock className="h-3.5 w-3.5" aria-hidden="true" /> Created
                    </dt>
                    <dd className="text-right font-medium text-ink-900">
                      {formatDateTime(source.createdAt)}
                    </dd>
                  </div>
                  <div className="flex items-center justify-between gap-3">
                    <dt className="inline-flex items-center gap-1.5 text-ink-500">
                      <CalendarClock className="h-3.5 w-3.5" aria-hidden="true" /> Updated
                    </dt>
                    <dd className="text-right font-medium text-ink-900">
                      {formatDateTime(source.updatedAt)}
                    </dd>
                  </div>
                </dl>
              </CardBody>
            </Card>

            <Card padded>
              <div className="flex items-start gap-3">
                <ShieldCheck className="h-5 w-5 shrink-0 text-brand-600" aria-hidden="true" />
                <div className="text-body-sm">
                  <p className="font-semibold text-ink-900">Account security</p>
                  <p className="mt-1 text-ink-600">
                    This page always shows your own account — it is linked to your signed-in session
                    and cannot be used to view or edit another user. Contact an administrator if any
                    detail is incorrect.
                  </p>
                </div>
              </div>
            </Card>
          </aside>
        </div>
      </div>
    </PortalShell>
  );
};

export default StaffProfile;
