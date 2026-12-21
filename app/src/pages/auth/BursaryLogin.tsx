import React, { useState } from 'react';
import api from '../../services/api';
import { useAuth } from '../../context/AuthContext';
import { useNavigate, useLocation, Link } from 'react-router-dom';
import { Briefcase, Mail, LogIn } from 'lucide-react';
import PasswordInput from '../../components/ui/PasswordInput';
import MfaChallengeStep from '../../components/security/MfaChallengeStep';
import { AuthLayout, AuthHeading } from '../../components/auth/AuthLayout';
import { Alert, Button, Field, Input } from '../../components/ui';

const BursaryLogin: React.FC = () => {
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  // Non-empty only when the password step returned `mfaRequired`.
  const [mfaToken, setMfaToken] = useState<string | null>(null);
  const { login } = useAuth();
  const navigate = useNavigate();
  const location = useLocation() as { state?: { from?: string } };

  const finishLogin = (token: string, user: any) => {
    login(token, user);
    const base = '/bursary/dashboard';
    const allowedPrefix = '/bursary/';
    const raw = location.state?.from as string | undefined;
    const fromOk = raw && (raw === base || raw.startsWith(allowedPrefix));
    const next = fromOk ? raw! : base;
    navigate(next, { replace: true });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (loading) return;
    setLoading(true);
    setError('');
    
    try {
      const res = await api.post('/auth/login', { identifier, password, audience: 'BURSARY' });
      
      const role = res.data?.data?.user?.role;
      if (role !== 'BURSARY') {
        throw new Error('Incorrect email or password.');
      }

      if (res.data?.mfaRequired) {
        setMfaToken(String(res.data.challengeToken));
        return;
      }

      finishLogin(res.data.token, res.data.data.user);
      
    } catch (err: any) {
      const serverMsg = err?.response?.data?.message;
      setError(serverMsg && String(serverMsg).trim() ? String(serverMsg) : 'Incorrect email or password.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <AuthLayout
      homeHref="/bursary/login"
      footer={
        <>&copy; {new Date().getFullYear()} Bells University of Technology — Bursary Dept. All rights reserved.</>
      }
    >
      {mfaToken ? (
        <MfaChallengeStep
          variant="bursary"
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
            accent="gold"
            icon={<Briefcase className="h-6 w-6" />}
            title="Bursary Portal"
            description="Sign in to manage finance operations, reconciliation and reporting."
          />

          {error && (
            <Alert tone="danger" className="mb-5">
              {error}
            </Alert>
          )}

          <form onSubmit={handleSubmit} className="space-y-4">
            <Field label="Staff Email" htmlFor="bursary-identifier" required>
              <Input
                id="bursary-identifier"
                type="text"
                value={identifier}
                onChange={(e) => setIdentifier(e.target.value)}
                autoComplete="username"
                placeholder="finance@bellsuniversity.edu.ng"
                leadingIcon={<Mail className="h-4.5 w-4.5" />}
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
              accent="gold"
              size="lg"
              fullWidth
              loading={loading}
              leadingIcon={<LogIn className="h-4 w-4" />}
            >
              {loading ? 'Authenticating…' : 'Login to Finance'}
            </Button>
          </form>
        </>
      )}
    </AuthLayout>
  );
};

export default BursaryLogin;
