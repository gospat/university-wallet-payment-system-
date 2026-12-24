import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Shield, Pencil, Eye, ChevronDown, ChevronRight, Lock, UserCog } from 'lucide-react';
import PortalShell from '../../components/PortalShell';
import Modal from '../../components/Modal';
import { useAuth } from '../../context/AuthContext';
import { rolesApi, permissionsApi, RoleOut, PermissionOut, RoleDiff } from '../../services/adminApi';
import { navCounters, NavCounters } from '../../services/api';
import { i18n } from '../../i18n/en';
import {
  Alert,
  Badge,
  Button,
  Card,
  CardBody,
  ConfirmDialog,
  EmptyState,
  PageHeader,
  Spinner,
  useToast,
} from '../../components/ui';
import type { BadgeTone } from '../../components/ui';
import { cn } from '../../lib/cn';

type AlertState = {
  isOpen: boolean;
  title: string;
  message: string;
  type: 'error' | 'success' | 'info';
};

type RoleName = 'ADMIN' | 'BURSARY' | 'STUDENT';

const ROLE_META: Record<RoleName, { kind: string; tone: BadgeTone }> = {
  ADMIN: { kind: 'Super Administrator', tone: 'brand' },
  BURSARY: { kind: 'Finance / Bursary Staff', tone: 'success' },
  STUDENT: { kind: 'Student Portal User', tone: 'info' },
};

// Display order for known categories. Categories NOT listed here are appended
// alphabetically — the list is intentionally OPEN so a new backend permission
// category (e.g. "Reports") shows up automatically without a frontend change.
const CATEGORY_ORDER: string[] = [
  'Dashboard',
  'Students',
  'Fees',
  'Payments',
  'Direct Billing',
  'Receipts',
  'Academic Structure',
  'Reconciliation',
  'Reports',
  'Admin',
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

const RolesPage: React.FC = () => {
  const { user, logout, refetchUser } = useAuth();
  const toast = useToast();
  const brand = i18n.portals.admin.dashboardBrand;
  const userText = i18n.portals.admin.dashboardGreeting(
    `${user?.firstName ?? ''} ${user?.lastName ?? ''}`.trim() || 'Admin'
  );
  // Super Admin is an ACCOUNT-LEVEL FLAG on role=ADMIN, not a role (contract D1).
  // Only a Super Admin may edit the ADMIN role baseline (contract D6 / §3 item 7).
  const viewerIsSuperAdmin = user?.role === 'ADMIN' && user?.isSuperAdmin === true;

  const [roles, setRoles] = useState<RoleOut[]>([]);
  const [allPermissions, setAllPermissions] = useState<PermissionOut[]>([]);
  const [loading, setLoading] = useState(false);
  const [navCounts, setNavCounts] = useState<NavCounters>({});
  const [alert, setAlert] = useState<AlertState>({ isOpen: false, title: '', message: '', type: 'error' });

  const [modal, setModal] = useState<{ open: boolean; mode: 'view' | 'edit'; role?: RoleOut }>({ open: false, mode: 'view' });
  const [selectedPerms, setSelectedPerms] = useState<Set<string>>(new Set());
  const [origPermsAtOpen, setOrigPermsAtOpen] = useState<Set<string>>(new Set());
  const [submitting, setSubmitting] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [expandedCats, setExpandedCats] = useState<Set<string>>(new Set(CATEGORY_ORDER));

  useEffect(() => {
    navCounters().then(setNavCounts).catch(() => setNavCounts({}));
  }, []);

  const load = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    try {
      const [rolesData, permsData] = await Promise.all([rolesApi.list(), permissionsApi.list()]);
      setRoles(rolesData);
      setAllPermissions(permsData);
    } catch (err: any) {
      if (signal?.aborted) return;
      if (err?.code === 'ERR_CANCELED' || err?.name === 'CanceledError') return;
      setAlert({ isOpen: true, title: 'Failed to load', message: err?.message ?? i18n.errors.generic, type: 'error' });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  // Permissions that may be assigned to a configurable role (BURSARY). The
  // backend is the authority; `assignable` mirrors ADMIN-only classification.
  const assignablePermissions = useMemo(
    () => allPermissions.filter((p) => p.assignable !== false),
    [allPermissions],
  );

  const allCategories = useMemo(() => buildCategoryList(allPermissions), [allPermissions]);
  const groupedAllPerms = useMemo(() => groupByCategory(allPermissions), [allPermissions]);
  const groupedAssignable = useMemo(() => groupByCategory(assignablePermissions), [assignablePermissions]);
  const assignableCategories = useMemo(() => buildCategoryList(assignablePermissions), [assignablePermissions]);

  // The editable permission source depends on WHICH role the modal targets
  // (contract D4):
  //   • BURSARY → only `assignable` keys (adminOnly/superAdminOnly are never BURSARY-).
  //   • ADMIN   → the FULL canonical registry (the ADMIN role maximum), exactly as
  //               the read-only view shows it.
  const editIsAdminRole = modal.mode === 'edit' && modal.role?.role === 'ADMIN';
  const editPerms = editIsAdminRole ? allPermissions : assignablePermissions;
  const editGrouped = editIsAdminRole ? groupedAllPerms : groupedAssignable;
  const editCategories = editIsAdminRole ? allCategories : assignableCategories;

  const toggleCat = (cat: string) => {
    setExpandedCats((prev) => {
      const next = new Set(prev);
      if (next.has(cat)) next.delete(cat);
      else next.add(cat);
      return next;
    });
  };

  const openView = (role: RoleOut) => {
    setSelectedPerms(new Set(role.permissions.map((p) => p.key)));
    setOrigPermsAtOpen(new Set(role.permissions.map((p) => p.key)));
    setExpandedCats(new Set(allCategories));
    setModal({ open: true, mode: 'view', role });
  };

  const openEdit = (role: RoleOut) => {
    const now = new Set(role.permissions.map((p) => p.key));
    setSelectedPerms(now);
    setOrigPermsAtOpen(new Set(now));
    setExpandedCats(new Set(role.role === 'ADMIN' ? allCategories : assignableCategories));
    setModal({ open: true, mode: 'edit', role });
  };

  const togglePerm = (key: string) => {
    setSelectedPerms((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const toggleCategoryAll = (cat: string, checked: boolean) => {
    const catKeys = (editGrouped.get(cat) ?? []).map((p) => p.key);
    setSelectedPerms((prev) => {
      const next = new Set(prev);
      if (checked) catKeys.forEach((k) => next.add(k));
      else catKeys.forEach((k) => next.delete(k));
      return next;
    });
  };

  const closeModal = () => {
    if (submitting) return;
    setConfirmOpen(false);
    setModal({ open: false, mode: 'view' });
  };

  const submitModal = async () => {
    if (!modal.role || modal.mode !== 'edit') return;
    // Only keys belonging to the editable source for THIS role are ever submitted
    // (ADMIN → full registry; BURSARY → assignable only). An empty set is VALID and
    // means "this role has zero permissions".
    const permissionKeys = Array.from(selectedPerms).filter((k) =>
      editPerms.some((p) => p.key === k),
    );
    setSubmitting(true);
    try {
      let diff: RoleDiff = { added: [], removed: [] };
      const out: any = await rolesApi.update(modal.role.role as 'ADMIN' | 'BURSARY', { permissionKeys });
      if (out?.diff) diff = out.diff;
      setConfirmOpen(false);
      setModal({ open: false, mode: 'view' });
      const addedN = diff.added?.length ?? 0;
      const removedN = diff.removed?.length ?? 0;
      if (addedN === 0 && removedN === 0) {
        toast.info('No changes', 'Role permissions are unchanged.');
      } else {
        toast.success(
          'Role saved',
          `+${addedN} added / -${removedN} removed. Changes are live for all users now.`,
        );
      }
      try {
        await refetchUser();
      } catch {
        /* noop — refresh silently on failure */
      }
      load();
    } catch (err: any) {
      if (err?.code === 'ERR_CANCELED' || err?.name === 'CanceledError') return;
      setAlert({ isOpen: true, title: 'Failed to save', message: err?.message ?? i18n.errors.generic, type: 'error' });
    } finally {
      setSubmitting(false);
    }
  };

  const diff = useMemo(() => {
    const added: string[] = [];
    const removed: string[] = [];
    selectedPerms.forEach((k) => {
      if (!origPermsAtOpen.has(k)) added.push(k);
    });
    origPermsAtOpen.forEach((k) => {
      if (!selectedPerms.has(k)) removed.push(k);
    });
    return { added, removed, hasChanges: added.length + removed.length > 0 };
  }, [selectedPerms, origPermsAtOpen]);

  const content = (
    <div className="space-y-6">
      <PageHeader
        title="Roles & Permissions"
        description="Shared permission baselines applied to every user in a role."
      />

      {/* Super Admin is a FLAG on the ADMIN role, not a role of its own, and role
          permissions are a DIFFERENT concept from per-user individual permissions
          (contract §3 item 7). Both are explained here and the individual flow is
          linked rather than merged into the role editor. */}
      <Alert tone="info">
        <div className="space-y-2">
          <p>
            <span className="font-semibold">Super Administrator</span> is an account-level flag on the
            ADMIN role, not a distinct role: it grants unrestricted full-system access, and the ADMIN
            baseline can only be changed by a Super Administrator.
          </p>
          <p>
            <span className="font-semibold">Role permissions</span> are the shared baseline applied to
            every user in that role (edited below).{' '}
            <span className="font-semibold">Individual user permissions</span> override or narrow that
            baseline for a single user and are not edited here.
          </p>
          <Link
            to="/admin/users"
            className="inline-flex items-center gap-1.5 font-semibold text-brand-700 underline underline-offset-2 hover:text-brand-600"
          >
            <UserCog className="h-4 w-4" aria-hidden="true" /> Manage individual access from Users → Manage Access
          </Link>
        </div>
      </Alert>

      {loading && roles.length === 0 ? (
        <Card>
          <CardBody className="flex items-center justify-center py-12">
            <Spinner />
          </CardBody>
        </Card>
      ) : !loading && roles.length === 0 ? (
        <Card>
          <EmptyState
            icon={<Shield className="h-6 w-6" aria-hidden="true" />}
            title="No roles found"
            description="No roles are available."
          />
        </Card>
      ) : (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          {roles.map((role) => {
            const meta = ROLE_META[role.role as RoleName] ?? ROLE_META.STUDENT;
            const grouped = groupByCategory(role.permissions);
            const total = allPermissions.length || 1;
            const pct = Math.round((role.permissionsCount / total) * 100);
            const canManage = role.modifiable === true || (role.role === 'ADMIN' && viewerIsSuperAdmin);
            return (
              <Card key={role.role} className="flex flex-col">
                <div className="border-b border-line-100 p-5">
                  <div className="flex items-start justify-between gap-4">
                    <div className="min-w-0 flex-1">
                      <div className="mb-2 flex flex-wrap items-center gap-2">
                        <Shield className="h-5 w-5 shrink-0 text-ink-500" aria-hidden="true" />
                        <Badge tone={meta.tone}>{role.role}</Badge>
                        {role.isSuperAdmin && (
                          <Badge tone="neutral">
                            <Lock className="h-3 w-3" aria-hidden="true" /> Protected
                          </Badge>
                        )}
                        {!canManage && !role.isSuperAdmin && <Badge tone="neutral">System Role</Badge>}
                        <Badge tone="neutral">
                          {role.permissionsCount}/{allPermissions.length || 0} permissions
                        </Badge>
                      </div>
                      <div className="mt-1 text-section text-ink-900">{meta.kind}</div>
                      <p className="mt-1 text-body-sm text-ink-500">{role.description}</p>
                      <div className="mt-4 h-2 w-full overflow-hidden rounded-badge bg-line-100">
                        <div
                          className="h-full rounded-badge bg-brand-500 transition-[width] duration-[var(--dur-page)] ease-standard"
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                    </div>
                    <div className="flex shrink-0 flex-col items-end gap-1.5">
                      {canManage ? (
                        <Button
                          variant="secondary"
                          size="sm"
                          leadingIcon={<Pencil className="h-4 w-4" aria-hidden="true" />}
                          onClick={() => openEdit(role)}
                        >
                          Manage Permissions
                        </Button>
                      ) : (
                        <Button
                          variant="ghost"
                          size="sm"
                          leadingIcon={<Eye className="h-4 w-4" aria-hidden="true" />}
                          onClick={() => openView(role)}
                        >
                          View Permissions
                        </Button>
                      )}
                      {role.role === 'ADMIN' && !canManage && (
                        <span className="max-w-[13rem] text-right text-caption leading-snug text-ink-500">
                          Editing the ADMIN baseline requires a Super Administrator.
                        </span>
                      )}
                      {role.role === 'STUDENT' && (
                        <span className="max-w-[13rem] text-right text-caption leading-snug text-ink-500">
                          Fixed self-service role — not configurable.
                        </span>
                      )}
                    </div>
                  </div>
                </div>

                <div className="p-5">
                  <div className="mb-4 flex items-center justify-between">
                    <h3 className="text-card-title text-ink-900">
                      {role.isSuperAdmin
                        ? 'All system permissions (cannot be modified)'
                        : `Assigned permissions (${role.permissionsCount})`}
                    </h3>
                  </div>

                  <div className="space-y-4">
                    {allCategories.map((cat) => {
                      const catPerms = grouped.get(cat) ?? [];
                      const catTotal = groupedAllPerms.get(cat)?.length ?? 0;
                      if (catPerms.length === 0 && catTotal === 0) return null;
                      return (
                        <div key={cat} className="overflow-hidden rounded-card border border-line-200">
                          <button
                            type="button"
                            onClick={() => toggleCat(cat)}
                            aria-expanded={expandedCats.has(cat)}
                            className="flex w-full items-center justify-between gap-3 bg-surface-muted px-4 py-3 text-left transition-colors duration-[var(--dur-micro)] hover:bg-line-100"
                          >
                            <div className="flex items-center gap-2">
                              <span className="text-body-sm font-semibold text-ink-900">{cat}</span>
                              <Badge tone="neutral">
                                {catPerms.length}/{catTotal}
                              </Badge>
                            </div>
                            {expandedCats.has(cat) ? (
                              <ChevronDown className="h-4 w-4 shrink-0 text-ink-500" aria-hidden="true" />
                            ) : (
                              <ChevronRight className="h-4 w-4 shrink-0 text-ink-500" aria-hidden="true" />
                            )}
                          </button>
                          {expandedCats.has(cat) && catPerms.length === 0 && (
                            <p className="px-4 py-6 text-center text-caption text-ink-500">
                              No permissions assigned in this category.
                            </p>
                          )}
                          {expandedCats.has(cat) && catPerms.length > 0 && (
                            <div className="divide-y divide-line-100">
                              {catPerms.map((perm) => (
                                <div key={perm.key} className="px-4 py-3">
                                  <div className="text-body-sm font-semibold text-ink-900">{perm.name}</div>
                                  <div className="mt-0.5 font-mono text-caption text-ink-500">{perm.key}</div>
                                  {perm.description && (
                                    <p className="mt-1 text-caption text-ink-600">{perm.description}</p>
                                  )}
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              </Card>
            );
          })}
        </div>
      )}

      {/* === Permission modal: read-only (view) or editable (edit) === */}
      <Modal
        isOpen={modal.open}
        onClose={closeModal}
        size="lg"
        title={
          modal.mode === 'view'
            ? `Permissions: ${modal.role?.role ?? ''}`
            : `Manage Permissions: ${modal.role?.role ?? ''}`
        }
        footer={
          modal.mode === 'view' ? (
            <Button onClick={closeModal}>Close</Button>
          ) : (
            <>
              <Button variant="secondary" onClick={closeModal} disabled={submitting}>
                Cancel
              </Button>
              <Button
                onClick={() => setConfirmOpen(true)}
                disabled={submitting || !diff.hasChanges}
                title={!diff.hasChanges && !submitting ? 'Make a change to enable saving' : ''}
                loading={submitting}
              >
                {submitting
                  ? 'Saving…'
                  : diff.hasChanges
                  ? `Review & Save (${selectedPerms.size} selected)`
                  : 'Save'}
              </Button>
            </>
          )
        }
      >
        <div className="space-y-4">
          {modal.mode === 'view' && (
            <Alert tone="info" icon={<Lock className="h-4.5 w-4.5" aria-hidden="true" />}>
              ADMIN is a protected super-administrator and always holds the complete permission set. Its
              permissions cannot be modified.
            </Alert>
          )}

          {modal.mode === 'edit' && diff.hasChanges && (
            <Alert tone="info" title="Pending changes">
              <div className="flex flex-wrap gap-2">
                <Badge tone="neutral">Permissions selected: {selectedPerms.size}</Badge>
                {diff.added.length > 0 && <Badge tone="success">+{diff.added.length} added</Badge>}
                {diff.removed.length > 0 && <Badge tone="danger">-{diff.removed.length} removed</Badge>}
              </div>
            </Alert>
          )}
          {modal.mode === 'edit' && !diff.hasChanges && !submitting && (
            <Alert tone="warning">
              Toggle any permission to enable the <span className="font-semibold">Save</span> button.
            </Alert>
          )}

          {modal.mode === 'edit' ? (
            <div className="border-t border-line-100 pt-4">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
                <div className="text-body-sm font-semibold text-ink-900">
                  Permissions ({selectedPerms.size}/{editPerms.length})
                </div>
                <div className="flex flex-wrap gap-1.5">
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => setSelectedPerms(new Set(editPerms.map((p) => p.key)))}
                    disabled={submitting}
                  >
                    Select all
                  </Button>
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => setSelectedPerms(new Set())}
                    disabled={submitting}
                  >
                    Clear
                  </Button>
                </div>
              </div>
              <p className="mb-3 text-caption text-ink-500">
                {editIsAdminRole
                  ? 'This is the ADMIN role maximum (the full canonical registry). Removing a permission narrows the baseline for every ADMIN who inherits it.'
                  : 'ADMIN-only permissions are not listed here — they can never be granted to this role.'}
              </p>
              <div className="max-h-[50vh] space-y-3 overflow-y-auto pr-1">
                {editCategories.map((cat) => {
                  const catPerms = editGrouped.get(cat) ?? [];
                  if (catPerms.length === 0) return null;
                  const catChecked = catPerms.every((p) => selectedPerms.has(p.key));
                  const catSomeChecked = catPerms.some((p) => selectedPerms.has(p.key));
                  return (
                    <div key={cat} className="overflow-hidden rounded-card border border-line-200">
                      <div className="flex items-center justify-between gap-3 bg-surface-muted px-4 py-3">
                        <div className="flex items-center gap-2">
                          <label className="inline-flex cursor-pointer select-none items-center gap-2">
                            <input
                              type="checkbox"
                              checked={catChecked}
                              ref={(el) => {
                                if (el) el.indeterminate = !catChecked && catSomeChecked;
                              }}
                              onChange={(e) => toggleCategoryAll(cat, e.target.checked)}
                              disabled={submitting}
                              className="h-4 w-4 rounded border-line-300 text-brand-600 focus:ring-brand-500 disabled:opacity-60"
                            />
                            <span className="text-body-sm font-semibold text-ink-900">{cat}</span>
                          </label>
                          <Badge tone="neutral">
                            {catPerms.filter((p) => selectedPerms.has(p.key)).length}/{catPerms.length}
                          </Badge>
                        </div>
                      </div>
                      <div className="space-y-2.5 px-4 py-3">
                        {catPerms.map((perm) => {
                          const isChecked = selectedPerms.has(perm.key);
                          const wasAdded = isChecked && !origPermsAtOpen.has(perm.key);
                          const wasRemoved = !isChecked && origPermsAtOpen.has(perm.key);
                          return (
                            <div
                              key={perm.key}
                              className={cn(
                                wasAdded && 'rounded-control border border-success-line bg-success-soft px-2',
                                wasRemoved && 'rounded-control border border-danger-line bg-danger-soft px-2',
                              )}
                            >
                              <label
                                className={cn(
                                  'flex items-start gap-3 rounded-control p-1 transition-colors',
                                  submitting ? 'cursor-not-allowed opacity-80' : 'cursor-pointer hover:bg-surface-muted',
                                )}
                              >
                                <input
                                  type="checkbox"
                                  checked={isChecked}
                                  onChange={() => togglePerm(perm.key)}
                                  disabled={submitting}
                                  className="mt-0.5 h-4 w-4 shrink-0 rounded border-line-300 text-brand-600 focus:ring-brand-500 disabled:opacity-60"
                                />
                                <div className="min-w-0 flex-1 py-0.5">
                                  <div className="flex flex-wrap items-center gap-2">
                                    <div className="text-body-sm font-medium text-ink-900">{perm.name}</div>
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
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          ) : (
            <div className="max-h-[55vh] space-y-3 overflow-y-auto pr-1">
              {allCategories.map((cat) => {
                const catPerms = groupByCategory(modal.role?.permissions ?? []).get(cat) ?? [];
                if (catPerms.length === 0) return null;
                return (
                  <div key={cat} className="overflow-hidden rounded-card border border-line-200">
                    <div className="bg-surface-muted px-4 py-2.5 text-body-sm font-semibold text-ink-900">
                      {cat} <span className="text-caption font-normal text-ink-500">({catPerms.length})</span>
                    </div>
                    <div className="divide-y divide-line-100">
                      {catPerms.map((perm) => (
                        <div key={perm.key} className="px-4 py-2.5">
                          <div className="text-body-sm font-medium text-ink-900">{perm.name}</div>
                          <div className="mt-0.5 font-mono text-caption text-ink-500">{perm.key}</div>
                        </div>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </Modal>

      {/* === Confirmation dialog before replacing role permissions === */}
      <ConfirmDialog
        isOpen={confirmOpen}
        onClose={() => !submitting && setConfirmOpen(false)}
        onConfirm={submitModal}
        title={`Confirm permission change: ${modal.role?.role ?? ''}`}
        description={
          <>
            You are about to replace the permissions of the{' '}
            <span className="font-semibold">{modal.role?.role}</span> role. This takes effect
            immediately for every signed-in user with that role.
          </>
        }
        objectLabel={`Permissions selected: ${selectedPerms.size} · Added: ${diff.added.length} · Removed: ${diff.removed.length}`}
        confirmLabel="Confirm & Save"
        cancelLabel="Back"
        destructive={false}
        loading={submitting}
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
    </div>
  );

  return (
    <PortalShell
      role="ADMIN"
      activePath="/admin/roles"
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

export default RolesPage;
