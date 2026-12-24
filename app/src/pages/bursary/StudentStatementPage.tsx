import React, { useEffect, useState } from 'react';
import PortalShell from '../../components/PortalShell';
import { useAuth } from '../../context/AuthContext';
import { navCounters, NavCounters } from '../../services/api';
import { i18n } from '../../i18n/en';
import { useSearchParams } from 'react-router-dom';
import {
  Search, FileSpreadsheet, FileText,
  GraduationCap, BookOpen, CreditCard, Banknote, Wallet, ArrowDownUp, ArrowLeft, Download, Building2,
} from 'lucide-react';
import {
  Alert,
  Badge,
  Button,
  Card,
  CardBody,
  CardHeader,
  EmptyState,
  PageHeader,
  Stat,
  Table,
  TableSkeleton,
  TableWrap,
  TBody,
  TD,
  TH,
  THead,
  TR,
  useToast,
} from '../../components/ui';
import {
  getStudentStatement, exportStudentStatement, downloadBlob,
} from '../../services/reportsApi';
import MatricStudentInput from '../../components/fees/MatricStudentInput';
import type { MatricStudentResp } from '../../services/adminFees';

type Role = 'BURSARY' | 'ADMIN';
export interface StudentStatementPageProps { role: Role; activePath: string; }

// Flag-aware capability check. Only a PROTECTED SUPER ADMIN
// (`role === 'ADMIN' && isSuperAdmin === true`) bypasses; a NORMAL ADMIN is
// evaluated against its effective permissions exactly like BURSARY.
const hasPerm = (p: string, perms?: string[], isSuperAdmin?: boolean) => {
  if (isSuperAdmin === true) return true;
  return perms?.includes(p) ?? false;
};

const fmtNGN = (v: any) => {
  if (v === null || v === undefined || v === '') return '₦0.00';
  const n = Number(v);
  if (Number.isNaN(n)) return String(v);
  return `₦${n.toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
};

const SUMMARY_METRICS: Array<{
  key: string;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  tone: 'neutral' | 'brand' | 'success' | 'warning' | 'danger' | 'gold';
  isMoney?: boolean;
  isCount?: boolean;
}> = [
  { key: 'billsAssignedCount', label: 'Bills Assigned', icon: BookOpen, tone: 'neutral', isCount: true },
  { key: 'amountBilled', label: 'Amount Billed', icon: Banknote, tone: 'brand', isMoney: true },
  { key: 'amountPaid', label: 'Amount Paid', icon: CreditCard, tone: 'success', isMoney: true },
  { key: 'walletBalance', label: 'Wallet Balance', icon: Wallet, tone: 'neutral', isMoney: true },
  { key: 'outstandingAmount', label: 'Outstanding', icon: ArrowDownUp, tone: 'warning', isMoney: true },
  { key: 'refundsSum', label: 'Refunds Sum', icon: ArrowLeft, tone: 'danger', isMoney: true },
  { key: 'totalCharges', label: 'Total Charges', icon: Download, tone: 'neutral', isMoney: true },
  { key: 'netBalance', label: 'Net Balance', icon: Building2, tone: 'gold', isMoney: true },
];

const StudentStatementPage: React.FC<StudentStatementPageProps> = ({ role, activePath }) => {
  const { user, logout } = useAuth();
  const toast = useToast();
  const userPerms = (user?.permissions as string[] | undefined) ?? [];
  const isSuperAdmin = user?.role === 'ADMIN' && (user as any)?.isSuperAdmin === true;
  const [navCounts, setNavCounts] = useState<NavCounters>({});
  const [sp] = useSearchParams();
  const [matricInput, setMatricInput] = useState<string>(sp.get('matricNumber') ?? '');
  const [loading, setLoading] = useState(false);
  const [exporting, setExporting] = useState<'xlsx' | 'pdf' | null>(null);
  const [data, setData] = useState<{
    student?: any;
    summary?: Record<string, any>;
    ledger?: any[];
  } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [resolvedStudent, setResolvedStudent] = useState<MatricStudentResp | null>(null);

  useEffect(() => { navCounters().then(setNavCounts).catch(() => {}); }, []);

  const doFetch = (studentId?: number, matricNumber?: string) => {
    const params: Record<string, any> = {};
    if (studentId) params.studentId = studentId;
    if (matricNumber) params.matricNumber = matricNumber;
    if (!params.studentId && !params.matricNumber) return;
    setLoading(true);
    setErr(null);
    setData(null);
    getStudentStatement(params)
      .then((d: any) => {
        setData(d ?? null);
        if (!d?.student) setErr('Student not found for criteria.');
      })
      .catch((e: any) => setErr(String(e?.message ?? e).slice(0, 200)))
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    const m = sp.get('matricNumber');
    const sid = sp.get('studentId');
    if (m || sid) {
      if (m) setMatricInput(m);
      doFetch(sid ? Number(sid) : undefined, m ?? undefined);
    }
  }, []);

  const brand = role === 'BURSARY' ? i18n.portals.bursary.dashboardBrand : i18n.portals.admin.dashboardBrand;
  const userText = role === 'BURSARY'
    ? `Bursary: ${user?.firstName ?? ''} ${user?.lastName ?? ''}`.trim()
    : i18n.portals.admin.dashboardGreeting(`${user?.firstName ?? ''} ${user?.lastName ?? ''}`.trim() || 'Admin');

  const st = data?.student;
  const summary = data?.summary;
  const ledgerRows: any[] = data?.ledger ?? [];

  const runExport = async (fmt: 'xlsx' | 'pdf') => {
    if (!hasPerm(fmt === 'xlsx' ? 'REPORTS_EXPORT_EXCEL' : 'REPORTS_EXPORT_PDF', userPerms, isSuperAdmin)) return;
    try {
      setExporting(fmt);
      const body: Record<string, any> = {};
      if (matricInput) body.matricNumber = matricInput;
      const sid = sp.get('studentId');
      if (sid) body.studentId = Number(sid);
      if (st?.id) body.studentId = Number(st.id);
      const result = await exportStudentStatement(body, fmt);
      if (result instanceof Blob) {
        const filename = `STUDENT_STATEMENT_${st?.matricNumber ?? 'statement'}_${new Date().getTime()}.${fmt === 'xlsx' ? 'xlsx' : 'pdf'}`;
        downloadBlob(result, filename);
      } else if (result && typeof result === 'object' && 'queued' in (result as any)) {
        toast.info('Export queued', (result as any).message || 'You will receive an email when ready.');
      }
    } catch (e: any) {
      toast.error('Export failed', String(e?.message ?? e).slice(0, 150));
    } finally { setExporting(null); }
  };

  const content = (
    <div className="w-full space-y-6">
      <PageHeader
        breadcrumb={[
          { label: 'Reports Centre', to: '/bursary/reports/centre' },
          { label: 'Student Statement' },
        ]}
        title="Individual Student Statement"
        description="Search a student by matric number to generate their chronological statement of account."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button
              onClick={() => runExport('xlsx')}
              disabled={!data || !!exporting || !hasPerm('REPORTS_EXPORT_EXCEL', userPerms, isSuperAdmin)}
              loading={exporting === 'xlsx'}
              leadingIcon={<FileSpreadsheet className="h-4 w-4" aria-hidden="true" />}
              title={hasPerm('REPORTS_EXPORT_EXCEL', userPerms, isSuperAdmin) ? 'Download Statement Excel' : 'Permission required: REPORTS_EXPORT_EXCEL'}
            >
              Statement Excel
            </Button>
            <Button
              variant="secondary"
              onClick={() => runExport('pdf')}
              disabled={!data || !!exporting || !hasPerm('REPORTS_EXPORT_PDF', userPerms, isSuperAdmin)}
              loading={exporting === 'pdf'}
              leadingIcon={<FileText className="h-4 w-4" aria-hidden="true" />}
              title={hasPerm('REPORTS_EXPORT_PDF', userPerms, isSuperAdmin) ? 'Download Statement PDF (includes Bursar signature block)' : 'Permission required: REPORTS_EXPORT_PDF'}
            >
              Statement PDF
            </Button>
          </div>
        }
      />

      <Card>
        <CardBody className="space-y-3">
          <MatricStudentInput
            value={matricInput}
            onChange={(v) => {
              setMatricInput(v);
              setResolvedStudent(null);
            }}
            onResolved={(s, resErr) => {
              if (resErr) {
                setErr(resErr);
                setData(null);
                setResolvedStudent(null);
              } else if (s) {
                setErr(null);
                setResolvedStudent(s);
                setMatricInput(s.matricNumber ?? '');
                doFetch(Number(s.id), s.matricNumber ?? undefined);
              }
            }}
            label="Matric Number Search"
            placeholder="Enter matric (e.g. 2023/SCI/1001) — Enter or blur to resolve"
            autoResolveOnMount={!!sp.get('matricNumber')}
            helpText="Relaxed matching: accepts 4 schema formats (slash, hyphen, dot, underscore separators)."
          />
          {resolvedStudent && (
            <div className="flex items-center gap-2">
              <Button
                onClick={() => doFetch(Number(resolvedStudent.id), resolvedStudent.matricNumber ?? undefined)}
                disabled={loading}
                loading={loading}
                leadingIcon={<Search className="h-4 w-4" aria-hidden="true" />}
              >
                Load Statement
              </Button>
            </div>
          )}
        </CardBody>
      </Card>

      {err && !loading && (
        <Alert tone="warning">{err}</Alert>
      )}

      {loading && !st && (
        <TableWrap>
          <TableSkeleton rows={6} cols={5} />
        </TableWrap>
      )}

      {st && summary && (
        <>
          <Card>
            <CardBody className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-4">
              <div className="flex items-start gap-3">
                <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-control border border-gold-100 bg-gold-50 text-gold-600">
                  <GraduationCap className="h-6 w-6" aria-hidden="true" />
                </div>
                <div className="min-w-0">
                  <div className="text-label uppercase tracking-wide text-ink-500">Name</div>
                  <div className="font-bold text-ink-900">{st.fullName ?? [st.firstName, st.middleName, st.lastName].filter(Boolean).join(' ')}</div>
                  <div className="mt-1 text-label uppercase tracking-wide text-ink-500">Matric</div>
                  <div className="font-mono text-body-sm text-ink-700">{st.matricNumber ?? '—'}</div>
                </div>
              </div>
              <div>
                <div className="text-label uppercase tracking-wide text-ink-500">College</div>
                <div className="font-semibold text-ink-700">{st.college ?? '—'}</div>
                <div className="mt-2 text-label uppercase tracking-wide text-ink-500">Department</div>
                <div className="font-semibold text-ink-700">{st.department ?? '—'}</div>
              </div>
              <div>
                <div className="text-label uppercase tracking-wide text-ink-500">Programme</div>
                <div className="font-semibold text-ink-700">{st.programme ?? '—'}</div>
                <div className="mt-2 text-label uppercase tracking-wide text-ink-500">Level</div>
                <div className="font-semibold text-ink-700">{st.level ?? st.academicLevel ?? '—'}</div>
              </div>
              <div>
                <div className="text-label uppercase tracking-wide text-ink-500">Current Session</div>
                <div className="font-semibold text-ink-700">{st.session ?? st.academicSession ?? '—'}</div>
                <div className="mt-2 text-label uppercase tracking-wide text-ink-500">Email</div>
                <div className="truncate font-semibold text-ink-700">{st.email ?? '—'}</div>
              </div>
            </CardBody>
          </Card>

          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
            {SUMMARY_METRICS.map((metric) => {
              const Icon = metric.icon;
              const rawVal = (summary as any)?.[metric.key];
              const displayVal = metric.isMoney
                ? fmtNGN(rawVal)
                : metric.isCount
                  ? rawVal != null ? String(Number(rawVal)) : '0'
                  : rawVal != null ? String(rawVal) : '—';
              return (
                <div
                  key={metric.key}
                  title={`API payload.summary.${metric.key} = ${JSON.stringify(rawVal)} (AC-2: server-derived, never client-computed)`}
                >
                  <Stat
                    label={metric.label}
                    value={displayVal}
                    tone={metric.tone}
                    icon={<Icon className="h-4 w-4" aria-hidden="true" />}
                  />
                </div>
              );
            })}
          </div>

          <Card>
            <CardHeader>
              <div className="flex items-center gap-2">
                <BookOpen className="h-4 w-4 text-ink-400" aria-hidden="true" />
                <span className="text-card-title text-ink-900">Chronological Ledger</span>
              </div>
              <Badge tone="neutral">{ledgerRows.length} rows</Badge>
            </CardHeader>

            {/* Mobile card list */}
            <div className="divide-y divide-line-100 md:hidden">
              {ledgerRows.map((r: any, i: number) => (
                <div key={i} className="space-y-1.5 p-4">
                  <div className="font-medium text-ink-900">{r.date ?? r.entryDate ?? r.createdAt ?? ''}</div>
                  <div className="text-body-sm text-ink-600">{r.description ?? ''}</div>
                  {[
                    { label: 'Bill', value: r.bill ?? r.billName ?? '—', cls: '' },
                    { label: 'Debit', value: r.debit ? fmtNGN(r.debit) : '—', cls: 'font-mono tabular-nums' },
                    { label: 'Credit', value: r.credit ? fmtNGN(r.credit) : '—', cls: 'font-mono tabular-nums text-success' },
                    { label: 'Running Balance', value: fmtNGN(r.runningBalance ?? r.balance), cls: 'font-mono font-bold tabular-nums text-ink-900' },
                    { label: 'Reference', value: r.reference ?? r.ref ?? r.transactionReference ?? '—', cls: 'font-mono' },
                    { label: 'Receipt', value: r.receipt ?? r.receiptNumber ?? '—', cls: 'font-mono' },
                  ].map((f) => (
                    <div key={f.label} className="flex items-start justify-between gap-3">
                      <span className="shrink-0 text-label uppercase tracking-wide text-ink-500">{f.label}</span>
                      <span className={`text-right text-body-sm text-ink-700 ${f.cls}`}>{f.value}</span>
                    </div>
                  ))}
                </div>
              ))}
              {ledgerRows.length === 0 && (
                <div className="p-4 text-center text-caption text-ink-500">No ledger rows for criteria.</div>
              )}
            </div>

            {/* Desktop table */}
            <div className="hidden overflow-x-auto md:block">
              <Table>
                <THead>
                  <tr>
                    <TH>Date</TH>
                    <TH>Description</TH>
                    <TH>Bill</TH>
                    <TH className="text-right">Debit</TH>
                    <TH className="text-right">Credit</TH>
                    <TH className="text-right">Running Balance</TH>
                    <TH>Reference</TH>
                    <TH>Receipt</TH>
                  </tr>
                </THead>
                <TBody>
                  {ledgerRows.map((r: any, i: number) => (
                    <TR key={i}>
                      <TD className="whitespace-nowrap">{r.date ?? r.entryDate ?? r.createdAt ?? ''}</TD>
                      <TD>{r.description ?? ''}</TD>
                      <TD>{r.bill ?? r.billName ?? ''}</TD>
                      <TD className="text-right font-mono tabular-nums">{r.debit ? fmtNGN(r.debit) : '—'}</TD>
                      <TD className="text-right font-mono tabular-nums text-success">{r.credit ? fmtNGN(r.credit) : '—'}</TD>
                      <TD className="text-right font-mono font-bold tabular-nums">{fmtNGN(r.runningBalance ?? r.balance)}</TD>
                      <TD className="font-mono">{r.reference ?? r.ref ?? r.transactionReference ?? ''}</TD>
                      <TD className="font-mono">{r.receipt ?? r.receiptNumber ?? ''}</TD>
                    </TR>
                  ))}
                  {ledgerRows.length === 0 && (
                    <TR>
                      <TD colSpan={8} className="text-center text-ink-500">No ledger rows for criteria.</TD>
                    </TR>
                  )}
                </TBody>
              </Table>
            </div>
          </Card>
        </>
      )}

      {!st && !loading && !err && (
        <Card>
          <EmptyState
            icon={<GraduationCap className="h-6 w-6" aria-hidden="true" />}
            title="Enter a Matric Number"
            description="Enter a Matric Number above to generate a statement."
          />
        </Card>
      )}
    </div>
  );

  return (
    <PortalShell
      role={role}
      activePath={activePath}
      brand={brand}
      userText={userText}
      userEmail={user?.email}
      onLogout={logout}
      userPermissions={userPerms}
      navCounters={navCounts}
      showGlobalSearch
    >
      {content}
    </PortalShell>
  );
};

export default StudentStatementPage;
