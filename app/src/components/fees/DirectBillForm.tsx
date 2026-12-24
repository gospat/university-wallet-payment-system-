import React, { useEffect, useId, useMemo, useState } from 'react';
import { Zap, CreditCard, Send, Copy } from 'lucide-react';
import MatricStudentInput from './MatricStudentInput';
import { Alert, Badge, Button, Field, Input, Select, Textarea } from '../../components/ui';
import { cn } from '../../lib/cn';
import type { MatricStudentResp } from '../../services/adminFees';
import feeApi, {
  type CreateDirectStudentBillInput,
  type DirectStudentBillSuccessResp,
  type FeeOut,
} from '../../services/adminFees';

type ActorRole = 'ADMIN' | 'BURSARY';

interface DirectBillFormProps {
  actorRole: ActorRole;
  onSuccess?: (resp: DirectStudentBillSuccessResp) => void;
  compact?: boolean;
  onCancel?: () => void;
  initialMatric?: string;
}

const fmtNgn = (n: number | string | null | undefined) => {
  const v = Number(n ?? 0);
  return new Intl.NumberFormat('en-NG', {
    style: 'currency',
    currency: 'NGN',
    maximumFractionDigits: 2,
  }).format(v);
};

const fmtDate = (d: string | Date | null | undefined) => {
  if (!d) return '—';
  const dt = d instanceof Date ? d : new Date(d);
  return isNaN(dt.getTime())
    ? '—'
    : dt.toLocaleDateString('en-NG', { day: '2-digit', month: 'short', year: 'numeric' });
};

const toISODate = (s: string | null | undefined) =>
  s ? new Date(s).toISOString().slice(0, 10) : '';

const SectionTitle: React.FC<{ num: 1 | 2 | 3; text: string }> = ({ num, text }) => (
  <div className="mb-3 flex items-center gap-2.5">
    <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-brand-500 text-badge font-bold text-white">
      {num}
    </span>
    <h3 className="text-body font-semibold text-ink-900">{text}</h3>
  </div>
);

const DirectBillForm: React.FC<DirectBillFormProps> = ({
  actorRole,
  onSuccess,
  compact = false,
  onCancel,
  initialMatric = '',
}) => {
  const uid = useId();
  const feeSelectId = `${uid}-fee`;
  const adhocNameId = `${uid}-adhoc-name`;
  const adhocCatId = `${uid}-adhoc-cat`;
  const amountId = `${uid}-amount`;
  const deadlineId = `${uid}-deadline`;
  const noteId = `${uid}-note`;

  const [matric, setMatric] = useState(initialMatric);
  const [resolved, setResolved] = useState<MatricStudentResp | null>(null);
  const [resolveErr, setResolveErr] = useState<string | null>(null);
  useEffect(() => setMatric(initialMatric), [initialMatric]);

  const [mode, setMode] = useState<'existing' | 'adhoc'>('existing');
  const [fees, setFees] = useState<FeeOut[]>([]);
  const [feesLoading, setFeesLoading] = useState(false);
  const [selectedFeeId, setSelectedFeeId] = useState<number | ''>('');

  const [adhocName, setAdhocName] = useState('');
  const [adhocCategory, setAdhocCategory] = useState('OTHER');

  const [overrideAmount, setOverrideAmount] = useState<string>('');
  const [overrideDeadline, setOverrideDeadline] = useState<string>('');
  const [noteToStudent, setNoteToStudent] = useState<string>('');

  const [submitting, setSubmitting] = useState(false);
  const [submitErr, setSubmitErr] = useState<{ title: string; details?: string[] | null } | null>(null);
  const [submitOk, setSubmitOk] = useState<DirectStudentBillSuccessResp | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setFeesLoading(true);
    feeApi
      .listFees({ isActive: true, pageSize: 500, sort: 'name', order: 'asc' })
      .then((r) => {
        if (!cancelled) setFees(r.fees ?? []);
      })
      .finally(() => !cancelled && setFeesLoading(false));
    return () => {
      cancelled = true;
    };
  }, []);

  const selectedFee = useMemo(
    () => fees.find((f) => f.id === selectedFeeId) ?? null,
    [fees, selectedFeeId],
  );

  const effectiveAmount: string = useMemo(() => {
    if (overrideAmount.trim() !== '') return overrideAmount.trim();
    if (mode === 'existing' && selectedFee) return String(selectedFee.amount);
    return '';
  }, [mode, overrideAmount, selectedFee]);

  const effectiveDeadline: string = useMemo(() => {
    if (overrideDeadline) return overrideDeadline;
    if (mode === 'existing' && selectedFee?.paymentDeadline)
      return toISODate(selectedFee.paymentDeadline);
    return '';
  }, [mode, overrideDeadline, selectedFee]);

  const canSubmit: boolean = useMemo(() => {
    if (submitting) return false;
    if (!resolved || resolveErr) return false;
    if (!effectiveAmount) return false;
    const amt = Number(effectiveAmount);
    if (!isFinite(amt) || amt <= 0) return false;
    if (mode === 'existing') return selectedFeeId !== '';
    return adhocName.trim().length >= 2;
  }, [submitting, resolved, resolveErr, effectiveAmount, mode, selectedFeeId, adhocName]);

  const resetOutcome = () => {
    setSubmitErr(null);
    setSubmitOk(null);
    setCopied(false);
  };

  useEffect(() => {
    resetOutcome();
  }, [matric, mode, selectedFeeId, adhocName, overrideAmount, overrideDeadline, noteToStudent]);
  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmit || !resolved) return;
    resetOutcome();
    setSubmitting(true);
    try {
      let body: CreateDirectStudentBillInput;
      const common = {
        matricNumber: matric.trim(),
        overrideDeadline: overrideDeadline || undefined,
        noteToStudent: noteToStudent.trim() || undefined,
      };
      if (mode === 'existing') {
        body = {
          ...common,
          feeId: Number(selectedFeeId),
          overrideAmount:
            overrideAmount.trim() !== '' ? Number(overrideAmount.trim()) : undefined,
        };
      } else {
        body = {
          ...common,
          adhocFeeName: adhocName.trim(),
          adhocFeeCategory: adhocCategory.trim() || 'OTHER',
          overrideAmount: Number(overrideAmount.trim()),
        };
      }
      const resp = await feeApi.createDirectStudentBill(body, {
        idempotencyKey: `direct-bill-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
      });
      setSubmitOk(resp);
      onSuccess?.(resp);
    } catch (err: any) {
      const backendTitle: string = err?.response?.data?.message ?? err?.message?.toString?.() ?? 'Failed to bill student. Please retry.';
      const rawDetails: Array<{ path?: string; message?: string; received?: any }> | undefined = err?.response?.data?.details;
      let details: string[] | null = null;
      if (Array.isArray(rawDetails)) {
        details = rawDetails.slice(0, 8).map((d: any) => {
          const p = d?.path ? `${d.path}: ` : '';
          const m = d?.message ?? 'Invalid value';
          const r = d?.received !== undefined && String(d.received) !== '' ? ` (received: ${JSON.stringify(d.received)})` : '';
          return `${p}${m}${r}`;
        });
        if (rawDetails.length > 8) details.push(`…and ${rawDetails.length - 8} more`);
      }
      setSubmitErr({ title: backendTitle, details });
    } finally {
      setSubmitting(false);
    }
  };

  const copyInv = async () => {
    if (!submitOk) return;
    try {
      await navigator.clipboard.writeText(submitOk.invoiceNumber);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch (_) {
      /* noop */
    }
  };

  return (
    <form onSubmit={handleSubmit} className={cn('space-y-5', !compact && 'px-1')}>
      <div>
        <SectionTitle num={1} text="Identify the Student" />
        <MatricStudentInput
          value={matric}
          onChange={(v) => {
            setMatric(v);
            setResolved(null);
            setResolveErr(null);
          }}
          onResolved={(s, err) => {
            setResolved(s);
            setResolveErr(err);
          }}
          label="Matric Number"
          placeholder="2023/SCI/1001 — press Enter or blur to resolve"
          autoResolveOnMount
          helpText="Enter a currently-enrolled student's official matric number. Only ACTIVE students can receive direct bills."
        />
      </div>

      <div>
        <SectionTitle num={2} text="Choose what to bill" />
        <div className="mb-3 flex gap-1 rounded-control border border-line-200 bg-surface p-1">
          <button
            type="button"
            onClick={() => setMode('existing')}
            aria-pressed={mode === 'existing'}
            className={cn(
              'flex flex-1 items-center justify-center gap-1.5 rounded-control px-3 py-2 text-body-sm font-medium transition-colors',
              mode === 'existing' ? 'bg-brand-500 text-white' : 'text-ink-600 hover:bg-line-100',
            )}
          >
            <CreditCard className="h-4 w-4" aria-hidden />
            Bill from Catalogue
          </button>
          <button
            type="button"
            onClick={() => setMode('adhoc')}
            aria-pressed={mode === 'adhoc'}
            className={cn(
              'flex flex-1 items-center justify-center gap-1.5 rounded-control px-3 py-2 text-body-sm font-medium transition-colors',
              mode === 'adhoc' ? 'bg-brand-500 text-white' : 'text-ink-600 hover:bg-line-100',
            )}
          >
            <Zap className="h-4 w-4" aria-hidden />
            Ad-hoc Charge
          </button>
        </div>

        {mode === 'existing' ? (
          <div className="space-y-2">
            <Field label="Select from active bills catalogue" htmlFor={feeSelectId}>
              <Select
                id={feeSelectId}
                value={String(selectedFeeId)}
                disabled={feesLoading}
                onChange={(e) => {
                  setSelectedFeeId(e.target.value ? Number(e.target.value) : '');
                  if (!overrideAmount) setOverrideAmount('');
                  if (!overrideDeadline && selectedFee?.paymentDeadline) {
                    /* keep cleared */
                  }
                }}
              >
                <option value="">
                  {feesLoading ? 'Loading bills…' : '— Choose a bill from catalogue —'}
                </option>
                {fees.map((f) => (
                  <option key={f.id} value={f.id}>
                    [{f.feeCode}] {f.name} · {f.academicSession} · {fmtNgn(f.amount)}
                  </option>
                ))}
              </Select>
            </Field>
            {selectedFee && (
              <div className="space-y-0.5 rounded-control border border-brand-100 bg-brand-50 px-3 py-2 text-caption text-ink-700">
                <div>
                  <span className="font-semibold">Scope:</span>{' '}
                  {[
                    selectedFee.college,
                    selectedFee.department,
                    selectedFee.program,
                    selectedFee.level ? `${selectedFee.level}L` : null,
                    selectedFee.studentType,
                  ]
                    .filter(Boolean)
                    .join(' · ') || 'Visible to every student'}
                </div>
                {selectedFee.description && (
                  <div className="text-ink-600">{selectedFee.description}</div>
                )}
              </div>
            )}
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <div className="md:col-span-2">
              <Field label="Charge name" htmlFor={adhocNameId} required>
                <Input
                  id={adhocNameId}
                  value={adhocName}
                  onChange={(e) => setAdhocName(e.target.value)}
                  placeholder="e.g. Late Registration Penalty — Semester 1"
                  maxLength={150}
                />
              </Field>
            </div>
            <div>
              <Field
                label="Fee Category code"
                htmlFor={adhocCatId}
                helper="If this category doesn't exist, it will be created automatically."
              >
                <Input
                  id={adhocCatId}
                  className="uppercase"
                  value={adhocCategory}
                  onChange={(e) => setAdhocCategory(e.target.value.toUpperCase())}
                  placeholder="OTHER (default)"
                  maxLength={20}
                  pattern="^[A-Z0-9_]{2,20}$"
                />
              </Field>
            </div>
            <div className="space-y-1.5">
              <span className="block text-label text-ink-700">Assigned by</span>
              <div className="flex h-10 items-center gap-2 rounded-control border border-line-200 bg-surface-muted px-3 text-caption text-ink-600">
                <Badge tone={actorRole === 'BURSARY' ? 'warning' : 'brand'}>{actorRole}</Badge>
                <span>Origin marked on receipt as Direct Bill.</span>
              </div>
            </div>
          </div>
        )}
      </div>

      <div>
        <SectionTitle num={3} text="Amount, due date & notes" />
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          <div>
            <Field
              label="Amount (NGN)"
              htmlFor={amountId}
              required
              helper={
                effectiveAmount ? (
                  <>
                    Bill amount:{' '}
                    <span className="font-semibold tabular-nums text-ink-700">
                      {fmtNgn(effectiveAmount)}
                    </span>
                  </>
                ) : undefined
              }
            >
              <Input
                id={amountId}
                type="number"
                min={0}
                step="0.01"
                value={overrideAmount}
                onChange={(e) => setOverrideAmount(e.target.value)}
                placeholder={
                  mode === 'existing'
                    ? selectedFee
                      ? `Catalogue default: ${fmtNgn(selectedFee.amount)}`
                      : 'Enter amount'
                    : 'e.g. 25000.00'
                }
              />
            </Field>
          </div>
          <div>
            <Field
              label="Payment deadline"
              htmlFor={deadlineId}
              helper={
                effectiveDeadline ? (
                  <>
                    Due on:{' '}
                    <span className="font-medium text-ink-700">{fmtDate(effectiveDeadline)}</span>
                  </>
                ) : undefined
              }
            >
              <Input
                id={deadlineId}
                type="date"
                value={overrideDeadline}
                onChange={(e) => setOverrideDeadline(e.target.value)}
              />
            </Field>
          </div>
          <div className="md:col-span-2">
            <Field label="Note or description to the student (optional)" htmlFor={noteId}>
              <Textarea
                id={noteId}
                rows={2}
                value={noteToStudent}
                onChange={(e) => setNoteToStudent(e.target.value)}
                placeholder="Any specific explanation or instructions (e.g. Pay before course registration closes.)"
                maxLength={500}
              />
            </Field>
          </div>
        </div>
      </div>

      {submitErr && (
        <Alert tone="danger" title={submitErr.title}>
          {submitErr.details && submitErr.details.length > 0 && (
            <ul className="space-y-1">
              {submitErr.details.map((d, i) => (
                <li
                  key={i}
                  className="border-l-2 border-danger-line pl-3 text-helper leading-relaxed"
                >
                  {d}
                </li>
              ))}
            </ul>
          )}
        </Alert>
      )}

      {submitOk && (
        <Alert
          tone="success"
          title={
            submitOk.created
              ? 'Direct bill created & invoice generated'
              : 'Idempotent match — bill already in place for this student'
          }
          action={<Badge tone="success">{submitOk.origin}</Badge>}
        >
          <dl className="grid grid-cols-2 gap-2">
            <div>
              <dt className="opacity-80">Student</dt>
              <dd className="font-medium">{submitOk.studentName}</dd>
            </div>
            <div>
              <dt className="opacity-80">Matric</dt>
              <dd className="font-mono font-medium">{submitOk.matricNumber ?? '—'}</dd>
            </div>
            <div>
              <dt className="opacity-80">Fee</dt>
              <dd className="font-medium">{submitOk.feeName}</dd>
            </div>
            <div>
              <dt className="opacity-80">Amount</dt>
              <dd className="font-semibold tabular-nums">{fmtNgn(submitOk.amount)}</dd>
            </div>
            <div className="col-span-2">
              <dt className="opacity-80">Invoice #</dt>
              <dd className="flex flex-wrap items-center gap-2 font-mono font-bold">
                <span>{submitOk.invoiceNumber}</span>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={copyInv}
                  leadingIcon={<Copy className="h-3 w-3" aria-hidden />}
                >
                  {copied ? 'Copied!' : 'Copy'}
                </Button>
              </dd>
            </div>
            <div>
              <dt className="opacity-80">Assignment #</dt>
              <dd className="font-mono">#{submitOk.assignmentId}</dd>
            </div>
            <div>
              <dt className="opacity-80">Due</dt>
              <dd className="font-medium">{fmtDate(submitOk.deadline)}</dd>
            </div>
          </dl>
          <p className="mt-2 text-helper leading-snug opacity-90">
            This charge now appears on the student's dashboard — both in their{' '}
            <strong>Make Payment</strong> catalogue (pinned top, DIRECT BILL badge) and in their{' '}
            <strong>Payment History / Invoices</strong> list.
          </p>
        </Alert>
      )}

      <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
        {onCancel && (
          <Button type="button" variant="secondary" onClick={onCancel}>
            Cancel
          </Button>
        )}
        <Button
          type="submit"
          loading={submitting}
          disabled={!canSubmit}
          leadingIcon={<Send className="h-4 w-4" aria-hidden />}
        >
          {submitting ? 'Processing…' : 'Assign Bill & Notify Student'}
        </Button>
      </div>
    </form>
  );
};

export default DirectBillForm;
