import React, { useEffect, useRef, useState } from 'react';
import api, { apiErrorMessage } from '../../services/api';
import { ShieldCheck, ArrowLeft, KeyRound, RefreshCw } from 'lucide-react';
import { Alert, Button, Field, Input } from '../ui';
import type { ButtonAccent } from '../ui';

/**
 * SECOND-FACTOR (TOTP) CHALLENGE STEP — shared by all three login pages.
 * ---------------------------------------------------------------------------
 * The password step returned `{ mfaRequired: true, challengeToken }` instead of a
 * session, so no access token and no refresh cookie exist yet. This step POSTs
 * the one-time code (or a recovery code) plus the short-lived challenge token to
 * the PUBLIC endpoint `POST /auth/mfa/challenge`. ONLY on a verified second
 * factor does the server mint the real session (access token + HttpOnly refresh
 * cookie), which the parent login page then installs via `useAuth().login()`.
 *
 * The challenge token is single-use and expires after 5 minutes: a failed code
 * consumes it, so a failed attempt must send the user back to re-enter their
 * password rather than silently retrying the same token.
 */

export type MfaLoginVariant = 'brand' | 'admin' | 'bursary';

interface Props {
  /** Short-lived, single-use token proving the password step passed. */
  challengeToken: string;
  /** Called with the freshly minted session once the second factor verifies. */
  onVerified: (result: { token: string; user: any; expiresInMs?: number }) => void;
  /** Return to the password form (the challenge token has been consumed/failed). */
  onBack: () => void;
  /** Restrained portal accent matching the hosting login page. */
  variant?: MfaLoginVariant;
  /** Optional masked account hint (e.g. "a•••@bellsuniversity.edu.ng"). */
  accountHint?: string;
}

interface VariantTheme {
  accent: ButtonAccent;
  chip: string;
  icon: string;
}

const THEMES: Record<MfaLoginVariant, VariantTheme> = {
  brand: { accent: 'brand', chip: 'bg-brand-50', icon: 'text-brand-600' },
  admin: { accent: 'navy', chip: 'bg-line-100', icon: 'text-navy-700' },
  bursary: { accent: 'gold', chip: 'bg-gold-50', icon: 'text-gold-600' },
};

const MfaChallengeStep: React.FC<Props> = ({
  challengeToken,
  onVerified,
  onBack,
  variant = 'brand',
  accountHint,
}) => {
  const t = THEMES[variant];
  const [code, setCode] = useState('');
  const [recoveryMode, setRecoveryMode] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, [recoveryMode]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (loading) return;
    const value = code.trim();
    if (!value) {
      setError('Enter the 6-digit code from your authenticator app.');
      return;
    }
    setLoading(true);
    setError('');
    try {
      const res = await api.post('/auth/mfa/challenge', {
        challengeToken,
        code: value,
      });
      const token = res?.data?.token ?? res?.data?.accessToken;
      const user = res?.data?.data?.user;
      if (!token || !user) {
        setError('Verification succeeded but the session could not be started. Please log in again.');
        return;
      }
      onVerified({ token, user, expiresInMs: res?.data?.expiresInMs });
    } catch (err: any) {
      // 401 → wrong/expired/replayed code (the token is now consumed);
      // 429 → locked out; 503 → replay-protection store down.
      setError(
        apiErrorMessage(
          err,
          'That code was not accepted. Please try again or use a recovery code.',
        ),
      );
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="text-center">
      <span
        className={`mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-control ${t.chip}`}
      >
        <ShieldCheck className={`h-6 w-6 ${t.icon}`} />
      </span>
      <h1 className="text-page-title text-ink-900">Two-factor verification</h1>
      <p className="mx-auto mt-1.5 max-w-xs text-body-sm text-ink-500">
        {recoveryMode
          ? 'Enter one of the recovery codes you saved when you enabled two-factor authentication.'
          : 'Enter the 6-digit code from your authenticator app to finish signing in.'}
      </p>
      {accountHint && !recoveryMode && (
        <p className="mt-1 text-caption text-ink-500">
          Signing in as <span className="font-semibold text-ink-700">{accountHint}</span>
        </p>
      )}

      {error && (
        <Alert tone="danger" className="mt-5 text-left">
          {error}
        </Alert>
      )}

      <form onSubmit={submit} className="mt-6 space-y-4 text-left">
        <Field label={recoveryMode ? 'Recovery code' : 'Authentication code'}>
          <Input
            ref={inputRef}
            type="text"
            value={code}
            onChange={(e) => setCode(e.target.value)}
            inputMode={recoveryMode ? 'text' : 'numeric'}
            autoComplete="one-time-code"
            autoCapitalize={recoveryMode ? 'characters' : 'off'}
            spellCheck={false}
            maxLength={recoveryMode ? 24 : 6}
            placeholder={recoveryMode ? 'XXXXX-XXXXX' : '••••••'}
            className="text-center font-mono tracking-[0.35em]"
            disabled={loading}
          />
        </Field>

        <Button
          type="submit"
          accent={t.accent}
          size="lg"
          fullWidth
          loading={loading}
          disabled={loading || !code.trim()}
          leadingIcon={<KeyRound className="h-4 w-4" />}
        >
          {loading ? 'Verifying…' : 'Verify & continue'}
        </Button>
      </form>

      <div className="mt-5 flex flex-col items-center justify-center gap-3 text-body-sm sm:flex-row">
        <button
          type="button"
          onClick={() => {
            setRecoveryMode((m) => !m);
            setCode('');
            setError('');
          }}
          className="inline-flex items-center gap-1.5 font-medium text-ink-500 transition-colors hover:text-ink-700"
        >
          <RefreshCw className="h-3.5 w-3.5" />
          {recoveryMode ? 'Use authenticator code' : 'Use a recovery code'}
        </button>
        <span className="hidden text-line-300 sm:inline">·</span>
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-1.5 font-medium text-brand-600 transition-colors hover:text-brand-700"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Back to login
        </button>
      </div>
    </div>
  );
};

MfaChallengeStep.displayName = 'MfaChallengeStep';

export default MfaChallengeStep;
