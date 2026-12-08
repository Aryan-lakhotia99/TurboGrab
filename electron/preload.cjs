const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('electronAPI', {
  getAllDownloads: () => ipcRenderer.invoke('get-all-downloads'),
  getQueueStats: () => ipcRenderer.invoke('get-queue-stats'),
  startDownload: (params) => ipcRenderer.invoke('start-download', params),
  startBatchDownloads: (items) => ipcRenderer.invoke('start-batch-downloads', items),
  pauseDownload: (id) => ipcRenderer.invoke('pause-download', id),
  resumeDownload: (id) => ipcRenderer.invoke('resume-download', id),
  retryDownload: (id) => ipcRenderer.invoke('retry-download', id),
  cancelDownload: (id, deleteFile) => ipcRenderer.invoke('cancel-download', id, deleteFile),
  checkBridgeStatus: () => ipcRenderer.invoke('check-bridge-status'),
  probeMedia: (url) => ipcRenderer.invoke('probe-media', url),
  bulkPause: () => ipcRenderer.invoke('bulk-pause'),
  bulkResume: () => ipcRenderer.invoke('bulk-resume'),
  bulkDelete: (completedOnly) => ipcRenderer.invoke('bulk-delete', completedOnly),
  openFolder: (filepath) => ipcRenderer.invoke('open-folder', filepath),
  openFile: (filepath) => ipcRenderer.invoke('open-file', filepath),
  setSpeedLimit: (limitBps) => ipcRenderer.invoke('set-speed-limit', limitBps),

  // History
  getHistory: (search, category, limit) => ipcRenderer.invoke('get-history', search, category, limit),
  clearHistory: () => ipcRenderer.invoke('clear-history'),

  // Categories
  getCategories: () => ipcRenderer.invoke('get-categories'),
  saveCategory: (cat) => ipcRenderer.invoke('save-category', cat),
  deleteCategory: (id) => ipcRenderer.invoke('delete-category', id),

  // Settings
  getAllSettings: () => ipcRenderer.invoke('get-settings'),
  setSetting: (key, value) => ipcRenderer.invoke('set-setting', key, value),

  // Scheduled Tasks
  getScheduledTasks: () => ipcRenderer.invoke('get-scheduled-tasks'),
  addScheduledTask: (task) => ipcRenderer.invoke('add-scheduled-task', task),
  deleteScheduledTask: (id) => ipcRenderer.invoke('delete-scheduled-task', id),

  // Analytics
  getAnalytics: () => ipcRenderer.invoke('get-analytics'),

  // Clipboard & Window
  readClipboardText: () => ipcRenderer.invoke('read-clipboard-text'),
  toggleMiniMode: (mini) => ipcRenderer.invoke('toggle-mini-mode', mini),

  // Folder Selector Dialog
  selectDirectory: (defaultPath) => ipcRenderer.invoke('select-directory', defaultPath),

  // Browser Interception Location Prompt Listener
  onPromptDownloadLocation: (callback) => {
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on('prompt-download-location', handler);
    return () => ipcRenderer.removeListener('prompt-download-location', handler);
  },
  consumePendingPrompts: () => ipcRenderer.invoke('consume-pending-prompts'),

  // Browser Integration & Native Messaging
  detectBrowsers: () => ipcRenderer.invoke('detect-browsers'),
  getSystemInfo: () => ipcRenderer.invoke('get-system-info'),
  registerNativeHost: (extensionId) => ipcRenderer.invoke('register-native-host', extensionId),
  checkForUpdates: () => ipcRenderer.invoke('check-for-updates'),
  openExternalUrl: (url) => ipcRenderer.invoke('open-external-url', url),
  launchBrowserExtension: (browserId) => ipcRenderer.invoke('launch-browser-extension', browserId),
  openExtensionFolder: () => ipcRenderer.invoke('open-extension-folder'),
  exportExtensionToDownloads: () => ipcRenderer.invoke('export-extension-to-downloads'),
  getExtensionPath: () => ipcRenderer.invoke('get-extension-path'),

  // Telegram (tdl) Integration
  telegramGetStatus: () => ipcRenderer.invoke('telegram_get_status'),
  telegramInstallEngine: () => ipcRenderer.invoke('telegram_install_engine'),
  telegramLoginStartPhone: (phone) => ipcRenderer.invoke('telegram_login_start_phone', phone),
  telegramLoginSubmitCode: (code) => ipcRenderer.invoke('telegram_login_submit_code', code),
  telegramLoginSubmit2fa: (password) => ipcRenderer.invoke('telegram_login_submit_2fa', password),
  telegramLoginStartQr: () => ipcRenderer.invoke('telegram_login_start_qr'),
  telegramLoginImportDesktop: (opts) => ipcRenderer.invoke('telegram_login_import_desktop', opts),
  telegramCancelLogin: () => ipcRenderer.invoke('telegram_cancel_login'),
  telegramLogout: () => ipcRenderer.invoke('telegram_logout'),
  telegramListChats: () => ipcRenderer.invoke('telegram_list_chats'),
  onTelegramAuthStep: (callback) => {
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on('telegram-auth-step', handler);
    return () => ipcRenderer.removeListener('telegram-auth-step', handler);
  },
  onTelegramInstallProgress: (callback) => {
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on('telegram-install-progress', handler);
    return () => ipcRenderer.removeListener('telegram-install-progress', handler);
  },
});
