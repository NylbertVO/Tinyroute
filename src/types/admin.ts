import type {
  AccountStatus,
  BreakdownItem,
  ClickEvent,
  TimeSeriesPoint,
} from './link';

export type AuditAction =
  | 'USER_DISABLED'
  | 'USER_ENABLED'
  | 'USER_REMOVED'
  | 'LINK_DISABLED'
  | 'LINK_ENABLED'
  | 'LINK_DELETED'
  | 'SENSITIVE_VISITOR_RECORDS_ACCESSED';

export type AuditTargetType = 'user' | 'link' | 'visitor_records' | 'system';

export interface AdminSessionStatus {
  isAdmin: boolean;
  uid?: string;
  email?: string;
}

export interface AdminUserRecord {
  uid: string;
  email: string;
  displayName: string;
  photoURL?: string;
  status: AccountStatus;
  disabledAt: string | null;
  disabledBy: string | null;
  disabledReason: string | null;
  createdAt: string;
  updatedAt: string;
  linkCount: number;
  activeLinkCount: number;
  totalClicks: number;
}

export interface AdminLinkRecord {
  linkId: string;
  ownerId: string;
  ownerEmail: string;
  ownerName: string;
  shortCode: string;
  shortCodeLower: string;
  originalUrl: string;
  isActive: boolean;
  disabledByAdmin: boolean;
  totalClicks: number;
  createdAt: string;
  updatedAt: string;
}

export interface AdminAuditLogEntry {
  id: string;
  adminUid: string;
  adminEmail: string;
  action: AuditAction;
  targetType: AuditTargetType;
  targetId: string;
  targetLabel: string;
  reason?: string;
  result: 'success' | 'failure';
  details?: string;
  timestamp: string;
}

export interface AdminOverviewData {
  stats: {
    totalUsers: number;
    disabledUsers: number;
    totalLinks: number;
    activeLinks: number;
    disabledLinks: number;
    totalClicks: number;
  };
  recentRegistrations: AdminUserRecord[];
  recentActivity: AdminAuditLogEntry[];
  recentLinks: AdminLinkRecord[];
}

export interface PaginatedResponse<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export interface AdminUserDetailResponse {
  user: AdminUserRecord;
  links: AdminLinkRecord[];
}

export interface RegistrationSeriesPoint {
  dateKey: string;
  label: string;
  registrations: number;
}

export interface AdminPlatformAnalyticsData {
  totalUsers: number;
  totalLinks: number;
  activeLinks: number;
  disabledLinks: number;
  totalClicks: number;
  clicksToday: number;
  clicksOverTime: TimeSeriesPoint[];
  registrationsOverTime: RegistrationSeriesPoint[];
  mostUsedLinks: AdminLinkRecord[];
  devices: BreakdownItem[];
  browsers: BreakdownItem[];
  operatingSystems: BreakdownItem[];
  referrers: BreakdownItem[];
  countries: BreakdownItem[];
}

export interface AdminVisitorRecordsResponse {
  linkId: string;
  ownerId: string;
  shortCode: string;
  auditLogId: string;
  records: ClickEvent[];
}

export interface AdminSettingsInfo {
  currentAdminUid: string;
  currentAdminEmail: string;
  configuredAdminCount: number;
  projectId: string;
  privacyPolicy: {
    ownerAccess: string;
    adminAccess: string;
    publicExposure: string;
    auditRetention: string;
    authAccountDeletionNote: string;
  };
}
