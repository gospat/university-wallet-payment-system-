// STAGE 5 F5 — Scheduled Reports (R20) — ADMIN-only CRUD table.
// Guard: hasPermission('REPORTS_SCHEDULE'). BURSARY never inherits it (explicitly excluded per perm manifest).
// CRUD: list / create (modal) / pause-resume / soft-delete (pause).

import React, { useEffect, useMemo, useState } from 'react';
import PortalShell from '../../components/PortalShell';
import Modal from '../../components/Modal';
import { useAuth } from '../../context/AuthContext';
import { navCounters, NavCounters } from '../../services/api';
import { i18n } from '../../i18n/en';
import {
  Plus, PauseCircle, PlayCircle, FileSpreadsheet, FileText,
  CheckCircle2, Clock, Trash2, Edit3, Calendar, Mail, ShieldAlert,
} from 'lucide-react';
import {
  listScheduledReports, createScheduledReport, updateScheduledReport, pauseScheduledReport,
} from '../../services/reportsApi';
import {
  Alert, Badge, Button, Card, CardBody, DropdownMenu, EmptyState, ErrorState,
  Field, Input, PageHeader, Select, Stat, Table, TableSkeleton, TableWrap,
  TBody, TD, Textarea, TH, THead, TR, useToast,
} from '../../components/ui';
import type { MenuItem } from '../../components/ui';

type Role = 'BURSARY' | 'ADMIN';
export interface ScheduledReportsPageProps { role: Role; activePath: string; }

// Flag-aware capability check. Only a PROTECTED SUPER ADMIN
// (`role === 'ADMIN' && isSuperAdmin === true`) bypasses; a NORMAL ADMIN is
// evaluated against its effective permissions exactly like BURSARY.
const hasPerm = (p: string, perms?: string[], isSuperAdmin?: boolean) => {
  if (isSuperAdmin === true) return true;
  return perms?.includes(p) ?? false;
};

type FrequencyType = 'DAILY_COLLECTION_SUMMARY' | 'WEEKLY_COLLECTION' | 'MONTHLY_REVENUE' | 'MONTHLY_RECONCILIATION' | 'OUTSTANDING_PAYMENTS' | 'CUSTOM_CRON';
const FREQ_LABELS: Record<FrequencyType, string> = {
  DAILY_COLLECTION_SUMMARY: 'Daily Collection Summary',
  WEEKLY_COLLECTION: 'Weekly Collections',
  MONTHLY_REVENUE: 'Monthly Revenue',
  MONTHLY_RECONCILIATION: 'Monthly Reconciliation',
  OUTSTANDING_PAYMENTS: 'Outstanding Payments Reminder',
  CUSTOM_CRON: 'Custom Cron',
};
const FREQ_CRON_DEFAULTS: Record<Exclude<FrequencyType, 'CUSTOM_CRON'>, string> = {
  DAILY_COLLECTION_SUMMARY: '0 1 * * *',
  WEEKLY_COLLECTION: '0 2 * * 1',
  MONTHLY_REVENUE: '0 3 1 * *',
  MONTHLY_RECONCILIATION: '0 4 1 * *',
  OUTSTANDING_PAYMENTS: '0 6 * * 3',
};

const REPORT_TYPE_OPTIONS: Array<{ value: string; label: string }> = [
  { value: 'daily-collections', label: 'Daily Collections' },
  { value: 'monthly-collections', label: 'Monthly Collections' },
  { value: 'payment-register', label: 'Master Payment Register' },
  { value: 'revenue-by-bill', label: 'Revenue by Bill' },
  { value: 'outstanding-debtors', label: 'Outstanding Debtors' },
  { value: 'refunds', label: 'Refund Report' },
  { value: 'settlement', label: 'Settlement Report' },
  { value: 'reconciliation-exceptions', label: 'Reconciliation Exceptions' },
];

const FREQUENCY_OPTIONS: Array<{ value: FrequencyType; label: string }> = [
  { value: 'DAILY_COLLECTION_SUMMARY', label: FREQ_LABELS.DAILY_COLLECTION_SUMMARY },
  { value: 'WEEKLY_COLLECTION', label: FREQ_LABELS.WEEKLY_COLLECTION },
  { value: 'MONTHLY_REVENUE', label: FREQ_LABELS.MONTHLY_REVENUE },
  { value: 'MONTHLY_RECONCILIATION', label: FREQ_LABELS.MONTHLY_RECONCILIATION },
  { value: 'OUTSTANDING_PAYMENTS', label: FREQ_LABELS.OUTSTANDING_PAYMENTS },
  { value: 'CUSTOM_CRON', label: FREQ_LABELS.CUSTOM_CRON },
];

type CreateForm = {
  frequency: FrequencyType;
  reportType: string;
  subjectLine: string;
  format: 'XLSX' | 'PDF' | 'BOTH';
  recipientsText: string;
  cron: string;
  isActive: boolean;
};

const ScheduledReportsPage: React.FC<ScheduledReportsPageProps> = ({ role, activePath }) => {
  const { user, logout } = useAuth();
  const toast = useToast();
  const userPerms = (user?.permissions as string[] | undefined) ?? [];
  const isSuperAdmin = user?.role === 'ADMIN' && (user as any)?.isSuperAdmin === true;
  const [navCounts, setNavCounts] = useState<NavCounters>({});
  const [loading, setLoading] = useState(true);
  const [rows, setRows] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [page, setPage] = useState<number>(1);
  const [pageSize] = useState<number>(50);
  const [total, setTotal] = useState<number>(0);
  const [showCreate, setShowCreate] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [form, setForm] = useState<CreateForm>({
    frequency: 'DAILY_COLLECTION_SUMMARY',
    reportType: 'daily-collections',
    subjectLine: 'Daily Collection Summary',
    format: 'XLSX',
    recipientsText: '',
    cron: FREQ_CRON_DEFAULTS.DAILY_COLLECTION_SUMMARY,
    isActive: true,
  });

  useEffect(() => { navCounters().then(setNavCounts).catch(() => {}); }, []);

  const canSchedule = hasPerm('REPORTS_SCHEDULE', userPerms, isSuperAdmin);

  const fetchData = () => {
    if (!canSchedule) { setLoading(false); return; }
    let mounted = true; setLoading(true); setErr(null);
    listScheduledReports({ page, pageSize })
      .then((d: any) => {
        if (!mounted) return;
        const r = Array.isArray(d) ? d : d.rows ?? d.data ?? [];
        setRows(r);
        const t = d?.total ?? d?.count ?? r.length;
        setTotal(typeof t === 'number' ? t : Number(t) || 0);
      })
      .catch((e: any) => { if (mounted) setErr(String(e?.message ?? e).slice(0, 250)); })
      .finally(() => { if (mounted) setLoading(false); });
    return () => { mounted = false; };
  };

  useEffect(fetchData, [page, pageSize, canSchedule]);

  const brand = role === 'BURSARY' ? i18n.portals.bursary.dashboardBrand : i18n.portals.admin.dashboardBrand;
  const userText = role === 'BURSARY'
    ? `Bursary: ${user?.firstName ?? ''} ${user?.lastName ?? ''}`.trim()
    : i18n.portals.admin.dashboardGreeting(`${user?.firstName ?? ''} ${user?.lastName ?? ''}`.trim() || 'Admin');

  const resetForm = () => {
    setForm({
      frequency: 'DAILY_COLLECTION_SUMMARY',
      reportType: 'daily-collections',
      subjectLine: 'Daily Collection Summary',
      format: 'XLSX',
      recipientsText: '',
      cron: FREQ_CRON_DEFAULTS.DAILY_COLLECTION_SUMMARY,
      isActive: true,
    });
    setEditingId(null);
  };

  const openCreate = () => { resetForm(); setShowCreate(true); };
  const closeCreate = () => { setShowCreate(false); resetForm(); };

  const openEdit = (r: any) => {
    setEditingId(Number(r.id) || null);
    const recips = Array.isArray(r.recipients) ? r.recipients.join(', ') : typeof r.recipients === 'string' ? r.recipients : '';
    setForm({
      frequency: (r.frequency as FrequencyType) || 'CUSTOM_CRON',
      reportType: r.reportType || r.report_key || 'daily-collections',
      subjectLine: r.subjectLine || r.subject || '',
      format: (r.format as any) || 'XLSX',
      recipientsText: recips,
      cron: r.cron || '* * * * *',
      isActive: r.isActive !== false,
    });
    setShowCreate(true);
  };

  const validate = (): string | null => {
    if (!form.frequency) return 'Frequency is required';
    if (!form.reportType) return 'Report type is required';
    if (!form.subjectLine.trim()) return 'Subject line is required';
    if (!['XLSX', 'PDF', 'BOTH'].includes(form.format)) return 'Invalid format';
    const recips = form.recipientsText.split(/[,;\s]+/).map((s) => s.trim()).filter(Boolean);
    if (recips.length === 0) return 'At least one recipient email is required';
    if (recips.length > 50) return 'Maximum 50 recipients allowed';
    const emailRe = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    for (const e of recips) if (!emailRe.test(e)) return `Invalid email: ${e}`;
    if (form.frequency === 'CUSTOM_CRON') {
      const fields = (form.cron || '').trim().split(/\s+/);
      if (fields.length !== 5) return 'Custom cron must have exactly 5 fields';
    }
    return null;
  };

  const submitForm = async () => {
    const vErr = validate();
    if (vErr) { toast.error(vErr); return; }
    try {
      setSubmitting(true);
      const recips = form.recipientsText.split(/[,;\s]+/).map((s) => s.trim()).filter(Boolean);
      const cronFinal = form.frequency === 'CUSTOM_CRON'
        ? form.cron.trim()
        : (FREQ_CRON_DEFAULTS as any)[form.frequency] || form.cron;
      const body: any = {
        frequency: form.frequency,
        reportType: form.reportType,
        subjectLine: form.subjectLine.trim(),
        format: form.format,
        recipients: recips,
        cron: cronFinal,
        isActive: form.isActive,
        filters: {},
      };
      if (editingId != null) {
        await updateScheduledReport(editingId, body);
        toast.success('Scheduled report updated');
      } else {
        await createScheduledReport(body);
        toast.success('Scheduled report created');
      }
      closeCreate();
      fetchData();
    } catch (e: any) {
      toast.error('Save failed: ' + String(e?.message ?? e).slice(0, 180));
    } finally {
      setSubmitting(false);
    }
  };

  const togglePause = async (r: any) => {
    try {
      await pauseScheduledReport(Number(r.id));
      toast.info(`Scheduled report ${r.isActive === false ? 'resumed' : 'paused'}`);
      fetchData();
    } catch (e: any) {
      toast.error('Toggle failed: ' + String(e?.message ?? e).slice(0, 180));
    }
  };

  const freqDefaultCron = (f: FrequencyType) => {
    if (f === 'CUSTOM_CRON') return form.cron;
    return (FREQ_CRON_DEFAULTS as any)[f] || form.cron;
  };

  useEffect(() => {
    if (form.frequency && form.frequency !== 'CUSTOM_CRON') {
      setForm((f) => ({ ...f, cron: freqDefaultCron(f.frequency) }));
    }
  }, [form.frequency]);

  const statSummary = useMemo(() => {
    const active = rows.filter((r) => r.isActive !== false).length;
    const paused = rows.length - active;
    return { total: rows.length, active, paused };
  }, [rows]);

  const buildRowMenu = (r: any): MenuItem[] => {
    const active = r.isActive !== false;
    return [
      { id: 'edit', label: 'Edit', icon: <Edit3 className="h-4 w-4" aria-hidden="true" />, onClick: () => openEdit(r) },
      {
        id: 'toggle',
        label: active ? 'Pause' : 'Resume',
        icon: active
          ? <PauseCircle className="h-4 w-4" aria-hidden="true" />
          : <PlayCircle className="h-4 w-4" aria-hidden="true" />,
        onClick: () => togglePause(r),
      },
      {
        id: 'delete',
        label: 'Soft delete',
        icon: <Trash2 className="h-4 w-4" aria-hidden="true" />,
        danger: true,
        onClick: () => togglePause({ ...r, isActive: true }),
      },
    ];
  };

  const goPage = (delta: number) => setPage((p) => Math.max(1, p + delta));

  const content = (
    <div className="w-full space-y-6">
      <PageHeader
        breadcrumb={[
          { label: 'Reports Centre', to: '/bursary/reports/centre' },
          { label: 'Scheduled Reports' },
        ]}
        title="Scheduled Reports"
        description="Review and manage recurring report deliveries. Restricted to the REPORTS_SCHEDULE permission."
        actions={
          <Button
            leadingIcon={<Plus className="h-4 w-4" aria-hidden="true" />}
            disabled={!canSchedule}
            onClick={openCreate}
          >
            New Schedule
          </Button>
        }
      />

      {!canSchedule ? (
        <Alert
          tone="warning"
          icon={<ShieldAlert className="h-5 w-5" aria-hidden="true" />}
          title="Restricted: REPORTS_SCHEDULE permission required"
        >
          <p>
            This page is for ADMIN role only. The BURSARY role is explicitly excluded from
            scheduled-report management per the security manifest.
          </p>
          <p className="mt-1">
            If you believe this is in error, contact an Admin to grant{' '}
            <code className="font-mono">REPORTS_SCHEDULE</code>.
          </p>
        </Alert>
      ) : (
        <>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <Stat label="Total Schedules" value={statSummary.total.toLocaleString()} />
            <Stat
              label="Active"
              value={statSummary.active.toLocaleString()}
              tone="success"
              icon={<CheckCircle2 className="h-4 w-4" aria-hidden="true" />}
            />
            <Stat
              label="Paused"
              value={statSummary.paused.toLocaleString()}
              tone="warning"
              icon={<PauseCircle className="h-4 w-4" aria-hidden="true" />}
            />
          </div>

          {loading && rows.length === 0 ? (
            <TableWrap>
              <TableSkeleton rows={7} cols={6} />
            </TableWrap>
          ) : err ? (
            <TableWrap>
              <ErrorState
                title="Could not load scheduled reports"
                description="Something went wrong while loading scheduled reports. Please try again."
                action={<Button variant="secondary" onClick={() => { fetchData(); }}>Retry</Button>}
              />
            </TableWrap>
          ) : rows.length === 0 ? (
            <TableWrap>
              <EmptyState
                icon={<Calendar className="h-6 w-6" aria-hidden="true" />}
                title="No scheduled reports yet"
                description="Create a schedule to deliver reports automatically to your recipients."
                action={<Button leadingIcon={<Plus className="h-4 w-4" aria-hidden="true" />} onClick={openCreate}>New Schedule</Button>}
              />
            </TableWrap>
          ) : (
            <>
              <div className="space-y-3 md:hidden">
                {rows.map((r: any) => {
                  const recips = Array.isArray(r.recipients) ? r.recipients : typeof r.recipients === 'string' ? [r.recipients] : [];
                  const active = r.isActive !== false;
                  const paused = r.pausedAt || r.isActive === false;
                  return (
                    <Card key={String(r.id ?? Math.random())}>
                      <CardBody className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <div className="truncate font-medium text-ink-900">{r.subjectLine || r.subject || '—'}</div>
                          <div className="mt-0.5 font-mono text-caption text-ink-500">{r.reportType || r.report_key || ''}</div>
                          <div className="mt-1 text-caption text-ink-500">{(FREQ_LABELS as any)[r.frequency] || r.frequency || '—'}</div>
                          <div className="mt-1 inline-flex items-center gap-1.5 text-caption text-ink-600">
                            {['XLSX', 'BOTH'].includes(r.format) && <FileSpreadsheet className="h-3.5 w-3.5 text-success" aria-hidden="true" />}
                            {['PDF', 'BOTH'].includes(r.format) && <FileText className="h-3.5 w-3.5 text-danger" aria-hidden="true" />}
                            <span className="font-mono uppercase">{r.format || '—'}</span>
                          </div>
                          <div className="mt-1 flex items-center gap-1 text-caption text-ink-500">
                            <Mail className="h-3 w-3 shrink-0 text-ink-400" aria-hidden="true" />
                            <span className="truncate" title={recips.join(', ')}>
                              {recips.length > 0 ? `${recips[0]}${recips.length > 1 ? ` +${recips.length - 1}` : ''}` : '—'}
                            </span>
                          </div>
                          <div className="mt-2"><Badge tone={active ? 'success' : 'warning'} dot>{paused ? 'Paused' : 'Active'}</Badge></div>
                        </div>
                        <DropdownMenu triggerLabel="Row actions" items={buildRowMenu(r)} />
                      </CardBody>
                    </Card>
                  );
                })}
              </div>

              <div className="hidden md:block">
                <TableWrap>
                  <Table>
                    <THead>
                      <tr>
                        <TH>Report</TH>
                        <TH>Frequency</TH>
                        <TH className="hidden lg:table-cell">Cron</TH>
                        <TH>Format</TH>
                        <TH className="hidden lg:table-cell">Recipients</TH>
                        <TH className="hidden lg:table-cell">Last / Next</TH>
                        <TH>Status</TH>
                        <TH>Actions</TH>
                      </tr>
                    </THead>
                    <TBody>
                      {rows.map((r: any) => {
                        const recips = Array.isArray(r.recipients) ? r.recipients : typeof r.recipients === 'string' ? [r.recipients] : [];
                        const active = r.isActive !== false;
                        const paused = r.pausedAt || r.isActive === false;
                        return (
                          <TR key={String(r.id ?? Math.random())}>
                            <TD className="whitespace-nowrap">
                              <div className="font-medium text-ink-900">{r.subjectLine || r.subject || '—'}</div>
                              <div className="font-mono text-caption text-ink-500">{r.reportType || r.report_key || ''}</div>
                            </TD>
                            <TD className="whitespace-nowrap">{(FREQ_LABELS as any)[r.frequency] || r.frequency || '—'}</TD>
                            <TD className="hidden whitespace-nowrap font-mono text-caption text-ink-600 lg:table-cell">{r.cron || '—'}</TD>
                            <TD className="whitespace-nowrap">
                              <div className="inline-flex items-center gap-1.5">
                                {['XLSX', 'BOTH'].includes(r.format) && <FileSpreadsheet className="h-3.5 w-3.5 text-success" aria-hidden="true" />}
                                {['PDF', 'BOTH'].includes(r.format) && <FileText className="h-3.5 w-3.5 text-danger" aria-hidden="true" />}
                                <span className="font-mono uppercase">{r.format || '—'}</span>
                              </div>
                            </TD>
                            <TD className="hidden whitespace-nowrap lg:table-cell">
                              <div className="flex items-center gap-1">
                                <Mail className="h-3.5 w-3.5 shrink-0 text-ink-400" aria-hidden="true" />
                                <span className="max-w-[200px] truncate" title={recips.join(', ')}>
                                  {recips.length > 0 ? `${recips[0]}${recips.length > 1 ? ` +${recips.length - 1}` : ''}` : '—'}
                                </span>
                              </div>
                            </TD>
                            <TD className="hidden whitespace-nowrap font-mono text-caption text-ink-600 lg:table-cell">
                              <div><Clock className="mr-1 inline h-3 w-3 text-ink-400" aria-hidden="true" />{r.lastRunAt ? new Date(r.lastRunAt).toLocaleString() : '—'}</div>
                              <div className="text-brand-600">▸ {r.nextRunAt ? new Date(r.nextRunAt).toLocaleString() : '—'}</div>
                            </TD>
                            <TD className="whitespace-nowrap"><Badge tone={active ? 'success' : 'warning'} dot>{paused ? 'Paused' : 'Active'}</Badge></TD>
                            <TD className="whitespace-nowrap"><DropdownMenu triggerLabel="Row actions" items={buildRowMenu(r)} /></TD>
                          </TR>
                        );
                      })}
                    </TBody>
                  </Table>
                </TableWrap>
              </div>
            </>
          )}

          <div className="flex flex-col gap-4 px-1 py-1 text-body-sm text-ink-500 sm:flex-row sm:items-center sm:justify-between">
            <div>{Math.min(page * pageSize, total).toLocaleString()} of {total.toLocaleString()}</div>
            <div className="flex items-center gap-2">
              <Button size="sm" variant="secondary" onClick={() => goPage(-1)} disabled={page <= 1 || loading}>Prev</Button>
              <span className="min-w-[4rem] text-center font-medium text-ink-900">Page {page}</span>
              <Button size="sm" variant="secondary" onClick={() => goPage(+1)} disabled={page * pageSize >= total}>Next</Button>
            </div>
          </div>
        </>
      )}

      <Modal
        isOpen={showCreate && canSchedule}
        onClose={closeCreate}
        title={editingId != null ? 'Edit Scheduled Report' : 'New Scheduled Report'}
        size="lg"
        footer={
          <>
            <Button variant="secondary" onClick={closeCreate}>Cancel</Button>
            <Button
              loading={submitting}
              leadingIcon={<Plus className="h-4 w-4" aria-hidden="true" />}
              onClick={submitForm}
            >
              {editingId != null ? 'Save Changes' : 'Create Schedule'}
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field label="Frequency" htmlFor="sr-frequency" required>
              <Select
                id="sr-frequency"
                value={form.frequency}
                onChange={(e) => setForm({ ...form, frequency: e.target.value as FrequencyType })}
              >
                {FREQUENCY_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value}>{o.label}</option>
                ))}
              </Select>
            </Field>
            <Field label="Report Type" htmlFor="sr-report-type" required>
              <Select
                id="sr-report-type"
                value={form.reportType}
                onChange={(e) => setForm({ ...form, reportType: e.target.value })}
              >
                {REPORT_TYPE_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value}>{o.label}</option>
                ))}
              </Select>
            </Field>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field label="Email Subject Line" htmlFor="sr-subject" required>
              <Input
                id="sr-subject"
                type="text"
                value={form.subjectLine}
                placeholder="[Bursary] Daily Collection Summary"
                onChange={(e) => setForm({ ...form, subjectLine: e.target.value })}
              />
            </Field>
            <div className="space-y-1.5">
              <span className="block text-label text-ink-700">
                Format <span className="text-danger" aria-hidden="true">*</span>
              </span>
              <div className="flex items-center gap-2 pt-1">
                {(['XLSX', 'PDF', 'BOTH'] as const).map((f) => (
                  <label
                    key={f}
                    className={`inline-flex cursor-pointer items-center gap-1.5 rounded-control border px-3 py-1.5 text-body-sm font-medium ${
                      form.format === f
                        ? 'border-brand-500 bg-brand-50 text-brand-700'
                        : 'border-line-300 bg-surface text-ink-700 hover:border-brand-200'
                    }`}
                  >
                    <input
                      type="radio"
                      className="accent-brand-500"
                      name="fmt"
                      checked={form.format === f}
                      onChange={() => setForm({ ...form, format: f })}
                    />
                    {f === 'XLSX' && <FileSpreadsheet className="h-3.5 w-3.5" aria-hidden="true" />}
                    {f === 'PDF' && <FileText className="h-3.5 w-3.5" aria-hidden="true" />}
                    {f}
                  </label>
                ))}
              </div>
            </div>
          </div>

          <Field
            label="Recipient Emails"
            htmlFor="sr-recipients"
            required
            helper={`${form.recipientsText.split(/[,;\s]+/).filter(Boolean).length} recipients entered (comma or semicolon separated, max 50)`}
          >
            <Textarea
              id="sr-recipients"
              rows={3}
              className="font-mono"
              value={form.recipientsText}
              placeholder="finance@university.edu.ng, bursar@university.edu.ng, auditor@university.edu.ng"
              onChange={(e) => setForm({ ...form, recipientsText: e.target.value })}
            />
          </Field>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field
              label={`Cron Schedule ${form.frequency === 'CUSTOM_CRON' ? '(5-field custom)' : '(derived from frequency, editable only when Custom)'}`}
              htmlFor="sr-cron"
              helper="Field order: minute hour day-of-month month day-of-week"
            >
              <Input
                id="sr-cron"
                type="text"
                className="font-mono"
                value={form.cron}
                disabled={form.frequency !== 'CUSTOM_CRON'}
                placeholder="0 1 * * *"
                onChange={(e) => setForm({ ...form, cron: e.target.value })}
              />
            </Field>
            <div className="space-y-1.5">
              <span className="block text-label text-ink-700">Status</span>
              <label htmlFor="sr-active" className="flex cursor-pointer items-center gap-2 pt-1.5 text-body text-ink-700">
                <input
                  id="sr-active"
                  type="checkbox"
                  className="h-4 w-4 rounded border-line-300 accent-brand-500"
                  checked={form.isActive}
                  onChange={(e) => setForm({ ...form, isActive: e.target.checked })}
                />
                Enabled (schedule will tick on next cron match)
              </label>
            </div>
          </div>
        </div>
      </Modal>
    </div>
  );

  return (
    <PortalShell role={role} activePath={activePath} brand={brand} userText={userText} userEmail={user?.email}
      onLogout={logout} userPermissions={userPerms} navCounters={navCounts} showGlobalSearch>
      {content}
    </PortalShell>
  );
};

export default ScheduledReportsPage;
