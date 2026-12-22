import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  ExternalLink,
  FileText,
  RefreshCw,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  X,
  XCircle,
} from 'lucide-react';
import PortalShell from '../../components/PortalShell';
import api, { navCounters, NavCounters, downloadBlob } from '../../services/api';
import { useSearchParams } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { getAccessToken } from '../../utils/tokenStore';
import {
  Alert,
  Badge,
  Button,
  Card,
  CardBody,
  CardTitle,
  Drawer,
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
  TH,
  THead,
  TR,
} from '../../components/ui';

const fmtNGN = (n: number | string | null | undefined) => {
  const num = Number(n ?? 0);
  if (isNaN(num)) return '₦0';
  return `₦${num.toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
};

const fmtDate = (d: string | Date | null | undefined) => {
  if (!d) return '—';
  try {
    return new Date(d).toLocaleString('en-NG', { dateStyle: 'medium', timeStyle: 'short' });
  } catch { return '—'; }
};

const VOIDED_OPTIONS = [
  { v: '', l: 'All (Active + Voided)' },
  { v: 'false', l: 'Active Only' },
  { v: 'true', l: 'Voided Only' },
] as const;

type ReceiptRow = {
  id: number;
  receiptNumber: string;
  verificationToken: string;
  paidAmount: number | string;
  paidAt: string;
  generatedAt?: string;
  isVoided: boolean;
  voidedAt?: string | null;
  paymentChannel?: string | null;
  paymentMethodDetail?: string | null;
  paystackReference?: string | null;
  alatpayReference?: string | null;
  qrCodeData?: string | null;
  student?: { id: number; firstName: string; lastName: string; email: string; matricNumber?: string | null } | null;
  invoice?: { id: number; invoiceNumber: string; fee?: { id: number; name: string; feeCode?: string } | null } | null;
  transaction?: {
    reference: string; paystackChannel?: string | null; paystackReference?: string | null; alatpayReference?: string | null; gateway?: string; type?: string;
    amount?: number | string; status?: string; createdAt?: string;
  } | null;
  voidedBy?: { id: number; firstName: string; lastName: string; email: string } | null;
};

type ListResp = { items: ReceiptRow[]; total: number; page: number; pageSize: number; totalPages: number };
type VerifyResp = {
  status: string;
  verified: boolean;
  message?: string;
  data?: {
    id: number; receiptNumber: string; verificationToken: string;
    paidAmount: number | string; paidAt: string; isVoided: boolean; voidedAt?: string | null;
    paymentChannel?: string | null; paymentMethodDetail?: string | null; paystackReference?: string | null; alatpayReference?: string | null;
    student?: { id: number; firstName: string; lastName: string; email: string; matricNumber?: string | null };
    invoice?: { id: number; invoiceNumber: string; dueDate?: string; session?: string; semester?: string; fee?: { name: string; feeCode?: string } | null } | null;
    transaction?: { reference?: string; paystackReference?: string; alatpayReference?: string; paystackChannel?: string; gateway?: string; type?: string; amount?: number | string; status?: string; createdAt?: string } | null;
  };
  branding?: { name: string; address?: string; phone?: string; website?: string; bankName?: string; bankAccount?: string };
};

function isUserCancelError(err: any): boolean {
  if (!err) return false;
  const msg = String(err?.message ?? '').trim().toLowerCase();
  return (
    err?.code === 'ERR_CANCELED' ||
    err?.name === 'CanceledError' ||
    err?.name === 'AbortError' ||
    msg === 'canceled' ||
    msg === 'aborted' ||
    msg === 'aborterror' ||
    String(err?.code ?? '').toUpperCase() === 'ERR_CANCELED'
  );
}

const StatusPill: React.FC<{ status: string }> = ({ status }) => <StatusBadge status={status} />;

const gatewayLabel = (g?: string | null): string => {
  const key = g || 'UNKNOWN';
  return key === 'PAYSTACK' ? 'Paystack' : key === 'ALATPAY' ? 'ALATPay' : key;
};

const GatewayPill: React.FC<{ gateway?: string | null }> = ({ gateway }) => {
  const g = gateway || 'UNKNOWN';
  const tone = g === 'PAYSTACK' ? ('brand' as const) : g === 'ALATPAY' ? ('info' as const) : ('neutral' as const);
  return <Badge tone={tone}>{gatewayLabel(g)}</Badge>;
};

const ReceiptsPage: React.FC<{ role: 'ADMIN' | 'BURSARY'; brand: string; userText: string; onLogout: () => void; goBack?: () => void; dashboardTo?: string }> = ({ role, brand, userText, onLogout }) => {
  const { user } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const [navCounts, setNavCounts] = useState<NavCounters>({});
  const verifyMode = searchParams.get('verify') === '1';
  const baseEndpoint = role === 'ADMIN' ? '/admin/receipts' : '/bursary/receipts';
  const verifyEndpoint = role === 'ADMIN' ? '/admin/receipts/verify' : '/bursary/receipts/verify';
  const activePath = `/${role.toLowerCase()}/receipts`;

  // permissions derived from user.permissions (already loaded at protect() time)
  const userAny = user as any;
  const perms = Array.isArray(userAny?.permissions) ? (userAny.permissions as string[]) : [];
  // Flag-aware: only a PROTECTED SUPER ADMIN bypasses the receipt-verification
  // capability; a NORMAL ADMIN must actually hold VERIFY_RECEIPT/GENERATE_RECEIPT.
  const isSuperAdmin = user?.role === 'ADMIN' && userAny?.isSuperAdmin === true;
  const canVerifyReceipt = perms.includes('VERIFY_RECEIPT') || perms.includes('GENERATE_RECEIPT') || isSuperAdmin;

  const toggleVerifyMode = (on: boolean) => {
    const next = new URLSearchParams(searchParams);
    if (on) next.set('verify', '1'); else next.delete('verify');
    setSearchParams(next, { replace: false });
    if (!on) {
      setVerifyResult(null);
      setVerifyError('');
    }
  };

  useEffect(() => {
    setErrorMsg('');
    setVerifyError('');
    setVerifyResult(null);
  }, []);

  useEffect(() => { void navCounters().then(setNavCounts); }, []);

  const defaultQuery = useMemo(() => ({
    page: '1', pageSize: '25', sort: 'paidAt', order: 'desc',
    q: '', isVoided: '', dateFrom: '', dateTo: '',
    studentId: '', feeId: '',
  }), []);

  const [query, setQueryState] = useState<Record<string, string>>(defaultQuery);
  const setQuery = useCallback((q: Record<string, string>) => setQueryState(q), []);
  const [data, setData] = useState<ListResp | null>(null);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string>('');
  const loadedOnceRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);

  const loadData = useCallback(async () => {
    if (abortRef.current) abortRef.current.abort();
    const ac = new AbortController();
    abortRef.current = ac;
    setLoading(true);
    setErrorMsg('');
    try {
      const params = new URLSearchParams();
      Object.entries(query).forEach(([k, v]) => { if (v) params.set(k, v); });
      const resp = await api.get<{ status: string; data: ListResp }>(`${baseEndpoint}?${params.toString()}`, { signal: ac.signal });
      if (resp.data?.status === 'success' && resp.data.data) {
        setData(resp.data.data);
      } else {
        setData(null);
        setErrorMsg('Unexpected response from server');
      }
      loadedOnceRef.current = true;
    } catch (e: any) {
      if (isUserCancelError(e)) return;
      setErrorMsg(e?.message || 'Failed to load receipts');
    } finally {
      setLoading(false);
    }
  }, [baseEndpoint, query]);

  useEffect(() => { void loadData(); }, [loadData]);

  const rows = data?.items ?? [];
  const currentPage = Number(data?.page ?? query.page ?? 1);
  const totalPages = Math.max(1, data ? Math.ceil(data.total / Math.max(1, Number(data.pageSize || 25))) : 1);
  const setPage = (p: number) => setQuery({ ...query, page: String(Math.max(1, Math.min(totalPages, p))) });

  const downloadReceipt = (receiptId: number) => {
    const token = getAccessToken() || '';
    const downloadEndpoint = `${api.defaults.baseURL || '/api/v1'}${baseEndpoint}/${receiptId}/download`;
    fetch(downloadEndpoint, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      credentials: 'include',
    })
      .then(async (r) => {
        if (!r.ok) throw new Error('Download failed');
        const blob = await r.blob();
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        const disp = r.headers.get('Content-Disposition') || '';
        const match = disp.match(/filename="?([^"]+)"?/);
        a.href = url;
        a.download = match?.[1] || `receipt_${receiptId}.pdf`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 5000);
      })
      .catch((err) => { if (isUserCancelError(err)) return; setErrorMsg(err.message || 'Download failed'); });
  };

  const downloadReceiptsExport = useCallback(() => {
    const params = new URLSearchParams();
    Object.entries(query).forEach(([k, v]) => {
      if (v === null || v === undefined || v === '') return;
      params.append(k, String(v));
    });
    const qs = params.toString() ? `?${params.toString()}` : '';
    void downloadBlob(`${baseEndpoint}/export.csv${qs}`, 'receipts-export.csv')
      .catch((err) => { if (isUserCancelError(err)) return; setErrorMsg(err?.message || 'Export failed'); });
  }, [baseEndpoint, query]);

  // ---------- Verify Receipt panel state ----------
  const [verifyInput, setVerifyInput] = useState('');
  const [verifyResult, setVerifyResult] = useState<VerifyResp | null>(null);
  const [verifyLoading, setVerifyLoading] = useState(false);
  const [verifyError, setVerifyError] = useState<string>('');
  const [filtersOpen, setFiltersOpen] = useState(false);

  const runVerify = useCallback(async () => {
    const tok = verifyInput.trim();
    if (!tok) return;
    setVerifyLoading(true);
    setVerifyError('');
    setVerifyResult(null);
    try {
      const resp = await api.get<VerifyResp>(`${verifyEndpoint}/${encodeURIComponent(tok)}`);
      setVerifyResult(resp.data);
    } catch (e: any) {
      if (isUserCancelError(e)) return;
      if (e?.response?.data) setVerifyResult(e.response.data);
      else setVerifyError(e?.message || 'Verification failed');
    } finally {
      setVerifyLoading(false);
    }
  }, [verifyEndpoint, verifyInput]);

  const openPublicVerify = (verificationToken: string) => {
    const pubUrl = `${window.location.origin}/public/verify-receipt/${encodeURIComponent(verificationToken)}`;
    window.open(pubUrl, '_blank', 'noopener,noreferrer');
  };

  // ---- list-view presentation helpers (presentation only; no logic change) --
  const SORT_PRESETS = [
    { id: 'paidAt-desc', label: 'Newest first', sort: 'paidAt', order: 'desc' },
    { id: 'paidAt-asc', label: 'Oldest first', sort: 'paidAt', order: 'asc' },
    { id: 'paidAmount-desc', label: 'Amount (high to low)', sort: 'paidAmount', order: 'desc' },
    { id: 'paidAmount-asc', label: 'Amount (low to high)', sort: 'paidAmount', order: 'asc' },
    { id: 'receiptNumber-asc', label: 'Receipt # (A to Z)', sort: 'receiptNumber', order: 'asc' },
    { id: 'receiptNumber-desc', label: 'Receipt # (Z to A)', sort: 'receiptNumber', order: 'desc' },
  ];

  const voidedLabel = (v: string) => VOIDED_OPTIONS.find((o) => o.v === v)?.l ?? v;

  const activeFilterChips = useMemo(() => {
    const chips: { key: string; label: string; value: string }[] = [];
    if (query.isVoided) chips.push({ key: 'isVoided', label: 'Status', value: voidedLabel(query.isVoided) });
    if (query.dateFrom) chips.push({ key: 'dateFrom', label: 'From', value: query.dateFrom });
    if (query.dateTo) chips.push({ key: 'dateTo', label: 'To', value: query.dateTo });
    return chips;
  }, [query.isVoided, query.dateFrom, query.dateTo]);

  const activeFilterCount = activeFilterChips.length;
  const hasActiveSearchOrFilters = !!query.q.trim() || activeFilterCount > 0;

  const removeFilter = (key: string) => setQuery({ ...query, [key]: '', page: '1' });
  const clearFilters = () => setQuery({ ...query, q: '', isVoided: '', dateFrom: '', dateTo: '', page: '1' });
  const resetAll = () => setQuery({ ...defaultQuery });

  const openQuickVerify = (r: ReceiptRow) => {
    setVerifyInput(r.verificationToken);
    if (!verifyMode) toggleVerifyMode(true);
  };

  // Advanced filter controls, rendered identically in the desktop filter bar and
  // the mobile/tablet filter drawer so the two never drift apart.
  const advancedFilterFields = (
    <>
      <Field label="Status" htmlFor="receipt-filter-status">
        <Select id="receipt-filter-status" value={query.isVoided} onChange={(e) => setQuery({ ...query, isVoided: e.target.value, page: '1' })}>
          {VOIDED_OPTIONS.map((o) => <option key={o.v} value={o.v}>{o.l}</option>)}
        </Select>
      </Field>
      <Field label="Date From" htmlFor="receipt-filter-date-from">
        <Input id="receipt-filter-date-from" type="date" value={query.dateFrom} onChange={(e) => setQuery({ ...query, dateFrom: e.target.value, page: '1' })} />
      </Field>
      <Field label="Date To" htmlFor="receipt-filter-date-to">
        <Input id="receipt-filter-date-to" type="date" value={query.dateTo} onChange={(e) => setQuery({ ...query, dateTo: e.target.value, page: '1' })} />
      </Field>
      <Field label="Sort By" htmlFor="receipt-filter-sort">
        <Select id="receipt-filter-sort" value={query.sort} onChange={(e) => setQuery({ ...query, sort: e.target.value })}>
          <option value="paidAt">Paid At</option>
          <option value="paidAmount">Amount</option>
          <option value="receiptNumber">Receipt #</option>
        </Select>
      </Field>
      <Field label="Order" htmlFor="receipt-filter-order">
        <Select id="receipt-filter-order" value={query.order} onChange={(e) => setQuery({ ...query, order: e.target.value })}>
          <option value="desc">Descending</option>
          <option value="asc">Ascending</option>
        </Select>
      </Field>
      <Field label="Page Size" htmlFor="receipt-filter-page-size">
        <Select id="receipt-filter-page-size" value={query.pageSize} onChange={(e) => setQuery({ ...query, pageSize: e.target.value, page: '1' })}>
          {[10, 25, 50, 100].map((n) => <option key={n} value={String(n)}>{n}</option>)}
        </Select>
      </Field>
    </>
  );

  const renderRowActions = (r: ReceiptRow) => (
    <div className="flex flex-wrap items-center gap-1.5">
      <button
        type="button"
        className="rounded-control px-2 py-1 text-body-sm font-medium text-brand-600 transition-colors duration-[var(--dur-micro)] hover:bg-brand-50"
        onClick={() => downloadReceipt(r.id)}
      >
        Download PDF
      </button>
      <button
        type="button"
        className="rounded-control px-2 py-1 text-body-sm font-medium text-brand-600 transition-colors duration-[var(--dur-micro)] hover:bg-brand-50"
        onClick={() => openPublicVerify(r.verificationToken)}
      >
        Public Verify Link
      </button>
      {canVerifyReceipt && !r.isVoided && (
        <button
          type="button"
          className="rounded-control px-2 py-1 text-body-sm font-medium text-warning transition-colors duration-[var(--dur-micro)] hover:bg-warning-soft"
          onClick={() => openQuickVerify(r)}
        >
          Quick Verify
        </button>
      )}
    </div>
  );

  return (
    <PortalShell brand={brand} userText={userText} role={role} onLogout={onLogout} activePath={activePath} navCounters={navCounts} userPermissions={perms}>
      <div className="w-full space-y-6">
        <PageHeader
          breadcrumb={[{ label: role === 'ADMIN' ? 'Admin' : 'Bursary' }, { label: 'Receipts' }]}
          title="Receipts"
          description="Generate, verify and download official payment receipts across the institution."
          tabs={
            <Tabs
              variant="pill"
              value={verifyMode ? 'verify' : 'all'}
              onChange={(id) => toggleVerifyMode(id === 'verify')}
              items={[
                { id: 'all', label: 'All Receipts' },
                ...(canVerifyReceipt ? [{ id: 'verify', label: 'Verify Receipt' }] : []),
              ]}
            />
          }
          actions={
            <>
              {!verifyMode && (
                <Button
                  leadingIcon={<Download className="h-4 w-4" aria-hidden="true" />}
                  onClick={downloadReceiptsExport}
                >
                  CSV export
                </Button>
              )}
              <DropdownMenu
                triggerLabel="More actions"
                items={[
                  { id: 'refresh', label: 'Refresh', icon: <RefreshCw className="h-4 w-4" aria-hidden="true" />, onClick: () => loadData() },
                  { id: 'reset', label: 'Reset filters', onClick: resetAll },
                ]}
              />
            </>
          }
        />

        {errorMsg && data && (
          <Alert
            tone="danger"
            action={<Button variant="ghost" size="sm" onClick={() => setErrorMsg('')}>Dismiss</Button>}
          >
            {errorMsg}
          </Alert>
        )}

        {/* Verify Receipt panel (tab selected) */}
        {verifyMode && canVerifyReceipt && (
          <Card>
            <CardBody className="space-y-5">
              <div className="flex items-start gap-3">
                <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-control bg-info-soft text-info">
                  <ShieldCheck className="h-6 w-6" aria-hidden="true" />
                </span>
                <div className="min-w-0 space-y-1">
                  <CardTitle>Verify Receipt Authenticity</CardTitle>
                  <p className="text-body-sm text-ink-500">Confirm a receipt token or number against the institution record.</p>
                </div>
              </div>

              <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
                <Field label="Verification token or receipt number" htmlFor="receipt-verify-input" className="flex-1">
                  <Input
                    id="receipt-verify-input"
                    type="text"
                    placeholder="Enter verification token or receipt number (e.g. REC-2025-000123)"
                    value={verifyInput}
                    onChange={(e) => setVerifyInput(e.target.value)}
                    onKeyDown={(e) => { if (e.key === 'Enter') runVerify(); }}
                  />
                </Field>
                <Button
                  onClick={runVerify}
                  loading={verifyLoading}
                  disabled={verifyLoading || !verifyInput.trim()}
                >
                  {verifyLoading ? 'Verifying…' : 'Verify Receipt'}
                </Button>
              </div>

              {verifyError && <Alert tone="danger">{verifyError}</Alert>}

              {verifyResult && (
                <div className="space-y-4 rounded-card border border-line-200 p-5">
                  <div className="flex items-start gap-3">
                    <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full ${verifyResult.verified ? 'bg-success-soft text-success' : verifyResult.status === 'fail' ? 'bg-danger-soft text-danger' : 'bg-warning-soft text-warning'}`}>
                      {verifyResult.verified ? (
                        <CheckCircle2 className="h-6 w-6" aria-hidden="true" />
                      ) : verifyResult.status === 'fail' ? (
                        <XCircle className="h-6 w-6" aria-hidden="true" />
                      ) : (
                        <AlertTriangle className="h-6 w-6" aria-hidden="true" />
                      )}
                    </span>
                    <div className="min-w-0 space-y-1">
                      <Badge tone={verifyResult.verified ? 'success' : verifyResult.status === 'fail' ? 'danger' : 'warning'}>
                        {verifyResult.verified ? 'Verified' : verifyResult.status === 'fail' ? 'Not found' : 'Voided'}
                      </Badge>
                      <div className="text-section text-ink-900">
                        {verifyResult.verified ? 'Receipt Verified — Authentic' : verifyResult.status === 'fail' ? 'Receipt Not Found' : 'Receipt Voided — No Longer Valid'}
                      </div>
                      <p className="text-body-sm text-ink-500">
                        {verifyResult.message || (verifyResult.data?.isVoided ? 'This receipt has been voided and is no longer considered valid payment evidence.' : 'This receipt was issued and is still active.')}
                      </p>
                    </div>
                  </div>

                  {verifyResult.branding?.name && (
                    <div className="border-t border-line-100 pt-3 text-body-sm">
                      <div className="font-semibold text-ink-900">{verifyResult.branding.name}</div>
                      {(verifyResult.branding.address || verifyResult.branding.phone || verifyResult.branding.website) && (
                        <div className="mt-1 space-y-0.5 text-caption text-ink-500">
                          {verifyResult.branding.address && <div>{verifyResult.branding.address}</div>}
                          {verifyResult.branding.phone && <div>Phone: {verifyResult.branding.phone}</div>}
                          {verifyResult.branding.website && <div>Website: {verifyResult.branding.website}</div>}
                        </div>
                      )}
                    </div>
                  )}

                  {verifyResult.data && (
                    <div className="grid grid-cols-1 gap-x-6 gap-y-2 border-t border-line-100 pt-3 text-body-sm md:grid-cols-2">
                      <div><span className="text-ink-500">Receipt No:</span> <span className="font-mono font-medium text-ink-900">{verifyResult.data.receiptNumber}</span></div>
                      <div><span className="text-ink-500">Verification Token:</span> <span className="break-all font-mono text-caption text-ink-700">{verifyResult.data.verificationToken}</span></div>
                      <div><span className="text-ink-500">Student:</span> <span className="font-medium text-ink-900">{verifyResult.data.student ? `${verifyResult.data.student.firstName} ${verifyResult.data.student.lastName}` : '—'}</span></div>
                      <div><span className="text-ink-500">Matric No:</span> <span className="font-mono text-ink-700">{verifyResult.data.student?.matricNumber || '—'}</span></div>
                      <div><span className="text-ink-500">Fee / Invoice:</span> <span className="text-ink-900">{verifyResult.data.invoice?.fee?.name || verifyResult.data.invoice?.invoiceNumber || '—'}</span></div>
                      <div><span className="text-ink-500">Session:</span> <span className="text-ink-900">{verifyResult.data.invoice?.session || '—'}</span></div>
                      <div><span className="text-ink-500">Amount Paid:</span> <span className="font-bold text-ink-900">{fmtNGN(verifyResult.data.paidAmount)}</span></div>
                      <div><span className="text-ink-500">Paid At:</span> <span className="text-ink-900">{fmtDate(verifyResult.data.paidAt)}</span></div>
                      {verifyResult.data.transaction && (
                        <>
                          <div><span className="text-ink-500">Gateway:</span> <GatewayPill gateway={verifyResult.data.transaction.gateway} /></div>
                          <div><span className="text-ink-500">Tx Status:</span> {verifyResult.data.transaction.status && <StatusPill status={verifyResult.data.transaction.status} />}</div>
                          <div><span className="text-ink-500">Reference:</span> <span className="break-all font-mono text-caption text-ink-700">{verifyResult.data.transaction.reference || '—'}</span></div>
                          <div><span className="text-ink-500">Channel:</span> <span className="text-ink-700">{verifyResult.data.transaction.paystackChannel || verifyResult.data.transaction.type || '—'}</span></div>
                        </>
                      )}
                      <div className="flex flex-wrap gap-2 border-t border-line-100 pt-3 md:col-span-2">
                        {(() => {
                          const vd = verifyResult.data;
                          if (!vd) return null;
                          return (
                            <>
                              <Button size="sm" onClick={() => downloadReceipt(vd.id)}>Download PDF</Button>
                              <Button
                                size="sm"
                                variant="secondary"
                                leadingIcon={<ExternalLink className="h-4 w-4" aria-hidden="true" />}
                                onClick={() => openPublicVerify(vd.verificationToken)}
                              >
                                Open Public Verify Link
                              </Button>
                            </>
                          );
                        })()}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </CardBody>
          </Card>
        )}

        {/* Directory toolbar — mobile-first: search → compact filter/sort → results. */}
        <Card>
          <CardBody className="space-y-3">
            <Field label="Search" htmlFor="receipt-search">
              <Input
                id="receipt-search"
                type="search"
                leadingIcon={<Search className="h-4 w-4" aria-hidden="true" />}
                placeholder="Search receipt #, token, student, invoice, fee..."
                value={query.q}
                onChange={(e) => setQuery({ ...query, q: e.target.value, page: '1' })}
              />
            </Field>

            {/* Compact controls — mobile / tablet only. */}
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
                value={`${query.sort}-${query.order}`}
                onChange={(e) => {
                  const preset = SORT_PRESETS.find((p) => p.id === e.target.value);
                  if (preset) setQuery({ ...query, sort: preset.sort, order: preset.order });
                }}
              >
                {SORT_PRESETS.map((p) => (
                  <option key={p.id} value={p.id}>{p.label}</option>
                ))}
              </Select>
            </div>

            {/* Advanced filters — desktop only (semantics unchanged). */}
            <div className="hidden grid-cols-1 gap-4 sm:grid-cols-2 md:grid-cols-3 lg:grid lg:grid-cols-4">
              {advancedFilterFields}
            </div>

            {/* Removable active-filter chips. */}
            {activeFilterCount > 0 && (
              <div className="flex flex-wrap items-center gap-2">
                {activeFilterChips.map((c) => (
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
                      onClick={() => removeFilter(c.key)}
                    >
                      <X className="h-3.5 w-3.5" aria-hidden="true" />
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

        {/* Results — cards at mobile, column-reduced table at ≥md. */}
        {loading && !loadedOnceRef.current ? (
          <TableWrap>
            <TableSkeleton rows={7} cols={6} />
          </TableWrap>
        ) : errorMsg && !data ? (
          <TableWrap>
            <ErrorState
              title="Could not load receipts"
              description={errorMsg}
              action={<Button variant="secondary" onClick={() => loadData()}>Retry</Button>}
            />
          </TableWrap>
        ) : rows.length === 0 ? (
          <TableWrap>
            <EmptyState
              icon={<FileText className="h-6 w-6" aria-hidden="true" />}
              title={hasActiveSearchOrFilters ? 'No matching receipts' : 'No receipts found'}
              description={
                hasActiveSearchOrFilters
                  ? 'Try adjusting your search or filters.'
                  : 'Receipts will appear here once payments are recorded.'
              }
              action={hasActiveSearchOrFilters ? <Button variant="secondary" onClick={clearFilters}>Clear filters</Button> : undefined}
            />
          </TableWrap>
        ) : (
          <>
            {/* Mobile result cards */}
            <div className="space-y-3 md:hidden">
              {rows.map((r) => (
                <Card key={r.id}>
                  <CardBody className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="font-mono text-body-sm font-semibold text-ink-900">{r.receiptNumber}</div>
                      <div className="mt-0.5 text-caption text-ink-400">#{r.id}</div>
                      <div className="mt-1 truncate font-medium text-ink-900">{r.student ? `${r.student.firstName} ${r.student.lastName}` : '—'}</div>
                      <div className="text-caption text-ink-500">{r.student?.matricNumber || `#${r.student?.id ?? '—'}`}</div>
                      <div className="mt-1 text-caption text-ink-500">
                        {r.invoice?.invoiceNumber || '—'}{r.invoice?.fee?.name ? ` · ${r.invoice.fee.name}` : ''}
                      </div>
                      <div className="mt-1 text-body font-semibold tabular-nums text-ink-900">{fmtNGN(r.paidAmount)}</div>
                      <div className="mt-2 flex flex-wrap items-center gap-2">
                        <Badge tone={r.isVoided ? 'danger' : 'success'}>{r.isVoided ? 'Voided' : 'Active'}</Badge>
                        <GatewayPill gateway={r.transaction?.gateway} />
                      </div>
                      <div className="mt-1 text-caption text-ink-400">{fmtDate(r.paidAt)}</div>
                    </div>
                    <DropdownMenu
                      trigger={<span aria-hidden="true" className="text-base leading-none">⋯</span>}
                      triggerLabel="Row actions"
                      items={[
                        { id: 'download', label: 'Download PDF', onClick: () => downloadReceipt(r.id) },
                        { id: 'public', label: 'Public verify link', onClick: () => openPublicVerify(r.verificationToken) },
                        ...(canVerifyReceipt && !r.isVoided ? [{ id: 'quick-verify', label: 'Quick verify', onClick: () => openQuickVerify(r) }] : []),
                      ]}
                    />
                  </CardBody>
                </Card>
              ))}
            </div>

            {/* Tablet / desktop table — low-priority columns reveal at lg. */}
            <div className="hidden md:block">
              <TableWrap>
                <Table>
                  <THead>
                    <tr>
                      {[
                        { label: 'Receipt #' },
                        { label: 'Student' },
                        { label: 'Invoice / Fee' },
                        { label: 'Paid Amount' },
                        { label: 'Paid At' },
                        { label: 'Status' },
                        { label: 'Payment Method', className: 'hidden lg:table-cell' },
                        { label: 'Gateway References', className: 'hidden lg:table-cell' },
                        { label: 'Verification Token', className: 'hidden lg:table-cell' },
                        { label: 'Actions' },
                      ].map((h) => <TH key={h.label} className={h.className}>{h.label}</TH>)}
                    </tr>
                  </THead>
                  <TBody>
                    {rows.map((r) => (
                      <TR key={r.id}>
                        <TD className="whitespace-nowrap">
                          <div className="font-mono text-caption font-semibold text-ink-900">{r.receiptNumber}</div>
                          <div className="text-caption text-ink-400">#{r.id}</div>
                        </TD>
                        <TD className="whitespace-nowrap">
                          <div className="font-medium text-ink-900">{r.student ? `${r.student.firstName} ${r.student.lastName}` : '—'}</div>
                          <div className="text-caption text-ink-500">{r.student?.matricNumber || `#${r.student?.id ?? '—'}`}</div>
                          <div className="max-w-[200px] break-all text-caption text-ink-400">{r.student?.email}</div>
                        </TD>
                        <TD className="whitespace-nowrap">
                          <div className="font-mono text-caption text-ink-900">{r.invoice?.invoiceNumber || '—'}</div>
                          <div className="text-caption text-ink-500">{r.invoice?.fee?.name || '—'}</div>
                          {r.invoice?.fee?.feeCode && <div className="text-caption text-ink-400">{r.invoice.fee.feeCode}</div>}
                        </TD>
                        <TD className="whitespace-nowrap font-semibold tabular-nums text-ink-900">{fmtNGN(r.paidAmount)}</TD>
                        <TD className="whitespace-nowrap text-caption text-ink-600">{fmtDate(r.paidAt)}</TD>
                        <TD className="whitespace-nowrap">
                          <Badge tone={r.isVoided ? 'danger' : 'success'}>{r.isVoided ? 'Voided' : 'Active'}</Badge>
                        </TD>
                        <TD className="hidden whitespace-nowrap lg:table-cell">
                          <div className="flex flex-col gap-1">
                            <GatewayPill gateway={r.transaction?.gateway} />
                            <span className="text-caption text-ink-500">{r.paymentChannel || r.transaction?.paystackChannel || '—'}</span>
                          </div>
                        </TD>
                        <TD className="hidden whitespace-nowrap lg:table-cell">
                          {(() => {
                            const pRef = r.paystackReference || r.transaction?.paystackReference || null;
                            const aRef = r.alatpayReference || r.transaction?.alatpayReference || null;
                            if (!pRef && !aRef) {
                              return <span className="font-medium text-caption text-ink-400">—</span>;
                            }
                            return (
                              <div className="flex flex-col gap-1">
                                {pRef && (
                                  <div>
                                    <div className="text-badge font-semibold uppercase tracking-wide text-brand-600">Paystack</div>
                                    <div className="max-w-[180px] break-all font-mono text-caption text-ink-700" title={pRef}>{pRef}</div>
                                  </div>
                                )}
                                {aRef && (
                                  <div>
                                    <div className="text-badge font-semibold uppercase tracking-wide text-info">ALATPay</div>
                                    <div className="max-w-[180px] break-all font-mono text-caption text-ink-700" title={aRef}>{aRef}</div>
                                  </div>
                                )}
                              </div>
                            );
                          })()}
                        </TD>
                        <TD className="hidden whitespace-nowrap lg:table-cell">
                          <span className="inline-block max-w-[160px] break-all font-mono text-caption text-ink-700" title={r.verificationToken}>{r.verificationToken}</span>
                        </TD>
                        <TD className="whitespace-nowrap">{renderRowActions(r)}</TD>
                      </TR>
                    ))}
                  </TBody>
                </Table>
              </TableWrap>
            </div>
          </>
        )}

        {/* Pagination */}
        <div className="flex flex-col gap-4 px-1 py-1 text-body-sm text-ink-500 sm:flex-row sm:items-center sm:justify-between">
          <div>
            {data ? `${data.pageSize * (data.page - 1) + (rows.length ? 1 : 0)}–${data.pageSize * (data.page - 1) + rows.length} of ${data.total}` : loadedOnceRef.current ? '0 results' : ''}
          </div>
          <div className="flex items-center gap-2">
            <Button size="sm" variant="secondary" onClick={() => setPage(currentPage - 1)} disabled={currentPage <= 1 || !data}>Prev</Button>
            <span className="min-w-[4rem] text-center font-medium text-ink-900">Page {currentPage} of {totalPages}</span>
            <Button size="sm" variant="secondary" onClick={() => setPage(currentPage + 1)} disabled={currentPage >= totalPages || !data}>Next</Button>
          </div>
        </div>
      </div>

      {/* Advanced filters — mobile / tablet drawer (same field set as desktop). */}
      <Drawer
        isOpen={filtersOpen}
        onClose={() => setFiltersOpen(false)}
        title="Filters"
        description="Narrow the receipt list. Results update when you apply."
        side="right"
        size="md"
        footer={
          <>
            <Button variant="ghost" onClick={resetAll}>Reset all</Button>
            <Button onClick={() => setFiltersOpen(false)}>Apply</Button>
          </>
        }
      >
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          {advancedFilterFields}
        </div>
      </Drawer>
    </PortalShell>
  );
};

export default ReceiptsPage;
