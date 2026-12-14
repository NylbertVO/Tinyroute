import crypto from 'node:crypto';
import type { ParsedUserAgent } from '../src/utils/analyticsUtils.ts';

export interface PublicRouteRecord {
  shortCode: string;
  shortCodeLower: string;
  originalUrl: string;
  linkId: string;
  ownerId: string;
  isActive: boolean;
  totalClicks: number;
}

export interface ClickRecordMetadata {
  ua: ParsedUserAgent;
  referrer: string;
  country: string;
  visitorIp: string;
}

/**
 * Storage-agnostic interface for public redirect resolution and click recording.
 *
 * Current runtime (AI Studio Starter Tier):
 *   Uses `StarterTierFirestoreBackend` via Firestore REST API because Google-hosted
 *   Starter Tier projects do not allow granting IAM roles to server-side service accounts.
 *
 * Post-upgrade runtime (User-owned Google Cloud / Firebase project):
 *   Install `firebase-admin`, grant `roles/datastore.user` to the server runtime
 *   service account (via Application Default Credentials — never service account JSON keys),
 *   and swap in `createFirebaseAdminRedirectBackend(...)` below before publishing
 *   `firestore.rules.proposed` as `firestore.rules`.
 */
export interface RedirectFirestoreBackend {
  readonly mode: 'starter-tier-rest' | 'firebase-admin-sdk';
  fetchPublicRoute(shortCodeLower: string): Promise<PublicRouteRecord | null>;
  commitClickOnce(
    route: PublicRouteRecord,
    metadata: ClickRecordMetadata,
  ): Promise<void>;
}

interface FirestoreFieldMap {
  [key: string]: {
    stringValue?: string;
    booleanValue?: boolean;
    integerValue?: string;
    timestampValue?: string;
  };
}

export interface StarterTierBackendConfig {
  docRoot: string;
  apiBase: string;
  apiKey: string;
}

export class StarterTierFirestoreBackend implements RedirectFirestoreBackend {
  readonly mode = 'starter-tier-rest' as const;
  private readonly docRoot: string;
  private readonly apiBase: string;
  private readonly apiKey: string;

  constructor(config: StarterTierBackendConfig) {
    this.docRoot = config.docRoot;
    this.apiBase = config.apiBase;
    this.apiKey = config.apiKey;
  }

  async fetchPublicRoute(
    shortCodeLower: string,
  ): Promise<PublicRouteRecord | null> {
    const url = `${this.apiBase}/publicRoutes/${encodeURIComponent(shortCodeLower)}?key=${encodeURIComponent(this.apiKey)}`;
    const res = await fetch(url, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(8_000),
    });

    if (res.status === 404) {
      return null;
    }

    if (!res.ok) {
      throw new Error(`Firestore lookup failed (${res.status})`);
    }

    const body = (await res.json()) as { fields?: FirestoreFieldMap };
    const f = body.fields;
    if (!f) return null;

    return {
      shortCode: f.shortCode?.stringValue ?? shortCodeLower,
      shortCodeLower: f.shortCodeLower?.stringValue ?? shortCodeLower,
      originalUrl: f.originalUrl?.stringValue ?? '',
      linkId: f.linkId?.stringValue ?? '',
      ownerId: f.ownerId?.stringValue ?? '',
      isActive: f.isActive?.booleanValue === true,
      totalClicks: Number(f.totalClicks?.integerValue ?? '0'),
    };
  }

  async commitClickOnce(
    route: PublicRouteRecord,
    metadata: ClickRecordMetadata,
  ): Promise<void> {
    const clickId = `clk_${crypto.randomBytes(10).toString('hex')}`;
    const clickDocName = `${this.docRoot}/users/${route.ownerId}/clicks/${clickId}`;
    const linkDocName = `${this.docRoot}/users/${route.ownerId}/links/${route.linkId}`;
    const routeDocName = `${this.docRoot}/publicRoutes/${route.shortCodeLower}`;

    const commitUrl = `${this.apiBase}:commit?key=${encodeURIComponent(this.apiKey)}`;

    const payload = {
      writes: [
        {
          update: {
            name: clickDocName,
            fields: {
              id: { stringValue: clickId },
              linkId: { stringValue: route.linkId },
              ownerId: { stringValue: route.ownerId },
              shortCode: { stringValue: route.shortCode },
              shortCodeLower: { stringValue: route.shortCodeLower },
              referrer: { stringValue: metadata.referrer },
              device: { stringValue: metadata.ua.device },
              browser: { stringValue: metadata.ua.browser },
              os: { stringValue: metadata.ua.os },
              country: { stringValue: metadata.country },
              visitorIp: { stringValue: metadata.visitorIp },
            },
          },
          updateTransforms: [
            {
              fieldPath: 'clickedAt',
              setToServerValue: 'REQUEST_TIME',
            },
          ],
          currentDocument: { exists: false },
        },
        {
          update: {
            name: linkDocName,
            fields: {
              lastClickId: { stringValue: clickId },
            },
          },
          updateMask: {
            fieldPaths: ['lastClickId'],
          },
          updateTransforms: [
            {
              fieldPath: 'totalClicks',
              increment: { integerValue: '1' },
            },
            {
              fieldPath: 'updatedAt',
              setToServerValue: 'REQUEST_TIME',
            },
          ],
          currentDocument: { exists: true },
        },
        {
          update: {
            name: routeDocName,
            fields: {
              lastClickId: { stringValue: clickId },
            },
          },
          updateMask: {
            fieldPaths: ['lastClickId'],
          },
          updateTransforms: [
            {
              fieldPath: 'totalClicks',
              increment: { integerValue: '1' },
            },
            {
              fieldPath: 'updatedAt',
              setToServerValue: 'REQUEST_TIME',
            },
          ],
          currentDocument: { exists: true },
        },
      ],
    };

    const res = await fetch(commitUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(8_000),
    });

    if (!res.ok) {
      const errBody = await res.text();
      const err = new Error(
        `Failed to commit click analytics (${res.status}): ${errBody.slice(0, 160)}`,
      );
      (err as Error & { retryable?: boolean }).retryable =
        res.status >= 500 || res.status === 429;
      throw err;
    }
  }
}

/**
 * Minimal structural interface matching the `firebase-admin/firestore` SDK surface
 * required to migrate TinyRoute's server-side redirect lookups and click commits
 * off unauthenticated REST calls once the Firebase project is upgraded to a
 * user-owned Google Cloud project with `roles/datastore.user` granted via ADC.
 *
 * Usage after upgrading the GCP project and installing `firebase-admin`:
 *
 * ```ts
 * import { getApp, getApps, initializeApp } from 'firebase-admin/app';
 * import { FieldValue, getFirestore } from 'firebase-admin/firestore';
 *
 * const adminApp = getApps().length
 *   ? getApp()
 *   : initializeApp({ projectId: firebaseConfig.projectId });
 * const adminDb =
 *   firebaseConfig.firestoreDatabaseId &&
 *   firebaseConfig.firestoreDatabaseId !== '(default)'
 *     ? getFirestore(adminApp, firebaseConfig.firestoreDatabaseId)
 *     : getFirestore(adminApp);
 *
 * const backend = createFirebaseAdminRedirectBackend({
 *   db: adminDb,
 *   serverTimestamp: () => FieldValue.serverTimestamp(),
 *   incrementOne: () => FieldValue.increment(1),
 * });
 * ```
 */
export interface AdminSdkFirestoreLike {
  doc(path: string): AdminSdkDocRefLike;
  batch(): AdminSdkWriteBatchLike;
}

export interface AdminSdkDocRefLike {
  get(): Promise<{ exists: boolean; data(): Record<string, unknown> | undefined }>;
}

export interface AdminSdkWriteBatchLike {
  create(ref: AdminSdkDocRefLike, data: Record<string, unknown>): unknown;
  update(ref: AdminSdkDocRefLike, data: Record<string, unknown>): unknown;
  commit(): Promise<unknown>;
}

export function createFirebaseAdminRedirectBackend(deps: {
  db: AdminSdkFirestoreLike;
  serverTimestamp: () => unknown;
  incrementOne: () => unknown;
  computeExpiresAt?: () => unknown;
}): RedirectFirestoreBackend {
  return {
    mode: 'firebase-admin-sdk',

    async fetchPublicRoute(
      shortCodeLower: string,
    ): Promise<PublicRouteRecord | null> {
      const snap = await deps.db.doc(`publicRoutes/${shortCodeLower}`).get();
      if (!snap.exists) return null;
      const data = snap.data() ?? {};
      return {
        shortCode:
          typeof data.shortCode === 'string' ? data.shortCode : shortCodeLower,
        shortCodeLower:
          typeof data.shortCodeLower === 'string'
            ? data.shortCodeLower
            : shortCodeLower,
        originalUrl:
          typeof data.originalUrl === 'string' ? data.originalUrl : '',
        linkId: typeof data.linkId === 'string' ? data.linkId : '',
        ownerId: typeof data.ownerId === 'string' ? data.ownerId : '',
        isActive: data.isActive === true,
        totalClicks:
          typeof data.totalClicks === 'number' && Number.isFinite(data.totalClicks)
            ? data.totalClicks
            : 0,
      };
    },

    async commitClickOnce(
      route: PublicRouteRecord,
      metadata: ClickRecordMetadata,
    ): Promise<void> {
      const clickId = `clk_${crypto.randomBytes(10).toString('hex')}`;
      const batch = deps.db.batch();

      const clickRef = deps.db.doc(
        `users/${route.ownerId}/clicks/${clickId}`,
      );
      const linkRef = deps.db.doc(
        `users/${route.ownerId}/links/${route.linkId}`,
      );
      const routeRef = deps.db.doc(`publicRoutes/${route.shortCodeLower}`);

      const clickPayload: Record<string, unknown> = {
        id: clickId,
        linkId: route.linkId,
        ownerId: route.ownerId,
        shortCode: route.shortCode,
        shortCodeLower: route.shortCodeLower,
        clickedAt: deps.serverTimestamp(),
        referrer: metadata.referrer,
        device: metadata.ua.device,
        browser: metadata.ua.browser,
        os: metadata.ua.os,
        country: metadata.country,
        visitorIp: metadata.visitorIp,
      };
      if (deps.computeExpiresAt) {
        clickPayload.expiresAt = deps.computeExpiresAt();
      }

      batch.create(clickRef, clickPayload);

      batch.update(linkRef, {
        totalClicks: deps.incrementOne(),
        lastClickId: clickId,
        updatedAt: deps.serverTimestamp(),
      });

      batch.update(routeRef, {
        totalClicks: deps.incrementOne(),
        lastClickId: clickId,
        updatedAt: deps.serverTimestamp(),
      });

      await batch.commit();
    },
  };
}
