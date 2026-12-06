import React, { useState, useEffect, useRef, useCallback } from 'react';
import { AlertCircle, X } from 'lucide-react';
import { Sidebar } from './components/Sidebar';
import { Navbar } from './components/Navbar';
import { DashboardView } from './components/DashboardView';
import { ActiveQueueDashboard } from './components/ActiveQueueDashboard';
import { DetailDrawer } from './components/DetailDrawer';
import { NewDownloadModal } from './components/NewDownloadModal';
import { BatchDownloadModal } from './components/BatchDownloadModal';
import { ScheduleDownloadModal } from './components/ScheduleDownloadModal';
import { ScheduledView } from './components/ScheduledView';
import { HistoryView } from './components/HistoryView';
import { CategoriesView } from './components/CategoriesView';
import { AnalyticsView } from './components/AnalyticsView';
import { SettingsView } from './components/SettingsView';
import { BrowserIntegrationView } from './components/BrowserIntegrationView';
import { SpeedLimiterModal } from './components/SpeedLimiterModal';
import { MediaSnifferModal } from './components/MediaSnifferModal';
import { ClipboardPrompt } from './components/ClipboardPrompt';
import { MiniFloatingBar } from './components/MiniFloatingBar';
import { OnboardingWizardModal } from './components/OnboardingWizardModal';
import { ExtensionBridgeStatus } from './components/ExtensionBridgeStatus';
import { api, StartDownloadParams } from './services/api';
import { DownloadItem, EngineStats, InterceptPayload, SidebarView } from './types';

interface NewDownloadDraft {
  url: string;
  filename: string;
  folder: string;
  cookies: string;
  referrer: string;
  userAgent: string;
  authorization: string;
  isStream: boolean;
  quality: string;
}

const EMPTY_DRAFT: NewDownloadDraft = {
  url: '',
  filename: '',
  folder: '',
  cookies: '',
  referrer: '',
  userAgent: '',
  authorization: '',
  isStream: false,
  quality: '',
};

export const App: React.FC = () => {
  const [currentView, setCurrentView] = useState<SidebarView>('dashboard');
  const [downloads, setDownloads] = useState<DownloadItem[]>([]);
  const [stats, setStats] = useState<EngineStats>({
    global_speed_bps: 0,
    active_downloads: 0,
    total_downloads: 0,
    speed_limit_bps: 0,
  });

  const [searchQuery, setSearchQuery] = useState('');
  const [isDark, setIsDark] = useState<boolean>(() => {
    try {
      return localStorage.getItem('turbograb_theme') === 'dark';
    } catch (_) {
      return false;
    }
  });
  const [clipboardMonitorEnabled, setClipboardMonitorEnabled] = useState<boolean>(true);
  const [isMiniMode, setIsMiniMode] = useState(false);
  const [selectedDownload, setSelectedDownload] = useState<DownloadItem | null>(null);
  const [actionNotice, setActionNotice] = useState<{ type: 'error' | 'info'; message: string } | null>(null);

  // Modals
  const [isNewDownloadOpen, setIsNewDownloadOpen] = useState(false);
  const [newDownloadDraft, setNewDownloadDraft] = useState<NewDownloadDraft>(EMPTY_DRAFT);
  const [isBatchOpen, setIsBatchOpen] = useState(false);
  const [isScheduleOpen, setIsScheduleOpen] = useState(false);
  const [isSpeedLimiterOpen, setIsSpeedLimiterOpen] = useState(false);
  const [isMediaSnifferOpen, setIsMediaSnifferOpen] = useState(false);
  const [isWizardOpen, setIsWizardOpen] = useState(false);

  const selectedDownloadIdRef = useRef<string | null>(null);
  const fetchSeqRef = useRef(0);
  const isMiniModeRef = useRef(isMiniMode);
  const isNewDownloadOpenRef = useRef(isNewDownloadOpen);
  const promptQueueRef = useRef<InterceptPayload[]>([]);
  const noticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    selectedDownloadIdRef.current = selectedDownload?.id ?? null;
  }, [selectedDownload?.id]);

  useEffect(() => {
    isMiniModeRef.current = isMiniMode;
  }, [isMiniMode]);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', isDark);
    try {
      localStorage.setItem('turbograb_theme', isDark ? 'dark' : 'light');
    } catch (_) {}
  }, [isDark]);

  const syncSettingsFromBackend = useCallback(async () => {
    try {
      const s = await api.getAllSettings();
      if (s && typeof s.theme === 'string') {
        setIsDark(s.theme === 'dark');
      }
      if (s && typeof s.clipboard_monitor === 'string') {
        setClipboardMonitorEnabled(s.clipboard_monitor !== 'false');
      }
    } catch (_) {}
  }, []);

  useEffect(() => {
    syncSettingsFromBackend();
  }, [syncSettingsFromBackend]);

  const handleToggleTheme = useCallback(() => {
    setIsDark((prev) => {
      const next = !prev;
      api.setSetting('theme', next ? 'dark' : 'light').catch(() => {});
      return next;
    });
  }, []);

  useEffect(() => {
    isNewDownloadOpenRef.current = isNewDownloadOpen;
  }, [isNewDownloadOpen]);

  const showNotice = useCallback((type: 'error' | 'info', message: string) => {
    setActionNotice({ type, message });
    if (noticeTimerRef.current) {
      clearTimeout(noticeTimerRef.current);
    }
    noticeTimerRef.current = setTimeout(() => {
      setActionNotice(null);
    }, 6000);
  }, []);

  const notifyError = useCallback((actionLabel: string, err: unknown) => {
    const detail = err instanceof Error ? err.message : String(err || 'Unknown error');
    showNotice('error', `${actionLabel}: ${detail}`);
  }, [showNotice]);

  const openNewDownloadWithDraft = useCallback((partial: Partial<NewDownloadDraft> = {}) => {
    setNewDownloadDraft({ ...EMPTY_DRAFT, ...partial });
    setIsNewDownloadOpen(true);
  }, []);

  const applyInterceptPayload = useCallback((payload: InterceptPayload) => {
    openNewDownloadWithDraft({
      url: payload.url || '',
      filename: payload.filename || payload.title || '',
      folder: payload.destination_folder || '',
      cookies: payload.cookies || '',
      referrer: payload.referrer || '',
      userAgent: payload.user_agent || payload.userAgent || '',
      authorization: payload.authorization || '',
      isStream: Boolean(payload.is_stream ?? payload.isStream),
      quality: payload.quality || '',
    });
  }, [openNewDownloadWithDraft]);

  const enqueueInterceptPrompt = useCallback((payload: InterceptPayload) => {
    if (!payload || !payload.url) return;
    if (!isNewDownloadOpenRef.current) {
      applyInterceptPayload(payload);
    } else {
      promptQueueRef.current.push(payload);
    }
  }, [applyInterceptPayload]);

  const closeNewDownloadModal = useCallback(() => {
    setIsNewDownloadOpen(false);
    setNewDownloadDraft(EMPTY_DRAFT);
    const nextPrompt = promptQueueRef.current.shift();
    if (nextPrompt) {
      setTimeout(() => applyInterceptPayload(nextPrompt), 0);
    }
  }, [applyInterceptPayload]);

  const fetchState = useCallback(async () => {
    const seq = ++fetchSeqRef.current;
    try {
      const [items, currentStats] = await Promise.all([
        api.getAllDownloads(),
        api.getQueueStats(),
      ]);
      if (seq !== fetchSeqRef.current) return;

      setDownloads(items);
      setStats(currentStats);

      const curSelectedId = selectedDownloadIdRef.current;
      if (curSelectedId) {
        const updated = items.find(d => d.id === curSelectedId);
        setSelectedDownload(updated ?? null);
      }
    } catch (err) {
      console.error('Error fetching state:', err);
    }
  }, []);

  useEffect(() => {
    fetchState();
    const interval = setInterval(fetchState, 750);
    return () => clearInterval(interval);
  }, [fetchState]);

  // IDM-Style Interception Prompt from Browser Extension or Native Host
  useEffect(() => {
    const unsubscribe = api.onPromptDownloadLocation((payload) => {
      enqueueInterceptPrompt(payload);
    });

    api
      .consumePendingPrompts()
      .then((pending) => {
        pending.forEach(enqueueInterceptPrompt);
      })
      .catch((err) => {
        console.warn('Failed to consume pending intercept prompts:', err);
      });

    return () => unsubscribe();
  }, [enqueueInterceptPrompt]);

  const handleToggleMiniMode = useCallback(async () => {
    const nextMode = !isMiniModeRef.current;
    try {
      await api.toggleMiniMode(nextMode);
      setIsMiniMode(nextMode);
    } catch (err) {
      notifyError('Failed to toggle mini mode', err);
    }
  }, [notifyError]);

  // Drag and drop URL support & keyboard shortcuts
  useEffect(() => {
    const handleDragOver = (e: DragEvent) => e.preventDefault();
    const handleDrop = (e: DragEvent) => {
      e.preventDefault();
      const text = e.dataTransfer?.getData('text/plain');
      if (text && (text.startsWith('http://') || text.startsWith('https://'))) {
        openNewDownloadWithDraft({ url: text.trim() });
      }
    };

    window.addEventListener('dragover', handleDragOver);
    window.addEventListener('drop', handleDrop);

    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'n') {
        e.preventDefault();
        openNewDownloadWithDraft();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'b') {
        e.preventDefault();
        setIsBatchOpen(true);
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'm') {
        e.preventDefault();
        handleToggleMiniMode();
      } else if (e.key === 'Escape') {
        setSelectedDownload(null);
        closeNewDownloadModal();
        setIsBatchOpen(false);
        setIsScheduleOpen(false);
        setIsSpeedLimiterOpen(false);
        setIsMediaSnifferOpen(false);
        setIsWizardOpen(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);

    return () => {
      window.removeEventListener('dragover', handleDragOver);
      window.removeEventListener('drop', handleDrop);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [openNewDownloadWithDraft, closeNewDownloadModal, handleToggleMiniMode]);

  const handleStartDownload = async (params: StartDownloadParams) => {
    await api.startDownload(params);
    await fetchState();
  };

  const handleStartBatch = async (items: { url: string; filename?: string; category?: string }[]) => {
    try {
      await api.startBatchDownloads(items);
      await fetchState();
    } catch (err) {
      notifyError('Failed to start batch downloads', err);
    }
  };

  const handlePause = async (id: string) => {
    try {
      await api.pauseDownload(id);
      await fetchState();
    } catch (err) {
      notifyError('Failed to pause download', err);
    }
  };

  const handleResume = async (id: string) => {
    try {
      await api.resumeDownload(id);
      await fetchState();
    } catch (err) {
      notifyError('Failed to resume download', err);
    }
  };

  const handleRetry = async (id: string) => {
    try {
      await api.retryDownload(id);
      await fetchState();
    } catch (err) {
      notifyError('Failed to retry download', err);
    }
  };

  const handleCancel = async (id: string, deleteFile = false) => {
    try {
      await api.cancelDownload(id, deleteFile);
      if (selectedDownloadIdRef.current === id) {
        setSelectedDownload(null);
      }
      await fetchState();
    } catch (err) {
      notifyError('Failed to remove download', err);
    }
  };

  const handleBulkPause = async () => {
    try {
      await api.bulkPause();
      await fetchState();
    } catch (err) {
      notifyError('Failed to pause active downloads', err);
    }
  };

  const handleBulkResume = async () => {
    try {
      await api.bulkResume();
      await fetchState();
    } catch (err) {
      notifyError('Failed to resume paused downloads', err);
    }
  };

  const handleBulkDelete = async (completedOnly = false) => {
    try {
      await api.bulkDelete(completedOnly);
      await fetchState();
    } catch (err) {
      notifyError('Failed to clear downloads', err);
    }
  };

  const handleOpenFolder = async (filepath: string) => {
    try {
      const ok = await api.openFolder(filepath);
      if (!ok) {
        showNotice('error', `Folder not found: ${filepath || 'Downloads'}`);
      }
    } catch (err) {
      notifyError('Failed to open folder', err);
    }
  };

  const handleOpenFile = async (filepath: string) => {
    try {
      const ok = await api.openFile(filepath);
      if (!ok) {
        showNotice('error', `File not found on disk: ${filepath || 'unknown path'}`);
      }
    } catch (err) {
      notifyError('Failed to open file', err);
    }
  };

  const handleSaveSpeedLimit = async (limitBps: number) => {
    try {
      await api.setSpeedLimit(limitBps);
      await fetchState();
    } catch (err) {
      notifyError('Failed to update speed limit', err);
    }
  };

  if (isMiniMode) {
    return (
      <MiniFloatingBar
        stats={stats}
        onRestore={handleToggleMiniMode}
        onBulkPause={handleBulkPause}
        onBulkResume={handleBulkResume}
        isDark={isDark}
      />
    );
  }

  return (
    <div className={`flex h-screen w-screen overflow-hidden font-body select-none ${
      isDark ? 'bg-gray-950 text-gray-100' : 'bg-genesis-background text-genesis-text-primary'
    }`}>
      {/* Required 13-item Sidebar */}
      <Sidebar
        currentView={currentView}
        onSelectView={(v) => setCurrentView(v)}
        downloads={downloads}
        isDark={isDark}
        onToggleTheme={handleToggleTheme}
      />

      {/* Main View Area */}
      <div className="flex-1 flex flex-col h-full overflow-hidden">
        {/* Sticky Top Navigation */}
        <Navbar
          stats={stats}
          searchQuery={searchQuery}
          onSearchChange={setSearchQuery}
          onOpenNewDownload={() => openNewDownloadWithDraft()}
          onOpenBatchDownload={() => setIsBatchOpen(true)}
          onOpenScheduleModal={() => setIsScheduleOpen(true)}
          onOpenSpeedLimiter={() => setIsSpeedLimiterOpen(true)}
          onOpenMediaSniffer={() => setIsMediaSnifferOpen(true)}
          isMiniMode={isMiniMode}
          onToggleMiniMode={handleToggleMiniMode}
          isDark={isDark}
        />

        {actionNotice && (
          <div className={`mx-6 mt-3 px-4 py-2.5 rounded-panel border text-xs flex items-center justify-between gap-3 ${
            actionNotice.type === 'error'
              ? isDark
                ? 'bg-red-950/50 border-red-900 text-red-200'
                : 'bg-red-50 border-red-200 text-red-700'
              : isDark
              ? 'bg-indigo-950/50 border-indigo-900 text-indigo-200'
              : 'bg-indigo-50 border-indigo-200 text-indigo-700'
          }`}>
            <div className="flex items-center gap-2 min-w-0">
              <AlertCircle className="h-4 w-4 shrink-0" />
              <span className="truncate">{actionNotice.message}</span>
            </div>
            <button
              type="button"
              onClick={() => setActionNotice(null)}
              className="p-0.5 rounded hover:bg-black/10 shrink-0"
              aria-label="Dismiss notification"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {/* View Switcher */}
        <main className="flex-1 overflow-hidden flex flex-col">
          {currentView === 'dashboard' ? (
            <DashboardView
              downloads={downloads}
              stats={stats}
              searchQuery={searchQuery}
              onOpenNewDownload={(initUrl) => openNewDownloadWithDraft({ url: initUrl || '' })}
              onOpenBatchDownload={() => setIsBatchOpen(true)}
              onOpenMediaSniffer={() => setIsMediaSnifferOpen(true)}
              onOpenSpeedLimiter={() => setIsSpeedLimiterOpen(true)}
              onOpenScheduleModal={() => setIsScheduleOpen(true)}
              onPause={handlePause}
              onResume={handleResume}
              onRetry={handleRetry}
              onCancel={handleCancel}
              onOpenFolder={handleOpenFolder}
              onOpenFile={handleOpenFile}
              onSelectDownload={(item) => setSelectedDownload(item)}
              onBulkPause={handleBulkPause}
              onBulkResume={handleBulkResume}
              onBulkDelete={handleBulkDelete}
              onQuickDownload={async (url) => {
                try {
                  await handleStartDownload({ url });
                } catch (err) {
                  notifyError('Failed to start download', err);
                }
              }}
              onNavigateView={(view) => setCurrentView(view)}
              isDark={isDark}
            />
          ) : currentView === 'scheduled' ? (
            <ScheduledView
              onOpenScheduleModal={() => setIsScheduleOpen(true)}
              isDark={isDark}
            />
          ) : currentView === 'history' ? (
            <HistoryView
              onReDownload={(url) => openNewDownloadWithDraft({ url })}
              onOpenFolder={handleOpenFolder}
              isDark={isDark}
            />
          ) : currentView === 'categories' ? (
            <CategoriesView
              onOpenFolder={handleOpenFolder}
              isDark={isDark}
            />
          ) : currentView === 'analytics' ? (
            <AnalyticsView isDark={isDark} />
          ) : currentView === 'settings' ? (
            <SettingsView
              isDark={isDark}
              onOpenFolder={handleOpenFolder}
              onOpenWizard={() => setIsWizardOpen(true)}
              onSettingsUpdated={syncSettingsFromBackend}
            />
          ) : currentView === 'browser-integration' ? (
            <BrowserIntegrationView
              isDark={isDark}
              onOpenWizard={() => setIsWizardOpen(true)}
            />
          ) : (
            <ActiveQueueDashboard
              downloads={downloads}
              currentView={currentView}
              searchQuery={searchQuery}
              onPause={handlePause}
              onResume={handleResume}
              onRetry={handleRetry}
              onCancel={handleCancel}
              onOpenFolder={handleOpenFolder}
              onOpenFile={handleOpenFile}
              onSelectDownload={(item) => setSelectedDownload(item)}
              onBulkPause={handleBulkPause}
              onBulkResume={handleBulkResume}
              onBulkDelete={handleBulkDelete}
              isDark={isDark}
            />
          )}
        </main>
      </div>

      {/* Inspection Drawer */}
      <DetailDrawer
        item={selectedDownload}
        onClose={() => setSelectedDownload(null)}
        onOpenFolder={handleOpenFolder}
        onRetry={handleRetry}
        isDark={isDark}
      />

      {/* Clipboard URL Prompt */}
      <ClipboardPrompt
        enabled={clipboardMonitorEnabled}
        onStartDownload={(url) => openNewDownloadWithDraft({ url })}
        isDark={isDark}
      />

      {/* Extension Bridge Status Indicator */}
      <ExtensionBridgeStatus isDark={isDark} />

      {/* Genesis Modals */}
      <NewDownloadModal
        isOpen={isNewDownloadOpen}
        initialUrl={newDownloadDraft.url}
        initialFilename={newDownloadDraft.filename}
        initialFolder={newDownloadDraft.folder}
        initialCookies={newDownloadDraft.cookies}
        initialReferrer={newDownloadDraft.referrer}
        initialUserAgent={newDownloadDraft.userAgent}
        initialAuthorization={newDownloadDraft.authorization}
        initialIsStream={newDownloadDraft.isStream}
        initialQuality={newDownloadDraft.quality}
        onClose={closeNewDownloadModal}
        onStartDownload={handleStartDownload}
        isDark={isDark}
      />

      <BatchDownloadModal
        isOpen={isBatchOpen}
        onClose={() => setIsBatchOpen(false)}
        onStartBatch={handleStartBatch}
        isDark={isDark}
      />

      <ScheduleDownloadModal
        isOpen={isScheduleOpen}
        onClose={() => setIsScheduleOpen(false)}
        downloads={downloads}
        onScheduled={fetchState}
        isDark={isDark}
      />

      <SpeedLimiterModal
        isOpen={isSpeedLimiterOpen}
        currentLimitBps={stats.speed_limit_bps}
        onClose={() => setIsSpeedLimiterOpen(false)}
        onSaveLimit={handleSaveSpeedLimit}
        isDark={isDark}
      />

      <MediaSnifferModal
        isOpen={isMediaSnifferOpen}
        onClose={() => setIsMediaSnifferOpen(false)}
        isDark={isDark}
        onStartStreamDownload={async (url, quality, title) => {
          try {
            const ext = quality === 'audio' ? 'mp3' : 'mp4';
            const base = title ? `${title}.${ext}` : `Stream_${quality}_${Date.now()}.${ext}`;
            await handleStartDownload({
              url,
              filename: base,
              is_stream: true,
              quality,
            });
          } catch (err) {
            notifyError('Failed to start stream download', err);
          }
        }}
      />

      <OnboardingWizardModal
        isOpen={isWizardOpen}
        onClose={() => setIsWizardOpen(false)}
        isDark={isDark}
      />
    </div>
  );
};

export default App;
