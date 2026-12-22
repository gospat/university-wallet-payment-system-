import React, { useEffect, useState } from 'react';
import { Save, RotateCcw, CreditCard, Shield } from 'lucide-react';
import PortalShell from '../../components/PortalShell';
import Modal from '../../components/Modal';
import { useAuth } from '../../context/AuthContext';
import { paymentConfigApi, PaymentConfigOut, GatewayStatus } from '../../services/adminApi';
import { navCounters, NavCounters } from '../../services/api';
import { useLocation } from 'react-router-dom';
import { i18n } from '../../i18n/en';
import {
  Alert,
  Button,
  Card,
  CardBody,
  ConfirmDialog,
  PageHeader,
  Skeleton,
  StatusBadge,
} from '../../components/ui';
import { cn } from '../../lib/cn';

type AlertState = { isOpen: boolean; title: string; message: string; type: 'error' | 'success' };

const GATEWAY_DESCRIPTIONS: Record<string, string> = {
  PAYSTACK: 'Wide coverage of NG banks, cards, and USSD',
  ALATPAY: "WEMA Bank's ALAT Pay; direct bank integration; supports Sandbox via apibox.alatpay.ng",
};

const PaymentConfigPage: React.FC = () => {
  const { user, logout } = useAuth();
  const location = useLocation();
  const [navCounts, setNavCounts] = useState<NavCounters>({});

  const [config, setConfig] = useState<PaymentConfigOut | null>(null);
  const [originalGateway, setOriginalGateway] = useState<'PAYSTACK' | 'ALATPAY' | null>(null);
  const [selectedGateway, setSelectedGateway] = useState<'PAYSTACK' | 'ALATPAY' | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [alert, setAlert] = useState<AlertState>({ isOpen: false, title: '', message: '', type: 'error' });
  const [showConfirm, setShowConfirm] = useState(false);

  useEffect(() => {
    navCounters().then(setNavCounts).catch(() => {});
  }, []);

  useEffect(() => {
    const ctrl = new AbortController();
    loadConfig();
    return () => ctrl.abort();
  }, []);

  const loadConfig = async () => {
    setLoading(true);
    try {
      const data = await paymentConfigApi.get();
      setConfig(data);
      setOriginalGateway(data.activeGateway);
      setSelectedGateway(data.activeGateway);
    } catch (err: any) {
      if (err?.code === 'ERR_CANCELED' || err?.name === 'CanceledError') return;
      setAlert({ isOpen: true, title: 'Failed to load', message: err?.message ?? i18n.errors.generic, type: 'error' });
    } finally {
      setLoading(false);
    }
  };

  const isChanged = originalGateway !== null && selectedGateway !== null && originalGateway !== selectedGateway;

  const handleCancel = async () => {
    await loadConfig();
  };

  const handleSaveClick = () => {
    if (!isChanged) return;
    setShowConfirm(true);
  };

  const handleConfirmSave = async () => {
    if (!selectedGateway) return;
    setSaving(true);
    try {
      const updated = await paymentConfigApi.save(selectedGateway);
      setConfig(updated);
      setOriginalGateway(updated.activeGateway);
      setSelectedGateway(updated.activeGateway);
      setShowConfirm(false);
      setAlert({ isOpen: true, title: 'Success', message: `Active payment gateway updated to ${selectedGateway}. New student payments will route through this gateway.`, type: 'success' });
    } catch (err: any) {
      if (err?.code === 'ERR_CANCELED' || err?.name === 'CanceledError') return;
      setShowConfirm(false);
      setAlert({ isOpen: true, title: 'Save failed', message: err?.message ?? i18n.errors.generic, type: 'error' });
    } finally {
      setSaving(false);
    }
  };

  const gateways: GatewayStatus[] = config?.supportedGateways ?? [
    { key: 'PAYSTACK', label: 'Paystack', status: selectedGateway === 'PAYSTACK' ? 'ACTIVE' : 'INACTIVE' },
    { key: 'ALATPAY', label: 'ALATPay', status: selectedGateway === 'ALATPAY' ? 'ACTIVE' : 'INACTIVE' },
  ];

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
          title="Payment Configuration"
          description="Choose which payment gateway routes new student payments. Existing transactions are unaffected."
        />

        {loading && (
          <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
            {[0, 1].map((i) => (
              <Card key={i}>
                <CardBody className="space-y-4">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-center gap-3">
                      <Skeleton className="h-10 w-10" />
                      <div className="space-y-2">
                        <Skeleton className="h-4 w-24" />
                        <Skeleton className="h-3 w-16" />
                      </div>
                    </div>
                    <Skeleton className="h-6 w-16" />
                  </div>
                  <Skeleton className="h-4 w-full" />
                  <Skeleton className="h-4 w-3/4" />
                </CardBody>
              </Card>
            ))}
          </div>
        )}

        {!loading && (
          <div className="w-full max-w-6xl space-y-6">
            <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
              {gateways.map((gw) => {
                const isActive = selectedGateway === gw.key;
                const isSelected = selectedGateway === gw.key;
                return (
                  <label
                    key={gw.key}
                    className={cn(
                      'block cursor-pointer overflow-hidden rounded-card border transition-all duration-[var(--dur-micro)] ease-standard',
                      isSelected
                        ? 'border-brand-200 bg-brand-50/30 shadow-card ring-2 ring-brand-500'
                        : 'border-line-200 bg-surface hover:border-line-300 hover:shadow-card',
                    )}
                  >
                    <div className="p-6">
                      <div className="mb-4 flex items-start justify-between gap-3">
                        <div className="flex min-w-0 items-center gap-3">
                          <div
                            className={cn(
                              'rounded-control p-2.5',
                              gw.key === 'PAYSTACK' ? 'bg-brand-50 text-brand-700' : 'bg-gold-50 text-gold-600',
                            )}
                          >
                            <CreditCard className="h-5 w-5" aria-hidden="true" />
                          </div>
                          <div className="min-w-0">
                            <h3 className="text-card-title text-ink-900">{gw.label}</h3>
                            <p className="break-all font-mono text-caption uppercase tracking-wide text-ink-500">
                              {gw.key}
                            </p>
                          </div>
                        </div>
                        <StatusBadge
                          status={isActive ? 'ACTIVE' : 'INACTIVE'}
                          label={isActive ? 'Active' : 'Inactive'}
                        />
                      </div>

                      <div className="mb-4 flex items-start gap-3">
                        <input
                          type="radio"
                          name="gateway"
                          checked={isSelected}
                          onChange={() => setSelectedGateway(gw.key)}
                          className="mt-0.5 h-4 w-4 border-line-300 text-brand-600 focus:ring-brand-500"
                        />
                        <p className="flex-1 text-body-sm leading-relaxed text-ink-600">
                          {GATEWAY_DESCRIPTIONS[gw.key] ?? gw.label}
                        </p>
                      </div>

                      {isActive && (
                        <div className="flex items-center gap-2 rounded-control border border-success-line bg-success-soft px-3 py-2">
                          <Shield className="h-4 w-4 shrink-0 text-success" aria-hidden="true" />
                          <span className="text-caption font-medium text-success">Currently routing live payments</span>
                        </div>
                      )}
                    </div>
                  </label>
                );
              })}
            </div>

            <Alert
              tone="info"
              title="Security note"
              icon={<Shield className="h-4.5 w-4.5" aria-hidden="true" />}
            >
              Gateway public keys live in environment variables only; never displayed or editable here for security.
            </Alert>

            {(isChanged || originalGateway !== null) && (
              <div className="fixed bottom-4 right-4 z-30 flex max-w-[calc(100vw-2rem)] flex-wrap items-center justify-end gap-3 rounded-card border border-line-200 bg-surface p-3 shadow-card sm:bottom-6 sm:right-6">
                <Button
                  variant="secondary"
                  leadingIcon={<RotateCcw className="h-4 w-4" aria-hidden="true" />}
                  onClick={handleCancel}
                  disabled={saving}
                >
                  Cancel
                </Button>
                <Button
                  leadingIcon={<Save className="h-4 w-4" aria-hidden="true" />}
                  onClick={handleSaveClick}
                  disabled={saving || !isChanged}
                  loading={saving}
                >
                  Save Changes
                </Button>
              </div>
            )}
          </div>
        )}
      </div>

      <ConfirmDialog
        isOpen={showConfirm}
        onClose={() => !saving && setShowConfirm(false)}
        onConfirm={handleConfirmSave}
        title={`Switch payment gateway to ${selectedGateway}?`}
        description={`Confirm switch active payment gateway to ${selectedGateway}? This will immediately route ALL new student payments to ${selectedGateway}. Existing Paystack/ALATPAY transactions are unaffected.`}
        objectLabel={`Payment Gateway → ${selectedGateway}`}
        reversible
        confirmLabel={`Switch to ${selectedGateway}`}
        cancelLabel="Keep Current Gateway"
        destructive={false}
        loading={saving}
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
    </PortalShell>
  );
};

export default PaymentConfigPage;
