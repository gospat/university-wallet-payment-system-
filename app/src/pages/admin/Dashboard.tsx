import React, { useEffect, useState } from 'react';
import { useAuth } from '../../context/AuthContext';
import { Users, DollarSign, Banknote, Shield, Mail, Receipt, UserPlus, BarChart3, Settings, ScrollText } from 'lucide-react';
import api, { navCounters, NavCounters } from '../../services/api';
import Modal from '../../components/Modal';
import PortalShell from '../../components/PortalShell';
import { useLocation, useNavigate } from 'react-router-dom';
import { i18n } from '../../i18n/en';
import {
  PageHeader,
  Card,
  Stat,
  Badge,
  Alert,
  EmptyState,
  Button,
  Field,
  Input,
} from '../../components/ui';

const AdminDashboard: React.FC = () => {
  const { user, logout } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const [stats, setStats] = useState<any>(null);
  const [navCounts, setNavCounts] = useState<NavCounters>({});

  // Modals state
  const [showAddStudentModal, setShowAddStudentModal] = useState(false);
  const [alertModal, setAlertModal] = useState({ isOpen: false, title: '', message: '', type: 'error' as 'error' | 'success' });
  const [studentForm, setStudentForm] = useState({ email: '', firstName: '', lastName: '', matricNumber: '', password: 'student123', college: '', department: '', program: '' });
  const [loading, setLoading] = useState(false);

  const fullName = `${user?.firstName ?? ''} ${user?.lastName ?? ''}`.trim();

  const showAlert = (title: string, message: string, type: 'error' | 'success' = 'error') => {
    setAlertModal({ isOpen: true, title, message, type });
  };

  useEffect(() => {
    fetchStats();
    navCounters().then(setNavCounts);
  }, []);

  const fetchStats = async () => {
    try {
      const res = await api.get('/admin/stats');
      setStats(res.data.data);
    } catch (error) {
      console.error('Failed to fetch stats', error);
    }
  };

  const handleAddStudent = async () => {
    const { email, firstName, lastName, matricNumber, password, college, department, program } = studentForm;

    if (!email || !firstName || !lastName || !matricNumber) {
      showAlert('Validation Error', 'All fields are required.');
      return;
    }

    setLoading(true);
    try {
      await api.post('/admin/students', { email, firstName, lastName, matricNumber, password, college, department, program });
      setShowAddStudentModal(false);
      setStudentForm({ email: '', firstName: '', lastName: '', matricNumber: '', password: 'student123', college: '', department: '', program: '' });
      showAlert('Success', 'Student added successfully!', 'success');
      fetchStats(); // Refresh stats to update total student count
    } catch (err: any) {
      showAlert('Error', err.response?.data?.message || 'Failed to add student');
    } finally {
      setLoading(false);
    }
  };

  const auditLogs: any[] = stats?.auditLogs ?? [];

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
      <div className="w-full space-y-6">
        <PageHeader
          title={`Welcome back, ${user?.firstName || 'Administrator'}`}
          description={
            <span className="inline-flex flex-wrap items-center gap-x-3 gap-y-1">
              <span className="inline-flex items-center gap-1.5">
                <Shield className="h-3.5 w-3.5 text-ink-400" />
                Administrator
              </span>
              {user?.email ? (
                <span className="inline-flex items-center gap-1.5">
                  <Mail className="h-3.5 w-3.5 text-ink-400" />
                  {user.email}
                </span>
              ) : null}
            </span>
          }
          actions={
            <Button
              accent="brand"
              leadingIcon={<UserPlus className="h-4 w-4" />}
              onClick={() => setShowAddStudentModal(true)}
            >
              Add New Student
            </Button>
          }
        />

        {/* Identity strip */}
        <Card>
          <div className="flex flex-col items-center gap-4 p-5 sm:flex-row sm:items-center">
            <span className="flex h-14 w-14 shrink-0 items-center justify-center rounded-full bg-navy-800 text-lg font-bold text-white shadow-card">
              {user?.firstName?.[0]}
              {user?.lastName?.[0]}
            </span>
            <div className="min-w-0 flex-1 text-center sm:text-left">
              <h2 className="text-section text-ink-900">{fullName || 'Administrator'}</h2>
              <p className="mt-0.5 truncate text-body-sm text-ink-500">
                {user?.email || 'admin@university.edu.ng'}
              </p>
            </div>
            <Badge tone="brand" className="shrink-0">
              Full Access
            </Badge>
          </div>
        </Card>

        {/* Operational metrics lead (§13) — student and billing-configuration
            health first, ahead of the collection figures. */}
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Stat
            label="Total Students"
            value={(stats?.stats?.totalStudents ?? 0).toLocaleString()}
            icon={<Users className="h-4 w-4" />}
            tone="brand"
          />
          <Stat
            label="Total Bills Configured"
            value={(stats?.stats?.totalFeesConfigured ?? stats?.stats?.totalFees ?? 0).toLocaleString()}
            icon={<Banknote className="h-4 w-4" />}
            tone="neutral"
          />
        </div>

        {/* Collection context — supporting figures, kept visually softer than
            the operational metrics above so the page no longer reads as an
            equal-sized card collection (§13). */}
        <Card>
          <div className="grid grid-cols-1 gap-3 p-4 sm:grid-cols-2 md:p-5">
            <div className="flex items-center justify-between gap-3 rounded-control bg-surface-muted px-4 py-3">
              <span className="inline-flex items-center gap-2 text-body-sm text-ink-500">
                <DollarSign className="h-4 w-4 text-ink-400" aria-hidden="true" />
                Total Collected
              </span>
              <span className="text-section font-semibold tabular-nums text-ink-700">
                ₦{Number(stats?.stats?.totalCollected ?? 0).toLocaleString()}
              </span>
            </div>
            <div className="flex items-center justify-between gap-3 rounded-control bg-surface-muted px-4 py-3">
              <span className="inline-flex items-center gap-2 text-body-sm text-ink-500">
                <Receipt className="h-4 w-4 text-ink-400" aria-hidden="true" />
                Receipts Issued
              </span>
              <span className="text-section font-semibold tabular-nums text-ink-700">
                {Number(stats?.stats?.receiptsIssued ?? stats?.stats?.totalFeesConfigured ?? 0).toLocaleString()}
              </span>
            </div>
          </div>
        </Card>

        {/* Content area */}
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
          {/* System audit logs */}
          <Card className="lg:col-span-2">
            <div className="flex items-center justify-between border-b border-line-100 px-5 py-4">
              <h3 className="inline-flex items-center gap-2 text-card-title text-ink-900">
                <ScrollText className="h-4 w-4 text-ink-400" /> System Audit Logs
              </h3>
            </div>
            <div className="p-5">
              {auditLogs.length === 0 ? (
                <EmptyState
                  icon={<ScrollText className="h-6 w-6" />}
                  title="No recent activity"
                  description="Administrative actions will appear here as they occur."
                />
              ) : (
                <ul className="divide-y divide-line-100">
                  {auditLogs.map((log: any) => (
                    <li key={log.id} className="flex items-start justify-between gap-4 py-3 first:pt-0 last:pb-0">
                      <div className="flex min-w-0 items-start gap-3">
                        <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-brand-500" aria-hidden="true" />
                        <div className="min-w-0">
                          <p className="text-body font-medium text-ink-900">{log.action}</p>
                          <p className="mt-0.5 text-caption text-ink-500">
                            {log.user ? `${log.user.firstName} ${log.user.lastName}` : 'System'} &middot; IP:{' '}
                            {log.ipAddress || 'Unknown'}
                          </p>
                        </div>
                      </div>
                      <span className="shrink-0 text-caption text-ink-400">
                        {new Date(log.createdAt).toLocaleString()}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </Card>

          {/* Quick management */}
          <Card>
            <div className="border-b border-line-100 px-5 py-4">
              <h3 className="text-card-title text-ink-900">Quick Management</h3>
            </div>
            <div className="space-y-2 p-4">
              <Button
                variant="secondary"
                fullWidth
                className="justify-start"
                leadingIcon={<UserPlus className="h-4 w-4" />}
                onClick={() => setShowAddStudentModal(true)}
              >
                Add New Student
              </Button>
              <Button
                variant="secondary"
                fullWidth
                className="justify-start"
                leadingIcon={<BarChart3 className="h-4 w-4" />}
                onClick={() => navigate('/admin/reports/centre')}
              >
                View Transaction Reports
              </Button>
              <Button
                variant="secondary"
                fullWidth
                className="justify-start"
                leadingIcon={<Settings className="h-4 w-4" />}
                onClick={() => navigate('/admin/settings')}
              >
                System Settings
              </Button>
            </div>
          </Card>
        </div>
      </div>

      {/* Add Student Modal */}
      <Modal
        isOpen={showAddStudentModal}
        onClose={() => setShowAddStudentModal(false)}
        title="Add New Student"
        footer={
          <>
            <Button variant="ghost" onClick={() => setShowAddStudentModal(false)}>
              Cancel
            </Button>
            <Button accent="brand" onClick={handleAddStudent} disabled={loading} loading={loading}>
              Add Student
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <Field label="Email Address" htmlFor="adm-email">
            <Input
              id="adm-email"
              type="email"
              value={studentForm.email}
              onChange={(e) => setStudentForm({ ...studentForm, email: e.target.value })}
              placeholder="student@university.edu.ng"
            />
          </Field>
          <div className="grid grid-cols-2 gap-4">
            <Field label="First Name" htmlFor="adm-first">
              <Input
                id="adm-first"
                type="text"
                value={studentForm.firstName}
                onChange={(e) => setStudentForm({ ...studentForm, firstName: e.target.value })}
                placeholder="John"
              />
            </Field>
            <Field label="Last Name" htmlFor="adm-last">
              <Input
                id="adm-last"
                type="text"
                value={studentForm.lastName}
                onChange={(e) => setStudentForm({ ...studentForm, lastName: e.target.value })}
                placeholder="Doe"
              />
            </Field>
          </div>
          <Field label="Matric Number" htmlFor="adm-matric">
            <Input
              id="adm-matric"
              type="text"
              value={studentForm.matricNumber}
              onChange={(e) => setStudentForm({ ...studentForm, matricNumber: e.target.value })}
              placeholder="2023/SCI/1000"
            />
          </Field>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <Field label="College" htmlFor="adm-college">
              <Input
                id="adm-college"
                type="text"
                value={studentForm.college}
                onChange={(e) => setStudentForm({ ...studentForm, college: e.target.value })}
                placeholder="College of Science"
              />
            </Field>
            <Field label="Department" htmlFor="adm-dept">
              <Input
                id="adm-dept"
                type="text"
                value={studentForm.department}
                onChange={(e) => setStudentForm({ ...studentForm, department: e.target.value })}
                placeholder="Computer Science"
              />
            </Field>
            <Field label="Program" htmlFor="adm-program">
              <Input
                id="adm-program"
                type="text"
                value={studentForm.program}
                onChange={(e) => setStudentForm({ ...studentForm, program: e.target.value })}
                placeholder="B.Sc. Computer Science"
              />
            </Field>
          </div>
          <Field label="Default Password" htmlFor="adm-password" helper="The student should change this after first sign-in.">
            <Input
              id="adm-password"
              type="text"
              value={studentForm.password}
              onChange={(e) => setStudentForm({ ...studentForm, password: e.target.value })}
              className="bg-surface-muted"
            />
          </Field>
        </div>
      </Modal>

      {/* General Alert Modal */}
      <Modal
        isOpen={alertModal.isOpen}
        onClose={() => setAlertModal({ ...alertModal, isOpen: false })}
        title={alertModal.title}
        footer={
          <Button
            accent="brand"
            onClick={() => setAlertModal({ ...alertModal, isOpen: false })}
          >
            Acknowledge
          </Button>
        }
      >
        <Alert tone={alertModal.type === 'success' ? 'success' : 'danger'} title={alertModal.message} />
      </Modal>
    </PortalShell>
  );
};

export default AdminDashboard;
