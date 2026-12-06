import React, { useState, useEffect } from 'react';
import { X, Download, ChevronDown, ChevronUp, FolderOpen, AlertCircle } from 'lucide-react';
import { api, StartDownloadParams } from '../services/api';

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
  onClose: () => void;
  onStartDownload: (params: StartDownloadParams) => Promise<void> | void;
  isDark?: boolean;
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
  onClose,
  onStartDownload,
  isDark = false,
}) => {
  const [url, setUrl] = useState(initialUrl || '');
  const [filename, setFilename] = useState(initialFilename || '');
  const [destinationFolder, setDestinationFolder] = useState(initialFolder || '');
  const [isStream, setIsStream] = useState(false);
  const [quality, setQuality] = useState(initialQuality || '');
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
    setUrl('');
    setFilename('');
    setDestinationFolder('');
    setIsStream(false);
    setQuality('');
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
      } catch (_) {}
    }

    setUrl(nextUrl);
    setFilename(derivedFilename);
    setDestinationFolder(initialFolder || '');
    setCookies(initialCookies || '');
    setReferrer(initialReferrer || '');
    setUserAgent(initialUserAgent || '');
    setAuthorization(initialAuthorization || '');
    setQuality(initialQuality || '');
    setIsStream(
      Boolean(
        initialIsStream ||
          (nextUrl && (nextUrl.includes('.m3u8') || nextUrl.includes('.mpd')))
      )
    );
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
  ]);

  if (!isOpen) return null;

  const handleClose = () => {
    resetFields();
    onClose();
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

    try {
      const parsed = new URL(trimmedUrl);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        setError('Only http:// and https:// URLs are supported.');
        return;
      }
    } catch {
      setError('Please enter a valid URL (for example https://example.com/file.zip).');
      return;
    }

    setError(null);
    setIsSubmitting(true);
    try {
      await onStartDownload({
        url: trimmedUrl,
        filename: filename.trim() || undefined,
        destination_folder: destinationFolder.trim() || undefined,
        cookies: cookies.trim() || undefined,
        referrer: referrer.trim() || undefined,
        user_agent: userAgent.trim() || undefined,
        authorization: authorization.trim() || undefined,
        is_stream: isStream || trimmedUrl.includes('.m3u8') || trimmedUrl.includes('.mpd'),
        connections,
        mode,
        quality: quality || undefined,
      });

      resetFields();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err) || 'Failed to start download.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const hasAttachedHeaders = Boolean(cookies || referrer || userAgent || authorization);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-sm p-4">
      <div className={`w-full max-w-lg rounded-card border shadow-genesis-modal overflow-hidden animate-in fade-in zoom-in-95 duration-150 ${
        isDark ? 'bg-gray-900 border-gray-800 text-gray-100' : 'bg-white border-genesis-border text-genesis-text-primary'
      }`}>
        {/* Header */}
        <div className={`flex items-center justify-between px-6 py-4 border-b ${
          isDark ? 'border-gray-800 bg-gray-950' : 'border-genesis-border bg-genesis-background'
        }`}>
          <div className="flex items-center gap-2.5">
            <div className="h-8 w-8 rounded-btn bg-genesis-primary flex items-center justify-center text-white">
              <Download className="h-4 w-4" />
            </div>
            <div>
              <h2 className={`font-display font-bold text-base ${isDark ? 'text-gray-100' : 'text-genesis-text-primary'}`}>
                Add Accelerated Download
              </h2>
              <p className={`text-xs ${isDark ? 'text-gray-400' : 'text-genesis-text-secondary'}`}>
                Pre-allocated HTTP Range transfer with up to 16 parallel threads.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={handleClose}
            className={`p-1 rounded-btn transition-all ${
              isDark ? 'text-gray-400 hover:text-gray-200 hover:bg-gray-800' : 'text-genesis-text-secondary hover:text-genesis-text-primary hover:bg-genesis-muted'
            }`}
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Form Body */}
        <form onSubmit={handleSubmit}>
          <div className="p-6 space-y-4">
            {error && (
              <div className={`flex items-start gap-2 p-3 rounded-panel border text-xs ${
                isDark ? 'border-red-900 bg-red-950/50 text-red-200' : 'border-red-200 bg-red-50 text-red-700'
              }`}>
                <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
                <span className="break-words">{error}</span>
              </div>
            )}

            {/* URL */}
            <div className="space-y-1.5">
              <label className={`text-xs font-semibold uppercase tracking-wider ${isDark ? 'text-gray-400' : 'text-genesis-text-secondary'}`}>
                Download URL / Link
              </label>
              <input
                type="url"
                required
                autoFocus
                value={url}
                onChange={(e) => {
                  const val = e.target.value;
                  setUrl(val);
                  if (error) setError(null);
                  if (val.includes('.m3u8') || val.includes('.mpd')) {
                    setIsStream(true);
                  }
                }}
                placeholder="https://speed.hetzner.de/10GB.bin"
                className={`w-full px-3 py-2 text-xs font-mono rounded-btn border outline-none transition-all ${
                  isDark
                    ? 'border-gray-700 bg-gray-950 text-gray-100 focus:border-genesis-primary'
                    : 'border-genesis-border bg-genesis-background focus:bg-white focus:border-genesis-primary'
                }`}
              />
            </div>

            {/* Filename override */}
            <div className="space-y-1.5">
              <label className={`text-xs font-semibold uppercase tracking-wider ${isDark ? 'text-gray-400' : 'text-genesis-text-secondary'}`}>
                Filename Override (Optional)
              </label>
              <input
                type="text"
                value={filename}
                onChange={(e) => setFilename(e.target.value)}
                placeholder="e.g. windows-installer-2026.exe"
                className={`w-full px-3 py-2 text-xs font-mono rounded-btn border outline-none transition-all ${
                  isDark
                    ? 'border-gray-700 bg-gray-950 text-gray-100 focus:border-genesis-primary'
                    : 'border-genesis-border bg-genesis-background focus:bg-white focus:border-genesis-primary'
                }`}
              />
            </div>

            {/* Save Location (IDM-style directory picker) */}
            <div className="space-y-1.5">
              <label className={`text-xs font-semibold uppercase tracking-wider flex items-center justify-between ${isDark ? 'text-gray-400' : 'text-genesis-text-secondary'}`}>
                <span>Save To Folder</span>
                <span className="text-[11px] text-genesis-primary font-normal">Custom Location</span>
              </label>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={destinationFolder}
                  onChange={(e) => setDestinationFolder(e.target.value)}
                  placeholder="Default Downloads Folder"
                  className={`flex-1 px-3 py-2 text-xs font-mono rounded-btn border outline-none transition-all ${
                    isDark
                      ? 'border-gray-700 bg-gray-950 text-gray-100 focus:border-genesis-primary'
                      : 'border-genesis-border bg-genesis-background focus:bg-white focus:border-genesis-primary'
                  }`}
                />
                <button
                  type="button"
                  onClick={handleBrowseFolder}
                  className={`px-3 py-2 text-xs font-medium rounded-btn border flex items-center gap-1.5 transition-all shadow-sm shrink-0 ${
                    isDark
                      ? 'border-gray-700 bg-gray-800 hover:bg-gray-700 text-gray-100'
                      : 'border-genesis-border bg-genesis-background hover:bg-genesis-muted text-genesis-text-primary'
                  }`}
                  title="Browse local folder"
                >
                  <FolderOpen className="h-4 w-4 text-genesis-primary" />
                  <span>Browse...</span>
                </button>
              </div>
            </div>

            {/* Parallel Connections & Acceleration Mode */}
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className={`text-[11px] font-semibold uppercase tracking-wider block ${isDark ? 'text-gray-400' : 'text-genesis-text-secondary'}`}>
                  Parallel Connections
                </label>
                <select
                  value={connections}
                  onChange={(e) => setConnections(Number(e.target.value) || 16)}
                  className={`w-full px-2.5 py-1.5 text-xs rounded-btn border outline-none ${
                    isDark
                      ? 'border-gray-700 bg-gray-950 text-gray-100 focus:border-genesis-primary'
                      : 'border-genesis-border bg-genesis-background focus:bg-white focus:border-genesis-primary'
                  }`}
                >
                  <option value={1}>1 Thread (Single Stream)</option>
                  <option value={2}>2 Threads</option>
                  <option value={4}>4 Threads</option>
                  <option value={8}>8 Threads</option>
                  <option value={16}>16 Threads (Maximum)</option>
                </select>
              </div>
              <div className="space-y-1">
                <label className={`text-[11px] font-semibold uppercase tracking-wider block ${isDark ? 'text-gray-400' : 'text-genesis-text-secondary'}`}>
                  Engine Mode
                </label>
                <select
                  value={mode}
                  onChange={(e) => setMode(e.target.value as 'normal' | 'high_speed' | 'smart')}
                  className={`w-full px-2.5 py-1.5 text-xs rounded-btn border outline-none ${
                    isDark
                      ? 'border-gray-700 bg-gray-950 text-gray-100 focus:border-genesis-primary'
                      : 'border-genesis-border bg-genesis-background focus:bg-white focus:border-genesis-primary'
                  }`}
                >
                  <option value="smart">Smart Adaptive</option>
                  <option value="high_speed">High-Speed Fixed</option>
                  <option value="normal">Normal Balanced</option>
                </select>
              </div>
            </div>

            {/* Stream checkbox */}
            <label className={`flex items-center gap-2 cursor-pointer select-none text-xs font-medium ${isDark ? 'text-gray-200' : 'text-genesis-text-primary'}`}>
              <input
                type="checkbox"
                checked={isStream}
                onChange={(e) => setIsStream(e.target.checked)}
                className="h-4 w-4 rounded text-genesis-primary border-genesis-border focus:ring-genesis-primary"
              />
              <span>Treat as HLS / DASH playlist stream (enable demuxer)</span>
            </label>

            {/* Advanced toggle */}
            <div>
              <button
                type="button"
                onClick={() => setShowAdvanced(!showAdvanced)}
                className="flex items-center gap-1.5 text-xs text-genesis-primary hover:underline font-medium"
              >
                <span>{showAdvanced ? 'Hide HTTP Headers & Cookies' : 'Specify Custom HTTP Headers & Cookies'}</span>
                {hasAttachedHeaders && !showAdvanced && (
                  <span className="px-1.5 py-0.5 text-[10px] rounded bg-indigo-50 text-genesis-primary border border-indigo-200">
                    Attached
                  </span>
                )}
                {showAdvanced ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
              </button>

              {showAdvanced && (
                <div className={`mt-3 space-y-3 p-3 rounded-panel border ${
                  isDark ? 'bg-gray-950 border-gray-800' : 'bg-genesis-background border-genesis-border'
                }`}>
                  <div className="space-y-1">
                    <label className={`text-[11px] font-mono font-semibold ${isDark ? 'text-gray-400' : 'text-genesis-text-secondary'}`}>
                      Cookie Header (auth / session)
                    </label>
                    <input
                      type="text"
                      value={cookies}
                      onChange={(e) => setCookies(e.target.value)}
                      placeholder="session_id=abc; token=xyz"
                      className={`w-full px-2.5 py-1.5 text-xs font-mono rounded-btn border ${
                        isDark ? 'border-gray-700 bg-gray-900 text-gray-100' : 'border-genesis-border bg-white'
                      }`}
                    />
                  </div>
                  <div className="space-y-1">
                    <label className={`text-[11px] font-mono font-semibold ${isDark ? 'text-gray-400' : 'text-genesis-text-secondary'}`}>
                      Referer Header
                    </label>
                    <input
                      type="text"
                      value={referrer}
                      onChange={(e) => setReferrer(e.target.value)}
                      placeholder="https://example.com/downloads"
                      className={`w-full px-2.5 py-1.5 text-xs font-mono rounded-btn border ${
                        isDark ? 'border-gray-700 bg-gray-900 text-gray-100' : 'border-genesis-border bg-white'
                      }`}
                    />
                  </div>
                  <div className="space-y-1">
                    <label className={`text-[11px] font-mono font-semibold ${isDark ? 'text-gray-400' : 'text-genesis-text-secondary'}`}>
                      User-Agent Header
                    </label>
                    <input
                      type="text"
                      value={userAgent}
                      onChange={(e) => setUserAgent(e.target.value)}
                      placeholder="Mozilla/5.0 ..."
                      className={`w-full px-2.5 py-1.5 text-xs font-mono rounded-btn border ${
                        isDark ? 'border-gray-700 bg-gray-900 text-gray-100' : 'border-genesis-border bg-white'
                      }`}
                    />
                  </div>
                  <div className="space-y-1">
                    <label className={`text-[11px] font-mono font-semibold ${isDark ? 'text-gray-400' : 'text-genesis-text-secondary'}`}>
                      Authorization Header (Optional)
                    </label>
                    <input
                      type="text"
                      value={authorization}
                      onChange={(e) => setAuthorization(e.target.value)}
                      placeholder="Bearer ..."
                      className={`w-full px-2.5 py-1.5 text-xs font-mono rounded-btn border ${
                        isDark ? 'border-gray-700 bg-gray-900 text-gray-100' : 'border-genesis-border bg-white'
                      }`}
                    />
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Footer */}
          <div className={`flex items-center justify-end gap-3 px-6 py-4 border-t ${
            isDark ? 'border-gray-800 bg-gray-950' : 'border-genesis-border bg-genesis-background'
          }`}>
            <button
              type="button"
              onClick={handleClose}
              disabled={isSubmitting}
              className={`px-4 py-2 text-xs font-medium rounded-btn border transition-all disabled:opacity-50 ${
                isDark
                  ? 'text-gray-300 border-gray-700 bg-gray-800 hover:bg-gray-700'
                  : 'text-genesis-text-secondary hover:text-genesis-text-primary border-genesis-border bg-white hover:bg-genesis-muted'
              }`}
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={!url.trim() || isSubmitting}
              className="px-5 py-2 text-xs font-medium text-white bg-genesis-primary hover:bg-genesis-primary-hover rounded-btn shadow-sm hover:shadow-genesis-hover transition-all hover:-translate-y-[2px] disabled:opacity-50"
            >
              {isSubmitting ? 'Starting...' : 'Start Accelerated Download'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
