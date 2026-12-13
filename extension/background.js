/* global chrome */
// TurboGrab MV3 Background Service Worker
// Manages WebSocket/HTTP/Native Messaging bridge to 127.0.0.1:48123 and safe download interception

const WS_PORT = 48123;
const HTTP_URL = `http://127.0.0.1:${WS_PORT}/`;
const PROBE_API_URL = `http://127.0.0.1:${WS_PORT}/api/probe`;
const DOWNLOAD_API_URL = `http://127.0.0.1:${WS_PORT}/api/download`;
const WS_URL = `ws://127.0.0.1:${WS_PORT}`;
const KEEPALIVE_ALARM = 'turbograb_bridge_keepalive';
const STORAGE_KEY_TAB_STREAMS = 'turbograb_tab_streams';
const MAX_STREAMS_PER_TAB = 50;
const PROBE_CACHE_TTL_MS = 8 * 60 * 1000;

let socket = null;
let reconnectTimer = null;
let isConnected = false;
let autoInterceptEnabled = true;
let lastBridgeCheck = 0;
let bridgeToken = '';
let bridgeInfo = {
  version: '1.0.0',
  engine: 'TurboGrab Download Engine v1.0',
  port: WS_PORT
};

// In-memory cache of tabId -> Array of detected media items (persisted to storage.session / storage.local)
const tabMediaStreams = new Map();
const pendingWsRequests = new Map();
const probedFormatsCache = new Map();
let hydrationPromise = null;
let persistQueue = Promise.resolve();

// Interceptable file extensions (Compressed, Documents/Office, Programs, Media, Graphics)
const INTERCEPT_EXTENSIONS = [
  // Compressed & Archives
  'zip', 'rar', '7z', 'tar', 'gz', 'bz2', 'xz', 'iso', 'img', 'bin',
  'cab', 'z', 'tgz', 'tbz2', 'txz', 'lz', 'lzma', 'lzh', 'arj', 'ace', 'uue', 'dmg',

  // Documents & Office (Word, PDF, Excel, PowerPoint, Text, eBooks)
  'pdf', 'doc', 'docx', 'docm', 'dot', 'dotx', 'rtf', 'txt',
  'xls', 'xlsx', 'xlsm', 'xlsb', 'xltx', 'csv', 'tsv',
  'ppt', 'pptx', 'pptm', 'pps', 'ppsx', 'potx',
  'odt', 'ods', 'odp', 'odg', 'odf', 'epub', 'mobi', 'azw', 'azw3',
  'pages', 'key', 'numbers', 'tex',

  // Programs, Packages & Installers
  'exe', 'msi', 'pkg', 'deb', 'rpm', 'apk', 'appimage',
  'jar', 'war', 'ipa', 'run', 'bat', 'cmd', 'vbs', 'msix', 'appx',

  // Video & Streams
  'mp4', 'mkv', 'avi', 'mov', 'flv', 'wmv', 'webm', 'm4v',
  '3gp', 'ts', 'm2ts', 'vob', 'ogv',

  // Audio
  'mp3', 'flac', 'wav', 'aac', 'ogg', 'm4a', 'wma', 'opus',
  'aiff', 'alac', 'mid', 'midi',

  // High-res Graphics & Data
  'torrent', 'dat', 'db', 'sqlite', 'sql', 'bak', 'psd', 'ai', 'eps'
];

// Content-Type / MIME patterns that should be intercepted
const INTERCEPT_MIME_PATTERNS = [
  'application/pdf',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml',
  'application/vnd.ms-powerpoint',
  'application/vnd.openxmlformats-officedocument.presentationml',
  'application/zip',
  'application/x-zip-compressed',
  'application/x-rar',
  'application/x-7z-compressed',
  'application/x-tar',
  'application/gzip',
  'application/x-bzip2',
  'application/x-xz',
  'application/x-iso9660-image',
  'application/x-msdownload',
  'application/x-executable',
  'application/x-msi',
  'application/vnd.android.package-archive',
  'application/java-archive',
  'application/x-apple-diskimage',
  'application/x-debian-package',
  'application/x-redhat-package-manager',
  'application/rtf',
  'text/rtf',
  'application/vnd.oasis.opendocument',
  'application/epub+zip',
  'video/',
  'audio/'
];

function getSessionStorageArea() {
  return (chrome.storage && chrome.storage.session) ? chrome.storage.session : chrome.storage.local;
}

function storageGet(area, keys) {
  return new Promise((resolve) => {
    try {
      area.get(keys, (res) => {
        if (chrome.runtime.lastError) {
          resolve({});
        } else {
          resolve(res || {});
        }
      });
    } catch (_) {
      resolve({});
    }
  });
}

function storageSet(area, obj) {
  return new Promise((resolve) => {
    try {
      area.set(obj, () => {
        void chrome.runtime.lastError;
        resolve();
      });
    } catch (_) {
      resolve();
    }
  });
}

// Hydrate persistent state whenever service worker wakes up
function ensureHydrated() {
  if (hydrationPromise) return hydrationPromise;
  hydrationPromise = (async () => {
    const localData = await storageGet(chrome.storage.local, [
      'autoIntercept',
      'autoInterceptEnabled',
      'isConnected',
      'lastBridgeCheck',
      'bridgeInfo',
      'bridgeToken'
    ]);

    if (typeof localData.autoInterceptEnabled === 'boolean') {
      autoInterceptEnabled = localData.autoInterceptEnabled;
    } else if (typeof localData.autoIntercept === 'boolean') {
      autoInterceptEnabled = localData.autoIntercept;
    }

    if (typeof localData.isConnected === 'boolean') {
      isConnected = localData.isConnected;
    }
    if (typeof localData.lastBridgeCheck === 'number') {
      lastBridgeCheck = localData.lastBridgeCheck;
    }
    if (localData.bridgeInfo && typeof localData.bridgeInfo === 'object') {
      bridgeInfo = { ...bridgeInfo, ...localData.bridgeInfo };
    }
    if (typeof localData.bridgeToken === 'string') {
      bridgeToken = localData.bridgeToken;
    }

    const sessionData = await storageGet(getSessionStorageArea(), [STORAGE_KEY_TAB_STREAMS]);
    const savedMap = sessionData[STORAGE_KEY_TAB_STREAMS];
    if (savedMap && typeof savedMap === 'object') {
      for (const [tabKey, list] of Object.entries(savedMap)) {
        const numericTabId = Number(tabKey);
        if (!Number.isNaN(numericTabId) && Array.isArray(list)) {
          tabMediaStreams.set(numericTabId, list);
        }
      }
    }
  })();
  return hydrationPromise;
}

function persistTabStreams() {
  persistQueue = persistQueue.then(async () => {
    const serialized = {};
    for (const [tabId, list] of tabMediaStreams.entries()) {
      if (Array.isArray(list) && list.length > 0) {
        serialized[String(tabId)] = list.slice(-MAX_STREAMS_PER_TAB);
      }
    }
    await storageSet(getSessionStorageArea(), { [STORAGE_KEY_TAB_STREAMS]: serialized });
  }).catch(() => {});
  return persistQueue;
}

function persistBridgeState() {
  return storageSet(chrome.storage.local, {
    autoIntercept: autoInterceptEnabled,
    autoInterceptEnabled,
    isConnected,
    lastBridgeCheck,
    bridgeInfo
  });
}

function generateRequestId() {
  return `req_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

function isYouTubePageUrl(url) {
  if (!url || typeof url !== 'string') return false;
  try {
    const u = new URL(url);
    const host = u.hostname.toLowerCase();
    return (
      host === 'youtu.be' ||
      host === 'youtube.com' ||
      host.endsWith('.youtube.com')
    );
  } catch (_) {
    return false;
  }
}

function isGoogleVideoPlaybackUrl(url) {
  if (!url || typeof url !== 'string') return false;
  return url.toLowerCase().includes('googlevideo.com/videoplayback');
}

function isHttpUrl(url) {
  if (!url || typeof url !== 'string') return false;
  try {
    const u = new URL(url);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch (_) {
    return false;
  }
}

// Helper to extract clean file extension from filename or URL
function extractExtension(filename, url) {
  let ext = '';
  if (filename && filename.includes('.')) {
    const parts = filename.split('.');
    ext = parts[parts.length - 1].toLowerCase().trim();
  }
  if (!ext && url) {
    try {
      const u = new URL(url);
      const cleanPath = decodeURIComponent(u.pathname.split('?')[0]);
      if (cleanPath.includes('.')) {
        const parts = cleanPath.split('.');
        ext = parts[parts.length - 1].toLowerCase().trim();
      }
    } catch (_) {}
  }
  return ext;
}

function deriveFilename(filename, url, ext) {
  let finalName = (filename || '').trim();
  if (!finalName || finalName === 'download') {
    try {
      const u = new URL(url);
      const segment = decodeURIComponent(u.pathname.split('/').pop() || '').trim();
      if (segment) finalName = segment;
    } catch (_) {}
  }
  if (!finalName) {
    finalName = `download_${Date.now()}${ext ? '.' + ext : ''}`;
  }
  return finalName;
}

function getCookiesHeader(targetUrl) {
  return new Promise((resolve) => {
    if (!isHttpUrl(targetUrl) || !chrome.cookies || !chrome.cookies.getAll) {
      resolve('');
      return;
    }
    try {
      chrome.cookies.getAll({ url: targetUrl }, (cookies) => {
        if (chrome.runtime.lastError || !Array.isArray(cookies)) {
          resolve('');
          return;
        }
        resolve(cookies.map((c) => `${c.name}=${c.value}`).join('; '));
      });
    } catch (_) {
      resolve('');
    }
  });
}

function buildDispatchMessage(command, fields) {
  const url = fields.url;
  const ext = extractExtension(fields.filename || '', url);
  const isStream = Boolean(
    fields.is_stream ||
    command === 'start_stream' ||
    (url && (url.includes('.m3u8') || url.includes('.mpd') || url.includes('youtube.com') || url.includes('youtu.be')))
  );
  const normalizedQuality = fields.audioOnly
    ? 'audio'
    : (fields.quality || (Number(fields.height) > 0 ? `${Math.round(Number(fields.height))}p` : 'best'));
  return {
    version: 1,
    command,
    requestId: generateRequestId(),
    payload: {
      url,
      filename: deriveFilename(fields.filename || fields.title || '', url, ext),
      filesize: Number(fields.filesize) || 0,
      referrer: fields.referrer || '',
      cookies: fields.cookies || '',
      user_agent: navigator.userAgent,
      is_stream: isStream,
      quality: normalizedQuality,
      height: Number(fields.height) || 0,
      audioOnly: Boolean(fields.audioOnly),
      type: fields.type || (fields.audioOnly ? 'audio' : 'video'),
      formatSelector: typeof fields.formatSelector === 'string' ? fields.formatSelector : '',
      formats: Array.isArray(fields.formats) ? fields.formats : undefined,
      maxQualityLabel: typeof fields.maxQualityLabel === 'string' ? fields.maxQualityLabel : undefined,
      direct: Boolean(fields.direct)
    }
  };
}

function isBridgeAck(resp) {
  return Boolean(
    resp &&
    resp.success === true &&
    (resp.status === 'accepted' || resp.status === 'queued' || resp.status === 'prompting' || resp.status === 'ok')
  );
}

async function postBridgeRestEndpoint(endpointUrl, bodyObj, timeoutMs = 15000) {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const headers = { 'Content-Type': 'application/json' };
    if (bridgeToken) {
      headers['Authorization'] = `Bearer ${bridgeToken}`;
    }
    const res = await fetch(endpointUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify(bodyObj),
      signal: controller.signal
    });
    clearTimeout(timer);
    let data = null;
    try {
      data = await res.json();
    } catch (_) {}

    if (res.ok && isBridgeAck(data)) {
      updateBadge(true);
      await persistBridgeState();
      return { ok: true, response: data };
    }
    if (res.status === 404) {
      return { ok: false, notFound: true };
    }
    return {
      ok: false,
      clientError: res.status >= 400 && res.status < 500,
      error: (data && data.error) || `Bridge rejected request (${res.status})`,
      response: data
    };
  } catch (err) {
    return {
      ok: false,
      networkError: true,
      error: err && err.name === 'AbortError' ? 'Request timed out' : 'TurboGrab desktop app is offline'
    };
  }
}

// Update extension icon badge
function updateBadge(connected, count = 0) {
  isConnected = Boolean(connected);
  if (!chrome.action) return;
  try {
    if (isConnected) {
      chrome.action.setBadgeBackgroundColor({ color: '#6366F1' });
      chrome.action.setBadgeText({ text: count > 0 ? `${count}` : 'ON' });
      chrome.action.setTitle({ title: 'TurboGrab Desktop: Connected & Accelerated' });
    } else {
      chrome.action.setBadgeBackgroundColor({ color: '#9CA3AF' });
      chrome.action.setBadgeText({ text: 'OFF' });
      chrome.action.setTitle({ title: 'TurboGrab Desktop: Offline (Click to retry)' });
    }
  } catch (_) {}
}

function getTabBadgeCount(tabId) {
  const list = tabMediaStreams.get(tabId);
  return Array.isArray(list) ? list.length : 0;
}

function setupContextMenus() {
  if (!chrome.contextMenus) return;
  try {
    chrome.contextMenus.removeAll(() => {
      void chrome.runtime.lastError;
      const items = [
        { id: 'turbograb_download_link', title: 'Download Link with TurboGrab', contexts: ['link'] },
        { id: 'turbograb_download_image', title: 'Download Image with TurboGrab', contexts: ['image'] },
        { id: 'turbograb_download_media', title: 'Download Media with TurboGrab', contexts: ['video', 'audio'] }
      ];
      for (const item of items) {
        chrome.contextMenus.create(item, () => {
          void chrome.runtime.lastError;
        });
      }
    });
  } catch (_) {}
}

function ensureKeepaliveAlarm() {
  if (!chrome.alarms) return;
  try {
    chrome.alarms.get(KEEPALIVE_ALARM, (existing) => {
      void chrome.runtime.lastError;
      if (!existing) {
        chrome.alarms.create(KEEPALIVE_ALARM, { periodInMinutes: 1 });
      }
    });
  } catch (_) {}
}

// WebSocket Connection Manager (active while worker is awake)
function initWebSocket() {
  if (socket && (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING)) {
    return;
  }

  try {
    socket = new WebSocket(WS_URL);

    socket.onopen = () => {
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      lastBridgeCheck = Date.now();
      updateBadge(true);
      persistBridgeState();

      try {
        socket.send(JSON.stringify({
          version: 1,
          type: 'HANDSHAKE',
          client: 'TurboGrab WebExtension MV3',
          token: bridgeToken || undefined,
          user_agent: navigator.userAgent
        }));
      } catch (_) {}
    };

    socket.onmessage = (event) => {
      try {
        const msg = JSON.parse(event.data);
        if (msg && msg.requestId && pendingWsRequests.has(msg.requestId)) {
          const pending = pendingWsRequests.get(msg.requestId);
          pendingWsRequests.delete(msg.requestId);
          clearTimeout(pending.timer);
          pending.resolve(msg);
          return;
        }
        if (msg && msg.type === 'WELCOME') {
          bridgeInfo = {
            ...bridgeInfo,
            engine: msg.engine || bridgeInfo.engine,
            port: WS_PORT
          };
          if (typeof msg.auto_intercept_browser === 'boolean') {
            autoInterceptEnabled = msg.auto_intercept_browser;
          }
          persistBridgeState();
        }
        if (msg && msg.type === 'SETTING_UPDATED' && msg.key === 'auto_intercept_browser') {
          autoInterceptEnabled = Boolean(msg.value);
          persistBridgeState();
        }
      } catch (err) {
        console.warn('[TurboGrab Extension] WS parse error:', err);
      }
    };

    socket.onclose = () => {
      socket = null;
      for (const [reqId, pending] of pendingWsRequests.entries()) {
        clearTimeout(pending.timer);
        pending.resolve(null);
        pendingWsRequests.delete(reqId);
      }
      updateBadge(false);
      persistBridgeState();
      if (!reconnectTimer) {
        reconnectTimer = setTimeout(() => {
          reconnectTimer = null;
          checkDesktopAlive();
        }, 5000);
      }
    };

    socket.onerror = () => {
      updateBadge(false);
    };
  } catch (_) {
    updateBadge(false);
  }
}

// Check if TurboGrab Desktop is alive via HTTP GET / (reliable across MV3 suspension)
async function checkDesktopAlive() {
  await ensureHydrated();
  lastBridgeCheck = Date.now();

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 1200);
    const headers = {};
    if (bridgeToken) {
      headers['Authorization'] = `Bearer ${bridgeToken}`;
    }
    const res = await fetch(HTTP_URL, {
      method: 'GET',
      headers,
      signal: controller.signal
    });
    clearTimeout(timer);

    if (res.ok) {
      try {
        const health = await res.json();
        if (health && typeof health === 'object') {
          bridgeInfo = {
            version: health.version || bridgeInfo.version,
            engine: health.engine || bridgeInfo.engine,
            port: health.port || WS_PORT
          };
          if (typeof health.auto_intercept_browser === 'boolean') {
            autoInterceptEnabled = health.auto_intercept_browser;
          }
        }
      } catch (_) {}

      updateBadge(true);
      await persistBridgeState();
      if (!socket || socket.readyState !== WebSocket.OPEN) {
        initWebSocket();
      }
      return true;
    }
  } catch (_) {}

  updateBadge(false);
  await persistBridgeState();
  return false;
}

function sendViaWebSocketWithAck(message, timeoutMs = 3000) {
  return new Promise((resolve) => {
    if (!socket || socket.readyState !== WebSocket.OPEN) {
      resolve(null);
      return;
    }
    const reqId = message.requestId;
    const timer = setTimeout(() => {
      pendingWsRequests.delete(reqId);
      resolve(null);
    }, timeoutMs);

    pendingWsRequests.set(reqId, { resolve, timer });
    try {
      socket.send(JSON.stringify(message));
    } catch (_) {
      clearTimeout(timer);
      pendingWsRequests.delete(reqId);
      resolve(null);
    }
  });
}

function sendViaNativeHostAsync(message) {
  return new Promise((resolve) => {
    if (!chrome.runtime || !chrome.runtime.sendNativeMessage) {
      resolve(null);
      return;
    }
    try {
      chrome.runtime.sendNativeMessage('com.turbograb.host', message, (response) => {
        if (chrome.runtime.lastError) {
          resolve(null);
          return;
        }
        resolve(response || null);
      });
    } catch (_) {
      resolve(null);
    }
  });
}

// Send payload to TurboGrab Host and require explicit ACK before reporting success
async function sendToDesktopAsync(message, timeoutMs = 3000) {
  await ensureHydrated();

  // 1. Try active WebSocket if open and wait for requestId ACK
  if (socket && socket.readyState === WebSocket.OPEN) {
    const wsResp = await sendViaWebSocketWithAck(message, timeoutMs);
    if (isBridgeAck(wsResp)) {
      updateBadge(true);
      await persistBridgeState();
      return { ok: true, response: wsResp };
    }
    if (wsResp && wsResp.success === false) {
      return { ok: false, error: wsResp.error || 'Desktop rejected download', response: wsResp };
    }
  }

  // 2. Direct HTTP POST (resilient in MV3 service workers)
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const headers = { 'Content-Type': 'application/json' };
    if (bridgeToken) {
      headers['Authorization'] = `Bearer ${bridgeToken}`;
    }
    const res = await fetch(HTTP_URL, {
      method: 'POST',
      headers,
      body: JSON.stringify(message),
      signal: controller.signal
    });
    clearTimeout(timer);

    let data = null;
    try {
      data = await res.json();
    } catch (_) {}

    if (res.ok && isBridgeAck(data)) {
      updateBadge(true);
      await persistBridgeState();
      return { ok: true, response: data };
    }

    if (res.status >= 400 && res.status < 500) {
      // Explicit validation/auth error from desktop — do not retry via native host
      return { ok: false, error: (data && data.error) || `Bridge rejected request (${res.status})`, response: data };
    }
    if (data && data.success === false) {
      return { ok: false, error: data.error || 'Desktop failed to start download', response: data };
    }
  } catch (_) {}

  // 3. Native Messaging one-shot request/response fallback
  const nativeResp = await sendViaNativeHostAsync(message);
  if (isBridgeAck(nativeResp)) {
    updateBadge(true);
    await persistBridgeState();
    return { ok: true, response: nativeResp };
  }

  updateBadge(false);
  await persistBridgeState();
  return {
    ok: false,
    error: (nativeResp && nativeResp.error) || 'TurboGrab Desktop is offline'
  };
}

// --- Top-Level Synchronous Event Listeners (MV3 Requirement) ---

chrome.runtime.onInstalled.addListener(() => {
  setupContextMenus();
  ensureKeepaliveAlarm();
  checkDesktopAlive();
});

chrome.runtime.onStartup.addListener(() => {
  setupContextMenus();
  ensureKeepaliveAlarm();
  checkDesktopAlive();
});

if (chrome.alarms && chrome.alarms.onAlarm) {
  chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm && alarm.name === KEEPALIVE_ALARM) {
      checkDesktopAlive();
    }
  });
}

if (chrome.contextMenus && chrome.contextMenus.onClicked) {
  chrome.contextMenus.onClicked.addListener(async (info, tab) => {
    await ensureHydrated();
    const targetUrl = info.linkUrl || info.srcUrl;
    if (!isHttpUrl(targetUrl)) return;

    const cookies = await getCookiesHeader(targetUrl);
    const msg = buildDispatchMessage('start_download', {
      url: targetUrl,
      referrer: tab && tab.url ? tab.url : '',
      cookies,
      is_stream: info.mediaType === 'video' || info.mediaType === 'audio',
      quality: '1080p'
    });
    await sendToDesktopAsync(msg);
  });
}

function scoreHlsUrlPriority(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return 0;
  const lower = rawUrl.toLowerCase();
  if (!lower.includes('.m3u8')) return 1;
  let score = 10;
  if (/(master|manifest|playlist|index\.m3u8)/i.test(lower)) score += 10;
  if (/(^|[\/_\-.])(audio|aud|sound|aac|mp3|subtitle|subtitles|caption|vtt)([\/_\-.?]|$)/i.test(lower)) score -= 8;
  return score;
}

// Universal Network-Layer Video & Media Sniffer
if (chrome.webRequest && chrome.webRequest.onHeadersReceived) {
  try {
    chrome.webRequest.onHeadersReceived.addListener(
      (details) => {
        if (!details || details.tabId < 0) return;
        const url = details.url;
        if (!isHttpUrl(url)) return;

        // YouTube MSE fetches tiny KB-sized range segments from googlevideo.com/videoplayback;
        // never expose these raw range chunks or HLS/DASH transport segment chunks (.ts / .m4s).
        if (isGoogleVideoPlaybackUrl(url)) return;
        const initiatorUrl = details.initiator || details.documentUrl || '';
        if (isYouTubePageUrl(initiatorUrl)) return;

        let contentType = '';
        let contentLength = 0;
        if (details.responseHeaders) {
          for (const h of details.responseHeaders) {
            const name = h.name.toLowerCase();
            if (name === 'content-type') contentType = h.value ? h.value.toLowerCase() : '';
            if (name === 'content-length') contentLength = parseInt(h.value || '0', 10) || 0;
          }
        }

        const cleanUrl = url.toLowerCase().split('?')[0];
        if (
          cleanUrl.endsWith('.ts') ||
          cleanUrl.endsWith('.m4s') ||
          contentType.includes('video/mp2t') ||
          contentType.includes('audio/mp2t') ||
          /\/(seg|chunk|frag)[_-]?\d+/i.test(cleanUrl)
        ) {
          return;
        }

        const isPlaylist =
          cleanUrl.endsWith('.m3u8') ||
          cleanUrl.endsWith('.mpd') ||
          url.toLowerCase().includes('.m3u8?') ||
          url.toLowerCase().includes('.mpd?') ||
          contentType.includes('application/vnd.apple.mpegurl') ||
          contentType.includes('application/x-mpegurl') ||
          contentType.includes('application/dash+xml');

        const isVideoMime =
          isPlaylist ||
          contentType.includes('video/') ||
          (contentType.includes('audio/') && (cleanUrl.endsWith('.m4a') || cleanUrl.endsWith('.aac') || cleanUrl.endsWith('.mp3')));

        const isMediaExt =
          isPlaylist ||
          cleanUrl.endsWith('.mp4') ||
          cleanUrl.endsWith('.webm') ||
          cleanUrl.endsWith('.mkv') ||
          cleanUrl.endsWith('.m4v') ||
          cleanUrl.endsWith('.flv') ||
          cleanUrl.endsWith('.mov');

        if (!isVideoMime && !isMediaExt) return;
        // Skip tiny progressive chunks/previews unless it is a playlist manifest
        if (!isPlaylist && contentLength > 0 && contentLength < 256 * 1024) return;

        let format = 'Video Stream';
        if (url.toLowerCase().includes('.m3u8') || contentType.includes('mpegurl')) format = 'HLS Stream (.m3u8)';
        else if (url.toLowerCase().includes('.mpd') || contentType.includes('dash+xml')) format = 'DASH Stream (.mpd)';
        else if (cleanUrl.endsWith('.mp4') || contentType.includes('mp4')) format = 'MP4 Video';
        else if (cleanUrl.endsWith('.webm') || contentType.includes('webm')) format = 'WebM Video';
        else if (contentType.includes('audio/')) format = 'Audio Stream';

        const tabId = details.tabId;
        ensureHydrated().then(() => {
          if (!tabMediaStreams.has(tabId)) {
            tabMediaStreams.set(tabId, []);
          }
          const list = tabMediaStreams.get(tabId);
          if (list.some((item) => item.url === url)) return;

          const mediaObj = {
            url,
            rawUrl: url,
            title: 'Media Stream',
            format,
            resolution: contentLength > 0 ? `${(contentLength / (1024 * 1024)).toFixed(1)} MB` : 'Stream',
            timestamp: Date.now(),
            tabId
          };
          // Reserve entry synchronously before chrome.tabs.get resolves to avoid duplicates
          list.push(mediaObj);
          list.sort((a, b) => scoreHlsUrlPriority(b.url) - scoreHlsUrlPriority(a.url));
          if (list.length > MAX_STREAMS_PER_TAB) {
            list.pop();
          }

          chrome.tabs.get(tabId, (tab) => {
            if (!chrome.runtime.lastError && tab && tab.title) {
              mediaObj.title = tab.title;
            }
            updateBadge(isConnected, list.length);
            persistTabStreams();

            try {
              chrome.tabs.sendMessage(tabId, {
                type: 'NETWORK_MEDIA_DETECTED',
                media: mediaObj
              }, { frameId: 0 }, () => {
                void chrome.runtime.lastError;
              });
            } catch (_) {}
          });
        });
      },
      { urls: ['<all_urls>'] },
      ['responseHeaders']
    );
  } catch (e) {
    console.warn('[TurboGrab] webRequest sniffer initialization notice:', e.message);
  }
}

const inFlightDownloadIds = new Set();

// Intercept browser downloads via chrome.downloads.onDeterminingFilename
// CRITICAL: Never cancel Chrome's download BEFORE explicit ACK from TurboGrab Desktop.
// ALWAYS call suggest() on every disabled/non-matching/offline/error/timeout path.
if (chrome.downloads && chrome.downloads.onDeterminingFilename) {
  chrome.downloads.onDeterminingFilename.addListener((item, suggest) => {
    if (inFlightDownloadIds.has(item.id)) {
      try { suggest(); } catch (_) {}
      return false;
    }
    inFlightDownloadIds.add(item.id);

    let completed = false;
    let safetyTimer = null;

    const safeSuggest = (suggestion) => {
      inFlightDownloadIds.delete(item.id);
      if (completed) return;
      completed = true;
      if (safetyTimer) {
        clearTimeout(safetyTimer);
        safetyTimer = null;
      }
      try {
        if (suggestion !== undefined) {
          suggest(suggestion);
        } else {
          suggest();
        }
      } catch (_) {}
    };

    // Safety guard: never leave Chrome's download manager waiting indefinitely
    safetyTimer = setTimeout(() => {
      safeSuggest();
    }, 5500);

    (async () => {
      try {
        await ensureHydrated();

        if (!autoInterceptEnabled) {
          safeSuggest();
          return;
        }

        const targetUrl = item.finalUrl || item.url || '';
        if (!isHttpUrl(targetUrl)) {
          safeSuggest();
          return;
        }

        const filename = item.filename || '';
        const mime = (item.mime || '').toLowerCase();
        const ext = extractExtension(filename, targetUrl);

        const matchesExt = INTERCEPT_EXTENSIONS.includes(ext);
        const matchesMime = INTERCEPT_MIME_PATTERNS.some((p) => mime.startsWith(p));
        const isStream = targetUrl.toLowerCase().includes('.m3u8') || targetUrl.toLowerCase().includes('.mpd');

        if (!matchesExt && !matchesMime && !isStream) {
          safeSuggest();
          return;
        }

        const alive = await checkDesktopAlive();
        if (!alive) {
          safeSuggest();
          return;
        }

        const cookieHeader = await getCookiesHeader(targetUrl);
        const downloadMessage = buildDispatchMessage('intercept_download', {
          url: targetUrl,
          filename,
          filesize: item.fileSize > 0 ? item.fileSize : (item.totalBytes > 0 ? item.totalBytes : 0),
          referrer: item.referrer || '',
          cookies: cookieHeader,
          is_stream: isStream,
          quality: '1080p'
        });

        const result = await sendToDesktopAsync(downloadMessage);
        if (result.ok) {
          if (completed) return;
          completed = true;
          if (safetyTimer) {
            clearTimeout(safetyTimer);
            safetyTimer = null;
          }
          // Desktop confirmed acceptance/prompting — now cancel & erase Chrome's native download
          chrome.downloads.cancel(item.id, () => {
            if (chrome.runtime.lastError) {
              // Cancellation failed (e.g. already completed); let suggest proceed if needed
              try { suggest(); } catch (_) {}
              return;
            }
            chrome.downloads.erase({ id: item.id }, () => {
              void chrome.runtime.lastError;
            });
          });
        } else {
          safeSuggest();
        }
      } catch (_) {
        safeSuggest();
      }
    })();

    return true;
  });
}

// Listen for messages from content scripts or popup
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (!request || typeof request !== 'object') {
    sendResponse({ success: false, error: 'Invalid request' });
    return false;
  }

  if (request.type === 'MEDIA_SNIFFED') {
    (async () => {
      await ensureHydrated();
      const tabId = sender.tab ? sender.tab.id : 0;
      if (!tabMediaStreams.has(tabId)) {
        tabMediaStreams.set(tabId, []);
      }
      const list = tabMediaStreams.get(tabId);
      const incoming = request.media || {};
      if (incoming.url && !list.some((item) => item.url === incoming.url)) {
        list.push({
          ...incoming,
          tabId,
          pageTitle: (sender.tab && sender.tab.title) || 'Unknown Webpage',
          pageUrl: (sender.tab && sender.tab.url) || ''
        });
        if (list.length > MAX_STREAMS_PER_TAB) {
          list.shift();
        }
        updateBadge(isConnected, list.length);
        await persistTabStreams();
        if (tabId > 0 && sender.frameId && sender.frameId !== 0) {
          try {
            chrome.tabs.sendMessage(tabId, {
              type: 'NETWORK_MEDIA_DETECTED',
              media: incoming
            }, { frameId: 0 }, () => {
              void chrome.runtime.lastError;
            });
          } catch (_) {}
        }
      }
      sendResponse({ success: true, count: list.length });
    })();
    return true;
  }

  if (request.type === 'GET_TAB_MEDIA') {
    (async () => {
      await ensureHydrated();
      const list = tabMediaStreams.get(request.tabId) || [];
      sendResponse({ media: list, isConnected, autoIntercept: autoInterceptEnabled });
    })();
    return true;
  }

  if (request.type === 'PROBE_FORMATS') {
    (async () => {
      await ensureHydrated();
      const targetUrl = typeof request.url === 'string' ? request.url.trim() : '';
      if (!isHttpUrl(targetUrl)) {
        sendResponse({ success: false, error: 'Invalid URL' });
        return;
      }

      const cachedEntry = !request.forceRefresh ? probedFormatsCache.get(targetUrl) : null;
      if (cachedEntry && Date.now() - cachedEntry.ts < PROBE_CACHE_TTL_MS) {
        sendResponse({ success: true, ...cachedEntry.data, cached: true, isConnected: true });
        return;
      }

      const cookieHeader = await getCookiesHeader(targetUrl);
      const referrerUrl = request.referrer || (sender.tab && sender.tab.url) || '';
      const restResult = await postBridgeRestEndpoint(PROBE_API_URL, {
        url: targetUrl,
        cookies: cookieHeader,
        referrer: referrerUrl,
        user_agent: navigator.userAgent
      }, 25000);

      let result = restResult;
      if (!restResult.ok && (restResult.notFound || restResult.networkError)) {
        const probeMsg = {
          version: 1,
          command: 'probe_formats',
          requestId: generateRequestId(),
          payload: {
            url: targetUrl,
            cookies: cookieHeader,
            referrer: referrerUrl,
            user_agent: navigator.userAgent,
            allowYtDlpFallback: true
          }
        };
        result = await sendToDesktopAsync(probeMsg, 25000);
      }

      const probeData = result.ok && result.response
        ? (result.response.payload || result.response)
        : null;

      if (result.ok && probeData) {
        probedFormatsCache.set(targetUrl, { ts: Date.now(), data: probeData });
        // Cache probed formats on matching tabMediaStreams entries for popup
        const tabId = sender.tab ? sender.tab.id : request.tabId;
        if (typeof tabId === 'number' && tabMediaStreams.has(tabId)) {
          const list = tabMediaStreams.get(tabId);
          for (const item of list) {
            if (item.url === targetUrl) {
              item.formats = probeData.formats || [];
              item.maxHeight = probeData.maxHeight || 0;
              item.maxQualityLabel = probeData.maxQualityLabel || '';
              item.isAudioOnly = Boolean(probeData.isAudioOnly);
              item.isMaster = Boolean(probeData.isMaster);
              if (probeData.isAudioOnly) {
                item.format = 'Audio Only (.m3u8)';
              }
              if (probeData.title) item.title = probeData.title;
            }
          }
          list.sort((a, b) => {
            const audioPenaltyA = a.isAudioOnly ? -20 : (a.isMaster ? 20 : 0);
            const audioPenaltyB = b.isAudioOnly ? -20 : (b.isMaster ? 20 : 0);
            return (scoreHlsUrlPriority(b.url) + audioPenaltyB) - (scoreHlsUrlPriority(a.url) + audioPenaltyA);
          });
          await persistTabStreams();
        }
        sendResponse({ success: true, ...probeData, isConnected: true });
      } else {
        sendResponse({
          success: false,
          error: result.error || 'TurboGrab desktop app is offline',
          isConnected: Boolean(!result.networkError && isConnected)
        });
      }
    })();
    return true;
  }

  if (request.type === 'START_DOWNLOAD') {
    (async () => {
      await ensureHydrated();
      const reqPayload = request.payload || {};
      let targetUrl = reqPayload.url || '';
      const tabPageUrl = reqPayload.pageUrl || reqPayload.referrer || (sender.tab && sender.tab.url) || '';
      if ((targetUrl.startsWith('blob:') || isGoogleVideoPlaybackUrl(targetUrl)) && tabPageUrl) {
        targetUrl = tabPageUrl;
      }

      if (!isHttpUrl(targetUrl)) {
        sendResponse({ success: false, error: 'Only http:// and https:// URLs can be downloaded', isConnected });
        return;
      }

      const cookieHeader = await getCookiesHeader(targetUrl);
      const isYouTube = isYouTubePageUrl(targetUrl);
      const isStream = Boolean(reqPayload.is_stream || reqPayload.isStream || isYouTube || reqPayload.formatSelector);
      const isDirect = Boolean(reqPayload.direct || isStream || reqPayload.formatSelector);
      const reqType = reqPayload.type === 'audio' || reqPayload.audioOnly || reqPayload.quality === 'audio'
        ? 'audio'
        : 'video';
      const referrerUrl = reqPayload.referrer || reqPayload.pageUrl || (sender.tab && sender.tab.url) || '';
      const titleName = reqPayload.title || reqPayload.filename || '';

      let result;
      if (isDirect) {
        result = await postBridgeRestEndpoint(DOWNLOAD_API_URL, {
          url: targetUrl,
          title: titleName,
          filename: titleName,
          quality: reqPayload.quality || (reqType === 'audio' ? 'audio' : 'best'),
          formatSelector: reqPayload.formatSelector || '',
          formats: Array.isArray(reqPayload.formats) ? reqPayload.formats : undefined,
          maxQualityLabel: typeof reqPayload.maxQualityLabel === 'string' ? reqPayload.maxQualityLabel : undefined,
          type: reqType,
          height: Number(reqPayload.height) || 0,
          audioOnly: reqType === 'audio',
          referrer: referrerUrl,
          cookies: cookieHeader,
          user_agent: navigator.userAgent,
          is_stream: isStream,
          direct: true
        }, 6000);
      }

      if (!result || (!result.ok && (result.notFound || result.networkError))) {
        const cmd = isStream ? 'start_stream' : 'start_download';
        const dispatchMessage = buildDispatchMessage(cmd, {
          url: targetUrl,
          filename: titleName,
          filesize: reqPayload.filesize || 0,
          referrer: referrerUrl,
          cookies: cookieHeader,
          is_stream: isStream,
          quality: reqPayload.quality || '',
          height: reqPayload.height || 0,
          audioOnly: reqType === 'audio',
          type: reqType,
          formatSelector: reqPayload.formatSelector || '',
          formats: Array.isArray(reqPayload.formats) ? reqPayload.formats : undefined,
          maxQualityLabel: typeof reqPayload.maxQualityLabel === 'string' ? reqPayload.maxQualityLabel : undefined,
          direct: isDirect
        });
        result = await sendToDesktopAsync(dispatchMessage);
      }

      sendResponse({
        success: result.ok,
        status: (result.response && result.response.status) || (result.ok ? 'queued' : 'error'),
        downloadId: (result.response && (result.response.downloadId || result.response.download_id)) || null,
        error: result.error || null,
        response: result.response || null,
        isConnected: result.ok || isConnected
      });
    })();
    return true;
  }

  if (request.type === 'TOGGLE_AUTO_INTERCEPT') {
    (async () => {
      await ensureHydrated();
      autoInterceptEnabled = Boolean(request.value);
      await persistBridgeState();
      try {
        await sendToDesktopAsync({
          version: 1,
          command: 'set_setting',
          requestId: generateRequestId(),
          payload: { key: 'auto_intercept_browser', value: autoInterceptEnabled }
        }, 1200);
      } catch (_) {}
      sendResponse({ autoIntercept: autoInterceptEnabled });
    })();
    return true;
  }

  if (request.type === 'GET_STATUS') {
    (async () => {
      const alive = await checkDesktopAlive();
      sendResponse({
        isConnected: alive,
        autoIntercept: autoInterceptEnabled,
        lastBridgeCheck,
        bridgeInfo,
        wsUrl: WS_URL,
        port: WS_PORT
      });
    })();
    return true;
  }

  if (request.type === 'RECONNECT') {
    (async () => {
      const alive = await checkDesktopAlive();
      sendResponse({
        attempting: true,
        isConnected: alive,
        bridgeInfo,
        port: WS_PORT
      });
    })();
    return true;
  }

  return false;
});

if (chrome.tabs && chrome.tabs.onUpdated) {
  chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
    if (changeInfo && changeInfo.url) {
      ensureHydrated().then(() => {
        if (tabMediaStreams.delete(tabId)) {
          updateBadge(isConnected, 0);
          persistTabStreams();
        }
      });
    }
  });
}

if (chrome.tabs && chrome.tabs.onRemoved) {
  chrome.tabs.onRemoved.addListener((tabId) => {
    ensureHydrated().then(() => {
      if (tabMediaStreams.delete(tabId)) {
        persistTabStreams();
      }
    });
  });
}

// Initial hydration & alarm setup on service worker startup
ensureHydrated().then(() => {
  ensureKeepaliveAlarm();
  updateBadge(isConnected);
  checkDesktopAlive();
});
