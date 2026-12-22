import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import PortalShell from '../../components/PortalShell';
import { useAuth } from '../../context/AuthContext';
import { i18n } from '../../i18n/en';
import { downloadBlob } from '../../services/api';
import {
  getReconciliationItems,
  buildReportCsvUrl,
  type ReconciliationSummary,
  type ReconciliationItem,
  type ReconciliationPagination,
  type Classification,
  type ChargeSource,
} from '../../services/reconciliationApi';
import { cn } from '../../lib/cn';
import {
  RefreshCw, Download, Filter as FilterIcon,
  ChevronLeft, ChevronRight, AlertTriangle,
  CheckCircle2, XCircle, Clock, HelpCircle,
  Database, Building2, CreditCard, Link2Off, Copy, RotateCcw, FileQuestion, FileText,
} from 'lucide-react';
import {
  PageHeader,
  Card,
  CardBody,
  Stat,
  Badge,
  Button,
  Table,
  TableWrap,
  THead,
  TBody,
  TR,
  TH,
  TD,
  TableSkeleton,
  EmptyState,
  ErrorState,
  Alert,
  Drawer,
  Field,
  Input,
  Select,
  type BadgeTone,
  type StatProps,
} from '../../components/ui';

type Role = 'BURSARY' | 'ADMIN';

const CLASSIFICATION_LABELS: Record<Classification, string> = {
  MATCHED: 'Matched',
  AMOUNT_MISMATCH: 'Amount Mismatch',
  MISSING_INTERNAL: 'Missing Internal Record',
  MISSING_GATEWAY: 'Missing Gateway Record',
  DUPLICATE_REFERENCE: 'Duplicate Reference',
  REVERSED_TXN: 'Reversed Transaction',
  MISSING_RECEIPT: 'Missing Receipt',
  PENDING_ATTEMPT: 'Pending Attempt',
  FAILED_ATTEMPT: 'Failed Attempt',
  UNABLE_TO_VERIFY: 'Unable to Verify',
};

const CLASSIFICATION_OPTIONS: Classification[] = [
  'MATCHED',
  'AMOUNT_MISMATCH',
  'MISSING_INTERNAL',
  'MISSING_GATEWAY',
  'DUPLICATE_REFERENCE',
  'REVERSED_TXN',
  'MISSING_RECEIPT',
  'PENDING_ATTEMPT',
  'FAILED_ATTEMPT',
  'UNABLE_TO_VERIFY',
];

function classificationBadge(c: Classification): { tone: BadgeTone; icon: React.ElementType } {
  switch (c) {
    case 'MATCHED':
      return { tone: 'success', icon: CheckCircle2 };
    case 'AMOUNT_MISMATCH':
      return { tone: 'warning', icon: AlertTriangle };
    case 'MISSING_INTERNAL':
      return { tone: 'danger', icon: Link2Off };
    case 'MISSING_GATEWAY':
      return { tone: 'warning', icon: Database };
    case 'DUPLICATE_REFERENCE':
      return { tone: 'warning', icon: Copy };
    case 'REVERSED_TXN':
      return { tone: 'info', icon: RotateCcw };
    case 'MISSING_RECEIPT':
      return { tone: 'warning', icon: FileQuestion };
    case 'PENDING_ATTEMPT':
      return { tone: 'warning', icon: Clock };
    case 'FAILED_ATTEMPT':
      return { tone: 'danger', icon: XCircle };
    case 'UNABLE_TO_VERIFY':
      return { tone: 'neutral', icon: HelpCircle };
    default:
      return { tone: 'neutral', icon: AlertTriangle };
  }
}

const fmtNgn = (n: number | null | undefined): string => {
  if (n == null || Number.isNaN(Number(n))) return '—';
  return new Intl.NumberFormat('en-NG', {
    style: 'currency',
    currency: 'NGN',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(Number(n));
};

const fmtDate = (d?: string | null): string => {
  if (!d) return '—';
  const dt = new Date(d);
  if (Number.isNaN(dt.getTime())) return d;
  return dt.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
};

const toISODate = (d: Date): string => d.toISOString().slice(0, 10);

interface ReconciliationDashboardPageProps {
  role: Role;
  brand: string;
  userText: string;
  onLogout: () => void;
  dashboardTo: string;
}

const ReconciliationDashboardPage: React.FC<ReconciliationDashboardPageProps> = ({
  role, brand, userText, onLogout,
}) => {
  const { user } = useAuth();
  const userPerms = (user?.permissions as string[] | undefined) ?? [];
  // Flag-aware: only a PROTECTED SUPER ADMIN bypasses; a NORMAL ADMIN is
  // governed by its effective permissions exactly like BURSARY.
  const isSuperAdmin = user?.role === 'ADMIN' && (user as any)?.isSuperAdmin === true;
  const canView = isSuperAdmin || userPerms.includes('VIEW_RECONCILIATION');
  const canExport = isSuperAdmin || userPerms.includes('VIEW_RECONCILIATION_REPORTS');

  const today = useMemo(() => new Date(), []);
  const firstOfMonth = useMemo(() => new Date(today.getFullYear(), today.getMonth(), 1), [today]);

  const [dateFrom, setDateFrom] = useState<string>(toISODate(firstOfMonth));
  const [dateTo, setDateTo] = useState<string>(toISODate(today));
  const [gateway, setGateway] = useState<'' | 'PAYSTACK' | 'ALATPAY'>('');
  const [chargeSource, setChargeSource] = useState<ChargeSource>('ALL');
  const [classification, setClassification] = useState<'' | Classification>('');
  const [pageSize] = useState<number>(50);
  const [page, setPage] = useState<number>(1);

  const [loading, setLoading] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [summary, setSummary] = useState<ReconciliationSummary | null>(null);
  const [items, setItems] = useState<ReconciliationItem[]>([]);
  const [pagination, setPagination] = useState<ReconciliationPagination | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [emptyState, setEmptyState] = useState(false);
  const [selected, setSelected] = useState<ReconciliationItem | null>(null);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);

  const abortRef = useRef<AbortController | null>(null);

  const dateValid = dateFrom && dateTo && dateFrom <= dateTo;

  const itemsFilters = useMemo(() => ({
    dateFrom,
    dateTo,
    page,
    limit: pageSize,
    classification: classification || undefined,
    gateway: gateway || undefined,
    chargeSource,
  }), [dateFrom, dateTo, page, pageSize, classification, gateway, chargeSource]);

  // Single reconciliation request lifecycle.
  // /items already returns { items, pagination, filters, summary }, so the
  // summary cards and the table are populated from the SAME response — one
  // gateway comparison per refresh. Do not fire a separate /summary request.
  const loadReconciliation = useCallback(async () => {
    if (!canView) return;
    if (!dateValid) return;
    if (abortRef.current) {
      abortRef.current.abort();
    }
    const ac = new AbortController();
    abortRef.current = ac;
    setLoading(true);
    setError(null);
    setEmptyState(false);
    try {
      const resp = await getReconciliationItems(itemsFilters, ac.signal);
      if (ac.signal.aborted) return;
      setItems(resp.items ?? []);
      setPagination(resp.pagination ?? null);
      setSummary(resp.summary ?? null);
      setEmptyState((resp.items?.length ?? 0) === 0);
    } catch (e: unknown) {
      const err = e as { code?: string; name?: string; payload?: { error?: string }; message?: string };
      if (err?.code === 'ERR_CANCELED' || err?.name === 'CanceledError') return;
      const msg = err?.payload?.error || err?.message || 'Failed to load reconciliation records.';
      setError(msg);
      setItems([]);
      setPagination(null);
      setSummary(null);
    } finally {
      if (!ac.signal.aborted) setLoading(false);
    }
  }, [itemsFilters, dateValid, canView]);

  const refresh = useCallback(() => {
    loadReconciliation();
  }, [loadReconciliation]);

  // Load on mount and when filters change. Only fire if the user has
  // VIEW_RECONCILIATION (backend remains authoritative regardless).
  useEffect(() => {
    if (canView && dateValid) {
      loadReconciliation();
    }
    return () => {
      abortRef.current?.abort();
    };
  }, [dateFrom, dateTo, gateway, chargeSource, classification, pageSize, page, canView]);

  // Reset to page 1 when filters change
  useEffect(() => {
    setPage(1);
  }, [dateFrom, dateTo, gateway, chargeSource, classification, pageSize]);

  const handleExportCsv = async () => {
    if (!canExport) return;
    setExporting(true);
    try {
      const url = buildReportCsvUrl(itemsFilters);
      await downloadBlob(url, `reconciliation-${dateFrom}_to_${dateTo}.csv`);
    } catch (e: unknown) {
      const err = e as { payload?: { error?: string }; message?: string };
      const msg = err?.payload?.error || err?.message || 'Export failed.';
      setError(msg);
    } finally {
      setExporting(false);
    }
  };

  const summaryCards: { label: string; value: number; icon: React.ElementType; tone: StatProps['tone'] }[] = summary
    ? [
        { label: 'System Records', value: summary.systemRecords, icon: Database, tone: 'neutral' },
        { label: 'Gateway Records', value: summary.gatewayRecords, icon: Building2, tone: 'brand' },
        { label: 'Matched', value: summary.matched, icon: CheckCircle2, tone: 'success' },
        { label: 'Amount Mismatch', value: summary.amountMismatch, icon: AlertTriangle, tone: 'warning' },
        { label: 'Missing Internal', value: summary.missingInternal, icon: Link2Off, tone: 'danger' },
        { label: 'Missing Gateway', value: summary.missingGateway, icon: Database, tone: 'warning' },
        { label: 'Missing Receipt', value: summary.missingReceipt, icon: FileQuestion, tone: 'warning' },
        { label: 'Reversed', value: summary.reversedTxn, icon: RotateCcw, tone: 'neutral' },
        { label: 'Duplicate Refs', value: summary.duplicateReference, icon: Copy, tone: 'warning' },
        { label: 'Pending Attempts', value: summary.pendingAttempts, icon: Clock, tone: 'warning' },
        { label: 'Failed Attempts', value: summary.failedAttempts, icon: XCircle, tone: 'danger' },
        { label: 'Unable to Verify', value: summary.unableToVerify, icon: HelpCircle, tone: 'neutral' },
      ]
    : [];

  // Presentation-only helpers: derived from the SAME existing filter state.
  const firstOfMonthIso = toISODate(firstOfMonth);
  const todayIso = toISODate(today);
  const dateRangeChanged = dateFrom !== firstOfMonthIso || dateTo !== todayIso;

  const activeFilters = useMemo(() => {
    const chips: { key: string; label: string; onRemove: () => void }[] = [];
    if (gateway) {
      chips.push({
        key: 'gateway',
        label: `Gateway: ${gateway === 'PAYSTACK' ? 'Paystack' : 'ALATPay'}`,
        onRemove: () => setGateway(''),
      });
    }
    if (chargeSource !== 'ALL') {
      chips.push({
        key: 'chargeSource',
        label: `Charge Source: ${chargeSource === 'CATALOGUE' ? 'Catalogue' : 'Direct Bill'}`,
        onRemove: () => setChargeSource('ALL'),
      });
    }
    if (classification) {
      chips.push({
        key: 'classification',
        label: `Classification: ${CLASSIFICATION_LABELS[classification]}`,
        onRemove: () => setClassification(''),
      });
    }
    if (dateRangeChanged) {
      chips.push({
        key: 'date',
        label: `Date: ${dateFrom} to ${dateTo}`,
        onRemove: () => {
          setDateFrom(firstOfMonthIso);
          setDateTo(todayIso);
        },
      });
    }
    return chips;
  }, [gateway, chargeSource, classification, dateRangeChanged, dateFrom, dateTo, firstOfMonthIso, todayIso]);

  const clearFilters = useCallback(() => {
    setGateway('');
    setChargeSource('ALL');
    setClassification('');
    setDateFrom(firstOfMonthIso);
    setDateTo(todayIso);
    setPage(1);
  }, [firstOfMonthIso, todayIso]);

  const openDetails = useCallback((item: ReconciliationItem) => {
    setSelected(item);
    setDetailsOpen(true);
  }, []);

  const closeDetails = useCallback(() => {
    setDetailsOpen(false);
    setSelected(null);
  }, []);

  return (
    <PortalShell
      role={role}
      activePath="/bursary/reconciliation"
      brand={brand}
      userText={userText}
      userEmail={user?.email ?? undefined}
      onLogout={onLogout}
      userPermissions={userPerms}
    >
      <div className="mx-auto max-w-[1600px] space-y-6 p-6">
        <PageHeader
          title="Reconciliation"
          description="Compare internal Bells records against gateway settlements to surface matches, mismatches and exceptions for the selected period."
          breadcrumb={[
            { label: 'Dashboard', to: role === 'ADMIN' ? '/admin/dashboard' : '/bursary/dashboard' },
            { label: 'Reconciliation' },
          ]}
          actions={
            <>
              {canExport && (
                <Button
                  variant="secondary"
                  onClick={handleExportCsv}
                  loading={exporting}
                  disabled={exporting || loading || !dateValid}
                  leadingIcon={<Download className="h-4 w-4" />}
                  title="Download reconciliation report as CSV"
                >
                  Export CSV
                </Button>
              )}
              <Button
                variant="secondary"
                onClick={refresh}
                loading={loading}
                disabled={loading || !dateValid}
                leadingIcon={<RefreshCw className="h-4 w-4" />}
                title="Refresh reconciliation data"
              >
                Refresh
              </Button>
            </>
          }
        />

        {/* Date range + filters */}
        {canView && (
          <Card>
            <CardBody className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2 text-body-sm font-medium text-ink-700">
                  <FilterIcon className="h-4 w-4 text-ink-500" />
                  Filters
                </div>
                <Button
                  variant="secondary"
                  size="sm"
                  className="lg:hidden"
                  leadingIcon={<FilterIcon className="h-4 w-4" />}
                  onClick={() => setFiltersOpen(true)}
                >
                  Filters{activeFilters.length > 0 ? ` (${activeFilters.length})` : ''}
                </Button>
              </div>

              {/* Inline filters on large screens */}
              <div className="hidden gap-3 lg:grid lg:grid-cols-5">
                <Field label="Date From" htmlFor="recon-date-from">
                  <Input
                    id="recon-date-from"
                    type="date"
                    value={dateFrom}
                    onChange={(e) => setDateFrom(e.target.value)}
                    invalid={!dateValid}
                  />
                </Field>
                <Field label="Date To" htmlFor="recon-date-to">
                  <Input
                    id="recon-date-to"
                    type="date"
                    value={dateTo}
                    onChange={(e) => setDateTo(e.target.value)}
                    invalid={!dateValid}
                  />
                </Field>
                <Field label="Gateway" htmlFor="recon-gateway">
                  <Select
                    id="recon-gateway"
                    value={gateway}
                    onChange={(e) => setGateway(e.target.value as '' | 'PAYSTACK' | 'ALATPAY')}
                  >
                    <option value="">All</option>
                    <option value="PAYSTACK">Paystack</option>
                    <option value="ALATPAY">ALATPay</option>
                  </Select>
                </Field>
                <Field label="Charge Source" htmlFor="recon-charge-source">
                  <Select
                    id="recon-charge-source"
                    value={chargeSource}
                    onChange={(e) => setChargeSource(e.target.value as ChargeSource)}
                  >
                    <option value="ALL">All</option>
                    <option value="CATALOGUE">Catalogue</option>
                    <option value="DIRECT_BILL">Direct Bill</option>
                  </Select>
                </Field>
                <Field label="Classification" htmlFor="recon-classification">
                  <Select
                    id="recon-classification"
                    value={classification}
                    onChange={(e) => setClassification(e.target.value as '' | Classification)}
                  >
                    <option value="">All</option>
                    {CLASSIFICATION_OPTIONS.map((c) => (
                      <option key={c} value={c}>{CLASSIFICATION_LABELS[c]}</option>
                    ))}
                  </Select>
                </Field>
              </div>

              {/* Active filter chips */}
              {activeFilters.length > 0 && (
                <div className="flex flex-wrap items-center gap-2">
                  {activeFilters.map((chip) => (
                    <button
                      key={chip.key}
                      type="button"
                      onClick={chip.onRemove}
                      aria-label={`Remove ${chip.label} filter`}
                      className="inline-flex items-center gap-1 rounded-badge bg-line-100 px-2 py-0.5 text-badge text-ink-600 transition-colors duration-[var(--dur-micro)] hover:bg-line-200"
                    >
                      {chip.label}
                      <span aria-hidden="true" className="text-ink-400">×</span>
                    </button>
                  ))}
                  <button
                    type="button"
                    onClick={clearFilters}
                    className="text-body-sm font-medium text-brand-600 underline-offset-2 hover:text-brand-700 hover:underline"
                  >
                    Clear all
                  </button>
                </div>
              )}

              {!dateValid && (
                <Alert tone="warning" title="Invalid date range">
                  Date From must be on or before Date To.
                </Alert>
              )}
            </CardBody>
          </Card>
        )}

        {/* Mobile filter panel */}
        {canView && (
          <Drawer
            isOpen={filtersOpen}
            onClose={() => setFiltersOpen(false)}
            title="Filters"
            description="Refine the reconciliation comparison."
            side="right"
            size="md"
            footer={
              <>
                <Button variant="secondary" size="sm" onClick={clearFilters}>
                  Clear all
                </Button>
                <Button size="sm" onClick={() => setFiltersOpen(false)}>
                  Done
                </Button>
              </>
            }
          >
            <div className="space-y-4">
              <Field label="Date From" htmlFor="recon-m-date-from">
                <Input
                  id="recon-m-date-from"
                  type="date"
                  value={dateFrom}
                  onChange={(e) => setDateFrom(e.target.value)}
                  invalid={!dateValid}
                />
              </Field>
              <Field label="Date To" htmlFor="recon-m-date-to">
                <Input
                  id="recon-m-date-to"
                  type="date"
                  value={dateTo}
                  onChange={(e) => setDateTo(e.target.value)}
                  invalid={!dateValid}
                />
              </Field>
              <Field label="Gateway" htmlFor="recon-m-gateway">
                <Select
                  id="recon-m-gateway"
                  value={gateway}
                  onChange={(e) => setGateway(e.target.value as '' | 'PAYSTACK' | 'ALATPAY')}
                >
                  <option value="">All</option>
                  <option value="PAYSTACK">Paystack</option>
                  <option value="ALATPAY">ALATPay</option>
                </Select>
              </Field>
              <Field label="Charge Source" htmlFor="recon-m-charge-source">
                <Select
                  id="recon-m-charge-source"
                  value={chargeSource}
                  onChange={(e) => setChargeSource(e.target.value as ChargeSource)}
                >
                  <option value="ALL">All</option>
                  <option value="CATALOGUE">Catalogue</option>
                  <option value="DIRECT_BILL">Direct Bill</option>
                </Select>
              </Field>
              <Field label="Classification" htmlFor="recon-m-classification">
                <Select
                  id="recon-m-classification"
                  value={classification}
                  onChange={(e) => setClassification(e.target.value as '' | Classification)}
                >
                  <option value="">All</option>
                  {CLASSIFICATION_OPTIONS.map((c) => (
                    <option key={c} value={c}>{CLASSIFICATION_LABELS[c]}</option>
                  ))}
                </Select>
              </Field>
            </div>
          </Drawer>
        )}

        {/* Permission / error states */}
        {!canView && (
          <Card>
            <ErrorState
              title="Access denied"
              description="You do not have the VIEW_RECONCILIATION permission."
            />
          </Card>
        )}

        {canView && error && (
          <Alert
            tone="danger"
            title="Failed to load reconciliation data"
            action={
              <Button
                variant="secondary"
                size="sm"
                leadingIcon={<RefreshCw className="h-3.5 w-3.5" />}
                onClick={refresh}
              >
                Retry
              </Button>
            }
          >
            {error}
          </Alert>
        )}

        {/* Provider availability warning */}
        {canView && summary && summary.incompleteCoverage && (
          <Alert
            tone="warning"
            title="Incomplete gateway coverage — reconciliation totals are not fully reconciled"
          >
            <ul className="list-disc space-y-0.5 pl-4">
              {summary.providerAvailability.paystack === 'UNAVAILABLE' && (
                <li>
                  Paystack transaction listing is unavailable. Some Paystack payments
                  could not be independently reconciled.
                </li>
              )}
              {summary.providerAvailability.paystack === 'PARTIALLY_AVAILABLE' && (
                <li>
                  Paystack transaction listing is unavailable; individual transaction
                  lookups are available. Gateway-only Paystack transactions cannot be
                  discovered.
                </li>
              )}
              {summary.providerAvailability.alatpay === 'UNAVAILABLE' && (
                <li>
                  ALATPay transaction listing is unavailable. Some ALATPay payments
                  could not be independently reconciled.
                </li>
              )}
              {summary.providerAvailability.alatpay === 'PARTIALLY_AVAILABLE' && (
                <li>
                  ALATPay transaction listing is unavailable; individual transaction
                  lookups are available. Gateway-only ALATPay transactions cannot be
                  discovered.
                </li>
              )}
            </ul>
          </Alert>
        )}

        {/* Summary metrics — every backend reconciliation category, no invented metrics */}
        {canView && (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6">
            {summaryCards.map((card) => (
              <Stat
                key={card.label}
                label={card.label}
                value={loading ? '—' : card.value.toLocaleString()}
                icon={<card.icon className="h-4 w-4" />}
                tone={card.tone}
              />
            ))}
          </div>
        )}

        {/* Results */}
        {canView && (
          <div className="space-y-4">
            {loading && (
              <TableWrap>
                <TableSkeleton rows={8} cols={6} />
              </TableWrap>
            )}

            {!loading && !error && emptyState && (
              <TableWrap>
                <EmptyState
                  icon={<FileText className="h-6 w-6" aria-hidden="true" />}
                  title="No reconciliation records"
                  description="No reconciliation records found for the selected period."
                />
              </TableWrap>
            )}

            {!loading && !error && !emptyState && (
              <>
                {/* Mobile card list — mirrors the backend figures without a desktop-width table */}
                <ul className="space-y-3 md:hidden">
                  {items.map((it, idx) => {
                    const badge = classificationBadge(it.classification);
                    const variance = it.variance;
                    const varianceCls =
                      variance == null ? 'text-ink-400' : variance === 0 ? 'text-ink-600' : variance < 0 ? 'text-danger' : 'text-success';
                    return (
                      <li key={`${it.gatewayReference ?? ''}-${it.paymentReference ?? ''}-${idx}`}>
                        <Card padded>
                          <div className="flex items-start justify-between gap-3">
                            <div className="min-w-0">
                              <p className="text-body-sm text-ink-500">{fmtDate(it.date)}</p>
                              <p className="mt-0.5 truncate text-body font-medium text-ink-900">
                                {it.studentName ?? (it.studentId != null ? `#${it.studentId}` : '—')}
                              </p>
                            </div>
                            <Badge tone={it.gateway === 'PAYSTACK' ? 'brand' : 'gold'}>
                              <CreditCard className="h-3 w-3" />
                              {it.gateway}
                            </Badge>
                          </div>
                          <dl className="mt-3 grid grid-cols-2 gap-y-2 text-body-sm">
                            <dt className="text-ink-500">Bells Amount</dt>
                            <dd className="text-right tabular-nums text-ink-900">{fmtNgn(it.bellsAmount)}</dd>
                            <dt className="text-ink-500">Variance</dt>
                            <dd className={cn('text-right font-medium tabular-nums', varianceCls)}>
                              {variance == null ? '—' : variance === 0 ? '0.00' : (variance > 0 ? '+' : '') + fmtNgn(variance)}
                            </dd>
                          </dl>
                          <div className="mt-3 flex items-center justify-between gap-2">
                            <Badge tone={badge.tone}>
                              <badge.icon className="h-3 w-3" />
                              {CLASSIFICATION_LABELS[it.classification]}
                            </Badge>
                            <Button variant="secondary" size="sm" onClick={() => openDetails(it)}>
                              View details
                            </Button>
                          </div>
                        </Card>
                      </li>
                    );
                  })}
                </ul>

                {/* Desktop table (md+); reduced columns, remaining fields in the details drawer */}
                <div className="hidden md:block">
                  <TableWrap>
                    <Table>
                      <THead>
                        <TR>
                          <TH>Date</TH>
                          <TH>Gateway</TH>
                          <TH className="hidden lg:table-cell">Gateway Ref</TH>
                          <TH className="hidden lg:table-cell">Internal Ref</TH>
                          <TH>Student</TH>
                          <TH className="hidden xl:table-cell">Charge Source</TH>
                          <TH className="text-right">Bells Amount</TH>
                          <TH className="hidden text-right xl:table-cell">Provider Gross</TH>
                          <TH className="hidden text-right xl:table-cell">Provider Fee</TH>
                          <TH className="hidden text-right xl:table-cell">Provider Effective</TH>
                          <TH className="text-right">Variance</TH>
                          <TH>Classification</TH>
                          <TH><span className="sr-only">Details</span></TH>
                        </TR>
                      </THead>
                      <TBody>
                        {items.map((it, idx) => {
                          const badge = classificationBadge(it.classification);
                          // Variance and provider figures are calculated by the backend
                          // (single authoritative source shared with the CSV export).
                          const variance = it.variance;
                          const varianceCls =
                            variance == null ? 'text-ink-400' : variance === 0 ? 'text-ink-600' : variance < 0 ? 'text-danger' : 'text-success';
                          return (
                            <TR key={`${it.gatewayReference ?? ''}-${it.paymentReference ?? ''}-${idx}`}>
                              <TD className="whitespace-nowrap">{fmtDate(it.date)}</TD>
                              <TD className="whitespace-nowrap">
                                <Badge tone={it.gateway === 'PAYSTACK' ? 'brand' : 'gold'}>
                                  <CreditCard className="h-3 w-3" />
                                  {it.gateway}
                                </Badge>
                              </TD>
                              <TD className="hidden whitespace-nowrap font-mono text-caption lg:table-cell">
                                {it.gatewayReference ?? '—'}
                              </TD>
                              <TD className="hidden whitespace-nowrap font-mono text-caption lg:table-cell">
                                {it.paymentReference ?? '—'}
                              </TD>
                              <TD className="whitespace-nowrap">
                                {it.studentName ?? (it.studentId != null ? `#${it.studentId}` : '—')}
                              </TD>
                              <TD className="hidden whitespace-nowrap text-body-sm xl:table-cell">
                                {it.chargeSource === 'DIRECT_BILL' ? 'Direct Bill' : it.chargeSource === 'CATALOGUE' ? 'Catalogue' : '—'}
                              </TD>
                              <TD className="whitespace-nowrap text-right tabular-nums">{fmtNgn(it.bellsAmount)}</TD>
                              <TD className="hidden whitespace-nowrap text-right tabular-nums xl:table-cell">{fmtNgn(it.providerGross)}</TD>
                              <TD className="hidden whitespace-nowrap text-right tabular-nums xl:table-cell">
                                {it.providerFee == null ? 'unavailable' : fmtNgn(it.providerFee)}
                              </TD>
                              <TD className="hidden whitespace-nowrap text-right tabular-nums xl:table-cell">{fmtNgn(it.providerEffective)}</TD>
                              <TD className={cn('whitespace-nowrap text-right font-medium tabular-nums', varianceCls)}>
                                {variance == null ? '—' : variance === 0 ? '0.00' : (variance > 0 ? '+' : '') + fmtNgn(variance)}
                              </TD>
                              <TD className="whitespace-nowrap">
                                <Badge tone={badge.tone}>
                                  <badge.icon className="h-3 w-3" />
                                  {CLASSIFICATION_LABELS[it.classification]}
                                </Badge>
                              </TD>
                              <TD className="whitespace-nowrap text-right">
                                <Button variant="secondary" size="sm" onClick={() => openDetails(it)}>
                                  Details
                                </Button>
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

            {/* Pagination */}
            {!loading && !error && pagination && pagination.total > 0 && (
              <div className="flex flex-col items-center justify-between gap-3 sm:flex-row">
                <p className="text-body-sm text-ink-500">
                  Showing page {pagination.page} of {pagination.totalPages} · {pagination.total} record{pagination.total !== 1 ? 's' : ''}
                </p>
                <div className="flex items-center gap-2">
                  <Button
                    variant="secondary"
                    size="sm"
                    leadingIcon={<ChevronLeft className="h-3.5 w-3.5" />}
                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                    disabled={pagination.page <= 1 || loading}
                  >
                    Previous
                  </Button>
                  <span className="px-2 text-body-sm text-ink-600">
                    {pagination.page} / {pagination.totalPages}
                  </span>
                  <Button
                    variant="secondary"
                    size="sm"
                    trailingIcon={<ChevronRight className="h-3.5 w-3.5" />}
                    onClick={() => setPage((p) => Math.min(pagination.totalPages, p + 1))}
                    disabled={pagination.page >= pagination.totalPages || loading}
                  >
                    Next
                  </Button>
                </div>
              </div>
            )}
          </div>
        )}

        {/* Full record details — every field remains reachable, nothing hidden */}
        <Drawer
          isOpen={detailsOpen}
          onClose={closeDetails}
          title="Reconciliation record"
          description={selected ? CLASSIFICATION_LABELS[selected.classification] : undefined}
          side="right"
          size="lg"
        >
          {selected && (
            <dl className="divide-y divide-line-100 text-body-sm">
              <div className="flex items-start justify-between gap-4 py-2.5">
                <dt className="text-ink-500">Date</dt>
                <dd className="text-right text-ink-900">{fmtDate(selected.date)}</dd>
              </div>
              <div className="flex items-start justify-between gap-4 py-2.5">
                <dt className="text-ink-500">Gateway</dt>
                <dd className="text-right">
                  <Badge tone={selected.gateway === 'PAYSTACK' ? 'brand' : 'gold'}>
                    <CreditCard className="h-3 w-3" />
                    {selected.gateway}
                  </Badge>
                </dd>
              </div>
              <div className="flex items-start justify-between gap-4 py-2.5">
                <dt className="text-ink-500">Gateway Reference</dt>
                <dd className="text-right font-mono text-caption text-ink-900">{selected.gatewayReference ?? '—'}</dd>
              </div>
              <div className="flex items-start justify-between gap-4 py-2.5">
                <dt className="text-ink-500">Provider Reference</dt>
                <dd className="text-right font-mono text-caption text-ink-900">{selected.providerReference ?? '—'}</dd>
              </div>
              <div className="flex items-start justify-between gap-4 py-2.5">
                <dt className="text-ink-500">Payment Reference</dt>
                <dd className="text-right font-mono text-caption text-ink-900">{selected.paymentReference ?? '—'}</dd>
              </div>
              <div className="flex items-start justify-between gap-4 py-2.5">
                <dt className="text-ink-500">Student</dt>
                <dd className="text-right text-ink-900">
                  {selected.studentName ?? (selected.studentId != null ? `#${selected.studentId}` : '—')}
                </dd>
              </div>
              <div className="flex items-start justify-between gap-4 py-2.5">
                <dt className="text-ink-500">Student ID</dt>
                <dd className="text-right text-ink-900">{selected.studentId ?? '—'}</dd>
              </div>
              <div className="flex items-start justify-between gap-4 py-2.5">
                <dt className="text-ink-500">Charge Source</dt>
                <dd className="text-right text-ink-900">
                  {selected.chargeSource === 'DIRECT_BILL' ? 'Direct Bill' : selected.chargeSource === 'CATALOGUE' ? 'Catalogue' : '—'}
                </dd>
              </div>
              <div className="flex items-start justify-between gap-4 py-2.5">
                <dt className="text-ink-500">Assignment ID</dt>
                <dd className="text-right text-ink-900">{selected.assignmentId ?? '—'}</dd>
              </div>
              <div className="flex items-start justify-between gap-4 py-2.5">
                <dt className="text-ink-500">Expected Amount</dt>
                <dd className="text-right tabular-nums text-ink-900">{fmtNgn(selected.expectedAmount)}</dd>
              </div>
              <div className="flex items-start justify-between gap-4 py-2.5">
                <dt className="text-ink-500">Actual Amount</dt>
                <dd className="text-right tabular-nums text-ink-900">{fmtNgn(selected.actualAmount)}</dd>
              </div>
              <div className="flex items-start justify-between gap-4 py-2.5">
                <dt className="text-ink-500">Bells Amount</dt>
                <dd className="text-right tabular-nums text-ink-900">{fmtNgn(selected.bellsAmount)}</dd>
              </div>
              <div className="flex items-start justify-between gap-4 py-2.5">
                <dt className="text-ink-500">Provider Gross</dt>
                <dd className="text-right tabular-nums text-ink-900">{fmtNgn(selected.providerGross)}</dd>
              </div>
              <div className="flex items-start justify-between gap-4 py-2.5">
                <dt className="text-ink-500">Provider Fee</dt>
                <dd className="text-right tabular-nums text-ink-900">
                  {selected.providerFee == null ? 'unavailable' : fmtNgn(selected.providerFee)}
                </dd>
              </div>
              <div className="flex items-start justify-between gap-4 py-2.5">
                <dt className="text-ink-500">Provider Effective</dt>
                <dd className="text-right tabular-nums text-ink-900">{fmtNgn(selected.providerEffective)}</dd>
              </div>
              <div className="flex items-start justify-between gap-4 py-2.5">
                <dt className="text-ink-500">Variance</dt>
                <dd className="text-right tabular-nums text-ink-900">
                  {selected.variance == null ? '—' : selected.variance === 0 ? '0.00' : (selected.variance > 0 ? '+' : '') + fmtNgn(selected.variance)}
                </dd>
              </div>
              <div className="flex items-start justify-between gap-4 py-2.5">
                <dt className="text-ink-500">Classification</dt>
                <dd className="text-right">
                  <Badge tone={classificationBadge(selected.classification).tone}>
                    {CLASSIFICATION_LABELS[selected.classification]}
                  </Badge>
                </dd>
              </div>
              <div className="flex items-start justify-between gap-4 py-2.5">
                <dt className="text-ink-500">Verification Method</dt>
                <dd className="text-right text-ink-900">{selected.verificationMethod ?? '—'}</dd>
              </div>
              <div className="flex items-start justify-between gap-4 py-2.5">
                <dt className="text-ink-500">Provider Available</dt>
                <dd className="text-right text-ink-900">
                  {selected.providerAvailable == null ? '—' : selected.providerAvailable ? 'Yes' : 'No'}
                </dd>
              </div>
            </dl>
          )}
        </Drawer>
      </div>
    </PortalShell>
  );
};

const ReconciliationDashboardBase: React.FC<{ role: Role }> = ({ role }) => {
  const { user, logout } = useAuth();
  const dashboardTo = role === 'ADMIN' ? '/admin/dashboard' : '/bursary/dashboard';
  const brand = role === 'ADMIN' ? i18n.portals.admin.dashboardBrand : i18n.portals.bursary.dashboardBrand;
  const userText = role === 'ADMIN'
    ? i18n.portals.admin.dashboardGreeting(`${user?.firstName ?? ''} ${user?.lastName ?? ''}`.trim() || 'Admin')
    : `Bursary: ${user?.firstName ?? ''} ${user?.lastName ?? ''}`.trim();
  return (
    <ReconciliationDashboardPage
      role={role}
      brand={brand}
      userText={userText}
      onLogout={logout}
      dashboardTo={dashboardTo}
    />
  );
};

export const BursaryReconciliationDashboard = () => <ReconciliationDashboardBase role="BURSARY" />;
export const AdminReconciliationDashboard = () => <ReconciliationDashboardBase role="ADMIN" />;
export default ReconciliationDashboardPage;
