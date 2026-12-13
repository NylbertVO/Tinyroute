import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { AlertCircle, X } from 'lucide-react';
import type { ShortLink } from '../types/link';
import { useLinks } from '../context/LinksContext';
import { collectAllTags, SHORT_PATH_PREFIX } from '../utils/urlUtils';
import { TagInput } from './TagInput';

interface EditLinkModalProps {
  link: ShortLink | null;
  onClose: () => void;
}

export function EditLinkModal({ link, onClose }: EditLinkModalProps) {
  const { links, updateLink } = useLinks();
  const [originalUrl, setOriginalUrl] = useState('');
  const [shortCode, setShortCode] = useState('');
  const [tags, setTags] = useState<string[]>([]);
  const [isActive, setIsActive] = useState(true);
  const [saving, setSaving] = useState(false);
  const [urlError, setUrlError] = useState<string | undefined>();
  const [aliasError, setAliasError] = useState<string | undefined>();

  const existingTags = useMemo(() => collectAllTags(links), [links]);

  useEffect(() => {
    if (link) {
      setOriginalUrl(link.originalUrl);
      setShortCode(link.shortCode);
      setTags(link.tags ?? []);
      setIsActive(link.isActive);
      setUrlError(undefined);
      setAliasError(undefined);
      setSaving(false);
    }
  }, [link]);

  useEffect(() => {
    if (!link) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [link, onClose]);

  if (!link) {
    return null;
  }

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setSaving(true);
    try {
      const outcome = await updateLink(link.id, {
        originalUrl,
        shortCode,
        tags,
        isActive: link.disabledByAdmin ? false : isActive,
      });

      if (!outcome.ok) {
        setUrlError(outcome.urlError);
        setAliasError(outcome.aliasError);
        return;
      }
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-zinc-950/50 p-4 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="edit-link-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-2xl border border-zinc-200 bg-white p-6 shadow-xl dark:border-zinc-800 dark:bg-zinc-900">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2
              id="edit-link-title"
              className="text-base font-semibold text-zinc-950 dark:text-zinc-50"
            >
              Edit short link
            </h2>
            <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
              Update destination, alias, tags, or redirect status.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close edit dialog"
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-zinc-400 transition-colors hover:bg-zinc-100 hover:text-zinc-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <form onSubmit={handleSubmit} noValidate className="mt-5 space-y-4">
          <div>
            <label
              htmlFor="edit-original-url"
              className="block text-sm font-medium text-zinc-900 dark:text-zinc-100"
            >
              Destination URL
            </label>
            <input
              id="edit-original-url"
              type="url"
              value={originalUrl}
              onChange={(e) => {
                setOriginalUrl(e.target.value);
                if (urlError) setUrlError(undefined);
              }}
              placeholder="https://example.com/article"
              aria-invalid={Boolean(urlError)}
              aria-describedby={urlError ? 'edit-url-error' : undefined}
              className={`mt-1.5 block h-11 w-full rounded-lg border bg-white px-3.5 text-sm text-zinc-950 placeholder:text-zinc-400 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 dark:bg-zinc-950 dark:text-zinc-100 dark:placeholder:text-zinc-500 ${
                urlError
                  ? 'border-red-500 dark:border-red-500'
                  : 'border-zinc-200 dark:border-zinc-800'
              }`}
            />
            {urlError && (
              <p
                id="edit-url-error"
                role="alert"
                className="mt-1.5 flex items-center gap-1.5 text-xs text-red-600 dark:text-red-400"
              >
                <AlertCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>{urlError}</span>
              </p>
            )}
          </div>

          <div>
            <label
              htmlFor="edit-short-alias"
              className="block text-sm font-medium text-zinc-900 dark:text-zinc-100"
            >
              Short alias
            </label>
            <div
              className={`mt-1.5 flex h-11 w-full items-center overflow-hidden rounded-lg border bg-white transition-colors focus-within:ring-2 focus-within:ring-blue-600 dark:bg-zinc-950 ${
                aliasError
                  ? 'border-red-500 dark:border-red-500'
                  : 'border-zinc-200 dark:border-zinc-800'
              }`}
            >
              <span className="flex h-full shrink-0 items-center border-r border-zinc-200 bg-zinc-50 px-3 font-mono text-xs text-zinc-500 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-400">
                {SHORT_PATH_PREFIX}
              </span>
              <input
                id="edit-short-alias"
                type="text"
                value={shortCode}
                onChange={(e) => {
                  setShortCode(e.target.value);
                  if (aliasError) setAliasError(undefined);
                }}
                placeholder="custom-alias"
                aria-invalid={Boolean(aliasError)}
                aria-describedby={aliasError ? 'edit-alias-error' : undefined}
                className="h-full min-w-0 flex-1 bg-transparent px-3 font-mono text-sm text-zinc-950 placeholder:text-zinc-400 focus:outline-none dark:text-zinc-100 dark:placeholder:text-zinc-500"
              />
            </div>
            {aliasError ? (
              <p
                id="edit-alias-error"
                role="alert"
                className="mt-1.5 flex items-center gap-1.5 text-xs text-red-600 dark:text-red-400"
              >
                <AlertCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>{aliasError}</span>
              </p>
            ) : (
              <p className="mt-1.5 text-xs text-zinc-500 dark:text-zinc-400">
                3–32 characters using letters, numbers, hyphens, or underscores.
              </p>
            )}
          </div>

          <TagInput
            id="edit-tags-input"
            tags={tags}
            onChange={setTags}
            suggestions={existingTags}
          />

          <div className="flex items-center justify-between rounded-xl border border-zinc-200 px-4 py-3 dark:border-zinc-800">
            <div>
              <p className="text-sm font-medium text-zinc-900 dark:text-zinc-100">
                Link active
              </p>
              <p className="text-xs text-zinc-500 dark:text-zinc-400">
                {link.disabledByAdmin
                  ? 'This link was disabled by an administrator and cannot be re-enabled here.'
                  : isActive
                    ? 'Visitors will be redirected to the destination URL.'
                    : 'Paused links display an inactive notice instead of redirecting.'}
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={link.disabledByAdmin ? false : isActive}
              aria-label="Toggle link active status"
              disabled={Boolean(link.disabledByAdmin)}
              onClick={() => setIsActive((prev) => !prev)}
              className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 disabled:cursor-not-allowed disabled:opacity-50 ${
                !link.disabledByAdmin && isActive
                  ? 'bg-blue-600'
                  : 'bg-zinc-300 dark:bg-zinc-700'
              }`}
            >
              <span
                className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
                  !link.disabledByAdmin && isActive
                    ? 'translate-x-6'
                    : 'translate-x-1'
                }`}
              />
            </button>
          </div>

          <div className="flex flex-col-reverse gap-2 pt-2 sm:flex-row sm:justify-end">
            <button
              type="button"
              onClick={onClose}
              className="inline-flex h-10 items-center justify-center rounded-lg border border-zinc-200 bg-white px-4 text-sm font-medium text-zinc-700 transition-colors hover:bg-zinc-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 whitespace-nowrap shrink-0 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="inline-flex h-10 items-center justify-center rounded-lg bg-blue-600 px-4 text-sm font-medium text-white transition-colors hover:bg-blue-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2 disabled:opacity-60 whitespace-nowrap shrink-0 dark:focus-visible:ring-offset-zinc-900"
            >
              {saving ? 'Saving...' : 'Save changes'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
