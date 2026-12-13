const { app, BrowserWindow, ipcMain, shell, clipboard, Notification, dialog, Tray, Menu, nativeImage } = require('electron');

// Ensure persistent userData resolves to TurboGrab across NSIS & Portable builds
app.setName('TurboGrab');

// Prevent duplicate instances sharing the same userData lock
const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
  app.exit(0);
  process.exit(0);
}

// Disable GPU disk cache lock conflicts
app.commandLine.appendSwitch('disable-gpu-shader-disk-cache');

const http = require('http');
const path = require('path');
const fs = require('fs');
if (!process.env.TURBOGRAB_USER_DATA_DIR) {
  process.env.TURBOGRAB_USER_DATA_DIR = app.getPath('userData');
}
const downloadManager = require('./engine/downloadManager.cjs');
const {
  PORT: BRIDGE_PORT,
  initWsServer,
  closeWsServer,
  setInterceptHandler,
  broadcastWsEvent,
  getHealthPayload
} = require('./engine/wsServer.cjs');
const db = require('./engine/db.cjs');
const browserDetector = require('./engine/browserDetector.cjs');
const engineManager = require('./engine/engineManager.cjs');
const { tdlWorkerQueue } = require('./engine/tdlWorker.cjs');
const { telegramAuthSession } = require('./engine/telegramAuth.cjs');
const urlRouter = require('./engine/urlRouter.cjs');

let mainWindow = null;
let tray = null;
let trayTooltipTimer = null;
let hasShownTrayNotice = false;
let isQuitting = false;
let isPromptListenerReady = false;
let latestBridgeStatus = { bound: false, port: BRIDGE_PORT, pid: process.pid };
const pendingPromptQueue = [];
const MAX_PENDING_PROMPTS = 50;
const VITE_DEV_URL = process.env.VITE_DEV_SERVER_URL || 'http://localhost:1420/';
const START_IN_BACKGROUND = process.argv.includes('--background') || process.argv.includes('--hidden');

// Minimal 16x16 indigo PNG fallback so tray creation never fails if icon files are unavailable
const FALLBACK_TRAY_ICON_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAWUlEQVR42mNgGGjACMWMWPxfSEgIGz98+BAbHyf+8OGDLwMDA3Y+Li4un0EMwM2Pnz9/fsbGR8kPnz59wiYOk4crQMn4cE0yB2I2ZGF8eYCNj1+C0A0AAK+kJ2xG6lZ7AAAAAElFTkSuQmCC';

function syncAutoStartSetting(enabled) {
  if (process.platform !== 'win32' || process.env.TURBOGRAB_HEADLESS_TEST === '1') {
    return;
  }
  try {
    const args = app.isPackaged ? ['--background'] : [path.resolve(__dirname, '..'), '--background'];
    app.setLoginItemSettings({
      openAtLogin: Boolean(enabled),
      path: process.execPath,
      args
    });
  } catch (err) {
    console.warn('[TurboGrab AutoStart Notice]:', err.message);
  }
}

function showMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    return createWindow();
  }
  try {
    mainWindow.setSkipTaskbar(false);
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  } catch (_) {}
  return Promise.resolve();
}

function hideWindowToTray(event) {
  const t = createTrayIfNeeded();
  if (!t) return false;
  if (event) event.preventDefault();
  try {
    mainWindow.setSkipTaskbar(true);
    mainWindow.hide();
    if (!hasShownTrayNotice && process.platform === 'win32') {
      hasShownTrayNotice = true;
      try {
        t.displayBalloon({
          iconType: 'info',
          title: 'TurboGrab Running in Background',
          content: 'Downloads and browser interception stay active in the system tray.'
        });
      } catch (_) {}
    }
  } catch (_) {}
  return true;
}

function updateTrayTooltip() {
  if (!tray) return;
  try {
    const stats = downloadManager.getStats();
    const active = Number(stats && stats.active_downloads) || 0;
    const speedBps = Number(stats && stats.global_speed_bps) || 0;
    if (active > 0) {
      const speedMb = (speedBps / (1024 * 1024)).toFixed(2);
      tray.setToolTip(`TurboGrab 1.2 • ${active} active (${speedMb} MB/s) — Background`);
    } else {
      tray.setToolTip(`TurboGrab 1.2 • Running in background (127.0.0.1:${BRIDGE_PORT})`);
    }
  } catch (_) {}
}

function getUnpackedRoot() {
  if (app.isPackaged) {
    const unpacked = path.join(process.resourcesPath, 'app.asar.unpacked');
    if (fs.existsSync(unpacked)) {
      return unpacked;
    }
  }
  return path.join(__dirname, '..');
}

function getExtensionDir() {
  return path.join(getUnpackedRoot(), 'extension');
}

function probeHttpReady(targetUrl, timeoutMs = 450) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (ok) => {
      if (!settled) {
        settled = true;
        resolve(ok);
      }
    };
    try {
      const req = http.get(targetUrl, { timeout: timeoutMs }, (res) => {
        res.resume();
        done(res.statusCode >= 200 && res.statusCode < 500);
      });
      req.on('error', () => done(false));
      req.on('timeout', () => {
        req.destroy();
        done(false);
      });
    } catch (_) {
      done(false);
    }
  });
}

async function waitForHttpReady(targetUrl, maxWaitMs = 15000) {
  const deadline = Date.now() + maxWaitMs;
  while (Date.now() < deadline) {
    if (await probeHttpReady(targetUrl, 500)) {
      return true;
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  return false;
}

async function resolveRendererTarget() {
  const distIndex = path.join(__dirname, '..', 'dist', 'index.html');
  const distExists = fs.existsSync(distIndex);

  if (app.isPackaged) {
    return distExists
      ? { mode: 'production', type: 'file', target: distIndex }
      : { mode: 'production', type: 'error', reason: `Packaged build missing renderer bundle at ${distIndex}` };
  }

  const forcedMode = (process.env.TURBOGRAB_MODE || process.env.NODE_ENV || '').toLowerCase();
  const forceDev = forcedMode === 'development' || process.argv.includes('--dev');
  const forceProd = forcedMode === 'production' || process.argv.includes('--prod');

  if (forceProd) {
    return distExists
      ? { mode: 'production', type: 'file', target: distIndex }
      : {
          mode: 'production',
          type: 'error',
          reason: `Production mode requested, but dist/index.html was not found. Run "npm run build" first.`
        };
  }

  if (forceDev) {
    const devReady = await waitForHttpReady(VITE_DEV_URL, 15000);
    if (devReady) {
      return { mode: 'development', type: 'url', target: VITE_DEV_URL };
    }
    return {
      mode: 'development',
      type: 'error',
      reason: `Development mode could not connect to Vite dev server at ${VITE_DEV_URL}. Start it with "npm run dev".`
    };
  }

  // Automatic unpackaged mode: prefer live Vite dev server if running so stale dist/ never shadows active development
  if (await probeHttpReady(VITE_DEV_URL, 450)) {
    return { mode: 'development', type: 'url', target: VITE_DEV_URL };
  }
  if (distExists) {
    return { mode: 'production', type: 'file', target: distIndex };
  }

  return {
    mode: 'development',
    type: 'error',
    reason: `Neither Vite dev server (${VITE_DEV_URL}) nor production build (${distIndex}) is available. Run "npm run dev" or "npm run build" before starting Electron.`
  };
}

function showFatalStartupError(title, detail) {
  console.error(`[TurboGrab Startup Error] ${title}: ${detail}`);
  if (process.env.TURBOGRAB_HEADLESS_TEST !== '1') {
    try {
      dialog.showErrorBox(title, detail);
    } catch (_) {}
  }
}

function getAppIconPath() {
  const candidates = [
    path.join(__dirname, '..', 'build', 'icon.png'),
    path.join(__dirname, '..', 'build', 'icon.ico'),
    path.join(getUnpackedRoot(), 'build', 'icon.png'),
    path.join(getExtensionDir(), 'icons', 'icon128.png'),
    path.join(getExtensionDir(), 'icons', 'icon32.png')
  ];
  return candidates.find((p) => fs.existsSync(p)) || null;
}

function createTrayIfNeeded() {
  if (tray) return tray;
  try {
    const iconCandidates = [
      path.join(__dirname, '..', 'build', 'icon.png'),
      path.join(getUnpackedRoot(), 'build', 'icon.png'),
      path.join(getExtensionDir(), 'icons', 'icon32.png'),
      path.join(getExtensionDir(), 'icons', 'icon48.png'),
      path.join(getExtensionDir(), 'icons', 'icon16.png'),
      path.join(getExtensionDir(), 'icons', 'icon128.png')
    ];
    const iconPath = iconCandidates.find((p) => fs.existsSync(p));
    let image = iconPath ? nativeImage.createFromPath(iconPath) : nativeImage.createFromDataURL(FALLBACK_TRAY_ICON_DATA_URL);
    if (!image || image.isEmpty()) {
      image = nativeImage.createFromDataURL(FALLBACK_TRAY_ICON_DATA_URL);
    }

    tray = new Tray(image);
    updateTrayTooltip();
    const contextMenu = Menu.buildFromTemplate([
      {
        label: 'Open TurboGrab',
        click: () => {
          showMainWindow().catch(() => {});
        }
      },
      { type: 'separator' },
      {
        label: 'Pause All Downloads',
        click: () => downloadManager.bulkPause()
      },
      {
        label: 'Resume All Downloads',
        click: () => downloadManager.bulkResume()
      },
      { type: 'separator' },
      {
        label: 'Exit Completely',
        click: () => {
          isQuitting = true;
          app.quit();
        }
      }
    ]);
    tray.setContextMenu(contextMenu);
    tray.on('click', () => {
      showMainWindow().catch(() => {});
    });
    tray.on('double-click', () => {
      showMainWindow().catch(() => {});
    });
    if (!trayTooltipTimer) {
      trayTooltipTimer = setInterval(updateTrayTooltip, 3000);
      if (trayTooltipTimer.unref) trayTooltipTimer.unref();
    }
    return tray;
  } catch (err) {
    console.warn('[TurboGrab Tray Notice]:', err.message);
    return null;
  }
}

function enqueuePendingPrompt(payload) {
  if (!payload || !payload.url) return;
  if (pendingPromptQueue.length >= MAX_PENDING_PROMPTS) {
    pendingPromptQueue.shift();
  }
  pendingPromptQueue.push(payload);
}

// Log unexpected uncaught exceptions clearly without hiding real bugs
process.on('uncaughtException', (err) => {
  console.error('[TurboGrab Uncaught Exception]:', err && err.stack ? err.stack : err);
});

async function createWindow() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
    return;
  }

  const resolvedTarget = await resolveRendererTarget();
  if (resolvedTarget.type === 'error') {
    showFatalStartupError('TurboGrab Renderer Unavailable', resolvedTarget.reason);
    isQuitting = true;
    app.exit(1);
    return;
  }

  isPromptListenerReady = false;
  const themeSetting = (() => {
    try { return db.getSetting('theme') || 'dark'; } catch (_) { return 'dark'; }
  })();

  const windowIcon = getAppIconPath();
  mainWindow = new BrowserWindow({
    width: 1240,
    height: 840,
    minWidth: 900,
    minHeight: 640,
    show: true,
    ...(windowIcon ? { icon: windowIcon } : {}),
    title: 'TurboGrab • Smart Download Manager',
    backgroundColor: themeSetting === 'light' ? '#FAFAFA' : '#09090B',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      nodeIntegration: false,
      contextIsolation: true,
      // SECURITY: full renderer sandbox. The preload script only uses
      // contextBridge + ipcRenderer, both of which are available in sandboxed
      // preloads, so no functionality is lost.
      sandbox: true
    }
  });

  mainWindow.setMenuBarVisibility(false);

  mainWindow.once('ready-to-show', () => {
    try {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.show();
        mainWindow.focus();
      }
    } catch (_) {}
  });

  // Capture renderer console logs using modern Electron Event<WebContentsConsoleMessageEventParams> signature
  mainWindow.webContents.on('console-message', (details) => {
    const msg = details && typeof details === 'object' ? details.message : String(details || '');
    console.log(`[Renderer]: ${msg}`);
  });

  // Restrict in-app navigation and route external window requests cleanly
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url && (url.startsWith('http://') || url.startsWith('https://'))) {
      shell.openExternal(url).catch(() => {});
    }
    return { action: 'deny' };
  });

  mainWindow.webContents.on('will-navigate', (event, targetUrl) => {
    const allowedLocal =
      targetUrl.startsWith('file://') ||
      targetUrl.startsWith('http://localhost:1420') ||
      targetUrl.startsWith('http://127.0.0.1:1420');
    if (!allowedLocal) {
      event.preventDefault();
      if (targetUrl.startsWith('http://') || targetUrl.startsWith('https://')) {
        shell.openExternal(targetUrl).catch(() => {});
      }
    }
  });

  mainWindow.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    if (!isMainFrame || errorCode === -3) return; // Ignore aborted/subframe loads
    showFatalStartupError(
      'TurboGrab Failed to Load UI',
      `Mode: ${resolvedTarget.mode}\nTarget: ${validatedURL || resolvedTarget.target}\nError (${errorCode}): ${errorDescription}`
    );
    if (mainWindow && !mainWindow.isDestroyed()) {
      isQuitting = true;
      mainWindow.destroy();
    }
    app.exit(1);
  });

  mainWindow.webContents.on('did-start-loading', () => {
    isPromptListenerReady = false;
  });

  mainWindow.on('minimize', (event) => {
    try {
      if (db.getSetting('minimize_to_tray') !== 'false') {
        hideWindowToTray(event);
      }
    } catch (_) {}
  });

  mainWindow.on('close', (event) => {
    if (!isQuitting) {
      try {
        if (db.getSetting('minimize_to_tray') !== 'false') {
          hideWindowToTray(event);
        }
      } catch (_) {}
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
    isPromptListenerReady = false;
  });

  console.log(`[TurboGrab] Launching UI (${resolvedTarget.mode}): ${resolvedTarget.target}`);
  if (resolvedTarget.type === 'file') {
    await mainWindow.loadFile(resolvedTarget.target);
  } else {
    await mainWindow.loadURL(resolvedTarget.target);
  }
}

app.on('second-instance', (_event, commandLine) => {
  const launchedHidden = Array.isArray(commandLine) && (commandLine.includes('--background') || commandLine.includes('--hidden'));
  if (!launchedHidden) {
    showMainWindow().catch(() => {});
  }
});

app.whenReady().then(async () => {
  // 1. Initialize WebSocket Bridge on 127.0.0.1:48123 for browser extension
  latestBridgeStatus = await initWsServer();
  if (!latestBridgeStatus.bound) {
    if (latestBridgeStatus.ownerType === 'turbograb') {
      const msg = `Another TurboGrab instance (PID ${latestBridgeStatus.ownerPid || 'unknown'}) already owns bridge 127.0.0.1:${BRIDGE_PORT}. Exiting duplicate window cleanly.`;
      console.warn(`[TurboGrab Notice] ${msg}`);
      if (process.env.TURBOGRAB_HEADLESS_TEST !== '1') {
        try {
          dialog.showMessageBoxSync({
            type: 'info',
            title: 'TurboGrab Already Running',
            message: 'TurboGrab is already running in the background or another window.',
            detail: msg
          });
        } catch (_) {}
      }
      isQuitting = true;
      app.exit(0);
      return;
    }

    showFatalStartupError(
      'TurboGrab Bridge Port Conflict',
      `Port 127.0.0.1:${BRIDGE_PORT} is already in use by another application (${latestBridgeStatus.error || latestBridgeStatus.reason}). Close the conflicting service before launching TurboGrab.`
    );
    isQuitting = true;
    app.exit(1);
    return;
  }

  // Create tray icon & sync Windows background startup like IDM
  try {
    if (db.getSetting('minimize_to_tray') !== 'false') {
      createTrayIfNeeded();
    }
    if (app.isPackaged) {
      syncAutoStartSetting(db.getSetting('start_with_windows') !== 'false');
    }
  } catch (_) {}

  // Background silent updater for external CLI engines (yt-dlp & tdl)
  try {
    engineManager.startAutoUpdater();
  } catch (_) {}

  const emitTelegramAuthStep = (payload) => {
    try {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('telegram-auth-step', payload);
      }
    } catch (_) {}
  };

  // Telegram (tdl) Backend IPC Handlers
  ipcMain.handle('tdl_auth_status', async () => {
    return await tdlWorkerQueue.checkAuthStatus(engineManager);
  });
  ipcMain.handle('telegram_get_status', async () => {
    return await tdlWorkerQueue.checkAuthStatus(engineManager);
  });
  ipcMain.handle('telegram_install_engine', async () => {
    const binPath = await engineManager.ensureEngine('tdl', (prog) => {
      try {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('telegram-install-progress', prog);
        }
      } catch (_) {}
    });
    return { installed: Boolean(binPath), path: binPath, status: await tdlWorkerQueue.checkAuthStatus(engineManager) };
  });
  ipcMain.handle('telegram_login_start_phone', async (_event, phone) => {
    return await telegramAuthSession.startPhoneLogin(phone, emitTelegramAuthStep);
  });
  ipcMain.handle('telegram_login_submit_code', async (_event, code) => {
    return telegramAuthSession.submitCode(code);
  });
  ipcMain.handle('telegram_login_submit_2fa', async (_event, password) => {
    return telegramAuthSession.submit2fa(password);
  });
  ipcMain.handle('telegram_login_start_qr', async () => {
    return await telegramAuthSession.startQrLogin(emitTelegramAuthStep);
  });
  ipcMain.handle('tdl_start_qr_login', async () => {
    return await telegramAuthSession.startQrLogin(emitTelegramAuthStep);
  });
  ipcMain.handle('telegram_login_import_desktop', async (_event, opts) => {
    return await telegramAuthSession.importDesktop(opts || {}, emitTelegramAuthStep);
  });
  ipcMain.handle('telegram_cancel_login', async () => {
    telegramAuthSession.cancelLogin(emitTelegramAuthStep);
    return { cancelled: true };
  });
  ipcMain.handle('telegram_list_chats', async () => {
    return await tdlWorkerQueue.listChats(engineManager);
  });
  const handleTelegramLogout = async () => {
    telegramAuthSession.cancelLogin(emitTelegramAuthStep);
    // Cancel any active or queued Telegram downloads before wiping tdl_storage
    for (const [dlId, dlItem] of Array.from(downloadManager.downloads.entries())) {
      if (urlRouter.classifyUrl(dlItem.url).engine === 'tdl') {
        await downloadManager.cancelDownload(dlId, false).catch(() => {});
      }
    }
    return await tdlWorkerQueue.logout(engineManager);
  };
  ipcMain.handle('telegram_logout', handleTelegramLogout);
  ipcMain.handle('tdl_logout', handleTelegramLogout);

  // Route intercepted downloads from browser extension to UI modal if ask_download_location is enabled
  setInterceptHandler((payload) => {
    if (!payload || !payload.url) return false;

    if (!mainWindow || mainWindow.isDestroyed()) {
      enqueuePendingPrompt(payload);
      if (app.isReady()) {
        showMainWindow().catch(() => {});
      }
      return true;
    }

    showMainWindow().catch(() => {});

    if (isPromptListenerReady && !mainWindow.webContents.isLoading()) {
      mainWindow.webContents.send('prompt-download-location', payload);
    } else {
      enqueuePendingPrompt(payload);
    }
    return true;
  });

  // Desktop Native Notifications
  downloadManager.onNotification = (type, item) => {
    try {
      const notifySetting = db.getSetting('notify_on_complete');
      if (notifySetting === 'false') return;
      if (Notification.isSupported()) {
        if (type === 'completed') {
          new Notification({
            title: 'TurboGrab • Download Complete',
            body: `${item.filename} has finished downloading!`,
            silent: false
          }).show();
        } else if (type === 'error') {
          new Notification({
            title: 'TurboGrab • Download Failed',
            body: `${item.filename}: ${item.error_message || 'An error occurred'}`,
            silent: false
          }).show();
        }
      }
    } catch (_) {}
  };

  // 2. Setup IPC Handlers
  ipcMain.handle('get-all-downloads', () => {
    return downloadManager.getAll();
  });

  ipcMain.handle('get-queue-stats', () => {
    return downloadManager.getStats();
  });

  ipcMain.handle('start-download', async (_, params) => {
    return await downloadManager.startDownload(params);
  });

  ipcMain.handle('start-batch-downloads', async (_, items) => {
    return await downloadManager.startBatch(items);
  });

  ipcMain.handle('pause-download', (_, id) => {
    return downloadManager.pauseDownload(id);
  });

  ipcMain.handle('resume-download', (_, id) => {
    return downloadManager.resumeDownload(id);
  });

  ipcMain.handle('retry-download', (_, id) => {
    return downloadManager.resumeDownload(id);
  });

  ipcMain.handle('cancel-download', async (_, id, deleteFile) => {
    await downloadManager.cancelDownload(id, !!deleteFile);
    return true;
  });

  ipcMain.handle('bulk-pause', () => {
    downloadManager.bulkPause();
    return true;
  });

  ipcMain.handle('bulk-resume', () => {
    downloadManager.bulkResume();
    return true;
  });

  ipcMain.handle('bulk-delete', async (_, completedOnly) => {
    await downloadManager.bulkDelete(completedOnly);
    return true;
  });

  ipcMain.handle('consume-pending-prompts', () => {
    isPromptListenerReady = true;
    return pendingPromptQueue.splice(0, pendingPromptQueue.length);
  });

  ipcMain.handle('check-bridge-status', () => {
    return {
      ...getHealthPayload(),
      bound: Boolean(latestBridgeStatus && latestBridgeStatus.bound)
    };
  });

  ipcMain.handle('probe-media', async (_, url, opts) => {
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    return await downloadManager.probeMediaFormats(url, {
      ...safeOpts,
      allowYtDlpFallback: true
    });
  });

  ipcMain.handle('open-folder', async (_, filepath) => {
    if (filepath && fs.existsSync(filepath)) {
      if (fs.statSync(filepath).isDirectory()) {
        const err = await shell.openPath(filepath);
        if (err) throw new Error(err);
      } else {
        shell.showItemInFolder(filepath);
      }
      return true;
    }
    const parentDir = filepath ? path.dirname(filepath) : null;
    const defaultDir = db.getSetting('default_download_folder') || app.getPath('downloads');
    const fallbackDir = parentDir && fs.existsSync(parentDir)
      ? parentDir
      : defaultDir;
    const err = await shell.openPath(fallbackDir);
    if (err) throw new Error(err);
    return true;
  });

  ipcMain.handle('open-file', async (_, filepath) => {
    if (!filepath || !fs.existsSync(filepath)) {
      return false;
    }
    const err = await shell.openPath(filepath);
    if (err) throw new Error(err);
    return true;
  });

  ipcMain.handle('select-directory', async (_, defaultPath) => {
    if (!mainWindow) return null;
    const fallbackDefault = db.getSetting('default_download_folder') || app.getPath('downloads');
    const result = await dialog.showOpenDialog(mainWindow, {
      title: 'Select Destination Folder',
      defaultPath: defaultPath && fs.existsSync(defaultPath) ? defaultPath : fallbackDefault,
      properties: ['openDirectory', 'createDirectory']
    });
    if (!result.canceled && result.filePaths && result.filePaths.length > 0) {
      return result.filePaths[0];
    }
    return null;
  });

  ipcMain.handle('set-speed-limit', (_, limitBps) => {
    const numeric = Math.max(0, Number(limitBps) || 0);
    downloadManager.speedLimitBps = numeric;
    db.setSetting('speed_limit_bps', numeric);
    downloadManager.updateSetting('speed_limit_bps', numeric);
    return true;
  });

  // History
  ipcMain.handle('get-history', (_, search, category, limit) => {
    return db.getHistory(search, category, limit);
  });

  ipcMain.handle('clear-history', () => {
    db.clearHistory();
    return true;
  });

  // Categories
  ipcMain.handle('get-categories', () => {
    return db.getCategories();
  });

  ipcMain.handle('save-category', (_, cat) => {
    db.saveCategory(cat);
    return true;
  });

  ipcMain.handle('delete-category', (_, id) => {
    db.deleteCategory(id);
    return true;
  });

  // Settings
  ipcMain.handle('get-settings', () => {
    return db.getAllSettings();
  });

  ipcMain.handle('set-setting', (_, key, value) => {
    db.setSetting(key, value);
    downloadManager.updateSetting(key, value);
    if (key === 'auto_intercept_browser') {
      broadcastWsEvent({
        type: 'SETTING_UPDATED',
        key: 'auto_intercept_browser',
        value: String(value) !== 'false'
      });
    } else if (key === 'minimize_to_tray' && String(value) === 'true') {
      createTrayIfNeeded();
    } else if (key === 'minimize_to_tray' && String(value) === 'false') {
      if (tray) {
        try { tray.destroy(); } catch (_) {}
        tray = null;
      }
      if (trayTooltipTimer) {
        clearInterval(trayTooltipTimer);
        trayTooltipTimer = null;
      }
      if (mainWindow && !mainWindow.isVisible()) {
        showMainWindow().catch(() => {});
      }
    } else if (key === 'start_with_windows') {
      syncAutoStartSetting(String(value) !== 'false');
    }
    return true;
  });

  // Scheduled Tasks
  ipcMain.handle('get-scheduled-tasks', () => {
    return db.getScheduledTasks();
  });

  ipcMain.handle('add-scheduled-task', (_, task) => {
    db.addScheduledTask(task);
    return true;
  });

  ipcMain.handle('delete-scheduled-task', (_, id) => {
    db.deleteScheduledTask(id);
    return true;
  });

  // Analytics
  ipcMain.handle('get-analytics', () => {
    return db.getAnalytics();
  });

  // Clipboard & Window
  ipcMain.handle('read-clipboard-text', () => {
    return clipboard.readText();
  });

  ipcMain.handle('toggle-mini-mode', (_, mini) => {
    if (!mainWindow) return false;
    if (mini) {
      mainWindow.setSize(440, 260);
      mainWindow.setAlwaysOnTop(true);
      mainWindow.setResizable(false);
    } else {
      mainWindow.setSize(1240, 840);
      mainWindow.setAlwaysOnTop(false);
      mainWindow.setResizable(true);
      mainWindow.center();
    }
    return true;
  });

  // Browser Detection & Native Messaging Integration
  ipcMain.handle('detect-browsers', () => {
    return browserDetector.detectInstalledBrowsers();
  });

  ipcMain.handle('get-system-info', () => {
    return browserDetector.getSystemInfo();
  });

  ipcMain.handle('register-native-host', (_, extensionId) => {
    const storedExtId = extensionId || db.getSetting('chrome_extension_id') || '';
    if (extensionId && browserDetector.isValidChromeExtensionId(extensionId)) {
      db.setSetting('chrome_extension_id', extensionId.trim());
    }
    return browserDetector.registerNativeHost(getUnpackedRoot(), { extensionId: storedExtId });
  });

  ipcMain.handle('check-for-updates', async () => {
    return {
      currentVersion: app.getVersion() || '1.2.0',
      latestVersion: '1.2.0',
      updateAvailable: false,
      releaseNotes: 'TurboGrab 1.2 (Windows x64) is running the latest production build.',
      releaseDate: new Date().toISOString()
    };
  });

  ipcMain.handle('open-external-url', (_, url) => {
    if (url && (url.startsWith('http://') || url.startsWith('https://'))) {
      shell.openExternal(url);
      return true;
    }
    return false;
  });

  ipcMain.handle('launch-browser-extension', (_, browserId) => {
    const browsers = browserDetector.detectInstalledBrowsers();
    const target = browsers.find(b => b.id === browserId && b.isInstalled);
    if (!target || !target.executablePath) return false;

    const extPath = getExtensionDir();
    if (!fs.existsSync(extPath)) {
      shell.openExternal(target.storeUrl).catch(() => {});
      return false;
    }
    const { spawn } = require('child_process');

    // 1. Open the extension folder in File Explorer so the user can easily select or drag it
    try {
      shell.openPath(extPath);
    } catch (_) {}

    // 2. Determine target browser's extension management URL
    let extUrl = 'chrome://extensions';
    if (target.id === 'edge') extUrl = 'edge://extensions';
    else if (target.id === 'brave') extUrl = 'brave://extensions';
    else if (target.id === 'opera') extUrl = 'opera://extensions';
    else if (target.id === 'firefox') extUrl = 'about:debugging#/runtime/this-firefox';

    // 3. Launch browser directly to the extension installation page
    try {
      const child = target.type === 'chromium'
        ? spawn(target.executablePath, [`--load-extension=${extPath}`, extUrl], { detached: true, stdio: 'ignore' })
        : spawn(target.executablePath, [extUrl], { detached: true, stdio: 'ignore' });
      child.unref();
      return true;
    } catch (e) {
      console.warn(`[TurboGrab] Could not launch ${target.name} directly, opening store URL:`, e.message);
      shell.openExternal(target.storeUrl);
      return false;
    }
  });

  ipcMain.handle('open-extension-folder', async () => {
    const extPath = getExtensionDir();
    if (!fs.existsSync(extPath)) {
      return { success: false, error: 'Browser extension folder is distributed separately and not bundled inside the packaged app.' };
    }
    try {
      await shell.openPath(extPath);
      return { success: true, path: extPath };
    } catch (e) {
      return { success: false, error: e.message };
    }
  });

  ipcMain.handle('export-extension-to-downloads', async () => {
    const srcExt = getExtensionDir();
    if (!fs.existsSync(srcExt)) {
      return { success: false, error: 'Browser extension folder is distributed separately and not bundled inside the packaged app.' };
    }
    const baseDir = db.getSetting('default_download_folder') || app.getPath('downloads');
    const destDir = path.join(baseDir, 'TurboGrab-Extension');
    try {
      if (!fs.existsSync(destDir)) {
        fs.mkdirSync(destDir, { recursive: true });
      }
      fs.cpSync(srcExt, destDir, { recursive: true });
      await shell.openPath(destDir);
      return { success: true, path: destDir };
    } catch (e) {
      return { success: false, error: e.message };
    }
  });

  ipcMain.handle('get-extension-path', () => {
    return getExtensionDir();
  });

  // 3. Create native desktop window unless explicitly started in background tray mode
  const allowTray = (() => {
    try { return db.getSetting('minimize_to_tray') !== 'false'; } catch (_) { return true; }
  })();
  if (!START_IN_BACKGROUND || !allowTray) {
    await createWindow();
  } else {
    console.log(`[TurboGrab] Running silently in Windows system tray (Bridge 127.0.0.1:${BRIDGE_PORT})`);
  }

  app.on('activate', () => {
    showMainWindow().catch(() => {});
  });
});

app.on('before-quit', () => {
  isQuitting = true;
  if (trayTooltipTimer) {
    clearInterval(trayTooltipTimer);
    trayTooltipTimer = null;
  }
  try { telegramAuthSession.cancelLogin(); } catch (_) {}
  try { engineManager.stopAutoUpdater(); } catch (_) {}
  try { downloadManager.bulkPause(); } catch (_) {}
  try { downloadManager.dispose(); } catch (_) {}
  if (tray) {
    try { tray.destroy(); } catch (_) {}
    tray = null;
  }
  closeWsServer();
});

app.on('window-all-closed', () => {
  const stayInTray = (() => {
    try { return db.getSetting('minimize_to_tray') !== 'false' && Boolean(tray) && !isQuitting; } catch (_) { return false; }
  })();
  if (stayInTray) return;

  isQuitting = true;
  closeWsServer();
  app.quit();
});

app.on('will-quit', () => {
  if (trayTooltipTimer) {
    clearInterval(trayTooltipTimer);
    trayTooltipTimer = null;
  }
  try { downloadManager.dispose(); } catch (_) {}
  closeWsServer();
});
