import React, { useEffect, useState } from 'react';
import { Save, RotateCcw, Shield, CreditCard, Landmark, FileText, PenLine, Info, Mail, RefreshCw, Send, Search, ChevronLeft, ChevronRight } from 'lucide-react';
import PortalShell from '../../components/PortalShell';
import ConfirmAction from '../../components/ConfirmAction';
import Modal from '../../components/Modal';
import { useAuth } from '../../context/AuthContext';
import {
  settingsApi,
  SystemSettingsOut,
  SystemSettingsPatch,
  emailTemplatesApi,
  emailDeliveryLogsApi,
  EmailTemplateConfigOut,
  EmailTemplateConfigPatch,
  EmailDeliveryLogOut,
  EmailDeliveryListParams,
  EmailDeliveryListOut,
  EmailDeliveryStatusKey,
  EmailTypeKey,
} from '../../services/adminApi';
import { navCounters, NavCounters } from '../../services/api';
import { useLocation } from 'react-router-dom';
import { i18n } from '../../i18n/en';
import {
  Alert,
  Badge,
  Button,
  Card,
  CardBody,
  CardHeader,
  CardTitle,
  EmptyState,
  Field,
  Input,
  PageHeader,
  Select,
  Skeleton,
  Spinner,
  Table,
  TableWrap,
  TBody,
  TD,
  Textarea,
  TH,
  THead,
  TR,
} from '../../components/ui';
import type { BadgeTone } from '../../components/ui';

type AlertState = { isOpen: boolean; title: string; message: string; type: 'error' | 'success' };

const SystemSettingsPage: React.FC = () => {
  const { user, logout } = useAuth();
  const location = useLocation();
  const [navCounts, setNavCounts] = useState<NavCounters>({});

  const [original, setOriginal] = useState<SystemSettingsOut | null>(null);
  const [form, setForm] = useState<SystemSettingsOut | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [alert, setAlert] = useState<AlertState>({ isOpen: false, title: '', message: '', type: 'error' });
  const [showConfirmDiscard, setShowConfirmDiscard] = useState(false);

  const [emailTemplate, setEmailTemplate] = useState<EmailTemplateConfigOut | null>(null);
  const [emailTemplateOrig, setEmailTemplateOrig] = useState<EmailTemplateConfigOut | null>(null);
  const [emailTemplateLoading, setEmailTemplateLoading] = useState(false);
  const [emailTemplateSaving, setEmailTemplateSaving] = useState(false);

  const [deliveryLogs, setDeliveryLogs] = useState<EmailDeliveryListOut | null>(null);
  const [deliveryLogsLoading, setDeliveryLogsLoading] = useState(false);
  const [deliveryLogsPage, setDeliveryLogsPage] = useState(1);
  const [deliveryLogsFilterStatus, setDeliveryLogsFilterStatus] = useState<EmailDeliveryStatusKey | ''>('');
  const [deliveryLogsFilterType, setDeliveryLogsFilterType] = useState<EmailTypeKey | ''>('');
  const [deliveryLogsFilterSearch, setDeliveryLogsFilterSearch] = useState('');
  const [selectedLog, setSelectedLog] = useState<EmailDeliveryLogOut | null>(null);

  useEffect(() => {
    navCounters().then(setNavCounts).catch(() => {});
  }, []);

  useEffect(() => {
    const ctrl = new AbortController();
    loadSettings();
    loadEmailTemplate();
    return () => ctrl.abort();
  }, []);

  useEffect(() => {
    loadDeliveryLogs();
  }, [deliveryLogsPage, deliveryLogsFilterStatus, deliveryLogsFilterType, deliveryLogsFilterSearch]);

  const loadSettings = async () => {
    setLoading(true);
    try {
      const data = await settingsApi.get();
      setOriginal(data);
      setForm({ ...data });
    } catch (err: any) {
      if (err?.code === 'ERR_CANCELED' || err?.name === 'CanceledError') return;
      setAlert({ isOpen: true, title: 'Failed to load settings', message: err?.message ?? i18n.errors.generic, type: 'error' });
    } finally {
      setLoading(false);
    }
  };

  const isDirty = ((): boolean => {
    if (!original || !form) return false;
    const keys = Object.keys(original) as Array<keyof SystemSettingsOut>;
    for (const k of keys) {
      if (k === 'id' || k === 'createdAt' || k === 'updatedAt' || k === 'updatedById') continue;
      if (String(original[k] ?? '') !== String(form[k] ?? '')) return true;
    }
    return false;
  })();

  useEffect(() => {
    const handler = (e: BeforeUnloadEvent) => {
      if (isDirty) {
        e.preventDefault();
        e.returnValue = 'You have unsaved changes';
        return 'You have unsaved changes';
      }
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [isDirty]);

  const updateField = <K extends keyof SystemSettingsOut>(key: K, value: SystemSettingsOut[K]) => {
    if (!form) return;
    setForm({ ...form, [key]: value });
  };

  const handleDiscard = () => {
    if (!original) return;
    setForm({ ...original });
    setShowConfirmDiscard(false);
  };

  const handleSave = async () => {
    if (!original || !form) return;
    const patch: SystemSettingsPatch = {};
    const keys = Object.keys(original) as Array<keyof SystemSettingsOut>;
    for (const k of keys) {
      if (k === 'id' || k === 'createdAt' || k === 'updatedAt' || k === 'updatedById') continue;
      if (String(original[k] ?? '') !== String(form[k] ?? '')) {
        (patch as any)[k] = form[k];
      }
    }
    if (Object.keys(patch).length === 0) {
      setAlert({ isOpen: true, title: 'No changes', message: 'There are no changes to save.', type: 'success' });
      return;
    }
    setSaving(true);
    try {
      const updated = await settingsApi.patch(patch);
      setOriginal(updated);
      setForm({ ...updated });
      setAlert({ isOpen: true, title: 'Success', message: 'Settings saved successfully', type: 'success' });
    } catch (err: any) {
      if (err?.code === 'ERR_CANCELED' || err?.name === 'CanceledError') return;
      setAlert({ isOpen: true, title: 'Save failed', message: err?.message ?? i18n.errors.generic, type: 'error' });
    } finally {
      setSaving(false);
    }
  };

  const loadEmailTemplate = async () => {
    setEmailTemplateLoading(true);
    try {
      const data = await emailTemplatesApi.get('student_credentials');
      setEmailTemplate({ ...data });
      setEmailTemplateOrig({ ...data });
    } catch (err: any) {
      if (err?.code === 'ERR_CANCELED' || err?.name === 'CanceledError') return;
      setAlert({ isOpen: true, title: 'Failed to load email template', message: err?.message ?? i18n.errors.generic, type: 'error' });
    } finally {
      setEmailTemplateLoading(false);
    }
  };

  const updateEmailField = <K extends keyof EmailTemplateConfigOut>(key: K, value: EmailTemplateConfigOut[K]) => {
    if (!emailTemplate) return;
    setEmailTemplate({ ...emailTemplate, [key]: value });
  };

  const isEmailTemplateDirty = ((): boolean => {
    if (!emailTemplate || !emailTemplateOrig) return false;
    const keys = Object.keys(emailTemplate) as Array<keyof EmailTemplateConfigOut>;
    for (const k of keys) {
      if (k === 'templateKey' || k === 'updatedById') continue;
      if (String(emailTemplate[k] ?? '') !== String(emailTemplateOrig[k] ?? '')) return true;
    }
    return false;
  })();

  const saveEmailTemplate = async () => {
    if (!emailTemplateOrig || !emailTemplate) return;
    const patch: EmailTemplateConfigPatch = {};
    const keys = Object.keys(emailTemplateOrig) as Array<keyof EmailTemplateConfigOut>;
    for (const k of keys) {
      if (k === 'templateKey' || k === 'updatedById') continue;
      if (String(emailTemplateOrig[k] ?? '') !== String(emailTemplate[k] ?? '')) {
        (patch as any)[k] = emailTemplate[k];
      }
    }
    if (Object.keys(patch).length === 0) {
      setAlert({ isOpen: true, title: 'No changes', message: 'No email template changes to save.', type: 'success' });
      return;
    }
    setEmailTemplateSaving(true);
    try {
      const updated = await emailTemplatesApi.patch('student_credentials', patch);
      setEmailTemplate({ ...updated });
      setEmailTemplateOrig({ ...updated });
      setAlert({ isOpen: true, title: 'Success', message: 'Email template saved successfully', type: 'success' });
    } catch (err: any) {
      if (err?.code === 'ERR_CANCELED' || err?.name === 'CanceledError') return;
      setAlert({ isOpen: true, title: 'Save failed', message: err?.message ?? i18n.errors.generic, type: 'error' });
    } finally {
      setEmailTemplateSaving(false);
    }
  };

  const discardEmailChanges = () => {
    if (!emailTemplateOrig) return;
    setEmailTemplate({ ...emailTemplateOrig });
  };

  const loadDeliveryLogs = async () => {
    setDeliveryLogsLoading(true);
    try {
      const params: EmailDeliveryListParams = { page: deliveryLogsPage, pageSize: 25 };
      if (deliveryLogsFilterStatus) params.status = deliveryLogsFilterStatus;
      if (deliveryLogsFilterType) params.emailType = deliveryLogsFilterType;
      if (deliveryLogsFilterSearch) params.toAddressContains = deliveryLogsFilterSearch;
      const data = await emailDeliveryLogsApi.list(params);
      setDeliveryLogs(data);
    } catch (_) {
      setDeliveryLogs(null);
    } finally {
      setDeliveryLogsLoading(false);
    }
  };

  const previewAccent = (c?: string | null) => {
    const color = (c || '#2563eb').replace(/^#?/, '#');
    if (/^#[0-9a-fA-F]{6}$/.test(color) || /^#[0-9a-fA-F]{3}$/.test(color) || /^#[0-9a-fA-F]{8}$/.test(color)) return color;
    return '#2563eb';
  };

  const statusBadgeTone: Record<EmailDeliveryStatusKey, BadgeTone> = {
    PENDING: 'neutral',
    SENT: 'success',
    RETRIED: 'warning',
    FAILED: 'danger',
  };

  const DeliveryStatusBadge: React.FC<{ status: EmailDeliveryStatusKey }> = ({ status }) => (
    <Badge tone={statusBadgeTone[status] ?? 'neutral'}>{status}</Badge>
  );

  const ProviderBadge: React.FC<{ provider: string }> = ({ provider }) => {
    const tone: BadgeTone = provider === 'RESEND' ? 'info' : provider === 'SMTP' ? 'brand' : 'neutral';
    return <Badge tone={tone}>{provider}</Badge>;
  };

  const emailTypeLabel = (t: EmailTypeKey): string => {
    const m: Record<EmailTypeKey, string> = {
      STUDENT_CREDENTIALS: 'Student Credentials',
      PASSWORD_RESET: 'Password Reset',
      PAYMENT_SUCCESSFUL: 'Payment Success',
      FEE_ASSIGNED: 'Fee Assigned',
      BILL_CREATED: 'Bill Created',
      REFUND_REQUESTED: 'Refund Requested',
      REFUND_APPROVED: 'Refund Approved',
      REFUND_REJECTED: 'Refund Rejected',
      OTHER: 'Other',
    };
    return m[t] ?? t;
  };

  const fullName = `${user?.firstName ?? ''} ${user?.lastName ?? ''}`.trim();

  return (
    <PortalShell
      role="ADMIN"
      activePath={location.pathname}
      brand={i18n.portals.admin.dashboardBrand}
      userText={fullName || i18n.portals.admin.dashboardGreeting('')}
      userEmail={user?.email ?? undefined}
      onLogout={logout}
      userPermissions={(user?.permissions as string[]) ?? []}
      showGlobalSearch
      navCounters={navCounts}
    >
      <div className="w-full space-y-6 pb-20">
        <PageHeader
          title="System Settings"
          description="Configure institution details, payment behaviour, receipt branding, and email delivery."
        />

        {isDirty && (
          <Alert tone="warning" icon={<Shield className="h-4 w-4" aria-hidden="true" />}>
            You have unsaved changes
          </Alert>
        )}

        {loading && (
          <div className="space-y-4">
            <Skeleton className="h-40 w-full rounded-card" />
            <Skeleton className="h-40 w-full rounded-card" />
            <Skeleton className="h-40 w-full rounded-card" />
          </div>
        )}

        {!loading && form && (
          <div className="space-y-6 max-w-5xl">
            <Card>
              <CardHeader>
                <div className="flex items-center gap-2.5">
                  <Landmark className="h-5 w-5 text-brand-600" aria-hidden="true" />
                  <CardTitle>University</CardTitle>
                </div>
              </CardHeader>
              <CardBody className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="sm:col-span-2">
                  <Field label="Name" htmlFor="university-name">
                    <Input
                      id="university-name"
                      value={form.universityName ?? ''}
                      onChange={(e) => updateField('universityName', e.target.value)}
                      placeholder="e.g. University of Lagos"
                    />
                  </Field>
                </div>
                <div className="sm:col-span-2">
                  <Field label="Logo URL (optional)" htmlFor="university-logo">
                    <Input
                      id="university-logo"
                      type="url"
                      value={form.universityLogoUrl ?? ''}
                      onChange={(e) => updateField('universityLogoUrl', e.target.value)}
                      placeholder="https://..."
                    />
                  </Field>
                </div>
                <div className="sm:col-span-2">
                  <Field
                    label="Favicon URL (optional)"
                    htmlFor="university-favicon"
                    helper="Browser tab icon (16x16 / 32x32; .ico or .png). Affects document favicon live."
                  >
                    <div className="flex items-start gap-3">
                      <div className="flex-1">
                        <Input
                          id="university-favicon"
                          type="url"
                          value={form.universityFaviconUrl ?? ''}
                          onChange={(e) => updateField('universityFaviconUrl', e.target.value)}
                          placeholder="https://.../favicon.ico"
                        />
                      </div>
                      <div className="flex-shrink-0 w-10 h-10 bg-surface-muted border border-line-200 rounded-control flex items-center justify-center overflow-hidden">
                        {form.universityFaviconUrl ? (
                          <img
                            src={form.universityFaviconUrl}
                            alt="favicon preview"
                            className="w-6 h-6 object-contain"
                            onError={(e) => {
                              (e.currentTarget as HTMLImageElement).replaceWith(
                                Object.assign(document.createElement('span'), { className: 'text-caption text-ink-400', textContent: '?' })
                              );
                            }}
                          />
                        ) : (
                          <Info className="h-4 w-4 text-ink-400" aria-hidden="true" />
                        )}
                      </div>
                    </div>
                  </Field>
                </div>
                <div className="sm:col-span-2">
                  <Field label="Address" htmlFor="university-address">
                    <Textarea
                      id="university-address"
                      rows={2}
                      value={form.universityAddress ?? ''}
                      onChange={(e) => updateField('universityAddress', e.target.value)}
                      placeholder="Street, city, state, country"
                    />
                  </Field>
                </div>
                <Field label="Phone" htmlFor="university-phone">
                  <Input
                    id="university-phone"
                    value={form.universityPhone ?? ''}
                    onChange={(e) => updateField('universityPhone', e.target.value)}
                    placeholder="+234..."
                  />
                </Field>
                <Field label="Email" htmlFor="university-email">
                  <Input
                    id="university-email"
                    type="email"
                    value={form.universityEmail ?? ''}
                    onChange={(e) => updateField('universityEmail', e.target.value)}
                    placeholder="info@university.edu.ng"
                  />
                </Field>
                <div className="sm:col-span-2">
                  <Field label="Website" htmlFor="university-website">
                    <Input
                      id="university-website"
                      type="url"
                      value={form.universityWebsite ?? ''}
                      onChange={(e) => updateField('universityWebsite', e.target.value)}
                      placeholder="https://www.university.edu.ng"
                    />
                  </Field>
                </div>
              </CardBody>
            </Card>

            <Card>
              <CardHeader>
                <div className="flex items-center gap-2.5">
                  <CreditCard className="h-5 w-5 text-brand-600" aria-hidden="true" />
                  <CardTitle>Payments</CardTitle>
                </div>
              </CardHeader>
              <CardBody className="space-y-5">
                <div className="flex items-start gap-3">
                  <input
                    id="paystackLiveEnabled"
                    type="checkbox"
                    className="mt-1 h-4 w-4 rounded border-line-300 text-brand-600 focus:ring-brand-500"
                    checked={!!form.paystackLiveEnabled}
                    onChange={(e) => updateField('paystackLiveEnabled', e.target.checked)}
                  />
                  <div>
                    <label htmlFor="paystackLiveEnabled" className="cursor-pointer text-label text-ink-700">
                      Enable Paystack Live Mode (unchecked = Sandbox)
                    </label>
                    <p className="text-helper text-ink-500 mt-0.5">
                      When checked, Paystack charges real cards. Uncheck for testing with fake cards in Sandbox mode.
                    </p>
                  </div>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <Field
                    label="Large Payment Threshold (₦)"
                    htmlFor="large-payment-threshold"
                    helper="Amounts above this flag for special handling"
                  >
                    <div className="relative">
                      <span className="absolute left-3 top-1/2 -translate-y-1/2 text-body-sm text-ink-500 pointer-events-none">₦</span>
                      <Input
                        id="large-payment-threshold"
                        inputMode="numeric"
                        className="pl-8"
                        value={String(form.largePaymentThreshold ?? '')}
                        onChange={(e) => {
                          const v = e.target.value.replace(/[^0-9.]/g, '');
                          updateField('largePaymentThreshold', v === '' ? 0 : Number(v));
                        }}
                        placeholder="100000"
                      />
                    </div>
                  </Field>
                  <Field
                    label="Bulk Upload Error Threshold (count)"
                    htmlFor="import-error-threshold"
                    helper="Students above this total CSV errors will abort the import"
                  >
                    <Input
                      id="import-error-threshold"
                      inputMode="numeric"
                      value={String(form.importErrorThreshold ?? 0)}
                      onChange={(e) => {
                        const v = e.target.value.replace(/[^0-9]/g, '');
                        updateField('importErrorThreshold', v === '' ? 0 : Number(v));
                      }}
                      placeholder="5"
                    />
                  </Field>
                </div>
              </CardBody>
            </Card>

            <Card>
              <CardHeader>
                <div className="flex items-center gap-2.5">
                  <FileText className="h-5 w-5 text-brand-600" aria-hidden="true" />
                  <CardTitle>Receipts</CardTitle>
                </div>
              </CardHeader>
              <CardBody className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <Field label="Receipt Prefix" htmlFor="receipt-prefix">
                  <Input
                    id="receipt-prefix"
                    value={form.receiptPrefix ?? ''}
                    onChange={(e) => updateField('receiptPrefix', e.target.value)}
                    placeholder="e.g. REC"
                  />
                </Field>
                <Field label="Payment Ref Prefix" htmlFor="payment-ref-prefix">
                  <Input
                    id="payment-ref-prefix"
                    value={form.paymentRefPrefix ?? ''}
                    onChange={(e) => updateField('paymentRefPrefix', e.target.value)}
                    placeholder="e.g. PAY"
                  />
                </Field>
                <div className="sm:col-span-2">
                  <Field label="Receipt Footer Text" htmlFor="receipt-footer-text">
                    <Textarea
                      id="receipt-footer-text"
                      rows={3}
                      maxLength={500}
                      value={form.receiptFooterText ?? ''}
                      onChange={(e) => updateField('receiptFooterText', e.target.value)}
                      placeholder="Up to 500 chars; shown at bottom of every generated receipt"
                    />
                  </Field>
                </div>
              </CardBody>
            </Card>

            <Card>
              <CardHeader>
                <div className="flex items-center gap-2.5">
                  <PenLine className="h-5 w-5 text-brand-600" aria-hidden="true" />
                  <CardTitle>Receipt Bursar Signature</CardTitle>
                </div>
              </CardHeader>
              <CardBody className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="sm:col-span-2">
                  <Field
                    label="Signatory Name"
                    htmlFor="receipt-bursar-name"
                    helper="Name printed under the signature line. Leave blank to show placeholder."
                  >
                    <Input
                      id="receipt-bursar-name"
                      value={form.receiptBursarName ?? ''}
                      onChange={(e) => updateField('receiptBursarName', e.target.value)}
                      placeholder="e.g. Mrs. Adenike O. Bursar"
                      maxLength={190}
                    />
                  </Field>
                </div>
                <div className="sm:col-span-2">
                  <Field
                    label="Signatory Title"
                    htmlFor="receipt-bursar-title"
                    helper="Title printed below the signatory name."
                  >
                    <Input
                      id="receipt-bursar-title"
                      value={form.receiptBursarTitle ?? ''}
                      onChange={(e) => updateField('receiptBursarTitle', e.target.value)}
                      placeholder="e.g. Bursar, Bursary Department"
                      maxLength={190}
                    />
                  </Field>
                </div>
                <div className="sm:col-span-2">
                  <Field
                    label="Signature Image URL (PNG / SVG, max ~72px height)"
                    htmlFor="receipt-bursar-signature"
                    helper="Transparent PNG/SVG of the signatory's written signature. Printed above the signature line if provided."
                  >
                    <div className="flex items-start gap-3">
                      <div className="flex-1">
                        <Input
                          id="receipt-bursar-signature"
                          type="url"
                          value={form.receiptBursarSignatureUrl ?? ''}
                          onChange={(e) => updateField('receiptBursarSignatureUrl', e.target.value)}
                          placeholder="https://.../bursar-signature.png"
                        />
                      </div>
                      <div className="flex-shrink-0 w-40 h-20 bg-surface border border-dashed border-line-300 rounded-control flex items-center justify-center overflow-hidden">
                        {form.receiptBursarSignatureUrl ? (
                          <img
                            src={form.receiptBursarSignatureUrl}
                            alt="signature preview"
                            className="max-w-full max-h-full object-contain"
                            onError={(e) => {
                              (e.currentTarget as HTMLImageElement).replaceWith(
                                Object.assign(document.createElement('span'), { className: 'text-caption text-ink-400 px-2 text-center', textContent: 'Could not load image' })
                              );
                            }}
                          />
                        ) : (
                          <PenLine className="h-5 w-5 text-ink-400" aria-hidden="true" />
                        )}
                      </div>
                    </div>
                  </Field>
                </div>
                <div className="sm:col-span-2">
                  <Alert tone="info" title="Note">
                    Setting any field above flips the receipt footer T&amp;C from{' '}
                    <em>"requires no signature"</em> to <em>"validates the Bursary signatory above"</em> and renders a
                    2-column signature + <strong>"APPROVED BY"</strong> manual stamp box on printed PDFs.
                  </Alert>
                </div>
              </CardBody>
            </Card>

            <Card>
              <CardHeader>
                <div className="flex items-center gap-2.5">
                  <Mail className="h-5 w-5 text-brand-600" aria-hidden="true" />
                  <CardTitle>Email Delivery &amp; Templates</CardTitle>
                </div>
              </CardHeader>
              <CardBody className="space-y-8">
                <div className="space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-2.5">
                      <div className="w-8 h-8 rounded-control bg-brand-50 text-brand-700 flex items-center justify-center shrink-0">
                        <PenLine className="h-4 w-4" aria-hidden="true" />
                      </div>
                      <div>
                        <h3 className="text-card-title text-ink-900">Student Credentials Template</h3>
                        <p className="text-helper text-ink-500">Sent automatically when a student account is created or credentials are reset.</p>
                      </div>
                    </div>
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={loadEmailTemplate}
                      loading={emailTemplateLoading}
                      leadingIcon={<RefreshCw className="h-4 w-4" aria-hidden="true" />}
                    >
                      Refresh
                    </Button>
                  </div>

                  {emailTemplateLoading ? (
                    <div className="flex items-center justify-center py-10">
                      <Spinner />
                    </div>
                  ) : emailTemplate ? (
                    <>
                      {isEmailTemplateDirty && (
                        <Alert tone="info" icon={<Info className="h-4 w-4" aria-hidden="true" />}>
                          Unsaved template changes — use the Save button below this section.
                        </Alert>
                      )}
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                        <Field label="Sender Name (max 120 chars)" htmlFor="email-sender-name">
                          <Input
                            id="email-sender-name"
                            maxLength={120}
                            value={emailTemplate.senderName}
                            onChange={(e) => updateEmailField('senderName', e.target.value)}
                            placeholder="e.g. University Bursary"
                          />
                        </Field>
                        <Field label="Sender Email Address" htmlFor="email-sender-address">
                          <Input
                            id="email-sender-address"
                            type="email"
                            maxLength={254}
                            value={emailTemplate.senderAddress}
                            onChange={(e) => updateEmailField('senderAddress', e.target.value)}
                            placeholder="noreply@university.edu.ng"
                          />
                        </Field>
                        <Field label="Reply-To Address (optional)" htmlFor="email-reply-to">
                          <Input
                            id="email-reply-to"
                            type="email"
                            maxLength={254}
                            value={emailTemplate.replyToAddress ?? ''}
                            onChange={(e) => updateEmailField('replyToAddress', e.target.value || null)}
                            placeholder="support@university.edu.ng"
                          />
                        </Field>
                        <Field label="Portal Login URL" htmlFor="email-portal-login">
                          <Input
                            id="email-portal-login"
                            type="url"
                            maxLength={500}
                            value={emailTemplate.portalLoginUrl}
                            onChange={(e) => updateEmailField('portalLoginUrl', e.target.value)}
                            placeholder="https://portal.university.edu.ng/login"
                          />
                        </Field>
                        <div className="sm:col-span-2">
                          <Field label="Subject Line (max 200 chars)" htmlFor="email-subject">
                            <Input
                              id="email-subject"
                              maxLength={200}
                              value={emailTemplate.subjectLine}
                              onChange={(e) => updateEmailField('subjectLine', e.target.value)}
                              placeholder="e.g. Your University Account Has Been Created"
                            />
                          </Field>
                        </div>
                        <div className="sm:col-span-2">
                          <Field
                            label="Greeting Line (supports placeholders: {{studentName}}, {{matricNumber}}, {{email}})"
                            htmlFor="email-greeting"
                          >
                            <Textarea
                              id="email-greeting"
                              rows={2}
                              maxLength={500}
                              value={emailTemplate.greeting}
                              onChange={(e) => updateEmailField('greeting', e.target.value)}
                              placeholder="Dear {{studentName}},"
                            />
                          </Field>
                        </div>
                        <div className="sm:col-span-2">
                          <Field label="Body Paragraph (supports placeholders)" htmlFor="email-paragraph">
                            <Textarea
                              id="email-paragraph"
                              rows={4}
                              maxLength={4000}
                              value={emailTemplate.paragraph}
                              onChange={(e) => updateEmailField('paragraph', e.target.value)}
                              placeholder="Your student account has been created. Use the credentials below to access the student portal..."
                            />
                          </Field>
                        </div>
                        <Field label="Call-to-Action Button Label (max 60 chars)" htmlFor="email-button-label">
                          <div className="flex items-start gap-3">
                            <div className="flex-1">
                              <Input
                                id="email-button-label"
                                maxLength={60}
                                value={emailTemplate.buttonLabel}
                                onChange={(e) => updateEmailField('buttonLabel', e.target.value)}
                                placeholder="Login to Student Portal"
                              />
                            </div>
                            <div className="flex-shrink-0">
                              <label htmlFor="email-accent-color" className="block text-caption font-semibold uppercase tracking-wide text-ink-500 mb-1">Accent</label>
                              <div className="flex items-center gap-2">
                                <input
                                  id="email-accent-color"
                                  type="color"
                                  value={previewAccent(emailTemplate.accentColor)}
                                  onChange={(e) => updateEmailField('accentColor', e.target.value)}
                                  className="w-10 h-10 rounded-control border border-line-300 p-0.5 bg-white cursor-pointer"
                                />
                                <div
                                  className="w-24 h-10 rounded-control border border-line-200 flex items-center justify-center text-white text-caption font-bold shadow-sm"
                                  style={{ backgroundColor: previewAccent(emailTemplate.accentColor) }}
                                >
                                  {emailTemplate.buttonLabel.slice(0, 12)}
                                </div>
                              </div>
                            </div>
                          </div>
                        </Field>
                        <Field label="(reserved — Portal Login URL above)" htmlFor="email-reserved">
                          <Input id="email-reserved" disabled value="(set above)" readOnly />
                        </Field>
                        <div className="sm:col-span-2">
                          <Field label="Force Password Change Notice (shown in red banner)" htmlFor="email-force-change">
                            <Textarea
                              id="email-force-change"
                              rows={2}
                              maxLength={2000}
                              value={emailTemplate.forceChangeNotice}
                              onChange={(e) => updateEmailField('forceChangeNotice', e.target.value)}
                              placeholder="IMPORTANT: You must change this temporary password on your first login..."
                            />
                          </Field>
                        </div>
                        <div className="sm:col-span-2">
                          <Field
                            label="Closing / Signature (supports placeholders: {{universityName}}, {{supportEmail}})"
                            htmlFor="email-closing"
                          >
                            <Textarea
                              id="email-closing"
                              rows={3}
                              maxLength={2000}
                              value={emailTemplate.closing}
                              onChange={(e) => updateEmailField('closing', e.target.value)}
                              placeholder="Best regards,\nThe Bursary Department\n{{universityName}}"
                            />
                          </Field>
                        </div>
                      </div>
                      <div className="flex items-center justify-end gap-3 pt-2 border-t border-line-100">
                        <Button
                          variant="secondary"
                          onClick={discardEmailChanges}
                          disabled={!isEmailTemplateDirty || emailTemplateSaving}
                          leadingIcon={<RotateCcw className="h-4 w-4" aria-hidden="true" />}
                        >
                          Discard
                        </Button>
                        <Button
                          onClick={saveEmailTemplate}
                          disabled={!isEmailTemplateDirty}
                          loading={emailTemplateSaving}
                          leadingIcon={<Send className="h-4 w-4" aria-hidden="true" />}
                        >
                          Save Template
                        </Button>
                      </div>
                    </>
                  ) : (
                    <EmptyState title="Unable to load email template." />
                  )}
                </div>

                <div className="border-t border-line-100 pt-8 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-2.5">
                      <div className="w-8 h-8 rounded-control bg-surface-muted text-ink-600 flex items-center justify-center shrink-0">
                        <FileText className="h-4 w-4" aria-hidden="true" />
                      </div>
                      <div>
                        <h3 className="text-card-title text-ink-900">Recent Email Delivery Logs</h3>
                        <p className="text-helper text-ink-500">Track status of all credential and notification emails.</p>
                      </div>
                    </div>
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={loadDeliveryLogs}
                      loading={deliveryLogsLoading}
                      leadingIcon={<RefreshCw className="h-4 w-4" aria-hidden="true" />}
                    >
                      Reload
                    </Button>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <Field label="Search Recipient" htmlFor="delivery-search">
                      <Input
                        id="delivery-search"
                        leadingIcon={<Search className="h-4 w-4" aria-hidden="true" />}
                        placeholder="email or name"
                        value={deliveryLogsFilterSearch}
                        onChange={(e) => { setDeliveryLogsFilterSearch(e.target.value); setDeliveryLogsPage(1); }}
                      />
                    </Field>
                    <Field label="Email Type" htmlFor="delivery-type">
                      <Select
                        id="delivery-type"
                        value={deliveryLogsFilterType}
                        onChange={(e) => { setDeliveryLogsFilterType(e.target.value as any); setDeliveryLogsPage(1); }}
                      >
                        <option value="">All types</option>
                        {(['STUDENT_CREDENTIALS','PASSWORD_RESET','PAYMENT_SUCCESSFUL','FEE_ASSIGNED','BILL_CREATED','REFUND_REQUESTED','REFUND_APPROVED','REFUND_REJECTED','OTHER'] as EmailTypeKey[]).map((t) => (
                          <option key={t} value={t}>{emailTypeLabel(t)}</option>
                        ))}
                      </Select>
                    </Field>
                    <Field label="Status" htmlFor="delivery-status">
                      <Select
                        id="delivery-status"
                        value={deliveryLogsFilterStatus}
                        onChange={(e) => { setDeliveryLogsFilterStatus(e.target.value as any); setDeliveryLogsPage(1); }}
                      >
                        <option value="">All statuses</option>
                        <option value="PENDING">Pending</option>
                        <option value="SENT">Sent</option>
                        <option value="RETRIED">Retried</option>
                        <option value="FAILED">Failed</option>
                      </Select>
                    </Field>
                  </div>

                  <TableWrap>
                    <div className="max-h-[480px] overflow-y-auto">
                      <Table>
                        <THead className="sticky top-0 z-10">
                          <tr>
                            <TH>Date/Time</TH>
                            <TH>Type</TH>
                            <TH>Recipient</TH>
                            <TH className="hidden md:table-cell">Provider</TH>
                            <TH>Status</TH>
                            <TH className="hidden sm:table-cell"><span className="block text-right">Attempts</span></TH>
                          </tr>
                        </THead>
                        <TBody>
                          {deliveryLogsLoading ? (
                            <tr>
                              <TD colSpan={6} className="text-center">
                                <div className="py-10">
                                  <span className="inline-flex items-center gap-2 text-ink-500"><Spinner /> Loading logs…</span>
                                </div>
                              </TD>
                            </tr>
                          ) : !deliveryLogs || deliveryLogs.rows.length === 0 ? (
                            <tr>
                              <TD colSpan={6}>
                                <EmptyState title="No delivery records found." />
                              </TD>
                            </tr>
                          ) : deliveryLogs.rows.map((log: EmailDeliveryLogOut) => (
                            <TR key={log.id} className="cursor-pointer" onClick={() => setSelectedLog(log)}>
                              <TD className="whitespace-nowrap font-mono">
                                {new Date(log.createdAt).toLocaleString()}
                              </TD>
                              <TD className="whitespace-nowrap">
                                <Badge tone="brand">{emailTypeLabel(log.emailType)}</Badge>
                              </TD>
                              <TD className="min-w-[200px] whitespace-nowrap">
                                <div className="max-w-[220px] truncate font-medium text-ink-900">{log.recipient?.firstName} {log.recipient?.lastName}</div>
                                <div className="max-w-[220px] truncate text-caption text-ink-500">{log.toAddress}</div>
                                {log.recipient?.matricNumber && (
                                  <div className="max-w-[220px] truncate font-mono text-caption text-ink-400">Matric: {log.recipient.matricNumber}</div>
                                )}
                              </TD>
                              <TD className="hidden whitespace-nowrap md:table-cell">
                                <ProviderBadge provider={log.provider} />
                              </TD>
                              <TD className="whitespace-nowrap">
                                <DeliveryStatusBadge status={log.status} />
                              </TD>
                              <TD className="hidden whitespace-nowrap sm:table-cell">
                                <span className="block text-right font-mono">{log.attempts}</span>
                              </TD>
                            </TR>
                          ))}
                        </TBody>
                      </Table>
                    </div>

                    {deliveryLogs && deliveryLogs.total > 0 && (
                      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 px-4 py-3 border-t border-line-100 bg-surface-muted text-caption text-ink-600">
                        <div>
                          Showing {deliveryLogs.pageSize * (deliveryLogs.page - 1) + (deliveryLogs.rows.length ? 1 : 0)}–
                          {deliveryLogs.pageSize * (deliveryLogs.page - 1) + deliveryLogs.rows.length} of {deliveryLogs.total}
                        </div>
                        <div className="flex items-center gap-2">
                          <Button
                            variant="secondary"
                            size="sm"
                            onClick={() => setDeliveryLogsPage(deliveryLogs.page - 1)}
                            disabled={deliveryLogs.page <= 1}
                            leadingIcon={<ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />}
                          >
                            Prev
                          </Button>
                          <span className="min-w-[4rem] text-center font-medium text-ink-900">
                            Page {deliveryLogs.page} of {deliveryLogs.totalPages}
                          </span>
                          <Button
                            variant="secondary"
                            size="sm"
                            onClick={() => setDeliveryLogsPage(deliveryLogs.page + 1)}
                            disabled={!deliveryLogs.hasNext}
                            trailingIcon={<ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />}
                          >
                            Next
                          </Button>
                        </div>
                      </div>
                    )}
                  </TableWrap>
                </div>
              </CardBody>
            </Card>
          </div>
        )}

        {isDirty && (
          <div className="sticky bottom-4 z-20">
            <Card className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex items-center gap-2 text-body-sm text-ink-600">
                <Shield className="h-4 w-4 text-warning" aria-hidden="true" />
                You have unsaved changes
              </div>
              <div className="flex items-center gap-2">
                <Button
                  variant="secondary"
                  onClick={() => setShowConfirmDiscard(true)}
                  leadingIcon={<RotateCcw className="h-4 w-4" aria-hidden="true" />}
                >
                  Discard Changes
                </Button>
                <Button
                  onClick={handleSave}
                  loading={saving}
                  leadingIcon={<Save className="h-4 w-4" aria-hidden="true" />}
                >
                  Save Changes
                </Button>
              </div>
            </Card>
          </div>
        )}
      </div>

      <ConfirmAction
        isOpen={showConfirmDiscard}
        onClose={() => setShowConfirmDiscard(false)}
        onConfirm={() => { handleDiscard(); return Promise.resolve(); }}
        title="Discard changes?"
        description="Any unsaved edits to system settings will be lost and reverted to the last saved values."
        resourceLabel="System Settings"
        confirmLabel="Discard Changes"
        confirmVariant="warning"
        cancelLabel="Keep Editing"
      />

      <Modal
        isOpen={alert.isOpen}
        onClose={() => setAlert({ ...alert, isOpen: false })}
        title={alert.title}
        footer={
          <Button onClick={() => setAlert({ ...alert, isOpen: false })}>Acknowledge</Button>
        }
      >
        <Alert tone={alert.type === 'success' ? 'success' : 'danger'}>
          <span className="whitespace-pre-wrap break-words">{alert.message}</span>
        </Alert>
      </Modal>

      <Modal
        isOpen={selectedLog !== null}
        size="lg"
        onClose={() => setSelectedLog(null)}
        title="Email Delivery Details"
        footer={
          <div className="flex w-full justify-end">
            <Button variant="secondary" onClick={() => setSelectedLog(null)}>
              Close
            </Button>
          </div>
        }
      >
        {selectedLog && (
          <div className="space-y-5 py-2 text-sm">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <div className="text-caption uppercase tracking-wide font-semibold text-ink-500">Log ID</div>
                <div className="font-mono text-xs break-all mt-0.5 text-ink-700">{selectedLog.id}</div>
              </div>
              <div>
                <div className="text-caption uppercase tracking-wide font-semibold text-ink-500">Created At</div>
                <div className="text-ink-700 mt-0.5">{new Date(selectedLog.createdAt).toLocaleString()}</div>
              </div>
              <div>
                <div className="text-caption uppercase tracking-wide font-semibold text-ink-500">Email Type</div>
                <div className="mt-1"><Badge tone="brand">{emailTypeLabel(selectedLog.emailType)}</Badge></div>
              </div>
              <div>
                <div className="text-caption uppercase tracking-wide font-semibold text-ink-500">Provider</div>
                <div className="mt-1"><ProviderBadge provider={selectedLog.provider} /></div>
              </div>
              <div>
                <div className="text-caption uppercase tracking-wide font-semibold text-ink-500">Status</div>
                <div className="mt-1"><DeliveryStatusBadge status={selectedLog.status} /></div>
              </div>
              <div>
                <div className="text-caption uppercase tracking-wide font-semibold text-ink-500">Attempts</div>
                <div className="text-ink-700 mt-0.5 font-mono">{selectedLog.attempts} / 3</div>
              </div>
              <div className="sm:col-span-2">
                <div className="text-caption uppercase tracking-wide font-semibold text-ink-500">To Address</div>
                <div className="text-ink-700 mt-0.5 break-all">{selectedLog.toAddress}</div>
              </div>
              {selectedLog.recipient && (
                <div className="sm:col-span-2 rounded-control bg-surface-muted p-3 border border-line-100">
                  <div className="text-caption uppercase tracking-wide font-semibold text-ink-500 mb-1">Recipient (Student)</div>
                  <div className="text-sm">
                    <div className="font-medium text-ink-900">{selectedLog.recipient.firstName} {selectedLog.recipient.lastName}</div>
                    <div className="text-ink-600 text-xs mt-0.5">ID #{selectedLog.recipient.id} · {selectedLog.recipient.email || '—'}</div>
                    {selectedLog.recipient.matricNumber && <div className="font-mono text-xs text-ink-500 mt-0.5">Matric: {selectedLog.recipient.matricNumber}</div>}
                  </div>
                </div>
              )}
              {selectedLog.triggeredByAdmin && (
                <div className="sm:col-span-2">
                  <Alert tone="warning" title="Triggered By Admin">
                    <div className="text-sm">
                      <div className="font-medium text-ink-900">{selectedLog.triggeredByAdmin.firstName} {selectedLog.triggeredByAdmin.lastName}</div>
                      <div className="text-ink-600 text-xs mt-0.5">{selectedLog.triggeredByAdmin.email} · {selectedLog.triggeredByAdmin.role}</div>
                    </div>
                  </Alert>
                </div>
              )}
              {selectedLog.studentImport && (
                <div className="sm:col-span-2">
                  <Alert tone="info" title="Bulk Import Batch">
                    <div className="text-sm">
                      <div className="font-medium text-ink-900">{selectedLog.studentImport.fileName}</div>
                      <div className="text-ink-600 text-xs mt-0.5">
                        Batch #{selectedLog.studentImport.id} · ImportNo: {selectedLog.studentImport.importNumber} ·
                        Uploaded {new Date(selectedLog.studentImport.createdAt).toLocaleString()}
                      </div>
                      {(selectedLog.studentImport.successfulRecords !== undefined || selectedLog.studentImport.totalRecords !== undefined) && (
                        <div className="text-xs text-ink-500 mt-1">
                          {selectedLog.studentImport.successfulRecords} of {selectedLog.studentImport.totalRecords} successful
                        </div>
                      )}
                    </div>
                  </Alert>
                </div>
              )}
              {selectedLog.resendMessageId && (
                <div>
                  <div className="text-caption uppercase tracking-wide font-semibold text-ink-500">Resend Message ID</div>
                  <div className="font-mono text-xs break-all mt-0.5 text-ink-700">{selectedLog.resendMessageId}</div>
                </div>
              )}
              {selectedLog.smtpMessageId && (
                <div>
                  <div className="text-caption uppercase tracking-wide font-semibold text-ink-500">SMTP Message ID</div>
                  <div className="font-mono text-xs break-all mt-0.5 text-ink-700">{selectedLog.smtpMessageId}</div>
                </div>
              )}
              {selectedLog.retryAfter && (
                <div>
                  <div className="text-caption uppercase tracking-wide font-semibold text-ink-500">Retry After</div>
                  <div className="text-ink-700 mt-0.5">{new Date(selectedLog.retryAfter).toLocaleString()}</div>
                </div>
              )}
            </div>

            {selectedLog.lastError ? (
              <Alert tone="danger" title="Last Delivery Error">
                <pre className="whitespace-pre-wrap break-words text-xs text-ink-700 leading-relaxed max-h-[300px] overflow-y-auto font-mono">{selectedLog.lastError}</pre>
              </Alert>
            ) : selectedLog.status === 'FAILED' ? (
              <Alert tone="danger">
                <span className="text-xs">Marked FAILED with no error detail captured.</span>
              </Alert>
            ) : null}

            {selectedLog.payloadSummary && (
              <div className="rounded-control border border-line-200 bg-surface-muted p-4 space-y-1.5">
                <div className="text-caption uppercase tracking-wide font-bold text-ink-600">Payload Summary (PII-Scrubbed)</div>
                <pre className="whitespace-pre-wrap break-words text-xs text-ink-700 leading-relaxed max-h-[220px] overflow-y-auto font-mono">
                  {typeof selectedLog.payloadSummary === 'string'
                    ? selectedLog.payloadSummary
                    : JSON.stringify(selectedLog.payloadSummary, null, 2)}
                </pre>
              </div>
            )}
          </div>
        )}
      </Modal>
    </PortalShell>
  );
};

export default SystemSettingsPage;
