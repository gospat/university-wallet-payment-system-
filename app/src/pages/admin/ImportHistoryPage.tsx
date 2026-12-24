import React, { useCallback, useEffect, useRef, useState } from "react";
import { RefreshCw, Download, Send, RotateCcw, ChevronLeft, ChevronRight, X } from "lucide-react";
import api, { downloadBlob, apiErrorMessage } from "../../services/api";
import {
  Alert,
  Button,
  Card,
  CardBody,
  CardHeader,
  CardTitle,
  EmptyState,
  Select,
  StatusBadge,
  Table,
  TableSkeleton,
  TableWrap,
  TBody,
  TD,
  TH,
  THead,
  TR,
} from "../../components/ui";

type RunStatus = "PENDING" | "PROCESSING" | "COMPLETED" | "FAILED";
type RowStatus = "PENDING" | "SUCCESS" | "FAILED" | "SKIPPED";

/** Server-derived recovery information. The UI renders the Retry action from
 *  this — it never guesses from `status` alone. The retry endpoint re-checks
 *  and remains authoritative. */
interface RunRecovery {
  retryable: boolean;
  reason:
    | "completed"
    | "processing"
    | "failed-with-pending-rows"
    | "failed-no-pending-rows"
    | "pending-queued"
    | "unknown";
  pendingRows: number;
}

interface ImportRun {
  id: number;
  uuid: string;
  fileName: string;
  filePath: string;
  status: RunStatus;
  strategy?: "SKIP" | "UPDATE";
  startedAt: string | null;
  finishedAt: string | null;
  totalRows: number | null;
  successCount: number;
  failCount: number;
  skippedCount: number;
  pendingRowCount?: number;
  recovery?: RunRecovery;
  _count?: { rows?: number };
}

interface ImportRow {
  id: number;
  importRunId: number;
  rowNumber: number;
  firstName: string;
  lastName: string;
  email: string;
  matricNumber: string;
  status: RowStatus;
  errorMessage: string | null;
  studentId: number | null;
  passwordSent: boolean;
}

interface Paged<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}

/**
 * Admin → Students: Import History.
 *
 *  1. Paginated list of background import runs (status + counters + timestamps).
 *  2. Open a run → paginated, status-filtered list of its rows.
 *  3. Download the run's credentials CSV (authenticated blob download).
 *  4. Per-row "Resend Credentials" which QUEUES an email server-side (202).
 *
 * Rendered inline from Students.tsx for `?view=history` (no PortalShell here).
 */
const ImportHistoryPage: React.FC = () => {
  const [runs, setRuns] = useState<ImportRun[]>([]);
  const [runsLoading, setRunsLoading] = useState(false);
  const [runsPage, setRunsPage] = useState(1);
  const [runsTotal, setRunsTotal] = useState(0);
  const runsPageSize = 20;

  const [activeRun, setActiveRun] = useState<ImportRun | null>(null);
  const [rows, setRows] = useState<ImportRow[]>([]);
  const [rowsLoading, setRowsLoading] = useState(false);
  const [rowsPage, setRowsPage] = useState(1);
  const [rowsTotal, setRowsTotal] = useState(0);
  const [rowsStatus, setRowsStatus] = useState<"" | RowStatus>("");
  const rowsPageSize = 50;

  const [alert, setAlert] = useState<{ kind: "info" | "success" | "warning" | "danger"; text: string } | null>(null);
  const [resendingId, setResendingId] = useState<number | null>(null);
  const [downloadingKey, setDownloadingKey] = useState<string | null>(null);
  const [retryingUuid, setRetryingUuid] = useState<string | null>(null);

  const loadRuns = useCallback(async () => {
    setRunsLoading(true);
    try {
      const res = await api.get<{ data: Paged<ImportRun> | ImportRun[] }>("/admin/students/imports", {
        params: { page: runsPage, pageSize: runsPageSize },
      });
      const payload = res.data?.data as Paged<ImportRun> | ImportRun[] | undefined;
      if (Array.isArray(payload)) {
        setRuns(payload);
        setRunsTotal(payload.length);
      } else {
        setRuns(payload?.items ?? []);
        setRunsTotal(Number(payload?.total) || 0);
      }
    } catch (e: unknown) {
      setAlert({ kind: "danger", text: apiErrorMessage(e, "Failed to load import runs.") });
    } finally {
      setRunsLoading(false);
    }
  }, [runsPage]);

  useEffect(() => {
    loadRuns();
  }, [loadRuns]);

  // Auto-refresh while any run is non-terminal (PENDING / PROCESSING) so the
  // administrator can observe FAILED → PENDING → PROCESSING → COMPLETED after a
  // Retry without a manual refresh.
  const hasInFlight = runs.some((r) => r.status === "PENDING" || r.status === "PROCESSING");
  const loadRunsRef = useRef(loadRuns);
  loadRunsRef.current = loadRuns;
  useEffect(() => {
    if (!hasInFlight) return;
    const id = window.setInterval(() => { void loadRunsRef.current(); }, 4000);
    return () => window.clearInterval(id);
  }, [hasInFlight]);

  const loadRows = useCallback(
    async (run: ImportRun, page = rowsPage, status = rowsStatus) => {
      setRowsLoading(true);
      try {
        const res = await api.get<{ data: Paged<ImportRow> | ImportRow[] }>(
          `/admin/students/imports/${run.uuid}/rows`,
          { params: { page, pageSize: rowsPageSize, status: status || undefined } },
        );
        const payload = res.data?.data as Paged<ImportRow> | ImportRow[] | undefined;
        if (Array.isArray(payload)) {
          setRows(payload);
          setRowsTotal(payload.length);
        } else {
          setRows(payload?.items ?? []);
          setRowsTotal(Number(payload?.total) || 0);
        }
      } catch (e: unknown) {
        setAlert({ kind: "danger", text: apiErrorMessage(e, "Failed to load rows.") });
      } finally {
        setRowsLoading(false);
      }
    },
    [rowsPage, rowsStatus],
  );

  const openRun = (run: ImportRun) => {
    setActiveRun(run);
    setRowsPage(1);
    setRowsStatus("");
    setRows([]);
    loadRows(run, 1, "");
  };

  const changeRowsPage = (p: number) => {
    setRowsPage(p);
    if (activeRun) loadRows(activeRun, p, rowsStatus);
  };

  const changeRowsStatus = (s: "" | RowStatus) => {
    setRowsStatus(s);
    setRowsPage(1);
    if (activeRun) loadRows(activeRun, 1, s);
  };

  const onResend = async (row: ImportRow) => {
    setResendingId(row.id);
    setAlert(null);
    try {
      const res = await api.post<{
        data: {
          deliveryLogId?: string | null;
          delivery?: "queued" | "inline" | "deduped" | "skipped";
          status?: string | null;
          queued?: boolean;
          sent?: boolean;
          message?: string;
        };
      }>(`/admin/students/imports/rows/${row.id}/resend-credentials`);
      const d = res.data?.data ?? {};
      // §14: reflect the SERVER's honest outcome. Only a provider-confirmed SENT
      // is presented as success; a queue hand-off is informational, and anything
      // else (inline fallback / deduped / unresolved) is a warning — never "sent".
      const kind: "success" | "info" | "warning" = d.sent ? "success" : d.queued ? "info" : "warning";
      setAlert({
        kind,
        text:
          d.message ??
          `Credential email request submitted for ${row.matricNumber || row.email}.`,
      });
    } catch (e: unknown) {
      setAlert({ kind: "danger", text: apiErrorMessage(e, "Resend failed.") });
    } finally {
      setResendingId(null);
    }
  };

  const downloadCredentials = async (run: ImportRun) => {
    setDownloadingKey(run.uuid);
    try {
      await downloadBlob(`/admin/students/imports/${run.uuid}/credentials.csv`, `credentials-${run.uuid}.csv`);
    } catch (e: unknown) {
      setAlert({ kind: "danger", text: apiErrorMessage(e, "Could not download credentials CSV.") });
    } finally {
      setDownloadingKey(null);
    }
  };

  /**
   * Retry (recover) an existing import. The server decides whether it is
   * eligible and inspects the queue authoritatively — the body is intentionally
   * EMPTY (the original strategy + credential-email preference are recovered
   * server-side; the browser may never reconfigure the import).
   */
  const onRetry = async (run: ImportRun) => {
    if (retryingUuid) return;
    setRetryingUuid(run.uuid);
    setAlert(null);
    try {
      const res = await api.post<{ data: { action?: string; accepted?: boolean; pendingRows?: number } }>(
        `/admin/students/imports/${run.uuid}/retry`,
      );
      const d = res.data?.data ?? {};
      if (d.action === "already-queued") {
        setAlert({ kind: "info", text: "This import is already queued — no duplicate job was created." });
      } else if (d.action === "already-processing") {
        setAlert({ kind: "info", text: "This import is already being processed." });
      } else {
        setAlert({
          kind: "success",
          text: `Retry accepted${
            typeof d.pendingRows === "number" ? ` — ${d.pendingRows} row(s) still to process` : ""
          }. The import runs in the background; this view refreshes automatically.`,
        });
      }
      // Refresh immediately so FAILED → PENDING is observable, then the
      // auto-refresh interval keeps polling until the run reaches a terminal
      // state (PENDING → PROCESSING → COMPLETED).
      await loadRuns();
      if (activeRun?.uuid === run.uuid) await loadRows(run, rowsPage, rowsStatus);
    } catch (e: unknown) {
      setAlert({ kind: "danger", text: apiErrorMessage(e, "Retry failed.") });
      await loadRuns();
    } finally {
      setRetryingUuid(null);
    }
  };

  const runsTotalPages = Math.max(1, Math.ceil(runsTotal / runsPageSize));
  const rowsTotalPages = Math.max(1, Math.ceil(rowsTotal / rowsPageSize));

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div className="space-y-1">
          <h2 className="text-section text-ink-900">Import History</h2>
          <p className="max-w-2xl text-body-sm text-ink-500">
            Open a run to inspect its rows, resend credentials, or download the credentials CSV. Failed
            imports with rows still pending can be recovered with Retry Import.
          </p>
        </div>
        <Button
          variant="secondary"
          leadingIcon={<RefreshCw className={`h-4 w-4 ${runsLoading ? "animate-spin" : ""}`} aria-hidden="true" />}
          onClick={() => { loadRuns(); if (activeRun) loadRows(activeRun, rowsPage, rowsStatus); }}
          disabled={runsLoading}
        >
          Refresh
        </Button>
      </div>

      {alert && (
        <Alert
          tone={alert.kind}
          action={
            <button
              type="button"
              aria-label="Dismiss"
              className="rounded-control p-1 opacity-70 transition-opacity hover:opacity-100"
              onClick={() => setAlert(null)}
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          }
        >
          <span className="whitespace-pre-wrap break-words">{alert.text}</span>
        </Alert>
      )}

      {/* Import runs */}
      <Card>
        <CardHeader>
          <CardTitle>Import Runs</CardTitle>
        </CardHeader>
        {runsLoading && runs.length === 0 ? (
          <TableSkeleton rows={5} cols={6} />
        ) : runs.length === 0 ? (
          <EmptyState
            title="No import runs yet"
            description="Bulk student imports will appear here once they are started."
          />
        ) : (
          <>
            {/* Mobile cards */}
            <div className="space-y-3 p-3 md:hidden">
              {runs.map((r) => (
                <Card key={r.id} className={activeRun?.uuid === r.uuid ? "border-brand-200" : undefined}>
                  <CardBody className="space-y-3">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="truncate font-medium text-ink-900">{r.fileName}</div>
                        <div className="mt-1 text-caption text-ink-500">Strategy: {r.strategy ?? "—"}</div>
                      </div>
                      <StatusBadge status={r.status} />
                    </div>
                    <div className="grid grid-cols-4 gap-2 text-center">
                      <div>
                        <div className="text-body font-semibold text-ink-900">{r.successCount}</div>
                        <div className="text-caption text-ink-500">Success</div>
                      </div>
                      <div>
                        <div className="text-body font-semibold text-ink-900">{r.failCount}</div>
                        <div className="text-caption text-ink-500">Failed</div>
                      </div>
                      <div>
                        <div className="text-body font-semibold text-ink-900">{r.skippedCount}</div>
                        <div className="text-caption text-ink-500">Skipped</div>
                      </div>
                      <div>
                        <div className="text-body font-semibold text-ink-900">{r.totalRows ?? "—"}</div>
                        <div className="text-caption text-ink-500">Total</div>
                      </div>
                    </div>
                    <div className="flex flex-col gap-0.5 text-caption text-ink-500">
                      <span>Started: {r.startedAt ? new Date(r.startedAt).toLocaleString() : "—"}</span>
                      <span>Finished: {r.finishedAt ? new Date(r.finishedAt).toLocaleString() : "—"}</span>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      {r.recovery?.retryable && (
                        <Button
                          size="sm"
                          variant="secondary"
                          leadingIcon={<RotateCcw className={`h-3.5 w-3.5 ${retryingUuid === r.uuid ? "animate-spin" : ""}`} aria-hidden="true" />}
                          onClick={() => onRetry(r)}
                          disabled={retryingUuid === r.uuid}
                          title={`Recover this import — ${r.recovery.pendingRows} row(s) still pending`}
                        >
                          {retryingUuid === r.uuid ? "Retrying…" : "Retry Import"}
                        </Button>
                      )}
                      <Button
                        size="sm"
                        variant="secondary"
                        leadingIcon={<Download className="h-3.5 w-3.5" aria-hidden="true" />}
                        onClick={() => downloadCredentials(r)}
                        disabled={r.successCount < 1 || downloadingKey === r.uuid}
                        title={r.successCount < 1 ? "No successful rows — nothing to download" : "Download credentials CSV"}
                      >
                        {downloadingKey === r.uuid ? "…" : "CSV"}
                      </Button>
                      <Button size="sm" onClick={() => openRun(r)}>
                        {activeRun?.uuid === r.uuid ? "Refresh" : "View Rows"}
                      </Button>
                    </div>
                  </CardBody>
                </Card>
              ))}
            </div>

            {/* Tablet / desktop table */}
            <div className="hidden md:block">
              <TableWrap>
                <Table>
                  <THead>
                    <tr>
                      <TH>File</TH>
                      <TH>Status</TH>
                      <TH>Strategy</TH>
                      <TH>Success</TH>
                      <TH>Failed</TH>
                      <TH>Skipped</TH>
                      <TH>Total</TH>
                      <TH className="hidden lg:table-cell">Started</TH>
                      <TH className="hidden lg:table-cell">Finished</TH>
                      <TH className="text-right">Actions</TH>
                    </tr>
                  </THead>
                  <TBody>
                    {runs.map((r) => (
                      <TR key={r.id} className={activeRun?.uuid === r.uuid ? "bg-brand-50/60" : undefined}>
                        <TD className="whitespace-nowrap">{r.fileName}</TD>
                        <TD><StatusBadge status={r.status} /></TD>
                        <TD className="whitespace-nowrap">{r.strategy ?? "—"}</TD>
                        <TD>{r.successCount}</TD>
                        <TD>{r.failCount}</TD>
                        <TD>{r.skippedCount}</TD>
                        <TD>{r.totalRows ?? "—"}</TD>
                        <TD className="hidden whitespace-nowrap text-caption text-ink-500 lg:table-cell">{r.startedAt ? new Date(r.startedAt).toLocaleString() : "—"}</TD>
                        <TD className="hidden whitespace-nowrap text-caption text-ink-500 lg:table-cell">{r.finishedAt ? new Date(r.finishedAt).toLocaleString() : "—"}</TD>
                        <TD className="whitespace-nowrap text-right">
                          <div className="inline-flex items-center gap-2">
                            {r.recovery?.retryable && (
                              <Button
                                size="sm"
                                variant="secondary"
                                leadingIcon={<RotateCcw className={`h-3.5 w-3.5 ${retryingUuid === r.uuid ? "animate-spin" : ""}`} aria-hidden="true" />}
                                onClick={() => onRetry(r)}
                                disabled={retryingUuid === r.uuid}
                                title={`Recover this import — ${r.recovery.pendingRows} row(s) still pending`}
                              >
                                {retryingUuid === r.uuid ? "Retrying…" : "Retry Import"}
                              </Button>
                            )}
                            <Button
                              size="sm"
                              variant="secondary"
                              leadingIcon={<Download className="h-3.5 w-3.5" aria-hidden="true" />}
                              onClick={() => downloadCredentials(r)}
                              disabled={r.successCount < 1 || downloadingKey === r.uuid}
                              title={r.successCount < 1 ? "No successful rows — nothing to download" : "Download credentials CSV"}
                            >
                              {downloadingKey === r.uuid ? "…" : "CSV"}
                            </Button>
                            <Button size="sm" onClick={() => openRun(r)}>
                              {activeRun?.uuid === r.uuid ? "Refresh" : "View Rows"}
                            </Button>
                          </div>
                        </TD>
                      </TR>
                    ))}
                  </TBody>
                </Table>
              </TableWrap>
            </div>

            <Pager
              page={runsPage}
              totalPages={runsTotalPages}
              total={runsTotal}
              shown={runs.length}
              disabled={runsLoading}
              onPrev={() => setRunsPage((p) => Math.max(1, p - 1))}
              onNext={() => setRunsPage((p) => Math.min(runsTotalPages, p + 1))}
            />
          </>
        )}
      </Card>

      {activeRun && (
        <Card>
          <div className="flex flex-col gap-3 border-b border-line-100 px-5 py-3.5 sm:flex-row sm:items-center sm:justify-between">
            <CardTitle>Rows — {activeRun.fileName}</CardTitle>
            <div className="flex flex-wrap items-center gap-2">
              <label htmlFor="ih-row-status" className="text-caption text-ink-600">Status</label>
              <div className="w-32">
                <Select
                  id="ih-row-status"
                  value={rowsStatus}
                  onChange={(e) => changeRowsStatus(e.target.value as "" | RowStatus)}
                >
                  <option value="">All</option>
                  <option value="PENDING">Pending</option>
                  <option value="SUCCESS">Success</option>
                  <option value="FAILED">Failed</option>
                  <option value="SKIPPED">Skipped</option>
                </Select>
              </div>
              <Button
                size="sm"
                variant="secondary"
                leadingIcon={<RefreshCw className={`h-3.5 w-3.5 ${rowsLoading ? "animate-spin" : ""}`} aria-hidden="true" />}
                onClick={() => loadRows(activeRun, rowsPage, rowsStatus)}
                disabled={rowsLoading}
              >
                Refresh
              </Button>
            </div>
          </div>

          {rowsLoading && rows.length === 0 ? (
            <TableSkeleton rows={5} cols={5} />
          ) : rows.length === 0 ? (
            <EmptyState
              title="No rows match this filter"
              description="Adjust the status filter or refresh to load this run's rows."
            />
          ) : (
            <>
              {/* Mobile cards */}
              <div className="space-y-3 p-3 md:hidden">
                {rows.map((r) => (
                  <Card key={r.id}>
                    <CardBody className="space-y-2">
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <div className="text-caption text-ink-500">Row {r.rowNumber}</div>
                          <div className="mt-0.5 truncate font-medium text-ink-900">{r.firstName} {r.lastName}</div>
                          <div className="mt-0.5 font-mono text-caption text-ink-500">{r.matricNumber || "—"}</div>
                          <div className="truncate text-caption text-ink-500">{r.email}</div>
                        </div>
                        <StatusBadge status={r.status} title={r.errorMessage ?? undefined} />
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-caption text-ink-500">
                          Email delivered:{" "}
                          <span className={r.passwordSent ? "text-success" : "text-ink-400"}>{r.passwordSent ? "✓" : "—"}</span>
                        </span>
                        <Button
                          size="sm"
                          variant="secondary"
                          leadingIcon={<Send className="h-3.5 w-3.5" aria-hidden="true" />}
                          onClick={() => onResend(r)}
                          disabled={r.status !== "SUCCESS" || resendingId === r.id}
                          title={r.status !== "SUCCESS" ? "Resend is only available for successful rows" : "Re-queue credential email"}
                        >
                          {resendingId === r.id ? "Queuing…" : "Resend Credentials"}
                        </Button>
                      </div>
                    </CardBody>
                  </Card>
                ))}
              </div>

              {/* Tablet / desktop table */}
              <div className="hidden md:block">
                <TableWrap>
                  <Table>
                    <THead>
                      <tr>
                        <TH>Row#</TH>
                        <TH>Student</TH>
                        <TH>Matric</TH>
                        <TH className="hidden lg:table-cell">Email</TH>
                        <TH>Status</TH>
                        <TH title="✓ = provider-confirmed delivery. A queued request is not shown as delivered.">Email Delivered</TH>
                        <TH className="text-right">Actions</TH>
                      </tr>
                    </THead>
                    <TBody>
                      {rows.map((r) => (
                        <TR key={r.id}>
                          <TD>{r.rowNumber}</TD>
                          <TD className="whitespace-nowrap">{r.firstName} {r.lastName}</TD>
                          <TD className="whitespace-nowrap font-mono">{r.matricNumber || "—"}</TD>
                          <TD className="hidden break-all lg:table-cell">{r.email}</TD>
                          <TD><StatusBadge status={r.status} title={r.errorMessage ?? undefined} /></TD>
                          <TD><span className={r.passwordSent ? "text-success" : "text-ink-400"}>{r.passwordSent ? "✓" : "—"}</span></TD>
                          <TD className="whitespace-nowrap text-right">
                            <Button
                              size="sm"
                              variant="secondary"
                              leadingIcon={<Send className="h-3.5 w-3.5" aria-hidden="true" />}
                              onClick={() => onResend(r)}
                              disabled={r.status !== "SUCCESS" || resendingId === r.id}
                              title={r.status !== "SUCCESS" ? "Resend is only available for successful rows" : "Re-queue credential email"}
                            >
                              {resendingId === r.id ? "Queuing…" : "Resend Credentials"}
                            </Button>
                          </TD>
                        </TR>
                      ))}
                    </TBody>
                  </Table>
                </TableWrap>
              </div>
            </>
          )}

          <Pager
            page={rowsPage}
            totalPages={rowsTotalPages}
            total={rowsTotal}
            shown={rows.length}
            disabled={rowsLoading}
            onPrev={() => changeRowsPage(Math.max(1, rowsPage - 1))}
            onNext={() => changeRowsPage(Math.min(rowsTotalPages, rowsPage + 1))}
          />
        </Card>
      )}
    </div>
  );
};

function Pager({
  page,
  totalPages,
  total,
  shown,
  disabled,
  onPrev,
  onNext,
}: {
  page: number;
  totalPages: number;
  total: number;
  shown: number;
  disabled: boolean;
  onPrev: () => void;
  onNext: () => void;
}) {
  return (
    <div className="flex flex-col gap-3 border-t border-line-100 px-4 py-3 text-body-sm text-ink-500 sm:flex-row sm:items-center sm:justify-between">
      <div>
        Showing <span className="font-medium text-ink-900">{shown}</span> of{" "}
        <span className="font-medium text-ink-900">{total}</span>
      </div>
      <div className="flex items-center gap-2">
        <Button
          size="sm"
          variant="secondary"
          leadingIcon={<ChevronLeft className="h-4 w-4" aria-hidden="true" />}
          onClick={onPrev}
          disabled={page <= 1 || disabled}
        >
          Prev
        </Button>
        <span className="min-w-[5rem] text-center font-medium text-ink-900">Page {page} of {totalPages}</span>
        <Button
          size="sm"
          variant="secondary"
          trailingIcon={<ChevronRight className="h-4 w-4" aria-hidden="true" />}
          onClick={onNext}
          disabled={page >= totalPages || disabled}
        >
          Next
        </Button>
      </div>
    </div>
  );
}

export default ImportHistoryPage;
