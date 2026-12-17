import React, { useState, useEffect, useRef, useCallback } from 'react';
import { toast } from 'sonner';
import { Sidebar } from '@/components/Sidebar';
import { Navbar } from '@/components/Navbar';
import { DashboardView } from '@/components/DashboardView';
import { ActiveQueueDashboard } from '@/components/ActiveQueueDashboard';
import { DetailDrawer } from '@/components/DetailDrawer';
import { NewDownloadModal } from '@/components/NewDownloadModal';
import { BatchDownloadModal } from '@/components/BatchDownloadModal';
import { ScheduleDownloadModal } from '@/components/ScheduleDownloadModal';
import { ScheduledView } from '@/components/ScheduledView';
import { HistoryView } from '@/components/HistoryView';
import { CategoriesView } from '@/components/CategoriesView';
import { AnalyticsView } from '@/components/AnalyticsView';
import { SettingsView } from '@/components/SettingsView';
import { BrowserIntegrationView } from '@/components/BrowserIntegrationView';
import { TelegramView } from '@/components/TelegramView';
import { SpeedLimiterModal } from '@/components/SpeedLimiterModal';
import { MediaSnifferModal } from '@/components/MediaSnifferModal';
import { ClipboardPrompt } from '@/components/ClipboardPrompt';
import { MiniFloatingBar } from '@/components/MiniFloatingBar';
import { OnboardingWizardModal } from '@/components/OnboardingWizardModal';
import { TooltipProvider } from '@/components/ui/tooltip';
import { Toaster } from '@/components/ui/sonner';
import { api, StartDownloadParams } from '@/services/api';
import { DownloadItem, EngineStats, InterceptPayload, SidebarView } from '@/types';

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
  formats?: NonNullable<InterceptPayload['formats']>;
  maxQualityLabel?: string;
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
  formats: undefined,
  maxQualityLabel: undefined,
};

export const App: React.FC = () => {
  const [currentView, setCurrentView] = useState<SidebarView>('all');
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
      return localStorage.getItem('turbograb_theme') !== 'light';
    } catch {
      return true;
    }
  });
  const [clipboardMonitorEnabled, setClipboardMonitorEnabled] = useState<boolean>(true);
  const [queueMode, setQueueMode] = useState<'sequential' | 'parallel'>('parallel');
  const [isMiniMode, setIsMiniMode] = useState(false);
  const [selectedDownload, setSelectedDownload] = useState<DownloadItem | null>(null);

  // Modals
  const [isNewDownloadOpen, setIsNewDownloadOpen] = useState(false);
  const [newDownloadDraft, setNewDownloadDraft] = useState<NewDownloadDraft>(EMPTY_DRAFT);
  const [isBatchOpen, setIsBatchOpen] = useState(false);
  const [isScheduleOpen, setIsScheduleOpen] = useState(false);
  const [isSpeedLimiterOpen, setIsSpeedLimiterOpen] = useState(false);
  const [isMediaSnifferOpen, setIsMediaSnifferOpen] = useState(false);
  const [isWizardOpen, setIsWizardOpen] = useState(false);
  const [pendingTelegramUrl, setPendingTelegramUrl] = useState('');

  const selectedDownloadIdRef = useRef<string | null>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const fetchSeqRef = useRef(0);
  const isMiniModeRef = useRef(isMiniMode);
  const isNewDownloadOpenRef = useRef(isNewDownloadOpen);
  const promptQueueRef = useRef<InterceptPayload[]>([]);
  const prevStatusesRef = useRef<Map<string, string>>(new Map());
  const hasHydratedRef = useRef(false);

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
    } catch {}
  }, [isDark]);

  const syncSettingsFromBackend = useCallback(async () => {
    try {
      const s = await api.getAllSettings();
      if (s && typeof s.theme === 'string') {
        setIsDark(s.theme !== 'light');
      }
      if (s && typeof s.clipboard_monitor === 'string') {
        setClipboardMonitorEnabled(s.clipboard_monitor !== 'false');
      }
    } catch {}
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
    api.getAllSettings().then((s: Record<string, string>) => {
      if (Number(s?.max_concurrent_downloads) === 1) {
        setQueueMode('sequential');
      } else {
        setQueueMode('parallel');
      }
    }).catch(() => {});
  }, []);

  const handleToggleQueueMode = useCallback(() => {
    setQueueMode((prev) => {
      const nextMode: 'sequential' | 'parallel' = prev === 'sequential' ? 'parallel' : 'sequential';
      const nextCount = nextMode === 'sequential' ? '1' : '3';
      api.setSetting('max_concurrent_downloads', nextCount).catch(() => {});
      toast.success(
        nextMode === 'sequential'
          ? 'Sequential queue: downloading 1 file at a time'
          : 'Parallel queue: downloading up to 3 files at a time'
      );
      return nextMode;
    });
  }, []);

  useEffect(() => {
    isNewDownloadOpenRef.current = isNewDownloadOpen;
  }, [isNewDownloadOpen]);

  const notifyError = useCallback((actionLabel: string, err: unknown) => {
    const detail = err instanceof Error ? err.message : String(err || 'Unknown error');
    toast.error(`${actionLabel}: ${detail}`);
  }, []);

  const openNewDownloadWithDraft = useCallback((partial: Partial<NewDownloadDraft> = {}) => {
    setNewDownloadDraft({ ...EMPTY_DRAFT, ...partial });
    setIsNewDownloadOpen(true);
  }, []);

  const handlePasteUrlFromClipboard = useCallback(async () => {
    try {
      const text = await api.readClipboardText();
      if (text && (text.startsWith('http://') || text.startsWith('https://'))) {
        openNewDownloadWithDraft({ url: text.trim() });
      } else {
        toast.info('Clipboard has no valid HTTP/HTTPS link');
        openNewDownloadWithDraft();
      }
    } catch {
      openNewDownloadWithDraft();
    }
  }, [openNewDownloadWithDraft]);

  const applyInterceptPayload = useCallback(
    (payload: InterceptPayload) => {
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
        formats: Array.isArray(payload.formats) && payload.formats.length > 0 ? payload.formats : undefined,
        maxQualityLabel: payload.maxQualityLabel || undefined,
      });
    },
    [openNewDownloadWithDraft]
  );

  const enqueueInterceptPrompt = useCallback(
    (payload: InterceptPayload) => {
      if (!payload || !payload.url) return;
      if (!isNewDownloadOpenRef.current) {
        applyInterceptPayload(payload);
      } else {
        promptQueueRef.current.push(payload);
      }
    },
    [applyInterceptPayload]
  );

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

      if (hasHydratedRef.current) {
        for (const item of items) {
          const prev = prevStatusesRef.current.get(item.id);
          if (prev && prev !== item.status) {
            if (item.status === 'completed') {
              toast.success(`Completed: ${item.filename}`);
            } else if (item.status === 'error') {
              toast.error(`Failed: ${item.filename}`, {
                description: item.error_message || undefined,
              });
            }
          }
        }
      }
      hasHydratedRef.current = true;
      prevStatusesRef.current = new Map(items.map((d) => [d.id, d.status]));

      setDownloads(items);
      setStats(currentStats);

      const curSelectedId = selectedDownloadIdRef.current;
      if (curSelectedId) {
        const updated = items.find((d) => d.id === curSelectedId);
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
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        searchInputRef.current?.focus();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'b') {
        e.preventDefault();
        setIsBatchOpen(true);
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'm') {
        e.preventDefault();
        handleToggleMiniMode();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'v') {
        const tag = (e.target as HTMLElement | null)?.tagName;
        if (tag !== 'INPUT' && tag !== 'TEXTAREA' && !isNewDownloadOpenRef.current) {
          e.preventDefault();
          handlePasteUrlFromClipboard();
        }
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
  }, [openNewDownloadWithDraft, closeNewDownloadModal, handleToggleMiniMode, handlePasteUrlFromClipboard]);

  const handleStartDownload = async (params: StartDownloadParams) => {
    const promptTelegramSignIn = (url: string) => {
      setPendingTelegramUrl(url);
      toast.error('Sign in to Telegram first to download Telegram media', {
        action: {
          label: 'Sign in to Telegram',
          onClick: () => setCurrentView('telegram'),
        },
        duration: 8000,
      });
    };

    if (api.isTelegramUrl(params.url)) {
      const tgStatus = await api.telegramGetStatus();
      if (!tgStatus.connected) {
        promptTelegramSignIn(params.url);
        return;
      }
    }

    try {
      await api.startDownload(params);
      toast.info(`Queued: ${params.filename || params.url}`);
      await fetchState();
    } catch (err: any) {
      const msg = String(err?.message || '');
      if (msg.includes('TELEGRAM_AUTH_REQUIRED')) {
        promptTelegramSignIn(params.url);
        return;
      }
      throw err;
    }
  };

  const handleStartBatch = async (items: { url: string; filename?: string; category?: string }[]) => {
    try {
      await api.startBatchDownloads(items);
      toast.success(`Queued ${items.length} batch downloads`);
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
      toast.info(deleteFile ? 'Deleted task and disk file' : 'Removed from queue');
      await fetchState();
    } catch (err) {
      notifyError('Failed to remove download', err);
    }
  };

  const handleBulkPause = async () => {
    try {
      await api.bulkPause();
      toast.info('Paused active downloads');
      await fetchState();
    } catch (err) {
      notifyError('Failed to pause active downloads', err);
    }
  };

  const handleBulkResume = async () => {
    try {
      await api.bulkResume();
      toast.info('Resumed queued transfers');
      await fetchState();
    } catch (err) {
      notifyError('Failed to resume paused downloads', err);
    }
  };

  const handleBulkDelete = async (completedOnly = false) => {
    try {
      await api.bulkDelete(completedOnly);
      toast.info('Cleared completed tasks');
      await fetchState();
    } catch (err) {
      notifyError('Failed to clear downloads', err);
    }
  };

  const handleOpenFolder = async (filepath: string) => {
    try {
      const ok = await api.openFolder(filepath);
      if (!ok) {
        toast.error(`Folder not found: ${filepath || 'Downloads'}`);
      }
    } catch (err) {
      notifyError('Failed to open folder', err);
    }
  };

  const handleOpenFile = async (filepath: string) => {
    try {
      const ok = await api.openFile(filepath);
      if (!ok) {
        toast.error(`File not found on disk: ${filepath || 'unknown path'}`);
      }
    } catch (err) {
      notifyError('Failed to open file', err);
    }
  };

  const handleSaveSpeedLimit = async (limitBps: number) => {
    try {
      await api.setSpeedLimit(limitBps);
      toast.info(
        limitBps > 0
          ? `Speed cap set to ${(limitBps / (1024 * 1024)).toFixed(0)} MB/s`
          : 'Speed cap removed (Unlimited)'
      );
      await fetchState();
    } catch (err) {
      notifyError('Failed to update speed limit', err);
    }
  };

  if (isMiniMode) {
    return (
      <TooltipProvider>
        <MiniFloatingBar
          stats={stats}
          onRestore={handleToggleMiniMode}
          onBulkPause={handleBulkPause}
          onBulkResume={handleBulkResume}
          isDark={isDark}
        />
        <Toaster theme={isDark ? 'dark' : 'light'} />
      </TooltipProvider>
    );
  }

  return (
    <TooltipProvider>
      <div className="flex h-screen w-screen overflow-hidden bg-background text-foreground select-none">
        <Sidebar
          currentView={currentView}
          onSelectView={(v) => setCurrentView(v)}
          downloads={downloads}
          stats={stats}
          isDark={isDark}
          onToggleTheme={handleToggleTheme}
        />

        <div className="flex-1 flex flex-col min-w-0 h-full overflow-hidden">
          <Navbar
            stats={stats}
            searchQuery={searchQuery}
            searchInputRef={searchInputRef}
            onSearchChange={setSearchQuery}
            onOpenNewDownload={() => openNewDownloadWithDraft()}
            onOpenBatchDownload={() => setIsBatchOpen(true)}
            onOpenScheduleModal={() => setIsScheduleOpen(true)}
            onOpenSpeedLimiter={() => setIsSpeedLimiterOpen(true)}
            onOpenMediaSniffer={() => setIsMediaSnifferOpen(true)}
            onBulkPause={handleBulkPause}
            onBulkResume={handleBulkResume}
            onBulkClearCompleted={() => handleBulkDelete(true)}
            queueMode={queueMode}
            onToggleQueueMode={handleToggleQueueMode}
            isMiniMode={isMiniMode}
            onToggleMiniMode={handleToggleMiniMode}
            isDark={isDark}
          />

          <main className="flex-1 min-h-0 flex flex-col overflow-hidden">
            {currentView === 'dashboard' || currentView === 'all' ? (
              <DashboardView
                downloads={downloads}
                stats={stats}
                searchQuery={searchQuery}
                onOpenNewDownload={(initUrl) => openNewDownloadWithDraft({ url: initUrl || '' })}
                onPasteUrl={handlePasteUrlFromClipboard}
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
            ) : currentView === 'telegram' ? (
              <TelegramView
                pendingUrl={pendingTelegramUrl}
                onClearPendingUrl={() => setPendingTelegramUrl('')}
                onStartDownload={handleStartDownload}
                onNavigateToDownloads={() => setCurrentView('all')}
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
                onPasteUrl={handlePasteUrlFromClipboard}
                onOpenNewDownload={() => openNewDownloadWithDraft()}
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

        <DetailDrawer
          item={selectedDownload}
          onClose={() => setSelectedDownload(null)}
          onOpenFolder={handleOpenFolder}
          onRetry={handleRetry}
          isDark={isDark}
        />

        <ClipboardPrompt
          enabled={clipboardMonitorEnabled}
          onStartDownload={(url) => openNewDownloadWithDraft({ url })}
          isDark={isDark}
        />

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
          initialFormats={newDownloadDraft.formats}
          initialMaxQualityLabel={newDownloadDraft.maxQualityLabel}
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
          onStartStreamDownload={async (url, quality, title, formatOption) => {
            try {
              const isAudio = Boolean(formatOption?.isAudio || formatOption?.type === 'audio' || quality === 'audio');
              const ext = isAudio ? 'mp3' : 'mp4';
              const base = title ? `${title}.${ext}` : `Stream_${quality}_${Date.now()}.${ext}`;
              await handleStartDownload({
                url,
                filename: base,
                is_stream: true,
                quality,
                formatSelector: formatOption?.formatSelector,
                type: formatOption?.type || (isAudio ? 'audio' : 'video'),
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

        <Toaster theme={isDark ? 'dark' : 'light'} position="bottom-right" />
      </div>
    </TooltipProvider>
  );
};

export default App;
