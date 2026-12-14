import { auth } from '../firebase';
import type {
  AdminAuditLogEntry,
  AdminLinkRecord,
  AdminOverviewData,
  AdminPlatformAnalyticsData,
  AdminSessionStatus,
  AdminSettingsInfo,
  AdminUserDetailResponse,
  AdminUserRecord,
  AdminVisitorRecordsResponse,
  PaginatedResponse,
} from '../types/admin';
import type { AccountStatus } from '../types/link';

export class AdminApiError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = 'AdminApiError';
    this.status = status;
  }
}

async function executeAdminRequest(
  path: string,
  init: RequestInit,
  idToken: string,
): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set('Authorization', `Bearer ${idToken}`);
  if (init.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  try {
    return await fetch(`/api/admin${path}`, {
      ...init,
      headers,
    });
  } catch {
    throw new AdminApiError(
      'Unable to connect to TinyRoute server. Check your connection and retry.',
      0,
    );
  }
}

async function adminFetch<T>(
  path: string,
  init: RequestInit = {},
): Promise<T> {
  const currentUser = auth.currentUser;
  if (!currentUser) {
    throw new AdminApiError('Sign in to access administrator tools.', 401);
  }

  const method = (init.method ?? 'GET').toUpperCase();
  const isIdempotentGet = method === 'GET';

  let idToken = await currentUser.getIdToken();
  let response: Response;

  try {
    response = await executeAdminRequest(path, init, idToken);
  } catch (err) {
    if (!isIdempotentGet) throw err;
    await new Promise((resolve) => setTimeout(resolve, 350));
    response = await executeAdminRequest(path, init, idToken);
  }

  // Automatic 1x force-refresh retry when an ID token has expired
  if (response.status === 401) {
    idToken = await currentUser.getIdToken(true);
    response = await executeAdminRequest(path, init, idToken);
  } else if (
    isIdempotentGet &&
    (response.status === 502 || response.status === 503 || response.status === 504)
  ) {
    await new Promise((resolve) => setTimeout(resolve, 350));
    response = await executeAdminRequest(path, init, idToken);
  }

  const text = await response.text();
  let parsed: unknown = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }
  }

  if (!response.ok) {
    const message =
      parsed &&
      typeof parsed === 'object' &&
      'error' in parsed &&
      typeof (parsed as { error?: unknown }).error === 'string'
        ? (parsed as { error: string }).error
        : 'Unable to complete the administrative request right now.';
    throw new AdminApiError(message, response.status);
  }

  return parsed as T;
}

let inFlightSessionCheck: {
  uid: string;
  promise: Promise<AdminSessionStatus>;
} | null = null;

export const adminApi = {
  checkSession(): Promise<AdminSessionStatus> {
    const uid = auth.currentUser?.uid ?? '';
    if (uid && inFlightSessionCheck && inFlightSessionCheck.uid === uid) {
      return inFlightSessionCheck.promise;
    }
    const promise = adminFetch<AdminSessionStatus>('/session').finally(() => {
      if (inFlightSessionCheck?.promise === promise) {
        inFlightSessionCheck = null;
      }
    });
    if (uid) {
      inFlightSessionCheck = { uid, promise };
    }
    return promise;
  },

  getOverview(): Promise<AdminOverviewData> {
    return adminFetch<AdminOverviewData>('/overview');
  },

  listUsers(params: {
    q?: string;
    status?: string;
    page?: number;
    pageSize?: number;
  }): Promise<PaginatedResponse<AdminUserRecord>> {
    const qs = new URLSearchParams();
    if (params.q) qs.set('q', params.q);
    if (params.status && params.status !== 'all') qs.set('status', params.status);
    if (params.page) qs.set('page', String(params.page));
    if (params.pageSize) qs.set('pageSize', String(params.pageSize));
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return adminFetch<PaginatedResponse<AdminUserRecord>>(`/users${suffix}`);
  },

  getUserDetail(uid: string): Promise<AdminUserDetailResponse> {
    return adminFetch<AdminUserDetailResponse>(
      `/users/${encodeURIComponent(uid)}`,
    );
  },

  updateUserStatus(
    uid: string,
    payload: { status: AccountStatus; reason?: string },
  ): Promise<{ ok: boolean; uid: string; status: AccountStatus }> {
    return adminFetch(`/users/${encodeURIComponent(uid)}/status`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
  },

  removeUser(
    uid: string,
    payload: { confirmUid: string; reason?: string },
  ): Promise<{
    ok: boolean;
    uid: string;
    deletedLinks: number;
    deletedClicks: number;
    authAccountDeleted?: boolean;
    authNote: string;
  }> {
    return adminFetch(`/users/${encodeURIComponent(uid)}`, {
      method: 'DELETE',
      body: JSON.stringify(payload),
    });
  },

  listLinks(params: {
    q?: string;
    status?: string;
    page?: number;
    pageSize?: number;
  }): Promise<PaginatedResponse<AdminLinkRecord>> {
    const qs = new URLSearchParams();
    if (params.q) qs.set('q', params.q);
    if (params.status && params.status !== 'all') qs.set('status', params.status);
    if (params.page) qs.set('page', String(params.page));
    if (params.pageSize) qs.set('pageSize', String(params.pageSize));
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return adminFetch<PaginatedResponse<AdminLinkRecord>>(`/links${suffix}`);
  },

  updateLinkStatus(
    ownerId: string,
    linkId: string,
    payload: { shortCodeLower: string; isActive: boolean; reason?: string },
  ): Promise<{ ok: boolean; isActive: boolean; disabledByAdmin: boolean }> {
    return adminFetch(
      `/links/${encodeURIComponent(ownerId)}/${encodeURIComponent(linkId)}/status`,
      {
        method: 'PATCH',
        body: JSON.stringify(payload),
      },
    );
  },

  deleteLink(
    ownerId: string,
    linkId: string,
    payload: { shortCodeLower: string; reason?: string },
  ): Promise<{ ok: boolean; removedClicks: number }> {
    return adminFetch(
      `/links/${encodeURIComponent(ownerId)}/${encodeURIComponent(linkId)}`,
      {
        method: 'DELETE',
        body: JSON.stringify(payload),
      },
    );
  },

  inspectVisitorRecords(
    ownerId: string,
    linkId: string,
    payload: { shortCode: string; reason: string },
  ): Promise<AdminVisitorRecordsResponse> {
    return adminFetch<AdminVisitorRecordsResponse>(
      `/links/${encodeURIComponent(ownerId)}/${encodeURIComponent(linkId)}/visitor-records`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    );
  },

  getAnalytics(days = 14): Promise<AdminPlatformAnalyticsData> {
    return adminFetch<AdminPlatformAnalyticsData>(`/analytics?days=${days}`);
  },

  listAuditLogs(params: {
    q?: string;
    action?: string;
    result?: string;
    page?: number;
    pageSize?: number;
  }): Promise<PaginatedResponse<AdminAuditLogEntry>> {
    const qs = new URLSearchParams();
    if (params.q) qs.set('q', params.q);
    if (params.action && params.action !== 'all') qs.set('action', params.action);
    if (params.result && params.result !== 'all') qs.set('result', params.result);
    if (params.page) qs.set('page', String(params.page));
    if (params.pageSize) qs.set('pageSize', String(params.pageSize));
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return adminFetch<PaginatedResponse<AdminAuditLogEntry>>(
      `/audit-logs${suffix}`,
    );
  },

  getSettings(): Promise<AdminSettingsInfo> {
    return adminFetch<AdminSettingsInfo>('/settings');
  },
};
