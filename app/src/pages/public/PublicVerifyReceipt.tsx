import React from 'react';
import api from '../../services/api';
import { CheckCircle2, Building2, GraduationCap, CalendarClock, Hash, ArrowLeft, QrCode, Banknote, Search, Link as LinkIcon, AlertTriangle } from 'lucide-react';
import { i18n } from '../../i18n/en';
import UniversityLogo from '../../components/ui/UniversityLogo';
import { Alert, Badge, Button, Card, Field, Input } from '../../components/ui';
import { cn } from '../../lib/cn';

type VerifyState =
  | { status: 'idle' }
  | { status: 'loading' }
  | {
      status: 'ok';
      verified: boolean;
      branding: { name: string; address: string; phone: string; website: string; bankName?: string; bankAccount?: string };
      data: any;
    }
  | { status: 'error'; message: string };

const naira = (v: string | number) => {
  const n = Number(v);
  if (!isFinite(n)) return '—';
  return `₦${n.toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
};

const fmtDate = (d: any) => {
  if (!d) return '—';
  try {
    return new Date(d).toLocaleString('en-NG', { dateStyle: 'full', timeStyle: 'medium' });
  } catch {
    return '—';
  }
};

const PublicVerifyReceiptPage: React.FC<{ initialToken?: string }> = ({ initialToken }) => {
  const [input, setInput] = React.useState(initialToken ?? '');
  const [state, setState] = React.useState<VerifyState>({ status: 'idle' });

  const tokenFromPath = React.useMemo(() => {
    try {
      const m = window.location.pathname.match(/verify-receipt\/([A-Za-z0-9_-]+)/);
      return m ? decodeURIComponent(m[1]) : '';
    } catch {
      return '';
    }
  }, []);

  React.useEffect(() => {
    if (tokenFromPath) {
      setInput(tokenFromPath);
      void runVerify(tokenFromPath);
    }
  }, [tokenFromPath]);

  const runVerify = async (token: string) => {
    const t = token.trim();
    if (!t) {
      setState({ status: 'error', message: 'Please enter or scan a verification token' });
      return;
    }
    setState({ status: 'loading' });
    try {
      const { data } = await api.get(`/public/verify-receipt/${encodeURIComponent(t)}`);
      setState({ status: 'ok', verified: !!data.verified, branding: data.branding || {}, data: data.data || {} });
    } catch (err: any) {
      const msg =
        err?.response?.data?.message ||
        (err?.response?.status === 404 ? 'Receipt not found or verification token invalid' : 'Verification failed. Please try again.');
      setState({ status: 'error', message: msg });
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void runVerify(input);
  };

  const brand = (state as any).branding || {};
  const data = (state as any).data || {};
  const verified = (state as any).verified;

  return (
    <div className="min-h-screen bg-page">
      <div className="mx-auto max-w-3xl px-4 py-10 sm:py-14">
        <div className="mb-6 flex items-center justify-between">
          <a href="/" className="inline-flex items-center gap-2 text-body-sm font-medium text-ink-600 transition-colors duration-[var(--dur-micro)] hover:text-ink-900">
            <ArrowLeft className="h-4 w-4" /> Back to portals
          </a>
        </div>

        <Card className="overflow-hidden">
          <div className="border-b border-line-100 bg-surface p-6 sm:p-8">
            <div className="flex items-start justify-between gap-6">
              <div className="min-w-0">
                <UniversityLogo size="lg" className="mb-4" />
                <h1 className="text-page-title text-ink-900">
                  {brand.name || i18n.app.universityName || 'University Receipt Verification'}
                </h1>
                <p className="mt-1.5 text-body-sm text-ink-500">
                  Verify that a university fee payment receipt is authentic and up-to-date.
                </p>
                {(brand.address || brand.phone || brand.website) ? (
                  <div className="mt-3 space-y-0.5 text-caption text-ink-500">
                    {brand.address && <div>{brand.address}</div>}
                    {(brand.phone || brand.website) && (
                      <div>
                        {brand.phone}
                        {brand.phone && brand.website && ' • '}
                        {brand.website}
                      </div>
                    )}
                  </div>
                ) : null}
              </div>
              <span className="hidden h-14 w-14 shrink-0 items-center justify-center rounded-card bg-brand-50 text-brand-600 sm:flex">
                <QrCode className="h-7 w-7" />
              </span>
            </div>
          </div>

          <div className="p-6 sm:p-8">
            <form onSubmit={handleSubmit} className="space-y-3">
              <Field
                label={(
                  <span className="flex items-center gap-2">
                    <Hash className="h-4 w-4 text-ink-500" /> Verification token or receipt URL
                  </span>
                )}
                htmlFor="verify-token"
              >
                <Input
                  id="verify-token"
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  placeholder="Paste the verification token or full URL from a receipt QR code"
                  className="font-mono"
                  autoFocus
                />
              </Field>
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
                <Button
                  type="submit"
                  loading={state.status === 'loading'}
                  leadingIcon={<Search className="h-4 w-4" />}
                >
                  {state.status === 'loading' ? 'Verifying…' : 'Verify Receipt'}
                </Button>
                <p className="flex items-center gap-1.5 text-caption text-ink-500">
                  <LinkIcon className="h-3.5 w-3.5" />
                  Example: <code className="rounded bg-surface-muted px-1.5 py-0.5">/verify-receipt/REC-…TOKEN…</code>
                </p>
              </div>
            </form>

            <div className="mt-6">
              {state.status === 'idle' && (
                <Alert tone="info" title="How to verify a receipt" icon={<QrCode className="h-5 w-5" />}>
                  Scan the QR code on an official receipt or paste its verification token above.
                </Alert>
              )}

              {state.status === 'error' && (
                <Alert tone="danger" title="Receipt not verified">
                  <p>{state.message}</p>
                  <p className="mt-2 flex items-center gap-1.5">
                    <AlertTriangle className="h-3.5 w-3.5" /> If you believe this is an error, contact Bursary with a copy of the receipt.
                  </p>
                </Alert>
              )}

              {state.status === 'ok' && (
                <div
                  className={cn(
                    'rounded-card border p-5',
                    verified ? 'border-success-line bg-success-soft' : 'border-warning-line bg-warning-soft',
                  )}
                >
                  <div className="mb-5 flex items-start justify-between gap-4">
                    <div className="flex items-start gap-3">
                      <span
                        className={cn(
                          'flex h-10 w-10 shrink-0 items-center justify-center rounded-control text-white',
                          verified ? 'bg-success' : 'bg-warning',
                        )}
                      >
                        {verified ? <CheckCircle2 className="h-5 w-5" /> : <AlertTriangle className="h-5 w-5" />}
                      </span>
                      <div>
                        <p className="text-card-title text-ink-900">
                          {verified ? 'Receipt verified and authentic' : 'Receipt found — but marked as VOIDED'}
                        </p>
                        <p className="mt-0.5 text-body-sm text-ink-600">
                          {verified
                            ? 'This is an official, non-voided receipt issued by the University Bursary.'
                            : 'This receipt was issued but has since been voided. It is no longer valid as proof of payment.'}
                        </p>
                      </div>
                    </div>
                    <Badge tone={verified ? 'success' : 'warning'} className="shrink-0">
                      {verified ? 'VALID' : 'VOIDED'}
                    </Badge>
                  </div>

                  <div className="grid gap-3 sm:grid-cols-2">
                    <div className="rounded-card border border-line-200 bg-surface-muted p-4">
                      <div className="mb-1.5 flex items-center gap-2 text-caption font-semibold uppercase tracking-wide text-ink-500">
                        <Banknote className="h-3.5 w-3.5" /> Amount paid
                      </div>
                      <div className="text-page-title text-ink-900">{naira(data.paidAmount)}</div>
                    </div>
                    <div className="rounded-card border border-line-200 bg-surface-muted p-4">
                      <div className="mb-1.5 flex items-center gap-2 text-caption font-semibold uppercase tracking-wide text-ink-500">
                        <Hash className="h-3.5 w-3.5" /> Receipt number
                      </div>
                      <div className="font-mono text-section text-ink-900">{data.receiptNumber ?? '—'}</div>
                    </div>
                  </div>

                  <div className="mt-3 grid gap-3 sm:grid-cols-2">
                    <div className="rounded-card border border-line-200 bg-surface-muted p-4">
                      <div className="mb-1.5 flex items-center gap-2 text-caption font-semibold uppercase tracking-wide text-ink-500">
                        <GraduationCap className="h-3.5 w-3.5" /> Student
                      </div>
                      <div className="text-body-sm font-semibold text-ink-900">
                        {data.student?.fullName ?? ((`${data.student?.firstName ?? ''} ${data.student?.lastName ?? ''}`.trim()) || '—')}
                      </div>
                      <div className="mt-0.5 font-mono text-caption text-ink-500">
                        {data.student?.matricNumber ?? '—'}
                      </div>
                    </div>
                    <div className="rounded-card border border-line-200 bg-surface-muted p-4">
                      <div className="mb-1.5 flex items-center gap-2 text-caption font-semibold uppercase tracking-wide text-ink-500">
                        <Building2 className="h-3.5 w-3.5" /> Fee / Purpose
                      </div>
                      <div className="text-body-sm font-semibold text-ink-900">
                        {data.invoice?.feeName ?? '—'}
                      </div>
                      <div className="mt-0.5 text-caption text-ink-500">
                        {data.invoice?.invoiceNumber && <span className="mr-2 font-mono">#{data.invoice.invoiceNumber}</span>}
                        {data.invoice?.session && <span className="mr-2">{data.invoice.session}</span>}
                        {data.invoice?.semester && <span>{data.invoice.semester}</span>}
                      </div>
                    </div>
                  </div>

                  <div className="mt-3 grid gap-3 sm:grid-cols-2">
                    <div className="rounded-card border border-line-200 bg-surface-muted p-4">
                      <div className="mb-1.5 flex items-center gap-2 text-caption font-semibold uppercase tracking-wide text-ink-500">
                        <CalendarClock className="h-3.5 w-3.5" /> Date / Time paid
                      </div>
                      <div className="text-body-sm font-semibold text-ink-900">{fmtDate(data.paidAt)}</div>
                    </div>
                    <div className="rounded-card border border-line-200 bg-surface-muted p-4">
                      <div className="mb-1.5 flex items-center gap-2 text-caption font-semibold uppercase tracking-wide text-ink-500">
                        <LinkIcon className="h-3.5 w-3.5" /> Verification URL
                      </div>
                      <div className="break-all rounded-control border border-line-200 bg-surface px-2.5 py-2 font-mono text-caption text-ink-900">
                        {data.qrUrl || window.location.href}
                      </div>
                    </div>
                  </div>

                  <div className="mt-4 rounded-card border border-line-200 bg-surface p-4 text-caption text-ink-600">
                    <p className="mb-1 font-semibold text-ink-700">Disclaimer</p>
                    <p>
                      This verification result is generated in real-time from the University Bursary system. Receipts
                      marked VOIDED are not valid proof of payment. For further confirmation contact{' '}
                      <strong>{brand.name || 'the University Bursary'}</strong>
                      {brand.phone ? ` on ${brand.phone}` : ''}
                      {brand.website ? ` or visit ${brand.website}` : ''}.
                    </p>
                  </div>
                </div>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line-100 bg-surface-muted px-6 py-4 text-caption text-ink-500 sm:px-8 sm:py-5">
            <div>© {new Date().getFullYear()} {brand.name || 'University Payment Platform'}. All rights reserved.</div>
          </div>
        </Card>
      </div>
    </div>
  );
};

export default PublicVerifyReceiptPage;
