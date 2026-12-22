import React, { useCallback, useEffect, useState } from 'react';
import { Ban, ChevronLeft, ChevronRight, Pencil, Plus, Search } from 'lucide-react';
import PortalShell from '../../../components/PortalShell';
import ConfirmAction from '../../../components/ConfirmAction';
import Modal from '../../../components/Modal';
import { useAuth } from '../../../context/AuthContext';
import { sessionsApi, AcademicSessionOut, CreateSessionInput, UpdateSessionInput } from '../../../services/academicApi';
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
};

const AcademicSessionsPage: React.FC = () => {
  const { user, logout } = useAuth();
  const brand = i18n.portals.admin.dashboardBrand;
  const userText = i18n.portals.admin.dashboardGreeting(
    `${user?.firstName ?? ''} ${user?.lastName ?? ''}`.trim() || 'Admin'
  );

  const [rows, setRows] = useState<AcademicSessionOut[]>([]);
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

  const [modal, setModal] = useState<{ open: boolean; kind: 'create' | 'edit'; initial?: AcademicSessionOut }>({ open: false, kind: 'create' });
  const [form, setForm] = useState<{ name: string; code: string; startDate: string; endDate: string; isCurrent: boolean; isActive: boolean }>({ name: '', code: '', startDate: '', endDate: '', isCurrent: false, isActive: true });
  const [submitting, setSubmitting] = useState(false);

  const [confirm, setConfirm] = useState<ConfirmState>({
    isOpen: false, title: '', description: '', resourceLabel: '', onConfirm: () => {}, loading: false,
  });

  const load = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    try {
      const params: any = { page, pageSize };
      if (q.trim()) params.q = q.trim();
      const r = await sessionsApi.list(params);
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

  const openCreate = () => {
    setForm({ name: '', code: '', startDate: '', endDate: '', isCurrent: false, isActive: true });
    setModal({ open: true, kind: 'create' });
  };

  const openEdit = (s: AcademicSessionOut) => {
    setForm({
      name: s.name,
      code: s.code,
      startDate: s.startDate ? new Date(s.startDate).toISOString().slice(0, 10) : '',
      endDate: s.endDate ? new Date(s.endDate).toISOString().slice(0, 10) : '',
      isCurrent: !!s.isCurrent,
      isActive: s.isActive,
    });
    setModal({ open: true, kind: 'edit', initial: s });
  };

  const submitModal = async () => {
    if (!form.name.trim() || !form.code.trim()) return;
    setSubmitting(true);
    try {
      if (modal.kind === 'create') {
        const payload: CreateSessionInput = {
          name: form.name.trim(),
          code: form.code.trim().toUpperCase(),
          startDate: form.startDate || undefined,
          endDate: form.endDate || undefined,
          isCurrent: form.isCurrent,
          isActive: form.isActive,
        };
        await sessionsApi.create(payload);
      } else if (modal.initial) {
        const payload: UpdateSessionInput = {
          name: form.name.trim(),
          code: form.code.trim().toUpperCase(),
          startDate: form.startDate || undefined,
          endDate: form.endDate || undefined,
          isCurrent: form.isCurrent,
          isActive: form.isActive,
        };
        await sessionsApi.update(modal.initial.id, payload);
      }
      setModal({ open: false, kind: 'create' });
      load();
    } catch (e: any) {
      setAlert({
        isOpen: true,
        type: 'error',
        title: modal.kind === 'create' ? 'Could not create session' : 'Could not update session',
        message: e?.response?.data?.message ?? e?.message ?? String(e ?? 'Unknown error'),
      });
    } finally {
      setSubmitting(false);
    }
  };

  const openDeactivate = (s: AcademicSessionOut) => {
    setConfirm({
      isOpen: true,
      title: 'Deactivate Academic Session',
      description: 'This will deactivate this session. Active children that reference it (if any) will prevent deactivation.',
      resourceLabel: `Session: ${s.name} (${s.code})`,
      loading: false,
      onConfirm: async () => {
        setConfirm((c) => ({ ...c, loading: true }));
        try {
          await sessionsApi.deactivate(s.id);
          setConfirm((c) => ({ ...c, isOpen: false, loading: false }));
          load();
        } catch (e: any) {
          setConfirm((c) => ({ ...c, loading: false }));
          setAlert({
            isOpen: true,
            type: 'error',
            title: 'Could not deactivate session',
            message: e?.response?.data?.message ?? e?.message ?? String(e ?? 'Unknown error'),
          });
        }
      },
    });
  };

  const totalPages = Math.max(1, Math.ceil(total / pageSize));

  const portalRole: 'ADMIN' | 'BURSARY' = user?.role === 'BURSARY' ? 'BURSARY' : 'ADMIN';
  const activePathPrefix = portalRole === 'BURSARY' ? '/bursary' : '/admin';

  const fmtDate = (value?: string | null) => (value ? new Date(value).toLocaleDateString() : '—');

  // Secondary row actions live behind the "⋯" menu so each row keeps a single
  // primary action; every capability remains reachable.
  const rowMenuItems = (s: AcademicSessionOut): MenuItem[] => [
    {
      id: 'deactivate',
      label: 'Deactivate',
      icon: <Ban className="h-4 w-4" aria-hidden="true" />,
      onClick: () => openDeactivate(s),
      disabled: !s.isActive,
    },
  ];

  // Mobile card overflow menu — keeps Edit + every row capability reachable.
  const cardMenuItems = (s: AcademicSessionOut): MenuItem[] => [
    { id: 'edit', label: 'Edit', icon: <Pencil className="h-4 w-4" aria-hidden="true" />, onClick: () => openEdit(s) },
    ...rowMenuItems(s),
  ];

  const content = (
    <div className="space-y-6">
      <PageHeader
        breadcrumb={[
          { label: 'Dashboard', to: `${activePathPrefix}/dashboard` },
          { label: 'Academic Structure' },
          { label: 'Academic Sessions' },
        ]}
        title="Academic Sessions"
        description="Bursary role has read-only access."
        actions={
          <Button onClick={openCreate} leadingIcon={<Plus className="h-4 w-4" aria-hidden="true" />}>
            Create Session
          </Button>
        }
      />

      <Card>
        <CardBody>
          <Field label="Search" htmlFor="session-search">
            <Input
              id="session-search"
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
          <TableSkeleton rows={6} cols={7} />
        ) : rows.length === 0 ? (
          <EmptyState title="No sessions found." />
        ) : (
          <>
            {/* Mobile cards */}
            <div className="space-y-3 p-3 md:hidden">
              {rows.map((s) => (
                <Card key={s.id}>
                  <CardBody className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="truncate font-medium text-ink-900">{s.name}</div>
                      <div className="mt-0.5 font-mono text-body-sm text-ink-500">{s.code}</div>
                      <div className="mt-1 text-caption text-ink-500">
                        {fmtDate(s.startDate)} – {fmtDate(s.endDate)}
                      </div>
                      <div className="mt-2 flex flex-wrap items-center gap-2">
                        <Badge tone={s.isCurrent ? 'success' : 'neutral'}>{s.isCurrent ? 'Current' : 'Not current'}</Badge>
                        <Badge tone={s.isActive ? 'success' : 'neutral'}>{s.isActive ? 'Active' : 'Inactive'}</Badge>
                      </div>
                    </div>
                    <DropdownMenu triggerLabel={`Actions for ${s.name}`} items={cardMenuItems(s)} />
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
                      <TH className="hidden lg:table-cell">Start Date</TH>
                      <TH className="hidden lg:table-cell">End Date</TH>
                      <TH>Current</TH>
                      <TH>Status</TH>
                      <TH className="text-right">Actions</TH>
                    </tr>
                  </THead>
                  <TBody>
                    {rows.map((s) => (
                      <TR key={s.id}>
                        <TD className="whitespace-nowrap">
                          <div className="font-medium text-ink-900">{s.name}</div>
                        </TD>
                        <TD className="whitespace-nowrap font-mono text-body-sm">{s.code}</TD>
                        <TD className="hidden whitespace-nowrap lg:table-cell">{fmtDate(s.startDate)}</TD>
                        <TD className="hidden whitespace-nowrap lg:table-cell">{fmtDate(s.endDate)}</TD>
                        <TD>
                          <Badge tone={s.isCurrent ? 'success' : 'neutral'}>{s.isCurrent ? 'Current' : 'Not current'}</Badge>
                        </TD>
                        <TD>
                          <Badge tone={s.isActive ? 'success' : 'neutral'}>{s.isActive ? 'Active' : 'Inactive'}</Badge>
                        </TD>
                        <TD className="whitespace-nowrap text-right">
                          <div className="inline-flex items-center gap-2">
                            <Button
                              size="sm"
                              variant="secondary"
                              leadingIcon={<Pencil className="h-3.5 w-3.5" aria-hidden="true" />}
                              onClick={() => openEdit(s)}
                            >
                              Edit
                            </Button>
                            <DropdownMenu triggerLabel={`Actions for ${s.name}`} items={rowMenuItems(s)} />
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
        title={modal.kind === 'create' ? 'Create Academic Session' : `Edit Session: ${modal.initial?.name ?? ''}`}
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
          <Field label="Name" htmlFor="session-name" required>
            <Input
              id="session-name"
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
              placeholder="e.g. 2024/2025 Academic Session"
            />
          </Field>
          <Field label="Code" htmlFor="session-code" required>
            <Input
              id="session-code"
              value={form.code}
              onChange={(e) => setForm({ ...form, code: e.target.value.toUpperCase() })}
              placeholder="e.g. 2024/2025"
            />
          </Field>
          <Field label="Start Date" htmlFor="session-start">
            <Input
              id="session-start"
              type="date"
              value={form.startDate}
              onChange={(e) => setForm({ ...form, startDate: e.target.value })}
            />
          </Field>
          <Field label="End Date" htmlFor="session-end">
            <Input
              id="session-end"
              type="date"
              value={form.endDate}
              onChange={(e) => setForm({ ...form, endDate: e.target.value })}
            />
          </Field>
          <div className="flex items-center gap-6 sm:col-span-2">
            <label htmlFor="session-current" className="flex items-center gap-2 text-body-sm text-ink-700">
              <input
                id="session-current"
                type="checkbox"
                className="h-4 w-4 rounded-control border-line-300 accent-brand-600"
                checked={form.isCurrent}
                onChange={(e) => setForm({ ...form, isCurrent: e.target.checked })}
              />
              <span>Is Current Session</span>
            </label>
            <label htmlFor="session-active" className="flex items-center gap-2 text-body-sm text-ink-700">
              <input
                id="session-active"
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
        confirmVariant="danger"
        confirmLabel="Deactivate"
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
      activePath={`${activePathPrefix}/academic/sessions`}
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

export default AcademicSessionsPage;
