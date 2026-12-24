import React, { useCallback, useEffect, useMemo, useState } from 'react';
import PortalShell from '../../components/PortalShell';
import { useAuth } from '../../context/AuthContext';
import { navCounters, NavCounters } from '../../services/api';
import { i18n } from '../../i18n/en';
import {
  AlertTriangle, ShieldAlert, FileSpreadsheet, FileText,
  ChevronDown, ChevronRight, ExternalLink, Filter,
} from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import {
  getReconciliationExceptions,
  exportReconciliationExceptions,
  downloadBlob,
  applyDatePreset,
  type ReportsBaseFilters,
} from '../../services/reportsApi';
import { cn } from '../../lib/cn';
import {
  PageHeader,
  Card,
  CardBody,
  Stat,
  Badge,
  Button,
  Tabs,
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
  useToast,
} from '../../components/ui';
import TxnDetailsDrawer from '../../components/TxnDetailsDrawer';

type Role = 'BURSARY' | 'ADMIN';
type Preset = 'TODAY' | 'YESTERDAY' | 'THIS_WEEK' | 'THIS_MONTH' | 'LAST_MONTH' | 'THIS_SESSION' | 'CUSTOM';

export interface ExceptionsPageProps { role: Role; activePath: string; }

// Flag-aware capability check. Only a PROTECTED SUPER ADMIN
// (`role === 'ADMIN' && isSuperAdmin === true`) bypasses; a NORMAL ADMIN is
// evaluated against its effective permissions exactly like BURSARY.
const hasPerm = (p: string, perms?: string[], isSuperAdmin?: boolean) => {
  if (isSuperAdmin === true) return true;
  return perms?.includes(p) ?? false;
};

const fmtNGN = (v: any) => {
  if (v === null || v === undefined || v === '') return '';
  const n = Number(v);
  if (Number.isNaN(n)) return String(v);
  return `₦${n.toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
};

const PRESETS: Array<{ key: Preset; label: string }> = [
  { key: 'TODAY', label: 'Today' },
  { key: 'YESTERDAY', label: 'Yesterday' },
  { key: 'THIS_WEEK', label: 'This Week' },
  { key: 'THIS_MONTH', label: 'This Month' },
  { key: 'LAST_MONTH', label: 'Last Month' },
  { key: 'THIS_SESSION', label: 'This Session' },
  { key: 'CUSTOM', label: 'Custom' },
];

const EXCEPTION_KINDS: Array<{
  kind: string;
  defaultLabel: string;
  facet: string;
  descriptionHint: string;
}> = [
  { kind: 'SUCCESS_NO_RECEIPT', defaultLabel: 'Successful tx without receipt', facet: 'BY_SUCCESS_NO_RECEIPT', descriptionHint: 'Payment succeeded at provider but no receipt was minted locally.' },
  { kind: 'RECEIPT_NO_PAYMENT', defaultLabel: 'Receipt without matching payment', facet: 'BY_RECEIPT_NO_PAYMENT', descriptionHint: 'Receipt exists locally but no corresponding SUCCESS payment tx found.' },
  { kind: 'DUPLICATE_PAYMENT_REF', defaultLabel: 'Duplicate payment reference', facet: 'BY_DUPLICATE_PAYMENT_REF', descriptionHint: 'Same provider reference linked to multiple local transactions.' },
  { kind: 'DUPLICATE_RECEIPT', defaultLabel: 'Duplicate receipt number', facet: 'BY_DUPLICATE_RECEIPT', descriptionHint: 'Receipt number collision — same number on multiple receipts.' },
  { kind: 'PROVIDER_MISSING_LOCALLY', defaultLabel: 'Provider tx missing locally', facet: 'BY_PROVIDER_MISSING_LOCALLY', descriptionHint: 'Webhook/provider list reports a transaction not present in local DB.' },
  { kind: 'LOCAL_MISSING_AT_PROVIDER', defaultLabel: 'Local tx missing at provider', facet: 'BY_LOCAL_MISSING_AT_PROVIDER', descriptionHint: 'Local SUCCESS tx not reflected on provider settlement/verification.' },
  { kind: 'SETTLEMENT_MISMATCH', defaultLabel: 'Settlement amount mismatch', facet: 'BY_SETTLEMENT_MISMATCH', descriptionHint: 'Provider settled amount differs from expected net settlement.' },
  { kind: 'UNEXPECTED_GATEWAY_CHARGE', defaultLabel: 'Unexpected gateway charge', facet: 'BY_UNEXPECTED_GATEWAY_CHARGE', descriptionHint: 'Gateway fee deducted but not matched to any configured charge schedule.' },
  { kind: 'REFUND_UNRECONCILED', defaultLabel: 'Refund unreconciled', facet: 'BY_REFUND_UNRECONCILED', descriptionHint: 'Refund processed offline/provider but GL/receipt state not updated.' },
  { kind: 'AWAITING_SETTLEMENT', defaultLabel: 'Awaiting settlement overdue', facet: 'BY_AWAITING_SETTLEMENT', descriptionHint: 'Successful payment older than SLA window but not yet settled by provider.' },
  { kind: 'GL_IMBALANCE', defaultLabel: 'General Ledger imbalance', facet: 'BY_GL_IMBALANCE', descriptionHint: 'Double-entry GL row has debit ≠ credit for the same transactionId.' },
];

const ExceptionsPage: React.FC<ExceptionsPageProps> = ({ role, activePath }) => {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const toast = useToast();
  const userPerms = (user?.permissions as string[] | undefined) ?? [];
  const isSuperAdmin = user?.role === 'ADMIN' && (user as any)?.isSuperAdmin === true;
  const [navCounts, setNavCounts] = useState<NavCounters>({});
  const [loading, setLoading] = useState(true);
  const [data, setData] = useState<{
    totalCount?: number;
    categories?: Array<{
      kind: string;
      label?: string;
      description?: string;
      count?: number;
      rows?: any[];
    }>;
  } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [exporting, setExporting] = useState<'xlsx' | 'pdf' | null>(null);

  const [kindFilter, setKindFilter] = useState<string>('ALL');
  const [preset, setPreset] = useState<Preset>('THIS_MONTH');
  const [customFrom, setCustomFrom] = useState<string>('');
  const [customTo, setCustomTo] = useState<string>('');
  const [expandedKinds, setExpandedKinds] = useState<Set<string>>(new Set());
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerTx, setDrawerTx] = useState<any>(null);
  const [filtersOpen, setFiltersOpen] = useState(false);

  useEffect(() => { navCounters().then(setNavCounts).catch(() => {}); }, []);

  const dateFilters = useMemo<{ dateFrom?: string; dateTo?: string }>(() => {
    const r = applyDatePreset(
      preset,
      customFrom ? new Date(customFrom) : undefined,
      customTo ? new Date(customTo) : undefined,
    );
    return {
      dateFrom: r.dateFrom ? new Date(r.dateFrom).toISOString().slice(0, 10) : undefined,
      dateTo: r.dateTo ? new Date(r.dateTo).toISOString().slice(0, 10) : undefined,
    };
  }, [preset, customFrom, customTo]);

  const fetchExceptions = useCallback(async () => {
    setLoading(true);
    setErr(null);
    const params: ReportsBaseFilters & { kind?: string } = { ...dateFilters };
    if (kindFilter !== 'ALL') params.kind = kindFilter;
    try {
      const d = await getReconciliationExceptions(params);
      setData(d ?? null);
    } catch (e: any) {
      // §48 — never surface raw provider/SQL/stack detail to the browser; log
      // the technical cause and show the operator a safe, actionable message.
      console.error('[reconciliation-exceptions] load failed', e);
      setErr('We could not load reconciliation exceptions. Please try again.');
    } finally {
      setLoading(false);
    }
  }, [kindFilter, dateFilters]);

  useEffect(() => { fetchExceptions(); }, [fetchExceptions]);

  const totalCount = useMemo(() => {
    if (data?.totalCount != null) return Number(data.totalCount);
    return (data?.categories ?? []).reduce((s: number, g: any) => s + Number(g.count ?? 0), 0);
  }, [data]);

  const categories = useMemo(() => {
    const raw = data?.categories ?? [];
    if (kindFilter === 'ALL') return raw;
    return raw.filter((g: any) => g.kind === kindFilter);
  }, [data, kindFilter]);

  const toggleKind = (kind: string) => {
    setExpandedKinds((prev) => {
      const next = new Set(prev);
      if (next.has(kind)) next.delete(kind);
      else next.add(kind);
      return next;
    });
  };

  // Every existing exception class (plus the aggregate) as a category tab.
  const kindTabs = useMemo(() => {
    const cats = data?.categories ?? [];
    return [
      { id: 'ALL', label: `All Exception Classes (${EXCEPTION_KINDS.length})` },
      ...EXCEPTION_KINDS.map((spec) => {
        const cat = cats.find((c: any) => c.kind === spec.kind);
        const count = cat?.count;
        return {
          id: spec.kind,
          label: cat?.label ?? spec.defaultLabel,
          count: count != null ? Number(count) : undefined,
        };
      }),
    ];
  }, [data]);

  // Active-filter chips mirror the applied state (same values, same semantics).
  const activeFilters = useMemo(() => {
    const chips: Array<{ key: string; label: string; value: string }> = [];
    if (kindFilter !== 'ALL') {
      const label = EXCEPTION_KINDS.find((e) => e.kind === kindFilter)?.defaultLabel ?? kindFilter;
      chips.push({ key: 'kind', label: 'Class', value: label });
    }
    if (preset !== 'THIS_MONTH') {
      const label = PRESETS.find((p) => p.key === preset)?.label ?? preset;
      chips.push({ key: 'preset', label: 'Range', value: label });
    }
    if (preset === 'CUSTOM' && customFrom) chips.push({ key: 'from', label: 'From', value: customFrom });
    if (preset === 'CUSTOM' && customTo) chips.push({ key: 'to', label: 'To', value: customTo });
    return chips;
  }, [kindFilter, preset, customFrom, customTo]);

  const clearFilters = () => {
    setKindFilter('ALL');
    setPreset('THIS_MONTH');
    setCustomFrom('');
    setCustomTo('');
  };

  const clearFilter = (key: string) => {
    if (key === 'kind') setKindFilter('ALL');
    else if (key === 'preset') setPreset('THIS_MONTH');
    else if (key === 'from') setCustomFrom('');
    else if (key === 'to') setCustomTo('');
  };

  const deepLinkFacet = (kind: string) => {
    const spec = EXCEPTION_KINDS.find((e) => e.kind === kind);
    const facet = spec?.facet ?? `BY_${kind}`;
    return `/bursary/reports/view/payment-register?facet=${encodeURIComponent(facet)}`;
  };

  const openTxDrawer = (row: any) => {
    setDrawerTx(row);
    setDrawerOpen(true);
  };

  const brand = role === 'BURSARY' ? i18n.portals.bursary.dashboardBrand : i18n.portals.admin.dashboardBrand;
  const userText = role === 'BURSARY'
    ? `Bursary: ${user?.firstName ?? ''} ${user?.lastName ?? ''}`.trim()
    : i18n.portals.admin.dashboardGreeting(`${user?.firstName ?? ''} ${user?.lastName ?? ''}`.trim() || 'Admin');

  const runExport = async (fmt: 'xlsx' | 'pdf') => {
    if (!hasPerm(fmt === 'xlsx' ? 'REPORTS_EXPORT_EXCEL' : 'REPORTS_EXPORT_PDF', userPerms, isSuperAdmin)) return;
    try {
      setExporting(fmt);
      const body: any = { ...dateFilters };
      if (kindFilter !== 'ALL') body.kind = kindFilter;
      const result = await exportReconciliationExceptions(body, fmt);
      if (result instanceof Blob) {
        downloadBlob(result, `RECONCILIATION_EXCEPTIONS_${Date.now()}.${fmt === 'xlsx' ? 'xlsx' : 'pdf'}`);
        toast.success('Export ready', `${fmt === 'xlsx' ? 'Excel' : 'PDF'} file downloaded.`);
      } else if (result && typeof result === 'object' && 'queued' in (result as any)) {
        toast.info('Export queued', (result as any).message || 'You will receive an email when the file is ready.');
      }
    } catch (e: any) {
      // §48 — log the technical cause; show the operator a safe, actionable message.
      console.error('[reconciliation-exceptions] export failed', e);
      toast.error('Export failed', 'The export could not be generated. Please try again.');
    } finally { setExporting(null); }
  };

  // Shared date-range filter fields — rendered inline at ≥lg and inside the
  // mobile Drawer (identical field set and semantics in both).
  const filterFields = (
    <>
      <Field label="Date range" htmlFor="exc-preset">
        <Select
          id="exc-preset"
          value={preset}
          onChange={(e) => setPreset(e.target.value as Preset)}
        >
          {PRESETS.map((p) => (
            <option key={p.key} value={p.key}>{p.label}</option>
          ))}
        </Select>
      </Field>
      {preset === 'CUSTOM' && (
        <>
          <Field label="From" htmlFor="exc-from">
            <Input
              id="exc-from"
              type="date"
              value={customFrom}
              onChange={(e) => setCustomFrom(e.target.value)}
            />
          </Field>
          <Field label="To" htmlFor="exc-to">
            <Input
              id="exc-to"
              type="date"
              value={customTo}
              onChange={(e) => setCustomTo(e.target.value)}
            />
          </Field>
        </>
      )}
    </>
  );

  const content = (
    <div className="space-y-6 px-6 py-6 md:px-8 lg:px-10">
      <PageHeader
        breadcrumb={[
          { label: 'Reports Centre', to: '/bursary/reports/centre' },
          { label: 'Reconciliation Exceptions' },
        ]}
        title="Reconciliation Exception Report"
        description="Provider and ledger mismatches flagged by reconciliation, grouped by exception class. Drill into any class to review the affected transactions."
        actions={
          <>
            <Button
              variant="secondary"
              loading={exporting === 'xlsx'}
              disabled={!!exporting || !hasPerm('REPORTS_EXPORT_EXCEL', userPerms, isSuperAdmin)}
              leadingIcon={<FileSpreadsheet className="h-4 w-4" aria-hidden="true" />}
              onClick={() => runExport('xlsx')}
              title={hasPerm('REPORTS_EXPORT_EXCEL', userPerms, isSuperAdmin) ? 'Download Excel' : 'Missing REPORTS_EXPORT_EXCEL permission'}
            >
              Excel
            </Button>
            <Button
              variant="secondary"
              loading={exporting === 'pdf'}
              disabled={!!exporting || !hasPerm('REPORTS_EXPORT_PDF', userPerms, isSuperAdmin)}
              leadingIcon={<FileText className="h-4 w-4" aria-hidden="true" />}
              onClick={() => runExport('pdf')}
              title={hasPerm('REPORTS_EXPORT_PDF', userPerms, isSuperAdmin) ? 'Download PDF' : 'Missing REPORTS_EXPORT_PDF permission'}
            >
              PDF
            </Button>
          </>
        }
        tabs={
          <Tabs variant="pill" value={kindFilter} onChange={setKindFilter} items={kindTabs} />
        }
      />

      {totalCount > 0 && (
        <Alert tone="danger" title={`Exceptions requiring attention: ${totalCount.toLocaleString()}`}>
          <p>
            {loading
              ? 'Reconciling the selected period…'
              : `${categories.length} exception class${categories.length === 1 ? '' : 'es'} require review. Financial accuracy takes priority — inspect each class before exporting.`}
          </p>
          <div className="mt-2">
            <Button
              variant="secondary"
              size="sm"
              onClick={() => navigate('/bursary/reports/view/payment-register?facet=UNRECONCILED')}
            >
              Open Payment Register
            </Button>
          </div>
        </Alert>
      )}

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Stat
          label="Total exceptions"
          value={loading && !data ? '—' : totalCount.toLocaleString()}
          hint="Rows flagged across every exception class"
          tone="danger"
          icon={<ShieldAlert className="h-4 w-4" aria-hidden="true" />}
        />
        <Stat
          label="Exception classes"
          value={loading && !data ? '—' : categories.length.toLocaleString()}
          hint="Distinct reconciliation checks with findings"
          tone="warning"
          icon={<AlertTriangle className="h-4 w-4" aria-hidden="true" />}
        />
      </div>

      <Card>
        <CardBody className="space-y-3">
          {/* Mobile / tablet: single entry point to the date-range filters. */}
          <div className="flex items-center gap-2 lg:hidden">
            <Button
              variant="secondary"
              leadingIcon={<Filter className="h-4 w-4" aria-hidden="true" />}
              onClick={() => setFiltersOpen(true)}
            >
              Filters{activeFilters.length > 0 ? ` (${activeFilters.length})` : ''}
            </Button>
          </div>

          {/* Desktop: inline filter fields (same semantics as the Drawer). */}
          <div className="hidden gap-4 lg:grid lg:grid-cols-3">
            {filterFields}
          </div>

          {/* Removable active-filter chips. */}
          {activeFilters.length > 0 && (
            <div className="flex flex-wrap items-center gap-2">
              {activeFilters.map((c) => (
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
                    onClick={() => clearFilter(c.key)}
                  >
                    <span aria-hidden="true">×</span>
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

      {/* Refetch failure with data already on screen — `err` is sanitised (§48). */}
      {err && data && (
        <Alert tone="danger" title="Could not refresh reconciliation exceptions">
          <p>{err}</p>
          <div className="mt-2">
            <Button variant="secondary" size="sm" onClick={() => fetchExceptions()}>Retry</Button>
          </div>
        </Alert>
      )}

      <div className="space-y-3">
        {loading && !data ? (
          <TableWrap>
            <TableSkeleton rows={6} cols={7} />
          </TableWrap>
        ) : !data && err ? (
          <TableWrap>
            <ErrorState
              title="Failed to load reconciliation exceptions"
              description={err}
              action={<Button variant="secondary" onClick={() => fetchExceptions()}>Retry</Button>}
            />
          </TableWrap>
        ) : categories.length === 0 ? (
          <TableWrap>
            <EmptyState
              icon={<ShieldAlert className="h-6 w-6" aria-hidden="true" />}
              title={activeFilters.length > 0 ? 'No exceptions match the current filters' : 'No reconciliation exceptions'}
              description={
                activeFilters.length > 0
                  ? 'Try widening the date range or clearing the class filter.'
                  : 'No exceptions were detected for the selected period.'
              }
              action={
                activeFilters.length > 0 ? (
                  <Button variant="secondary" onClick={clearFilters}>Clear filters</Button>
                ) : undefined
              }
            />
          </TableWrap>
        ) : (
          categories.map((g: any, idx: number) => {
            const spec = EXCEPTION_KINDS.find((e) => e.kind === g.kind) ?? EXCEPTION_KINDS[idx % EXCEPTION_KINDS.length];
            const label = g.label ?? spec?.defaultLabel ?? g.kind;
            const description = g.description ?? spec?.descriptionHint ?? '';
            const count = Number(g.count ?? 0);
            const rows: any[] = g.rows ?? [];
            const isExpanded = expandedKinds.has(g.kind);
            return (
              <Card key={g.kind} className="overflow-hidden">
                <div className="flex flex-wrap items-center gap-3 px-5 py-4">
                  <button
                    type="button"
                    onClick={() => toggleKind(g.kind)}
                    aria-expanded={isExpanded}
                    className="group flex min-w-0 flex-1 items-center gap-3 rounded-control text-left"
                  >
                    <span
                      className={cn(
                        'inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-control',
                        count > 0 ? 'bg-danger-soft text-danger' : 'bg-line-100 text-ink-500',
                      )}
                    >
                      <ShieldAlert className="h-5 w-5" aria-hidden="true" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="flex flex-wrap items-center gap-2">
                        <span className="text-card-title text-ink-900 transition-colors group-hover:text-brand-700">{label}</span>
                        <Badge tone={count > 0 ? 'danger' : 'neutral'}>{count.toLocaleString()}</Badge>
                        <span className="font-mono text-caption text-ink-400">{g.kind}</span>
                      </span>
                      <span className="mt-0.5 block truncate text-body-sm text-ink-500">{description}</span>
                    </span>
                    {isExpanded
                      ? <ChevronDown className="h-5 w-5 shrink-0 text-ink-400" aria-hidden="true" />
                      : <ChevronRight className="h-5 w-5 shrink-0 text-ink-400" aria-hidden="true" />}
                  </button>
                  <a
                    href={deepLinkFacet(g.kind)}
                    className="inline-flex shrink-0 items-center gap-1 rounded-control border border-line-200 bg-surface px-2.5 py-1.5 text-caption font-semibold text-ink-700 transition-colors duration-[var(--dur-micro)] hover:border-brand-200 hover:bg-brand-50"
                  >
                    Drill-down <ExternalLink className="h-3 w-3" aria-hidden="true" />
                  </a>
                </div>

                {isExpanded && (
                  <div className="border-t border-line-100">
                    {/* Mobile: stacked cards — never a desktop-width table (§5). */}
                    <ul className="space-y-3 p-4 md:hidden">
                      {rows.length === 0 && (
                        <li className="text-body-sm text-ink-500">Try expanding the date range filter.</li>
                      )}
                      {rows.map((r: any, i: number) => (
                        <li key={i} className="rounded-card border border-line-200 bg-surface p-3">
                          <div className="flex items-start justify-between gap-3">
                            <div className="min-w-0">
                              <div className="truncate font-mono text-body-sm text-ink-900">
                                {r.transactionReference ?? r.transactionId ?? r.id ?? r.reference ?? '—'}
                              </div>
                              <div className="mt-1 text-body-sm text-ink-700">
                                {r.studentName ?? ([r.firstName, r.lastName].filter(Boolean).join(' ') || '—')}
                              </div>
                              <div className="mt-0.5 font-mono text-caption text-ink-500">{r.matricNumber ?? '—'}</div>
                              <div className="mt-0.5 font-mono text-caption text-ink-500">Receipt: {r.receiptNumber ?? '—'}</div>
                            </div>
                            <div className="shrink-0 text-right font-mono text-body-sm tabular-nums text-ink-900">
                              {r.amount != null ? fmtNGN(r.amount) : r.totalAmount != null ? fmtNGN(r.totalAmount) : '—'}
                            </div>
                          </div>
                          <p className="mt-2 text-body-sm text-ink-500">{r.note ?? r.message ?? r.detail ?? r.description ?? '—'}</p>
                          <div className="mt-3 flex flex-wrap items-center gap-2">
                            <Button variant="secondary" size="sm" onClick={() => openTxDrawer(r)}>Details</Button>
                            {r.studentId && (
                              <a
                                href={`/bursary/reports/student-statement?studentId=${encodeURIComponent(r.studentId)}`}
                                className="inline-flex items-center gap-1 rounded-control border border-line-200 bg-surface px-2.5 py-1.5 text-caption font-semibold text-ink-700 transition-colors duration-[var(--dur-micro)] hover:border-brand-200 hover:bg-brand-50"
                              >
                                Student <ExternalLink className="h-3 w-3" aria-hidden="true" />
                              </a>
                            )}
                            <a
                              href={deepLinkFacet(g.kind)}
                              className="inline-flex items-center gap-1 rounded-control border border-line-200 bg-surface px-2.5 py-1.5 text-caption font-semibold text-ink-700 transition-colors duration-[var(--dur-micro)] hover:border-brand-200 hover:bg-brand-50"
                            >
                              Register <ExternalLink className="h-3 w-3" aria-hidden="true" />
                            </a>
                          </div>
                        </li>
                      ))}
                    </ul>

                    {/* ≥md: column-reduced table (low-priority columns reveal at lg/xl). */}
                    <div className="hidden overflow-x-auto md:block">
                      <Table>
                        <THead>
                          <tr>
                            <TH>Ref / ID</TH>
                            <TH>Student</TH>
                            <TH>Matric</TH>
                            <TH className="hidden lg:table-cell">Receipt</TH>
                            <TH className="text-right">Amount</TH>
                            <TH className="hidden xl:table-cell">Note / Detail</TH>
                            <TH>Actions</TH>
                          </tr>
                        </THead>
                        <TBody>
                          {rows.length === 0 && (
                            <TR>
                              <TD colSpan={7} className="py-8 text-center text-ink-500">Try expanding the date range filter.</TD>
                            </TR>
                          )}
                          {rows.map((r: any, i: number) => (
                            <TR key={i}>
                              <TD className="whitespace-nowrap font-mono text-body-sm">{r.transactionReference ?? r.transactionId ?? r.id ?? r.reference ?? '—'}</TD>
                              <TD className="whitespace-nowrap">{r.studentName ?? ([r.firstName, r.lastName].filter(Boolean).join(' ') || '—')}</TD>
                              <TD className="whitespace-nowrap font-mono text-body-sm">{r.matricNumber ?? '—'}</TD>
                              <TD className="hidden whitespace-nowrap font-mono text-body-sm lg:table-cell">{r.receiptNumber ?? '—'}</TD>
                              <TD className="whitespace-nowrap text-right font-mono tabular-nums">
                                {r.amount != null ? fmtNGN(r.amount) : r.totalAmount != null ? fmtNGN(r.totalAmount) : '—'}
                              </TD>
                              <TD className="hidden max-w-xs truncate xl:table-cell">{r.note ?? r.message ?? r.detail ?? r.description ?? '—'}</TD>
                              <TD className="whitespace-nowrap">
                                <div className="flex items-center gap-1.5">
                                  <Button variant="secondary" size="sm" onClick={() => openTxDrawer(r)}>Details</Button>
                                  {r.studentId && (
                                    <a
                                      href={`/bursary/reports/student-statement?studentId=${encodeURIComponent(r.studentId)}`}
                                      className="inline-flex items-center gap-1 rounded-control border border-line-200 bg-surface px-2.5 py-1.5 text-caption font-semibold text-ink-700 transition-colors duration-[var(--dur-micro)] hover:border-brand-200 hover:bg-brand-50"
                                    >
                                      Student <ExternalLink className="h-3 w-3" aria-hidden="true" />
                                    </a>
                                  )}
                                  <a
                                    href={deepLinkFacet(g.kind)}
                                    className="inline-flex items-center gap-1 rounded-control border border-line-200 bg-surface px-2.5 py-1.5 text-caption font-semibold text-ink-700 transition-colors duration-[var(--dur-micro)] hover:border-brand-200 hover:bg-brand-50"
                                  >
                                    Register <ExternalLink className="h-3 w-3" aria-hidden="true" />
                                  </a>
                                </div>
                              </TD>
                            </TR>
                          ))}
                        </TBody>
                      </Table>
                    </div>
                  </div>
                )}
              </Card>
            );
          })
        )}
      </div>

      {/* Mobile / tablet filter drawer — identical fields to the inline desktop bar. */}
      <Drawer
        isOpen={filtersOpen}
        onClose={() => setFiltersOpen(false)}
        title="Filters"
        description="Refine the exception report by date range."
        side="right"
        size="md"
        footer={
          <>
            <Button variant="ghost" onClick={clearFilters}>Clear filters</Button>
            <Button onClick={() => setFiltersOpen(false)}>Apply</Button>
          </>
        }
      >
        <div className="grid grid-cols-1 gap-4">{filterFields}</div>
      </Drawer>

      <TxnDetailsDrawer
        isOpen={drawerOpen}
        onClose={() => { setDrawerOpen(false); setDrawerTx(null); }}
        transaction={drawerTx}
      />
    </div>
  );

  return (
    <PortalShell
      role={role}
      activePath={activePath}
      brand={brand}
      userText={userText}
      userEmail={user?.email}
      onLogout={logout}
      userPermissions={userPerms}
      navCounters={navCounts}
      showGlobalSearch
    >
      {content}
    </PortalShell>
  );
};

export default ExceptionsPage;
