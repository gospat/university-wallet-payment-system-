import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { i18n, students, statusLabels, studentTypes } from '../../i18n/en';
import Modal from '../../components/Modal';
import ConfirmAction from '../../components/ConfirmAction';
import PortalShell from '../../components/PortalShell';
import api, { navCounters, NavCounters, downloadBlob, apiErrorMessage } from '../../services/api';
import type { AxiosRequestConfig } from 'axios';
import { useLocation, useSearchParams } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { Copy, Download, Eye, EyeOff, RefreshCw, CheckCircle2, Loader2, XCircle, AlertTriangle, GraduationCap, ShieldAlert, Key, Lock, Send, Trash2, Upload, ArrowLeft, FileSpreadsheet, FileText, ChevronRight, Info, User, Search, SlidersHorizontal, X } from 'lucide-react';
import { programmesApi } from '../../services/academicApi';
import { emailResendCredentialsApi } from '../../services/adminApi';
import { studentCategoriesApi, StudentCategory } from '../../services/studentCategoriesApi';
import { normalizeStudentStage, validSampleColumns, StudentImportStage } from '../../utils/studentImportStage';
import ImportHistoryPage from './ImportHistoryPage';
import {
  Badge,
  Button,
  Card,
  CardBody,
  Drawer,
  DropdownMenu,
  EmptyState,
  ErrorState,
  Input,
  PageHeader,
  Select,
  Table,
  TableSkeleton,
  TableWrap,
  Tabs,
  TBody,
  TD,
  TH,
  THead,
  TR,
} from '../../components/ui';
import type { BadgeTone, MenuItem } from '../../components/ui';

type ProgrammeOption = {
  id: number;
  name: string;
  code?: string | null;
  departmentName?: string | null;
  collegeName?: string | null;
};

type StudentRow = {
  id: number;
  email: string;
  firstName: string;
  middleName?: string | null;
  lastName: string;
  matricNumber?: string | null;
  admissionNumber?: string | null;
  jambNumber?: string | null;
  college?: string | null;
  department?: string | null;
  program?: string | null;
  level?: number | null;
  academicSession?: string | null;
  studentType?: string | null;
  studentCategory?: { id: number; name: string; code: string | null; isActive: boolean } | null;
  entryMode?: string | null;
  admissionYear?: number | null;
  graduationYear?: number | null;
  phoneNumber?: string | null;
  address?: string | null;
  accountStatus: keyof typeof statusLabels;
  wallet?: { balance?: string | number } | null;
  createdAt?: string;
};

type AlertState = {
  isOpen: boolean;
  title: string;
  message: string;
  type: 'error' | 'success' | 'info';
  details?: string[] | null;
  actionLabel?: string;
  onAction?: () => void;
};

type ConfirmState = {
  isOpen: boolean;
  title: string;
  description: string;
  resourceLabel: string;
  onConfirm: (payload: { reason?: string }) => Promise<void> | void;
  loading: boolean;
};

const STATUSES = ['ACTIVE', 'SUSPENDED', 'GRADUATED', 'WITHDRAWN'] as const;

function generateStrongPassword(length = 14): string {
  const uppers = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const lowers = 'abcdefghijkmnpqrstuvwxyz';
  const digits = '23456789';
  const syms = '!@#$%^&*';
  const all = uppers + lowers + digits + syms;
  let out = uppers[Math.floor(Math.random() * uppers.length)];
  out += lowers[Math.floor(Math.random() * lowers.length)];
  out += digits[Math.floor(Math.random() * digits.length)];
  out += syms[Math.floor(Math.random() * syms.length)];
  for (let i = 4; i < length; i++) out += all[Math.floor(Math.random() * all.length)];
  return out.split('').sort(() => Math.random() - 0.5).join('');
}

type StudentInputState = {
  email: string;
  firstName: string;
  middleName: string;
  lastName: string;
  password: string;
  matricNumber: string;
  programmeId: string;
  studentCategoryId: string;
  phoneNumber: string;
  accountStatus: string;
};

type ImportRunStatus = 'PENDING' | 'PROCESSING' | 'COMPLETED' | 'FAILED';

/**
 * Normalised progress view of a background import run, consumed by the wizard UI.
 */
type ImportRunProgress = {
  uuid: string;
  status: ImportRunStatus;
  totalRows: number;
  successCount: number;
  failCount: number;
  skippedCount: number;
  percent: number;
};

/**
 * Raw shape of GET /admin/students/imports/:uuid — run counters are flattened
 * next to a `progress` object.
 */
interface ImportRunStatusResponse {
  status?: ImportRunStatus;
  totalRows?: number;
  successCount?: number;
  failCount?: number;
  skippedCount?: number;
  progress?: {
    totalRows?: number;
    processedRows?: number;
    successCount?: number;
    failCount?: number;
    skippedCount?: number;
    percent?: number;
  };
}

/**
 * Data envelope of POST /admin/students/upload/:uploadId/confirm.
 * CANCEL returns only `summary.cancelledRecords`; SKIP/UPDATE additionally
 * return the queued `run` and a `summary` of the staged file.
 */
interface BulkConfirmResponse {
  strategy?: 'SKIP' | 'UPDATE' | 'CANCEL';
  importNumber?: string;
  queued?: boolean;
  run?: {
    importRunId?: number;
    uuid?: string;
    totalRows?: number;
    status?: ImportRunStatus;
    sendCredentialEmails?: boolean;
  };
  summary?: {
    total?: number;
    valid?: number;
    invalid?: number;
    duplicateWithinFile?: number;
    duplicateExistingDb?: number;
    cancelledRecords?: number;
  };
}

const emptyInput = (): StudentInputState => ({
  email: '', firstName: '', middleName: '', lastName: '',
  password: generateStrongPassword(),
  matricNumber: '', programmeId: '',
  studentCategoryId: '', phoneNumber: '', accountStatus: 'ACTIVE',
});

const STATUS_TONE_MAP: Record<string, BadgeTone> = {
  ACTIVE: 'success',
  SUSPENDED: 'danger',
  GRADUATED: 'neutral',
  WITHDRAWN: 'warning',
};

const StatusPill: React.FC<{ status: string }> = ({ status }) => (
  <Badge tone={STATUS_TONE_MAP[status] ?? 'neutral'} dot>
    {(statusLabels as any)[status] ?? status}
  </Badge>
);

type Validity = 'idle' | 'ok' | 'warn' | 'err';

const baseInputCls =
  'w-full h-10 px-3 rounded-control border text-body text-ink-900 bg-white ' +
  'placeholder:text-ink-400 transition-[border-color,box-shadow] duration-[var(--dur-micro)] ' +
  'ease-standard focus:outline-none focus:ring-2 ' +
  'disabled:bg-surface-muted disabled:text-ink-500 disabled:cursor-not-allowed';

const borderFor = (validity: Validity): string => {
  switch (validity) {
    case 'ok': return 'border-success focus:border-success focus:ring-success/25';
    case 'warn': return 'border-warning focus:border-warning focus:ring-warning/25';
    case 'err': return 'border-danger focus:border-danger focus:ring-danger/25';
    default: return 'border-line-300 focus:border-brand-500 focus:ring-brand-500/25';
  }
};

const validInput = (validity?: Validity): string => `${baseInputCls} ${borderFor(validity ?? 'idle')}`;

const Field: React.FC<{
  label: string;
  hint?: string;
  required?: boolean;
  validity?: Validity;
  forceValidation?: boolean;
  children: React.ReactNode;
}> = ({ label, hint, required, validity = 'idle', forceValidation = false, children }) => {
  const state = (forceValidation || validity === 'ok') ? validity : 'idle';
  return (
    <div className="space-y-1.5">
      <label className="flex items-center gap-1 text-label text-ink-700">
        {label}
        <span className={`text-danger leading-none ${required ? '' : 'hidden'}`}>*</span>
        <CheckCircle2 className={`w-3.5 h-3.5 text-success ${state === 'ok' ? '' : 'hidden'}`} />
        <AlertTriangle className={`w-3.5 h-3.5 text-warning ${state === 'warn' ? '' : 'hidden'}`} />
        <XCircle className={`w-3.5 h-3.5 text-danger ${state === 'err' ? '' : 'hidden'}`} />
      </label>
      {children}
      <p className={`text-helper text-ink-500 leading-tight ${hint && state !== 'err' ? '' : 'hidden'}`}>{hint ?? ''}</p>
    </div>
  );
};

const StudentsPage: React.FC<{ role: 'ADMIN' | 'BURSARY'; brand: string; userText: string; onLogout: () => void; goBack: () => void; dashboardTo: string; }> = ({ role, brand, userText, onLogout, goBack, dashboardTo }) => {
  const { user } = useAuth();
  const location = useLocation();
  const [searchParams, setSearchParams] = useSearchParams();
  const viewMode = searchParams.get('view') ?? 'list';
  // ADMIN role boundary + the canonical BULK_UPLOAD_STUDENTS capability. A
  // NORMAL ADMIN without it cannot bulk-import; only a PROTECTED SUPER ADMIN
  // bypasses the capability.
  const bulkPerms = ((user as any)?.permissions as string[] | undefined) ?? [];
  const bulkIsSuper = user?.role === 'ADMIN' && (user as any)?.isSuperAdmin === true;
  const canBulk = role === 'ADMIN' && (bulkIsSuper || bulkPerms.includes('BULK_UPLOAD_STUDENTS'));
  // Import-history READING is a SEPARATE capability (VIEW_IMPORT_HISTORY) from
  // bulk upload/import EXECUTION (BULK_UPLOAD_STUDENTS). It is never implied by
  // the upload capability, for either role.
  const canViewHistory = bulkIsSuper || bulkPerms.includes('VIEW_IMPORT_HISTORY');
  const [navCounts, setNavCounts] = useState<NavCounters>({});
  void goBack;
  void dashboardTo;

  // Hierarchy dropdown options (Programmes) — populated once on
  // mount. If the user hasn't set up Programme yet (clean slate), we
  // show helpful empty-state callouts. Level is intentionally NOT required on
  // the student record — it can be derived later from programme duration, and
  // the filter/sort bars still allow filtering by numeric level column.
  const [programmeOptions, setProgrammeOptions] = useState<ProgrammeOption[]>([]);
  const [hierarchyLoading, setHierarchyLoading] = useState(true);
  const [hierarchyErr, setHierarchyErr] = useState<string | null>(null);

  // Student Categories (admin-managed reference data). Only ACTIVE categories are
  // offered in the pickers/filter; when editing a student who is already assigned
  // to a now-inactive category we still surface that one so the assignment isn't
  // silently dropped.
  const [categoryOptions, setCategoryOptions] = useState<StudentCategory[]>([]);
  const [categoryLoading, setCategoryLoading] = useState(true);
  const [categoryErr, setCategoryErr] = useState<string | null>(null);

  // Guard refs — set synchronously during render from downstream state vars
  // declared later (editorOpen, bulkOpen). Allows the viewMode useEffect (L181)
  // to check them without TS "used before declaration" errors.
  const editorOpenRef = useRef<'create' | 'edit' | null>(null);
  const bulkOpenRef = useRef(false);

  useEffect(() => {
    navCounters().then(setNavCounts);
  }, []);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      setHierarchyLoading(true);
      setHierarchyErr(null);
      try {
        const progsResp = await programmesApi.list({ page: 1, pageSize: 500 });
        if (cancelled) return;
        const progs: ProgrammeOption[] = progsResp.items.map((x: any) => ({
          id: Number(x.id),
          name: String(x.name ?? ''),
          code: x.code ?? null,
          departmentName: String(x.department?.name ?? ''),
          collegeName: String(x.department?.faculty?.name ?? ''),
        }));
        setProgrammeOptions(progs);
      } catch (e: any) {
        if (!cancelled) setHierarchyErr(e?.message ?? 'Failed to load');
      } finally {
        if (!cancelled) setHierarchyLoading(false);
      }
    }
    load();
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      setCategoryLoading(true);
      setCategoryErr(null);
      try {
        const result = await studentCategoriesApi.list({ page: 1, limit: 200, isActive: true });
        if (cancelled) return;
        setCategoryOptions(result.rows);
      } catch (e: unknown) {
        if (!cancelled) setCategoryErr(apiErrorMessage(e, 'Failed to load student categories'));
      } finally {
        if (!cancelled) setCategoryLoading(false);
      }
    }
    load();
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (viewMode === 'create') {
      if (editorOpenRef.current === 'create' || editorOpenRef.current === 'edit') return;
      setEditorState(emptyInput());
      setEditingId(null);
      setEditorOpen('create');
    } else if (viewMode === 'upload') {
      if (bulkOpenRef.current) return;
      resetBulk();
      setBulkOpen(true);
    }
  }, [viewMode]);

  // ---- query state --------------------------------------------------------
  const [query, setQuery] = useState({
    q: '', matric: '', college: '', department: '', program: '',
    studentCategoryId: '', accountStatus: '',
    page: '1', pageSize: '25', sort: 'createdAt', order: 'desc',
  });
  type StudentsPageDataNormalized = { students: StudentRow[]; total: number; page: number; pageSize: number; pageCount?: number };
  type StudentsPageData =
    | { students: StudentRow[]; total: number; page: number; pageSize: number; pageCount?: number }
    | { items: StudentRow[]; total: number; page: number; pageSize: number; pageCount?: number };
  const [data, setData] = useState<StudentsPageDataNormalized | null>(null);
  const [loading, setLoading] = useState(false);
  // Safe, generic load-failure surface (§22). Raw backend/ORM detail (e.g. a
  // Prisma "Unknown argument `mode`" message) must never be shown to an
  // operator — only a plain message plus a client reference id.
  const [loadError, setLoadError] = useState<{ message: string; ref: string } | null>(null);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const debounceRef = useRef<number | null>(null);
  const loadedOnceRef = useRef(false);

  const loadStudents = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    try {
      const params: Record<string, string> = {};
      (Object.keys(query) as (keyof typeof query)[]).forEach((k) => {
        const v = query[k].trim();
        if (v) params[k] = v;
      });
      const cfg: AxiosRequestConfig = { params };
      if (signal) cfg.signal = signal;
      const res = await api.get<{ data: StudentsPageData }>('/students', cfg);
      const payload = res.data?.data;
      if (payload) {
        const rows = 'items' in payload ? payload.items : payload.students;
        setData({
          students: rows ?? [],
          total: payload.total,
          page: payload.page,
          pageSize: payload.pageSize,
          pageCount: (payload as any).pageCount,
        });
      } else {
        setData(null);
      }
      setLoadError(null);
      loadedOnceRef.current = true;
    } catch (err: any) {
      if (signal?.aborted) return;
      if (err?.code === 'ERR_CANCELED' || err?.name === 'CanceledError') return;
      // Do not echo `err.message` — a server-side ORM error would leak here.
      setData(null);
      setLoadError({
        message: i18n.errors.server,
        ref: Math.random().toString(36).slice(2, 8).toUpperCase(),
      });
    } finally {
      // A superseded (aborted) request must not clear the loading flag — the
      // replacement request owns it. Without this guard the StrictMode/dev
      // double-invoke aborts the first request and its `finally` hides the
      // skeleton while the live request is still in flight.
      if (!signal?.aborted) setLoading(false);
    }
  }, [query]);

  const scheduleLoad = useCallback(() => {
    if (debounceRef.current) window.clearTimeout(debounceRef.current);
    debounceRef.current = window.setTimeout(() => loadStudents(), 220);
  }, [loadStudents]);

  React.useEffect(() => {
    const ctrl = new AbortController();
    loadStudents(ctrl.signal);
    return () => ctrl.abort();
  }, [query.page, query.pageSize, query.sort, query.order]);

  React.useEffect(() => {
    if (!loadedOnceRef.current) return;
    scheduleLoad();
    return () => {
      if (debounceRef.current) window.clearTimeout(debounceRef.current);
    };
  }, [query.q, query.matric, query.college, query.department, query.program, query.studentCategoryId, query.accountStatus]);

  // ---- alerts and toast ---------------------------------------------------
  const [alert, setAlert] = useState<AlertState>({ isOpen: false, title: '', message: '', type: 'error' });

  // ---- confirm action (delete student) ------------------------------------
  const [confirm, setConfirm] = useState<ConfirmState>({
    isOpen: false,
    title: '',
    description: '',
    resourceLabel: '',
    onConfirm: () => {},
    loading: false,
  });

  // ---- create/edit modal -------------------------------------------------
  const [editorOpen, setEditorOpen] = useState<'create' | 'edit' | null>(null);
  editorOpenRef.current = editorOpen;
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editorState, setEditorState] = useState<StudentInputState>(emptyInput());
  const [editorSubmitting, setEditorSubmitting] = useState(false);

  const openEdit = (s: StudentRow) => {
    setEditingId(s.id);
    setEditorState({
      email: s.email, firstName: s.firstName, middleName: s.middleName ?? '', lastName: s.lastName,
      password: '',
      matricNumber: s.matricNumber ?? '',
      programmeId: '',
      studentCategoryId: s.studentCategory ? String(s.studentCategory.id) : '',
      phoneNumber: s.phoneNumber ?? '',
      accountStatus: s.accountStatus,
    });
    setEditorOpen('edit');
  };

  const closeEditor = () => {
    setEditorOpen(null);
    setEditingId(null);
    setSearchParams({});
    setEditorValidityCheck(0);
    setShowPassword(false);
  };

  const closeBulk = () => {
    setBulkOpen(false);
    setSearchParams({});
    resetBulk();
  };

  // Category options for the create/edit picker: all ACTIVE categories, plus the
  // student's current category when it is no longer active, so an existing
  // assignment is never silently cleared.
  const editorCategoryOptions: StudentCategory[] = (() => {
    const opts = [...categoryOptions];
    const currentId = editorState.studentCategoryId;
    if (!currentId) return opts;
    const exists = opts.some((c) => String(c.id) === currentId);
    if (exists) return opts;
    const assigned = editingId !== null ? data?.students.find((s) => s.id === editingId)?.studentCategory ?? null : null;
    if (assigned && String(assigned.id) === currentId) {
      opts.push({ id: assigned.id, name: assigned.name, code: assigned.code, description: null, isActive: assigned.isActive, sortOrder: null, createdAt: '', updatedAt: '', _count: { students: 0 } });
    }
    return opts;
  })();

  const patchEditor = (patch: Partial<StudentInputState>) => setEditorState((s) => ({ ...s, ...patch }));

  const [editorValidityCheck, setEditorValidityCheck] = useState(0);
  const selectedProgramme = programmeOptions.find((p) => String(p.id) === editorState.programmeId) ?? null;

  const requiredChecksCreate = (): Array<{ field: string; ok: boolean }> => {
    const v = editorState;
    return [
      { field: 'First Name', ok: !!v.firstName.trim() },
      { field: 'Last Name', ok: !!v.lastName.trim() },
      { field: 'Email', ok: /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.email) },
      { field: 'Matric Number', ok: !!v.matricNumber.trim() },
      { field: 'Programme', ok: !!v.programmeId },
      { field: 'Temporary Password', ok: editorOpen === 'edit' ? true : (v.password.length >= 8) },
    ];
  };
  const formReadyCreate = requiredChecksCreate().every((c) => c.ok);

  const submitEditor = async () => {
    setEditorValidityCheck((x) => x + 1);
    if (editorOpen === 'create' && !formReadyCreate) return;
    setEditorSubmitting(true);
    try {
      const payload: Record<string, any> = {};
      (Object.keys(editorState) as (keyof StudentInputState)[]).forEach((k) => {
        const v = editorState[k];
        if (v === '' || v === undefined || v === null) return;
        if (k === 'password' && editorOpen === 'edit') return;
        if (k === 'programmeId' || k === 'studentCategoryId') {
          const n = Number(v);
          if (!Number.isNaN(n) && n > 0) payload[k] = n;
        } else {
          payload[k] = v;
        }
      });
      if (editorOpen === 'create') {
        await api.post('/students', payload);
        setAlert({ isOpen: true, title: 'Created', message: i18n.dashboard.admin.addStudentSuccess, type: 'success' });
      } else if (editorOpen === 'edit' && editingId !== null) {
        await api.patch(`/students/${editingId}`, payload);
        setAlert({ isOpen: true, title: 'Saved', message: 'Student updated successfully.', type: 'success' });
      }
      setEditorOpen(null);
      setEditingId(null);
      setSearchParams({});
      loadStudents();
    } catch (err: any) {
      const fallbackTitle = editorOpen === 'create' ? i18n.dashboard.admin.addStudentFailed : 'Save failed';
      const backendTitle: string = err?.response?.data?.message ?? err?.message ?? i18n.errors.generic;
      const rawDetails: Array<{ path?: string; message?: string; received?: any; expected?: any }> | undefined = err?.response?.data?.details;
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
      setAlert({
        isOpen: true,
        title: backendTitle || fallbackTitle,
        message: details && details.length > 0 ? 'Please correct the highlighted fields below.' : (backendTitle || fallbackTitle),
        details,
        type: 'error',
      });
    } finally {
      setEditorSubmitting(false);
    }
  };

  // ---- reset password ----------------------------------------------------
  const [resetOpen, setResetOpen] = useState<StudentRow | null>(null);
  const [resetSubmitting, setResetSubmitting] = useState(false);
  const [tempPassword, setTempPassword] = useState<string | null>(null);
  const [showResetPw, setShowResetPw] = useState(false);
  const [copiedResetPw, setCopiedResetPw] = useState(false);

  const submitReset = async () => {
    if (!resetOpen) return;
    setResetSubmitting(true);
    setTempPassword(null);
    setShowResetPw(false);
    setCopiedResetPw(false);
    try {
      const res = await api.post<{ data: { temporaryPassword: string } }>(`/students/${resetOpen.id}/reset-password`);
      const tp = res.data?.data?.temporaryPassword;
      setTempPassword(tp ?? null);
    } catch (err: any) {
      setAlert({ isOpen: true, title: 'Failed to reset password', message: err?.message ?? i18n.errors.generic, type: 'error' });
    } finally {
      setResetSubmitting(false);
    }
  };

  const copyResetPw = async () => {
    if (!tempPassword) return;
    try {
      await navigator.clipboard.writeText(tempPassword);
      setCopiedResetPw(true);
      setTimeout(() => setCopiedResetPw(false), 1500);
    } catch (_) {}
  };

  // ---- set status --------------------------------------------------------
  const [setStatusStudent, setSetStatusStudent] = useState<{ student: StudentRow; status: typeof STATUSES[number] } | null>(null);
  const [setStatusSubmitting, setSetStatusSubmitting] = useState(false);

  // ---- resend credentials ------------------------------------------------
  const [resendStudent, setResendStudent] = useState<StudentRow | null>(null);
  const [resendSubmitting, setResendSubmitting] = useState(false);

  // ---- student details drawer --------------------------------------------
  const [detailStudent, setDetailStudent] = useState<StudentRow | null>(null);

  const submitResendCredentials = async () => {
    if (!resendStudent) return;
    setResendSubmitting(true);
    try {
      const resp = await emailResendCredentialsApi.resend(resendStudent.id);
      const deliveryLogId = resp?.deliveryLogId;
      // §14: never present a queue hand-off as delivery. `sent` is only true when
      // the provider confirmed acceptance; anything else is informational/warning.
      const message = resp?.message || 'Credentials email request submitted.';
      setResendStudent(null);
      setAlert({
        isOpen: true,
        title: resp?.sent
          ? 'Credentials Email Delivered'
          : resp?.queued
            ? 'Credentials Email Queued'
            : 'Credentials Email — Delivery Not Confirmed',
        message: `${message}${deliveryLogId ? ` (Delivery log ID: ${String(deliveryLogId).slice(0, 12)}…)` : ''}`,
        type: resp?.sent ? 'success' : 'info',
      });
      loadStudents();
    } catch (err: any) {
      setAlert({ isOpen: true, title: 'Failed to queue credentials email', message: err?.message ?? i18n.errors.generic, type: 'error' });
    } finally {
      setResendSubmitting(false);
    }
  };

  const submitSetStatus = async (payload: { reason?: string }) => {
    if (!setStatusStudent) return;
    setSetStatusSubmitting(true);
    try {
      await api.post(`/students/${setStatusStudent.student.id}/status`, {
        status: setStatusStudent.status,
        reason: payload.reason,
      });
      const { student, status } = setStatusStudent;
      setSetStatusStudent(null);
      loadStudents();
      setAlert({ isOpen: true, title: 'Status updated', message: `${student.firstName} ${student.lastName} is now ${(statusLabels as any)[status]}.`, type: 'success' });
    } catch (err: any) {
      setAlert({ isOpen: true, title: 'Failed to change status', message: err?.message ?? i18n.errors.generic, type: 'error' });
    } finally {
      setSetStatusSubmitting(false);
    }
  };

  const statusIsDestructive = (st: typeof STATUSES[number]): boolean =>
    st === 'SUSPENDED' || st === 'WITHDRAWN' || st === 'GRADUATED';

  // ---- delete student (financial integrity gate) -------------------------
  const openDeleteStudent = (s: StudentRow) => {
    setConfirm({
      isOpen: true,
      title: 'Delete this student permanently?',
      description:
        'This action is only allowed when the student has no financial or billing history and cannot be undone. ' +
        'Students with invoices, receipts, transactions, refunds, or direct-bill assignments cannot be removed.',
      resourceLabel: `Student: ${s.firstName} ${s.lastName} (${s.matricNumber ?? '#' + s.id} · ${s.email})`,
      loading: false,
      onConfirm: async () => {
        setConfirm((c) => ({ ...c, loading: true }));
        try {
          await api.delete(`/students/${s.id}`);
          setConfirm((c) => ({ ...c, isOpen: false, loading: false }));
          setAlert({
            isOpen: true,
            title: 'Student deleted',
            message: `${s.firstName} ${s.lastName} has been permanently removed.`,
            type: 'success',
          });
          loadStudents();
        } catch (err: any) {
          setConfirm((c) => ({ ...c, loading: false }));
          if (err?.code === 'ERR_CANCELED' || err?.name === 'CanceledError') return;
          const payload = err?.payload ?? err?.response?.data;
          const code = payload?.code;
          const breakdown: string[] = payload?.breakdown ?? [];
          const errMsg =
            payload?.error ??
            payload?.message ??
            err?.message ??
            i18n.errors.generic;
          if (code === 'STUDENT_HAS_FINANCIAL_RECORDS') {
            setAlert({
              isOpen: true,
              title: 'Cannot delete — financial records exist',
              type: 'error',
              message:
                'This student cannot be deleted because financial or billing records exist. ' +
                'Suspend or withdraw the student account instead.',
              details: breakdown.length > 0 ? breakdown : undefined,
            });
          } else {
            setAlert({
              isOpen: true,
              title: 'Delete failed',
              type: 'error',
              message: String(errMsg).slice(0, 500),
              details: breakdown.length > 0 ? breakdown : undefined,
            });
          }
        }
      },
    });
  };

  // ---- bulk upload -------------------------------------------------------
  const [bulkOpen, setBulkOpen] = useState(false);
  bulkOpenRef.current = bulkOpen;
  const [bulkStep, setBulkStep] = useState<1 | 2 | 3>(1);
  const [bulkFile, setBulkFile] = useState<File | null>(null);
  const [bulkUploading, setBulkUploading] = useState(false);
  const [bulkStage, setBulkStage] = useState<StudentImportStage | null>(null);
  const [bulkStrategy, setBulkStrategy] = useState<'SKIP' | 'UPDATE' | 'CANCEL'>('SKIP');
  const [bulkSendEmails, setBulkSendEmails] = useState(false);
  const [bulkConfirming, setBulkConfirming] = useState(false);
  const [bulkRun, setBulkRun] = useState<ImportRunProgress | null>(null);
  const [bulkRunError, setBulkRunError] = useState<string | null>(null);
  const bulkPollRef = useRef<number | null>(null);

  const stopBulkPolling = () => {
    if (bulkPollRef.current !== null) {
      window.clearInterval(bulkPollRef.current);
      bulkPollRef.current = null;
    }
  };

  const resetBulk = () => {
    stopBulkPolling();
    setBulkFile(null); setBulkStage(null); setBulkRun(null); setBulkRunError(null);
    setBulkStep(1); setBulkStrategy('SKIP'); setBulkConfirming(false); setBulkSendEmails(false);
  };

  // Stop polling when the wizard closes or the page unmounts so a background
  // interval is never leaked after navigation.
  useEffect(() => {
    if (!bulkOpen) stopBulkPolling();
  }, [bulkOpen]);
  useEffect(() => () => stopBulkPolling(), []);

  const pickFile = (f: File) => {
    setBulkRun(null);
    setBulkRunError(null);
    const okExt = /\.(csv|xlsx|xls)$/i.test(f.name);
    if (!okExt) {
      setAlert({ isOpen: true, title: 'Invalid file', message: students.uploadInvalidType, type: 'error' });
      return;
    }
    if (f.size > 20 * 1024 * 1024) {
      setAlert({ isOpen: true, title: 'File too large', message: 'Maximum file size is 20 MB.', type: 'error' });
      return;
    }
    setBulkFile(f);
  };

  const submitBulkFile = async () => {
    if (!bulkFile) return;
    setBulkUploading(true);
    try {
      const fd = new FormData();
      fd.append('file', bulkFile);
      const res = await api.post<{ data: any }>('/admin/students/upload', fd, {
        headers: { 'Content-Type': 'multipart/form-data' },
      });
      setBulkStage(normalizeStudentStage(res.data.data));
      setBulkStep(2);
    } catch (err: any) {
      setAlert({ isOpen: true, title: students.uploadParseError, message: err?.message ?? i18n.errors.generic, type: 'error' });
    } finally {
      setBulkUploading(false);
    }
  };

  // Authenticated CSV download of the staged-upload problem rows. Previously this
  // opened a URL with the bearer token in the query string, which both leaked the
  // token and was unauthenticated when the token key differed. downloadBlob sends
  // the standard Authorization header instead.
  const downloadErrorsCsv = async () => {
    if (!bulkStage?.uploadId) return;
    try {
      await downloadBlob(`/admin/students/upload/${bulkStage.uploadId}/errors.csv`, 'student-import-errors.csv');
    } catch (err: unknown) {
      setAlert({ isOpen: true, title: 'Could not download error report', message: apiErrorMessage(err, i18n.errors.generic), type: 'error' });
    }
  };

  const downloadCredentialsCsv = async (uuid: string) => {
    try {
      await downloadBlob(`/admin/students/imports/${uuid}/credentials.csv`, `student-credentials-${uuid}.csv`);
    } catch (err: unknown) {
      setAlert({ isOpen: true, title: 'Could not download credentials', message: apiErrorMessage(err, i18n.errors.generic), type: 'error' });
    }
  };

  const pollImportRun = (uuid: string) => {
    stopBulkPolling();
    bulkPollRef.current = window.setInterval(async () => {
      try {
        const res = await api.get<{ data: ImportRunStatusResponse }>(`/admin/students/imports/${uuid}`);
        const d: ImportRunStatusResponse = res.data?.data ?? {};
        const progress = d.progress ?? {};
        const status: ImportRunStatus = d.status ?? 'PROCESSING';
        const total = Number(progress.totalRows ?? d.totalRows ?? 0);
        const successCount = Number(d.successCount ?? progress.successCount ?? 0);
        const failCount = Number(d.failCount ?? progress.failCount ?? 0);
        const skippedCount = Number(d.skippedCount ?? progress.skippedCount ?? 0);
        const processed = Number(progress.processedRows ?? (successCount + failCount + skippedCount));
        const percent = Number(progress.percent ?? (total > 0 ? Math.round((processed / total) * 100) : 0));
        setBulkRun({
          uuid,
          status,
          totalRows: total,
          successCount,
          failCount,
          skippedCount,
          percent: Math.max(0, Math.min(100, percent)),
        });
        if (status === 'COMPLETED' || status === 'FAILED') {
          stopBulkPolling();
          if (status === 'COMPLETED') loadStudents();
          if (status === 'FAILED') setBulkRunError(students.uploadRunFailed);
        }
      } catch (err: unknown) {
        stopBulkPolling();
        // Run-status reads are gated on VIEW_IMPORT_HISTORY. An operator who may
        // execute an upload but not READ import history is denied here — report
        // that accurately instead of claiming a lost connection.
        const status = (err as any)?.response?.status;
        if (status === 401 || status === 403) {
          setBulkRunError('Live progress tracking is not available for your account. The import continues in the background.');
        } else {
          setBulkRunError(apiErrorMessage(err, 'Lost connection while tracking the import. Open Import History to see the final result.'));
        }
      }
    }, 1500);
  };

  const confirmBulk = async () => {
    if (!bulkStage?.uploadId) return;
    setBulkConfirming(true);
    setBulkRunError(null);
    try {
      const res = await api.post<{ data: BulkConfirmResponse }>(
        `/admin/students/upload/${bulkStage.uploadId}/confirm`,
        { duplicateStrategy: bulkStrategy, sendCredentialEmails: bulkSendEmails },
      );
      const d: BulkConfirmResponse = res.data?.data ?? {};

      if (bulkStrategy === 'CANCEL') {
        // 200 shape — the server cancelled the staged upload (no background run).
        setSearchParams({});
        setBulkOpen(false);
        resetBulk();
        setAlert({
          isOpen: true,
          title: students.uploadCancelled,
          message: `The import was cancelled. ${Number(d.summary?.cancelledRecords ?? 0)} staged record(s) were discarded.`,
          type: 'success',
        });
        return;
      }

      // 202 shape — a background, chunked run was queued. Poll for live progress.
      const run: NonNullable<BulkConfirmResponse['run']> = d.run ?? {};
      const uuid: string = run.uuid ?? '';
      setBulkStep(3);
      setSearchParams({});
      if (!uuid) {
        setBulkRunError('The import was queued but no run identifier was returned. Open Import History to check its status.');
        return;
      }
      setBulkRun({
        uuid,
        status: run.status ?? 'PENDING',
        totalRows: Number(run.totalRows ?? d.summary?.total ?? bulkStage?.totalRows ?? 0),
        successCount: 0,
        failCount: 0,
        skippedCount: 0,
        percent: 0,
      });
      pollImportRun(uuid);
    } catch (err: unknown) {
      setAlert({ isOpen: true, title: 'Import failed', message: apiErrorMessage(err, i18n.errors.generic), type: 'error' });
    } finally {
      setBulkConfirming(false);
    }
  };

  // ---- UI helpers: val / password visibility -----------------------------
  const [showPassword, setShowPassword] = useState(false);
  const [copiedPw, setCopiedPw] = useState(false);
  const copyPw = async () => {
    try {
      await navigator.clipboard.writeText(editorState.password);
      setCopiedPw(true);
      setTimeout(() => setCopiedPw(false), 1500);
    } catch (_) {}
  };
  const rerollPw = () => patchEditor({ password: generateStrongPassword() });

  const sectionHead = (title: string, icon: React.ReactNode, subtitle?: string) => (
    <div className="mb-3 flex items-start gap-3 border-b border-line-100 pb-2">
      <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-control bg-brand-50 text-brand-700">{icon}</div>
      <div>
        <h3 className="text-card-title text-ink-900">{title}</h3>
        {subtitle && <p className="mt-0.5 text-helper text-ink-500">{subtitle}</p>}
      </div>
    </div>
  );

  // ---- Validity helpers per field (for Create mode). Edit mode = permissive.
  const emailOK = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(editorState.email);
  const emailValidity: Validity = !editorState.email ? (editorValidityCheck > 0 ? 'err' : 'idle') : emailOK ? 'ok' : 'warn';
  const textReq = (s: string) => !s ? (editorValidityCheck > 0 ? 'err' : 'idle') : 'ok' as Validity;

  // ---- pagination --------------------------------------------------------
  const totalPages = Math.max(1, data ? Math.ceil(data.total / Math.max(1, Number(query.pageSize) || 25)) : 1);
  const currentPage = Number(query.page) || 1;
  const setPage = (p: number) => setQuery({ ...query, page: String(Math.max(1, Math.min(totalPages, p))) });

  const rows = data?.students ?? [];

  const studentTypeLabel = (v: string | null | undefined) =>
    v ? (studentTypes as any)[v] ?? v : '—';

  // Prefer the admin-managed category name; fall back to the legacy studentType
  // label for rows imported before categories existed.
  const categoryLabel = (s: StudentRow): string =>
    s.studentCategory?.name ?? (s.studentType ? studentTypeLabel(s.studentType) : '—');

  const walletBalance = (s: StudentRow) => {
    if (s.wallet && typeof s.wallet.balance === 'string') return `₦${Number(s.wallet.balance).toLocaleString()}`;
    if (s.wallet && typeof s.wallet.balance === 'number') return `₦${s.wallet.balance.toLocaleString()}`;
    return '—';
  };

  // Secondary row actions live behind the "⋯" menu so the row keeps a single
  // primary action; every capability remains reachable.
  const rowMenuItems = (s: StudentRow): MenuItem[] => [
    {
      id: 'reset-password',
      label: students.resetPasswordAction,
      icon: <Key className="h-4 w-4" aria-hidden="true" />,
      onClick: () => {
        setTempPassword(null);
        setResetOpen(s);
      },
    },
    ...STATUSES.map((st) => ({
      id: `status-${st}`,
      label: `${students.setStatusAction}: ${(statusLabels as any)[st] ?? st}`,
      disabled: s.accountStatus === st,
      danger: statusIsDestructive(st) && s.accountStatus !== st,
      onClick: () => setSetStatusStudent({ student: s, status: st }),
    })),
  ];

  // ---- mobile directory: active-filter chips, sort presets, card menu ------
  const SORT_FIELDS = [
    { key: 'createdAt', label: students.sortCreatedAt },
    { key: 'firstName', label: students.sortFirstName },
    { key: 'lastName', label: students.sortLastName },
    { key: 'email', label: students.sortEmail },
    { key: 'matricNumber', label: students.sortMatricNumber },
  ];
  const SORT_PRESETS = SORT_FIELDS.flatMap((f) => [
    { id: `${f.key}-asc`, label: `${f.label} ↑`, sort: f.key, order: 'asc' },
    { id: `${f.key}-desc`, label: `${f.label} ↓`, sort: f.key, order: 'desc' },
  ]);

  const activeFilterChips = useMemo(() => {
    const chips: { key: string; label: string; value: string }[] = [];
    if (query.matric) chips.push({ key: 'matric', label: 'Matric', value: query.matric });
    if (query.college) chips.push({ key: 'college', label: students.filterCollege, value: query.college });
    if (query.department) chips.push({ key: 'department', label: students.filterDepartment, value: query.department });
    if (query.program) chips.push({ key: 'program', label: students.filterProgram, value: query.program });
    if (query.studentCategoryId) {
      const cat = categoryOptions.find((c) => String(c.id) === query.studentCategoryId);
      chips.push({ key: 'studentCategoryId', label: students.filterStudentCategory, value: cat?.name ?? query.studentCategoryId });
    }
    if (query.accountStatus) {
      chips.push({ key: 'accountStatus', label: students.filterAccountStatus, value: (statusLabels as any)[query.accountStatus] ?? query.accountStatus });
    }
    return chips;
  }, [query.matric, query.college, query.department, query.program, query.studentCategoryId, query.accountStatus, categoryOptions]);

  const activeFilterCount = activeFilterChips.length;
  const hasActiveSearchOrFilters = !!query.q.trim() || activeFilterCount > 0;

  // Clears only the advanced filters (search stays as typed) — used by the
  // filter drawer's `Clear` action.
  const clearAdvancedFilters = () =>
    setQuery((prev) => ({
      ...prev,
      matric: '', college: '', department: '', program: '',
      studentCategoryId: '', accountStatus: '', page: '1',
    }));

  const clearFilters = () =>
    setQuery((prev) => ({
      ...prev,
      q: '', matric: '', college: '', department: '', program: '',
      studentCategoryId: '', accountStatus: '', page: '1',
    }));

  const removeFilter = (key: string) => setQuery((prev) => ({ ...prev, [key]: '', page: '1' }));

  // Mobile card overflow menu — every row capability stays reachable.
  const cardMenuItems = (s: StudentRow): MenuItem[] => [
    { id: 'view', label: students.detailsAction, onClick: () => setDetailStudent(s) },
    { id: 'edit', label: students.editAction, onClick: () => openEdit(s) },
    { id: 'resend', label: students.resendAction, onClick: () => setResendStudent(s) },
    ...rowMenuItems(s),
    { id: 'delete', label: students.deleteAction, danger: true, onClick: () => openDeleteStudent(s) },
  ];

  // The advanced filter controls, rendered identically in the desktop filter bar
  // and the mobile/tablet filter drawer so the two never drift apart.
  const advancedFilterFields = (
    <>
      <Field label="Matric">
        <Input placeholder="2023/SCI/1000" value={query.matric} onChange={(e) => setQuery({ ...query, matric: e.target.value, page: '1' })} />
      </Field>
      <Field label={students.filterCollege}>
        <Input placeholder={i18n.dashboard.admin.collegePlaceholder} value={query.college} onChange={(e) => setQuery({ ...query, college: e.target.value, page: '1' })} />
      </Field>
      <Field label={students.filterDepartment}>
        <Input placeholder={i18n.dashboard.admin.departmentPlaceholder} value={query.department} onChange={(e) => setQuery({ ...query, department: e.target.value, page: '1' })} />
      </Field>
      <Field label={students.filterProgram}>
        <Input placeholder="B.Sc. Computer Science" value={query.program} onChange={(e) => setQuery({ ...query, program: e.target.value, page: '1' })} />
      </Field>
      <Field label={students.filterStudentCategory}>
        <Select value={query.studentCategoryId} onChange={(e) => setQuery({ ...query, studentCategoryId: e.target.value, page: '1' })}>
          <option value="">{students.filterAll}</option>
          {categoryOptions.map((c) => <option key={c.id} value={String(c.id)}>{c.name}</option>)}
        </Select>
      </Field>
      <Field label={students.filterAccountStatus}>
        <Select value={query.accountStatus} onChange={(e) => setQuery({ ...query, accountStatus: e.target.value, page: '1' })}>
          <option value="">{students.filterAll}</option>
          {STATUSES.map((s) => <option key={s} value={s}>{(statusLabels as any)[s]}</option>)}
        </Select>
      </Field>
      <Field label={students.sortBy}>
        <Select value={query.sort} onChange={(e) => setQuery({ ...query, sort: e.target.value })}>
          <option value="createdAt">{students.sortCreatedAt}</option>
          <option value="firstName">{students.sortFirstName}</option>
          <option value="lastName">{students.sortLastName}</option>
          <option value="email">{students.sortEmail}</option>
          <option value="matricNumber">{students.sortMatricNumber}</option>
        </Select>
      </Field>
      <Field label={students.order}>
        <Select value={query.order} onChange={(e) => setQuery({ ...query, order: e.target.value })}>
          <option value="asc">{students.orderAsc}</option>
          <option value="desc">{students.orderDesc}</option>
        </Select>
      </Field>
      <Field label={students.pageSize}>
        <Select value={query.pageSize} onChange={(e) => setQuery({ ...query, pageSize: e.target.value, page: '1' })}>
          {[10, 25, 50, 100].map((n) => <option key={n} value={String(n)}>{n}</option>)}
        </Select>
      </Field>
    </>
  );

  // Bulk-upload preview sample columns (union of the sample records' fields).
  const bulkValidSample = bulkStage?.preview.validSample ?? [];
  const bulkValidColumns = validSampleColumns(bulkValidSample);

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
      {!editorOpen && !bulkOpen ? (
      <div className="w-full space-y-6">
        <PageHeader
          title={students.pageTitle}
          description={students.pageSubtitle}
          actions={
            <Button onClick={() => setSearchParams({ view: 'create' })}>
              {students.createButton}
            </Button>
          }
          tabs={
            <Tabs
              variant="pill"
              value={viewMode === 'upload' || viewMode === 'history' ? viewMode : 'list'}
              onChange={(id) => setSearchParams(id === 'list' ? {} : { view: id })}
              items={[
                { id: 'list', label: students.pageTitle },
                ...(canBulk ? [{ id: 'upload', label: students.uploadButton }] : []),
                ...(canViewHistory ? [{ id: 'history', label: students.historyTab }] : []),
              ]}
            />
          }
        />

        {viewMode === 'history' && canViewHistory ? (
          <ImportHistoryPage />
        ) : viewMode === 'history' ? (
          // Direct-URL denial: ?view=history without VIEW_IMPORT_HISTORY must
          // never render import-history data — show an explicit Access Denied.
          <div
            role="alert"
            data-testid="import-history-access-denied"
            className="mx-auto max-w-xl rounded-panel border border-danger-line bg-surface p-8 text-center shadow-card"
          >
            <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-full bg-danger-soft">
              <XCircle className="h-7 w-7 text-danger" />
            </div>
            <h2 className="mb-2 text-section text-ink-900">Access Denied</h2>
            <p className="mb-6 text-body text-ink-500">
              Your account does not have the required permissions to view Import History.
            </p>
            <Button onClick={() => setSearchParams({})}>Back to Students</Button>
          </div>
        ) : (
          <>
        {/* Directory toolbar — mobile-first: page identity → primary action →
            search → compact filter/sort controls → results. The full advanced
            filter set is NOT rendered inline on small screens (§2/§3). */}
        <Card>
          <CardBody className="space-y-3">
            <Field label={students.searchLabel}>
              <Input
                type="search"
                leadingIcon={<Search className="h-4 w-4" aria-hidden="true" />}
                placeholder={students.searchPlaceholder}
                value={query.q}
                onChange={(e) => setQuery({ ...query, q: e.target.value, page: '1' })}
              />
            </Field>

            {/* Compact controls — mobile / tablet only. */}
            <div className="flex items-center gap-2 lg:hidden">
              <Button
                variant="secondary"
                leadingIcon={<SlidersHorizontal className="h-4 w-4" aria-hidden="true" />}
                onClick={() => setFiltersOpen(true)}
              >
                {students.filtersLabel}{activeFilterCount > 0 ? ` (${activeFilterCount})` : ''}
              </Button>
              <Select
                aria-label={students.sortLabel}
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

            {/* Removable active-filter chips (§3). */}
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
                      aria-label={`${students.removeFilter}: ${c.label}`}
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
                  {students.clearAll}
                </button>
              </div>
            )}
          </CardBody>
        </Card>

        {/* Results — cards at mobile (§5), column-reduced table at ≥md (§6). */}
        {loading && !loadedOnceRef.current ? (
          <TableWrap>
            <TableSkeleton rows={7} cols={7} />
          </TableWrap>
        ) : loadError ? (
          <TableWrap>
            <ErrorState
              title={students.loadErrorTitle}
              description={
                <>
                  {students.loadErrorDesc}
                  <span className="mt-1 block font-mono text-caption text-ink-400">Reference: {loadError.ref}</span>
                </>
              }
              action={<Button variant="secondary" onClick={() => loadStudents()}>{students.retryAction}</Button>}
            />
          </TableWrap>
        ) : rows.length === 0 ? (
          <TableWrap>
            <EmptyState
              icon={<GraduationCap className="h-6 w-6" aria-hidden="true" />}
              title={hasActiveSearchOrFilters ? students.noMatchTitle : students.noRecords}
              description={hasActiveSearchOrFilters ? students.noMatchDesc : students.noRecordsDesc}
              action={
                hasActiveSearchOrFilters ? (
                  <Button variant="secondary" onClick={clearFilters}>{students.clearFilters}</Button>
                ) : undefined
              }
            />
          </TableWrap>
        ) : (
          <>
            {/* Mobile result cards */}
            <div className="space-y-3 md:hidden">
              {rows.map((s) => (
                <Card key={s.id}>
                  <CardBody className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="truncate font-medium text-ink-900">{s.firstName} {s.middleName ?? ''} {s.lastName}</div>
                      <div className="mt-0.5 font-mono text-body-sm text-ink-500">{s.matricNumber ?? '—'}</div>
                      <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-caption text-ink-500">
                        <span>{s.program ?? '—'}</span>
                        {s.level != null && <span>{s.level} Level</span>}
                      </div>
                      <div className="mt-2"><StatusPill status={s.accountStatus} /></div>
                    </div>
                    <DropdownMenu
                      trigger={<span aria-hidden="true" className="text-base leading-none">⋯</span>}
                      triggerLabel={students.moreActions}
                      items={cardMenuItems(s)}
                    />
                  </CardBody>
                </Card>
              ))}
            </div>

            {/* Tablet / desktop table — low-priority columns reveal at lg */}
            <div className="hidden md:block">
              <TableWrap>
                <Table>
                  <THead>
                    <tr>
                      {[
                        { label: students.headerMatric },
                        { label: students.headerName },
                        { label: students.headerEmail, className: 'hidden lg:table-cell' },
                        { label: students.headerPhone, className: 'hidden lg:table-cell' },
                        { label: students.headerCollege, className: 'hidden lg:table-cell' },
                        { label: students.headerDepartment, className: 'hidden lg:table-cell' },
                        { label: students.headerProgram },
                        { label: students.headerStudentCategory, className: 'hidden lg:table-cell' },
                        { label: students.headerAccountStatus },
                        { label: students.headerWalletBalance },
                        { label: students.headerCreated, className: 'hidden lg:table-cell' },
                        { label: students.headerActions },
                      ].map((h) => <TH key={h.label} className={h.className}>{h.label}</TH>)}
                    </tr>
                  </THead>
                  <TBody>
                    {rows.map((s) => (
                      <TR key={s.id}>
                        <TD className="whitespace-nowrap font-mono text-body-sm">{s.matricNumber ?? '—'}</TD>
                        <TD className="whitespace-nowrap">
                          <div className="font-medium text-ink-900">{s.firstName} {s.middleName ?? ''} {s.lastName}</div>
                          <div className="text-caption text-ink-500">#{s.id}</div>
                        </TD>
                        <TD className="hidden whitespace-nowrap break-all lg:table-cell">{s.email}</TD>
                        <TD className="hidden whitespace-nowrap lg:table-cell">{s.phoneNumber ?? '—'}</TD>
                        <TD className="hidden whitespace-nowrap lg:table-cell">{s.college ?? '—'}</TD>
                        <TD className="hidden whitespace-nowrap lg:table-cell">{s.department ?? '—'}</TD>
                        <TD className="whitespace-nowrap">{s.program ?? '—'}</TD>
                        <TD className="hidden whitespace-nowrap lg:table-cell">{categoryLabel(s)}</TD>
                        <TD className="whitespace-nowrap"><StatusPill status={s.accountStatus} /></TD>
                        <TD className="whitespace-nowrap font-medium text-ink-900">{walletBalance(s)}</TD>
                        <TD className="hidden whitespace-nowrap text-caption text-ink-500 lg:table-cell">{s.createdAt ? new Date(s.createdAt).toLocaleDateString() : '—'}</TD>
                        <TD className="whitespace-nowrap">
                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              className="rounded-control px-2 py-1 text-body-sm font-medium text-brand-600 transition-colors duration-[var(--dur-micro)] hover:bg-brand-50"
                              onClick={() => setDetailStudent(s)}
                            >
                              View
                            </button>
                            <button
                              type="button"
                              className="rounded-control px-2 py-1 text-body-sm font-medium text-brand-600 transition-colors duration-[var(--dur-micro)] hover:bg-brand-50"
                              onClick={() => openEdit(s)}
                            >
                              {students.editAction}
                            </button>
                            <button
                              type="button"
                              className="inline-flex items-center gap-1 rounded-control px-2 py-1 text-body-sm font-medium text-info transition-colors duration-[var(--dur-micro)] hover:bg-info-soft"
                              onClick={() => setResendStudent(s)}
                              title="Force reset password & resend credentials email"
                            >
                              <Send className="h-3.5 w-3.5" /> Resend Creds
                            </button>
                            <button
                              type="button"
                              className="inline-flex items-center gap-1 rounded-control px-2 py-1 text-body-sm font-medium text-danger transition-colors duration-[var(--dur-micro)] hover:bg-danger-soft"
                              onClick={() => openDeleteStudent(s)}
                              title="Delete student permanently"
                            >
                              <Trash2 className="h-3.5 w-3.5" /> Delete
                            </button>
                            <DropdownMenu
                              trigger={<span aria-hidden="true" className="text-base leading-none">⋯</span>}
                              triggerLabel="More actions"
                              items={rowMenuItems(s)}
                            />
                          </div>
                        </TD>
                      </TR>
                    ))}
                  </TBody>
                </Table>
              </TableWrap>
            </div>
          </>
        )}

        {/* Pagination */}
        <div className="flex flex-col gap-4 px-1 py-1 text-body-sm text-ink-500 sm:flex-row sm:items-center sm:justify-between">
          <div>
            {data ? `${data.pageSize * (data.page - 1) + (rows.length ? 1 : 0)}–${data.pageSize * (data.page - 1) + rows.length} ${students.of} ${data.total}` : loadedOnceRef.current ? '0 results' : ''}
          </div>
          <div className="flex items-center gap-2">
            <Button size="sm" variant="secondary" onClick={() => setPage(currentPage - 1)} disabled={currentPage <= 1 || !data}>
              {students.prev}
            </Button>
            <span className="min-w-[4rem] text-center font-medium text-ink-900">
              {students.page} {currentPage} {students.of} {totalPages}
            </span>
            <Button size="sm" variant="secondary" onClick={() => setPage(currentPage + 1)} disabled={currentPage >= totalPages || !data}>
              {students.next}
            </Button>
          </div>
        </div>

        {/* Advanced filters — mobile / tablet drawer (§4). Same field set and
            semantics as the desktop bar; only the presentation differs. */}
        <Drawer
          isOpen={filtersOpen}
          onClose={() => setFiltersOpen(false)}
          title={students.filtersLabel}
          description={students.filterDrawerHint}
          side="right"
          size="md"
          footer={
            <>
              <Button variant="ghost" onClick={clearAdvancedFilters}>{students.clearFilters}</Button>
              <Button onClick={() => setFiltersOpen(false)}>{students.applyFilters}</Button>
            </>
          }
        >
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            {advancedFilterFields}
          </div>
        </Drawer>

        {/* Student details (read-only) */}
        <Drawer
          isOpen={detailStudent !== null}
          onClose={() => setDetailStudent(null)}
          title={detailStudent ? `${detailStudent.firstName} ${detailStudent.lastName}` : ''}
          description={detailStudent ? `Student #${detailStudent.id}` : undefined}
          size="md"
          footer={
            detailStudent ? (
              <>
                <Button variant="secondary" onClick={() => setDetailStudent(null)}>Close</Button>
                <Button
                  onClick={() => {
                    const s = detailStudent;
                    setDetailStudent(null);
                    openEdit(s);
                  }}
                >
                  {students.editAction}
                </Button>
              </>
            ) : null
          }
        >
          {detailStudent && (
            <dl className="divide-y divide-line-100">
              {([
                ['Matric No.', detailStudent.matricNumber ?? '—'],
                ['Admission No.', detailStudent.admissionNumber ?? '—'],
                ['JAMB No.', detailStudent.jambNumber ?? '—'],
                ['Email', detailStudent.email],
                ['Phone', detailStudent.phoneNumber ?? '—'],
                ['College', detailStudent.college ?? '—'],
                ['Department', detailStudent.department ?? '—'],
                ['Programme', detailStudent.program ?? '—'],
                ['Category', categoryLabel(detailStudent)],
                ['Level', detailStudent.level != null ? String(detailStudent.level) : '—'],
                ['Entry Mode', detailStudent.entryMode ?? '—'],
                ['Admission Year', detailStudent.admissionYear != null ? String(detailStudent.admissionYear) : '—'],
                ['Graduation Year', detailStudent.graduationYear != null ? String(detailStudent.graduationYear) : '—'],
                ['Academic Session', detailStudent.academicSession ?? '—'],
                ['Address', detailStudent.address ?? '—'],
                ['Wallet Balance', walletBalance(detailStudent)],
                ['Created', detailStudent.createdAt ? new Date(detailStudent.createdAt).toLocaleString() : '—'],
              ] as Array<[string, string]>).map(([k, v]) => (
                <div key={k} className="flex items-start justify-between gap-4 py-2.5">
                  <dt className="text-body-sm text-ink-500">{k}</dt>
                  <dd className="break-all text-right text-body-sm font-medium text-ink-900">{v}</dd>
                </div>
              ))}
              <div className="flex items-center justify-between py-2.5">
                <dt className="text-body-sm text-ink-500">Account Status</dt>
                <dd><StatusPill status={detailStudent.accountStatus} /></dd>
              </div>
            </dl>
          )}
        </Drawer>
          </>
        )}
      </div>
      ) : null}

      {/* Alert (toast-ish modal) */}
      <Modal
        isOpen={alert.isOpen}
        onClose={() => setAlert({ ...alert, isOpen: false })}
        title={alert.title}
        footer={
          alert.onAction && alert.actionLabel ? (
            <>
              <Button variant="ghost" onClick={() => setAlert({ ...alert, isOpen: false })}>
                Close
              </Button>
              <Button
                onClick={() => {
                  const fn = alert.onAction;
                  setAlert({ ...alert, isOpen: false });
                  setTimeout(() => fn?.(), 0);
                }}
              >
                {alert.actionLabel}
              </Button>
            </>
          ) : (
            <Button onClick={() => setAlert({ ...alert, isOpen: false })}>OK</Button>
          )
        }
      >
        <div className="flex items-start gap-3">
          <div
            data-tone={alert.type === 'error' ? 'danger' : alert.type}
            className={
              'flex h-10 w-10 shrink-0 items-center justify-center rounded-control border ' +
              (alert.type === 'success'
                ? 'bg-success-soft text-success border-success-line'
                : alert.type === 'error'
                ? 'bg-danger-soft text-danger border-danger-line'
                : 'bg-brand-50 text-brand-700 border-brand-100')
            }
          >
            {alert.type === 'success' ? (
              <CheckCircle2 className="w-5 h-5" />
            ) : alert.type === 'error' ? (
              <XCircle className="w-5 h-5" />
            ) : (
              <AlertTriangle className="w-5 h-5" />
            )}
          </div>
          <div className="min-w-0 flex-1">
            <p className="whitespace-pre-wrap break-words select-text text-body leading-relaxed text-ink-700">{alert.message}</p>
            {alert.details && alert.details.length > 0 && (
              <ul className="mt-3 space-y-1.5">
                {alert.details.map((d, i) => (
                  <li key={i} className="ml-0.5 border-l-2 border-line-300 pl-3 text-body-sm leading-relaxed text-ink-600">
                    {d}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </Modal>

      {/* Create / Edit (full-page) */}
      {editorOpen !== null && (
        <div className="w-full space-y-6">
          {/* Page header */}
          <div className="space-y-2">
            <Button variant="link" onClick={closeEditor} leadingIcon={<ArrowLeft className="h-4 w-4" />}>
              Back to students
            </Button>
            <h1 className="text-page-title text-ink-900">
              {editorOpen === 'create' ? students.createTitle : students.editTitle}
            </h1>
          </div>
          {/* Form body */}
          <div className="rounded-card border border-line-200 bg-surface p-6 shadow-card">
        <div className="space-y-6">
          {/* SECTION 1: PERSONAL */}
          {sectionHead('Personal Information', <User className="h-4 w-4" />, editorOpen === 'create' ? 'Core identifying details for the new student.' : 'Update student personal details.')}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Field label={students.fieldFirstName} required validity={textReq(editorState.firstName)} forceValidation={editorValidityCheck > 0}>
              <input key="create-student-firstname" autoComplete="off" className={validInput(textReq(editorState.firstName))} value={editorState.firstName} onChange={(e) => patchEditor({ firstName: e.target.value })} placeholder="e.g. Adebayo" />
            </Field>
            <Field label={students.fieldLastName} required validity={textReq(editorState.lastName)} forceValidation={editorValidityCheck > 0}>
              <input key="create-student-lastname" autoComplete="off" className={validInput(textReq(editorState.lastName))} value={editorState.lastName} onChange={(e) => patchEditor({ lastName: e.target.value })} placeholder="e.g. Okafor" />
            </Field>
            <div className="sm:col-span-2">
              <Field label={students.fieldMiddleName} hint="Will be omitted from receipts if blank.">
                <input key="create-student-middlename" autoComplete="off" className={validInput()} value={editorState.middleName} onChange={(e) => patchEditor({ middleName: e.target.value })} placeholder="e.g. Chinedu (optional)" />
              </Field>
            </div>
            <Field label={students.fieldEmail} required validity={emailValidity} forceValidation={editorValidityCheck > 0}>
              <input key="create-student-email" type="email" autoComplete="off" className={validInput(emailValidity)} value={editorState.email} onChange={(e) => patchEditor({ email: e.target.value })} placeholder="student.name@university.edu.ng" />
            </Field>
            <Field label={students.fieldPhoneNumber} hint="Used for SMS notifications if configured.">
              <input key="create-student-phone" autoComplete="off" inputMode="tel" className={validInput()} value={editorState.phoneNumber} onChange={(e) => patchEditor({ phoneNumber: e.target.value })} placeholder="0801 234 5678" />
            </Field>
            <div className="sm:col-span-2">
              <Field label={students.fieldMatricNumber} required validity={textReq(editorState.matricNumber)} forceValidation={editorValidityCheck > 0} hint="Unique identifier. Used later by Bursary/Admin to issue DIRECT BILLS to this student.">
                <input key="create-student-matric" autoComplete="off" className={`${validInput(textReq(editorState.matricNumber))} font-mono tracking-wide`} value={editorState.matricNumber} onChange={(e) => patchEditor({ matricNumber: e.target.value })} placeholder="e.g. 2025/ENG/0001" />
              </Field>
            </div>
          </div>

          {/* SECTION 2: ACADEMIC PLACEMENT */}
          {sectionHead('Academic Placement', <GraduationCap className="w-4 h-4" />, editorOpen === 'create' ? 'Pick Programme — College & Department are auto-filled for you.' : 'Programme changes auto cascade to Department & College.')}
          {hierarchyLoading ? (
            <div className="flex items-center gap-2 rounded-control bg-surface-muted px-3 py-4 text-body-sm text-ink-500">
              <Loader2 className="w-4 h-4 animate-spin" /> Loading programmes and sessions…
            </div>
          ) : hierarchyErr ? (
            <div className="flex items-start gap-2 rounded-control border border-danger-line bg-danger-soft px-3 py-4 text-body-sm text-danger">
              <XCircle className="w-4 h-4 mt-0.5 shrink-0" />
              <div>
                Couldn't load the academic setup. Make sure your session is valid or refresh the page.
                <div className="mt-1 text-helper text-danger">{hierarchyErr}</div>
              </div>
            </div>
          ) : (
            <>
              {programmeOptions.length === 0 && (
                <div className="mb-4 flex gap-2 rounded-control border border-warning-line bg-warning-soft p-3 text-helper text-warning">
                  <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
                  <div>
                    <div className="font-semibold">No programmes set up yet.</div>
                    <div className="mt-0.5">Go to <span className="font-medium">ACADEMIC STRUCTURE → Programmes</span> to define at least one Programme (with a parent Department & College). Then return here.</div>
                  </div>
                </div>
              )}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="sm:col-span-2">
                  <Field label="Programme" required validity={textReq(editorState.programmeId)} forceValidation={editorValidityCheck > 0} hint="Once selected, Department and College are auto-inferred for you.">
                    <select
                      key="create-student-programme"
                      className={validInput(textReq(editorState.programmeId))}
                      value={editorState.programmeId}
                      onChange={(e) => patchEditor({ programmeId: e.target.value })}
                    >
                      <option value="">— Select a Programme —</option>
                      {programmeOptions.map((p) => (
                        <option key={p.id} value={String(p.id)}>
                          {p.name}{p.code ? ` (${p.code})` : ''}{p.departmentName && p.collegeName ? ` — ${p.departmentName}, ${p.collegeName}` : ''}
                        </option>
                      ))}
                    </select>
                  </Field>
                </div>

                {selectedProgramme && (selectedProgramme.departmentName || selectedProgramme.collegeName) && (
                  <div className="sm:col-span-2 -mt-1 mb-1 grid grid-cols-1 gap-3 rounded-control border border-info-line bg-info-soft p-3 sm:grid-cols-2">
                    <div>
                      <div className="text-badge uppercase tracking-wide text-info">College (auto)</div>
                      <div className="mt-0.5 text-body-sm text-ink-700">{selectedProgramme.collegeName || '—'}</div>
                    </div>
                    <div>
                      <div className="text-badge uppercase tracking-wide text-info">Department (auto)</div>
                      <div className="mt-0.5 text-body-sm text-ink-700">{selectedProgramme.departmentName || '—'}</div>
                    </div>
                  </div>
                )}

                <Field
                  label={students.fieldStudentCategory}
                  hint={categoryErr ?? students.fieldStudentCategoryHint}
                >
                  <select
                    key="create-student-category"
                    className={validInput()}
                    value={editorState.studentCategoryId}
                    onChange={(e) => patchEditor({ studentCategoryId: e.target.value })}
                    disabled={categoryLoading}
                  >
                    <option value="">{categoryLoading ? 'Loading…' : '— Select a Student Category —'}</option>
                    {editorCategoryOptions.map((c) => (
                      <option key={c.id} value={String(c.id)}>
                        {c.name}{c.isActive ? '' : ' (inactive)'}
                      </option>
                    ))}
                  </select>
                </Field>

                {editorOpen === 'edit' && (
                  <Field label={students.fieldAccountStatus}>
                    <select key="create-student-status" className={validInput()} value={editorState.accountStatus} onChange={(e) => patchEditor({ accountStatus: e.target.value })}>
                      {STATUSES.map((s) => <option key={s} value={s}>{(statusLabels as any)[s]}</option>)}
                    </select>
                  </Field>
                )}
              </div>
            </>
          )}

          {/* SECTION 3: ACCESS */}
          {sectionHead('Student Login Access', <Key className="h-4 w-4" />, editorOpen === 'create' ? 'Strong temporary password is auto-generated for you. Share it securely.' : 'Leave the password field blank to keep the existing one.')}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="sm:col-span-2">
              <Field
                label={students.fieldPassword}
                required={editorOpen === 'create'}
                validity={editorOpen === 'edit' ? 'idle' : (editorState.password.length >= 8 ? 'ok' : (editorValidityCheck > 0 ? 'err' : 'idle'))}
                hint={editorOpen === 'create' ? 'At least 8 characters. Copy this password and share it with the student in person or via secure email.' : 'Leave blank to keep their current password.'}
              >
                <div className="relative">
                  <input
                    key="create-student-password"
                    type={showPassword ? 'text' : 'password'}
                    readOnly={editorOpen === 'edit' && !editorState.password}
                    className={`${validInput(editorOpen === 'edit' ? 'idle' : (editorState.password.length >= 8 ? 'ok' : (editorValidityCheck > 0 ? 'err' : 'idle')))} font-mono tracking-wider pr-[120px]`}
                    value={editorOpen === 'edit' && !editorState.password ? '•••••••• (unchanged)' : editorState.password}
                    onChange={(e) => patchEditor({ password: e.target.value })}
                  />
                  <div className="absolute right-1 top-1/2 -translate-y-1/2 flex items-center gap-1 pr-1">
                    {editorOpen === 'create' && (
                      <>
                        <button
                          type="button"
                          onClick={copyPw}
                          title="Copy password"
                          className={`inline-flex h-8 w-8 items-center justify-center rounded-control text-body-sm transition-colors duration-[var(--dur-micro)] hover:bg-line-100 ${copiedPw ? 'text-success' : 'text-ink-500'}`}
                        >
                          {copiedPw ? <CheckCircle2 className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
                        </button>
                        <button type="button" onClick={rerollPw} title="Generate new password" className="inline-flex h-8 w-8 items-center justify-center rounded-control text-ink-500 transition-colors duration-[var(--dur-micro)] hover:bg-line-100">
                          <RefreshCw className="w-4 h-4" />
                        </button>
                      </>
                    )}
                    <button type="button" onClick={() => setShowPassword((s) => !s)} title={showPassword ? 'Hide password' : 'Show password'} className="inline-flex h-8 w-8 items-center justify-center rounded-control text-ink-500 transition-colors duration-[var(--dur-micro)] hover:bg-line-100">
                      {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>
              </Field>
            </div>
          </div>
        </div>
          </div>
          {/* Action bar */}
          <div className="flex w-full flex-col gap-3 pt-2 sm:flex-row sm:items-center sm:justify-between">
            {editorOpen === 'create' && (
              <div className="flex flex-wrap items-center gap-1.5">
                {requiredChecksCreate().map((c) => (
                  <Badge key={c.field} tone={c.ok ? 'success' : editorValidityCheck > 0 ? 'danger' : 'neutral'}>
                    {c.field}
                  </Badge>
                ))}
              </div>
            )}
            <div className="ml-auto flex items-center justify-end gap-3">
              <Button variant="ghost" onClick={closeEditor}>
                {students.cancelButton}
              </Button>
              <Button
                onClick={submitEditor}
                loading={editorSubmitting}
                disabled={editorOpen === 'create' && editorValidityCheck > 0 && !formReadyCreate}
              >
                {editorSubmitting ? students.submitting : (editorOpen === 'create' ? students.createSubmit : students.editSubmit)}
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Reset password */}
      <Modal
        isOpen={resetOpen !== null}
        onClose={() => setResetOpen(null)}
        title={students.resetTitle}
        footer={
          <>
            <Button variant="ghost" onClick={() => setResetOpen(null)}>
              {students.cancelButton}
            </Button>
            {tempPassword ? (
              <div className="flex items-center gap-2">
                <Button
                  variant="secondary"
                  onClick={submitReset}
                  loading={resetSubmitting}
                  leadingIcon={<RefreshCw className="w-4 h-4" />}
                >
                  Regenerate
                </Button>
                <Button onClick={() => setResetOpen(null)}>Done</Button>
              </div>
            ) : (
              <Button onClick={submitReset} loading={resetSubmitting}>
                {resetSubmitting ? students.submitting : students.resetSubmit}
              </Button>
            )}
          </>
        }
      >
        {tempPassword ? (
          <div className="space-y-5">
            <div className="flex items-start gap-3 rounded-control border border-warning-line bg-warning-soft p-4">
              <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0 text-warning" />
              <div className="space-y-1">
                <div className="text-body font-semibold text-warning">
                  Temporary password issued
                </div>
                <div className="text-helper leading-relaxed text-warning">
                  This password will be shown ONLY ONCE — save or share it securely.
                  On first login, the student <strong>must change it immediately</strong>.
                </div>
              </div>
            </div>

            <div className="rounded-card border border-line-200 bg-surface-muted p-5">
              <div className="mb-2 flex items-center justify-between">
                <div className="text-badge uppercase tracking-wide text-ink-500">
                  Temporary Password
                </div>
                <Badge tone="info">
                  <Key className="h-3 w-3" />
                  14 chars · Strong
                </Badge>
              </div>

              <div className="relative">
                <input
                  readOnly
                  type={showResetPw ? 'text' : 'password'}
                  value={tempPassword}
                  className="w-full rounded-control border border-line-300 bg-white py-3 pl-4 pr-[140px] font-mono text-body tracking-wider text-ink-900 focus:outline-none focus:ring-2 focus:ring-brand-500/30"
                />
                <div className="absolute inset-y-0 right-2 flex items-center gap-1.5 pr-1">
                  <button
                    type="button"
                    onClick={() => setShowResetPw((s) => !s)}
                    title={showResetPw ? 'Hide' : 'Show'}
                    className="rounded-control p-1.5 text-ink-500 transition-colors duration-[var(--dur-micro)] hover:bg-line-100"
                  >
                    {showResetPw ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                  <button
                    type="button"
                    onClick={copyResetPw}
                    title={copiedResetPw ? 'Copied!' : 'Copy to clipboard'}
                    className={`inline-flex items-center gap-1 rounded-control px-3 py-1.5 text-body-sm font-medium transition-colors duration-[var(--dur-micro)] ${
                      copiedResetPw
                        ? 'bg-success text-white'
                        : 'bg-brand-500 text-white hover:bg-brand-600'
                    }`}
                  >
                    {copiedResetPw ? (
                      <>
                        <CheckCircle2 className="w-3.5 h-3.5" /> Copied
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5" /> Copy
                      </>
                    )}
                  </button>
                </div>
              </div>
            </div>

            <div className="flex items-start gap-3 rounded-control border border-line-200 bg-surface-muted p-4">
              <Lock className="mt-0.5 h-4 w-4 shrink-0 text-ink-500" />
              <div className="text-helper leading-relaxed text-ink-600">
                <div className="mb-0.5 font-semibold text-ink-700">Security guidance</div>
                Share this password via an encrypted or in-person channel (never plain email/SMS).
                The student's next login is blocked until they choose a NEW personal password.
              </div>
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            <p className="text-body leading-relaxed text-ink-700">{students.resetConfirm}</p>
            {resetOpen && (
              <div className="rounded-control border border-info-line bg-info-soft p-3 text-body-sm">
                <div className="font-semibold text-ink-900">
                  {resetOpen.firstName} {resetOpen.middleName ? `${resetOpen.middleName} ` : ''}{resetOpen.lastName}
                </div>
                <div className="mt-0.5 font-mono text-caption text-ink-500">
                  {resetOpen.matricNumber ?? `User #${resetOpen.id}`} · {resetOpen.email}
                </div>
              </div>
            )}
          </div>
        )}
      </Modal>

      {/* Set status via ConfirmAction */}
      <ConfirmAction
        isOpen={setStatusStudent !== null}
        onClose={() => setSetStatusStudent(null)}
        onConfirm={submitSetStatus}
        title={setStatusStudent ? students.setStatusTitle((statusLabels as any)[setStatusStudent.status]) : ''}
        description={
          setStatusStudent
            ? students.setStatusConfirm(
                `${setStatusStudent.student.firstName} ${setStatusStudent.student.lastName}`,
                (statusLabels as any)[setStatusStudent.status],
              )
            : ''
        }
        resourceLabel={
          setStatusStudent
            ? `Student: ${setStatusStudent.student.firstName} ${setStatusStudent.student.lastName} (${setStatusStudent.student.matricNumber ?? '#' + setStatusStudent.student.id})`
            : ''
        }
        reasonRequired={setStatusStudent ? statusIsDestructive(setStatusStudent.status) : false}
        confirmVariant={setStatusStudent && statusIsDestructive(setStatusStudent.status) ? 'danger' : 'warning'}
        confirmLabel={students.setStatusSubmit}
        loading={setStatusSubmitting}
      />

      {/* Resend Credentials Confirmation */}
      <ConfirmAction
        isOpen={resendStudent !== null}
        onClose={() => !resendSubmitting && setResendStudent(null)}
        onConfirm={() => submitResendCredentials()}
        title="Force Resend Credentials Email?"
        description="This will RESET the student's current password to a new random temporary one and send the new password via email to the address on file. The student will be required to choose a new password on next login."
        resourceLabel={
          resendStudent
            ? `Student: ${resendStudent.firstName} ${resendStudent.lastName}${resendStudent.matricNumber ? ` (${resendStudent.matricNumber})` : ''} → ${resendStudent.email}`
            : ''
        }
        confirmLabel="Yes — Reset Password & Email New Credentials"
        confirmVariant="warning"
        cancelLabel="Cancel"
        loading={resendSubmitting}
      />

      {/* Delete Student Confirmation */}
      <ConfirmAction
        isOpen={confirm.isOpen}
        onClose={() => !confirm.loading && setConfirm({ ...confirm, isOpen: false })}
        onConfirm={confirm.onConfirm}
        title={confirm.title}
        description={confirm.description}
        resourceLabel={confirm.resourceLabel}
        confirmLabel="Delete permanently"
        confirmVariant="danger"
        cancelLabel="Cancel"
        loading={confirm.loading}
      />

      {/* Bulk Upload (full-page) */}
      {bulkOpen && (
        <div className="w-full space-y-6">
          {/* Page header */}
          <div className="space-y-2">
            <Button variant="link" onClick={closeBulk} leadingIcon={<ArrowLeft className="h-4 w-4" />}>
              Back to students
            </Button>
            <h1 className="text-page-title text-ink-900">{students.uploadTitle}</h1>
            <p className="max-w-3xl text-body-sm text-ink-500">{students.uploadSubtitle}</p>
          </div>

          {/* Stepper */}
          <ol className="flex flex-wrap items-center gap-x-2 gap-y-3">
            {[students.uploadStep1, students.uploadStep2, students.uploadStep3].map((label, i) => {
              const n = i + 1;
              const done = bulkStep > n;
              const active = bulkStep === n;
              return (
                <li key={label} className="flex items-center gap-2">
                  <span
                    className={`flex h-7 w-7 items-center justify-center rounded-full text-badge ${
                      done ? 'bg-success text-white' : active ? 'bg-brand-500 text-white' : 'bg-line-100 text-ink-500 ring-1 ring-inset ring-line-200'
                    }`}
                  >
                    {done ? <CheckCircle2 className="h-4 w-4" /> : n}
                  </span>
                  <span className={`text-body-sm font-medium ${active ? 'text-ink-900' : done ? 'text-success' : 'text-ink-400'}`}>{label}</span>
                  {i < 2 && <ChevronRight className="mx-1 h-4 w-4 text-ink-400" />}
                </li>
              );
            })}
          </ol>

          {/* Body */}
          <div className="rounded-card border border-line-200 bg-surface p-6 shadow-card sm:p-8">
          {bulkStep === 1 && (
            <div className="space-y-8">
              <section className="rounded-card border border-info-line bg-info-soft p-5 sm:p-6">
                <div className="flex flex-col gap-5 lg:flex-row lg:items-start lg:justify-between">
                  <div className="max-w-2xl">
                    <h2 className="flex items-center gap-2 text-card-title text-ink-900">
                      <Info className="h-4 w-4 text-info" /> {students.uploadTemplateTitle}
                    </h2>
                    <p className="mt-2 text-body text-ink-600">{students.uploadTemplateDesc}</p>
                    <ul className="mt-3 space-y-2 text-body text-ink-700">
                      <li className="flex gap-2.5"><span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-info" /><span>{students.uploadSheetGuide}</span></li>
                      <li className="flex gap-2.5"><span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-info" /><span>{students.uploadSheetTemplate}</span></li>
                      <li className="flex gap-2.5"><span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-info" /><span>{students.uploadSheetProgrammes}</span></li>
                    </ul>
                    <p className="mt-3 text-helper text-ink-500">{students.uploadRequiredHint}</p>
                  </div>
                  <div className="flex shrink-0 flex-col gap-2 sm:flex-row lg:flex-col">
                    <Button
                      variant="primary"
                      onClick={() => void downloadBlob('/admin/students/template.xlsx', 'students-import-template.xlsx')}
                      leadingIcon={<FileSpreadsheet className="h-4 w-4" />}
                    >
                      {students.uploadDownloadXlsx}
                    </Button>
                    <Button
                      variant="secondary"
                      onClick={() => void downloadBlob('/admin/students/template.csv', 'students-template.csv')}
                      leadingIcon={<FileText className="h-4 w-4" />}
                    >
                      {students.uploadDownloadCsv}
                    </Button>
                  </div>
                </div>
              </section>

              <section>
                <h2 className="mb-3 flex items-center gap-2 text-card-title text-ink-900">
                  <Upload className="h-4 w-4 text-brand-600" /> {students.uploadUploadTitle}
                </h2>
                <div
                  onDragOver={(e) => { e.preventDefault(); }}
                  onDrop={(e) => { e.preventDefault(); const f = e.dataTransfer.files?.[0]; if (f) pickFile(f); }}
                  className={`cursor-pointer rounded-card border-2 border-dashed p-8 text-center transition-colors duration-[var(--dur-micro)] sm:p-12 ${
                    bulkFile ? 'border-brand-400 bg-brand-50' : 'border-line-300 bg-surface-muted hover:border-brand-400 hover:bg-brand-50'
                  }`}
                  onClick={() => (document.getElementById('bulk-file-input') as HTMLInputElement | null)?.click()}
                >
                  <div className={`mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-full ${bulkFile ? 'bg-brand-500' : 'bg-surface ring-1 ring-line-200'}`}>
                    {bulkFile ? <CheckCircle2 className="h-7 w-7 text-white" /> : <Upload className="h-7 w-7 text-ink-400" />}
                  </div>
                  <p className="text-body font-semibold text-ink-900">
                    {bulkFile ? 'File ready for upload' : students.uploadDropzone}
                  </p>
                  <p className="mt-1 text-helper text-ink-500">{students.uploadSizeLimit}</p>
                  {bulkFile ? (
                    <div className="mt-5 inline-flex flex-wrap items-center justify-center gap-x-3 gap-y-1 rounded-control border border-line-200 bg-surface px-4 py-3 text-body-sm shadow-card">
                      <span className="font-semibold text-ink-900">{bulkFile.name}</span>
                      <span className="text-ink-400">·</span>
                      <span className="text-ink-600">{(bulkFile.size / 1024).toFixed(1)} KB</span>
                      <button
                        type="button"
                        onClick={(e) => { e.preventDefault(); e.stopPropagation(); setBulkFile(null); }}
                        className="ml-1 text-helper font-medium text-danger hover:text-danger"
                      >
                        Remove
                      </button>
                    </div>
                  ) : (
                    <div className="mt-5 inline-flex items-center rounded-control bg-brand-500 px-5 py-2.5 text-body-sm font-medium text-white shadow-sm">
                      Choose file
                    </div>
                  )}
                  <input
                    id="bulk-file-input"
                    type="file"
                    accept=".csv,.xlsx,.xls"
                    className="hidden"
                    onChange={(e) => { const f = e.target.files?.[0]; if (f) pickFile(f); e.target.value = ''; }}
                  />
                </div>
              </section>
            </div>
          )}

          {bulkStep === 2 && bulkStage && (
            <div className="space-y-6">
              <div className="rounded-card border border-info-line bg-info-soft p-5">
                <p className="mb-3 flex flex-wrap items-center gap-2 text-card-title text-ink-900">
                  {students.uploadSummary}
                  <span className="rounded-control border border-info-line bg-surface px-2 py-0.5 font-mono text-helper text-info">
                    {bulkStage.uploadId}
                  </span>
                </p>
                <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
                  <div className="rounded-control border border-line-200 bg-surface px-3 py-3 text-center"><dt className="mb-1 text-badge uppercase tracking-wide text-ink-500">{students.uploadTotalRows}</dt><dd className="text-page-title text-ink-900">{bulkStage.totalRows ?? 0}</dd></div>
                  <div className="rounded-control border border-success-line bg-surface px-3 py-3 text-center"><dt className="mb-1 text-badge uppercase tracking-wide text-ink-500">{students.uploadValidRows}</dt><dd className="text-page-title text-success">{bulkStage.validCount ?? 0}</dd></div>
                  <div className="rounded-control border border-danger-line bg-surface px-3 py-3 text-center"><dt className="mb-1 text-badge uppercase tracking-wide text-ink-500">{students.uploadProblemRows}</dt><dd className="text-page-title text-danger">{bulkStage.problemCount ?? 0}</dd></div>
                  <div className="rounded-control border border-line-200 bg-surface px-3 py-3"><dt className="mb-1 text-badge uppercase tracking-wide text-ink-500">{students.uploadMissingHeader}</dt><dd className="text-body-sm font-semibold text-ink-900">{(bulkStage.missingColumns ?? []).join(', ') || '—'}</dd></div>
                  <div className="rounded-control border border-line-200 bg-surface px-3 py-3"><dt className="mb-1 text-badge uppercase tracking-wide text-ink-500">{students.uploadWithinFileDupes}</dt><dd className="text-body-sm font-semibold text-ink-900">{bulkStage.withinFileDuplicateCount ?? 0}</dd></div>
                  <div className="rounded-control border border-line-200 bg-surface px-3 py-3"><dt className="mb-1 text-badge uppercase tracking-wide text-ink-500">{students.uploadDbDupes}</dt><dd className="text-body-sm font-semibold text-ink-900">{bulkStage.dbDuplicateCount ?? 0}</dd></div>
                </dl>
                {(bulkStage.problemCount ?? 0) > 0 && (
                  <div className="mt-4">
                    <Button variant="secondary" onClick={downloadErrorsCsv} leadingIcon={<Download className="h-4 w-4" />}>
                      {students.uploadErrorsCsv}
                    </Button>
                  </div>
                )}
              </div>

              {bulkValidSample.length > 0 && (
                <div>
                  <p className="mb-2 flex items-center gap-2 text-card-title text-ink-900"><CheckCircle2 className="h-4 w-4 text-success" /> {students.uploadValidSample}</p>
                  <div className="max-h-72 overflow-auto rounded-card border border-line-200 shadow-card">
                    <table className="min-w-full divide-y divide-line-200 text-table">
                      <thead className="sticky top-0 z-10 bg-surface-muted">
                        <tr>
                          <th className="whitespace-nowrap bg-surface-muted px-4 py-2.5 text-left text-ink-600">row</th>
                          {bulkValidColumns.map((c) => (
                            <th key={c} className="whitespace-nowrap bg-surface-muted px-4 py-2.5 text-left text-ink-600">{c}</th>
                          ))}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-line-100">
                        {bulkValidSample.map((r, i) => (
                          <tr key={i} className="transition-colors duration-[var(--dur-micro)] hover:bg-surface-muted">
                            <td className="whitespace-nowrap px-4 py-2 font-mono text-ink-700">{r.row}</td>
                            {bulkValidColumns.map((c) => (
                              <td key={c} className="whitespace-nowrap px-4 py-2 text-ink-700">{String(r.record?.[c] ?? '')}</td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {bulkStage.preview?.problemSample?.length > 0 && (
                <div>
                  <p className="mb-2 flex items-center gap-2 text-card-title text-danger"><AlertTriangle className="h-4 w-4" /> {students.uploadProblemSample}</p>
                  <div className="max-h-72 overflow-auto rounded-card border border-danger-line bg-danger-soft shadow-card">
                    <table className="min-w-full divide-y divide-danger-line text-table">
                      <thead className="sticky top-0 z-10 bg-danger-soft">
                        <tr>
                          <th className="whitespace-nowrap bg-danger-soft px-4 py-2.5 text-left text-ink-600">row</th>
                          <th className="whitespace-nowrap bg-danger-soft px-4 py-2.5 text-left text-ink-600">errors</th>
                          <th className="whitespace-nowrap bg-danger-soft px-4 py-2.5 text-left text-ink-600">record</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-danger-soft">
                        {(bulkStage.preview.problemSample as any[]).map((pr: any, i: number) => (
                          <tr key={i} className="bg-danger-soft transition-colors duration-[var(--dur-micro)] hover:bg-danger-line/30">
                            <td className="whitespace-nowrap px-4 py-2 font-mono text-helper">{pr.row}</td>
                            <td className="whitespace-nowrap px-4 py-2 text-danger">
                              {(pr.errors ?? []).map((e: any, k: number) => (
                                <span key={k} className="my-0.5 mr-2 inline-block rounded-control border border-danger-line bg-surface px-2 py-0.5 text-helper">
                                  <span className="font-semibold">{e.code}</span>{e.message ? `: ${e.message}` : ''}
                                </span>
                              ))}
                            </td>
                            <td className="whitespace-nowrap px-4 py-2 text-ink-700">
                              {Object.entries(pr.record ?? {}).map(([kk, vv]) => (
                                <span key={kk} className="my-0.5 mr-2 inline-block rounded-control border border-line-200 bg-surface px-2 py-0.5 text-helper"><span className="text-ink-500">{kk}=</span>{String(vv ?? '')}</span>
                              ))}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>
          )}

          {bulkStep === 3 && !bulkRun && (
            <div className="space-y-5">
              <div>
                <p className="mb-1 flex items-center gap-2 text-card-title text-ink-900"><RefreshCw className="h-4 w-4 text-brand-600" /> {students.uploadStrategyTitle}</p>
                <p className="mb-3 text-body-sm text-ink-600">{students.uploadStrategyDesc}</p>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  {(['SKIP', 'UPDATE', 'CANCEL'] as const).map((s) => {
                    const labelMap = { SKIP: students.uploadStrategySkip, UPDATE: students.uploadStrategyUpdate, CANCEL: students.uploadStrategyCancel };
                    const descMap = {
                      SKIP: 'Keep existing, only add truly new students.',
                      UPDATE: 'Update existing records with newer data from this sheet.',
                      CANCEL: 'Abort entirely — do nothing — if any duplicates exist.',
                    };
                    const selected = bulkStrategy === s;
                    const selectedCls = s === 'UPDATE'
                      ? 'border-warning-line bg-warning-soft ring-2 ring-warning-line'
                      : s === 'CANCEL'
                      ? 'border-danger-line bg-danger-soft ring-2 ring-danger-line'
                      : 'border-info-line bg-info-soft ring-2 ring-info-line';
                    return (
                      <label key={s} className={`flex cursor-pointer items-start gap-3 rounded-card border-2 p-4 transition-colors duration-[var(--dur-micro)] ${
                        selected ? selectedCls : 'border-line-200 bg-surface hover:bg-surface-muted'
                      }`}>
                        <input type="radio" className="mt-1" checked={selected} onChange={() => setBulkStrategy(s)} />
                        <div>
                          <div className="text-body font-semibold text-ink-900">{labelMap[s]}</div>
                          <div className="mt-1 text-helper text-ink-500">{descMap[s] ?? ''}</div>
                        </div>
                      </label>
                    );
                  })}
                </div>
              </div>
              {bulkStrategy !== 'CANCEL' && (
                <label className="flex cursor-pointer items-start gap-3 rounded-card border border-line-200 bg-surface p-4 hover:bg-surface-muted">
                  <input
                    type="checkbox"
                    className="mt-0.5"
                    checked={bulkSendEmails}
                    onChange={(e) => setBulkSendEmails(e.target.checked)}
                  />
                  <div>
                    <div className="text-body font-semibold text-ink-900">{students.uploadSendEmails}</div>
                    <div className="mt-1 text-helper text-ink-500">{students.uploadSendEmailsHint}</div>
                  </div>
                </label>
              )}
              <div className="rounded-card border border-line-200 bg-surface-muted p-4 text-body-sm text-ink-700">
                {students.uploadConfirmDesc(bulkStage?.validCount ?? 0, bulkStage?.problemCount ?? 0, bulkStrategy)}
              </div>
            </div>
          )}

          {bulkStep === 3 && bulkRun && (
            <div className="space-y-5">
              {bulkRun.status === 'FAILED' ? (
                <div className="rounded-card border border-danger-line bg-danger-soft p-5">
                  <p className="mb-2 flex items-center gap-2 text-section text-danger"><AlertTriangle className="h-5 w-5" /> {students.uploadRunFailed}</p>
                  {bulkRunError && <p className="text-body-sm text-danger">{bulkRunError}</p>}
                </div>
              ) : bulkRun.status === 'COMPLETED' ? (
                <div className="rounded-card border border-success-line bg-success-soft p-5">
                  <p className="mb-3 flex items-center gap-2 text-section text-success"><CheckCircle2 className="h-5 w-5" /> {students.uploadDone}</p>
                  <p className="text-body-sm font-medium text-ink-700">
                    {students.uploadDoneMessage(bulkRun.successCount, bulkRun.skippedCount, bulkRun.failCount)}
                  </p>
                </div>
              ) : (
                <div className="rounded-card border border-info-line bg-info-soft p-5">
                  <p className="mb-1 flex items-center gap-2 text-section text-info"><Loader2 className="h-5 w-5 animate-spin" /> {students.uploadQueued}</p>
                  <p className="text-body-sm text-ink-700">{students.uploadQueuedHint}</p>
                </div>
              )}

              <div>
                <div className="mb-1.5 flex items-center justify-between">
                  <span className="text-body-sm font-semibold text-ink-700">{students.uploadProgress}</span>
                  <span className="text-body-sm font-semibold text-ink-900">{bulkRun.percent}%</span>
                </div>
                <div className="h-2.5 w-full overflow-hidden rounded-full bg-line-200" role="progressbar" aria-valuenow={bulkRun.percent} aria-valuemin={0} aria-valuemax={100}>
                  <div
                    className={`h-2.5 rounded-full transition-[width] duration-[var(--dur-page)] ease-standard ${bulkRun.status === 'FAILED' ? 'bg-danger' : bulkRun.status === 'COMPLETED' ? 'bg-success' : 'bg-brand-500'}`}
                    style={{ width: `${bulkRun.percent}%` }}
                  />
                </div>
                {bulkRun.status === 'PENDING' || bulkRun.status === 'PROCESSING' ? (
                  <p className="mt-1.5 text-helper text-ink-500">{students.uploadRunning}</p>
                ) : null}
              </div>

              <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4">
                <div className="rounded-card border border-line-200 bg-surface px-4 py-4 text-center shadow-card"><dt className="mb-1 text-badge uppercase tracking-wide text-ink-500">{students.uploadTotalRows}</dt><dd className="text-page-title text-ink-900">{bulkRun.totalRows}</dd></div>
                <div className="rounded-card border border-success-line bg-surface px-4 py-4 text-center shadow-card"><dt className="mb-1 text-badge uppercase tracking-wide text-ink-500">{students.uploadSuccessCount}</dt><dd className="text-page-title text-success">{bulkRun.successCount}</dd></div>
                <div className="rounded-card border border-danger-line bg-surface px-4 py-4 text-center shadow-card"><dt className="mb-1 text-badge uppercase tracking-wide text-ink-500">{students.uploadFailCount}</dt><dd className="text-page-title text-danger">{bulkRun.failCount}</dd></div>
                <div className="rounded-card border border-line-200 bg-surface px-4 py-4 text-center shadow-card"><dt className="mb-1 text-badge uppercase tracking-wide text-ink-500">{students.uploadSkippedCount}</dt><dd className="text-page-title text-ink-700">{bulkRun.skippedCount}</dd></div>
              </dl>

              {bulkRun.status === 'COMPLETED' && bulkRun.successCount > 0 && (
                <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
                  <Button
                    onClick={() => void downloadCredentialsCsv(bulkRun.uuid)}
                    leadingIcon={<Download className="w-4 h-4" />}
                  >
                    {students.uploadDownloadCredentials}
                  </Button>
                  <span className="text-helper text-ink-500">{students.uploadDownloadCredentialsHint}</span>
                </div>
              )}

              {bulkRunError && bulkRun.status !== 'FAILED' && (
                <div className="rounded-control border border-warning-line bg-warning-soft p-3 text-body-sm text-warning">{bulkRunError}</div>
              )}
            </div>
          )}
          </div>

          {/* Action bar */}
          <div className="flex w-full flex-col-reverse gap-4 md:flex-row md:items-center md:justify-between">
            <p className="text-body-sm text-ink-500">
              Step {bulkStep} of 3 — {[students.uploadStep1, students.uploadStep2, students.uploadStep3][bulkStep - 1]}
            </p>
            <div className="flex items-center gap-3">
              <Button
                variant="secondary"
                onClick={() => {
                  if (bulkStep === 1) { closeBulk(); }
                  else if (bulkStep === 2) { resetBulk(); }
                  else { closeBulk(); loadStudents(); }
                }}
              >
                {bulkStep === 1 || bulkStep === 3 ? 'Close' : 'Start over'}
              </Button>
              {bulkStep === 1 && (
                <Button
                  onClick={submitBulkFile}
                  disabled={!bulkFile}
                  loading={bulkUploading}
                  trailingIcon={<ChevronRight className="h-4 w-4" />}
                >
                  Upload and preview
                </Button>
              )}
              {bulkStep === 2 && (
                <Button
                  onClick={() => setBulkStep(3)}
                  trailingIcon={<ChevronRight className="h-4 w-4" />}
                >
                  Continue
                </Button>
              )}
              {bulkStep === 3 && !bulkRun && (
                <Button
                  onClick={confirmBulk}
                  loading={bulkConfirming}
                  leadingIcon={<CheckCircle2 className="h-4 w-4" />}
                >
                  {students.uploadSubmit}
                </Button>
              )}
              {bulkStep === 3 && bulkRun && (
                <Button
                  onClick={() => { closeBulk(); loadStudents(); }}
                  trailingIcon={<ChevronRight className="h-4 w-4" />}
                >
                  Done
                </Button>
              )}
            </div>
          </div>
        </div>
      )}
    </PortalShell>
  );
};

export default StudentsPage;
