export type DeviceCategory = 'Desktop' | 'Mobile' | 'Tablet' | 'Bot' | 'Unknown';
export type BrowserCategory =
  | 'Chrome'
  | 'Safari'
  | 'Firefox'
  | 'Edge'
  | 'Other'
  | 'Unknown';
export type OsCategory =
  | 'Windows'
  | 'macOS'
  | 'iOS'
  | 'Android'
  | 'Linux'
  | 'Other'
  | 'Unknown';

export type AccountStatus = 'active' | 'disabled';

export interface UserProfile {
  uid: string;
  email: string;
  displayName: string;
  photoURL?: string;
  status?: AccountStatus;
  disabledAt?: string | null;
  disabledBy?: string | null;
  disabledReason?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ShortLink {
  id: string;
  ownerId: string;
  originalUrl: string;
  shortCode: string;
  shortCodeLower: string;
  isCustomAlias: boolean;
  isActive: boolean;
  disabledByAdmin?: boolean;
  tags: string[];
  totalClicks: number;
  lastClickId?: string;
  createdAt: string; // ISO 8601 timestamp
  updatedAt: string; // ISO 8601 timestamp
}

export interface ClickEvent {
  id: string;
  linkId: string;
  ownerId: string;
  shortCode: string;
  shortCodeLower: string;
  clickedAt: string; // ISO 8601 timestamp
  referrer: string;
  device: DeviceCategory;
  browser: BrowserCategory;
  os: OsCategory;
  country: string;
  visitorIp?: string;
}

export type LinkFilterType = 'all' | 'custom' | 'auto';
export type LinkStatusFilter = 'all' | 'active' | 'inactive';

export type LinkSortOrder =
  | 'newest'
  | 'oldest'
  | 'most-clicks'
  | 'alias-asc'
  | 'alias-desc';

export type ThemePreference = 'light' | 'dark' | 'system';

export interface ToastItem {
  id: string;
  message: string;
  variant: 'success' | 'error' | 'info';
}

export interface ValidationResult {
  valid: boolean;
  normalized?: string;
  error?: string;
}

export interface TimeSeriesPoint {
  dateKey: string; // YYYY-MM-DD
  label: string; // e.g. Dec 12
  clicks: number;
}

export interface BreakdownItem {
  label: string;
  count: number;
  percentage: number;
}

export interface AnalyticsSummary {
  totalLinks: number;
  activeLinks: number;
  totalClicks: number;
  clicksToday: number;
  clicksOverTime: TimeSeriesPoint[];
  topLinks: ShortLink[];
  recentClicks: ClickEvent[];
  devices: BreakdownItem[];
  browsers: BreakdownItem[];
  operatingSystems: BreakdownItem[];
  referrers: BreakdownItem[];
  countries: BreakdownItem[];
}
