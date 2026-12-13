import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  BarChart3,
  Check,
  Copy,
  ExternalLink,
  Pause,
  Pencil,
  Play,
  QrCode,
  Trash2,
} from 'lucide-react';
import type { ShortLink } from '../types/link';
import { useLinks } from '../context/LinksContext';
import { copyTextToClipboard } from '../utils/clipboard';
import { getDisplayShortUrl, getFullShortUrl } from '../utils/urlUtils';

interface LinkActionButtonsProps {
  link: ShortLink;
  onEdit: (link: ShortLink) => void;
  onDelete: (link: ShortLink) => void;
  onShowQr: (link: ShortLink) => void;
  compact?: boolean;
}

export function LinkActionButtons({
  link,
  onEdit,
  onDelete,
  onShowQr,
  compact = false,
}: LinkActionButtonsProps) {
  const { showToast, toggleLinkActive } = useLinks();
  const [copied, setCopied] = useState(false);
  const [toggling, setToggling] = useState(false);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const displayUrl = getDisplayShortUrl(link.shortCode);
  const fullShortUrl = getFullShortUrl(link.shortCode);
  const lockedByAdmin = Boolean(link.disabledByAdmin && !link.isActive);

  const handleCopy = async () => {
    const ok = await copyTextToClipboard(fullShortUrl);
    if (ok) {
      setCopied(true);
      showToast(`Copied ${displayUrl}`, 'success');
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => setCopied(false), 1800);
    } else {
      showToast('Unable to copy to clipboard.', 'error');
    }
  };

  const handleToggle = async () => {
    setToggling(true);
    try {
      await toggleLinkActive(link);
    } finally {
      setToggling(false);
    }
  };

  if (compact) {
    return (
      <div className="flex items-center justify-end gap-1">
        <button
          type="button"
          onClick={handleCopy}
          aria-label={`Copy short URL ${displayUrl}`}
          title="Copy short URL"
          className={`inline-flex h-9 items-center justify-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 whitespace-nowrap shrink-0 ${
            copied
              ? 'border-blue-200 bg-blue-50 text-blue-700 dark:border-blue-900 dark:bg-blue-950/60 dark:text-blue-300'
              : 'border-zinc-200 bg-white text-zinc-700 hover:bg-zinc-50 hover:text-zinc-950 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800 dark:hover:text-zinc-50'
          }`}
        >
          {copied ? (
            <>
              <Check className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Copied</span>
            </>
          ) : (
            <>
              <Copy className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Copy</span>
            </>
          )}
        </button>

        <button
          type="button"
          onClick={() => onShowQr(link)}
          aria-label={`Show QR code for ${displayUrl}`}
          title="QR code"
          className="inline-flex h-9 w-9 items-center justify-center rounded-lg text-zinc-500 transition-colors hover:bg-zinc-100 hover:text-zinc-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 shrink-0 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
        >
          <QrCode className="h-4 w-4" aria-hidden="true" />
        </button>

        <Link
          to={`/links/${link.id}`}
          aria-label={`View details and analytics for ${displayUrl}`}
          title="Link details & analytics"
          className="inline-flex h-9 w-9 items-center justify-center rounded-lg text-zinc-500 transition-colors hover:bg-zinc-100 hover:text-zinc-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 shrink-0 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
        >
          <BarChart3 className="h-4 w-4" aria-hidden="true" />
        </Link>

        <button
          type="button"
          disabled={toggling || lockedByAdmin}
          onClick={handleToggle}
          aria-label={
            lockedByAdmin
              ? `${displayUrl} disabled by administrator`
              : link.isActive
                ? `Pause ${displayUrl}`
                : `Activate ${displayUrl}`
          }
          title={
            lockedByAdmin
              ? 'Disabled by administrator'
              : link.isActive
                ? 'Pause redirect'
                : 'Activate redirect'
          }
          className="inline-flex h-9 w-9 items-center justify-center rounded-lg text-zinc-500 transition-colors hover:bg-zinc-100 hover:text-zinc-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 disabled:cursor-not-allowed disabled:opacity-40 shrink-0 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
        >
          {link.isActive ? (
            <Pause className="h-4 w-4" aria-hidden="true" />
          ) : (
            <Play className="h-4 w-4" aria-hidden="true" />
          )}
        </button>

        <a
          href={fullShortUrl}
          target="_blank"
          rel="noopener noreferrer"
          aria-label={`Open short URL redirect for ${displayUrl}`}
          title="Test live redirect"
          className="inline-flex h-9 w-9 items-center justify-center rounded-lg text-zinc-500 transition-colors hover:bg-zinc-100 hover:text-zinc-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 shrink-0 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
        >
          <ExternalLink className="h-4 w-4" aria-hidden="true" />
        </a>

        <button
          type="button"
          onClick={() => onEdit(link)}
          aria-label={`Edit ${displayUrl}`}
          title="Edit link"
          className="inline-flex h-9 w-9 items-center justify-center rounded-lg text-zinc-500 transition-colors hover:bg-zinc-100 hover:text-zinc-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 shrink-0 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
        >
          <Pencil className="h-4 w-4" aria-hidden="true" />
        </button>

        <button
          type="button"
          onClick={() => onDelete(link)}
          aria-label={`Delete ${displayUrl}`}
          title="Delete link"
          className="inline-flex h-9 w-9 items-center justify-center rounded-lg text-zinc-500 transition-colors hover:bg-red-50 hover:text-red-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 shrink-0 dark:text-zinc-400 dark:hover:bg-red-950/50 dark:hover:text-red-400"
        >
          <Trash2 className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>
    );
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      <button
        type="button"
        onClick={handleCopy}
        aria-label={`Copy short URL ${displayUrl}`}
        className={`inline-flex h-10 flex-1 items-center justify-center gap-1.5 rounded-lg border px-3 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 whitespace-nowrap sm:flex-none ${
          copied
            ? 'border-blue-200 bg-blue-50 text-blue-700 dark:border-blue-900 dark:bg-blue-950/60 dark:text-blue-300'
            : 'border-zinc-200 bg-white text-zinc-800 hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800'
        }`}
      >
        {copied ? (
          <>
            <Check className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Copied</span>
          </>
        ) : (
          <>
            <Copy className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Copy</span>
          </>
        )}
      </button>

      <button
        type="button"
        onClick={() => onShowQr(link)}
        aria-label={`Show QR code for ${displayUrl}`}
        className="inline-flex h-10 items-center justify-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-3 text-xs font-medium text-zinc-700 transition-colors hover:bg-zinc-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 whitespace-nowrap shrink-0 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
      >
        <QrCode className="h-3.5 w-3.5" aria-hidden="true" />
        <span>QR</span>
      </button>

      <Link
        to={`/links/${link.id}`}
        aria-label={`View details and analytics for ${displayUrl}`}
        className="inline-flex h-10 items-center justify-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-3 text-xs font-medium text-zinc-700 transition-colors hover:bg-zinc-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 whitespace-nowrap shrink-0 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
      >
        <BarChart3 className="h-3.5 w-3.5" aria-hidden="true" />
        <span>Details</span>
      </Link>

      <button
        type="button"
        disabled={toggling || lockedByAdmin}
        onClick={handleToggle}
        aria-label={
          lockedByAdmin
            ? `${displayUrl} disabled by administrator`
            : link.isActive
              ? `Pause ${displayUrl}`
              : `Activate ${displayUrl}`
        }
        title={lockedByAdmin ? 'Disabled by administrator' : undefined}
        className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-zinc-200 bg-white text-zinc-600 transition-colors hover:bg-zinc-50 hover:text-zinc-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 disabled:cursor-not-allowed disabled:opacity-40 shrink-0 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
      >
        {link.isActive ? (
          <Pause className="h-4 w-4" aria-hidden="true" />
        ) : (
          <Play className="h-4 w-4" aria-hidden="true" />
        )}
      </button>

      <button
        type="button"
        onClick={() => onEdit(link)}
        aria-label={`Edit ${displayUrl}`}
        className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-zinc-200 bg-white text-zinc-600 transition-colors hover:bg-zinc-50 hover:text-zinc-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 shrink-0 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
      >
        <Pencil className="h-4 w-4" aria-hidden="true" />
      </button>

      <button
        type="button"
        onClick={() => onDelete(link)}
        aria-label={`Delete ${displayUrl}`}
        className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-zinc-200 bg-white text-zinc-600 transition-colors hover:border-red-200 hover:bg-red-50 hover:text-red-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 shrink-0 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:border-red-900/60 dark:hover:bg-red-950/50 dark:hover:text-red-400"
      >
        <Trash2 className="h-4 w-4" aria-hidden="true" />
      </button>
    </div>
  );
}
