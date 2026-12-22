import React, { useEffect, useMemo, useState } from 'react';
import { useLocation } from 'react-router-dom';
import PortalShell from '../../components/PortalShell';
import { useAuth } from '../../context/AuthContext';
import { i18n } from '../../i18n/en';
import api from '../../services/api';
import { KeyRound, User, Save, GraduationCap, Mail, Phone, MapPin } from 'lucide-react';
import PasswordInput, { scorePassword } from '../../components/ui/PasswordInput';
import {
  PageHeader,
  Card,
  CardHeader,
  CardTitle,
  CardBody,
  Field,
  Input,
  Textarea,
  Button,
  Alert,
  Spinner,
} from '../../components/ui';

type StudentProfileResponse = {
  data?: {
    id?: number;
    firstName?: string;
    lastName?: string;
    middleName?: string | null;
    email?: string;
    phoneNumber?: string | null;
    address?: string | null;
    matricNumber?: string;
    level?: string | null;
    currentSession?: string | null;
    college?: string | null;
    department?: string | null;
    programme?: string | null;
    studentType?: string;
    entryMode?: string;
    admissionYear?: number | null;
    graduationYear?: number | null;
  };
};

const ProfilePage: React.FC = () => {
  const { user, logout } = useAuth();
  const location = useLocation();
  const t = i18n.dashboard.student.profile;

  const fullName = useMemo(() => {
    if (!user) return 'Student';
    return `${user.firstName ?? ''} ${user.lastName ?? ''}`.trim() || user.email || 'Student';
  }, [user]);
  const brand = i18n.portals.student.dashboardBrand;

  const [loading, setLoading] = useState(true);
  const [profile, setProfile] = useState<StudentProfileResponse['data'] | null>(null);

  const [phone, setPhone] = useState('');
  const [address, setAddress] = useState('');
  const [email, setEmail] = useState('');
  const [saving, setSaving] = useState(false);
  const [toast, setToast] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const [currentPw, setCurrentPw] = useState('');
  const [newPw, setNewPw] = useState('');
  const [confirmPw, setConfirmPw] = useState('');
  const [changing, setChanging] = useState(false);
  const [pwToast, setPwToast] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  useEffect(() => {
    (async () => {
      try {
        const r = await api.get('/students/me');
        const d = r?.data?.data ?? r?.data ?? (r as any);
        setProfile(d || null);
        setPhone(String(d?.phoneNumber ?? ''));
        setAddress(String(d?.address ?? ''));
        setEmail(String(d?.email ?? user?.email ?? ''));
      } catch (_) {
        setEmail(String(user?.email ?? ''));
      } finally {
        setLoading(false);
      }
    })();
  }, [user]);

  const onSave = async () => {
    setSaving(true);
    setToast(null);
    try {
      await api.patch('/students/me', {
        phoneNumber: phone || undefined,
        address: address || undefined,
        email: email || undefined,
      });
      setToast({ type: 'ok', text: t.saveSuccess });
    } catch (_err: any) {
      const msg = _err?.response?.data?.message || _err?.message || t.saveFailed;
      setToast({ type: 'err', text: typeof msg === 'string' ? msg : t.saveFailed });
    } finally {
      setSaving(false);
    }
  };

  const onChangePassword = async () => {
    setPwToast(null);
    if (!newPw || newPw.length < 8) {
      setPwToast({ type: 'err', text: t.passwordMin });
      return;
    }
    if (newPw !== confirmPw) {
      setPwToast({ type: 'err', text: t.passwordMismatch });
      return;
    }
    setChanging(true);
    try {
      await api.patch('/auth/change-password', { currentPassword: currentPw, newPassword: newPw });
      setPwToast({ type: 'ok', text: t.passwordSuccess });
      setCurrentPw('');
      setNewPw('');
      setConfirmPw('');
    } catch (_err: any) {
      const msg = _err?.response?.data?.message || _err?.message || t.passwordFailed;
      setPwToast({ type: 'err', text: typeof msg === 'string' ? msg : t.passwordFailed });
    } finally {
      setChanging(false);
    }
  };

  return (
    <PortalShell
      role="STUDENT"
      activePath={location.pathname}
      userPermissions={[]}
      brand={brand}
      userText={fullName}
      userEmail={user?.email}
      onLogout={logout}
      navCounters={{}}
      showGlobalSearch={false}
    >
      <div className="w-full space-y-6">
        <PageHeader
          title={
            <span className="inline-flex items-center gap-2">
              <User className="h-6 w-6 text-brand-600" aria-hidden="true" />
              {t.title}
            </span>
          }
        />

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <div className="lg:col-span-2 space-y-6">
            <Card>
              <CardHeader>
                <CardTitle>
                  <span className="inline-flex items-center gap-2">
                    <Mail className="h-5 w-5 text-brand-600" aria-hidden="true" /> {t.contactTitle}
                  </span>
                </CardTitle>
              </CardHeader>
              <CardBody className="space-y-5">
                {loading ? (
                  <div className="flex h-32 items-center justify-center">
                    <Spinner />
                  </div>
                ) : (
                  <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
                    <Field label={t.emailLabel} htmlFor="profile-email">
                      <Input
                        id="profile-email"
                        type="email"
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                      />
                    </Field>
                    <Field
                      htmlFor="profile-phone"
                      label={
                        <span className="inline-flex items-center gap-1">
                          <Phone className="h-3.5 w-3.5" aria-hidden="true" /> {t.phoneLabel}
                        </span>
                      }
                    >
                      <Input
                        id="profile-phone"
                        type="tel"
                        value={phone}
                        onChange={(e) => setPhone(e.target.value)}
                      />
                    </Field>
                    <Field
                      className="md:col-span-2"
                      htmlFor="profile-address"
                      label={
                        <span className="inline-flex items-center gap-1">
                          <MapPin className="h-3.5 w-3.5" aria-hidden="true" /> {t.addressLabel}
                        </span>
                      }
                    >
                      <Textarea
                        id="profile-address"
                        rows={3}
                        value={address}
                        onChange={(e) => setAddress(e.target.value)}
                        className="resize-none"
                      />
                    </Field>
                  </div>
                )}

                <div className="flex flex-wrap items-center gap-3">
                  <Button
                    onClick={onSave}
                    disabled={saving || loading}
                    loading={saving}
                    leadingIcon={<Save className="h-4 w-4" />}
                  >
                    {saving ? t.saving : t.saveChanges}
                  </Button>
                </div>
                {toast && (
                  <Alert tone={toast.type === 'ok' ? 'success' : 'danger'}>{toast.text}</Alert>
                )}
              </CardBody>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>
                  <span className="inline-flex items-center gap-2">
                    <KeyRound className="h-5 w-5 text-brand-600" aria-hidden="true" /> {t.passwordTitle}
                  </span>
                </CardTitle>
              </CardHeader>
              <CardBody>
                <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
                  <PasswordInput
                    label={t.currentPasswordLabel}
                    value={currentPw}
                    onChange={(e) => setCurrentPw(e.target.value)}
                    autoComplete="current-password"
                    inputClassName="px-3 py-2"
                  />
                  <PasswordInput
                    label={t.newPasswordLabel}
                    value={newPw}
                    onChange={(e) => setNewPw(e.target.value)}
                    autoComplete="new-password"
                    strength={scorePassword(newPw).level}
                    showStrengthBar
                    strengthHint={scorePassword(newPw).hint ?? null}
                    inputClassName="px-3 py-2"
                  />
                  <PasswordInput
                    label={t.confirmPasswordLabel}
                    value={confirmPw}
                    onChange={(e) => setConfirmPw(e.target.value)}
                    autoComplete="new-password"
                    matchOk={!!confirmPw && confirmPw === newPw}
                    mismatch={!!confirmPw && confirmPw !== newPw}
                    strengthHint={
                      !!confirmPw
                        ? confirmPw === newPw
                          ? undefined
                          : 'Passwords do not match.'
                        : null
                    }
                    inputClassName="px-3 py-2"
                  />
                </div>
                <div className="mt-5 flex flex-wrap items-center gap-3">
                  <Button
                    accent="navy"
                    onClick={onChangePassword}
                    disabled={changing || (!!confirmPw && confirmPw !== newPw)}
                    loading={changing}
                    leadingIcon={<KeyRound className="h-4 w-4" />}
                  >
                    {changing ? t.updatingPassword : t.updatePassword}
                  </Button>
                </div>
                {pwToast && (
                  <Alert tone={pwToast.type === 'ok' ? 'success' : 'danger'} className="mt-3">
                    {pwToast.text}
                  </Alert>
                )}
              </CardBody>
            </Card>
          </div>

          <aside className="space-y-6">
            <Card>
              <CardHeader>
                <CardTitle>
                  <span className="inline-flex items-center gap-2">
                    <GraduationCap className="h-5 w-5 text-gold-600" aria-hidden="true" /> {t.academicTitle}
                  </span>
                </CardTitle>
              </CardHeader>
              <CardBody>
                <dl className="grid grid-cols-1 gap-3 text-sm">
                  {[
                    [t.matricLabel, profile?.matricNumber || (user as any)?.matricNumber || '—'],
                    [t.levelLabel, profile?.level || (user as any)?.level || '—'],
                    [t.sessionLabel, profile?.currentSession || '—'],
                    [t.collegeLabel, profile?.college || (user as any)?.college || '—'],
                    [t.deptLabel, profile?.department || (user as any)?.department || '—'],
                    [t.programmeLabel, profile?.programme || (user as any)?.programme || '—'],
                    [t.studentTypeLabel, profile?.studentType || (user as any)?.studentType || '—'],
                    [t.entryModeLabel, profile?.entryMode || (user as any)?.entryMode || '—'],
                    [t.admissionYearLabel, profile?.admissionYear ? String(profile.admissionYear) : '—'],
                    [t.graduationYearLabel, profile?.graduationYear ? String(profile.graduationYear) : '—'],
                  ].map(([label, value]) => (
                    <div
                      key={String(label)}
                      className="rounded-control border border-line-100 bg-surface-muted px-3 py-2"
                    >
                      <dt className="text-caption font-semibold uppercase tracking-wider text-ink-500">{label}</dt>
                      <dd className="mt-0.5 truncate font-medium text-ink-900">{value}</dd>
                    </div>
                  ))}
                </dl>
              </CardBody>
            </Card>
          </aside>
        </div>
      </div>
    </PortalShell>
  );
};

export default ProfilePage;
