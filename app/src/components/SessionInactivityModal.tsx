import React, { useEffect, useRef, useState, useCallback } from 'react';
import { Clock } from 'lucide-react';
import { SessionConfig, mapRoleToLogin, type Role } from '../config/session';
import { useAuth } from '../context/AuthContext';
import { Alert, Button } from './ui';

const CHANNEL_NAME = 'app-session-channel';
const IDLE_EVENT_KEY = 'app-idle-broadcast';

type SessionCtrlEvents =
  | { type: 'keepalive'; ts: number }
  | { type: 'show'; ts: number }
  | { type: 'hide'; ts: number }
  | { type: 'stay'; ts: number }
  | { type: 'expired'; ts: number }
  | { type: 'logout'; ts: number }
  | { type: 'reset'; ts: number };

const isBrowser = typeof window !== 'undefined';

const readLoginAt = (): number | null => {
  if (!isBrowser) return null;
  const raw = localStorage.getItem('login_at');
  const n = raw ? Number(raw) : NaN;
  return Number.isFinite(n) && n > 0 ? n : null;
};

const formatTime = (ms: number): string => {
  const s = Math.max(0, Math.ceil(ms / 1000));
  const m = Math.floor(s / 60);
  const rs = s % 60;
  return `${String(m).padStart(2, '0')}:${String(rs).padStart(2, '0')}`;
};

const MEANINGFUL_EVENTS: (keyof WindowEventMap)[] = [
  'mousedown',
  'keydown',
  'touchstart',
  'wheel',
  'pointerdown',
];

const SessionInactivityModal: React.FC = () => {
  const auth = useAuth();
  const [visible, setVisible] = useState(false);
  const [remainingMs, setRemainingMs] = useState(SessionConfig.warningCountdownMs);
  const [staying, setStaying] = useState(false);
  const [stayError, setStayError] = useState<string | null>(null);
  const lastActivityAt = useRef<number>(Date.now());
  const warnedRef = useRef(false);
  const channelRef = useRef<BroadcastChannel | null>(null);
  const tickTimerRef = useRef<number | null>(null);
  const didFireExpired = useRef(false);

  const resetLastActivity = useCallback(
    (ts?: number, remote = false) => {
      const t = ts ?? Date.now();
      lastActivityAt.current = t;
      warnedRef.current = false;
      didFireExpired.current = false;
      setVisible(false);
      setStayError(null);
      if (!remote && channelRef.current) {
        try {
          channelRef.current.postMessage({ type: 'reset', ts: t } satisfies SessionCtrlEvents);
        } catch (_) {
          /* noop */
        }
      }
    },
    [],
  );

  const onMeaningful = useCallback(
    () => {
      resetLastActivity(Date.now(), false);
    },
    [resetLastActivity],
  );

  // Setup broadcast + storage listener for multi-tab consistency
  useEffect(() => {
    if (!isBrowser) return;

    let ch: BroadcastChannel | null = null;
    try {
      ch = new BroadcastChannel(CHANNEL_NAME);
      channelRef.current = ch;
    } catch {
      ch = null;
    }

    const onMsg = (ev: MessageEvent) => {
      const data = ev.data as SessionCtrlEvents;
      if (!data || typeof data !== 'object' || typeof data.type !== 'string') return;
      switch (data.type) {
        case 'reset':
        case 'keepalive':
          resetLastActivity(data.ts, true);
          break;
        case 'stay':
          resetLastActivity(data.ts, true);
          break;
        case 'expired':
        case 'logout':
          if (!didFireExpired.current) {
            didFireExpired.current = true;
            setVisible(false);
          }
          break;
        case 'show':
          if (!visible) {
            setRemainingMs(SessionConfig.warningCountdownMs);
            setVisible(true);
          }
          break;
        case 'hide':
          setVisible(false);
          break;
      }
    };
    ch?.addEventListener('message', onMsg);

    const onStorage = (ev: StorageEvent) => {
      if (ev.key === IDLE_EVENT_KEY && ev.newValue) {
        try {
          const parsed = JSON.parse(ev.newValue) as SessionCtrlEvents & { ts: number };
          if (parsed.type === 'reset' || parsed.type === 'keepalive' || parsed.type === 'stay') {
            resetLastActivity(parsed.ts, true);
          }
        } catch (_) {
          /* noop */
        }
      }
      if (ev.key === 'token' && ev.newValue === null) {
        setVisible(false);
      }
    };
    window.addEventListener('storage', onStorage);

    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        resetLastActivity(Date.now(), true);
      }
    };
    document.addEventListener('visibilitychange', onVisibility);

    const listeners: Array<{ ev: keyof WindowEventMap; fn: EventListener }> = [];
    const addSafe = (ev: keyof WindowEventMap) => {
      const fn: EventListener = () => onMeaningful();
      window.addEventListener(ev, fn, { passive: true, capture: true });
      listeners.push({ ev, fn });
    };
    MEANINGFUL_EVENTS.forEach(addSafe);

    return () => {
      ch?.removeEventListener('message', onMsg);
      try {
        ch?.close();
      } catch {
        /* noop */
      }
      window.removeEventListener('storage', onStorage);
      document.removeEventListener('visibilitychange', onVisibility);
      listeners.forEach(({ ev, fn }) => window.removeEventListener(ev, fn, true));
    };
  }, [onMeaningful, resetLastActivity, visible]);

  // Main idle countdown + warning timer
  useEffect(() => {
    if (!isBrowser) return;
    const TICK = 1000;
    const run = () => {
      if (!auth.isAuthenticated) {
        setVisible(false);
        return;
      }
      const now = Date.now();
      const loginAt = readLoginAt();
      const absoluteElapsed = loginAt ? now - loginAt : 0;
      const idleElapsed = now - lastActivityAt.current;
      const absoluteRemaining = Math.max(0, SessionConfig.absoluteSessionMs - absoluteElapsed);

      // Absolute lifetime: expire regardless of activity
      if (absoluteRemaining <= 0) {
        if (!didFireExpired.current) {
          didFireExpired.current = true;
          try {
            channelRef.current?.postMessage({ type: 'expired', ts: now } satisfies SessionCtrlEvents);
          } catch (_) {
            /* noop */
          }
          void auth.logout('SESSION_EXPIRED').catch(() => {});
          setVisible(false);
        }
        return;
      }

      const warningStartAt = SessionConfig.idleTimeoutMs - SessionConfig.warningCountdownMs;
      if (idleElapsed >= SessionConfig.idleTimeoutMs) {
        if (!didFireExpired.current) {
          didFireExpired.current = true;
          try {
            channelRef.current?.postMessage({ type: 'expired', ts: now } satisfies SessionCtrlEvents);
          } catch (_) {
            /* noop */
          }
          void auth.logout('SESSION_EXPIRED').catch(() => {});
        }
        setVisible(false);
        return;
      }

      if (idleElapsed >= warningStartAt) {
        const leftMs = Math.max(0, SessionConfig.idleTimeoutMs - idleElapsed);
        setRemainingMs(Math.min(leftMs, absoluteRemaining));
        if (!warnedRef.current) {
          warnedRef.current = true;
          setVisible(true);
          setStayError(null);
          try {
            channelRef.current?.postMessage({ type: 'show', ts: now } satisfies SessionCtrlEvents);
          } catch (_) {
            /* noop */
          }
        }
      } else if (warnedRef.current) {
        // remote tab reset activity
        warnedRef.current = false;
        setVisible(false);
      }
    };
    tickTimerRef.current = window.setInterval(run, TICK);
    const t0 = window.setTimeout(run, 100);
    return () => {
      if (tickTimerRef.current) window.clearInterval(tickTimerRef.current);
      window.clearTimeout(t0);
    };
  }, [auth]);

  const handleStay = useCallback(async () => {
    setStaying(true);
    setStayError(null);
    try {
      const ok = await auth.refresh();
      if (ok) {
        const ts = Date.now();
        resetLastActivity(ts, false);
        try {
          channelRef.current?.postMessage({ type: 'stay', ts } satisfies SessionCtrlEvents);
          if (isBrowser) {
            localStorage.setItem(IDLE_EVENT_KEY, JSON.stringify({ type: 'stay', ts }));
          }
        } catch (_) {
          /* noop */
        }
      } else {
        setStayError('Your session has expired. Please sign in again.');
        await auth.logout('SESSION_EXPIRED');
      }
    } catch {
      setStayError('Unable to renew session. Please sign in again.');
      void auth.logout('SESSION_EXPIRED').catch(() => {});
    } finally {
      setStaying(false);
    }
  }, [auth, resetLastActivity]);

  const handleSignOut = useCallback(async () => {
    setVisible(false);
    const role = (auth.user?.role ?? null) as Role | null;
    const loginUrl = mapRoleToLogin(role);
    try {
      channelRef.current?.postMessage({ type: 'logout', ts: Date.now() } satisfies SessionCtrlEvents);
    } catch (_) {
      /* noop */
    }
    try {
      await auth.logout('LOGOUT');
    } catch {
      if (isBrowser && window.location.pathname !== loginUrl) {
        window.location.assign(`${window.location.origin}${loginUrl}`);
      }
    }
  }, [auth]);

  if (!auth.isAuthenticated) return null;
  if (!visible) return null;

  const timeText = formatTime(remainingMs);
  const titleId = 'session-expiry-title';
  const descId = 'session-expiry-desc';
  const countdownId = 'session-expiry-countdown';

  return (
    <div
      style={{ zIndex: 'var(--z-overlay-gate)' }}
      className="ds-fade-in fixed inset-0 flex items-center justify-center bg-ink-900/50 px-4 py-8 backdrop-blur-sm"
      role="alertdialog"
      aria-modal="true"
      aria-labelledby={titleId}
      aria-describedby={`${descId} ${countdownId}`}
    >
      <div className="ds-scale-in w-full max-w-md overflow-hidden rounded-panel border border-line-200 bg-surface shadow-modal">
        <div className="p-6 sm:p-8">
          <div className="flex items-start gap-4">
            <div className="shrink-0 rounded-full bg-warning-soft p-3 ring-1 ring-warning-line">
              <Clock className="h-6 w-6 text-warning" aria-hidden="true" />
            </div>
            <div className="min-w-0 flex-1">
              <h2 id={titleId} className="text-section text-ink-900">
                Your session is about to expire
              </h2>
              <p id={descId} className="mt-2 text-body-sm text-ink-600">
                For your security, you will be signed out shortly due to inactivity.
              </p>
              <div
                id={countdownId}
                aria-live="polite"
                aria-atomic="true"
                className="mt-4 inline-flex items-center gap-3 rounded-control border border-warning-line bg-warning-soft px-4 py-3 text-warning"
              >
                <span className="text-body-sm font-medium">Your session will expire in</span>
                <span className="font-mono text-2xl font-bold tracking-widest tabular-nums" aria-hidden="false">
                  {timeText}
                </span>
              </div>
              {stayError && (
                <Alert tone="danger" className="mt-4">
                  {stayError}
                </Alert>
              )}
            </div>
          </div>
          <div className="mt-6 flex flex-col-reverse sm:flex-row sm:justify-end sm:gap-3">
            <Button
              type="button"
              variant="secondary"
              onClick={handleSignOut}
              disabled={staying}
              className="mt-3 sm:mt-0"
            >
              Sign Out Now
            </Button>
            <Button
              type="button"
              onClick={handleStay}
              loading={staying}
            >
              {staying ? 'Renewing…' : 'Stay Signed In'}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
};

export default SessionInactivityModal;
