import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import {
  collection,
  doc,
  getDocs,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  startAfter,
  Timestamp,
  where,
  writeBatch,
  type DocumentData,
  type DocumentReference,
  type QueryDocumentSnapshot,
} from 'firebase/firestore';
import type {
  ClickEvent,
  ShortLink,
  ThemePreference,
  ToastItem,
} from '../types/link';
import { db, handleFirestoreError, OperationType } from '../firebase';
import { useAuth } from './AuthContext';
import { loadThemePreference, saveThemePreference } from '../utils/storage';
import { linksApi, LinksApiError } from '../utils/linksApi';
import {
  sanitizeTags,
  validateCustomAlias,
  validateDestinationUrl,
} from '../utils/urlUtils';
import {
  applyOwnerClickRetention,
  parseVisitorIpRetentionDays,
} from '../utils/analyticsUtils';
import { deleteOwnerLinkWithChunkedClicks } from '../utils/linkDeletion';

interface ActionOutcome {
  ok: boolean;
  link?: ShortLink;
  urlError?: string;
  aliasError?: string;
}

interface UpdateLinkPatch {
  originalUrl: string;
  shortCode: string;
  tags: string[];
  isActive: boolean;
}

interface LinksContextValue {
  links: ShortLink[];
  clicks: ClickEvent[];
  visitorIpRetentionDays: number;
  loadingLinks: boolean;
  loadingClicks: boolean;
  dataError: string | null;
  retrySync: () => void;
  createLink: (
    originalUrl: string,
    customAlias?: string,
    tags?: string[],
  ) => Promise<ActionOutcome>;
  updateLink: (id: string, patch: UpdateLinkPatch) => Promise<ActionOutcome>;
  toggleLinkActive: (link: ShortLink) => Promise<boolean>;
  deleteLink: (id: string) => Promise<boolean>;
  theme: ThemePreference;
  resolvedTheme: 'light' | 'dark';
  setTheme: (next: ThemePreference) => void;
  toasts: ToastItem[];
  showToast: (message: string, variant?: ToastItem['variant']) => void;
  dismissToast: (id: string) => void;
}

const LinksContext = createContext<LinksContextValue | null>(null);

function createDocId(prefix: string): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
  }
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
}

function timestampToIso(value: unknown): string {
  if (value instanceof Timestamp) {
    return value.toDate().toISOString();
  }
  if (
    value &&
    typeof value === 'object' &&
    'toDate' in value &&
    typeof (value as { toDate: () => Date }).toDate === 'function'
  ) {
    return (value as { toDate: () => Date }).toDate().toISOString();
  }
  if (typeof value === 'string') {
    return value;
  }
  return new Date().toISOString();
}

export function LinksProvider({ children }: { children: ReactNode }) {
  const { user, authReady, isEmailVerified, accountStatus } = useAuth();
  const uid = user?.uid ?? null;

  const [links, setLinks] = useState<ShortLink[]>([]);
  const [rawClicks, setRawClicks] = useState<ClickEvent[]>([]);
  const [visitorIpRetentionDays, setVisitorIpRetentionDays] = useState<number>(
    () => parseVisitorIpRetentionDays(undefined),
  );
  const [retentionPolicyLoaded, setRetentionPolicyLoaded] = useState(false);
  const [loadingLinks, setLoadingLinks] = useState(false);
  const [loadingClicks, setLoadingClicks] = useState(false);
  const [dataError, setDataError] = useState<string | null>(null);
  const [syncVersion, setSyncVersion] = useState(0);

  useEffect(() => {
    let active = true;
    fetch('/api/retention-policy', {
      method: 'GET',
      headers: { Accept: 'application/json' },
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((body: { visitorIpRetentionDays?: unknown } | null) => {
        if (!active) return;
        if (
          body &&
          (typeof body.visitorIpRetentionDays === 'number' ||
            typeof body.visitorIpRetentionDays === 'string')
        ) {
          setVisitorIpRetentionDays(
            parseVisitorIpRetentionDays(String(body.visitorIpRetentionDays)),
          );
        }
      })
      .catch(() => {
        // Keep safe default (90 days) if retention policy endpoint is unreachable
      })
      .finally(() => {
        if (active) {
          setRetentionPolicyLoaded(true);
        }
      });
    return () => {
      active = false;
    };
  }, []);

  const clicks = useMemo<ClickEvent[]>(() => {
    if (!retentionPolicyLoaded) {
      // Withhold visitor IP strings until server retention policy settles
      // so expired IPs never flash briefly if VISITOR_IP_RETENTION_DAYS < 90.
      return rawClicks.map((click) => {
        const { visitorIp: _withheld, ...rest } = click;
        return rest;
      });
    }
    return applyOwnerClickRetention(rawClicks, visitorIpRetentionDays);
  }, [rawClicks, retentionPolicyLoaded, visitorIpRetentionDays]);

  const retrySync = useCallback(() => {
    setDataError(null);
    setSyncVersion((v) => v + 1);
  }, []);

  const [theme, setThemeState] = useState<ThemePreference>(() =>
    loadThemePreference(),
  );
  const [systemDark, setSystemDark] = useState<boolean>(() => {
    if (typeof window === 'undefined' || !window.matchMedia) {
      return false;
    }
    return window.matchMedia('(prefers-color-scheme: dark)').matches;
  });
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) {
      return;
    }
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const handleChange = (event: MediaQueryListEvent) => {
      setSystemDark(event.matches);
    };
    mq.addEventListener('change', handleChange);
    return () => mq.removeEventListener('change', handleChange);
  }, []);

  const resolvedTheme: 'light' | 'dark' =
    theme === 'system' ? (systemDark ? 'dark' : 'light') : theme;

  useEffect(() => {
    const root = document.documentElement;
    root.classList.add('theme-switching');
    root.classList.toggle('dark', resolvedTheme === 'dark');
    void root.offsetHeight;
    root.classList.remove('theme-switching');
  }, [resolvedTheme]);

  const setTheme = useCallback((next: ThemePreference) => {
    setThemeState(next);
    saveThemePreference(next);
  }, []);

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const showToast = useCallback(
    (message: string, variant: ToastItem['variant'] = 'success') => {
      const id = createDocId('toast');
      setToasts((prev) => [...prev.slice(-1), { id, message, variant }]);
      window.setTimeout(() => {
        setToasts((prev) => prev.filter((t) => t.id !== id));
      }, 3400);
    },
    [],
  );

  // Subscribe to authenticated, verified, active user's Firestore links
  useEffect(() => {
    if (!authReady || !uid || !isEmailVerified || accountStatus === 'disabled') {
      setLinks([]);
      setRawClicks([]);
      setLoadingLinks(false);
      setLoadingClicks(false);
      setDataError(null);
      return;
    }

    const linksPath = `users/${uid}/links`;
    setLoadingLinks(true);
    setDataError(null);

    const linksQuery = query(
      collection(db, linksPath),
      where('ownerId', '==', uid),
      limit(200),
    );

    const unsubscribeLinks = onSnapshot(
      linksQuery,
      (snapshot) => {
        const items: ShortLink[] = snapshot.docs.map((snap) => {
          const d = snap.data();
          return {
            id: snap.id,
            ownerId: String(d.ownerId ?? uid),
            originalUrl: String(d.originalUrl ?? ''),
            shortCode: String(d.shortCode ?? ''),
            shortCodeLower: String(
              d.shortCodeLower ?? String(d.shortCode ?? '').toLowerCase(),
            ),
            isCustomAlias: Boolean(d.isCustomAlias),
            isActive: d.isActive !== false,
            disabledByAdmin: Boolean(d.disabledByAdmin),
            tags: Array.isArray(d.tags)
              ? d.tags.filter((t): t is string => typeof t === 'string')
              : [],
            totalClicks: typeof d.totalClicks === 'number' ? d.totalClicks : 0,
            ...(typeof d.lastClickId === 'string'
              ? { lastClickId: d.lastClickId }
              : {}),
            createdAt: timestampToIso(d.createdAt),
            updatedAt: timestampToIso(d.updatedAt),
          };
        });
        items.sort(
          (a, b) =>
            new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
        );
        setLinks(items);
        setLoadingLinks(false);
      },
      (error) => {
        setLoadingLinks(false);
        setDataError('Unable to load your saved links from Firestore.');
        try {
          handleFirestoreError(error, OperationType.LIST, linksPath);
        } catch {
          // Logged by handleFirestoreError
        }
      },
    );

    // Subscribe to authenticated user's real click events
    const clicksPath = `users/${uid}/clicks`;
    setLoadingClicks(true);

    const clicksQuery = query(
      collection(db, clicksPath),
      where('ownerId', '==', uid),
      limit(500),
    );

    const unsubscribeClicks = onSnapshot(
      clicksQuery,
      (snapshot) => {
        const events: ClickEvent[] = snapshot.docs.map((snap) => {
          const d = snap.data();
          return {
            id: snap.id,
            linkId: String(d.linkId ?? ''),
            ownerId: String(d.ownerId ?? uid),
            shortCode: String(d.shortCode ?? ''),
            shortCodeLower: String(d.shortCodeLower ?? ''),
            clickedAt: timestampToIso(d.clickedAt),
            referrer: String(d.referrer ?? 'Direct'),
            device: (d.device ?? 'Unknown') as ClickEvent['device'],
            browser: (d.browser ?? 'Unknown') as ClickEvent['browser'],
            os: (d.os ?? 'Unknown') as ClickEvent['os'],
            country: String(d.country ?? 'Unavailable'),
            ...(typeof d.visitorIp === 'string' && d.visitorIp
              ? { visitorIp: d.visitorIp }
              : {}),
          };
        });
        events.sort(
          (a, b) =>
            new Date(b.clickedAt).getTime() - new Date(a.clickedAt).getTime(),
        );
        setRawClicks(events);
        setLoadingClicks(false);
      },
      (error) => {
        setLoadingClicks(false);
        try {
          handleFirestoreError(error, OperationType.LIST, clicksPath);
        } catch {
          // Logged by handleFirestoreError
        }
      },
    );

    return () => {
      unsubscribeLinks();
      unsubscribeClicks();
    };
  }, [authReady, uid, isEmailVerified, accountStatus, syncVersion]);

  const createLink = useCallback(
    async (
      rawUrl: string,
      rawAlias = '',
      rawTags: string[] = [],
    ): Promise<ActionOutcome> => {
      if (!uid) {
        return { ok: false, urlError: 'Please sign in to create short links.' };
      }
      if (!isEmailVerified) {
        return {
          ok: false,
          urlError: 'Please verify your email address before creating links.',
        };
      }
      if (accountStatus === 'disabled') {
        return {
          ok: false,
          urlError: 'Your account has been disabled and cannot create links.',
        };
      }

      const urlCheck = validateDestinationUrl(rawUrl);
      const aliasCheck = validateCustomAlias(rawAlias, links);

      if (!urlCheck.valid || !aliasCheck.valid) {
        return {
          ok: false,
          urlError: urlCheck.error,
          aliasError: aliasCheck.error,
        };
      }

      const normalizedAlias = aliasCheck.normalized ?? '';
      const cleanedTags = sanitizeTags(rawTags);

      try {
        const created = await linksApi.createLink({
          originalUrl: urlCheck.normalized!,
          customAlias: normalizedAlias || undefined,
          tags: cleanedTags,
        });

        showToast(`Short link created: /r/${created.shortCode}`, 'success');
        return { ok: true, link: created };
      } catch (error) {
        if (error instanceof LinksApiError) {
          if (error.status === 409) {
            return { ok: false, aliasError: error.message };
          }
          if (error.status === 429) {
            showToast(error.message, 'error');
            return { ok: false, urlError: error.message };
          }
          return { ok: false, urlError: error.message };
        }
        return {
          ok: false,
          urlError: 'Unable to save link right now. Please try again shortly.',
        };
      }
    },
    [uid, isEmailVerified, accountStatus, links, showToast],
  );

  const updateLink = useCallback(
    async (id: string, patch: UpdateLinkPatch): Promise<ActionOutcome> => {
      if (!uid) {
        return { ok: false, urlError: 'You must be signed in.' };
      }
      if (!isEmailVerified || accountStatus === 'disabled') {
        return {
          ok: false,
          urlError: 'Your account is not permitted to modify links right now.',
        };
      }
      const existing = links.find((item) => item.id === id);
      if (!existing) {
        return { ok: false, urlError: 'Link could not be found.' };
      }

      const urlCheck = validateDestinationUrl(patch.originalUrl);
      const trimmedAlias = patch.shortCode.trim();
      if (!trimmedAlias) {
        return {
          ok: false,
          urlError: urlCheck.error,
          aliasError: 'Short alias cannot be empty.',
        };
      }

      const aliasCheck = validateCustomAlias(trimmedAlias, links, id);
      if (!urlCheck.valid || !aliasCheck.valid) {
        return {
          ok: false,
          urlError: urlCheck.error,
          aliasError: aliasCheck.error,
        };
      }

      const nextCode = aliasCheck.normalized!;
      const cleanedTags = sanitizeTags(patch.tags);

      try {
        const updated = await linksApi.updateLink(id, {
          originalUrl: urlCheck.normalized!,
          shortCode: nextCode,
          tags: cleanedTags,
          isActive: patch.isActive,
        });

        showToast(`Updated /r/${updated.shortCode}`, 'success');
        return { ok: true, link: updated };
      } catch (error) {
        if (error instanceof LinksApiError) {
          if (error.status === 409) {
            return { ok: false, aliasError: error.message };
          }
          if (error.status === 429) {
            showToast(error.message, 'error');
            return { ok: false, urlError: error.message };
          }
          return { ok: false, urlError: error.message };
        }
        return {
          ok: false,
          urlError: 'Unable to update this link right now. Please try again.',
        };
      }
    },
    [uid, isEmailVerified, accountStatus, links, showToast],
  );

  const toggleLinkActive = useCallback(
    async (link: ShortLink): Promise<boolean> => {
      if (!uid || !isEmailVerified || accountStatus === 'disabled') return false;
      const nextActive = !link.isActive;
      if (nextActive && link.disabledByAdmin) {
        showToast(
          'This link was disabled by an administrator and cannot be re-enabled here.',
          'error',
        );
        return false;
      }
      const batch = writeBatch(db);
      batch.update(doc(db, 'users', uid, 'links', link.id), {
        isActive: nextActive,
        updatedAt: serverTimestamp(),
      });
      batch.update(doc(db, 'publicRoutes', link.shortCodeLower), {
        isActive: nextActive,
        updatedAt: serverTimestamp(),
      });

      try {
        await batch.commit();
        showToast(
          nextActive
            ? `Activated /r/${link.shortCode}`
            : `Paused /r/${link.shortCode}`,
          'info',
        );
        return true;
      } catch {
        showToast(
          'Could not update link status. Please check your connection and retry.',
          'error',
        );
        return false;
      }
    },
    [uid, isEmailVerified, accountStatus, showToast],
  );

  const deleteLink = useCallback(
    async (id: string): Promise<boolean> => {
      if (!uid || !isEmailVerified || accountStatus === 'disabled') return false;
      const target = links.find((item) => item.id === id);
      if (!target) return false;

      try {
        // Delete link, public route, and all matching click events using paginated
        // single-field queries (compatible with active firestore.rules) and
        // multi-batch chunking so links with >400 clicks delete cleanly within
        // Firestore's 500-operation writeBatch limit.
        const clicksCollection = collection(db, 'users', uid, 'clicks');
        await deleteOwnerLinkWithChunkedClicks<
          DocumentReference<DocumentData>,
          QueryDocumentSnapshot<DocumentData>
        >({
          linkId: id,
          linkRef: doc(db, 'users', uid, 'links', id),
          publicRouteRef: doc(db, 'publicRoutes', target.shortCodeLower),
          fetchClicksPage: async (cursor, pageSize) => {
            const q = cursor
              ? query(
                  clicksCollection,
                  where('ownerId', '==', uid),
                  startAfter(cursor),
                  limit(pageSize),
                )
              : query(
                  clicksCollection,
                  where('ownerId', '==', uid),
                  limit(pageSize),
                );
            const snap = await getDocs(q);
            return {
              items: snap.docs.map((clickDoc) => ({
                ref: clickDoc.ref,
                linkId: String(clickDoc.data().linkId ?? ''),
              })),
              lastCursor:
                snap.docs.length > 0 ? snap.docs[snap.docs.length - 1] : null,
              hasMore: snap.docs.length === pageSize,
            };
          },
          commitDeleteBatch: async (refs) => {
            const batch = writeBatch(db);
            for (const ref of refs) {
              batch.delete(ref);
            }
            await batch.commit();
          },
        });

        showToast(`Deleted /r/${target.shortCode}`, 'info');
        return true;
      } catch {
        showToast(
          'Unable to delete link right now. Please check your connection and retry.',
          'error',
        );
        return false;
      }
    },
    [uid, isEmailVerified, accountStatus, links, showToast],
  );

  const value = useMemo<LinksContextValue>(
    () => ({
      links,
      clicks,
      visitorIpRetentionDays,
      loadingLinks,
      loadingClicks,
      dataError,
      retrySync,
      createLink,
      updateLink,
      toggleLinkActive,
      deleteLink,
      theme,
      resolvedTheme,
      setTheme,
      toasts,
      showToast,
      dismissToast,
    }),
    [
      links,
      clicks,
      visitorIpRetentionDays,
      loadingLinks,
      loadingClicks,
      dataError,
      retrySync,
      createLink,
      updateLink,
      toggleLinkActive,
      deleteLink,
      theme,
      resolvedTheme,
      setTheme,
      toasts,
      showToast,
      dismissToast,
    ],
  );

  return (
    <LinksContext.Provider value={value}>{children}</LinksContext.Provider>
  );
}

export function useLinks(): LinksContextValue {
  const ctx = useContext(LinksContext);
  if (!ctx) {
    throw new Error('useLinks must be used inside LinksProvider');
  }
  return ctx;
}
