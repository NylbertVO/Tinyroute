import { useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';
import { Check, Copy, Download, QrCode, X } from 'lucide-react';
import type { ShortLink } from '../types/link';
import { useLinks } from '../context/LinksContext';
import { copyTextToClipboard } from '../utils/clipboard';
import { getDisplayShortUrl, getFullShortUrl } from '../utils/urlUtils';

interface QrCodePreviewProps {
  shortCode: string;
  compact?: boolean;
}

export function QrCodePreview({ shortCode, compact = false }: QrCodePreviewProps) {
  const { showToast } = useLinks();
  const [pngDataUrl, setPngDataUrl] = useState<string>('');
  const [svgMarkup, setSvgMarkup] = useState<string>('');
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const fullUrl = getFullShortUrl(shortCode);
  const displayUrl = getDisplayShortUrl(shortCode);

  useEffect(() => {
    let active = true;

    Promise.all([
      QRCode.toDataURL(fullUrl, {
        width: 1024,
        margin: 2,
        errorCorrectionLevel: 'M',
        color: {
          dark: '#09090b',
          light: '#ffffff',
        },
      }),
      QRCode.toString(fullUrl, {
        type: 'svg',
        margin: 2,
        errorCorrectionLevel: 'M',
        color: {
          dark: '#09090b',
          light: '#ffffff',
        },
      }),
    ])
      .then(([png, svg]) => {
        if (!active) return;
        setPngDataUrl(png);
        setSvgMarkup(svg);
      })
      .catch((err) => {
        console.error('QR generation failed:', err);
      });

    return () => {
      active = false;
    };
  }, [fullUrl]);

  const handleDownloadPng = () => {
    if (!pngDataUrl) return;
    const anchor = document.createElement('a');
    anchor.href = pngDataUrl;
    anchor.download = `tinyroute-${shortCode}.png`;
    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);
    showToast(`Downloaded PNG QR code for /r/${shortCode}`, 'success');
  };

  const handleDownloadSvg = () => {
    if (!svgMarkup) return;
    const blob = new Blob([svgMarkup], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `tinyroute-${shortCode}.svg`;
    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast(`Downloaded SVG QR code for /r/${shortCode}`, 'success');
  };

  const handleCopyUrl = async () => {
    const ok = await copyTextToClipboard(fullUrl);
    if (ok) {
      setCopied(true);
      showToast(`Copied ${displayUrl}`, 'success');
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => setCopied(false), 1800);
    }
  };

  return (
    <div className="flex flex-col items-center">
      <div
        className={`flex items-center justify-center rounded-xl border border-zinc-200 bg-white p-3 dark:border-zinc-800 ${
          compact ? 'h-44 w-44' : 'h-56 w-56'
        }`}
      >
        {pngDataUrl ? (
          <img
            src={pngDataUrl}
            alt={`QR code for ${fullUrl}`}
            className="h-full w-full object-contain"
          />
        ) : (
          <div className="flex flex-col items-center gap-2 text-zinc-400">
            <QrCode className="h-8 w-8 animate-pulse" aria-hidden="true" />
            <span className="text-xs">Generating QR...</span>
          </div>
        )}
      </div>

      <p className="mt-3 max-w-full truncate font-mono text-xs text-zinc-600 dark:text-zinc-400">
        {fullUrl}
      </p>

      <div className="mt-4 flex w-full flex-wrap items-center justify-center gap-2">
        <button
          type="button"
          onClick={handleDownloadPng}
          disabled={!pngDataUrl}
          className="inline-flex h-10 flex-1 items-center justify-center gap-1.5 rounded-lg bg-blue-600 px-3.5 text-sm font-medium text-white transition-colors hover:bg-blue-700 disabled:opacity-50 whitespace-nowrap shrink-0"
        >
          <Download className="h-4 w-4" aria-hidden="true" />
          <span>Download PNG</span>
        </button>
        <button
          type="button"
          onClick={handleDownloadSvg}
          disabled={!svgMarkup}
          className="inline-flex h-10 items-center justify-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-3.5 text-sm font-medium text-zinc-700 transition-colors hover:bg-zinc-50 disabled:opacity-50 whitespace-nowrap shrink-0 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
        >
          <Download className="h-4 w-4" aria-hidden="true" />
          <span>SVG</span>
        </button>
        <button
          type="button"
          onClick={handleCopyUrl}
          aria-label={`Copy short URL ${displayUrl}`}
          className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-zinc-200 bg-white text-zinc-700 transition-colors hover:bg-zinc-50 shrink-0 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
        >
          {copied ? (
            <Check className="h-4 w-4 text-blue-600 dark:text-blue-400" aria-hidden="true" />
          ) : (
            <Copy className="h-4 w-4" aria-hidden="true" />
          )}
        </button>
      </div>
    </div>
  );
}

interface QrCodeModalProps {
  link: ShortLink | null;
  onClose: () => void;
}

export function QrCodeModal({ link, onClose }: QrCodeModalProps) {
  useEffect(() => {
    if (!link) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [link, onClose]);

  if (!link) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-zinc-950/50 p-4 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="qr-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-sm rounded-2xl border border-zinc-200 bg-white p-6 shadow-xl dark:border-zinc-800 dark:bg-zinc-900">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2
              id="qr-modal-title"
              className="text-base font-semibold text-zinc-950 dark:text-zinc-50"
            >
              QR code
            </h2>
            <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
              Scan or download for print and digital sharing.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close QR code dialog"
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-zinc-400 transition-colors hover:bg-zinc-100 hover:text-zinc-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="mt-5">
          <QrCodePreview shortCode={link.shortCode} />
        </div>
      </div>
    </div>
  );
}
