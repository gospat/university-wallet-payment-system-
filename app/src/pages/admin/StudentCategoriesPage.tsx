import React, { useCallback, useEffect, useState } from 'react';
import { Ban, ChevronLeft, ChevronRight, Pencil, Plus, RotateCcw, Search, Trash2 } from 'lucide-react';
import PortalShell from '../../components/PortalShell';
import ConfirmAction from '../../components/ConfirmAction';
import Modal from '../../components/Modal';
import { useAuth } from '../../context/AuthContext';
import {
  studentCategoriesApi,
  StudentCategory,
  CreateStudentCategoryInput,
  UpdateStudentCategoryInput,
} from '../../services/studentCategoriesApi';
import { navCounters, NavCounters, apiErrorMessage } from '../../services/api';
import { i18n } from '../../i18n/en';
import {
  Alert,
  Badge,
  Button,
  Card,
  CardBody,
  DropdownMenu,
  EmptyState,
  Field,
  Input,
  PageHeader,
  Table,
  TableSkeleton,
  TableWrap,
  TBody,
  TD,
  TH,
  THead,
  TR,
  Textarea,
} from '../../components/ui';
import type { MenuItem } from '../../components/ui';

type AlertState = {
  isOpen: boolean;
  title: string;
  message: string;
  type: 'error' | 'success' | 'info';
};

type ConfirmState = {
  isOpen: boolean;
  title: string;
  description: string;
  resourceLabel: string;
  onConfirm: (payload: { reason?: string }) => Promise<void> | void;
  loading: boolean;
  confirmLabel: string;
  confirmVariant: 'danger' | 'warning' | 'primary';
};

type CategoryForm = {
  name: string;
  code: string;
  description: string;
  isActive: boolean;
  sortOrder: string;
};

const emptyForm = (): CategoryForm => ({ name: '', code: '', description: '', isActive: true, sortOrder: '' });

/**
 * Student Categories — admin-managed reference data used to classify students
 * (Undergraduate, Postgraduate, Top-Up, …). Backed by a real DB table, so admins
 * can add categories without a code deployment.
 *
 * Reads require VIEW_STUDENTS (ADMIN + BURSARY); writes require MANAGE_STUDENTS
 * (ADMIN only). The server enforces this — the `canWrite` flag below only hides
 * controls from Bursary for a cleaner UX.
 */
const StudentCategoriesPage: React.FC = () => {
  const { user, logout } = useAuth();
  const brand = i18n.portals.admin.dashboardBrand;
  const userText = i18n.portals.admin.dashboardGreeting(
    `${user?.firstName ?? ''} ${user?.lastName ?? ''}`.trim() || 'Admin'
  );

  const [rows, setRows] = useState<StudentCategory[]>([]);
  const [loading, setLoading] = useState(false);
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize] = useState(50);
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [navCounts, setNavCounts] = useState<NavCounters>({});
  const [alert, setAlert] = useState<AlertState>({ isOpen: false, title: '', message: '', type: 'error' });

  const [modal, setModal] = useState<{ open: boolean; kind: 'create' | 'edit'; initial?: StudentCategory }>({ open: false, kind: 'create' });
  const [form, setForm] = useState<CategoryForm>(emptyForm());
  const [submitting, setSubmitting] = useState(false);

  const [confirm, setConfirm] = useState<ConfirmState>({
    isOpen: false, title: '', description: '', resourceLabel: '', onConfirm: () => {}, loading: false, confirmLabel: 'Confirm', confirmVariant: 'danger',
  });

  const portalRole: 'ADMIN' | 'BURSARY' = user?.role === 'BURSARY' ? 'BURSARY' : 'ADMIN';
  // ADMIN role boundary + the canonical MANAGE_STUDENTS capability. A NORMAL
  // ADMIN without it cannot write; only a PROTECTED SUPER ADMIN bypasses.
  const catPerms = (user?.permissions as string[] | undefined) ?? [];
  const catIsSuper = user?.role === 'ADMIN' && (user as any)?.isSuperAdmin === true;
  const canWrite = portalRole === 'ADMIN' && (catIsSuper || catPerms.includes('MANAGE_STUDENTS'));

  useEffect(() => {
    navCounters().then(setNavCounts).catch(() => setNavCounts({}));
  }, []);

  const load = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    try {
      const r = await studentCategoriesApi.list({
        page,
        limit: pageSize,
        search: q.trim() || undefined,
      });
      if (signal?.aborted) return;
      setRows(r.rows);
      setTotal(r.total);
      setTotalPages(Math.max(1, r.totalPages));
    } catch (err: unknown) {
      if (signal?.aborted) return;
      const e = err as { code?: string; name?: string };
      if (e?.code === 'ERR_CANCELED' || e?.name === 'CanceledError') return;
      setAlert({ isOpen: true, title: 'Failed to load categories', message: apiErrorMessage(err, i18n.errors.generic), type: 'error' });
    } finally {
      setLoading(false);
    }
  }, [page, pageSize, q]);

  useEffect(() => {
    const ctrl = new AbortController();
    load(ctrl.signal);
    return () => ctrl.abort();
  }, [load]);

  const openCreate = () => {
    setForm(emptyForm());
    setModal({ open: true, kind: 'create' });
  };

  const openEdit = (c: StudentCategory) => {
    setForm({
      name: c.name,
      code: c.code ?? '',
      description: c.description ?? '',
      isActive: c.isActive,
      sortOrder: c.sortOrder === null || c.sortOrder === undefined ? '' : String(c.sortOrder),
    });
    setModal({ open: true, kind: 'edit', initial: c });
  };

  const parseSortOrder = (raw: string): number | undefined => {
    const t = raw.trim();
    if (!t) return undefined;
    const n = Number(t);
    if (!Number.isInteger(n) || n < 0 || n > 9999) return undefined;
    return n;
  };

  const formValid = form.name.trim().length >= 2 && (form.code.trim() === '' || form.code.trim().length >= 2);

  const submitModal = async () => {
    if (!formValid) return;
    setSubmitting(true);
    try {
      const base: CreateStudentCategoryInput = {
        name: form.name.trim(),
        code: form.code.trim() ? form.code.trim().toUpperCase() : undefined,
        description: form.description.trim() || undefined,
        isActive: form.isActive,
        sortOrder: parseSortOrder(form.sortOrder),
      };
      if (modal.kind === 'create') {
        await studentCategoriesApi.create(base);
      } else if (modal.initial) {
        const payload: UpdateStudentCategoryInput = base;
        await studentCategoriesApi.update(modal.initial.id, payload);
      }
      setModal({ open: false, kind: 'create' });
      setAlert({
        isOpen: true,
        type: 'success',
        title: modal.kind === 'create' ? 'Category created' : 'Category updated',
        message: `The student category "${form.name.trim()}" was ${modal.kind === 'create' ? 'created' : 'updated'} successfully.`,
      });
      load();
    } catch (e: unknown) {
      setAlert({
        isOpen: true,
        type: 'error',
        title: modal.kind === 'create' ? 'Could not create category' : 'Could not update category',
        message: apiErrorMessage(e, 'Unknown error'),
      });
    } finally {
      setSubmitting(false);
    }
  };

  const openDeactivate = (c: StudentCategory) => {
    setConfirm({
      isOpen: true,
      title: 'Deactivate Student Category',
      description: 'Deactivated categories are hidden from all student create/edit pickers. Students already assigned to this category keep it, and existing records are unaffected.',
      resourceLabel: `Category: ${c.name}${c.code ? ` (${c.code})` : ''}`,
      loading: false,
      confirmLabel: 'Deactivate',
      confirmVariant: 'warning',
      onConfirm: async () => {
        setConfirm((x) => ({ ...x, loading: true }));
        try {
          await studentCategoriesApi.deactivate(c.id);
          setConfirm((x) => ({ ...x, isOpen: false, loading: false }));
          load();
        } catch (e: unknown) {
          setConfirm((x) => ({ ...x, loading: false }));
          setAlert({ isOpen: true, type: 'error', title: 'Could not deactivate category', message: apiErrorMessage(e, 'Unknown error') });
        }
      },
    });
  };

  const reactivate = async (c: StudentCategory) => {
    try {
      await studentCategoriesApi.reactivate(c.id);
      load();
    } catch (e: unknown) {
      setAlert({ isOpen: true, type: 'error', title: 'Could not reactivate category', message: apiErrorMessage(e, 'Unknown error') });
    }
  };

  const openDelete = (c: StudentCategory) => {
    const studentCount = c._count?.students ?? 0;
    setConfirm({
      isOpen: true,
      title: 'Delete Student Category',
      description: 'This permanently removes the category. It is only allowed when no students are assigned to it. To keep history, deactivate instead.',
      resourceLabel: `Category: ${c.name}${c.code ? ` (${c.code})` : ''} — ${studentCount} student(s)`,
      loading: false,
      confirmLabel: 'Delete',
      confirmVariant: 'danger',
      onConfirm: async () => {
        setConfirm((x) => ({ ...x, loading: true }));
        try {
          await studentCategoriesApi.remove(c.id);
          setConfirm((x) => ({ ...x, isOpen: false, loading: false }));
          setAlert({ isOpen: true, type: 'success', title: 'Category deleted', message: `The student category "${c.name}" was deleted.` });
          load();
        } catch (e: unknown) {
          setConfirm((x) => ({ ...x, loading: false }));
          setAlert({ isOpen: true, type: 'error', title: 'Could not delete category', message: apiErrorMessage(e, 'Unknown error') });
        }
      },
    });
  };

  const activePathPrefix = portalRole === 'BURSARY' ? '/bursary' : '/admin';

  // Secondary row actions live behind the "⋯" menu so each row keeps a single
  // primary action; every capability remains reachable.
  const rowMenuItems = (c: StudentCategory): MenuItem[] => {
    const deleteBlocked = (c._count?.students ?? 0) > 0;
    const items: MenuItem[] = [];
    if (c.isActive) {
      items.push({
        id: 'deactivate',
        label: 'Deactivate',
        icon: <Ban className="h-4 w-4" aria-hidden="true" />,
        onClick: () => openDeactivate(c),
        disabled: !canWrite,
      });
    } else {
      items.push({
        id: 'reactivate',
        label: 'Reactivate',
        icon: <RotateCcw className="h-4 w-4" aria-hidden="true" />,
        onClick: () => reactivate(c),
        disabled: !canWrite,
      });
    }
    items.push({
      id: 'delete',
      label: 'Delete',
      icon: <Trash2 className="h-4 w-4" aria-hidden="true" />,
      onClick: () => openDelete(c),
      danger: true,
      disabled: !canWrite || deleteBlocked,
    });
    return items;
  };

  // Mobile card overflow menu — keeps Edit + every row capability reachable.
  const cardMenuItems = (c: StudentCategory): MenuItem[] => [
    { id: 'edit', label: 'Edit', icon: <Pencil className="h-4 w-4" aria-hidden="true" />, onClick: () => openEdit(c), disabled: !canWrite },
    ...rowMenuItems(c),
  ];

  const content = (
    <div className="space-y-6">
      <PageHeader
        breadcrumb={[
          { label: 'Dashboard', to: `${activePathPrefix}/dashboard` },
          { label: 'Academic Structure' },
          { label: 'Student Categories' },
        ]}
        title="Student Categories"
        description="Bursary role has read-only access."
        actions={
          <Button
            onClick={openCreate}
            disabled={!canWrite}
            leadingIcon={<Plus className="h-4 w-4" aria-hidden="true" />}
          >
            Create Category
          </Button>
        }
      />

      <Card>
        <CardBody>
          <Field label="Search" htmlFor="cat-search">
            <Input
              id="cat-search"
              type="search"
              leadingIcon={<Search className="h-4 w-4" aria-hidden="true" />}
              placeholder="Search name, code or description..."
              value={q}
              onChange={(e) => { setQ(e.target.value); setPage(1); }}
            />
          </Field>
        </CardBody>
      </Card>

      <Card>
        {loading && rows.length === 0 ? (
          <TableSkeleton rows={6} cols={7} />
        ) : rows.length === 0 ? (
          <EmptyState title="No student categories found." />
        ) : (
          <>
            {/* Mobile cards */}
            <div className="space-y-3 p-3 md:hidden">
              {rows.map((c) => {
                const studentCount = c._count?.students ?? 0;
                return (
                  <Card key={c.id}>
                    <CardBody className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="truncate font-medium text-ink-900">{c.name}</div>
                        <div className="mt-0.5 font-mono text-body-sm text-ink-500">{c.code ?? '—'}</div>
                        {c.description && (
                          <p className="mt-1 break-words text-body-sm text-ink-500">{c.description}</p>
                        )}
                        <div className="mt-1 text-caption text-ink-500">
                          Students: <span className="text-ink-700">{studentCount}</span>
                          {' · '}
                          Sort: <span className="text-ink-700">{c.sortOrder ?? '—'}</span>
                        </div>
                        <div className="mt-2">
                          <Badge tone={c.isActive ? 'success' : 'neutral'}>{c.isActive ? 'Active' : 'Inactive'}</Badge>
                        </div>
                      </div>
                      <DropdownMenu triggerLabel={`Actions for ${c.name}`} items={cardMenuItems(c)} />
                    </CardBody>
                  </Card>
                );
              })}
            </div>

            {/* Tablet / desktop table */}
            <div className="hidden md:block">
              <TableWrap>
                <Table>
                  <THead>
                    <tr>
                      <TH>Name</TH>
                      <TH>Code</TH>
                      <TH className="hidden lg:table-cell">Description</TH>
                      <TH>Students</TH>
                      <TH className="hidden lg:table-cell">Sort</TH>
                      <TH>Status</TH>
                      <TH className="text-right">Actions</TH>
                    </tr>
                  </THead>
                  <TBody>
                    {rows.map((c) => {
                      const studentCount = c._count?.students ?? 0;
                      return (
                        <TR key={c.id}>
                          <TD className="whitespace-nowrap">
                            <div className="font-medium text-ink-900">{c.name}</div>
                          </TD>
                          <TD className="whitespace-nowrap font-mono text-body-sm">{c.code ?? '—'}</TD>
                          <TD className="hidden max-w-md lg:table-cell">
                            <span className="block truncate">{c.description ?? '—'}</span>
                          </TD>
                          <TD className="whitespace-nowrap">{studentCount}</TD>
                          <TD className="hidden whitespace-nowrap lg:table-cell">{c.sortOrder ?? '—'}</TD>
                          <TD>
                            <Badge tone={c.isActive ? 'success' : 'neutral'}>{c.isActive ? 'Active' : 'Inactive'}</Badge>
                          </TD>
                          <TD className="whitespace-nowrap text-right">
                            <div className="inline-flex items-center gap-2">
                              <Button
                                size="sm"
                                variant="secondary"
                                disabled={!canWrite}
                                leadingIcon={<Pencil className="h-3.5 w-3.5" aria-hidden="true" />}
                                onClick={() => openEdit(c)}
                              >
                                Edit
                              </Button>
                              <DropdownMenu triggerLabel={`Actions for ${c.name}`} items={rowMenuItems(c)} />
                            </div>
                          </TD>
                        </TR>
                      );
                    })}
                  </TBody>
                </Table>
              </TableWrap>
            </div>

            {/* Pagination */}
            <div className="flex flex-col gap-3 border-t border-line-100 px-4 py-3 text-body-sm text-ink-500 sm:flex-row sm:items-center sm:justify-between">
              <div>
                Showing <span className="font-medium text-ink-900">{rows.length}</span> of{' '}
                <span className="font-medium text-ink-900">{total}</span>
              </div>
              <div className="flex items-center gap-2">
                <Button
                  size="sm"
                  variant="secondary"
                  leadingIcon={<ChevronLeft className="h-4 w-4" aria-hidden="true" />}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  disabled={page <= 1 || loading}
                >
                  Prev
                </Button>
                <span className="min-w-[5rem] text-center font-medium text-ink-900">Page {page} of {totalPages}</span>
                <Button
                  size="sm"
                  variant="secondary"
                  trailingIcon={<ChevronRight className="h-4 w-4" aria-hidden="true" />}
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  disabled={page >= totalPages || loading}
                >
                  Next
                </Button>
              </div>
            </div>
          </>
        )}
      </Card>

      <Modal
        isOpen={modal.open}
        onClose={() => setModal({ open: false, kind: 'create' })}
        title={modal.kind === 'create' ? 'Create Student Category' : `Edit Student Category: ${modal.initial?.name ?? ''}`}
        size="lg"
        footer={
          <>
            <Button variant="ghost" onClick={() => setModal({ open: false, kind: 'create' })}>
              Cancel
            </Button>
            <Button
              onClick={submitModal}
              loading={submitting}
              disabled={!formValid}
            >
              Save
            </Button>
          </>
        }
      >
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label="Name" htmlFor="cat-name" required>
            <Input
              id="cat-name"
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
              placeholder="e.g. Undergraduate"
            />
          </Field>
          <Field label="Code" htmlFor="cat-code" helper="Optional. Auto-uppercased. Must be at least 2 characters.">
            <Input
              id="cat-code"
              value={form.code}
              onChange={(e) => setForm({ ...form, code: e.target.value.toUpperCase() })}
              placeholder="e.g. UNDERGRADUATE"
            />
          </Field>
          <Field label="Description" htmlFor="cat-desc" className="sm:col-span-2" helper="Optional. Max 500 characters.">
            <Textarea
              id="cat-desc"
              rows={2}
              maxLength={500}
              value={form.description}
              onChange={(e) => setForm({ ...form, description: e.target.value })}
              placeholder="Optional description"
            />
          </Field>
          <Field label="Sort Order" htmlFor="cat-sort" helper="Optional. 0–9999. Lower numbers appear first in pickers.">
            <Input
              id="cat-sort"
              type="number"
              min={0}
              max={9999}
              value={form.sortOrder}
              onChange={(e) => setForm({ ...form, sortOrder: e.target.value })}
              placeholder="e.g. 10"
            />
          </Field>
          <div className="flex items-end">
            <label htmlFor="cat-active" className="flex items-center gap-2 text-body-sm text-ink-700">
              <input
                id="cat-active"
                type="checkbox"
                className="h-4 w-4 rounded-control border-line-300 accent-brand-600"
                checked={form.isActive}
                onChange={(e) => setForm({ ...form, isActive: e.target.checked })}
              />
              <span>Active</span>
            </label>
          </div>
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
        confirmVariant={confirm.confirmVariant}
        confirmLabel={confirm.confirmLabel}
        loading={confirm.loading}
      />

      <Modal
        isOpen={alert.isOpen}
        onClose={() => setAlert({ ...alert, isOpen: false })}
        title={alert.title}
        footer={
          <Button onClick={() => setAlert({ ...alert, isOpen: false })}>
            OK
          </Button>
        }
      >
        <Alert tone={alert.type === 'error' ? 'danger' : alert.type}>
          <span className="whitespace-pre-wrap break-words select-text">{alert.message}</span>
        </Alert>
      </Modal>
    </div>
  );

  return (
    <PortalShell
      role={portalRole}
      activePath={`${activePathPrefix}/academic/student-categories`}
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

export default StudentCategoriesPage;
