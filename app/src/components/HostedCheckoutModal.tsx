import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Loader2, ShieldCheck, X, CheckCircle2, AlertTriangle, ExternalLink } from 'lucide-react';
import { studentFeeApi, type AlatpayPublicCheckout, type AlatpayRefs, type InvoiceDetailResponse } from '../services/studentFees';
import { launchAlatpayNativeModal } from '../utils/alatpayCheckout';
import { Alert, Button, Spinner } from './ui';

const formatNgn = (n: number | string | null | undefined): string => {
  const v = Number(n ?? 0);
  return new Intl.NumberFormat('en-NG', {
    style: 'currency',
    currency: 'NGN',
    maximumFractionDigits: 2,
  }).format(v);
};

export type HostedCheckoutMode = 'hosted_url_iframe' | 'alatpay_native_modal_v1';

export interface HostedCheckoutModalProps {
  isOpen: boolean;
  onClose: () => void;
  checkoutUrl: string;
  gatewayLabel?: string;
  invoiceId?: number | string;
  amount?: number | string;
  reference?: string;
  onSuccessNavigate?: () => void;
  checkoutMode?: HostedCheckoutMode;
  alatpayNativeModal?: AlatpayPublicCheckout | null;
  alatpayRefs?: AlatpayRefs | null;
}

type BodyMode = 'loading' | 'iframe' | 'alatpay_native' | 'reported_verifying' | 'closed';

type FetchedInvoiceState = {
  invoiceNumber: string | null;
  amountDue: number | null;
  amountPaid: number | null;
  balance: number | null;
  session: string | null;
  feeName: string | null;
  gateway: string | null;
} | null;

const HostedCheckoutModal: React.FC<HostedCheckoutModalProps> = ({
  isOpen,
  onClose,
  checkoutUrl,
  gatewayLabel,
  invoiceId,
  amount,
  reference,
  onSuccessNavigate,
  checkoutMode,
  alatpayNativeModal,
  alatpayRefs,
}) => {
  const [mode, setMode] = useState<BodyMode>('loading');
  const [statusMessage, setStatusMessage] = useState<string>('');
  const [statusType, setStatusType] = useState<'success' | 'error' | 'info'>('info');
  const [polling, setPolling] = useState(false);
  const [showCancelConfirm, setShowCancelConfirm] = useState(false);
  const [fetchedInvoice, setFetchedInvoice] = useState<FetchedInvoiceState>(null);
  const [alatpayNativeError, setAlatpayNativeError] = useState<{ code?: string; message: string } | null>(null);
  const pollIntervalRef = useRef<number | null>(null);
  const popupRef = useRef<Window | null>(null);
  const settledRef = useRef(false);
  const launchedAlatpayRef = useRef(false);
  const lastProviderFinalTxIdRef = useRef<string | null>(null);

  const clearPolling = useCallback(() => {
    if (pollIntervalRef.current !== null) {
      window.clearInterval(pollIntervalRef.current);
      pollIntervalRef.current = null;
    }
  }, []);

  const handleSuccess = useCallback(() => {
    if (settledRef.current) return;
    settledRef.current = true;
    clearPolling();
    if (popupRef.current && !popupRef.current.closed) {
      try { popupRef.current.close(); } catch {}
    }
    popupRef.current = null;
    setMode('closed');
    setStatusType('success');
    setStatusMessage('Payment successful! Redirecting…');
    const navigate = onSuccessNavigate;
    const close = onClose;
    window.setTimeout(() => {
      try { navigate?.(); } catch {}
      try { close(); } catch {}
    }, 900);
  }, [clearPolling, onClose, onSuccessNavigate]);

  const runPoll = useCallback(async () => {
    if (!invoiceId) return;
    try {
      const r = await studentFeeApi.getInvoice(invoiceId as any);
      const detail = r as unknown as InvoiceDetailResponse;
      const inv = detail?.invoice ?? (r as any)?.data?.invoice ?? (r as any)?.data ?? r;
      if (!inv) return;
      const status = String(inv.status ?? '').toUpperCase();
      const amountDueNum = Number(inv.amountDue ?? 0);
      const amountPaidNum = Number(inv.amountPaid ?? 0);
      if (status === 'PAID' || amountPaidNum >= amountDueNum) {
        handleSuccess();
      }
    } catch {
    }
  }, [invoiceId, handleSuccess]);

  const fetchInvoiceDetail = useCallback(async () => {
    if (!invoiceId) return;
    try {
      const r = await studentFeeApi.getInvoice(invoiceId as any);
      const detail = r as unknown as InvoiceDetailResponse;
      const inv = detail?.invoice ?? (r as any)?.data?.invoice ?? (r as any)?.data ?? r;
      if (!inv) return;
      const ad = Number(inv.amountDue ?? 0);
      const ap = Number(inv.amountPaid ?? 0);
      setFetchedInvoice({
        invoiceNumber: inv.invoiceNumber ?? null,
        amountDue: ad,
        amountPaid: ap,
        balance: Math.max(0, ad - ap),
        session: inv.session ?? null,
        feeName: inv.fee?.name ?? null,
        gateway: (inv as any).gateway ?? null,
      });
    } catch {
    }
  }, [invoiceId]);

  const runVerifyPaymentOnce = useCallback(async () => {
    if (!reference || settledRef.current) return;
    try {
      const r = await studentFeeApi.verifyPayment(reference, {
        providerReference: lastProviderFinalTxIdRef.current,
      });
      const rData = (r as any)?.data ?? r;
      const verified = Boolean(rData?.verified ?? (rData as any)?.status === 'success');
      if (verified) {
        handleSuccess();
      } else {
        await runPoll();
      }
    } catch {
      await runPoll();
    }
  }, [reference, runPoll, handleSuccess]);

  const forcePollOnce = useCallback(async () => {
    setPolling(true);
    try {
      if (checkoutMode === 'alatpay_native_modal_v1' && reference) {
        await runVerifyPaymentOnce();
      } else {
        await runPoll();
      }
    } finally {
      window.setTimeout(() => setPolling(false), 500);
    }
  }, [checkoutMode, reference, runPoll, runVerifyPaymentOnce]);

  const markLoaded = useCallback(() => {
    if (checkoutMode === 'alatpay_native_modal_v1') {
      setMode('alatpay_native');
    } else {
      setMode('iframe');
    }
  }, [checkoutMode]);

  const onReportTransaction = useCallback((ctx: {
    bellsReference: string;
    orderReference: string;
    initPaymentReference: string;
    providerTx: unknown;
    extractedFinalTxId: string | null;
  }) => {
    if (settledRef.current) return;
    if (ctx?.extractedFinalTxId && typeof ctx.extractedFinalTxId === 'string') {
      lastProviderFinalTxIdRef.current = ctx.extractedFinalTxId.trim();
    }
    setMode('reported_verifying');
    setStatusType('info');
    setStatusMessage('Payment reported. Verifying with our server…');
    runVerifyPaymentOnce();
    if (invoiceId && pollIntervalRef.current === null) {
      pollIntervalRef.current = window.setInterval(() => {
        runPoll();
      }, 3000);
    }
    window.setTimeout(() => {
      if (!settledRef.current) {
        runVerifyPaymentOnce();
      }
    }, 3000);
  }, [invoiceId, runPoll, runVerifyPaymentOnce]);

  useEffect(() => {
    if (!isOpen) {
      clearPolling();
      settledRef.current = false;
      if (popupRef.current && !popupRef.current.closed) {
        try { popupRef.current.close(); } catch {}
      }
      popupRef.current = null;
      setFetchedInvoice(null);
      setAlatpayNativeError(null);
      launchedAlatpayRef.current = false;
      lastProviderFinalTxIdRef.current = null;
      return;
    }
    setMode('loading');
    setStatusMessage('');
    setShowCancelConfirm(false);
    settledRef.current = false;
    setFetchedInvoice(null);
    setAlatpayNativeError(null);
    launchedAlatpayRef.current = false;
    lastProviderFinalTxIdRef.current = null;

    fetchInvoiceDetail();

    const useAlatpayNative = checkoutMode === 'alatpay_native_modal_v1' && !!alatpayNativeModal;

    if (!useAlatpayNative && typeof checkoutUrl === 'string' && checkoutUrl.startsWith('http')) {
      try {
        popupRef.current = window.open(
          checkoutUrl,
          'hostedCheckout',
          'width=500,height=760,resizable,scrollbars,status,menubar=no,toolbar=no,location=yes'
        );
      } catch {}
    }

    window.setTimeout(() => {
      if (settledRef.current) return;
      markLoaded();
    }, 400);

    if (invoiceId) {
      pollIntervalRef.current = window.setInterval(() => {
        runPoll();
      }, 3000);
    }

    if (useAlatpayNative && alatpayNativeModal && !launchedAlatpayRef.current) {
      launchedAlatpayRef.current = true;
      launchAlatpayNativeModal(alatpayNativeModal, {
        onReportTransaction: (ctx) => {
          onReportTransaction(ctx);
        },
        onError: (err) => {
          setAlatpayNativeError(err);
          setMode('closed');
          setStatusType('error');
          setStatusMessage(err?.message || 'ALATPay native checkout unavailable. Please retry or try another provider.');
        },
        onClosed: () => {
          if (settledRef.current) return;
        },
      }).catch(() => {});
    }

    return () => {
      clearPolling();
    };
  }, [isOpen, checkoutUrl, invoiceId, checkoutMode, alatpayNativeModal, alatpayRefs, clearPolling, runPoll, markLoaded, fetchInvoiceDetail, onReportTransaction]);

  const handleCancelClick = () => {
    setShowCancelConfirm(true);
  };

  const confirmCancel = () => {
    setShowCancelConfirm(false);
    clearPolling();
    if (popupRef.current && !popupRef.current.closed) {
      try { popupRef.current.close(); } catch {}
    }
    popupRef.current = null;
    setMode('closed');
    setStatusType('info');
    setStatusMessage('Checkout cancelled. You can retry or return to invoices.');
  };

  const displayBalance = fetchedInvoice?.balance ?? Number(amount ?? 0);
  const displayInvoiceNumber = fetchedInvoice?.invoiceNumber ?? String(invoiceId ?? '');
  const effectiveGateway = fetchedInvoice?.gateway || gatewayLabel || 'Payment Provider';

  if (!isOpen) return null;

  return (
    <div
      className="ds-fade-in fixed inset-0 flex items-center justify-center bg-ink-900/60 p-2 backdrop-blur-sm sm:p-4"
      style={{ zIndex: 'var(--z-modal)' }}
    >
      <div className="ds-scale-in relative flex max-h-[92vh] w-[95%] max-w-5xl flex-col overflow-hidden rounded-panel bg-surface shadow-modal">
        <div className="sticky top-0 z-20 flex h-14 items-center justify-between gap-3 bg-gradient-to-r from-navy-800 to-navy-900 px-5 text-white">
          <div className="flex min-w-0 items-center gap-2">
            <ShieldCheck className="h-5 w-5 shrink-0" aria-hidden="true" />
            <span className="truncate text-body font-semibold">
              Secure Checkout · Pay with {effectiveGateway}
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-control text-white/80 transition-colors duration-[var(--dur-micro)] hover:bg-white/15 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
            aria-label="Close"
          >
            <X className="h-5 w-5" aria-hidden="true" />
          </button>
        </div>

        <div className="relative flex-1 overflow-y-auto p-0">
          {mode === 'loading' && (
            <div className="flex min-h-96 flex-col items-center justify-center gap-4 px-6 py-16 text-center" style={{ minHeight: '30vh' }}>
              <span className="flex h-14 w-14 items-center justify-center rounded-full bg-brand-50">
                <Spinner />
              </span>
              <div className="w-full max-w-md space-y-3">
                <p className="text-body-sm leading-relaxed text-ink-600">
                  Preparing secure payment with {effectiveGateway}. Do not close this window.
                </p>
                {displayBalance > 0 && (
                  <div className="inline-flex items-center rounded-badge border border-brand-100 bg-brand-50 px-4 py-1.5 text-body font-bold tabular-nums text-brand-700">
                    {formatNgn(displayBalance)}
                  </div>
                )}
                {displayInvoiceNumber && displayInvoiceNumber !== '' && displayInvoiceNumber !== 'undefined' && (
                  <div className="text-helper font-mono text-ink-500">
                    Invoice #{displayInvoiceNumber}
                  </div>
                )}
                {fetchedInvoice?.feeName && (
                  <div className="text-body-sm font-medium text-ink-700">
                    {fetchedInvoice.feeName}
                  </div>
                )}
                {fetchedInvoice?.session && (
                  <div className="text-helper text-ink-500">
                    Academic Session: {fetchedInvoice.session}
                  </div>
                )}
                {fetchedInvoice && fetchedInvoice.amountDue != null && fetchedInvoice.amountPaid != null && (
                  <div className="mt-2 space-y-1 rounded-control border border-line-100 bg-surface-muted px-4 py-3 text-helper text-ink-500">
                    <div className="flex justify-between">
                      <span>Amount Due:</span>
                      <span className="font-semibold text-ink-700">{formatNgn(fetchedInvoice.amountDue)}</span>
                    </div>
                    <div className="flex justify-between">
                      <span>Amount Paid:</span>
                      <span className="font-semibold text-ink-700">{formatNgn(fetchedInvoice.amountPaid)}</span>
                    </div>
                    <div className="mt-1 flex justify-between border-t border-line-100 pt-1">
                      <span className="font-semibold text-ink-700">Balance:</span>
                      <span className="font-bold text-brand-700">{formatNgn(fetchedInvoice.balance ?? 0)}</span>
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}

          {mode === 'iframe' && (
            <div className="pointer-events-auto relative">
              <div className="absolute right-3 top-3 z-10 inline-flex items-center gap-1.5 rounded-badge border border-warning-line bg-warning-soft px-2.5 py-1 text-caption font-semibold text-warning shadow-sm">
                <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                Payment in progress…
              </div>
              <iframe
                src={checkoutUrl}
                title="Secure Payment Checkout"
                className="h-[80vh] min-h-[620px] w-full border-0 bg-white"
                onLoad={markLoaded}
              />
            </div>
          )}

          {(mode === 'alatpay_native' || mode === 'reported_verifying') && (
            <div className="flex min-h-96 flex-col items-center justify-center gap-5 px-6 py-16 text-center" style={{ minHeight: '55vh' }}>
              <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full">
                {mode === 'reported_verifying' ? (
                  <span className="flex h-14 w-14 items-center justify-center rounded-full bg-brand-50">
                    <Spinner />
                  </span>
                ) : (
                  <span className="flex h-14 w-14 items-center justify-center rounded-full bg-success-soft text-success">
                    <ShieldCheck className="h-8 w-8" aria-hidden="true" />
                  </span>
                )}
              </div>
              <div className="w-full max-w-md space-y-3">
                <h3 className="text-section text-ink-900">
                  {mode === 'reported_verifying'
                    ? 'Verifying payment with our server…'
                    : 'ALATPay Native Checkout'}
                </h3>
                <p className="text-body-sm leading-relaxed text-ink-600">
                  {mode === 'reported_verifying'
                    ? 'Your payment attempt has been reported. We are verifying with ALATPay — do not refresh.'
                    : 'The native ALATPay checkout modal should be open in front of you. If you do not see it, click below or allow popups for this site.'}
                </p>
                {alatpayNativeError && (
                  <Alert
                    tone="danger"
                    className="text-left"
                    title={`Checkout unavailable (${alatpayNativeError.code || 'ERROR'})`}
                  >
                    {alatpayNativeError.message}
                  </Alert>
                )}
                {displayBalance > 0 && (
                  <div className="inline-flex items-center rounded-badge border border-brand-100 bg-brand-50 px-4 py-1.5 text-body font-bold tabular-nums text-brand-700">
                    {formatNgn(displayBalance)}
                  </div>
                )}
                {displayInvoiceNumber && displayInvoiceNumber !== '' && displayInvoiceNumber !== 'undefined' && (
                  <div className="text-helper font-mono text-ink-500">
                    Invoice #{displayInvoiceNumber}
                  </div>
                )}
                {alatpayRefs?.order_reference && (
                  <div className="text-helper font-mono text-ink-500">
                    Order ref: {alatpayRefs.order_reference}
                  </div>
                )}
              </div>
              <div className="flex flex-wrap items-center justify-center gap-3">
                <Button
                  type="button"
                  onClick={forcePollOnce}
                  loading={polling}
                  leadingIcon={<CheckCircle2 className="h-4 w-4" aria-hidden="true" />}
                >
                  Verify status
                </Button>
                {mode === 'alatpay_native' && !alatpayNativeError && alatpayNativeModal && (
                  <Button
                    type="button"
                    variant="secondary"
                    onClick={() => {
                      launchedAlatpayRef.current = false;
                      launchAlatpayNativeModal(alatpayNativeModal, {
                        onReportTransaction: (ctx) => onReportTransaction(ctx),
                        onError: (err) => {
                          setAlatpayNativeError(err);
                          setMode('closed');
                          setStatusType('error');
                          setStatusMessage(err?.message || 'ALATPay native checkout unavailable. Please retry or try another provider.');
                        },
                      }).catch(() => {});
                      launchedAlatpayRef.current = true;
                    }}
                    leadingIcon={<ExternalLink className="h-4 w-4" aria-hidden="true" />}
                  >
                    Reopen checkout modal
                  </Button>
                )}
              </div>
            </div>
          )}

          {mode === 'closed' && (
            <div className="flex min-h-96 items-center justify-center px-6 py-16">
              <div className="w-full max-w-md rounded-card border border-line-200 bg-surface p-8 text-center shadow-card">
                <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-full">
                  {statusType === 'success' ? (
                    <span className="flex h-14 w-14 items-center justify-center rounded-full bg-success-soft text-success">
                      <CheckCircle2 className="h-8 w-8" aria-hidden="true" />
                    </span>
                  ) : statusType === 'error' ? (
                    <span className="flex h-14 w-14 items-center justify-center rounded-full bg-danger-soft text-danger">
                      <AlertTriangle className="h-8 w-8" aria-hidden="true" />
                    </span>
                  ) : (
                    <span className="flex h-14 w-14 items-center justify-center rounded-full bg-info-soft text-info">
                      <AlertTriangle className="h-8 w-8" aria-hidden="true" />
                    </span>
                  )}
                </div>
                <h3 className="mb-2 text-section text-ink-900">
                  {statusType === 'success' ? 'Payment received' : statusType === 'error' ? 'Checkout ended' : 'Checkout closed'}
                </h3>
                <p className="mb-4 text-body-sm text-ink-600">{statusMessage || 'No status.'}</p>
                {reference && (
                  <p className="mb-4 text-helper font-mono text-ink-500">Ref: {reference}</p>
                )}
                <div className="flex flex-wrap items-center justify-center gap-3">
                  <Button
                    type="button"
                    onClick={forcePollOnce}
                    loading={polling}
                    leadingIcon={<CheckCircle2 className="h-4 w-4" aria-hidden="true" />}
                  >
                    Verify status
                  </Button>
                  {checkoutMode !== 'alatpay_native_modal_v1' && typeof checkoutUrl === 'string' && checkoutUrl.startsWith('http') && (
                    <Button
                      type="button"
                      variant="secondary"
                      onClick={() => {
                        try {
                          const w = window.open(
                            checkoutUrl,
                            'hostedCheckout',
                            'width=500,height=760,resizable,scrollbars,status,menubar=no,toolbar=no,location=yes'
                          );
                          popupRef.current = w;
                        } catch {}
                      }}
                      leadingIcon={<ExternalLink className="h-4 w-4" aria-hidden="true" />}
                    >
                      Reopen in new tab
                    </Button>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>

        <div className="sticky bottom-0 z-20 flex h-16 items-center justify-between gap-4 border-t border-line-100 bg-surface-muted px-5">
          <div className="max-w-[65%] text-caption leading-snug text-ink-500">
            ALATPay / Paystack handles all card &amp; bank data — nothing passes through our servers (PCI-DSS safe)
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <Button
              type="button"
              size="sm"
              onClick={forcePollOnce}
              loading={polling}
              leadingIcon={<CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />}
            >
              I&apos;ve completed payment
            </Button>
            {!showCancelConfirm ? (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={handleCancelClick}
              >
                Cancel
              </Button>
            ) : (
              <div className="flex items-center gap-1.5">
                <Button
                  type="button"
                  variant="destructive"
                  size="sm"
                  onClick={confirmCancel}
                >
                  Yes, cancel
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => setShowCancelConfirm(false)}
                >
                  No, wait
                </Button>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

export default HostedCheckoutModal;
