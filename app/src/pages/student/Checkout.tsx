import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams, Link, useLocation } from 'react-router-dom';
import PortalShell from '../../components/PortalShell';
import HostedCheckoutModal from '../../components/HostedCheckoutModal';
import { useAuth } from '../../context/AuthContext';
import { i18n } from '../../i18n/en';
import { studentFeeApi } from '../../services/studentFees';
import { launchAlatpayNativeModal } from '../../utils/alatpayCheckout';
import { ArrowRight, CreditCard, AlertTriangle, ArrowLeft, Receipt, Calculator, ShieldCheck } from 'lucide-react';
import { Alert, Button, Card, ErrorState, Field, Input, PageHeader, Spinner, buttonClasses } from '../../components/ui';

const fmt = (n: number) =>
  new Intl.NumberFormat('en-NG', { style: 'currency', currency: 'NGN', maximumFractionDigits: 0 }).format(n);

const MIN_PARTIAL = 20000;

const CheckoutPage: React.FC = () => {
  const { invoiceId } = useParams<{ invoiceId: string }>();
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const t = i18n.dashboard.student.checkout;

  const fullName = useMemo(() => {
    if (!user) return 'Student';
    return `${user.firstName ?? ''} ${user.lastName ?? ''}`.trim() || user.email || 'Student';
  }, [user]);
  const brand = i18n.portals.student.dashboardBrand;

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [invoice, setInvoice] = useState<any>(null);

  const [amountToPay, setAmountToPay] = useState<string>('');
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

  const [pendingTx, setPendingTx] = useState<any>(null);
  const [checkingStatus, setCheckingStatus] = useState(false);
  const [continuing, setContinuing] = useState(false);
  const [showUnresolved, setShowUnresolved] = useState(false);
  const [lastInitiatedResult, setLastInitiatedResult] = useState<any>(null);
  const [continueOption, setContinueOption] = useState<any>(null);
  const [continueOptionLoading, setContinueOptionLoading] = useState(false);

  const providerReferenceRef = useRef<string | null>(null);
  const navigatedRef = useRef(false);

  useEffect(() => {
    (async () => {
      if (!invoiceId) {
        setError('Missing invoice id');
        setLoading(false);
        return;
      }
      try {
        const r = (await studentFeeApi.getInvoice(invoiceId as any)) as any;
        const inv = r?.data?.invoice ?? r?.invoice ?? r?.data ?? r;
        setInvoice(inv || null);
        const outstanding = Number((inv?.outstanding ?? inv?.amountDue ?? 0) - (inv?.amountPaid ?? 0));
        const due = Number(inv?.amountDue ?? outstanding ?? 0);
        const paid = Number(inv?.amountPaid ?? 0);
        const out = due - paid;
        setAmountToPay(String(out > 0 ? out : 0));

        // Restore unresolved payment panel from the backend invoice detail
        // (do NOT rely exclusively on React state from the original checkout
        // session, which is lost on tab refresh / re-navigation).
        const blockingPending =
          (r as any)?.blockingPendingTransaction ??
          (r?.data as any)?.blockingPendingTransaction ??
          null;
        if (blockingPending && String(blockingPending.status ?? '').toUpperCase() === 'PENDING') {
          setPendingTx({
            reference: blockingPending.reference,
            transactionId: blockingPending.id,
            gateway: blockingPending.gateway ?? null,
            expectedAmount: blockingPending.expectedAmount ?? null,
          });
          if (blockingPending.gateway) setGatewayLabel(String(blockingPending.gateway));
          setShowUnresolved(true);
        }
      } catch (_err: any) {
        const m = _err?.response?.data?.message || 'Unable to load invoice';
        setError(typeof m === 'string' ? m : 'Unable to load invoice');
      } finally {
        setLoading(false);
      }
    })();
  }, [invoiceId]);

  useEffect(() => {
    if (!showUnresolved) {
      setContinueOption(null);
      return;
    }
    const txId =
      (pendingTx?.transactionId) ||
      (lastInitiatedResult?.transactionId) ||
      (lastInitiatedResult?.data?.transactionId);
    if (!txId) {
      setContinueOption(null);
      return;
    }
    let cancelled = false;
    setContinueOptionLoading(true);
    studentFeeApi.getContinueOption(txId)
      .then((opt: any) => { if (!cancelled) setContinueOption(opt ?? null); })
      .catch(() => { if (!cancelled) setContinueOption(null); })
      .finally(() => { if (!cancelled) setContinueOptionLoading(false); });
    return () => { cancelled = true; };
  }, [showUnresolved, pendingTx?.transactionId, lastInitiatedResult?.transactionId]);

  const due = Number(invoice?.amountDue ?? 0);
  const paid = Number(invoice?.amountPaid ?? 0);
  const outstanding = Math.max(0, due - paid);
  const amt = Number(amountToPay || 0);
  const errs = useMemo(() => {
    const e: string[] = [];
    if (outstanding <= 0) e.push('This invoice has already been paid in full.');
    if (!amt || amt <= 0) e.push('Please enter an amount to pay.');
    else if (amt < MIN_PARTIAL) e.push(t.amountMin);
    else if (amt > outstanding) e.push(t.amountExceed);
    return e;
  }, [outstanding, amt, t]);

  const proceed = async () => {
    if (errs.length) return;
    setProceeding(true);
    setMsg(null);
    setCheckoutMode(undefined);
    setAlatpayNativeModal(null);
    setAlatpayRefs(null);
    setShowUnresolved(false);
    setLastInitiatedResult(null);
    providerReferenceRef.current = null;
    navigatedRef.current = false;
    try {
      const init = await studentFeeApi.initiatePayment({
        invoiceId: invoiceId || '',
        partialAmount: amt,
        email: user?.email || invoice?.studentEmail || '',
        idempotencyKey: `INV-${invoiceId || 'X'}-${Date.now()}`,
      });
      const initData = (init as any)?.data ?? init;
      setLastInitiatedResult(initData);
      const gl = initData?.gateway_label ?? initData?.gatewayLabel ?? undefined;
      if (gl) setGatewayLabel(gl);
      const checkoutPopupMode: 'hosted_url_iframe' | 'alatpay_native_modal_v1' | undefined = initData?.checkout_popup_mode === 'alatpay_native_modal_v1'
        ? 'alatpay_native_modal_v1'
        : undefined;
      const alatpayCheckout = initData?.alatpay_public_checkout ?? null;
      const alatpayRef = initData?.alatpay_refs ?? null;
      const url = (init as any)?.authorization_url || (init as any)?.data?.authorization_url || '';
      const ref = (init as any)?.reference || (init as any)?.data?.reference || '';
      setPendingTx({ reference: ref, transactionId: initData?.transactionId ?? null });
      if (checkoutPopupMode === 'alatpay_native_modal_v1' && alatpayCheckout) {
        const bellsReference = alatpayRef?.bells_reference || ref;
        try {
          await launchAlatpayNativeModal(alatpayCheckout, {
            onReportTransaction: (report) => {
              const finalUuid = report?.extractedFinalTxId ?? null;
              if (finalUuid) {
                providerReferenceRef.current = finalUuid;
              }
            },
            onError: (e) => {
              const m = e?.message || t.failedInit;
              setMsg(typeof m === 'string' ? m : t.failedInit);
            },
            onClosed: () => {
              if (navigatedRef.current) return;
              navigatedRef.current = true;
              const bellsRef = bellsReference || ref;
              const base = `/student/payments/callback/${encodeURIComponent(bellsRef)}`;
              const finalUuid = providerReferenceRef.current;
              if (finalUuid && typeof finalUuid === 'string' && finalUuid.trim()) {
                const qs = new URLSearchParams({ providerReference: finalUuid.trim() }).toString();
                navigate(`${base}?${qs}`);
              } else {
                navigate(base);
              }
            },
          });
        } catch (_e: any) {
          const m = _e?.message || t.failedInit;
          setMsg(typeof m === 'string' ? m : t.failedInit);
        } finally {
          setProceeding(false);
        }
        return;
      }
      if (typeof url === 'string' && url.startsWith('http')) {
        setCheckoutMode('hosted_url_iframe');
        setCheckoutModalUrl(url);
        setCheckoutModalRef(ref || undefined);
        setCheckoutModalAmount(amt);
        setCheckoutModalInvoiceId(invoiceId);
        setCheckoutModalGateway(gl);
        setCheckoutModalOpen(true);
        setProceeding(false);
        return;
      }
      if (ref) {
        navigate(`/student/payments/callback/${encodeURIComponent(ref)}`);
        return;
      }
      const fallbackMsg = (init as any)?.message || (init as any)?.data?.message || t.failedInit;
      setMsg(typeof fallbackMsg === 'string' ? fallbackMsg : t.failedInit);
    } catch (_err: any) {
      const m = _err?.payload?.message || _err?.message || t.failedInit;
      setMsg(typeof m === 'string' ? m : t.failedInit);
    } finally {
      setProceeding(false);
    }
  };

  const checkStatus = async () => {
    if (!lastInitiatedResult && !pendingTx) {
      setMsg('No pending payment reference available.');
      return;
    }
    const ref =
      (lastInitiatedResult?.reference) ||
      (pendingTx?.reference) ||
      (lastInitiatedResult?.alatpay_refs?.bells_reference);
    if (!ref) {
      setMsg('No pending payment reference available.');
      return;
    }
    setCheckingStatus(true);
    setMsg(null);
    try {
      const providerReference = lastInitiatedResult?.alatpay_refs?.final_transaction_id ?? null;
      const result: any = await studentFeeApi.verifyPayment(ref, { providerReference });
      const ui = result?.uiState ?? result?.data?.uiState ?? result?.status ?? 'pending';
      const txStatus = result?.transaction?.status ?? result?.data?.transaction?.status ?? null;
      if (ui === 'success' || txStatus === 'SUCCESS') {
        const bellsRef = ref;
        navigate(`/student/payments/callback/${encodeURIComponent(bellsRef)}`);
        return;
      }
      if (ui === 'failed' || txStatus === 'FAILED') {
        setMsg('Payment failed. Please try a new payment or contact Support.');
        return;
      }
      alert(
        'Payment is still being processed by the provider. Please try again later or contact Support if it remains unresolved for more than 24 hours.'
      );
    } catch (_err: any) {
      const rawStatus = _err?.response?.data?.rawStatus ?? null;
      const status = _err?.response?.data?.status ?? null;
      if (status === 'pending_confirmation' || rawStatus === 'PENDING' || (status && String(status).includes('pending'))) {
        alert(
          'Payment is still being processed by the provider. Please try again later or contact Support if it remains unresolved for more than 24 hours.'
        );
      } else {
        const m = _err?.payload?.message || _err?.message || 'Unable to check payment status.';
        setMsg(typeof m === 'string' ? m : 'Unable to check payment status.');
      }
    } finally {
      setCheckingStatus(false);
    }
  };

  const continuePayment = async () => {
    const txId =
      (pendingTx?.transactionId) ||
      (lastInitiatedResult?.transactionId) ||
      (lastInitiatedResult?.data?.transactionId);
    if (!txId) {
      setMsg('Transaction identifier is not available for Continue. Please use Check Payment Status or start a new payment.');
      return;
    }
    setContinuing(true);
    setMsg(null);
    providerReferenceRef.current = null;
    navigatedRef.current = false;
    try {
      const option: any = await studentFeeApi.getContinueOption(txId);
      if (!option?.canResume) {
        const reason = option?.reason || 'Unable to continue this payment session.';
        setMsg(reason);
        alert(reason);
        setContinuing(false);
        return;
      }
      const payload = option.payload || {};
      if (option.resumeMode === 'alatpay_native') {
        // ALATPay SDK setup re-launch does NOT safely reuse the same provider
        // attempt unless the backend explicitly confirms
        // sdkSetupIsSameAttempt === true. Otherwise, clearly explain that safe
        // continuation is unavailable and direct to Check Status / Support.
        if (payload?.sdkSetupIsSameAttempt !== true) {
          const cannotResume =
            'Safe continuation of this ALATPay payment is not available because the original provider session cannot be verified to be the same attempt. Please use Check Payment Status or contact Support.';
          setMsg(cannotResume);
          alert(cannotResume);
          setContinuing(false);
          return;
        }
        const alatpayCheckout = lastInitiatedResult?.alatpay_public_checkout ?? null;
        if (!alatpayCheckout) {
          const cannotResume = 'Original ALATPay checkout session data is no longer available in this browser tab. Please use Check Payment Status or start a new payment.';
          setMsg(cannotResume);
          alert(cannotResume);
          setContinuing(false);
          return;
        }
        const bellsReference = payload.bellsReference || pendingTx?.reference || lastInitiatedResult?.reference || '';
        try {
          await launchAlatpayNativeModal(alatpayCheckout, {
            onReportTransaction: (report) => {
              const finalUuid = report?.extractedFinalTxId ?? null;
              if (finalUuid) {
                providerReferenceRef.current = finalUuid;
              }
            },
            onError: (e) => {
              const m = e?.message || t.failedInit;
              setMsg(typeof m === 'string' ? m : t.failedInit);
            },
            onClosed: () => {
              if (navigatedRef.current) return;
              navigatedRef.current = true;
              const base = `/student/payments/callback/${encodeURIComponent(bellsReference)}`;
              const finalUuid = providerReferenceRef.current;
              if (finalUuid && typeof finalUuid === 'string' && finalUuid.trim()) {
                const qs = new URLSearchParams({ providerReference: finalUuid.trim() }).toString();
                navigate(`${base}?${qs}`);
              } else {
                navigate(base);
              }
            },
          });
        } catch (_e: any) {
          const m = _e?.message || t.failedInit;
          setMsg(typeof m === 'string' ? m : t.failedInit);
        } finally {
          setContinuing(false);
        }
        return;
      }
      if (option.resumeMode === 'paystack_redirect') {
        const authUrl = payload.paystackAuthorizationUrl || null;
        if (typeof authUrl === 'string' && authUrl.startsWith('http')) {
          setCheckoutMode('hosted_url_iframe');
          setCheckoutModalUrl(authUrl);
          setCheckoutModalRef(payload.paystackReference || payload.bellsReference || undefined);
          setCheckoutModalAmount(payload.expectedAmountNaira || amt);
          setCheckoutModalInvoiceId(invoiceId);
          setCheckoutModalGateway('Paystack');
          setCheckoutModalOpen(true);
          setContinuing(false);
          return;
        }
        const ref = payload.paystackReference || payload.bellsReference || null;
        if (ref) {
          navigate(`/student/payments/callback/${encodeURIComponent(ref)}`);
          setContinuing(false);
          return;
        }
        const cannotResume = 'Stored Paystack redirect URL is not available for safe resume. Please Check Payment Status or contact Support.';
        setMsg(cannotResume);
        alert(cannotResume);
        setContinuing(false);
        return;
      }
      const genericNoResume = option.reason || 'Unable to continue this payment session.';
      setMsg(genericNoResume);
      alert(genericNoResume);
    } catch (_err: any) {
      const m = _err?.payload?.message || _err?.message || 'Unable to retrieve continue option.';
      setMsg(typeof m === 'string' ? m : 'Unable to retrieve continue option.');
    } finally {
      setContinuing(false);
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
      <div className="w-full space-y-6 py-2">
        <div className="mx-auto max-w-3xl space-y-6">
          <div>
            <Link
              to={invoiceId ? `/student/invoices/${invoiceId}` : '/student/invoices'}
              className="inline-flex items-center gap-1.5 text-body-sm font-medium text-brand-600 transition-colors duration-[var(--dur-micro)] hover:text-brand-700"
            >
              <ArrowLeft className="h-4 w-4" aria-hidden="true" /> {t.backToInvoice}
            </Link>
          </div>

          <PageHeader title={t.title} description={t.subtitle} />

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
                    {t.backToInvoices}
                  </Link>
                }
              />
            </Card>
          ) : (
            <div className="space-y-6">
              <Card className="overflow-hidden">
                <div className="flex items-start gap-3 border-b border-line-100 px-5 py-4">
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-control bg-brand-50 text-brand-600">
                    <Receipt className="h-5 w-5" aria-hidden="true" />
                  </span>
                  <div className="min-w-0">
                    <h2 className="text-card-title text-ink-900">{t.summaryTitle}</h2>
                    {invoice?.invoiceNumber && (
                      <p className="mt-0.5 font-mono text-caption text-ink-500">#{invoice.invoiceNumber}</p>
                    )}
                  </div>
                </div>
                <dl className="divide-y divide-line-100">
                  {[
                    [t.studentLabel, [invoice?.studentName, `${user?.firstName || ''} ${user?.lastName || ''}`.trim()].find(Boolean) || fullName],
                    [t.matricLabel, invoice?.matricNumber || (user as any)?.matricNumber || '—'],
                    [t.feeLabel, invoice?.feeName || invoice?.description || 'Invoice'],
                    [t.sessionLabel, invoice?.session || invoice?.academicSession || '—'],
                    [t.dueLabel, fmt(due)],
                    [t.paidLabel, fmt(paid)],
                    [i18n.payment.processingVia, gatewayLabel || 'Secure Payment'],
                  ].map(([label, value]) => (
                    <div key={String(label)} className="flex items-center justify-between gap-4 px-5 py-3">
                      <dt className="text-body-sm text-ink-500">{label as string}</dt>
                      <dd className="break-all text-right text-body-sm font-medium text-ink-900">{value as string}</dd>
                    </div>
                  ))}
                  <div className="flex items-center justify-between gap-4 bg-brand-50 px-5 py-4">
                    <dt className="text-body-sm font-semibold text-brand-700">{t.outstandingLabel}</dt>
                    <dd className="text-section font-semibold tabular-nums text-brand-700">{fmt(outstanding)}</dd>
                  </div>
                </dl>
              </Card>

              <Card>
                <div className="space-y-4 p-5 sm:p-6">
                  <div className="max-w-sm">
                    <Field
                      label={
                        <span className="inline-flex items-center gap-2">
                          <Calculator className="h-4 w-4" aria-hidden="true" /> {t.toPayLabel}
                        </span>
                      }
                      htmlFor="checkout-amount"
                      helper={t.toPayHint}
                    >
                      <div className="space-y-2">
                        <Input
                          id="checkout-amount"
                          type="number"
                          inputMode="numeric"
                          min={MIN_PARTIAL}
                          step="1"
                          value={amountToPay}
                          onChange={(e) => setAmountToPay(e.target.value)}
                          leadingIcon={<span className="font-semibold">₦</span>}
                        />
                        <div className="flex flex-wrap gap-2">
                          {[Math.min(outstanding, 50000), Math.min(outstanding, 100000), outstanding].map((v, i) => v > 0 && (
                            <Button key={i} type="button" size="sm" variant="tertiary" onClick={() => setAmountToPay(String(v))}>
                              {fmt(v)}
                            </Button>
                          ))}
                        </div>
                      </div>
                    </Field>
                  </div>

                  {errs.length > 0 && (
                    <Alert tone="danger">
                      <ul className="list-inside list-disc space-y-1">
                        {errs.map((e) => (
                          <li key={e}>{e}</li>
                        ))}
                      </ul>
                    </Alert>
                  )}
                  {msg && <Alert tone="danger">{msg}</Alert>}

                  <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line-100 pt-4">
                    <Link
                      to="/student/invoices"
                      className="inline-flex items-center gap-1.5 text-body-sm font-medium text-ink-600 transition-colors duration-[var(--dur-micro)] hover:text-ink-900"
                    >
                      <ArrowLeft className="h-4 w-4" aria-hidden="true" /> {t.backToInvoices}
                    </Link>
                    <Button
                      onClick={proceed}
                      loading={proceeding}
                      disabled={proceeding || errs.length > 0}
                      trailingIcon={<ArrowRight className="h-4 w-4" aria-hidden="true" />}
                    >
                      {proceeding ? t.proceeding : t.proceed}
                    </Button>
                  </div>

                  <p className="inline-flex items-start gap-1.5 text-helper text-ink-500">
                    <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-ink-400" aria-hidden="true" />
                    <span>
                      Your payment is processed securely. Card and bank details are handled by the payment provider and are never stored on our servers.
                    </span>
                  </p>
                </div>
              </Card>

              {showUnresolved && (
                <div className="rounded-card border border-warning-line bg-warning-soft p-5 sm:p-6">
                  <h2 className="flex items-center gap-2 text-section font-semibold text-warning">
                    <AlertTriangle className="h-5 w-5 shrink-0" aria-hidden="true" />{' '}
                    {continueOption?.canResume ? 'Unresolved Payment Attempt' : 'Awaiting Confirmation'}
                  </h2>
                  <p className="mt-1 text-body-sm text-warning">
                    {continueOption?.canResume
                      ? 'You can continue this payment attempt or check its current status below.'
                      : 'Your payment is still being processed. Use Check Payment Status to refresh, or contact the Bursary if it stays unresolved.'}
                  </p>
                  <div className="mt-4 rounded-control border border-warning-line bg-surface px-3 py-2 font-mono text-caption text-ink-700">
                    Reference:&nbsp;
                    <span className="font-semibold">
                      {pendingTx?.reference ||
                        lastInitiatedResult?.reference ||
                        lastInitiatedResult?.alatpay_refs?.bells_reference ||
                        '—'}
                    </span>
                    {gatewayLabel && (
                      <span className="ml-4">
                        Via:&nbsp;<span className="font-semibold">{gatewayLabel}</span>
                      </span>
                    )}
                  </div>
                  <div className="mt-5 flex flex-wrap items-center gap-3">
                    <Button
                      variant="secondary"
                      onClick={checkStatus}
                      loading={checkingStatus}
                      leadingIcon={<CreditCard className="h-4 w-4" aria-hidden="true" />}
                      aria-label="Check Payment Status"
                    >
                      {checkingStatus ? 'Checking…' : 'Check Payment Status'}
                    </Button>
                    {continueOption?.canResume && (
                      <Button
                        accent="gold"
                        onClick={continuePayment}
                        loading={continuing}
                        disabled={continuing || checkingStatus || continueOptionLoading}
                        leadingIcon={<ArrowRight className="h-4 w-4" aria-hidden="true" />}
                        aria-label="Continue Payment"
                      >
                        {continuing ? 'Continuing…' : 'Continue Payment'}
                      </Button>
                    )}
                  </div>
                  {!continueOption?.canResume && !continueOptionLoading && (
                    <p className="mt-4 text-caption leading-relaxed text-warning">
                      If this is not resolved soon, contact the Bursary with the reference above. Do not start a new payment.
                    </p>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
      <HostedCheckoutModal
        isOpen={checkoutModalOpen}
        onClose={() => {
          setCheckoutModalOpen(false);
          setShowUnresolved(true);
        }}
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

export default CheckoutPage;
