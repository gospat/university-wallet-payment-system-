import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Download,
  Filter,
  Info,
  RefreshCw,
  Search,
  X,
} from 'lucide-react';
import PortalShell from '../../components/PortalShell';
import { useAuth } from '../../context/AuthContext';
import { auditApi, AuditLog, AuditLogFilters } from '../../services/audit';
import i18n from '../../i18n/en';
import { useLocation } from 'react-router-dom';
import { navCounters, NavCounters } from '../../services/api';
import type { Role } from '../../config/session';
import {
  Badge,
  Button,
  Card,
  CardBody,
  Drawer,
  EmptyState,
  ErrorState,
  Field,
  Input,
  PageHeader,
  Select,
  Table,
  TableSkeleton,
  TableWrap,
  TBody,
  TD,
  TH,
  THead,
  TR,
} from '../../components/ui';
import type { BadgeTone } from '../../components/ui';

const fmtDateTime = (s?: string | null) =>
  s
    ? new Date(s).toLocaleString('en-NG', {
        day: '2-digit',
        month: 'short',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      })
    : '—';

const DEFAULT_PAGE_SIZE = 25;

const ENTITY_OPTIONS = [
  'USER', 'WALLET', 'TRANSACTION', 'INVOICE', 'RECEIPT',
  'FEE', 'FEE_CATEGORY', 'FEE_ASSIGNMENT', 'REFUND', 'STUDENT_IMPORT',
  'WEBHOOK_EVENT', 'GENERAL_LEDGER', 'WALLET_LEDGER',
];
const ACTION_OPTIONS = [
  'CREATE', 'UPDATE', 'DELETE', 'LOGIN', 'LOGOUT', 'DEPOSIT',
  'WITHDRAWAL', 'TRANSFER', 'FEE_PAYMENT', 'REFUND', 'APPROVE', 'REJECT',
  'IMPORT', 'VOID', 'VERIFY',
];

const roleTone = (role?: string): BadgeTone =>
  role === 'ADMIN'
    ? 'brand'
    : role === 'BURSARY'
    ? 'success'
    : role === 'STUDENT'
    ? 'info'
    : 'neutral';

const actionTone = (action?: string): BadgeTone => {
  const a = (action ?? '').toUpperCase();
  if (['DELETE', 'VOID', 'REJECT'].includes(a)) return 'danger';
  if (['CREATE', 'APPROVE', 'VERIFY'].includes(a)) return 'success';
  if (
    ['UPDATE', 'IMPORT', 'DEPOSIT', 'WITHDRAWAL', 'TRANSFER', 'FEE_PAYMENT', 'REFUND'].includes(a)
  ) {
    return 'info';
  }
  return 'neutral';
};

const AdminAuditLogs: React.FC = () => {
  const { user, logout } = useAuth();
  const location = useLocation();
  const [loading, setLoading] = useState(false);
  const [items, setItems] = useState<AuditLog[]>([]);
  const [page, setPage] = useState(1);
  const [limit, setLimit] = useState<number>(DEFAULT_PAGE_SIZE);
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [filters, setFilters] = useState<AuditLogFilters>({
    action: '',
    entity: '',
    entityId: undefined,
    userId: undefined,
    dateFrom: '',
    dateTo: '',
  });
  const [detail, setDetail] = useState<AuditLog | null>(null);
  const [navCounts, setNavCounts] = useState<NavCounters>({});

  const fullName = `${user?.firstName ?? ''} ${user?.lastName ?? ''}`.trim();

  const doSearch = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const payload: AuditLogFilters = { page, limit };
      if (filters.action) payload.action = filters.action;
      if (filters.entity) payload.entity = filters.entity;
      if (filters.entityId) payload.entityId = Number(filters.entityId);
      if (filters.userId) payload.userId = Number(filters.userId);
      if (filters.dateFrom) payload.dateFrom = filters.dateFrom;
      if (filters.dateTo) payload.dateTo = filters.dateTo;
      const res = await auditApi.list(payload);
      setItems(res.items || []);
      setTotal(res.pagination?.total ?? 0);
      setTotalPages(res.pagination?.totalPages ?? 1);
    } catch (err: any) {
      setError(err?.response?.data?.message || err?.message || 'Failed to load audit log');
      setItems([]);
    } finally {
      setLoading(false);
    }
  }, [page, limit, filters]);

  useEffect(() => { doSearch(); }, [doSearch]);

  useEffect(() => {
    navCounters().then(setNavCounts);
  }, []);

  const reset = () => {
    setFilters({ action: '', entity: '', entityId: undefined, userId: undefined, dateFrom: '', dateTo: '' });
    setSearch('');
    setPage(1);
  };

  const visible = useMemo(() => {
    if (!search.trim()) return items;
    const needle = search.trim().toLowerCase();
    return items.filter((l) =>
      (l.summary || '').toLowerCase().includes(needle) ||
      (l.action || '').toLowerCase().includes(needle) ||
      (l.entity || '').toLowerCase().includes(needle) ||
      (l.user?.email || '').toLowerCase().includes(needle) ||
      (l.user?.firstName || '').toLowerCase().includes(needle) ||
      (l.user?.lastName || '').toLowerCase().includes(needle) ||
      String(l.entityId ?? '').includes(needle)
    );
  }, [items, search]);

  const activeFilterChips = useMemo(() => {
    const chips: { key: keyof AuditLogFilters; label: string; value: string }[] = [];
    if (filters.action) chips.push({ key: 'action', label: 'Action', value: filters.action });
    if (filters.entity) chips.push({ key: 'entity', label: 'Entity', value: filters.entity });
    if (filters.entityId != null) chips.push({ key: 'entityId', label: 'Entity ID', value: String(filters.entityId) });
    if (filters.userId != null) chips.push({ key: 'userId', label: 'Actor', value: `#${filters.userId}` });
    if (filters.dateFrom) chips.push({ key: 'dateFrom', label: 'From', value: filters.dateFrom });
    if (filters.dateTo) chips.push({ key: 'dateTo', label: 'To', value: filters.dateTo });
    return chips;
  }, [filters]);
  const activeFilterCount = activeFilterChips.length;

  const removeFilter = (key: keyof AuditLogFilters) => {
    setPage(1);
    setFilters((f) => ({ ...f, [key]: key === 'entityId' || key === 'userId' ? undefined : '' }));
  };

  const effectiveRole: Role = user?.role === 'BURSARY' ? 'BURSARY' : 'ADMIN';

  // The advanced filter controls, rendered identically on desktop and in the
  // mobile/tablet drawer. A per-instance id prefix keeps label associations
  // unique when both surfaces exist in the DOM.
  const renderAdvancedFilters = (idPrefix: string) => (
    <>
      <Field label="Action" htmlFor={`${idPrefix}-action`}>
        <Select
          id={`${idPrefix}-action`}
          value={filters.action || ''}
          onChange={(e) => { setPage(1); setFilters((f) => ({ ...f, action: e.target.value })); }}
        >
          <option value="">All actions</option>
          {ACTION_OPTIONS.map((a) => <option key={a} value={a}>{a}</option>)}
        </Select>
      </Field>
      <Field label="Entity" htmlFor={`${idPrefix}-entity`}>
        <Select
          id={`${idPrefix}-entity`}
          value={filters.entity || ''}
          onChange={(e) => { setPage(1); setFilters((f) => ({ ...f, entity: e.target.value })); }}
        >
          <option value="">All entities</option>
          {ENTITY_OPTIONS.map((e) => <option key={e} value={e}>{e}</option>)}
        </Select>
      </Field>
      <Field label="Entity ID" htmlFor={`${idPrefix}-entity-id`}>
        <Input
          id={`${idPrefix}-entity-id`}
          type="number"
          placeholder="e.g. 42"
          value={(filters.entityId as any) ?? ''}
          onChange={(e) => { setPage(1); setFilters((f) => ({ ...f, entityId: e.target.value ? Number(e.target.value) : undefined })); }}
        />
      </Field>
      <Field label="Actor User ID" htmlFor={`${idPrefix}-user-id`}>
        <Input
          id={`${idPrefix}-user-id`}
          type="number"
          placeholder="e.g. 3"
          value={(filters.userId as any) ?? ''}
          onChange={(e) => { setPage(1); setFilters((f) => ({ ...f, userId: e.target.value ? Number(e.target.value) : undefined })); }}
        />
      </Field>
      <Field label="From" htmlFor={`${idPrefix}-from`}>
        <Input
          id={`${idPrefix}-from`}
          type="date"
          value={filters.dateFrom || ''}
          onChange={(e) => { setPage(1); setFilters((f) => ({ ...f, dateFrom: e.target.value })); }}
        />
      </Field>
      <Field label="To" htmlFor={`${idPrefix}-to`}>
        <Input
          id={`${idPrefix}-to`}
          type="date"
          value={filters.dateTo || ''}
          onChange={(e) => { setPage(1); setFilters((f) => ({ ...f, dateTo: e.target.value })); }}
        />
      </Field>
      <Field label="Per page" htmlFor={`${idPrefix}-limit`}>
        <Select
          id={`${idPrefix}-limit`}
          value={limit}
          onChange={(e) => { setPage(1); setLimit(Number(e.target.value)); }}
        >
          <option value={10}>10</option>
          <option value={25}>25</option>
          <option value={50}>50</option>
          <option value={100}>100</option>
        </Select>
      </Field>
    </>
  );

  return (
    <PortalShell
      role={effectiveRole}
      activePath={location.pathname}
      brand={effectiveRole === 'BURSARY' ? i18n.portals.bursary.dashboardBrand : i18n.portals.admin.dashboardBrand}
      userText={fullName || (effectiveRole === 'BURSARY' ? i18n.portals.bursary.dashboardBrand : i18n.portals.admin.dashboardGreeting(''))}
      userEmail={user?.email ?? undefined}
      onLogout={logout}
      userPermissions={(user?.permissions as string[]) ?? []}
      showGlobalSearch
      navCounters={navCounts}
    >
      <div className="w-full space-y-6">
        <PageHeader
          title="Audit Logs"
          description="Immutable record of every actor, action, entity and payload change across the platform."
          actions={
            <>
              <Button
                variant="secondary"
                leadingIcon={<Download className="h-4 w-4" aria-hidden="true" />}
                onClick={() => {
                  void auditApi
                    .exportDownload(filters)
                    .catch((err: any) => setError(err?.message || 'Failed to export audit logs'));
                }}
              >
                CSV export
              </Button>
              <Button
                variant="secondary"
                leadingIcon={<RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />}
                onClick={doSearch}
                disabled={loading}
              >
                Refresh
              </Button>
            </>
          }
        />

        {/* Toolbar — mobile-first: search → compact filter control → advanced
            filters (desktop) → active chips. */}
        <Card>
          <CardBody className="space-y-3">
            <Field label="Search" htmlFor="al-search">
              <Input
                id="al-search"
                type="search"
                leadingIcon={<Search className="h-4 w-4" aria-hidden="true" />}
                placeholder="Search summary, action, actor, entity…"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </Field>

            {/* Compact controls — mobile / tablet only. */}
            <div className="flex items-center gap-2 lg:hidden">
              <Button
                variant="secondary"
                leadingIcon={<Filter className="h-4 w-4" aria-hidden="true" />}
                onClick={() => setFiltersOpen(true)}
              >
                Filters{activeFilterCount > 0 ? ` (${activeFilterCount})` : ''}
              </Button>
            </div>

            {/* Advanced filters — desktop only (semantics unchanged). */}
            <div className="hidden grid-cols-1 gap-4 sm:grid-cols-2 md:grid-cols-3 lg:grid lg:grid-cols-4">
              {renderAdvancedFilters('al-desktop')}
            </div>

            {/* Removable active-filter chips */}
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
                      aria-label={`Remove filter: ${c.label}`}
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
                  onClick={reset}
                >
                  Clear all
                </button>
              </div>
            )}
          </CardBody>
        </Card>

        {/* Results — mobile cards, column-reduced table at ≥md. */}
        {loading && items.length === 0 ? (
          <TableWrap>
            <TableSkeleton rows={6} cols={6} />
          </TableWrap>
        ) : error ? (
          <TableWrap>
            <ErrorState
              title="Could not load audit logs"
              description="Something went wrong while retrieving the audit trail. Please retry."
              action={<Button variant="secondary" onClick={doSearch}>Retry</Button>}
            />
          </TableWrap>
        ) : visible.length === 0 ? (
          <TableWrap>
            <EmptyState
              icon={<Info className="h-6 w-6" aria-hidden="true" />}
              title="No audit records"
              description="No audit records match your current filters."
              action={
                activeFilterCount > 0 || search.trim() ? (
                  <Button variant="secondary" onClick={reset}>Clear filters</Button>
                ) : undefined
              }
            />
          </TableWrap>
        ) : (
          <>
            {/* Mobile result cards */}
            <div className="space-y-3 md:hidden">
              {visible.map((l) => (
                <Card key={l.id}>
                  <CardBody className="space-y-2">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="text-caption text-ink-500">{fmtDateTime(l.createdAt)}</div>
                        <div className="mt-1 truncate font-medium text-ink-900">
                          {l.user ? `${l.user.firstName || ''} ${l.user.lastName || ''}`.trim() || l.user.email : `User #${l.userId}`}
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-2">
                          <Badge tone={roleTone(l.user?.role)}>{l.user?.role || 'UNKNOWN'}</Badge>
                          <span className="truncate text-caption text-ink-400">{l.user?.email || `#${l.userId}`}</span>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => setDetail(l)}
                        aria-label="View audit details"
                        className="shrink-0 rounded-control p-2 text-ink-500 transition-colors duration-[var(--dur-micro)] hover:bg-line-100 hover:text-ink-700"
                      >
                        <Info className="h-4 w-4" aria-hidden="true" />
                      </button>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge tone={actionTone(l.action)}>{l.action}</Badge>
                      <span className="text-body-sm text-ink-700">
                        {l.entity}{l.entityId != null ? ` #${l.entityId}` : ''}
                      </span>
                    </div>
                    <p className="break-words text-body-sm text-ink-600">{l.summary || '—'}</p>
                    <div className="text-caption text-ink-400">IP: {l.ipAddress || '—'}</div>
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
                      <TH>Time</TH>
                      <TH>Actor</TH>
                      <TH>Action</TH>
                      <TH className="hidden lg:table-cell">Entity</TH>
                      <TH className="hidden lg:table-cell">Summary</TH>
                      <TH className="hidden lg:table-cell">IP</TH>
                      <TH className="w-16"><span className="sr-only">Details</span></TH>
                    </tr>
                  </THead>
                  <TBody>
                    {visible.map((l) => (
                      <TR key={l.id}>
                        <TD className="whitespace-nowrap text-caption text-ink-500">{fmtDateTime(l.createdAt)}</TD>
                        <TD>
                          <div className="flex items-center gap-2">
                            <div className="flex h-8 w-8 items-center justify-center rounded-full bg-line-100 text-badge font-bold text-ink-600">
                              {l.user?.firstName?.[0] || '?'}{l.user?.lastName?.[0] || ''}
                            </div>
                            <div className="min-w-0">
                              <div className="truncate text-body-sm text-ink-900">
                                {l.user ? `${l.user.firstName || ''} ${l.user.lastName || ''}`.trim() || l.user.email : `User #${l.userId}`}
                              </div>
                              <div className="flex items-center gap-1.5">
                                <Badge tone={roleTone(l.user?.role)}>{l.user?.role || 'UNKNOWN'}</Badge>
                                <span className="truncate text-caption text-ink-400">{l.user?.email || `#${l.userId}`}</span>
                              </div>
                            </div>
                          </div>
                        </TD>
                        <TD><Badge tone={actionTone(l.action)}>{l.action}</Badge></TD>
                        <TD className="hidden lg:table-cell">
                          <div className="text-body-sm text-ink-700">{l.entity}</div>
                          {l.entityId != null && <div className="text-caption text-ink-400">#{l.entityId}</div>}
                        </TD>
                        <TD className="hidden lg:table-cell">
                          <div className="max-w-lg truncate text-body-sm text-ink-700">{l.summary || '—'}</div>
                        </TD>
                        <TD className="hidden whitespace-nowrap text-caption text-ink-500 lg:table-cell">{l.ipAddress || '—'}</TD>
                        <TD className="whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() => setDetail(l)}
                            aria-label="View audit details"
                            title="View details / JSON diff"
                            className="inline-flex h-8 w-8 items-center justify-center rounded-control border border-line-200 text-ink-500 transition-colors duration-[var(--dur-micro)] hover:bg-surface-muted hover:text-ink-700"
                          >
                            <Info className="h-4 w-4" aria-hidden="true" />
                          </button>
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
        {!error && visible.length > 0 && (
          <div className="flex flex-col gap-4 px-1 py-1 text-body-sm text-ink-500 sm:flex-row sm:items-center sm:justify-between">
            <div>
              Page <span className="font-medium text-ink-900">{page}</span> of{' '}
              <span className="font-medium text-ink-900">{totalPages}</span> · {total} total
            </div>
            <div className="flex items-center gap-2">
              <Button
                size="sm"
                variant="secondary"
                leadingIcon={<ChevronLeft className="h-4 w-4" aria-hidden="true" />}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                disabled={page === 1 || loading}
              >
                Prev
              </Button>
              <Button
                size="sm"
                variant="secondary"
                trailingIcon={<ChevronRight className="h-4 w-4" aria-hidden="true" />}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                disabled={page >= totalPages || loading}
              >
                Next
              </Button>
            </div>
          </div>
        )}

        {/* Advanced filters — mobile / tablet drawer (same fields as desktop). */}
        <Drawer
          isOpen={filtersOpen}
          onClose={() => setFiltersOpen(false)}
          title="Filters"
          description="Narrow audit records by action, entity, actor or date range."
          side="right"
          size="md"
          footer={
            <>
              <Button variant="ghost" onClick={reset}>Clear all</Button>
              <Button onClick={() => setFiltersOpen(false)}>Apply</Button>
            </>
          }
        >
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            {renderAdvancedFilters('al-drawer')}
          </div>
        </Drawer>

        {/* Audit detail */}
        <Drawer
          isOpen={!!detail}
          onClose={() => setDetail(null)}
          title={detail ? `Audit #${detail.id} · ${detail.action} ${detail.entity}` : 'Audit Details'}
          side="right"
          size="lg"
          footer={<Button variant="secondary" onClick={() => setDetail(null)}>Close</Button>}
        >
          {detail && (
            <div className="space-y-5 text-body">
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <div className="mb-1 text-caption uppercase tracking-wide text-ink-500">Time</div>
                  <div className="text-ink-900">{fmtDateTime(detail.createdAt)}</div>
                </div>
                <div>
                  <div className="mb-1 text-caption uppercase tracking-wide text-ink-500">Actor</div>
                  <div className="text-ink-900">
                    {detail.user ? `${detail.user.firstName || ''} ${detail.user.lastName || ''}`.trim() : `User #${detail.userId}`}
                    <span className="ml-2"><Badge tone={roleTone(detail.user?.role)}>{detail.user?.role || ''}</Badge></span>
                  </div>
                  {detail.user?.email && <div className="text-caption text-ink-500">{detail.user.email}</div>}
                </div>
                <div>
                  <div className="mb-1 text-caption uppercase tracking-wide text-ink-500">Action / Entity</div>
                  <div className="text-ink-900">{detail.action} · {detail.entity}{detail.entityId != null ? ` #${detail.entityId}` : ''}</div>
                </div>
                <div>
                  <div className="mb-1 text-caption uppercase tracking-wide text-ink-500">Origin</div>
                  <div className="text-ink-900">{detail.ipAddress || '—'} <span className="text-caption text-ink-400">UA: {(detail.userAgent || '—').slice(0, 48)}</span></div>
                </div>
              </div>
              <div>
                <div className="mb-1 text-caption uppercase tracking-wide text-ink-500">Summary</div>
                <div className="whitespace-pre-wrap text-ink-900">{detail.summary || 'No summary recorded.'}</div>
              </div>
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                <div>
                  <div className="mb-1 flex items-center justify-between">
                    <div className="text-caption uppercase tracking-wide text-ink-500">Old value (before)</div>
                    <button
                      type="button"
                      onClick={() => navigator.clipboard?.writeText(JSON.stringify(detail.oldValue, null, 2))}
                      className="text-caption text-ink-500 transition-colors hover:text-ink-700"
                    >
                      Copy JSON
                    </button>
                  </div>
                  <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-control border border-danger-line bg-danger-soft p-3 font-mono text-caption leading-relaxed text-ink-700">
                    {detail.oldValue === null || detail.oldValue === undefined ? 'null' : JSON.stringify(detail.oldValue, null, 2)}
                  </pre>
                </div>
                <div>
                  <div className="mb-1 flex items-center justify-between">
                    <div className="text-caption uppercase tracking-wide text-ink-500">New value (after)</div>
                    <button
                      type="button"
                      onClick={() => navigator.clipboard?.writeText(JSON.stringify(detail.newValue, null, 2))}
                      className="text-caption text-ink-500 transition-colors hover:text-ink-700"
                    >
                      Copy JSON
                    </button>
                  </div>
                  <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-control border border-success-line bg-success-soft p-3 font-mono text-caption leading-relaxed text-ink-700">
                    {detail.newValue === null || detail.newValue === undefined ? 'null' : JSON.stringify(detail.newValue, null, 2)}
                  </pre>
                </div>
              </div>
            </div>
          )}
        </Drawer>
      </div>
    </PortalShell>
  );
};

export default AdminAuditLogs;
