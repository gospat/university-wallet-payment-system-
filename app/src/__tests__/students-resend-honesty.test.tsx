/**
 * ADMIN STUDENTS — "Resend Creds" honesty contract (§14)
 * =============================================================================
 * The per-student credential-resend action used to present a fixed SUCCESS
 * ("Credentials Email Queued … The student will receive a NEW temporary
 * password") regardless of what the server actually achieved. A queue hand-off
 * is NOT a delivered email, and an inline fallback / unresolved outcome must not
 * be dressed up as success.
 *
 * Proved here (the browser renders ONLY what the server reports):
 *   • provider-confirmed SENT  -> title "…Delivered", success styling
 *   • queue hand-off (queued)  -> title "…Queued",    info styling (not success)
 *   • unresolved  (not sent)   -> title "…Not Confirmed", info styling
 *   • API failure              -> "Failed to queue credentials email", error styling
 *   • the resend call targets the student's id
 *
 * NOTE: this is a pure-frontend contract — the API is the security boundary.
 */

import { it, expect, beforeEach, afterEach, vi, describe } from 'vitest';
import React from 'react';
import { createRoot } from 'react-dom/client';
import { act } from 'react-dom/test-utils';

const { resendMock } = vi.hoisted(() => ({ resendMock: vi.fn() }));

vi.mock('react-router-dom', () => ({
  useLocation: () => ({ pathname: '/admin/students', search: '' }),
  useNavigate: () => vi.fn(),
  useSearchParams: () => [new URLSearchParams(), vi.fn()],
  Link: ({ children, to }: any) => React.createElement('a', { href: to }, children),
}));

vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({
    user: { id: 7, role: 'ADMIN', isSuperAdmin: true, permissions: ['VIEW_STUDENTS'] },
    logout: vi.fn(),
  }),
}));

vi.mock('../components/PortalShell', () => ({
  default: ({ children }: any) => React.createElement('div', { 'data-testid': 'portal-shell' }, children),
}));

// Real ConfirmAction is used; only Modal is stubbed so we can assert title + body.
vi.mock('../components/Modal', () => ({
  default: ({ isOpen, children, title, footer }: any) =>
    isOpen
      ? React.createElement(
          'div',
          { 'data-testid': 'modal' },
          React.createElement('div', { 'data-testid': 'modal-title' }, title),
          children,
          footer,
        )
      : null,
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

const apiGetMock = vi.fn();

vi.mock('../services/api', () => ({
  __esModule: true,
  default: {
    get: (...args: any[]) => apiGetMock(...args),
    post: vi.fn().mockResolvedValue({ data: { data: {} } }),
    delete: vi.fn(),
  },
  navCounters: vi.fn().mockResolvedValue({}),
  downloadBlob: vi.fn(),
  apiErrorMessage: (err: any, fallback: string) => err?.message ?? fallback,
}));

vi.mock('../services/academicApi', () => ({
  programmesApi: { list: vi.fn().mockResolvedValue({ items: [] }) },
}));

vi.mock('../services/adminApi', () => ({
  emailResendCredentialsApi: { resend: (...args: any[]) => resendMock(...args) },
}));

vi.mock('../services/studentCategoriesApi', () => ({
  studentCategoriesApi: { list: vi.fn().mockResolvedValue({ rows: [], total: 0 }) },
}));

vi.mock('../pages/admin/ImportHistoryPage', () => ({ default: () => null }));

import StudentsPage from '../pages/admin/Students';

const STUDENT = {
  id: 11,
  email: 'student11@uni.edu.ng',
  firstName: 'Chidi',
  middleName: null,
  lastName: 'Okafor',
  matricNumber: 'BHU/22/0001',
  college: 'COLENG',
  department: 'Computer Engineering',
  program: 'B.Eng',
  accountStatus: 'ACTIVE',
  wallet: { balance: '0' },
  createdAt: '2026-01-01T00:00:00.000Z',
};

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

function render() {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root.render(
      React.createElement(StudentsPage, {
        role: 'ADMIN',
        brand: 'Admin Portal',
        userText: 'ADMIN: Test',
        onLogout: vi.fn(),
        goBack: vi.fn(),
        dashboardTo: '/admin/dashboard',
      }),
    );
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

/** Open the resend confirmation and press its confirm button. */
async function triggerResend() {
  render();
  await flush();
  await act(async () => { buttonByText('Resend Creds')!.click(); });
  await flush();
  await act(async () => { buttonByText('Reset Password & Email')!.click(); });
  await flush();
}

beforeEach(() => {
  apiGetMock.mockReset();
  resendMock.mockReset();
  apiGetMock.mockResolvedValue({
    data: { data: { students: [STUDENT], total: 1, page: 1, pageSize: 25, pageCount: 1 } },
  });
  resendMock.mockResolvedValue({
    deliveryLogId: '77',
    delivery: 'queued',
    status: 'PENDING',
    queued: true,
    sent: false,
    message: 'Credential email queued for delivery. This is not proof of delivery.',
  });
});

afterEach(() => {
  cleanup();
});

describe('Students — resend credentials honesty (§14)', () => {
  it('calls the resend API for the targeted student', async () => {
    await triggerResend();
    expect(resendMock).toHaveBeenCalledTimes(1);
    expect(resendMock).toHaveBeenCalledWith(11);
  });

  it('presents a provider-confirmed SENT as "Delivered" with success styling', async () => {
    resendMock.mockResolvedValue({
      deliveryLogId: '77', delivery: 'queued', status: 'SENT', queued: false, sent: true,
      message: 'Credential email delivered to student11@uni.edu.ng.',
    });
    await triggerResend();

    const title = container.querySelector('[data-testid="modal-title"]')!;
    expect(title.textContent).toContain('Delivered');
    expect(text()).toContain('Credential email delivered');
    expect(container.querySelector('[data-tone="success"]')).toBeTruthy();
  });

  it('presents a queue hand-off as "Queued" (info) and never as delivered', async () => {
    await triggerResend();

    const title = container.querySelector('[data-testid="modal-title"]')!;
    expect(title.textContent).toContain('Queued');
    expect(title.textContent).not.toContain('Delivered');
    expect(text()).toContain('not proof of delivery');
    expect(container.querySelector('[data-tone="info"]')).toBeTruthy();
    expect(container.querySelector('[data-tone="success"]')).toBeNull();
  });

  it('presents an unresolved outcome as "Delivery Not Confirmed" (info), never success', async () => {
    resendMock.mockResolvedValue({
      deliveryLogId: null, delivery: 'inline', status: null, queued: false, sent: false,
      message: 'Delivery is not yet confirmed.',
    });
    await triggerResend();

    const title = container.querySelector('[data-testid="modal-title"]')!;
    expect(title.textContent).toContain('Delivery Not Confirmed');
    expect(container.querySelector('[data-tone="success"]')).toBeNull();
  });

  it('presents a failed request with an error title and styling', async () => {
    resendMock.mockRejectedValue(new Error('boom'));
    await triggerResend();

    const title = container.querySelector('[data-testid="modal-title"]')!;
    expect(title.textContent).toContain('Failed to queue credentials email');
    expect(container.querySelector('[data-tone="danger"]')).toBeTruthy();
  });
});
