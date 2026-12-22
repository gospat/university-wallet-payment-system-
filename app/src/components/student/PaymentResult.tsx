import React from 'react';
import { CheckCircle2, XCircle, Clock, Download, History, RefreshCw, HelpCircle, Mail } from 'lucide-react';
import { i18n } from '../../i18n/en';
import { cn } from '../../lib/cn';
import { Button, buttonClasses, Card } from '../ui';

export interface PaymentResultProps {
  state: 'idle' | 'success' | 'failure' | 'pending';
  data?: {
    amount?: number;
    reference?: string;
    receiptNumber?: string;
    date?: string | Date;
    paystackReference?: string;
    gatewayReference?: string;
    gatewayLabel?: string;
    gateway?: string;
    reason?: string;
  };
  onDownloadReceipt?: () => void;
  onViewHistory?: () => void;
  onTryAgain?: () => void;
  onCheckStatus?: () => void;
  onContactHelp?: () => void;
}

const formatNgn = (n: number | string | null | undefined): string => {
  const v = Number(n ?? 0);
  return new Intl.NumberFormat('en-NG', {
    style: 'currency',
    currency: 'NGN',
    maximumFractionDigits: 2,
  }).format(v);
};

const formatDateTime = (d: string | Date | null | undefined): string => {
  if (!d) return '—';
  const dt = d instanceof Date ? d : new Date(d);
  if (isNaN(dt.getTime())) return '—';
  return dt.toLocaleString('en-NG', {
    year: 'numeric',
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
};

const DetailRow: React.FC<{ label: string; value: React.ReactNode; mono?: boolean }> = ({ label, value, mono }) => (
  <div className="flex items-start justify-between gap-4 border-b border-line-100 py-3 last:border-0">
    <span className="shrink-0 text-body-sm font-medium text-ink-500">{label}</span>
    <span className={cn('break-all text-right text-body-sm font-semibold text-ink-900', mono && 'font-mono')}>
      {value}
    </span>
  </div>
);

const PaymentResult: React.FC<PaymentResultProps> = ({
  state,
  data,
  onDownloadReceipt,
  onViewHistory,
  onTryAgain,
  onCheckStatus,
  onContactHelp,
}) => {
  const t = i18n.paymentResult;

  if (state === 'idle') return null;

  const heroMap = {
    success: { Icon: CheckCircle2, bar: 'bg-success-soft', chip: 'bg-success-soft text-success', title: 'text-success' },
    failure: { Icon: XCircle, bar: 'bg-danger-soft', chip: 'bg-danger-soft text-danger', title: 'text-danger' },
    pending: { Icon: Clock, bar: 'bg-warning-soft', chip: 'bg-warning-soft text-warning', title: 'text-warning' },
  } as const;

  const { Icon, bar, chip, title } = heroMap[state];
  const copy = t[state === 'failure' ? 'failure' : state];

  return (
    <Card className="overflow-hidden">
      <div className={cn('flex items-center gap-4 border-b border-line-100 px-6 py-6 sm:gap-5', bar)}>
        <span className={cn('flex h-14 w-14 shrink-0 items-center justify-center rounded-full', chip)}>
          <Icon className="h-8 w-8" aria-hidden="true" />
        </span>
        <div className="min-w-0">
          <p className="text-caption font-semibold uppercase tracking-wider text-ink-600">Payment Status</p>
          <h1 className={cn('mt-0.5 text-page-title', title)}>{copy.heroTitle}</h1>
          <p className="mt-1 text-body-sm text-ink-600">{copy.heroSubtitle}</p>
        </div>
      </div>

      <div className="space-y-6 p-6 sm:p-8">
        {state === 'success' && (
          <>
            {typeof data?.amount === 'number' && (
              <div className="text-center">
                <p className="text-caption font-semibold uppercase tracking-wider text-ink-500">
                  {t.success.amountLabel}
                </p>
                <p className="mt-1 text-display font-semibold tabular-nums text-ink-900">
                  {formatNgn(data.amount)}
                </p>
              </div>
            )}
            <div className="rounded-control border border-line-100 px-5">
              {data?.reference && (
                <DetailRow label={t.success.referenceLabel} value={data.reference} mono />
              )}
              {data?.receiptNumber && (
                <DetailRow label={t.success.receiptLabel} value={data.receiptNumber} mono />
              )}
              <DetailRow label={i18n.payment.paidVia} value={data?.gatewayLabel || 'Secure Payment'} />
              {data?.date && (
                <DetailRow label={t.success.dateLabel} value={formatDateTime(data.date)} />
              )}
            </div>
            <div className="flex flex-wrap gap-3">
              <Button onClick={onDownloadReceipt} leadingIcon={<Download className="h-4 w-4" />}>
                {t.success.ctaDownload}
              </Button>
              <Button
                variant="secondary"
                onClick={onViewHistory}
                leadingIcon={<History className="h-4 w-4" />}
              >
                {t.success.ctaHistory}
              </Button>
            </div>
          </>
        )}

        {state === 'failure' && (
          <>
            <div className="rounded-control border border-line-100 px-5">
              {data?.reference && (
                <DetailRow label={t.failure.referenceLabel} value={data.reference} mono />
              )}
              {data?.reason && <DetailRow label="Reason" value={data.reason} />}
            </div>
            <div className="flex flex-wrap gap-3">
              <Button onClick={onTryAgain} leadingIcon={<RefreshCw className="h-4 w-4" />}>
                {t.failure.ctaTryAgain}
              </Button>
              <a
                href="mailto:bursary@university.edu.ng"
                onClick={onContactHelp}
                className={buttonClasses('secondary')}
              >
                <Mail className="h-4 w-4" aria-hidden="true" />
                {t.failure.ctaHelp}
              </a>
            </div>
          </>
        )}

        {state === 'pending' && (
          <>
            <div className="rounded-control border border-line-100 px-5">
              {data?.reference && (
                <DetailRow label={t.pending.referenceLabel} value={data.reference} mono />
              )}
              {(data?.gatewayReference || data?.paystackReference) && (
                <DetailRow
                  label="Gateway Reference"
                  value={data.gatewayReference || data.paystackReference}
                  mono
                />
              )}
            </div>
            <div className="flex flex-wrap gap-3">
              <Button onClick={onCheckStatus} leadingIcon={<HelpCircle className="h-4 w-4" />}>
                {t.pending.ctaCheck}
              </Button>
              <Button
                variant="secondary"
                onClick={onViewHistory}
                leadingIcon={<History className="h-4 w-4" />}
              >
                {t.pending.ctaHistory}
              </Button>
            </div>
          </>
        )}
      </div>
    </Card>
  );
};

export default PaymentResult;
