import React, { useState, useEffect, useRef } from 'react';
import { Download, X } from 'lucide-react';
import { api } from '@/services/api';
import { Button } from '@/components/ui/button';

interface ClipboardPromptProps {
  enabled: boolean;
  onStartDownload: (url: string) => void;
  isDark?: boolean;
}

export const ClipboardPrompt: React.FC<ClipboardPromptProps> = ({
  enabled,
  onStartDownload,
}) => {
  const [detectedUrl, setDetectedUrl] = useState<string | null>(null);
  const lastCopiedRef = useRef<string>('');

  useEffect(() => {
    if (!enabled) {
      setDetectedUrl(null);
      return;
    }

    let cancelled = false;
    const checkClipboard = async () => {
      if (cancelled || !enabled) return;
      try {
        const text = await api.readClipboardText();
        if (
          text &&
          text !== lastCopiedRef.current &&
          (text.startsWith('http://') || text.startsWith('https://'))
        ) {
          const clean = text.toLowerCase().split('?')[0];
          const isDownloadable =
            clean.endsWith('.zip') || clean.endsWith('.rar') || clean.endsWith('.7z') ||
            clean.endsWith('.mp4') || clean.endsWith('.mkv') || clean.endsWith('.iso') ||
            clean.endsWith('.exe') || clean.endsWith('.msi') || clean.endsWith('.pdf') ||
            clean.endsWith('.m3u8') || clean.endsWith('.mpd') ||
            text.includes('youtube.com/watch') || text.includes('youtube.com/shorts/') ||
            text.includes('youtube.com/live/') || text.includes('youtu.be/');

          if (isDownloadable && !cancelled) {
            lastCopiedRef.current = text;
            setDetectedUrl(text);
          }
        }
      } catch {}
    };

    const interval = setInterval(checkClipboard, 2500);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [enabled]);

  if (!enabled || !detectedUrl) return null;

  return (
    <div className="fixed bottom-4 right-4 z-40 max-w-sm w-full rounded-lg border border-border bg-card p-3.5 shadow-md">
      <div className="flex items-start justify-between gap-2.5">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="h-7 w-7 rounded-md bg-primary/15 border border-primary/30 text-primary flex items-center justify-center shrink-0">
            <Download className="h-3.5 w-3.5 stroke-[1.5]" />
          </div>
          <div className="min-w-0">
            <h4 className="font-semibold text-xs tracking-tight text-foreground">
              Clipboard URL Detected
            </h4>
            <p className="font-mono text-[10px] text-muted-foreground truncate max-w-[230px]" title={detectedUrl}>
              {detectedUrl}
            </p>
          </div>
        </div>

        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          onClick={() => setDetectedUrl(null)}
          aria-label="Dismiss clipboard prompt"
        >
          <X className="h-3.5 w-3.5 stroke-[1.5]" />
        </Button>
      </div>

      <div className="flex justify-end gap-2 mt-3 pt-2.5 border-t border-border">
        <Button type="button" variant="ghost" size="xs" onClick={() => setDetectedUrl(null)}>
          Dismiss
        </Button>
        <Button
          type="button"
          size="xs"
          onClick={() => {
            onStartDownload(detectedUrl);
            setDetectedUrl(null);
          }}
        >
          Download Now
        </Button>
      </div>
    </div>
  );
};
