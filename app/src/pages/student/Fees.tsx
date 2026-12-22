import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import {
  Bolt,
  LayoutGrid,
  UserCheck,
  AlertTriangle,
  CalendarClock,
  DollarSign,
  Receipt as ReceiptIcon,
  Search,
  SlidersHorizontal,
  X,
  ChevronLeft,
  ChevronRight,
  ArrowLeft,
} from 'lucide-react';
import { i18n, statusLabels, semesterLabels } from '../../i18n/en';
import PortalShell from '../../components/PortalShell';
import TxnDetailsDrawer from '../../components/TxnDetailsDrawer';
import HostedCheckoutModal from '../../components/HostedCheckoutModal';
import { useAuth } from '../../context/AuthContext';
import studentFeeApi, {
  type CatalogueFee,
  type CatalogueQuery,
  type CatalogueResponse,
  type InvoiceListResponse,
  type InvoiceListQuery,
  type InvoiceDetailResponse,
} from '../../services/studentFees';
import Modal from '../../components/Modal';
import { launchAlatpayNativeModal } from '../../utils/alatpayCheckout';
import {
  Alert,
  Badge,
  Button,
  Card,
  CardBody,
  CardHeader,
  CardTitle,
  Drawer,
  EmptyState,
  ErrorState,
  Field,
  Input,
  PageHeader,
  Select,
  Spinner,
  StatusBadge,
  Table,
  TableSkeleton,
  TableWrap,
  Tabs,
  TBody,
  TD,
  TH,
  THead,
  TR,
} from '../../components/ui';

type AlertState = { isOpen: boolean; title: string; message: string; type: 'success' | 'error' | 'info'; };

const formatNgn = (n: number | string | null | undefined) => {
  const v = Number(n ?? 0);
  return new Intl.NumberFormat('en-NG', { style: 'currency', currency: 'NGN', maximumFractionDigits: 2 }).format(v);
};

const formatDate = (d: string | Date | null | undefined) => {
  if (!d) return '—';
  const dt = d instanceof Date ? d : new Date(d);
  return isNaN(dt.getTime()) ? '—' : dt.toLocaleDateString('en-NG', { day: '2-digit', month: 'short', year: 'numeric' });
};

const statusLabel = (status: string) => (statusLabels as any)[status] ?? status;

const StatusPill: React.FC<{ status: string; }> = ({ status }) => (
  <StatusBadge status={status} label={statusLabel(status)} />
);

const OriginPill: React.FC<{ origin?: 'CATALOGUE' | 'DIRECT_BILL' | null }> = ({ origin }) => {
  if (origin === 'DIRECT_BILL') {
    return <Badge tone="brand" dot>Direct Bill</Badge>;
  }
  if (origin === 'CATALOGUE') {
    return <Badge tone="neutral">Catalogue</Badge>;
  }
  return null;
};

const PENDING_REVIEW_THRESHOLD_MINUTES = 60 * 24;
type PendingPresentation = {
  override: false;
} | {
  override: true;
  label: string;
  tone: 'sky' | 'amber-light' | 'amber-strong';
  needsReview: boolean;
  noUuid: boolean;
};
const derivePendingPresentation = (tx: any, nowEpoch = Date.now()): PendingPresentation => {
  if (!tx) return { override: false };
  const status = String(tx.status ?? 'UNKNOWN').toUpperCase();
  if (status !== 'PENDING') return { override: false };
  const createdAt = Date.parse(String(tx.createdAt ?? tx.transactionDate ?? tx.updatedAt ?? ''));
  const minutesAge = Number.isFinite(createdAt)
    ? Math.max(0, Math.floor((nowEpoch - createdAt) / 60000))
    : 0;
  const finalTxId = (tx as any).alatpayFinalTransactionId;
  const hasTrustedFinalUuid =
    typeof finalTxId === 'string' &&
    finalTxId.trim().length === 36 &&
    finalTxId.split('-').length === 5;
  if (minutesAge < PENDING_REVIEW_THRESHOLD_MINUTES) {
    return {
      override: true,
      label: 'Awaiting Confirmation',
      tone: 'sky',
      needsReview: false,
      noUuid: !hasTrustedFinalUuid,
    };
  }
  if (!hasTrustedFinalUuid) {
    return {
      override: true,
      label: 'Confirmation Required',
      tone: 'amber-strong',
      needsReview: true,
      noUuid: true,
    };
  }
  return {
    override: true,
    label: 'Pending Review',
    tone: 'amber-light',
    needsReview: true,
    noUuid: false,
  };
};
const StatusCellWithPending: React.FC<{ tx: any; nowEpoch?: number; }> = ({ tx, nowEpoch }) => {
  const baseStatus = String(tx?.status ?? 'UNKNOWN').toUpperCase();
  const derived = derivePendingPresentation(tx, nowEpoch);
  if (!derived.override) return <StatusPill status={baseStatus} />;
  return (
    <span className="flex flex-wrap items-center gap-1.5">
      <StatusPill status="PENDING" />
      <Badge tone={derived.tone === 'sky' ? 'info' : 'warning'}>{derived.label}</Badge>
    </span>
  );
};

// ---------------- Sub-page: Browse Catalogue (Make Payment) ----------------
type BrowseCataloguePageProps = { onNavigateHistory?: () => void };
const BrowseCataloguePage: React.FC<BrowseCataloguePageProps> = ({ onNavigateHistory }) => {
  const navigate = useNavigate();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [resp, setResp] = useState<CatalogueResponse | null>(null);

  const [q, setQ] = useState<string>('');
  const [session, setSession] = useState<string>('');
  const [category, setCategory] = useState<string>('');
  const [semester, setSemester] = useState<'' | 'FIRST' | 'SECOND'>('');
  const [sort, setSort] = useState<CatalogueQuery['sort']>('createdAt');
  const [order, setOrder] = useState<'asc' | 'desc'>('desc');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(12);
  const [filtersOpen, setFiltersOpen] = useState(false);

  const [busyFeeId, setBusyFeeId] = useState<number | null>(null);
  const [toast, setToast] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  const sessions = useMemo(() => {
    const s = new Set<string>();
    resp?.fees.forEach((f) => { if (f.academicSession) s.add(f.academicSession); });
    return Array.from(s).sort((a, b) => b.localeCompare(a));
  }, [resp]);

  const categories = useMemo(() => {
    const s = new Set<string>();
    resp?.fees.forEach((f) => {
      const c = f.category?.name || f.category?.code || null;
      if (c) s.add(String(c));
    });
    return Array.from(s).sort();
  }, [resp]);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const query: CatalogueQuery = { page, pageSize, sort, order };
      if (q.trim()) query.q = q.trim();
      if (session) query.session = session;
      if (category) query.category = category;
      if (semester) query.semester = semester;
      const data = await studentFeeApi.catalogue(query);
      const normalised: CatalogueResponse = data.fees
        ? data
        : { fees: (data as any).rows ?? [], total: (data as any).total ?? 0, page: (data as any).page ?? 1, pageSize: (data as any).pageSize ?? 12 };
      setResp(normalised);
    } catch (e: any) {
      setError('Unable to load the school fees catalogue. Please retry.');
    } finally {
      setLoading(false);
    }
  }, [page, pageSize, sort, order, q, session, category, semester]);

  useEffect(() => { load(); }, [load]);

  const assignedFees = useMemo<CatalogueFee[]>(
    () => {
      // DIRECT BILL ASSIGNMENTS now come from backend in SEPARATE `assignedBills` field
      // (never mixed into the general catalogue `fees` array). If backend is older and
      // still mixes them, fall back to filtering by _isDirectBill for compatibility.
      if (resp?.assignedBills && Array.isArray(resp.assignedBills) && resp.assignedBills.length > 0) {
        return resp.assignedBills;
      }
      return (resp?.fees ?? []).filter((f) => !!f._isDirectBill);
    },
    [resp?.assignedBills, resp?.fees],
  );
  const catalogueFees = useMemo<CatalogueFee[]>(
    () => (resp?.fees ?? []).filter((f) => !f._isDirectBill),
    [resp?.fees],
  );
  const assignedTotal = useMemo(
    () => assignedFees.reduce((s, f) => s + Number(f.amount ?? 0), 0),
    [assignedFees],
  );

  const activeFilterCount = [session, category, semester].filter(Boolean).length;
  const clearCatalogueFilters = () => {
    setSession('');
    setCategory('');
    setSemester('');
    setPage(1);
  };

  const goConfirm = useCallback(async (fee: CatalogueFee) => {
    setBusyFeeId(fee.id);
    setToast(null);
    try {
      const ensured = fee.assignmentId != null
        ? await studentFeeApi.ensureInvoiceForAssignment(fee.assignmentId)
        : await studentFeeApi.ensureInvoiceForFee(fee.id);
      navigate(`/student/payments/confirm/${encodeURIComponent(String(ensured.invoiceId))}`);
    } catch (e: any) {
      setToast({ kind: 'err', text: e?.message ?? 'Could not prepare payment. Please try again.' });
    } finally {
      setBusyFeeId(null);
    }
  }, [navigate]);

  const totalPages = resp ? Math.max(1, Math.ceil(resp.total / pageSize)) : 1;

  return (
    <section className="space-y-8">
      {toast && (
        <Alert tone={toast.kind === 'ok' ? 'success' : 'danger'}>{toast.text}</Alert>
      )}

      {/* ==============================================================
           SECTION 1 / 2  —  PERSONAL ASSIGNED BILLS (TOP, PROMINENT)
           Direct bills only. Physically separate from Catalogue fees.
           ============================================================== */}
      <Card className="overflow-hidden">
        <CardHeader className="flex-wrap">
          <div className="flex min-w-0 items-start gap-3">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-control bg-brand-50 text-brand-600">
              <Bolt className="h-5 w-5" aria-hidden="true" />
            </span>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <CardTitle>Bills Assigned to You</CardTitle>
                <Badge tone="brand">
                  <UserCheck className="h-3 w-3" aria-hidden="true" />
                  {assignedFees.length} Direct {assignedFees.length === 1 ? 'Bill' : 'Bills'}
                </Badge>
                {assignedFees.length > 0 && (
                  <Badge tone="gold">
                    <DollarSign className="h-3 w-3" aria-hidden="true" />
                    Total: {formatNgn(assignedTotal)}
                  </Badge>
                )}
              </div>
              <p className="mt-1 text-body-sm text-ink-500">
                <strong className="font-medium text-ink-700">Bills issued to you personally</strong> by the Bursary or Admin. Paying any other fee does not count as these.
              </p>
            </div>
          </div>
          {onNavigateHistory && (
            <Button
              variant="secondary"
              leadingIcon={<ReceiptIcon className="h-4 w-4" aria-hidden="true" />}
              onClick={onNavigateHistory}
            >
              View Payment History
            </Button>
          )}
        </CardHeader>

        {/* Loading state */}
        {loading && (
          <div className="flex items-center justify-center gap-2 px-6 py-12 text-body-sm text-ink-500">
            <Spinner />
            Loading your assigned bills…
          </div>
        )}

        {/* Error state (assigned bills context) */}
        {!loading && error && (
          <ErrorState
            title="Unable to load your assigned bills"
            description="Please retry in a moment."
            action={<Button variant="secondary" onClick={load}>Retry</Button>}
          />
        )}

        {/* EMPTY assigned bills state — friendly "nothing urgent" card */}
        {!loading && !error && assignedFees.length === 0 && (
          <EmptyState
            icon={<Bolt className="h-6 w-6" aria-hidden="true" />}
            title="No personal bills assigned right now"
            description="You have no outstanding personal bills. New fines or targeted levies issued to your account will appear here."
          />
        )}

        {/* Assigned bills list */}
        {!loading && !error && assignedFees.length > 0 && (
          <CardBody className="space-y-4">
            {assignedFees.map((fee) => {
              const categoryText = (fee.category?.name || fee.category?.code || 'DIRECT BILL').toString().toUpperCase();
              const semesterText = fee.semester ? (semesterLabels as any)[fee.semester] || fee.semester : null;
              const deadlinePassed = fee.paymentDeadline ? new Date(fee.paymentDeadline).getTime() < Date.now() : false;
              const amount = Number(fee.amount ?? 0);
              const busy = busyFeeId === fee.id;
              return (
                <Card key={`direct-${fee.id}`} className="overflow-hidden">
                  <CardBody className="grid grid-cols-1 items-center gap-4 lg:grid-cols-12">
                    <div className="min-w-0 space-y-1.5 lg:col-span-5">
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge tone="brand">
                          <Bolt className="h-3 w-3" aria-hidden="true" /> Direct Bill
                        </Badge>
                        <Badge tone="neutral">
                          {categoryText.length > 24 ? categoryText.slice(0, 24) : categoryText}
                        </Badge>
                      </div>
                      <div className="text-section text-ink-900">{fee.name ?? '—'}</div>
                      {fee.feeCode && (
                        <div className="font-mono text-caption text-ink-500">{fee.feeCode}</div>
                      )}
                      {fee.assignedBy && (
                        <div className="text-caption text-ink-500">
                          Assigned by <span className="font-medium text-ink-700">
                            {[fee.assignedBy.firstName, fee.assignedBy.lastName].filter(Boolean).join(' ').trim() || fee.assignedBy.email || 'Bursary'}
                          </span>
                        </div>
                      )}
                      {fee.noteToStudent && (
                        <div className="rounded-control border border-warning-line bg-warning-soft px-3 py-1.5 text-caption text-warning">
                          <strong>Note:</strong> {fee.noteToStudent}
                        </div>
                      )}
                    </div>

                    <div className="grid grid-cols-2 gap-x-5 gap-y-3 sm:grid-cols-3 lg:col-span-5">
                      <div>
                        <div className="text-caption uppercase tracking-wide text-ink-500">Amount Due</div>
                        <div className="text-section font-semibold tabular-nums text-ink-900">{formatNgn(amount)}</div>
                      </div>
                      {fee.academicSession && (
                        <div>
                          <div className="text-caption uppercase tracking-wide text-ink-500">Session</div>
                          <div className="text-body-sm font-medium text-ink-900">{fee.academicSession}</div>
                        </div>
                      )}
                      {semesterText && (
                        <div>
                          <div className="text-caption uppercase tracking-wide text-ink-500">Semester</div>
                          <div className="text-body-sm font-medium text-ink-900">{semesterText}</div>
                        </div>
                      )}
                      {fee.paymentDeadline && (
                        <div className="col-span-2 sm:col-span-3">
                          <div className="flex items-center gap-1.5 text-caption uppercase tracking-wide text-ink-500">
                            <CalendarClock className="h-3 w-3" aria-hidden="true" />
                            {deadlinePassed ? 'Deadline Passed' : 'Payment Deadline'}
                          </div>
                          <div className={`text-body-sm font-medium ${deadlinePassed ? 'text-danger' : 'text-ink-900'}`}>
                            {formatDate(fee.paymentDeadline)}
                            {deadlinePassed && (
                              <span className="ml-2 inline-flex align-middle">
                                <Badge tone="danger">
                                  <AlertTriangle className="h-2.5 w-2.5" aria-hidden="true" /> Overdue
                                </Badge>
                              </span>
                            )}
                          </div>
                        </div>
                      )}
                    </div>

                    <div className="lg:col-span-2">
                      <Button
                        fullWidth
                        loading={busy}
                        leadingIcon={<DollarSign className="h-4 w-4" aria-hidden="true" />}
                        onClick={() => goConfirm(fee)}
                      >
                        {busy ? 'Preparing payment…' : 'Pay Assigned Bill'}
                      </Button>
                    </div>
                  </CardBody>
                </Card>
              );
            })}
          </CardBody>
        )}
      </Card>

      {/* ==============================================================
           SECTION 2 / 2  —  GENERAL SCHOOL FEE CATALOGUE (BOTTOM)
           NOT direct bills. Always shown BELOW assigned bills so students
           can NEVER mistake them for personal bills.
           ============================================================== */}
      <Card className="overflow-hidden">
        <CardHeader>
          <div className="flex min-w-0 items-center gap-3">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-control bg-surface-muted text-ink-600">
              <LayoutGrid className="h-5 w-5" aria-hidden="true" />
            </span>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <CardTitle>School Fees Catalogue</CardTitle>
                {!loading && resp && (
                  <span className="text-caption tabular-nums text-ink-500">
                    <b className="font-medium text-ink-700">{catalogueFees.length}</b> fees
                  </span>
                )}
              </div>
              <p className="mt-0.5 text-caption text-ink-500">Standard fees available to all students.</p>
            </div>
          </div>
        </CardHeader>

        {/* FILTERS — only applies to CATALOGUE section */}
        <CardBody className="space-y-3 border-b border-line-100">
          <Field label="Search catalogue" htmlFor="catalogue-search">
            <Input
              id="catalogue-search"
              type="search"
              leadingIcon={<Search className="h-4 w-4" aria-hidden="true" />}
              value={q}
              onChange={(e) => { setQ(e.target.value); setPage(1); }}
              placeholder="Search by name, code…"
            />
          </Field>

          {/* Compact controls — mobile / tablet only */}
          <div className="flex items-center gap-2 lg:hidden">
            <Button
              variant="secondary"
              leadingIcon={<SlidersHorizontal className="h-4 w-4" aria-hidden="true" />}
              onClick={() => setFiltersOpen(true)}
            >
              Filters{activeFilterCount > 0 ? ` (${activeFilterCount})` : ''}
            </Button>
            <Select
              aria-label="Sort"
              className="min-w-0 flex-1"
              value={sort ?? 'createdAt'}
              onChange={(e) => setSort(e.target.value as any)}
            >
              <option value="createdAt">Newest</option>
              <option value="name">Name</option>
              <option value="feeCode">Code</option>
              <option value="academicSession">Session</option>
              <option value="amount">Amount</option>
            </Select>
            <Button
              variant="secondary"
              size="icon"
              aria-label={order === 'asc' ? 'Sort ascending' : 'Sort descending'}
              onClick={() => setOrder(order === 'asc' ? 'desc' : 'asc')}
            >
              {order === 'asc' ? '↑' : '↓'}
            </Button>
          </div>

          {/* Advanced filters — desktop inline */}
          <div className="hidden gap-4 lg:grid lg:grid-cols-4">
            <Field label="Session" htmlFor="cat-session">
              <Select id="cat-session" value={session} onChange={(e) => { setSession(e.target.value); setPage(1); }}>
                <option value="">All Sessions</option>
                {sessions.map((s) => <option key={s} value={s}>{s}</option>)}
              </Select>
            </Field>
            <Field label="Category" htmlFor="cat-category">
              <Select id="cat-category" value={category} onChange={(e) => { setCategory(e.target.value); setPage(1); }}>
                <option value="">All Categories</option>
                {categories.map((c) => <option key={c} value={c}>{c}</option>)}
              </Select>
            </Field>
            <Field label="Semester" htmlFor="cat-semester">
              <Select id="cat-semester" value={semester} onChange={(e) => { setSemester(e.target.value as any); setPage(1); }}>
                <option value="">All</option>
                <option value="FIRST">First Semester</option>
                <option value="SECOND">Second Semester</option>
              </Select>
            </Field>
            <Field label="Sort" htmlFor="cat-sort">
              <div className="flex items-center gap-2">
                <Select id="cat-sort" className="min-w-0 flex-1" value={sort ?? 'createdAt'} onChange={(e) => setSort(e.target.value as any)}>
                  <option value="createdAt">Newest</option>
                  <option value="name">Name</option>
                  <option value="feeCode">Code</option>
                  <option value="academicSession">Session</option>
                  <option value="amount">Amount</option>
                </Select>
                <Button
                  variant="secondary"
                  size="icon"
                  aria-label={order === 'asc' ? 'Sort ascending' : 'Sort descending'}
                  onClick={() => setOrder(order === 'asc' ? 'desc' : 'asc')}
                >
                  {order === 'asc' ? '↑' : '↓'}
                </Button>
              </div>
            </Field>
          </div>

          {/* Active filter chips */}
          {activeFilterCount > 0 && (
            <div className="flex flex-wrap items-center gap-2">
              {session && (
                <span className="inline-flex max-w-full items-center gap-1 rounded-badge border border-line-200 bg-surface-muted py-1 pl-2.5 pr-1 text-caption text-ink-700">
                  <span className="font-medium text-ink-500">Session:</span>
                  <span className="truncate">{session}</span>
                  <button
                    type="button"
                    aria-label="Remove session filter"
                    className="rounded-full p-0.5 text-ink-400 transition-colors duration-[var(--dur-micro)] hover:bg-line-100 hover:text-ink-700"
                    onClick={() => { setSession(''); setPage(1); }}
                  >
                    <X className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </span>
              )}
              {category && (
                <span className="inline-flex max-w-full items-center gap-1 rounded-badge border border-line-200 bg-surface-muted py-1 pl-2.5 pr-1 text-caption text-ink-700">
                  <span className="font-medium text-ink-500">Category:</span>
                  <span className="truncate">{category}</span>
                  <button
                    type="button"
                    aria-label="Remove category filter"
                    className="rounded-full p-0.5 text-ink-400 transition-colors duration-[var(--dur-micro)] hover:bg-line-100 hover:text-ink-700"
                    onClick={() => { setCategory(''); setPage(1); }}
                  >
                    <X className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </span>
              )}
              {semester && (
                <span className="inline-flex max-w-full items-center gap-1 rounded-badge border border-line-200 bg-surface-muted py-1 pl-2.5 pr-1 text-caption text-ink-700">
                  <span className="font-medium text-ink-500">Semester:</span>
                  <span className="truncate">{(semesterLabels as any)[semester] ?? semester}</span>
                  <button
                    type="button"
                    aria-label="Remove semester filter"
                    className="rounded-full p-0.5 text-ink-400 transition-colors duration-[var(--dur-micro)] hover:bg-line-100 hover:text-ink-700"
                    onClick={() => { setSemester(''); setPage(1); }}
                  >
                    <X className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </span>
              )}
              <button
                type="button"
                className="rounded-control px-2 py-1 text-caption font-medium text-brand-600 transition-colors duration-[var(--dur-micro)] hover:bg-brand-50"
                onClick={clearCatalogueFilters}
              >
                Clear all
              </button>
            </div>
          )}
        </CardBody>

        {/* Catalogue counter bar */}
        <div className="flex flex-wrap items-center justify-end gap-2 border-b border-line-100 px-5 py-2.5 text-caption text-ink-500">
          <span className="font-medium uppercase tracking-wide">Page size</span>
          <div className="w-24">
            <Select
              aria-label="Page size"
              value={pageSize}
              onChange={(e) => { setPageSize(Number(e.target.value)); setPage(1); }}
            >
              {[12, 24, 48, 96].map((n) => <option key={n} value={n}>{n}</option>)}
            </Select>
          </div>
        </div>

        {loading && !resp && (
          <div className="flex items-center justify-center gap-2 px-6 py-12 text-body-sm text-ink-500">
            <Spinner />
            Loading catalogue…
          </div>
        )}

        {!loading && error && (
          <ErrorState
            title="Unable to load the school fees catalogue"
            description="Please retry in a moment."
            action={<Button variant="secondary" onClick={load}>Retry</Button>}
          />
        )}

        {!loading && !error && catalogueFees.length === 0 && resp && (
          <EmptyState
            icon={<LayoutGrid className="h-6 w-6" aria-hidden="true" />}
            title="No general fees match your filters"
            description="Try clearing the search or adjusting filters above."
            action={
              activeFilterCount > 0 || q
                ? <Button variant="secondary" onClick={() => { clearCatalogueFilters(); setQ(''); }}>Clear filters</Button>
                : undefined
            }
          />
        )}

        {/* Catalogue grid */}
        {catalogueFees.length > 0 && (
          <CardBody>
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
              {catalogueFees.map((fee) => {
                const categoryText = (fee.category?.name || fee.category?.code || 'OTHER').toString().toUpperCase();
                const semesterText = fee.semester ? (semesterLabels as any)[fee.semester] || fee.semester : null;
                const deadlinePassed = fee.paymentDeadline ? new Date(fee.paymentDeadline).getTime() < Date.now() : false;
                const amount = Number(fee.amount ?? 0);
                const busy = busyFeeId === fee.id;
                return (
                  <Card key={`cat-${fee.id}`} className="flex flex-col overflow-hidden">
                    <div className="flex items-start justify-between gap-2 border-b border-line-100 px-4 py-3">
                      <div className="min-w-0">
                        <div className="truncate font-medium text-ink-900" title={fee.name ?? ''}>
                          {fee.name ?? '—'}
                        </div>
                        {fee.feeCode && (
                          <div className="mt-0.5 truncate font-mono text-caption text-ink-500">{fee.feeCode}</div>
                        )}
                      </div>
                      <Badge tone="neutral">
                        {categoryText.length > 16 ? categoryText.slice(0, 16) : categoryText}
                      </Badge>
                    </div>

                    <div className="flex-1 space-y-2 px-4 py-3.5 text-body-sm">
                      <div className="flex items-center justify-between">
                        <span className="font-medium text-ink-500">Amount</span>
                        <span className="tabular-nums font-semibold text-ink-900">{formatNgn(amount)}</span>
                      </div>
                      {fee.academicSession && (
                        <div className="flex items-center justify-between">
                          <span className="font-medium text-ink-500">Session</span>
                          <span className="font-medium text-ink-900">{fee.academicSession}</span>
                        </div>
                      )}
                      {semesterText && (
                        <div className="flex items-center justify-between">
                          <span className="font-medium text-ink-500">Semester</span>
                          <span className="font-medium text-ink-900">{semesterText}</span>
                        </div>
                      )}
                      {fee.paymentDeadline && (
                        <div className="flex items-center justify-between">
                          <span className="font-medium text-ink-500">Deadline</span>
                          <span className={`font-medium ${deadlinePassed ? 'text-danger' : 'text-ink-900'}`}>
                            {formatDate(fee.paymentDeadline)}
                          </span>
                        </div>
                      )}
                    </div>

                    <div className="border-t border-line-100 px-4 py-3">
                      <Button
                        fullWidth
                        size="sm"
                        loading={busy}
                        leadingIcon={<DollarSign className="h-3.5 w-3.5" aria-hidden="true" />}
                        onClick={() => goConfirm(fee)}
                      >
                        {busy ? 'Preparing…' : 'Pay This Fee'}
                      </Button>
                    </div>
                  </Card>
                );
              })}
            </div>
          </CardBody>
        )}

        {/* Pagination — counts catalogue only (not assigned bills) */}
        {resp && resp.total - assignedFees.length > 0 && catalogueFees.length > 0 && (
          <div className="flex flex-col gap-3 border-t border-line-100 px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="text-body-sm text-ink-600">
              Catalogue page <b className="font-medium text-ink-900">{page}</b> of <b className="font-medium text-ink-900">{totalPages}</b>
            </div>
            <div className="flex items-center gap-2">
              <Button
                variant="secondary"
                size="sm"
                leadingIcon={<ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />}
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
              >
                Previous
              </Button>
              <Button
                variant="secondary"
                size="sm"
                trailingIcon={<ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />}
                disabled={page >= totalPages}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              >
                Next
              </Button>
            </div>
          </div>
        )}
      </Card>

      {/* Advanced filters — mobile / tablet drawer */}
      <Drawer
        isOpen={filtersOpen}
        onClose={() => setFiltersOpen(false)}
        title="Filters"
        description="Narrow down the school fees catalogue."
        side="right"
        size="md"
        footer={
          <>
            <Button variant="ghost" onClick={clearCatalogueFilters}>Clear</Button>
            <Button onClick={() => setFiltersOpen(false)}>Apply</Button>
          </>
        }
      >
        <div className="space-y-4">
          <Field label="Session" htmlFor="cat-session-drawer">
            <Select id="cat-session-drawer" value={session} onChange={(e) => { setSession(e.target.value); setPage(1); }}>
              <option value="">All Sessions</option>
              {sessions.map((s) => <option key={s} value={s}>{s}</option>)}
            </Select>
          </Field>
          <Field label="Category" htmlFor="cat-category-drawer">
            <Select id="cat-category-drawer" value={category} onChange={(e) => { setCategory(e.target.value); setPage(1); }}>
              <option value="">All Categories</option>
              {categories.map((c) => <option key={c} value={c}>{c}</option>)}
            </Select>
          </Field>
          <Field label="Semester" htmlFor="cat-semester-drawer">
            <Select id="cat-semester-drawer" value={semester} onChange={(e) => { setSemester(e.target.value as any); setPage(1); }}>
              <option value="">All</option>
              <option value="FIRST">First Semester</option>
              <option value="SECOND">Second Semester</option>
            </Select>
          </Field>
        </div>
      </Drawer>
    </section>
  );
};

// ---------------- Sub-page: Invoices List (Payment History) -----------------
const InvoicesPage: React.FC = () => {
  const t = i18n.studentFees.invoices;
  const navigate = useNavigate();
  const [loading, setLoading] = useState(false);
  const [resp, setResp] = useState<InvoiceListResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [session, setSession] = useState<string>('');
  const [status, setStatus] = useState<string>('');
  const [dateFrom, setDateFrom] = useState<string>('');
  const [dateTo, setDateTo] = useState<string>('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [filtersOpen, setFiltersOpen] = useState(false);

  const openInvoice = (id: number) => navigate(`/student/invoices/${id}`);

  const sessions = useMemo(() => {
    const s = new Set<string>();
    resp?.invoices.forEach((inv) => { if (inv.session) s.add(inv.session); });
    return Array.from(s).sort();
  }, [resp]);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const q: InvoiceListQuery = { page, pageSize };
      if (session) q.session = session;
      if (status) q.status = status;
      if (dateFrom) q.dateFrom = new Date(dateFrom).toISOString();
      if (dateTo) { const d = new Date(dateTo); d.setHours(23,59,59,999); q.dateTo = d.toISOString(); }
      const data = await studentFeeApi.listInvoices(q);
      setResp(data);
    } catch (e: any) { setError(e?.message ?? 'Failed to load invoices'); }
    finally { setLoading(false); }
  }, [page, pageSize, session, status, dateFrom, dateTo]);

  useEffect(() => { load(); }, [load]);

  const totalPages = resp ? Math.max(1, Math.ceil(resp.total / pageSize)) : 1;

  const activeFilterCount = [session, status, dateFrom, dateTo].filter(Boolean).length;
  const clearInvoiceFilters = () => {
    setSession('');
    setStatus('');
    setDateFrom('');
    setDateTo('');
    setPage(1);
  };

  return (
    <section className="space-y-5">
      <Card>
        <CardBody className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <Button
              variant="secondary"
              leadingIcon={<SlidersHorizontal className="h-4 w-4" aria-hidden="true" />}
              onClick={() => setFiltersOpen(true)}
            >
              Filters{activeFilterCount > 0 ? ` (${activeFilterCount})` : ''}
            </Button>
            {activeFilterCount > 0 && (
              <button
                type="button"
                className="rounded-control px-2 py-1 text-caption font-medium text-brand-600 transition-colors duration-[var(--dur-micro)] hover:bg-brand-50"
                onClick={clearInvoiceFilters}
              >
                {t.filterAllStatuses === 'All Statuses' ? 'Clear all' : 'Clear all'}
              </button>
            )}
          </div>

          {activeFilterCount > 0 && (
            <div className="flex flex-wrap items-center gap-2">
              {session && (
                <span className="inline-flex max-w-full items-center gap-1 rounded-badge border border-line-200 bg-surface-muted py-1 pl-2.5 pr-1 text-caption text-ink-700">
                  <span className="font-medium text-ink-500">{t.filterSession}:</span>
                  <span className="truncate">{session}</span>
                  <button
                    type="button"
                    aria-label={`Remove ${t.filterSession} filter`}
                    className="rounded-full p-0.5 text-ink-400 transition-colors duration-[var(--dur-micro)] hover:bg-line-100 hover:text-ink-700"
                    onClick={() => { setSession(''); setPage(1); }}
                  >
                    <X className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </span>
              )}
              {status && (
                <span className="inline-flex max-w-full items-center gap-1 rounded-badge border border-line-200 bg-surface-muted py-1 pl-2.5 pr-1 text-caption text-ink-700">
                  <span className="font-medium text-ink-500">{t.filterStatus}:</span>
                  <span className="truncate">{statusLabel(status)}</span>
                  <button
                    type="button"
                    aria-label={`Remove ${t.filterStatus} filter`}
                    className="rounded-full p-0.5 text-ink-400 transition-colors duration-[var(--dur-micro)] hover:bg-line-100 hover:text-ink-700"
                    onClick={() => { setStatus(''); setPage(1); }}
                  >
                    <X className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </span>
              )}
              {dateFrom && (
                <span className="inline-flex max-w-full items-center gap-1 rounded-badge border border-line-200 bg-surface-muted py-1 pl-2.5 pr-1 text-caption text-ink-700">
                  <span className="font-medium text-ink-500">{t.filterDateFrom}:</span>
                  <span className="truncate">{formatDate(dateFrom)}</span>
                  <button
                    type="button"
                    aria-label={`Remove ${t.filterDateFrom} filter`}
                    className="rounded-full p-0.5 text-ink-400 transition-colors duration-[var(--dur-micro)] hover:bg-line-100 hover:text-ink-700"
                    onClick={() => { setDateFrom(''); setPage(1); }}
                  >
                    <X className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </span>
              )}
              {dateTo && (
                <span className="inline-flex max-w-full items-center gap-1 rounded-badge border border-line-200 bg-surface-muted py-1 pl-2.5 pr-1 text-caption text-ink-700">
                  <span className="font-medium text-ink-500">{t.filterDateTo}:</span>
                  <span className="truncate">{formatDate(dateTo)}</span>
                  <button
                    type="button"
                    aria-label={`Remove ${t.filterDateTo} filter`}
                    className="rounded-full p-0.5 text-ink-400 transition-colors duration-[var(--dur-micro)] hover:bg-line-100 hover:text-ink-700"
                    onClick={() => { setDateTo(''); setPage(1); }}
                  >
                    <X className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </span>
              )}
            </div>
          )}
        </CardBody>
      </Card>

      {loading && !resp ? (
        <TableWrap>
          <TableSkeleton rows={6} cols={8} />
        </TableWrap>
      ) : error ? (
        <TableWrap>
          <ErrorState
            title="Unable to load invoices"
            description="Please retry in a moment."
            action={<Button variant="secondary" onClick={load}>Retry</Button>}
          />
        </TableWrap>
      ) : resp && resp.invoices.length === 0 ? (
        <TableWrap>
          <EmptyState
            icon={<ReceiptIcon className="h-6 w-6" aria-hidden="true" />}
            title={t.empty}
            description={
              activeFilterCount > 0
                ? 'Try clearing the filters to see all of your invoices.'
                : 'Invoices will appear here once the Bursary issues them to your account.'
            }
            action={
              activeFilterCount > 0
                ? <Button variant="secondary" onClick={clearInvoiceFilters}>Clear filters</Button>
                : undefined
            }
          />
        </TableWrap>
      ) : resp ? (
        <>
          {/* Mobile cards */}
          <div className="space-y-3 md:hidden">
            {resp.invoices.map((inv) => (
              <Card key={inv.id}>
                <CardBody className="space-y-2.5">
                  <button
                    type="button"
                    onClick={() => openInvoice(inv.id)}
                    aria-label={`Open invoice ${inv.invoiceNumber} details`}
                    className="flex w-full items-start justify-between gap-3 text-left"
                  >
                    <div className="min-w-0">
                      <div className="truncate font-medium text-ink-900">{inv.fee?.name ?? 'Fee'}</div>
                      <div className="mt-0.5 font-mono text-caption text-ink-500">{inv.invoiceNumber}</div>
                      {inv.fee?.category?.name && (
                        <div className="mt-0.5 truncate text-caption text-ink-500">{inv.fee.category.name}</div>
                      )}
                    </div>
                    <div className="flex shrink-0 flex-col items-end gap-1.5">
                      <StatusPill status={inv.status} />
                      {inv.origin && <OriginPill origin={inv.origin} />}
                    </div>
                  </button>
                  <div className="flex items-center justify-between text-body-sm">
                    <span className="font-medium text-ink-500">{t.headerBalance}</span>
                    <span className={`font-semibold tabular-nums ${inv.balance > 0 ? 'text-danger' : 'text-success'}`}>
                      {formatNgn(inv.balance)}
                    </span>
                  </div>
                  <div className="flex items-center justify-between text-caption text-ink-500">
                    <span className="tabular-nums">{t.headerAmount}: {formatNgn(inv.amountDue)}</span>
                    <span>{formatDate(inv.dueDate)}</span>
                  </div>
                  <Button variant="secondary" size="sm" fullWidth onClick={() => openInvoice(inv.id)}>
                    {t.view}
                  </Button>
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
                    <TH>{t.headerNumber}</TH>
                    <TH>{t.headerFee}</TH>
                    <TH className="hidden lg:table-cell">Origin</TH>
                    <TH className="text-right">{t.headerAmount}</TH>
                    <TH className="hidden text-right lg:table-cell">{t.headerPaid}</TH>
                    <TH className="text-right">{t.headerBalance}</TH>
                    <TH>{t.headerStatus}</TH>
                    <TH className="hidden lg:table-cell">{t.headerDue}</TH>
                    <TH className="hidden lg:table-cell">{t.headerCreated}</TH>
                    <TH className="text-right">{t.headerActions}</TH>
                  </tr>
                </THead>
                <TBody>
                  {resp.invoices.map((inv) => (
                    <TR key={inv.id} className={inv.origin === 'DIRECT_BILL' ? 'bg-brand-50/40' : undefined}>
                      <TD className="whitespace-nowrap font-mono text-body-sm text-ink-900">{inv.invoiceNumber}</TD>
                      <TD>
                        <div className="font-medium text-ink-900">{inv.fee?.name ?? 'Fee'}</div>
                        {inv.fee?.category?.name && <div className="text-caption text-ink-500">{inv.fee.category.name}</div>}
                      </TD>
                      <TD className="hidden lg:table-cell"><OriginPill origin={inv.origin} /></TD>
                      <TD className="whitespace-nowrap text-right tabular-nums">{formatNgn(inv.amountDue)}</TD>
                      <TD className="hidden whitespace-nowrap text-right tabular-nums lg:table-cell">{formatNgn(inv.amountPaid)}</TD>
                      <TD className="whitespace-nowrap text-right tabular-nums">
                        <span className={inv.balance > 0 ? 'font-medium text-danger' : 'text-success'}>{formatNgn(inv.balance)}</span>
                      </TD>
                      <TD><StatusPill status={inv.status} /></TD>
                      <TD className="hidden whitespace-nowrap lg:table-cell">{formatDate(inv.dueDate)}</TD>
                      <TD className="hidden whitespace-nowrap text-caption text-ink-500 lg:table-cell">{formatDate(inv.createdAt)}</TD>
                      <TD className="text-right">
                        <Button
                          variant="link"
                          size="sm"
                          onClick={() => openInvoice(inv.id)}
                          aria-label={`View invoice ${inv.invoiceNumber}`}
                        >
                          {t.view} →
                        </Button>
                      </TD>
                    </TR>
                  ))}
                </TBody>
              </Table>
            </TableWrap>
          </div>

          {/* Pagination */}
          <div className="flex flex-col gap-3 border-t border-line-100 pt-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex flex-wrap items-center gap-2 text-body-sm text-ink-600">
              <label htmlFor="inv-page" className="text-ink-500">{t.page}</label>
              <div className="w-20">
                <Input
                  id="inv-page"
                  type="number"
                  min={1}
                  value={page}
                  onChange={(e) => setPage(Math.max(1, Number(e.target.value) || 1))}
                />
              </div>
              <span>{t.of} {totalPages}</span>
              <label htmlFor="inv-page-size" className="ml-2 text-ink-500">{t.pageSize}</label>
              <div className="w-24">
                <Select
                  id="inv-page-size"
                  value={pageSize}
                  onChange={(e) => { setPageSize(Number(e.target.value)); setPage(1); }}
                >
                  {[10,25,50,100].map((n) => <option key={n} value={n}>{n}</option>)}
                </Select>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <Button
                variant="secondary"
                size="sm"
                leadingIcon={<ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />}
                disabled={page <= 1 || loading}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
              >
                {t.prev}
              </Button>
              <Button
                variant="secondary"
                size="sm"
                trailingIcon={<ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />}
                disabled={page >= totalPages || loading}
                onClick={() => setPage((p) => p + 1)}
              >
                {t.next}
              </Button>
            </div>
          </div>
        </>
      ) : null}

      {/* Advanced filters — drawer */}
      <Drawer
        isOpen={filtersOpen}
        onClose={() => setFiltersOpen(false)}
        title="Filters"
        description="Refine the invoices shown below."
        side="right"
        size="md"
        footer={
          <>
            <Button variant="ghost" onClick={clearInvoiceFilters}>Clear Filters</Button>
            <Button onClick={() => setFiltersOpen(false)}>Apply</Button>
          </>
        }
      >
        <div className="space-y-4">
          <Field label={t.filterSession} htmlFor="inv-session">
            <Select id="inv-session" value={session} onChange={(e) => { setSession(e.target.value); setPage(1); }}>
              <option value="">{t.filterAllSessions}</option>
              {sessions.map((s) => <option key={s} value={s}>{s}</option>)}
            </Select>
          </Field>
          <Field label={t.filterStatus} htmlFor="inv-status">
            <Select id="inv-status" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
              <option value="">{t.filterAllStatuses}</option>
              {(['UNPAID','PARTIALLY_PAID','PAID','OVERDUE','PENDING','FAILED','CANCELLED','REFUNDED','REVERSED'] as const).map((s) => (
                <option key={s} value={s}>{statusLabel(s)}</option>
              ))}
            </Select>
          </Field>
          <Field label={t.filterDateFrom} htmlFor="inv-from">
            <Input id="inv-from" type="date" value={dateFrom} onChange={(e) => { setDateFrom(e.target.value); setPage(1); }} />
          </Field>
          <Field label={t.filterDateTo} htmlFor="inv-to">
            <Input id="inv-to" type="date" value={dateTo} onChange={(e) => { setDateTo(e.target.value); setPage(1); }} />
          </Field>
        </div>
      </Drawer>
    </section>
  );
};

// ---------------- Invoice Standalone Page ----------------
const InvoiceDetailPage: React.FC = () => {
  const { id } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const t = i18n.studentFees.invoiceDetail;
  const [loading, setLoading] = useState(false);
  const [data, setData] = useState<InvoiceDetailResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [alert, setAlert] = useState<AlertState>({ isOpen: false, title: '', message: '', type: 'info' });
  const { user, logout } = useAuth();
  const [checkoutModalOpen, setCheckoutModalOpen] = useState(false);
  const [checkoutModalUrl, setCheckoutModalUrl] = useState('');
  const [checkoutModalRef, setCheckoutModalRef] = useState<string | undefined>(undefined);
  const [checkoutModalAmount, setCheckoutModalAmount] = useState<number | undefined>(undefined);
  const [checkoutModalInvoiceId, setCheckoutModalInvoiceId] = useState<number | string | undefined>(undefined);
  const [checkoutModalGateway, setCheckoutModalGateway] = useState<string | undefined>(undefined);
  const [paying, setPaying] = useState(false);

  const invoiceId = id ? Number(id) : null;

  const [pageDrawerOpen, setPageDrawerOpen] = useState(false);
  const [pageSelectedTxn, setPageSelectedTxn] = useState<any>(null);
  const [srStatus, setSrStatus] = useState<string>('');

  const fullName = useMemo(() => {
    if (!user) return 'Student';
    return `${user.firstName ?? ''} ${user.lastName ?? ''}`.trim() || user.email || 'Student';
  }, [user]);
  const brand = i18n.portals.student.dashboardBrand;

  const loadInvoice = useCallback(async () => {
    if (!invoiceId) { setError(t.notFound); return; }
    setLoading(true); setError(null);
    try {
      const r = await studentFeeApi.getInvoice(invoiceId);
      setData(r);
    } catch (e: any) { setError(e?.message ?? t.notFound); }
    finally { setLoading(false); }
  }, [invoiceId, t.notFound]);

  useEffect(() => {
    if (!invoiceId) { setError(t.notFound); return; }
    let alive = true;
    (async () => {
      setLoading(true); setError(null);
      try {
        const r = await studentFeeApi.getInvoice(invoiceId);
        if (alive) setData(r);
      } catch (e: any) { if (alive) setError(e?.message ?? t.notFound); }
      finally { if (alive) setLoading(false); }
    })();
    return () => { alive = false; };
  }, [invoiceId, t.notFound]);

  const invoice = data?.invoice;
  const pay = data?.pay;
  const transactions = data?.transactions ?? [];
  const blockingPending = (data as any)?.blockingPendingTransaction ?? null;
  const successfulTxn = transactions.find(
    (tx: any) => String(tx.status ?? '').toUpperCase() === 'SUCCESS',
  );
  const invoiceStatus = String(invoice?.status ?? '').toUpperCase();
  const primaryActionLabel =
    invoiceStatus === 'PARTIALLY_PAID'
      ? 'Pay Balance'
      : invoiceStatus === 'PAID'
        ? 'View Receipt'
        : t.payButton;
  const blockingPendingDerived = blockingPending ? derivePendingPresentation(blockingPending) : null;
  const panelTone =
    blockingPendingDerived && blockingPendingDerived.override === true
      ? blockingPendingDerived.tone
      : null;
  const blockingPanel = (() => {
    if (!blockingPending) return null;
    let title = 'Payment Confirmation Pending';
    let body =
      'A payment for this invoice is awaiting confirmation. ' +
      'Check its status before starting a new one.';
    if (blockingPendingDerived && blockingPendingDerived.override === true) {
      if (blockingPendingDerived.label === 'Awaiting Confirmation') {
        title = 'Awaiting Confirmation';
      } else if (blockingPendingDerived.label === 'Confirmation Required') {
        title = 'Confirmation Required';
        body =
          'This payment has been pending confirmation for a while. If you were debited, ' +
          'do not pay again — check the status, or contact the Bursary with your reference.';
      } else if (blockingPendingDerived.label === 'Pending Review') {
        title = 'Pending Review';
      }
    }
    return { title, body };
  })();

  const openPendingInDrawer = () => {
    if (!blockingPending) return;
    setPageSelectedTxn(blockingPending);
    setPageDrawerOpen(true);
    setSrStatus('Opened details for your pending payment confirmation. Use the Check Payment Status button inside.');
  };

  const proceedPayment = async () => {
    if (!pay?.canPay || paying) return;
    const iid = invoice?.id ?? invoiceId;
    if (!iid) return;
    setPaying(true);
    try {
      const init = await studentFeeApi.initiatePayment({
        invoiceId: iid,
        partialAmount: Number(pay.amountToPay ?? 0),
        email: user?.email ?? '',
        idempotencyKey: `INVDTL-${iid}-${Date.now()}`,
      });
      const initData = (init as any)?.data ?? init;
      const gl = initData?.gateway_label ?? initData?.gatewayLabel ?? undefined;
      const checkoutPopupMode: 'hosted_url_iframe' | 'alatpay_native_modal_v1' | undefined = initData?.checkout_popup_mode === 'alatpay_native_modal_v1'
        ? 'alatpay_native_modal_v1'
        : undefined;
      const alatpayCheckout = initData?.alatpay_public_checkout ?? null;
      const alatpayRef = initData?.alatpay_refs ?? null;
      const url = (init as any)?.authorization_url || (init as any)?.data?.authorization_url || '';
      const ref = (init as any)?.reference || (init as any)?.data?.reference || '';
      if (checkoutPopupMode === 'alatpay_native_modal_v1' && alatpayCheckout) {
        const bellsReference = alatpayRef?.bells_reference || ref;
        try {
          await launchAlatpayNativeModal(alatpayCheckout, {
            onReportTransaction: (_r) => {
              navigate(`/student/payments/callback/${encodeURIComponent(bellsReference || ref)}`);
            },
            onError: (e) => {
              const m = e?.message || 'Unable to initiate payment. Please try again shortly.';
              setAlert({ isOpen: true, title: 'Payment error', message: typeof m === 'string' ? m : 'Unable to initiate payment. Please try again shortly.', type: 'error' });
            },
            onClosed: () => {},
          });
        } catch (_e: any) {
          const m = _e?.message || 'Unable to initiate payment';
          setAlert({ isOpen: true, title: 'Payment error', message: typeof m === 'string' ? m : 'Unable to initiate payment', type: 'error' });
        } finally {
          setPaying(false);
        }
        return;
      }
      if (typeof url === 'string' && url.startsWith('http')) {
        setCheckoutModalUrl(url);
        setCheckoutModalRef(ref || undefined);
        setCheckoutModalAmount(Number(pay.amountToPay ?? 0));
        setCheckoutModalInvoiceId(iid);
        setCheckoutModalGateway(gl);
        setCheckoutModalOpen(true);
        return;
      }
      if (ref) {
        navigate(`/student/payments/callback/${encodeURIComponent(ref)}`);
        return;
      }
      const fallbackMsg = (init as any)?.message || (init as any)?.data?.message || 'Unable to initiate payment. Please try again shortly.';
      setAlert({ isOpen: true, title: 'Payment error', message: typeof fallbackMsg === 'string' ? fallbackMsg : 'Unable to initiate payment. Please try again shortly.', type: 'error' });
    } catch (e: any) {
      const m = e?.payload?.message || e?.message || 'Unable to initiate payment';
      setAlert({ isOpen: true, title: 'Payment error', message: typeof m === 'string' ? m : 'Unable to initiate payment', type: 'error' });
    } finally {
      setPaying(false);
    }
  };

  return (
    <PortalShell
      role="STUDENT"
      activePath={location.pathname}
      userPermissions={[]}
      brand={brand}
      userText={fullName}
      userEmail={user?.email}
      onLogout={logout}
      navCounters={{}}
      showGlobalSearch={false}
    >
      <div className="w-full space-y-6">
        <div>
          <Button
            variant="link"
            leadingIcon={<ArrowLeft className="h-4 w-4" aria-hidden="true" />}
            onClick={() => navigate(-1)}
          >
            {t.back.replace('← ', '')}
          </Button>
        </div>

        <PageHeader
          title={t.pageTitle}
          description={invoice ? t.pageSubtitle(invoice.invoiceNumber) : undefined}
        />

        {loading && (
          <Card className="flex flex-col items-center gap-3 px-6 py-12">
            <Spinner className="h-7 w-7" />
            <p className="text-body text-ink-500">Loading invoice…</p>
          </Card>
        )}

        {error && !loading && (
          <Card>
            <ErrorState
              title={t.notFound}
              description="Please go back and try again, or contact the Bursary if the problem persists."
              action={<Button variant="secondary" onClick={() => void loadInvoice()}>Retry</Button>}
            />
          </Card>
        )}

        {!loading && !error && invoice && (
          <>
            <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
              <Card padded>
                <div className="space-y-2 text-body-sm">
                  <div className="flex items-center justify-between gap-3"><span className="text-ink-500">{t.sessionLabel}</span><b className="text-ink-900">{invoice.session ?? '—'}</b></div>
                  <div className="flex items-center justify-between gap-3"><span className="text-ink-500">{t.semesterLabel}</span><b className="text-ink-900">{invoice.semester ? (semesterLabels as any)[invoice.semester] ?? invoice.semester : '—'}</b></div>
                  <div className="flex items-center justify-between gap-3"><span className="text-ink-500">{t.issuedLabel}</span><b className="text-ink-900">{formatDate(invoice.createdAt)}</b></div>
                  <div className="flex items-center justify-between gap-3"><span className="text-ink-500">{t.lastUpdated}</span><b className="text-ink-900">{formatDate(invoice.updatedAt)}</b></div>
                  <div className="flex items-center justify-between gap-3"><span className="text-ink-500">{t.dueLabel}</span><b className="text-ink-900">{formatDate(invoice.dueDate)}</b></div>
                  <div className="flex items-center justify-between gap-3 border-t border-line-100 pt-2">
                    <span className="text-ink-500">Origin</span>
                    <OriginPill origin={invoice.origin} />
                  </div>
                  {invoice.origin === 'DIRECT_BILL' && invoice.directAssignment?.assignedBy && (
                    <div className="flex items-start justify-between gap-2">
                      <span className="text-ink-500">Assigned by</span>
                      <span className="text-right text-caption font-medium text-ink-700">
                        {[invoice.directAssignment.assignedBy.firstName, invoice.directAssignment.assignedBy.lastName].filter(Boolean).join(' ').trim() || invoice.directAssignment.assignedBy.email || 'Bursary'}
                      </span>
                    </div>
                  )}
                  <div className="space-y-1 border-t border-line-100 pt-2">
                    <div className="flex justify-between gap-3"><span className="text-ink-500">Fee</span><b className="text-ink-900">{invoice.fee?.name ?? '—'}</b></div>
                    <div className="flex justify-between gap-3 text-ink-500"><span>Category</span><span>{invoice.fee?.category?.name ?? '—'}</span></div>
                  </div>
                </div>
              </Card>

              <Card padded>
                <h3 className="mb-3 text-card-title text-ink-900">{t.summaryLabel}</h3>
                <div className="space-y-2 text-body-sm">
                  <div className="flex justify-between gap-3"><span className="text-ink-500">{t.amountDueLabel}</span><b className="tabular-nums text-ink-900">{formatNgn(invoice.amountDue)}</b></div>
                  <div className="flex justify-between gap-3"><span className="text-ink-500">{t.amountPaidLabel}</span><b className="tabular-nums text-success">{formatNgn(invoice.amountPaid)}</b></div>
                  <div className="flex justify-between gap-3"><span className="text-ink-500">{t.balanceLabel}</span><b className={`tabular-nums ${invoice.balance > 0 ? 'text-danger' : 'text-success'}`}>{formatNgn(invoice.balance)}</b></div>
                  <div className="flex items-center justify-between gap-3 border-t border-line-100 pt-2">
                    <span className="text-ink-500">{t.statusLabel}</span>
                    <StatusPill status={invoice.status} />
                  </div>
                </div>

                <div className="mt-4 space-y-3">
                  {invoice.isActive === false ? (
                    <Alert tone="warning" title="Payment Currently Unavailable">
                      Payment for this invoice is currently disabled. Please contact the Bursary.
                    </Alert>
                  ) : blockingPending && blockingPanel ? (
                    <Alert tone={panelTone === 'sky' ? 'info' : 'warning'} title={blockingPanel.title}>
                      <div className="space-y-3">
                        <p>{blockingPanel.body}</p>
                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                          <Button
                            variant="secondary"
                            onClick={openPendingInDrawer}
                            aria-label="Check pending payment status for this invoice"
                          >
                            Check Payment Status
                          </Button>
                          <Button
                            accent="brand"
                            disabled={!pay?.canPay}
                            loading={paying}
                            onClick={proceedPayment}
                          >
                            {paying ? 'Preparing secure checkout…' : 'Pay Now'}
                          </Button>
                        </div>
                      </div>
                    </Alert>
                  ) : (
                    <Button
                      accent="brand"
                      fullWidth
                      disabled={!pay?.canPay && invoiceStatus !== 'PAID'}
                      loading={paying}
                      onClick={() => {
                        if (invoiceStatus === 'PAID' && successfulTxn) {
                          setPageSelectedTxn(successfulTxn);
                          setPageDrawerOpen(true);
                        } else {
                          void proceedPayment();
                        }
                      }}
                    >
                      {paying ? 'Preparing secure checkout…' : primaryActionLabel}
                    </Button>
                  )}
                  {pay?.canPay && (
                    <p className="text-center text-caption text-ink-500">
                      Amount to pay: <b className="text-ink-900">{formatNgn(pay.amountToPay)}</b>
                    </p>
                  )}
                </div>
              </Card>
            </div>

            <div className="space-y-3">
              <h3 className="text-card-title text-ink-900">{t.historyTitle}</h3>
              {transactions.length === 0 ? (
                <TableWrap>
                  <EmptyState
                    icon={<ReceiptIcon className="h-6 w-6" aria-hidden="true" />}
                    title={t.historyEmpty}
                  />
                </TableWrap>
              ) : (
                <>
                  {/* Mobile cards */}
                  <div className="space-y-3 md:hidden">
                    {transactions.map((tx) => {
                      const status = String(tx.status ?? 'UNKNOWN').toUpperCase();
                      const rawAmount = Number(tx.amount ?? 0);
                      const expected = Number((tx as any).expectedAmount ?? 0);
                      const displayAmount =
                        typeof (tx as any).displayAmount === 'number' && !Number.isNaN((tx as any).displayAmount)
                          ? (tx as any).displayAmount
                          : (rawAmount <= 0 && ['PENDING', 'FAILED'].includes(status) && expected > 0)
                            ? expected
                            : rawAmount;
                      const showAttemptedCaption =
                        ['PENDING', 'FAILED'].includes(status) && expected > 0 && rawAmount !== displayAmount;
                      return (
                        <Card key={tx.id}>
                          <CardBody className="space-y-2.5">
                            <button
                              type="button"
                              onClick={() => { setPageSelectedTxn(tx); setPageDrawerOpen(true); }}
                              aria-label={`View details for transaction ${tx.reference}`}
                              className="flex w-full items-start justify-between gap-3 text-left"
                            >
                              <div className="min-w-0">
                                <div className="truncate font-mono text-body-sm text-ink-900">{tx.reference}</div>
                                <div className="mt-0.5 text-caption text-ink-500">{tx.channel} · {formatDate(tx.transactionDate ?? tx.createdAt)}</div>
                              </div>
                              <StatusCellWithPending tx={tx} />
                            </button>
                            <div className="flex items-center justify-between text-body-sm">
                              <span className="font-medium text-ink-500">{t.historyAmount}</span>
                              <span className="text-right">
                                <span className="font-semibold tabular-nums text-ink-900">{formatNgn(displayAmount)}</span>
                                {showAttemptedCaption ? (
                                  <span className="mt-0.5 block text-caption text-ink-500">attempted</span>
                                ) : null}
                              </span>
                            </div>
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
                            <TH>{t.historyTxn}</TH>
                            <TH>{t.historyChannel}</TH>
                            <TH className="text-right">{t.historyAmount}</TH>
                            <TH>{t.historyStatus}</TH>
                            <TH>{t.historyDate}</TH>
                          </tr>
                        </THead>
                        <TBody>
                          {transactions.map((tx) => {
                            const status = String(tx.status ?? 'UNKNOWN').toUpperCase();
                            const rawAmount = Number(tx.amount ?? 0);
                            const expected = Number((tx as any).expectedAmount ?? 0);
                            const displayAmount =
                              typeof (tx as any).displayAmount === 'number' && !Number.isNaN((tx as any).displayAmount)
                                ? (tx as any).displayAmount
                                : (rawAmount <= 0 && ['PENDING', 'FAILED'].includes(status) && expected > 0)
                                  ? expected
                                  : rawAmount;
                            const showAttemptedCaption =
                              ['PENDING', 'FAILED'].includes(status) && expected > 0 && rawAmount !== displayAmount;
                            return (
                              <TR
                                key={tx.id}
                                role="button"
                                tabIndex={0}
                                aria-label={`View details for transaction ${tx.reference}`}
                                className="cursor-pointer"
                                onClick={() => { setPageSelectedTxn(tx); setPageDrawerOpen(true); }}
                                onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setPageSelectedTxn(tx); setPageDrawerOpen(true); } }}
                              >
                                <TD className="whitespace-nowrap font-mono text-body-sm text-ink-900">{tx.reference}</TD>
                                <TD className="whitespace-nowrap capitalize">{tx.channel}</TD>
                                <TD className="whitespace-nowrap text-right tabular-nums">
                                  <span className="text-ink-900">{formatNgn(displayAmount)}</span>
                                  {showAttemptedCaption ? (
                                    <div className="mt-0.5 text-caption text-ink-500">attempted</div>
                                  ) : null}
                                </TD>
                                <TD><StatusCellWithPending tx={tx} /></TD>
                                <TD className="whitespace-nowrap">{formatDate(tx.transactionDate ?? tx.createdAt)}</TD>
                              </TR>
                            );
                          })}
                        </TBody>
                      </Table>
                    </TableWrap>
                  </div>
                </>
              )}
            </div>
          </>
        )}
      </div>

      <Modal isOpen={alert.isOpen} title={alert.title} onClose={() => setAlert({ ...alert, isOpen: false })}>
        <p className="text-body text-ink-700">{alert.message}</p>
      </Modal>
      <span role="status" aria-live="polite" aria-atomic="true" className="sr-only">{srStatus || '\u00A0'}</span>
      <HostedCheckoutModal
        isOpen={checkoutModalOpen}
        onClose={() => setCheckoutModalOpen(false)}
        checkoutUrl={checkoutModalUrl}
        gatewayLabel={checkoutModalGateway}
        invoiceId={checkoutModalInvoiceId}
        amount={checkoutModalAmount}
        reference={checkoutModalRef}
        onSuccessNavigate={() => {
          const ref = checkoutModalRef;
          if (ref) {
            navigate(`/student/payments/callback/${encodeURIComponent(ref)}`);
          } else {
            navigate('/student/invoices');
          }
        }}
      />
      <TxnDetailsDrawer
        isOpen={pageDrawerOpen}
        onClose={() => { setPageDrawerOpen(false); setPageSelectedTxn(null); }}
        transaction={pageSelectedTxn}
        onStatusChanged={() => { void loadInvoice(); }}
      />
    </PortalShell>
  );
};

// ---------------- Student Fees Root Page ----------------
const StudentFeesPage: React.FC<{ initialTab?: 'browse' | 'history' | 'schedule' | 'invoices'; }> = ({ initialTab = 'browse' }) => {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();

  const active: 'browse' | 'history' = (() => {
    const p = location.pathname;
    if (p.includes('/payment-history') || p.includes('/invoices')) return 'history';
    if (p === '/student/payments' || p.includes('/fees/schedule') || p.includes('/fees')) return 'browse';
    const mapped: any = initialTab;
    if (mapped === 'history' || mapped === 'invoices') return 'history';
    return 'browse';
  })();

  const [alert, setAlert] = useState<AlertState>({ isOpen: false, title: '', message: '', type: 'info' });

  const fullName = useMemo(() => {
    if (!user) return 'Student';
    return `${user.firstName ?? ''} ${user.lastName ?? ''}`.trim() || user.email || 'Student';
  }, [user]);
  const brand = i18n.portals.student.dashboardBrand;

  const tabs: Array<{ key: 'browse' | 'history'; label: string; to: string }> = [
    { key: 'browse', label: 'Make Payment', to: '/student/payments' },
    { key: 'history', label: 'Payment History', to: '/student/payment-history' },
  ];

  return (
    <PortalShell
      role="STUDENT"
      activePath={location.pathname}
      userPermissions={[]}
      brand={brand}
      userText={fullName}
      userEmail={user?.email}
      onLogout={logout}
      navCounters={{}}
      showGlobalSearch={false}
    >
      <div className="w-full space-y-6">
        <PageHeader
          title={active === 'browse' ? 'Make Payment' : 'Payment History'}
          description={
            active === 'browse'
              ? 'Settle bills assigned to you and browse the standard school fee catalogue.'
              : 'Review your invoices, payments and outstanding balances.'
          }
          tabs={
            <Tabs
              variant="pill"
              value={active}
              onChange={(id) => {
                const next = tabs.find((tab) => tab.key === id);
                if (next) navigate(next.to);
              }}
              items={tabs.map((tab) => ({ id: tab.key, label: tab.label }))}
            />
          }
        />

        {active === 'browse' ? (
          <BrowseCataloguePage onNavigateHistory={() => navigate('/student/payment-history')} />
        ) : (
          <InvoicesPage />
        )}
      </div>

      <Modal isOpen={alert.isOpen} title={alert.title} onClose={() => setAlert({ ...alert, isOpen: false })}>
        <p className="text-body text-ink-700">{alert.message}</p>
      </Modal>
    </PortalShell>
  );
};

export { StudentFeesPage, InvoiceDetailPage };
export default StudentFeesPage;
