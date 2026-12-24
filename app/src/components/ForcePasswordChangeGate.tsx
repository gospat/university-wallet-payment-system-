import React, { useState, useEffect, useRef } from 'react';
import { useAuth } from '../context/AuthContext';
import api from '../services/api';
import {
  CheckCircle2,
  XCircle,
  LogOut,
  KeyRound,
  Lock,
} from 'lucide-react';
import PasswordInput from './ui/PasswordInput';
import { Alert, Button, Card } from './ui';
import { cn } from '../lib/cn';

const StrengthBar: React.FC<{ score: number }> = ({ score }) => {
  const widths = ['w-1/4', 'w-2/4', 'w-3/4', 'w-full'];
  const colors = ['bg-danger', 'bg-warning', 'bg-warning', 'bg-success'];
  const idx = Math.max(0, Math.min(3, score - 1));
  return (
    <div className="h-1.5 w-full overflow-hidden rounded-full bg-surface-muted">
      <div className={`h-full transition-all duration-[var(--dur-page)] ease-standard ${score > 0 ? widths[idx] + ' ' + colors[idx] : 'w-0'}`} />
    </div>
  );
};

const scorePassword = (p: string): { score: number; label: string; hint?: string } => {
  if (!p) return { score: 0, label: 'Empty' };
  let s = 0;
  if (p.length >= 8) s++;
  if (/[A-Z]/.test(p) && /[a-z]/.test(p)) s++;
  if (/\d/.test(p)) s++;
  if (/[^A-Za-z0-9]/.test(p)) s++;
  if (s === 1) return { score: s, label: 'Weak', hint: 'Add more variety (uppercase, digits, symbols)' };
  if (s === 2) return { score: s, label: 'Fair', hint: 'Mix in a digit or symbol' };
  if (s === 3) return { score: s, label: 'Good' };
  return { score: s, label: 'Strong' };
};

export const ForcePasswordChangeGate: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { user, token, logout, clearMustChangePassword } = useAuth();
  const blocked = user?.role === 'STUDENT' && user?.mustChangePassword === true && !!token;

  const [currentPw, setCurrentPw] = useState('');
  const [newPw, setNewPw] = useState('');
  const [confirmPw, setConfirmPw] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [formErr, setFormErr] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);
  const submittedRef = useRef(false);

  useEffect(() => {
    if (!blocked) {
      setCurrentPw(''); setNewPw(''); setConfirmPw('');
      setFormErr(null); setSuccess(false); submittedRef.current = false;
    }
  }, [blocked]);

  const newScore = scorePassword(newPw);

  const strengthLabelTone =
    newScore.score === 0 ? 'text-ink-400'
    : newScore.score === 1 ? 'text-danger'
    : newScore.score <= 3 ? 'text-warning'
    : 'text-success';

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submittedRef.current) return;
    setFormErr(null);

    if (!currentPw.trim()) {
      setFormErr('Enter your current (temporary) password.');
      return;
    }
    if (newPw.length < 8) {
      setFormErr('New password must be at least 8 characters.');
      return;
    }
    if (newScore.score < 2) {
      setFormErr('New password is too weak — add uppercase + digits or symbols.');
      return;
    }
    if (newPw !== confirmPw) {
      setFormErr('New passwords do not match.');
      return;
    }
    if (newPw === currentPw) {
      setFormErr('New password must differ from your temporary password.');
      return;
    }

    submittedRef.current = true;
    setSubmitting(true);
    try {
      await api.patch('/auth/change-password', {
        currentPassword: currentPw,
        newPassword: newPw,
      });
      clearMustChangePassword();
      setSuccess(true);
      setTimeout(() => {
        setSuccess(false);
      }, 2500);
    } catch (err: any) {
      const msg =
        err?.response?.data?.message ||
        err?.message ||
        'Could not change password — please try again.';
      setFormErr(msg);
    } finally {
      setSubmitting(false);
      submittedRef.current = false;
    }
  };

  if (!blocked) return <>{children}</>;

  return (
    <div
      className="fixed inset-0 flex items-center justify-center bg-page p-4 sm:p-6"
      style={{ zIndex: 'var(--z-overlay-gate)' }}
    >
      <div className="relative w-full max-w-lg">
        <Card className="overflow-hidden">
          <div className="border-b border-line-100 p-6 sm:p-8">
            <div className="flex items-start gap-4">
              <span className="flex h-14 w-14 shrink-0 items-center justify-center rounded-control bg-brand-50 text-brand-600">
                <KeyRound className="h-7 w-7" />
              </span>
              <div className="min-w-0 flex-1">
                <h2 className="text-section text-ink-900">
                  Action required — set your password
                </h2>
                <p className="mt-1 text-body-sm text-ink-500">
                  Hi {user?.firstName ?? 'there'}, an admin recently reset your password.
                  For security, you <strong>must</strong> choose a new personal password
                  before you can access anything else.
                </p>
              </div>
            </div>
          </div>

          {success ? (
            <div className="space-y-5 px-6 py-12 text-center sm:px-8">
              <div className="mx-auto flex h-20 w-20 items-center justify-center rounded-full bg-success-soft text-success">
                <CheckCircle2 className="h-10 w-10" />
              </div>
              <div>
                <div className="text-page-title text-ink-900">
                  Password updated
                </div>
                <div className="mt-1 text-body-sm text-ink-600">
                  Taking you to your dashboard…
                </div>
              </div>
            </div>
          ) : (
            <form onSubmit={submit} className="space-y-5 px-6 py-7 sm:px-8">
              <Alert tone="warning" title="You are locked until this is done">
                All portals, payments, and receipts are hidden. Logout is always available below.
              </Alert>

              <PasswordInput
                label="Temporary password"
                value={currentPw}
                autoFocus
                onChange={(e) => setCurrentPw(e.target.value)}
                autoComplete="current-password"
                placeholder="Paste or type the password given to you"
              />

              <div className="space-y-1.5">
                <PasswordInput
                  label="New password"
                  value={newPw}
                  onChange={(e) => setNewPw(e.target.value)}
                  autoComplete="new-password"
                  placeholder="At least 8 chars with uppercase, digit, symbol"
                />
                <StrengthBar score={newScore.score} />
                <div className="flex items-center justify-between gap-2">
                  <span className={cn('text-badge font-semibold uppercase tracking-wide', strengthLabelTone)}>
                    {newScore.label}
                  </span>
                  {newPw && newScore.hint && (
                    <span className="text-helper text-ink-500">{newScore.hint}</span>
                  )}
                </div>
              </div>

              <div className="space-y-1.5">
                <PasswordInput
                  label="Confirm new password"
                  value={confirmPw}
                  onChange={(e) => setConfirmPw(e.target.value)}
                  autoComplete="new-password"
                  placeholder="Re-type the same new password"
                />
                {confirmPw && (
                  confirmPw === newPw ? (
                    <div className="flex items-center gap-1 text-caption font-medium text-success">
                      <CheckCircle2 className="h-3.5 w-3.5" /> Passwords match
                    </div>
                  ) : (
                    <div className="flex items-center gap-1 text-caption font-medium text-danger">
                      <XCircle className="h-3.5 w-3.5" /> Passwords do not match
                    </div>
                  )
                )}
              </div>

              {formErr && (
                <Alert tone="danger">
                  <span className="whitespace-pre-line">{formErr}</span>
                </Alert>
              )}

              <div className="flex items-center justify-between gap-3 pt-2">
                <Button
                  type="button"
                  variant="ghost"
                  leadingIcon={<LogOut className="h-4 w-4" />}
                  onClick={() => logout('LOGOUT')}
                >
                  Log out
                </Button>
                <Button
                  type="submit"
                  loading={submitting}
                  leadingIcon={<Lock className="h-4 w-4" />}
                >
                  Update password
                </Button>
              </div>
            </form>
          )}
        </Card>

        <p className="mt-5 text-center text-caption text-ink-500">
          Need help? Contact the Bursary or Admin team for assistance.
        </p>
      </div>
    </div>
  );
};

export default ForcePasswordChangeGate;
