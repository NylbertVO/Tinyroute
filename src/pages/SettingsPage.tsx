import { useState } from 'react';
import { KeyRound, LogOut, Monitor, Moon, Sun } from 'lucide-react';
import type { ThemePreference } from '../types/link';
import { useAuth } from '../context/AuthContext';
import { useLinks } from '../context/LinksContext';
import { getShortDomainLabel } from '../utils/urlUtils';

const THEME_OPTIONS: {
  value: ThemePreference;
  label: string;
  description: string;
  icon: typeof Sun;
}[] = [
  {
    value: 'light',
    label: 'Light',
    description: 'Clean white canvas with subtle grey surfaces.',
    icon: Sun,
  },
  {
    value: 'dark',
    label: 'Dark',
    description: 'Low-glare charcoal palette for dim workspaces.',
    icon: Moon,
  },
  {
    value: 'system',
    label: 'System',
    description: 'Matches your operating system appearance.',
    icon: Monitor,
  },
];

export function SettingsPage() {
  const { user, logout, sendPasswordReset } = useAuth();
  const { links, theme, setTheme, showToast } = useLinks();
  const [sendingReset, setSendingReset] = useState(false);

  const hasPasswordProvider = Boolean(
    user?.providerData?.some((p) => p.providerId === 'password'),
  );

  const handlePasswordReset = async () => {
    if (!user?.email) return;
    setSendingReset(true);
    try {
      const res = await sendPasswordReset(user.email);
      if (res.ok) {
        showToast(`Password reset email sent to ${user.email}`, 'success');
      } else {
        showToast(res.error ?? 'Could not send reset email.', 'error');
      }
    } catch {
      showToast('Could not send reset email.', 'error');
    } finally {
      setSendingReset(false);
    }
  };

  return (
    <div className="space-y-8">
      <header>
        <h1 className="text-2xl font-bold tracking-tight text-zinc-950 sm:text-3xl dark:text-zinc-50">
          Settings
        </h1>
        <p className="mt-1.5 text-sm text-zinc-600 dark:text-zinc-400">
          Manage your account, appearance preferences, and redirect privacy details.
        </p>
      </header>

      {/* Account Section */}
      <section
        aria-labelledby="account-heading"
        className="rounded-2xl border border-zinc-200 bg-white p-5 sm:p-6 dark:border-zinc-800 dark:bg-zinc-900"
      >
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2
              id="account-heading"
              className="text-base font-semibold text-zinc-950 dark:text-zinc-50"
            >
              Account
            </h2>
            <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-300">
              {user?.displayName || 'TinyRoute User'} · {user?.email}
            </p>
            <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
              Email verified · {links.length}{' '}
              {links.length === 1 ? 'link' : 'links'} synced in Cloud Firestore
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {hasPasswordProvider && (
              <button
                type="button"
                disabled={sendingReset}
                onClick={handlePasswordReset}
                className="inline-flex h-10 items-center justify-center gap-2 rounded-lg border border-zinc-200 bg-white px-4 text-sm font-medium text-zinc-700 transition-colors hover:bg-zinc-50 disabled:opacity-50 whitespace-nowrap shrink-0 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
              >
                <KeyRound className="h-4 w-4" aria-hidden="true" />
                <span>
                  {sendingReset ? 'Sending...' : 'Reset password'}
                </span>
              </button>
            )}

            <button
              type="button"
              onClick={() => void logout()}
              className="inline-flex h-10 items-center justify-center gap-2 rounded-lg border border-zinc-200 bg-white px-4 text-sm font-medium text-zinc-700 transition-colors hover:bg-zinc-50 whitespace-nowrap shrink-0 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
            >
              <LogOut className="h-4 w-4" aria-hidden="true" />
              <span>Sign out</span>
            </button>
          </div>
        </div>
      </section>

      {/* Appearance / Theme Preference */}
      <section
        aria-labelledby="appearance-heading"
        className="rounded-2xl border border-zinc-200 bg-white p-5 sm:p-6 dark:border-zinc-800 dark:bg-zinc-900"
      >
        <h2
          id="appearance-heading"
          className="text-base font-semibold text-zinc-950 dark:text-zinc-50"
        >
          Appearance
        </h2>
        <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
          Choose how TinyRoute looks on this device.
        </p>

        <div
          role="radiogroup"
          aria-labelledby="appearance-heading"
          className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-3"
        >
          {THEME_OPTIONS.map((opt) => {
            const Icon = opt.icon;
            const selected = theme === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                role="radio"
                aria-checked={selected}
                onClick={() => setTheme(opt.value)}
                className={`flex flex-col items-start rounded-xl border p-4 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 ${
                  selected
                    ? 'border-blue-600 bg-blue-50/50 dark:border-blue-500 dark:bg-blue-950/30'
                    : 'border-zinc-200 bg-white hover:border-zinc-300 hover:bg-zinc-50/60 dark:border-zinc-800 dark:bg-zinc-950 dark:hover:border-zinc-700'
                }`}
              >
                <div className="flex w-full items-center justify-between">
                  <Icon
                    className={`h-4 w-4 ${
                      selected
                        ? 'text-blue-600 dark:text-blue-400'
                        : 'text-zinc-500 dark:text-zinc-400'
                    }`}
                    aria-hidden="true"
                  />
                  <span
                    className={`text-xs font-medium ${
                      selected
                        ? 'text-blue-700 dark:text-blue-400'
                        : 'text-zinc-400 dark:text-zinc-500'
                    }`}
                  >
                    {selected ? 'Active' : ''}
                  </span>
                </div>
                <span className="mt-3 text-sm font-semibold text-zinc-950 dark:text-zinc-50">
                  {opt.label}
                </span>
                <span className="mt-1 text-xs leading-relaxed text-zinc-500 dark:text-zinc-400">
                  {opt.description}
                </span>
              </button>
            );
          })}
        </div>
      </section>

      {/* Privacy & Security */}
      <section
        aria-labelledby="privacy-heading"
        className="rounded-2xl border border-zinc-200 bg-white p-5 sm:p-6 dark:border-zinc-800 dark:bg-zinc-900"
      >
        <h2
          id="privacy-heading"
          className="text-base font-semibold text-zinc-950 dark:text-zinc-50"
        >
          Privacy &amp; redirect architecture
        </h2>
        <div className="mt-3 space-y-2.5 text-sm leading-relaxed text-zinc-600 dark:text-zinc-400">
          <p>
            Your links and click analytics are stored in Cloud Firestore under your private account path and protected by Firestore Security Rules so only you can read or manage your records.
          </p>
          <p>
            Public short URLs resolve through TinyRoute&apos;s server-side redirect endpoint at{' '}
            <span className="font-mono text-xs text-zinc-800 dark:text-zinc-200">
              {getShortDomainLabel()}&lt;code&gt;
            </span>
            . Click events record timestamp, referring hostname, broad device/browser/OS categories, edge-provided region headers when available, and visitor IP records strictly under your private account path—never exposed publicly.
          </p>
        </div>
      </section>

      {/* Application Information */}
      <section
        aria-labelledby="app-info-heading"
        className="rounded-2xl border border-zinc-200 bg-white p-5 sm:p-6 dark:border-zinc-800 dark:bg-zinc-900"
      >
        <h2
          id="app-info-heading"
          className="text-base font-semibold text-zinc-950 dark:text-zinc-50"
        >
          Application information
        </h2>

        <dl className="mt-4 divide-y divide-zinc-100 text-sm dark:divide-zinc-800">
          <div className="flex flex-col gap-1 py-3 sm:flex-row sm:justify-between">
            <dt className="text-zinc-500 dark:text-zinc-400">Application</dt>
            <dd className="font-medium text-zinc-950 dark:text-zinc-100">
              TinyRoute
            </dd>
          </div>
          <div className="flex flex-col gap-1 py-3 sm:flex-row sm:justify-between">
            <dt className="text-zinc-500 dark:text-zinc-400">Tagline</dt>
            <dd className="font-medium text-zinc-950 dark:text-zinc-100">
              Short links. Simple control.
            </dd>
          </div>
          <div className="flex flex-col gap-1 py-3 sm:flex-row sm:justify-between">
            <dt className="text-zinc-500 dark:text-zinc-400">
              Live redirect base
            </dt>
            <dd className="font-mono text-xs font-medium text-zinc-950 dark:text-zinc-100">
              {getShortDomainLabel()}&lt;code&gt;
            </dd>
          </div>
          <div className="flex flex-col gap-1 py-3 sm:flex-row sm:justify-between">
            <dt className="text-zinc-500 dark:text-zinc-400">Backend</dt>
            <dd className="font-medium text-zinc-950 dark:text-zinc-100">
              Firebase Auth, Cloud Firestore &amp; Express Redirects
            </dd>
          </div>
        </dl>
      </section>
    </div>
  );
}
