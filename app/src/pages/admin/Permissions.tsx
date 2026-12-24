import React, { useCallback, useEffect, useState } from 'react';
import { Search, ChevronDown, ChevronRight, Shield } from 'lucide-react';
import PortalShell from '../../components/PortalShell';
import Modal from '../../components/Modal';
import { useAuth } from '../../context/AuthContext';
import { permissionsApi, PermissionOut } from '../../services/adminApi';
import { navCounters, NavCounters } from '../../services/api';
import { i18n } from '../../i18n/en';
import {
  Alert,
  Badge,
  Button,
  Card,
  CardBody,
  EmptyState,
  Field,
  Input,
  PageHeader,
  Spinner,
} from '../../components/ui';

type AlertState = {
  isOpen: boolean;
  title: string;
  message: string;
  type: 'error' | 'success' | 'info';
};

// Display order for known categories; any unrecognised category is appended
// alphabetically so a NEW backend category (e.g. "Reports") appears here
// automatically. There is deliberately NO hardcoded permission/category list.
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

const groupByCategory = (perms: PermissionOut[]): Map<string, PermissionOut[]> => {
  const map = new Map<string, PermissionOut[]>();
  perms.forEach((p) => {
    const cat = p.category || 'Other';
    if (!map.has(cat)) map.set(cat, []);
    map.get(cat)!.push(p);
  });
  return map;
};

const PermissionsPage: React.FC = () => {
  const { user, logout } = useAuth();
  const brand = i18n.portals.admin.dashboardBrand;
  const userText = i18n.portals.admin.dashboardGreeting(
    `${user?.firstName ?? ''} ${user?.lastName ?? ''}`.trim() || 'Admin'
  );

  const [permissions, setPermissions] = useState<PermissionOut[]>([]);
  const [loading, setLoading] = useState(false);
  const [navCounts, setNavCounts] = useState<NavCounters>({});
  const [alert, setAlert] = useState<AlertState>({ isOpen: false, title: '', message: '', type: 'error' });
  const [q, setQ] = useState('');
  const [expandedCats, setExpandedCats] = useState<Set<string>>(new Set());

  useEffect(() => {
    navCounters().then(setNavCounts).catch(() => setNavCounts({}));
  }, []);

  const load = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    try {
      const data = await permissionsApi.list();
      setPermissions(data);
      setExpandedCats(new Set(buildCategoryList(data)));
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

  const toggleCat = (cat: string) => {
    setExpandedCats((prev) => {
      const next = new Set(prev);
      if (next.has(cat)) next.delete(cat);
      else next.add(cat);
      return next;
    });
  };

  const filteredPermissions = q.trim()
    ? permissions.filter((p) => {
        const query = q.trim().toLowerCase();
        return (
          p.name.toLowerCase().includes(query) ||
          p.key.toLowerCase().includes(query) ||
          (p.description ?? '').toLowerCase().includes(query)
        );
      })
    : permissions;

  const categories = buildCategoryList(filteredPermissions);
  const grouped = groupByCategory(filteredPermissions);

  const content = (
    <div className="space-y-6">
      <PageHeader
        title="Permissions"
        description="The complete catalogue of system permissions, grouped by category."
      />

      <Card>
        <CardBody>
          <Field label="Search" htmlFor="permissions-search" className="max-w-md">
            <Input
              id="permissions-search"
              type="search"
              leadingIcon={<Search className="h-4 w-4" aria-hidden="true" />}
              placeholder="Search permissions…"
              value={q}
              onChange={(e) => setQ(e.target.value)}
            />
          </Field>
        </CardBody>
      </Card>

      {loading && permissions.length === 0 ? (
        <Card>
          <CardBody className="flex items-center justify-center py-12">
            <Spinner />
          </CardBody>
        </Card>
      ) : !loading && permissions.length === 0 ? (
        <Card>
          <EmptyState
            icon={<Shield className="h-6 w-6" aria-hidden="true" />}
            title="No permissions found"
            description="No permissions are available in the catalogue."
          />
        </Card>
      ) : !loading && filteredPermissions.length === 0 && q.trim() ? (
        <Card>
          <EmptyState
            icon={<Search className="h-6 w-6" aria-hidden="true" />}
            title={`No permissions match "${q}"`}
            description="Try a different name, key, or description."
          />
        </Card>
      ) : (
        <div className="space-y-3">
          {categories.map((cat) => {
            const catPerms = grouped.get(cat) ?? [];
            if (catPerms.length === 0 && !q.trim()) return null;
            const isExpanded = expandedCats.has(cat);
            return (
              <Card key={cat}>
                <button
                  type="button"
                  onClick={() => toggleCat(cat)}
                  aria-expanded={isExpanded}
                  className="flex w-full items-center justify-between gap-3 px-5 py-4 text-left transition-colors duration-[var(--dur-micro)] hover:bg-surface-muted"
                >
                  <span className="flex items-center gap-3">
                    {isExpanded ? (
                      <ChevronDown className="h-5 w-5 shrink-0 text-ink-500" aria-hidden="true" />
                    ) : (
                      <ChevronRight className="h-5 w-5 shrink-0 text-ink-500" aria-hidden="true" />
                    )}
                    <Shield className="h-5 w-5 shrink-0 text-ink-500" aria-hidden="true" />
                    <span className="text-card-title text-ink-900">{cat}</span>
                    <Badge tone="neutral">{catPerms.length}</Badge>
                  </span>
                </button>

                {isExpanded && (
                  <div className="space-y-3 border-t border-line-100 px-5 pb-5 pt-4">
                    {catPerms.length === 0 ? (
                      <p className="py-6 text-center text-body-sm text-ink-500">
                        No permissions in this category match your search.
                      </p>
                    ) : (
                      catPerms.map((perm) => (
                        <div
                          key={perm.key}
                          className="rounded-card border border-line-100 bg-surface-muted p-4 transition-colors duration-[var(--dur-micro)] hover:bg-line-100"
                        >
                          <div className="flex flex-wrap items-center gap-2">
                            <h4 className="text-body font-semibold text-ink-900">{perm.name}</h4>
                            {perm.adminOnly ? (
                              <Badge tone="neutral">Admin only</Badge>
                            ) : (
                              <Badge tone="success">Assignable to Bursary</Badge>
                            )}
                          </div>
                          <code className="mt-1.5 inline-block rounded-control bg-line-100 px-2 py-0.5 font-mono text-caption text-ink-700">
                            {perm.key}
                          </code>
                          {perm.description && (
                            <p className="mt-2 text-body-sm leading-relaxed text-ink-600">{perm.description}</p>
                          )}
                          <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-line-100 pt-3">
                            <span className="text-caption font-medium text-ink-500">Roles assigned:</span>
                            {perm.roles_assigned.length === 0 ? (
                              <span className="text-caption italic text-ink-400">None</span>
                            ) : (
                              perm.roles_assigned.map((roleName) => (
                                <Badge
                                  key={roleName}
                                  tone={
                                    roleName === 'ADMIN'
                                      ? 'brand'
                                      : roleName === 'BURSARY'
                                      ? 'success'
                                      : 'neutral'
                                  }
                                >
                                  {roleName}
                                </Badge>
                              ))
                            )}
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                )}
              </Card>
            );
          })}
        </div>
      )}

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
      activePath="/admin/permissions"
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

export default PermissionsPage;
