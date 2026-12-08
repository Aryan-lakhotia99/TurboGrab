import React, { useState, useEffect } from 'react';
import { Check, Music, Video, RefreshCw, AlertCircle } from 'lucide-react';
import { api } from '@/services/api';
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

interface MediaSnifferModalProps {
  isOpen: boolean;
  onClose: () => void;
  onStartStreamDownload: (url: string, quality: string, title?: string) => void;
  isDark?: boolean;
}

interface ProbedQualityOption {
  value: string;
  height: number;
  badge: string;
  label: string;
  isAudio?: boolean;
  bandwidth?: number;
}

const DEFAULT_FALLBACK_QUALITIES: ProbedQualityOption[] = [
  { value: 'best', height: 0, badge: 'AUTO', label: 'Best Available Quality', isAudio: false },
  { value: 'audio', height: 0, badge: 'MP3', label: 'Audio Track Only (.mp3)', isAudio: true },
];

export const MediaSnifferModal: React.FC<MediaSnifferModalProps> = ({
  isOpen,
  onClose,
  onStartStreamDownload,
}) => {
  const [streamUrl, setStreamUrl] = useState('');
  const [qualities, setQualities] = useState<ProbedQualityOption[]>(DEFAULT_FALLBACK_QUALITIES);
  const [selectedQuality, setSelectedQuality] = useState('best');
  const [probedTitle, setProbedTitle] = useState<string>('');
  const [isProbing, setIsProbing] = useState(false);
  const [demuxStatus, setDemuxStatus] = useState<string | null>(null);
  const [probeError, setProbeError] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) {
      setStreamUrl('');
      setQualities(DEFAULT_FALLBACK_QUALITIES);
      setSelectedQuality('best');
      setProbedTitle('');
      setIsProbing(false);
      setDemuxStatus(null);
      setProbeError(null);
    }
  }, [isOpen]);

  if (!isOpen) return null;

  const handleProbe = async () => {
    const target = streamUrl.trim();
    if (!target) return;
    setProbeError(null);
    setIsProbing(true);
    setDemuxStatus('Probing stream manifest and available variants...');
    try {
      const res = await api.probeMedia(target);
      if (!res || !res.success) {
        setProbeError(res?.error || 'Stream probing is unsupported for this URL.');
        setDemuxStatus(null);
        setQualities(DEFAULT_FALLBACK_QUALITIES);
        setSelectedQuality('best');
        return;
      }

      if (res.title) setProbedTitle(res.title);

      if (Array.isArray(res.formats) && res.formats.length > 0) {
        setQualities(res.formats);
        setSelectedQuality(res.formats[0].value);
        setDemuxStatus(
          res.maxQualityLabel
            ? `Verified streams up to ${res.maxQualityLabel}. Select a target variant below.`
            : 'Stream verified. Ready to mux.'
        );
      } else {
        setQualities(DEFAULT_FALLBACK_QUALITIES);
        setSelectedQuality('best');
        setDemuxStatus('Single stream playlist detected.');
      }
    } catch (err) {
      setProbeError(err instanceof Error ? err.message : 'Failed to probe media URL');
      setDemuxStatus(null);
      setQualities(DEFAULT_FALLBACK_QUALITIES);
      setSelectedQuality('best');
    } finally {
      setIsProbing(false);
    }
  };

  const handleStart = () => {
    const trimmed = streamUrl.trim();
    if (!trimmed) return;
    onStartStreamDownload(trimmed, selectedQuality, probedTitle || undefined);
    onClose();
  };

  return (
    <Dialog open={isOpen} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>HLS / DASH Stream Demuxer</DialogTitle>
          <DialogDescription>
            Probe manifest variants (High → Low) and mux audio/video via FFmpeg.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="space-y-1.5">
            <label className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
              Manifest or Video URL
            </label>
            <div className="flex gap-2">
              <Input
                type="url"
                value={streamUrl}
                onChange={(e) => setStreamUrl(e.target.value)}
                placeholder="https://example.com/live/master.m3u8"
                className="font-mono flex-1"
              />
              <Button
                type="button"
                variant="outline"
                onClick={handleProbe}
                disabled={isProbing || !streamUrl.trim()}
              >
                <RefreshCw className={`h-3.5 w-3.5 ${isProbing ? 'animate-spin' : ''}`} />
                <span>{isProbing ? 'Probing...' : 'Probe'}</span>
              </Button>
            </div>
          </div>

          {probeError && (
            <div className="p-2.5 rounded-md border border-red-500/30 bg-red-500/10 text-red-400 text-xs flex items-start gap-2">
              <AlertCircle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
              <span>{probeError}</span>
            </div>
          )}

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
                Available Qualities
              </span>
              {probedTitle && (
                <span className="font-mono text-[11px] text-primary truncate max-w-[220px]">
                  {probedTitle}
                </span>
              )}
            </div>

            <div className="grid grid-cols-2 gap-2 max-h-52 overflow-y-auto pr-1">
              {qualities.map((q) => {
                const isSelected = selectedQuality === q.value;
                return (
                  <div
                    key={q.value}
                    onClick={() => setSelectedQuality(q.value)}
                    className={`p-2.5 rounded-md border cursor-pointer transition-colors flex items-start justify-between select-none ${
                      isSelected
                        ? 'border-primary bg-primary/10'
                        : 'border-border bg-background hover:bg-muted/50'
                    }`}
                  >
                    <div className="space-y-1 min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className={isSelected ? 'text-primary' : 'text-muted-foreground'}>
                          {q.isAudio ? <Music className="h-3.5 w-3.5" /> : <Video className="h-3.5 w-3.5" />}
                        </span>
                        <span className="font-medium text-xs truncate text-foreground">
                          {q.label}
                        </span>
                      </div>
                      <div className="flex items-center gap-1.5 text-[10px] font-mono tabular-nums text-muted-foreground pl-5">
                        <Badge variant="secondary" className="text-[9px] px-1 py-0 h-4">
                          {q.badge}
                        </Badge>
                        {q.bandwidth ? (
                          <span>{(q.bandwidth / 1000000).toFixed(1)} Mbps</span>
                        ) : null}
                      </div>
                    </div>
                    {isSelected && <Check className="h-3.5 w-3.5 text-primary shrink-0 mt-0.5" />}
                  </div>
                );
              })}
            </div>
          </div>

          <div className="p-2.5 rounded-md border border-border bg-background flex items-center justify-between gap-2 text-[11px] font-mono text-muted-foreground">
            <span className="truncate">
              {demuxStatus || 'Probe a manifest URL or start immediately with Best quality.'}
            </span>
            <Badge variant={isProbing ? 'default' : 'secondary'} className="shrink-0">
              {isProbing ? 'PROBING' : 'READY'}
            </Badge>
          </div>
        </div>

        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="button"
            onClick={handleStart}
            disabled={!streamUrl.trim() || isProbing}
          >
            Start Accelerated Demux
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
