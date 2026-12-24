import React, { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Mail, ArrowLeft } from 'lucide-react';
import api from '../../services/api';
import { AuthLayout, AuthHeading } from '../../components/auth/AuthLayout';
import { Alert, Button, Field, Input } from '../../components/ui';

const ForgotPasswordPage: React.FC = () => {
  const [email, setEmail] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [success, setSuccess] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const navigate = useNavigate();

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting || success) return;
    setError(null);
    setSubmitting(true);
    try {
      const res = await api.post('/auth/forgot-password', { email: email.trim() });
      void res;
      setSuccess(true);
    } catch (err: any) {
      setError(
        err?.response?.data?.message ||
        err?.message ||
        'Could not process request. Please try again.',
      );
    } finally {
      setSubmitting(false);
    }
  };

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
        icon={<Mail className="h-6 w-6" />}
        title="Forgot your password?"
        description="Enter your registered email address and we'll send you a secure link to create a new password."
      />

      {success ? (
        <div className="space-y-5">
          <Alert tone="success" title="Check your inbox">
            <p>
              If <strong>{email || 'your email'}</strong> is registered in the system, a
              password reset link has been sent to it.
            </p>
            <p>
              The link will expire in 15 minutes. Please also check your spam or promotions
              folder if you do not see it within a few minutes.
            </p>
          </Alert>
          <div className="flex flex-wrap items-center gap-3">
            <Button
              type="button"
              onClick={() => navigate('/student/login')}
            >
              Return to login
            </Button>
            <Button
              type="button"
              variant="secondary"
              onClick={() => { setSuccess(false); setEmail(''); setError(null); }}
            >
              Send another request
            </Button>
          </div>
        </div>
      ) : (
        <form onSubmit={submit} className="space-y-5">
          <Field label="Registered Email Address" htmlFor="fpw-email" required>
            <Input
              id="fpw-email"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@bellsuniversity.edu.ng"
              autoComplete="email"
              autoFocus
              required
              leadingIcon={<Mail className="h-4.5 w-4.5" />}
            />
          </Field>

          {error && <Alert tone="danger">{error}</Alert>}

          <Alert tone="info" title="Security note">
            To protect your account, we will never tell you whether an email exists in our
            system or not. No email will be sent for unregistered addresses.
          </Alert>

          <Button
            type="submit"
            fullWidth
            loading={submitting}
            disabled={submitting || !email.trim()}
            leadingIcon={<Mail className="h-4 w-4" />}
          >
            {submitting ? 'Sending reset link…' : 'Send password reset link'}
          </Button>
        </form>
      )}
    </AuthLayout>
  );
};

ForgotPasswordPage.displayName = 'ForgotPasswordPage';

export default ForgotPasswordPage;
