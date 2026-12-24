import React, { useState } from 'react';
import api from '../../services/api';
import { useAuth } from '../../context/AuthContext';
import { useNavigate, useLocation, Link } from 'react-router-dom';
import { User, GraduationCap } from 'lucide-react';
import PasswordInput from '../../components/ui/PasswordInput';
import MfaChallengeStep from '../../components/security/MfaChallengeStep';
import { AuthLayout, AuthHeading } from '../../components/auth/AuthLayout';
import { Alert, Button, Field, Input } from '../../components/ui';

const StudentLogin: React.FC = () => {
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  // Non-empty only when the password step returned `mfaRequired` — the six-digit
  // second-factor step then replaces the credential form in the same card.
  const [mfaToken, setMfaToken] = useState<string | null>(null);
  const { login } = useAuth();
  const navigate = useNavigate();
  const location = useLocation() as { state?: { from?: string } };

  const finishLogin = (token: string, user: any) => {
    login(token, user);
    const base = '/student/dashboard';
    const raw = location.state?.from as string | undefined;
    const fromOk = raw && (raw === base || raw.startsWith('/student/'));
    const next = fromOk ? raw! : base;
    navigate(next, { replace: true });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (loading) return;
    setLoading(true);
    setError('');
    
    try {
      const res = await api.post('/auth/login', { identifier, password, audience: 'STUDENT' });
      
      if (res.data?.data?.user?.role !== 'STUDENT') {
        throw new Error('Incorrect matric number, email or password.');
      }

      // Password accepted but a TOTP second factor is required: no session was
      // minted. Collect the code before continuing.
      if (res.data?.mfaRequired) {
        setMfaToken(String(res.data.challengeToken));
        return;
      }

      finishLogin(res.data.token, res.data.data.user);
    } catch (err: any) {
      const serverMsg = err?.response?.data?.message;
      setError(serverMsg && String(serverMsg).trim() ? String(serverMsg) : 'Incorrect matric number, email or password.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <AuthLayout homeHref="/student/login">
      {mfaToken ? (
        <MfaChallengeStep
          variant="brand"
          challengeToken={mfaToken}
          accountHint={identifier.trim() || undefined}
          onVerified={({ token, user }) => finishLogin(token, user)}
          onBack={() => {
            setMfaToken(null);
            setPassword('');
            setError('');
          }}
        />
      ) : (
        <>
          <AuthHeading
            accent="brand"
            icon={<User className="h-6 w-6" />}
            title="Student Portal"
            description="Sign in to view your fees, pay outstanding invoices and download receipts."
          />

          {error && (
            <Alert tone="danger" className="mb-5">
              {error}
            </Alert>
          )}

          <form onSubmit={handleSubmit} className="space-y-4">
            <Field label="Matric Number or Student Email" htmlFor="student-identifier" required>
              <Input
                id="student-identifier"
                type="text"
                value={identifier}
                onChange={(e) => setIdentifier(e.target.value)}
                autoComplete="username"
                placeholder="BU20CSC1001"
                leadingIcon={<GraduationCap className="h-4.5 w-4.5" />}
                required
              />
            </Field>

            <PasswordInput
              label="Password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="current-password"
              placeholder="••••••••"
              inputClassName="h-10"
              required
            />

            <div className="flex items-center justify-end">
              <Link
                to="/forgot-password"
                className="text-body-sm font-medium text-brand-600 transition-colors hover:text-brand-700"
              >
                Forgot Password?
              </Link>
            </div>

            <Button
              type="submit"
              accent="brand"
              size="lg"
              fullWidth
              loading={loading}
              leadingIcon={<GraduationCap className="h-4 w-4" />}
            >
              {loading ? 'Authenticating…' : 'Access Portal'}
            </Button>
          </form>
        </>
      )}
    </AuthLayout>
  );
};

export default StudentLogin;
