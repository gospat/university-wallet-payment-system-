import React, { useState, useRef, useMemo } from 'react';
import { Download, UploadCloud, FileSpreadsheet, AlertTriangle, CheckCircle2, StepForward } from 'lucide-react';
import Modal from '../Modal';
import { AcademicBulkKind, BulkImportResult, BulkRowError, bulkImport } from '../../services/academicApi';
import { downloadBlob } from '../../services/api';
import { Alert, Button } from '../ui';
import { cn } from '../../lib/cn';

const kindLabels: Record<AcademicBulkKind, { singular: string; plural: string; capital: string }> = {
  college: { singular: 'College', plural: 'Colleges', capital: 'COLLEGE' },
  department: { singular: 'Department', plural: 'Departments', capital: 'DEPARTMENT' },
  programme: { singular: 'Programme', plural: 'Programmes', capital: 'PROGRAMME' },
};

const stepInstructions: Record<AcademicBulkKind, { step: number; title: string; bullets: string[] }> = {
  college: {
    step: 1,
    title: 'STEP 1 — Always import Colleges FIRST',
    bullets: [
      'Colleges are the TOP of the academic hierarchy (other entities reference them).',
      'Fill the code column (e.g. COS, ENG, MED) — this code is used later as the parent key in Departments CSV.',
      'Download the template below to guarantee correct column names and ordering.',
    ],
  },
  department: {
    step: 2,
    title: 'STEP 2 — Import Departments AFTER Colleges',
    bullets: [
      'Every Department MUST reference a College. Use collegeCode (PREFERRED) OR collegeId.',
      'Copy collegeCode values EXACTLY from the Colleges page / your already-uploaded College CSV.',
      'If you get "collegeCode X not found" errors, go back to Step 1 and import the Colleges CSV first.',
    ],
  },
  programme: {
    step: 3,
    title: 'STEP 3 — Import Programmes AFTER Departments',
    bullets: [
      'Every Programme MUST reference a Department. Use departmentCode (PREFERRED) OR departmentId.',
      'Copy departmentCode values EXACTLY from the Departments page / your already-uploaded Dept CSV.',
      'Optional: Fill collegeCode for an extra cross-check (we verify the dept actually belongs to that college).',
    ],
  },
};

interface Props {
  kind: AcademicBulkKind;
  isOpen: boolean;
  onClose: () => void;
  onSuccess: (result: BulkImportResult) => void;
}

const VALID_FILE_RE = /\.(csv|xlsx)$/i;

const BulkImportModal: React.FC<Props> = ({ kind, isOpen, onClose, onSuccess }) => {
  const labels = kindLabels[kind];
  const instructions = stepInstructions[kind];
  const [file, setFile] = useState<File | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState<BulkImportResult | null>(null);
  const [errorMsg, setErrorMsg] = useState<string>('');
  const inputRef = useRef<HTMLInputElement>(null);

  const reset = () => {
    setFile(null);
    setResult(null);
    setErrorMsg('');
    setSubmitting(false);
    if (inputRef.current) inputRef.current.value = '';
  };

  const handleClose = () => {
    if (submitting) return;
    reset();
    onClose();
  };

  const downloadErrorsCsv = () => {
    if (!result?.errorsCsvUrl) return;
    // The server returns a path under the API base (e.g. /api/v1/academic/_errors/<file>).
    // Strip the base prefix so the shared authenticated client (which prepends the
    // API base and attaches the Bearer header) resolves it — no token in the URL.
    const relative = result.errorsCsvUrl.replace(/^\/api\/v1/, '');
    void downloadBlob(relative, 'bulk-import-errors.csv').catch((e: any) => {
      setErrorMsg(e?.message || 'Failed to download the errors file.');
    });
  };

  const onFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0] ?? null;
    setResult(null);
    setErrorMsg('');
    if (!f) { setFile(null); return; }
    if (!VALID_FILE_RE.test(f.name)) {
      setErrorMsg(`Unsupported file "${f.name}". Please choose CSV or XLSX.`);
      setFile(null);
      return;
    }
    if ((f.size ?? 0) > 20 * 1024 * 1024) {
      setErrorMsg(`File too large (${((f.size ?? 0) / 1024 / 1024).toFixed(1)} MB). Max 20 MB.`);
      setFile(null);
      return;
    }
    setFile(f);
  };

  const doUpload = async () => {
    if (!file) return;
    setSubmitting(true);
    setResult(null);
    setErrorMsg('');
    try {
      const r = await bulkImport(kind, file);
      setResult(r);
      if ((r.created ?? 0) > 0) {
        setTimeout(() => onSuccess(r), 0);
      }
    } catch (e: any) {
      setErrorMsg(e?.response?.data?.message ?? e?.message ?? 'Upload failed. Please check the file format.');
    } finally {
      setSubmitting(false);
    }
  };

  const stepBadgeClass = useMemo(() => {
    if (kind === 'college') return 'bg-success-soft text-success border-success-line';
    if (kind === 'department') return 'bg-warning-soft text-warning border-warning-line';
    return 'bg-brand-50 text-brand-700 border-brand-100';
  }, [kind]);

  return (
    <Modal
      isOpen={isOpen}
      onClose={handleClose}
      title={`Bulk Import ${labels.plural}`}
      size="xl"
      footer={
        <>
          <Button variant="ghost" onClick={handleClose} disabled={submitting}>
            Close
          </Button>
          <Button
            onClick={doUpload}
            loading={submitting}
            disabled={submitting || !file}
            leadingIcon={<UploadCloud className="h-4 w-4" aria-hidden="true" />}
          >
            {submitting ? `Importing ${labels.plural}…` : `Import ${labels.plural}`}
          </Button>
        </>
      }
    >
      <div className="space-y-5">
        <div className={`rounded-card border p-4 ${stepBadgeClass}`}>
          <div className="flex items-start gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-line-200 bg-surface text-body-sm font-bold">
              <StepForward className="h-5 w-5" aria-hidden="true" />
            </div>
            <div className="flex-1 space-y-1">
              <div className="text-caption font-bold uppercase tracking-wider opacity-80">Hierarchy Step {instructions.step} of 3</div>
              <div className="font-semibold">{instructions.title}</div>
              <ul className="ml-5 mt-2 list-disc list-outside space-y-1 text-body-sm opacity-95">
                {instructions.bullets.map((b, i) => (
                  <li key={i}>{b}</li>
                ))}
              </ul>
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          <Alert tone="success" title="Supported formats">
            CSV, Excel .xlsx (max 20 MB)
          </Alert>
          <Alert tone="info" title="Parent matching">
            By <b>Code</b> first (recommended), then numeric ID as fallback.
          </Alert>
        </div>

        <div>
          <div className="mb-2 text-label text-ink-700">
            Select {labels.plural} CSV / Excel File
          </div>
          <div className="rounded-panel border-2 border-dashed border-line-300 bg-surface-muted/50 p-6 transition-colors hover:border-brand-500">
            <input
              ref={inputRef}
              type="file"
              accept=".csv,.xlsx"
              onChange={onFileChange}
              className="hidden"
              id={`bulk-upload-${kind}`}
            />
            <label
              htmlFor={`bulk-upload-${kind}`}
              className="flex cursor-pointer flex-col items-center justify-center gap-2 text-center"
            >
              <div className="flex h-14 w-14 items-center justify-center rounded-full border border-line-200 bg-surface shadow-sm">
                <FileSpreadsheet className="h-7 w-7 text-brand-600" aria-hidden="true" />
              </div>
              <div className="text-body-sm font-semibold text-ink-700">
                Click to select file or drag &amp; drop
              </div>
              <div className="text-caption text-ink-500">Accepts .csv, .xlsx</div>
            </label>
            {file && (
              <div className="mt-4 flex items-center justify-between gap-3 rounded-control border border-line-200 bg-surface px-4 py-3">
                <div className="flex min-w-0 items-center gap-3">
                  <FileSpreadsheet className="h-5 w-5 shrink-0 text-success" aria-hidden="true" />
                  <div className="min-w-0">
                    <div className="truncate text-body-sm font-medium text-ink-900">{file.name}</div>
                    <div className="text-caption text-ink-500">{(file.size / 1024).toFixed(1)} KB</div>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={(e) => { e.preventDefault(); setFile(null); if (inputRef.current) inputRef.current.value = ''; }}
                  className="rounded-control px-2 py-1 text-caption font-semibold text-danger transition-colors duration-[var(--dur-micro)] hover:bg-danger-soft"
                >
                  Remove
                </button>
              </div>
            )}
          </div>
          {errorMsg && (
            <Alert tone="danger" className="mt-3">
              <span className="whitespace-pre-wrap break-words">{errorMsg}</span>
            </Alert>
          )}
        </div>

        {result && (
          <div className="space-y-4 border-t border-line-200 pt-4">
            <div className="grid grid-cols-3 gap-3">
              <div className="rounded-card border border-success-line bg-success-soft p-3 text-center">
                <div className="text-page-title font-bold text-success">{result.created ?? 0}</div>
                <div className="text-caption font-semibold uppercase tracking-wide text-success">Created</div>
              </div>
              <div
                className={cn(
                  'rounded-card border p-3 text-center',
                  (result.skipped ?? 0) > 0
                    ? 'border-warning-line bg-warning-soft'
                    : 'border-line-200 bg-surface-muted',
                )}
              >
                <div className={cn('text-page-title font-bold', (result.skipped ?? 0) > 0 ? 'text-warning' : 'text-ink-600')}>
                  {result.skipped ?? 0}
                </div>
                <div className={cn('text-caption font-semibold uppercase tracking-wide', (result.skipped ?? 0) > 0 ? 'text-warning' : 'text-ink-600')}>
                  Skipped
                </div>
              </div>
              <div
                className={cn(
                  'rounded-card border p-3 text-center',
                  (result.errors?.length ?? 0) > 0
                    ? 'border-danger-line bg-danger-soft'
                    : 'border-line-200 bg-surface-muted',
                )}
              >
                <div className={cn('text-page-title font-bold', (result.errors?.length ?? 0) > 0 ? 'text-danger' : 'text-ink-600')}>
                  {result.errors?.length ?? 0}
                </div>
                <div className={cn('text-caption font-semibold uppercase tracking-wide', (result.errors?.length ?? 0) > 0 ? 'text-danger' : 'text-ink-600')}>
                  Errors
                </div>
              </div>
            </div>

            {(result.createdItems?.length ?? 0) > 0 && (
              <div>
                <div className="mb-2 flex items-center gap-2 text-body-sm font-semibold text-success">
                  <CheckCircle2 className="h-4 w-4" aria-hidden="true" /> Created {labels.plural}
                </div>
                <div className="max-h-28 divide-y divide-success-line overflow-y-auto rounded-control border border-success-line bg-success-soft/40">
                  {result.createdItems!.map((it) => (
                    <div key={it.id} className="grid grid-cols-12 gap-2 px-3 py-1.5 text-caption">
                      <div className="col-span-2 font-mono text-ink-500">#{it.id}</div>
                      <div className="col-span-3 font-mono font-semibold text-success">{it.code}</div>
                      <div className="col-span-7 truncate text-ink-700">{it.name}</div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {(result.errors?.length ?? 0) > 0 && (
              <div>
                <div className="mb-2 flex items-center justify-between">
                  <div className="flex items-center gap-2 text-body-sm font-semibold text-danger">
                    <AlertTriangle className="h-4 w-4" aria-hidden="true" /> Row Errors ({result.errors!.length})
                  </div>
                  <button
                    type="button"
                    onClick={downloadErrorsCsv}
                    className="inline-flex items-center gap-1 rounded-control px-2 py-1 text-caption font-semibold text-danger transition-colors duration-[var(--dur-micro)] hover:bg-danger-soft"
                  >
                    <Download className="h-3.5 w-3.5" aria-hidden="true" /> Download errors.csv
                  </button>
                </div>
                <div className="max-h-56 overflow-y-auto rounded-control border border-danger-line">
                  <table className="min-w-full text-caption">
                    <thead className="sticky top-0 bg-danger-soft">
                      <tr>
                        <th className="w-16 px-3 py-2 text-left font-semibold text-danger">Row #</th>
                        <th className="w-56 px-3 py-2 text-left font-semibold text-danger">Code / Name</th>
                        <th className="px-3 py-2 text-left font-semibold text-danger">Error Message</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-danger-line bg-surface">
                      {result.errors!.map((e: BulkRowError, i) => (
                        <tr key={i}>
                          <td className="px-3 py-2 font-mono text-ink-600">{e.row}</td>
                          <td className="max-w-[14rem] truncate px-3 py-2 font-medium text-ink-900">{e.record}</td>
                          <td className="whitespace-pre-wrap break-words px-3 py-2 text-danger">{e.message}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </Modal>
  );
};

export default BulkImportModal;
