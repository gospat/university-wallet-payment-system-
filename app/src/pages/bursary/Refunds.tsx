import React from 'react';
import { ShieldAlert, LayoutDashboard, CreditCard } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import PortalShell from '../../components/PortalShell';
import { useAuth } from '../../context/AuthContext';
import { useLocation } from 'react-router-dom';
import i18n from '../../i18n/en';
import { Alert, Button, Card, CardBody, PageHeader } from '../../components/ui';

const BursaryRefundsPage: React.FC = () => {
  const { user, logout } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();

  const fullName = `${user?.firstName ?? ''} ${user?.lastName ?? ''}`.trim();

  const dashboardPath = '/bursary/dashboard';
  const paymentsPath = '/bursary/payments';

  return (
    <PortalShell
      role="BURSARY"
      activePath={location.pathname}
      brand={i18n.portals.bursary.dashboardBrand}
      userText={fullName || i18n.portals.bursary.dashboardGreeting(fullName || '')}
      userEmail={user?.email ?? undefined}
      onLogout={logout}
      userPermissions={(user?.permissions as string[]) ?? []}
      showGlobalSearch
    >
      <div className="w-full space-y-6">
        <PageHeader
          breadcrumb={[{ label: 'Dashboard', to: dashboardPath }, { label: 'Refunds' }]}
          title="Refunds"
          description="Refunds are disabled for this portal."
          actions={
            <>
              <Button
                variant="secondary"
                leadingIcon={<LayoutDashboard className="h-4 w-4" aria-hidden="true" />}
                onClick={() => navigate(dashboardPath)}
              >
                Back to Dashboard
              </Button>
              <Button
                leadingIcon={<CreditCard className="h-4 w-4" aria-hidden="true" />}
                onClick={() => navigate(paymentsPath)}
              >
                View Payments
              </Button>
            </>
          }
        />

        <Card>
          <CardBody className="space-y-5">
            <div className="flex items-start gap-4">
              <div className="grid h-12 w-12 shrink-0 place-items-center rounded-card bg-warning-soft text-warning">
                <ShieldAlert className="h-6 w-6" aria-hidden="true" />
              </div>
              <div className="space-y-1.5">
                <h2 className="text-section text-ink-900">Refunds Disabled</h2>
                <p className="text-body-sm leading-relaxed text-ink-700">
                  For transaction reversals or account corrections, please contact the university
                  bursary office or process a manual ledger adjustment.
                </p>
              </div>
            </div>

            <Alert tone="warning" title="Audit records preserved">
              Audit records of historical refunds remain viewable in the database and downloadable
              upon admin request.
            </Alert>
          </CardBody>
        </Card>
      </div>
    </PortalShell>
  );
};

export default BursaryRefundsPage;
