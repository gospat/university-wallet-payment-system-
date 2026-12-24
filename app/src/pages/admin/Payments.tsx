import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { CreditCard, Download, RefreshCw, Search, SlidersHorizontal, X } from 'lucide-react';
import PortalShell from '../../components/PortalShell';
import Modal from '../../components/Modal';
import TxnDetailsDrawer from '../../components/TxnDetailsDrawer';
import api, { navCounters, NavCounters } from '../../services/api';
import { useAuth } from '../../context/AuthContext';
import { getAccessToken } from '../../utils/tokenStore';
import { statusLabels } from '../../i18n/en';
import {
  cancelTransaction as cancelTransactionApi,
  CANCEL_TRANSACTION_REASONS,
  type CancelTransactionReasonKey,
} from '../../services/adminFees';
import {
  Alert,
  Badge,
  Button,
  Card,
  CardBody,
  CardHeader,
  CardTitle,
  Drawer,
  DropdownMenu,
  EmptyState,
  ErrorState,
  Field as FormField,
  Input,
  PageHeader,
  Select,
  StatusBadge,
  Table,
  TableSkeleton,
  TableWrap,
  TBody,
  TD,
  Textarea,
  TH,
  THead,
  TR,
  useToast,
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

const STATUS_OPTIONS = ['PENDING', 'SUCCESS', 'FAILED', 'REVERSED'] as const;
const GATEWAY_OPTIONS = ['PAYSTACK', 'ALATPAY'] as const;

const StatusPill: React.FC<{ status: string }> = ({ status }) => (
  <StatusBadge status={status} label={(statusLabels as Record<string, string>)[status] ?? status} />
);

const gatewayLabel = (g?: string | null): string => {
  const key = g || 'UNKNOWN';
  return key === 'PAYSTACK' ? 'Paystack' : key === 'ALATPAY' ? 'ALATPay' : key;
};

const GatewayPill: React.FC<{ gateway?: string | null }> = ({ gateway }) => {
  const g = gateway || 'UNKNOWN';
  const tone = g === 'PAYSTACK' ? ('brand' as const) : g === 'ALATPAY' ? ('info' as const) : ('neutral' as const);
  return <Badge tone={tone}>{gatewayLabel(g)}</Badge>;
};

type PaymentRow = {
  id: number;
  reference: string;
  paystackReference?: string | null;
  alatpayReference?: string | null;
  amount: number | string;
  status: string;
  gateway: string;
  paystackChannel?: string | null;
  type: string;
  description?: string | null;
  createdAt: string;
  updatedAt?: string;
  user?: { id: number; firstName: string; lastName: string; email: string; matricNumber?: string | null } | null;
  invoice?: { id: number; invoiceNumber: string; fee?: { id: number; name: string; feeCode?: string } | null } | null;
  receipts?: { id: number; receiptNumber: string; verificationToken?: string; isVoided?: boolean }[];
};

type ListResp = { items: PaymentRow[]; total: number; page: number; pageSize: number; totalPages: number };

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

type VerifyTxDetail = {
  id: number;
  reference: string;
  status: string;
  gateway: string;
  amount: number | string;
  expectedAmount: number | string;
  description?: string | null;
  type?: string | null;
  createdAt: string;
  updatedAt?: string;
  paystackReference?: string | null;
  paystackChannel?: string | null;
  alatpayReference?: string | null;
  alatpayOrderReference?: string | null;
  alatpayInitPaymentReference?: string | null;
  alatpayFinalTransactionId?: string | null;
  alatpayCheckoutUrl?: string | null;
  alatpaySessionId?: string | null;
  underpaidReason?: string | null;
  userId?: number | null;
  invoiceId?: number | null;
  user?: { id: number; firstName: string; lastName: string; email: string; matricNumber?: string | null } | null;
  invoice?: { id: number; invoiceNumber: string; amountDue: number | string; amountPaid: number | string; status: string; fee?: { id: number; name: string; feeCode?: string } | null } | null;
  receipts?: { id: number; receiptNumber: string; verificationToken?: string; isVoided?: boolean; generatedAt?: string }[];
};

type VerifyResult = {
  verified: boolean;
  bellsStatus: string;
  providerStatus: string | null;
  provider: string;
  amountExpected: number | string;
  amountConfirmed: number | string;
  providerTransactionId: string | null;
  verifiedAt: string;
  reason?: string | null;
  alreadyVerified?: boolean;
  receipt?: any;
  generalLedger?: any;
  message?: string;
};

const DetailRow: React.FC<{ label: string; value?: React.ReactNode }> = ({ label, value }) => (
  <div className="flex flex-col gap-1 border-b border-line-100 py-1.5 last:border-0 sm:flex-row sm:items-start sm:gap-3">
    <span className="w-44 shrink-0 text-label uppercase tracking-wide text-ink-500">{label}</span>
    <span className="break-all font-mono text-body-sm text-ink-900">{value ?? '—'}</span>
  </div>
);

const VerifyPaymentWorkspace: React.FC<{ baseEndpoint: string }> = ({ baseEndpoint }) => {
  const [lookupField, setLookupField] = useState<'reference' | 'transactionId' | 'paystackRef' | 'alatpayFinalTxId'>('reference');
  const [lookupValue, setLookupValue] = useState('');
  const [txDetail, setTxDetail] = useState<VerifyTxDetail | null>(null);
  const [glDetail, setGlDetail] = useState<any>(null);
  const [alatpayFinalTxIdValid, setAlatpayFinalTxIdValid] = useState(false);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [verifyLoading, setVerifyLoading] = useState(false);
  const [verifyResult, setVerifyResult] = useState<VerifyResult | null>(null);

  const doLookup = async () => {
    const value = lookupValue.trim();
    if (!value) { setErrorMsg('Enter a value to look up.'); return; }
    setLoading(true); setErrorMsg(''); setTxDetail(null); setGlDetail(null); setVerifyResult(null);
    try {
      const typeMap: Record<string, string> = {
        reference: 'reference',
        transactionId: 'transactionId',
        paystackRef: 'paystackReference',
        alatpayFinalTxId: 'alatpayFinalTransactionId',
      };
      const type = typeMap[lookupField];
      const q = new URLSearchParams();
      q.set('type', type);
      q.set('value', value);
      const resp = await api.get<{ status: string; data: { transaction: VerifyTxDetail; generalLedger: any; alatpayFinalTxIdValid: boolean; webhookEvidence: any; settlementEvidence: any } }>(`${baseEndpoint}/lookup?${q.toString()}`);
      if (resp.data?.status === 'success') {
        setTxDetail(resp.data.data.transaction);
        setGlDetail(resp.data.data.generalLedger);
        setAlatpayFinalTxIdValid(resp.data.data.alatpayFinalTxIdValid);
      } else {
        setErrorMsg('Transaction not found.');
      }
    } catch (e: any) {
      if (e?.response?.status === 404) setErrorMsg('Transaction not found.');
      else setErrorMsg(e?.response?.data?.message || e?.message || 'Lookup failed.');
    } finally {
      setLoading(false);
    }
  };

  const doVerify = async () => {
    if (!txDetail) return;
    setVerifyLoading(true); setVerifyResult(null); setErrorMsg('');
    try {
      const resp = await api.post<{ status: string; data: VerifyResult }>(`${baseEndpoint}/${txDetail.id}/verify`);
      const data = resp.data?.data;
      if (data) setVerifyResult(data);
      // Refresh transaction detail after verification
      const detailResp = await api.get<{ status: string; data: { transaction: VerifyTxDetail; generalLedger: any; alatpayFinalTxIdValid: boolean } }>(`${baseEndpoint}/${txDetail.id}`);
      if (detailResp.data?.status === 'success') {
        setTxDetail(detailResp.data.data.transaction);
        setGlDetail(detailResp.data.data.generalLedger);
        setAlatpayFinalTxIdValid(detailResp.data.data.alatpayFinalTxIdValid);
      }
    } catch (e: any) {
      setErrorMsg(e?.response?.data?.message || e?.message || 'Verification request failed.');
    } finally {
      setVerifyLoading(false);
    }
  };

  const resultKind = (() => {
    if (!verifyResult) return null;
    if (verifyResult.alreadyVerified) return 'already';
    if (verifyResult.verified && verifyResult.bellsStatus === 'SUCCESS') return 'success';
    if (verifyResult.bellsStatus === 'FAILED') return 'failed';
    if (verifyResult.provider === 'ALATPAY' && !alatpayFinalTxIdValid && !verifyResult.verified) return 'unable';
    if (verifyResult.reason === 'PROVIDER_TRANSPORT_ERROR') return 'unavailable';
    return 'pending';
  })();

  const resultTone: Record<string, 'success' | 'info' | 'warning' | 'danger'> = {
    success: 'success',
    already: 'info',
    pending: 'warning',
    unable: 'warning',
    unavailable: 'danger',
    failed: 'danger',
  };

  const canVerify = txDetail && (
    txDetail.gateway === 'PAYSTACK'
      ? !!txDetail.paystackReference
      : txDetail.gateway === 'ALATPAY'
        ? !!txDetail.alatpayFinalTransactionId && alatpayFinalTxIdValid
        : false
  );

  return (
    <div className="w-full space-y-6">
      <PageHeader
        title="Verify Payment"
        description="Verification is authoritative and idempotent."
      />

      <Card>
        <CardBody className="space-y-4">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <FormField label="Lookup by" htmlFor="verify-lookup-field">
              <Select id="verify-lookup-field" value={lookupField} onChange={(e) => setLookupField(e.target.value as any)}>
                <option value="reference">Bells Payment Reference</option>
                <option value="transactionId">Transaction ID</option>
                <option value="paystackRef">Paystack Reference</option>
                <option value="alatpayFinalTxId">ALATPay Final Transaction UUID</option>
              </Select>
            </FormField>
            <FormField label="Value" htmlFor="verify-lookup-value" className="sm:col-span-2">
              <Input
                id="verify-lookup-value"
                type="text"
                placeholder={lookupField === 'reference' ? 'PAY-20261010-WKCLUP' : lookupField === 'transactionId' ? '12345' : lookupField === 'paystackRef' ? 'Paystack reference' : 'ALATPay final UUID v4'}
                value={lookupValue}
                onChange={(e) => setLookupValue(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') doLookup(); }}
              />
            </FormField>
          </div>
          <div className="flex gap-3">
            <Button onClick={doLookup} loading={loading}>
              {loading ? 'Looking up…' : 'Look Up Transaction'}
            </Button>
          </div>
          {errorMsg && <Alert tone="danger">{errorMsg}</Alert>}
        </CardBody>
      </Card>

      {txDetail && (
        <>
          <Card>
            <CardHeader>
              <CardTitle>Transaction Details</CardTitle>
              <div className="flex items-center gap-2">
                <StatusPill status={txDetail.status} />
                <GatewayPill gateway={txDetail.gateway} />
              </div>
            </CardHeader>
            <CardBody className="space-y-0">
              <DetailRow label="Transaction ID" value={String(txDetail.id)} />
              <DetailRow label="Bells Payment Reference" value={txDetail.reference} />
              <DetailRow label="Student Name" value={txDetail.user ? `${txDetail.user.firstName} ${txDetail.user.lastName}` : '—'} />
              <DetailRow label="Matric Number" value={txDetail.user?.matricNumber} />
              <DetailRow label="Invoice Number" value={txDetail.invoice?.invoiceNumber} />
              <DetailRow label="Fee" value={txDetail.invoice?.fee?.name} />
              <DetailRow label="Gateway" value={txDetail.gateway} />
              <DetailRow label="Transaction Status" value={txDetail.status} />
              <DetailRow label="Expected Amount" value={fmtNGN(txDetail.expectedAmount)} />
              <DetailRow label="Amount Received" value={fmtNGN(txDetail.amount)} />
              <DetailRow label="Created" value={fmtDate(txDetail.createdAt)} />
              <DetailRow label="Updated" value={fmtDate(txDetail.updatedAt)} />
            </CardBody>
          </Card>

          <Card>
            <CardHeader><CardTitle>Provider Identifiers</CardTitle></CardHeader>
            <CardBody className="space-y-0">
              {txDetail.gateway === 'PAYSTACK' && (
                <DetailRow label="Paystack Reference" value={txDetail.paystackReference} />
              )}
              {txDetail.gateway === 'ALATPAY' && (
                <>
                  <DetailRow label="ALATPay Order Reference" value={txDetail.alatpayOrderReference} />
                  <DetailRow label="ALATPay Init Reference" value={txDetail.alatpayInitPaymentReference} />
                  <DetailRow
                    label="ALATPay Final Transaction UUID"
                    value={
                      txDetail.alatpayFinalTransactionId ? (
                        <span className={alatpayFinalTxIdValid ? 'text-success' : 'text-danger'}>
                          {txDetail.alatpayFinalTransactionId}
                          {' '}
                          <span className="text-caption">({alatpayFinalTxIdValid ? 'valid UUID v4' : 'NOT a valid UUID — cannot verify'})</span>
                        </span>
                      ) : (
                        <span className="text-warning">Not captured</span>
                      )
                    }
                  />
                </>
              )}
            </CardBody>
          </Card>

          <Card>
            <CardHeader><CardTitle>Financial Evidence</CardTitle></CardHeader>
            <CardBody className="space-y-0">
              <DetailRow
                label="Receipt"
                value={txDetail.receipts && txDetail.receipts.length > 0 ? (
                  <span className="text-success">{txDetail.receipts[0].receiptNumber} (voided: {String(txDetail.receipts[0].isVoided)})</span>
                ) : <span className="text-ink-400">None</span>}
              />
              <DetailRow
                label="General Ledger"
                value={glDetail ? (
                  <span className="text-success">{glDetail.entryType} — {fmtNGN(glDetail.amount)}</span>
                ) : <span className="text-ink-400">No posting</span>}
              />
              <DetailRow label="Underpaid Reason" value={txDetail.underpaidReason} />
            </CardBody>
          </Card>

          <Card>
            <CardBody className="space-y-4">
              <CardTitle>Provider Verification</CardTitle>
              {txDetail.gateway === 'ALATPAY' && !alatpayFinalTxIdValid && (
                <Alert tone="warning">
                  Provider verification unavailable because the final ALATPay transaction identifier was not captured.
                  The payment remains unresolved. Check webhook/reconciliation evidence or use the authorized
                  cancellation/reconciliation workflow.
                </Alert>
              )}
              <div className="flex gap-3">
                <Button onClick={doVerify} disabled={!canVerify || verifyLoading} loading={verifyLoading}>
                  {verifyLoading ? 'Checking provider…' : 'Check Provider Status'}
                </Button>
              </div>

              {verifyResult && (
                <Alert
                  tone={resultTone[resultKind ?? 'pending']}
                  title={
                    <>
                      {resultKind === 'success' && 'SUCCESS — Payment confirmed by provider.'}
                      {resultKind === 'already' && 'Already verified and financially posted.'}
                      {resultKind === 'pending' && 'PENDING — Provider has not confirmed a final payment result.'}
                      {resultKind === 'unable' && 'UNABLE TO VERIFY — Final provider transaction ID is unavailable. No financial status was changed.'}
                      {resultKind === 'unavailable' && 'PROVIDER UNAVAILABLE — Provider verification could not be completed. No financial status was changed.'}
                      {resultKind === 'failed' && 'FAILED — Authoritative terminal provider failure.'}
                    </>
                  }
                >
                  <div className="space-y-3">
                    {verifyResult.message && <p>{verifyResult.message}</p>}
                    <div className="grid grid-cols-1 gap-x-6 gap-y-1 sm:grid-cols-2">
                      <DetailRow label="Provider" value={verifyResult.provider} />
                      <DetailRow label="Provider Status" value={verifyResult.providerStatus} />
                      <DetailRow label="Bells Status" value={verifyResult.bellsStatus} />
                      <DetailRow label="Amount Expected" value={fmtNGN(verifyResult.amountExpected)} />
                      <DetailRow label="Amount Confirmed" value={fmtNGN(verifyResult.amountConfirmed)} />
                      <DetailRow label="Provider Transaction ID" value={verifyResult.providerTransactionId} />
                      <DetailRow label="Verification Time" value={fmtDate(verifyResult.verifiedAt)} />
                    </div>
                  </div>
                </Alert>
              )}
            </CardBody>
          </Card>
        </>
      )}
    </div>
  );
};

const PaymentsPage: React.FC<{ role: 'ADMIN' | 'BURSARY'; brand: string; userText: string; onLogout: () => void; goBack: () => void; dashboardTo: string }> = ({ role, brand, userText, onLogout, goBack, dashboardTo }) => {
  const { user } = useAuth();
  const toast = useToast();
  const [searchParams] = useSearchParams();
  const viewMode = searchParams.get('view') ?? 'list';
  const isVerifyView = viewMode === 'verify';
  void goBack;
  void dashboardTo;
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [detailTx, setDetailTx] = useState<PaymentRow | null>(null);
  const [navCounts, setNavCounts] = useState<NavCounters>({});
  const baseEndpoint = role === 'ADMIN' ? '/admin/payments' : '/bursary/payments';
  const activePath = `/${role.toLowerCase()}/payments${searchParams.toString() ? `?${searchParams.toString()}` : ''}`;

  useEffect(() => {
    setErrorMsg('');
  }, []);

  useEffect(() => { void navCounters().then(setNavCounts); }, []);

  const defaultQuery = useMemo(() => ({
    page: '1', pageSize: '25', sort: 'createdAt', order: 'desc',
    q: '', status: '', gateway: '', dateFrom: '', dateTo: '',
    studentId: '', feeId: '', invoiceId: '',
  }), []);

  const [query, setQueryState] = useState<Record<string, string>>(defaultQuery);
  const setQuery = useCallback((q: Record<string, string>) => {
    setQueryState(q);
  }, []);
  const [data, setData] = useState<ListResp | null>(null);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string>('');
  const loadedOnceRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);
  const [cancelDialogOpen, setCancelDialogOpen] = useState(false);
  const [cancelTarget, setCancelTarget] = useState<any | null>(null);
  const [cancelReason, setCancelReason] = useState<CancelTransactionReasonKey | ''>('');
  const [cancelWritten, setCancelWritten] = useState<string>('');
  const [cancelEvidence, setCancelEvidence] = useState<string>('');
  const [cancelOverride, setCancelOverride] = useState(false);
  const [cancelLoading, setCancelLoading] = useState(false);
  const [cancelError, setCancelError] = useState<string>('');

  const STRICT_SUPPORT_TICKET_REGEX = /^(SUPPORT-[0-9]{5,}|[A-Z]{2,}-TKT-[0-9]{4,}|REC-[A-Z0-9]{6,})$/;

  const canCancelTransaction = (t: any): { ok: boolean; why?: string } => {
    if (!t) return { ok: false, why: 'Missing row' };
    const status = String(t.status ?? '');
    const ineligible = new Set(['SUCCESS', 'REVERSED', 'CANCELLED']);
    if (ineligible.has(status)) {
      return { ok: false, why: `Status ${status} cannot be cancelled (only pending/processing/failed/unpaid attempts are eligible).` };
    }
    const receipts = Array.isArray(t.receipts) ? t.receipts.length : 0;
    if (receipts > 0) return { ok: false, why: `Receipted (${receipts}) transactions must use reversal workflow, not cancellation.` };
    const invoicePaid = Number(t.invoice?.amountPaid ?? 0);
    const txAmount = Number(t.amount ?? 0);
    if (invoicePaid > 0 && txAmount > 0) {
      return { ok: false, why: 'Invoice already has amountPaid and this attempt already has an amount posted.' };
    }
    return { ok: true };
  };

  const openCancelDialog = (t: any) => {
    setCancelTarget(t);
    setCancelReason('');
    setCancelWritten('');
    setCancelEvidence('');
    setCancelOverride(false);
    setCancelError('');
    setCancelDialogOpen(true);
  };
  const closeCancelDialog = () => {
    setCancelDialogOpen(false);
    setCancelTarget(null);
  };
  const doCancelTransaction = async () => {
    if (!cancelTarget) return;
    if (!cancelReason) { setCancelError('Cancellation reason is required.'); return; }
    if (cancelReason === 'OTHER' && (cancelWritten.trim().length < 1)) {
      setCancelError('Written explanation is required when reason is Other.'); return;
    }
    if (cancelOverride && role !== 'ADMIN') {
      setCancelError('Manual Support Override is only available to ADMIN role.'); return;
    }
    if (cancelOverride && !STRICT_SUPPORT_TICKET_REGEX.test(cancelEvidence.trim())) {
      setCancelError('Manual Support Override requires a valid support reference (e.g. SUPPORT-12345, AB-TKT-1234, REC-ABC123).'); return;
    }
    setCancelLoading(true); setCancelError('');
    try {
      const ref = cancelTarget.reference;
      await cancelTransactionApi(
        Number(cancelTarget.id),
        {
          reason: cancelReason,
          writtenExplanation: cancelWritten || null,
          evidenceReference: cancelEvidence || null,
          evidenceOverride: cancelOverride ? 'MANUAL_SUPPORT_OVERRIDE' : undefined,
        },
        { role: role === 'ADMIN' ? 'admin' : 'bursary' }
      );
      closeCancelDialog();
      await loadData();
      toast.success(
        'Payment attempt cancelled',
        ref ? `Reference ${ref} was marked CANCELLED for audit.` : 'The payment attempt was marked CANCELLED for audit.'
      );
    } catch (err: any) {
      const msg = err?.response?.data?.message || err?.message || String(err) || 'Cancellation failed.';
      setCancelError(msg.slice(0, 600));
    } finally {
      setCancelLoading(false);
    }
  };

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
      setErrorMsg(e?.message || 'Failed to load payments');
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
    const downloadEndpoint = role === 'ADMIN'
      ? `${(api.defaults.baseURL || '/api/v1')}/admin/receipts/${receiptId}/download`
      : `${(api.defaults.baseURL || '/api/v1')}/bursary/receipts/${receiptId}/download`;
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

  // ---- list-view presentation helpers (presentation only; no logic change) --
  const SORT_PRESETS = [
    { id: 'createdAt-desc', label: 'Newest first', sort: 'createdAt', order: 'desc' },
    { id: 'createdAt-asc', label: 'Oldest first', sort: 'createdAt', order: 'asc' },
    { id: 'amount-desc', label: 'Amount (high to low)', sort: 'amount', order: 'desc' },
    { id: 'amount-asc', label: 'Amount (low to high)', sort: 'amount', order: 'asc' },
    { id: 'status-asc', label: 'Status (A to Z)', sort: 'status', order: 'asc' },
    { id: 'status-desc', label: 'Status (Z to A)', sort: 'status', order: 'desc' },
  ];

  const activeFilterChips = useMemo(() => {
    const chips: { key: string; label: string; value: string }[] = [];
    if (query.status) {
      chips.push({ key: 'status', label: 'Status', value: (statusLabels as Record<string, string>)[query.status] ?? query.status });
    }
    if (query.gateway) chips.push({ key: 'gateway', label: 'Gateway', value: gatewayLabel(query.gateway) });
    if (query.dateFrom) chips.push({ key: 'dateFrom', label: 'From', value: query.dateFrom });
    if (query.dateTo) chips.push({ key: 'dateTo', label: 'To', value: query.dateTo });
    return chips;
  }, [query.status, query.gateway, query.dateFrom, query.dateTo]);

  const activeFilterCount = activeFilterChips.length;
  const hasActiveSearchOrFilters = !!query.q.trim() || activeFilterCount > 0;

  const removeFilter = (key: string) => setQuery({ ...query, [key]: '', page: '1' });
  const clearFilters = () => setQuery({ ...query, q: '', status: '', gateway: '', dateFrom: '', dateTo: '', page: '1' });
  const resetAll = () => setQuery({ ...defaultQuery });

  // Advanced filter controls, rendered identically in the desktop filter bar and
  // the mobile/tablet filter drawer so the two never drift apart.
  const advancedFilterFields = (
    <>
      <FormField label="Status">
        <Select value={query.status} onChange={(e) => setQuery({ ...query, status: e.target.value, page: '1' })}>
          <option value="">All</option>
          {STATUS_OPTIONS.map((s) => <option key={s} value={s}>{(statusLabels as Record<string, string>)[s] ?? s}</option>)}
        </Select>
      </FormField>
      <FormField label="Gateway">
        <Select value={query.gateway} onChange={(e) => setQuery({ ...query, gateway: e.target.value, page: '1' })}>
          <option value="">All</option>
          {GATEWAY_OPTIONS.map((s) => <option key={s} value={s}>{gatewayLabel(s)}</option>)}
        </Select>
      </FormField>
      <FormField label="Date From" htmlFor="pay-filter-date-from">
        <Input id="pay-filter-date-from" type="date" value={query.dateFrom} onChange={(e) => setQuery({ ...query, dateFrom: e.target.value, page: '1' })} />
      </FormField>
      <FormField label="Date To" htmlFor="pay-filter-date-to">
        <Input id="pay-filter-date-to" type="date" value={query.dateTo} onChange={(e) => setQuery({ ...query, dateTo: e.target.value, page: '1' })} />
      </FormField>
      <FormField label="Sort By">
        <Select value={query.sort} onChange={(e) => setQuery({ ...query, sort: e.target.value })}>
          <option value="createdAt">Created At</option>
          <option value="amount">Amount</option>
          <option value="status">Status</option>
        </Select>
      </FormField>
      <FormField label="Order">
        <Select value={query.order} onChange={(e) => setQuery({ ...query, order: e.target.value })}>
          <option value="desc">Descending</option>
          <option value="asc">Ascending</option>
        </Select>
      </FormField>
      <FormField label="Page Size">
        <Select value={query.pageSize} onChange={(e) => setQuery({ ...query, pageSize: e.target.value, page: '1' })}>
          {[10, 25, 50, 100].map((n) => <option key={n} value={String(n)}>{n}</option>)}
        </Select>
      </FormField>
    </>
  );

  const renderRowActions = (t: PaymentRow) => {
    const receipt = t.receipts?.[0];
    const c = canCancelTransaction(t);
    return (
      <div className="flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          className="rounded-control px-2 py-1 text-body-sm font-medium text-brand-600 transition-colors duration-[var(--dur-micro)] hover:bg-brand-50"
          onClick={() => setDetailTx(t)}
        >
          View
        </button>
        {receipt && (
          <button
            type="button"
            className="inline-flex items-center gap-1 rounded-control px-2 py-1 text-body-sm font-medium text-brand-600 transition-colors duration-[var(--dur-micro)] hover:bg-brand-50"
            onClick={() => downloadReceipt(receipt.id)}
          >
            <Download className="h-3.5 w-3.5" aria-hidden="true" /> Download PDF
          </button>
        )}
        <button
          type="button"
          className="rounded-control px-2 py-1 text-body-sm font-medium text-danger transition-colors duration-[var(--dur-micro)] hover:bg-danger-soft disabled:cursor-not-allowed disabled:text-ink-400 disabled:hover:bg-transparent"
          disabled={!c.ok}
          title={c.ok ? 'Cancel this payment attempt (manual / audited, no financial posting)' : (c.why ?? '')}
          onClick={() => openCancelDialog(t)}
        >
          Cancel
        </button>
      </div>
    );
  };

  return (
    <PortalShell brand={brand} userText={userText} role={role} onLogout={onLogout} activePath={activePath} navCounters={navCounts} userPermissions={user?.permissions as string[] | undefined} showGlobalSearch userEmail={user?.email}>
      {isVerifyView ? (
        <VerifyPaymentWorkspace baseEndpoint={baseEndpoint} />
      ) : (
      <div className="w-full space-y-6">
        <PageHeader
          title="All Payments"
          description="Search, review and cancel payment attempts across the institution."
          actions={
            <Button
              variant="secondary"
              leadingIcon={<RefreshCw className="h-4 w-4" aria-hidden="true" />}
              loading={loading}
              onClick={() => loadData()}
            >
              Refresh
            </Button>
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

        {/* Directory toolbar — mobile-first: search → compact filter/sort → results. */}
        <Card>
          <CardBody className="space-y-3">
            <FormField label="Search">
              <Input
                type="search"
                leadingIcon={<Search className="h-4 w-4" aria-hidden="true" />}
                placeholder="Search reference, student name, invoice, fee..."
                value={query.q}
                onChange={(e) => setQuery({ ...query, q: e.target.value, page: '1' })}
              />
            </FormField>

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
              title="Could not load payments"
              description={errorMsg}
              action={<Button variant="secondary" onClick={() => loadData()}>Retry</Button>}
            />
          </TableWrap>
        ) : rows.length === 0 ? (
          <TableWrap>
            <EmptyState
              icon={<CreditCard className="h-6 w-6" aria-hidden="true" />}
              title={hasActiveSearchOrFilters ? 'No matching payments' : 'No payments found'}
              description={
                hasActiveSearchOrFilters
                  ? 'Try adjusting your search or filters.'
                  : 'Payments will appear here once payment attempts are recorded.'
              }
              action={hasActiveSearchOrFilters ? <Button variant="secondary" onClick={clearFilters}>Clear filters</Button> : undefined}
            />
          </TableWrap>
        ) : (
          <>
            {/* Mobile result cards */}
            <div className="space-y-3 md:hidden">
              {rows.map((t) => {
                const receipt = t.receipts?.[0];
                const c = canCancelTransaction(t);
                return (
                  <Card key={t.id}>
                    <CardBody className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="truncate font-medium text-ink-900">{t.user ? `${t.user.firstName} ${t.user.lastName}` : '—'}</div>
                        <div className="mt-0.5 break-all font-mono text-body-sm text-ink-500">#{t.id} · {t.reference}</div>
                        <div className="mt-1 text-caption text-ink-500">
                          {t.invoice?.invoiceNumber || '—'}{t.invoice?.fee?.name ? ` · ${t.invoice.fee.name}` : ''}
                        </div>
                        <div className="mt-1 text-body font-semibold tabular-nums text-ink-900">{fmtNGN(t.amount)}</div>
                        <div className="mt-2 flex flex-wrap items-center gap-2">
                          <StatusPill status={t.status} />
                          <GatewayPill gateway={t.gateway} />
                        </div>
                        <div className="mt-1 text-caption text-ink-400">{fmtDate(t.createdAt)}</div>
                      </div>
                      <DropdownMenu
                        trigger={<span aria-hidden="true" className="text-base leading-none">⋯</span>}
                        triggerLabel="Row actions"
                        items={[
                          { id: 'view', label: 'View details', onClick: () => setDetailTx(t) },
                          ...(receipt ? [{ id: 'download', label: 'Download receipt PDF', onClick: () => downloadReceipt(receipt.id) }] : []),
                          { id: 'cancel', label: 'Cancel attempt', danger: true, disabled: !c.ok, onClick: () => openCancelDialog(t) },
                        ]}
                      />
                    </CardBody>
                  </Card>
                );
              })}
            </div>

            {/* Tablet / desktop table — low-priority columns reveal at lg. */}
            <div className="hidden md:block">
              <TableWrap>
                <Table>
                  <THead>
                    <tr>
                      {[
                        { label: 'ID / Reference' },
                        { label: 'Student' },
                        { label: 'Invoice / Fee' },
                        { label: 'Amount' },
                        { label: 'Status' },
                        { label: 'Gateway' },
                        { label: 'Channel', className: 'hidden lg:table-cell' },
                        { label: 'Receipt', className: 'hidden lg:table-cell' },
                        { label: 'Created', className: 'hidden lg:table-cell' },
                        { label: 'Actions' },
                      ].map((h) => <TH key={h.label} className={h.className}>{h.label}</TH>)}
                    </tr>
                  </THead>
                  <TBody>
                    {rows.map((t) => {
                      const receipt = t.receipts?.[0];
                      return (
                        <TR key={t.id}>
                          <TD className="whitespace-nowrap">
                            <div className="font-mono text-caption text-ink-900">#{t.id}</div>
                            <div className="max-w-[180px] break-all font-mono text-caption text-ink-500" title={t.reference}>{t.reference}</div>
                          </TD>
                          <TD className="whitespace-nowrap">
                            <div className="font-medium text-ink-900">{t.user ? `${t.user.firstName} ${t.user.lastName}` : '—'}</div>
                            <div className="text-caption text-ink-500">{t.user?.matricNumber || `#${t.user?.id ?? '—'}`}</div>
                            <div className="max-w-[200px] break-all text-caption text-ink-400">{t.user?.email}</div>
                          </TD>
                          <TD className="whitespace-nowrap">
                            <div className="font-mono text-caption text-ink-900">{t.invoice?.invoiceNumber || '—'}</div>
                            <div className="text-caption text-ink-500">{t.invoice?.fee?.name || '—'}</div>
                            {t.invoice?.fee?.feeCode && <div className="text-caption text-ink-400">{t.invoice.fee.feeCode}</div>}
                          </TD>
                          <TD className="whitespace-nowrap font-semibold tabular-nums text-ink-900">{fmtNGN(t.amount)}</TD>
                          <TD className="whitespace-nowrap"><StatusPill status={t.status} /></TD>
                          <TD className="whitespace-nowrap"><GatewayPill gateway={t.gateway} /></TD>
                          <TD className="hidden whitespace-nowrap text-caption text-ink-700 lg:table-cell">{t.paystackChannel || t.type || '—'}</TD>
                          <TD className="hidden whitespace-nowrap lg:table-cell">
                            {receipt ? (
                              <div>
                                <div className="font-mono text-caption text-ink-900">{receipt.receiptNumber}</div>
                                {receipt.isVoided && <div className="text-caption font-medium text-danger">Voided</div>}
                              </div>
                            ) : <span className="text-caption text-ink-400">—</span>}
                          </TD>
                          <TD className="hidden whitespace-nowrap text-caption text-ink-500 lg:table-cell">{fmtDate(t.createdAt)}</TD>
                          <TD className="whitespace-nowrap">{renderRowActions(t)}</TD>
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
      )}
      <Modal
        isOpen={cancelDialogOpen}
        title={`Cancel Payment Attempt #${cancelTarget?.id ?? ''} ${cancelTarget?.reference ? `(${cancelTarget.reference})` : ''}`}
        size="lg"
        onClose={() => { if (!cancelLoading) closeCancelDialog(); }}
        footer={
          <div className="flex w-full justify-end gap-2">
            <Button variant="secondary" disabled={cancelLoading} onClick={closeCancelDialog}>
              Cancel (close)
            </Button>
            <Button
              variant="destructive"
              loading={cancelLoading}
              disabled={cancelLoading || !cancelTarget || !cancelReason || (cancelReason === 'OTHER' && cancelWritten.trim().length < 1)}
              onClick={doCancelTransaction}
            >
              {cancelLoading ? 'Cancelling…' : 'Confirm Cancel Attempt'}
            </Button>
          </div>
        }
      >
        <div className="space-y-5 text-sm">
          <Alert tone="info">
            Cancellation marks an unpaid attempt as CANCELLED for audit purposes. It does <strong>not</strong> modify the invoice
            balance, generate a receipt, post any General Ledger entry, or trigger settlements. Server-side safety checks are
            the final arbiter.
          </Alert>
          <Alert tone="danger">
            <div className="leading-relaxed">
              <div className="mb-1 font-semibold">Never auto-cancel.</div>
              Never cancel merely because a popup closed, time elapsed, a callback is missing, or you see no final UUID.
              Always verify independently: receipts already issued, settlements posted, General Ledger financial entries,
              webhook evidence, and any provider dashboard reference before cancelling.
            </div>
          </Alert>
          {cancelTarget && (
            <dl className="grid grid-cols-1 gap-x-4 gap-y-3 rounded-control border border-line-200 bg-surface-muted px-4 py-3 text-caption md:grid-cols-2">
              <div>
                <dt className="text-label uppercase tracking-wide text-ink-500">Student</dt>
                <dd className="mt-0.5 font-medium text-ink-900">{cancelTarget.user ? `${cancelTarget.user.firstName} ${cancelTarget.user.lastName}` : '—'}</dd>
              </div>
              <div>
                <dt className="text-label uppercase tracking-wide text-ink-500">Invoice</dt>
                <dd className="mt-0.5 font-medium text-ink-900">{cancelTarget.invoice?.invoiceNumber || '—'}</dd>
              </div>
              <div>
                <dt className="text-label uppercase tracking-wide text-ink-500">Current Status</dt>
                <dd className="mt-0.5"><StatusPill status={cancelTarget.status ?? 'UNKNOWN'} /></dd>
              </div>
              <div>
                <dt className="text-label uppercase tracking-wide text-ink-500">Amount / Expected</dt>
                <dd className="mt-0.5 font-medium tabular-nums text-ink-900">{fmtNGN(cancelTarget.amount ?? 0)} / {fmtNGN(cancelTarget.expectedAmount ?? 0)}</dd>
              </div>
            </dl>
          )}
          <FormField label="Cancellation reason" htmlFor="cancel-reason" required>
            <Select
              id="cancel-reason"
              value={cancelReason}
              onChange={(e) => setCancelReason((e.target.value as CancelTransactionReasonKey) || '')}
            >
              <option value="">— Select reason —</option>
              {CANCEL_TRANSACTION_REASONS.map((r) => (
                <option key={r.key} value={r.key}>{r.label}</option>
              ))}
            </Select>
          </FormField>
          <FormField
            label="Evidence reference"
            htmlFor="cancel-evidence"
            helper="If provider success refs or SUCCESS-like status are present, EVIDENCE & WRITTEN EXPLANATION (≥20 chars) are REQUIRED server-side."
          >
            <Input
              id="cancel-evidence"
              type="text"
              placeholder="provider ticket# / recon ID / email subject / internal ref"
              value={cancelEvidence}
              onChange={(e) => setCancelEvidence(e.target.value ?? '')}
              maxLength={500}
            />
          </FormField>
          <FormField
            label={<>Written explanation {cancelReason === 'OTHER' && <span className="text-danger">*</span>}</>}
            htmlFor="cancel-written"
          >
            <Textarea
              id="cancel-written"
              rows={4}
              maxLength={2000}
              value={cancelWritten}
              onChange={(e) => setCancelWritten(e.target.value ?? '')}
              placeholder="Documented evidence, checks performed, or supporting rationale…"
              className="min-h-[100px] resize-y"
            />
          </FormField>
          {role === 'ADMIN' && (
            <div className="space-y-2 rounded-control border border-warning-line bg-warning-soft px-4 py-3">
              <label htmlFor="cancel-override" className="flex cursor-pointer items-start gap-2">
                <input
                  id="cancel-override"
                  type="checkbox"
                  checked={cancelOverride}
                  onChange={(e) => setCancelOverride(!!e.target.checked)}
                  disabled={cancelLoading}
                  className="mt-0.5 h-4 w-4 rounded border-line-300 accent-warning focus:ring-2 focus:ring-warning/40"
                />
                <span className="text-label font-semibold text-warning">
                  Manual Support Override (MANUAL_SUPPORT_OVERRIDE)
                </span>
              </label>
              <p className="pl-6 text-helper leading-relaxed text-ink-700">
                Exceptional reconciliation only. Requires ADMIN role, VOID_TRANSACTIONS permission, a valid support
                reference (e.g. <code className="font-mono">SUPPORT-12345</code>, <code className="font-mono">AB-TKT-1234</code>,
                <code className="font-mono">REC-ABC123</code>), and a written explanation. Never use for popup-close,
                elapsed time, missing callback, or missing final UUID.
              </p>
            </div>
          )}
          {cancelError && (
            <Alert tone="danger">
              <div className="whitespace-pre-wrap leading-relaxed">{cancelError}</div>
            </Alert>
          )}
        </div>
      </Modal>

      {/* Advanced filters — mobile / tablet drawer (same field set as desktop). */}
      <Drawer
        isOpen={filtersOpen}
        onClose={() => setFiltersOpen(false)}
        title="Filters"
        description="Narrow the payment list. Results update when you apply."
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

      {/* Transaction details — reuses the shared drawer primitive. */}
      <TxnDetailsDrawer
        isOpen={detailTx !== null}
        onClose={() => setDetailTx(null)}
        transaction={detailTx}
        onStatusChanged={() => { void loadData(); }}
      />
    </PortalShell>
  );
};

export default PaymentsPage;
