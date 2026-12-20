import api from './api';

export interface UserOut {
  id: number;
  email: string;
  firstName: string;
  middleName?: string | null;
  lastName: string;
  matricNumber?: string | null;
  admissionNumber?: string | null;
  jambNumber?: string | null;
  college?: string | null;
  department?: string | null;
  program?: string | null;
  level?: number | null;
  academicSession?: string | null;
  studentType?: string | null;
  entryMode?: string | null;
  admissionYear?: number | null;
  graduationYear?: number | null;
  phoneNumber?: string | null;
  address?: string | null;
  role: 'ADMIN' | 'BURSARY' | 'STUDENT';
  accountStatus: 'ACTIVE' | 'SUSPENDED' | 'GRADUATED' | 'WITHDRAWN';
  lastLoginAt?: string | null;
  /**
   * PROTECTED SUPER ADMINISTRATOR flag (contract D1). Present on the list row so
   * the Access column can distinguish a protected super admin from a normal ADMIN.
   */
  isSuperAdmin?: boolean;
  /** Individual access mode; INHERIT (role baseline) or CUSTOM (selected subset). */
  accessMode?: AccessMode;
  /** Size of the target role's maximum permission set (denominator of "X of Y"). */
  rolePermissionCount?: number;
  /** Size of the user's EFFECTIVE (resolved) permission set. */
  effectivePermissionCount?: number;
  createdAt?: string;
  updatedAt?: string;
}

/** Individual access mode (contract D2). */
export type AccessMode = 'INHERIT' | 'CUSTOM';

export interface UserAccessUserOut {
  id: number;
  email: string;
  firstName: string;
  middleName?: string | null;
  lastName: string;
  role: 'ADMIN' | 'BURSARY' | 'STUDENT';
  accountStatus: 'ACTIVE' | 'SUSPENDED' | 'GRADUATED' | 'WITHDRAWN';
  isSuperAdmin: boolean;
}

/**
 * GET /admin/users/:id/access response (contract §2 item 2). The backend is the
 * single authority: `effectivePermissions` is the resolved set (role-base ∩
 * selected for CUSTOM; the whole role baseline for INHERIT; the full registry
 * for a super admin). `selectedPermissions` may legitimately be EMPTY.
 */
export interface UserAccessOut {
  user: UserAccessUserOut;
  accessMode: AccessMode;
  rolePermissions: string[];
  rolePermissionCount: number;
  selectedPermissions: string[];
  effectivePermissions: string[];
  effectivePermissionCount: number;
  isProtected: boolean;
}

/**
 * PATCH /admin/users/:id/access body (contract §2 item 3). `permissionKeys` is
 * required when accessMode is CUSTOM and may be an EMPTY array (an explicit
 * "zero permissions" configuration). It is ignored when accessMode is INHERIT.
 */
export interface UpdateUserAccessInput {
  accessMode: AccessMode;
  permissionKeys?: string[];
}

export interface RolePermissionOut {
  key: string;
  name: string;
  category: string;
  description?: string | null;
}

export interface RoleOut {
  role: 'ADMIN' | 'BURSARY' | 'STUDENT';
  name: string;
  description: string;
  /** true only for BURSARY — the single configurable role. */
  modifiable: boolean;
  /** true for ADMIN: protected super-administrator, never editable. */
  isSuperAdmin: boolean;
  permissions: RolePermissionOut[];
  permissionsCount: number;
}

export interface PermissionOut {
  key: string;
  name: string;
  category: string;
  description?: string | null;
  /** true = ADMIN-only; never assignable to a configurable role (BURSARY). */
  adminOnly: boolean;
  /** false for ADMIN-only capabilities — they cannot be granted to BURSARY. */
  assignable: boolean;
  /**
   * true = a Super-Admin authority (contract D4) — currently only MANAGE_ROLES.
   * Additive field exposed by GET /admin/permissions.
   */
  superAdminOnly?: boolean;
  roles_assigned: string[];
}

export interface SystemSettingsOut {
  id?: number;
  universityName: string;
  universityLogoUrl?: string | null;
  universityFaviconUrl?: string | null;
  universityAddress?: string | null;
  universityPhone?: string | null;
  universityEmail?: string | null;
  universityWebsite?: string | null;
  paystackLiveEnabled: boolean;
  activePaymentGateway: 'PAYSTACK' | 'ALATPAY';
  largePaymentThreshold: number | string;
  importErrorThreshold: number;
  receiptFooterText?: string | null;
  receiptBursarName?: string | null;
  receiptBursarTitle?: string | null;
  receiptBursarSignatureUrl?: string | null;
  receiptPrefix: string;
  paymentRefPrefix: string;
  updatedById?: number | null;
  createdAt?: string;
  updatedAt?: string;
}

export type SystemSettingsPatch = Partial<Omit<SystemSettingsOut, 'id' | 'createdAt' | 'updatedAt' | 'updatedById'>>;

export interface GatewayStatus {
  key: 'PAYSTACK' | 'ALATPAY';
  label: string;
  status: 'ACTIVE' | 'INACTIVE';
}

export interface PaymentConfigOut {
  activeGateway: 'PAYSTACK' | 'ALATPAY';
  supportedGateways: GatewayStatus[];
}

export interface PaginatedResponse<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
  pageCount: number;
}

export interface UserListParams {
  page?: number;
  pageSize?: number;
  search?: string;
  role?: 'ADMIN' | 'BURSARY' | 'STUDENT';
  accountStatus?: 'ACTIVE' | 'SUSPENDED' | 'GRADUATED' | 'WITHDRAWN';
}

export interface CreateUserInput {
  email: string;
  password: string;
  firstName: string;
  middleName?: string | null;
  lastName: string;
  matricNumber?: string | null;
  role: 'ADMIN' | 'BURSARY' | 'STUDENT';
  accountStatus?: 'ACTIVE' | 'SUSPENDED';
  phoneNumber?: string | null;
}

export interface UpdateUserInput {
  firstName?: string;
  middleName?: string | null;
  lastName?: string;
  matricNumber?: string | null;
  role?: 'ADMIN' | 'BURSARY' | 'STUDENT';
  accountStatus?: 'ACTIVE' | 'SUSPENDED' | 'GRADUATED' | 'WITHDRAWN';
  phoneNumber?: string | null;
}

export interface ResetPasswordInput {
  newPassword: string;
}

export interface UpdateRoleInput {
  permissionKeys: string[];
}

export interface UpdateRolePermissionInput extends UpdateRoleInput {}

const unwrapData = <T>(r: any): T => (r?.data?.data ?? r?.data) as T;

export const usersApi = {
  list: (params?: UserListParams) =>
    api.get<{ data: PaginatedResponse<UserOut> }>('/admin/users', { params }).then(unwrapData<PaginatedResponse<UserOut>>),
  get: (id: number) =>
    api.get<{ data: UserOut }>(`/admin/users/${id}`).then(unwrapData<UserOut>),
  create: (body: CreateUserInput) =>
    api.post<{ data: UserOut }>('/admin/users', body).then(unwrapData<UserOut>),
  update: (id: number, body: UpdateUserInput) =>
    api.patch<{ data: UserOut }>(`/admin/users/${id}`, body).then(unwrapData<UserOut>),
  deactivate: (id: number) =>
    api.post<{ data: UserOut }>(`/admin/users/${id}/deactivate`).then(unwrapData<UserOut>),
  resetPassword: (id: number, body: ResetPasswordInput) =>
    api.post<{ data: { message?: string; generatedPassword?: string } }>(`/admin/users/${id}/reset-password`, body).then(unwrapData<{ message?: string; generatedPassword?: string }>),
  remove: (id: number) =>
    api.delete(`/admin/users/${id}`).then((r: any) => unwrapData<any>(r) ?? r?.data ?? {}),
  // --- Individual access / super-admin hierarchy (contract §3 item 5) ---------
  /** GET /admin/users/:id/access — requires MANAGE_USERS; target ADMIN is super-admin only. */
  getAccess: (id: number) =>
    api.get<{ data: UserAccessOut }>(`/admin/users/${id}/access`).then(unwrapData<UserAccessOut>),
  /**
   * PATCH /admin/users/:id/access — set INHERIT or CUSTOM (with permissionKeys).
   * An EMPTY permissionKeys array is a valid explicit "zero permissions" save.
   */
  updateAccess: (id: number, body: UpdateUserAccessInput) =>
    api.patch<{ data: UserAccessOut }>(`/admin/users/${id}/access`, body).then(unwrapData<UserAccessOut>),
  /** POST /admin/users/:id/super-admin — grant/revoke the protected super-admin flag (super-admin only). */
  setSuperAdmin: (id: number, grant: boolean) =>
    api.post<{ data: UserAccessOut }>(`/admin/users/${id}/super-admin`, { grant }).then(unwrapData<UserAccessOut>),
};

export interface RoleDiff { added: string[]; removed: string[]; }

export type ConfigurableRole = 'BURSARY';

export const rolesApi = {
  list: () =>
    api
      .get<{ data: { items: RoleOut[]; configurableRoles?: ConfigurableRole[] } }>('/admin/roles')
      .then((r) => (unwrapData<any>(r)?.items ?? []) as RoleOut[]),
  get: (role: RoleOut['role']) =>
    api.get<{ data: RoleOut }>(`/admin/roles/${role}`).then(unwrapData<RoleOut>),
  // Only BURSARY is configurable; the backend rejects any other role with 403.
  assignPermissions: (role: 'ADMIN' | 'BURSARY', permissionKeys: string[]) =>
    api.post<{ data: RoleOut; diff?: RoleDiff }>('/admin/roles', { role, permissionKeys }).then((r) => unwrapData<any>(r) ?? {}),
  update: (role: 'ADMIN' | 'BURSARY', body: UpdateRolePermissionInput) =>
    api.patch<{ data: RoleOut; diff?: RoleDiff }>(`/admin/roles/${role}`, body).then((r) => unwrapData<any>(r) ?? {}),
};

export const permissionsApi = {
  list: () =>
    api.get<{ data: { items: PermissionOut[] } }>('/admin/permissions').then((r) => (unwrapData<any>(r)?.items ?? []) as PermissionOut[]),
};

export const settingsApi = {
  get: () =>
    api.get<{ data: SystemSettingsOut }>('/admin/settings').then(unwrapData<SystemSettingsOut>),
  patch: (body: SystemSettingsPatch) =>
    api.patch<{ data: SystemSettingsOut }>('/admin/settings', body).then(unwrapData<SystemSettingsOut>),
};

export const paymentConfigApi = {
  get: () =>
    api.get<{ data: PaymentConfigOut }>('/admin/payment-config').then(unwrapData<PaymentConfigOut>),
  save: (activeGateway: 'PAYSTACK' | 'ALATPAY') =>
    api.patch<{ data: PaymentConfigOut }>('/admin/payment-config', { activeGateway }).then(unwrapData<PaymentConfigOut>),
};

export type EmailTypeKey =
  | 'STUDENT_CREDENTIALS'
  | 'PASSWORD_RESET'
  | 'PAYMENT_SUCCESSFUL'
  | 'FEE_ASSIGNED'
  | 'BILL_CREATED'
  | 'REFUND_REQUESTED'
  | 'REFUND_APPROVED'
  | 'REFUND_REJECTED'
  | 'OTHER';
export type EmailProviderTypeKey = 'RESEND' | 'SMTP' | 'MOCK';
export type EmailDeliveryStatusKey = 'PENDING' | 'SENT' | 'FAILED' | 'RETRIED';

export interface EmailTemplateConfigOut {
  templateKey: string;
  senderName: string;
  senderAddress: string;
  replyToAddress?: string | null;
  portalLoginUrl: string;
  subjectLine: string;
  greeting: string;
  paragraph: string;
  buttonLabel: string;
  forceChangeNotice: string;
  closing: string;
  accentColor?: string | null;
  updatedById?: number | null;
}

export type EmailTemplateConfigPatch = Partial<Omit<EmailTemplateConfigOut, 'templateKey' | 'updatedById'>>;

export interface EmailDeliveryLogOut {
  id: string;
  emailType: EmailTypeKey;
  toAddress: string;
  recipientId?: number | null;
  recipient?: {
    id: number;
    email?: string;
    firstName?: string;
    lastName?: string;
    matricNumber?: string | null;
  } | null;
  triggeredByAdminId?: number | null;
  triggeredByAdmin?: {
    id: number;
    email: string;
    firstName?: string;
    lastName?: string;
    role: string;
  } | null;
  studentImportId?: number | null;
  studentImport?: {
    id: number;
    importNumber: string;
    fileName: string;
    createdAt: string;
    totalRecords?: number;
    successfulRecords?: number;
  } | null;
  idempotencyKey?: string;
  provider: EmailProviderTypeKey;
  status: EmailDeliveryStatusKey;
  resendMessageId?: string | null;
  smtpMessageId?: string | null;
  attempts: number;
  lastError?: string | null;
  retryAfter?: string | null;
  payloadSummary?: any;
  createdAt: string;
  updatedAt?: string;
}

export interface EmailDeliveryListOut {
  rows: EmailDeliveryLogOut[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
  hasNext: boolean;
}

/**
 * §13/§14 — honest credential-resend result. `queued` is a queue hand-off only;
 * `sent` is true only when the provider confirmed acceptance.
 */
export interface CredentialResendOut {
  deliveryLogId: string | null;
  delivery: "queued" | "inline" | "deduped" | "skipped";
  status: string | null;
  queued: boolean;
  sent: boolean;
  message: string;
}

export interface EmailDeliveryListParams {
  page?: number;
  pageSize?: number;
  emailType?: EmailTypeKey;
  status?: EmailDeliveryStatusKey;
  toAddressContains?: string;
  recipientId?: number;
  studentImportId?: number;
}

export const emailTemplatesApi = {
  get: (templateKey: string) =>
    api.get<{ data: EmailTemplateConfigOut }>(`/admin/email-templates/${encodeURIComponent(templateKey)}`).then(unwrapData<EmailTemplateConfigOut>),
  patch: (templateKey: string, patch: EmailTemplateConfigPatch) =>
    api.patch<{ data: EmailTemplateConfigOut }>(`/admin/email-templates/${encodeURIComponent(templateKey)}`, patch).then(unwrapData<EmailTemplateConfigOut>),
};

export const emailDeliveryLogsApi = {
  list: (params?: EmailDeliveryListParams) => {
    const search = new URLSearchParams();
    const p = params || {};
    if (p.page) search.set('page', String(p.page));
    if (p.pageSize) search.set('pageSize', String(p.pageSize));
    if (p.emailType) search.set('emailType', p.emailType);
    if (p.status) search.set('status', p.status);
    if (p.toAddressContains) search.set('toAddressContains', p.toAddressContains);
    if (p.recipientId) search.set('recipientId', String(p.recipientId));
    if (p.studentImportId) search.set('studentImportId', String(p.studentImportId));
    const qs = search.toString();
    return api
      .get<{ data: EmailDeliveryListOut }>(`/admin/email-delivery-logs${qs ? `?${qs}` : ''}`)
      .then(unwrapData<EmailDeliveryListOut>);
  },
  get: (id: string | number) =>
    api.get<{ data: EmailDeliveryLogOut }>(`/admin/email-delivery-logs/${encodeURIComponent(String(id))}`).then(unwrapData<EmailDeliveryLogOut>),
};

export const emailResendCredentialsApi = {
  resend: (userId: number) =>
    api.post<{ data: CredentialResendOut }>(`/admin/users/${userId}/resend-credentials`).then(unwrapData<CredentialResendOut>),
};
