import React, { useCallback, useEffect, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import api, { apiErrorMessage } from '../../services/api';
import {
  ShieldCheck,
  ShieldOff,
  Copy,
  Check,
  KeyRound,
  Smartphone,
  RefreshCw,
  AlertTriangle,
  CheckCircle2,
  Download,
} from 'lucide-react';
import { Alert, Badge, Button, Card, Field, Input, Spinner } from '../ui';
import { cn } from '../../lib/cn';

/**
 * TWO-FACTOR AUTHENTICATION MANAGEMENT PANEL
 * ---------------------------------------------------------------------------
 * Self-service MFA surface backed by the authenticated endpoints (mounted behind
 * `protectSelfService`, so a staff account that is REQUIRED to enrol but has not
 * yet done so can still reach it):
 *   • GET  /auth/mfa/status                          — current state
 *   • POST /auth/mfa/setup                           — generate a pending secret
 *   • POST /auth/mfa/enable          { code }        — confirm + issue recovery codes
 *   • POST /auth/mfa/disable         { password }    — remove the factor (refused
 *                                                       by the server when the
 *                                                       account is REQUIRED to keep one)
 *   • POST /auth/mfa/recovery-codes/regenerate { password }
 *
 * The TOTP secret is displayed ONLY while enrolling (as a QR code and a manual
 * key) and is never persisted client-side. Recovery codes are shown ONCE, after
 * which the server stores only bcrypt hashes.
 */

type MfaEnforcement = 'staff' | 'all' | 'off';

export interface MfaStatusData {
  enabled: boolean;
  enrolledAt: string | null;
  recoveryCodesRemaining: number;
  required: boolean;
  enforcement: MfaEnforcement;
}

interface SetupData {
  secret: string;
  otpauthUrl: string;
  issuer: string;
  digits: number;
  period: number;
}

interface Props {
  /** Called after the factor is switched on (so a host gate can unblock). */
  onEnabled?: () => void;
  /** Called after the factor is switched off. */
  onDisabled?: () => void;
  /** Compact spacing for embedding into the blocking enrolment gate. */
  dense?: boolean;
}

type Phase = 'loading' | 'ready' | 'error';

const formatManualKey = (secret: string): string =>
  (secret.match(/.{1,4}/g) ?? [secret]).join(' ');

const formatDateTime = (value?: string | null): string => {
  if (!value) return '—';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
};

const MfaEnrollmentPanel: React.FC<Props> = ({ onEnabled, onDisabled, dense }) => {
  const [status, setStatus] = useState<MfaStatusData | null>(null);
  const [phase, setPhase] = useState<Phase>('loading');
  const [loadError, setLoadError] = useState<string | null>(null);

  const [setup, setSetup] = useState<SetupData | null>(null);
  const [enableCode, setEnableCode] = useState('');
  const [newCodes, setNewCodes] = useState<string[] | null>(null);

  const [proofPassword, setProofPassword] = useState('');
  const [pendingAction, setPendingAction] = useState<'none' | 'disable' | 'regenerate'>('none');

  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [copied, setCopied] = useState<'secret' | 'codes' | null>(null);

  const loadStatus = useCallback(async () => {
    setPhase('loading');
    setLoadError(null);
    try {
      const res = await api.get('/auth/mfa/status');
      setStatus((res?.data?.data ?? null) as MfaStatusData | null);
      setPhase('ready');
    } catch (err: any) {
      setLoadError(apiErrorMessage(err, 'Unable to load your two-factor settings.'));
      setPhase('error');
    }
  }, []);

  useEffect(() => {
    loadStatus();
  }, [loadStatus]);

  const copy = async (text: string, kind: 'secret' | 'codes') => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(kind);
      window.setTimeout(() => setCopied(null), 2000);
    } catch {
      /* clipboard unavailable — the value stays selectable on screen */
    }
  };

  const handleStartSetup = async () => {
    setBusy(true);
    setActionError(null);
    setNotice(null);
    try {
      const res = await api.post('/auth/mfa/setup', {});
      setSetup((res?.data?.data ?? null) as SetupData | null);
      setEnableCode('');
    } catch (err: any) {
      setActionError(apiErrorMessage(err, 'Could not start two-factor setup. Please try again.'));
    } finally {
      setBusy(false);
    }
  };

  const handleEnable = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const code = enableCode.trim();
    if (!code) {
      setActionError('Enter the 6-digit code shown in your authenticator app.');
      return;
    }
    setBusy(true);
    setActionError(null);
    try {
      const res = await api.post('/auth/mfa/enable', { code });
      const codes: string[] = res?.data?.data?.recoveryCodes ?? [];
      setNewCodes(codes);
      setSetup(null);
      setEnableCode('');
      setStatus((prev) => (prev ? { ...prev, enabled: true, recoveryCodesRemaining: codes.length } : prev));
    } catch (err: any) {
      setActionError(apiErrorMessage(err, 'That code was not accepted. Check your device clock and try again.'));
    } finally {
      setBusy(false);
    }
  };

  const handleProofSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy || pendingAction === 'none') return;
    if (!proofPassword.trim()) {
      setActionError('Enter your current password to continue.');
      return;
    }
    setBusy(true);
    setActionError(null);
    try {
      if (pendingAction === 'disable') {
        await api.post('/auth/mfa/disable', { password: proofPassword });
        setProofPassword('');
        setPendingAction('none');
        setNotice('Two-factor authentication has been disabled.');
        await loadStatus();
        onDisabled?.();
      } else {
        const res = await api.post('/auth/mfa/recovery-codes/regenerate', { password: proofPassword });
        const codes: string[] = res?.data?.data?.recoveryCodes ?? [];
        setProofPassword('');
        setPendingAction('none');
        setNewCodes(codes);
        setStatus((prev) => (prev ? { ...prev, recoveryCodesRemaining: codes.length } : prev));
      }
    } catch (err: any) {
      setActionError(apiErrorMessage(err, 'The operation could not be completed. Please try again.'));
    } finally {
      setBusy(false);
    }
  };

  const finishRecoveryView = () => {
    setNewCodes(null);
    setNotice('Two-factor authentication is active. Store your recovery codes somewhere safe.');
    onEnabled?.();
  };

  const downloadCodes = () => {
    if (!newCodes) return;
    const body = [
      'Bells University Payment Portal — two-factor recovery codes',
      `Generated: ${new Date().toISOString()}`,
      'Each code can be used once. Keep them somewhere safe and offline.',
      '',
      ...newCodes,
      '',
    ].join('\n');
    const blob = new Blob([body], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'bells-mfa-recovery-codes.txt';
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 5000);
  };

  const cardPad = dense ? 'p-5' : 'p-6';

  // ---------------------------------------------------------------- loading
  if (phase === 'loading') {
    return (
      <Card className={cardPad}>
        <div className="flex h-24 items-center justify-center gap-2 text-body-sm text-ink-400">
          <Spinner className="h-4 w-4" /> Loading two-factor settings…
        </div>
      </Card>
    );
  }

  if (phase === 'error') {
    return (
      <Alert
        tone="danger"
        title="Two-factor settings unavailable"
        action={
          <button
            type="button"
            onClick={loadStatus}
            className="inline-flex items-center gap-1.5 text-body-sm font-semibold text-danger hover:opacity-80"
          >
            <RefreshCw className="h-3.5 w-3.5" /> Retry
          </button>
        }
      >
        {loadError}
      </Alert>
    );
  }

  // --------------------------------------------------- recovery codes (once)
  if (newCodes) {
    const codesText = newCodes.join('\n');
    return (
      <Card className={cardPad}>
        <header className="mb-4">
          <h3 className="flex items-center gap-2 text-card-title text-ink-900">
            <CheckCircle2 className="h-5 w-5 text-success" /> Save your recovery codes
          </h3>
          <p className="mt-1 text-body-sm leading-relaxed text-ink-600">
            These one-time codes let you sign in if you ever lose access to your authenticator
            app. Each code works once. <strong>They will not be shown again.</strong>
          </p>
        </header>

        <div className="rounded-card border border-line-200 bg-surface-muted p-4">
          <div className="grid grid-cols-2 gap-2 font-mono text-body-sm text-ink-900">
            {newCodes.map((code) => (
              <span key={code} className="select-all tracking-wider">{code}</span>
            ))}
          </div>
        </div>

        {actionError && (
          <Alert tone="danger" className="mt-4">{actionError}</Alert>
        )}

        <div className="mt-5 flex flex-wrap items-center gap-3">
          <Button
            variant="secondary"
            onClick={() => copy(codesText, 'codes')}
            leadingIcon={copied === 'codes' ? <Check className="h-4 w-4 text-success" /> : <Copy className="h-4 w-4" />}
          >
            {copied === 'codes' ? 'Copied' : 'Copy codes'}
          </Button>
          <Button
            variant="secondary"
            onClick={downloadCodes}
            leadingIcon={<Download className="h-4 w-4" />}
          >
            Download .txt
          </Button>
          <Button
            onClick={finishRecoveryView}
            leadingIcon={<CheckCircle2 className="h-4 w-4" />}
            className="ml-auto"
          >
            I have saved these codes
          </Button>
        </div>
      </Card>
    );
  }

  // -------------------------------------------------------------- setup flow
  if (setup) {
    return (
      <Card className={cardPad}>
        <header className="mb-4">
          <h3 className="flex items-center gap-2 text-card-title text-ink-900">
            <Smartphone className="h-5 w-5 text-brand-600" /> Set up your authenticator
          </h3>
          <p className="mt-1 text-body-sm leading-relaxed text-ink-600">
            Scan the QR code with an authenticator app (Google Authenticator, Authy, Microsoft
            Authenticator, 1Password), then enter the 6-digit code it shows.
          </p>
        </header>

        <div className="flex flex-col items-start gap-6 sm:flex-row">
          <div className="mx-auto shrink-0 rounded-card border border-line-200 bg-surface p-3 sm:mx-0">
            <QRCodeSVG value={setup.otpauthUrl} size={172} level="M" marginSize={2} aria-label="Two-factor QR code" />
          </div>

          <div className="min-w-0 flex-1">
            <p className="mb-1.5 text-caption font-semibold uppercase tracking-wider text-ink-500">
              Can&apos;t scan? Enter this key manually
            </p>
            <div className="flex items-center gap-2">
              <code className="flex-1 truncate rounded-control border border-line-200 bg-surface-muted px-3 py-2 font-mono text-body-sm text-ink-900">
                {formatManualKey(setup.secret)}
              </code>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => copy(setup.secret, 'secret')}
                leadingIcon={copied === 'secret' ? <Check className="h-4 w-4 text-success" /> : <Copy className="h-4 w-4" />}
              >
                {copied === 'secret' ? 'Copied' : 'Copy'}
              </Button>
            </div>
            <p className="mt-1.5 text-caption text-ink-500">
              Account: <span className="font-medium text-ink-700">{setup.issuer}</span> ·
              Type: time-based ({setup.digits} digits, {setup.period}s)
            </p>

            <form onSubmit={handleEnable} className="mt-4 space-y-3">
              <Field label="Enter the 6-digit code from your app" htmlFor="mfa-enable-code">
                <Input
                  id="mfa-enable-code"
                  type="text"
                  value={enableCode}
                  onChange={(e) => setEnableCode(e.target.value)}
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                  placeholder="••••••"
                  className="text-center font-mono text-lg tracking-[0.5em] sm:w-48"
                  disabled={busy}
                />
              </Field>

              {actionError && (
                <Alert tone="danger">{actionError}</Alert>
              )}

              <div className="flex flex-wrap items-center gap-3">
                <Button
                  type="submit"
                  disabled={busy || !enableCode.trim()}
                  loading={busy}
                  leadingIcon={<KeyRound className="h-4 w-4" />}
                >
                  {busy ? 'Verifying…' : 'Verify & enable'}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => { setSetup(null); setEnableCode(''); setActionError(null); }}
                >
                  Cancel
                </Button>
              </div>
            </form>
          </div>
        </div>
      </Card>
    );
  }

  // ----------------------------------------------------------------- enabled
  const enabled = status?.enabled === true;

  return (
    <Card className={cardPad}>
      <header className="mb-4 flex items-start justify-between gap-4">
        <div>
          <h3 className="flex items-center gap-2 text-card-title text-ink-900">
            <ShieldCheck className={cn('h-5 w-5', enabled ? 'text-success' : 'text-ink-400')} />
            Two-Factor Authentication
          </h3>
          <p className="mt-1 text-body-sm text-ink-500">
            {enabled
              ? 'Your account is protected by a time-based one-time code.'
              : 'Add a second step to your sign-in using an authenticator app.'}
          </p>
        </div>
        <Badge
          tone={enabled ? 'success' : status?.required ? 'danger' : 'neutral'}
          className="shrink-0"
        >
          {enabled ? 'On' : status?.required ? 'Required' : 'Off'}
        </Badge>
      </header>

      {notice && (
        <Alert tone="success" className="mb-4">{notice}</Alert>
      )}
      {actionError && (
        <Alert tone="danger" className="mb-4">{actionError}</Alert>
      )}

      {enabled ? (
        <>
          <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="rounded-card border border-line-200 bg-surface-muted px-3 py-2">
              <dt className="text-caption font-semibold uppercase tracking-wider text-ink-500">Enabled on</dt>
              <dd className="mt-0.5 font-medium text-ink-900">{formatDateTime(status?.enrolledAt)}</dd>
            </div>
            <div className="rounded-card border border-line-200 bg-surface-muted px-3 py-2">
              <dt className="text-caption font-semibold uppercase tracking-wider text-ink-500">Recovery codes left</dt>
              <dd className="mt-0.5 font-medium text-ink-900">
                {status?.recoveryCodesRemaining ?? 0}
                {typeof status?.recoveryCodesRemaining === 'number' && status.recoveryCodesRemaining <= 2 && (
                  <span className="ml-2 text-caption font-semibold text-warning">running low — regenerate</span>
                )}
              </dd>
            </div>
          </dl>

          {pendingAction === 'none' ? (
            <div className="mt-5 flex flex-wrap items-center gap-3">
              <Button
                variant="secondary"
                onClick={() => { setPendingAction('regenerate'); setProofPassword(''); setActionError(null); setNotice(null); }}
                leadingIcon={<RefreshCw className="h-4 w-4" />}
              >
                Regenerate recovery codes
              </Button>
              {status?.required ? (
                <span className="inline-flex items-center gap-1.5 text-caption text-ink-500">
                  <ShieldCheck className="h-3.5 w-3.5" />
                  Required for your role — cannot be turned off.
                </span>
              ) : (
                <Button
                  variant="destructive"
                  onClick={() => { setPendingAction('disable'); setProofPassword(''); setActionError(null); setNotice(null); }}
                  leadingIcon={<ShieldOff className="h-4 w-4" />}
                >
                  Turn off
                </Button>
              )}
            </div>
          ) : (
            <form onSubmit={handleProofSubmit} className="mt-5 rounded-card border border-line-200 bg-surface-muted p-4">
              <p className="mb-2 text-body-sm font-semibold text-ink-700">
                {pendingAction === 'disable'
                  ? 'Confirm your password to turn off two-factor authentication'
                  : 'Confirm your password to generate new recovery codes'}
              </p>
              <div className="flex items-center gap-2">
                <div className="flex-1">
                  <Input
                    type="password"
                    value={proofPassword}
                    onChange={(e) => setProofPassword(e.target.value)}
                    autoComplete="current-password"
                    placeholder="Current password"
                    disabled={busy}
                  />
                </div>
                <Button
                  type="submit"
                  variant={pendingAction === 'disable' ? 'destructive' : 'primary'}
                  disabled={busy || !proofPassword.trim()}
                  loading={busy}
                  leadingIcon={<KeyRound className="h-4 w-4" />}
                >
                  {pendingAction === 'disable' ? 'Turn off' : 'Regenerate'}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => { setPendingAction('none'); setProofPassword(''); setActionError(null); }}
                >
                  Cancel
                </Button>
              </div>
              <p className="mt-2 text-caption text-ink-500">
                You can alternatively use a current 6-digit code instead of your password.
              </p>
            </form>
          )}
        </>
      ) : (
        <div className="flex flex-wrap items-center gap-3">
          <Button
            onClick={handleStartSetup}
            disabled={busy}
            loading={busy}
            leadingIcon={<ShieldCheck className="h-4 w-4" />}
          >
            {busy ? 'Preparing…' : 'Set up two-factor authentication'}
          </Button>
          {status?.required && (
            <span className="inline-flex items-center gap-1.5 text-caption text-danger">
              <AlertTriangle className="h-3.5 w-3.5" /> Required for your role before you can continue.
            </span>
          )}
        </div>
      )}
    </Card>
  );
};

MfaEnrollmentPanel.displayName = 'MfaEnrollmentPanel';

export default MfaEnrollmentPanel;
