// =============================================================================
// Admin Fee Pages: Fees list CRUD, Categories CRUD, Assignments wizard, Bulk upload
// -----------------------------------------------------------------------------
// Single shared component AdminFeesPage, mounted for /admin/fees/:tab? and
// /bursary/fees/:tab? via App.tsx (role-based visibility of mutation buttons).
// =============================================================================
import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { useLocation, useParams, useSearchParams } from 'react-router-dom';
import { ChevronDown, ChevronUp, Copy, FileText, Settings2, Trash2, Power } from 'lucide-react';
import PortalShell from '../../components/PortalShell';
import Modal from '../../components/Modal';
import ConfirmAction from '../../components/ConfirmAction';
import DirectBillForm from '../../components/fees/DirectBillForm';
import { useAuth } from '../../context/AuthContext';
import { navCounters, NavCounters, downloadBlob } from '../../services/api';
import {
  adminFees,
  feeCategories as FEE_CATEGORY_PRESETS,
  i18n,
  semesterLabels,
  studentTypes,
} from '../../i18n/en';
import feeApi, {
  type CancelInvoiceInput,
  type CancelInvoiceReasonKey,
  type CategoryOut,
  type CloneFeeInput,
  type CreateAssignmentInput,
  type CreateCategoryInput,
  type CreateFeeInput,
  type FeeOut,
  type FeeAssignmentOut,
  type GenerateResp,
  type DirectStudentBillSuccessResp,
  type MatricStudentResp,
  CANCEL_INVOICE_REASONS,
  cancelInvoice as cancelInvoiceApi,
} from '../../services/adminFees';
import MatricStudentInput from '../../components/fees/MatricStudentInput';
import {
  Alert,
  Badge,
  Button,
  Card,
  CardBody,
  CardHeader,
  CardTitle,
  DropdownMenu,
  EmptyState,
  Field as FormField,
  Input,
  Select,
  Spinner,
  Stat,
  Table,
  TableWrap,
  TBody,
  TD,
  Textarea,
  TH,
  THead,
  TR,
} from '../../components/ui';
import { cn } from '../../lib/cn';

type AlertState = { isOpen: boolean; title: string; message: string; type: 'success' | 'error' | 'info'; details?: string[] | null; };

const fmtNgn = (n: number | string | null | undefined) => {
  const v = Number(n ?? 0);
  return new Intl.NumberFormat('en-NG', { style: 'currency', currency: 'NGN', maximumFractionDigits: 2 }).format(v);
};
const fmtDate = (d: string | Date | null | undefined) => {
  if (!d) return '—';
  const dt = d instanceof Date ? d : new Date(d);
  return isNaN(dt.getTime()) ? '—' : dt.toLocaleDateString('en-NG', { day: '2-digit', month: 'short', year: 'numeric' });
};
const toISODate = (s: string | null | undefined) => (s ? new Date(s).toISOString().slice(0, 10) : '');

// Shared Badge surfaces boolean/active state; the label text carries the meaning.
const BoolPill: React.FC<{ value: boolean; yes?: string; no?: string; }> = ({ value, yes = 'Yes', no = 'No' }) => (
  <Badge tone={value ? 'info' : 'neutral'}>{value ? yes : no}</Badge>
);

const ActivePill: React.FC<{ value: boolean; }> = ({ value }) => (
  <Badge tone={value ? 'success' : 'neutral'}>
    {value ? adminFees.common.active : adminFees.common.inactive}
  </Badge>
);

// ---------------- initialToForm helper (scope-safe, outside component) ----------------
function initialToForm(x: FeeOut | undefined, categories: CategoryOut[]): CreateFeeInput {
  return {
    feeCode: x?.feeCode ?? '',
    name: x?.name ?? '',
    description: x?.description ?? undefined,
    categoryId: x?.categoryId ?? (categories[0]?.id ?? 0),
    academicSession: x?.academicSession ?? undefined,
    college: x?.college ?? undefined,
    department: x?.department ?? undefined,
    program: x?.program ?? undefined,
    studentType: x?.studentType ?? undefined,
    semester: x?.semester ?? undefined,
    isMandatory: x?.isMandatory ?? true,
    isActive: x?.isActive ?? true,
    amount: Number(x?.amount ?? 0) || 0,
    paymentDeadline: x?.paymentDeadline ?? undefined,
  };
}

// ---------------- Fee CRUD: popup modal OR full-page standalone card ----------------
type FeeFormProps = {
  open: boolean;
  kind: 'create' | 'edit';
  initial?: FeeOut;
  categories: CategoryOut[];
  onClose: () => void;
  onSubmit: (body: CreateFeeInput) => Promise<void> | void;
  submitting?: boolean;
  frozen?: boolean;
  /** Render as full-page card (no modal chrome) instead of a popup dialog. */
  standalone?: boolean;
  /** Optional back-link callback (only shown when standalone=true). */
  onBack?: () => void;
};
const FeeForm: React.FC<FeeFormProps> = ({ open, kind, initial, categories, onClose, onSubmit, submitting, frozen, standalone, onBack }) => {
  const t = adminFees.fees;
  const tC = adminFees.common;
  const [form, setForm] = useState<CreateFeeInput>(() => initialToForm(initial, categories));
  const [showAdvanced, setShowAdvanced] = useState(false);
  useEffect(() => { if (open || standalone) { setForm(initialToForm(initial, categories)); setShowAdvanced(kind === 'edit'); } }, [open, standalone, initial, kind, categories]);
  const title = kind === 'create' ? t.createTitle : initial ? t.editTitle(initial.name) : t.createTitle;
  const uid = useId();
  const nameId = `${uid}-name`;
  const categoryId = `${uid}-category`;
  const amountId = `${uid}-amount`;
  const feeCodeId = `${uid}-fee-code`;
  const collegeId = `${uid}-college`;
  const departmentId = `${uid}-department`;
  const programId = `${uid}-program`;
  const studentTypeId = `${uid}-student-type`;
  const semesterId = `${uid}-semester`;
  const deadlineId = `${uid}-deadline`;
  const descriptionId = `${uid}-description`;

  const submitHandler = (e: React.FormEvent) => {
    e.preventDefault();
    void onSubmit(form);
  };

  const previewCode = useMemo(() => {
    const cat = categories.find((c) => c.id === Number(form.categoryId));
    const nameSlug = (form.name || 'fee').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '').toUpperCase().slice(0, 18);
    const code = (cat?.code || cat?.name || 'FEE').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '-').slice(0, 8);
    return `FEE-${code}-${nameSlug}`.slice(0, 32);
  }, [form.name, form.categoryId, categories]);

  const selectedCat = categories.find((c) => c.id === Number(form.categoryId));

  // ---------------- Shared header banner ----------------
  const headerBanner = (
    <div className={standalone ? 'mb-6' : '-mx-5 -mt-5 mb-5'}>
      <div className={cn('bg-navy-800 px-6 py-4 text-white', standalone ? 'rounded-panel' : 'rounded-t-panel')}>
        <div className="flex items-start gap-3.5">
          <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-card border border-white/20 bg-white/10">
            <FileText size={22} strokeWidth={2.1} aria-hidden="true" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-section leading-tight text-white">{title}</h2>
              <span className="inline-flex items-center rounded-badge border border-white/20 bg-white/10 px-2.5 py-0.5 text-badge font-semibold uppercase tracking-wide text-white/90">
                {kind === 'create' ? 'New Bill' : 'Edit Bill'}
              </span>
            </div>
          </div>
        </div>
        {/* Section progress (Bill details → Visibility → Advanced) */}
        <div className="mt-4 flex flex-wrap items-center gap-2 text-caption font-medium">
          <span className="inline-flex items-center gap-1.5 rounded-badge border border-white/20 bg-white/15 px-3 py-1 text-white">
            <span className="flex h-4 w-4 items-center justify-center rounded-full bg-white/25 text-badge font-bold">1</span>
            Bill details
          </span>
          <span className="hidden h-px flex-1 bg-white/15 sm:block" />
          <span className="inline-flex items-center gap-1.5 rounded-badge border border-white/10 bg-white/5 px-3 py-1 text-white/80">
            <span className="flex h-4 w-4 items-center justify-center rounded-full bg-white/10 text-badge font-bold">2</span>
            Visibility
          </span>
          <span className="hidden h-px flex-1 bg-white/15 sm:block" />
          <span className="inline-flex items-center gap-1.5 rounded-badge border border-white/10 bg-white/5 px-3 py-1 text-white/80">
            <span className="flex h-4 w-4 items-center justify-center rounded-full bg-white/10 text-badge font-bold">3</span>
            Advanced
          </span>
        </div>
      </div>
    </div>
  );

  // ---------------- Footer actions (Cancel / Submit) ----------------
  const actions = (
    <div className="flex w-full flex-col items-stretch justify-end gap-2 pt-1 sm:flex-row sm:items-center sm:gap-3">
      <Button type="button" variant="secondary" onClick={onBack ?? onClose}>
        {onBack ? '← Back to Bills' : tC.cancel}
      </Button>
      <Button type="submit" form="fee-form" loading={submitting}>
        {submitting ? tC.submitting : kind === 'create' ? 'Create Bill' : tC.save}
      </Button>
    </div>
  );

  // ---------------- Shared body content (all sections) wrapped in <form> ----------------
  const body = (
    <form id="fee-form" onSubmit={submitHandler} className="space-y-5">
      {/* Section 1: Basics */}
      <Card className="overflow-hidden">
        <CardHeader className="bg-surface-muted">
          <div className="flex items-center gap-3">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-control border border-brand-100 bg-brand-50 text-badge font-bold text-brand-700">01</div>
            <div>
              <CardTitle className="leading-tight">Bill details</CardTitle>
              <p className="mt-0.5 text-caption text-ink-500">Core fields students will see first in the catalogue</p>
            </div>
          </div>
          <span className="hidden md:block">
            <Badge tone="info">Required · 4 fields</Badge>
          </span>
        </CardHeader>
        <CardBody className="grid grid-cols-1 gap-x-6 gap-y-5 md:grid-cols-2">
          <FormField label={t.fieldFeeName} htmlFor={nameId} required>
            <Input
              id={nameId}
              required
              value={form.name}
              onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
              placeholder="e.g. Convocation gown"
            />
          </FormField>
          <FormField label={t.fieldCategory} htmlFor={categoryId} required>
            <Select
              id={categoryId}
              required
              value={String(form.categoryId)}
              onChange={(e) => setForm((f) => ({ ...f, categoryId: Number(e.target.value) }))}
              disabled={frozen}
            >
              <option value="">Select bill category…</option>
              {categories.map((c) => (
                <option key={c.id} value={c.id}>{c.name}</option>
              ))}
            </Select>
            {selectedCat && (
              <div className="flex items-start gap-2 text-caption">
                <span className="inline-flex items-center rounded-control border border-brand-100 bg-brand-50 px-1.5 py-0.5 font-mono text-badge leading-none text-brand-700">{selectedCat.code}</span>
                <span className="leading-snug text-ink-500">{selectedCat.description ? selectedCat.description.slice(0, 100) : 'System category'}</span>
              </div>
            )}
          </FormField>
          <FormField label={t.fieldAmount} htmlFor={amountId} required>
            <Input
              id={amountId}
              required
              type="number"
              min={0}
              step="0.01"
              className="tabular-nums"
              leadingIcon={<span className="text-body-sm font-semibold">₦</span>}
              value={form.amount as any}
              onChange={(e) => setForm((f) => ({ ...f, amount: e.target.value }))}
              disabled={frozen}
              placeholder="0.00"
            />
          </FormField>
          <FormField
            label={t.fieldFeeCode}
            htmlFor={feeCodeId}
            helper={
              kind === 'edit'
                ? 'Bill code cannot be changed after creation.'
                : 'Leave empty — a friendly code is auto-generated. Override if you need a custom code.'
            }
          >
            <div className="relative">
              <span className="pointer-events-none absolute inset-y-0 left-0 flex items-center pl-3 text-badge font-bold uppercase tracking-wide text-ink-400">Code</span>
              <Input
                id={feeCodeId}
                className="border-dashed pl-16 pr-28 font-mono text-body-sm"
                placeholder={previewCode}
                value={form.feeCode}
                onChange={(e) => setForm((f) => ({ ...f, feeCode: e.target.value }))}
                pattern="^[A-Za-z0-9\-_]{0,32}$"
                disabled={kind === 'edit'}
              />
              <div className="pointer-events-none absolute inset-y-0 right-1.5 flex items-center">
                <span className="inline-flex items-center gap-1.5 rounded-control border border-brand-100 bg-brand-50 px-2.5 py-1 text-badge font-semibold uppercase tracking-wide text-brand-700">
                  <span className="h-1.5 w-1.5 rounded-full bg-success" /> Auto
                </span>
              </div>
            </div>
          </FormField>
        </CardBody>
      </Card>

      {/* Section 2: Scope */}
      <Card className="overflow-hidden">
        <CardHeader className="bg-surface-muted">
          <div className="flex items-center gap-3">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-control border border-brand-100 bg-brand-50 text-badge font-bold text-brand-700">02</div>
            <div>
              <CardTitle className="leading-tight">Visibility scope</CardTitle>
              <p className="mt-0.5 text-caption text-ink-500">Narrow who sees this bill — leave blank for every student</p>
            </div>
          </div>
        </CardHeader>
        <CardBody className="space-y-4">
          <div className="grid grid-cols-1 gap-x-6 gap-y-5 md:grid-cols-2">
            <FormField label={t.fieldCollege} htmlFor={collegeId}>
              <Input
                id={collegeId}
                placeholder="All colleges"
                value={form.college ?? ''}
                onChange={(e) => setForm((f) => ({ ...f, college: e.target.value || undefined }))}
              />
            </FormField>
            <FormField label={t.fieldDepartment} htmlFor={departmentId}>
              <Input
                id={departmentId}
                placeholder="All departments"
                value={form.department ?? ''}
                onChange={(e) => setForm((f) => ({ ...f, department: e.target.value || undefined }))}
              />
            </FormField>
            <FormField label={t.fieldProgram} htmlFor={programId}>
              <Input
                id={programId}
                placeholder="All programmes"
                value={form.program ?? ''}
                onChange={(e) => setForm((f) => ({ ...f, program: e.target.value || undefined }))}
              />
            </FormField>
            <FormField label={t.fieldStudentType} htmlFor={studentTypeId}>
              <Select
                id={studentTypeId}
                value={form.studentType ?? ''}
                onChange={(e) => setForm((f) => ({ ...f, studentType: e.target.value || undefined }))}
              >
                <option value="">All student types</option>
                {Object.keys(studentTypes).map((s) => <option key={s} value={s}>{(studentTypes as any)[s] ?? s}</option>)}
              </Select>
            </FormField>
            <div className="md:col-span-2">
              <FormField label={t.fieldSemester} htmlFor={semesterId}>
                <Select
                  id={semesterId}
                  value={form.semester ?? ''}
                  onChange={(e) => setForm((f) => ({ ...f, semester: e.target.value || undefined }))}
                >
                  <option value="">All semesters</option>
                  {Object.keys(semesterLabels).map((s) => <option key={s} value={s}>{(semesterLabels as any)[s] ?? s}</option>)}
                </Select>
              </FormField>
            </div>
          </div>
        </CardBody>
      </Card>

      {/* Section 3: Advanced toggle */}
      <Card className="overflow-hidden">
        <button
          type="button"
          onClick={() => setShowAdvanced((v) => !v)}
          aria-expanded={showAdvanced}
          className="flex w-full items-center justify-between px-5 py-3.5 transition-colors duration-[var(--dur-micro)] hover:bg-surface-muted"
        >
          <div className="flex items-center gap-3">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-control border border-line-200 bg-surface-muted text-badge font-bold text-ink-600">03</div>
            <div className="flex items-center gap-2.5">
              <Settings2 size={15} className="text-ink-500" aria-hidden="true" />
              <div className="text-left">
                <h3 className="text-card-title leading-tight text-ink-900">Advanced settings</h3>
                <p className="mt-0.5 text-caption text-ink-500">Session, description, deadline &amp; flags — tweak when you need precision</p>
              </div>
            </div>
          </div>
          <div className="flex h-8 w-8 items-center justify-center rounded-control border border-line-200 bg-surface-muted text-ink-500">
            {showAdvanced ? <ChevronUp size={15} aria-hidden="true" /> : <ChevronDown size={15} aria-hidden="true" />}
          </div>
        </button>
        {showAdvanced && (
          <div className="grid grid-cols-1 gap-x-6 gap-y-5 border-t border-line-100 bg-surface-muted px-5 py-5 md:grid-cols-2">
            <FormField
              label={t.fieldDeadline}
              htmlFor={deadlineId}
              helper="Catalogue bills are evergreen. Deadlines only apply to direct student bills."
            >
              <Input
                id={deadlineId}
                type="date"
                value={toISODate(form.paymentDeadline)}
                onChange={(e) => setForm((f) => ({ ...f, paymentDeadline: e.target.value || undefined }))}
                disabled={frozen}
              />
            </FormField>
            <div className="md:col-span-2">
              <FormField label={t.fieldDescription} htmlFor={descriptionId}>
                <Textarea
                  id={descriptionId}
                  rows={2}
                  className="resize-none"
                  placeholder="Explain what the bill covers (e.g. Academic gown + cap + scarf to be collected from faculty office)."
                  value={form.description ?? ''}
                  onChange={(e) => setForm((f) => ({ ...f, description: e.target.value || undefined }))}
                />
              </FormField>
            </div>
            <div className="grid grid-cols-1 gap-3 rounded-card border border-line-200 bg-surface px-4 py-3.5 md:col-span-2 md:grid-cols-2">
              <label className="flex cursor-pointer items-center justify-between gap-3 rounded-control border border-transparent px-3 py-2.5 transition-colors duration-[var(--dur-micro)] hover:border-line-200 hover:bg-surface-muted">
                <div className="flex items-center gap-3">
                  <div className="flex h-9 w-9 items-center justify-center rounded-control border border-brand-100 bg-brand-50 text-brand-700">📌</div>
                  <div className="text-left">
                    <div className="text-body-sm font-semibold leading-tight text-ink-900">{t.fieldIsMandatory}</div>
                    <div className="mt-0.5 text-caption text-ink-500">Appears in Outstanding bills for matching students</div>
                  </div>
                </div>
                <input type="checkbox" checked={!!form.isMandatory} onChange={(e) => setForm((f) => ({ ...f, isMandatory: e.target.checked }))} disabled={frozen} className="h-5 w-5 cursor-pointer rounded-control border-line-300 accent-brand-600" />
              </label>
              <label className="flex cursor-pointer items-center justify-between gap-3 rounded-control border border-transparent px-3 py-2.5 transition-colors duration-[var(--dur-micro)] hover:border-line-200 hover:bg-surface-muted">
                <div className="flex items-center gap-3">
                  <div className="flex h-9 w-9 items-center justify-center rounded-control border border-success-line bg-success-soft text-success">✔️</div>
                  <div className="text-left">
                    <div className="text-body-sm font-semibold leading-tight text-ink-900">{t.fieldIsActive}</div>
                    <div className="mt-0.5 text-caption text-ink-500">Untick to hide from catalogue without deleting</div>
                  </div>
                </div>
                <input type="checkbox" checked={!!form.isActive} onChange={(e) => setForm((f) => ({ ...f, isActive: e.target.checked }))} className="h-5 w-5 cursor-pointer rounded-control border-line-300 accent-brand-600" />
              </label>
            </div>
          </div>
        )}
      </Card>
    </form>
  );

  // ---------------- DUAL-MODE RENDER ----------------
  if (standalone) {
    return (
      <div className="w-full">
        {headerBanner}
        <div className="overflow-hidden rounded-panel border border-line-200 bg-surface shadow-card">
          <div className="p-5 md:p-6 lg:p-8">
            {body}
          </div>
          <div className="sticky bottom-0 z-10 border-t border-line-200 bg-surface-muted px-5 py-4 md:px-6 lg:px-8">
            {actions}
          </div>
        </div>
      </div>
    );
  }

  return (
    <Modal
      isOpen={open}
      title={undefined}
      size="xl"
      onClose={onClose}
      footer={actions}
    >
      {headerBanner}
      {body}
    </Modal>
  );
};

const CloneFeeModal: React.FC<{
  open: boolean; fee?: FeeOut; categories?: CategoryOut[]; onClose: () => void; submitting?: boolean;
  onSubmit: (body: CloneFeeInput) => Promise<void> | void;
}> = ({ open, fee, onClose, submitting, onSubmit }) => {
  const t = adminFees.fees;
  const tC = adminFees.common;
  const [form, setForm] = useState<CloneFeeInput>({});
  useEffect(() => {
    if (open && fee) setForm({
      amount: Number(fee.amount) || undefined,
      college: fee.college ?? undefined,
      department: fee.department ?? undefined,
      program: fee.program ?? undefined,
      semester: fee.semester ?? undefined,
    });
  }, [open, fee]);
  const uid = useId();
  const feeCodeId = `${uid}-fee-code`;
  const amountId = `${uid}-amount`;
  const semesterId = `${uid}-semester`;
  const collegeId = `${uid}-college`;
  const departmentId = `${uid}-department`;
  const programId = `${uid}-program`;
  const studentTypeId = `${uid}-student-type`;
  if (!fee) return null;
  const defaultCodePreview = `${fee.feeCode.slice(0, 22)}-V2`;
  return (
    <Modal isOpen={open} title={undefined} size="lg" onClose={onClose} footer={
      <div className="flex w-full flex-col items-stretch justify-end gap-2 pt-1 sm:flex-row sm:items-center sm:gap-3">
        <div className="flex flex-1 items-center gap-2 text-caption text-ink-500">
          <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-brand-500" />
          Empty fields auto-fill from the original bill
        </div>
        <div className="flex items-center gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>{tC.cancel}</Button>
          <Button type="submit" form="clone-form" loading={submitting}>{submitting ? tC.submitting : t.cloneCta}</Button>
        </div>
      </div>
    }>
      {/* Header */}
      <div className="-mx-5 -mt-5 mb-5">
        <div className="rounded-t-panel border-b border-white/10 bg-navy-800 px-6 py-4 text-white">
          <div className="flex items-start gap-3.5">
            <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-card border border-white/20 bg-white/10">
              <ChevronDown size={22} className="-rotate-90" strokeWidth={2.2} aria-hidden="true" />
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-section leading-tight tracking-tight text-white">{t.cloneTitle(fee.name)}</h2>
                <span className="inline-flex items-center rounded-badge border border-white/20 bg-white/10 px-2.5 py-0.5 text-badge font-semibold uppercase tracking-wide text-white/90">Duplicate</span>
              </div>
              <p className="mt-0.5 text-body-sm leading-relaxed text-white/80">
                Duplicating <span className="font-semibold">{fee.name}</span> — adjust the options below to tailor the new copy. Empty fields auto-fill from sensible defaults.
              </p>
            </div>
          </div>
        </div>
      </div>

      {/* Summary row */}
      <dl className="mb-5 grid grid-cols-2 gap-3 md:grid-cols-4">
        {[
          { label: 'Amount', value: `₦${Number(fee.amount).toLocaleString()}` },
          { label: 'Session', value: fee.academicSession },
          { label: 'Scope', value: fee.college || fee.department || fee.program ? (fee.program || fee.department || fee.college)?.slice(0, 22) || 'All' : 'All students' },
          { label: 'Status', value: fee.isActive ? 'Active' : 'Inactive' },
        ].map((s) => (
          <div key={s.label} className="rounded-card border border-line-200 bg-surface-muted px-3.5 py-2.5">
            <dt className="text-badge font-semibold uppercase tracking-wide text-ink-500">{s.label}</dt>
            <dd className="mt-0.5 truncate text-body-sm font-semibold leading-tight text-ink-900">{s.value}</dd>
          </div>
        ))}
      </dl>

      <form id="clone-form" onSubmit={(e) => { e.preventDefault(); onSubmit(form); }}>
        <Card className="overflow-hidden">
          <CardHeader className="bg-surface-muted">
            <div className="flex items-center gap-3">
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-control border border-brand-100 bg-brand-50 text-badge font-bold text-brand-700">01</div>
              <div>
                <CardTitle className="leading-tight">Override values</CardTitle>
                <p className="mt-0.5 text-caption text-ink-500">Leave blank to inherit from the original bill</p>
              </div>
            </div>
            <span className="hidden md:block">
              <Badge tone="neutral">All optional</Badge>
            </span>
          </CardHeader>
          <CardBody className="grid grid-cols-1 gap-x-6 gap-y-5 md:grid-cols-2">
            <FormField label={t.cloneFieldFeeCode} htmlFor={feeCodeId}>
              <div className="relative">
                <span className="pointer-events-none absolute inset-y-0 left-0 flex items-center pl-3 text-badge font-bold uppercase tracking-wide text-ink-400">Code</span>
                <Input id={feeCodeId} className="border-dashed pl-16 pr-28 font-mono text-body-sm" placeholder={defaultCodePreview} value={form.feeCode ?? ''} onChange={(e) => setForm((f) => ({ ...f, feeCode: e.target.value || undefined }))} />
                <div className="pointer-events-none absolute inset-y-0 right-1.5 flex items-center">
                  <span className="inline-flex items-center gap-1.5 rounded-control border border-brand-100 bg-brand-50 px-2.5 py-1 text-badge font-semibold uppercase tracking-wide text-brand-700">
                    <span className="h-1.5 w-1.5 rounded-full bg-success" /> Auto
                  </span>
                </div>
              </div>
            </FormField>
            <FormField label={t.cloneFieldAmount} htmlFor={amountId}>
              <Input id={amountId} type="number" min={0} step="0.01" className="tabular-nums" leadingIcon={<span className="text-body-sm font-semibold">₦</span>} value={(form.amount as any) ?? ''} placeholder={`Original: ₦${Number(fee.amount).toLocaleString()}`} onChange={(e) => setForm((f) => ({ ...f, amount: e.target.value ? Number(e.target.value) : undefined }))} />
            </FormField>
            <FormField label={t.cloneFieldSemester} htmlFor={semesterId}>
              <Select id={semesterId} value={form.semester ?? ''} onChange={(e) => setForm((f) => ({ ...f, semester: e.target.value || undefined }))}>
                <option value="">Keep original ({fee.semester ? (semesterLabels as any)[fee.semester] : 'All'})</option>
                {Object.keys(semesterLabels).map((s) => <option key={s} value={s}>{(semesterLabels as any)[s] ?? s}</option>)}
              </Select>
            </FormField>
            <FormField label={t.cloneFieldCollege} htmlFor={collegeId}>
              <Input id={collegeId} placeholder={`Keep original: ${fee.college || 'All colleges'}`} value={form.college ?? ''} onChange={(e) => setForm((f) => ({ ...f, college: e.target.value || undefined }))} />
            </FormField>
            <FormField label={t.cloneFieldDepartment} htmlFor={departmentId}>
              <Input id={departmentId} placeholder={`Keep original: ${fee.department || 'All departments'}`} value={form.department ?? ''} onChange={(e) => setForm((f) => ({ ...f, department: e.target.value || undefined }))} />
            </FormField>
            <FormField label={t.cloneFieldProgram} htmlFor={programId}>
              <Input id={programId} placeholder={`Keep original: ${fee.program || 'All programmes'}`} value={form.program ?? ''} onChange={(e) => setForm((f) => ({ ...f, program: e.target.value || undefined }))} />
            </FormField>
            <FormField label={t.fieldStudentType} htmlFor={studentTypeId}>
              <Select id={studentTypeId} value={form.studentType ?? ''} onChange={(e) => setForm((f) => ({ ...f, studentType: e.target.value || undefined }))}>
                <option value="">{`Keep original: ${fee.studentType ? (studentTypes as any)[fee.studentType] : 'All types'}`}</option>
                {Object.keys(studentTypes).map((s) => <option key={s} value={s}>{(studentTypes as any)[s] ?? s}</option>)}
              </Select>
            </FormField>
          </CardBody>
        </Card>
      </form>
    </Modal>
  );
};

// ---------------- Category modal ----------------
const CategoryModal: React.FC<{
  open: boolean; kind: 'create' | 'edit'; initial?: CategoryOut; onClose: () => void; onSubmit: (body: CreateCategoryInput) => Promise<void> | void; submitting?: boolean;
}> = ({ open, kind, initial, onClose, onSubmit, submitting }) => {
  const t = adminFees.categories;
  const tC = adminFees.common;
  const [form, setForm] = useState<CreateCategoryInput>({ code: '', name: '', description: '' });
  useEffect(() => { if (open) setForm({ code: initial?.code ?? '', name: initial?.name ?? '', description: initial?.description ?? undefined }); }, [open, initial]);
  const title = kind === 'create' ? t.createTitle : initial ? t.editTitle(initial.name) : t.createTitle;
  const uid = useId();
  const codeId = `${uid}-code`;
  const nameId = `${uid}-name`;
  const descriptionId = `${uid}-description`;
  return (
    <Modal isOpen={open} title={title} onClose={onClose} footer={
      <div className="flex justify-end gap-2">
        <Button type="button" variant="secondary" onClick={onClose}>{tC.cancel}</Button>
        <Button type="submit" form="category-form" loading={submitting}>{submitting ? tC.submitting : tC.save}</Button>
      </div>
    }>
      <form id="category-form" onSubmit={(e) => { e.preventDefault(); onSubmit(form); }} className="space-y-4">
        <FormField label={t.fieldCode} htmlFor={codeId} required>
          <Input id={codeId} required disabled={kind === 'edit' && initial?.isSystemDefault} className="uppercase" value={form.code} onChange={(e) => setForm((f) => ({ ...f, code: e.target.value.toUpperCase() }))} pattern="^[A-Z0-9_]{3,30}$" />
        </FormField>
        <FormField label={t.fieldName} htmlFor={nameId} required>
          <Input id={nameId} required value={form.name} onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))} />
        </FormField>
        <FormField label={t.fieldDescription} htmlFor={descriptionId}>
          <Textarea id={descriptionId} rows={2} value={form.description ?? ''} onChange={(e) => setForm((f) => ({ ...f, description: e.target.value || undefined }))} />
        </FormField>
      </form>
    </Modal>
  );
};

// ---------------- Assignment wizard types ----------------
type AssignmentWizardState = { step: 1 | 2 | 3 | 4 | 5; noteToStudent?: string | null; } & Partial<CreateAssignmentInput>;

// ---------------- Wizard student target: matric input (primary) + numeric studentId fallback ----------------
const StudentTargetField: React.FC<{
  state: AssignmentWizardState;
  set: (patch: Partial<CreateAssignmentInput>) => void;
  label: string;
}> = ({ state, set, label }) => {
  const uid = useId();
  const numericId = `${uid}-student-id`;
  const [matric, setMatric] = useState<string>(
    state.targetStudentId != null ? '' : '',
  );
  const [useNumeric, setUseNumeric] = useState<boolean>(
    state.targetStudentId != null,
  );
  useEffect(() => {
    /* sync: if numeric studentId appears externally, fall back to numeric UI */
    if (state.targetStudentId != null && !useNumeric && matric === '') {
      setUseNumeric(true);
    }
  }, [state.targetStudentId, useNumeric, matric]);

  if (useNumeric) {
    return (
      <div className="space-y-2">
        <FormField label={label} htmlFor={numericId}>
          <Input
            id={numericId}
            type="number"
            value={(state.targetStudentId as any) ?? ''}
            onChange={(e) =>
              set({ targetStudentId: e.target.value ? Number(e.target.value) : undefined })
            }
            placeholder="Internal numeric student ID (e.g. 3)"
          />
        </FormField>
        <Button type="button" variant="link" onClick={() => setUseNumeric(false)}>
          Switch to matric-number search instead
        </Button>
      </div>
    );
  }

  return (
    <div className="space-y-2">
      <MatricStudentInput
        value={matric}
        onChange={(v) => {
          setMatric(v);
          if (v === '') set({ targetStudentId: undefined });
        }}
        onResolved={(s: MatricStudentResp | null, errMsg: string | null) => {
          if (s) set({ targetStudentId: Number(s.id) });
          else if (errMsg) set({ targetStudentId: undefined });
        }}
        label={label}
        placeholder="Enter a matric number, then press Enter or blur the field"
        autoResolveOnMount={false}
      />
      <Button type="button" variant="link" onClick={() => setUseNumeric(true)}>
        Switch to numeric student ID input
      </Button>
    </div>
  );
};

// ---------------- Assignment wizard modal ----------------

const AssignmentWizardModal: React.FC<{
  open: boolean; fees: FeeOut[]; initial?: FeeAssignmentOut; onClose: () => void; onSubmit: (body: CreateAssignmentInput, force: boolean, generateNow: boolean) => Promise<GenerateResp | null | undefined> | void; submitting?: boolean;
}> = ({ open, fees, initial, onClose, onSubmit, submitting }) => {
  const t = adminFees.assignments;
  const tC = adminFees.common;
  const [state, setState] = useState<AssignmentWizardState>({ step: 1 });
  const [force, setForce] = useState(false);
  const [generateNow, setGenerateNow] = useState(false);
  const [result, setResult] = useState<GenerateResp | null>(null);
  const uid = useId();
  const overrideAmountId = `${uid}-override-amount`;
  const overrideDeadlineId = `${uid}-override-deadline`;
  const noteToStudentId = `${uid}-note-to-student`;
  const targetValueId = `${uid}-target-value`;
  const feeSelectId = `${uid}-fee-select`;
  useEffect(() => {
    if (!open) return;
    if (initial) {
      setState({
        step: 5,
        feeId: initial.feeId,
        assignmentType: initial.assignmentType,
        targetStudentId: initial.targetStudentId ?? undefined,
        targetProgramme: initial.targetProgramme ?? undefined,
        targetDepartment: initial.targetDepartment ?? undefined,
        targetFaculty: initial.targetFaculty ?? undefined,
        targetSession: initial.targetSession ?? undefined,
        targetStudentType: initial.targetStudentType ?? undefined,
        overrideAmount: initial.overrideAmount ? Number(initial.overrideAmount) : undefined,
        overrideDeadline: initial.overrideDeadline ?? undefined,
        isActive: initial.isActive,
        noteToStudent: initial.noteToStudent ?? undefined,
      });
      setGenerateNow(false);
    } else setState({ step: 1 });
    setResult(null);
  }, [open, initial]);

  const types: Array<{ value: string; label: string; field: keyof CreateAssignmentInput; labelFn: () => string; }> = [
    { value: 'STUDENT', label: t.typeStudent, field: 'targetStudentId', labelFn: () => t.targetLabelStudent },
    { value: 'PROGRAMME', label: t.typeProgramme, field: 'targetProgramme', labelFn: () => t.targetLabelProgramme },
    { value: 'DEPARTMENT', label: t.typeDepartment, field: 'targetDepartment', labelFn: () => t.targetLabelDepartment },
    { value: 'FACULTY', label: t.typeFaculty, field: 'targetFaculty', labelFn: () => t.targetLabelFaculty },
    { value: 'STUDENT_TYPE', label: t.typeStudentType, field: 'targetStudentType', labelFn: () => t.targetLabelStudentType },
  ];
  const type = types.find((x) => x.value === state.assignmentType);
  const selectedFee = fees.find((f) => f.id === state.feeId);

  const set = (patch: Partial<CreateAssignmentInput>) => setState((s) => ({ ...s, ...patch }));
  const goTo = (step: AssignmentWizardState['step']) => setState((s) => ({ ...s, step }));
  const canProceedTo = (target: AssignmentWizardState['step']) => {
    if (target >= 2 && !state.assignmentType) return false;
    if (target >= 3 && type && (state as any)[type.field] === undefined) return false;
    if (target >= 4 && !state.feeId) return false;
    return true;
  };

  const buildBody = (): CreateAssignmentInput => ({
    feeId: state.feeId!,
    assignmentType: state.assignmentType!,
    targetStudentId: state.targetStudentId,
    targetProgramme: state.targetProgramme,
    targetDepartment: state.targetDepartment,
    targetFaculty: state.targetFaculty,
    targetSession: state.targetSession,
    targetStudentType: state.targetStudentType,
    overrideAmount: state.overrideAmount,
    overrideDeadline: state.overrideDeadline,
    isActive: state.isActive ?? true,
    noteToStudent: state.noteToStudent ?? undefined,
  });

  const isEditMode = !!initial;

  if (isEditMode) {
    const targetValue = type ? (state as any)[type.field] ?? '' : '';
    return (
      <Modal isOpen={open} title={`Edit Bill Assignment #${initial!.id}`} onClose={onClose} footer={
        <div className="flex w-full flex-col items-stretch justify-between gap-2 pt-1 sm:flex-row sm:items-center sm:gap-3">
          <div className="flex items-center gap-2 text-caption text-ink-500">
            <span className="h-1.5 w-1.5 rounded-full bg-warning" aria-hidden="true" />
            Changes apply immediately. Changing amount/deadline affects matching student bill displays.
          </div>
          <div className="flex items-center gap-2">
            <Button variant="secondary" onClick={onClose}>{tC.cancel}</Button>
            <Button
              type="button"
              loading={submitting}
              onClick={async () => {
                const body = buildBody();
                const r = await onSubmit(body, false, false);
                if (r) setResult(r);
              }}
            >
              {submitting ? tC.submitting : 'Save changes'}
            </Button>
          </div>
        </div>
      }>
        <div className="space-y-5">
          <dl className="grid grid-cols-1 gap-3 md:grid-cols-3">
            <div className="rounded-card border border-line-200 bg-surface-muted px-4 py-3">
              <dt className="text-badge font-semibold uppercase tracking-wide text-ink-500">Type</dt>
              <dd className="mt-1 text-body-sm font-semibold leading-tight text-ink-900">{type?.label ?? state.assignmentType}</dd>
            </div>
            <div className="rounded-card border border-line-200 bg-surface-muted px-4 py-3">
              <dt className="text-badge font-semibold uppercase tracking-wide text-ink-500">Fee</dt>
              <dd className="mt-1 truncate text-body-sm font-semibold leading-tight text-ink-900">
                {selectedFee ? `[${selectedFee.feeCode}] ${selectedFee.name}` : '—'}
              </dd>
            </div>
            <div className="rounded-card border border-line-200 bg-surface-muted px-4 py-3">
              <dt className="text-badge font-semibold uppercase tracking-wide text-ink-500">Target</dt>
              <dd className="mt-1 truncate text-body-sm font-semibold leading-tight text-ink-900">
                {type ? `${type.label}=${targetValue}` : '—'}
              </dd>
            </div>
          </dl>

          {result && (
            <Alert tone="success">
              {t.generateResult(result.matchingStudents, result.alreadyInvoiced, result.created, result.skipped)}
            </Alert>
          )}

          <Card className="overflow-hidden">
            <CardHeader className="bg-surface-muted">
              <div className="flex items-center gap-3">
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-control border border-brand-100 bg-brand-50 text-badge font-bold text-brand-700">01</span>
                <div>
                  <CardTitle>Override settings</CardTitle>
                  <p className="mt-0.5 text-helper text-ink-500">Adjust per-assignment overrides and status</p>
                </div>
              </div>
            </CardHeader>
            <CardBody className="space-y-5">
              <div className="grid grid-cols-1 gap-x-6 gap-y-5 md:grid-cols-2">
                <FormField
                  htmlFor={overrideAmountId}
                  label={t.overrideAmount}
                  helper={`Leave blank to use the fee template amount: ${fmtNgn(selectedFee?.amount)}`}
                >
                  <Input
                    id={overrideAmountId}
                    type="number"
                    step="0.01"
                    min={0}
                    leadingIcon={<span className="text-body-sm font-semibold select-none">₦</span>}
                    className="tabular-nums"
                    value={(state.overrideAmount as any) ?? ''}
                    onChange={(e) => set({ overrideAmount: e.target.value ? Number(e.target.value) : undefined })}
                    placeholder="0.00"
                  />
                </FormField>
                <FormField
                  htmlFor={overrideDeadlineId}
                  label={t.overrideDeadline}
                  helper={`Template default: ${fmtDate(selectedFee?.paymentDeadline)}. Leave blank to use template.`}
                >
                  <Input
                    id={overrideDeadlineId}
                    type="date"
                    value={toISODate(state.overrideDeadline)}
                    onChange={(e) => set({ overrideDeadline: e.target.value || undefined })}
                  />
                </FormField>
              </div>
              <FormField htmlFor={noteToStudentId} label="Note to Student">
                <Textarea
                  id={noteToStudentId}
                  rows={3}
                  className="resize-none"
                  placeholder="This note will appear on the generated invoice for the student to see."
                  value={state.noteToStudent ?? ''}
                  onChange={(e) => setState((s) => ({ ...s, noteToStudent: e.target.value || undefined }))}
                />
              </FormField>
              <label className="flex cursor-pointer items-center justify-between gap-3 rounded-control border border-line-200 bg-surface px-3 py-2.5 transition hover:bg-surface-muted">
                <div className="flex items-center gap-3">
                  <div className="flex h-9 w-9 items-center justify-center rounded-control border border-success-line bg-success-soft text-base" aria-hidden="true">✔️</div>
                  <div className="text-left">
                    <div className="text-body-sm font-semibold leading-tight text-ink-900">{adminFees.common.active}</div>
                    <div className="mt-0.5 text-helper text-ink-500">Untick to disable this assignment without deleting it</div>
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={!!state.isActive}
                  onChange={(e) => set({ isActive: e.target.checked })}
                  className="h-5 w-5 cursor-pointer rounded-control border-line-300 accent-brand-600"
                />
              </label>
            </CardBody>
          </Card>
        </div>
      </Modal>
    );
  }

  return (
    <Modal isOpen={open} title={t.wizardTitle} onClose={onClose} footer={
      <div className="flex items-center justify-between">
        <div>
          {state.step > 1 && <Button variant="secondary" onClick={() => goTo(Math.max(1, (state.step as number) - 1) as any)}>Back</Button>}
        </div>
        <div className="flex gap-2">
          <Button variant="secondary" onClick={onClose}>{tC.cancel}</Button>
          {state.step >= 4 && (
            <Button
              type="button"
              loading={submitting}
              onClick={async () => {
                const body = buildBody();
                const r = await onSubmit(body, force, generateNow);
                if (r) setResult(r);
              }}
            >
              {submitting ? tC.submitting : initial ? tC.save : t.generateCta}
            </Button>
          )}
        </div>
      </div>
    }>
      <ol className="mb-4 flex flex-wrap gap-2">
        {['wizardStepType','wizardStepTarget','wizardStepFee','wizardStepOverrides','wizardStepReview'].map((k, idx) => {
          const active = (state.step as number) >= idx + 1;
          return <li key={k} className={cn('rounded-badge px-2 py-1 text-badge font-medium', active ? 'bg-brand-50 text-brand-700' : 'bg-line-100 text-ink-500')}>{(t as any)[k]}</li>;
        })}
      </ol>

      {state.step === 1 && (
        <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
          {types.map((ty) => (
            <button
              key={ty.value}
              type="button"
              onClick={() => { set({ assignmentType: ty.value, targetStudentId: undefined, targetProgramme: undefined, targetDepartment: undefined, targetFaculty: undefined, targetStudentType: undefined }); goTo(2); }}
              className={cn('rounded-control border p-3 text-left text-body transition', state.assignmentType === ty.value ? 'border-brand-500 bg-brand-50' : 'border-line-200 hover:border-line-300')}
            >
              <div className="font-medium text-ink-900">{ty.label}</div>
              <div className="mt-0.5 text-body-sm text-ink-500">{ty.value}</div>
            </button>
          ))}
        </div>
      )}

      {state.step === 2 && type && (
        <div className="space-y-4">
          {type.field === 'targetStudentId' ? (
            <StudentTargetField
              state={state}
              set={set}
              label={type.labelFn()}
            />
          ) : type.field === 'targetStudentType' ? (
            <FormField htmlFor={targetValueId} label={type.labelFn()}>
              <Select id={targetValueId} value={state.targetStudentType ?? ''} onChange={(e) => set({ targetStudentType: e.target.value || undefined })}>
                <option value="">—</option>
                {Object.keys(studentTypes).map((s) => <option key={s} value={s}>{(studentTypes as any)[s] ?? s}</option>)}
              </Select>
            </FormField>
          ) : (
            <FormField htmlFor={targetValueId} label={type.labelFn()}>
              <Input id={targetValueId} value={(state as any)[type.field] ?? ''} onChange={(e) => set({ [type.field]: e.target.value || undefined } as any)} />
            </FormField>
          )}
          <Button type="button" disabled={!canProceedTo(3)} onClick={() => goTo(3)}>Next</Button>
        </div>
      )}

      {state.step === 3 && (
        <div className="space-y-4">
          <FormField htmlFor={feeSelectId} label="Select fee">
            <Select id={feeSelectId} value={String(state.feeId ?? '')} onChange={(e) => set({ feeId: e.target.value ? Number(e.target.value) : undefined })}>
              <option value="">—</option>
              {fees.filter((f) => f.isActive).map((f) => <option key={f.id} value={f.id}>[{f.feeCode}] {f.name} — {f.academicSession} — {fmtNgn(f.amount)}</option>)}
            </Select>
          </FormField>
          <Button type="button" disabled={!canProceedTo(4)} onClick={() => goTo(4)}>Next</Button>
        </div>
      )}

      {state.step === 4 && (
        <div className="space-y-4">
          <h4 className="text-body font-semibold text-ink-900">{t.overrideSection}</h4>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <FormField htmlFor={overrideAmountId} label={t.overrideAmount}>
              <Input id={overrideAmountId} type="number" step="0.01" min={0} leadingIcon={<span className="text-body-sm font-semibold select-none">₦</span>} className="tabular-nums" value={(state.overrideAmount as any) ?? ''} onChange={(e) => set({ overrideAmount: e.target.value ? Number(e.target.value) : undefined })} />
            </FormField>
            <FormField htmlFor={overrideDeadlineId} label={t.overrideDeadline}>
              <Input id={overrideDeadlineId} type="date" value={toISODate(state.overrideDeadline)} onChange={(e) => set({ overrideDeadline: e.target.value || undefined })} />
            </FormField>
          </div>
          <label className="flex items-center gap-2 text-body text-ink-700">
            <input type="checkbox" checked={!!state.isActive} onChange={(e) => set({ isActive: e.target.checked })} className="h-5 w-5 cursor-pointer rounded-control border-line-300 accent-brand-600" />
            {adminFees.common.active}
          </label>
          <div className="space-y-3 border-t border-line-100 pt-4">
            {!initial && (
              <>
                <div>
                  <label className="flex items-center gap-2 text-body text-ink-700">
                    <input type="checkbox" checked={generateNow} onChange={(e) => setGenerateNow(e.target.checked)} className="h-5 w-5 cursor-pointer rounded-control border-line-300 accent-brand-600" />
                    <span className="font-medium">{t.generateCta.replace(' Save & ', '')} immediately after saving</span>
                  </label>
                  <Alert tone="warning" className="mt-2">
                    <strong>Not recommended for the default a-la-carte flow.</strong> Generating now creates UNPAID invoice rows for every matching student upfront. Use this <em>only</em> if you specifically want to track pre-issued invoices per student (e.g. legacy debt rollover). Otherwise, simply save the assignment — students will self-select from the catalogue when they're ready to pay.
                  </Alert>
                </div>
                <label className="flex items-start gap-2 text-body text-ink-700">
                  <input className="mt-0.5 h-5 w-5 cursor-pointer rounded-control border-line-300 accent-brand-600" type="checkbox" checked={force} onChange={(e) => setForce(e.target.checked)} />
                  <div>
                    <div>{t.forceLabel}</div>
                    <div className="text-body-sm text-ink-500">{t.forceHint}</div>
                  </div>
                </label>
              </>
            )}
            <Button type="button" disabled={!canProceedTo(5)} onClick={() => goTo(5)}>Review</Button>
          </div>
        </div>
      )}

      {state.step === 5 && (
        <div className="space-y-4">
          <dl className="grid grid-cols-2 gap-3 text-body">
            <div><dt className="text-body-sm text-ink-500">{adminFees.assignments.headerType}</dt><dd className="font-medium text-ink-900">{type?.label ?? state.assignmentType}</dd></div>
            <div><dt className="text-body-sm text-ink-500">{adminFees.categories.headerFeesCount === 'Linked Fees' ? 'Fee' : 'Fee'}</dt><dd className="font-medium text-ink-900">{fees.find((f) => f.id === state.feeId)?.feeCode ?? '—'}</dd></div>
            <div className="col-span-2"><dt className="text-body-sm text-ink-500">{adminFees.assignments.headerTarget}</dt><dd className="font-medium text-ink-900">{type ? `${type.label} = ${(state as any)[type.field] ?? ''}` : '—'}</dd></div>
            {state.overrideAmount !== undefined && <div><dt className="text-body-sm text-ink-500">{adminFees.assignments.overrideAmount}</dt><dd className="text-ink-900">{fmtNgn(state.overrideAmount)}</dd></div>}
            {state.overrideDeadline !== undefined && <div><dt className="text-body-sm text-ink-500">{adminFees.assignments.overrideDeadline}</dt><dd className="text-ink-900">{toISODate(state.overrideDeadline)}</dd></div>}
          </dl>
          {result && (
            <Alert tone="success">
              {t.generateResult(result.matchingStudents, result.alreadyInvoiced, result.created, result.skipped)}
            </Alert>
          )}
        </div>
      )}
    </Modal>
  );
};

// ---------------- Bulk Upload Wizard ----------------
const UploadWizard: React.FC<{ role: 'ADMIN' | 'BURSARY'; }> = ({ role }) => {
  const t = adminFees.upload;
  const { user } = useAuth();
  const [stageId, setStageId] = useState<string | null>(null);
  const [preview, setPreview] = useState<any>(null);
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [strategy, setStrategy] = useState<'SKIP' | 'UPDATE' | 'ERROR'>('SKIP');
  const [done, setDone] = useState<{ created: number; skipped: number; failed: number; } | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  // Role boundary (staff) + the canonical BULK_UPLOAD_FEES capability. A NORMAL
  // ADMIN without the capability is denied; only a PROTECTED SUPER ADMIN bypasses.
  const perms = (user?.permissions as string[] | undefined) ?? [];
  const isSuperAdmin = user?.role === 'ADMIN' && (user as any)?.isSuperAdmin === true;
  const canImport =
    (role === 'ADMIN' || role === 'BURSARY') && (isSuperAdmin || perms.includes('BULK_UPLOAD_FEES'));

  const onPickFile = async (file: File) => {
    setLoading(true); setErr(null);
    try {
      const stage = await feeApi.uploadStage(file);
      const newStageId = stage?.uploadId ?? stage?.stageId ?? stage?.stage?.stageId ?? stage?.stage?.uploadId ?? null;
      if (!newStageId) throw new Error(t.stageNotFound ?? 'Stage was not created');
      setStageId(newStageId);
      const pv = await feeApi.uploadPreview(newStageId);
      setPreview(pv);
      setStep(2);
    } catch (e: any) { setErr(e?.message ?? t.parseError); }
    finally { setLoading(false); }
  };

  const reloadPreview = useCallback(async () => {
    if (!stageId) return;
    try { const pv = await feeApi.uploadPreview(stageId); setPreview(pv); } catch (e: any) { setErr(e?.message ?? t.stageNotFound); }
  }, [stageId]);
  useEffect(() => { if (stageId && step === 2) reloadPreview(); }, [stageId, step, reloadPreview]);

  const confirm = async () => {
    if (!stageId || !canImport) return;
    setLoading(true); setErr(null);
    try {
      const r = await feeApi.uploadConfirm(stageId, strategy);
      setDone({ created: r?.created ?? 0, skipped: r?.skipped ?? 0, failed: r?.failed ?? 0 });
      setStep(3);
    } catch (e: any) { setErr(e?.message ?? 'Import failed'); }
    finally { setLoading(false); }
  };

  return (
    <Card padded className="space-y-5">
      <div>
        <h2 className="text-card-title text-ink-900">{t.pageTitle}</h2>
        <p className="mt-1 text-body-sm text-ink-500">{t.pageSubtitle}</p>
      </div>

      <ol className="flex gap-2 overflow-x-auto text-caption text-ink-500">
        {[t.step1, t.step2, t.step3].map((s, idx) => (
          <li key={s} className={`whitespace-nowrap rounded-control px-2 py-1 ${(step as number) >= idx + 1 ? 'bg-info-soft text-info' : 'bg-surface-muted text-ink-500'}`}>{s}</li>
        ))}
      </ol>

      {err && <Alert tone="danger">{err}</Alert>}

      {step === 1 && (
        <div className="space-y-4">
          <div className="rounded-card border border-info-line bg-info-soft p-5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="space-y-2">
                <h3 className="text-body-sm font-bold text-info">📋 Before you start — Fee bulk import guide</h3>
                <ul className="max-w-3xl list-disc space-y-1 pl-5 text-body-sm text-ink-700">
                  <li><span className="font-semibold">Required columns:</span> feeCode, name, categoryCode, amount.</li>
                  <li><span className="font-semibold">Optional columns:</span> academicSession, level, collegeCode, departmentCode, programmeCode.</li>
                  <li>Leave <span className="font-mono">collegeCode / departmentCode / programmeCode</span> EMPTY for a GLOBAL fee (every student sees it).</li>
                  <li>Scope by College first if you need a Dept/Programme scoped fee (Dept lives under College; Programme lives under Dept).</li>
                  <li>Match fee categories by <span className="font-mono">categoryCode</span> (TUITION, ACCEPTANCE, LIBRARY, OTHER…) from the Categories tab.</li>
                  <li>Accepted formats: UTF-8 CSV (.csv) or Excel (.xlsx). Amounts accept up to 2 decimal places, NGN only.</li>
                </ul>
              </div>
              <div className="flex shrink-0 flex-wrap gap-2">
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => { void downloadBlob('/fees/template.csv', 'fees-template.csv'); }}
                >
                  📄 Download .CSV Template
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => { void downloadBlob('/fees/template.xlsx', 'fees-template.xlsx'); }}
                >
                  📗 Download .XLSX Template (2 sheets)
                </Button>
              </div>
            </div>
          </div>
          <div>
            <input ref={inputRef} type="file" className="hidden" accept=".csv,.xlsx" onChange={(e) => { const f = e.target.files?.[0]; if (f) onPickFile(f); }} disabled={!canImport || loading} />
            <button type="button" disabled={!canImport || loading} onClick={() => inputRef.current?.click()} className="w-full rounded-card border-2 border-dashed border-line-300 py-10 text-body-sm text-ink-600 transition-colors duration-[var(--dur-micro)] hover:border-brand-400 disabled:opacity-60">
              <div className="font-semibold">{t.dropzone}</div>
              <div className="mx-auto mt-2 max-w-2xl text-caption text-ink-500">{t.sizeLimit}</div>
            </button>
          </div>
        </div>
      )}

      {step === 2 && preview && (
        <div className="space-y-4">
          <h3 className="text-card-title text-ink-900">{t.summary}</h3>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-3">
            <Stat label={t.totalRows} value={preview.totalRows} />
            <Stat label={t.validRows} value={preview.validRows} />
            <Stat label={t.problemRows} value={preview.problemRows} />
            <Stat label={t.withinFileDupes} value={preview.withinFileDupes} />
            <Stat label={t.dbDupes} value={preview.dbDupes} />
            <Stat label={t.missingHeader} value={preview.missingHeaders ? String(preview.missingHeaders) : '—'} />
          </div>
          <div className="flex items-start gap-4">
            <div className="flex-1">
              <h4 className="mb-2 text-body font-semibold text-ink-900">{t.validSample}</h4>
              <div className="max-h-60 overflow-auto">
                <TableWrap>
                  <Table>
                    <THead>
                      <TR>{(preview.validSample?.[0] ? Object.keys(preview.validSample[0]) : []).slice(0, 10).map((k) => <TH key={k}>{k}</TH>)}</TR>
                    </THead>
                    <TBody>
                      {(preview.validSample ?? []).slice(0, 20).map((row: any, idx: number) => (
                        <TR key={idx}>{Object.values(row).slice(0, 10).map((v, i) => <TD key={i}>{String(v ?? '')}</TD>)}</TR>
                      ))}
                    </TBody>
                  </Table>
                </TableWrap>
              </div>
            </div>
            <div className="flex-1">
              <h4 className="mb-2 text-body font-semibold text-ink-900">{t.problemSample}</h4>
              <div className="max-h-60 overflow-auto">
                {(preview.problemSample?.length ?? 0) === 0 ? (
                  <div className="rounded-card border border-line-200 bg-surface p-4 text-body-sm text-ink-500">{t.noErrors}</div>
                ) : (
                  <TableWrap>
                    <Table>
                      <THead><TR>{Object.keys(preview.problemSample[0]).slice(0, 10).map((k) => <TH key={k}>{k}</TH>)}</TR></THead>
                      <TBody>
                        {preview.problemSample.slice(0, 20).map((row: any, idx: number) => (
                          <TR key={idx}>{Object.values(row).slice(0, 10).map((v, i) => <TD key={i}>{String(v ?? '')}</TD>)}</TR>
                        ))}
                      </TBody>
                    </Table>
                  </TableWrap>
                )}
              </div>
              {stageId && (preview.problemRows ?? 0) > 0 && (
                <Button
                  variant="link"
                  size="sm"
                  type="button"
                  className="mt-3"
                  onClick={() => { void feeApi.downloadUploadErrors(stageId).catch(() => {}); }}
                >⬇ {t.errorsCsv}</Button>
              )}
            </div>
          </div>

          <Card className="space-y-3 p-4">
            <h4 className="text-body font-semibold text-ink-900">{t.strategyTitle}</h4>
            <p className="text-body-sm text-ink-500">{t.strategyDesc}</p>
            <label className="flex items-center gap-2 text-body-sm"><input type="radio" checked={strategy === 'SKIP'} onChange={() => setStrategy('SKIP')} />{t.strategySkip}</label>
            <label className="flex items-center gap-2 text-body-sm"><input type="radio" checked={strategy === 'UPDATE'} onChange={() => setStrategy('UPDATE')} />{t.strategyUpdate}</label>
            <label className="flex items-center gap-2 text-body-sm"><input type="radio" checked={strategy === 'ERROR'} onChange={() => setStrategy('ERROR')} />{t.strategyCancel}</label>
            <p className="text-body-sm text-ink-500">{t.confirmDesc(preview.validRows ?? 0, preview.problemRows ?? 0, strategy)}</p>
            <div className="flex justify-end gap-2">
              <Button variant="secondary" size="sm" onClick={() => setStep(1)}>{adminFees.common.cancel}</Button>
              <Button size="sm" disabled={!canImport || loading} loading={loading} onClick={confirm}>{loading ? t.submitting : t.submit}</Button>
            </div>
          </Card>
        </div>
      )}

      {step === 3 && done && (
        <Alert tone="success" title={t.done}>
          <p>{t.doneMessage(done.created, done.skipped, done.failed)}</p>
          <Button variant="secondary" size="sm" type="button" className="mt-2" onClick={() => { setStep(1); setStageId(null); setPreview(null); setDone(null); setStrategy('SKIP'); setErr(null); }}>Start another import</Button>
        </Alert>
      )}
    </Card>
  );
};

// ---------------- AdminFeesPage root ----------------
export type FeeTab = 'fees' | 'categories' | 'assignments' | 'upload' | 'create';

const AdminFeesPage: React.FC<{ role: 'ADMIN' | 'BURSARY'; brand: string; userText: string; onLogout: () => void; goBack: () => void; dashboardTo: string; initialTab?: FeeTab; }> = ({ role, brand, userText, onLogout, goBack, dashboardTo, initialTab }) => {
  const { user } = useAuth();
  const location = useLocation();
  const params = useParams();
  const [searchParams, setSearchParams] = useSearchParams();
  // ADMIN role boundary + the canonical EDIT_FEE capability. A NORMAL ADMIN
  // without EDIT_FEE cannot mutate; only a PROTECTED SUPER ADMIN bypasses.
  const adminPerms = (user?.permissions as string[] | undefined) ?? [];
  const adminIsSuper = user?.role === 'ADMIN' && (user as any)?.isSuperAdmin === true;
  const canMutate = role === 'ADMIN' && (adminIsSuper || adminPerms.includes('EDIT_FEE'));
  const [navCounts, setNavCounts] = useState<NavCounters>({});
  void goBack;
  void dashboardTo;

  useEffect(() => {
    navCounters().then(setNavCounts);
  }, []);

  const paramTab = (params as any).tab as FeeTab | undefined;
  const searchTab = searchParams.get('tab') as FeeTab | null;
  const resolvedTab: FeeTab = (searchTab ?? paramTab ?? initialTab ?? 'fees') as FeeTab;
  const [activeTab, setActiveTab] = useState<FeeTab>(resolvedTab);

  const [alert, setAlert] = useState<AlertState>({ isOpen: false, title: '', message: '', type: 'info', details: null });
  const notify = (title: string, message: string, type: AlertState['type'] = 'success', details?: string[] | null) => setAlert({ isOpen: true, title, message, type, details: details ?? null });
  const onMutateErr = (prefix: string, err: any) => {
    const resp = (err as any)?.response?.data;
    const msg = resp?.message ?? err?.message ?? 'An unexpected error occurred.';
    const rawDetails = resp?.details;
    let details: string[] | undefined;
    if (Array.isArray(rawDetails)) {
      details = rawDetails
        .slice(0, 8)
        .map((d: any) => {
          const p = d?.path ? `${d.path}: ` : '';
          const m = d?.message ?? 'Invalid value';
          const r = d?.received !== undefined && d.received !== '' ? ` (received: ${JSON.stringify(d.received)})` : '';
          return `${p}${m}${r}`;
        });
      if (rawDetails.length > details.length) {
        details.push(`…and ${rawDetails.length - details.length} more issue${rawDetails.length - details.length === 1 ? '' : 's'}`);
      }
    }
    notify(prefix, msg, 'error', details);
  };

  useEffect(() => {
    const newResolvedTab: FeeTab = (searchTab ?? paramTab ?? initialTab ?? 'fees') as FeeTab;
    setActiveTab(newResolvedTab);
  }, [searchTab, paramTab, initialTab]);

  interface DestructiveConfirmState {
    isOpen: boolean;
    title: string;
    description: string;
    resourceLabel: string;
    reasonRequired: boolean;
    confirmVariant: 'danger' | 'warning' | 'primary';
    confirmLabel?: string;
    loading: boolean;
    onConfirm: (payload: { reason?: string }) => Promise<void>;
  }
  const [confirm, setConfirm] = useState<DestructiveConfirmState>({
    isOpen: false,
    title: '',
    description: '',
    resourceLabel: '',
    reasonRequired: true,
    confirmVariant: 'danger',
    confirmLabel: undefined,
    loading: false,
    onConfirm: async () => {},
  });
  const closeConfirm = () => setConfirm((s) => ({ ...s, isOpen: false }));

  // shared
  const [categories, setCategories] = useState<CategoryOut[]>([]);
  const [fees, setFees] = useState<FeeOut[]>([]);

  // ---------------- Fees list state ----------------
  const [feesLoading, setFeesLoading] = useState(false);
  const [feesResp, setFeesResp] = useState<{ total: number; page: number; pageSize: number; } | null>(null);
  const fq = useFeeQueryState();

  const loadCategories = useCallback(async () => {
    try { const r = await feeApi.listCategories({ pageSize: 500 }); setCategories(r.categories ?? []); }
    catch (e) { /* silent */ }
  }, []);
  useEffect(() => { loadCategories(); }, [loadCategories]);

  const loadFees = useCallback(async () => {
    setFeesLoading(true);
    try {
      const r = await feeApi.listFees(fq.query);
      setFees(r.fees ?? []);
      setFeesResp({ total: r.total, page: r.page, pageSize: r.pageSize });
    } catch (e: any) { onMutateErr('Could not load fees', e); }
    finally { setFeesLoading(false); }
  }, [fq.sigkey]);

  useEffect(() => { if (activeTab === 'fees' || activeTab === 'assignments') loadFees(); }, [activeTab, loadFees]);

  const [feeModal, setFeeModal] = useState<{ open: boolean; kind: 'create' | 'edit'; initial?: FeeOut; }>({ open: false, kind: 'create' });
  const [cloneModal, setCloneModal] = useState<{ open: boolean; fee?: FeeOut }>({ open: false });
  const [feeSubmitting, setFeeSubmitting] = useState(false);
  const [catModal, setCatModal] = useState<{ open: boolean; kind: 'create' | 'edit'; initial?: CategoryOut }>({ open: false, kind: 'create' });
  const [catSubmitting, setCatSubmitting] = useState(false);
  const [assignModal, setAssignModal] = useState<{ open: boolean; initial?: FeeAssignmentOut; }>({ open: false });
  const [assignSubmitting, setAssignSubmitting] = useState(false);
  const [directBillModalOpen, setDirectBillModalOpen] = useState(false);

  type CancelInvoiceDialogState = {
    open: boolean;
    submitting: boolean;
    invoiceId: number | null;
    invoiceNumber: string | null;
    studentName: string | null;
    matricNumber: string | null;
    feeName: string | null;
    feeCode: string | null;
    amountDue: number | string | null;
    amountPaid: number | string | null;
    currentStatus: string | null;
    reason: CancelInvoiceReasonKey | '';
    writtenExplanation: string;
  };
  const [cancelInvoiceDlg, setCancelInvoiceDlg] = useState<CancelInvoiceDialogState>({
    open: false,
    submitting: false,
    invoiceId: null,
    invoiceNumber: null,
    studentName: null,
    matricNumber: null,
    feeName: null,
    feeCode: null,
    amountDue: null,
    amountPaid: null,
    currentStatus: null,
    reason: '',
    writtenExplanation: '',
  });
  const cancelReasonId = useId();
  const cancelExplanationId = useId();

  // ---------------- Categories list state ----------------
  const [catsLoading, setCatsLoading] = useState(false);
  const [catsResp, setCatsResp] = useState<{ total: number; page: number; pageSize: number; } | null>(null);
  const cq = useCategoryQueryState();
  const loadCategoriesList = useCallback(async () => {
    setCatsLoading(true);
    try { const r = await feeApi.listCategories(cq.query); setCategories(r.categories ?? []); setCatsResp({ total: r.total, page: r.page, pageSize: r.pageSize }); }
    catch (e: any) { onMutateErr('Could not load categories', e); }
    finally { setCatsLoading(false); }
  }, [cq.sigkey]);
  useEffect(() => { if (activeTab === 'categories') loadCategoriesList(); }, [activeTab, loadCategoriesList]);

  // ---------------- Assignments list state ----------------
  const [assignments, setAssignments] = useState<FeeAssignmentOut[]>([]);
  const [assignResp, setAssignResp] = useState<{ total: number; page: number; pageSize: number; } | null>(null);
  const [assignLoading, setAssignLoading] = useState(false);
  const aq = useAssignmentQueryState();
  const loadAssignments = useCallback(async () => {
    setAssignLoading(true);
    try { const r = await feeApi.listAssignments(aq.query); setAssignments(r.assignments ?? []); setAssignResp({ total: r.total, page: r.page, pageSize: r.pageSize }); }
    catch (e: any) { onMutateErr('Could not load assignments', e); }
    finally { setAssignLoading(false); }
  }, [aq.sigkey]);
  useEffect(() => { if (activeTab === 'assignments') loadAssignments(); }, [activeTab, loadAssignments]);

  return (
    <PortalShell
      role={role}
      activePath={location.pathname + location.search}
      brand={brand}
      userText={userText}
      userEmail={user?.email ?? undefined}
      onLogout={onLogout}
      userPermissions={(user?.permissions as string[]) ?? []}
      showGlobalSearch
      navCounters={navCounts}
    >
      <div className="w-full space-y-6">
        {activeTab !== 'create' && (
          <header className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <h1 className="text-page-title text-ink-900">
                {activeTab === 'fees' && adminFees.fees.pageTitle}
                {activeTab === 'categories' && adminFees.categories.pageTitle}
                {activeTab === 'upload' && adminFees.upload.pageTitle}
                {activeTab === 'assignments' && adminFees.assignments.pageTitle}
              </h1>
              <p className="mt-1 text-body-sm text-ink-500">
                {activeTab === 'fees' && adminFees.fees.pageSubtitle}
                {activeTab === 'categories' && adminFees.categories.pageSubtitle}
                {activeTab === 'upload' && adminFees.upload.pageSubtitle}
                {activeTab === 'assignments' && adminFees.assignments.pageSubtitle}
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <div className="flex rounded-control border border-line-200 bg-surface p-1">
                {(['fees', 'categories', 'assignments', 'upload'] as const).map((t) => {
                  const labelMap = {
                    fees: 'Bills',
                    categories: 'Categories',
                    assignments: 'Bill Assignments',
                    upload: 'Bulk Upload',
                  };
                  return (
                    <button
                      key={t}
                      onClick={() => setSearchParams({ tab: t })}
                      className={`rounded-control px-3 py-1.5 text-body-sm font-medium transition-colors duration-[var(--dur-micro)] ${
                        activeTab === t
                          ? 'bg-brand-500 text-white'
                          : 'text-ink-700 hover:bg-surface-muted'
                      }`}
                    >
                      {labelMap[t]}
                    </button>
                  );
                })}
              </div>
              {activeTab === 'fees' && canMutate && (
                <Button onClick={() => setSearchParams({ tab: 'create' })}>{adminFees.common.createFee}</Button>
              )}
              {activeTab === 'categories' && canMutate && (
                <Button onClick={() => { setSearchParams({ tab: 'categories' }); setCatModal({ open: true, kind: 'create' }); }}>{adminFees.common.createCategory}</Button>
              )}
            {canMutate && (
              <Button
                type="button"
                variant="secondary"
                onClick={() => setDirectBillModalOpen(true)}
                title="Bill one specific student by matric number (shortcut — no assignment wizard needed)"
              >
                ⚡ Bill a Student (Direct)
              </Button>
            )}
          </div>
        </header>
        )}

        {activeTab === 'create' && canMutate && (
          <FeeForm
            open={false}
            kind="create"
            categories={categories}
            standalone
            onBack={() => setSearchParams({ tab: 'fees' })}
            onClose={() => setSearchParams({ tab: 'fees' })}
            submitting={feeSubmitting}
            onSubmit={async (body) => {
              setFeeSubmitting(true);
              try {
                let displayCode: string = body.feeCode || (body.name || 'New bill').slice(0, 24);
                const r = await feeApi.createFee(body);
                displayCode = (r as any)?.fee?.feeCode || displayCode;
                notify('Fee created', displayCode, 'success');
                setSearchParams({ tab: 'fees' });
                await loadFees();
              } catch (e: any) { onMutateErr('Create failed', e); }
              finally { setFeeSubmitting(false); }
            }}
          />
        )}

        {activeTab === 'fees' && (
          <FeesList
            fq={fq}
            loading={feesLoading}
            resp={feesResp}
            fees={fees}
            categories={categories}
            canMutate={canMutate}
            onEdit={(f) => setFeeModal({ open: true, kind: 'edit', initial: f })}
            onClone={(f) => setCloneModal({ open: true, fee: f })}
            onActivate={async (f) => { try { await feeApi.activateFee(f.id); notify('Fee activated', `${f.feeCode} active now`, 'success'); await loadFees(); } catch (e: any) { onMutateErr('Activate failed', e); } }}
            onDisable={(f) => {
              setConfirm({
                isOpen: true,
                title: 'Disable Fee',
                description: 'Disabling this fee will prevent it from being assigned to students or cohorts.',
                resourceLabel: `Fee: ${f.feeCode} — ${f.name}`,
                reasonRequired: true,
                confirmVariant: 'danger',
                confirmLabel: adminFees.fees.disableAction,
                loading: false,
                onConfirm: async (_payload) => {
                  setConfirm((s) => ({ ...s, loading: true }));
                  try {
                    await feeApi.disableFee(f.id);
                    notify('Fee disabled', `${f.feeCode} inactive`, 'info');
                    closeConfirm();
                    await loadFees();
                  } catch (e: any) {
                    setConfirm((s) => ({ ...s, loading: false }));
                    onMutateErr('Disable failed', e);
                  }
                },
              });
            }}
            onDelete={(f) => {
              setConfirm({
                isOpen: true,
                title: 'Delete Bill (permanent)',
                description: 'Permanently removes this bill from the catalogue. Cannot be undone. If this bill already has assigned students, invoices, or paid transactions, you will see an error with specific counts — use Disable (soft-deactivate) instead to preserve history.',
                resourceLabel: `Bill: ${f.feeCode} — ${f.name}`,
                reasonRequired: false,
                confirmVariant: 'danger',
                confirmLabel: 'Delete bill',
                loading: false,
                onConfirm: async (_payload) => {
                  setConfirm((s) => ({ ...s, loading: true }));
                  try {
                    await feeApi.deleteFee(f.id);
                    notify('Bill deleted', `${f.feeCode} — ${f.name}`, 'success');
                    closeConfirm();
                    await loadFees();
                  } catch (e: any) {
                    setConfirm((s) => ({ ...s, loading: false }));
                    onMutateErr('Delete bill failed', e);
                  }
                },
              });
            }}
          />
        )}

        {activeTab === 'categories' && (
          <CategoriesList
            cq={cq}
            loading={catsLoading}
            resp={catsResp}
            categories={categories}
            canMutate={canMutate}
            onEdit={(c) => setCatModal({ open: true, kind: 'edit', initial: c })}
            onDelete={(c) => {
              setConfirm({
                isOpen: true,
                title: 'Delete Fee Category',
                description: adminFees.common.deleteConfirm,
                resourceLabel: `Category: ${c.code} — ${c.name}`,
                reasonRequired: true,
                confirmVariant: 'danger',
                confirmLabel: adminFees.common.deleteCta,
                loading: false,
                onConfirm: async (_payload) => {
                  setConfirm((s) => ({ ...s, loading: true }));
                  try {
                    await feeApi.deleteCategory(c.id);
                    notify('Category deleted', c.name, 'success');
                    closeConfirm();
                    await loadCategoriesList();
                  } catch (e: any) {
                    setConfirm((s) => ({ ...s, loading: false }));
                    onMutateErr('Delete failed', { message: (c._count?.fees ? adminFees.categories.deleteFailed(c._count.fees) : e?.message) ?? 'Could not delete' });
                  }
                },
              });
            }}
          />
        )}

        {activeTab === 'assignments' && (
          <AssignmentsList
            aq={aq}
            loading={assignLoading}
            resp={assignResp}
            assignments={assignments}
            canMutate={canMutate}
            onEdit={(a) => setAssignModal({ open: true, initial: a })}
            onGenerate={async (a, force) => {
              try { const r = await feeApi.generateInvoices(a.id, force); notify('Invoices generated', adminFees.assignments.generateResult(r.matchingStudents, r.alreadyInvoiced, r.created, r.skipped), 'success'); await loadAssignments(); }
              catch (e: any) { onMutateErr('Generate failed', e); }
            }}
            onToggleActive={async (a) => {
              try {
                if (a.isActive) {
                  await feeApi.disableAssignment(a.id);
                } else {
                  await feeApi.enableAssignment(a.id);
                }
                await loadAssignments();
              } catch (e: any) {
                onMutateErr('Toggle active failed', e);
              }
            }}
            onDelete={async (a) => {
              const ok = window.confirm('Cannot be undone. Related UNPAID invoices removed.');
              if (!ok) return;
              try {
                await feeApi.deleteAssignment(a.id);
                await loadAssignments();
              } catch (e: any) {
                onMutateErr('Delete assignment failed', e);
              }
            }}
            onCancelInvoice={(a) => {
              if (!a.invoice?.id) return;
              setCancelInvoiceDlg({
                open: true,
                submitting: false,
                invoiceId: a.invoice.id,
                invoiceNumber: a.invoice.invoiceNumber ?? null,
                studentName: a.targetStudent ? `${a.targetStudent.firstName ?? ''} ${a.targetStudent.lastName ?? ''}`.trim() || null : null,
                matricNumber: a.targetStudent?.matricNumber ?? null,
                feeName: a.fee?.name ?? null,
                feeCode: a.fee?.feeCode ?? null,
                amountDue: a.overrideAmount ?? (a.invoice as any)?.amountDue ?? a.fee?.amount ?? null,
                amountPaid: Number((a.invoice as any)?.amountPaid ?? 0),
                currentStatus: String(a.invoice.status ?? 'UNKNOWN'),
                reason: '',
                writtenExplanation: '',
              });
            }}
          />
        )}

        {activeTab === 'upload' && <UploadWizard role={role} />}
      </div>

      <FeeForm
        open={feeModal.open}
        kind={feeModal.kind}
        initial={feeModal.initial}
        categories={categories}
        submitting={feeSubmitting}
        frozen={(feeModal.initial?._count?.invoices ?? 0) > 0 && feeModal.kind === 'edit'}
        standalone={false}
        onClose={() => {
          setFeeModal((x) => ({ ...x, open: false }));
          if (searchTab === 'create') setSearchParams({ tab: 'fees' });
        }}
        onSubmit={async (body) => {
          setFeeSubmitting(true);
          try {
            let displayCode: string = body.feeCode || (body.name || 'New bill').slice(0, 24);
            if (feeModal.kind === 'create') {
              const r = await feeApi.createFee(body);
              displayCode = (r as any)?.fee?.feeCode || displayCode;
              notify('Fee created', displayCode, 'success');
            } else if (feeModal.initial) {
              await feeApi.updateFee(feeModal.initial.id, body);
              displayCode = body.feeCode || feeModal.initial.feeCode;
              notify('Fee updated', displayCode, 'success');
            }
            setFeeModal({ open: false, kind: 'create' });
            if (searchTab === 'create') setSearchParams({ tab: 'fees' });
            await loadFees();
          } catch (e: any) { onMutateErr(feeModal.kind === 'create' ? 'Create failed' : 'Update failed', e); }
          finally { setFeeSubmitting(false); }
        }}
      />

      <CloneFeeModal
        open={cloneModal.open}
        fee={cloneModal.fee}
        categories={categories}
        submitting={feeSubmitting}
        onClose={() => setCloneModal({ open: false })}
        onSubmit={async (body) => {
          if (!cloneModal.fee) return;
          setFeeSubmitting(true);
          try {
            const r = await feeApi.cloneFee(cloneModal.fee.id, body);
            const newCode = (r as any)?.fee?.feeCode || cloneModal.fee.feeCode;
            notify('Fee cloned', newCode, 'success');
            setCloneModal({ open: false });
            await loadFees();
          }
          catch (e: any) { onMutateErr('Clone failed', e); }
          finally { setFeeSubmitting(false); }
        }}
      />

      <CategoryModal
        open={catModal.open}
        kind={catModal.kind}
        initial={catModal.initial}
        submitting={catSubmitting}
        onClose={() => setCatModal({ open: false, kind: 'create' })}
        onSubmit={async (body) => {
          setCatSubmitting(true);
          try {
            if (catModal.kind === 'create') { await feeApi.createCategory(body); notify('Category created', body.code, 'success'); }
            else if (catModal.initial) { await feeApi.updateCategory(catModal.initial.id, body); notify('Category updated', body.code, 'success'); }
            setCatModal({ open: false, kind: 'create' });
            await loadCategoriesList();
          } catch (e: any) { onMutateErr(catModal.kind === 'create' ? 'Create failed' : 'Update failed', e); }
          finally { setCatSubmitting(false); }
        }}
      />

      <AssignmentWizardModal
        open={assignModal.open}
        fees={fees}
        initial={assignModal.initial}
        submitting={assignSubmitting}
        onClose={() => setAssignModal({ open: false })}
        onSubmit={async (body, force, generateNow) => {
          setAssignSubmitting(true);
          try {
            let created: FeeAssignmentOut | null = null;
            if (assignModal.initial) { await feeApi.updateAssignment(assignModal.initial.id, body); }
            else { const r = await feeApi.createAssignment(body); created = r.assignment; }
            await loadAssignments();
            let result: GenerateResp | null = null;
            if (generateNow && (created || assignModal.initial)) {
              const id = created?.id ?? assignModal.initial!.id;
              result = await feeApi.generateInvoices(id, force);
              notify('Assignment saved', adminFees.assignments.generateResult(result.matchingStudents, result.alreadyInvoiced, result.created, result.skipped), 'success');
              setAssignModal({ open: false });
              return result;
            }
            notify('Assignment saved', 'Assignment saved successfully', 'success');
            setAssignModal({ open: false });
            return null;
          } catch (e: any) { onMutateErr(assignModal.initial ? 'Update failed' : 'Create failed', e); return null; }
          finally { setAssignSubmitting(false); }
        }}
      />

      <ConfirmAction
        isOpen={confirm.isOpen}
        onClose={closeConfirm}
        onConfirm={confirm.onConfirm}
        title={confirm.title}
        description={confirm.description}
        resourceLabel={confirm.resourceLabel}
        reasonRequired={confirm.reasonRequired}
        confirmVariant={confirm.confirmVariant}
        confirmLabel={confirm.confirmLabel}
        loading={confirm.loading}
      />

      <Modal isOpen={alert.isOpen} title={alert.title} onClose={() => setAlert({ ...alert, isOpen: false })}
        footer={
          <div className="w-full flex justify-end">
            <Button
              type="button"
              onClick={() => setAlert({ ...alert, isOpen: false })}
            >
              OK
            </Button>
          </div>
        }
      >
        <Alert
          tone={alert.type === 'error' ? 'danger' : alert.type === 'success' ? 'success' : 'info'}
          title={alert.message}
        >
          {alert.details && alert.details.length > 0 && (
            <ul className="mt-3 space-y-1.5">
              {alert.details.map((d, i) => (
                <li key={i} className="ml-0.5 border-l-2 border-line-300 pl-3 text-caption leading-relaxed">
                  <span className="opacity-80">{d}</span>
                </li>
              ))}
            </ul>
          )}
        </Alert>
      </Modal>

      <Modal
        isOpen={directBillModalOpen}
        title="Bill a Specific Student by Matric (Direct)"
        size="lg"
        onClose={() => setDirectBillModalOpen(false)}
      >
        <p className="mb-4 text-body-sm text-ink-500">
          One-click shortcut for raising a targeted charge for a single student. The bill appears on
          their Make Payment catalogue (pinned top, DIRECT BILL badge) and in their invoices list
          immediately after submit.
        </p>
        <DirectBillForm
          actorRole={role}
          onCancel={() => setDirectBillModalOpen(false)}
          onSuccess={async (_r: DirectStudentBillSuccessResp) => {
            void loadAssignments();
            window.setTimeout(() => {
              setDirectBillModalOpen(false);
              notify(
                'Direct bill issued',
                `Invoice generated. Switch to the Assignments tab to see ${_r.matricNumber ?? ''}.`,
                'success',
              );
            }, 600);
          }}
        />
      </Modal>

      <Modal
        isOpen={cancelInvoiceDlg.open}
        title="Cancel Invoice"
        size="md"
        onClose={() => {
          if (!cancelInvoiceDlg.submitting) {
            setCancelInvoiceDlg((s) => ({ ...s, open: false }));
          }
        }}
        footer={
          <div className="w-full flex justify-end gap-2">
            <Button
              type="button"
              variant="secondary"
              disabled={cancelInvoiceDlg.submitting}
              onClick={() => {
                setCancelInvoiceDlg((s) => ({ ...s, open: false }));
              }}
            >
              Close
            </Button>
            <Button
              type="button"
              variant="destructive"
              loading={cancelInvoiceDlg.submitting}
              disabled={
                cancelInvoiceDlg.submitting ||
                !cancelInvoiceDlg.reason ||
                (cancelInvoiceDlg.reason === 'OTHER' && cancelInvoiceDlg.writtenExplanation.trim().length < 1)
              }
              onClick={async () => {
                if (!cancelInvoiceDlg.invoiceId) return;
                if (!cancelInvoiceDlg.reason) return;
                if (
                  cancelInvoiceDlg.reason === 'OTHER' &&
                  cancelInvoiceDlg.writtenExplanation.trim().length < 1
                ) {
                  return;
                }
                setCancelInvoiceDlg((s) => ({ ...s, submitting: true }));
                try {
                  const body: CancelInvoiceInput = {
                    reason: cancelInvoiceDlg.reason,
                    writtenExplanation:
                      cancelInvoiceDlg.reason === 'OTHER'
                        ? cancelInvoiceDlg.writtenExplanation.trim()
                        : undefined,
                  };
                  const r = await cancelInvoiceApi(cancelInvoiceDlg.invoiceId, body);
                  notify(
                    'Invoice cancelled',
                    `${r.invoice.invoiceNumber ?? 'Invoice #' + r.invoice.id} has been cancelled and is no longer payable. Audit #${r.auditId}.`,
                    'success',
                  );
                  setCancelInvoiceDlg({
                    open: false,
                    submitting: false,
                    invoiceId: null,
                    invoiceNumber: null,
                    studentName: null,
                    matricNumber: null,
                    feeName: null,
                    feeCode: null,
                    amountDue: null,
                    amountPaid: null,
                    currentStatus: null,
                    reason: '',
                    writtenExplanation: '',
                  });
                  await loadAssignments();
                } catch (e: any) {
                  onMutateErr('Cancel invoice failed', e);
                  setCancelInvoiceDlg((s) => ({ ...s, submitting: false }));
                }
              }}
            >
              {cancelInvoiceDlg.submitting ? 'Cancelling…' : 'Cancel Invoice'}
            </Button>
          </div>
        }
      >
        <div className="space-y-5 text-sm">
          <Alert tone="warning">
            <div className="mb-1 font-semibold">⚠ This action is irreversible.</div>
            <div>
              Cancelling this invoice will prevent the student from making any payment against it.
              The invoice (and its full transaction history) will <strong>remain in the system for audit purposes</strong>.
              Cancelling does not issue a refund, does not modify amountPaid, and does not create a receipt.
            </div>
          </Alert>

          <dl className="grid grid-cols-2 gap-x-4 gap-y-3 rounded-card border border-line-200 bg-surface-muted px-4 py-3">
            <div>
              <dt className="text-badge font-semibold uppercase tracking-wide text-ink-500">Invoice</dt>
              <dd className="mt-0.5 font-mono text-ink-900">{cancelInvoiceDlg.invoiceNumber ?? '—'}</dd>
            </div>
            <div>
              <dt className="text-badge font-semibold uppercase tracking-wide text-ink-500">Current status</dt>
              <dd className="mt-0.5">
                <Badge tone="neutral">
                  {cancelInvoiceDlg.currentStatus ?? 'UNKNOWN'}
                </Badge>
              </dd>
            </div>
            <div>
              <dt className="text-badge font-semibold uppercase tracking-wide text-ink-500">Student</dt>
              <dd className="mt-0.5 text-ink-900">{cancelInvoiceDlg.studentName ?? '—'}</dd>
            </div>
            <div>
              <dt className="text-badge font-semibold uppercase tracking-wide text-ink-500">Matric</dt>
              <dd className="mt-0.5 font-mono text-brand-700">{cancelInvoiceDlg.matricNumber ?? '—'}</dd>
            </div>
            <div>
              <dt className="text-badge font-semibold uppercase tracking-wide text-ink-500">Fee</dt>
              <dd className="mt-0.5 text-ink-900">
                {cancelInvoiceDlg.feeCode ? (
                  <span className="font-mono text-ink-900">{cancelInvoiceDlg.feeCode}</span>
                ) : null}
                {cancelInvoiceDlg.feeCode && cancelInvoiceDlg.feeName ? ' · ' : null}
                {cancelInvoiceDlg.feeName ?? '—'}
              </dd>
            </div>
            <div />
            <div>
              <dt className="text-badge font-semibold uppercase tracking-wide text-ink-500">Amount due</dt>
              <dd className="mt-0.5 font-semibold text-ink-900">{fmtNgn(cancelInvoiceDlg.amountDue ?? 0)}</dd>
            </div>
            <div>
              <dt className="text-badge font-semibold uppercase tracking-wide text-ink-500">Amount paid</dt>
              <dd className={`mt-0.5 font-semibold ${
                Number(cancelInvoiceDlg.amountPaid ?? 0) === 0
                  ? 'text-success'
                  : 'text-danger'
              }`}>
                {fmtNgn(cancelInvoiceDlg.amountPaid ?? 0)}
                {Number(cancelInvoiceDlg.amountPaid ?? 0) !== 0 && (
                  <span className="block text-caption font-normal">Cannot cancel — invoice has payments</span>
                )}
              </dd>
            </div>
          </dl>

          <FormField label="Cancellation reason" htmlFor={cancelReasonId} required>
            <Select
              id={cancelReasonId}
              value={cancelInvoiceDlg.reason}
              onChange={(e) => setCancelInvoiceDlg((s) => ({
                ...s,
                reason: (e.target.value as CancelInvoiceReasonKey) || '',
              }))}
            >
              <option value="">Select a reason…</option>
              {CANCEL_INVOICE_REASONS.map((r) => (
                <option key={r.key} value={r.key}>{r.label}</option>
              ))}
            </Select>
          </FormField>

          {cancelInvoiceDlg.reason === 'OTHER' && (
            <FormField
              label="Written explanation"
              htmlFor={cancelExplanationId}
              required
              helper={`${cancelInvoiceDlg.writtenExplanation.length} / 2000`}
            >
              <Textarea
                id={cancelExplanationId}
                rows={3}
                maxLength={2000}
                value={cancelInvoiceDlg.writtenExplanation}
                onChange={(e) => setCancelInvoiceDlg((s) => ({ ...s, writtenExplanation: e.target.value }))}
                placeholder="Explain why this invoice is being cancelled…"
              />
            </FormField>
          )}
        </div>
      </Modal>
    </PortalShell>
  );
};

// ---------------- Query state hooks ----------------
function useFeeQueryState() {
  const [q, setQ] = useState('');
  const [category, setCategory] = useState('');
  const [college, setCollege] = useState('');
  const [department, setDepartment] = useState('');
  const [program, setProgram] = useState('');
  const [studentType, setStudentType] = useState('');
  const [semester, setSemester] = useState('');
  const [isActive, setIsActive] = useState('');
  const [isMandatory, setIsMandatory] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [sort, setSort] = useState<'createdAt' | 'name' | 'feeCode' | 'academicSession' | 'amount'>('createdAt');
  const [order, setOrder] = useState<'asc' | 'desc'>('desc');
  const reset = () => { setQ(''); setCategory(''); setCollege(''); setDepartment(''); setProgram(''); setStudentType(''); setSemester(''); setIsActive(''); setIsMandatory(''); setPage(1); };
  const query: any = { page, pageSize, sort, order };
  if (q) query.q = q;
  if (category) query.category = isNaN(Number(category)) ? category : Number(category);
  if (college) query.college = college;
  if (department) query.department = department;
  if (program) query.program = program;
  if (studentType) query.studentType = studentType;
  if (semester) query.semester = semester;
  if (isActive) query.isActive = isActive === 'true';
  if (isMandatory) query.isMandatory = isMandatory === 'true';

  const sigkey = [q, category, college, department, program, studentType, semester, isActive, isMandatory, page, pageSize, sort, order].join('|');
  return { query, sigkey, reset,
    bind: { q, setQ, category, setCategory, college, setCollege, department, setDepartment, program, setProgram, studentType, setStudentType, semester, setSemester, isActive, setIsActive, isMandatory, setIsMandatory, page, setPage, pageSize, setPageSize, sort, setSort, order, setOrder },
  };
}

function useCategoryQueryState() {
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);
  const query: any = { page, pageSize, sort: 'code' as const, order: 'asc' as const };
  if (q) query.q = q;
  const sigkey = [q, page, pageSize].join('|');
  return { query, sigkey, q, setQ, page, setPage, pageSize, setPageSize };
}

function useAssignmentQueryState() {
  const [q, setQ] = useState('');
  const [type, setType] = useState('');
  const [feeId, setFeeId] = useState<string>('');
  const [studentType, setStudentType] = useState('');
  const [isActive, setIsActive] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const query: any = { page, pageSize };
  if (q) query.q = q;
  if (type) query.assignmentType = type;
  if (feeId) query.feeId = Number(feeId);
  if (studentType) query.targetStudentType = studentType;
  if (isActive) query.isActive = isActive === 'true';
  const sigkey = [q, type, feeId, studentType, isActive, page, pageSize].join('|');
  return { query, sigkey, q, setQ, type, setType, feeId, setFeeId, studentType, setStudentType, isActive, setIsActive, page, setPage, pageSize, setPageSize };
}

// ---------------- List views ----------------
const FeesList: React.FC<{
  fq: ReturnType<typeof useFeeQueryState>;
  loading: boolean;
  resp: { total: number; page: number; pageSize: number; } | null;
  fees: FeeOut[];
  categories: CategoryOut[];
  canMutate: boolean;
  onEdit: (f: FeeOut) => void;
  onClone: (f: FeeOut) => void;
  onActivate: (f: FeeOut) => void;
  onDisable: (f: FeeOut) => void;
  onDelete: (f: FeeOut) => void;
}> = ({ fq, loading, resp, fees, categories, canMutate, onEdit, onClone, onActivate, onDisable, onDelete }) => {
  const t = adminFees.fees;
  const tC = adminFees.common;
  const totalPages = Math.max(1, Math.ceil((resp?.total ?? 0) / (resp?.pageSize ?? 25)));
  const b = fq.bind;
  const uid = useId();

  return (
    <div className="space-y-5">
      <Card>
        <CardBody>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-6">
            <FormField label={tC.search} htmlFor={`${uid}-q`} className="sm:col-span-2 lg:col-span-2">
              <Input id={`${uid}-q`} type="search" placeholder={t.searchPlaceholder} value={b.q} onChange={(e) => { b.setQ(e.target.value); b.setPage(1); }} />
            </FormField>
            <FormField label={t.filterCategory} htmlFor={`${uid}-category`}>
              <Select id={`${uid}-category`} value={b.category} onChange={(e) => { b.setCategory(e.target.value); b.setPage(1); }}>
                <option value="">{tC.all}</option>
                {categories.map((c) => <option key={c.id} value={c.id}>{c.code} — {c.name}</option>)}
              </Select>
            </FormField>
            <FormField label={t.filterCollege} htmlFor={`${uid}-college`}>
              <Input id={`${uid}-college`} value={b.college} onChange={(e) => { b.setCollege(e.target.value); b.setPage(1); }} />
            </FormField>
            <FormField label={t.filterDepartment} htmlFor={`${uid}-department`}>
              <Input id={`${uid}-department`} value={b.department} onChange={(e) => { b.setDepartment(e.target.value); b.setPage(1); }} />
            </FormField>
            <FormField label={t.filterProgram} htmlFor={`${uid}-program`}>
              <Input id={`${uid}-program`} value={b.program} onChange={(e) => { b.setProgram(e.target.value); b.setPage(1); }} />
            </FormField>
            <FormField label={t.filterStudentType} htmlFor={`${uid}-student-type`}>
              <Select id={`${uid}-student-type`} value={b.studentType} onChange={(e) => { b.setStudentType(e.target.value); b.setPage(1); }}>
                <option value="">{tC.all}</option>
                {Object.keys(studentTypes).map((s) => <option key={s} value={s}>{(studentTypes as any)[s] ?? s}</option>)}
              </Select>
            </FormField>
            <FormField label={t.filterSemester} htmlFor={`${uid}-semester`}>
              <Select id={`${uid}-semester`} value={b.semester} onChange={(e) => { b.setSemester(e.target.value); b.setPage(1); }}>
                <option value="">{tC.all}</option>
                {Object.keys(semesterLabels).map((s) => <option key={s} value={s}>{(semesterLabels as any)[s] ?? s}</option>)}
              </Select>
            </FormField>
            <FormField label={t.filterIsActive} htmlFor={`${uid}-is-active`}>
              <Select id={`${uid}-is-active`} value={b.isActive} onChange={(e) => { b.setIsActive(e.target.value); b.setPage(1); }}>
                <option value="">{tC.all}</option>
                <option value="true">{tC.active}</option>
                <option value="false">{tC.inactive}</option>
              </Select>
            </FormField>
            <FormField label={t.filterIsMandatory} htmlFor={`${uid}-is-mandatory`}>
              <Select id={`${uid}-is-mandatory`} value={b.isMandatory} onChange={(e) => { b.setIsMandatory(e.target.value); b.setPage(1); }}>
                <option value="">{tC.all}</option>
                <option value="true">{t.headerMandatory}</option>
                <option value="false">Optional</option>
              </Select>
            </FormField>
            <div className="flex flex-col gap-3 sm:col-span-2 sm:flex-row sm:items-end sm:justify-between md:col-span-3 lg:col-span-6">
              <div>
                <Button variant="secondary" size="sm" onClick={() => fq.reset()}>{tC.resetFilters}</Button>
              </div>
              <div className="flex items-center gap-2 text-body-sm text-ink-600">
                <span>{tC.page}</span>
                <div className="w-16"><Input type="number" min={1} aria-label={tC.page} value={b.page} onChange={(e) => b.setPage(Math.max(1, Number(e.target.value) || 1))} /></div>
                <span>{tC.of} {totalPages}</span>
                <div className="w-20">
                  <Select aria-label={tC.pageSize} value={b.pageSize} onChange={(e) => { b.setPageSize(Number(e.target.value)); b.setPage(1); }}>
                    {[10,25,50,100,250].map((n) => <option key={n} value={n}>{n}</option>)}
                  </Select>
                </div>
              </div>
            </div>
          </div>
        </CardBody>
      </Card>

      <TableWrap>
        <Table>
          <THead>
            <TR>
              <TH>{t.headerCode}</TH>
              <TH>{t.headerName}</TH>
              <TH>{t.headerCategory}</TH>
              <TH>{t.headerSession}</TH>
              <TH>{t.headerScope}</TH>
              <TH className="text-right">{t.headerAmount}</TH>
              <TH className="text-center">{t.headerMandatory}</TH>
              <TH>{t.headerStatus}</TH>
              <TH className="text-right">{t.headerActions}</TH>
            </TR>
          </THead>
          <TBody>
            {loading && (
              <TR><TD colSpan={9} className="py-10 text-center"><Spinner className="mx-auto" /></TD></TR>
            )}
            {!loading && fees.length === 0 && (
              <TR><TD colSpan={9} className="p-0"><EmptyState title={t.empty} /></TD></TR>
            )}
            {fees.map((f) => {
              const cat = categories.find((c) => c.id === f.categoryId) ?? f.category;
              const scope = [f.college, f.department, f.program, f.level ? `${f.level}L` : null, f.studentType, f.semester ? (semesterLabels as any)[f.semester] : null].filter(Boolean).join(' · ') || 'All';
              return (
                <TR key={f.id}>
                  <TD className="whitespace-nowrap font-mono text-body-sm text-ink-700">{f.feeCode}</TD>
                  <TD className="whitespace-nowrap font-medium text-ink-900">{f.name}</TD>
                  <TD className="whitespace-nowrap text-ink-700">{cat ? `${cat.code}` : '—'}</TD>
                  <TD className="whitespace-nowrap text-ink-700">{f.academicSession}</TD>
                  <TD className="max-w-[280px] truncate text-ink-600" title={scope}>{scope}</TD>
                  <TD className="text-right tabular-nums">{fmtNgn(f.amount)}</TD>
                  <TD className="text-center"><BoolPill value={f.isMandatory} yes={tC.mandatoryLabel} no="Optional" /></TD>
                  <TD><ActivePill value={f.isActive} />{f._count?.invoices ? <span className="ml-2 text-caption text-ink-500">({f._count.invoices} invoices)</span> : null}</TD>
                  <TD className="text-right">
                    {canMutate && (
                      <div className="flex items-center justify-end gap-1">
                        <Button variant="ghost" size="sm" onClick={() => onEdit(f)}>{t.editAction}</Button>
                        <DropdownMenu
                          triggerLabel={t.headerActions}
                          items={[
                            { id: 'clone', label: t.cloneAction, icon: <Copy className="h-4 w-4" />, onClick: () => onClone(f) },
                            f.isActive
                              ? { id: 'disable', label: t.disableAction, icon: <Power className="h-4 w-4" />, onClick: () => onDisable(f) }
                              : { id: 'activate', label: t.activateAction, icon: <Power className="h-4 w-4" />, onClick: () => onActivate(f) },
                            { id: 'delete', label: tC.deleteCta, icon: <Trash2 className="h-4 w-4" />, onClick: () => onDelete(f), danger: true },
                          ]}
                        />
                      </div>
                    )}
                  </TD>
                </TR>
              );
            })}
          </TBody>
        </Table>
      </TableWrap>
    </div>
  );
};

const CategoriesList: React.FC<{
  cq: ReturnType<typeof useCategoryQueryState>;
  loading: boolean;
  resp: { total: number; page: number; pageSize: number; } | null;
  categories: CategoryOut[];
  canMutate: boolean;
  onEdit: (c: CategoryOut) => void;
  onDelete: (c: CategoryOut) => void;
}> = ({ cq, loading, resp, categories, canMutate, onEdit, onDelete }) => {
  const t = adminFees.categories;
  const tC = adminFees.common;
  const totalPages = Math.max(1, Math.ceil((resp?.total ?? 0) / (resp?.pageSize ?? 50)));
  const uid = useId();
  return (
    <div className="space-y-5">
      <Card>
        <CardBody className="flex flex-wrap items-end justify-between gap-3">
          <FormField label={tC.search} htmlFor={`${uid}-q`} className="min-w-[220px] flex-1">
            <Input id={`${uid}-q`} type="search" className="max-w-md" placeholder="Search code or name" value={cq.q} onChange={(e) => { cq.setQ(e.target.value); cq.setPage(1); }} />
          </FormField>
          <div className="flex items-center gap-2 text-body-sm text-ink-600">
            <span>{tC.page}</span>
            <div className="w-16"><Input type="number" min={1} aria-label={tC.page} value={cq.page} onChange={(e) => cq.setPage(Math.max(1, Number(e.target.value) || 1))} /></div>
            <span>{tC.of} {totalPages}</span>
            <div className="w-20">
              <Select aria-label={tC.pageSize} value={cq.pageSize} onChange={(e) => { cq.setPageSize(Number(e.target.value)); cq.setPage(1); }}>
                {[10,25,50,100,500].map((n) => <option key={n} value={n}>{n}</option>)}
              </Select>
            </div>
          </div>
        </CardBody>
      </Card>
      <TableWrap>
        <Table>
          <THead>
            <TR>
              <TH>{t.headerCode}</TH>
              <TH>{t.headerName}</TH>
              <TH>{t.headerDescription}</TH>
              <TH className="text-center">{t.headerFeesCount}</TH>
              <TH className="text-right">{t.headerActions}</TH>
            </TR>
          </THead>
          <TBody>
            {loading && <TR><TD colSpan={5} className="py-10 text-center"><Spinner className="mx-auto" /></TD></TR>}
            {!loading && categories.length === 0 && <TR><TD colSpan={5} className="p-0"><EmptyState title={t.empty} /></TD></TR>}
            {categories.map((c) => (
              <TR key={c.id}>
                <TD className="whitespace-nowrap font-mono text-body-sm text-ink-700">
                  {c.code}
                  {c.isSystemDefault && <Badge tone="neutral" className="ml-2">Default</Badge>}
                </TD>
                <TD className="font-medium text-ink-900">{c.name}</TD>
                <TD className="max-w-md truncate text-ink-600" title={c.description ?? undefined}>{c.description ?? (FEE_CATEGORY_PRESETS as any)[c.code]?.description ?? '—'}</TD>
                <TD className="text-center tabular-nums">{c._count?.fees ?? 0}</TD>
                <TD className="text-right">
                  {canMutate && (
                    <div className="flex items-center justify-end gap-1">
                      <Button variant="ghost" size="sm" onClick={() => onEdit(c)}>{adminFees.fees.editAction}</Button>
                      <DropdownMenu
                        triggerLabel={t.headerActions}
                        items={[
                          { id: 'edit', label: adminFees.fees.editAction, icon: <Settings2 className="h-4 w-4" />, onClick: () => onEdit(c) },
                          { id: 'delete', label: tC.deleteCta, icon: <Trash2 className="h-4 w-4" />, onClick: () => onDelete(c), danger: true, disabled: c.isSystemDefault },
                        ]}
                      />
                    </div>
                  )}
                </TD>
              </TR>
            ))}
          </TBody>
        </Table>
      </TableWrap>
    </div>
  );
};

const AssignmentsList: React.FC<{
  aq: ReturnType<typeof useAssignmentQueryState>;
  loading: boolean;
  resp: { total: number; page: number; pageSize: number; } | null;
  assignments: FeeAssignmentOut[];
  canMutate: boolean;
  onEdit: (a: FeeAssignmentOut) => void;
  onGenerate: (a: FeeAssignmentOut, force?: boolean) => void;
  onToggleActive: (a: FeeAssignmentOut) => Promise<void> | void;
  onDelete: (a: FeeAssignmentOut) => Promise<void> | void;
  onCancelInvoice: (a: FeeAssignmentOut) => void;
}> = ({ aq, loading, resp, assignments, canMutate, onEdit, onGenerate, onToggleActive, onDelete, onCancelInvoice }) => {
  const t = adminFees.assignments;
  const tC = adminFees.common;
  const totalPages = Math.max(1, Math.ceil((resp?.total ?? 0) / (resp?.pageSize ?? 25)));
  const TYPES = ['STUDENT','PROGRAMME','DEPARTMENT','FACULTY','STUDENT_TYPE'] as const;

  const TERMINAL_STATUSES: ReadonlySet<string> = new Set(['PAID','REVERSED','REFUNDED','CANCELLED']);
  const LOCK_TOOLTIP = 'Locked: invoice has already been settled.';
  const UNSAFE_CANCEL_INVOICE_STATUSES = new Set(['PAID','PARTIALLY_PAID','REFUNDED','REVERSED','CANCELLED']);

  const isDirectBill = (a: FeeAssignmentOut) =>
    a.assignmentType === 'STUDENT' && a.targetStudentId != null;

  const isLocked = (a: FeeAssignmentOut): boolean => {
    if (!isDirectBill(a)) return false;
    const status = a.invoice?.status;
    if (!status) return false;
    return TERMINAL_STATUSES.has(String(status).toUpperCase());
  };

  const canCancelInvoice = (a: FeeAssignmentOut): { ok: boolean; reason?: string } => {
    if (!a.invoice?.id) return { ok: false, reason: 'No invoice attached to this assignment yet' };
    const status = String(a.invoice.status ?? '').toUpperCase();
    if (UNSAFE_CANCEL_INVOICE_STATUSES.has(status)) return { ok: false, reason: `Invoice status ${status} cannot be cancelled` };
    const amountPaid = Number((a.invoice as any)?.amountPaid ?? 0);
    if (amountPaid > 0) return { ok: false, reason: `Cannot cancel: amount paid is ₦${amountPaid.toLocaleString()}` };
    return { ok: true };
  };

  const matricOf = (a: FeeAssignmentOut) => a.targetStudent?.matricNumber ?? null;
  const fullNameOf = (a: FeeAssignmentOut) =>
    [a.targetStudent?.firstName, a.targetStudent?.lastName]
      .filter(Boolean)
      .join(' ')
      .trim() || null;

  const targetDisplay = (a: FeeAssignmentOut): string => {
    if (isDirectBill(a)) {
      const name = fullNameOf(a);
      const m = matricOf(a);
      if (name && m) return `${name} · ${m}`;
      if (name) return name;
      if (m) return m;
      return `#${a.targetStudentId}`;
    }
    const parts: Array<string | number> = [];
    if (a.targetProgramme) parts.push(a.targetProgramme);
    if (a.targetDepartment) parts.push(a.targetDepartment);
    if (a.targetFaculty) parts.push(a.targetFaculty);
    if (a.targetSession) parts.push(a.targetSession);
    if (a.targetStudentType) parts.push(a.targetStudentType);
    return parts.join(' · ') || '—';
  };

  const uid = useId();

  return (
    <div className="space-y-5">
      <Card>
        <CardBody>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 md:grid-cols-4">
            <FormField label={tC.search} htmlFor={`${uid}-q`} className="sm:col-span-2 md:col-span-2">
              <Input id={`${uid}-q`} type="search" placeholder="Programme, department, college, session, matric number, fee name/code…" value={aq.q} onChange={(e) => { aq.setQ(e.target.value); aq.setPage(1); }} />
            </FormField>
            <FormField label={t.filterType} htmlFor={`${uid}-type`}>
              <Select id={`${uid}-type`} value={aq.type} onChange={(e) => { aq.setType(e.target.value); aq.setPage(1); }}>
                <option value="">{tC.all}</option>
                {TYPES.map((v) => <option key={v} value={v}>{(t as any)[`type${v.split('_').map((x) => x[0]+x.slice(1).toLowerCase()).join('')}`] ?? v}</option>)}
              </Select>
            </FormField>
            <FormField label={t.filterIsActive} htmlFor={`${uid}-is-active`}>
              <Select id={`${uid}-is-active`} value={aq.isActive} onChange={(e) => { aq.setIsActive(e.target.value); aq.setPage(1); }}>
                <option value="">{tC.all}</option>
                <option value="true">{tC.active}</option>
                <option value="false">{tC.inactive}</option>
              </Select>
            </FormField>
            <div className="flex items-center justify-end gap-2 text-body-sm text-ink-600 sm:col-span-2 md:col-span-4">
              <span>{tC.page}</span>
              <div className="w-16"><Input type="number" min={1} aria-label={tC.page} value={aq.page} onChange={(e) => aq.setPage(Math.max(1, Number(e.target.value) || 1))} /></div>
              <span>{tC.of} {totalPages}</span>
            </div>
          </div>
        </CardBody>
      </Card>

      <TableWrap>
        <Table>
          <THead>
            <TR>
              <TH>{t.headerType}</TH>
              <TH>Matric / Target</TH>
              <TH>{t.headerFee}</TH>
              <TH>{t.headerOverride}</TH>
              <TH>{t.headerActive}</TH>
              <TH className="text-right">{t.headerActions}</TH>
            </TR>
          </THead>
          <TBody>
            {loading && <TR><TD colSpan={6} className="py-10 text-center"><Spinner className="mx-auto" /></TD></TR>}
            {!loading && assignments.length === 0 && <TR><TD colSpan={6} className="p-0"><EmptyState title={t.empty} /></TD></TR>}
            {assignments.map((a) => {
              const direct = isDirectBill(a);
              const matric = matricOf(a);
              const studentName = fullNameOf(a);
              const locked = isLocked(a);
              const displayInvoiceNumber = a.invoice?.invoiceNumber;
              return (
                <TR key={a.id}>
                  <TD className="whitespace-nowrap text-ink-900">
                    <span className="inline-flex items-center gap-1.5">
                      {a.assignmentType}
                      {direct && (
                        <Badge tone="brand" title="Direct bill — assigned to one student by matric">DIRECT</Badge>
                      )}
                    </span>
                  </TD>
                  <TD className="min-w-[200px]">
                    {direct ? (
                      <div>
                        <div className="font-medium text-ink-900">{studentName ?? targetDisplay(a)}</div>
                        {matric && (
                          <div className="mt-0.5 inline-block rounded-badge border border-info-line bg-info-soft px-1.5 py-0.5 font-mono text-caption text-info">
                            {matric}
                          </div>
                        )}
                      </div>
                    ) : (
                      <div className="text-ink-700">{targetDisplay(a)}</div>
                    )}
                  </TD>
                  <TD className="text-ink-700">
                    <div className="font-medium text-ink-900">{a.fee?.feeCode ?? a.feeId}</div>
                    <div className="text-caption text-ink-500">{a.fee?.name ?? '—'} · {a.fee?.academicSession ?? ''} · {fmtNgn(a.overrideAmount ?? a.fee?.amount ?? 0)}</div>
                  </TD>
                  <TD className="text-caption text-ink-700">
                    {a.overrideAmount ? <div>{fmtNgn(a.overrideAmount)}</div> : null}
                    {a.overrideDeadline ? <div>{fmtDate(a.overrideDeadline)}</div> : (!a.overrideAmount ? <span className="text-ink-400">—</span> : null)}
                  </TD>
                  <TD>
                    <div className="flex items-center gap-2">
                      <ActivePill value={locked ? true : a.isActive} />
                      {locked && (
                        <span className="text-caption font-bold text-ink-500" title={LOCK_TOOLTIP}>🔒</span>
                      )}
                    </div>
                  </TD>
                  <TD className="text-right">
                    {canMutate && (
                      <div className="flex items-center justify-end gap-1">
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => { if (!locked) onEdit(a); }}
                          disabled={locked}
                          title={locked ? LOCK_TOOLTIP : undefined}
                        >
                          {t.editAction}
                        </Button>
                        {!direct && (
                          <Button variant="ghost" size="sm" onClick={() => onGenerate(a)}>{t.generateAction}</Button>
                        )}
                        {direct && (
                          <span
                            className="inline-flex items-center gap-1 px-2 text-caption font-medium uppercase tracking-wide"
                            title={locked ? LOCK_TOOLTIP : 'Direct bills auto-generate an invoice at creation; use Bill a Student again to adjust.'}
                          >
                            {locked ? (
                              <span className="inline-flex items-center gap-1 font-bold text-ink-500">🔒 {displayInvoiceNumber || 'INV AUTO'}</span>
                            ) : (
                              <span className="text-ink-400">{displayInvoiceNumber || 'INV AUTO'}</span>
                            )}
                          </span>
                        )}
                        <DropdownMenu
                          triggerLabel={t.headerActions}
                          items={[
                            ...(canCancelInvoice(a).ok ? [{ id: 'cancel-invoice', label: 'Cancel Invoice', onClick: () => onCancelInvoice(a), danger: true }] : []),
                            { id: 'toggle-active', label: (locked ? true : a.isActive) ? 'Disable' : 'Enable', onClick: () => { if (!locked) onToggleActive(a); }, disabled: locked },
                            { id: 'delete', label: 'Delete', icon: <Trash2 className="h-4 w-4" />, onClick: () => { if (!locked) onDelete(a); }, disabled: locked, danger: true },
                          ]}
                        />
                      </div>
                    )}
                  </TD>
                </TR>
              );
            })}
          </TBody>
        </Table>
      </TableWrap>
    </div>
  );
};

// ---------------- URL-tab driven wrapper components for App ----------------
const AdminFeesRoot: React.FC<{ role: 'ADMIN' | 'BURSARY'; initialTab?: FeeTab; }> = ({ role, initialTab }) => {
  const { user, logout } = useAuth();
  const dashboardTo = role === 'ADMIN' ? '/admin/dashboard' : '/bursary/dashboard';
  const brand = role === 'ADMIN' ? i18n.portals.admin.dashboardBrand : i18n.portals.bursary.dashboardBrand;
  const userText = role === 'ADMIN'
    ? i18n.portals.admin.dashboardGreeting(`${user?.firstName ?? ''} ${user?.lastName ?? ''}`.trim() || 'Admin')
    : `Bursary: ${user?.firstName ?? ''} ${user?.lastName ?? ''}`.trim();
  return (
    <AdminFeesPage
      role={role}
      brand={brand}
      userText={userText}
      onLogout={logout}
      goBack={() => { /* nav via tabs */ }}
      dashboardTo={dashboardTo}
      initialTab={initialTab}
    />
  );
};

export const AdminFeesWrapped = () => <AdminFeesRoot role="ADMIN" />;
export const BursaryFeesWrapped = () => <AdminFeesRoot role="BURSARY" />;
export const AdminCreateBillWrapped = () => <AdminFeesRoot role="ADMIN" initialTab="create" />;
export const BursaryCreateBillWrapped = () => <AdminFeesRoot role="BURSARY" initialTab="create" />;
export default AdminFeesPage;
