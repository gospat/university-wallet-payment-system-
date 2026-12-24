import React, { useEffect, useMemo, useState } from 'react';
import { Download, ExternalLink, RefreshCw } from 'lucide-react';
import { i18n } from '../i18n/en';
import studentFeeApi from '../services/studentFees';
import { cn } from '../lib/cn';
import { Alert, Badge, Button, Drawer, StatusBadge } from './ui';

export interface TxnDetailsDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  transaction: any;
  onStatusChanged?: () => void;
}

type ReverifyUi =
  | { kind: 'idle' }
  | { kind: 'loading' }
  | { kind: 'success'; receipt: { id: number; receiptNumber: string; verificationToken?: string | null } | null; invoice: any | null; message?: string }
  | { kind: 'pending'; message?: string }
  | { kind: 'failed'; message?: string }
  | { kind: 'unavailable'; reason?: string | null; message?: string; supportContact?: boolean }
  | { kind: 'cooldown'; cooldownMs: number; message?: string }
  | { kind: 'conflict'; reason?: string | null; message?: string; supportContact?: boolean };

const formatNgn = (n: number | string | null | undefined): string => {
  const v = Number(n ?? 0);
  return new Intl.NumberFormat('en-NG', {
    style: 'currency',
    currency: 'NGN',
    maximumFractionDigits: 2,
  }).format(v);
};

const formatDate = (d: string | Date | null | undefined): string => {
  if (!d) return 'N/A';
  const dt = d instanceof Date ? d : new Date(d);
  if (isNaN(dt.getTime())) return 'N/A';
  return dt.toLocaleDateString('en-NG', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
};

const formatTime = (d: string | Date | null | undefined): string => {
  if (!d) return 'N/A';
  const dt = d instanceof Date ? d : new Date(d);
  if (isNaN(dt.getTime())) return 'N/A';
  return dt.toLocaleTimeString('en-NG', {
    hour: '2-digit',
    minute: '2-digit',
  });
};

const statusLabel = (status: string): string => {
  const labels: Record<string, string> = i18n.statusLabels as any;
  return labels[status] ?? status;
};

const DRAWER_PENDING_REVIEW_THRESHOLD_MINUTES = 60 * 24;
type DrawerPendingPresentation =
  | { override: false }
  | {
      override: true;
      label: string;
      tone: 'sky' | 'amber-light' | 'amber-strong';
    };
const drawerDerivePendingPresentation = (tx: any, nowEpoch = Date.now()): DrawerPendingPresentation => {
  if (!tx) return { override: false };
  const status = String(tx.status ?? 'UNKNOWN').toUpperCase();
  if (status !== 'PENDING') return { override: false };
  const createdAt = Date.parse(String(tx.createdAt ?? tx.transactionDate ?? tx.paidAt ?? tx.updatedAt ?? ''));
  const minutesAge = Number.isFinite(createdAt) ? Math.max(0, Math.floor((nowEpoch - createdAt) / 60000)) : 0;
  const finalTxId = (tx as any).alatpayFinalTransactionId;
  const hasTrustedFinalUuid =
    typeof finalTxId === 'string' &&
    finalTxId.trim().length === 36 &&
    finalTxId.split('-').length === 5;
  if (minutesAge < DRAWER_PENDING_REVIEW_THRESHOLD_MINUTES) {
    return {
      override: true,
      label: 'Awaiting Confirmation',
      tone: 'sky',
    };
  }
  if (!hasTrustedFinalUuid) {
    return {
      override: true,
      label: 'Confirmation Required',
      tone: 'amber-strong',
    };
  }
  return {
    override: true,
    label: 'Pending Review',
    tone: 'amber-light',
  };
};

const DetailRow: React.FC<{ label: string; value: React.ReactNode; mono?: boolean }> = ({ label, value, mono }) => (
  <div className="flex items-start justify-between gap-4 py-3">
    <span className="w-32 shrink-0 text-label uppercase tracking-wider text-ink-500">{label}</span>
    <span className={cn('break-all text-right text-body text-ink-900', mono && 'font-mono')}>{value || 'N/A'}</span>
  </div>
);

const Section: React.FC<{ title: string; children: React.ReactNode }> = ({ title, children }) => (
  <section className="space-y-2">
    <h3 className="text-caption font-semibold uppercase tracking-wider text-ink-400">{title}</h3>
    <div className="divide-y divide-line-100 rounded-control border border-line-100 px-4">{children}</div>
  </section>
);

const TxnDetailsDrawer: React.FC<TxnDetailsDrawerProps> = ({ isOpen, onClose, transaction, onStatusChanged }) => {
  const [reverifyUi, setReverifyUi] = useState<ReverifyUi>({ kind: 'idle' });
  const [cooldownTick, setCooldownTick] = useState<number>(0);
  const [downloadLoading, setDownloadLoading] = useState<boolean>(false);

  useEffect(() => {
    setReverifyUi({ kind: 'idle' });
    setDownloadLoading(false);
    setCooldownTick(0);
  }, [isOpen, transaction?.id]);

  useEffect(() => {
    if (reverifyUi.kind !== 'cooldown') return;
    const endAt = Date.now() + Math.max(1000, Number(reverifyUi.cooldownMs || 0));
    const iv = window.setInterval(() => {
      const remain = Math.max(0, endAt - Date.now());
      setCooldownTick(remain);
      if (remain <= 0) {
        window.clearInterval(iv);
        setReverifyUi({ kind: 'idle' });
      }
    }, 500);
    return () => window.clearInterval(iv);
  }, [reverifyUi.kind, (reverifyUi as any).cooldownMs]);

  // ALL hooks MUST be declared ABOVE any conditional return. Rules-of-Hooks:
  // the closed (!isOpen) return below must not skip any hook that runs on open.
  // Hook list so far (must match every render):
  //   1. useState(reverifyUi)
  //   2. useState(cooldownTick)
  //   3. useState(downloadLoading)
  //   4. useEffect(reset on isOpen/tx change)
  //   5. useEffect(cooldown interval)
  //   6. useMemo(cooldownSecondsLeft)
  // (Escape-to-close and focus trap / scroll lock are provided by the shared
  // Drawer primitive.)
  const cooldownSecondsLeft = useMemo(() => {
    if (reverifyUi.kind !== 'cooldown') return 0;
    return Math.ceil(Math.max(0, cooldownTick) / 1000);
  }, [reverifyUi, cooldownTick]);

  if (!isOpen) return null;

  const tx = transaction || {};
  const createdAt = tx.createdAt || tx.transactionDate || tx.paidAt || tx.date;

  const receiptNumber = tx.receiptNumber || tx.receipt?.receiptNumber || tx.receiptRef || null;
  const receiptId = tx.receiptId || tx.receipt?.id || null;
  const reference = tx.reference || tx.invoiceNumber || 'N/A';
  const paystackReference = tx.paystackReference || tx.paystackRef || tx.gatewayRef || null;
  const channel = tx.paystackChannel || tx.channel || tx.paymentChannel || null;
  const status = String(tx.status || 'UNKNOWN').toUpperCase();
  const isTerminal = ['SUCCESS', 'PAID', 'UNDERPAID', 'OVERPAID', 'REVERSED', 'REFUNDED', 'FAILED', 'CANCELLED'].includes(status);
  const rawAmount = Number(tx.amount ?? 0);
  const expectedAmount = Number(tx.expectedAmount ?? tx.paidAmount ?? 0);
  let amount = rawAmount;
  if (typeof (tx as any).displayAmount === 'number' && !Number.isNaN((tx as any).displayAmount)) {
    amount = (tx as any).displayAmount;
  } else if (amount <= 0 && ['PENDING', 'FAILED'].includes(status) && expectedAmount > 0) {
    amount = expectedAmount;
  }
  const amountIsAttempt =
    amount !== rawAmount && ['PENDING', 'FAILED'].includes(status);
  const isLikelyTransaction =
    typeof (tx as any).gateway === 'string' ||
    typeof (tx as any).channel === 'string' ||
    typeof (tx as any).paymentReference !== 'undefined' ||
    typeof (tx as any).transactionDate !== 'undefined' ||
    typeof (tx as any).paystackReference !== 'undefined' ||
    typeof (tx as any).alatpayFinalTransactionId !== 'undefined';
  const isLikelyInvoice =
    typeof (tx as any).invoiceNumber === 'string' ||
    typeof (tx as any).fee !== 'undefined' ||
    typeof (tx as any).amountDue !== 'undefined' ||
    typeof (tx as any).balance !== 'undefined';
  const txId = Number((tx as any).id ?? (tx as any).transactionId ?? NaN);
  const canShowReverify = !isTerminal && !isLikelyInvoice && isLikelyTransaction && Number.isFinite(txId) && txId > 0;
  const derived = drawerDerivePendingPresentation(tx);

  const handleDownload = async () => {
    const rid = receiptId ?? tx.receipt?.id ?? null;
    if (!rid) return;
    try {
      setDownloadLoading(true);
      await studentFeeApi.downloadReceiptPdf(rid);
    } catch (e: any) {
      setReverifyUi({
        kind: 'unavailable',
        reason: 'receipt_download_failed',
        message: e?.message ?? 'Receipt download failed. Please try again or contact Bursary.',
        supportContact: true,
      });
    } finally {
      setDownloadLoading(false);
    }
  };

  const handleReverify = async () => {
    if (!Number.isFinite(txId) || txId <= 0) return;
    if (reverifyUi.kind === 'loading' || reverifyUi.kind === 'cooldown') return;
    setReverifyUi({ kind: 'loading' });
    try {
      const r: any = await studentFeeApi.reverifyPayment(txId);
      const uiState = String(r?.uiState || 'pending').toLowerCase();
      const reason = String(r?.reason ?? r?.providerResult?.reason ?? '');
      if (uiState === 'success') {
        setReverifyUi({
          kind: 'success',
          receipt: r?.receipt ?? null,
          invoice: r?.invoice ?? null,
          message: 'Payment confirmed successfully.',
        });
        onStatusChanged?.();
      } else if (uiState === 'failed') {
        setReverifyUi({ kind: 'failed', message: 'The payment provider has confirmed this attempt was not completed. You may safely initiate a new payment.' });
        onStatusChanged?.();
      } else if (uiState === 'pending') {
        setReverifyUi({ kind: 'pending', message: 'Confirmation is still in progress. Please check again in a few minutes.' });
      } else if (uiState === 'unavailable') {
        if (reason === 'provider_final_uuid_unavailable') {
          setReverifyUi({
            kind: 'conflict',
            reason: 'provider_final_uuid_unavailable',
            message:
              'We have not yet received enough information from the payment provider to confirm this payment automatically. ' +
              'If you completed the payment or were debited, please do not make another payment. Please check again later. ' +
              'If the status remains unchanged, contact the Bursary with your payment reference for reconciliation.',
            supportContact: true,
          });
        } else {
          setReverifyUi({
            kind: 'unavailable',
            reason: r?.providerResult?.reason ?? r?.reason ?? 'provider_unavailable',
            message: 'We cannot confirm the status right now. Please try again later.',
            supportContact: !!r?.supportContact,
          });
        }
      } else {
        setReverifyUi({
          kind: 'unavailable',
          reason: 'unknown_ui_state',
          message: 'Could not determine payment status right now. Please try again.',
        });
      }
    } catch (e: any) {
      const statusCode = Number(e?.response?.status || 0);
      const data = e?.response?.data ?? {};
      if (statusCode === 429) {
        setReverifyUi({
          kind: 'cooldown',
          cooldownMs: Number(data?.cooldownMs || 30000),
          message: data?.message ?? 'To avoid duplicate checks, please wait a moment before checking again.',
        });
      } else if (statusCode === 409) {
        setReverifyUi({
          kind: 'conflict',
          reason: data?.reason ?? 'provider_uuid_unavailable',
          message: data?.message ?? 'Confirmation is still being processed for this payment.',
        });
      } else if (statusCode === 403 || statusCode === 401 || statusCode === 404) {
        setReverifyUi({
          kind: 'unavailable',
          reason: statusCode === 404 ? 'not_found' : 'unauthorized',
          message: data?.message ?? 'Transaction not available for verification right now.',
          supportContact: true,
        });
      } else {
        setReverifyUi({
          kind: 'unavailable',
          reason: 'network_error',
          message: e?.message ?? 'Temporary network issue while checking status. Please try again.',
        });
      }
    }
  };

  return (
    <Drawer
      isOpen={isOpen}
      onClose={onClose}
      title="Transaction Details"
      description={<span className="font-mono">{reference}</span>}
      side="right"
      size="md"
    >
      <div className="space-y-5">
        <Section title="References">
          <DetailRow
            label="Receipt"
            value={
              receiptNumber ? (
                receiptId ? (
                  <a
                    href={`/student/receipts/${encodeURIComponent(receiptId)}`}
                    className="inline-flex items-center gap-1 font-semibold text-brand-600 hover:text-brand-700 hover:underline"
                  >
                    {receiptNumber} <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                  </a>
                ) : (
                  receiptNumber
                )
              ) : (
                'N/A'
              )
            }
            mono
          />
          <DetailRow label="Payment Reference" value={reference} mono />
          <DetailRow label="Gateway Reference" value={paystackReference || 'N/A'} mono />
        </Section>

        <Section title="Payment Details">
          <DetailRow label="Date" value={formatDate(createdAt)} />
          <DetailRow label="Time" value={formatTime(createdAt)} />
          <DetailRow
            label="Channel"
            value={channel ? String(channel).charAt(0).toUpperCase() + String(channel).slice(1).replace(/_/g, ' ') : 'N/A'}
          />
        </Section>

        <Section title="Status & Amount">
          <div className="flex items-start justify-between gap-4 py-3">
            <span className="w-32 shrink-0 text-label uppercase tracking-wider text-ink-500">Status</span>
            <span className="flex max-w-[60%] flex-wrap items-center justify-end gap-1.5">
              <StatusBadge status={status} label={statusLabel(status)} />
              {derived.override && (
                <Badge tone={derived.tone === 'sky' ? 'info' : 'warning'}>{derived.label}</Badge>
              )}
            </span>
          </div>
          <div className="flex items-start justify-between gap-4 py-3">
            <span className="w-32 shrink-0 text-label uppercase tracking-wider text-ink-500">Amount (NGN)</span>
            <div className="text-right">
              <span className="text-section font-semibold tabular-nums text-ink-900">{formatNgn(amount)}</span>
              {amountIsAttempt ? (
                <div className="mt-1 text-caption text-ink-500">attempted amount (not yet confirmed)</div>
              ) : null}
            </div>
          </div>
        </Section>

        {canShowReverify && (
          <div className="space-y-3 border-t border-line-200 pt-4">
            {reverifyUi.kind === 'success' && (
              <Alert tone="success" title="Payment Confirmed">
                <div className="space-y-2">
                  <p>{reverifyUi.message || 'Your payment has been confirmed and a receipt has been generated.'}</p>
                  {reverifyUi.receipt && (
                    <a
                      href={`/student/receipts/${encodeURIComponent(String(reverifyUi.receipt.id))}`}
                      className="inline-flex items-center gap-1 font-semibold underline"
                    >
                      {reverifyUi.receipt.receiptNumber} <ExternalLink className="h-3 w-3" aria-hidden="true" />
                    </a>
                  )}
                  {reverifyUi.invoice && Number(reverifyUi.invoice.balance ?? 0) <= 0 && (
                    <p>
                      Invoice balance: <b className="font-semibold">₦0.00</b> (fully paid)
                    </p>
                  )}
                </div>
              </Alert>
            )}
            {reverifyUi.kind === 'pending' && (
              <Alert tone="info" title="Still Awaiting Confirmation">
                <div className="space-y-2">
                  <p>{reverifyUi.message || 'The provider has not yet finalised this payment. Please check again later.'}</p>
                  <p>Do not make another payment yet. If debited, this payment can still be reconciled.</p>
                </div>
              </Alert>
            )}
            {reverifyUi.kind === 'failed' && (
              <Alert tone="danger" title="Payment Not Completed">
                {reverifyUi.message || 'This payment attempt was declined. You may initiate a new payment.'}
              </Alert>
            )}
            {reverifyUi.kind === 'cooldown' && (
              <Alert tone="warning" title="Please Wait Before Checking Again">
                {reverifyUi.message || `Please wait ${cooldownSecondsLeft} seconds before checking again.`}
              </Alert>
            )}
            {reverifyUi.kind === 'conflict' && (
              <Alert tone="warning" title="Confirmation Still Pending">
                <div className="space-y-2">
                  <p>{reverifyUi.message || 'We have not yet received enough information from the payment provider to confirm the result automatically.'}</p>
                  <p>
                    Do not make another payment. If you were debited, please contact <b>Bursary</b> with your reference for
                    reconciliation.
                  </p>
                </div>
              </Alert>
            )}
            {reverifyUi.kind === 'unavailable' && (
              <Alert
                tone={reverifyUi.reason === 'receipt_download_failed' ? 'danger' : 'warning'}
                title={reverifyUi.reason === 'receipt_download_failed' ? 'Receipt Download Failed' : 'Unable to Confirm Right Now'}
              >
                <div className="space-y-2">
                  <p>{reverifyUi.message || 'The verification service is temporarily unavailable. Please try again later.'}</p>
                  {reverifyUi.supportContact && (
                    <p>If the issue persists, contact <b>Bursary</b> with your payment reference.</p>
                  )}
                </div>
              </Alert>
            )}

            <Button
              variant="secondary"
              fullWidth
              loading={reverifyUi.kind === 'loading'}
              disabled={reverifyUi.kind === 'loading' || reverifyUi.kind === 'cooldown'}
              onClick={handleReverify}
              leadingIcon={<RefreshCw className="h-4 w-4" />}
            >
              {reverifyUi.kind === 'loading'
                ? 'Checking Payment Status…'
                : reverifyUi.kind === 'cooldown'
                ? `Check Again in ${cooldownSecondsLeft}s`
                : 'Check Payment Status'}
            </Button>
          </div>
        )}

        {reverifyUi.kind === 'success' && reverifyUi.receipt && !receiptNumber && (
          <div className="border-t border-line-200 pt-4">
            <Button
              fullWidth
              loading={downloadLoading}
              onClick={() => {
                if (reverifyUi.kind === 'success' && reverifyUi.receipt) {
                  setDownloadLoading(true);
                  studentFeeApi
                    .downloadReceiptPdf(reverifyUi.receipt.id)
                    .catch((e) => {
                      setReverifyUi({
                        kind: 'unavailable',
                        reason: 'receipt_download_failed',
                        message: e?.message ?? 'Receipt download failed. Please try again or contact Bursary.',
                        supportContact: true,
                      });
                    })
                    .finally(() => setDownloadLoading(false));
                }
              }}
              leadingIcon={<Download className="h-4 w-4" />}
            >
              {downloadLoading ? 'Preparing Receipt…' : 'Download Receipt'}
            </Button>
          </div>
        )}

        {receiptNumber && (
          <div className="border-t border-line-200 pt-4">
            <Button fullWidth loading={downloadLoading} onClick={handleDownload} leadingIcon={<Download className="h-4 w-4" />}>
              {downloadLoading ? 'Preparing Receipt…' : 'Download Receipt'}
            </Button>
          </div>
        )}
      </div>
    </Drawer>
  );
};

export default TxnDetailsDrawer;
