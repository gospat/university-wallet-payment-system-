import React, { useEffect, useMemo, useState } from 'react';
import { useAuth } from '../../context/AuthContext';
import {
  ShieldCheck,
  Mail,
  History,
  Banknote,
  Users,
  TrendingUp,
  Download,
  FileText,
  CalendarDays,
  ArrowUpRight,
  Layers,
  GraduationCap,
  Receipt,
  Percent,
  ListChecks,
  AlertTriangle,
  RefreshCw,
} from 'lucide-react';
import api, { navCounters, NavCounters } from '../../services/api';
import Modal from '../../components/Modal';
import PortalShell from '../../components/PortalShell';
import { i18n } from '../../i18n/en';
import { useLocation } from 'react-router-dom';
import { lagosDateOnly, shiftDateOnly } from '../../utils/lagosDate';
import {
  PageHeader,
  Card,
  Stat,
  Badge,
  Button,
  Table,
  THead,
  TBody,
  TR,
  TH,
  TD,
  TableSkeleton,
  EmptyState,
  ErrorState,
  Field,
  Input,
  Select,
} from '../../components/ui';

const naira = (v: string | number) => {
  const n = Number(v);
  if (!isFinite(n)) return '₦0.00';
  return `₦${n.toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
};

type Summary = {
  cards?: any;
  recentTransactions?: any[];
};

type Trend = {
  buckets?: Array<{ label: string; value: number; count: number; date: string }>;
  total?: number;
  totalCount?: number;
  unit?: 'day' | 'week' | 'month';
  filters?: any;
};

type ByCat = {
  rows?: Array<{ id: number; name: string; code: string; total: number; count: number }>;
  grandTotal?: number;
  filters?: any;
};

type Filters = {
  dateFrom: string;
  dateTo: string;
  groupBy: 'day' | 'week' | 'month';
};

const Sparkline: React.FC<{ points: number[]; color?: string }> = ({ points, color = '#0b60ab' }) => {
  const width = 220;
  const height = 52;
  const pad = 4;
  if (!points.length) return null;
  const max = Math.max(...points, 1);
  const min = Math.min(...points, 0);
  const range = Math.max(1, max - min);
  const stepX = (width - pad * 2) / Math.max(1, points.length - 1);
  const coords = points.map((v, i) => {
    const x = pad + i * stepX;
    const y = height - pad - ((v - min) / range) * (height - pad * 2);
    return `${x},${y}`;
  });
  const area = `${pad},${height - pad} ${coords.join(' ')} ${width - pad},${height - pad}`;
  return (
    <svg width={width} height={height} className="overflow-visible" aria-hidden="true">
      <polygon points={area} fill={color} fillOpacity={0.1} />
      <polyline
        points={coords.join(' ')}
        fill="none"
        stroke={color}
        strokeWidth={2}
        strokeLinejoin="round"
        strokeLinecap="round"
      />
    </svg>
  );
};

/**
 * Bar chart with label-collision protection. When there are many buckets the
 * per-bar value labels are dropped and x-axis labels are thinned so adjacent
 * bars never overlap their text. Financial values themselves are unchanged.
 */
const BarChart: React.FC<{
  data: Array<{ label: string; value: number }>;
  height?: number;
  color?: string;
  valueFormatter?: (n: number) => string;
}> = ({ data, height = 260, color = '#0b60ab', valueFormatter }) => {
  const width = 720;
  const padL = 64;
  const padR = 16;
  const padT = 20;
  const padB = 56;
  const innerW = width - padL - padR;
  const innerH = height - padT - padB;
  const fmt = valueFormatter ?? ((n: number) => naira(n));
  if (!data.length) return null;
  const max = Math.max(1, ...data.map((d) => d.value));
  const step = innerW / data.length;
  const barW = Math.max(3, step * 0.62);
  const dense = data.length > 10;
  const labelEvery = Math.ceil(data.length / 10);
  return (
    <div className="w-full overflow-x-auto">
      <svg width={width} height={height} className="min-w-[720px]" role="img" aria-label="Collections over time">
        {Array.from({ length: 5 }).map((_, i) => {
          const y = padT + (innerH / 4) * i;
          const val = max - (max / 4) * i;
          return (
            <g key={i}>
              <line x1={padL} y1={y} x2={width - padR} y2={y} stroke="#e2e8f0" strokeDasharray="3 3" />
              <text x={padL - 10} y={y + 4} textAnchor="end" fontSize={10} fill="#94a3b8">
                {fmt(val)}
              </text>
            </g>
          );
        })}
        {data.map((d, i) => {
          const h = (d.value / max) * innerH;
          const x = padL + step * i + (step - barW) / 2;
          const y = padT + innerH - h;
          const showX = !dense || i % labelEvery === 0;
          return (
            <g key={`${d.label}-${i}`}>
              <rect x={x} y={y} width={barW} height={Math.max(0, h)} rx={4} fill={color} opacity={0.85} />
              {!dense && (
                <text
                  x={x + barW / 2}
                  y={y - 6}
                  textAnchor="middle"
                  fontSize={10}
                  fill="#334155"
                  fontWeight={600}
                >
                  {fmt(d.value)}
                </text>
              )}
              {showX && (
                <text x={x + barW / 2} y={height - padB + 18} textAnchor="middle" fontSize={10} fill="#64748b">
                  {d.label}
                </text>
              )}
            </g>
          );
        })}
      </svg>
    </div>
  );
};

const CatChart: React.FC<{ data: ByCat['rows'] }> = ({ data }) => {
  const rows = data || [];
  const grand = rows.reduce((s, r) => s + r.total, 0);
  const palette = ['#0b60ab', '#0f766e', '#b8860b', '#b91c1c', '#6d28d9', '#4338ca', '#0e7490', '#15803d'];
  const total = grand || 1;
  const maxW = grand || 1;
  if (!rows.length) {
    return (
      <div className="flex flex-col items-center gap-2 rounded-card border border-dashed border-line-200 bg-surface-muted px-4 py-8 text-center">
        <Layers className="h-6 w-6 text-ink-400" />
        <p className="text-body-sm text-ink-500">No collections yet for the selected period.</p>
      </div>
    );
  }
  return (
    <div className="space-y-3.5">
      {rows.map((r, idx) => {
        const pct = (r.total / total) * 100;
        const color = palette[idx % palette.length];
        return (
          <div key={r.id + r.code}>
            <div className="mb-1.5 flex items-center justify-between gap-3">
              <div className="flex min-w-0 items-center gap-2">
                <span className="inline-block h-3 w-3 shrink-0 rounded-full" style={{ background: color }} />
                <span className="truncate text-body font-medium text-ink-900">
                  {r.name || r.code || `Category ${r.id}`}
                </span>
                <span className="shrink-0 font-mono text-caption text-ink-400">{r.count} tx</span>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <span className="text-body font-semibold text-ink-900">{naira(r.total)}</span>
                <span className="w-12 text-right text-caption text-ink-500">{pct.toFixed(1)}%</span>
              </div>
            </div>
            <div className="h-2.5 overflow-hidden rounded-full bg-line-100">
              <div
                className="h-full rounded-full"
                style={{ width: `${(r.total / maxW) * 100}%`, background: color }}
              />
            </div>
          </div>
        );
      })}
    </div>
  );
};

const BursaryDashboard: React.FC = () => {
  const { user, logout } = useAuth();
  const location = useLocation();
  const [summaryLoading, setSummaryLoading] = useState(false);
  const [trendLoading, setTrendLoading] = useState(false);
  const [catLoading, setCatLoading] = useState(false);
  const [exportLoading, setExportLoading] = useState(false);
  const [navCounts, setNavCounts] = useState<NavCounters>({});
  const [summary, setSummary] = useState<Summary>({});
  const [trend, setTrend] = useState<Trend>({});
  const [byCategory, setByCategory] = useState<ByCat>({});
  // Explicit dashboard availability state. A failed summary/trend/category
  // request must render an "unavailable" surface — never a legitimate-looking
  // ₦0.00 / 0 transactions figure.
  const [summaryError, setSummaryError] = useState<string | null>(null);
  const [trendError, setTrendError] = useState<string | null>(null);
  const [catError, setCatError] = useState<string | null>(null);

  const fullName = `${user?.firstName ?? ''} ${user?.lastName ?? ''}`.trim();

  useEffect(() => {
    navCounters().then(setNavCounts);
  }, []);

  // Default window = the last 30 days by the Africa/Lagos calendar. Deriving
  // these from the UTC calendar (toISOString) can be one day behind Lagos
  // between 00:00 and 00:59 WAT, so the dates are computed explicitly in the
  // Lagos zone. They remain date-only `YYYY-MM-DD` values — the API owns the
  // business-day window.
  const defaultTo = useMemo(() => lagosDateOnly(), []);
  const defaultFrom = useMemo(() => shiftDateOnly(lagosDateOnly(), -29), []);

  const [filters, setFilters] = useState<Filters>({ dateFrom: defaultFrom, dateTo: defaultTo, groupBy: 'day' });

  const [alertModal, setAlertModal] = useState({
    isOpen: false,
    title: '',
    message: '',
    type: 'error' as 'error' | 'success',
  });

  const showAlert = (title: string, message: string, type: 'error' | 'success' = 'error') =>
    setAlertModal({ isOpen: true, title, message, type });

  useEffect(() => {
    fetchSummary();
    fetchTrend();
    fetchCategory();
  }, [filters.dateFrom, filters.dateTo, filters.groupBy]);

  const buildQs = () => {
    const p: any = {};
    if (filters.dateFrom) p.dateFrom = filters.dateFrom;
    // The date inputs are date-only Lagos business dates. Send them VERBATIM —
    // the API owns the business-day window (inclusive Lagos midnight → exclusive
    // next Lagos midnight). Appending 'T23:59:59' here used to conflict with the
    // server's own range and could shift the window by a day.
    if (filters.dateTo) p.dateTo = filters.dateTo;
    p.groupBy = filters.groupBy;
    return new URLSearchParams(p).toString();
  };

  const fetchSummary = async () => {
    setSummaryLoading(true);
    setSummaryError(null);
    try {
      const qs = new URLSearchParams();
      if (filters.dateFrom) qs.set('dateFrom', filters.dateFrom);
      if (filters.dateTo) qs.set('dateTo', filters.dateTo);
      const res = await api.get(`/bursary/dashboard/summary?${qs.toString()}`);
      setSummary(res.data.data || {});
    } catch (e: any) {
      // A failed summary request must NEVER be rendered as legitimate ₦0.00
      // financial figures. Clear the stale payload and surface the failure.
      setSummary({});
      setSummaryError(e?.response?.data?.message || e?.message || 'Failed to load the collections summary.');
    } finally {
      setSummaryLoading(false);
    }
  };

  const fetchTrend = async () => {
    setTrendLoading(true);
    setTrendError(null);
    try {
      const res = await api.get(`/bursary/dashboard/trend?${buildQs()}`);
      setTrend(res.data.data || {});
    } catch (e: any) {
      setTrend({});
      setTrendError(e?.response?.data?.message || e?.message || 'Failed to load the collections trend.');
    } finally {
      setTrendLoading(false);
    }
  };

  const fetchCategory = async () => {
    setCatLoading(true);
    setCatError(null);
    try {
      const qs = new URLSearchParams();
      if (filters.dateFrom) qs.set('dateFrom', filters.dateFrom);
      if (filters.dateTo) qs.set('dateTo', filters.dateTo);
      const res = await api.get(`/bursary/dashboard/by-category?${qs.toString()}`);
      setByCategory(res.data.data || {});
    } catch (e: any) {
      setByCategory({});
      setCatError(e?.response?.data?.message || e?.message || 'Failed to load the category breakdown.');
    } finally {
      setCatLoading(false);
    }
  };

  const reloadAll = () => {
    fetchSummary();
    fetchTrend();
    fetchCategory();
  };

  const exportCollections = async (format: 'json' | 'csv') => {
    setExportLoading(true);
    try {
      const qs = new URLSearchParams();
      if (filters.dateFrom) qs.set('dateFrom', filters.dateFrom);
      if (filters.dateTo) qs.set('dateTo', filters.dateTo);
      qs.set('format', format);
      const res = await api.get(`/bursary/reports/collections?${qs.toString()}`, {
        responseType: format === 'csv' ? ('blob' as any) : 'json',
      });
      if (format === 'csv') {
        const blob = res.data as Blob;
        const url = window.URL.createObjectURL(blob);
        const a = document.createElement('a');
        const fn: string =
          (res as any).headers?.['content-disposition']?.match(/filename="?([^"]+)"?/)?.[1] ||
          `collections_${Date.now()}.csv`;
        a.href = url;
        a.download = fn;
        a.click();
        window.URL.revokeObjectURL(url);
      } else {
        const j = JSON.stringify(res.data, null, 2);
        const blob = new Blob([j], { type: 'application/json' });
        const url = window.URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `collections_${Date.now()}.json`;
        a.click();
        window.URL.revokeObjectURL(url);
      }
      showAlert('Export started', `Collections export (${format.toUpperCase()}) is downloading.`, 'success');
    } catch (e: any) {
      showAlert('Export failed', e?.response?.data?.message || 'Failed to export collections report');
    } finally {
      setExportLoading(false);
    }
  };

  const cards = summary.cards || {};
  const sparkData = (trend.buckets || []).map((b) => b.value);

  const brand = i18n.portals.bursary.dashboardBrand;

  const chartBars = (trend.buckets || []).map((b) => ({
    label:
      trend.unit === 'day'
        ? b.label.slice(5)
        : trend.unit === 'week'
          ? b.label.replace('W/C ', '').slice(5)
          : b.label,
    value: b.value,
  }));

  const recent = summary.recentTransactions || [];

  return (
    <PortalShell
      role="BURSARY"
      activePath={location.pathname}
      brand={brand}
      userText={fullName || i18n.portals.bursary.dashboardGreeting(fullName || '')}
      userEmail={user?.email ?? undefined}
      onLogout={logout}
      userPermissions={(user?.permissions as string[]) ?? []}
      showGlobalSearch
      navCounters={navCounts}
    >
      <div className="w-full space-y-6">
        <PageHeader
          title={fullName || 'Bursary'}
          description={
            <span className="inline-flex flex-wrap items-center gap-x-3 gap-y-1">
              <span className="inline-flex items-center gap-1.5">
                <ShieldCheck className="h-3.5 w-3.5 text-gold-500" /> Bursary Dept
              </span>
              <span className="inline-flex items-center gap-1.5">
                <Mail className="h-3.5 w-3.5 text-ink-400" />
                {user?.email || 'finance@university.edu.ng'}
              </span>
            </span>
          }
          actions={
            <>
              <Button
                accent="gold"
                leadingIcon={<Download className="h-4 w-4" />}
                onClick={() => exportCollections('csv')}
                disabled={exportLoading}
              >
                CSV export
              </Button>
              <Button
                variant="secondary"
                leadingIcon={<FileText className="h-4 w-4" />}
                onClick={() => exportCollections('json')}
                disabled={exportLoading}
              >
                JSON
              </Button>
            </>
          }
        />

        {/* Dashboard availability — an explicit error state. NEVER render a
            failed summary request as legitimate ₦0.00 financial figures. */}
        {summaryError && (
          <div
            role="alert"
            data-testid="bursary-dashboard-error"
            className="flex flex-col gap-4 rounded-card border border-danger-line bg-danger-soft p-5 sm:flex-row sm:items-center"
          >
            <div className="flex flex-1 items-start gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-control bg-white text-danger ring-1 ring-danger-line">
                <AlertTriangle className="h-5 w-5" />
              </div>
              <div>
                <p className="text-section text-danger">Dashboard unavailable</p>
                <p className="mt-0.5 text-body-sm text-ink-600">
                  The collections summary could not be loaded for the selected date range, so no figures are shown.{' '}
                  {summaryError}
                </p>
              </div>
            </div>
            <Button
              variant="destructive"
              className="shrink-0"
              leadingIcon={<RefreshCw className="h-4 w-4" />}
              onClick={reloadAll}
            >
              Retry
            </Button>
          </div>
        )}

        {/* Primary financial KPIs (§11/§12) — highest-value metrics lead the
            page, above the date controls, so the key figures are seen first
            while the period context stays visible immediately below. */}
        {!summaryError && (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <Stat
              label="Total Collected"
              value={naira(cards.totalCollected ?? cards.totalRevenue ?? 0)}
              icon={<Banknote className="h-4 w-4" />}
              tone="success"
            />
            <Stat
              label="Receipts Issued"
              value={(cards.receiptsIssued ?? 0).toLocaleString()}
              icon={<Receipt className="h-4 w-4" />}
              tone="brand"
            />
            <Stat
              label="Paying Students"
              value={(cards.uniquePayingStudents ?? 0).toLocaleString()}
              icon={<Users className="h-4 w-4" />}
              tone="brand"
            />
            <Stat
              label="Avg Transaction"
              value={naira(cards.averageTransaction ?? 0)}
              icon={<Percent className="h-4 w-4" />}
              tone="gold"
            />
          </div>
        )}

        {/* Date / period control (§12) — the window that drives every figure on
            this page; kept in the flow so the period context is never hidden. */}
        <Card>
          <div className="grid grid-cols-1 gap-4 p-4 sm:grid-cols-3 md:p-5">
            <Field label={<span className="inline-flex items-center gap-1.5"><CalendarDays className="h-3.5 w-3.5" /> From</span>} htmlFor="burs-from">
              <Input
                id="burs-from"
                type="date"
                value={filters.dateFrom}
                onChange={(e) => setFilters({ ...filters, dateFrom: e.target.value })}
              />
            </Field>
            <Field label={<span className="inline-flex items-center gap-1.5"><CalendarDays className="h-3.5 w-3.5" /> To</span>} htmlFor="burs-to">
              <Input
                id="burs-to"
                type="date"
                value={filters.dateTo}
                onChange={(e) => setFilters({ ...filters, dateTo: e.target.value })}
              />
            </Field>
            <Field label={<span className="inline-flex items-center gap-1.5"><TrendingUp className="h-3.5 w-3.5" /> Trend group by</span>} htmlFor="burs-group">
              <Select
                id="burs-group"
                value={filters.groupBy}
                onChange={(e) => setFilters({ ...filters, groupBy: e.target.value as Filters['groupBy'] })}
              >
                <option value="day">Daily</option>
                <option value="week">Weekly</option>
                <option value="month">Monthly</option>
              </Select>
            </Field>
          </div>
        </Card>

        {/* Secondary directory counts (§11) — deliberately quiet so they do not
            compete equally with the financial KPIs above. */}
        {!summaryError && (
          <Card>
            <div className="grid grid-cols-1 gap-3 p-4 sm:grid-cols-2 md:p-5">
              <div className="flex items-center justify-between gap-3 rounded-control bg-surface-muted px-4 py-3">
                <span className="inline-flex items-center gap-2 text-body-sm text-ink-500">
                  <GraduationCap className="h-4 w-4 text-ink-400" aria-hidden="true" />
                  Total Students
                </span>
                <span className="text-section font-semibold tabular-nums text-ink-700">
                  {(cards.totalStudents ?? 0).toLocaleString()}
                </span>
              </div>
              <div className="flex items-center justify-between gap-3 rounded-control bg-surface-muted px-4 py-3">
                <span className="inline-flex items-center gap-2 text-body-sm text-ink-500">
                  <ListChecks className="h-4 w-4 text-ink-400" aria-hidden="true" />
                  Fees Published
                </span>
                <span className="text-section font-semibold tabular-nums text-ink-700">
                  {(cards.feesPublishedCount ?? 0).toLocaleString()}
                </span>
              </div>
            </div>
          </Card>
        )}

        {/* Trend chart + Category */}
        <div className="grid grid-cols-1 gap-6 xl:grid-cols-3">
          <Card className="xl:col-span-2">
            <div className="flex items-start justify-between gap-3 border-b border-line-100 px-5 py-4 md:px-6">
              <div>
                <h3 className="inline-flex items-center gap-2 text-card-title text-ink-900">
                  <TrendingUp className="h-4 w-4 text-brand-600" /> Collections over time
                </h3>
                {sparkData.length > 1 && (
                  <div className="mt-1.5 hidden sm:block">
                    <Sparkline points={sparkData} />
                  </div>
                )}
              </div>
              <div className="shrink-0 text-right">
                <div className="text-caption font-medium uppercase tracking-wide text-ink-400">Total</div>
                <div className="text-page-title font-semibold tabular-nums text-ink-900">
                  {trendError ? '—' : naira(trend.total ?? 0)}
                </div>
                <div className="mt-0.5 flex items-center justify-end gap-1.5 text-caption text-ink-500">
                  {!trendError && (
                    <Badge tone="brand">
                      <ArrowUpRight className="h-3 w-3" /> trend
                    </Badge>
                  )}
                  {trendError ? 'unavailable' : `${trend.totalCount ?? 0} transactions`}
                </div>
              </div>
            </div>
            <div className="p-4 md:p-6">
              {trendLoading ? (
                <div className="flex h-[240px] items-center justify-center">
                  <TableSkeleton rows={4} cols={4} />
                </div>
              ) : trendError ? (
                <ErrorState title="Trend unavailable" description={trendError} />
              ) : (
                <BarChart data={chartBars} />
              )}
            </div>
          </Card>

          <Card>
            <div className="flex items-start justify-between gap-3 border-b border-line-100 px-5 py-4">
              <h3 className="inline-flex items-center gap-2 text-card-title text-ink-900">
                <Layers className="h-4 w-4 text-gold-500" /> Collections by category
              </h3>
              <div className="shrink-0 text-right">
                <div className="text-caption font-medium uppercase tracking-wide text-ink-400">Grand</div>
                <div className="text-section font-semibold tabular-nums text-ink-900">
                  {catError ? '—' : naira(byCategory.grandTotal ?? 0)}
                </div>
              </div>
            </div>
            <div className="p-4 md:p-5">
              {catLoading ? (
                <TableSkeleton rows={4} cols={3} />
              ) : catError ? (
                <ErrorState title="Breakdown unavailable" description={catError} />
              ) : (
                <CatChart data={byCategory.rows} />
              )}
            </div>
          </Card>
        </div>

        {/* Recent transactions */}
        <Card>
          <div className="flex items-center justify-between gap-3 border-b border-line-100 px-5 py-4 md:px-6">
            <h3 className="inline-flex items-center gap-2 text-card-title text-ink-900">
              <History className="h-4 w-4 text-ink-400" /> Recent transactions
            </h3>
            <Button
              variant="secondary"
              size="sm"
              leadingIcon={<Download className="h-4 w-4" />}
              onClick={() => exportCollections('csv')}
              disabled={exportLoading}
            >
              Full report
            </Button>
          </div>

          <div className="overflow-x-auto">
            <Table className="min-w-[720px]">
              <THead>
                <TR>
                  <TH>Date</TH>
                  <TH>Student</TH>
                  <TH>Purpose</TH>
                  <TH>Reference</TH>
                  <TH className="text-right">Amount</TH>
                </TR>
              </THead>
              <TBody>
                {summaryLoading && (
                  <TR>
                    <TD colSpan={5} className="p-0">
                      <TableSkeleton rows={4} cols={5} />
                    </TD>
                  </TR>
                )}
                {!summaryLoading && summaryError && (
                  <TR>
                    <TD colSpan={5}>
                      <ErrorState
                        title="Recent transactions unavailable"
                        description="The summary request failed, so an empty list here would be misleading."
                      />
                    </TD>
                  </TR>
                )}
                {!summaryLoading && !summaryError && recent.length === 0 && (
                  <TR>
                    <TD colSpan={5}>
                      <EmptyState
                        icon={<Banknote className="h-6 w-6" />}
                        title="No recent fee payments"
                        description="Transactions within the selected window will appear here."
                      />
                    </TD>
                  </TR>
                )}
                {!summaryLoading &&
                  recent.map((t) => (
                    <TR key={t.id}>
                      <TD className="whitespace-nowrap text-ink-600">
                        {new Date(t.createdAt).toLocaleString('en-NG', { dateStyle: 'short', timeStyle: 'short' })}
                      </TD>
                      <TD className="whitespace-nowrap">
                        <div className="font-medium text-ink-900">{t.student?.name || '—'}</div>
                        <div className="font-mono text-caption text-ink-500">{t.student?.matricNumber || '—'}</div>
                      </TD>
                      <TD>
                        <div className="font-medium text-ink-900">{t.invoice?.feeName || t.type || '—'}</div>
                        <div className="font-mono text-caption text-ink-500">{t.invoice?.invoiceNumber || ''}</div>
                      </TD>
                      <TD className="font-mono text-ink-600">{t.reference}</TD>
                      <TD className="whitespace-nowrap text-right font-semibold tabular-nums text-ink-900">
                        {naira(t.amount)}
                      </TD>
                    </TR>
                  ))}
              </TBody>
            </Table>
          </div>
        </Card>
      </div>

      <Modal
        isOpen={alertModal.isOpen}
        onClose={() => setAlertModal({ ...alertModal, isOpen: false })}
        title={alertModal.title}
        footer={
          <Button accent="gold" onClick={() => setAlertModal({ ...alertModal, isOpen: false })}>
            Acknowledge
          </Button>
        }
      >
        <div className="py-2">
          <p className="text-body text-ink-700">{alertModal.message}</p>
        </div>
      </Modal>
    </PortalShell>
  );
};

export default BursaryDashboard;
