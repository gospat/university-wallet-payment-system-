/**
 * ADMIN IMPORT HISTORY — "Resend Credentials" honesty contract (§14)
 * =============================================================================
 * Production defect this suite locks down: the credential-resend action returned
 * a hard-coded SUCCESS ("Credential email queued … it is sent in the background")
 * even when the server had only QUEUED the request — or when the queue hand-off
 * degraded to an inline fallback. A queued request is NOT a delivered email.
 *
 * Proved here (the browser renders ONLY what the server reports — it never
 * fabricates delivery):
 *   • provider-confirmed SENT       -> success alert (data-tone="success")
 *   • queue hand-off  (queued)      -> info alert    (data-tone="info"), not "sent"
 *   • inline/deduped/unresolved     -> warning alert (data-tone="warning"), never "sent"
 *   • API failure                   -> danger alert  (data-tone="danger")
 *   • the request is ONE POST to /admin/students/imports/rows/:id/resend-credentials
 *   • the column is labelled "Email Delivered" (not "Email Sent") and explains
 *     that a queued request is not shown as delivered.
 *
 * NOTE: this is a pure-frontend contract — the API is the security boundary.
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
    status: 'COMPLETED',
    strategy: 'SKIP',
    startedAt: '2026-12-01T10:00:00.000Z',
    finishedAt: '2026-12-01T10:05:00.000Z',
    totalRows: 10,
    successCount: 8,
    failCount: 1,
    skippedCount: 1,
    recovery: { retryable: false, reason: 'completed', pendingRows: 0 },
    ...over,
  };
}

function makeRow(over: Record<string, any> = {}) {
  return {
    id: 501,
    rowNumber: 3,
    firstName: 'Chidi',
    lastName: 'Okafor',
    matricNumber: 'BHU/22/0001',
    email: 'student11@uni.edu.ng',
    status: 'SUCCESS',
    passwordSent: false,
    errorMessage: null,
    ...over,
  };
}

function runsResponse(items: any[]) {
  return { data: { data: { items, total: items.length, page: 1, pageSize: 20 } } };
}
function rowsResponse(items: any[]) {
  return { data: { data: items } };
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

function buttonByText(needle: string): HTMLButtonElement | undefined {
  return Array.from(container.querySelectorAll('button')).find((b) => (b.textContent || '').includes(needle)) as
    | HTMLButtonElement
    | undefined;
}

const viewRowsButton = () => buttonByText('View Rows');
const resendButton = () => buttonByText('Resend Credentials');
function alertEl(): HTMLElement | null {
  return container.querySelector('[data-tone]') as HTMLElement | null;
}

/** Load runs, open the run, load its rows. Leaves the page ready to resend. */
async function openRunWithRows() {
  render();
  await flush();
  await act(async () => { viewRowsButton()!.click(); });
  await flush();
}

beforeEach(() => {
  apiGetMock.mockReset();
  apiPostMock.mockReset();
  apiGetMock.mockImplementation((url: string) => {
    if (String(url).endsWith('/rows')) return Promise.resolve(rowsResponse([makeRow()]));
    return Promise.resolve(runsResponse([makeRun()]));
  });
  // Default: a queue hand-off (the common production outcome).
  apiPostMock.mockResolvedValue({
    data: { data: { deliveryLogId: '77', delivery: 'queued', status: 'PENDING', queued: true, sent: false, message: 'Credential email queued for delivery. This is not proof of delivery — delivery is confirmed separately.' } },
  });
});

afterEach(() => {
  cleanup();
});

describe('Import History — resend column labelling (§14)', () => {
  it('labels the column "Email Delivered" (not "Email Sent") and explains the queued case', async () => {
    await openRunWithRows();
    const ths = Array.from(container.querySelectorAll('th'));
    const delivered = ths.find((t) => (t.textContent || '').includes('Email Delivered'));
    expect(delivered).toBeTruthy();
    expect(delivered!.getAttribute('title') || '').toContain('not shown as delivered');
    expect(text()).not.toContain('Email Sent');
  });
});

describe('Import History — resend outcome → alert mapping (§14)', () => {
  it('hits the row-scoped resend endpoint with ONE empty-body POST', async () => {
    await openRunWithRows();
    await act(async () => { resendButton()!.click(); });
    await flush();

    expect(apiPostMock).toHaveBeenCalledTimes(1);
    const [url, body] = apiPostMock.mock.calls[0];
    expect(url).toBe('/admin/students/imports/rows/501/resend-credentials');
    expect(body).toBeUndefined();
  });

  it('presents a provider-confirmed SENT as success (data-tone="success") with the server message', async () => {
    apiPostMock.mockResolvedValue({
      data: { data: { deliveryLogId: '77', delivery: 'queued', status: 'SENT', queued: false, sent: true, message: 'Credential email delivered to student11@uni.edu.ng.' } },
    });
    await openRunWithRows();
    await act(async () => { resendButton()!.click(); });
    await flush();

    const el = alertEl();
    expect(el).toBeTruthy();
    expect(el!.textContent).toContain('Credential email delivered');
    expect(el!.getAttribute('data-tone')).toBe('success');
  });

  it('presents a queue hand-off as informational (data-tone="info") and NEVER claims success', async () => {
    await openRunWithRows();
    await act(async () => { resendButton()!.click(); });
    await flush();

    const el = alertEl();
    expect(el).toBeTruthy();
    expect(el!.textContent).toContain('not proof of delivery');
    expect(el!.getAttribute('data-tone')).toBe('info');
    expect(el!.getAttribute('data-tone')).not.toBe('success');
  });

  it('presents an inline/deduped outcome as a WARNING (data-tone="warning") — never "sent"', async () => {
    apiPostMock.mockResolvedValue({
      data: { data: { deliveryLogId: null, delivery: 'inline', status: null, queued: false, sent: false, message: 'Credential email could not be handed to the delivery queue and delivery is not yet confirmed.' } },
    });
    await openRunWithRows();
    await act(async () => { resendButton()!.click(); });
    await flush();

    const el = alertEl();
    expect(el).toBeTruthy();
    expect(el!.getAttribute('data-tone')).toBe('warning');
    expect(el!.getAttribute('data-tone')).not.toBe('success');
    expect(el!.textContent).not.toContain('delivered');
  });

  it('falls back to a neutral "submitted" message when the server omits one, without claiming delivery', async () => {
    apiPostMock.mockResolvedValue({
      data: { data: { queued: false, sent: false } },
    });
    await openRunWithRows();
    await act(async () => { resendButton()!.click(); });
    await flush();

    const el = alertEl();
    expect(el).toBeTruthy();
    expect(el!.textContent).toContain('Credential email request submitted');
    expect(el!.getAttribute('data-tone')).toBe('warning');
  });

  it('presents an API failure as a danger alert (data-tone="danger")', async () => {
    apiPostMock.mockRejectedValue({});
    await openRunWithRows();
    await act(async () => { resendButton()!.click(); });
    await flush();

    const el = alertEl();
    expect(el).toBeTruthy();
    expect(el!.textContent).toContain('Resend failed.');
    expect(el!.getAttribute('data-tone')).toBe('danger');
  });
});
