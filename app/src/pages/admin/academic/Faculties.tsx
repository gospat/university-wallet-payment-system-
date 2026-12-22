import React, { useCallback, useEffect, useState } from 'react';
import { Ban, ChevronLeft, ChevronRight, Download, Pencil, Plus, Search, Trash2, UploadCloud } from 'lucide-react';
import PortalShell from '../../../components/PortalShell';
import ConfirmAction from '../../../components/ConfirmAction';
import Modal from '../../../components/Modal';
import { useAuth } from '../../../context/AuthContext';
import { facultiesApi, FacultyOut, CreateFacultyInput, UpdateFacultyInput, downloadAcademicTemplate, BulkImportResult } from '../../../services/academicApi';
import BulkImportModal from '../../../components/academic/BulkImportModal';
import { navCounters, NavCounters } from '../../../services/api';
import { i18n } from '../../../i18n/en';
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
} from '../../../components/ui';
import type { MenuItem } from '../../../components/ui';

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

const FacultiesPage: React.FC = () => {
  const { user, logout } = useAuth();
  const brand = i18n.portals.admin.dashboardBrand;
  const userText = i18n.portals.admin.dashboardGreeting(
    `${user?.firstName ?? ''} ${user?.lastName ?? ''}`.trim() || 'Admin'
  );

  const [rows, setRows] = useState<FacultyOut[]>([]);
  const [loading, setLoading] = useState(false);
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize] = useState(50);
  const [total, setTotal] = useState(0);
  const [navCounts, setNavCounts] = useState<NavCounters>({});
  const [alert, setAlert] = useState<AlertState>({ isOpen: false, title: '', message: '', type: 'error' });

  useEffect(() => {
    navCounters().then(setNavCounts).catch(() => setNavCounts({}));
  }, []);

  const [modal, setModal] = useState<{ open: boolean; kind: 'create' | 'edit'; initial?: FacultyOut }>({ open: false, kind: 'create' });
  const [form, setForm] = useState<{ name: string; code: string; description: string; isActive: boolean }>({ name: '', code: '', description: '', isActive: true });
  const [submitting, setSubmitting] = useState(false);

  const [confirm, setConfirm] = useState<ConfirmState>({
    isOpen: false, title: '', description: '', resourceLabel: '', onConfirm: () => {}, loading: false, confirmLabel: 'Confirm', confirmVariant: 'danger',
  });

  const portalRole: 'ADMIN' | 'BURSARY' = user?.role === 'BURSARY' ? 'BURSARY' : 'ADMIN';
  // ADMIN role boundary + the canonical MANAGE_ACADEMIC_STRUCTURE capability.
  // A NORMAL ADMIN without it cannot write; only a PROTECTED SUPER ADMIN bypasses.
  const acadPerms = (user?.permissions as string[] | undefined) ?? [];
  const acadIsSuper = user?.role === 'ADMIN' && (user as any)?.isSuperAdmin === true;
  const canWrite = portalRole === 'ADMIN' && (acadIsSuper || acadPerms.includes('MANAGE_ACADEMIC_STRUCTURE'));

  const load = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    try {
      const params: any = { page, pageSize };
      if (q.trim()) params.q = q.trim();
      const r = await facultiesApi.list(params);
      setRows(r?.items ?? []);
      setTotal(r?.total ?? 0);
    } catch (err: any) {
      if (signal?.aborted) return;
      if (err?.code === 'ERR_CANCELED' || err?.name === 'CanceledError') return;
      setAlert({ isOpen: true, title: 'Failed to load', message: err?.message ?? i18n.errors.generic, type: 'error' });
    } finally {
      setLoading(false);
    }
  }, [page, pageSize, q]);

  useEffect(() => { load(); }, [load]);

  const [bulkModal, setBulkModal] = useState(false);

  const handleBulkSuccess = (_r: BulkImportResult) => {
    load();
  };

  const doDownloadTemplate = () => {
    void downloadAcademicTemplate('college', 'csv');
  };

  const doDownloadTemplateXlsx = () => {
    void downloadAcademicTemplate('college', 'xlsx');
  };

  const openCreate = () => {
    setForm({ name: '', code: '', description: '', isActive: true });
    setModal({ open: true, kind: 'create' });
  };

  const openEdit = (f: FacultyOut) => {
    setForm({ name: f.name, code: f.code, description: f.description ?? '', isActive: f.isActive });
    setModal({ open: true, kind: 'edit', initial: f });
  };

  const submitModal = async () => {
    if (!form.name.trim() || !form.code.trim()) return;
    setSubmitting(true);
    try {
      if (modal.kind === 'create') {
        const payload: CreateFacultyInput = {
          name: form.name.trim(),
          code: form.code.trim().toUpperCase(),
          description: form.description.trim() || undefined,
          isActive: form.isActive,
        };
        await facultiesApi.create(payload);
      } else if (modal.initial) {
        const payload: UpdateFacultyInput = {
          name: form.name.trim(),
          code: form.code.trim().toUpperCase(),
          description: form.description.trim() || undefined,
          isActive: form.isActive,
        };
        await facultiesApi.update(modal.initial.id, payload);
      }
      setModal({ open: false, kind: 'create' });
      load();
    } catch (e: any) {
      setAlert({
        isOpen: true,
        type: 'error',
        title: modal.kind === 'create' ? 'Could not create college' : 'Could not update college',
        message: e?.response?.data?.message ?? e?.message ?? String(e ?? 'Unknown error'),
      });
    } finally {
      setSubmitting(false);
    }
  };

  const openDeactivate = (f: FacultyOut) => {
    setConfirm({
      isOpen: true,
      title: 'Deactivate College',
      description: 'This will deactivate this college. Active children that reference it (if any) will prevent deactivation.',
      resourceLabel: `College: ${f.name} (${f.code})`,
      loading: false,
      confirmLabel: 'Deactivate',
      confirmVariant: 'danger',
      onConfirm: async () => {
        setConfirm((c) => ({ ...c, loading: true }));
        try {
          await facultiesApi.deactivate(f.id);
          setConfirm((c) => ({ ...c, isOpen: false, loading: false }));
          load();
        } catch (e: any) {
          setConfirm((c) => ({ ...c, loading: false }));
          setAlert({
            isOpen: true,
            type: 'error',
            title: 'Could not deactivate college',
            message: e?.response?.data?.message ?? e?.message ?? String(e ?? 'Unknown error'),
          });
        }
      },
    });
  };

  const openDelete = (f: FacultyOut) => {
    setConfirm({
      isOpen: true,
      title: 'Delete College (permanent)',
      description: 'This will PERMANENTLY delete this college and all of its structure/history. It CANNOT be undone. If any departments, students, or fees still reference this college, you will see a detailed error telling you exactly what must be removed first. To keep history and preserve references, use Deactivate (soft-delete) instead.',
      resourceLabel: `College: ${f.name} (${f.code})`,
      loading: false,
      confirmLabel: 'Delete',
      confirmVariant: 'danger',
      onConfirm: async () => {
        setConfirm((c) => ({ ...c, loading: true }));
        try {
          await facultiesApi.remove(f.id);
          setConfirm((c) => ({ ...c, isOpen: false, loading: false }));
          load();
        } catch (e: any) {
          setConfirm((c) => ({ ...c, loading: false }));
          setAlert({
            isOpen: true,
            type: 'error',
            title: 'Could not delete college',
            message: e?.response?.data?.message ?? e?.message ?? String(e ?? 'Unknown error'),
          });
        }
      },
    });
  };

  const totalPages = Math.max(1, Math.ceil(total / pageSize));

  const activePathPrefix = portalRole === 'BURSARY' ? '/bursary' : '/admin';

  // Secondary row actions live behind the "⋯" menu so each row keeps a single
  // primary action; every capability remains reachable.
  const rowMenuItems = (f: FacultyOut): MenuItem[] => [
    {
      id: 'deactivate',
      label: 'Deactivate',
      icon: <Ban className="h-4 w-4" aria-hidden="true" />,
      onClick: () => openDeactivate(f),
      disabled: !f.isActive,
    },
    {
      id: 'delete',
      label: 'Delete',
      icon: <Trash2 className="h-4 w-4" aria-hidden="true" />,
      onClick: () => openDelete(f),
      danger: true,
    },
  ];

  // Mobile card overflow menu — keeps Edit + every row capability reachable.
  const cardMenuItems = (f: FacultyOut): MenuItem[] => [
    { id: 'edit', label: 'Edit', icon: <Pencil className="h-4 w-4" aria-hidden="true" />, onClick: () => openEdit(f) },
    ...rowMenuItems(f),
  ];

  const content = (
    <div className="space-y-6">
      <PageHeader
        breadcrumb={[
          { label: 'Dashboard', to: `${activePathPrefix}/dashboard` },
          { label: 'Academic Structure' },
          { label: 'Colleges' },
        ]}
        title="Colleges"
        description="Bursary role has read-only access."
        actions={
          <>
            {canWrite && (
              <>
                <Button
                  variant="secondary"
                  leadingIcon={<Download className="h-4 w-4" aria-hidden="true" />}
                  onClick={doDownloadTemplate}
                >
                  Download CSV Template
                </Button>
                <Button variant="secondary" onClick={doDownloadTemplateXlsx}>
                  📗 Download .XLSX Template (2 sheets)
                </Button>
                <Button
                  variant="secondary"
                  leadingIcon={<UploadCloud className="h-4 w-4" aria-hidden="true" />}
                  onClick={() => setBulkModal(true)}
                >
                  Upload CSV / Excel
                </Button>
              </>
            )}
            <Button
              onClick={openCreate}
              disabled={!canWrite}
              leadingIcon={<Plus className="h-4 w-4" aria-hidden="true" />}
            >
              Create College
            </Button>
          </>
        }
      />

      <Card>
        <CardBody>
          <Field label="Search" htmlFor="fac-search">
            <Input
              id="fac-search"
              type="search"
              leadingIcon={<Search className="h-4 w-4" aria-hidden="true" />}
              placeholder="Search name or code..."
              value={q}
              onChange={(e) => { setQ(e.target.value); setPage(1); }}
            />
          </Field>
        </CardBody>
      </Card>

      <Card>
        {loading && rows.length === 0 ? (
          <TableSkeleton rows={6} cols={5} />
        ) : rows.length === 0 ? (
          <EmptyState title="No colleges found." />
        ) : (
          <>
            {/* Mobile cards */}
            <div className="space-y-3 p-3 md:hidden">
              {rows.map((f) => (
                <Card key={f.id}>
                  <CardBody className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="truncate font-medium text-ink-900">{f.name}</div>
                      <div className="mt-0.5 font-mono text-body-sm text-ink-500">{f.code}</div>
                      <div className="mt-2">
                        <Badge tone={f.isActive ? 'success' : 'neutral'}>{f.isActive ? 'Active' : 'Inactive'}</Badge>
                      </div>
                      {f.description && (
                        <p className="mt-2 break-words text-body-sm text-ink-500">{f.description}</p>
                      )}
                    </div>
                    <DropdownMenu triggerLabel={`Actions for ${f.name}`} items={cardMenuItems(f)} />
                  </CardBody>
                </Card>
              ))}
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
                      <TH>Status</TH>
                      <TH className="text-right">Actions</TH>
                    </tr>
                  </THead>
                  <TBody>
                    {rows.map((f) => (
                      <TR key={f.id}>
                        <TD className="whitespace-nowrap">
                          <div className="font-medium text-ink-900">{f.name}</div>
                        </TD>
                        <TD className="whitespace-nowrap font-mono text-body-sm">{f.code}</TD>
                        <TD className="hidden max-w-md truncate lg:table-cell">{f.description ?? '—'}</TD>
                        <TD>
                          <Badge tone={f.isActive ? 'success' : 'neutral'}>{f.isActive ? 'Active' : 'Inactive'}</Badge>
                        </TD>
                        <TD className="whitespace-nowrap text-right">
                          <div className="inline-flex items-center gap-2">
                            <Button
                              size="sm"
                              variant="secondary"
                              leadingIcon={<Pencil className="h-3.5 w-3.5" aria-hidden="true" />}
                              onClick={() => openEdit(f)}
                            >
                              Edit
                            </Button>
                            <DropdownMenu triggerLabel={`Actions for ${f.name}`} items={rowMenuItems(f)} />
                          </div>
                        </TD>
                      </TR>
                    ))}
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
        title={modal.kind === 'create' ? 'Create College' : `Edit College: ${modal.initial?.name ?? ''}`}
        size="lg"
        footer={
          <>
            <Button variant="ghost" onClick={() => setModal({ open: false, kind: 'create' })}>
              Cancel
            </Button>
            <Button
              onClick={submitModal}
              loading={submitting}
              disabled={!form.name.trim() || !form.code.trim()}
            >
              Save
            </Button>
          </>
        }
      >
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label="Name" htmlFor="fac-name" required>
            <Input
              id="fac-name"
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
              placeholder="e.g. College of Natural Sciences"
            />
          </Field>
          <Field label="Code" htmlFor="fac-code" required>
            <Input
              id="fac-code"
              value={form.code}
              onChange={(e) => setForm({ ...form, code: e.target.value.toUpperCase() })}
              placeholder="e.g. SCI"
            />
          </Field>
          <Field label="Description" htmlFor="fac-desc" className="sm:col-span-2">
            <Textarea
              id="fac-desc"
              rows={2}
              value={form.description}
              onChange={(e) => setForm({ ...form, description: e.target.value })}
              placeholder="Optional description"
            />
          </Field>
          <div className="sm:col-span-2">
            <label htmlFor="fac-active" className="flex items-center gap-2 text-body-sm text-ink-700">
              <input
                id="fac-active"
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

      <BulkImportModal
        kind="college"
        isOpen={bulkModal}
        onClose={() => setBulkModal(false)}
        onSuccess={handleBulkSuccess}
      />
    </div>
  );

  return (
    <PortalShell
      role={portalRole}
      activePath={`${activePathPrefix}/academic/faculties`}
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

export default FacultiesPage;
