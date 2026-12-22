/**
 * ADMIN STUDENTS — Import History "Retry Import" (failed-import recovery) UI contract
 * =============================================================================
 * Locks down the frontend behaviour of the recovery action added by the
 * failed-student-import recovery change. The server is authoritative for
 * eligibility: the browser renders the Retry action ONLY from the
 * server-derived `recovery.retryable` flag and NEVER reconfigures the import
 * (no strategy and no sendCredentialEmails preference in the request body).
 *
 * Proved here:
 *   • Retry Import is shown iff recovery.retryable is true — never for a
 *     COMPLETED or PROCESSING run, and never when the server says false;
 *   • one click issues exactly ONE empty-body POST to
 *     /admin/students/imports/:uuid/retry (UUID, not numeric id);
 *   • the request carries no strategy and no sendCredentialEmails override;
 *   • the button is disabled and shows an in-flight label while the request is
 *     outstanding, and a repeated click does NOT issue a second request;
 *   • server outcomes map to the right alert kind:
 *        already-queued      -> info   (idempotent, no duplicate made)
 *        already-processing  -> info
 *        accepted            -> success (with pending row count)
 *        failure             -> danger (page state preserved)
 *   • the run list is refreshed after the operation completes.
 *
 * NOTE: this is a pure-frontend contract. The API endpoint is the security
 * boundary and is asserted separately.
 */

import { it, expect, beforeEach, afterEach, vi, describe } from 'vitest';
import React from 'react';
import { createRoot } from 'react-dom/client';
import { act } from 'react-dom/test-utils';

const apiGetMock = vi.fn();
const apiPostMock = vi.fn();

vi.mock('../services/api', () => ({
  __esModule: true,
  default: {
    get: (...args: any[]) => apiGetMock(...args),
    post: (...args: any[]) => apiPostMock(...args),
  },
  downloadBlob: vi.fn(),
  // Mirrors the real precedence in services/api.ts so the alert text asserted
  // below is faithful to production behaviour.
  apiErrorMessage: (err: any, fallback = 'Something went wrong.') =>
    err?.response?.data?.error ??
    err?.response?.data?.message ??
    err?.payload?.error ??
    err?.payload?.message ??
    err?.message ??
    fallback,
}));

vi.mock('lucide-react', async (importOriginal) => {
  const actual = await importOriginal<any>();
  const out: Record<string, any> = {};
  for (const key of Object.keys(actual)) {
    if (key === 'default' || key === '__esModule') continue;
    out[key] = () => null;
  }
  return out;
});

import ImportHistoryPage from '../pages/admin/ImportHistoryPage';

const UUID = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';

function makeRun(over: Record<string, any> = {}) {
  return {
    id: 1,
    uuid: UUID,
    fileName: 'students-batch-1.xlsx',
    filePath: '/tmp/students-batch-1.xlsx',
    status: 'FAILED',
    strategy: 'SKIP',
    startedAt: '2026-12-01T10:00:00.000Z',
    finishedAt: '2026-12-01T10:05:00.000Z',
    totalRows: 10,
    successCount: 3,
    failCount: 2,
    skippedCount: 1,
    recovery: { retryable: true, reason: 'failed-with-pending-rows', pendingRows: 4 },
    ...over,
  };
}

function runsResponse(items: any[]) {
  return { data: { data: { items, total: items.length, page: 1, pageSize: 20 } } };
}

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

function render() {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root.render(React.createElement(ImportHistoryPage));
  });
}

async function flush() {
  await act(async () => {
    for (let i = 0; i < 30; i++) await Promise.resolve();
  });
}

function cleanup() {
  act(() => { root?.unmount(); });
  container?.remove();
}

function text() {
  return container.textContent || '';
}

function retryButton(): HTMLButtonElement | undefined {
  return Array.from(container.querySelectorAll('button')).find((b) => {
    const t = b.textContent || '';
    return t.includes('Retry Import') || t.includes('Retrying');
  }) as HTMLButtonElement | undefined;
}

function alertEl(): HTMLElement | null {
  return container.querySelector('[data-tone]') as HTMLElement | null;
}

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

beforeEach(() => {
  apiGetMock.mockReset();
  apiPostMock.mockReset();
  apiGetMock.mockResolvedValue(runsResponse([makeRun()]));
  apiPostMock.mockResolvedValue({ data: { data: { action: 'enqueued', accepted: true, pendingRows: 4 } } });
});

afterEach(() => {
  cleanup();
});

describe('Import History — Retry Import visibility (server-derived eligibility)', () => {
  it('shows Retry Import when the server reports recovery.retryable=true (FAILED with pending rows)', async () => {
    render();
    await flush();
    const btn = retryButton();
    expect(btn).toBeTruthy();
    expect(btn!.textContent).toContain('Retry Import');
    expect(btn!.title).toContain('4 row(s) still pending');
  });

  it('does NOT show Retry Import when recovery.retryable=false', async () => {
    apiGetMock.mockResolvedValue(runsResponse([
      makeRun({ recovery: { retryable: false, reason: 'failed-no-pending-rows', pendingRows: 0 } }),
    ]));
    render();
    await flush();
    expect(retryButton()).toBeUndefined();
  });

  it('does NOT expose Retry for a COMPLETED run', async () => {
    apiGetMock.mockResolvedValue(runsResponse([
      makeRun({ status: 'COMPLETED', recovery: { retryable: false, reason: 'completed', pendingRows: 0 } }),
    ]));
    render();
    await flush();
    expect(text()).toContain('COMPLETED');
    expect(retryButton()).toBeUndefined();
  });

  it('does NOT expose Retry for a PROCESSING run', async () => {
    apiGetMock.mockResolvedValue(runsResponse([
      makeRun({ status: 'PROCESSING', recovery: { retryable: false, reason: 'processing', pendingRows: 0 } }),
    ]));
    render();
    await flush();
    expect(text()).toContain('PROCESSING');
    expect(retryButton()).toBeUndefined();
  });
});

describe('Import History — Retry Import request contract', () => {
  it('issues exactly ONE empty-body POST to /admin/students/imports/:uuid/retry', async () => {
    render();
    await flush();
    await act(async () => { retryButton()!.click(); });
    await flush();

    expect(apiPostMock).toHaveBeenCalledTimes(1);
    const [url, body] = apiPostMock.mock.calls[0];
    expect(url).toBe(`/admin/students/imports/${UUID}/retry`);
    expect(body).toBeUndefined();
  });

  it('does NOT send a new strategy nor a new sendCredentialEmails preference', async () => {
    render();
    await flush();
    await act(async () => { retryButton()!.click(); });
    await flush();

    const body = apiPostMock.mock.calls[0][1];
    expect(body).toBeUndefined();
    const serialized = JSON.stringify(body ?? {});
    expect(serialized).not.toContain('strategy');
    expect(serialized).not.toContain('sendCredentialEmails');
  });

  it('disables the button and shows an in-flight label while the request is outstanding', async () => {
    const d = deferred<any>();
    apiPostMock.mockReturnValue(d.promise);
    render();
    await flush();

    await act(async () => { retryButton()!.click(); });

    const btn = retryButton()!;
    expect(btn.disabled).toBe(true);
    expect(btn.textContent).toContain('Retrying');

    await act(async () => { d.resolve({ data: { data: { action: 'enqueued', pendingRows: 4 } } }); });
    await flush();

    const after = retryButton()!;
    expect(after.disabled).toBe(false);
    expect(after.textContent).toContain('Retry Import');
  });

  it('a repeated click while the request is in flight does NOT issue a second request', async () => {
    const d = deferred<any>();
    apiPostMock.mockReturnValue(d.promise);
    render();
    await flush();

    await act(async () => { retryButton()!.click(); });
    expect(apiPostMock).toHaveBeenCalledTimes(1);

    // Second click while the first request is still outstanding.
    await act(async () => { retryButton()!.click(); });
    expect(apiPostMock).toHaveBeenCalledTimes(1);

    await act(async () => { d.resolve({ data: { data: { action: 'enqueued' } } }); });
    await flush();
    expect(apiPostMock).toHaveBeenCalledTimes(1);
  });
});

describe('Import History — Retry Import server outcome → alert mapping', () => {
  it('presents already-queued as an informational/idempotent result', async () => {
    apiPostMock.mockResolvedValue({ data: { data: { action: 'already-queued', accepted: false } } });
    render();
    await flush();
    await act(async () => { retryButton()!.click(); });
    await flush();

    const el = alertEl();
    expect(el).toBeTruthy();
    expect(el!.textContent).toContain('already queued');
    expect(el!.getAttribute('data-tone')).toBe('info'); // info, NOT success
    expect(retryButton()).toBeTruthy(); // page state intact
  });

  it('presents already-processing as informational', async () => {
    apiPostMock.mockResolvedValue({ data: { data: { action: 'already-processing', accepted: false } } });
    render();
    await flush();
    await act(async () => { retryButton()!.click(); });
    await flush();

    const el = alertEl();
    expect(el).toBeTruthy();
    expect(el!.textContent).toContain('already being processed');
    expect(el!.getAttribute('data-tone')).toBe('info');
  });

  it('presents an accepted recovery as success (with the pending row count)', async () => {
    apiPostMock.mockResolvedValue({ data: { data: { action: 'enqueued', accepted: true, pendingRows: 7 } } });
    render();
    await flush();
    await act(async () => { retryButton()!.click(); });
    await flush();

    const el = alertEl();
    expect(el).toBeTruthy();
    expect(el!.textContent).toContain('Retry accepted');
    expect(el!.textContent).toContain('7 row(s) still to process');
    expect(el!.getAttribute('data-tone')).toBe('success'); // success
  });

  it('presents an API failure as a danger alert without corrupting page state', async () => {
    apiPostMock.mockRejectedValue({}); // no message -> caller fallback "Retry failed."
    render();
    await flush();
    await act(async () => { retryButton()!.click(); });
    await flush();

    const el = alertEl();
    expect(el).toBeTruthy();
    expect(el!.textContent).toContain('Retry failed.');
    expect(el!.getAttribute('data-tone')).toBe('danger'); // danger
    // Page state preserved: the run is still listed and Retry is still offered.
    expect(text()).toContain('students-batch-1.xlsx');
    expect(retryButton()).toBeTruthy();
  });

  it('refreshes the run list after the operation completes', async () => {
    render();
    await flush();
    const before = apiGetMock.mock.calls.length; // mount load

    await act(async () => { retryButton()!.click(); });
    await flush();

    expect(apiGetMock.mock.calls.length).toBeGreaterThan(before);
  });
});
