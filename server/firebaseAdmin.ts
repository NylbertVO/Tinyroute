import { getApp, getApps, initializeApp, type App } from 'firebase-admin/app';
import { getAuth, type Auth } from 'firebase-admin/auth';
import {
  FieldValue,
  Timestamp,
  getFirestore,
  type Firestore,
} from 'firebase-admin/firestore';
import {
  createFirebaseAdminRedirectBackend,
  type RedirectFirestoreBackend,
} from './firestoreBackend.ts';
import {
  FirestoreWriteError,
  type LinksRouterOptions,
  type StoredLinkRecord,
} from './linksRoutes.ts';

export interface FirebaseAdminConfig {
  projectId: string;
  firestoreDatabaseId?: string;
}

export interface FirebaseAdminRuntime {
  app: App;
  db: Firestore;
  auth: Auth;
}

export interface AuthDeletionResult {
  deleted: boolean;
  alreadyDeleted?: boolean;
}

const REMIX_PLACEHOLDER_PREFIX = 'remixed-';

/**
 * Returns true only when server-side Firebase Admin SDK mode is explicitly enabled.
 * AI Studio Starter Tier projects are Google-hosted and cannot grant IAM roles to
 * server service accounts; enabling this flag on a user-owned GCP project (with
 * Application Default Credentials and `roles/datastore.user` / `roles/firebaseauth.admin`)
 * switches redirects, link mutations, and Auth user deletion to the Admin SDK.
 */
export function isFirebaseAdminEnabled(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return env.FIREBASE_ADMIN_ENABLED?.trim().toLowerCase() === 'true';
}

export function isFirebaseAdminTtlEnabled(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return env.ENABLE_FIRESTORE_TTL?.trim().toLowerCase() === 'true';
}

/**
 * Initializes Firebase Admin SDK once using Application Default Credentials (ADC).
 * Never embeds or requires static service account JSON key files.
 */
export function initFirebaseAdminRuntime(
  config: FirebaseAdminConfig,
): FirebaseAdminRuntime {
  if (
    !config.projectId ||
    config.projectId.startsWith(REMIX_PLACEHOLDER_PREFIX)
  ) {
    throw new Error(
      'Cannot initialize Firebase Admin SDK without a valid provisioned projectId.',
    );
  }

  const app = getApps().length
    ? getApp()
    : initializeApp({ projectId: config.projectId });

  const db =
    config.firestoreDatabaseId &&
    config.firestoreDatabaseId.trim() !== '' &&
    config.firestoreDatabaseId !== '(default)'
      ? getFirestore(app, config.firestoreDatabaseId)
      : getFirestore(app);

  const auth = getAuth(app);
  return { app, db, auth };
}

export function createAdminRedirectBackendFromRuntime(
  db: Firestore,
  options?: { enableTtl?: boolean; retentionDays?: number },
): RedirectFirestoreBackend {
  const enableTtl = options?.enableTtl === true;
  const retentionDays = Math.min(
    Math.max(Math.floor(options?.retentionDays ?? 90), 1),
    365,
  );

  return createFirebaseAdminRedirectBackend({
    db,
    serverTimestamp: () => FieldValue.serverTimestamp(),
    incrementOne: () => FieldValue.increment(1),
    computeExpiresAt: enableTtl
      ? () =>
          Timestamp.fromMillis(
            Date.now() + retentionDays * 24 * 60 * 60 * 1000,
          )
      : undefined,
  });
}

function toIsoTimestamp(value: unknown): string {
  if (value instanceof Timestamp) {
    return value.toDate().toISOString();
  }
  if (
    value &&
    typeof value === 'object' &&
    'toDate' in value &&
    typeof (value as { toDate: unknown }).toDate === 'function'
  ) {
    return (value as { toDate: () => Date }).toDate().toISOString();
  }
  if (typeof value === 'string') return value;
  return new Date().toISOString();
}

function isAlreadyExistsError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const code = (error as { code?: unknown }).code;
  const message =
    error instanceof Error ? error.message : String(error);
  return (
    code === 6 ||
    code === 'already-exists' ||
    message.includes('ALREADY_EXISTS')
  );
}

function isNotFoundError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const code = (error as { code?: unknown }).code;
  const message =
    error instanceof Error ? error.message : String(error);
  return code === 5 || code === 'not-found' || message.includes('NOT_FOUND');
}

/**
 * Trusted server-side link operations backed by Firebase Admin Firestore.
 * Because Admin SDK bypasses client Firestore Rules, callers in `linksRoutes.ts`
 * MUST verify the Firebase ID token, verified email, account active status,
 * link ownership, URL safety, alias format, and tag caps before invoking these.
 */
export function createAdminLinksOperations(
  db: Firestore,
): Pick<
  LinksRouterOptions,
  | 'checkAccountActive'
  | 'routeExists'
  | 'getOwnerLink'
  | 'commitLink'
  | 'commitLinkUpdate'
> {
  return {
    async checkAccountActive(_apiBase: string, uid: string): Promise<boolean> {
      const snap = await db.doc(`users/${uid}`).get();
      if (!snap.exists) return true;
      const data = snap.data();
      return data?.status !== 'disabled';
    },

    async routeExists(shortCodeLower: string): Promise<boolean> {
      const snap = await db.doc(`publicRoutes/${shortCodeLower}`).get();
      return snap.exists;
    },

    async getOwnerLink(
      _idToken: string,
      ownerId: string,
      linkId: string,
    ): Promise<StoredLinkRecord | null> {
      const snap = await db.doc(`users/${ownerId}/links/${linkId}`).get();
      if (!snap.exists) return null;
      const d = snap.data() ?? {};
      const shortCode = typeof d.shortCode === 'string' ? d.shortCode : '';
      const shortCodeLower =
        typeof d.shortCodeLower === 'string'
          ? d.shortCodeLower
          : shortCode.toLowerCase();
      const tags = Array.isArray(d.tags)
        ? d.tags.filter((t): t is string => typeof t === 'string' && t.length > 0)
        : [];

      return {
        id: typeof d.id === 'string' ? d.id : linkId,
        ownerId: typeof d.ownerId === 'string' ? d.ownerId : ownerId,
        originalUrl: typeof d.originalUrl === 'string' ? d.originalUrl : '',
        shortCode,
        shortCodeLower,
        isCustomAlias: d.isCustomAlias === true,
        isActive: d.isActive !== false,
        disabledByAdmin: d.disabledByAdmin === true,
        tags,
        totalClicks:
          typeof d.totalClicks === 'number' && Number.isFinite(d.totalClicks)
            ? d.totalClicks
            : 0,
        createdAt: toIsoTimestamp(d.createdAt),
        updatedAt: toIsoTimestamp(d.updatedAt),
      };
    },

    async commitLink(input): Promise<void> {
      const batch = db.batch();
      const linkRef = db.doc(`users/${input.ownerId}/links/${input.linkId}`);
      const routeRef = db.doc(`publicRoutes/${input.shortCodeLower}`);
      const now = FieldValue.serverTimestamp();

      batch.create(linkRef, {
        id: input.linkId,
        ownerId: input.ownerId,
        originalUrl: input.originalUrl,
        shortCode: input.shortCode,
        shortCodeLower: input.shortCodeLower,
        isCustomAlias: input.isCustomAlias,
        isActive: true,
        tags: input.tags,
        totalClicks: 0,
        createdAt: now,
        updatedAt: now,
      });

      batch.create(routeRef, {
        shortCode: input.shortCode,
        shortCodeLower: input.shortCodeLower,
        originalUrl: input.originalUrl,
        linkId: input.linkId,
        ownerId: input.ownerId,
        isActive: true,
        totalClicks: 0,
        createdAt: now,
        updatedAt: now,
      });

      try {
        await batch.commit();
      } catch (error) {
        if (isAlreadyExistsError(error)) {
          throw new FirestoreWriteError(
            409,
            'That short code is already in use. Choose another alias.',
          );
        }
        throw error;
      }
    },

    async commitLinkUpdate(input): Promise<void> {
      const batch = db.batch();
      const linkRef = db.doc(
        `users/${input.existing.ownerId}/links/${input.existing.id}`,
      );
      const aliasChanged =
        input.shortCodeLower !== input.existing.shortCodeLower;
      const now = FieldValue.serverTimestamp();

      batch.update(linkRef, {
        originalUrl: input.originalUrl,
        shortCode: input.shortCode,
        shortCodeLower: input.shortCodeLower,
        isCustomAlias: input.isCustomAlias,
        isActive: input.isActive,
        tags: input.tags,
        updatedAt: now,
      });

      if (aliasChanged) {
        batch.delete(db.doc(`publicRoutes/${input.existing.shortCodeLower}`));
        batch.create(db.doc(`publicRoutes/${input.shortCodeLower}`), {
          shortCode: input.shortCode,
          shortCodeLower: input.shortCodeLower,
          originalUrl: input.originalUrl,
          linkId: input.existing.id,
          ownerId: input.existing.ownerId,
          isActive: input.isActive,
          totalClicks: input.existing.totalClicks,
          createdAt: now,
          updatedAt: now,
        });
      } else {
        batch.update(db.doc(`publicRoutes/${input.existing.shortCodeLower}`), {
          originalUrl: input.originalUrl,
          shortCode: input.shortCode,
          isActive: input.isActive,
          updatedAt: now,
        });
      }

      try {
        await batch.commit();
      } catch (error) {
        if (isAlreadyExistsError(error)) {
          throw new FirestoreWriteError(
            409,
            `The alias "${input.shortCode}" is already taken. Choose another alias.`,
          );
        }
        if (isNotFoundError(error)) {
          throw new FirestoreWriteError(
            404,
            'This link no longer exists or was already removed.',
          );
        }
        throw error;
      }
    },
  };
}

/**
 * Deletes a user's Firebase Authentication login account via Firebase Admin Auth.
 * Treats `auth/user-not-found` idempotently so repeated/cleanup calls succeed safely.
 */
export function createAdminAuthDeletionHandler(
  auth: Pick<Auth, 'deleteUser'>,
): (uid: string) => Promise<AuthDeletionResult> {
  return async (uid: string): Promise<AuthDeletionResult> => {
    try {
      await auth.deleteUser(uid);
      return { deleted: true, alreadyDeleted: false };
    } catch (error) {
      const code =
        error && typeof error === 'object' && 'code' in error
          ? String((error as { code?: unknown }).code)
          : '';
      if (code === 'auth/user-not-found') {
        return { deleted: true, alreadyDeleted: true };
      }
      throw error;
    }
  };
}
