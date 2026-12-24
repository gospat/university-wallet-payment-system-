import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate, useParams, Link } from 'react-router-dom';
import { ArrowLeft, ArrowRight, Receipt, ShieldCheck } from 'lucide-react';
import PortalShell from '../../components/PortalShell';
import HostedCheckoutModal from '../../components/HostedCheckoutModal';
import { useAuth } from '../../context/AuthContext';
import { i18n } from '../../i18n/en';
import { studentFeeApi } from '../../services/studentFees';
import { launchAlatpayNativeModal } from '../../utils/alatpayCheckout';
import { cn } from '../../lib/cn';
import { Alert, Button, Card, ErrorState, PageHeader, Spinner, buttonClasses } from '../../components/ui';

const formatNgn = (n: number | string | null | undefined): string => {
  const v = Number(n ?? 0);
  return new Intl.NumberFormat('en-NG', {
    style: 'currency',
    currency: 'NGN',
    maximumFractionDigits: 2,
  }).format(v);
};

const PaymentConfirmation: React.FC = () => {
  const { invoiceId } = useParams<{ invoiceId: string }>();
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const t = i18n.paymentResult.confirmPayment;

  const fullName = useMemo(() => {
    if (!user) return 'Student';
    return `${user.firstName ?? ''} ${user.lastName ?? ''}`.trim() || user.email || 'Student';
  }, [user]);

  const brand = i18n.portals.student.dashboardBrand;

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [payload, setPayload] = useState<any>(null);

  const [proceeding, setProceeding] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [gatewayLabel, setGatewayLabel] = useState<string | undefined>(undefined);
  const [checkoutModalOpen, setCheckoutModalOpen] = useState(false);
  const [checkoutModalUrl, setCheckoutModalUrl] = useState('');
  const [checkoutModalRef, setCheckoutModalRef] = useState<string | undefined>(undefined);
  const [checkoutModalAmount, setCheckoutModalAmount] = useState<number | undefined>(undefined);
  const [checkoutModalInvoiceId, setCheckoutModalInvoiceId] = useState<number | string | undefined>(undefined);
  const [checkoutModalGateway, setCheckoutModalGateway] = useState<string | undefined>(undefined);
  const [checkoutMode, setCheckoutMode] = useState<'hosted_url_iframe' | 'alatpay_native_modal_v1' | undefined>(undefined);
  const [alatpayNativeModal, setAlatpayNativeModal] = useState<any>(null);
  const [alatpayRefs, setAlatpayRefs] = useState<any>(null);

  // Refs for backend status polling while the ALATPay popup is open.
  // The popup has been observed to remain on "Payment Processing/Pending"
  // even after our backend confirms SUCCESS via the webhook, so we monitor
  // the authoritative persisted backend state and transition the student
  // ourselves once the webhook-driven posting completes.
  const pollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const alatpayHandleRef = useRef<{ close?: () => void } | null>(null);
  const navigatedRef = useRef(false);
  const popupPollActiveRef = useRef(false);
  // Provider UUID captured from the SDK's onTransaction/onSuccess callbacks.
  // The SDK may fire these while the transaction is still PENDING, so we MUST
  // NOT navigate or close the popup from those callbacks. The UUID is only
  // stored for potential later use; backend polling remains authoritative.
  const providerReferenceRef = useRef<string | null>(null);
  // Guards against overlapping in-flight status requests (e.g. when onSuccess
  // triggers an immediate poll while a scheduled poll is already running).
  const pollInFlightRef = useRef(false);

  // Safely closes the ALATPay popup exactly once. The ref is cleared BEFORE
  // calling close() because the SDK's close() can synchronously fire onClose,
  // which (if it re-entered close logic) would otherwise double-close.
  const closeAlatpayPopup = () => {
    const handle = alatpayHandleRef.current;
    alatpayHandleRef.current = null;
    try {
      handle?.close?.();
    } catch {
      /* ignore */
    }
  };
  const load = useCallback(async () => {
    if (!invoiceId) {
      setError('Missing invoice id');
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      let envelope: any = null;
      let invoice: any = null;
      try {
        const r = await studentFeeApi.getInvoice(invoiceId as any);
        envelope = (r as any)?.data ?? r;
        invoice = envelope?.invoice ?? (r as any)?.data?.invoice ?? (r as any)?.invoice ?? envelope;
      } catch {
        envelope = null;
        invoice = null;
      }
      if (!invoice) {
        setError('Unable to load invoice details.');
      } else {
        const due = Number(invoice.amountDue ?? 0);
        const paid = Number(invoice.amountPaid ?? 0);
        const outstanding = Math.max(0, due - paid);
        const processingFee = 0;
        setPayload({
          invoiceId: invoice.id ?? invoiceId,
          invoiceNumber: invoice.invoiceNumber,
          feeName: invoice.fee?.name ?? invoice.feeName ?? invoice.description ?? 'Fee Payment',
          session: invoice.session ?? invoice.academicSession ?? invoice.semester ?? '—',
          amountDue: due,
          amountPaid: paid,
          outstanding,
          processingFee,
          serverComputedAmount: outstanding,
          studentName: invoice.studentName ?? invoice.student?.firstName
            ? `${invoice.student?.firstName ?? ''} ${invoice.student?.lastName ?? ''}`.trim()
            : fullName,
          matricNumber: invoice.matricNumber ?? invoice.student?.matricNumber ?? (user as any)?.matricNumber ?? '—',
          studentEmail: invoice.studentEmail ?? user?.email ?? '',
        });
        // Gateway label comes from envelope.pay (top-level), NOT inside invoice object
        const initialLabel = envelope?.pay?.gateway_label;
        if (initialLabel) setGatewayLabel(initialLabel);
      }
    } catch (_err: any) {
      const m = _err?.response?.data?.message || 'Unable to load invoice';
      setError(typeof m === 'string' ? m : 'Unable to load invoice');
    } finally {
      setLoading(false);
    }
  }, [invoiceId, fullName, user]);

  useEffect(() => { load(); }, [load]);

  useEffect(() => {
    return () => {
      popupPollActiveRef.current = false;
      // Mark as navigated so the SDK's onClose callback (fired by close()
      // below) does not trigger an unwanted navigateToCallback.
      navigatedRef.current = true;
      if (pollTimerRef.current) {
        clearTimeout(pollTimerRef.current);
        pollTimerRef.current = null;
      }
      // Dismiss the ALATPay popup. The SDK appends its popup iframes directly
      // to document.body, so they survive React unmount unless explicitly
      // closed. Without this, navigating away (e.g. "Back to Invoices") would
      // leave a stuck "Payment Processing" overlay on screen.
      closeAlatpayPopup();
    };
  }, []);

  const proceed = async () => {
    if (!payload || proceeding) return;
    setProceeding(true);
    setMsg(null);
    setCheckoutMode(undefined);
    setAlatpayNativeModal(null);
    setAlatpayRefs(null);
    try {
      const idempotencyKey = `INVCONF-${payload.invoiceId || invoiceId || 'X'}-${Date.now()}`;
      const init = await studentFeeApi.initiatePayment({
        invoiceId: payload.invoiceId ?? invoiceId ?? '',
        email: payload.studentEmail || user?.email || '',
        idempotencyKey,
      });
      const initData = (init as any)?.data ?? init;
      const gl = initData?.gateway_label ?? initData?.gatewayLabel ?? undefined;
      if (gl) setGatewayLabel(gl);
      const checkoutPopupMode: 'hosted_url_iframe' | 'alatpay_native_modal_v1' | undefined = initData?.checkout_popup_mode === 'alatpay_native_modal_v1'
        ? 'alatpay_native_modal_v1'
        : undefined;
      const alatpayCheckout = initData?.alatpay_public_checkout ?? null;
      const alatpayRef = initData?.alatpay_refs ?? null;
      const url = (init as any)?.authorization_url || (init as any)?.data?.authorization_url || '';
      const ref = (init as any)?.reference || (init as any)?.data?.reference || '';
      if (checkoutPopupMode === 'alatpay_native_modal_v1' && alatpayCheckout) {
        const bellsReference = alatpayRef?.bells_reference || ref;
        navigatedRef.current = false;
        alatpayHandleRef.current = null;
        popupPollActiveRef.current = false;
        providerReferenceRef.current = null;
        pollInFlightRef.current = false;
        if (pollTimerRef.current) {
          clearTimeout(pollTimerRef.current);
          pollTimerRef.current = null;
        }

        const navigateToCallback = (providerReference?: string | null) => {
          if (navigatedRef.current) return;
          navigatedRef.current = true;
          popupPollActiveRef.current = false;
          if (pollTimerRef.current) {
            clearTimeout(pollTimerRef.current);
            pollTimerRef.current = null;
          }
          const bellsRef = bellsReference || ref;
          if (!bellsRef) return;
          const base = `/student/payments/callback/${encodeURIComponent(bellsRef)}`;
          if (providerReference && typeof providerReference === 'string' && providerReference.trim()) {
            const qs = new URLSearchParams({ providerReference: providerReference.trim() }).toString();
            navigate(`${base}?${qs}`);
          } else {
            navigate(base);
          }
        };

        const pollBackendStatus = async () => {
          if (!popupPollActiveRef.current || navigatedRef.current) return;
          if (pollInFlightRef.current) return;
          const bellsRef = bellsReference || ref;
          if (!bellsRef) return;
          pollInFlightRef.current = true;
          try {
            const r: any = await studentFeeApi.getPaymentStatus(bellsRef);
            const status = String(r?.status ?? '').toUpperCase();
            const invoiceStatus = String(r?.invoiceStatus ?? '').toUpperCase();
            const hasReceipt = !!r?.receipt;
            // The persisted backend state is authoritative. The payment is
            // complete when the transaction is SUCCESS/PAID, OR the invoice has
            // become PAID, OR a receipt already exists for it. We never infer
            // success from the SDK callback or from elapsed time.
            if (status === 'SUCCESS' || status === 'PAID' || invoiceStatus === 'PAID' || hasReceipt) {
              // Dismiss the ALATPay popup, then navigate by Bells reference alone.
              // We do NOT pass the provider UUID because the backend already has
              // persisted the terminal state; the callback page's polling will see
              // it directly without needing a provider verification call.
              closeAlatpayPopup();
              navigateToCallback(null);
              return;
            }
            if (status === 'FAILED' || status === 'REVERSED' || status === 'REFUNDED') {
              closeAlatpayPopup();
              navigateToCallback(null);
              return;
            }
          } catch {
            // Network/API error while polling: NOT a failure. Keep polling.
          } finally {
            pollInFlightRef.current = false;
          }
          if (popupPollActiveRef.current && !navigatedRef.current) {
            pollTimerRef.current = setTimeout(pollBackendStatus, 2500);
          }
        };

        // Triggers an immediate backend status check, cancelling any scheduled
        // poll. Used when the SDK reports success — but the actual success
        // decision still comes from the persisted backend status.
        const triggerImmediateCheck = () => {
          if (pollTimerRef.current) {
            clearTimeout(pollTimerRef.current);
            pollTimerRef.current = null;
          }
          if (popupPollActiveRef.current && !navigatedRef.current) {
            void pollBackendStatus();
          }
        };

        try {
          const handle = await launchAlatpayNativeModal(alatpayCheckout, {
            onReportTransaction: (report) => {
              // The SDK fires onTransaction as soon as the transaction is
              // created, which may be while it is still PENDING. We therefore
              // only capture the provider UUID — we must NOT navigate or close
              // the popup here. Backend polling is authoritative.
              const finalUuid = report?.extractedFinalTxId ?? null;
              if (finalUuid) {
                providerReferenceRef.current = finalUuid;
              }
            },
            onSuccess: () => {
              // SDK reports success — but financial SUCCESS requires persisted
              // backend confirmation. Trigger an immediate backend poll; do
              // NOT navigate or close the popup based on this callback alone.
              triggerImmediateCheck();
            },
            onError: (e) => {
              const m = e?.message || 'Unable to initiate payment. Please try again shortly.';
              setMsg(typeof m === 'string' ? m : 'Unable to initiate payment. Please try again shortly.');
            },
            onClosed: () => {
              // Popup closed by the student, by the SDK, or by our close().
              // The handle is now stale — clear it so we never double-close.
              alatpayHandleRef.current = null;
              popupPollActiveRef.current = false;
              if (pollTimerRef.current) {
                clearTimeout(pollTimerRef.current);
                pollTimerRef.current = null;
              }
              navigateToCallback(null);
            },
          });
          alatpayHandleRef.current = handle ?? null;
          // Begin monitoring the authoritative persisted backend status
          // immediately, even while the ALATPay popup remains open.
          popupPollActiveRef.current = true;
          pollTimerRef.current = setTimeout(pollBackendStatus, 2500);
        } catch (_e: any) {
          const m = _e?.message || 'Unable to initiate payment';
          setMsg(typeof m === 'string' ? m : 'Unable to initiate payment');
        } finally {
          setProceeding(false);
        }
        return;
      }
      if (typeof url === 'string' && url.startsWith('http')) {
        setCheckoutMode('hosted_url_iframe');
        setCheckoutModalUrl(url);
        setCheckoutModalRef(ref || undefined);
        setCheckoutModalAmount(Number(payload.serverComputedAmount ?? payload.outstanding ?? 0));
        setCheckoutModalInvoiceId(payload.invoiceId ?? invoiceId);
        setCheckoutModalGateway(gl);
        setCheckoutModalOpen(true);
        setProceeding(false);
        return;
      }
      if (ref) {
        navigate(`/student/payments/callback/${encodeURIComponent(ref)}`);
        return;
      }
      const fallbackMsg = (init as any)?.message || (init as any)?.data?.message || 'Unable to initiate payment. Please try again shortly.';
      setMsg(typeof fallbackMsg === 'string' ? fallbackMsg : 'Unable to initiate payment. Please try again shortly.');
    } catch (_err: any) {
      const m = _err?.payload?.message || _err?.message || 'Unable to initiate payment';
      setMsg(typeof m === 'string' ? m : 'Unable to initiate payment');
    } finally {
      setProceeding(false);
    }
  };

  const backTo = invoiceId ? `/student/invoices/${invoiceId}` : '/student/invoices';

  const content = (
    <div className="w-full space-y-6 py-2">
      <div className="mx-auto max-w-3xl space-y-6">
        <div>
          <Link
            to={backTo}
            className="inline-flex items-center gap-1.5 text-body-sm font-medium text-brand-600 transition-colors duration-[var(--dur-micro)] hover:text-brand-700"
          >
            <ArrowLeft className="h-4 w-4" aria-hidden="true" /> Back to Invoice
          </Link>
        </div>

        <PageHeader title={t.heroTitle} description={t.heroSubtitle} />

        {loading ? (
          <Card className="flex flex-col items-center gap-3 px-6 py-12">
            <Spinner className="h-7 w-7" />
            <p className="text-body text-ink-500">Loading invoice…</p>
          </Card>
        ) : error ? (
          <Card>
            <ErrorState
              title={error}
              action={
                <Link to="/student/invoices" className={buttonClasses('secondary')}>
                  ← Back to Invoices
                </Link>
              }
            />
          </Card>
        ) : payload ? (
          <div className="space-y-6">
            <Card className="overflow-hidden">
              <div className="flex items-start gap-3 border-b border-line-100 px-5 py-4">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-control bg-brand-50 text-brand-600">
                  <Receipt className="h-5 w-5" aria-hidden="true" />
                </span>
                <div className="min-w-0">
                  <h2 className="text-card-title text-ink-900">{t.feeLabel.replace('Name', ' & Session')}</h2>
                  {payload.invoiceNumber && (
                    <p className="mt-0.5 font-mono text-caption text-ink-500">Invoice #{payload.invoiceNumber}</p>
                  )}
                </div>
              </div>
              <dl className="divide-y divide-line-100">
                {[
                  [t.feeLabel, payload.feeName, false],
                  [t.sessionLabel, payload.session, false],
                  [t.studentLabel, payload.studentName, false],
                  [t.matricLabel, payload.matricNumber, true],
                  [i18n.payment.processingVia, gatewayLabel || 'Secure Payment', false],
                ].map(([label, value, mono]) => (
                  <div key={String(label)} className="flex items-center justify-between gap-4 px-5 py-3">
                    <dt className="text-body-sm text-ink-500">{label as string}</dt>
                    <dd className={cn('break-all text-right text-body-sm font-medium text-ink-900', mono && 'font-mono')}>
                      {value as string}
                    </dd>
                  </div>
                ))}
                <div className="flex items-center justify-between gap-4 bg-brand-50 px-5 py-4">
                  <dt className="text-body-sm font-semibold text-brand-700">{t.amountLabel}</dt>
                  <dd className="text-section font-semibold tabular-nums text-brand-700">
                    {formatNgn(payload.serverComputedAmount ?? payload.outstanding)}
                  </dd>
                </div>
              </dl>
            </Card>

            {msg && <Alert tone="danger">{msg}</Alert>}

            <div className="flex flex-wrap items-center justify-between gap-3">
              <Link to={backTo} className={buttonClasses('secondary')}>
                <ArrowLeft className="h-4 w-4" aria-hidden="true" /> {t.ctaCancel}
              </Link>
              <Button
                onClick={proceed}
                loading={proceeding}
                disabled={proceeding || Number(payload.serverComputedAmount ?? payload.outstanding ?? 0) <= 0}
                trailingIcon={<ArrowRight className="h-4 w-4" aria-hidden="true" />}
              >
                {proceeding ? 'Preparing…' : (gatewayLabel ? `Pay with ${gatewayLabel}` : t.ctaProceed)}
              </Button>
            </div>

            <p className="inline-flex items-start gap-1.5 text-helper text-ink-500">
              <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-ink-400" aria-hidden="true" />
              <span>
                Your payment is processed securely. Card and bank details are handled by the payment provider and are never stored on our servers.
              </span>
            </p>
          </div>
        ) : null}
      </div>
    </div>
  );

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
      {content}
      <HostedCheckoutModal
        isOpen={checkoutModalOpen}
        onClose={() => setCheckoutModalOpen(false)}
        checkoutUrl={checkoutModalUrl}
        gatewayLabel={checkoutModalGateway}
        invoiceId={checkoutModalInvoiceId}
        amount={checkoutModalAmount}
        reference={checkoutModalRef}
        checkoutMode={checkoutMode}
        alatpayNativeModal={alatpayNativeModal}
        alatpayRefs={alatpayRefs}
        onSuccessNavigate={() => {
          const ref = checkoutModalRef;
          if (ref) {
            navigate(`/student/payments/callback/${encodeURIComponent(ref)}`);
          } else {
            navigate('/student/invoices');
          }
        }}
      />
    </PortalShell>
  );
};

export default PaymentConfirmation;
