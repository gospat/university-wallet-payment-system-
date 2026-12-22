import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import PortalShell from '../../components/PortalShell';
import api, { navCounters, NavCounters } from '../../services/api';
import { useAuth } from '../../context/AuthContext';
import { getAccessToken } from '../../utils/tokenStore';
import { Download, ExternalLink, Search, RefreshCw } from 'lucide-react';
import {
  Alert,
  Badge,
  Button,
  Card,
  EmptyState,
  Field,
  Input,
  PageHeader,
  Select,
  Table,
  TableSkeleton,
  TableWrap,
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
  qrCodeData?: string | null;
  invoice?: { id: number; invoiceNumber: string; dueDate?: string; session?: string; semester?: string; fee?: { id: number; name: string; feeCode?: string } | null } | null;
  transaction?: { reference: string; paystackChannel?: string | null; gateway?: string; type?: string } | null;
};

type ListResp = { items: ReceiptRow[]; total: number; page: number; pageSize: number; totalPages: number };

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

const MyReceipts: React.FC<{ brand: string; userText: string; onLogout: () => void; goBack: () => void; dashboardTo: string }> = ({ brand, userText, onLogout, goBack, dashboardTo }) => {
  const { user } = useAuth();
  void user;
  void goBack;
  void dashboardTo;
  const [navCounts, setNavCounts] = useState<NavCounters>({});
  const baseEndpoint = '/students/receipts';
  const activePath = '/student/receipts';

  useEffect(() => {
    setErrorMsg('');
  }, []);

  useEffect(() => { void navCounters().then(setNavCounts); }, []);

  const defaultQuery = useMemo(() => ({
    page: '1', pageSize: '25',
    q: '', isVoided: '', dateFrom: '', dateTo: '',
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
    const downloadEndpoint = `${api.defaults.baseURL || '/api/v1'}/students/receipts/${receiptId}/download`;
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

  const openPublicVerify = (verificationToken: string) => {
    const pubUrl = `${window.location.origin}/public/verify-receipt/${encodeURIComponent(verificationToken)}`;
    window.open(pubUrl, '_blank', 'noopener,noreferrer');
  };

  const statusBadge = (isVoided: boolean) =>
    isVoided ? <Badge tone="danger">Voided</Badge> : <Badge tone="success">Active</Badge>;

  const rangeText = data
    ? `${data.pageSize * (data.page - 1) + (rows.length ? 1 : 0)}–${data.pageSize * (data.page - 1) + rows.length} of ${data.total}`
    : loadedOnceRef.current ? '0 results' : '';

  return (
    <PortalShell brand={brand} userText={userText} role="STUDENT" onLogout={onLogout} activePath={activePath} navCounters={navCounts}>
      <div className="w-full space-y-6">
        <PageHeader
          title="My Receipts"
          description="View, download and verify official receipts for your completed fee payments."
        />

        {errorMsg && (
          <Alert
            tone="danger"
            title="Could not load receipts"
            action={
              <Button variant="ghost" size="sm" onClick={() => setErrorMsg('')}>
                Dismiss
              </Button>
            }
          >
            {errorMsg}
          </Alert>
        )}

        <Card>
          <div className="space-y-4 p-5">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-5">
              <Field label="Search" className="md:col-span-2">
                <Input
                  type="text"
                  placeholder="Search receipt #, invoice, fee name..."
                  value={query.q}
                  onChange={(e) => setQuery({ ...query, q: e.target.value, page: '1' })}
                  leadingIcon={<Search className="h-4 w-4" />}
                />
              </Field>
              <Field label="Status">
                <Select value={query.isVoided} onChange={(e) => setQuery({ ...query, isVoided: e.target.value, page: '1' })}>
                  {VOIDED_OPTIONS.map((o) => <option key={o.v} value={o.v}>{o.l}</option>)}
                </Select>
              </Field>
              <Field label="Date From">
                <Input type="date" value={query.dateFrom} onChange={(e) => setQuery({ ...query, dateFrom: e.target.value, page: '1' })} />
              </Field>
              <Field label="Date To">
                <Input type="date" value={query.dateTo} onChange={(e) => setQuery({ ...query, dateTo: e.target.value, page: '1' })} />
              </Field>
            </div>
            <div className="flex flex-col gap-4 border-t border-line-100 pt-4 sm:flex-row sm:items-end sm:justify-between">
              <Field label="Page Size" className="w-full sm:max-w-[8rem]">
                <Select value={query.pageSize} onChange={(e) => setQuery({ ...query, pageSize: e.target.value, page: '1' })}>
                  {[10, 25, 50, 100].map((n) => <option key={n} value={String(n)}>{n}</option>)}
                </Select>
              </Field>
              <div className="flex gap-2">
                <Button variant="secondary" onClick={() => setQuery(defaultQuery)}>
                  Reset
                </Button>
                <Button variant="tertiary" onClick={() => loadData()} leadingIcon={<RefreshCw className="h-4 w-4" />}>
                  Refresh
                </Button>
              </div>
            </div>
          </div>
        </Card>

        {/* Desktop table */}
        <TableWrap className="hidden md:block">
          <Table>
            <THead>
              <TR>
                {[
                  'Receipt #', 'Invoice / Fee', 'Session', 'Amount Paid', 'Paid At',
                  'Status', 'Channel', 'Verification Token', 'Actions',
                ].map((h) => (
                  <TH key={h}>{h}</TH>
                ))}
              </TR>
            </THead>
            <TBody>
              {loading && !loadedOnceRef.current ? (
                <TR><TD colSpan={9}><TableSkeleton rows={6} cols={5} /></TD></TR>
              ) : rows.length === 0 ? (
                <TR><TD colSpan={9}><EmptyState title="No receipts yet" description="Complete a fee payment to generate a receipt." /></TD></TR>
              ) : rows.map((r) => (
                <TR key={r.id}>
                  <TD>
                    <div className="font-mono text-body-sm font-semibold text-ink-900">{r.receiptNumber}</div>
                    <div className="text-caption text-ink-400">#{r.id}</div>
                  </TD>
                  <TD>
                    <div className="font-mono text-body-sm text-ink-900">{r.invoice?.invoiceNumber || '—'}</div>
                    <div className="text-caption text-ink-500">{r.invoice?.fee?.name || '—'}</div>
                    {r.invoice?.fee?.feeCode && <div className="text-caption text-ink-400">{r.invoice.fee.feeCode}</div>}
                  </TD>
                  <TD className="whitespace-nowrap text-body-sm text-ink-700">{r.invoice?.session || '—'}</TD>
                  <TD className="whitespace-nowrap font-semibold text-ink-900">{fmtNGN(r.paidAmount)}</TD>
                  <TD className="whitespace-nowrap text-body-sm text-ink-600">{fmtDate(r.paidAt)}</TD>
                  <TD className="whitespace-nowrap">{statusBadge(r.isVoided)}</TD>
                  <TD className="whitespace-nowrap text-body-sm text-ink-700">{r.paymentChannel || r.transaction?.paystackChannel || '—'}</TD>
                  <TD className="whitespace-nowrap">
                    <span className="inline-block max-w-[180px] break-all font-mono text-caption text-ink-700" title={r.verificationToken}>{r.verificationToken}</span>
                  </TD>
                  <TD className="whitespace-nowrap">
                    <div className="flex flex-col items-start gap-1">
                      <Button variant="link" size="sm" onClick={() => downloadReceipt(r.id)} leadingIcon={<Download className="h-3.5 w-3.5" />}>
                        Download PDF
                      </Button>
                      <Button variant="link" size="sm" onClick={() => openPublicVerify(r.verificationToken)} leadingIcon={<ExternalLink className="h-3.5 w-3.5" />}>
                        Share Verify Link
                      </Button>
                    </div>
                  </TD>
                </TR>
              ))}
            </TBody>
          </Table>
        </TableWrap>

        {/* Mobile cards */}
        <div className="space-y-3 md:hidden">
          {loading && !loadedOnceRef.current ? (
            <Card><TableSkeleton rows={4} cols={3} /></Card>
          ) : rows.length === 0 ? (
            <Card><EmptyState title="No receipts yet" description="Complete a fee payment to generate a receipt." /></Card>
          ) : rows.map((r) => (
            <Card key={r.id} className="p-4">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="font-mono text-body-sm font-semibold text-ink-900">{r.receiptNumber}</p>
                  <p className="text-caption text-ink-400">#{r.id}</p>
                </div>
                {statusBadge(r.isVoided)}
              </div>
              <dl className="mt-3 space-y-2 border-t border-line-100 pt-3">
                {[
                  ['Invoice', r.invoice?.invoiceNumber || '—'],
                  ['Fee', r.invoice?.fee?.name || '—'],
                  ['Session', r.invoice?.session || '—'],
                  ['Amount Paid', fmtNGN(r.paidAmount)],
                  ['Paid At', fmtDate(r.paidAt)],
                  ['Channel', r.paymentChannel || r.transaction?.paystackChannel || '—'],
                ].map(([label, value]) => (
                  <div key={label} className="flex items-center justify-between gap-4">
                    <dt className="text-body-sm text-ink-500">{label}</dt>
                    <dd className="break-all text-right text-body-sm font-medium text-ink-900">{value}</dd>
                  </div>
                ))}
              </dl>
              <div className="mt-3 flex flex-col gap-2 border-t border-line-100 pt-3">
                <Button variant="secondary" size="sm" fullWidth onClick={() => downloadReceipt(r.id)} leadingIcon={<Download className="h-4 w-4" />}>
                  Download PDF
                </Button>
                <Button variant="ghost" size="sm" fullWidth onClick={() => openPublicVerify(r.verificationToken)} leadingIcon={<ExternalLink className="h-4 w-4" />}>
                  Share Verify Link
                </Button>
              </div>
            </Card>
          ))}
        </div>

        {/* Pagination */}
        <div className="flex flex-col gap-3 text-body-sm text-ink-600 sm:flex-row sm:items-center sm:justify-between">
          <div>{rangeText}</div>
          <div className="flex items-center gap-2">
            <Button variant="secondary" size="sm" onClick={() => setPage(currentPage - 1)} disabled={currentPage <= 1 || !data}>
              Prev
            </Button>
            <span className="min-w-[6rem] text-center font-medium text-ink-900">Page {currentPage} of {totalPages}</span>
            <Button variant="secondary" size="sm" onClick={() => setPage(currentPage + 1)} disabled={currentPage >= totalPages || !data}>
              Next
            </Button>
          </div>
        </div>
      </div>
    </PortalShell>
  );
};

export default MyReceipts;
