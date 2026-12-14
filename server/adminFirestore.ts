import crypto from 'node:crypto';
import type {
  AdminAuditLogEntry,
  AuditAction,
  AuditTargetType,
} from '../src/types/admin.ts';
import type {
  AccountStatus,
  BrowserCategory,
  ClickEvent,
  DeviceCategory,
  OsCategory,
} from '../src/types/link.ts';

interface FirestoreValue {
  stringValue?: string;
  booleanValue?: boolean;
  integerValue?: string;
  timestampValue?: string;
  nullValue?: null;
}

interface FirestoreDocument {
  name?: string;
  fields?: Record<string, FirestoreValue>;
  createTime?: string;
  updateTime?: string;
}

export interface RawUserDoc {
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
}

export interface RawPublicRouteDoc {
  shortCode: string;
  shortCodeLower: string;
  originalUrl: string;
  linkId: string;
  ownerId: string;
  isActive: boolean;
  disabledByAdmin: boolean;
  totalClicks: number;
  createdAt: string;
  updatedAt: string;
}

export interface AdminFirestoreConfig {
  docRoot: string;
  apiBase: string;
  apiKey?: string;
  fetchImpl?: typeof fetch;
}

export interface AuditLogInput {
  adminUid: string;
  adminEmail: string;
  action: AuditAction;
  targetType: AuditTargetType;
  targetId: string;
  targetLabel?: string;
  reason?: string;
  result: 'success' | 'failure';
  details?: string;
}

export class AdminFirestoreError extends Error {
  readonly status: number;
  readonly firestoreStatus?: string;
  readonly collectionPath?: string;
  readonly operation: string;
  readonly retryable: boolean;

  constructor(options: {
    status: number;
    message: string;
    operation: string;
    firestoreStatus?: string;
    collectionPath?: string;
    retryable?: boolean;
  }) {
    super(options.message);
    this.name = 'AdminFirestoreError';
    this.status = options.status;
    this.firestoreStatus = options.firestoreStatus;
    this.collectionPath = options.collectionPath;
    this.operation = options.operation;
    this.retryable =
      options.retryable ??
      (options.status === 429 ||
        options.status === 502 ||
        options.status === 503 ||
        options.status === 504 ||
        options.status >= 500);
  }
}

interface ParsedFirestoreError {
  status?: string;
  message?: string;
}

function parseFirestoreErrorBody(rawBody: string): ParsedFirestoreError {
  if (!rawBody) return {};
  try {
    const parsed = JSON.parse(rawBody) as
      | { error?: { status?: string; message?: string } }
      | Array<{ error?: { status?: string; message?: string } }>;
    const errObj = Array.isArray(parsed) ? parsed[0]?.error : parsed?.error;
    if (errObj && typeof errObj === 'object') {
      return {
        status: typeof errObj.status === 'string' ? errObj.status : undefined,
        message: typeof errObj.message === 'string' ? errObj.message : undefined,
      };
    }
  } catch {
    // Non-JSON upstream error body
  }
  return {};
}

function splitCollectionPath(collectionPath: string): {
  parentSuffix: string;
  collectionId: string;
} {
  const segments = collectionPath.split('/').filter(Boolean);
  if (segments.length === 0 || segments.length % 2 === 0) {
    throw new Error(`Invalid Firestore collection path: ${collectionPath}`);
  }
  const collectionId = segments[segments.length - 1];
  const parentSuffix = segments.slice(0, -1).join('/');
  return { parentSuffix, collectionId };
}

function docIdFromName(name: string | undefined): string {
  if (!name) return '';
  const parts = name.split('/');
  return parts[parts.length - 1] ?? '';
}

function strVal(v: FirestoreValue | undefined, fallback = ''): string {
  return typeof v?.stringValue === 'string' ? v.stringValue : fallback;
}

function tsVal(v: FirestoreValue | undefined, fallback?: string): string {
  if (typeof v?.timestampValue === 'string') return v.timestampValue;
  if (typeof v?.stringValue === 'string') return v.stringValue;
  return fallback ?? new Date().toISOString();
}

function boolVal(v: FirestoreValue | undefined, fallback = false): boolean {
  return typeof v?.booleanValue === 'boolean' ? v.booleanValue : fallback;
}

function intVal(v: FirestoreValue | undefined, fallback = 0): number {
  if (typeof v?.integerValue === 'string') {
    const parsed = Number(v.integerValue);
    return Number.isFinite(parsed) ? parsed : fallback;
  }
  return fallback;
}

interface CachedReadEntry<T> {
  value: T;
  expiresAt: number;
}

const ADMIN_READ_CACHE_TTL_MS = 10_000;
const RUN_QUERY_PAGE_SIZE = 200;

export class AdminFirestoreClient {
  private readonly docRoot: string;
  private readonly apiBase: string;
  private readonly apiKey?: string;
  private readonly fetchImpl: typeof fetch;
  private readonly readCache = new Map<string, CachedReadEntry<unknown>>();

  constructor(config: AdminFirestoreConfig) {
    this.docRoot = config.docRoot;
    this.apiBase = config.apiBase;
    this.apiKey = config.apiKey;
    this.fetchImpl = config.fetchImpl ?? globalThis.fetch;
  }

  private withApiKey(url: string): string {
    if (!this.apiKey) return url;
    const sep = url.includes('?') ? '&' : '?';
    return `${url}${sep}key=${encodeURIComponent(this.apiKey)}`;
  }

  private async executeFetch(
    url: string,
    init: RequestInit,
    operation: string,
    collectionPath?: string,
  ): Promise<Response> {
    try {
      return await this.fetchImpl(url, {
        ...init,
        signal: init.signal ?? AbortSignal.timeout(12_000),
      });
    } catch (error) {
      const detail = error instanceof Error ? error.message : 'Network error';
      throw new AdminFirestoreError({
        status: 503,
        operation,
        collectionPath,
        firestoreStatus: 'UNAVAILABLE',
        message: `Firestore ${operation} network error${collectionPath ? ` for ${collectionPath}` : ''}: ${detail}`,
        retryable: true,
      });
    }
  }

  private async toFirestoreError(
    res: Response,
    operation: string,
    collectionPath?: string,
  ): Promise<AdminFirestoreError> {
    const rawBody = await res.text().catch(() => '');
    const parsed = parseFirestoreErrorBody(rawBody);
    const detail = parsed.message ?? rawBody.slice(0, 200);
    return new AdminFirestoreError({
      status: res.status,
      operation,
      collectionPath,
      firestoreStatus: parsed.status,
      message: `Firestore ${operation} failed${collectionPath ? ` for ${collectionPath}` : ''} (${res.status}${parsed.status ? ` ${parsed.status}` : ''}): ${detail}`,
    });
  }

  private getCached<T>(key: string): T | null {
    const entry = this.readCache.get(key);
    if (!entry) return null;
    if (entry.expiresAt <= Date.now()) {
      this.readCache.delete(key);
      return null;
    }
    return entry.value as T;
  }

  private setCached<T>(key: string, value: T): T {
    this.readCache.set(key, {
      value,
      expiresAt: Date.now() + ADMIN_READ_CACHE_TTL_MS,
    });
    return value;
  }

  private invalidateReadCache(): void {
    this.readCache.clear();
  }

  /**
   * Lists all documents in a collection or subcollection using Firestore REST
   * `POST :runQuery` (matching the official Firebase Client SDK query RPC) with
   * deterministic `__name__` cursor pagination.
   */
  private async fetchAllCollectionDocs(
    collectionPath: string,
    idToken: string,
    maxPages = 10,
  ): Promise<FirestoreDocument[]> {
    const { parentSuffix, collectionId } = splitCollectionPath(collectionPath);
    const runQueryBase = parentSuffix
      ? `${this.apiBase}/${parentSuffix}:runQuery`
      : `${this.apiBase}:runQuery`;
    const url = this.withApiKey(runQueryBase);

    const docs: FirestoreDocument[] = [];
    let lastDocName: string | undefined;

    for (let page = 0; page < maxPages; page++) {
      const structuredQuery: Record<string, unknown> = {
        from: [{ collectionId }],
        orderBy: [{ field: { fieldPath: '__name__' }, direction: 'ASCENDING' }],
        limit: RUN_QUERY_PAGE_SIZE,
      };
      if (lastDocName) {
        structuredQuery.startAt = {
          values: [{ referenceValue: lastDocName }],
          before: false,
        };
      }

      const res = await this.executeFetch(
        url,
        {
          method: 'POST',
          headers: {
            Accept: 'application/json',
            'Content-Type': 'application/json',
            Authorization: `Bearer ${idToken}`,
          },
          body: JSON.stringify({ structuredQuery }),
        },
        'query',
        collectionPath,
      );

      if (res.status === 404) {
        break;
      }
      if (!res.ok) {
        throw await this.toFirestoreError(res, 'query', collectionPath);
      }

      const rows = (await res.json()) as Array<{
        document?: FirestoreDocument;
      }>;
      const pageDocs = Array.isArray(rows)
        ? rows
            .filter(
              (r): r is { document: FirestoreDocument } =>
                Boolean(r && r.document),
            )
            .map((r) => r.document)
        : [];

      docs.push(...pageDocs);

      if (pageDocs.length < RUN_QUERY_PAGE_SIZE) {
        break;
      }

      const nextCursor = pageDocs[pageDocs.length - 1]?.name;
      if (!nextCursor || nextCursor === lastDocName) {
        break;
      }
      lastDocName = nextCursor;
    }

    return docs;
  }

  async listUsers(idToken: string): Promise<RawUserDoc[]> {
    const cached = this.getCached<RawUserDoc[]>('users');
    if (cached) return cached;
    const docs = await this.fetchAllCollectionDocs('users', idToken);
    const parsed = docs.map((doc) => {
      const f = doc.fields ?? {};
      const uid = strVal(f.uid, docIdFromName(doc.name));
      const statusRaw = strVal(f.status, 'active');
      const status: AccountStatus =
        statusRaw === 'disabled' ? 'disabled' : 'active';
      return {
        uid,
        email: strVal(f.email, ''),
        displayName: strVal(f.displayName, 'TinyRoute User'),
        ...(strVal(f.photoURL) ? { photoURL: strVal(f.photoURL) } : {}),
        status,
        disabledAt: f.disabledAt?.timestampValue ?? null,
        disabledBy: f.disabledBy?.stringValue ?? null,
        disabledReason: f.disabledReason?.stringValue ?? null,
        createdAt: tsVal(f.createdAt, doc.createTime),
        updatedAt: tsVal(f.updatedAt, doc.updateTime),
      };
    });
    return this.setCached('users', parsed);
  }

  async getUser(idToken: string, uid: string): Promise<RawUserDoc | null> {
    const url = this.withApiKey(`${this.apiBase}/users/${encodeURIComponent(uid)}`);
    const res = await this.executeFetch(
      url,
      {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
      },
      'get',
      'users',
    );
    if (res.status === 404) return null;
    if (!res.ok) {
      throw await this.toFirestoreError(res, 'get', 'users');
    }
    const doc = (await res.json()) as FirestoreDocument;
    const f = doc.fields ?? {};
    const statusRaw = strVal(f.status, 'active');
    return {
      uid: strVal(f.uid, uid),
      email: strVal(f.email, ''),
      displayName: strVal(f.displayName, 'TinyRoute User'),
      ...(strVal(f.photoURL) ? { photoURL: strVal(f.photoURL) } : {}),
      status: statusRaw === 'disabled' ? 'disabled' : 'active',
      disabledAt: f.disabledAt?.timestampValue ?? null,
      disabledBy: f.disabledBy?.stringValue ?? null,
      disabledReason: f.disabledReason?.stringValue ?? null,
      createdAt: tsVal(f.createdAt, doc.createTime),
      updatedAt: tsVal(f.updatedAt, doc.updateTime),
    };
  }

  async listPublicRoutes(idToken: string): Promise<RawPublicRouteDoc[]> {
    const cached = this.getCached<RawPublicRouteDoc[]>('publicRoutes');
    if (cached) return cached;
    const docs = await this.fetchAllCollectionDocs('publicRoutes', idToken);
    const parsed = docs.map((doc) => {
      const f = doc.fields ?? {};
      const shortCodeLower = strVal(f.shortCodeLower, docIdFromName(doc.name));
      return {
        shortCode: strVal(f.shortCode, shortCodeLower),
        shortCodeLower,
        originalUrl: strVal(f.originalUrl, ''),
        linkId: strVal(f.linkId, ''),
        ownerId: strVal(f.ownerId, ''),
        isActive: boolVal(f.isActive, true),
        disabledByAdmin: boolVal(f.disabledByAdmin, false),
        totalClicks: intVal(f.totalClicks, 0),
        createdAt: tsVal(f.createdAt, doc.createTime),
        updatedAt: tsVal(f.updatedAt, doc.updateTime),
      };
    });
    return this.setCached('publicRoutes', parsed);
  }

  async getPublicRoute(
    idToken: string,
    shortCodeLower: string,
  ): Promise<RawPublicRouteDoc | null> {
    const url = this.withApiKey(
      `${this.apiBase}/publicRoutes/${encodeURIComponent(shortCodeLower)}`,
    );
    const res = await this.executeFetch(
      url,
      {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
      },
      'get',
      'publicRoutes',
    );
    if (res.status === 404) return null;
    if (!res.ok) {
      throw await this.toFirestoreError(res, 'get', 'publicRoutes');
    }
    const doc = (await res.json()) as FirestoreDocument;
    const f = doc.fields ?? {};
    return {
      shortCode: strVal(f.shortCode, shortCodeLower),
      shortCodeLower: strVal(f.shortCodeLower, shortCodeLower),
      originalUrl: strVal(f.originalUrl, ''),
      linkId: strVal(f.linkId, ''),
      ownerId: strVal(f.ownerId, ''),
      isActive: boolVal(f.isActive, true),
      disabledByAdmin: boolVal(f.disabledByAdmin, false),
      totalClicks: intVal(f.totalClicks, 0),
      createdAt: tsVal(f.createdAt, doc.createTime),
      updatedAt: tsVal(f.updatedAt, doc.updateTime),
    };
  }

  private mapClickDoc(
    doc: FirestoreDocument,
    includeVisitorIp: boolean,
  ): ClickEvent {
    const f = doc.fields ?? {};
    const id = strVal(f.id, docIdFromName(doc.name));
    const base: ClickEvent = {
      id,
      linkId: strVal(f.linkId, ''),
      ownerId: strVal(f.ownerId, ''),
      shortCode: strVal(f.shortCode, ''),
      shortCodeLower: strVal(f.shortCodeLower, ''),
      clickedAt: tsVal(f.clickedAt, doc.createTime),
      referrer: strVal(f.referrer, 'Direct'),
      device: strVal(f.device, 'Unknown') as DeviceCategory,
      browser: strVal(f.browser, 'Unknown') as BrowserCategory,
      os: strVal(f.os, 'Unknown') as OsCategory,
      country: strVal(f.country, 'Unavailable'),
    };
    if (includeVisitorIp) {
      base.visitorIp = strVal(f.visitorIp, 'Not recorded');
    }
    return base;
  }

  async listLinkVisitorRecords(
    idToken: string,
    ownerId: string,
    linkId: string,
    includeVisitorIp: boolean,
  ): Promise<ClickEvent[]> {
    const docs = await this.fetchAllCollectionDocs(
      `users/${encodeURIComponent(ownerId)}/clicks`,
      idToken,
      5,
    );
    return docs
      .map((d) => this.mapClickDoc(d, includeVisitorIp))
      .filter((c) => c.linkId === linkId)
      .sort(
        (a, b) =>
          new Date(b.clickedAt).getTime() - new Date(a.clickedAt).getTime(),
      );
  }

  /**
   * Lists anonymized platform-wide clicks for analytics aggregation.
   * NEVER includes visitorIp fields.
   */
  async listPlatformClicksAnonymized(idToken: string): Promise<ClickEvent[]> {
    const cached = this.getCached<ClickEvent[]>('platformClicks');
    if (cached) return cached;
    const url = this.withApiKey(`${this.apiBase}:runQuery`);
    const res = await this.executeFetch(
      url,
      {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          structuredQuery: {
            from: [{ collectionId: 'clicks', allDescendants: true }],
            limit: 1000,
          },
        }),
      },
      'query',
      'clicks',
    );

    if (!res.ok) {
      throw await this.toFirestoreError(res, 'query', 'clicks');
    }

    const rows = (await res.json()) as { document?: FirestoreDocument }[];
    const parsed = rows
      .filter((r): r is { document: FirestoreDocument } => Boolean(r.document))
      .map((r) => this.mapClickDoc(r.document, false))
      .sort(
        (a, b) =>
          new Date(b.clickedAt).getTime() - new Date(a.clickedAt).getTime(),
      );
    return this.setCached('platformClicks', parsed);
  }

  async setUserStatus(
    idToken: string,
    targetUid: string,
    adminUid: string,
    status: AccountStatus,
    reason?: string,
    auditEntry?: AuditLogInput,
  ): Promise<string | undefined> {
    const userDocName = `${this.docRoot}/users/${targetUid}`;
    const safeReason = (reason ?? '').trim().slice(0, 300);

    const fields: Record<string, FirestoreValue> = {
      status: { stringValue: status },
      disabledBy:
        status === 'disabled' ? { stringValue: adminUid } : { nullValue: null },
      disabledReason:
        status === 'disabled' && safeReason
          ? { stringValue: safeReason }
          : { nullValue: null },
    };

    const fieldPaths = ['status', 'disabledBy', 'disabledReason'];
    const updateTransforms: {
      fieldPath: string;
      setToServerValue: 'REQUEST_TIME';
    }[] = [{ fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' }];

    if (status === 'disabled') {
      updateTransforms.push({
        fieldPath: 'disabledAt',
        setToServerValue: 'REQUEST_TIME',
      });
    } else {
      fields.disabledAt = { nullValue: null };
      fieldPaths.push('disabledAt');
    }

    const writes: unknown[] = [
      {
        update: {
          name: userDocName,
          fields,
        },
        updateMask: { fieldPaths },
        updateTransforms,
        currentDocument: { exists: true },
      },
    ];

    let auditLogId: string | undefined;
    if (auditEntry) {
      const built = this.buildAuditLogWrite(auditEntry);
      auditLogId = built.logId;
      writes.push(built.write);
    }

    await this.commitWrites(idToken, writes);
    return auditLogId;
  }

  async setLinkModerationStatus(
    idToken: string,
    ownerId: string,
    linkId: string,
    shortCodeLower: string,
    isActive: boolean,
    auditEntry?: AuditLogInput,
  ): Promise<string | undefined> {
    const linkDocName = `${this.docRoot}/users/${ownerId}/links/${linkId}`;
    const routeDocName = `${this.docRoot}/publicRoutes/${shortCodeLower}`;
    const disabledByAdmin = !isActive;

    const writes: unknown[] = [
      {
        update: {
          name: linkDocName,
          fields: {
            isActive: { booleanValue: isActive },
            disabledByAdmin: { booleanValue: disabledByAdmin },
          },
        },
        updateMask: { fieldPaths: ['isActive', 'disabledByAdmin'] },
        updateTransforms: [
          { fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' },
        ],
        currentDocument: { exists: true },
      },
      {
        update: {
          name: routeDocName,
          fields: {
            isActive: { booleanValue: isActive },
            disabledByAdmin: { booleanValue: disabledByAdmin },
          },
        },
        updateMask: { fieldPaths: ['isActive', 'disabledByAdmin'] },
        updateTransforms: [
          { fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' },
        ],
        currentDocument: { exists: true },
      },
    ];

    let auditLogId: string | undefined;
    if (auditEntry) {
      const built = this.buildAuditLogWrite(auditEntry);
      auditLogId = built.logId;
      writes.push(built.write);
    }

    await this.commitWrites(idToken, writes);
    return auditLogId;
  }

  async deleteLinkAsAdmin(
    idToken: string,
    ownerId: string,
    linkId: string,
    shortCodeLower: string,
    auditEntry?: AuditLogInput,
  ): Promise<number> {
    const clickDocs = await this.fetchAllCollectionDocs(
      `users/${encodeURIComponent(ownerId)}/clicks`,
      idToken,
      4,
    );
    const matchingClickNames = clickDocs
      .filter((d) => strVal(d.fields?.linkId) === linkId && d.name)
      .map((d) => d.name!);

    // Delete link + publicRoute + optional atomic audit log + first batch of clicks (<= 400 writes/commit)
    const firstClickLimit = auditEntry ? 397 : 398;
    const firstClickBatch = matchingClickNames.slice(0, firstClickLimit);
    const initialWrites: unknown[] = [
      { delete: `${this.docRoot}/users/${ownerId}/links/${linkId}` },
      { delete: `${this.docRoot}/publicRoutes/${shortCodeLower}` },
      ...firstClickBatch.map((name) => ({ delete: name })),
    ];

    if (auditEntry) {
      const built = this.buildAuditLogWrite({
        ...auditEntry,
        details:
          auditEntry.details ??
          `Deleted link, public route, and ${matchingClickNames.length} click records.`,
      });
      initialWrites.push(built.write);
    }

    await this.commitWrites(idToken, initialWrites);

    // Delete any remaining clicks in bounded chunks of 400
    for (let i = firstClickLimit; i < matchingClickNames.length; i += 400) {
      const chunk = matchingClickNames
        .slice(i, i + 400)
        .map((name) => ({ delete: name }));
      await this.commitWrites(idToken, chunk);
    }

    return matchingClickNames.length;
  }

  async removeUserAccountData(
    idToken: string,
    targetUid: string,
    auditEntry?: AuditLogInput,
  ): Promise<{ deletedLinks: number; deletedClicks: number; auditLogId?: string }> {
    const linkDocs = await this.fetchAllCollectionDocs(
      `users/${encodeURIComponent(targetUid)}/links`,
      idToken,
      4,
    );
    const clickDocs = await this.fetchAllCollectionDocs(
      `users/${encodeURIComponent(targetUid)}/clicks`,
      idToken,
      4,
    );

    const writes: unknown[] = [];
    let auditLogId: string | undefined;

    // Pair the audit log write into the VERY FIRST atomic commit batch so no user data
    // can ever be deleted unless the immutable audit record succeeds atomically.
    if (auditEntry) {
      const built = this.buildAuditLogWrite({
        ...auditEntry,
        details:
          auditEntry.details ??
          `Removed Firestore profile, ${linkDocs.length} links, and ${clickDocs.length} click records.`,
      });
      auditLogId = built.logId;
      writes.push(built.write);
    }

    for (const l of linkDocs) {
      if (l.name) writes.push({ delete: l.name });
      const codeLower = strVal(l.fields?.shortCodeLower);
      if (codeLower) {
        writes.push({ delete: `${this.docRoot}/publicRoutes/${codeLower}` });
      }
    }
    for (const c of clickDocs) {
      if (c.name) writes.push({ delete: c.name });
    }
    writes.push({ delete: `${this.docRoot}/users/${targetUid}` });

    // Commit in bounded chunks of 400 writes (Firestore limit is 500/commit)
    for (let i = 0; i < writes.length; i += 400) {
      await this.commitWrites(idToken, writes.slice(i, i + 400));
    }

    return {
      deletedLinks: linkDocs.length,
      deletedClicks: clickDocs.length,
      ...(auditLogId ? { auditLogId } : {}),
    };
  }

  private buildAuditLogWrite(input: AuditLogInput): {
    logId: string;
    write: Record<string, unknown>;
  } {
    const logId = `aud_${crypto.randomBytes(10).toString('hex')}`;
    const docName = `${this.docRoot}/adminAuditLogs/${logId}`;

    const fields: Record<string, FirestoreValue> = {
      id: { stringValue: logId },
      adminUid: { stringValue: input.adminUid.slice(0, 128) },
      adminEmail: { stringValue: input.adminEmail.slice(0, 320) },
      action: { stringValue: input.action },
      targetType: { stringValue: input.targetType },
      targetId: { stringValue: input.targetId.slice(0, 200) },
      result: { stringValue: input.result },
    };

    if (input.targetLabel) {
      fields.targetLabel = { stringValue: input.targetLabel.slice(0, 255) };
    }
    if (input.reason) {
      fields.reason = { stringValue: input.reason.slice(0, 300) };
    }
    if (input.details) {
      fields.details = { stringValue: input.details.slice(0, 500) };
    }

    return {
      logId,
      write: {
        update: {
          name: docName,
          fields,
        },
        updateTransforms: [
          { fieldPath: 'timestamp', setToServerValue: 'REQUEST_TIME' },
        ],
        currentDocument: { exists: false },
      },
    };
  }

  async writeAuditLog(
    idToken: string,
    input: AuditLogInput,
  ): Promise<string> {
    const { logId, write } = this.buildAuditLogWrite(input);
    await this.commitWrites(idToken, [write]);
    return logId;
  }

  async listAuditLogs(idToken: string): Promise<AdminAuditLogEntry[]> {
    const cached = this.getCached<AdminAuditLogEntry[]>('auditLogs');
    if (cached) return cached;
    const docs = await this.fetchAllCollectionDocs('adminAuditLogs', idToken, 5);
    const parsed = docs
      .map((doc) => {
        const f = doc.fields ?? {};
        return {
          id: strVal(f.id, docIdFromName(doc.name)),
          adminUid: strVal(f.adminUid, ''),
          adminEmail: strVal(f.adminEmail, ''),
          action: strVal(f.action, 'LINK_DISABLED') as AuditAction,
          targetType: strVal(f.targetType, 'system') as AuditTargetType,
          targetId: strVal(f.targetId, ''),
          targetLabel: strVal(f.targetLabel, ''),
          ...(strVal(f.reason) ? { reason: strVal(f.reason) } : {}),
          result:
            strVal(f.result) === 'failure'
              ? ('failure' as const)
              : ('success' as const),
          ...(strVal(f.details) ? { details: strVal(f.details) } : {}),
          timestamp: tsVal(f.timestamp, doc.createTime),
        };
      })
      .sort(
        (a, b) =>
          new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime(),
      );
    return this.setCached('auditLogs', parsed);
  }

  private async commitWrites(idToken: string, writes: unknown[]): Promise<void> {
    if (writes.length === 0) return;
    const url = this.withApiKey(`${this.apiBase}:commit`);
    const res = await this.executeFetch(
      url,
      {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({ writes }),
      },
      'commit',
    );

    if (!res.ok) {
      throw await this.toFirestoreError(res, 'commit');
    }

    this.invalidateReadCache();
  }
}
