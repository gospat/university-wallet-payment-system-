// STAGE 5 F3 — Generic Reusable Report Page.
// Takes reportKey via URL useParams(); resolves via REPORT_LIBRARY metadata;
// calls correct reportsApi GET endpoint; renders summary + drilldown paginated
// table + "Export Excel" / "Export PDF" buttons (R19). Drilldown cells hyperlinked.

import React, { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import PortalShell from '../../components/PortalShell';
import { useAuth } from '../../context/AuthContext';
import { navCounters, NavCounters } from '../../services/api';
import { i18n } from '../../i18n/en';
import {
  ChevronRight, FileSpreadsheet, FileText,
  ChevronLeft, Filter, X,
  ArrowUpDown, ArrowUp, ArrowDown,
} from 'lucide-react';
import {
  Alert,
  Badge,
  Button,
  Card,
  CardBody,
  CardHeader,
  CardTitle,
  EmptyState,
  ErrorState,
  PageHeader,
  Stat,
  Table,
  TableSkeleton,
  TableWrap,
  Tabs,
  TBody,
  TD,
  TH,
  THead,
  TR,
  useToast,
} from '../../components/ui';
import {
  REPORT_LIBRARY,
  downloadBlob,
  applyFacetToFilters,
  FACET_LABELS,
  TXN_ALLOWED_SORTS,
  getDailyCollections, getMonthlyCollections,
  getRevenueByBill, getPaymentRegister, getBillCollectionPerformance,
  getOutstandingDebtors, getHierarchicalRevenue, getPaymentGatewayReport,
  getSettlementReport, getRefundReport, getChargesFeeIncome, getGeneralLedger,
  getReceiptRegister, getTransactionStatus, getComparative,
  getReportsAuditTrail,
  exportDailyCollections, exportMonthlyCollections,
  exportRevenueByBill, exportPaymentRegister, exportBillCollectionPerformance,
  exportOutstandingDebtors, exportHierarchicalRevenue, exportPaymentGatewayReport,
  exportSettlementReport, exportRefundReport, exportChargesFeeIncome,
  exportGeneralLedger, exportReceiptRegister, exportTransactionStatus,
  exportComparative,
  exportReportsAuditTrail,
} from '../../services/reportsApi';

type Role = 'BURSARY' | 'ADMIN';

export interface GenericReportPageProps { role: Role; activePath: string; }

// Flag-aware capability check. Only a PROTECTED SUPER ADMIN
// (`role === 'ADMIN' && isSuperAdmin === true`) bypasses; a NORMAL ADMIN is
// evaluated against its effective permissions exactly like BURSARY. An EMPTY
// permission array never activates a fallback.
const hasPermission = (perm: string, perms?: string[], isSuperAdmin?: boolean): boolean => {
  if (isSuperAdmin === true) return true;
  if (!perms || perms.length === 0) return false;
  return perms.includes(perm);
};

const fmtNGN = (v: any) => {
  if (v === null || v === undefined || v === '') return '';
  const num = Number(v);
  if (Number.isNaN(num)) return String(v);
  return `₦${num.toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
};

type ReportsMap = {
  [key: string]: {
    get: (filters: any) => Promise<any>;
    export: (filters: any, format: 'xlsx'|'pdf') => Promise<any>;
    title: string;
    drilldownAccessor: (data: any) => any[];
    summaryAccessor?: (data: any) => Record<string, any> | null;
    columns: Array<{ key: string; header: string; isMoney?: boolean; isNum?: boolean; href?: (row: any) => string | undefined; isMonospace?: boolean }>;
    tabs?: Array<{ key: string; label: string; filter?: Record<string, any> }>;
  };
};

const COLS: any = {
  daily: [
    { key: 'date', header: 'Date' },
    { key: 'txCount', header: 'Tx Count', isNum: true },
    { key: 'studentCount', header: 'Payers', isNum: true },
    { key: 'bellsCollection', header: 'Bells Collection', isMoney: true },
    { key: 'convenienceFee', header: 'Conv Fee', isMoney: true },
    { key: 'serviceCharge', header: 'Svc Chg', isMoney: true },
    { key: 'gatewayFee', header: 'GW Fee', isMoney: true },
    { key: 'totalCharged', header: 'Total Charged', isMoney: true },
    { key: 'refunds', header: 'Refunds', isMoney: true },
    { key: 'netBellsCollection', header: 'Net Bells Collection', isMoney: true },
  ],
  monthly: [
    { key: 'month', header: 'Month' },
    { key: 'txCount', header: 'Tx Count', isNum: true },
    { key: 'uniquePayers', header: 'Payers', isNum: true },
    { key: 'bellsCollection', header: 'Bells Collection', isMoney: true },
    { key: 'charges', header: 'Charges', isMoney: true },
    { key: 'totalCharged', header: 'Total Charged', isMoney: true },
    { key: 'refunds', header: 'Refunds', isMoney: true },
    { key: 'netBellsCollection', header: 'Net Bells Collection', isMoney: true },
  ],
  payment_register: [
    { key: 'createdAt', header: 'Date' },
    { key: 'studentName', header: 'Student', href: (r: any) => r.studentId ? `/bursary/reports/student-statement?studentId=${r.studentId}` : undefined },
    { key: 'matricNumber', header: 'Matric', isMonospace: true, href: (r: any) => r.matricNumber ? `/bursary/reports/student-statement?matricNumber=${encodeURIComponent(r.matricNumber)}` : undefined },
    { key: 'provider', header: 'Provider' },
    { key: 'billName', header: 'Bill' },
    { key: 'baseAmount', header: 'Base', isMoney: true },
    { key: 'convenienceFee', header: 'Conv', isMoney: true },
    { key: 'gatewayFee', header: 'GW', isMoney: true },
    { key: 'totalAmount', header: 'Total', isMoney: true },
    { key: 'status', header: 'Status' },
    { key: 'receiptNumber', header: 'Receipt', isMonospace: true },
  ],
  revenue_bill: [
    { key: 'revenueItem', header: 'Revenue Item' },
    { key: 'numPayers', header: 'Payers', isNum: true },
    { key: 'expectedAmount', header: 'Expected', isMoney: true },
    { key: 'collected', header: 'Collected', isMoney: true },
    { key: 'outstanding', header: 'Outstanding', isMoney: true },
    { key: 'collectionPct', header: 'Collection %', isNum: true },
  ],
  bill_perf: [
    { key: 'billName', header: 'Bill' },
    { key: 'category', header: 'Category' },
    { key: 'assigned', header: 'Assigned', isNum: true },
    { key: 'expectedAmount', header: 'Expected', isMoney: true },
    { key: 'fullPaidCount', header: 'Fully Paid', isNum: true },
    { key: 'partialPaidCount', header: 'Partial', isNum: true },
    { key: 'unpaidCount', header: 'Unpaid', isNum: true },
    { key: 'collected', header: 'Collected', isMoney: true },
    { key: 'outstanding', header: 'Outstanding', isMoney: true },
    { key: 'collectionPct', header: 'Collection %', isNum: true },
  ],
  debtors: [
    { key: 'matricNumber', header: 'Matric', isMonospace: true, href: (r: any) => r.matricNumber ? `/bursary/reports/student-statement?matricNumber=${encodeURIComponent(r.matricNumber)}` : undefined },
    { key: 'studentName', header: 'Student' },
    { key: 'billName', header: 'Bill' },
    { key: 'paymentStatus', header: 'Status' },
    { key: 'dueAmount', header: 'Due', isMoney: true },
    { key: 'paidAmount', header: 'Paid', isMoney: true },
    { key: 'outstanding', header: 'Outstanding', isMoney: true },
  ],
  hierarchical: [
    { key: 'collegeName', header: 'College' },
    { key: 'deptName', header: 'Department' },
    { key: 'progName', header: 'Programme' },
    { key: 'txCount', header: 'Tx Count', isNum: true },
    { key: 'uniquePayers', header: 'Payers', isNum: true },
    { key: 'collected', header: 'Bells Collection', isMoney: true },
    { key: 'convenienceFee', header: 'Conv Fee', isMoney: true },
    { key: 'serviceCharge', header: 'Svc Charge', isMoney: true },
    { key: 'gatewayFee', header: 'GW Fee', isMoney: true },
  ],
  gateway: [
    { key: 'provider', header: 'Provider' },
    { key: 'successCount', header: 'Success', isNum: true },
    { key: 'failCount', header: 'Fail', isNum: true },
    { key: 'pendingCount', header: 'Pending', isNum: true },
    { key: 'gross', header: 'Bells Success', isMoney: true },
    { key: 'gatewayFees', header: 'GW Fees', isMoney: true },
    { key: 'expectedSettlement', header: 'Exp. Sett.', isMoney: true },
    { key: 'fullySettledCount', header: 'Fully Settled', isNum: true },
    { key: 'partialSettlementCount', header: 'Partially Settled', isNum: true },
    { key: 'settlementEvidenceCount', header: 'Sett. Evidence', isNum: true },
    { key: 'settlementCoverage', header: 'Sett. Coverage' },
    { key: 'actualSettlement', header: 'Actual Sett.', isMoney: true },
    { key: 'settlementVariance', header: 'Sett. Variance (Actual − Exp.)', isMoney: true },
  ],
  settlement: [
    { key: 'transactionReference', header: 'Tx Ref', isMonospace: true },
    { key: 'provider', header: 'Provider' },
    { key: 'paymentDate', header: 'Payment Date' },
    { key: 'paymentAmount', header: 'Payment', isMoney: true },
    { key: 'gatewayFee', header: 'GW Fee', isMoney: true },
    { key: 'expectedSettlement', header: 'Expected', isMoney: true },
    { key: 'settlementDate', header: 'Sett. Date' },
    { key: 'settlementRef', header: 'Sett. Ref', isMonospace: true },
    { key: 'actualSettlement', header: 'Actual', isMoney: true },
    { key: 'variance', header: 'Variance (Actual − Expected)', isMoney: true },
    { key: 'reconciliationStatus', header: 'Sett. Status' },
  ],
  refunds: [
    { key: 'refundDate', header: 'Date' },
    { key: 'studentName', header: 'Student' },
    { key: 'matricNumber', header: 'Matric', isMonospace: true },
    { key: 'originalTxRef', header: 'Orig Tx', isMonospace: true },
    { key: 'originalAmount', header: 'Orig Amt', isMoney: true },
    { key: 'refundAmount', header: 'Refund Amt', isMoney: true },
    { key: 'reason', header: 'Reason' },
    { key: 'provider', header: 'Provider' },
    { key: 'status', header: 'Status' },
  ],
  charges: [
    { key: 'period', header: 'Period' },
    { key: 'basePayment', header: 'Base Payment', isMoney: true },
    { key: 'convFee', header: 'Conv Fee', isMoney: true },
    { key: 'svcCharge', header: 'Svc Chg', isMoney: true },
    { key: 'gwFee', header: 'GW Fee', isMoney: true },
    { key: 'totalCharged', header: 'Total Chg', isMoney: true },
    { key: 'netRevenue', header: 'Net Rev', isMoney: true },
  ],
  gl: [
    { key: 'transactionDate', header: 'Date' },
    { key: 'entryType', header: 'Entry Type' },
    { key: 'account', header: 'Account' },
    { key: 'counterparty', header: 'Counterparty' },
    { key: 'description', header: 'Description' },
    { key: 'debit', header: 'Debit', isMoney: true },
    { key: 'credit', header: 'Credit', isMoney: true },
    { key: 'transactionId', header: 'Tx ID', isNum: true },
  ],
  receipts: [
    { key: 'receiptNumber', header: 'Receipt', isMonospace: true },
    { key: 'date', header: 'Date' },
    { key: 'studentName', header: 'Student' },
    { key: 'matricNumber', header: 'Matric', isMonospace: true },
    { key: 'billName', header: 'Bill' },
    { key: 'baseAmount', header: 'Base', isMoney: true },
    { key: 'charges', header: 'Charges', isMoney: true },
    { key: 'totalAmount', header: 'Total', isMoney: true },
    { key: 'provider', header: 'Provider' },
    { key: 'voidedFlag', header: 'Voided' },
    { key: 'duplicateFlag', header: 'Duplicate' },
    { key: 'exceptionReceiptNoPayment', header: 'No Pay Match' },
  ],
  status_mix: [
    { key: 'status', header: 'Status' },
    { key: 'count', header: 'Count', isNum: true },
    { key: 'amount', header: 'Amount', isMoney: true },
    { key: 'includedInRevenue', header: 'In Revenue?' },
    { key: 'sharePct', header: 'Share %', isNum: true },
  ],
  comparative: [
    { key: 'bucket', header: 'Bucket' },
    { key: 'period', header: 'Period' },
    { key: 'txCount', header: 'Tx', isNum: true },
    { key: 'uniquePayers', header: 'Payers', isNum: true },
    { key: 'gross', header: 'Bells Collection', isMoney: true },
    { key: 'refunds', header: 'Refunds', isMoney: true },
    { key: 'net', header: 'Net', isMoney: true },
    { key: 'deltaNet', header: 'Δ Net', isMoney: true },
    { key: 'deltaNetPct', header: 'Δ %', isNum: true },
  ],
  audit_trail: [
    { key: 'createdAt', header: 'Timestamp' },
    { key: 'reportType', header: 'Report Key' },
    { key: 'reportName', header: 'Report Name' },
    { key: 'format', header: 'Format' },
    { key: 'generatedByName', header: 'Generated By' },
    { key: 'rowCount', header: 'Rows', isNum: true },
    { key: 'fileSizeBytes', header: 'Size', isNum: true },
    { key: 'status', header: 'Status' },
  ],
  fee_waivers: [
    { key: 'createdAt', header: 'Date' },
    { key: 'studentName', header: 'Student' },
    { key: 'matricNumber', header: 'Matric', isMonospace: true },
    { key: 'billName', header: 'Bill' },
    { key: 'amount', header: 'Amount', isMoney: true },
    { key: 'reason', header: 'Reason' },
    { key: 'approvedBy', header: 'Approved By' },
  ],
  journal_vouchers: [
    { key: 'voucherDate', header: 'Date' },
    { key: 'voucherNumber', header: 'Voucher #', isMonospace: true },
    { key: 'entryType', header: 'Entry Type' },
    { key: 'account', header: 'Account' },
    { key: 'debit', header: 'Debit', isMoney: true },
    { key: 'credit', header: 'Credit', isMoney: true },
    { key: 'createdBy', header: 'Posted By' },
  ],
  settlement_variance: [
    { key: 'transactionReference', header: 'Tx Ref', isMonospace: true },
    { key: 'provider', header: 'Provider' },
    { key: 'expectedSettlement', header: 'Expected', isMoney: true },
    { key: 'actualSettlement', header: 'Actual', isMoney: true },
    { key: 'variance', header: 'Variance', isMoney: true },
    { key: 'variancePct', header: 'Var %', isNum: true },
    { key: 'reconciliationStatus', header: 'Sett. Status' },
  ],
};

const REPORTS: ReportsMap = {
  'daily-collections': {
    title: 'R2 Daily Collection Report',
    get: getDailyCollections, export: exportDailyCollections,
    drilldownAccessor: (d) => d.rows ?? d, summaryAccessor: (d) => d.summary ?? null, columns: COLS.daily,
  },
  'monthly-collections': {
    title: 'R3 Monthly Collection Report',
    get: getMonthlyCollections, export: exportMonthlyCollections,
    drilldownAccessor: (d) => d.rows ?? d, summaryAccessor: (d) => d.summary ?? null, columns: COLS.monthly,
  },
  'payment-register': {
    title: 'R5 Master Payment Register',
    get: getPaymentRegister, export: exportPaymentRegister,
    drilldownAccessor: (d) => d.rows ?? [], summaryAccessor: (d) => d.summary ?? null, columns: COLS.payment_register,
  },
  'revenue-by-bill': {
    title: 'R4 Revenue by Bill',
    get: getRevenueByBill, export: exportRevenueByBill,
    drilldownAccessor: (d) => d.rows ?? d, summaryAccessor: (d) => d.summary ?? null, columns: COLS.revenue_bill,
  },
  'bill-performance': {
    title: 'R7 Bill Collection Performance',
    get: getBillCollectionPerformance, export: exportBillCollectionPerformance,
    drilldownAccessor: (d) => d.rows ?? d, summaryAccessor: (d) => d.summary ?? null, columns: COLS.bill_perf,
  },
  'outstanding-debtors': {
    title: 'R8 Outstanding Debtors Report',
    get: getOutstandingDebtors, export: exportOutstandingDebtors,
    drilldownAccessor: (d) => d.rows ?? d, summaryAccessor: (d) => d.summary ?? null, columns: COLS.debtors,
    tabs: [
      { key: 'ALL', label: 'All Debtors' },
      { key: 'PARTIAL', label: 'Partial Payers', filter: { paymentStatus: 'PARTIAL' } },
      { key: 'NEVER', label: 'Never Paid', filter: { paymentStatus: 'UNPAID' } },
    ],
  },
  'hierarchical-revenue': {
    title: 'R9 Hierarchical College/Dept/Programme Revenue',
    get: getHierarchicalRevenue, export: exportHierarchicalRevenue,
    drilldownAccessor: (d) => d.rows ?? d, summaryAccessor: (d) => d.summary ?? null, columns: COLS.hierarchical,
  },
  'payment-gateway': {
    title: 'R10 Payment Gateway Report',
    get: getPaymentGatewayReport, export: exportPaymentGatewayReport,
    drilldownAccessor: (d) => d.rows ?? d, summaryAccessor: (d) => d.summary ?? null, columns: COLS.gateway,
  },
  'settlement': {
    title: 'R11 Settlement Report',
    get: getSettlementReport, export: exportSettlementReport,
    drilldownAccessor: (d) => d.rows ?? d, summaryAccessor: (d) => d.summary ?? null, columns: COLS.settlement,
  },
  'refunds': {
    title: 'R13 Refund Report',
    get: getRefundReport, export: exportRefundReport,
    drilldownAccessor: (d) => d.rows ?? d, summaryAccessor: (d) => d.summary ?? null, columns: COLS.refunds,
  },
  'charges-fee-income': {
    title: 'R14 Charges & Fee Income',
    get: getChargesFeeIncome, export: exportChargesFeeIncome,
    drilldownAccessor: (d) => d.rows ?? d, summaryAccessor: (d) => d.summary ?? null, columns: COLS.charges,
  },
  'general-ledger': {
    title: 'R15 General Ledger',
    get: getGeneralLedger, export: exportGeneralLedger,
    drilldownAccessor: (d) => d.rows ?? d, summaryAccessor: (d) => d.totalsByEntry ?? d.summary ?? null, columns: COLS.gl,
  },
  'receipt-register': {
    title: 'R16 Receipt Register',
    get: getReceiptRegister, export: exportReceiptRegister,
    drilldownAccessor: (d) => d.rows ?? d, summaryAccessor: (d) => d.summary ?? null, columns: COLS.receipts,
  },
  'transaction-status': {
    title: 'R17 Transaction Status Mix',
    get: getTransactionStatus, export: exportTransactionStatus,
    drilldownAccessor: (d) => d.rows ?? d, summaryAccessor: (d) => d.summary ?? null, columns: COLS.status_mix,
  },
  'comparative': {
    title: 'R18 Comparative Reports',
    get: (f) => getComparative(f), export: exportComparative,
    drilldownAccessor: (d) => d.rows ?? d, summaryAccessor: (d) => d.summary ?? null, columns: COLS.comparative,
  },
  'reports-audit-trail': {
    title: 'R21 Reports Audit Trail',
    get: getReportsAuditTrail, export: exportReportsAuditTrail,
    drilldownAccessor: (d) => d.rows ?? d, summaryAccessor: (d) => d.summary ?? null, columns: COLS.audit_trail,
  },
  'fee-waivers': {
    title: 'Fee Waivers & Write-offs Register',
    get: () => Promise.resolve({ rows: [], summary: null }),
    export: () => Promise.resolve(new Blob([])),
    drilldownAccessor: (d) => d.rows ?? [], summaryAccessor: () => null, columns: COLS.fee_waivers,
  },
  'journal-vouchers': {
    title: 'Journal Vouchers Register',
    get: () => Promise.resolve({ rows: [], summary: null }),
    export: () => Promise.resolve(new Blob([])),
    drilldownAccessor: (d) => d.rows ?? [], summaryAccessor: () => null, columns: COLS.journal_vouchers,
  },
  'settlement-variance': {
    title: 'Settlement Variance Deep-Dive',
    get: () => Promise.resolve({ rows: [], summary: null }),
    export: () => Promise.resolve(new Blob([])),
    drilldownAccessor: (d) => d.rows ?? [], summaryAccessor: () => null, columns: COLS.settlement_variance,
  },
};

const GenericReportPage: React.FC<GenericReportPageProps> = ({ role, activePath }) => {
  const { reportKey } = useParams();
  const [sp, setSp] = useSearchParams();
  const { user, logout } = useAuth();
  const toast = useToast();
  const navigate = useNavigate();
  const userPerms = (user?.permissions as string[] | undefined) ?? [];
  const isSuperAdmin = user?.role === 'ADMIN' && (user as any)?.isSuperAdmin === true;
  const [navCounts, setNavCounts] = useState<NavCounters>({});
  const [loading, setLoading] = useState(false);
  const [data, setData] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [exporting, setExporting] = useState<'xlsx' | 'pdf' | null>(null);
  const [activeTab, setActiveTab] = useState<string>('ALL');

  useEffect(() => { navCounters().then(setNavCounts).catch(() => {}); }, []);

  const meta = reportKey ? REPORTS[reportKey] : undefined;
  const libMeta = useMemo(() => REPORT_LIBRARY.find(r => r.key === reportKey), [reportKey]);

  const facet = sp.get('facet');
  const facetLabel = facet ? (FACET_LABELS as any)[facet] ?? facet : null;

  const allowedSorts: string[] = useMemo(() => {
    if (!reportKey) return [];
    return TXN_ALLOWED_SORTS[reportKey] ?? [];
  }, [reportKey]);

  const sortKey: string | undefined = sp.get('sort') ?? undefined;
  const sortOrder: 'asc' | 'desc' = (sp.get('order') as any) ?? 'asc';

  const filters = useMemo(() => {
    let f: any = {};
    for (const [k, v] of sp.entries()) {
      if (['page', 'pageSize', 'sort', 'order', 'q', 'facet'].includes(k)) continue;
      if (v === '' || v === undefined) continue;
      (f as any)[k] = v;
    }
    if (facet) {
      f = applyFacetToFilters(facet, f);
    }
    const tabsDef = meta?.tabs;
    if (tabsDef && activeTab) {
      const t = tabsDef.find((x: any) => x.key === activeTab);
      if (t?.filter) Object.assign(f, t.filter);
    }
    return f;
  }, [sp, facet, meta, activeTab]);

  const pagination = useMemo(() => ({
    page: Number(sp.get('page') ?? 1),
    pageSize: Number(sp.get('pageSize') ?? 50),
  }), [sp]);

  useEffect(() => {
    if (!meta) return;
    let mounted = true;
    setLoading(true); setErr(null);
    const pg = { page: pagination.page, pageSize: pagination.pageSize };
    const srt: any = {};
    if (sortKey && allowedSorts.includes(sortKey)) {
      srt.sort = sortKey;
      srt.order = sortOrder;
    }
    meta.get({ ...filters, ...pg, ...srt }).then((d) => { if (mounted) setData(d); })
      .catch((e) => { if (mounted) setErr(String(e?.message ?? e).slice(0, 250)); })
      .finally(() => { if (mounted) setLoading(false); });
    return () => { mounted = false; };
  }, [reportKey, filters, pagination.page, pagination.pageSize, sortKey, sortOrder, allowedSorts.length ? allowedSorts.join(',') : '']);

  const permMissing = libMeta?.viewPermission && !hasPermission(libMeta.viewPermission, userPerms, isSuperAdmin);

  const brand = role === 'BURSARY' ? i18n.portals.bursary.dashboardBrand : i18n.portals.admin.dashboardBrand;
  const userText = role === 'BURSARY'
    ? `Bursary: ${user?.firstName ?? ''} ${user?.lastName ?? ''}`.trim()
    : i18n.portals.admin.dashboardGreeting(`${user?.firstName ?? ''} ${user?.lastName ?? ''}`.trim() || 'Admin');

  const clearFacet = () => {
    const x = new URLSearchParams(sp);
    x.delete('facet');
    setSp(x);
  };

  const runExport = async (format: 'xlsx' | 'pdf') => {
    if (!meta) return;
    const perm = format === 'xlsx' ? 'REPORTS_EXPORT_EXCEL' : 'REPORTS_EXPORT_PDF';
    if (!hasPermission(perm, userPerms, isSuperAdmin)) {
      toast.error('Export unavailable', `Missing permission ${perm}`);
      return;
    }
    try {
      setExporting(format);
      const result = await meta.export(filters, format);
      if (result && typeof result === 'object' && 'queued' in (result as any)) {
        const r: any = result;
        const jobId = r.jobId ? ` JobId: ${r.jobId}` : '';
        toast.success('Export queued', `You will receive an email when ready.${jobId}`);
      } else if (result instanceof Blob) {
        downloadBlob(result, `${reportKey}_${Date.now()}.${format === 'xlsx' ? 'xlsx' : 'pdf'}`);
        toast.info('Export complete', `Downloaded ${format.toUpperCase()} report.`);
      }
    } catch (e: any) {
      toast.error('Export failed', String(e?.message ?? e).slice(0, 150));
    } finally {
      setExporting(null);
    }
  };

  const cycleSort = (colKey: string) => {
    if (!allowedSorts.includes(colKey)) return;
    const x = new URLSearchParams(sp);
    if (!sortKey || sortKey !== colKey) {
      x.set('sort', colKey);
      x.set('order', 'asc');
    } else if (sortKey === colKey && sortOrder === 'asc') {
      x.set('sort', colKey);
      x.set('order', 'desc');
    } else {
      x.delete('sort');
      x.delete('order');
    }
    x.set('page', '1');
    setSp(x);
  };

  const goPage = (delta: number) => {
    const x = new URLSearchParams(sp);
    x.set('page', String(Math.max(1, pagination.page + delta)));
    setSp(x);
  };

  const rows = meta ? meta.drilldownAccessor(data ?? {}) : [];
  const summary = meta ? meta.summaryAccessor?.(data ?? {}) : null;
  const total = data?.total;

  const canXlsx = hasPermission('REPORTS_EXPORT_EXCEL', userPerms, isSuperAdmin);
  const canPdf = hasPermission('REPORTS_EXPORT_PDF', userPerms, isSuperAdmin);

  const SortIcon: React.FC<{ col: string }> = ({ col }) => {
    if (!allowedSorts.includes(col)) return null;
    if (sortKey !== col) return <ArrowUpDown className="ml-1 inline h-3 w-3 opacity-40" aria-hidden="true" />;
    return sortOrder === 'asc'
      ? <ArrowUp className="ml-1 inline h-3 w-3 text-brand-600" aria-hidden="true" />
      : <ArrowDown className="ml-1 inline h-3 w-3 text-brand-600" aria-hidden="true" />;
  };

  const cellValue = (row: any, c: any): { display: any; href: string | undefined } => {
    const raw = row?.[c.key];
    let display: any = raw ?? '';
    if (c.isMoney) display = fmtNGN(raw);
    else if (c.isNum && typeof raw === 'number' && !Number.isInteger(raw)) display = Number(raw).toFixed(2);
    else if (raw instanceof Date) display = raw.toISOString().slice(0, 10);
    return { display, href: c.href?.(row) };
  };

  const content = (
    <div className="w-full space-y-6">
      <PageHeader
        breadcrumb={[
          { label: 'Reports Centre', to: '/bursary/reports/centre' },
          { label: libMeta?.group ?? 'Report' },
        ]}
        title={meta?.title ?? `Report: ${reportKey ?? ''}`}
        description={libMeta?.subtitle ?? undefined}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button
              onClick={() => runExport('xlsx')}
              disabled={!!exporting || !canXlsx}
              loading={exporting === 'xlsx'}
              leadingIcon={<FileSpreadsheet className="h-4 w-4" aria-hidden="true" />}
              title={canXlsx ? 'Download Excel' : 'Missing REPORTS_EXPORT_EXCEL permission'}
            >
              Download Excel
            </Button>
            <Button
              variant="secondary"
              onClick={() => runExport('pdf')}
              disabled={!!exporting || !canPdf}
              loading={exporting === 'pdf'}
              leadingIcon={<FileText className="h-4 w-4" aria-hidden="true" />}
              title={canPdf ? 'Download PDF' : 'Missing REPORTS_EXPORT_PDF permission'}
            >
              Download PDF
            </Button>
          </div>
        }
      />

      {facetLabel && (
        <Alert
          tone="info"
          title="Facet filter applied"
          action={
            <Button
              variant="ghost"
              size="sm"
              leadingIcon={<X className="h-4 w-4" aria-hidden="true" />}
              onClick={clearFacet}
            >
              Clear
            </Button>
          }
        >
          Filter applied: {facetLabel}
        </Alert>
      )}

      {meta?.tabs && meta.tabs.length > 0 && (
        <Tabs
          variant="pill"
          value={activeTab}
          onChange={setActiveTab}
          items={meta.tabs.map((t: any) => ({ id: t.key, label: t.label }))}
        />
      )}

      <Card>
        <CardBody className="flex flex-wrap items-center gap-2 text-body-sm">
          <Filter className="mr-1 h-4 w-4 shrink-0 text-ink-400" aria-hidden="true" />
          <span className="font-semibold tracking-wide text-ink-500">Active filters:</span>
          {Object.entries(filters).length === 0 && !facet && <span className="text-ink-400">None (all records)</span>}
          {facet && (
            <span className="inline-flex items-center gap-1 rounded-badge bg-info-soft px-2 py-0.5 font-mono text-caption text-info">
              facet=<span className="max-w-[200px] truncate">{facet}</span>
            </span>
          )}
          {Object.entries(filters).map(([k, v]) => (
            <span key={k} className="inline-flex items-center gap-1 rounded-badge bg-line-100 px-2 py-0.5 font-mono text-caption text-ink-700">
              {k}=<span className="max-w-[240px] truncate text-ink-900">{Array.isArray(v) ? `[${v.join(',')}]` : String(v)}</span>
            </span>
          ))}
        </CardBody>
      </Card>

      {permMissing ? (
        <Alert tone="warning" title="Permission required">
          You do not have the required permission:{' '}
          <code className="rounded bg-surface px-1.5 py-0.5">{libMeta?.viewPermission}</code>.
        </Alert>
      ) : !meta ? (
        <TableWrap>
          <ErrorState
            title="Unknown report key"
            description={<>The report key <code className="font-mono">{reportKey ?? ''}</code> was not recognised.</>}
            action={<Button variant="secondary" onClick={() => navigate('/bursary/reports/centre')}>Return to Reports Centre</Button>}
          />
        </TableWrap>
      ) : (
        <>
          {summary && Object.keys(summary).length > 0 && (
            <Card>
              <CardHeader>
                <CardTitle>Summary</CardTitle>
              </CardHeader>
              <CardBody>
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6">
                  {Object.entries(summary).slice(0, 24).map(([k, v]) => {
                    const isMoney = /(amount|fee|charge|balance|collected|refund|net|gross|settlement|variance|billed|paid|outstanding)/i.test(k);
                    const display = isMoney
                      ? fmtNGN(v)
                      : (typeof v === 'number' ? (Number.isInteger(v) ? v : Number(v).toFixed(2)) : String(v ?? '—'));
                    return <Stat key={k} label={k} value={display} />;
                  })}
                </div>
              </CardBody>
            </Card>
          )}

          <div className="flex flex-wrap items-center gap-2 text-body-sm">
            <span className="text-ink-500">Detailed</span>
            <Badge tone="neutral">{Array.isArray(rows) ? rows.length.toLocaleString() : 0} rows</Badge>
            {loading && <span className="text-caption text-ink-500">Loading…</span>}
          </div>

          {err ? (
            <TableWrap>
              <ErrorState title="Could not load report" description={err} />
            </TableWrap>
          ) : loading && (!Array.isArray(rows) || rows.length === 0) ? (
            <TableWrap>
              <TableSkeleton rows={6} cols={Math.min(meta.columns.length, 6)} />
            </TableWrap>
          ) : !Array.isArray(rows) || rows.length === 0 ? (
            <TableWrap>
              <EmptyState
                icon={<Filter className="h-6 w-6" aria-hidden="true" />}
                title="No rows match the current filters"
                description="Adjust the report filters or clear the facet to see results."
              />
            </TableWrap>
          ) : (
            <>
              {/* Mobile card list */}
              <div className="divide-y divide-line-100 overflow-hidden rounded-card border border-line-200 bg-surface shadow-card md:hidden">
                {rows.slice(0, 500).map((row: any, i: number) => (
                  <div key={i} className="p-4">
                    {meta.columns.map((c: any, ci: number) => {
                      const { display, href } = cellValue(row, c);
                      const node = href ? (
                        <a href={href} className="inline-flex items-center gap-0.5 text-brand-600 hover:underline">
                          {display} <ChevronRight className="h-3 w-3 opacity-60" aria-hidden="true" />
                        </a>
                      ) : (
                        <span className={c.isMonospace ? 'font-mono' : undefined}>{display}</span>
                      );
                      if (ci === 0) {
                        return <div key={c.key} className="mb-1.5 text-body font-medium text-ink-900">{node}</div>;
                      }
                      return (
                        <div key={c.key} className="flex items-start justify-between gap-3 border-b border-line-100 py-1.5 last:border-0">
                          <span className="shrink-0 text-label uppercase tracking-wide text-ink-500">{c.header}</span>
                          <span className="text-right tabular-nums text-body-sm text-ink-700">{node}</span>
                        </div>
                      );
                    })}
                  </div>
                ))}
                {rows.length > 500 && (
                  <div className="p-4 text-center text-caption text-ink-500">
                    Only first 500 rows shown inline. Export Excel/PDF for the full dataset of {rows.length.toLocaleString()} rows.
                  </div>
                )}
              </div>

              {/* Desktop table */}
              <div className="hidden md:block">
                <TableWrap>
                  <Table>
                    <THead>
                      <tr>
                        {meta.columns.map((c: any) => {
                          const canSort = allowedSorts.includes(c.key);
                          return (
                            <TH
                              key={c.key}
                              onClick={() => cycleSort(c.key)}
                              className={canSort ? 'cursor-pointer select-none hover:bg-line-100' : undefined}
                              title={canSort ? `Click to sort by ${c.header}` : c.header}
                            >
                              {c.header}
                              <SortIcon col={c.key} />
                            </TH>
                          );
                        })}
                      </tr>
                    </THead>
                    <TBody>
                      {rows.slice(0, 500).map((row: any, i: number) => (
                        <TR key={i}>
                          {meta.columns.map((c: any) => {
                            const { display, href } = cellValue(row, c);
                            const cls = `${c.isMonospace ? 'font-mono ' : ''}${c.isMoney || c.isNum ? 'text-right tabular-nums' : ''}`.trim();
                            return (
                              <TD key={c.key} className={cls || undefined}>
                                {href ? (
                                  <a href={href} className="inline-flex items-center gap-0.5 text-brand-600 hover:underline">
                                    {display} <ChevronRight className="h-3 w-3 opacity-60" aria-hidden="true" />
                                  </a>
                                ) : display}
                              </TD>
                            );
                          })}
                        </TR>
                      ))}
                      {rows.length > 500 && (
                        <TR>
                          <TD colSpan={meta.columns.length} className="text-center text-ink-500">
                            Only first 500 rows shown inline. Export Excel/PDF for the full dataset of {rows.length.toLocaleString()} rows.
                          </TD>
                        </TR>
                      )}
                    </TBody>
                  </Table>
                </TableWrap>
              </div>
            </>
          )}

          {pagination.page && pagination.pageSize && (total || data?.page) && (
            <div className="flex flex-col gap-3 text-body-sm text-ink-500 sm:flex-row sm:items-center sm:justify-between">
              <span>
                Page {pagination.page} • {pagination.pageSize} / page
                {total != null ? ` • ${Number(total).toLocaleString()} total` : ''}
              </span>
              <div className="flex items-center gap-1">
                <Button
                  variant="secondary"
                  size="icon"
                  aria-label="Previous page"
                  disabled={pagination.page <= 1}
                  onClick={() => goPage(-1)}
                >
                  <ChevronLeft className="h-4 w-4" aria-hidden="true" />
                </Button>
                <span className="px-2 font-mono tabular-nums">{pagination.page}</span>
                <Button
                  variant="secondary"
                  size="icon"
                  aria-label="Next page"
                  disabled={total != null ? pagination.page * pagination.pageSize >= Number(total) : !data?.hasMore}
                  onClick={() => goPage(+1)}
                >
                  <ChevronRight className="h-4 w-4" aria-hidden="true" />
                </Button>
              </div>
            </div>
          )}
        </>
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

export default GenericReportPage;
