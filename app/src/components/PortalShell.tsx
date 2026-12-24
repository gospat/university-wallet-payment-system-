import React, { useState, useEffect, useRef, useMemo } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  GraduationCap,
  Shield,
  Landmark,
  LayoutDashboard,
  BookOpen,
  CreditCard,
  Receipt,
  FileText,
  User,
  MessageCircle,
  LogOut,
  Banknote,
  School,
  Scale,
  Settings,
  Menu,
  UserCircle2,
  Search,
  X,
  UserPlus,
  ListFilter,
  BarChart3,
  Loader2,
  PanelLeftClose,
  PanelLeftOpen,
} from 'lucide-react';
import { i18n } from '../i18n/en';
import { useAuth } from '../context/AuthContext';
import { searchAdmin, AdminSearchResponse, SearchStudentRow } from '../services/searchApi';
import { REPORTS_VIEW_PERMISSION_PREFIX } from './PrivateRoute';
import { cn } from '../lib/cn';

type Role = 'STUDENT' | 'ADMIN' | 'BURSARY';

interface PortalShellProps {
  role: Role;
  activePath: string;
  brand: string;
  userText: string;
  userEmail?: string;
  onLogout: () => void;
  showGlobalSearch?: boolean;
  onGlobalSearch?: (query: string) => void;
  navCounters?: Record<string, number>;
  userPermissions?: string[];
  children: React.ReactNode;
}

interface NavItem {
  to: string;
  icon: React.ComponentType<{ className?: string }>;
  label: string;
  badge?: number;
  exact?: boolean;
  sub?: boolean;
  requiresPermission?: string;
  /**
   * Visible when the session owns ANY permission beginning with this prefix.
   * Used for pages reachable through more than one capability (e.g. the Reports
   * Centre, which any single `REPORTS_VIEW_*` grant may open). ADMIN always
   * sees the item; an empty permission array never does.
   */
  anyPermissionPrefix?: string;
  disabled?: boolean;
  onClick?: () => void;
  counterKey?: string;
  rightHint?: string;
  danger?: boolean;
}

interface NavGroup {
  title?: string;
  headingIcon?: React.ComponentType<{ className?: string }>;
  items: NavItem[];
}

/**
 * Restrained role differentiation. The platform shares ONE design language;
 * only the accent hue changes (Student = institutional blue, Admin = deep navy,
 * Bursary = restrained gold). Semantics of each nav item are unchanged.
 */
const ROLE_ACCENT: Record<Role, { text: string; softBg: string }> = {
  STUDENT: { text: 'text-brand-600', softBg: 'bg-brand-50' },
  ADMIN: { text: 'text-navy-700', softBg: 'bg-line-100' },
  BURSARY: { text: 'text-gold-600', softBg: 'bg-gold-50' },
};

const ROLE_ICON: Record<Role, React.ComponentType<{ className?: string }>> = {
  STUDENT: GraduationCap,
  ADMIN: Shield,
  BURSARY: Landmark,
};

const ROLE_LABEL: Record<Role, string> = {
  STUDENT: 'STUDENT',
  ADMIN: 'ADMIN',
  BURSARY: 'BURSARY',
};

const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

const formatNGN = (value: string | number | null | undefined): string => {
  if (value === null || value === undefined || value === '') return '₦0';
  const num = typeof value === 'number' ? value : Number(String(value).replace(/[^0-9.]/g, ''));
  if (isNaN(num)) return '₦0';
  return `₦${num.toLocaleString()}`;
};

const isActive = (itemTo: string, activePath: string, exact?: boolean): boolean => {
  if (itemTo === '#' || itemTo.startsWith('#')) return false;
  const [toPath, toQuery = ''] = itemTo.split('?');
  const [activePathOnly, activeQuery = ''] = activePath.split('?');
  if (exact) {
    if (toPath !== activePathOnly) return false;
    if (toQuery) {
      const toParams = new URLSearchParams(toQuery);
      const activeParams = new URLSearchParams(activeQuery);
      let allMatch = true;
      toParams.forEach((v, k) => {
        if (activeParams.get(k) !== v) allMatch = false;
      });
      return allMatch;
    }
    return true;
  }
  const cleanTo = toPath.split('#')[0];
  const cleanActive = activePathOnly.split('#')[0];
  const pathMatches = cleanTo === cleanActive || (cleanActive.startsWith(cleanTo) && cleanActive[cleanTo.length] === '/');
  if (!pathMatches) return false;
  if (toQuery) {
    const toParams = new URLSearchParams(toQuery);
    const activeParams = new URLSearchParams(activeQuery);
    let allMatch = true;
    toParams.forEach((v, k) => {
      if (activeParams.get(k) !== v) allMatch = false;
    });
    return allMatch;
  }
  return true;
};

const hasPermission = (
  requiresPermission: string | undefined,
  userPermissions?: string[],
  isSuperAdmin?: boolean,
): boolean => {
  if (!requiresPermission) return true;

  // === PROTECTED SUPER ADMINISTRATOR VISIBILITY ==================================
  // Only a session with `role === 'ADMIN' && isSuperAdmin === true` is an
  // unrestricted super administrator (contract D1). The flag is read from
  // useAuth() inside PortalShell (`isSuperAdmin` parameter below).
  //
  // A NORMAL ADMIN (flag absent/false) is evaluated against its permissions
  // array exactly like BURSARY/STUDENT: it sees only the nav items its
  // EFFECTIVE permissions grant. There is deliberately NO fallback/default
  // permission list here — an empty array stays empty and hides the item.
  //
  // Server-side Express requirePermission() middleware still enforces granular
  // perms for the actual HTTP routes; this function ONLY controls frontend
  // sidebar VISIBILITY.
  if (isSuperAdmin === true) return true;
  // ===============================================================================

  // Non-super-admin roles (ADMIN, BURSARY, STUDENT): strict array-based gate.
  // BURSARY_EXCLUDED keys (MANAGE_USERS, MANAGE_ROLES, PAYSTACK_CONFIG,
  // SYSTEM_SETTINGS, AUDIT_LOGS_VIEW_FULL, REPORTS_SCHEDULE) are never present in
  // the BURSARY rolePermissions seed table, so the array lookup will naturally
  // return false and hide Administration + Scheduled Reports items from Bursary.
  if (!userPermissions || userPermissions.length === 0) return false;
  return userPermissions.includes(requiresPermission);
};

/**
 * Does the session own ANY permission with the given prefix?
 * A protected super administrator always passes; an empty permission array
 * never does. Mirrors `hasPermission` above and is used only to decide sidebar
 * VISIBILITY for pages reachable through more than one capability.
 */
const hasPermissionPrefix = (
  prefix: string | undefined,
  userPermissions?: string[],
  isSuperAdmin?: boolean,
): boolean => {
  if (!prefix) return true;
  if (isSuperAdmin === true) return true;
  if (!userPermissions || userPermissions.length === 0) return false;
  return userPermissions.some((p) => p.startsWith(prefix));
};

const buildStudentNav = (_counters?: Record<string, number>): NavGroup[] => [
  {
    title: i18n.sidebar.groups.navigation,
    items: [
      { to: '/student/dashboard', icon: LayoutDashboard, label: 'Dashboard', exact: true },
      { to: '/student/payments', icon: CreditCard, label: 'Make Payment' },
      { to: '/student/payment-history', icon: Receipt, label: 'Payment History' },
      { to: '/student/receipts', icon: FileText, label: 'Receipts' },
      { to: '/student/profile', icon: User, label: 'Profile' },
      { to: '#', icon: MessageCircle, label: 'Support', disabled: true, rightHint: i18n.sidebar.supportSoon },
    ],
  },
];

const buildAdminNav = (
  role: Role,
  _counters?: Record<string, number>,
  userPermissions?: string[],
): NavGroup[] => {
  // Build the full 9-group sidebar tree for both ADMIN and BURSARY roles.
  // BURSARY gets /bursary/* paths; ADMIN gets /admin/* paths.
  // Visibility of each NavItem is enforced at RENDER TIME via hasPermission()
  // which reads userPermissions (exactly the set admin ticked in Roles UI).
  // This means: admin de-selects a permission → item is hidden; admin
  // selects a permission → item is shown. RBAC triple-gate (T8 AC-5) is
  // preserved because routes/reports.ts + PrivateRoute both re-check permissions
  // server-side, so even if a URL is typed manually, it is still denied.
  const bursary = role === 'BURSARY';
  const prefix = bursary ? '/bursary' : '/admin';

  const receiptItems: NavItem[] = [
    { to: `${prefix}/receipts`, icon: Receipt, label: 'Receipts', sub: true, requiresPermission: 'VIEW_RECEIPTS' },
  ];

  // BURSARY limited audit logs (if granted AUDIT_LOGS_VIEW_LIMITED)
  if (bursary && userPermissions?.includes('AUDIT_LOGS_VIEW_LIMITED')) {
    receiptItems.push({
      to: '/bursary/audit-logs',
      icon: Receipt,
      label: 'Audit Logs',
      sub: true,
      requiresPermission: 'AUDIT_LOGS_VIEW_LIMITED',
    });
  }
  // Admin action items on receipts
  if (!bursary) {
    receiptItems.unshift({
      to: `${prefix}/receipts?view=generate`,
      icon: Receipt,
      label: 'Generate Receipt',
      sub: true,
      requiresPermission: 'GENERATE_RECEIPT',
    });
  }

  const groups: NavGroup[] = [
    {
      title: 'DASHBOARD',
      items: [
        { to: `${prefix}/dashboard`, icon: LayoutDashboard, label: 'Dashboard', exact: true, requiresPermission: 'VIEW_DASHBOARD' },
      ],
    },
    {
      title: i18n.sidebar.groups.studentManagement,
      headingIcon: GraduationCap,
      items: [
        { to: `${prefix}/students`, icon: User, label: 'All Students', sub: true, requiresPermission: 'VIEW_STUDENTS' },
        { to: `${prefix}/students?view=create`, icon: UserPlus, label: 'Add Student', sub: true, requiresPermission: 'CREATE_STUDENT' },
        { to: `${prefix}/students?view=upload`, icon: User, label: 'Bulk Upload', sub: true, requiresPermission: 'BULK_UPLOAD_STUDENTS' },
        { to: `${prefix}/students?view=history`, icon: User, label: 'Import History', sub: true, requiresPermission: 'VIEW_IMPORT_HISTORY' },
      ],
    },
    {
      title: 'BILLS & INVOICING',
      headingIcon: Banknote,
      items: [
        { to: `${prefix}/fees?tab=categories`, icon: Banknote, label: 'Bill Categories', sub: true, requiresPermission: 'VIEW_BILL_CATEGORIES' },
        { to: `${prefix}/fees?tab=fees`, icon: Banknote, label: 'Bills Catalogue', sub: true, requiresPermission: 'VIEW_BILLS_CATALOGUE' },
        { to: `${prefix}/bills/create`, icon: Banknote, label: 'Create Bill', sub: true, requiresPermission: 'CREATE_FEE' },
        { to: `${prefix}/fees?tab=edit`, icon: Banknote, label: 'Edit Bill', sub: true, requiresPermission: 'EDIT_FEE' },
        { to: `${prefix}/fees?tab=upload`, icon: Banknote, label: 'Bulk Upload Bills', sub: true, requiresPermission: 'BULK_UPLOAD_FEES' },
        { to: `${prefix}/fees?tab=assignments`, icon: Banknote, label: 'Bill Assignments', sub: true, requiresPermission: 'ASSIGN_FEES' },
      ],
    },
    {
      title: i18n.sidebar.groups.payments,
      headingIcon: CreditCard,
      items: [
        { to: `${prefix}/payments`, icon: CreditCard, label: 'Payments', sub: true, requiresPermission: 'VIEW_PAYMENTS' },
        { to: `${prefix}/payments?view=verify`, icon: Shield, label: 'Verify Payment', sub: true, requiresPermission: 'VERIFY_PAYMENT' },
        { to: `${prefix}/refunds`, icon: CreditCard, label: 'Process Refund', sub: true, requiresPermission: 'PROCESS_REFUND' },
      ],
    },
    {
      title: 'DIRECT BILLING',
      headingIcon: UserPlus,
      items: [
        { to: `${prefix}/direct-billing?tab=bill`, icon: UserPlus, label: 'Bill a Student', sub: true, requiresPermission: 'DIRECT_BILL_STUDENT' },
        { to: `${prefix}/direct-billing?tab=assigned`, icon: ListFilter, label: 'Direct Bills Log', sub: true, requiresPermission: 'VIEW_DIRECT_BILLS_LOG' },
      ],
    },
    {
      title: i18n.sidebar.groups.receipts,
      headingIcon: Receipt,
      items: receiptItems,
    },
    {
      title: i18n.sidebar.groups.academicStructure,
      headingIcon: School,
      items: [
        { to: `${prefix}/academic/faculties`, icon: School, label: 'Colleges', sub: true, requiresPermission: 'VIEW_COLLEGES' },
        { to: `${prefix}/academic/departments`, icon: School, label: 'Departments', sub: true, requiresPermission: 'VIEW_DEPARTMENTS' },
        { to: `${prefix}/academic/programmes`, icon: School, label: 'Programmes', sub: true, requiresPermission: 'VIEW_PROGRAMMES' },
        { to: `${prefix}/academic/student-categories`, icon: School, label: 'Student Categories', sub: true, requiresPermission: 'VIEW_STUDENTS' },
      ],
    },
  ];

  // Reconciliation group — added for BOTH ADMIN and BURSARY so the ADMIN portal
  // exposes the SAME real reconciliation/reports surface as the BURSARY portal,
  // pointing at the `/admin/...` prefix (contract §3 item 3). If a session holds
  // VIEW_RECONCILIATION / REPORTS_* (or is a protected super administrator),
  // these appear; otherwise hasPermission() hides them. An EMPTY permission array
  // hides every item here.
  groups.push({
    title: i18n.sidebar.groups.reconciliation,
    headingIcon: Scale,
    items: [
      // Distinct reconciliation dashboard at `${prefix}/reconciliation` — deliberately
      // uses a different LABEL than the main operational "Dashboard" at
      // `${prefix}/dashboard` so the sidebar does NOT show two items both
      // called "Dashboard". Two pages exist with different purposes (per App.tsx
      // routes): general operational overview (Dashboard) vs reconciliation/settlement
      // view (Reconciliation Overview).
      { to: `${prefix}/reconciliation`, icon: Scale, label: 'Reconciliation Overview', sub: true, requiresPermission: 'VIEW_RECONCILIATION' },
      { to: `${prefix}/reports/centre`, icon: BarChart3, label: 'Reports Centre', sub: true, anyPermissionPrefix: REPORTS_VIEW_PERMISSION_PREFIX },
      { to: `${prefix}/reports/exceptions`, icon: Shield, label: 'Reconciliation Exceptions', sub: true, requiresPermission: 'REPORTS_VIEW_RECONCILIATION' },
      { to: `${prefix}/reports/student-statement`, icon: Search, label: 'Student Statement', sub: true, requiresPermission: 'REPORTS_VIEW_STUDENT_STATEMENT' },
      { to: `${prefix}/reports/export-centre`, icon: FileText, label: 'Export Centre', sub: true, requiresPermission: 'REPORTS_EXPORT_EXCEL' },
      { to: `${prefix}/reports/scheduled`, icon: CreditCard, label: 'Scheduled Reports', sub: true, requiresPermission: 'REPORTS_SCHEDULE' },
    ],
  });

  // ADMIN only: Administration group (sensitive user/role/config management).
  // BURSARY never has these perms (BURSARY_EXCLUDED set in permissionSeed.ts
  // pre-sweep DELETE). hasPermission() will also double-guard render.
  if (!bursary) {
    groups.push({
      title: i18n.sidebar.groups.administration,
      headingIcon: Settings,
      items: [
        { to: '/admin/users', icon: Shield, label: 'Users', sub: true, requiresPermission: 'MANAGE_USERS' },
        { to: '/admin/roles', icon: Shield, label: 'Roles', sub: true, requiresPermission: 'MANAGE_ROLES' },
        { to: '/admin/permissions', icon: Shield, label: 'Permissions', sub: true, requiresPermission: 'MANAGE_ROLES' },
        { to: '/admin/settings', icon: Settings, label: 'System Settings', sub: true, requiresPermission: 'SYSTEM_SETTINGS' },
        { to: '/admin/payment-config', icon: Settings, label: 'Payment Configuration', sub: true, requiresPermission: 'PAYSTACK_CONFIG' },
        { to: '/admin/audit-logs', icon: FileText, label: 'Audit Logs', sub: true, requiresPermission: 'AUDIT_LOGS_VIEW_FULL' },
      ],
    });
  }

  // MY ACCOUNT — personal account capability, NOT an operational RBAC permission.
  // The Profile item deliberately carries NO `requiresPermission` (and no
  // `anyPermissionPrefix`) so it is ALWAYS visible to any authenticated
  // ADMIN/BURSARY session — including a BURSARY user whose permission set is
  // empty (`permissions: []`), who must still be able to open Profile, view
  // their own account details, change their own password and log out.
  // Access control is enforced by ROUTE ROLE (/admin/profile, /bursary/profile),
  // and the page itself only ever renders the caller's own /auth/me record.
  // Deliberately NOT introduced: a VIEW_PROFILE / EDIT_PROFILE permission.
  groups.push({
    title: 'MY ACCOUNT',
    headingIcon: UserCircle2,
    items: [{ to: `${prefix}/profile`, icon: UserCircle2, label: 'Profile' }],
  });

  return groups;
};

interface SearchFlattenedRow {
  kind: 'student-action' | 'payment' | 'receipt';
  groupTitle: string;
  indexInGroup: number;
  studentIndex?: number;
  href: string;
  label: string;
}

const NavItemRow: React.FC<{
  item: NavItem;
  role: Role;
  activePath: string;
  collapsed?: boolean;
  onItemClick?: () => void;
}> = ({ item, role, activePath, collapsed = false, onItemClick }) => {
  const accent = ROLE_ACCENT[role];
  const Icon = item.icon;
  const active = isActive(item.to, activePath, item.exact);
  const badgeValue = item.badge;
  const showBadge = badgeValue !== undefined && badgeValue > 0;

  const rowClass = cn(
    'group relative flex h-9 w-full items-center rounded-control text-body-sm font-medium',
    'transition-colors duration-[var(--dur-micro)] ease-standard',
    collapsed ? 'justify-center px-0' : 'gap-3 px-3',
    item.disabled
      ? 'pointer-events-none opacity-50'
      : item.danger
      ? 'text-danger hover:bg-danger-soft'
      : active
      ? cn(accent.softBg, accent.text)
      : 'text-ink-600 hover:bg-surface-muted hover:text-ink-900',
  );

  const inner = (
    <>
      <Icon
        className={cn('h-[18px] w-[18px] shrink-0', active ? accent.text : 'text-ink-400 group-hover:text-ink-600')}
        aria-hidden="true"
      />
      {!collapsed && <span className="min-w-0 flex-1 truncate text-left">{item.label}</span>}
      {!collapsed && showBadge && (
        <span className="ml-1 inline-flex min-w-5 items-center justify-center rounded-badge bg-danger-soft px-1.5 py-0.5 text-badge text-danger ring-1 ring-inset ring-danger-line">
          {badgeValue}
        </span>
      )}
      {!collapsed && item.rightHint && (
        <span className="ml-1 shrink-0 text-helper text-ink-400">{item.rightHint}</span>
      )}
      {collapsed && showBadge && (
        <span className="absolute right-1.5 top-1.5 h-1.5 w-1.5 rounded-full bg-danger" aria-hidden="true" />
      )}
    </>
  );

  const title = collapsed ? item.label : undefined;

  if (item.onClick) {
    return (
      <button
        type="button"
        title={title}
        onClick={() => {
          item.onClick?.();
          onItemClick?.();
        }}
        className={cn(rowClass, 'text-left')}
      >
        {inner}
      </button>
    );
  }

  return (
    <Link
      to={item.to}
      title={title}
      onClick={onItemClick}
      className={rowClass}
      {...(active ? { 'aria-current': 'page' as const } : {})}
    >
      {inner}
    </Link>
  );
};

const getStudentName = (s: SearchStudentRow): string => {
  const parts = [s.firstName, s.middleName, s.lastName].filter(Boolean);
  return parts.join(' ') || s.email;
};

const STUDENT_ACTIONS: Array<{
  key: string;
  label: string;
  Icon: React.ComponentType<{ className?: string }>;
  suffix: string;
}> = [
  { key: 'profile', label: 'Profile', Icon: User, suffix: '' },
  { key: 'fees', label: 'Bills', Icon: BookOpen, suffix: '/fees' },
  { key: 'invoices', label: 'Invoices', Icon: FileText, suffix: '/invoices' },
  { key: 'payments', label: 'Payments', Icon: CreditCard, suffix: '/payments' },
  { key: 'receipts', label: 'Receipts', Icon: Receipt, suffix: '/receipts' },
];

const PortalShell: React.FC<PortalShellProps> = ({
  role,
  activePath,
  brand,
  userText,
  userEmail,
  onLogout,
  showGlobalSearch,
  onGlobalSearch,
  navCounters,
  userPermissions,
  children,
}) => {
  const navigate = useNavigate();
  // Read the protected super-administrator flag from the session rather than
  // requiring every caller page to pass a new prop (contract §3 item 3). The
  // flag is ONLY meaningful for `role === 'ADMIN'`; a BURSARY/STUDENT user can
  // never be a super admin.
  const { user } = useAuth();
  const isSuperAdmin = user?.role === 'ADMIN' && user?.isSuperAdmin === true;
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [collapsed, setCollapsed] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem('bells.sidebar.collapsed') === '1';
    } catch {
      return false;
    }
  });
  const [searchQuery, setSearchQuery] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchResults, setSearchResults] = useState<AdminSearchResponse | null>(null);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [focusedRowIndex, setFocusedRowIndex] = useState<number>(-1);
  // §7 — narrow viewports collapse the global search to a compact icon that
  // expands the full field in place, so the search input never consumes the
  // whole header width on a phone.
  const [mobileSearchOpen, setMobileSearchOpen] = useState(false);

  const searchWrapRef = useRef<HTMLDivElement | null>(null);
  const drawerPanelRef = useRef<HTMLDivElement | null>(null);
  const debounceTimerRef = useRef<number | null>(null);

  const accent = ROLE_ACCENT[role];
  const BrandIcon = ROLE_ICON[role];

  const navGroups = role === 'STUDENT'
    ? buildStudentNav(navCounters)
    : buildAdminNav(role, navCounters, userPermissions);

  // Discoverability: the header name/avatar links to the signed-in user's own
  // profile. Logout stays a separate control.
  const profilePath =
    role === 'ADMIN' ? '/admin/profile' : role === 'BURSARY' ? '/bursary/profile' : '/student/profile';

  const visibleNavGroups = useMemo(
    () =>
      navGroups
        .map((g) => ({
          ...g,
          visibleItems: g.items.filter(
            (item) =>
              hasPermission(item.requiresPermission, userPermissions, isSuperAdmin) &&
              hasPermissionPrefix(item.anyPermissionPrefix, userPermissions, isSuperAdmin),
          ),
        }))
        .filter((g) => g.visibleItems.length > 0),
    [navGroups, userPermissions, isSuperAdmin],
  );

  const logoutItem: NavItem = {
    to: '#',
    icon: LogOut,
    label: i18n.sidebar.logout,
    onClick: onLogout,
    danger: true,
  };

  const flattenedRows: SearchFlattenedRow[] = useMemo(() => {
    const rows: SearchFlattenedRow[] = [];
    if (!searchResults) return rows;

    searchResults.students.forEach((s, si) => {
      STUDENT_ACTIONS.forEach((a, ai) => {
        rows.push({
          kind: 'student-action',
          groupTitle: 'Students',
          indexInGroup: ai,
          studentIndex: si,
          href: `/admin/students/${s.id}${a.suffix}`,
          label: `${a.label} → ${getStudentName(s)}`,
        });
      });
    });

    searchResults.payments.forEach((p, i) => {
      rows.push({
        kind: 'payment',
        groupTitle: 'Payments',
        indexInGroup: i,
        href: p.studentId ? `/admin/students/${p.studentId}/payments` : '/admin/payments',
        label: `Payment ${p.reference}`,
      });
    });

    searchResults.receipts.forEach((r, i) => {
      rows.push({
        kind: 'receipt',
        groupTitle: 'Receipts',
        indexInGroup: i,
        href: r.studentId ? `/admin/students/${r.studentId}/receipts` : '/admin/receipts',
        label: `Receipt ${r.receiptNumber}`,
      });
    });

    return rows;
  }, [searchResults]);

  useEffect(() => {
    try {
      window.localStorage.setItem('bells.sidebar.collapsed', collapsed ? '1' : '0');
    } catch {
      /* storage unavailable — collapse state is simply not persisted */
    }
  }, [collapsed]);

  // Mobile off-canvas nav: Escape close, resize-to-desktop close, focus trap,
  // initial focus and background scroll lock.
  useEffect(() => {
    if (!drawerOpen) return;
    const panel = drawerPanelRef.current;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const focusables = (): HTMLElement[] =>
      panel ? Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)) : [];
    focusables()[0]?.focus();

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setDrawerOpen(false);
        return;
      }
      if (e.key !== 'Tab' || !panel) return;
      const els = focusables();
      if (els.length === 0) return;
      const firstEl = els[0];
      const lastEl = els[els.length - 1];
      const activeEl = document.activeElement as HTMLElement | null;
      if (e.shiftKey) {
        if (activeEl === firstEl || !panel.contains(activeEl)) {
          e.preventDefault();
          lastEl.focus();
        }
      } else if (activeEl === lastEl || !panel.contains(activeEl)) {
        e.preventDefault();
        firstEl.focus();
      }
    };
    const onResize = () => {
      if (window.innerWidth >= 768) setDrawerOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('resize', onResize);
      document.body.style.overflow = prevOverflow;
    };
  }, [drawerOpen]);

  useEffect(() => {
    if (!showGlobalSearch) return;

    const onDocClick = (e: MouseEvent) => {
      if (!searchWrapRef.current) return;
      if (!searchWrapRef.current.contains(e.target as Node)) {
        setSearchOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, [showGlobalSearch]);

  useEffect(() => {
    if (!showGlobalSearch || !searchOpen) return;

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setSearchOpen(false);
        setFocusedRowIndex(-1);
        return;
      }

      if (!flattenedRows.length) return;

      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setFocusedRowIndex((prev) => {
          if (prev < 0) return 0;
          return Math.min(prev + 1, flattenedRows.length - 1);
        });
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setFocusedRowIndex((prev) => {
          if (prev <= 0) return 0;
          return prev - 1;
        });
      } else if (e.key === 'Enter') {
        if (focusedRowIndex >= 0 && focusedRowIndex < flattenedRows.length) {
          e.preventDefault();
          const target = flattenedRows[focusedRowIndex];
          setSearchOpen(false);
          setFocusedRowIndex(-1);
          navigate(target.href);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [showGlobalSearch, searchOpen, flattenedRows, focusedRowIndex, navigate]);

  useEffect(() => {
    if (!showGlobalSearch) return;

    const q = searchQuery.trim();
    if (!q) {
      setSearchResults(null);
      setSearchError(null);
      setSearchLoading(false);
      setSearchOpen(false);
      return;
    }

    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current);
    }
    setSearchLoading(true);
    setSearchOpen(true);
    setFocusedRowIndex(-1);

    debounceTimerRef.current = window.setTimeout(async () => {
      try {
        const results = await searchAdmin(q);
        setSearchResults(results);
        setSearchError(null);
      } catch (err: any) {
        setSearchResults(null);
        setSearchError(err?.response?.data?.message || err?.message || 'Search failed');
      } finally {
        setSearchLoading(false);
        if (debounceTimerRef.current !== null) {
          window.clearTimeout(debounceTimerRef.current);
          debounceTimerRef.current = null;
        }
      }
    }, 300);

    return () => {
      if (debounceTimerRef.current !== null) {
        window.clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }
    };
  }, [showGlobalSearch, searchQuery]);

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    onGlobalSearch?.(searchQuery.trim());
  };

  const clearSearch = () => {
    setSearchQuery('');
    setSearchResults(null);
    setSearchError(null);
    setSearchOpen(false);
    setFocusedRowIndex(-1);
  };

  const renderSidebar = (isCollapsed: boolean, onItemClick?: () => void) => (
    <aside className="flex h-full w-full flex-col bg-surface">
      <div
        className={cn(
          'flex h-[var(--header-h)] shrink-0 items-center border-b border-line-200',
          isCollapsed ? 'justify-center px-0' : 'gap-3 px-4',
        )}
      >
        <span className={cn('flex h-9 w-9 shrink-0 items-center justify-center rounded-control', accent.softBg)}>
          <BrandIcon className={cn('h-5 w-5', accent.text)} aria-hidden="true" />
        </span>
        {!isCollapsed && (
          <div className="min-w-0 flex-1">
            <div className="truncate text-card-title text-ink-900">{brand}</div>
            <div className={cn('truncate text-badge uppercase tracking-wider', accent.text)}>
              {ROLE_LABEL[role]}
            </div>
          </div>
        )}
      </div>

      <nav
        className="flex-1 space-y-0.5 overflow-y-auto px-3 py-3"
        aria-label={`${ROLE_LABEL[role]} navigation`}
      >
        {visibleNavGroups.length === 0 ? (
          <div className="pt-2">
            <div
              role="alert"
              className="rounded-card border border-warning-line bg-warning-soft px-3 py-3 text-body-sm text-warning"
            >
              <div className="font-semibold">No menu items available</div>
              {!isCollapsed && (
                <p className="mt-1 text-helper leading-relaxed">
                  No menu items available for your role. Contact an administrator to request additional
                  permissions.
                </p>
              )}
            </div>
          </div>
        ) : (
          visibleNavGroups.map((group, gi) => (
            <div key={gi}>
              {group.title && !isCollapsed && (
                <div className="flex items-center gap-2 px-3 pb-1.5 pt-4">
                  {group.headingIcon && <group.headingIcon className="h-3.5 w-3.5 text-ink-400" aria-hidden="true" />}
                  <span className="text-badge uppercase tracking-wider text-ink-400">{group.title}</span>
                </div>
              )}
              {isCollapsed && gi > 0 && <div className="mx-2 my-2 border-t border-line-100" aria-hidden="true" />}
              <div className="space-y-0.5">
                {group.visibleItems.map((item, ii) => (
                  <NavItemRow
                    key={`${gi}-${ii}`}
                    item={item}
                    role={role}
                    activePath={activePath}
                    collapsed={isCollapsed}
                    onItemClick={onItemClick}
                  />
                ))}
              </div>
            </div>
          ))
        )}
      </nav>

      <div className="shrink-0 space-y-0.5 border-t border-line-200 px-3 py-3">
        <NavItemRow
          item={logoutItem}
          role={role}
          activePath={activePath}
          collapsed={isCollapsed}
          onItemClick={onItemClick}
        />
        <button
          type="button"
          onClick={() => setCollapsed((v) => !v)}
          className={cn(
            'group hidden h-9 w-full items-center rounded-control text-body-sm font-medium text-ink-500',
            'transition-colors duration-[var(--dur-micro)] ease-standard hover:bg-surface-muted hover:text-ink-900 md:flex',
            isCollapsed ? 'justify-center px-0' : 'gap-3 px-3',
          )}
          aria-label={isCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          title={isCollapsed ? 'Expand sidebar' : undefined}
        >
          {isCollapsed ? (
            <PanelLeftOpen className="h-[18px] w-[18px] shrink-0" aria-hidden="true" />
          ) : (
            <>
              <PanelLeftClose className="h-[18px] w-[18px] shrink-0 text-ink-400 group-hover:text-ink-600" aria-hidden="true" />
              <span>Collapse</span>
            </>
          )}
        </button>
      </div>
    </aside>
  );

  const hasAnyResults = searchResults && (
    searchResults.students.length > 0 ||
    searchResults.payments.length > 0 ||
    searchResults.receipts.length > 0
  );

  return (
    <div className="flex h-screen overflow-hidden bg-page">
      <div
        className="hidden shrink-0 border-r border-line-200 md:block"
        style={{
          width: collapsed ? 'var(--sidebar-w-collapsed)' : 'var(--sidebar-w)',
          transition: 'width var(--dur-sidebar) var(--ease-emphasized)',
        }}
      >
        {renderSidebar(collapsed)}
      </div>

      {drawerOpen && (
        <div className="fixed inset-0 md:hidden" style={{ zIndex: 'var(--z-drawer)' }}>
          <div
            className="ds-fade-in absolute inset-0 bg-ink-900/40"
            onClick={() => setDrawerOpen(false)}
            aria-hidden="true"
          />
          <div
            ref={drawerPanelRef}
            role="dialog"
            aria-modal="true"
            aria-label={`${ROLE_LABEL[role]} navigation`}
            className="ds-slide-in-left absolute left-0 top-0 h-full shadow-drawer"
            style={{ width: 'min(86vw, var(--sidebar-w))' }}
          >
            {renderSidebar(false, () => setDrawerOpen(false))}
          </div>
        </div>
      )}

      <div className="flex h-screen min-w-0 flex-1 flex-col overflow-hidden">
        <header
          className="sticky top-0 flex h-[var(--header-h)] shrink-0 items-center gap-3 border-b border-line-200 bg-surface px-3 sm:px-4"
          style={{ zIndex: 'var(--z-header)' }}
        >
          <button
            type="button"
            onClick={() => setDrawerOpen(true)}
            className="inline-flex h-9 w-9 items-center justify-center rounded-control text-ink-600 transition-colors duration-[var(--dur-micro)] hover:bg-surface-muted md:hidden"
            aria-label="Open menu"
          >
            <Menu className="h-5 w-5" aria-hidden="true" />
          </button>

          {showGlobalSearch && (
            <div
              ref={searchWrapRef}
              className={cn('relative mx-auto w-full max-w-xl flex-1', !mobileSearchOpen && 'hidden sm:block')}
            >
              <form onSubmit={handleSearchSubmit}>
                <div className="relative">
                  <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-400" aria-hidden="true" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    onFocus={() => {
                      if (searchQuery.trim() && (searchResults || searchError)) {
                        setSearchOpen(true);
                      }
                    }}
                    placeholder={i18n.sidebar.searchPlaceholder}
                    className="h-9 w-full rounded-control border border-line-200 bg-surface-muted pl-9 pr-9 text-body text-ink-900 placeholder-ink-400 transition-colors duration-[var(--dur-micro)] focus:border-brand-400 focus:bg-surface focus:outline-none"
                    aria-expanded={searchOpen}
                    aria-haspopup="listbox"
                    aria-controls="global-search-dropdown"
                    autoComplete="off"
                  />
                  {searchQuery && (
                    <button
                      type="button"
                      onClick={clearSearch}
                      className="absolute right-2 top-1/2 inline-flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-control text-ink-400 hover:bg-line-100"
                      aria-label="Clear search"
                    >
                      <X className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  )}
                </div>
              </form>

              {searchOpen && (
                <div
                  id="global-search-dropdown"
                  role="listbox"
                  className="ds-slide-down absolute left-0 right-0 top-full mt-2 max-h-[70vh] overflow-y-auto rounded-card border border-line-200 bg-surface shadow-dropdown"
                  style={{ zIndex: 'var(--z-drawer)' }}
                >
                  {searchLoading && (
                    <div className="flex items-center justify-center gap-2 px-4 py-6 text-body-sm text-ink-500">
                      <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                      Searching…
                    </div>
                  )}

                  {!searchLoading && searchError && (
                    <div className="px-4 py-6 text-center text-body-sm text-danger">{searchError}</div>
                  )}

                  {!searchLoading && !searchError && !hasAnyResults && (
                    <div className="px-4 py-8 text-center">
                      <p className="text-body-sm text-ink-600">No results for "{searchQuery.trim()}".</p>
                      <p className="mt-1 text-helper text-ink-400">
                        Try a matric number, email, student name, payment reference, or receipt number.
                      </p>
                    </div>
                  )}

                  {!searchLoading && !searchError && hasAnyResults && searchResults && (
                    <div className="py-1.5">
                      {searchResults.students.length > 0 && (
                        <div className="bg-surface-muted px-3 py-1.5 text-badge uppercase tracking-wider text-ink-400">
                          Students
                        </div>
                      )}
                      {searchResults.students.map((student, si) => {
                        const name = getStudentName(student);
                        const firstActionIdx = flattenedRows.findIndex(
                          (r) => r.kind === 'student-action' && r.studentIndex === si && r.indexInGroup === 0
                        );
                        return (
                          <div
                            key={`s-${student.id}`}
                            className={cn('px-3 py-2.5', firstActionIdx === focusedRowIndex && 'bg-surface-muted')}
                          >
                            <div className="flex min-w-0 items-start justify-between gap-3">
                              <div className="min-w-0 flex-1">
                                <div className="truncate text-body-sm font-medium text-ink-900">{name}</div>
                                <div className="mt-0.5 truncate text-helper text-ink-500">
                                  {student.matricNumber && <span className="font-mono">{student.matricNumber}</span>}
                                  {student.matricNumber && student.email && (
                                    <span className="mx-1.5 text-line-300">·</span>
                                  )}
                                  {student.email && <span>{student.email}</span>}
                                </div>
                              </div>
                              <div className="shrink-0 text-right">
                                <div className="text-helper text-ink-400">Total Paid</div>
                                <div className="text-body-sm font-semibold text-success">
                                  {formatNGN(student.totalPaid || 0)}
                                </div>
                              </div>
                            </div>
                            <div className="mt-2 flex flex-wrap gap-1">
                              {STUDENT_ACTIONS.map((a, ai) => {
                                const flatIdx = flattenedRows.findIndex(
                                  (r) => r.kind === 'student-action' && r.studentIndex === si && r.indexInGroup === ai
                                );
                                const isFocused = flatIdx === focusedRowIndex;
                                const actionHref = `/admin/students/${student.id}${a.suffix}`;
                                return (
                                  <Link
                                    key={a.key}
                                    to={actionHref}
                                    onClick={() => {
                                      setSearchOpen(false);
                                      setFocusedRowIndex(-1);
                                    }}
                                    onMouseEnter={() => setFocusedRowIndex(flatIdx)}
                                    className={cn(
                                      'inline-flex h-7 items-center gap-1.5 rounded-control border px-2 text-helper font-medium transition-colors duration-[var(--dur-micro)]',
                                      isFocused
                                        ? 'border-brand-500 bg-brand-500 text-white'
                                        : 'border-line-200 bg-surface text-ink-700 hover:border-line-300 hover:bg-surface-muted',
                                    )}
                                    title={`${a.label} for ${name}`}
                                  >
                                    <a.Icon className="h-3.5 w-3.5" aria-hidden="true" />
                                    {a.label}
                                  </Link>
                                );
                              })}
                            </div>
                          </div>
                        );
                      })}

                      {searchResults.payments.length > 0 && (
                        <>
                          <div className="bg-surface-muted px-3 py-1.5 text-badge uppercase tracking-wider text-ink-400">
                            Payments
                          </div>
                          {searchResults.payments.map((p, i) => {
                            const flatIdx = flattenedRows.findIndex(
                              (r) => r.kind === 'payment' && r.indexInGroup === i
                            );
                            const isFocused = flatIdx === focusedRowIndex;
                            return (
                              <Link
                                key={`p-${p.id}`}
                                to={p.studentId ? `/admin/students/${p.studentId}/payments` : '/admin/payments'}
                                onClick={() => {
                                  setSearchOpen(false);
                                  setFocusedRowIndex(-1);
                                }}
                                onMouseEnter={() => setFocusedRowIndex(flatIdx)}
                                className={cn('block px-3 py-2', isFocused && 'bg-surface-muted')}
                              >
                                <div className="flex min-w-0 items-center justify-between gap-3">
                                  <div className="min-w-0 flex-1">
                                    <div className="truncate font-mono text-body-sm text-ink-900">{p.reference}</div>
                                    {p.studentName && (
                                      <div className="mt-0.5 truncate text-helper text-ink-500">{p.studentName}</div>
                                    )}
                                  </div>
                                  <div className="shrink-0 text-right">
                                    <div className="text-body-sm font-semibold text-ink-900">{formatNGN(p.amount)}</div>
                                    <div
                                      className={cn(
                                        'text-helper font-medium',
                                        p.status === 'SUCCESS'
                                          ? 'text-success'
                                          : p.status === 'PENDING'
                                          ? 'text-warning'
                                          : p.status === 'FAILED'
                                          ? 'text-danger'
                                          : 'text-ink-500',
                                      )}
                                    >
                                      {p.status}
                                    </div>
                                  </div>
                                </div>
                              </Link>
                            );
                          })}
                        </>
                      )}

                      {searchResults.receipts.length > 0 && (
                        <>
                          <div className="bg-surface-muted px-3 py-1.5 text-badge uppercase tracking-wider text-ink-400">
                            Receipts
                          </div>
                          {searchResults.receipts.map((r, i) => {
                            const flatIdx = flattenedRows.findIndex(
                              (rr) => rr.kind === 'receipt' && rr.indexInGroup === i
                            );
                            const isFocused = flatIdx === focusedRowIndex;
                            return (
                              <Link
                                key={`r-${r.id}`}
                                to={r.studentId ? `/admin/students/${r.studentId}/receipts` : '/admin/receipts'}
                                onClick={() => {
                                  setSearchOpen(false);
                                  setFocusedRowIndex(-1);
                                }}
                                onMouseEnter={() => setFocusedRowIndex(flatIdx)}
                                className={cn('block px-3 py-2', isFocused && 'bg-surface-muted')}
                              >
                                <div className="flex min-w-0 items-center justify-between gap-3">
                                  <div className="min-w-0 flex-1">
                                    <div className="truncate font-mono text-body-sm text-ink-900">{r.receiptNumber}</div>
                                    {r.studentName && (
                                      <div className="mt-0.5 truncate text-helper text-ink-500">{r.studentName}</div>
                                    )}
                                  </div>
                                  <div className="shrink-0 text-right text-body-sm font-semibold text-ink-900">
                                    {formatNGN(r.amount)}
                                  </div>
                                </div>
                              </Link>
                            );
                          })}
                        </>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* §7 — portal context replaces the full-width search on narrow
              screens while the search is collapsed, keeping header identity
              without a field that consumes the whole width. */}
          {showGlobalSearch && !mobileSearchOpen && (
            <div className="flex flex-1 items-center justify-center gap-2 sm:hidden">
              <span className={cn('flex h-7 w-7 shrink-0 items-center justify-center rounded-control', accent.softBg)}>
                <BrandIcon className={cn('h-4 w-4', accent.text)} aria-hidden="true" />
              </span>
              <span className="truncate text-body-sm font-medium text-ink-700">{brand}</span>
            </div>
          )}

          {!showGlobalSearch && <div className="flex-1" />}

          <div className="flex shrink-0 items-center gap-1.5">
            {showGlobalSearch && (
              <button
                type="button"
                onClick={() => setMobileSearchOpen((v) => !v)}
                className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-control text-ink-600 transition-colors duration-[var(--dur-micro)] hover:bg-surface-muted sm:hidden"
                aria-label={mobileSearchOpen ? 'Close search' : 'Search'}
                aria-expanded={mobileSearchOpen}
              >
                {mobileSearchOpen ? <X className="h-5 w-5" aria-hidden="true" /> : <Search className="h-5 w-5" aria-hidden="true" />}
              </button>
            )}
            <Link
              to={profilePath}
              className="hidden items-center gap-2 rounded-control px-2 py-1 transition-colors duration-[var(--dur-micro)] hover:bg-surface-muted sm:flex"
              aria-label="Open my profile"
              title="My Profile"
            >
              <UserCircle2 className="h-[18px] w-[18px] text-ink-400" aria-hidden="true" />
              <div className="flex min-w-0 flex-col leading-tight">
                <span className="max-w-[10rem] truncate text-body-sm font-medium text-ink-700">{userText}</span>
                {userEmail && <span className="max-w-[10rem] truncate text-helper text-ink-400">{userEmail}</span>}
              </div>
            </Link>
            <span className="hidden h-6 w-px bg-line-200 sm:block" aria-hidden="true" />
            {/* §8 — logout is de-emphasised to an icon (labelled for a11y) so it
                no longer competes with the page's primary actions. It remains
                available from the navigation drawer on every viewport. */}
            <button
              type="button"
              onClick={onLogout}
              className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-control text-ink-500 transition-colors duration-[var(--dur-micro)] hover:bg-danger-soft hover:text-danger"
              aria-label={i18n.sidebar.logout}
              title={i18n.sidebar.logout}
            >
              <LogOut className="h-[18px] w-[18px]" aria-hidden="true" />
            </button>
          </div>
        </header>

        <main className="flex-1 overflow-y-auto">
          <div className="mx-auto w-full px-4 py-5 sm:px-6 sm:py-6 lg:px-8" style={{ maxWidth: 'var(--container-max)' }}>
            {children}
          </div>
        </main>
      </div>
    </div>
  );
};

export default PortalShell;
