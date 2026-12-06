import React, { useState, useEffect } from 'react';
import { X, Film, Check, Sparkles, Music, Video, RefreshCw, AlertCircle } from 'lucide-react';
import { api } from '../services/api';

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
  isDark = false,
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
    setDemuxStatus('Probing stream metadata and available qualities...');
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
            ? `Verified available qualities (max ${res.maxQualityLabel}). Select quality (High → Low) below.`
            : 'Stream verified. Ready for download.'
        );
      } else {
        setQualities(DEFAULT_FALLBACK_QUALITIES);
        setSelectedQuality('best');
        setDemuxStatus('No multi-bitrate variants advertised; Best Available stream mode selected.');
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
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-sm p-4">
      <div className={`w-full max-w-xl rounded-card border shadow-genesis-modal overflow-hidden animate-in fade-in zoom-in-95 duration-150 ${
        isDark ? 'bg-gray-900 border-gray-800 text-gray-100' : 'bg-white border-genesis-border text-genesis-text-primary'
      }`}>
        {/* Header */}
        <div className={`flex items-center justify-between px-6 py-4 border-b ${
          isDark ? 'border-gray-800 bg-gray-950' : 'border-genesis-border bg-genesis-background'
        }`}>
          <div className="flex items-center gap-2.5">
            <div className={`h-8 w-8 rounded-btn border flex items-center justify-center text-genesis-primary ${
              isDark ? 'bg-indigo-950/60 border-indigo-800' : 'bg-indigo-50 border-indigo-200'
            }`}>
              <Film className="h-4 w-4" />
            </div>
            <div>
              <h2 className={`font-display font-bold text-base ${isDark ? 'text-gray-100' : 'text-genesis-text-primary'}`}>
                HLS / DASH & Video Stream Demuxer
              </h2>
              <p className={`text-xs ${isDark ? 'text-gray-400' : 'text-genesis-text-secondary'}`}>
                Probe genuine available resolutions (High → Low) and mux via FFmpeg.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className={`p-1 rounded-btn transition-all ${
              isDark ? 'text-gray-400 hover:text-gray-200 hover:bg-gray-800' : 'text-genesis-text-secondary hover:text-genesis-text-primary hover:bg-genesis-muted'
            }`}
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Body */}
        <div className="p-6 space-y-5">
          {/* Stream URL Input */}
          <div className="space-y-1.5">
            <label className={`text-xs font-semibold uppercase tracking-wider ${isDark ? 'text-gray-400' : 'text-genesis-text-secondary'}`}>
              Stream Manifest or Video URL
            </label>
            <div className="flex gap-2">
              <input
                type="url"
                value={streamUrl}
                onChange={(e) => setStreamUrl(e.target.value)}
                placeholder="https://example.com/live/master.m3u8 or YouTube URL"
                className={`flex-1 px-3 py-2 text-xs font-mono rounded-btn border outline-none transition-all ${
                  isDark
                    ? 'border-gray-700 bg-gray-950 text-gray-100 focus:border-genesis-primary'
                    : 'border-genesis-border bg-genesis-background focus:bg-white focus:border-genesis-primary'
                }`}
              />
              <button
                type="button"
                onClick={handleProbe}
                disabled={isProbing || !streamUrl.trim()}
                className={`px-3 py-2 text-xs font-medium rounded-btn border transition-all flex items-center gap-1.5 disabled:opacity-50 ${
                  isDark ? 'border-gray-700 bg-gray-800 hover:bg-gray-700 text-gray-100' : 'border-genesis-border hover:bg-genesis-muted'
                }`}
              >
                <RefreshCw className={`h-3.5 w-3.5 ${isProbing ? 'animate-spin' : ''}`} />
                <span>{isProbing ? 'Probing...' : 'Probe'}</span>
              </button>
            </div>
          </div>

          {probeError && (
            <div className={`p-3 rounded-panel border text-xs flex items-start gap-2 ${
              isDark ? 'bg-red-950/50 border-red-900 text-red-200' : 'bg-red-50 border-red-200 text-red-700'
            }`}>
              <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
              <span>{probeError}</span>
            </div>
          )}

          {/* Quality Selector */}
          <div className="space-y-2">
            <label className={`text-xs font-semibold uppercase tracking-wider flex items-center justify-between ${
              isDark ? 'text-gray-400' : 'text-genesis-text-secondary'
            }`}>
              <span>Available Stream Qualities (High → Low)</span>
              <span className="font-normal font-mono text-[11px] text-genesis-primary">
                {probedTitle ? probedTitle.slice(0, 32) : 'Adaptive'}
              </span>
            </label>
            <div className="grid grid-cols-2 gap-2.5 max-h-56 overflow-y-auto pr-1">
              {qualities.map((q) => {
                const isSelected = selectedQuality === q.value;
                return (
                  <div
                    key={q.value}
                    onClick={() => setSelectedQuality(q.value)}
                    className={`p-3 rounded-panel border cursor-pointer transition-all flex items-start justify-between select-none ${
                      isSelected
                        ? isDark
                          ? 'border-genesis-primary bg-indigo-950/40 shadow-sm'
                          : 'border-genesis-primary bg-indigo-50/40 shadow-sm'
                        : isDark
                        ? 'border-gray-800 bg-gray-950 hover:border-gray-700'
                        : 'border-genesis-border bg-white hover:border-gray-300'
                    }`}
                  >
                    <div className="space-y-0.5 min-w-0">
                      <div className="flex items-center gap-2">
                        <span className={isSelected ? 'text-genesis-primary' : isDark ? 'text-gray-400' : 'text-genesis-text-secondary'}>
                          {q.isAudio ? <Music className="h-4 w-4" /> : <Video className="h-4 w-4" />}
                        </span>
                        <span className={`font-semibold text-xs truncate ${isDark ? 'text-gray-100' : 'text-genesis-text-primary'}`}>
                          {q.label}
                        </span>
                      </div>
                      <div className={`flex items-center gap-2 text-[11px] font-mono pl-6 ${isDark ? 'text-gray-400' : 'text-genesis-text-secondary'}`}>
                        <span>{q.badge}</span>
                        {q.bandwidth ? (
                          <>
                            <span>•</span>
                            <span>{(q.bandwidth / 1000000).toFixed(1)} Mbps</span>
                          </>
                        ) : null}
                      </div>
                    </div>
                    {isSelected && (
                      <span className="h-4 w-4 rounded-full bg-genesis-primary text-white flex items-center justify-center text-[10px] shrink-0">
                        <Check className="h-3 w-3 stroke-[3]" />
                      </span>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          {/* Real-time Demux Status Indicator */}
          <div className={`p-3 rounded-panel border space-y-1.5 font-mono text-xs ${
            isDark ? 'bg-gray-950 border-gray-800' : 'bg-genesis-muted border-genesis-border'
          }`}>
            <div className={`flex items-center justify-between text-[11px] font-semibold ${
              isDark ? 'text-gray-300' : 'text-genesis-text-secondary'
            }`}>
              <span className="flex items-center gap-1.5">
                <Sparkles className="h-3.5 w-3.5 text-genesis-primary" />
                FFmpeg Demuxer Pipeline
              </span>
              <span className="text-genesis-primary font-bold">{isProbing ? 'PROBING' : 'READY'}</span>
            </div>
            <p className={`text-[11px] leading-relaxed ${isDark ? 'text-gray-400' : 'text-genesis-text-secondary'}`}>
              {demuxStatus || 'Click Probe to verify available formats before downloading, or start directly with Best Available quality.'}
            </p>
          </div>
        </div>

        {/* Footer with Single Primary Action */}
        <div className={`flex items-center justify-end gap-3 px-6 py-4 border-t ${
          isDark ? 'border-gray-800 bg-gray-950' : 'border-genesis-border bg-genesis-background'
        }`}>
          <button
            type="button"
            onClick={onClose}
            className={`px-4 py-2 text-xs font-medium rounded-btn border transition-all ${
              isDark
                ? 'border-gray-700 bg-gray-800 text-gray-300 hover:bg-gray-700'
                : 'border-genesis-border bg-white text-genesis-text-secondary hover:text-genesis-text-primary hover:bg-genesis-muted'
            }`}
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={handleStart}
            disabled={!streamUrl.trim() || isProbing}
            className="px-5 py-2 text-xs font-medium text-white bg-genesis-primary hover:bg-genesis-primary-hover rounded-btn shadow-sm hover:shadow-genesis-hover transition-all hover:-translate-y-[2px] disabled:opacity-50"
          >
            Start Accelerated Demux
          </button>
        </div>
      </div>
    </div>
  );
};
