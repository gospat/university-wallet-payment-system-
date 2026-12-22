import React, { useCallback, useEffect, useState } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { RefreshCw, Search, FileText, Pencil, Power, Trash2, X, DollarSign, CalendarClock, AlertCircle } from 'lucide-react';
import PortalShell from '../../components/PortalShell';
import Modal from '../../components/Modal';
import DirectBillForm from '../../components/fees/DirectBillForm';
import { useAuth } from '../../context/AuthContext';
import { navCounters, NavCounters } from '../../services/api';
import feeApi, {
  type FeeAssignmentOut,
  cancelInvoice as cancelInvoiceApi,
  CANCEL_INVOICE_REASONS,
  type CancelInvoiceReasonKey,
} from '../../services/adminFees';
import { i18n } from '../../i18n/en';
import {
  Alert,
  Badge,
  Button,
  Card,
  CardBody,
  CardHeader,
  CardTitle,
  ConfirmDialog,
  DropdownMenu,
  EmptyState,
  ErrorState,
  Field,
  Input,
  PageHeader,
  Select,
  StatusBadge,
  Table,
  TableSkeleton,
  TableWrap,
  Tabs,
  TBody,
  TD,
  Textarea,
  TH,
  THead,
  TR,
} from '../../components/ui';

type BursaryDirectTab = 'assigned' | 'bill';

const fmtNgn = (n: number | string | null | undefined) => {
  const v = Number(n ?? 0);
  return new Intl.NumberFormat('en-NG', {
    style: 'currency',
    currency: 'NGN',
    maximumFractionDigits: 2,
  }).format(v);
};

const fmtDate = (d: string | Date | null | undefined) => {
  if (!d) return '—';
  const dt = d instanceof Date ? d : new Date(d);
  return isNaN(dt.getTime())
    ? '—'
    : dt.toLocaleDateString('en-NG', {
        day: '2-digit',
        month: 'short',
        year: 'numeric',
      });
};

const studentFullName = (a: FeeAssignmentOut) => {
  const t = a.targetStudent;
  if (!t) return '—';
  return [t.firstName, t.lastName].filter(Boolean).join(' ') || t.matricNumber || '—';
};

const BursaryDirectBillingPage: React.FC<{
  role: 'BURSARY' | 'ADMIN';
  brand: string;
  userText: string;
  onLogout: () => void;
  dashboardTo: string;
}> = ({ role, brand, userText, onLogout, dashboardTo }) => {
  const { user } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const [navCounts, setNavCounts] = useState<NavCounters>({});

  useEffect(() => {
    navCounters().then(setNavCounts);
  }, []);

  const paramTab = searchParams.get('tab') as BursaryDirectTab | null;
  const [activeTab, setActiveTab] = useState<BursaryDirectTab>(paramTab ?? 'bill');
  useEffect(() => {
    const next: BursaryDirectTab = paramTab === 'assigned' ? 'assigned' : 'bill';
    setActiveTab(next);
  }, [paramTab]);
  const goTab = (t: BursaryDirectTab) => {
    setSearchParams({ tab: t });
  };

  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [loading, setLoading] = useState(false);
  const [rows, setRows] = useState<FeeAssignmentOut[]>([]);
  const [total, setTotal] = useState(0);
  const [filterActive, setFilterActive] = useState<boolean | 'all'>(true);
  const [editingAssignment, setEditingAssignment] = useState<FeeAssignmentOut | null>(null);
  const [editModalOpen, setEditModalOpen] = useState(false);
  const [editForm, setEditForm] = useState({ overrideAmount: '', overrideDeadline: '', noteToStudent: '' });
  const [editSaving, setEditSaving] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<FeeAssignmentOut | null>(null);
  const [deleteLoading, setDeleteLoading] = useState(false);
  const [loadError, setLoadError] = useState('');

  function summarizeHttpError(err: any, fallback: string) {
    const data = (err as any)?.response?.data;
    const msg = data?.message ?? (typeof err === 'string' ? err : (err as Error)?.message);
    const details = Array.isArray(data?.details)
      ? data.details.map((d: any) => typeof d === 'string' ? d : d?.message ?? JSON.stringify(d))
      : [];
    return { kind: 'danger' as const, title: msg ?? fallback, details: details.length ? details : undefined, message: undefined };
  }

  type AlertState = { open: boolean; kind: 'info' | 'success' | 'warn' | 'danger'; title: string; message?: string; details?: string[]; };
  const [alert, setAlert] = useState<AlertState>({ open: false, kind: 'info', title: '' });
  const closeAlert = () => setAlert(s => ({ ...s, open: false }));
  const flashSuccess = (title: string, message?: string) => setAlert({ open: true, kind: 'success', title, message });
  const flashDanger = (title: string, e: any) => setAlert({ ...summarizeHttpError(e, title), open: true });

  const InvoiceStatusPill: React.FC<{ status?: string | null }> = ({ status }) => {
    const s = String(status ?? '').toUpperCase();
    if (!s) return <Badge tone="neutral">—</Badge>;
    return <StatusBadge status={s} label={s.replace('_', ' ')} />;
  };

  const UNSAFE_CANCEL_INVOICE_STATUSES = new Set(['PAID', 'PARTIALLY_PAID', 'REFUNDED', 'REVERSED', 'CANCELLED']);
  const canCancelInvoice = (a: FeeAssignmentOut): { ok: boolean; reason?: string } => {
    if (!a.invoice?.id) return { ok: false, reason: 'No invoice attached yet' };
    const status = String(a.invoice.status ?? '').toUpperCase();
    if (UNSAFE_CANCEL_INVOICE_STATUSES.has(status)) return { ok: false, reason: `Invoice status ${status} cannot be cancelled` };
    const amountPaid = Number((a.invoice as any)?.amountPaid ?? 0);
    if (amountPaid > 0) return { ok: false, reason: `Amount paid is ₦${amountPaid.toLocaleString()}; use reversal instead.` };
    return { ok: true };
  };
  const [cancelInvDialogOpen, setCancelInvDialogOpen] = useState(false);
  const [cancelInvTarget, setCancelInvTarget] = useState<FeeAssignmentOut | null>(null);
  const [cancelInvReason, setCancelInvReason] = useState<CancelInvoiceReasonKey | ''>('');
  const [cancelInvWritten, setCancelInvWritten] = useState<string>('');
  const [cancelInvLoading, setCancelInvLoading] = useState(false);
  const [cancelInvError, setCancelInvError] = useState<string>('');
  const openCancelInvoiceDialog = (a: FeeAssignmentOut) => {
    setCancelInvTarget(a);
    setCancelInvReason('');
    setCancelInvWritten('');
    setCancelInvError('');
    setCancelInvDialogOpen(true);
  };
  const closeCancelInvoiceDialog = () => {
    setCancelInvDialogOpen(false);
    setCancelInvTarget(null);
  };
  const doCancelInvoice = async () => {
    if (!cancelInvTarget?.invoice?.id) return;
    if (!cancelInvReason) { setCancelInvError('Cancellation reason is required.'); return; }
    if (cancelInvReason === 'OTHER' && (cancelInvWritten.trim().length < 1)) {
      setCancelInvError('Written explanation is required when reason is "Other".');
      return;
    }
    setCancelInvLoading(true); setCancelInvError('');
    try {
      await cancelInvoiceApi(Number(cancelInvTarget.invoice.id), {
        reason: cancelInvReason,
        writtenExplanation: cancelInvReason === 'OTHER' ? cancelInvWritten.trim() : undefined,
      });
      closeCancelInvoiceDialog();
      flashSuccess(`Invoice ${cancelInvTarget.invoice.invoiceNumber ?? cancelInvTarget.invoice.id} cancelled.`, 'Server-side safety checks confirmed cancellation and wrote an auditable event. Invoice balance and receipts were NOT modified.');
      await fetchDirectAssignments();
    } catch (err: any) {
      const msg = err?.response?.data?.message || err?.message || String(err) || 'Cancellation failed.';
      setCancelInvError(msg.slice(0, 600));
    } finally { setCancelInvLoading(false); }
  };

  const fetchDirectAssignments = useCallback(async () => {
    setLoading(true);
    setLoadError('');
    try {
      const r = await feeApi.listAssignments({
        q: q.trim() || undefined,
        assignmentType: 'STUDENT',
        isActive: filterActive,
        page,
        pageSize,
      });
      setRows(r.assignments ?? []);
      setTotal(r.total ?? 0);
    } catch {
      setRows([]);
      setTotal(0);
      setLoadError('Something went wrong while loading assigned direct bills.');
    } finally {
      setLoading(false);
    }
  }, [q, page, pageSize, filterActive]);

  useEffect(() => {
    if (activeTab === 'assigned') fetchDirectAssignments();
  }, [activeTab, fetchDirectAssignments]);

  const totalPages = Math.max(1, Math.ceil(total / pageSize));

  const originPill = (a: FeeAssignmentOut) => (
    <Badge tone="brand" title={`Direct bill — Bursary assignment #${a.id}`}>
      DIRECT BILL
    </Badge>
  );

  const amount = (a: FeeAssignmentOut) => a.overrideAmount ?? a.fee?.amount ?? 0;
  const deadline = (a: FeeAssignmentOut) => a.overrideDeadline ?? a.fee?.paymentDeadline;

  const openEditModal = (a: FeeAssignmentOut) => {
    setEditingAssignment(a);
    setEditForm({
      overrideAmount: a.overrideAmount != null ? String(a.overrideAmount) : '',
      overrideDeadline: a.overrideDeadline ?? '',
      noteToStudent: a.noteToStudent ?? '',
    });
    setEditModalOpen(true);
  };

  const closeEditModal = () => {
    setEditModalOpen(false);
    setEditingAssignment(null);
    setEditSaving(false);
  };

  const handleEditSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingAssignment) return;
    setEditSaving(true);
    try {
      if (editForm.overrideAmount.trim() !== '') {
        const n = Number(editForm.overrideAmount);
        if (isNaN(n) || n < 0) {
          flashDanger('Invalid amount', {
            response: {
              data: {
                message: 'Please enter a valid amount (0 or greater), or leave blank to revert to fee template default.',
              },
            },
          });
          setEditSaving(false);
          return;
        }
      }
      const body: any = {};
      if (editForm.overrideAmount.trim() !== '') {
        body.overrideAmount = Number(editForm.overrideAmount);
      } else {
        body.overrideAmount = null;
      }
      if (editForm.overrideDeadline) {
        body.overrideDeadline = editForm.overrideDeadline;
      } else {
        body.overrideDeadline = null;
      }
      body.noteToStudent = editForm.noteToStudent || null;
      await feeApi.updateAssignment(editingAssignment.id, body);
      closeEditModal();
      flashSuccess('Direct bill updated', 'Amount, deadline and note to student updated successfully.');
      await fetchDirectAssignments();
    } catch (e) {
      flashDanger('Could not save changes to direct bill', e);
      setEditSaving(false);
    }
  };

  const handleToggleActive = async (a: FeeAssignmentOut) => {
    try {
      if (a.isActive) {
        await feeApi.disableAssignment(a.id);
      } else {
        await feeApi.enableAssignment(a.id);
      }
      await fetchDirectAssignments();
    } catch (e) {
      flashDanger('Could not change active status for direct bill', e);
    }
  };

  const handleDelete = async (a: FeeAssignmentOut) => {
    setDeleteLoading(true);
    try {
      await feeApi.deleteAssignment(a.id);
      setDeleteTarget(null);
      flashSuccess('Direct bill deleted', 'Related UNPAID invoices were removed.');
      await fetchDirectAssignments();
    } catch (e) {
      flashDanger('Could not delete direct bill', e);
    } finally {
      setDeleteLoading(false);
    }
  };

  const toDateInput = (d: string | null | undefined) => {
    if (!d) return '';
    try {
      const dt = new Date(d);
      if (isNaN(dt.getTime())) return '';
      const y = dt.getFullYear();
      const m = String(dt.getMonth() + 1).padStart(2, '0');
      const day = String(dt.getDate()).padStart(2, '0');
      return `${y}-${m}-${day}`;
    } catch {
      return '';
    }
  };

  return (
    <PortalShell
      role={role}
      activePath={location.pathname + location.search}
      brand={brand}
      userText={userText}
      userEmail={user?.email ?? undefined}
      onLogout={onLogout}
      userPermissions={(user?.permissions as string[]) ?? []}
      showGlobalSearch
      navCounters={navCounts}
    >
      <div className="w-full space-y-6">
        <PageHeader
          title={activeTab === 'bill' ? 'Bill a Student (Direct)' : 'Direct Bills Assigned'}
          description="Issue a guided direct bill to a student and manage every bill you have assigned."
          actions={
            <Button variant="secondary" onClick={() => navigate(dashboardTo)}>
              Dashboard
            </Button>
          }
          tabs={
            <Tabs
              variant="pill"
              value={activeTab}
              onChange={(id) => goTab(id as BursaryDirectTab)}
              items={[
                { id: 'bill', label: 'Bill a Student' },
                { id: 'assigned', label: 'Assigned' },
              ]}
            />
          }
        />

        {activeTab === 'bill' && (
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
            <Card className="lg:col-span-2">
              <CardBody>
                <DirectBillForm
                  actorRole={role}
                  onSuccess={() => {
                    /* reload assigned list in background */
                    fetchDirectAssignments();
                  }}
                />
              </CardBody>
            </Card>
            <div className="space-y-4">
              <Card>
                <CardHeader>
                  <CardTitle className="flex items-center gap-2">
                    <FileText className="h-5 w-5 text-warning" aria-hidden="true" />
                    What happens when you submit
                  </CardTitle>
                </CardHeader>
                <CardBody>
                  <ol className="list-decimal space-y-1.5 pl-5 text-helper leading-relaxed text-ink-600">
                    <li>
                      Student is resolved by matric and validated as{' '}
                      <strong>ACTIVE</strong> (inactive students are rejected).
                    </li>
                    <li>
                      A FeeAssignment record is created with{' '}
                      <code className="rounded border border-warning-line bg-warning-soft px-1 font-mono">
                        STUDENT
                      </code>{' '}
                      target + linked to the student ID.
                    </li>
                    <li>
                      An unpaid invoice is generated atomically and numbered sequentially (row-lock
                      to avoid gaps).
                    </li>
                    <li>
                      Two Audit Log rows are written inside the same transaction — FEE_ASSIGNED and
                      INVOICE_GENERATED — for forensics.
                    </li>
                    <li>
                      Email notification is queued to the student's registered email (non-blocking;
                      SMTP errors are swallowed silently so the response still returns).
                    </li>
                    <li>
                      The student sees this charge <strong>immediately</strong> pinned to the top of
                      their Make Payment catalogue with a DIRECT BILL badge, and also in their
                      Invoices / Payment History list with origin DIRECT_BILL.
                    </li>
                  </ol>
                </CardBody>
              </Card>
              <Card>
                <CardBody className="space-y-2 text-helper text-ink-600">
                  <div className="text-body-sm font-semibold text-ink-900">
                    Re-submitting the same bill
                  </div>
                  <p className="leading-relaxed">
                    Double-posting is safe. The endpoint applies three-layer idempotency: identical{' '}
                    <code className="font-mono">(studentId, feeId, active)</code> assignment, unique{' '}
                    <code className="font-mono">(studentId, feeId, session)</code> invoice, and the
                    Idempotency-Key HTTP header when available. Repeating the request returns{' '}
                    <span className="inline-block rounded border border-info-line bg-info-soft px-1.5 text-info">
                      created=false
                    </span>{' '}
                    with the existing invoice reference.
                  </p>
                </CardBody>
              </Card>
            </div>
          </div>
        )}

        {activeTab === 'assigned' && (
          <div className="space-y-4">
            {alert.open && (
              <Alert
                tone={
                  alert.kind === 'success'
                    ? 'success'
                    : alert.kind === 'warn'
                    ? 'warning'
                    : alert.kind === 'danger'
                    ? 'danger'
                    : 'info'
                }
                title={alert.title}
                action={
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label="Dismiss"
                    onClick={closeAlert}
                  >
                    <X className="h-4 w-4" aria-hidden="true" />
                  </Button>
                }
              >
                {alert.message && <p>{alert.message}</p>}
                {alert.details && alert.details.length > 0 && (
                  <ul className="mt-1.5 list-disc space-y-0.5 pl-4">
                    {alert.details.map((d, i) => (
                      <li key={i}>{d}</li>
                    ))}
                  </ul>
                )}
              </Alert>
            )}
            <Card>
              <CardBody className="grid grid-cols-1 items-end gap-3 sm:grid-cols-2 lg:grid-cols-6">
                <Field label="Status" htmlFor="direct-filter-status">
                  <Select
                    id="direct-filter-status"
                    value={filterActive === 'all' ? 'all' : filterActive ? 'true' : 'false'}
                    onChange={(e) => {
                      const v = e.target.value;
                      setFilterActive(v === 'all' ? 'all' : v === 'true');
                      setPage(1);
                    }}
                  >
                    <option value="true">Active only</option>
                    <option value="false">Inactive only</option>
                    <option value="all">All</option>
                  </Select>
                </Field>
                <Field label="Search" htmlFor="direct-filter-search" className="sm:col-span-2">
                  <Input
                    id="direct-filter-search"
                    type="search"
                    leadingIcon={<Search className="h-4 w-4" aria-hidden="true" />}
                    placeholder="Matric number, fee code, department…"
                    value={q}
                    onChange={(e) => {
                      setQ(e.target.value);
                      setPage(1);
                    }}
                  />
                </Field>
                <Field label="Per page" htmlFor="direct-filter-pagesize">
                  <Select
                    id="direct-filter-pagesize"
                    value={pageSize}
                    onChange={(e) => {
                      setPageSize(Number(e.target.value));
                      setPage(1);
                    }}
                  >
                    {[10, 25, 50, 100].map((n) => (
                      <option key={n} value={n}>
                        {n}
                      </option>
                    ))}
                  </Select>
                </Field>
                <div className="flex flex-wrap items-end gap-2 sm:col-span-2 sm:justify-end">
                  <Button
                    variant="secondary"
                    leadingIcon={
                      <RefreshCw
                        className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`}
                        aria-hidden="true"
                      />
                    }
                    onClick={fetchDirectAssignments}
                  >
                    Refresh
                  </Button>
                  <div className="flex items-center gap-2 text-body-sm text-ink-500">
                    <span>Page</span>
                    <Input
                      type="number"
                      min={1}
                      aria-label="Page number"
                      value={page}
                      onChange={(e) =>
                        setPage(Math.max(1, Math.min(totalPages, Number(e.target.value) || 1)))
                      }
                      className="w-16"
                    />
                    <span>of {totalPages}</span>
                  </div>
                </div>
              </CardBody>
            </Card>

            {loading ? (
              <TableWrap>
                <TableSkeleton rows={7} cols={9} />
              </TableWrap>
            ) : loadError ? (
              <TableWrap>
                <ErrorState
                  title="Could not load direct bills"
                  description="Something went wrong while loading assigned direct bills. Please try again."
                  action={
                    <Button variant="secondary" onClick={fetchDirectAssignments}>
                      Retry
                    </Button>
                  }
                />
              </TableWrap>
            ) : rows.length === 0 ? (
              <TableWrap>
                <EmptyState
                  icon={<FileText className="h-6 w-6" aria-hidden="true" />}
                  title="No direct bills yet"
                  description="Switch to the Bill a Student tab to issue the first one."
                  action={
                    <Button variant="secondary" onClick={() => goTab('bill')}>
                      Bill a Student
                    </Button>
                  }
                />
              </TableWrap>
            ) : (
              <>
                {/* Mobile result cards */}
                <div className="space-y-3 md:hidden">
                  {rows.map((a) => {
                    const c = canCancelInvoice(a);
                    return (
                      <Card key={a.id}>
                        <CardBody className="flex items-start justify-between gap-3">
                          <div className="min-w-0">
                            <div className="truncate font-medium text-ink-900">
                              {a.fee?.name ?? `Ad-hoc #${a.feeId}`}
                            </div>
                            <div className="mt-0.5 font-mono text-body-sm text-ink-500">
                              {a.fee?.feeCode ?? a.fee?.category?.code ?? '—'}
                            </div>
                            <div className="mt-1 truncate text-caption text-ink-500">
                              {studentFullName(a)} · {a.targetStudent?.matricNumber ?? '—'}
                            </div>
                            <div className="mt-1 text-body font-semibold tabular-nums text-ink-900">
                              {fmtNgn(amount(a))}
                            </div>
                            <div className="mt-1 text-caption text-ink-400">
                              Due {fmtDate(deadline(a))}
                            </div>
                            <div className="mt-2 flex flex-wrap items-center gap-2">
                              <Badge tone={a.isActive ? 'success' : 'neutral'}>
                                {a.isActive ? 'Active' : 'Inactive'}
                              </Badge>
                              <InvoiceStatusPill status={a.invoice?.status} />
                              {originPill(a)}
                            </div>
                          </div>
                          <DropdownMenu
                            triggerLabel="Row actions"
                            items={[
                              { id: 'edit', label: 'Edit', onClick: () => openEditModal(a) },
                              {
                                id: 'toggle',
                                label: a.isActive ? 'Disable' : 'Enable',
                                onClick: () => handleToggleActive(a),
                              },
                              {
                                id: 'delete',
                                label: 'Delete',
                                danger: true,
                                onClick: () => setDeleteTarget(a),
                              },
                              {
                                id: 'cancel-invoice',
                                label: 'Cancel invoice',
                                danger: true,
                                disabled: !c.ok,
                                onClick: () => openCancelInvoiceDialog(a),
                              },
                            ]}
                          />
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
                          <TH>Fee / Charge</TH>
                          <TH>
                            <div className="text-right">Amount</div>
                          </TH>
                          <TH className="hidden lg:table-cell">Due Date</TH>
                          <TH>Student</TH>
                          <TH className="hidden lg:table-cell">Matric / Dept</TH>
                          <TH>Active</TH>
                          <TH>Invoice</TH>
                          <TH className="hidden lg:table-cell">Origin</TH>
                          <TH>
                            <div className="text-right">Actions</div>
                          </TH>
                        </tr>
                      </THead>
                      <TBody>
                        {rows.map((a) => {
                          const c = canCancelInvoice(a);
                          return (
                            <TR key={a.id} className="align-top">
                              <TD>
                                <div className="font-medium text-ink-900">
                                  {a.fee?.name ?? `Ad-hoc #${a.feeId}`}
                                </div>
                                <div className="font-mono text-caption text-ink-500">
                                  {a.fee?.feeCode ?? a.fee?.category?.code ?? '—'}
                                </div>
                                <div className="mt-0.5 text-caption text-ink-500">
                                  {a.fee?.academicSession ?? '—'}
                                </div>
                              </TD>
                              <TD className="whitespace-nowrap text-right font-semibold tabular-nums text-ink-900">
                                {fmtNgn(amount(a))}
                                {a.overrideAmount && a.fee?.amount && String(a.overrideAmount) !== String(a.fee.amount) && (
                                  <div className="text-caption font-normal text-warning">overridden</div>
                                )}
                              </TD>
                              <TD className="hidden whitespace-nowrap tabular-nums text-ink-700 lg:table-cell">
                                {fmtDate(deadline(a))}
                              </TD>
                              <TD>
                                <div className="font-medium text-ink-900">{studentFullName(a)}</div>
                                <div className="text-caption text-ink-500">
                                  Assigned {fmtDate(a.assignedAt)}
                                </div>
                              </TD>
                              <TD className="hidden lg:table-cell">
                                <div className="font-mono text-caption text-ink-700">
                                  {a.targetStudent?.matricNumber ?? '—'}
                                </div>
                                {a.fee?.department && (
                                  <div className="mt-0.5 text-caption text-ink-500">
                                    {a.fee.department}
                                  </div>
                                )}
                              </TD>
                              <TD>
                                <Badge tone={a.isActive ? 'success' : 'neutral'}>
                                  {a.isActive ? 'Active' : 'Inactive'}
                                </Badge>
                              </TD>
                              <TD>
                                <div className="flex flex-col items-start gap-1.5">
                                  <InvoiceStatusPill status={a.invoice?.status} />
                                  <div className="font-mono text-caption text-ink-700">
                                    {a.invoice?.invoiceNumber ?? '—'}
                                  </div>
                                  <div className="text-caption text-ink-400">
                                    Assignment #{a.id}
                                  </div>
                                </div>
                              </TD>
                              <TD className="hidden whitespace-nowrap lg:table-cell">{originPill(a)}</TD>
                              <TD className="whitespace-nowrap">
                                <div className="flex flex-wrap items-center justify-end gap-1.5">
                                  <button
                                    type="button"
                                    onClick={() => openEditModal(a)}
                                    className="inline-flex items-center gap-1 rounded-control px-2 py-1 text-body-sm font-medium text-brand-600 transition-colors duration-[var(--dur-micro)] hover:bg-brand-50"
                                  >
                                    <Pencil className="h-3.5 w-3.5" aria-hidden="true" /> Edit
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => handleToggleActive(a)}
                                    className="inline-flex items-center gap-1 rounded-control px-2 py-1 text-body-sm font-medium text-ink-600 transition-colors duration-[var(--dur-micro)] hover:bg-line-100"
                                  >
                                    <Power className="h-3.5 w-3.5" aria-hidden="true" /> {a.isActive ? 'Disable' : 'Enable'}
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setDeleteTarget(a)}
                                    className="inline-flex items-center gap-1 rounded-control px-2 py-1 text-body-sm font-medium text-danger transition-colors duration-[var(--dur-micro)] hover:bg-danger-soft"
                                  >
                                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" /> Delete
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => c.ok && openCancelInvoiceDialog(a)}
                                    disabled={!c.ok}
                                    title={c.ok ? 'Cancel invoice' : (c.reason ?? 'Invoice not eligible')}
                                    className="inline-flex items-center gap-1 rounded-control px-2 py-1 text-body-sm font-medium text-danger transition-colors duration-[var(--dur-micro)] hover:bg-danger-soft disabled:cursor-not-allowed disabled:text-ink-400 disabled:hover:bg-transparent"
                                  >
                                    <AlertCircle className="h-3.5 w-3.5" aria-hidden="true" /> Cancel
                                  </button>
                                </div>
                              </TD>
                            </TR>
                          );
                        })}
                      </TBody>
                    </Table>
                  </TableWrap>
                </div>
              </>
            )}

            <div className="flex flex-col gap-1 px-1 py-1 text-body-sm text-ink-500 sm:flex-row sm:items-center sm:justify-between">
              <div>
                Showing {rows.length ? (page - 1) * pageSize + 1 : 0}–
                {Math.min(page * pageSize, total)} of {total} direct bills
              </div>
              <div className="flex items-center gap-3">
                <span>Invoice references appear when the invoice engine materializes them.</span>
              </div>
            </div>
          </div>
        )}
      </div>

      {editModalOpen && editingAssignment && (
        <Modal
          isOpen
          title="Edit Direct Bill"
          description="Changes are immediately reflected on the student bill list."
          size="lg"
          onClose={closeEditModal}
          footer={
            <div className="flex w-full items-center justify-end gap-2">
              <Button variant="secondary" disabled={editSaving} onClick={closeEditModal}>
                Cancel
              </Button>
              <Button
                type="submit"
                form="edit-direct-bill-form"
                loading={editSaving}
                leadingIcon={<Pencil className="h-4 w-4" aria-hidden="true" />}
              >
                {editSaving ? 'Saving…' : 'Save Changes'}
              </Button>
            </div>
          }
        >
          <form id="edit-direct-bill-form" onSubmit={handleEditSubmit} className="space-y-5">
            <div className="grid grid-cols-1 gap-3 rounded-control border border-line-200 bg-surface-muted px-4 py-3 sm:grid-cols-3">
              <div className="min-w-0">
                <div className="text-label uppercase tracking-wide text-ink-500">Student</div>
                <div className="truncate text-body-sm font-semibold text-ink-900">{studentFullName(editingAssignment)}</div>
                <div className="font-mono text-caption text-ink-500">{editingAssignment.targetStudent?.matricNumber ?? '—'}</div>
              </div>
              <div className="min-w-0">
                <div className="text-label uppercase tracking-wide text-ink-500">Fee / Charge</div>
                <div className="truncate text-body-sm font-semibold text-ink-900">{editingAssignment.fee?.name ?? `Ad-hoc #${editingAssignment.feeId}`}</div>
                <div className="truncate font-mono text-caption italic text-ink-500">{editingAssignment.fee?.feeCode ?? editingAssignment.fee?.category?.code ?? '—'}</div>
              </div>
              <div className="sm:text-right">
                <div className="text-label uppercase tracking-wide text-ink-500">Currently Charging</div>
                <div className="mt-0.5 inline-block rounded-badge bg-brand-50 px-3 py-1 text-body-sm font-semibold tabular-nums text-brand-700">
                  {fmtNgn(amount(editingAssignment))}
                </div>
              </div>
            </div>

            <Field
              label="Override Amount (NGN)"
              htmlFor="edit-override-amount"
              helper={
                <>
                  Editing amount? Leave blank to cancel override → template amount used:{' '}
                  <strong>{fmtNgn(editingAssignment.fee?.amount)}</strong>.
                </>
              }
            >
              <Input
                id="edit-override-amount"
                type="number"
                step="0.01"
                min={0}
                value={editForm.overrideAmount}
                onChange={(e) => setEditForm({ ...editForm, overrideAmount: e.target.value })}
                placeholder={editingAssignment.fee?.amount != null ? `Default: ${fmtNgn(editingAssignment.fee.amount)}` : 'Leave blank to use default'}
                leadingIcon={<DollarSign className="h-4 w-4" aria-hidden="true" />}
                className="tabular-nums"
              />
            </Field>

            <Field
              label="Override Deadline"
              htmlFor="edit-override-deadline"
              helper={
                <>
                  Template default deadline:{' '}
                  <strong>{fmtDate(editingAssignment.fee?.paymentDeadline)}</strong>. Leave blank to revert to template.
                </>
              }
            >
              <Input
                id="edit-override-deadline"
                type="date"
                value={toDateInput(editForm.overrideDeadline)}
                onChange={(e) => setEditForm({ ...editForm, overrideDeadline: e.target.value })}
                leadingIcon={<CalendarClock className="h-4 w-4" aria-hidden="true" />}
                className="tabular-nums"
              />
            </Field>

            <Field
              label={
                <span className="inline-flex items-center gap-1.5">
                  <FileText className="h-3.5 w-3.5 text-ink-400" aria-hidden="true" />
                  Note to Student
                </span>
              }
              htmlFor="edit-note-to-student"
              helper="This note appears highlighted on the student's Assigned Bills section (max 2000 chars)."
            >
              <Textarea
                id="edit-note-to-student"
                rows={4}
                maxLength={2000}
                value={editForm.noteToStudent}
                onChange={(e) => setEditForm({ ...editForm, noteToStudent: e.target.value })}
                placeholder="Optional note visible to the student on this bill…"
                className="resize-y"
              />
            </Field>
          </form>
        </Modal>
      )}

      <Modal
        isOpen={cancelInvDialogOpen}
        title={`Cancel Invoice ${cancelInvTarget?.invoice?.invoiceNumber ? `(${cancelInvTarget.invoice.invoiceNumber})` : cancelInvTarget?.invoice?.id ? `#${cancelInvTarget.invoice.id}` : ''}`}
        size="lg"
        onClose={() => { if (!cancelInvLoading) closeCancelInvoiceDialog(); }}
        footer={
          <div className="flex w-full justify-end gap-2">
            <Button variant="secondary" disabled={cancelInvLoading} onClick={closeCancelInvoiceDialog}>
              Cancel (close)
            </Button>
            <Button
              variant="destructive"
              loading={cancelInvLoading}
              disabled={cancelInvLoading || !cancelInvTarget?.invoice?.id || !cancelInvReason || (cancelInvReason === 'OTHER' && cancelInvWritten.trim().length < 1)}
              onClick={doCancelInvoice}
            >
              {cancelInvLoading ? 'Cancelling…' : 'Confirm Cancel Invoice'}
            </Button>
          </div>
        }
      >
        <div className="space-y-5 text-sm">
          <Alert tone="info">
            Invoice cancellation marks an unpaid invoice as CANCELLED for audit purposes. It does <strong>not</strong> modify
            General Ledger balances, generate a receipt, post settlements, or refund any previously paid amount. Server-side
            safety checks are the final arbiter and will reject cancellation if any money has been posted.
          </Alert>
          <Alert tone="danger">
            <div className="leading-relaxed">
              <div className="mb-1 font-semibold">Never auto-cancel an invoice.</div>
              Never cancel merely because a popup closed, time elapsed, a callback is missing, or you see no final provider
              reference. Always verify independently: receipts already issued, settlements posted, General Ledger financial
              entries, webhook evidence, and any provider dashboard reference before cancelling.
            </div>
          </Alert>
          {cancelInvTarget && (
            <dl className="grid grid-cols-1 gap-x-4 gap-y-3 rounded-control border border-line-200 bg-surface-muted px-4 py-3 text-caption md:grid-cols-2">
              <div>
                <dt className="text-label uppercase tracking-wide text-ink-500">Student</dt>
                <dd className="mt-0.5 font-medium text-ink-900">{studentFullName(cancelInvTarget)}</dd>
              </div>
              <div>
                <dt className="text-label uppercase tracking-wide text-ink-500">Matric / Dept</dt>
                <dd className="mt-0.5 font-medium text-ink-900">{cancelInvTarget.targetStudent?.matricNumber ?? '—'}{cancelInvTarget.fee?.department ? ` · ${cancelInvTarget.fee.department}` : ''}</dd>
              </div>
              <div>
                <dt className="text-label uppercase tracking-wide text-ink-500">Fee / Charge</dt>
                <dd className="mt-0.5 truncate font-medium text-ink-900">{cancelInvTarget.fee?.name ?? `Ad-hoc #${cancelInvTarget.feeId}`}</dd>
              </div>
              <div>
                <dt className="text-label uppercase tracking-wide text-ink-500">Amount Due</dt>
                <dd className="mt-0.5 font-medium tabular-nums text-ink-900">{fmtNgn(amount(cancelInvTarget))}</dd>
              </div>
              <div>
                <dt className="text-label uppercase tracking-wide text-ink-500">Invoice Status</dt>
                <dd className="mt-0.5"><InvoiceStatusPill status={cancelInvTarget.invoice?.status} /></dd>
              </div>
              <div>
                <dt className="text-label uppercase tracking-wide text-ink-500">Amount Paid</dt>
                <dd className={`mt-0.5 font-semibold tabular-nums ${Number((cancelInvTarget.invoice as any)?.amountPaid ?? 0) === 0 ? 'text-success' : 'text-danger'}`}>
                  {fmtNgn(Number((cancelInvTarget.invoice as any)?.amountPaid ?? 0))}
                </dd>
              </div>
            </dl>
          )}
          <Field label="Cancellation reason" htmlFor="cancel-inv-reason" required>
            <Select
              id="cancel-inv-reason"
              value={cancelInvReason}
              onChange={(e) => setCancelInvReason((e.target.value as CancelInvoiceReasonKey) || '')}
            >
              <option value="">— Select reason —</option>
              {CANCEL_INVOICE_REASONS.map((r) => (
                <option key={r.key} value={r.key}>{r.label}</option>
              ))}
            </Select>
          </Field>
          <Field
            label={<>Written explanation {cancelInvReason === 'OTHER' && <span className="text-danger" aria-hidden="true">*</span>}</>}
            htmlFor="cancel-inv-written"
          >
            <Textarea
              id="cancel-inv-written"
              rows={4}
              maxLength={2000}
              value={cancelInvWritten}
              onChange={(e) => setCancelInvWritten(e.target.value ?? '')}
              placeholder="Documented evidence, checks performed, or supporting rationale…"
              className="min-h-[100px] resize-y"
            />
          </Field>
          {cancelInvError && (
            <Alert tone="danger">
              <div className="whitespace-pre-wrap leading-relaxed">{cancelInvError}</div>
            </Alert>
          )}
        </div>
      </Modal>

      <ConfirmDialog
        isOpen={deleteTarget !== null}
        onClose={() => { if (!deleteLoading) setDeleteTarget(null); }}
        onConfirm={() => { if (deleteTarget) handleDelete(deleteTarget); }}
        title="Delete direct bill?"
        description="Related UNPAID invoices will be removed."
        objectLabel={deleteTarget ? (deleteTarget.fee?.name ?? `Ad-hoc #${deleteTarget.feeId}`) : undefined}
        destructive
        confirmLabel="Delete"
        loading={deleteLoading}
      />
    </PortalShell>
  );
};

const DirectBillingWrappedBase: React.FC<{ role: 'BURSARY' | 'ADMIN' }> = ({ role }) => {
  const { user, logout } = useAuth();
  const dashboardTo = role === 'ADMIN' ? '/admin/dashboard' : '/bursary/dashboard';
  const brand = role === 'ADMIN' ? i18n.portals.admin.dashboardBrand : i18n.portals.bursary.dashboardBrand;
  const userText = role === 'ADMIN'
    ? i18n.portals.admin.dashboardGreeting(`${user?.firstName ?? ''} ${user?.lastName ?? ''}`.trim() || 'Admin')
    : `Bursary: ${user?.firstName ?? ''} ${user?.lastName ?? ''}`.trim();
  return (
    <BursaryDirectBillingPage
      role={role}
      brand={brand}
      userText={userText}
      onLogout={logout}
      dashboardTo={dashboardTo}
    />
  );
};

export const BursaryDirectBillingWrapped = () => <DirectBillingWrappedBase role="BURSARY" />;
export const AdminDirectBillingWrapped = () => <DirectBillingWrappedBase role="ADMIN" />;
export default BursaryDirectBillingPage;
