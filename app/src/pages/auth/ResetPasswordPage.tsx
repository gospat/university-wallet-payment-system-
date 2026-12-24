import React, { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowLeft, KeyRound, ShieldAlert, CheckCircle2 } from 'lucide-react';
import api from '../../services/api';
import PasswordInput, { scorePassword } from '../../components/ui/PasswordInput';
import { AuthLayout, AuthHeading } from '../../components/auth/AuthLayout';
import { Alert, Button } from '../../components/ui';

const ResetPasswordPage: React.FC = () => {
  const [searchParams] = useSearchParams();
  const token = searchParams.get('token') || '';
  const navigate = useNavigate();

  const [newPw, setNewPw] = useState('');
  const [confirmPw, setConfirmPw] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [expiredError, setExpiredError] = useState<boolean>(false);
  const [success, setSuccess] = useState(false);

  useEffect(() => {
    if (!token) {
      setExpiredError(true);
    }
  }, [token]);

  const score = useMemo(() => scorePassword(newPw), [newPw]);
  const mismatch = confirmPw.length > 0 && confirmPw !== newPw;
  const matchOk = confirmPw.length > 0 && confirmPw === newPw;
  const canSubmit =
    !submitting &&
    !!token &&
    newPw.length >= 8 &&
    confirmPw.length >= 8 &&
    confirmPw === newPw &&
    !success;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmit) return;
    setError(null);
    setExpiredError(false);
    setSubmitting(true);
    try {
      await api.post('/auth/reset-password', {
        token,
        newPassword: newPw,
        confirmPassword: confirmPw,
      });
      setSuccess(true);
    } catch (err: any) {
      const status = Number(err?.response?.status || 0);
      const msg = err?.response?.data?.message || err?.message || 'Could not reset password. Please try again.';
      if (status === 409) {
        setExpiredError(true);
      }
      setError(msg);
    } finally {
      setSubmitting(false);
    }
  };

  if (success) {
    return (
      <AuthLayout homeHref="/">
        <AuthHeading
          icon={<CheckCircle2 className="h-6 w-6" />}
          title="Password updated"
        />
        <Alert tone="success">
          Your new password is active. You can now log in using your email address and the
          password you just created.
        </Alert>
        <Button
          type="button"
          fullWidth
          className="mt-5"
          leadingIcon={<KeyRound className="h-4 w-4" />}
          onClick={() => navigate('/student/login')}
        >
          Go to Student Login
        </Button>
      </AuthLayout>
    );
  }

  if (expiredError && !submitting && !error) {
    return (
      <AuthLayout homeHref="/">
        <AuthHeading
          icon={<ShieldAlert className="h-6 w-6" />}
          title="Link expired or already used"
        />
        <Alert tone="warning">
          <p>
            This password reset link is no longer valid. It may have expired after 15
            minutes or was already used to set a new password.
          </p>
          <p>
            Please request a new password reset link below.
          </p>
        </Alert>
        <div className="mt-5 flex flex-wrap items-center gap-3">
          <Button
            type="button"
            leadingIcon={<KeyRound className="h-4 w-4" />}
            onClick={() => navigate('/forgot-password')}
          >
            Request new reset link
          </Button>
          <Button
            type="button"
            variant="secondary"
            leadingIcon={<ArrowLeft className="h-4 w-4" />}
            onClick={() => navigate('/student/login')}
          >
            Back to login
          </Button>
        </div>
      </AuthLayout>
    );
  }

  return (
    <AuthLayout homeHref="/">
      <div className="mb-5">
        <Link
          to="/student/login"
          className="inline-flex items-center gap-1.5 text-body-sm font-medium text-ink-500 transition-colors hover:text-ink-700"
        >
          <ArrowLeft className="h-4 w-4" />
          Back to login
        </Link>
      </div>

      <AuthHeading
        icon={<KeyRound className="h-6 w-6" />}
        title="Set a new password"
        description="Create a strong, unique password for your Bells University account. Your password must be at least 8 characters long."
      />

      {error && (
        <Alert tone="danger" className="mb-5">
          {error}
        </Alert>
      )}

      <form onSubmit={submit} className="space-y-5">
        <PasswordInput
          label="New Password"
          value={newPw}
          onChange={(e) => setNewPw(e.target.value)}
          autoComplete="new-password"
          placeholder="At least 8 characters with mixed case, digits and symbols"
          strength={score.level}
          showStrengthBar
          strengthHint={score.hint ?? null}
          inputClassName="px-3 py-3"
        />

        <PasswordInput
          label="Confirm New Password"
          value={confirmPw}
          onChange={(e) => setConfirmPw(e.target.value)}
          autoComplete="new-password"
          placeholder="Re-type the same new password"
          matchOk={matchOk}
          mismatch={mismatch}
          strengthHint={
            confirmPw
              ? confirmPw === newPw
                ? undefined
                : 'Passwords do not match.'
              : null
          }
          inputClassName="px-3 py-3"
        />

        <Alert tone="info" title="Password tips">
          <ul className="list-disc space-y-0.5 pl-5">
            <li>Use a mix of uppercase and lowercase letters</li>
            <li>Include at least one digit and one symbol (e.g. !, @, #, $)</li>
            <li>Avoid common passwords and personal information</li>
          </ul>
        </Alert>

        <Button
          type="submit"
          fullWidth
          loading={submitting}
          disabled={!canSubmit}
          leadingIcon={<KeyRound className="h-4 w-4" />}
        >
          {submitting ? 'Updating password…' : 'Update password'}
        </Button>

        {mismatch && (
          <p className="text-center text-caption font-medium text-danger">
            Passwords do not match — please fix them before submitting.
          </p>
        )}
      </form>
    </AuthLayout>
  );
};

ResetPasswordPage.displayName = 'ResetPasswordPage';

export default ResetPasswordPage;
