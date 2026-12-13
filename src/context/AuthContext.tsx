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
  createUserWithEmailAndPassword,
  onAuthStateChanged,
  sendEmailVerification,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
  updateProfile,
  type User,
} from 'firebase/auth';
import {
  doc,
  onSnapshot,
  runTransaction,
  serverTimestamp,
} from 'firebase/firestore';
import {
  auth,
  db,
  FIREBASE_PROJECT_ID,
  googleProvider,
  handleFirestoreError,
  OperationType,
} from '../firebase';
import type { AccountStatus } from '../types/link';
import { adminApi } from '../utils/adminApi';

interface AuthActionResult {
  ok: boolean;
  error?: string;
  needsConsoleSetup?: boolean;
}

interface AuthContextValue {
  user: User | null;
  authReady: boolean;
  isEmailVerified: boolean;
  accountStatus: AccountStatus;
  disabledReason: string | null;
  isAdmin: boolean;
  adminChecked: boolean;
  signInWithGoogle: () => Promise<AuthActionResult>;
  signInWithEmail: (email: string, password: string) => Promise<AuthActionResult>;
  signUpWithEmail: (
    email: string,
    password: string,
    displayName: string,
  ) => Promise<AuthActionResult>;
  sendVerification: () => Promise<AuthActionResult>;
  refreshAuthUser: () => Promise<boolean>;
  sendPasswordReset: (email: string) => Promise<AuthActionResult>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

function mapFirebaseAuthError(error: unknown): {
  message: string;
  needsConsoleSetup?: boolean;
} {
  const code =
    typeof error === 'object' && error !== null && 'code' in error
      ? String((error as { code?: string }).code)
      : '';

  switch (code) {
    case 'auth/invalid-email':
      return { message: 'Enter a valid email address.' };
    case 'auth/user-disabled':
      return { message: 'This account has been disabled.' };
    case 'auth/user-not-found':
    case 'auth/wrong-password':
    case 'auth/invalid-credential':
      return { message: 'Incorrect email or password. Please check and try again.' };
    case 'auth/email-already-in-use':
      return {
        message: 'An account with this email already exists. Try signing in instead.',
      };
    case 'auth/weak-password':
      return { message: 'Password must be at least 6 characters long.' };
    case 'auth/too-many-requests':
      return {
        message: 'Too many attempts. Please wait a moment and try again.',
      };
    case 'auth/popup-closed-by-user':
    case 'auth/cancelled-popup-request':
      return { message: 'Google sign-in popup was closed before completing.' };
    case 'auth/popup-blocked':
      return {
        message: 'Popups were blocked by your browser. Allow popups for this site and try again.',
      };
    case 'auth/operation-not-allowed':
      return {
        message: `Email/Password sign-in is not yet enabled in Firebase Console for project "${FIREBASE_PROJECT_ID}". Enable it under Authentication -> Sign-in method, or sign in with Google now.`,
        needsConsoleSetup: true,
      };
    case 'auth/network-request-failed':
      return {
        message: 'Network error communicating with Firebase. Check your connection and retry.',
      };
    default:
      return {
        message: 'Authentication could not be completed. Please try again.',
      };
  }
}

const inFlightProfileSyncs = new Map<string, Promise<void>>();
const syncedProfileFingerprints = new Map<string, string>();

async function syncUserProfile(firebaseUser: User): Promise<void> {
  const uid = firebaseUser.uid;
  const userPath = `users/${uid}`;
  const ref = doc(db, 'users', uid);

  const safeEmail = (firebaseUser.email ?? 'unknown@example.com').slice(0, 320);
  const safeName = (
    firebaseUser.displayName ??
    safeEmail.split('@')[0] ??
    'TinyRoute User'
  ).slice(0, 120);
  const safePhoto = (firebaseUser.photoURL ?? '').slice(0, 1000);

  const fingerprint = `${safeEmail}|${safeName}|${safePhoto}`;
  if (syncedProfileFingerprints.get(uid) === fingerprint) {
    return;
  }

  // Wait for any in-flight sync for this user, then re-check fingerprint so
  // profile updates (e.g. displayName set during email signup) are never dropped.
  const existingPromise = inFlightProfileSyncs.get(uid);
  if (existingPromise) {
    await existingPromise.catch(() => undefined);
    if (syncedProfileFingerprints.get(uid) === fingerprint) {
      return;
    }
  }

  const syncPromise = (async () => {
    try {
      await runTransaction(db, async (tx) => {
        const snap = await tx.get(ref);
        if (!snap.exists()) {
          tx.set(ref, {
            uid,
            email: safeEmail,
            displayName: safeName,
            ...(safePhoto ? { photoURL: safePhoto } : {}),
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
          return;
        }

        const existing = snap.data();
        const unchanged =
          existing.email === safeEmail &&
          existing.displayName === safeName &&
          (existing.photoURL ?? '') === safePhoto;

        if (!unchanged) {
          tx.update(ref, {
            email: safeEmail,
            displayName: safeName,
            ...(safePhoto ? { photoURL: safePhoto } : {}),
            updatedAt: serverTimestamp(),
          });
        }
      });
      syncedProfileFingerprints.set(uid, fingerprint);
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, userPath);
    } finally {
      inFlightProfileSyncs.delete(uid);
    }
  })();

  inFlightProfileSyncs.set(uid, syncPromise);
  return syncPromise;
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [verifiedVersion, setVerifiedVersion] = useState(0);
  const [accountStatus, setAccountStatus] = useState<AccountStatus>('active');
  const [disabledReason, setDisabledReason] = useState<string | null>(null);
  const [isAdmin, setIsAdmin] = useState(false);
  const [adminChecked, setAdminChecked] = useState(false);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (nextUser) => {
      setUser(nextUser);
      setAuthReady(true);
      if (nextUser) {
        syncUserProfile(nextUser).catch(() => {
          console.warn('Unable to synchronize user profile right now.');
        });
      } else {
        setAccountStatus('active');
        setDisabledReason(null);
        setIsAdmin(false);
        setAdminChecked(true);
      }
    });
    return unsubscribe;
  }, []);

  // Listen to the authenticated user's profile doc for real-time account suspension enforcement
  useEffect(() => {
    if (!authReady || !user) {
      setAccountStatus('active');
      setDisabledReason(null);
      return;
    }

    const userRef = doc(db, 'users', user.uid);
    const unsubProfile = onSnapshot(
      userRef,
      (snap) => {
        if (!snap.exists()) {
          setAccountStatus('active');
          setDisabledReason(null);
          return;
        }
        const data = snap.data();
        const status: AccountStatus =
          data.status === 'disabled' ? 'disabled' : 'active';
        setAccountStatus(status);
        setDisabledReason(
          typeof data.disabledReason === 'string' && data.disabledReason
            ? data.disabledReason
            : null,
        );
      },
      () => {
        // Keep current status on transient snapshot errors
      },
    );

    return unsubProfile;
  }, [authReady, user]);

  // Verify admin authorization strictly against the backend (/api/admin/session)
  useEffect(() => {
    if (!authReady) return;
    if (!user || !user.emailVerified || accountStatus === 'disabled') {
      setIsAdmin(false);
      setAdminChecked(true);
      return;
    }

    let cancelled = false;
    setAdminChecked(false);

    adminApi
      .checkSession()
      .then((res) => {
        if (!cancelled) {
          setIsAdmin(res.isAdmin === true);
          setAdminChecked(true);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setIsAdmin(false);
          setAdminChecked(true);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [authReady, user, verifiedVersion, accountStatus]);

  const signInWithGoogle = useCallback(async (): Promise<AuthActionResult> => {
    try {
      const credential = await signInWithPopup(auth, googleProvider);
      if (credential.user) {
        await syncUserProfile(credential.user);
      }
      return { ok: true };
    } catch (error) {
      const mapped = mapFirebaseAuthError(error);
      return {
        ok: false,
        error: mapped.message,
        needsConsoleSetup: mapped.needsConsoleSetup,
      };
    }
  }, []);

  const signInWithEmail = useCallback(
    async (email: string, password: string): Promise<AuthActionResult> => {
      try {
        const credential = await signInWithEmailAndPassword(
          auth,
          email.trim(),
          password,
        );
        if (credential.user) {
          await syncUserProfile(credential.user);
        }
        return { ok: true };
      } catch (error) {
        const mapped = mapFirebaseAuthError(error);
        return {
          ok: false,
          error: mapped.message,
          needsConsoleSetup: mapped.needsConsoleSetup,
        };
      }
    },
    [],
  );

  const signUpWithEmail = useCallback(
    async (
      email: string,
      password: string,
      displayName: string,
    ): Promise<AuthActionResult> => {
      try {
        const credential = await createUserWithEmailAndPassword(
          auth,
          email.trim(),
          password,
        );
        const trimmedName = displayName.trim().slice(0, 120);
        if (trimmedName) {
          await updateProfile(credential.user, { displayName: trimmedName });
        }
        await sendEmailVerification(credential.user);
        await syncUserProfile(credential.user);
        return { ok: true };
      } catch (error) {
        const mapped = mapFirebaseAuthError(error);
        return {
          ok: false,
          error: mapped.message,
          needsConsoleSetup: mapped.needsConsoleSetup,
        };
      }
    },
    [],
  );

  const sendVerification = useCallback(async (): Promise<AuthActionResult> => {
    if (!auth.currentUser) {
      return { ok: false, error: 'You are not signed in.' };
    }
    try {
      await sendEmailVerification(auth.currentUser);
      return { ok: true };
    } catch (error) {
      const mapped = mapFirebaseAuthError(error);
      return { ok: false, error: mapped.message };
    }
  }, []);

  const refreshAuthUser = useCallback(async (): Promise<boolean> => {
    if (!auth.currentUser) return false;
    await auth.currentUser.reload();
    await auth.currentUser.getIdToken(true);
    setUser(auth.currentUser);
    setVerifiedVersion((v) => v + 1);
    return Boolean(auth.currentUser.emailVerified);
  }, []);

  const sendPasswordReset = useCallback(
    async (email: string): Promise<AuthActionResult> => {
      try {
        await sendPasswordResetEmail(auth, email.trim());
        return { ok: true };
      } catch (error) {
        const mapped = mapFirebaseAuthError(error);
        return {
          ok: false,
          error: mapped.message,
          needsConsoleSetup: mapped.needsConsoleSetup,
        };
      }
    },
    [],
  );

  const logout = useCallback(async () => {
    inFlightProfileSyncs.clear();
    syncedProfileFingerprints.clear();
    setAccountStatus('active');
    setDisabledReason(null);
    setIsAdmin(false);
    setAdminChecked(true);
    await signOut(auth);
  }, []);

  const isEmailVerified = useMemo(
    () => Boolean(user?.emailVerified),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [user, verifiedVersion],
  );

  const value = useMemo<AuthContextValue>(
    () => ({
      user,
      authReady,
      isEmailVerified,
      accountStatus,
      disabledReason,
      isAdmin,
      adminChecked,
      signInWithGoogle,
      signInWithEmail,
      signUpWithEmail,
      sendVerification,
      refreshAuthUser,
      sendPasswordReset,
      logout,
    }),
    [
      user,
      authReady,
      isEmailVerified,
      accountStatus,
      disabledReason,
      isAdmin,
      adminChecked,
      signInWithGoogle,
      signInWithEmail,
      signUpWithEmail,
      sendVerification,
      refreshAuthUser,
      sendPasswordReset,
      logout,
    ],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used inside AuthProvider');
  }
  return ctx;
}
