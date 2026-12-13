import {
  DownloadItem,
  EngineStats,
  HistoryItem,
  CategoryItem,
  ScheduledTask,
  AnalyticsData,
  InterceptPayload,
  TelegramOpts,
  TelegramStatus,
  TelegramAuthStepPayload,
  TelegramChatItem
} from '../types';

const getElectronAPI = () => {
  if (typeof window !== 'undefined' && (window as any).electronAPI) {
    return (window as any).electronAPI;
  }
  return null;
};

type TauriInvokeFn = <T = unknown>(cmd: string, args?: Record<string, unknown>) => Promise<T>;

const getTauriInvoke = (): TauriInvokeFn | null => {
  if (typeof window !== 'undefined') {
    const internals = (window as any).__TAURI_INTERNALS__;
    if (internals && typeof internals.invoke === 'function') {
      return internals.invoke.bind(internals) as TauriInvokeFn;
    }
  }
  return null;
};

// Fallback in-memory state ONLY for standalone browser preview (when neither Electron nor Tauri is active)
let mockDownloads: DownloadItem[] = [];
let mockHistory: HistoryItem[] = [];
let mockCategories: CategoryItem[] = [
  { id: 'cat_video', name: 'Videos', extensions: ['mp4', 'mkv', 'avi'], destination_folder: 'Downloads/Videos', is_custom: false },
  { id: 'cat_music', name: 'Music', extensions: ['mp3', 'flac', 'wav'], destination_folder: 'Downloads/Music', is_custom: false },
  { id: 'cat_doc', name: 'Documents', extensions: ['pdf', 'doc', 'docx'], destination_folder: 'Downloads/Documents', is_custom: false },
  { id: 'cat_archive', name: 'Compressed Files', extensions: ['zip', 'rar', '7z'], destination_folder: 'Downloads/Compressed', is_custom: false },
  { id: 'cat_prog', name: 'Programs', extensions: ['exe', 'msi', 'apk'], destination_folder: 'Downloads/Programs', is_custom: false },
  { id: 'cat_img', name: 'Images', extensions: ['jpg', 'png', 'webp'], destination_folder: 'Downloads/Images', is_custom: false },
  { id: 'cat_other', name: 'Other Files', extensions: [], destination_folder: 'Downloads/Other', is_custom: false },
];
let mockSettings: Record<string, string> = {
  theme: 'dark',
  default_download_folder: 'Downloads',
  max_connections_per_task: '16',
  download_mode: 'smart',
  auto_organize: 'true',
  clipboard_monitor: 'true'
};
let mockScheduled: ScheduledTask[] = [];

export interface StartDownloadParams {
  url: string;
  filename?: string;
  destination_folder?: string;
  destination_path?: string;
  cookies?: string;
  referrer?: string;
  user_agent?: string;
  authorization?: string;
  is_stream?: boolean;
  connections?: number;
  mode?: 'normal' | 'high_speed' | 'smart';
  quality?: string;
  formatSelector?: string;
  type?: 'video' | 'audio';
  checksum_sha256?: string;
  telegram_opts?: TelegramOpts;
}

export const api = {
  async getAllDownloads(): Promise<DownloadItem[]> {
    const electron = getElectronAPI();
    if (electron) {
      const items = await electron.getAllDownloads();
      return Array.isArray(items) ? items : [];
    }
    const tauriInvoke = getTauriInvoke();
    if (tauriInvoke) {
      const items = await tauriInvoke<DownloadItem[]>('get_all_downloads');
      return Array.isArray(items) ? items : [];
    }
    return [...mockDownloads];
  },

  async getQueueStats(): Promise<EngineStats> {
    const electron = getElectronAPI();
    if (electron) {
      return await electron.getQueueStats();
    }
    const tauriInvoke = getTauriInvoke();
    if (tauriInvoke) {
      return await tauriInvoke<EngineStats>('get_queue_stats');
    }

    const active = mockDownloads.filter(d => d.status === 'downloading' || d.status === 'demuxing');
    const totalSpeed = active.reduce((sum, d) => sum + (d.speed_bps || 0), 0);
    return {
      global_speed_bps: totalSpeed,
      active_downloads: active.length,
      total_downloads: mockDownloads.length,
      speed_limit_bps: 0
    };
  },

  async startDownload(params: StartDownloadParams): Promise<string> {
    const electron = getElectronAPI();
    if (electron) {
      return await electron.startDownload(params);
    }

    const tauriInvoke = getTauriInvoke();
    if (tauriInvoke) {
      return await tauriInvoke<string>('start_download', {
        url: params.url,
        filename: params.filename ?? null,
        cookies: params.cookies ?? null,
        referrer: params.referrer ?? null,
        userAgent: params.user_agent ?? null,
        authorization: params.authorization ?? null,
        destinationFolder: params.destination_folder ?? null,
        connections: params.connections ?? null,
        isStream: !!params.is_stream,
      });
    }

    const id = 'mock_' + Date.now();
    const item: DownloadItem = {
      id,
      url: params.url,
      filename: params.filename || 'download_' + Date.now() + '.bin',
      destination_path: 'Downloads/' + (params.filename || 'download_' + Date.now() + '.bin'),
      total_bytes: 50 * 1024 * 1024,
      downloaded_bytes: 0,
      speed_bps: 12.5 * 1024 * 1024,
      eta_seconds: 4,
      status: 'downloading',
      category: 'Other Files',
      is_stream: !!params.is_stream,
      connections: params.connections || 16,
      mode: params.mode || 'smart',
      segments: Array.from({ length: 16 }, (_, i) => ({
        id: i,
        start_byte: i * 3125000,
        end_byte: (i + 1) * 3125000,
        current_offset: i * 3125000,
        speed_bps: 800000,
        active_worker_id: i,
        is_completed: false
      })),
      created_at: Date.now(),
      updated_at: Date.now()
    };
    mockDownloads.unshift(item);
    return id;
  },

  async startBatchDownloads(items: { url: string; filename?: string; category?: string }[]): Promise<string[]> {
    const electron = getElectronAPI();
    if (electron) {
      return await electron.startBatchDownloads(items);
    }
    const tauriInvoke = getTauriInvoke();
    if (tauriInvoke) {
      const ids: string[] = [];
      for (const item of items) {
        ids.push(await this.startDownload({ url: item.url, filename: item.filename }));
      }
      return ids;
    }
    const ids: string[] = [];
    for (const item of items) {
      ids.push(await this.startDownload(item));
    }
    return ids;
  },

  async pauseDownload(id: string): Promise<boolean> {
    const electron = getElectronAPI();
    if (electron) {
      return await electron.pauseDownload(id);
    }
    const tauriInvoke = getTauriInvoke();
    if (tauriInvoke) {
      await tauriInvoke('pause_download', { id });
      return true;
    }
    const item = mockDownloads.find(d => d.id === id);
    if (item) {
      item.status = 'paused';
      item.speed_bps = 0;
    }
    return true;
  },

  async resumeDownload(id: string): Promise<boolean> {
    const electron = getElectronAPI();
    if (electron) {
      return await electron.resumeDownload(id);
    }
    const tauriInvoke = getTauriInvoke();
    if (tauriInvoke) {
      await tauriInvoke('resume_download', { id });
      return true;
    }
    const item = mockDownloads.find(d => d.id === id);
    if (item) {
      item.status = 'downloading';
      item.error_message = null;
      item.speed_bps = 10 * 1024 * 1024;
    }
    return true;
  },

  async retryDownload(id: string): Promise<boolean> {
    const electron = getElectronAPI();
    if (electron) {
      if (typeof electron.retryDownload === 'function') {
        return await electron.retryDownload(id);
      }
      return await electron.resumeDownload(id);
    }
    const tauriInvoke = getTauriInvoke();
    if (tauriInvoke) {
      await tauriInvoke('retry_download', { id });
      return true;
    }
    const item = mockDownloads.find(d => d.id === id);
    if (item) {
      item.status = 'downloading';
      item.error_message = null;
      item.retry_count = (item.retry_count || 0) + 1;
      item.speed_bps = 10 * 1024 * 1024;
    }
    return true;
  },

  async cancelDownload(id: string, deleteFile = false): Promise<boolean> {
    const electron = getElectronAPI();
    if (electron) {
      return await electron.cancelDownload(id, deleteFile);
    }
    const tauriInvoke = getTauriInvoke();
    if (tauriInvoke) {
      await tauriInvoke('cancel_download', { id, deleteFile });
      return true;
    }
    mockDownloads = mockDownloads.filter(d => d.id !== id);
    return true;
  },

  async bulkPause(): Promise<boolean> {
    const electron = getElectronAPI();
    if (electron) {
      return await electron.bulkPause();
    }
    const tauriInvoke = getTauriInvoke();
    if (tauriInvoke) {
      const items = await this.getAllDownloads();
      for (const item of items) {
        if (item.status === 'downloading' || item.status === 'demuxing') {
          await this.pauseDownload(item.id);
        }
      }
      return true;
    }
    mockDownloads.forEach(d => { if (d.status === 'downloading') d.status = 'paused'; });
    return true;
  },

  async bulkResume(): Promise<boolean> {
    const electron = getElectronAPI();
    if (electron) {
      return await electron.bulkResume();
    }
    const tauriInvoke = getTauriInvoke();
    if (tauriInvoke) {
      const items = await this.getAllDownloads();
      for (const item of items) {
        if (item.status === 'paused') {
          await this.resumeDownload(item.id);
        }
      }
      return true;
    }
    mockDownloads.forEach(d => { if (d.status === 'paused') d.status = 'downloading'; });
    return true;
  },

  async bulkDelete(completedOnly = false): Promise<boolean> {
    const electron = getElectronAPI();
    if (electron) {
      return await electron.bulkDelete(completedOnly);
    }
    const tauriInvoke = getTauriInvoke();
    if (tauriInvoke) {
      const items = await this.getAllDownloads();
      for (const item of items) {
        if (!completedOnly || item.status === 'completed') {
          await this.cancelDownload(item.id, false);
        }
      }
      return true;
    }
    if (completedOnly) {
      mockDownloads = mockDownloads.filter(d => d.status !== 'completed');
    } else {
      mockDownloads = [];
    }
    return true;
  },

  async openFolder(filepath: string): Promise<boolean> {
    const electron = getElectronAPI();
    if (electron) {
      return await electron.openFolder(filepath);
    }
    const tauriInvoke = getTauriInvoke();
    if (tauriInvoke) {
      await tauriInvoke('open_download_folder', { filepath });
      return true;
    }
    return true;
  },

  async openFile(filepath: string): Promise<boolean> {
    const electron = getElectronAPI();
    if (electron) {
      return await electron.openFile(filepath);
    }
    const tauriInvoke = getTauriInvoke();
    if (tauriInvoke) {
      return await tauriInvoke<boolean>('open_file', { filepath });
    }
    return true;
  },

  async setSpeedLimit(limit_bps: number): Promise<boolean> {
    const electron = getElectronAPI();
    if (electron) {
      return await electron.setSpeedLimit(limit_bps);
    }
    const tauriInvoke = getTauriInvoke();
    if (tauriInvoke) {
      await tauriInvoke('set_speed_limit', { limitBps: limit_bps });
      return true;
    }
    return true;
  },

  // History
  async getHistory(search = '', category = '', limit = 100): Promise<HistoryItem[]> {
    const electron = getElectronAPI();
    if (electron && electron.getHistory) {
      return await electron.getHistory(search, category, limit);
    }
    return [...mockHistory];
  },

  async clearHistory(): Promise<boolean> {
    const electron = getElectronAPI();
    if (electron && electron.clearHistory) {
      return await electron.clearHistory();
    }
    mockHistory = [];
    return true;
  },

  // Categories
  async getCategories(): Promise<CategoryItem[]> {
    const electron = getElectronAPI();
    if (electron && electron.getCategories) {
      return await electron.getCategories();
    }
    return [...mockCategories];
  },

  async saveCategory(cat: CategoryItem): Promise<boolean> {
    const electron = getElectronAPI();
    if (electron && electron.saveCategory) {
      return await electron.saveCategory(cat);
    }
    const idx = mockCategories.findIndex(c => c.id === cat.id);
    if (idx >= 0) mockCategories[idx] = cat;
    else mockCategories.push(cat);
    return true;
  },

  async deleteCategory(id: string): Promise<boolean> {
    const electron = getElectronAPI();
    if (electron && electron.deleteCategory) {
      return await electron.deleteCategory(id);
    }
    mockCategories = mockCategories.filter(c => c.id !== id);
    return true;
  },

  // Settings
  async getAllSettings(): Promise<Record<string, string>> {
    const electron = getElectronAPI();
    if (electron && electron.getAllSettings) {
      return await electron.getAllSettings();
    }
    return { ...mockSettings };
  },

  async setSetting(key: string, value: string): Promise<boolean> {
    const electron = getElectronAPI();
    if (electron && electron.setSetting) {
      return await electron.setSetting(key, value);
    }
    mockSettings[key] = value;
    return true;
  },

  // Scheduled Tasks
  async getScheduledTasks(): Promise<ScheduledTask[]> {
    const electron = getElectronAPI();
    if (electron && electron.getScheduledTasks) {
      return await electron.getScheduledTasks();
    }
    return [...mockScheduled];
  },

  async addScheduledTask(task: ScheduledTask): Promise<boolean> {
    const electron = getElectronAPI();
    if (electron && electron.addScheduledTask) {
      return await electron.addScheduledTask(task);
    }
    mockScheduled.push(task);
    return true;
  },

  async deleteScheduledTask(id: string): Promise<boolean> {
    const electron = getElectronAPI();
    if (electron && electron.deleteScheduledTask) {
      return await electron.deleteScheduledTask(id);
    }
    mockScheduled = mockScheduled.filter(s => s.id !== id);
    return true;
  },

  // Analytics
  async getAnalytics(): Promise<AnalyticsData> {
    const electron = getElectronAPI();
    if (electron && electron.getAnalytics) {
      return await electron.getAnalytics();
    }
    return {
      totalDownloads: mockDownloads.length,
      completedDownloads: mockDownloads.filter(d => d.status === 'completed').length,
      failedDownloads: mockDownloads.filter(d => d.status === 'error').length,
      totalBytes: mockDownloads.reduce((sum, d) => sum + d.downloaded_bytes, 0),
      categoryBreakdown: [
        { category: 'Videos', count: 4, bytes: 1400000000 },
        { category: 'Documents', count: 8, bytes: 45000000 }
      ],
      historyItems: []
    };
  },

  // Clipboard & Window
  async readClipboardText(): Promise<string> {
    const electron = getElectronAPI();
    if (electron && electron.readClipboardText) {
      return await electron.readClipboardText();
    }
    return '';
  },

  async toggleMiniMode(mini: boolean): Promise<boolean> {
    const electron = getElectronAPI();
    if (electron && electron.toggleMiniMode) {
      return await electron.toggleMiniMode(mini);
    }
    return true;
  },

  // Browser Integration & Native Messaging
  async getSystemInfo(): Promise<any> {
    const electron = getElectronAPI();
    if (electron && electron.getSystemInfo) {
      return await electron.getSystemInfo();
    }
    return {
      platform: 'win32',
      osName: 'Windows',
      osRelease: '10.0.22631',
      arch: 'x64',
      hostname: 'DESKTOP-TURBOGRAB',
      homeDir: 'C:\\Users\\User',
      nodeVersion: 'v20.0.0'
    };
  },

  async checkForUpdates(): Promise<any> {
    const electron = getElectronAPI();
    if (electron && electron.checkForUpdates) {
      return await electron.checkForUpdates();
    }
    return {
      currentVersion: '1.0.0',
      latestVersion: '1.0.0',
      updateAvailable: false,
      releaseNotes: 'TurboGrab is running the latest production build.',
      releaseDate: new Date().toISOString()
    };
  },

  async detectBrowsers(): Promise<any[]> {
    const electron = getElectronAPI();
    if (electron && electron.detectBrowsers) {
      return await electron.detectBrowsers();
    }
    return [
      { id: 'chrome', name: 'Google Chrome', type: 'chromium', isInstalled: true, executablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', isHostRegistered: true, storeUrl: 'https://chromewebstore.google.com' },
      { id: 'edge', name: 'Microsoft Edge', type: 'chromium', isInstalled: true, executablePath: 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', isHostRegistered: true, storeUrl: 'https://microsoftedge.microsoft.com/addons' },
      { id: 'firefox', name: 'Mozilla Firefox', type: 'gecko', isInstalled: false, executablePath: null, isHostRegistered: false, storeUrl: 'https://addons.mozilla.org' },
      { id: 'brave', name: 'Brave Browser', type: 'chromium', isInstalled: false, executablePath: null, isHostRegistered: false, storeUrl: 'https://chromewebstore.google.com' }
    ];
  },

  async registerNativeHost(extensionId?: string): Promise<any[]> {
    const electron = getElectronAPI();
    if (electron && electron.registerNativeHost) {
      return await electron.registerNativeHost(extensionId);
    }
    return [{ key: 'HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\com.turbograb.host', success: true }];
  },

  async checkBridgeStatus(): Promise<{ bound: boolean; status: string; port: number; pid?: number; engine?: string }> {
    const electron = getElectronAPI();
    if (electron && electron.checkBridgeStatus) {
      return await electron.checkBridgeStatus();
    }
    return { bound: false, status: 'offline', port: 48123 };
  },

  async probeMedia(url: string): Promise<{
    success: boolean;
    isYouTube?: boolean;
    isHls?: boolean;
    isDash?: boolean;
    title?: string;
    maxHeight?: number;
    maxQualityLabel?: string;
    duration?: number;
    formats?: {
      value: string;
      height: number;
      badge: string;
      label: string;
      tierClass?: string;
      isAudio?: boolean;
      type?: 'video' | 'audio';
      formatSelector?: string;
      sizeBytes?: number;
      sizeLabel?: string;
      fps?: number;
      isMax?: boolean;
      bandwidth?: number;
    }[];
    error?: string;
  }> {
    const electron = getElectronAPI();
    if (electron && electron.probeMedia) {
      return await electron.probeMedia(url);
    }
    return {
      success: false,
      formats: [],
      error: 'Media format probing requires the TurboGrab desktop engine.'
    };
  },

  async openExternalUrl(url: string): Promise<boolean> {
    const electron = getElectronAPI();
    if (electron && electron.openExternalUrl) {
      return await electron.openExternalUrl(url);
    }
    window.open(url, '_blank');
    return true;
  },

  async launchBrowserExtension(browserId: string): Promise<boolean> {
    const electron = getElectronAPI();
    if (electron && electron.launchBrowserExtension) {
      return await electron.launchBrowserExtension(browserId);
    }
    return true;
  },

  async openExtensionFolder(): Promise<{ success: boolean; path?: string }> {
    const electron = getElectronAPI();
    if (electron && electron.openExtensionFolder) {
      return await electron.openExtensionFolder();
    }
    return { success: true, path: 'extension' };
  },

  async exportExtensionToDownloads(): Promise<{ success: boolean; path?: string }> {
    const electron = getElectronAPI();
    if (electron && electron.exportExtensionToDownloads) {
      return await electron.exportExtensionToDownloads();
    }
    return { success: true, path: 'Downloads/TurboGrab-Extension' };
  },

  async getExtensionPath(): Promise<string> {
    const electron = getElectronAPI();
    if (electron && electron.getExtensionPath) {
      return await electron.getExtensionPath();
    }
    return 'extension';
  },

  async selectDirectory(defaultPath?: string): Promise<string | null> {
    const electron = getElectronAPI();
    if (electron && electron.selectDirectory) {
      return await electron.selectDirectory(defaultPath);
    }
    return null;
  },

  async consumePendingPrompts(): Promise<InterceptPayload[]> {
    const electron = getElectronAPI();
    if (electron && electron.consumePendingPrompts) {
      const list = await electron.consumePendingPrompts();
      return Array.isArray(list) ? list : [];
    }
    return [];
  },

  onPromptDownloadLocation(callback: (payload: InterceptPayload) => void): () => void {
    const electron = getElectronAPI();
    if (electron && electron.onPromptDownloadLocation) {
      return electron.onPromptDownloadLocation(callback);
    }
    return () => {};
  },

  isTelegramUrl(rawInput: string): boolean {
    const trimmed = String(rawInput || '').trim();
    if (!trimmed) return false;
    if (/^tg:\/\//i.test(trimmed) || /^@[a-zA-Z][a-zA-Z0-9_]{2,}$/.test(trimmed)) return true;
    try {
      const host = new URL(trimmed).hostname.toLowerCase();
      return (
        host === 't.me' ||
        host.endsWith('.t.me') ||
        host === 'telegram.me' ||
        host.endsWith('.telegram.me') ||
        host === 'telegram.dog' ||
        host === 'web.telegram.org' ||
        host.endsWith('.telegram.org')
      );
    } catch {
      return false;
    }
  },

  async telegramGetStatus(): Promise<TelegramStatus> {
    const electron = getElectronAPI();
    if (electron && electron.telegramGetStatus) {
      return await electron.telegramGetStatus();
    }
    return {
      engineInstalled: false,
      engineVersion: null,
      authState: 'unauthenticated',
      connected: false,
      installed: false,
      chatCount: 0,
    };
  },

  async telegramInstallEngine(): Promise<{ installed: boolean; path?: string; status?: TelegramStatus }> {
    const electron = getElectronAPI();
    if (electron && electron.telegramInstallEngine) {
      return await electron.telegramInstallEngine();
    }
    return { installed: false };
  },

  async telegramLoginStartPhone(phone: string): Promise<{ started: boolean; step: string }> {
    const electron = getElectronAPI();
    if (electron && electron.telegramLoginStartPhone) {
      return await electron.telegramLoginStartPhone(phone);
    }
    throw new Error('Telegram login requires the TurboGrab desktop app');
  },

  async telegramLoginSubmitCode(code: string): Promise<{ submitted: boolean }> {
    const electron = getElectronAPI();
    if (electron && electron.telegramLoginSubmitCode) {
      return await electron.telegramLoginSubmitCode(code);
    }
    throw new Error('Telegram login requires the TurboGrab desktop app');
  },

  async telegramLoginSubmit2fa(password: string): Promise<{ submitted: boolean }> {
    const electron = getElectronAPI();
    if (electron && electron.telegramLoginSubmit2fa) {
      return await electron.telegramLoginSubmit2fa(password);
    }
    throw new Error('Telegram login requires the TurboGrab desktop app');
  },

  async telegramLoginStartQr(): Promise<{ started: boolean; step: string }> {
    const electron = getElectronAPI();
    if (electron && electron.telegramLoginStartQr) {
      return await electron.telegramLoginStartQr();
    }
    throw new Error('Telegram login requires the TurboGrab desktop app');
  },

  async telegramLoginImportDesktop(opts?: { passcode?: string; desktopPath?: string }): Promise<{ ok: boolean; error?: string; status?: TelegramStatus }> {
    const electron = getElectronAPI();
    if (electron && electron.telegramLoginImportDesktop) {
      return await electron.telegramLoginImportDesktop(opts || {});
    }
    throw new Error('Telegram login requires the TurboGrab desktop app');
  },

  async telegramCancelLogin(): Promise<void> {
    const electron = getElectronAPI();
    if (electron && electron.telegramCancelLogin) {
      await electron.telegramCancelLogin();
    }
  },

  async telegramLogout(): Promise<{ loggedOut: boolean }> {
    const electron = getElectronAPI();
    if (electron && electron.telegramLogout) {
      return await electron.telegramLogout();
    }
    return { loggedOut: true };
  },

  async telegramListChats(): Promise<TelegramChatItem[]> {
    const electron = getElectronAPI();
    if (electron && electron.telegramListChats) {
      const list = await electron.telegramListChats();
      return Array.isArray(list) ? list : [];
    }
    return [];
  },

  onTelegramAuthStep(callback: (payload: TelegramAuthStepPayload) => void): () => void {
    const electron = getElectronAPI();
    if (electron && electron.onTelegramAuthStep) {
      return electron.onTelegramAuthStep(callback);
    }
    return () => {};
  },

  onTelegramInstallProgress(callback: (payload: { phase: string; engine: string }) => void): () => void {
    const electron = getElectronAPI();
    if (electron && electron.onTelegramInstallProgress) {
      return electron.onTelegramInstallProgress(callback);
    }
    return () => {};
  },
};
