import React, { useState, useEffect } from 'react';
import {
  ChevronDown,
  ChevronUp,
  FolderOpen,
  AlertCircle,
  ClipboardPaste,
  RefreshCw,
} from 'lucide-react';
import { api, StartDownloadParams } from '@/services/api';
import { getExtension } from '@/lib/format';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Switch } from '@/components/ui/switch';

interface NewDownloadModalProps {
  isOpen: boolean;
  initialUrl?: string;
  initialFilename?: string;
  initialFolder?: string;
  initialCookies?: string;
  initialReferrer?: string;
  initialUserAgent?: string;
  initialAuthorization?: string;
  initialIsStream?: boolean;
  initialQuality?: string;
  initialFormats?: StreamOption[];
  initialMaxQualityLabel?: string;
  onClose: () => void;
  onStartDownload: (params: StartDownloadParams) => Promise<void> | void;
  isDark?: boolean;
}

interface StreamOption {
  value: string;
  height?: number;
  badge: string;
  label: string;
  isAudio?: boolean;
  type?: 'video' | 'audio';
  formatSelector?: string;
  sizeLabel?: string;
  fps?: number;
  isMax?: boolean;
}

function isProbeableMediaUrl(rawUrl: string): boolean {
  const val = (rawUrl || '').trim();
  if (!val) return false;
  try {
    const u = new URL(val);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    const lower = val.toLowerCase();
    if (lower.includes('.m3u8') || lower.includes('.mpd')) return true;
    const host = u.hostname.toLowerCase();
    const p = u.pathname.toLowerCase();
    if (host === 'youtu.be') return p.length > 1;
    if (host === 'youtube.com' || host.endsWith('.youtube.com')) {
      return p.startsWith('/watch') || p.startsWith('/shorts/') || p.startsWith('/live/') || p.startsWith('/embed/');
    }
    return (
      host.includes('vimeo.com') ||
      host.includes('twitch.tv') ||
      host.includes('dailymotion.com') ||
      host.includes('tiktok.com') ||
      host.includes('instagram.com') ||
      host.includes('twitter.com') ||
      host.includes('x.com') ||
      host.includes('reddit.com') ||
      host.includes('facebook.com') ||
      host.includes('bilibili.com') ||
      host.includes('kick.com') ||
      host.includes('rumble.com') ||
      host.includes('soundcloud.com')
    );
  } catch {
    return false;
  }
}

function detectMimeLabel(rawUrl: string, filename: string, isStream: boolean): string {
  const lower = (rawUrl || '').toLowerCase();
  if (lower.includes('.m3u8')) return 'application/vnd.apple.mpegurl';
  if (lower.includes('.mpd')) return 'application/dash+xml';
  if (lower.includes('youtube.com') || lower.includes('youtu.be')) return 'video/stream';
  if (api.isTelegramUrl(rawUrl) || lower.endsWith('.json')) return 'telegram/media';
  if (isStream) return 'stream/video';
  const ext = getExtension(filename || rawUrl);
  if (!ext) return 'application/octet-stream';
  const map: Record<string, string> = {
    mp4: 'video/mp4',
    mkv: 'video/x-matroska',
    webm: 'video/webm',
    mp3: 'audio/mpeg',
    m4a: 'audio/mp4',
    zip: 'application/zip',
    rar: 'application/vnd.rar',
    '7z': 'application/x-7z-compressed',
    pdf: 'application/pdf',
    exe: 'application/vnd.microsoft.portable-executable',
    msi: 'application/x-msi',
    iso: 'application/x-iso9660-image',
  };
  return map[ext] || `.${ext}`;
}

export const NewDownloadModal: React.FC<NewDownloadModalProps> = ({
  isOpen,
  initialUrl,
  initialFilename,
  initialFolder,
  initialCookies,
  initialReferrer,
  initialUserAgent,
  initialAuthorization,
  initialIsStream,
  initialQuality,
  initialFormats,
  initialMaxQualityLabel,
  onClose,
  onStartDownload,
}) => {
  const [url, setUrl] = useState(initialUrl || '');
  const [filename, setFilename] = useState(initialFilename || '');
  const [destinationFolder, setDestinationFolder] = useState(initialFolder || '');
  const [isStream, setIsStream] = useState(false);
  const [quality, setQuality] = useState(initialQuality || '');
  const [streamFormats, setStreamFormats] = useState<StreamOption[]>([]);
  const [probedMaxLabel, setProbedMaxLabel] = useState('');
  const [isProbing, setIsProbing] = useState(false);
  const probeSeqRef = React.useRef(0);
  const probedUrlRef = React.useRef('');
  const [connections, setConnections] = useState(16);
  const [mode, setMode] = useState<'normal' | 'high_speed' | 'smart'>('smart');
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [cookies, setCookies] = useState('');
  const [referrer, setReferrer] = useState('');
  const [userAgent, setUserAgent] = useState('');
  const [authorization, setAuthorization] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const resetFields = () => {
    probeSeqRef.current += 1;
    probedUrlRef.current = '';
    setUrl('');
    setFilename('');
    setDestinationFolder('');
    setIsStream(false);
    setQuality('');
    setStreamFormats([]);
    setProbedMaxLabel('');
    setIsProbing(false);
    setConnections(16);
    setMode('smart');
    setShowAdvanced(false);
    setCookies('');
    setReferrer('');
    setUserAgent('');
    setAuthorization('');
    setError(null);
    setIsSubmitting(false);
  };

  useEffect(() => {
    if (!isOpen) {
      resetFields();
      return;
    }

    let active = true;
    const nextUrl = initialUrl || '';
    let derivedFilename = initialFilename || '';
    if (!derivedFilename && nextUrl) {
      try {
        const parsed = new URL(nextUrl);
        const base = parsed.pathname.split('/').filter(Boolean).pop();
        if (base && base.includes('.')) {
          derivedFilename = decodeURIComponent(base);
        }
      } catch {}
    }

    const detectedStream = Boolean(
      initialIsStream ||
        isProbeableMediaUrl(nextUrl) ||
        (nextUrl && (nextUrl.includes('.m3u8') || nextUrl.includes('.mpd')))
    );

    const hasInitialFormats = Array.isArray(initialFormats) && initialFormats.length > 0;
    const syncedFormats = hasInitialFormats ? initialFormats : [];
    const topSynced = syncedFormats.find((f) => !f.isAudio) || syncedFormats[0];
    const syncedMax = initialMaxQualityLabel || (topSynced ? (topSynced.label || topSynced.badge) : '');
    const syncedQuality =
      hasInitialFormats && (!initialQuality || initialQuality === 'best')
        ? syncedFormats[0].value
        : (initialQuality || '');

    setUrl(nextUrl);
    setFilename(derivedFilename);
    setDestinationFolder(initialFolder || '');
    setCookies(initialCookies || '');
    setReferrer(initialReferrer || '');
    setUserAgent(initialUserAgent || '');
    setAuthorization(initialAuthorization || '');
    setQuality(syncedQuality);
    setStreamFormats(syncedFormats);
    setProbedMaxLabel(syncedMax);
    probedUrlRef.current = hasInitialFormats ? nextUrl.trim() : '';
    setIsStream(detectedStream || hasInitialFormats);
    setShowAdvanced(
      Boolean(initialCookies || initialReferrer || initialUserAgent || initialAuthorization)
    );
    setError(null);
    setIsSubmitting(false);

    api
      .getAllSettings()
      .then((s) => {
        if (!active) return;
        if (!initialFolder && s.default_download_folder) {
          setDestinationFolder((prev) => prev || s.default_download_folder);
        }
        if (s.max_connections_per_task) {
          const parsedConns = parseInt(s.max_connections_per_task, 10);
          if (Number.isFinite(parsedConns) && parsedConns >= 1 && parsedConns <= 32) {
            setConnections(parsedConns);
          }
        }
        if (s.download_mode === 'normal' || s.download_mode === 'high_speed' || s.download_mode === 'smart') {
          setMode(s.download_mode);
        }
      })
      .catch(() => {});

    return () => {
      active = false;
    };
  }, [
    isOpen,
    initialUrl,
    initialFilename,
    initialFolder,
    initialCookies,
    initialReferrer,
    initialUserAgent,
    initialAuthorization,
    initialIsStream,
    initialQuality,
    initialFormats,
    initialMaxQualityLabel,
  ]);

  const runProbe = async (targetUrl: string, showMissingError = false) => {
    const target = targetUrl.trim();
    if (!target) return;
    const seq = ++probeSeqRef.current;
    probedUrlRef.current = target;
    setIsProbing(true);
    if (showMissingError) setError(null);
    try {
      const res = await api.probeMedia(target);
      if (seq !== probeSeqRef.current) return;
      if (res && res.success && Array.isArray(res.formats) && res.formats.length > 0) {
        setStreamFormats(res.formats);
        const maxLabel = res.maxQualityLabel || res.formats[0]?.label || res.formats[0]?.badge || '';
        setProbedMaxLabel(maxLabel);
        setQuality((prev) => {
          const exists = prev && res.formats!.some((f) => f.value === prev);
          if (exists && prev !== 'best') return prev;
          return res.formats![0].value;
        });
        if (res.title) {
          setFilename((prev) => {
            const p = prev.trim();
            if (!p || p === 'watch' || p.startsWith('video_')) {
              return `${res.title}.mp4`;
            }
            return prev;
          });
        }
      } else if (showMissingError) {
        setError(res?.error || 'No selectable stream variants found.');
      }
    } catch (err) {
      if (seq !== probeSeqRef.current) return;
      if (showMissingError) {
        setError(err instanceof Error ? err.message : 'Stream probe failed.');
      }
    } finally {
      if (seq === probeSeqRef.current) {
        setIsProbing(false);
      }
    }
  };

  useEffect(() => {
    if (!isOpen) return;
    const trimmed = url.trim();
    if (!trimmed || !isProbeableMediaUrl(trimmed)) {
      if (probedUrlRef.current && probedUrlRef.current !== trimmed) {
        probedUrlRef.current = '';
        setStreamFormats([]);
        setProbedMaxLabel('');
      }
      return;
    }
    if (probedUrlRef.current === trimmed) return;

    const delayMs = trimmed === (initialUrl || '').trim() ? 0 : 350;
    const timer = setTimeout(() => {
      runProbe(trimmed, false);
    }, delayMs);

    return () => clearTimeout(timer);
  }, [isOpen, url, initialUrl]);

  if (!isOpen) return null;

  const handleClose = () => {
    resetFields();
    onClose();
  };

  const applyUrlChange = (val: string) => {
    setUrl(val);
    if (error) setError(null);
    const trimmed = val.trim();
    if (probedUrlRef.current && probedUrlRef.current !== trimmed) {
      probedUrlRef.current = '';
      setStreamFormats([]);
      setProbedMaxLabel('');
      setQuality('');
    }
    const streamLike =
      isProbeableMediaUrl(trimmed) ||
      val.includes('.m3u8') ||
      val.includes('.mpd') ||
      val.includes('youtube.com') ||
      val.includes('youtu.be');
    setIsStream(streamLike);
    if (!filename.trim() && val) {
      try {
        const parsed = new URL(trimmed);
        const base = parsed.pathname.split('/').filter(Boolean).pop();
        if (base && base.includes('.')) {
          setFilename(decodeURIComponent(base));
        }
      } catch {}
    }
  };

  const handlePasteFromClipboard = async () => {
    try {
      const text = await api.readClipboardText();
      const trimmed = (text || '').trim();
      const isSupported =
        trimmed.startsWith('http://') ||
        trimmed.startsWith('https://') ||
        api.isTelegramUrl(trimmed) ||
        trimmed.toLowerCase().endsWith('.json');
      if (isSupported) {
        applyUrlChange(trimmed);
      } else {
        setError('Clipboard does not contain a valid HTTP/HTTPS, Telegram, or export JSON path.');
      }
    } catch {
      setError('Unable to read system clipboard.');
    }
  };

  const handleProbeStream = async () => {
    await runProbe(url, true);
  };

  const handleBrowseFolder = async () => {
    try {
      const chosen = await api.selectDirectory(destinationFolder || undefined);
      if (chosen) {
        setDestinationFolder(chosen);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to select destination folder.');
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedUrl = url.trim();
    if (!trimmedUrl) {
      setError('Please enter a download URL.');
      return;
    }

    const isTelegramTarget = api.isTelegramUrl(trimmedUrl);
    const isJsonTarget = trimmedUrl.toLowerCase().endsWith('.json') && !/^https?:\/\//i.test(trimmedUrl);
    if (!isTelegramTarget && !isJsonTarget) {
      try {
        const parsed = new URL(trimmedUrl);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
          setError('Only http://, https://, Telegram links (@channel, t.me/...), or .json exports are supported.');
          return;
        }
      } catch {
        setError('Please enter a valid URL (for example https://example.com/file.zip or t.me/channel).');
        return;
      }
    }

    setError(null);
    setIsSubmitting(true);
    try {
      const chosenFormat = streamFormats.find((f) => f.value === quality);
      await onStartDownload({
        url: trimmedUrl,
        filename: filename.trim() || undefined,
        destination_folder: destinationFolder.trim() || undefined,
        cookies: cookies.trim() || undefined,
        referrer: referrer.trim() || undefined,
        user_agent: userAgent.trim() || undefined,
        authorization: authorization.trim() || undefined,
        is_stream: isStream || isProbeableMediaUrl(trimmedUrl) || trimmedUrl.includes('.m3u8') || trimmedUrl.includes('.mpd'),
        connections,
        mode,
        quality: quality || undefined,
        formatSelector: chosenFormat?.formatSelector || undefined,
        type: chosenFormat?.type || (quality === 'audio' ? 'audio' : undefined),
      });

      resetFields();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err) || 'Failed to start download.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const mimeLabel = url.trim() ? detectMimeLabel(url.trim(), filename.trim(), isStream) : null;
  const hasAttachedHeaders = Boolean(cookies || referrer || userAgent || authorization);

  return (
    <Dialog open={isOpen} onOpenChange={(open) => !open && handleClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <div className="flex items-center justify-between pr-6">
            <DialogTitle>New Download</DialogTitle>
            {mimeLabel && (
              <Badge variant="secondary" className="font-mono text-[10px]">
                {mimeLabel}
              </Badge>
            )}
          </div>
          <DialogDescription>
            Configure transfer destination, parallel segments, or stream rendition.
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} noValidate className="space-y-3.5">
          {error && (
            <div className="flex items-start gap-2 p-2.5 rounded-md border border-red-500/30 bg-red-500/10 text-red-400 text-xs">
              <AlertCircle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
              <span className="break-words">{error}</span>
            </div>
          )}

          {/* URL + Paste */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <label className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
                Source URL
              </label>
              <button
                type="button"
                onClick={handlePasteFromClipboard}
                className="inline-flex items-center gap-1 text-[11px] text-primary hover:underline"
              >
                <ClipboardPaste className="h-3 w-3" />
                <span>Paste Clipboard</span>
              </button>
            </div>
            <div className="flex gap-2">
              <Input
                type="url"
                required
                autoFocus
                value={url}
                onChange={(e) => applyUrlChange(e.target.value)}
                placeholder="https://example.com/archive.zip, t.me/channel, or @username"
                className="font-mono flex-1"
              />
              {isStream && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={handleProbeStream}
                  disabled={isProbing || !url.trim()}
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${isProbing ? 'animate-spin' : ''}`} />
                  <span>{isProbing ? 'Probing' : 'Probe'}</span>
                </Button>
              )}
            </div>
          </div>

          {/* Filename & Save Location */}
          <div className="grid grid-cols-1 gap-3">
            <div className="space-y-1.5">
              <label className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
                Filename
              </label>
              <Input
                type="text"
                value={filename}
                onChange={(e) => setFilename(e.target.value)}
                placeholder="Auto-detected from URL or response header"
                className="font-mono"
              />
            </div>

            <div className="space-y-1.5">
              <label className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
                Destination Folder
              </label>
              <div className="flex gap-2">
                <Input
                  type="text"
                  value={destinationFolder}
                  onChange={(e) => setDestinationFolder(e.target.value)}
                  placeholder="Default Downloads folder"
                  className="font-mono flex-1"
                />
                <Button type="button" variant="outline" size="sm" onClick={handleBrowseFolder}>
                  <FolderOpen className="h-3.5 w-3.5 stroke-[1.5]" />
                  <span>Browse</span>
                </Button>
              </div>
            </div>
          </div>

          {/* Stream Rendition Selector (for HLS / DASH / probed video streams) */}
          {(isStream || streamFormats.length > 0) && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <label className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
                  Stream Quality / Variant
                </label>
                {isProbing ? (
                  <span className="font-mono text-[10px] text-primary animate-pulse">
                    Probing qualities...
                  </span>
                ) : probedMaxLabel ? (
                  <Badge variant="secondary" className="font-mono text-[10px]">
                    MAX: {probedMaxLabel}
                  </Badge>
                ) : null}
              </div>
              <select
                value={quality || 'best'}
                onChange={(e) => setQuality(e.target.value)}
                disabled={isProbing && streamFormats.length === 0}
                className="flex h-8 w-full rounded-md border border-input bg-background px-2.5 text-xs text-foreground outline-none focus-visible:border-ring"
              >
                {streamFormats.length > 0 ? (
                  streamFormats.map((f, idx) => {
                    const parts = [
                      f.label || f.badge || f.value,
                      (f.isMax || idx === 0) && !f.isAudio ? 'BEST' : '',
                      !f.isAudio && f.fps && f.fps >= 50 ? `${Math.round(f.fps)}fps` : '',
                      f.sizeLabel || '',
                    ].filter(Boolean);
                    return (
                      <option key={f.value} value={f.value}>
                        {parts.join(' · ')}
                      </option>
                    );
                  })
                ) : isProbing ? (
                  <option value="best">Probing available qualities...</option>
                ) : (
                  <>
                    <option value="best">Best Available Video + Audio</option>
                    <option value="audio">Audio Track Only (.mp3 / .m4a)</option>
                  </>
                )}
              </select>
            </div>
          )}

          {/* Threads & Mode */}
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <label className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
                Connections
              </label>
              <select
                value={connections}
                onChange={(e) => setConnections(Number(e.target.value) || 16)}
                className="flex h-8 w-full rounded-md border border-input bg-background px-2.5 text-xs font-mono tabular-nums text-foreground outline-none focus-visible:border-ring"
              >
                <option value={1}>1 Thread</option>
                <option value={2}>2 Threads</option>
                <option value={4}>4 Threads</option>
                <option value={8}>8 Threads</option>
                <option value={16}>16 Threads</option>
              </select>
            </div>
            <div className="space-y-1.5">
              <label className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
                Engine Mode
              </label>
              <select
                value={mode}
                onChange={(e) => setMode(e.target.value as 'normal' | 'high_speed' | 'smart')}
                className="flex h-8 w-full rounded-md border border-input bg-background px-2.5 text-xs text-foreground outline-none focus-visible:border-ring"
              >
                <option value="smart">Smart Adaptive</option>
                <option value="high_speed">High-Speed Fixed</option>
                <option value="normal">Normal Balanced</option>
              </select>
            </div>
          </div>

          <div className="flex items-center justify-between py-1">
            <span className="text-xs text-muted-foreground">
              Treat as HLS / DASH media stream
            </span>
            <Switch checked={isStream} onCheckedChange={setIsStream} />
          </div>

          {/* Optional Auth / Headers */}
          <div>
            <button
              type="button"
              onClick={() => setShowAdvanced(!showAdvanced)}
              className="flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground transition-colors"
            >
              {showAdvanced ? (
                <ChevronUp className="h-3.5 w-3.5" />
              ) : (
                <ChevronDown className="h-3.5 w-3.5" />
              )}
              <span>HTTP Headers & Cookies</span>
              {hasAttachedHeaders && !showAdvanced && (
                <Badge variant="default" className="text-[9px] px-1 py-0">
                  Attached
                </Badge>
              )}
            </button>

            {showAdvanced && (
              <div className="mt-2.5 space-y-2.5 p-3 rounded-md border border-border bg-background">
                <Input
                  type="text"
                  value={cookies}
                  onChange={(e) => setCookies(e.target.value)}
                  placeholder="Cookie: session_id=..."
                  className="font-mono"
                />
                <Input
                  type="text"
                  value={referrer}
                  onChange={(e) => setReferrer(e.target.value)}
                  placeholder="Referer: https://..."
                  className="font-mono"
                />
                <Input
                  type="text"
                  value={userAgent}
                  onChange={(e) => setUserAgent(e.target.value)}
                  placeholder="User-Agent: Mozilla/5.0 ..."
                  className="font-mono"
                />
                <Input
                  type="text"
                  value={authorization}
                  onChange={(e) => setAuthorization(e.target.value)}
                  placeholder="Authorization: Bearer ..."
                  className="font-mono"
                />
              </div>
            )}
          </div>

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={handleClose}
              disabled={isSubmitting}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={!url.trim() || isSubmitting}>
              {isSubmitting ? 'Starting...' : 'Start Download'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
};
