import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type RefObject,
} from 'react';
import { Link } from 'react-router-dom';
import {
  AlertCircle,
  ArrowRight,
  BarChart3,
  Check,
  Copy,
  ExternalLink,
  QrCode,
} from 'lucide-react';
import type { ShortLink } from '../types/link';
import { useLinks } from '../context/LinksContext';
import { copyTextToClipboard } from '../utils/clipboard';
import {
  collectAllTags,
  getDisplayShortUrl,
  getFullShortUrl,
  SHORT_PATH_PREFIX,
} from '../utils/urlUtils';
import { TagInput } from './TagInput';
import { QrCodeModal } from './QrCodeModal';

interface UrlShortenerFormProps {
  urlInputRef?: RefObject<HTMLInputElement | null>;
  initialUrlDraft?: string;
  onDraftConsumed?: () => void;
}

export function UrlShortenerForm({
  urlInputRef,
  initialUrlDraft,
  onDraftConsumed,
}: UrlShortenerFormProps) {
  const { links, createLink, showToast } = useLinks();
  const internalRef = useRef<HTMLInputElement | null>(null);
  const inputRef = urlInputRef ?? internalRef;

  const [originalUrl, setOriginalUrl] = useState('');
  const [customAlias, setCustomAlias] = useState('');
  const [tags, setTags] = useState<string[]>([]);
  const [urlError, setUrlError] = useState<string | undefined>();
  const [aliasError, setAliasError] = useState<string | undefined>();
  const [submitting, setSubmitting] = useState(false);
  const [lastCreatedId, setLastCreatedId] = useState<string | null>(null);
  const [copiedLatest, setCopiedLatest] = useState(false);
  const [qrLink, setQrLink] = useState<ShortLink | null>(null);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const existingTags = useMemo(() => collectAllTags(links), [links]);

  const lastCreated: ShortLink | null = lastCreatedId
    ? (links.find((item) => item.id === lastCreatedId) ?? null)
    : null;

  useEffect(() => {
    if (initialUrlDraft) {
      setOriginalUrl(initialUrlDraft);
      setUrlError(undefined);
      inputRef.current?.focus();
      onDraftConsumed?.();
    }
  }, [initialUrlDraft, inputRef, onDraftConsumed]);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setSubmitting(true);
    try {
      const outcome = await createLink(originalUrl, customAlias, tags);

      if (!outcome.ok) {
        setUrlError(outcome.urlError);
        setAliasError(outcome.aliasError);
        return;
      }

      setUrlError(undefined);
      setAliasError(undefined);
      setOriginalUrl('');
      setCustomAlias('');
      setTags([]);
      setLastCreatedId(outcome.link?.id ?? null);
      setCopiedLatest(false);
    } finally {
      setSubmitting(false);
    }
  };

  const handleCopyLatest = async () => {
    if (!lastCreated) return;
    const fullUrl = getFullShortUrl(lastCreated.shortCode);
    const ok = await copyTextToClipboard(fullUrl);
    if (ok) {
      setCopiedLatest(true);
      showToast(`Copied ${getDisplayShortUrl(lastCreated.shortCode)}`, 'success');
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => setCopiedLatest(false), 2000);
    } else {
      showToast('Unable to access clipboard in this browser.', 'error');
    }
  };

  return (
    <section
      aria-labelledby="shortener-heading"
      className="rounded-2xl border border-zinc-200 bg-white p-5 sm:p-6 dark:border-zinc-800 dark:bg-zinc-900"
    >
      <div className="flex flex-col gap-1 sm:flex-row sm:items-baseline sm:justify-between">
        <h2
          id="shortener-heading"
          className="text-base font-semibold text-zinc-950 dark:text-zinc-50"
        >
          Shorten a URL
        </h2>
        <span className="text-xs text-zinc-500 dark:text-zinc-400">
          Live redirect via {SHORT_PATH_PREFIX}&lt;code&gt;
        </span>
      </div>

      <form onSubmit={handleSubmit} noValidate className="mt-4 space-y-4">
        <div className="grid grid-cols-1 gap-4 md:grid-cols-12">
          <div className="md:col-span-7">
            <label
              htmlFor="long-url-input"
              className="block text-sm font-medium text-zinc-800 dark:text-zinc-200"
            >
              Destination URL
            </label>
            <input
              ref={inputRef}
              id="long-url-input"
              name="originalUrl"
              type="url"
              autoComplete="url"
              value={originalUrl}
              onChange={(e) => {
                setOriginalUrl(e.target.value);
                if (urlError) setUrlError(undefined);
              }}
              placeholder="https://example.com/articles/product-launch"
              aria-invalid={Boolean(urlError)}
              aria-describedby={urlError ? 'long-url-error' : undefined}
              className={`mt-1.5 block h-11 w-full rounded-lg border bg-white px-3.5 text-sm text-zinc-950 placeholder:text-zinc-400 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 dark:bg-zinc-950 dark:text-zinc-100 dark:placeholder:text-zinc-500 ${
                urlError
                  ? 'border-red-500 dark:border-red-500'
                  : 'border-zinc-200 hover:border-zinc-300 dark:border-zinc-800 dark:hover:border-zinc-700'
              }`}
            />
            {urlError && (
              <p
                id="long-url-error"
                role="alert"
                className="mt-1.5 flex items-start gap-1.5 text-xs text-red-600 dark:text-red-400"
              >
                <AlertCircle
                  className="mt-0.5 h-3.5 w-3.5 shrink-0"
                  aria-hidden="true"
                />
                <span>{urlError}</span>
              </p>
            )}
          </div>

          <div className="md:col-span-5">
            <label
              htmlFor="custom-alias-input"
              className="flex items-baseline justify-between text-sm font-medium text-zinc-800 dark:text-zinc-200"
            >
              <span>Custom alias</span>
              <span className="text-xs font-normal text-zinc-400 dark:text-zinc-500">
                Optional
              </span>
            </label>
            <div
              className={`mt-1.5 flex h-11 w-full items-center overflow-hidden rounded-lg border bg-white transition-colors focus-within:ring-2 focus-within:ring-blue-600 dark:bg-zinc-950 ${
                aliasError
                  ? 'border-red-500 dark:border-red-500'
                  : 'border-zinc-200 hover:border-zinc-300 dark:border-zinc-800 dark:hover:border-zinc-700'
              }`}
            >
              <span className="flex h-full shrink-0 items-center border-r border-zinc-200 bg-zinc-50 px-3 font-mono text-xs text-zinc-500 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-400">
                {SHORT_PATH_PREFIX}
              </span>
              <input
                id="custom-alias-input"
                name="customAlias"
                type="text"
                autoComplete="off"
                spellCheck={false}
                value={customAlias}
                onChange={(e) => {
                  setCustomAlias(e.target.value);
                  if (aliasError) setAliasError(undefined);
                }}
                placeholder="spring-launch"
                aria-invalid={Boolean(aliasError)}
                aria-describedby={aliasError ? 'custom-alias-error' : undefined}
                className="h-full min-w-0 flex-1 bg-transparent px-3 font-mono text-sm text-zinc-950 placeholder:text-zinc-400 focus:outline-none dark:text-zinc-100 dark:placeholder:text-zinc-500"
              />
            </div>
            {aliasError && (
              <p
                id="custom-alias-error"
                role="alert"
                className="mt-1.5 flex items-start gap-1.5 text-xs text-red-600 dark:text-red-400"
              >
                <AlertCircle
                  className="mt-0.5 h-3.5 w-3.5 shrink-0"
                  aria-hidden="true"
                />
                <span>{aliasError}</span>
              </p>
            )}
          </div>
        </div>

        <TagInput
          id="create-tags-input"
          tags={tags}
          onChange={setTags}
          suggestions={existingTags}
        />

        <div className="flex flex-col gap-3 pt-1 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-xs text-zinc-500 dark:text-zinc-400">
            Leave alias blank to generate a globally unique 6-character short code.
          </p>
          <button
            type="submit"
            disabled={submitting}
            className="inline-flex h-11 items-center justify-center gap-2 rounded-lg bg-blue-600 px-5 text-sm font-medium text-white transition-colors hover:bg-blue-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2 disabled:opacity-60 whitespace-nowrap shrink-0 dark:focus-visible:ring-offset-zinc-900"
          >
            <span>{submitting ? 'Shortening...' : 'Shorten URL'}</span>
            {!submitting && <ArrowRight className="h-4 w-4" aria-hidden="true" />}
          </button>
        </div>
      </form>

      {lastCreated && (
        <div
          data-testid="latest-short-result"
          className="mt-5 flex flex-col gap-3 border-t border-zinc-200 pt-5 sm:flex-row sm:items-center sm:justify-between dark:border-zinc-800"
        >
          <div className="min-w-0 flex-1">
            <p className="text-xs font-medium text-zinc-500 dark:text-zinc-400">
              Live short link ready
            </p>
            <a
              href={getFullShortUrl(lastCreated.shortCode)}
              target="_blank"
              rel="noopener noreferrer"
              className="mt-1 block truncate font-mono text-sm font-semibold text-blue-600 hover:underline dark:text-blue-400"
            >
              {getFullShortUrl(lastCreated.shortCode)}
            </a>
            <p className="mt-0.5 truncate text-xs text-zinc-500 dark:text-zinc-400">
              Destination: {lastCreated.originalUrl}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleCopyLatest}
              className="inline-flex h-10 items-center justify-center gap-1.5 rounded-lg bg-zinc-950 px-3.5 text-sm font-medium text-white transition-colors hover:bg-zinc-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 whitespace-nowrap shrink-0 dark:bg-zinc-100 dark:text-zinc-950 dark:hover:bg-zinc-200"
            >
              {copiedLatest ? (
                <>
                  <Check className="h-4 w-4" aria-hidden="true" />
                  <span>Copied</span>
                </>
              ) : (
                <>
                  <Copy className="h-4 w-4" aria-hidden="true" />
                  <span>Copy</span>
                </>
              )}
            </button>
            <button
              type="button"
              onClick={() => setQrLink(lastCreated)}
              aria-label={`View QR code for /r/${lastCreated.shortCode}`}
              className="inline-flex h-10 items-center justify-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-3 text-sm font-medium text-zinc-700 transition-colors hover:bg-zinc-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 whitespace-nowrap shrink-0 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
            >
              <QrCode className="h-4 w-4" aria-hidden="true" />
              <span>QR</span>
            </button>
            <Link
              to={`/links/${lastCreated.id}`}
              aria-label={`View details for /r/${lastCreated.shortCode}`}
              className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-zinc-200 bg-white text-zinc-700 transition-colors hover:bg-zinc-50 hover:text-zinc-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 shrink-0 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800 dark:hover:text-zinc-50"
              title="Link details & analytics"
            >
              <BarChart3 className="h-4 w-4" aria-hidden="true" />
            </Link>
            <a
              href={getFullShortUrl(lastCreated.shortCode)}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={`Test redirect for /r/${lastCreated.shortCode}`}
              title="Open short URL redirect"
              className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-zinc-200 bg-white text-zinc-700 transition-colors hover:bg-zinc-50 hover:text-zinc-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 shrink-0 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800 dark:hover:text-zinc-50"
            >
              <ExternalLink className="h-4 w-4" aria-hidden="true" />
            </a>
          </div>
        </div>
      )}

      <QrCodeModal link={qrLink} onClose={() => setQrLink(null)} />
    </section>
  );
}
