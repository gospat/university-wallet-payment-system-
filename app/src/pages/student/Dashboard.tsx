import React, { useEffect, useState, useMemo } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  Download,
  BookOpen,
  Building2,
  GraduationCap,
  FileText,
  Receipt,
  ChevronLeft,
  ChevronRight,
  Layers,
  Banknote,
  ArrowRight,
  CreditCard,
  Clock,
  Wallet,
  ShieldCheck,
} from 'lucide-react';
import Modal from '../../components/Modal';
import PortalShell from '../../components/PortalShell';
import { i18n } from '../../i18n/en';
import {
  PageHeader,
  Card,
  Stat,
  Tabs,
  TableWrap,
  Table,
  THead,
  TBody,
  TR,
  TH,
  TD,
  Badge,
  StatusBadge,
  EmptyState,
  ErrorState,
  TableSkeleton,
  Button,
} from '../../components/ui';
import { useAuth } from '../../context/AuthContext';
import { getAccessToken } from '../../utils/tokenStore';
import api from '../../services/api';
import studentFeeApi, {
  type InvoiceSummary,
  type ReceiptSummary,
  type FeeScheduleResponse,
} from '../../services/studentFees';

const naira = (v: string | number) => {
  const n = Number(v);
  if (!isFinite(n)) return '₦0.00';
  return `₦${n.toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
};

const fmtDateShort = (d: any) => {
  if (!d) return '—';
  try {
    return new Date(d).toLocaleDateString('en-NG', { year: 'numeric', month: 'short', day: 'numeric' });
  } catch {
    return '—';
  }
};

const INVOICE_FILTERS = [
  { key: 'ALL', label: 'All attempts' },
  { key: 'PAID', label: 'Paid' },
  { key: 'PARTIALLY_PAID', label: 'Partial' },
  { key: 'PENDING', label: 'Pending' },
  { key: 'FAILED', label: 'Failed' },
  { key: 'CANCELLED', label: 'Cancelled' },
];

const RECEIPT_FILTERS = [
  { key: 'ALL', label: 'All receipts' },
  { key: 'ACTIVE', label: 'Valid only' },
  { key: 'VOIDED', label: 'Voided only' },
];

const STUDENT_DASH_TABS = [
  { id: 'overview', label: 'Overview', icon: Layers },
  { id: 'invoices', label: 'Payment History', icon: FileText },
  { id: 'receipts', label: 'Receipts', icon: Receipt },
] as const;

type TabId = (typeof STUDENT_DASH_TABS)[number]['id'];

const PAGE_SIZE = 10;

const StudentDashboard: React.FC = () => {
  const { user, logout } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();

  const fullName = useMemo(() => {
    if (!user) return 'Student';
    return `${user.firstName ?? ''} ${user.lastName ?? ''}`.trim() || user.email || 'Student';
  }, [user]);
  const brand = i18n.portals.student.dashboardBrand;

  // ---------- T19: Fee/Invoice/Receipt state --------------------------------
  const [schedule, setSchedule] = useState<FeeScheduleResponse | null>(null);
  const [scheduleLoading, setScheduleLoading] = useState(true);
  const [scheduleError, setScheduleError] = useState<string | null>(null);

  const [activeTab, setActiveTab] = useState<TabId>('overview');

  // Invoices
  const [invoices, setInvoices] = useState<InvoiceSummary[]>([]);
  const [invLoading, setInvLoading] = useState(false);
  const [invTotal, setInvTotal] = useState(0);
  const [invPage, setInvPage] = useState(1);
  const [invFilter, setInvFilter] = useState<string>('PAID');

  // Receipts
  const [receipts, setReceipts] = useState<ReceiptSummary[]>([]);
  const [rcptLoading, setRcptLoading] = useState(false);
  const [rcptTotal, setRcptTotal] = useState(0);
  const [rcptPage, setRcptPage] = useState(1);
  const [rcptFilter, setRcptFilter] = useState<string>('ALL');

  // ---------- Modal State (receipts) -----------------------------
  const [alertModal, setAlertModal] = useState({
    isOpen: false,
    title: '',
    message: '',
    type: 'error' as 'error' | 'success',
  });

  const showAlert = (
    title: string,
    message: string,
    type: 'error' | 'success' = 'error',
  ) => {
    setAlertModal({ isOpen: true, title, message, type });
  };

  // ---------- Derived aggregates from schedule -----------------------------
  const kpis = useMemo(() => {
    const s = schedule?.schedule || [];
    let paid = 0;
    let outstanding = 0;
    let active = 0;
    for (const sess of s) {
      paid += Number(sess.totalPaid || 0);
      outstanding += Number(sess.totalOutstanding || 0);
      for (const row of sess.rows || []) {
        if (Number(row.balance || 0) > 0) active += 1;
      }
    }
    return { totalPaid: paid, outstanding, activeInvoices: active };
  }, [schedule]);

  // ---------- Initial load --------------------------------------------------
  useEffect(() => {
    void loadSchedule();
    void loadInvoices(1, invFilter);
    void loadReceipts(1, rcptFilter);
  }, []);

  // ---------- T19: Data loaders ---------------------------------------------
  const loadSchedule = async () => {
    setScheduleLoading(true);
    setScheduleError(null);
    try {
      const data = await studentFeeApi.schedule();
      setSchedule(data);
    } catch (err: any) {
      console.error(err);
      setScheduleError(err?.response?.data?.message || 'Could not load your fee schedule.');
    } finally {
      setScheduleLoading(false);
    }
  };

  const loadInvoices = async (page: number, filterKey: string) => {
    setInvLoading(true);
    try {
      const status = filterKey === 'ALL' ? undefined : filterKey;
      const resp = await studentFeeApi.listInvoices({
        page,
        pageSize: PAGE_SIZE,
        status,
        sort: 'createdAt',
        order: 'desc',
      });
      setInvoices(resp.invoices || []);
      setInvTotal(Number(resp.total || 0));
      setInvPage(page);
    } catch (err) {
      console.error(err);
    } finally {
      setInvLoading(false);
    }
  };

  const loadReceipts = async (page: number, filterKey: string) => {
    setRcptLoading(true);
    try {
      const params: any = { page, pageSize: PAGE_SIZE };
      if (filterKey === 'ACTIVE') params.isVoided = 'false';
      if (filterKey === 'VOIDED') params.isVoided = 'true';
      const resp = await studentFeeApi.listReceipts(params);
      setReceipts(resp.items || []);
      setRcptTotal(Number(resp.total || 0));
      setRcptPage(page);
    } catch (err) {
      console.error(err);
    } finally {
      setRcptLoading(false);
    }
  };

  const downloadFormalReceipt = async (r: ReceiptSummary) => {
    if (r.isVoided) {
      showAlert('Receipt Voided', 'This receipt was voided and cannot be downloaded. Contact Bursary for a replacement.');
      return;
    }
    try {
      const token = getAccessToken() ?? '';
      const response = await api.get(`/students/receipts/${r.id}/download`, {
        responseType: 'blob',
        headers: { Accept: 'application/pdf', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      });
      const blob = new Blob([response.data], { type: 'application/pdf' });
      const url = window.URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.setAttribute('download', `receipt_${r.receiptNumber || r.id}.pdf`);
      document.body.appendChild(link);
      link.click();
      window.URL.revokeObjectURL(url);
      link.remove();
    } catch (err: any) {
      console.error(err);
      const msg =
        err?.response?.status === 410
          ? 'This receipt was voided. Contact Bursary for assistance.'
          : 'Failed to download receipt. Please try again later.';
      showAlert('Receipt Error', msg);
    }
  };

  const recentInvoices = useMemo(() => invoices.slice(0, 5), [invoices]);
  const recentReceipts = useMemo(() => receipts.slice(0, 5), [receipts]);

  const invTotalPages = Math.max(1, Math.ceil(invTotal / PAGE_SIZE));
  const rcptTotalPages = Math.max(1, Math.ceil(rcptTotal / PAGE_SIZE));

  const hasOutstanding = kpis.outstanding > 0;

  // §9 — the primary header action is derived from the balance state. While the
  // fee schedule is still loading (or failed) the balance is not yet known, so
  // the action stays on the primary "Pay" path; it only favours the fee
  // catalogue once we positively know nothing is owed. No financial logic is
  // changed — this reads the existing aggregate.
  const showBrowseCatalogue = !scheduleLoading && !scheduleError && !hasOutstanding;

  // =========================================================================
  // RENDER
  // =========================================================================
  return (
    <PortalShell
      role="STUDENT"
      activePath={location.pathname}
      userPermissions={[]}
      brand={brand}
      userText={fullName}
      userEmail={user?.email}
      onLogout={logout}
      showGlobalSearch={false}
    >
      <div className="w-full space-y-6">
        <PageHeader
          title={`Welcome back, ${user?.firstName || 'Student'}`}
          description={
            <span className="inline-flex flex-wrap items-center gap-x-3 gap-y-1">
              <span className="font-mono text-ink-700">{user?.matricNumber || 'N/A'}</span>
              {user?.program ? <span>{user.program}</span> : null}
            </span>
          }
          actions={
            showBrowseCatalogue ? (
              <Button
                variant="secondary"
                leadingIcon={<BookOpen className="h-4 w-4" />}
                onClick={() => navigate('/student/payments')}
              >
                Browse Fee Catalogue
              </Button>
            ) : (
              <Button
                accent="brand"
                leadingIcon={<CreditCard className="h-4 w-4" />}
                onClick={() => navigate('/student/payments')}
              >
                Pay Outstanding Fees
              </Button>
            )
          }
        />

        {/* Academic context — collapsed into a single compact card (§10) so the
            financial summary reaches the top of the mobile viewport sooner. */}
        <Card>
          <div className="grid grid-cols-1 divide-y divide-line-100 sm:grid-cols-3 sm:divide-x sm:divide-y-0">
            {[
              { icon: BookOpen, label: 'College', value: user?.college || 'N/A' },
              { icon: Building2, label: 'Department', value: user?.department || 'N/A' },
              { icon: GraduationCap, label: 'Programme', value: user?.program || 'N/A' },
            ].map((item) => (
              <div key={item.label} className="flex items-center gap-3 px-4 py-3">
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-control bg-brand-50 text-brand-600">
                  <item.icon className="h-4 w-4" aria-hidden="true" />
                </span>
                <div className="min-w-0">
                  <p className="text-caption uppercase tracking-wide text-ink-400">{item.label}</p>
                  <p className="truncate text-body-sm font-medium text-ink-900" title={String(item.value)}>
                    {item.value}
                  </p>
                </div>
              </div>
            ))}
          </div>
        </Card>

        {/* Financial status + primary action */}
        {scheduleLoading ? (
          <Card className="p-5">
            <div className="flex items-center gap-4">
              <span className="h-12 w-12 shrink-0 animate-pulse rounded-control bg-line-100" />
              <div className="flex-1 space-y-2">
                <span className="block h-4 w-48 animate-pulse rounded bg-line-100" />
                <span className="block h-3 w-72 animate-pulse rounded bg-line-100" />
              </div>
            </div>
          </Card>
        ) : scheduleError ? (
          <Card>
            <ErrorState
              title="Fee schedule unavailable"
              description={scheduleError}
              action={
                <Button variant="secondary" onClick={() => void loadSchedule()}>
                  Retry
                </Button>
              }
            />
          </Card>
        ) : hasOutstanding ? (
          <Card className="overflow-hidden border-warning-line bg-warning-soft">
            <div className="flex flex-col gap-4 p-5 sm:flex-row sm:items-center">
              <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-card bg-white text-warning shadow-card">
                <Clock className="h-6 w-6" />
              </span>
              <div className="min-w-0 flex-1">
                <p className="text-section text-ink-900">
                  Outstanding balance of {naira(kpis.outstanding)}
                </p>
                <p className="mt-0.5 text-body-sm text-ink-600">
                  You have {kpis.activeInvoices} invoice{kpis.activeInvoices === 1 ? '' : 's'} awaiting payment this
                  session. Settle outstanding fees to keep your account in good standing.
                </p>
              </div>
              <Button
                accent="brand"
                className="shrink-0"
                trailingIcon={<ArrowRight className="h-4 w-4" />}
                onClick={() => navigate('/student/payments')}
              >
                Pay Outstanding Fees
              </Button>
            </div>
          </Card>
        ) : (
          <Card className="overflow-hidden border-success-line bg-success-soft">
            <div className="flex flex-col gap-4 p-5 sm:flex-row sm:items-center">
              <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-card bg-white text-success shadow-card">
                <ShieldCheck className="h-6 w-6" />
              </span>
              <div className="min-w-0 flex-1">
                <p className="text-section text-ink-900">You have no outstanding balance</p>
                <p className="mt-0.5 text-body-sm text-ink-600">
                  All billed fees are settled. You can still browse the catalogue to pay additional fees at any time.
                </p>
              </div>
              <Button
                variant="secondary"
                className="shrink-0"
                trailingIcon={<ArrowRight className="h-4 w-4" />}
                onClick={() => navigate('/student/payments')}
              >
                Browse Fee Catalogue
              </Button>
            </div>
          </Card>
        )}

        {/* KPI cards */}
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <Stat
            label="Outstanding Balance"
            value={scheduleLoading || scheduleError ? '—' : naira(kpis.outstanding)}
            tone={hasOutstanding ? 'danger' : 'success'}
            icon={<Wallet className="h-4 w-4" />}
          />
          <Stat
            label="Amount Paid"
            value={scheduleLoading || scheduleError ? '—' : naira(kpis.totalPaid)}
            tone="success"
            icon={<Banknote className="h-4 w-4" />}
          />
          <Stat
            label="Active Invoices"
            value={scheduleLoading || scheduleError ? '—' : kpis.activeInvoices.toLocaleString()}
            tone="brand"
            icon={<Layers className="h-4 w-4" />}
          />
          <Stat
            label="Receipts Issued"
            value={rcptLoading ? '—' : rcptTotal.toLocaleString()}
            tone="neutral"
            icon={<Receipt className="h-4 w-4" />}
          />
        </div>

        {/* Tabs: Overview / Payment History / Receipts */}
        <Card className="overflow-hidden">
          <div className="px-4 pt-3 sm:px-5">
            <Tabs
              variant="underline"
              value={activeTab}
              onChange={(id) => setActiveTab(id as TabId)}
              items={STUDENT_DASH_TABS.map((t) => {
                const Icon = t.icon;
                return {
                  id: t.id,
                  label: (
                    <span className="inline-flex items-center gap-2">
                      <Icon className="h-4 w-4" />
                      {t.label}
                    </span>
                  ),
                };
              })}
            />
          </div>

          <div className="p-4 sm:p-6">
            {activeTab === 'overview' && (
              <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
                {/* Recent invoices */}
                <div>
                  <div className="mb-3 flex items-center justify-between">
                    <h3 className="inline-flex items-center gap-2 text-card-title text-ink-900">
                      <FileText className="h-4 w-4 text-ink-400" /> Recent Payment Attempts
                    </h3>
                    <Button variant="link" size="sm" onClick={() => setActiveTab('invoices')}>
                      View all
                    </Button>
                  </div>
                  <Card className="overflow-hidden">
                    {invLoading ? (
                      <TableSkeleton rows={4} cols={2} />
                    ) : !recentInvoices.length ? (
                      <EmptyState
                        icon={<FileText className="h-6 w-6" />}
                        title="No payment attempts yet"
                        description="Browse the fee catalogue to start a payment."
                        action={
                          <Button variant="secondary" size="sm" onClick={() => navigate('/student/payments')}>
                            Browse catalogue
                          </Button>
                        }
                      />
                    ) : (
                      <ul className="divide-y divide-line-100">
                        {recentInvoices.map((iv) => (
                          <li key={iv.id} className="flex items-start justify-between gap-3 px-4 py-3.5">
                            <div className="min-w-0">
                              <div className="truncate text-body font-medium text-ink-900">
                                {iv.fee?.name || `Invoice ${iv.invoiceNumber}`}
                              </div>
                              <div className="mt-0.5 font-mono text-caption text-ink-500">
                                {iv.invoiceNumber} · {fmtDateShort(iv.dueDate)}
                              </div>
                              <div className="mt-0.5 text-caption text-ink-500">
                                {iv.session || ''} {iv.semester ? `· ${iv.semester}` : ''}
                              </div>
                            </div>
                            <div className="shrink-0 text-right">
                              <div className="text-body font-semibold tabular-nums text-ink-900">
                                {naira(iv.balance)}
                              </div>
                              <div className="mt-1">
                                <StatusBadge
                                  status={iv.status}
                                  label={iv.status === 'PARTIALLY_PAID' ? 'PARTIAL' : iv.status}
                                />
                              </div>
                            </div>
                          </li>
                        ))}
                      </ul>
                    )}
                  </Card>
                </div>

                {/* Recent receipts */}
                <div>
                  <div className="mb-3 flex items-center justify-between">
                    <h3 className="inline-flex items-center gap-2 text-card-title text-ink-900">
                      <Receipt className="h-4 w-4 text-ink-400" /> Recent Receipts
                    </h3>
                    <Button variant="link" size="sm" onClick={() => setActiveTab('receipts')}>
                      View all
                    </Button>
                  </div>
                  <Card className="overflow-hidden">
                    {rcptLoading ? (
                      <TableSkeleton rows={4} cols={2} />
                    ) : !recentReceipts.length ? (
                      <EmptyState
                        icon={<Receipt className="h-6 w-6" />}
                        title="No receipts yet"
                        description="Complete a payment to receive a downloadable receipt."
                      />
                    ) : (
                      <ul className="divide-y divide-line-100">
                        {recentReceipts.map((r) => (
                          <li key={r.id} className="flex items-start justify-between gap-3 px-4 py-3.5">
                            <div className="min-w-0">
                              <div className="truncate font-mono text-body font-medium text-ink-900">
                                {r.receiptNumber}
                              </div>
                              <div className="mt-0.5 truncate text-caption text-ink-500">
                                {r.invoice?.fee?.name || 'Fee payment'}
                              </div>
                              <div className="mt-0.5 text-caption text-ink-500">{fmtDateShort(r.paidAt)}</div>
                            </div>
                            <div className="flex shrink-0 flex-col items-end gap-1.5">
                              <div className="text-body font-semibold tabular-nums text-ink-900">
                                {naira(r.paidAmount)}
                              </div>
                              <Badge tone={r.isVoided ? 'warning' : 'success'} dot>
                                {r.isVoided ? 'VOIDED' : 'VALID'}
                              </Badge>
                            </div>
                          </li>
                        ))}
                      </ul>
                    )}
                  </Card>
                </div>
              </div>
            )}

            {activeTab === 'invoices' && (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <Tabs
                    variant="pill"
                    value={invFilter}
                    onChange={(key) => {
                      setInvFilter(key);
                      void loadInvoices(1, key);
                    }}
                    items={INVOICE_FILTERS.map((f) => ({ id: f.key, label: f.label }))}
                  />
                  <div className="text-caption font-medium text-ink-500">
                    {invTotal.toLocaleString()} payment attempt{invTotal === 1 ? '' : 's'}
                  </div>
                </div>

                <TableWrap>
                  <Table className="min-w-[720px]">
                    <THead>
                      <tr>
                        <TH>Invoice</TH>
                        <TH>Fee / Purpose</TH>
                        <TH>Due Date</TH>
                        <TH className="text-right">Amount Due</TH>
                        <TH className="text-right">Paid</TH>
                        <TH className="text-right">Remaining</TH>
                        <TH className="text-center">Status</TH>
                      </tr>
                    </THead>
                    <TBody>
                      {invLoading ? (
                        <tr>
                          <td colSpan={7}>
                            <TableSkeleton rows={5} cols={7} />
                          </td>
                        </tr>
                      ) : !invoices.length ? (
                        <tr>
                          <td colSpan={7}>
                            <EmptyState
                              icon={<FileText className="h-6 w-6" />}
                              title="No payment attempts match this filter"
                              description="Try a different status filter to see other attempts."
                            />
                          </td>
                        </tr>
                      ) : (
                        invoices.map((iv) => (
                          <TR key={iv.id}>
                            <TD>
                              <div className="font-mono text-caption font-semibold text-ink-900">
                                {iv.invoiceNumber}
                              </div>
                              <div className="mt-0.5 text-caption text-ink-500">
                                {iv.session} {iv.semester ? `· ${iv.semester}` : ''}
                              </div>
                            </TD>
                            <TD className="font-medium text-ink-900">{iv.fee?.name || '—'}</TD>
                            <TD className="text-caption text-ink-600">{fmtDateShort(iv.dueDate)}</TD>
                            <TD className="text-right font-semibold tabular-nums text-ink-900">
                              {naira(iv.amountDue)}
                            </TD>
                            <TD className="text-right tabular-nums text-ink-600">{naira(iv.amountPaid)}</TD>
                            <TD className="text-right font-semibold tabular-nums text-ink-900">
                              {naira(iv.balance)}
                            </TD>
                            <TD className="text-center">
                              <StatusBadge
                                status={iv.status}
                                label={iv.status === 'PARTIALLY_PAID' ? 'PARTIAL' : iv.status}
                              />
                            </TD>
                          </TR>
                        ))
                      )}
                    </TBody>
                  </Table>
                </TableWrap>

                {invTotalPages > 1 && (
                  <div className="flex items-center justify-between pt-1">
                    <div className="text-caption font-medium text-ink-500">
                      Page {invPage} of {invTotalPages}
                    </div>
                    <div className="flex gap-2">
                      <Button
                        variant="secondary"
                        size="sm"
                        leadingIcon={<ChevronLeft className="h-3.5 w-3.5" />}
                        disabled={invPage <= 1 || invLoading}
                        onClick={() => void loadInvoices(Math.max(invPage - 1, 1), invFilter)}
                      >
                        Prev
                      </Button>
                      <Button
                        variant="secondary"
                        size="sm"
                        trailingIcon={<ChevronRight className="h-3.5 w-3.5" />}
                        disabled={invPage >= invTotalPages || invLoading}
                        onClick={() => void loadInvoices(Math.min(invPage + 1, invTotalPages), invFilter)}
                      >
                        Next
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            )}

            {activeTab === 'receipts' && (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <Tabs
                    variant="pill"
                    value={rcptFilter}
                    onChange={(key) => {
                      setRcptFilter(key);
                      void loadReceipts(1, key);
                    }}
                    items={RECEIPT_FILTERS.map((f) => ({ id: f.key, label: f.label }))}
                  />
                  <div className="text-caption font-medium text-ink-500">
                    {rcptTotal.toLocaleString()} receipt{rcptTotal === 1 ? '' : 's'} on record
                  </div>
                </div>

                <TableWrap>
                  <Table className="min-w-[720px]">
                    <THead>
                      <tr>
                        <TH>Receipt #</TH>
                        <TH>Fee / Purpose</TH>
                        <TH>Date Paid</TH>
                        <TH>Channel</TH>
                        <TH className="text-right">Amount</TH>
                        <TH className="text-center">Status</TH>
                        <TH className="text-center">Action</TH>
                      </tr>
                    </THead>
                    <TBody>
                      {rcptLoading ? (
                        <tr>
                          <td colSpan={7}>
                            <TableSkeleton rows={5} cols={7} />
                          </td>
                        </tr>
                      ) : !receipts.length ? (
                        <tr>
                          <td colSpan={7}>
                            <EmptyState
                              icon={<Receipt className="h-6 w-6" />}
                              title="No receipts match this filter"
                              description="Receipts appear here once a fee payment is confirmed."
                            />
                          </td>
                        </tr>
                      ) : (
                        receipts.map((r) => (
                          <TR key={r.id}>
                            <TD>
                              <div className="font-mono text-caption font-semibold text-ink-900">
                                {r.receiptNumber}
                              </div>
                              <div className="mt-0.5 max-w-[160px] truncate font-mono text-caption text-ink-500">
                                {r.verificationToken}
                              </div>
                            </TD>
                            <TD>
                              <div className="font-medium text-ink-900">
                                {r.invoice?.fee?.name || r.transaction?.type || 'Fee payment'}
                              </div>
                              {r.invoice?.invoiceNumber && (
                                <div className="mt-0.5 font-mono text-caption text-ink-500">
                                  Inv: {r.invoice.invoiceNumber}
                                </div>
                              )}
                            </TD>
                            <TD className="text-caption text-ink-600">{fmtDateShort(r.paidAt)}</TD>
                            <TD className="text-caption capitalize text-ink-600">
                              {r.transaction?.paystackChannel || r.paymentChannel || '—'}
                            </TD>
                            <TD className="text-right font-semibold tabular-nums text-ink-900">
                              {naira(r.paidAmount)}
                            </TD>
                            <TD className="text-center">
                              <Badge tone={r.isVoided ? 'warning' : 'success'} dot>
                                {r.isVoided ? 'VOIDED' : 'VALID'}
                              </Badge>
                            </TD>
                            <TD className="text-center">
                              <Button
                                variant="secondary"
                                size="sm"
                                leadingIcon={<Download className="h-3.5 w-3.5" />}
                                disabled={r.isVoided}
                                onClick={() => downloadFormalReceipt(r)}
                              >
                                PDF
                              </Button>
                            </TD>
                          </TR>
                        ))
                      )}
                    </TBody>
                  </Table>
                </TableWrap>

                {rcptTotalPages > 1 && (
                  <div className="flex items-center justify-between pt-1">
                    <div className="text-caption font-medium text-ink-500">
                      Page {rcptPage} of {rcptTotalPages}
                    </div>
                    <div className="flex gap-2">
                      <Button
                        variant="secondary"
                        size="sm"
                        leadingIcon={<ChevronLeft className="h-3.5 w-3.5" />}
                        disabled={rcptPage <= 1 || rcptLoading}
                        onClick={() => void loadReceipts(Math.max(rcptPage - 1, 1), rcptFilter)}
                      >
                        Prev
                      </Button>
                      <Button
                        variant="secondary"
                        size="sm"
                        trailingIcon={<ChevronRight className="h-3.5 w-3.5" />}
                        disabled={rcptPage >= rcptTotalPages || rcptLoading}
                        onClick={() => void loadReceipts(Math.min(rcptPage + 1, rcptTotalPages), rcptFilter)}
                      >
                        Next
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </Card>
      </div>

      {/* General Alert Modal */}
      <Modal
        isOpen={alertModal.isOpen}
        onClose={() => setAlertModal({ ...alertModal, isOpen: false })}
        title={alertModal.title}
        footer={
          <Button
            variant={alertModal.type === 'success' ? 'primary' : 'destructive'}
            onClick={() => setAlertModal({ ...alertModal, isOpen: false })}
          >
            Acknowledge
          </Button>
        }
      >
        <p className="text-body text-ink-700">{alertModal.message}</p>
      </Modal>
    </PortalShell>
  );
};

export default StudentDashboard;
