// STAGE 5 F2 — Reports Centre Page (Bursary & Admin).
// Layout:
//   Header: Page title + period badge
//   Top row: Date preset chips (Today | Yesterday | ThisWeek | ThisMonth | LastMonth | ThisSession | Custom) + optional Custom From/To
//   12+ Summary Cards grid (clickable → Payment Register R5 pre-filtered by facet name)
//   Provider facet chips row: [All] [Paystack] [ALATPay]
//   Quick-links bar: Student Statement + Reconciliation Exceptions with N badge
//   Report Library grid: Collections | Revenue | Accounting | Reconciliation groups, each with cards
// All RBAC enforced: lock icon if !hasPermission(viewPermission).

import React, { useEffect, useMemo, useState } from 'react';
import PortalShell from '../../components/PortalShell';
import { useAuth } from '../../context/AuthContext';
import { navCounters, NavCounters } from '../../services/api';
import { i18n } from '../../i18n/en';
import { Link, useNavigate } from 'react-router-dom';
import {
  FileSpreadsheet, TrendingUp, CreditCard, Banknote,
  Wallet, ArrowRightLeft, Receipt, Landmark, BarChart3, PieChart,
  Users, FileText, AlertTriangle, LayoutGrid,
  ChevronRight, CircleDollarSign, Activity, Building2,
  Loader2, Search, Lock, CheckCircle2,
} from 'lucide-react';
import {
  REPORT_LIBRARY,
  applyDatePreset,
  getDashboardSummary,
  getReconciliationExceptions,
  type ReportsBaseFilters,
  type DashboardFacetName,
} from '../../services/reportsApi';
import {
  Badge,
  Button,
  Card,
  CardBody,
  EmptyState,
  ErrorState,
  Field,
  Input,
  PageHeader,
  Skeleton,
  Stat,
  Tabs,
} from '../../components/ui';

type Role = 'BURSARY' | 'ADMIN';
type Preset = 'TODAY'|'YESTERDAY'|'THIS_WEEK'|'THIS_MONTH'|'LAST_MONTH'|'THIS_SESSION'|'CUSTOM';
type ProviderChip = 'ALL' | 'PAYSTACK' | 'ALATPAY';

// Flag-aware capability check. Only a PROTECTED SUPER ADMIN
// (`role === 'ADMIN' && isSuperAdmin === true`) bypasses; a NORMAL ADMIN is
// evaluated against its effective permissions exactly like BURSARY. An EMPTY
// permission array never activates a fallback.
const hasPermission = (perm: string | undefined, perms?: string[], isSuperAdmin?: boolean): boolean => {
  if (!perm) return true;
  if (isSuperAdmin === true) return true;
  if (!perms || perms.length === 0) return false;
  return perms.includes(perm);
};

const fmtNGN = (v: number | string | null | undefined): string => {
  if (v === null || v === undefined || v === '') return '₦0.00';
  const num = typeof v === 'number' ? v : Number(String(v).replace(/[^0-9.-]/g, ''));
  if (Number.isNaN(num)) return '₦0.00';
  return `₦${num.toLocaleString('en-NG', { maximumFractionDigits: 2, minimumFractionDigits: 2 })}`;
};

const fmtInt = (v: number | string | null | undefined): string => {
  if (v === null || v === undefined || v === '') return '0';
  const num = typeof v === 'number' ? v : Number(String(v).replace(/[^0-9.-]/g, ''));
  if (Number.isNaN(num)) return '0';
  return num.toLocaleString('en-NG', { maximumFractionDigits: 0 });
};

const formatPeriodBadge = (dateFromStr?: string, dateToStr?: string): string => {
  if (!dateFromStr && !dateToStr) return 'All time';
  const fmt = (s: string) => {
    const d = new Date(s);
    if (Number.isNaN(d.getTime())) return s;
    return d.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
  };
  if (dateFromStr && dateToStr) return `${fmt(dateFromStr)} — ${fmt(dateToStr)}`;
  if (dateFromStr) return `From ${fmt(dateFromStr)}`;
  return `Until ${fmt(dateToStr!)}`;
};

export interface ReportsCentreProps { role: Role; activePath: string; }

const PRESETS: Array<{ key: Preset; label: string }> = [
  { key: 'TODAY', label: 'Today' },
  { key: 'YESTERDAY', label: 'Yesterday' },
  { key: 'THIS_WEEK', label: 'This Week' },
  { key: 'THIS_MONTH', label: 'This Month' },
  { key: 'LAST_MONTH', label: 'Last Month' },
  { key: 'THIS_SESSION', label: 'This Session' },
  { key: 'CUSTOM', label: 'Custom Range' },
];

const PROVIDER_CHIPS: Array<{ key: ProviderChip; label: string }> = [
  { key: 'ALL', label: 'All' },
  { key: 'PAYSTACK', label: 'Paystack' },
  { key: 'ALATPAY', label: 'ALATPay' },
];

type DashboardCardDef = {
  key: string;
  title: string;
  icon: React.ComponentType<{ className?: string }>;
  tone: 'neutral' | 'brand' | 'success' | 'warning' | 'danger' | 'gold';
  permission?: string;
  facetName: DashboardFacetName;
  accessor: (cards: any) => number | string | null | undefined;
  isMoney?: boolean;
};

const DashboardCardsDef: DashboardCardDef[] = [
  {
    key: 'totalCollected',
    title: 'Total Collected',
    icon: CircleDollarSign,
    tone: 'success',
    permission: 'REPORTS_VIEW_COLLECTIONS',
    facetName: 'GROSS_ALL',
    accessor: (c) => c?.totalCollected,
    isMoney: true,
  },
  {
    key: 'numSuccessfulPayments',
    title: 'Successful Payments',
    icon: CreditCard,
    tone: 'brand',
    permission: 'REPORTS_VIEW_COLLECTIONS',
    facetName: 'GROSS_ALL',
    accessor: (c) => c?.numSuccessfulPayments,
  },
  {
    key: 'uniquePayers',
    title: 'Unique Payers',
    icon: Users,
    tone: 'brand',
    permission: 'REPORTS_VIEW_COLLECTIONS',
    facetName: 'UNIQUE_PAYERS',
    accessor: (c) => c?.uniquePayers,
  },
  {
    key: 'avgPayment',
    title: 'Avg Payment',
    icon: Banknote,
    tone: 'neutral',
    permission: 'REPORTS_VIEW_COLLECTIONS',
    facetName: 'GROSS_ALL',
    accessor: (c) => c?.avgPayment,
    isMoney: true,
  },
  {
    key: 'paystackCollected',
    title: 'Paystack',
    icon: Activity,
    tone: 'brand',
    permission: 'REPORTS_VIEW_COLLECTIONS',
    facetName: 'BY_PAYSTACK',
    accessor: (c) => c?.paystackCollected,
    isMoney: true,
  },
  {
    key: 'alatpayCollected',
    title: 'ALATPay',
    icon: Building2,
    tone: 'brand',
    permission: 'REPORTS_VIEW_COLLECTIONS',
    facetName: 'BY_ALATPAY',
    accessor: (c) => c?.alatpayCollected,
    isMoney: true,
  },
  {
    key: 'convenienceFee',
    title: 'Convenience Fee',
    icon: Wallet,
    tone: 'warning',
    permission: 'REPORTS_VIEW_ACCOUNTING',
    facetName: 'BY_CONVENIENCE',
    accessor: (c) => c?.convenienceFee,
    isMoney: true,
  },
  {
    key: 'serviceCharge',
    title: 'Service Charge',
    icon: FileSpreadsheet,
    tone: 'warning',
    permission: 'REPORTS_VIEW_ACCOUNTING',
    facetName: 'BY_SERVICE',
    accessor: (c) => c?.serviceCharge,
    isMoney: true,
  },
  {
    key: 'gatewayFees',
    title: 'Gateway Fees',
    icon: ArrowRightLeft,
    tone: 'neutral',
    permission: 'REPORTS_VIEW_ACCOUNTING',
    facetName: 'BY_GATEWAY',
    accessor: (c) => c?.gatewayFees,
    isMoney: true,
  },
  {
    key: 'refunds',
    title: 'Refunds',
    icon: Receipt,
    tone: 'danger',
    permission: 'REPORTS_VIEW_ACCOUNTING',
    facetName: 'BY_REFUND',
    accessor: (c) => c?.refunds,
    isMoney: true,
  },
  {
    key: 'totalCharged',
    title: 'Total Charged',
    icon: CircleDollarSign,
    tone: 'neutral',
    permission: 'REPORTS_VIEW_ACCOUNTING',
    facetName: 'GROSS_ALL',
    accessor: (c) => c?.totalCharged,
    isMoney: true,
  },
  {
    key: 'netBellsCollection',
    title: 'Net Bells Collection',
    icon: TrendingUp,
    tone: 'success',
    permission: 'REPORTS_VIEW_COLLECTIONS',
    facetName: 'BY_NET',
    accessor: (c) => c?.netBellsCollection,
    isMoney: true,
  },
  {
    key: 'settlementEvidenceAmount',
    title: 'Settled Amount',
    icon: Landmark,
    tone: 'success',
    permission: 'REPORTS_VIEW_RECONCILIATION',
    facetName: 'RECONCILED',
    accessor: (c) => c?.settlementEvidenceAmount,
    isMoney: true,
  },
  {
    key: 'fullySettledCount',
    title: 'Fully Settled Txs',
    icon: CheckCircle2,
    tone: 'success',
    permission: 'REPORTS_VIEW_RECONCILIATION',
    facetName: 'FULLY_SETTLED',
    accessor: (c) => c?.fullySettledCount,
  },
  {
    key: 'partialSettlementCount',
    title: 'Partially Settled Txs',
    icon: AlertTriangle,
    tone: 'warning',
    permission: 'REPORTS_VIEW_RECONCILIATION',
    facetName: 'PARTIALLY_SETTLED',
    accessor: (c) => c?.partialSettlementCount,
  },
  {
    key: 'outstandingSettlementAmount',
    title: 'Outstanding Settlement',
    icon: AlertTriangle,
    tone: 'warning',
    permission: 'REPORTS_VIEW_RECONCILIATION',
    facetName: 'OUTSTANDING_SETTLEMENT',
    accessor: (c) => c?.outstandingSettlementAmount,
    isMoney: true,
  },
];

const ReportsCentre: React.FC<ReportsCentreProps> = ({ role, activePath }) => {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const [navCounts, setNavCounts] = useState<NavCounters>({});
  const [preset, setPreset] = useState<Preset>('THIS_MONTH');
  const [customFrom, setCustomFrom] = useState<string>('');
  const [customTo, setCustomTo] = useState<string>('');
  const [provider, setProvider] = useState<ProviderChip>('ALL');
  const [loading, setLoading] = useState(true);
  const [cards, setCards] = useState<any>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [excLoading, setExcLoading] = useState(false);
  const [excTotalCount, setExcTotalCount] = useState<number | null>(null);
  const [activeGroup, setActiveGroup] = useState<'all' | 'Collections' | 'Revenue' | 'Accounting' | 'Reconciliation'>('all');

  const userPerms = (user?.permissions as string[] | undefined) ?? [];
  const isSuperAdmin = user?.role === 'ADMIN' && (user as any)?.isSuperAdmin === true;

  useEffect(() => { navCounters().then(setNavCounts).catch(() => {}); }, []);

  const filters = useMemo<ReportsBaseFilters>(() => {
    const r = applyDatePreset(
      preset,
      customFrom ? new Date(customFrom) : undefined,
      customTo ? new Date(customTo) : undefined,
    );
    const out: ReportsBaseFilters = {
      dateFrom: r.dateFrom ? r.dateFrom.toISOString().slice(0, 10) : undefined,
      dateTo: r.dateTo ? r.dateTo.toISOString().slice(0, 10) : undefined,
    };
    if (provider !== 'ALL') out.provider = provider;
    return out;
  }, [preset, customFrom, customTo, provider]);

  const canViewCollections = hasPermission('REPORTS_VIEW_COLLECTIONS', userPerms, isSuperAdmin);
  const canViewReconciliation = hasPermission('REPORTS_VIEW_RECONCILIATION', userPerms, isSuperAdmin);

  useEffect(() => {
    // GET /reports/dashboard-summary is protected by REPORTS_VIEW_COLLECTIONS on
    // the backend. A user who reached the Reports Centre through a different
    // report permission (REVENUE / ACCOUNTING / RECONCILIATION) must still be
    // able to use this page, so we never request collection data the session is
    // not entitled to view — and a denied request must never fail the page.
    if (!canViewCollections) {
      setCards(null);
      setLoadError(null);
      setLoading(false);
      return;
    }
    let mounted = true;
    setLoading(true);
    setLoadError(null);
    getDashboardSummary(filters)
      .then((d: any) => { if (mounted) setCards(d?.cards ?? d ?? null); })
      .catch((e: any) => { if (mounted) setLoadError(String(e?.message ?? e).slice(0, 200)); })
      .finally(() => { if (mounted) setLoading(false); });
    return () => { mounted = false; };
  }, [filters, canViewCollections]);

  useEffect(() => {
    // The exceptions badge is only meaningful for a session allowed to open the
    // Reconciliation Exceptions report; skip the request entirely otherwise.
    if (!canViewReconciliation) {
      setExcTotalCount(null);
      setExcLoading(false);
      return;
    }
    let mounted = true;
    setExcLoading(true);
    const ef: ReportsBaseFilters = {};
    if (filters.dateFrom) ef.dateFrom = filters.dateFrom;
    if (filters.dateTo) ef.dateTo = filters.dateTo;
    getReconciliationExceptions(ef)
      .then((d: any) => { if (mounted) setExcTotalCount(Number(d?.totalCount ?? 0)); })
      .catch(() => { if (mounted) setExcTotalCount(0); })
      .finally(() => { if (mounted) setExcLoading(false); });
    return () => { mounted = false; };
  }, [filters.dateFrom, filters.dateTo, canViewReconciliation]);

  const brand = role === 'BURSARY' ? i18n.portals.bursary.dashboardBrand : i18n.portals.admin.dashboardBrand;
  const userText = role === 'BURSARY'
    ? `Bursary: ${user?.firstName ?? ''} ${user?.lastName ?? ''}`.trim()
    : i18n.portals.admin.dashboardGreeting(`${user?.firstName ?? ''} ${user?.lastName ?? ''}`.trim() || 'Admin');

  const periodBadge = formatPeriodBadge(filters.dateFrom as string | undefined, filters.dateTo as string | undefined);

  const openRegisterWithFacet = (facetName: DashboardFacetName) => {
    const params = new URLSearchParams();
    params.set('facet', facetName);
    if (filters.dateFrom) params.set('dateFrom', String(filters.dateFrom));
    if (filters.dateTo) params.set('dateTo', String(filters.dateTo));
    navigate(`/bursary/reports/view/payment-register?${params.toString()}`);
  };

  const groups: Array<'Collections'|'Revenue'|'Accounting'|'Reconciliation'> = ['Collections','Revenue','Accounting','Reconciliation'];

  const groupCounts: Record<string, number> = {
    Collections: REPORT_LIBRARY.filter(r => r.group === 'Collections').length,
    Revenue: REPORT_LIBRARY.filter(r => r.group === 'Revenue').length,
    Accounting: REPORT_LIBRARY.filter(r => r.group === 'Accounting').length,
    Reconciliation: REPORT_LIBRARY.filter(r => r.group === 'Reconciliation').length,
  };

  const groupTone: Record<string, 'success' | 'info' | 'brand' | 'warning'> = {
    Collections: 'success',
    Revenue: 'info',
    Accounting: 'brand',
    Reconciliation: 'warning',
  };

  const content = (
    <div className="w-full space-y-6">
      <PageHeader
        breadcrumb={[
          { label: role === 'BURSARY' ? 'Bursary' : 'Admin' },
          { label: 'Reports' },
          { label: 'Reports Centre' },
        ]}
        title="Bursary Reports"
        description={
          <span className="inline-flex flex-wrap items-center gap-2">
            Collections, revenue, accounting and reconciliation reports for the selected period.
            <Badge tone="neutral" dot>{periodBadge}</Badge>
          </span>
        }
        actions={
          canViewCollections ? (
            <Button
              variant="secondary"
              leadingIcon={<LayoutGrid className="h-4 w-4" aria-hidden="true" />}
              onClick={() => openRegisterWithFacet('GROSS_ALL')}
            >
              Payment Register
            </Button>
          ) : undefined
        }
      />

      {/* Date preset selector */}
      <Card>
        <CardBody className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className="mr-1 text-label uppercase tracking-wide text-ink-500">Date preset</span>
            {PRESETS.map((p) => (
              <Button
                key={p.key}
                size="sm"
                variant={preset === p.key ? 'primary' : 'secondary'}
                onClick={() => setPreset(p.key)}
              >
                {p.label}
              </Button>
            ))}
          </div>
          {preset === 'CUSTOM' && (
            <div className="flex flex-wrap items-end gap-3">
              <Field label="From" htmlFor="rc-custom-from">
                <Input
                  id="rc-custom-from"
                  type="date"
                  value={customFrom}
                  onChange={(e) => setCustomFrom(e.target.value)}
                />
              </Field>
              <Field label="To" htmlFor="rc-custom-to">
                <Input
                  id="rc-custom-to"
                  type="date"
                  value={customTo}
                  onChange={(e) => setCustomTo(e.target.value)}
                />
              </Field>
            </div>
          )}
        </CardBody>
      </Card>

      {/* Quick links */}
      <Card>
        <CardBody className="flex flex-wrap items-center gap-3">
          <span className="mr-1 text-label uppercase tracking-wide text-ink-500">Quick links</span>
          <Link
            to="/bursary/reports/student-statement"
            className={`inline-flex items-center gap-2 rounded-control border border-line-300 bg-white px-3 py-1.5 text-body-sm font-medium text-ink-700 shadow-sm transition-colors duration-[var(--dur-micro)] hover:bg-surface-muted ${!hasPermission('REPORTS_VIEW_STUDENT_STATEMENT', userPerms, isSuperAdmin) ? 'hidden' : ''}`}
          >
            <Search className="h-4 w-4" aria-hidden="true" />
            <span>Student Statement</span>
          </Link>
          <Link
            to="/bursary/reports/exceptions"
            className={`inline-flex items-center gap-2 rounded-control border border-line-300 bg-white px-3 py-1.5 text-body-sm font-medium text-ink-700 shadow-sm transition-colors duration-[var(--dur-micro)] hover:bg-surface-muted ${!hasPermission('REPORTS_VIEW_RECONCILIATION', userPerms, isSuperAdmin) ? 'hidden' : ''}`}
          >
            <AlertTriangle className="h-4 w-4" aria-hidden="true" />
            <span>Reconciliation Exceptions</span>
            {excLoading ? (
              <Loader2 className="h-3 w-3 animate-spin text-ink-400" aria-hidden="true" />
            ) : (excTotalCount ?? 0) > 0 ? (
              <Badge tone={(excTotalCount ?? 0) >= 10 ? 'danger' : 'warning'}>
                {fmtInt(excTotalCount)}
              </Badge>
            ) : null}
          </Link>
        </CardBody>
      </Card>

      {/* Summary load failure — friendly copy, never raw backend detail. */}
      {loadError && (
        <Card>
          <ErrorState
            title="Failed to load summary cards"
            description="The summary figures could not be loaded right now. Please try again in a moment."
          />
        </Card>
      )}

      {/* 12+ Summary Cards Grid — every card is backed by GET /reports/dashboard-summary,
          which the backend gates with REPORTS_VIEW_COLLECTIONS. The section is hidden
          entirely for sessions that may not view collections so no unauthorized
          collection summary data is fetched or displayed. */}
      {canViewCollections && (
      <section className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <BarChart3 className="h-5 w-5 text-brand-600" aria-hidden="true" />
            <h2 className="text-section text-ink-900">Summary Cards</h2>
            <span className="text-caption text-ink-500">Click any card to drill into the Payment Register</span>
          </div>
          {loading && <span className="inline-flex items-center gap-1.5 text-caption text-ink-500"><Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" /> Loading…</span>}
        </div>

        {/* Provider facet chips */}
        <div className="flex flex-wrap items-center gap-2">
          <span className="mr-1 text-label uppercase tracking-wide text-ink-500">Provider</span>
          {PROVIDER_CHIPS.map((p) => (
            <Button
              key={p.key}
              size="sm"
              variant={provider === p.key ? 'primary' : 'secondary'}
              onClick={() => setProvider(p.key)}
            >
              {p.label}
            </Button>
          ))}
        </div>

        {loading ? (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {Array.from({ length: 6 }).map((_, i) => (
              <Skeleton key={i} className="h-[104px] rounded-card" />
            ))}
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {DashboardCardsDef.filter((cd) => hasPermission(cd.permission, userPerms, isSuperAdmin)).map((cd) => {
              const raw = cards ? cd.accessor(cards) : undefined;
              const display = raw === undefined || raw === null
                ? <span className="text-ink-400">—</span>
                : cd.isMoney
                  ? fmtNGN(Number(raw))
                  : fmtInt(raw);
              const Icon = cd.icon;
              return (
                <button
                  key={cd.key}
                  type="button"
                  onClick={() => openRegisterWithFacet(cd.facetName)}
                  className="group rounded-card text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500/40"
                  aria-label={`${cd.title} — click to drill down`}
                >
                  <Stat
                    label={cd.title}
                    tone={cd.tone}
                    icon={<Icon className="h-4 w-4" aria-hidden="true" />}
                    value={display}
                    hint={
                      <span className="inline-flex items-center gap-0.5">
                        Drill down
                        <ChevronRight className="h-3 w-3 transition-transform duration-[var(--dur-micro)] group-hover:translate-x-0.5" aria-hidden="true" />
                      </span>
                    }
                    className="h-full transition-transform duration-[var(--dur-micro)] group-hover:-translate-y-0.5"
                  />
                </button>
              );
            })}
          </div>
        )}
      </section>
      )}

      {/* Report Library — categorized */}
      <section className="space-y-4 pb-8">
        <div className="flex flex-wrap items-center gap-2">
          <LayoutGrid className="h-5 w-5 text-brand-600" aria-hidden="true" />
          <h2 className="text-section text-ink-900">Report Library</h2>
          <span className="text-caption text-ink-500">
            Collections {groupCounts.Collections} · Revenue {groupCounts.Revenue} · Accounting {groupCounts.Accounting} · Reconciliation {groupCounts.Reconciliation}
          </span>
        </div>

        <Tabs
          variant="pill"
          value={activeGroup}
          onChange={(id) => setActiveGroup(id as typeof activeGroup)}
          items={[
            { id: 'all', label: 'All', count: REPORT_LIBRARY.length },
            ...groups.map((g) => ({ id: g, label: g, count: groupCounts[g] })),
          ]}
        />

        <div className="space-y-8">
          {groups.filter((g) => activeGroup === 'all' || activeGroup === g).map((g) => {
            const reports = REPORT_LIBRARY.filter((r) => r.group === g);
            if (reports.length === 0) return null;
            const visibleCount = reports.filter((r) => hasPermission(r.viewPermission, userPerms, isSuperAdmin)).length;
            return (
              <div key={g} className="space-y-3">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge tone={groupTone[g] ?? 'neutral'}>
                    <PieChart className="h-3 w-3" aria-hidden="true" /> {g} · {reports.length}
                  </Badge>
                  {visibleCount < reports.length && (
                    <span className="text-caption text-ink-500">{visibleCount} available</span>
                  )}
                </div>
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
                  {reports.map((r) => {
                    const canView = hasPermission(r.viewPermission, userPerms, isSuperAdmin);
                    const qs = (filters.dateFrom || filters.dateTo)
                      ? `?${[filters.dateFrom && `dateFrom=${filters.dateFrom}`, filters.dateTo && `dateTo=${filters.dateTo}`].filter(Boolean).join('&')}`
                      : '';
                    const inner = (
                      <Card className="group flex h-full flex-col transition-all duration-[var(--dur-micro)] hover:-translate-y-0.5 hover:border-brand-300 hover:shadow-modal">
                        <CardBody className="flex h-full flex-col gap-3">
                          <div className="flex items-start justify-between">
                            <span className={`inline-flex h-10 w-10 items-center justify-center rounded-control border ${canView ? 'border-brand-100 bg-brand-50 text-brand-600' : 'border-line-200 bg-line-100 text-ink-400'}`}>
                              <FileText className="h-5 w-5" aria-hidden="true" />
                            </span>
                            {canView ? (
                              <ChevronRight className="h-4 w-4 text-ink-400 transition-colors group-hover:text-brand-600" aria-hidden="true" />
                            ) : (
                              <Lock className="h-4 w-4 text-ink-400" aria-label="Requires permission" />
                            )}
                          </div>
                          <div>
                            <div className={`text-card-title ${canView ? 'text-ink-900' : 'text-ink-500'}`}>{r.title}</div>
                            <div className="mt-1 text-body-sm text-ink-500">{r.subtitle}</div>
                          </div>
                          <div className="mt-auto text-caption">
                            {canView ? (
                              <span className="inline-flex items-center gap-1 font-medium text-brand-600">
                                Open report
                                <ChevronRight className="h-3 w-3 transition-transform duration-[var(--dur-micro)] group-hover:translate-x-0.5" aria-hidden="true" />
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 text-ink-400">
                                Permission required
                                <Lock className="h-3 w-3" aria-hidden="true" />
                              </span>
                            )}
                          </div>
                        </CardBody>
                      </Card>
                    );
                    return canView ? (
                      <Link key={r.key} to={r.pageRoute + qs} className="block rounded-card focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500/40">
                        {inner}
                      </Link>
                    ) : (
                      <div key={r.key} className="block cursor-not-allowed opacity-90">
                        {inner}
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}
          {groups.every((g) => REPORT_LIBRARY.filter((r) => r.group === g && hasPermission(r.viewPermission, userPerms, isSuperAdmin)).length === 0) && (
            <Card>
              <EmptyState
                icon={<Search className="h-6 w-6" aria-hidden="true" />}
                title="No reports available"
                description="Contact an administrator to grant REPORTS_VIEW_* permissions."
              />
            </Card>
          )}
        </div>
      </section>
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

export default ReportsCentre;
