import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Ban, Key, Lock, Pencil, Plus, Search, ShieldCheck, SlidersHorizontal, Trash2, UserCog, X } from 'lucide-react';
import PortalShell from '../../components/PortalShell';
import ConfirmAction from '../../components/ConfirmAction';
import Modal from '../../components/Modal';
import { useAuth } from '../../context/AuthContext';
import {
  usersApi,
  permissionsApi,
  UserOut,
  UserAccessOut,
  UpdateUserAccessInput,
  AccessMode,
  PermissionOut,
  CreateUserInput,
  UpdateUserInput,
  ResetPasswordInput,
} from '../../services/adminApi';
import { navCounters, NavCounters } from '../../services/api';
import { i18n } from '../../i18n/en';
import {
  Alert,
  Badge,
  Button,
  Card,
  CardBody,
  Drawer,
  DropdownMenu,
  EmptyState,
  ErrorState,
  Field,
  Input,
  PageHeader,
  Select,
  Spinner,
  Table,
  TableSkeleton,
  TableWrap,
  TBody,
  TD,
  TH,
  THead,
  TR,
  useToast,
} from '../../components/ui';
import type { BadgeTone, MenuItem } from '../../components/ui';
import { cn } from '../../lib/cn';

type AlertState = {
  isOpen: boolean;
  title: string;
  message: string;
  type: 'error' | 'success' | 'info';
};

const ROLE_OPTIONS: Array<'ADMIN' | 'BURSARY'> = ['ADMIN', 'BURSARY'];

const PASSWORD_CHARSET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789!@#$%^&*';

const generateStrongPassword = (length = 16): string => {
  const chars = PASSWORD_CHARSET;
  let result = '';
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const array = new Uint32Array(length);
    crypto.getRandomValues(array);
    for (let i = 0; i < length; i++) {
      result += chars[array[i] % chars.length];
    }
  } else {
    for (let i = 0; i < length; i++) {
      result += chars[Math.floor(Math.random() * chars.length)];
    }
  }
  return result;
};

const ROLE_TONE: Record<string, BadgeTone> = {
  ADMIN: 'brand',
  BURSARY: 'success',
  STUDENT: 'neutral',
};

const RoleBadge: React.FC<{ role: 'ADMIN' | 'BURSARY' | 'STUDENT' }> = ({ role }) => (
  <Badge tone={ROLE_TONE[role] ?? 'neutral'}>{role}</Badge>
);

const ACCOUNT_STATUS_TONE: Record<UserOut['accountStatus'], BadgeTone> = {
  ACTIVE: 'success',
  SUSPENDED: 'danger',
  GRADUATED: 'neutral',
  WITHDRAWN: 'warning',
};

const AccountStatusBadge: React.FC<{ status: UserOut['accountStatus'] }> = ({ status }) => (
  <Badge tone={ACCOUNT_STATUS_TONE[status] ?? 'neutral'} dot>
    {status}
  </Badge>
);

type ConfirmState = {
  isOpen: boolean;
  title: string;
  description: string;
  resourceLabel: string;
  onConfirm: (payload: { reason?: string }) => Promise<void> | void;
  loading: boolean;
};

type UserFormState = {
  firstName: string;
  middleName: string;
  lastName: string;
  email: string;
  password: string;
  role: 'ADMIN' | 'BURSARY';
  phoneNumber: string;
};

// ---------------------------------------------------------------------------
// Access column + Manage Access (individual permissions / super-admin)
// ---------------------------------------------------------------------------

// Display order for known categories from the canonical backend catalogue.
// Categories not listed are appended alphabetically — the list is intentionally
// open so a new backend category appears without a frontend change.
const CATEGORY_ORDER: string[] = [
  'Dashboard', 'Students', 'Fees', 'Payments', 'Direct Billing', 'Receipts',
  'Academic Structure', 'Reconciliation', 'Reports', 'Admin',
];

const buildCategoryList = (perms: Array<{ category?: string | null }>): string[] => {
  const present = Array.from(new Set(perms.map((p) => p.category || 'Other')));
  const known = CATEGORY_ORDER.filter((c) => present.includes(c));
  const extra = present.filter((c) => !CATEGORY_ORDER.includes(c)).sort();
  return [...known, ...extra];
};

const groupByCategory = <T extends { category?: string | null }>(perms: T[]): Map<string, T[]> => {
  const map = new Map<string, T[]>();
  perms.forEach((p) => {
    const cat = p.category || 'Other';
    if (!map.has(cat)) map.set(cat, []);
    map.get(cat)!.push(p);
  });
  return map;
};

/** Human-readable summary of a user's access, used in the Access column. */
const accessBadgeLabel = (u: UserOut): string => {
  if (u.isSuperAdmin) return 'Super Admin';
  if (u.accessMode === 'CUSTOM') {
    const x = u.effectivePermissionCount ?? 0;
    const y = u.rolePermissionCount ?? 0;
    return `Custom · ${x} of ${y}`;
  }
  if (u.role === 'ADMIN') return 'Inherits Admin Role';
  if (u.role === 'BURSARY') return 'Inherits Bursary Role';
  return '—';
};

const AccessBadge: React.FC<{ user: UserOut }> = ({ user }) => {
  if (user.isSuperAdmin) {
    return (
      <Badge tone="brand">
        <Lock className="h-3 w-3" aria-hidden="true" /> Super Admin
      </Badge>
    );
  }
  if (user.accessMode === 'CUSTOM') {
    return <Badge tone="warning">{accessBadgeLabel(user)}</Badge>;
  }
  return <Badge tone="neutral">{accessBadgeLabel(user)}</Badge>;
};

/**
 * "Manage Access" modal — individual (per-user) permissions, deliberately kept
 * SEPARATE from the role baseline editor on the Roles page (contract §3 items 6
 * & 7). Shows the target's role, account status, access mode and permission
 * counts; lets a caller switch between Inherit Role Access and Custom Access and,
 * when CUSTOM, pick from ONLY the target role's available permissions grouped by
 * canonical backend category. ZERO selected permissions is a valid, saveable
 * configuration. Super-admin targets are shown as protected (no checkboxes).
 */
const ManageAccessModal: React.FC<{
  target: UserOut | null;
  viewerIsSuperAdmin: boolean;
  onClose: () => void;
  onSaved: (message: string) => void;
}> = ({ target, viewerIsSuperAdmin, onClose, onSaved }) => {
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [access, setAccess] = useState<UserAccessOut | null>(null);
  const [catalogue, setCatalogue] = useState<PermissionOut[]>([]);
  const [mode, setMode] = useState<AccessMode>('INHERIT');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [origSelected, setOrigSelected] = useState<Set<string>>(new Set());
  const [origMode, setOrigMode] = useState<AccessMode>('INHERIT');
  const [submitting, setSubmitting] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [superAdminBusy, setSuperAdminBusy] = useState(false);

  useEffect(() => {
    if (!target) return;
    let alive = true;
    setLoading(true);
    setLoadError(null);
    setAccess(null);
    setError(null);
    setConfirmOpen(false);
    Promise.all([
      usersApi.getAccess(target.id),
      permissionsApi.list().catch(() => [] as PermissionOut[]),
    ])
      .then(([acc, perms]) => {
        if (!alive) return;
        setAccess(acc);
        setCatalogue(perms);
        setMode(acc.accessMode);
        setOrigMode(acc.accessMode);
        // Restrict-only: an existing CUSTOM selection is only ever shown/kept
        // when it is WITHIN the target's current role maximum (rolePermissions).
        const roleKeys = new Set(acc.rolePermissions ?? []);
        const s = new Set((acc.selectedPermissions ?? []).filter((k) => roleKeys.has(k)));
        setSelected(s);
        setOrigSelected(new Set(s));
      })
      .catch((err: any) => {
        if (!alive) return;
        setLoadError(
          err?.response?.data?.error ?? err?.response?.data?.message ?? err?.message ?? i18n.errors.generic,
        );
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [target]);

  const isProtected = !!access?.isProtected || !!target?.isSuperAdmin;

  // The target's ROLE MAXIMUM is the AUTHORITATIVE allow-list for Custom Access
  // (contract §3 item 6; restrict-only). GET /admin/users/:id/access returns the
  // live `rolePermissions` baseline; the global catalogue only supplies display
  // metadata (name/category). Availability is NEVER derived from `adminOnly`,
  // `assignable`, or the catalogue alone — so a BURSARY target exposes exactly
  // its role baseline, and a normal ADMIN exactly ITS configured maximum.
  const availablePermissions = useMemo(() => {
    if (!access) return [] as PermissionOut[];
    const allowed = new Set(access.rolePermissions ?? []);
    return catalogue.filter((p) => allowed.has(p.key));
  }, [catalogue, access]);

  const categories = useMemo(() => buildCategoryList(availablePermissions), [availablePermissions]);
  const grouped = useMemo(() => groupByCategory(availablePermissions), [availablePermissions]);
  const availableKeys = useMemo(
    () => new Set(availablePermissions.map((p) => p.key)),
    [availablePermissions],
  );

  const toggleCategoryAll = (cat: string, checked: boolean) => {
    const keys = (grouped.get(cat) ?? []).map((p) => p.key);
    setSelected((prev) => {
      const next = new Set(prev);
      if (checked) keys.forEach((k) => next.add(k));
      else keys.forEach((k) => next.delete(k));
      return next;
    });
  };

  const togglePerm = (key: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const changes = useMemo(() => {
    const added: string[] = [];
    const removed: string[] = [];
    selected.forEach((k) => {
      if (!origSelected.has(k)) added.push(k);
    });
    origSelected.forEach((k) => {
      if (!selected.has(k)) removed.push(k);
    });
    const modeChanged = mode !== origMode;
    return { added, removed, hasChanges: modeChanged || added.length + removed.length > 0 };
  }, [selected, origSelected, mode, origMode]);

  const submit = async () => {
    if (!target || !access) return;
    setSubmitting(true);
    setError(null);
    try {
      // Only target-role-available keys are ever submitted. An EMPTY array is a
      // VALID explicit "zero permissions" configuration.
      const permissionKeys = Array.from(selected).filter((k) => availableKeys.has(k));
      const body: UpdateUserAccessInput =
        mode === 'CUSTOM'
          ? { accessMode: 'CUSTOM', permissionKeys }
          : { accessMode: 'INHERIT' };
      await usersApi.updateAccess(target.id, body);
      setConfirmOpen(false);
      onSaved(
        mode === 'CUSTOM'
          ? 'Individual access updated. The user must sign in again for the change to take effect.'
          : 'Access reset to inherit the role baseline. The user must sign in again for the change to take effect.',
      );
    } catch (err: any) {
      setError(
        err?.response?.data?.error ?? err?.response?.data?.message ?? err?.message ?? i18n.errors.generic,
      );
      setSubmitting(false);
    }
  };

  const setSuperAdmin = async (grant: boolean) => {
    if (!target) return;
    setSuperAdminBusy(true);
    setError(null);
    try {
      await usersApi.setSuperAdmin(target.id, grant);
      onSaved(grant ? 'Super administrator granted.' : 'Super administrator revoked.');
    } catch (err: any) {
      setError(
        err?.response?.data?.error ?? err?.response?.data?.message ?? err?.message ?? i18n.errors.generic,
      );
      setSuperAdminBusy(false);
    }
  };

  const name = target
    ? `${target.firstName} ${target.middleName ? target.middleName + ' ' : ''}${target.lastName}`.trim()
    : '';

  return (
    <Modal
      isOpen={!!target}
      onClose={() => !submitting && !superAdminBusy && onClose()}
      title={`Manage Access: ${name}`}
      size="lg"
      footer={
        isProtected ? (
          <Button variant="secondary" onClick={onClose}>
            Close
          </Button>
        ) : (
          <>
            <Button variant="secondary" onClick={onClose} disabled={submitting}>
              Cancel
            </Button>
            <Button
              onClick={() => setConfirmOpen(true)}
              disabled={submitting || loading || !!loadError || !changes.hasChanges}
              title={!changes.hasChanges ? 'Make a change to enable saving' : ''}
              loading={submitting}
            >
              {submitting ? 'Saving…' : 'Review & Save'}
            </Button>
          </>
        )
      }
    >
      {loading && (
        <div className="flex items-center justify-center gap-3 py-10 text-body-sm text-ink-500">
          <Spinner /> Loading access…
        </div>
      )}

      {!loading && loadError && (
        <ErrorState title="Failed to load access" description={loadError} />
      )}

      {!loading && !loadError && access && (
        <div className="space-y-5">
          {/* Target summary */}
          <Card>
            <CardBody className="grid grid-cols-1 gap-x-6 gap-y-3 text-body-sm sm:grid-cols-2">
              <div>
                <div className="text-caption uppercase tracking-wide text-ink-500">Full Name</div>
                <div className="font-semibold text-ink-900">{name}</div>
              </div>
              <div>
                <div className="text-caption uppercase tracking-wide text-ink-500">Email</div>
                <div className="break-all text-ink-700">{access.user.email}</div>
              </div>
              <div>
                <div className="text-caption uppercase tracking-wide text-ink-500">Role</div>
                <div className="text-ink-700">{access.user.role}</div>
              </div>
              <div>
                <div className="text-caption uppercase tracking-wide text-ink-500">Account Status</div>
                <AccountStatusBadge status={access.user.accountStatus} />
              </div>
              <div>
                <div className="text-caption uppercase tracking-wide text-ink-500">Access Mode</div>
                <div className="text-ink-700">
                  {access.accessMode === 'CUSTOM' ? 'Custom Access' : 'Inherits Role Access'}
                </div>
              </div>
              <div>
                <div className="text-caption uppercase tracking-wide text-ink-500">Effective Permissions</div>
                <div className="text-ink-700">
                  {access.effectivePermissionCount} of {access.rolePermissionCount} (role maximum)
                </div>
              </div>
            </CardBody>
          </Card>

          {isProtected ? (
            <Alert
              tone="info"
              title="Protected Super Administrator"
              icon={<ShieldCheck className="h-4.5 w-4.5" aria-hidden="true" />}
            >
              <p>
                This account has protected full-system access and is not restricted by role or
                individual permission settings.
              </p>
              {viewerIsSuperAdmin && (
                <Button
                  variant="destructive"
                  size="sm"
                  className="mt-3"
                  loading={superAdminBusy}
                  leadingIcon={<UserCog className="h-3.5 w-3.5" aria-hidden="true" />}
                  onClick={() => setSuperAdmin(false)}
                >
                  Revoke Super Admin
                </Button>
              )}
            </Alert>
          ) : (
            <>
              <fieldset className="space-y-3">
                <legend className="text-section text-ink-900">Access Mode</legend>
                <label className="flex cursor-pointer items-start gap-3 rounded-card border border-line-200 p-3 transition-colors duration-[var(--dur-micro)] hover:bg-surface-muted">
                  <input
                    type="radio"
                    name="access-mode"
                    value="INHERIT"
                    checked={mode === 'INHERIT'}
                    onChange={() => setMode('INHERIT')}
                    disabled={submitting}
                    className="mt-0.5 h-4 w-4 border-line-300 text-brand-600 focus:ring-brand-500"
                  />
                  <span className="text-body-sm">
                    <span className="font-medium text-ink-900">Inherit Role Access</span>
                    <span className="mt-0.5 block text-caption text-ink-500">
                      Hold the full {access.user.role} role baseline ({access.rolePermissionCount} permissions).
                    </span>
                  </span>
                </label>
                <label className="flex cursor-pointer items-start gap-3 rounded-card border border-line-200 p-3 transition-colors duration-[var(--dur-micro)] hover:bg-surface-muted">
                  <input
                    type="radio"
                    name="access-mode"
                    value="CUSTOM"
                    checked={mode === 'CUSTOM'}
                    onChange={() => setMode('CUSTOM')}
                    disabled={submitting}
                    className="mt-0.5 h-4 w-4 border-line-300 text-brand-600 focus:ring-brand-500"
                  />
                  <span className="text-body-sm">
                    <span className="font-medium text-ink-900">Custom Access</span>
                    <span className="mt-0.5 block text-caption text-ink-500">
                      Hold ONLY the permissions you select from the {access.user.role} role's available set.
                    </span>
                  </span>
                </label>
              </fieldset>

              {mode === 'CUSTOM' && (
                <div className="border-t border-line-100 pt-4">
                  <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
                    <div className="text-body-sm font-semibold text-ink-900">
                      Permissions ({selected.size}/{availablePermissions.length})
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => setSelected(new Set(availablePermissions.map((p) => p.key)))}
                        disabled={submitting}
                      >
                        Select All Available
                      </Button>
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => setSelected(new Set())}
                        disabled={submitting}
                      >
                        Clear All
                      </Button>
                    </div>
                  </div>

                  {availablePermissions.length === 0 ? (
                    <EmptyState
                      title="No permissions available"
                      description={`No permissions are available for the ${access.user.role} role.`}
                    />
                  ) : (
                    <div className="max-h-[45vh] space-y-3 overflow-y-auto pr-1">
                      {categories.map((cat) => {
                        const catPerms = grouped.get(cat) ?? [];
                        if (catPerms.length === 0) return null;
                        const catChecked = catPerms.every((p) => selected.has(p.key));
                        const catSome = catPerms.some((p) => selected.has(p.key));
                        return (
                          <div key={cat} className="overflow-hidden rounded-card border border-line-200">
                            <div className="flex items-center justify-between gap-3 bg-surface-muted px-4 py-2.5">
                              <label className="inline-flex cursor-pointer select-none items-center gap-2">
                                <input
                                  type="checkbox"
                                  checked={catChecked}
                                  ref={(el) => {
                                    if (el) el.indeterminate = !catChecked && catSome;
                                  }}
                                  onChange={(e) => toggleCategoryAll(cat, e.target.checked)}
                                  disabled={submitting}
                                  className="h-4 w-4 rounded border-line-300 text-brand-600 focus:ring-brand-500"
                                />
                                <span className="text-body-sm font-semibold text-ink-900">{cat}</span>
                              </label>
                              <Badge tone="neutral">
                                {catPerms.filter((p) => selected.has(p.key)).length}/{catPerms.length}
                              </Badge>
                            </div>
                            <div className="divide-y divide-line-100">
                              {catPerms.map((perm) => {
                                const isChecked = selected.has(perm.key);
                                const wasAdded = isChecked && !origSelected.has(perm.key);
                                const wasRemoved = !isChecked && origSelected.has(perm.key);
                                return (
                                  <label
                                    key={perm.key}
                                    className={cn(
                                      'flex cursor-pointer items-start gap-3 px-4 py-3 transition-colors duration-[var(--dur-micro)]',
                                      submitting && 'opacity-80',
                                      !submitting && !wasAdded && !wasRemoved && 'hover:bg-surface-muted',
                                      wasAdded && 'bg-success-soft',
                                      wasRemoved && 'bg-danger-soft',
                                    )}
                                  >
                                    <input
                                      type="checkbox"
                                      checked={isChecked}
                                      onChange={() => togglePerm(perm.key)}
                                      disabled={submitting}
                                      className="mt-0.5 h-4 w-4 shrink-0 rounded border-line-300 text-brand-600 focus:ring-brand-500"
                                    />
                                    <div className="min-w-0 flex-1">
                                      <div className="flex flex-wrap items-center gap-2">
                                        <span className="text-body-sm font-medium text-ink-900">{perm.name}</span>
                                        {wasAdded && <Badge tone="success">ADDED</Badge>}
                                        {wasRemoved && <Badge tone="danger">REMOVED</Badge>}
                                      </div>
                                      <code className="mt-0.5 inline-block rounded-control bg-line-100 px-1.5 py-0.5 font-mono text-caption text-ink-600">
                                        {perm.key}
                                      </code>
                                      {perm.description && (
                                        <p className="mt-1 text-caption text-ink-600">{perm.description}</p>
                                      )}
                                    </div>
                                  </label>
                                );
                              })}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {viewerIsSuperAdmin && access.user.role === 'ADMIN' && (
                <div className="border-t border-line-100 pt-4">
                  <Button
                    variant="secondary"
                    size="sm"
                    loading={superAdminBusy}
                    leadingIcon={<ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />}
                    onClick={() => setSuperAdmin(true)}
                  >
                    Grant Super Admin
                  </Button>
                  <p className="mt-1.5 text-caption text-ink-500">
                    Grants protected full-system access (Super-Admin only).
                  </p>
                </div>
              )}

              {error && <Alert tone="danger">{error}</Alert>}
            </>
          )}
        </div>
      )}

      {/* Confirmation step before applying individual access */}
      <Modal
        isOpen={confirmOpen}
        onClose={() => !submitting && setConfirmOpen(false)}
        title="Confirm access change"
        footer={
          <>
            <Button variant="secondary" onClick={() => setConfirmOpen(false)} disabled={submitting}>
              Back
            </Button>
            <Button onClick={submit} loading={submitting}>
              {submitting ? 'Saving…' : 'Confirm & Save'}
            </Button>
          </>
        }
      >
        <div className="space-y-3 text-body-sm text-ink-700">
          <p>
            You are about to update the individual access of{' '}
            <span className="font-semibold">{name}</span>.
          </p>
          <div className="space-y-1 rounded-card border border-line-100 bg-surface-muted p-3">
            <div>
              <span className="font-semibold">Access mode:</span>{' '}
              {mode === 'CUSTOM' ? 'Custom Access' : 'Inherit Role Access'}
            </div>
            {mode === 'CUSTOM' && (
              <>
                <div>
                  <span className="font-semibold">Permissions selected:</span> {selected.size}
                </div>
                <div className="text-caption text-ink-600">
                  Added: {changes.added.length} · Removed: {changes.removed.length}
                </div>
              </>
            )}
          </div>
          {error && <Alert tone="danger">{error}</Alert>}
        </div>
      </Modal>
    </Modal>
  );
};

const UsersPage: React.FC = () => {
  const { user, logout } = useAuth();
  const toast = useToast();
  const brand = i18n.portals.admin.dashboardBrand;
  const userText = i18n.portals.admin.dashboardGreeting(
    `${user?.firstName ?? ''} ${user?.lastName ?? ''}`.trim() || 'Admin'
  );

  const [rows, setRows] = useState<UserOut[]>([]);
  const [loading, setLoading] = useState(false);
  const [search, setSearch] = useState('');
  const [roleFilter, setRoleFilter] = useState<'' | 'ADMIN' | 'BURSARY'>('');
  const [accountStatusFilter, setAccountStatusFilter] = useState<'' | 'ACTIVE' | 'SUSPENDED'>('');
  const [page, setPage] = useState(1);
  const [pageSize] = useState(25);
  const [total, setTotal] = useState(0);
  const [navCounts, setNavCounts] = useState<NavCounters>({});
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [alert, setAlert] = useState<AlertState>({
    isOpen: false,
    title: '',
    message: '',
    type: 'error',
  });

  useEffect(() => {
    navCounters().then(setNavCounts).catch(() => setNavCounts({}));
  }, []);

  const [modal, setModal] = useState<{
    open: boolean;
    kind: 'create' | 'edit';
    initial?: UserOut;
  }>({ open: false, kind: 'create' });

  const [form, setForm] = useState<UserFormState>({
    firstName: '',
    middleName: '',
    lastName: '',
    email: '',
    password: '',
    role: 'ADMIN',
    phoneNumber: '',
  });

  const [submitting, setSubmitting] = useState(false);

  const [confirm, setConfirm] = useState<ConfirmState>({
    isOpen: false,
    title: '',
    description: '',
    resourceLabel: '',
    onConfirm: () => {},
    loading: false,
  });

  const [resetPwdModal, setResetPwdModal] = useState<{
    open: boolean;
    password: string;
  }>({ open: false, password: '' });

  // Individual access management (contract §3 item 6). The backend is authoritative
  // for whether the caller may change access; the flag below only controls UI affordances.
  const [manageAccessTarget, setManageAccessTarget] = useState<UserOut | null>(null);
  const viewerIsSuperAdmin = user?.role === 'ADMIN' && user?.isSuperAdmin === true;

  // Contract D6: a NORMAL ADMIN may not manage the individual access of an
  // ADMIN target (super-admin only). The backend enforces this authoritatively
  // with a 403; this only suppresses an affordance that could never succeed.
  const canManageAccessFor = (target: UserOut): boolean =>
    viewerIsSuperAdmin || target.role !== 'ADMIN';

  const abortRef = useRef<AbortController | null>(null);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true);
      try {
        const params: any = { page, pageSize };
        if (search.trim()) params.search = search.trim();
        if (roleFilter) params.role = roleFilter;
        if (accountStatusFilter) params.accountStatus = accountStatusFilter;
        const r = await usersApi.list(params);
        setRows(r.items);
        setTotal(r.total);
      } catch (err: any) {
        if (signal?.aborted) return;
        if (err?.code === 'ERR_CANCELED' || err?.name === 'CanceledError') return;
        setAlert({
          isOpen: true,
          title: 'Failed to load',
          message: err?.message ?? i18n.errors.generic,
          type: 'error',
        });
      } finally {
        setLoading(false);
      }
    },
    [page, pageSize, search, roleFilter, accountStatusFilter]
  );

  useEffect(() => {
    if (abortRef.current) abortRef.current.abort();
    abortRef.current = new AbortController();
    load(abortRef.current.signal);
    return () => {
      abortRef.current?.abort();
    };
  }, [load]);

  const openCreate = () => {
    setForm({
      firstName: '',
      middleName: '',
      lastName: '',
      email: '',
      password: generateStrongPassword(),
      role: 'ADMIN',
      phoneNumber: '',
    });
    setModal({ open: true, kind: 'create' });
  };

  const openEdit = (u: UserOut) => {
    setForm({
      firstName: u.firstName,
      middleName: u.middleName ?? '',
      lastName: u.lastName,
      email: u.email,
      password: '',
      role: (ROLE_OPTIONS.includes(u.role as any) ? u.role : 'ADMIN') as 'ADMIN' | 'BURSARY',
      phoneNumber: u.phoneNumber ?? '',
    });
    setModal({ open: true, kind: 'edit', initial: u });
  };

  const submitModal = async () => {
    if (!form.firstName.trim() || !form.lastName.trim() || !form.email.trim()) return;
    if (modal.kind === 'create' && !form.password.trim()) return;
    setSubmitting(true);
    try {
      if (modal.kind === 'create') {
        const payload: CreateUserInput = {
          firstName: form.firstName.trim(),
          middleName: form.middleName.trim() || null,
          lastName: form.lastName.trim(),
          email: form.email.trim(),
          password: form.password.trim(),
          role: form.role,
          phoneNumber: form.phoneNumber.trim() || null,
        };
        await usersApi.create(payload);
      } else if (modal.initial) {
        const payload: UpdateUserInput = {
          firstName: form.firstName.trim(),
          middleName: form.middleName.trim() || null,
          lastName: form.lastName.trim(),
          role: form.role,
          phoneNumber: form.phoneNumber.trim() || null,
        };
        await usersApi.update(modal.initial.id, payload);
      }
      setModal({ open: false, kind: 'create' });
      load();
    } catch (err: any) {
      if (err?.code === 'ERR_CANCELED' || err?.name === 'CanceledError') return;
      setAlert({
        isOpen: true,
        title: 'Failed to save',
        message: err?.message ?? i18n.errors.generic,
        type: 'error',
      });
    } finally {
      setSubmitting(false);
    }
  };

  const openResetPassword = (u: UserOut) => {
    setConfirm({
      isOpen: true,
      title: 'Reset Password',
      description: `Reset password for ${u.email}?`,
      resourceLabel: `User: ${u.firstName} ${u.lastName} (${u.email})`,
      loading: false,
      onConfirm: async () => {
        setConfirm((c) => ({ ...c, loading: true }));
        try {
          const newPwd = generateStrongPassword();
          const body: ResetPasswordInput = { newPassword: newPwd };
          await usersApi.resetPassword(u.id, body);
          setConfirm((c) => ({ ...c, isOpen: false, loading: false }));
          setResetPwdModal({ open: true, password: newPwd });
        } catch (err: any) {
          setConfirm((c) => ({ ...c, loading: false }));
          if (err?.code === 'ERR_CANCELED' || err?.name === 'CanceledError') return;
          throw err;
        }
      },
    });
  };

  const openToggleStatus = (u: UserOut) => {
    const isActive = u.accountStatus === 'ACTIVE';
    const title = isActive ? 'Suspend User' : 'Reactivate User';
    const description = isActive
      ? `Suspend user ${u.email}?`
      : `Reactivate suspended user ${u.email}?`;
    const actionLabel = isActive ? 'Suspend' : 'Reactivate';
    setConfirm({
      isOpen: true,
      title,
      description,
      resourceLabel: `User: ${u.firstName} ${u.lastName} (${u.email})`,
      loading: false,
      onConfirm: async () => {
        setConfirm((c) => ({ ...c, loading: true }));
        try {
          await usersApi.deactivate(u.id);
          setConfirm((c) => ({ ...c, isOpen: false, loading: false }));
          load();
        } catch (err: any) {
          setConfirm((c) => ({ ...c, loading: false }));
          if (err?.code === 'ERR_CANCELED' || err?.name === 'CanceledError') return;
          throw err;
        }
      },
    });
    void actionLabel;
  };

  const PROTECTED_UIDS = new Set<number>([1, 2, 48]);
  const openDeleteUser = (u: UserOut) => {
    if (PROTECTED_UIDS.has(u.id)) {
      setAlert({
        isOpen: true, title: 'Cannot delete protected account', type: 'error',
        message: `${u.email} is a protected bootstrap account and cannot be removed. Suspend instead.`,
      });
      return;
    }
    setConfirm({
      isOpen: true,
      title: 'Delete User (Permanent)',
      description: `Delete ${u.role} user ${u.email}? This cannot be undone. Sessions are invalidated immediately.`,
      resourceLabel: `User: ${u.firstName} ${u.lastName} (${u.email} · Role: ${u.role})`,
      loading: false,
      onConfirm: async () => {
        setConfirm((c) => ({ ...c, loading: true }));
        try {
          await usersApi.remove(u.id);
          setConfirm((c) => ({ ...c, isOpen: false, loading: false }));
          load();
        } catch (err: any) {
          setConfirm((c) => ({ ...c, loading: false }));
          if (err?.code === 'ERR_CANCELED' || err?.name === 'CanceledError') return;
          const msg =
            (err?.response?.data?.breakdown || []).length > 0
              ? `${err.response.data.error || 'Cannot delete'} — ${(err.response.data.breakdown as string[]).join(', ')}.`
              : (err?.response?.data?.error ?? err?.message ?? i18n.errors.generic);
          setAlert({ isOpen: true, title: 'Delete failed', type: 'error', message: String(msg).slice(0, 500) });
        }
      },
    });
  };

  const totalPages = Math.max(1, Math.ceil(total / pageSize));

  const activeFilterCount = (roleFilter ? 1 : 0) + (accountStatusFilter ? 1 : 0);
  const hasActiveSearchOrFilters = !!search.trim() || activeFilterCount > 0;

  const activeFilterChips: Array<{ key: 'role' | 'status'; label: string; value: string }> = [];
  if (roleFilter) activeFilterChips.push({ key: 'role', label: 'Role', value: roleFilter });
  if (accountStatusFilter) activeFilterChips.push({ key: 'status', label: 'Status', value: accountStatusFilter });

  const removeFilter = (key: 'role' | 'status') => {
    if (key === 'role') setRoleFilter('');
    if (key === 'status') setAccountStatusFilter('');
    setPage(1);
  };

  const clearFilters = () => {
    setRoleFilter('');
    setAccountStatusFilter('');
    setSearch('');
    setPage(1);
  };

  const userMenuItems = (u: UserOut): MenuItem[] => {
    const items: MenuItem[] = [];
    items.push({
      id: 'edit',
      label: 'Edit',
      icon: <Pencil className="h-4 w-4" aria-hidden="true" />,
      onClick: () => openEdit(u),
    });
    items.push({
      id: 'reset',
      label: 'Reset Password',
      icon: <Key className="h-4 w-4" aria-hidden="true" />,
      onClick: () => openResetPassword(u),
    });
    items.push({
      id: 'toggle',
      label: u.accountStatus === 'ACTIVE' ? 'Suspend' : 'Activate',
      icon: <Ban className="h-4 w-4" aria-hidden="true" />,
      danger: u.accountStatus === 'ACTIVE',
      onClick: () => openToggleStatus(u),
    });
    items.push({
      id: 'delete',
      label: 'Delete',
      icon: <Trash2 className="h-4 w-4" aria-hidden="true" />,
      danger: true,
      disabled: PROTECTED_UIDS.has(u.id),
      onClick: () => openDeleteUser(u),
    });
    return items;
  };

  const roleFilterFields = (
    <>
      <Field label="Role" htmlFor="users-role-filter">
        <Select
          id="users-role-filter"
          value={roleFilter}
          onChange={(e) => {
            setRoleFilter(e.target.value as any);
            setPage(1);
          }}
        >
          <option value="">All Roles</option>
          <option value="ADMIN">ADMIN</option>
          <option value="BURSARY">BURSARY</option>
        </Select>
      </Field>
      <Field label="Account status" htmlFor="users-status-filter">
        <Select
          id="users-status-filter"
          value={accountStatusFilter}
          onChange={(e) => {
            setAccountStatusFilter(e.target.value as any);
            setPage(1);
          }}
        >
          <option value="">All Statuses</option>
          <option value="ACTIVE">ACTIVE</option>
          <option value="SUSPENDED">SUSPENDED</option>
        </Select>
      </Field>
    </>
  );

  const content = (
    <div className="space-y-6">
      <PageHeader
        title="Users"
        description="Manage administrator and bursary accounts, roles, and individual access."
        actions={
          <Button leadingIcon={<Plus className="h-4 w-4" aria-hidden="true" />} onClick={openCreate}>
            Create User
          </Button>
        }
      />

      <Card>
        <CardBody className="space-y-3">
          <Field label="Search" htmlFor="users-search">
            <Input
              id="users-search"
              type="search"
              leadingIcon={<Search className="h-4 w-4" aria-hidden="true" />}
              placeholder="Search name or email…"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
            />
          </Field>

          {/* Compact controls — mobile / tablet only. */}
          <div className="flex items-center gap-2 lg:hidden">
            <Button
              variant="secondary"
              leadingIcon={<SlidersHorizontal className="h-4 w-4" aria-hidden="true" />}
              onClick={() => setFiltersOpen(true)}
            >
              Filters{activeFilterCount > 0 ? ` (${activeFilterCount})` : ''}
            </Button>
          </div>

          {/* Advanced filters — desktop only. */}
          <div className="hidden grid-cols-1 gap-4 sm:grid-cols-2 lg:grid">{roleFilterFields}</div>

          {/* Removable active-filter chips. */}
          {activeFilterCount > 0 && (
            <div className="flex flex-wrap items-center gap-2">
              {activeFilterChips.map((c) => (
                <span
                  key={c.key}
                  className="inline-flex max-w-full items-center gap-1 rounded-badge border border-line-200 bg-surface-muted py-1 pl-2.5 pr-1 text-caption text-ink-700"
                >
                  <span className="font-medium text-ink-500">{c.label}:</span>
                  <span className="truncate">{c.value}</span>
                  <button
                    type="button"
                    aria-label={`Remove filter: ${c.label}`}
                    className="rounded-full p-0.5 text-ink-400 transition-colors duration-[var(--dur-micro)] hover:bg-line-100 hover:text-ink-700"
                    onClick={() => removeFilter(c.key)}
                  >
                    <X className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </span>
              ))}
              <button
                type="button"
                className="rounded-control px-2 py-1 text-caption font-medium text-brand-600 transition-colors duration-[var(--dur-micro)] hover:bg-brand-50"
                onClick={clearFilters}
              >
                Clear all
              </button>
            </div>
          )}
        </CardBody>
      </Card>

      {loading && rows.length === 0 ? (
        <TableWrap>
          <TableSkeleton rows={6} cols={6} />
        </TableWrap>
      ) : rows.length === 0 ? (
        <TableWrap>
          <EmptyState
            icon={<UserCog className="h-6 w-6" aria-hidden="true" />}
            title={hasActiveSearchOrFilters ? 'No users match your search' : 'No users found'}
            description={
              hasActiveSearchOrFilters
                ? 'Try a different search term or clear the filters.'
                : 'Create a user to get started.'
            }
            action={
              hasActiveSearchOrFilters ? (
                <Button variant="secondary" onClick={clearFilters}>
                  Clear all filters
                </Button>
              ) : undefined
            }
          />
        </TableWrap>
      ) : (
        <>
          {/* Mobile result cards */}
          <div className="space-y-3 md:hidden">
            {rows.map((u) => (
              <Card key={u.id}>
                <CardBody className="flex items-start justify-between gap-3">
                  <div className="min-w-0 space-y-1">
                    <div className="truncate font-medium text-ink-900">
                      {u.firstName} {u.middleName ? u.middleName + ' ' : ''}
                      {u.lastName}
                    </div>
                    <div className="truncate text-body-sm text-ink-500">{u.email}</div>
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <RoleBadge role={u.role} />
                      <AccountStatusBadge status={u.accountStatus} />
                      <AccessBadge user={u} />
                    </div>
                    <div className="text-caption text-ink-500">
                      {u.college ?? '—'} · {u.department ?? '—'}
                    </div>
                    <div className="text-caption text-ink-400">
                      #{u.id} · {u.createdAt ? new Date(u.createdAt).toLocaleDateString() : '—'}
                    </div>
                  </div>
                  <div className="flex items-start gap-2">
                    {canManageAccessFor(u) && (
                      <Button
                        variant="secondary"
                        size="sm"
                        aria-label="Manage Access"
                        onClick={() => setManageAccessTarget(u)}
                      >
                        <UserCog className="h-4 w-4" aria-hidden="true" />
                      </Button>
                    )}
                    <DropdownMenu triggerLabel={`Actions for ${u.firstName} ${u.lastName}`} items={userMenuItems(u)} />
                  </div>
                </CardBody>
              </Card>
            ))}
          </div>

          {/* Tablet / desktop table — low-priority columns reveal at lg */}
          <div className="hidden md:block">
            <TableWrap>
              <Table>
                <THead>
                  <tr>
                    <TH>ID</TH>
                    <TH>Name</TH>
                    <TH className="hidden lg:table-cell">Email</TH>
                    <TH>Role</TH>
                    <TH>Access</TH>
                    <TH>Account Status</TH>
                    <TH className="hidden lg:table-cell">College</TH>
                    <TH className="hidden lg:table-cell">Department</TH>
                    <TH className="hidden lg:table-cell">Phone</TH>
                    <TH className="hidden lg:table-cell">Created</TH>
                    <TH className="text-right">Actions</TH>
                  </tr>
                </THead>
                <TBody>
                  {rows.map((u) => (
                    <TR key={u.id}>
                      <TD className="whitespace-nowrap font-mono text-body-sm">#{u.id}</TD>
                      <TD className="whitespace-nowrap font-medium text-ink-900">
                        {u.firstName} {u.middleName ? u.middleName + ' ' : ''}
                        {u.lastName}
                      </TD>
                      <TD className="hidden whitespace-nowrap break-all lg:table-cell">{u.email}</TD>
                      <TD className="whitespace-nowrap">
                        <RoleBadge role={u.role} />
                      </TD>
                      <TD className="whitespace-nowrap">
                        <AccessBadge user={u} />
                      </TD>
                      <TD className="whitespace-nowrap">
                        <AccountStatusBadge status={u.accountStatus} />
                      </TD>
                      <TD className="hidden whitespace-nowrap lg:table-cell">{u.college ?? '—'}</TD>
                      <TD className="hidden whitespace-nowrap lg:table-cell">{u.department ?? '—'}</TD>
                      <TD className="hidden whitespace-nowrap lg:table-cell">{u.phoneNumber ?? '—'}</TD>
                      <TD className="hidden whitespace-nowrap text-caption text-ink-500 lg:table-cell">
                        {u.createdAt ? new Date(u.createdAt).toLocaleDateString() : '—'}
                      </TD>
                      <TD className="whitespace-nowrap text-right">
                        <div className="flex justify-end gap-2">
                          {canManageAccessFor(u) && (
                            <Button variant="secondary" size="sm" onClick={() => setManageAccessTarget(u)}>
                              Manage Access
                            </Button>
                          )}
                          <DropdownMenu triggerLabel={`Actions for ${u.firstName} ${u.lastName}`} items={userMenuItems(u)} />
                        </div>
                      </TD>
                    </TR>
                  ))}
                </TBody>
              </Table>
            </TableWrap>
          </div>

          <Card className="flex flex-col items-center justify-between gap-3 px-4 py-3 text-body-sm text-ink-600 sm:flex-row">
            <div>
              Showing {rows.length} of {total}
            </div>
            <div className="flex items-center gap-2">
              <Button
                variant="secondary"
                size="sm"
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                disabled={page <= 1 || loading}
              >
                Previous
              </Button>
              <span className="min-w-[4rem] text-center font-medium text-ink-900">
                Page {page} of {totalPages}
              </span>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                disabled={page >= totalPages || loading}
              >
                Next
              </Button>
            </div>
          </Card>
        </>
      )}

      {/* Mobile filters drawer */}
      <Drawer
        isOpen={filtersOpen}
        onClose={() => setFiltersOpen(false)}
        title="Filters"
        side="right"
        size="sm"
        footer={
          <>
            <Button variant="ghost" onClick={clearFilters}>
              Clear all
            </Button>
            <Button onClick={() => setFiltersOpen(false)}>Apply</Button>
          </>
        }
      >
        <div className="space-y-4">{roleFilterFields}</div>
      </Drawer>

      <Modal
        isOpen={modal.open}
        onClose={() => setModal({ open: false, kind: 'create' })}
        size="lg"
        title={
          modal.kind === 'create'
            ? 'Create User'
            : `Edit User: ${modal.initial?.firstName ?? ''} ${modal.initial?.lastName ?? ''}`
        }
        footer={
          <>
            <Button variant="secondary" onClick={() => setModal({ open: false, kind: 'create' })} disabled={submitting}>
              Cancel
            </Button>
            <Button
              onClick={submitModal}
              loading={submitting}
              disabled={
                !form.firstName.trim() ||
                !form.lastName.trim() ||
                !form.email.trim() ||
                (modal.kind === 'create' && !form.password.trim())
              }
            >
              {submitting ? 'Saving…' : 'Save'}
            </Button>
          </>
        }
      >
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label="First name" htmlFor="user-first-name" required>
            <Input
              id="user-first-name"
              value={form.firstName}
              onChange={(e) => setForm({ ...form, firstName: e.target.value })}
              placeholder="First name"
            />
          </Field>
          <Field label="Middle name" htmlFor="user-middle-name" helper="Optional">
            <Input
              id="user-middle-name"
              value={form.middleName}
              onChange={(e) => setForm({ ...form, middleName: e.target.value })}
              placeholder="Middle name"
            />
          </Field>
          <Field label="Last name" htmlFor="user-last-name" required className="sm:col-span-2">
            <Input
              id="user-last-name"
              value={form.lastName}
              onChange={(e) => setForm({ ...form, lastName: e.target.value })}
              placeholder="Last name"
            />
          </Field>
          <Field
            label={modal.kind === 'edit' ? 'Email (cannot be changed)' : 'Email'}
            htmlFor="user-email"
            required
            className="sm:col-span-2"
          >
            <Input
              id="user-email"
              type="email"
              value={form.email}
              onChange={(e) => modal.kind !== 'edit' && setForm({ ...form, email: e.target.value })}
              placeholder="email@university.edu"
              disabled={modal.kind === 'edit'}
            />
          </Field>
          {modal.kind === 'create' && (
            <Field
              label="Password"
              htmlFor="user-password"
              required
              helper="Leave default or edit; shown only once on save"
              className="sm:col-span-2"
            >
              <Input
                id="user-password"
                value={form.password}
                onChange={(e) => setForm({ ...form, password: e.target.value })}
                placeholder="Password"
              />
            </Field>
          )}
          <Field label="Role" htmlFor="user-role" required>
            <Select
              id="user-role"
              value={form.role}
              onChange={(e) => setForm({ ...form, role: e.target.value as 'ADMIN' | 'BURSARY' })}
            >
              {ROLE_OPTIONS.map((r) => (
                <option key={r} value={r}>
                  {r}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Phone" htmlFor="user-phone" helper="Optional">
            <Input
              id="user-phone"
              value={form.phoneNumber}
              onChange={(e) => setForm({ ...form, phoneNumber: e.target.value })}
              placeholder="Phone number"
            />
          </Field>
        </div>
      </Modal>

      <Modal
        isOpen={resetPwdModal.open}
        onClose={() => setResetPwdModal({ open: false, password: '' })}
        title="Password Reset Successful"
        footer={
          <Button onClick={() => setResetPwdModal({ open: false, password: '' })}>OK</Button>
        }
      >
        <div className="space-y-4">
          <Alert tone="success">A new temporary password has been generated.</Alert>
          <div>
            <Field label="Generated Password" htmlFor="reset-generated-password">
              <Input
                id="reset-generated-password"
                readOnly
                value={resetPwdModal.password}
                className="font-mono"
              />
            </Field>
            <Button
              variant="link"
              size="sm"
              className="mt-2"
              onClick={() => {
                try {
                  navigator.clipboard.writeText(resetPwdModal.password);
                } catch (_) {
                  /* noop */
                }
              }}
            >
              Copy to clipboard
            </Button>
          </div>
          <p className="text-body-sm leading-relaxed text-ink-600">
            Share this password securely with the user; it cannot be retrieved later.
          </p>
        </div>
      </Modal>

      <ConfirmAction
        isOpen={confirm.isOpen}
        onClose={() => !confirm.loading && setConfirm({ ...confirm, isOpen: false })}
        onConfirm={confirm.onConfirm}
        title={confirm.title}
        description={confirm.description}
        resourceLabel={confirm.resourceLabel}
        reasonRequired={false}
        confirmVariant="danger"
        confirmLabel={
          confirm.title === 'Reset Password'
            ? 'Reset Password'
            : confirm.title === 'Reactivate User'
            ? 'Reactivate'
            : 'Suspend'
        }
        loading={confirm.loading}
      />

      <Modal
        isOpen={alert.isOpen}
        onClose={() => setAlert({ ...alert, isOpen: false })}
        title={alert.title}
        footer={
          <Button onClick={() => setAlert({ ...alert, isOpen: false })}>OK</Button>
        }
      >
        <Alert tone={alert.type === 'success' ? 'success' : alert.type === 'error' ? 'danger' : 'info'}>
          <span className="whitespace-pre-wrap break-words">{alert.message}</span>
        </Alert>
      </Modal>

      <ManageAccessModal
        target={manageAccessTarget}
        viewerIsSuperAdmin={viewerIsSuperAdmin}
        onClose={() => setManageAccessTarget(null)}
        onSaved={(message) => {
          setManageAccessTarget(null);
          toast.success('Access updated', message);
          load();
        }}
      />
    </div>
  );

  return (
    <PortalShell
      role="ADMIN"
      activePath="/admin/users"
      brand={brand}
      userText={userText}
      userEmail={user?.email}
      onLogout={logout}
      userPermissions={user?.permissions}
      navCounters={navCounts}
      showGlobalSearch
    >
      {content}
    </PortalShell>
  );
};

export default UsersPage;
