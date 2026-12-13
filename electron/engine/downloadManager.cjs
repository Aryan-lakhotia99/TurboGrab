const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { URL } = require('url');
const { spawn } = require('child_process');
const streamDemuxer = require('./streamDemuxer.cjs');
const db = require('./db.cjs');
const urlRouter = require('./urlRouter.cjs');
const appPaths = require('./appPaths.cjs');
const engineManager = require('./engineManager.cjs');
const ytdlpWorker = require('./ytdlpWorker.cjs');
const netPool = require('./netPool.cjs');
const { tdlWorkerQueue, cleanupOrphanedTmpFiles } = require('./tdlWorker.cjs');

// Pooled HTTP/2 + Keep-Alive dispatcher with cached DNS & RFC 8305 Happy Eyeballs via netPool.cjs.

const DOWNLOAD_DIR = path.join(os.homedir(), 'Downloads');
if (!fs.existsSync(DOWNLOAD_DIR)) fs.mkdirSync(DOWNLOAD_DIR, { recursive: true });

const DEFAULT_USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36';
const WINDOWS_RESERVED_RE = /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(\..*)?$/i;
const MAX_FORMAT_PROBE_CACHE = 100;
const FORMAT_PROBE_TTL_MS = 8 * 60 * 1000; // 8 minutes cache for probed video formats

function sanitizeHeaderValue(val) {
  if (typeof val !== 'string') return '';
  return val.replace(/[\r\n\0]/g, '').trim();
}

function isValidHttpUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  if (/[\x00-\x1f\x7f]/.test(rawUrl)) return false;
  try {
    const parsed = new URL(rawUrl.trim());
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch (_) {
    return false;
  }
}

function isYouTubeUrl(rawUrl) {
  return urlRouter.isYouTubeUrl(rawUrl);
}

function isGoogleVideoPlaybackUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  return rawUrl.toLowerCase().includes('googlevideo.com/videoplayback');
}

// Windows filename sanitization (strips path traversal, control chars, OS-invalid chars, reserved names)
function sanitizeFilename(rawName, fallback = `download_${Date.now()}`) {
  if (!rawName || typeof rawName !== 'string') return fallback;
  let name = rawName;
  // Take only final path segment across POSIX and Windows separators
  name = name.split(/[\\/]/).pop() || '';
  // Remove ASCII control characters and DEL
  name = name.replace(/[\x00-\x1f\x7f]/g, '');
  // Replace OS-invalid characters
  name = name.replace(/[<>:"/\\|?*]/g, '_');
  // Collapse path traversal dot sequences
  name = name.replace(/\.\.+/g, '.');
  // Trim whitespace and trailing dots/spaces (invalid on Windows)
  name = name.replace(/^[\s.]+|[\s.]+$/g, '');
  if (!name || name === '.' || name === '..') return fallback;
  if (WINDOWS_RESERVED_RE.test(name)) {
    name = `_${name}`;
  }
  return name;
}

// RFC 5987 / RFC 6266 Content-Disposition header parser
function parseContentDispositionFilename(header) {
  if (!header || typeof header !== 'string') return null;

  // 1. RFC 5987 extended parameter: filename*=charset'lang'value (optionally quoted)
  const extMatch = header.match(/filename\*\s*=\s*(?:"([^"]+)"|([^;]+))/i);
  if (extMatch) {
    const rawExt = (extMatch[1] || extMatch[2] || '').trim();
    const parts = rawExt.match(/^([^']*)'([^']*)'(.+)$/);
    if (parts && parts[3]) {
      const charset = (parts[1] || 'utf-8').toLowerCase();
      const encoded = parts[3].trim();
      try {
        const decoded = decodeURIComponent(encoded);
        if (charset === 'iso-8859-1' || charset === 'latin1') {
          return Buffer.from(decoded, 'latin1').toString('utf8');
        }
        return decoded;
      } catch (_) {
        return encoded;
      }
    }
  }

  // 2. Quoted filename="..." (supports escaped quotes)
  const quotedMatch = header.match(/filename\s*=\s*"((?:\\.|[^"\\])*)"/i);
  if (quotedMatch && quotedMatch[1]) {
    const unescaped = quotedMatch[1].replace(/\\(.)/g, '$1').trim();
    try {
      return decodeURIComponent(unescaped);
    } catch (_) {
      return unescaped;
    }
  }

  // 3. Unquoted filename=... (stop before semicolon)
  const unquotedMatch = header.match(/filename\s*=\s*([^;\r\n]+)/i);
  if (unquotedMatch && unquotedMatch[1]) {
    const cleaned = unquotedMatch[1].trim().replace(/^["']|["']$/g, '');
    try {
      return decodeURIComponent(cleaned);
    } catch (_) {
      return cleaned;
    }
  }
  return null;
}

function isSameDomainOrSubdomain(targetHost, initialHost) {
  if (!targetHost || !initialHost) return false;
  const t = targetHost.toLowerCase();
  const i = initialHost.toLowerCase();
  return t === i || t.endsWith('.' + i) || i.endsWith('.' + t);
}

function buildHeadersForTarget(targetUrl, initialUrl, baseHeaders, extraHeaders = {}, cookieJar = null) {
  const out = {
    'User-Agent': baseHeaders['User-Agent'] || DEFAULT_USER_AGENT
  };
  if (baseHeaders['Referer']) out['Referer'] = baseHeaders['Referer'];

  try {
    const target = new URL(targetUrl);
    const initial = new URL(initialUrl);
    const sameOrigin = target.origin === initial.origin;
    const sameDomain = isSameDomainOrSubdomain(target.hostname, initial.hostname);

    if (baseHeaders['Authorization'] && sameOrigin) {
      out['Authorization'] = baseHeaders['Authorization'];
    }

    const cookieParts = [];
    if (baseHeaders['Cookie'] && (sameOrigin || sameDomain)) {
      cookieParts.push(baseHeaders['Cookie']);
    }
    if (cookieJar && cookieJar.size > 0 && (sameOrigin || sameDomain)) {
      for (const [k, v] of cookieJar.entries()) {
        cookieParts.push(`${k}=${v}`);
      }
    }
    if (cookieParts.length > 0) {
      out['Cookie'] = cookieParts.join('; ');
    }
  } catch (_) {
    if (baseHeaders['Cookie']) out['Cookie'] = baseHeaders['Cookie'];
    if (baseHeaders['Authorization']) out['Authorization'] = baseHeaders['Authorization'];
  }

  for (const [k, v] of Object.entries(extraHeaders || {})) {
    if (v !== undefined && v !== null) {
      out[k] = typeof v === 'string' ? sanitizeHeaderValue(v) : v;
    }
  }
  return out;
}

function absorbSetCookies(resp, cookieJar) {
  if (!resp || !resp.headers || !cookieJar) return;
  let setCookies = [];
  if (typeof resp.headers.getSetCookie === 'function') {
    setCookies = resp.headers.getSetCookie();
  } else {
    const single = resp.headers.get('set-cookie');
    if (single) setCookies = [single];
  }
  for (const raw of setCookies) {
    const pair = String(raw).split(';')[0];
    const eqIdx = pair.indexOf('=');
    if (eqIdx > 0) {
      const name = pair.slice(0, eqIdx).trim();
      const val = pair.slice(eqIdx + 1).trim();
      if (name) cookieJar.set(name, val);
    }
  }
}

async function fetchWithTimeout(targetUrl, options, externalSignal, timeoutMs = 25000) {
  const timeoutCtrl = new AbortController();
  const onExternalAbort = () => timeoutCtrl.abort(externalSignal.reason);
  if (externalSignal) {
    if (externalSignal.aborted) {
      timeoutCtrl.abort(externalSignal.reason);
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }
  const timer = setTimeout(() => timeoutCtrl.abort(new Error(`Request timed out after ${timeoutMs}ms`)), timeoutMs);
  try {
    return await netPool.fetchWithPool(targetUrl, { ...options, signal: timeoutCtrl.signal });
  } finally {
    clearTimeout(timer);
    if (externalSignal) {
      externalSignal.removeEventListener('abort', onExternalAbort);
    }
  }
}

async function readChunkWithTimeout(reader, externalSignal, timeoutMs = 30000) {
  let timer = null;
  let onAbort = null;
  try {
    return await Promise.race([
      reader.read(),
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`Stream stalled for ${timeoutMs}ms`));
        }, timeoutMs);
        if (externalSignal) {
          onAbort = () => reject(new Error('Aborted'));
          if (externalSignal.aborted) onAbort();
          else externalSignal.addEventListener('abort', onAbort, { once: true });
        }
      })
    ]);
  } finally {
    if (timer) clearTimeout(timer);
    if (externalSignal && onAbort) {
      externalSignal.removeEventListener('abort', onAbort);
    }
  }
}

function moveFileAtomic(src, dest) {
  try {
    fs.renameSync(src, dest);
  } catch (err) {
    if (err && err.code === 'EXDEV') {
      fs.copyFileSync(src, dest);
      fs.unlinkSync(src);
    } else {
      throw err;
    }
  }
}

function parseContentRange(header) {
  if (!header || typeof header !== 'string') return null;
  const m = header.trim().match(/^bytes\s+(\d+)-(\d+)\/(\d+|\*)$/i);
  if (!m) return null;
  const start = parseInt(m[1], 10);
  const end = parseInt(m[2], 10);
  const total = m[3] === '*' ? null : parseInt(m[3], 10);
  if (!Number.isFinite(start) || !Number.isFinite(end) || start > end) return null;
  return { start, end, total };
}

function killProcWithEscalation(proc) {
  if (!proc || proc.killed) return;
  try { proc.kill('SIGTERM'); } catch (_) {}
  const forceTimer = setTimeout(() => {
    try {
      if (!proc.killed) proc.kill('SIGKILL');
    } catch (_) {}
  }, 1500);
  if (typeof forceTimer.unref === 'function') forceTimer.unref();
}

function runFfmpegWithAbort(ffmpegPath, args, abortCtrl, cancelErrorMsg = 'Paused') {
  return new Promise((resolve, reject) => {
    if (abortCtrl && abortCtrl.signal.aborted) {
      reject(new Error(cancelErrorMsg));
      return;
    }
    let ffmpegStderr = '';
    let settled = false;
    const proc = spawn(ffmpegPath, args, { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });

    const onAbort = () => {
      killProcWithEscalation(proc);
      if (!settled) {
        settled = true;
        reject(new Error(cancelErrorMsg));
      }
    };

    if (abortCtrl) {
      abortCtrl.signal.addEventListener('abort', onAbort, { once: true });
    }

    proc.stderr.on('data', (c) => {
      if (ffmpegStderr.length < 2048) ffmpegStderr += c.toString();
    });

    proc.on('error', (err) => {
      if (abortCtrl) abortCtrl.signal.removeEventListener('abort', onAbort);
      if (!settled) {
        settled = true;
        reject(err);
      }
    });

    proc.on('close', (code) => {
      if (abortCtrl) abortCtrl.signal.removeEventListener('abort', onAbort);
      if (settled) return;
      settled = true;
      if (abortCtrl && abortCtrl.signal.aborted) {
        reject(new Error(cancelErrorMsg));
        return;
      }
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(`FFmpeg closed with code ${code}${ffmpegStderr ? `: ${ffmpegStderr.trim()}` : ''}`));
      }
    });
  });
}

async function unlinkWithRetry(targetPath, isDir = false, maxAttempts = 8) {
  if (!targetPath) return;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      if (!fs.existsSync(targetPath)) return;
      if (isDir) {
        await fs.promises.rm(targetPath, { recursive: true, force: true });
      } else {
        await fs.promises.unlink(targetPath);
      }
      return;
    } catch (err) {
      if (err && err.code === 'ENOENT') return;
      if (err && (err.code === 'EBUSY' || err.code === 'EPERM' || err.code === 'ENOTEMPTY') && attempt < maxAttempts - 1) {
        await new Promise((r) => setTimeout(r, 80 * Math.pow(2, Math.min(attempt, 4))));
        continue;
      }
      return;
    }
  }
}

// Map standard MIME types to file extensions
function getExtensionFromMime(mime) {
  if (!mime || typeof mime !== 'string') return '';
  const lower = mime.toLowerCase().split(';')[0].trim();
  const mimeMap = {
    'application/pdf': '.pdf',
    'application/zip': '.zip',
    'application/x-zip-compressed': '.zip',
    'application/x-rar-compressed': '.rar',
    'application/x-rar': '.rar',
    'application/x-7z-compressed': '.7z',
    'application/x-tar': '.tar',
    'application/gzip': '.gz',
    'application/msword': '.doc',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document': '.docx',
    'application/vnd.ms-excel': '.xls',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': '.xlsx',
    'application/vnd.ms-powerpoint': '.ppt',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation': '.pptx',
    'text/plain': '.txt',
    'text/csv': '.csv',
    'application/rtf': '.rtf',
    'application/epub+zip': '.epub',
    'application/x-msdownload': '.exe',
    'application/x-msi': '.msi',
    'application/vnd.android.package-archive': '.apk',
    'video/mp4': '.mp4',
    'video/webm': '.webm',
    'video/x-matroska': '.mkv',
    'audio/mpeg': '.mp3',
    'audio/mp3': '.mp3',
    'audio/wav': '.wav',
    'audio/flac': '.flac'
  };
  return mimeMap[lower] || '';
}

function getDefaultDownloadFolderSetting() {
  try {
    const val = db.getSetting('default_download_folder');
    if (val && typeof val === 'string' && val.trim()) {
      return val.trim();
    }
  } catch (_) {}
  return DOWNLOAD_DIR;
}

function isAutoOrganizeSettingEnabled() {
  try {
    return db.getSetting('auto_organize') !== 'false';
  } catch (_) {
    return true;
  }
}

function getMaxConnectionsPerTaskSetting() {
  try {
    const raw = parseInt(db.getSetting('max_connections_per_task') || '16', 10);
    if (Number.isFinite(raw) && raw >= 1) {
      return Math.min(32, Math.max(1, raw));
    }
  } catch (_) {}
  return 16;
}

function getDownloadModeSetting() {
  try {
    const mode = db.getSetting('download_mode');
    if (mode === 'normal' || mode === 'high_speed' || mode === 'smart') {
      return mode;
    }
  } catch (_) {}
  return 'smart';
}

// Map extensions to categories and appropriate subdirectories
function determineCategory(filename) {
  const ext = path.extname(filename).toLowerCase().replace('.', '');
  const baseDownloadDir = getDefaultDownloadFolderSetting();
  const autoOrganize = isAutoOrganizeSettingEnabled();
  const normalizedDefault = path.resolve(DOWNLOAD_DIR).toLowerCase();
  const normalizedBase = path.resolve(baseDownloadDir).toLowerCase();

  try {
    const categories = db.getCategories();
    for (const cat of categories) {
      if (cat.extensions.includes(ext)) {
        let folder = cat.destination_folder;
        if (!autoOrganize) {
          folder = baseDownloadDir;
        } else if (!cat.is_custom && normalizedBase !== normalizedDefault) {
          folder = path.join(baseDownloadDir, path.basename(cat.destination_folder || cat.name));
        }
        return { category: cat.name, folder };
      }
    }
  } catch (_) {}

  return {
    category: 'Other Files',
    folder: autoOrganize ? path.join(baseDownloadDir, 'Other') : baseDownloadDir
  };
}

class DownloadManager {
  constructor() {
    this.downloads = new Map();
    this.activeAborts = new Map();
    this.activePromises = new Map();
    this.formatProbeCache = new Map();
    this.scheduledTriggerGuard = new Set();
    this.speedLimitBps = 0;
    this.tokenBucket = { tokens: 0, lastCheck: Date.now() };
    this.maxConcurrent = 4;
    this.onNotification = null;
    this.onPowerAction = null;

    this.initSettings();
    this.loadTasks();
    this.initSchedulerLoop();
    this.initAutoSaveLoop();
  }

  initSettings() {
    try {
      const maxConn = db.getSetting('max_concurrent_downloads');
      if (maxConn) this.maxConcurrent = parseInt(maxConn, 10) || 4;
      const speedLim = db.getSetting('speed_limit_bps');
      if (speedLim) this.speedLimitBps = parseInt(speedLim, 10) || 0;
      this.tokenBucket.tokens = this.speedLimitBps;
      this.tokenBucket.lastCheck = Date.now();
    } catch (_) {}
  }

  updateSetting(key, value) {
    if (key === 'max_concurrent_downloads') {
      this.maxConcurrent = parseInt(value, 10) || 4;
      this.processQueue();
    } else if (key === 'speed_limit_bps') {
      this.speedLimitBps = parseInt(value, 10) || 0;
      this.tokenBucket.tokens = this.speedLimitBps;
      this.tokenBucket.lastCheck = Date.now();
    }
  }

  // Token-bucket rate limiter coordinated across all download threads
  async throttleBytes(byteCount) {
    if (this.speedLimitBps <= 0) return;
    const now = Date.now();
    const elapsedSec = (now - this.tokenBucket.lastCheck) / 1000;
    this.tokenBucket.lastCheck = now;
    this.tokenBucket.tokens = Math.min(
      this.speedLimitBps,
      this.tokenBucket.tokens + elapsedSec * this.speedLimitBps
    );

    this.tokenBucket.tokens -= byteCount;
    if (this.tokenBucket.tokens < 0) {
      const deficit = -this.tokenBucket.tokens;
      const waitMs = (deficit / this.speedLimitBps) * 1000;
      if (waitMs > 1) {
        await new Promise(r => setTimeout(r, Math.min(waitMs, 500)));
      }
      this.tokenBucket.tokens = 0;
      this.tokenBucket.lastCheck = Date.now();
    }
  }

  getActiveCount() {
    let count = 0;
    for (const d of this.downloads.values()) {
      if ((d.status === 'downloading' || d.status === 'demuxing') && urlRouter.classifyUrl(d.url).engine !== 'tdl') {
        count++;
      }
    }
    return count;
  }

  getActiveTelegramCount() {
    let count = 0;
    for (const d of this.downloads.values()) {
      if ((d.status === 'downloading' || d.status === 'demuxing') && urlRouter.classifyUrl(d.url).engine === 'tdl') {
        count++;
      }
    }
    return count;
  }

  formatQualityEntry(height, extra = {}) {
    const h = Number(height) || 0;
    let badge = `${h}p`;
    let label = `${h}p`;
    let tierClass = '';
    if (h >= 4320) {
      badge = '8K';
      label = `8K (${h}p)`;
      tierClass = 'q-4k';
    } else if (h >= 2160) {
      badge = '4K';
      label = `4K (${h}p)`;
      tierClass = 'q-4k';
    } else if (h >= 1440) {
      badge = `${h}p`;
      label = `2K (${h}p)`;
      tierClass = 'q-2k';
    } else if (h >= 1080) {
      badge = `${h}p`;
      label = `${h}p`;
      tierClass = 'q-hd';
    } else if (h >= 720) {
      badge = `${h}p`;
      label = `${h}p`;
      tierClass = 'q-hd';
    } else {
      badge = `${h}p`;
      label = `${h}p`;
    }
    const formatSelector = h > 0
      ? `bestvideo[height<=${h}]+bestaudio/best[height<=${h}]/bv*[height<=${h}]+ba/b[height<=${h}]`
      : 'bestvideo+bestaudio/best';
    return {
      value: `${h}p`,
      height: h,
      badge,
      label,
      tierClass,
      isAudio: false,
      type: 'video',
      formatSelector,
      ...extra
    };
  }

  async probeFormatsViaYtDlp(url) {
    return await ytdlpWorker.probeFormatsViaYtDlp(url, engineManager, (h, opts) => this.formatQualityEntry(h, opts));
  }

  async probeMediaFormats(rawUrl, options = {}) {
    const url = typeof rawUrl === 'string' ? rawUrl.trim() : '';
    if (!url) throw new Error('Missing URL');

    netPool.preconnectUrl(url, { warmTls: true });
    if (isYouTubeUrl(url)) {
      netPool.warmDns('redirector.googlevideo.com');
      netPool.warmDns('i.ytimg.com');
    }

    const hasCustomAuth = Boolean(options && (options.cookies || options.authorization || options.referrer));
    const cached = !hasCustomAuth ? this.formatProbeCache.get(url) : null;
    if (cached && Date.now() - cached.ts < FORMAT_PROBE_TTL_MS) {
      return cached.data;
    }

    let result = null;
    const lowerUrl = url.toLowerCase();
    const isDirectPlaylist = lowerUrl.includes('.m3u8');
    const isDirectDash = lowerUrl.includes('.mpd');
    const isKnownDirectFile = /\.(mp4|mkv|webm|mov|avi|mp3|m4a|zip|rar|7z|pdf|exe|msi|iso)(\?|$)/i.test(lowerUrl);

    if (isYouTubeUrl(url)) {
      result = await this.probeFormatsViaYtDlp(url);
    } else if (isDirectPlaylist) {
      const hlsInfo = await streamDemuxer.probeHlsVariants(url, options);
      if (!hlsInfo.hasVideo && hlsInfo.hasAudio) {
        result = {
          success: true,
          isYouTube: false,
          isHls: true,
          isMaster: Boolean(hlsInfo.isMaster),
          hasVideo: false,
          hasAudio: true,
          isAudioOnly: true,
          hasSeparateAudio: Boolean(hlsInfo.hasSeparateAudio),
          title: '',
          maxHeight: 0,
          maxQualityLabel: 'AUDIO',
          formats: [
            { value: 'audio', height: 0, badge: 'M4A', label: 'Audio Only', tierClass: 'q-audio', isAudio: true, type: 'audio', formatSelector: 'bestaudio/best', isMax: true }
          ]
        };
      } else {
        const byHeight = new Map();
        for (const v of hlsInfo.variants) {
          if (v.height > 0 && !byHeight.has(v.height)) {
            byHeight.set(v.height, v);
          }
        }
        const sortedHeights = Array.from(byHeight.values()).sort((a, b) => b.height - a.height);
        const formats = sortedHeights.map((v, idx) => ({
          ...this.formatQualityEntry(v.height, { bandwidth: v.bandwidth }),
          isMax: idx === 0
        }));
        if (formats.length === 0) {
          formats.push({
            value: 'best',
            height: 0,
            badge: 'HLS',
            label: `Best Available (${hlsInfo.segmentCount || 'Master'} segments)`,
            tierClass: 'q-hd',
            isAudio: false,
            type: 'video',
            formatSelector: 'bestvideo+bestaudio/best',
            isMax: true
          });
        }
        if (hlsInfo.hasAudio) {
          formats.push({
            value: 'audio',
            height: 0,
            badge: 'M4A',
            label: 'Audio Only',
            tierClass: 'q-audio',
            isAudio: true,
            type: 'audio',
            formatSelector: 'bestaudio/best',
            isMax: false
          });
        }
        result = {
          success: true,
          isYouTube: false,
          isHls: true,
          isMaster: Boolean(hlsInfo.isMaster),
          hasVideo: Boolean(hlsInfo.hasVideo),
          hasAudio: Boolean(hlsInfo.hasAudio),
          isAudioOnly: false,
          hasSeparateAudio: Boolean(hlsInfo.hasSeparateAudio),
          title: '',
          maxHeight: sortedHeights.length > 0 ? sortedHeights[0].height : 0,
          maxQualityLabel: sortedHeights.length > 0 ? formats[0].badge : 'HLS',
          formats
        };
      }
    } else if (isDirectDash) {
      result = {
        success: true,
        isYouTube: false,
        isDash: true,
        title: '',
        maxHeight: 0,
        maxQualityLabel: 'DASH',
        formats: [
          { value: 'best', height: 0, badge: 'DASH', label: 'Best Available DASH Stream', tierClass: 'q-hd', isAudio: false, type: 'video', formatSelector: 'bestvideo+bestaudio/best', isMax: true }
        ]
      };
    } else if (options.allowYtDlpFallback && !isKnownDirectFile && !urlRouter.isTelegramUrl(url)) {
      result = await this.probeFormatsViaYtDlp(url);
    } else {
      result = {
        success: true,
        isYouTube: false,
        title: '',
        maxHeight: 0,
        maxQualityLabel: '',
        formats: []
      };
    }

    if (!hasCustomAuth) {
      const now = Date.now();
      for (const [k, entry] of this.formatProbeCache.entries()) {
        if (!entry || (now - entry.ts) >= FORMAT_PROBE_TTL_MS) {
          this.formatProbeCache.delete(k);
        }
      }
      while (this.formatProbeCache.size >= MAX_FORMAT_PROBE_CACHE) {
        const oldestKey = this.formatProbeCache.keys().next().value;
        if (oldestKey === undefined) break;
        this.formatProbeCache.delete(oldestKey);
      }
      this.formatProbeCache.set(url, { ts: now, data: result });
    }
    return result;
  }

  getTaskStagingDir(id) {
    const safeId = sanitizeFilename(String(id || 'task'), 'task');
    return path.join(appPaths.getStagingDir(), safeId);
  }

  launchExecution(id, abortCtrl, waitPromise = null) {
    const runPromise = (async () => {
      if (waitPromise) {
        try { await waitPromise; } catch (_) {}
      }
      const cur = this.downloads.get(id);
      if (!cur || abortCtrl.signal.aborted || cur.status === 'paused' || cur.status === 'cancelled' || cur.status === 'completed') {
        return;
      }
      await this.executeDownload(id, abortCtrl);
    })()
      .catch((err) => {
        const cur = this.downloads.get(id);
        const isAbort = Boolean(
          abortCtrl.signal.aborted ||
          (err && (err.name === 'AbortError' || err.message === 'Paused' || err.message === 'Cancelled' || err.message === 'Aborted'))
        );
        if (cur && !isAbort && cur.status !== 'cancelled' && cur.status !== 'paused' && cur.status !== 'completed') {
          console.error(`[Download Error ${id}]:`, err.message);
          cur.status = 'error';
          cur.error_message = err.message;
          cur.speed_bps = 0;
          this.saveTask(cur);
          if (this.onNotification) this.onNotification('error', cur);
        } else if (cur && cur.status === 'paused') {
          cur.speed_bps = 0;
          this.saveTask(cur);
        }
        this.processQueue();
      })
      .finally(() => {
        if (this.activePromises.get(id) === runPromise) {
          this.activePromises.delete(id);
        }
        if (this.activeAborts.get(id) === abortCtrl) {
          this.activeAborts.delete(id);
        }
      });

    this.activePromises.set(id, runPromise);
    return runPromise;
  }

  processQueue() {
    const active = this.getActiveCount();
    const availableSlots = Math.max(0, this.maxConcurrent - active);
    const queuedStandard = Array.from(this.downloads.values())
      .filter(d => d.status === 'queued' && !this.activeAborts.has(d.id) && urlRouter.classifyUrl(d.url).engine !== 'tdl')
      .sort((a, b) => a.created_at - b.created_at);

    for (let i = 0; i < Math.min(availableSlots, queuedStandard.length); i++) {
      const item = queuedStandard[i];
      item.status = 'downloading';
      item.error_message = null;
      this.saveTask(item);

      const abortCtrl = new AbortController();
      this.activeAborts.set(item.id, abortCtrl);
      this.launchExecution(item.id, abortCtrl, this.activePromises.get(item.id) || null);
    }

    // Dedicated isolated Telegram queue (maxConcurrent = 1 by default)
    const activeTdl = this.getActiveTelegramCount();
    if (activeTdl < tdlWorkerQueue.maxConcurrent) {
      const nextTdl = Array.from(this.downloads.values())
        .filter(d => d.status === 'queued' && !this.activeAborts.has(d.id) && urlRouter.classifyUrl(d.url).engine === 'tdl')
        .sort((a, b) => a.created_at - b.created_at)[0];
      if (nextTdl) {
        nextTdl.status = 'downloading';
        nextTdl.error_message = null;
        this.saveTask(nextTdl);

        const abortCtrl = new AbortController();
        this.activeAborts.set(nextTdl.id, abortCtrl);
        this.launchExecution(nextTdl.id, abortCtrl, this.activePromises.get(nextTdl.id) || null);
      }
    }
  }

  loadTasks() {
    try {
      const items = db.getAllDownloads();
      for (const item of items) {
        const wasInterrupted = item.status === 'downloading' || item.status === 'demuxing';
        if (wasInterrupted) {
          item.status = 'paused';
        }
        item.speed_bps = 0;
        this.downloads.set(item.id, item);
        if (wasInterrupted) {
          this.saveTask(item);
        }
      }
    } catch (e) {
      console.warn('[TurboGrab DB Load Error]:', e.message);
    }
  }

  saveTask(item) {
    try {
      db.saveDownload(item);
    } catch (e) {
      console.warn('[TurboGrab DB Save Error]:', e.message);
    }
  }

  getAll() {
    return Array.from(this.downloads.values()).sort((a, b) => b.created_at - a.created_at);
  }

  getStats() {
    const active = Array.from(this.downloads.values()).filter(d => d.status === 'downloading' || d.status === 'demuxing');
    const totalSpeed = active.reduce((sum, d) => sum + (d.speed_bps || 0), 0);
    return {
      global_speed_bps: totalSpeed,
      active_downloads: active.length,
      total_downloads: this.downloads.size,
      speed_limit_bps: this.speedLimitBps
    };
  }

  findDuplicate(url, filename, telegramOpts = null) {
    const normalizeOpts = (o) => {
      if (!o || typeof o !== 'object') return '';
      return JSON.stringify({
        chatId: o.chatId || '',
        topicId: o.topicId || '',
        rangeFrom: o.rangeFrom || '',
        rangeTo: o.rangeTo || '',
        latestLimit: o.latestLimit || '',
        filter: o.filter || ''
      });
    };
    const incomingKey = normalizeOpts(telegramOpts);
    for (const item of this.downloads.values()) {
      if (item.url === url && item.status !== 'error') {
        if (telegramOpts || item.telegram_opts) {
          if (normalizeOpts(item.telegram_opts) !== incomingKey) continue;
        }
        return { isDuplicate: true, existingId: item.id, status: item.status };
      }
    }
    return { isDuplicate: false };
  }

  resolveDestinationPath(filename, destinationFolder = null, explicitDestPath = null, currentTaskId = null) {
    const safeFile = sanitizeFilename(filename, `download_${Date.now()}`);
    const catInfo = determineCategory(safeFile);
    const targetFolder = path.resolve(
      destinationFolder
        || (explicitDestPath ? path.dirname(explicitDestPath) : catInfo.folder)
    );

    fs.mkdirSync(targetFolder, { recursive: true });

    const ext = path.extname(safeFile);
    const baseName = path.basename(safeFile, ext);
    let destPath = explicitDestPath && !destinationFolder
      ? path.resolve(explicitDestPath)
      : path.join(targetFolder, safeFile);

    // Ensure resolved destination path stays strictly inside targetFolder (no traversal)
    const rel = path.relative(targetFolder, destPath);
    if (rel.startsWith('..') || path.isAbsolute(rel)) {
      destPath = path.join(targetFolder, safeFile);
    }

    const normalizePathKey = (p) => (process.platform === 'win32' ? String(p).toLowerCase() : String(p));
    const activeClaimStates = new Set(['pending', 'probing', 'queued', 'downloading', 'demuxing', 'merging', 'waiting']);
    const isClaimedByOtherTask = (candidatePath) => {
      const targetKey = normalizePathKey(candidatePath);
      for (const d of this.downloads.values()) {
        if (!d || d.id === currentTaskId) continue;
        if (!d.destination_path || normalizePathKey(d.destination_path) !== targetKey) continue;
        if (activeClaimStates.has(d.status)) return true;
        if (d.status === 'paused' && (fs.existsSync(d.destination_path) || fs.existsSync(`${d.destination_path}.part`))) {
          return true;
        }
      }
      return false;
    };

    let counter = 1;
    while (true) {
      if (isClaimedByOtherTask(destPath)) {
        destPath = path.join(targetFolder, `${baseName} (${counter})${ext}`);
        counter++;
        continue;
      }
      if (fs.existsSync(destPath) || fs.existsSync(`${destPath}.part`)) {
        const existingTask = currentTaskId ? this.downloads.get(currentTaskId) : null;
        if (
          existingTask &&
          existingTask.destination_path &&
          normalizePathKey(existingTask.destination_path) === normalizePathKey(destPath) &&
          existingTask.status === 'paused'
        ) {
          break;
        }
        destPath = path.join(targetFolder, `${baseName} (${counter})${ext}`);
        counter++;
        continue;
      }
      break;
    }

    return {
      destPath,
      filename: path.basename(destPath),
      category: catInfo.category
    };
  }

  async startDownload(params) {
    if (!params || typeof params !== 'object' || Array.isArray(params)) {
      throw new Error('Invalid download parameters');
    }
    let {
      url,
      filename,
      cookies,
      referrer,
      user_agent,
      authorization,
      destination_folder,
      destination_path,
      is_stream,
      connections,
      mode,
      checksum_sha256,
      quality
    } = params;

    if (typeof url !== 'string' || !url.trim()) {
      throw new Error('Invalid download URL: missing URL');
    }
    url = url.trim();
    if (typeof referrer === 'string') referrer = sanitizeHeaderValue(referrer);
    else referrer = '';
    if (typeof cookies === 'string') cookies = sanitizeHeaderValue(cookies);
    else cookies = '';
    if (typeof user_agent === 'string') user_agent = sanitizeHeaderValue(user_agent) || DEFAULT_USER_AGENT;
    else user_agent = DEFAULT_USER_AGENT;
    if (typeof authorization === 'string') authorization = sanitizeHeaderValue(authorization) || null;
    else authorization = null;
    if (typeof filename !== 'string') filename = '';
    if (typeof destination_folder !== 'string' || !destination_folder.trim()) destination_folder = null;
    if (typeof destination_path !== 'string' || !destination_path.trim()) destination_path = null;

    if ((url.startsWith('blob:') || isGoogleVideoPlaybackUrl(url)) && referrer) {
      url = referrer;
    }
    if (!urlRouter.isValidSupportedInput(url)) {
      throw new Error('Invalid download URL: only valid http://, https://, Telegram links, or tdl export JSON paths without control characters are supported');
    }

    const route = urlRouter.classifyUrl(url);

    if (route.engine === 'tdl') {
      if (route.telegram && route.telegram.isInvite) {
        throw new Error(urlRouter.INVITE_ERROR_MESSAGE);
      }
      if (!tdlWorkerQueue.hasStorageData()) {
        throw new Error('TELEGRAM_AUTH_REQUIRED: Sign in to Telegram first to download Telegram media');
      }
      if (route.telegram && route.telegram.normalizedUrl && !route.isTelegramJson) {
        url = route.telegram.normalizedUrl;
      }
    }

    // YouTube playlist expansion into individual queued video tasks inside existing queue model
    if (route.engine === 'ytdlp' && route.isPlaylist) {
      const expanded = await ytdlpWorker.expandPlaylistViaYtDlp(url, engineManager);
      if (expanded.entries.length === 0) {
        throw new Error('No downloadable videos found in playlist');
      }
      const firstParams = {
        ...params,
        url: expanded.entries[0].url,
        filename: expanded.entries[0].title ? `${sanitizeFilename(expanded.entries[0].title)}.mp4` : filename,
        is_stream: true
      };
      const firstId = await this.startDownload(firstParams);
      for (let i = 1; i < expanded.entries.length; i++) {
        const entry = expanded.entries[i];
        await this.startDownload({
          ...params,
          url: entry.url,
          filename: entry.title ? `${sanitizeFilename(entry.title)}.mp4` : undefined,
          is_stream: true
        }).catch(() => {});
      }
      return firstId;
    }

    // Deduplication check: respect duplicate_detection setting
    let dupDetectionEnabled = true;
    try {
      dupDetectionEnabled = db.getSetting('duplicate_detection') !== 'false';
    } catch (_) {}

    if (url && dupDetectionEnabled) {
      const duplicate = this.findDuplicate(url, filename, params.telegram_opts || null);
      if (duplicate.isDuplicate && (duplicate.status === 'downloading' || duplicate.status === 'queued')) {
        console.log(`[Deduplication]: Reusing active task ${duplicate.existingId} for ${url}`);
        return duplicate.existingId;
      }
    }

    const id = 'task_' + Date.now() + '_' + Math.random().toString(36).substr(2, 6);

    if (url && (url.startsWith('blob:') || isGoogleVideoPlaybackUrl(url)) && referrer) {
      url = referrer;
    }

    if (!filename) {
      try {
        const u = new URL(url);
        const base = path.basename(u.pathname);
        if (base && base !== '/') {
          filename = decodeURIComponent(base);
        }
      } catch (_) {}
    }

    const reqFormatSelector = ytdlpWorker.sanitizeFormatSelector(params.formatSelector || params.format_selector || '');
    const reqType = String(params.type || '').toLowerCase() === 'audio' || params.audioOnly || String(quality || '').toLowerCase() === 'audio'
      ? 'audio'
      : 'video';
    const isForceYtDlp = Boolean(
      params.forceYtDlp ||
      (reqFormatSelector && !url.toLowerCase().includes('.m3u8') && !url.toLowerCase().includes('.mpd') && route.engine !== 'tdl')
    );

    const wantsAudioHls = reqType === 'audio' && !isYouTubeUrl(url) && !isForceYtDlp;
    const wantsAudioYtDlp = reqType === 'audio' && (isYouTubeUrl(url) || isForceYtDlp);
    const defaultFallback = wantsAudioHls
      ? `audio_${Date.now()}.m4a`
      : wantsAudioYtDlp
        ? `audio_${Date.now()}.mp3`
        : (is_stream || isYouTubeUrl(url) || isForceYtDlp)
          ? `video_${Date.now()}.mp4`
          : `download_${Date.now()}`;
    filename = sanitizeFilename(filename || defaultFallback, defaultFallback);

    const isYT = route.engine === 'ytdlp';
    const isTdl = route.engine === 'tdl';

    if (isTdl) {
      // Strip synthetic _telegram tag if present and pick clean subfolder/category
      filename = filename.replace(/_telegram$/i, '').trim() || `Telegram_${Date.now()}`;
    }

    const ext = path.extname(filename);
    const hasKnownMediaExt = /\.(mp4|mkv|webm|mov|avi|flv|mp3|m4a|aac|opus|wav|flac)$/i.test(filename);
    if (wantsAudioYtDlp) {
      if (ext.toLowerCase() !== '.mp3') {
        const base = hasKnownMediaExt ? path.basename(filename, ext) : filename;
        filename = `${base}.mp3`;
      }
    } else if (wantsAudioHls) {
      if (!ext || ext.toLowerCase() === '.mp4') {
        filename = `${ext ? path.basename(filename, ext) : filename}.m4a`;
      }
    } else if (!isTdl && (isYT || isForceYtDlp || (!ext && is_stream))) {
      if (!hasKnownMediaExt) {
        filename += '.mp4';
      }
    }

    if (url && !isTdl) {
      netPool.preconnectUrl(url, { warmTls: false });
    }

    const explicitFolder = destination_folder || (destination_path ? path.dirname(destination_path) : null);
    let resolvedDest = this.resolveDestinationPath(filename, explicitFolder, destination_path || null, id);
    if (isTdl) {
      const tgFilter = (params.telegram_opts && params.telegram_opts.filter) || 'videos';
      const catInfo = determineCategory(tgFilter === 'documents' ? 'file.pdf' : 'file.mp4');
      resolvedDest.category = catInfo.category;
      if (!explicitFolder && !destination_path) {
        const isBatchChannel = !(route.telegram && route.telegram.isSinglePost);
        const topicSuffix = params.telegram_opts && params.telegram_opts.topicId ? `_topic_${params.telegram_opts.topicId}` : '';
        const folderBase = sanitizeFilename(`${filename}${topicSuffix}`, 'Telegram');
        const batchDir = isBatchChannel
          ? path.join(catInfo.folder, folderBase)
          : catInfo.folder;
        resolvedDest.destPath = path.join(batchDir, folderBase);
      }
    }

    const isStream = is_stream || isYT || url.includes('.m3u8') || url.includes('.mpd');

    const settingMaxConns = getMaxConnectionsPerTaskSetting();
    const rawConns = Number(connections);
    // Strict Rule 4: Telegram jobs never share the aggressive multi-connection HTTP pool
    const numConns = isTdl
      ? 1
      : (Number.isFinite(rawConns) && rawConns >= 1 && rawConns <= 32 ? Math.round(rawConns) : settingMaxConns);
    const effectiveMode = (mode === 'normal' || mode === 'high_speed' || mode === 'smart')
      ? mode
      : getDownloadModeSetting();

    const segments = Array.from({ length: numConns }, (_, i) => ({
      id: i,
      start_byte: 0,
      end_byte: 0,
      current_offset: 0,
      speed_bps: 0,
      active_worker_id: i,
      is_completed: false
    }));

    const isActiveSlotAvailable = isTdl
      ? this.getActiveTelegramCount() < tdlWorkerQueue.maxConcurrent
      : this.getActiveCount() < this.maxConcurrent;
    const initialStatus = isActiveSlotAvailable ? 'downloading' : 'queued';

    const item = {
      id,
      url,
      resolved_url: null,
      filename: resolvedDest.filename,
      destination_path: resolvedDest.destPath,
      destination_folder: explicitFolder,
      total_bytes: 0,
      downloaded_bytes: 0,
      speed_bps: 0,
      eta_seconds: 0,
      status: initialStatus,
      category: resolvedDest.category,
      is_stream: isStream,
      connections: numConns,
      mode: effectiveMode,
      quality: reqType === 'audio'
        ? 'audio'
        : (quality || (Number(params.height) > 0 ? `${Math.round(Number(params.height))}p` : 'best')),
      format_selector: reqFormatSelector || null,
      media_type: reqType,
      force_ytdlp: isForceYtDlp,
      telegram_opts: params.telegram_opts && typeof params.telegram_opts === 'object' ? { ...params.telegram_opts } : null,
      etag: null,
      last_modified: null,
      checksum_sha256: checksum_sha256 || null,
      verified_hash: null,
      error_message: null,
      retry_count: 0,
      segments,
      cookies,
      referrer,
      user_agent: user_agent || DEFAULT_USER_AGENT,
      authorization: authorization || null,
      created_at: Date.now(),
      updated_at: Date.now(),
      completed_at: null
    };

    this.downloads.set(id, item);
    this.saveTask(item);

    if (isActiveSlotAvailable) {
      const abortController = new AbortController();
      this.activeAborts.set(id, abortController);
      this.launchExecution(id, abortController);
    }

    return id;
  }

  async startBatch(items) {
    const createdIds = [];
    for (const item of items) {
      if (item && item.url) {
        const id = await this.startDownload(item);
        createdIds.push(id);
      }
    }
    return createdIds;
  }

  async finalizeCompletedDownload(item, finalPath, completionLog) {
    if (!item || item.status === 'paused' || item.status === 'cancelled') {
      return;
    }
    const stat = fs.existsSync(finalPath) ? fs.statSync(finalPath) : null;
    if (stat) {
      if (!item.total_bytes || item.total_bytes < stat.size) {
        item.total_bytes = stat.size;
      }
      item.downloaded_bytes = item.total_bytes > 0 ? item.total_bytes : stat.size;
    }
    item.status = 'completed';
    item.speed_bps = 0;
    item.eta_seconds = 0;
    item.completed_at = Date.now();
    item.segments.forEach((s) => { s.is_completed = true; });
    this.saveTask(item);

    // Wait briefly (up to 15s) for SHA-256 verification so download_history immediately has checksum_sha256;
    // if a multi-GB file takes longer, recordHistory still runs cleanly and updateHistoryChecksum backfills it.
    try {
      const hashPromise = this.calculateChecksumAsync(item.id, finalPath);
      await Promise.race([
        hashPromise,
        new Promise((r) => setTimeout(r, 15000))
      ]);
    } catch (_) {}

    db.recordHistory(item);
    if (completionLog) console.log(completionLog);
    if (this.onNotification) this.onNotification('completed', item);
    this.processQueue();
  }

  async executeDownload(id, abortCtrl) {
    const item = this.downloads.get(id);
    if (!item || abortCtrl.signal.aborted || item.status === 'paused' || item.status === 'cancelled') return;

    let { url, cookies, referrer, user_agent, authorization } = item;
    const route = urlRouter.classifyUrl(url);

    if (route.engine === 'tdl') {
      if (route.telegram && route.telegram.isInvite) {
        throw new Error(urlRouter.INVITE_ERROR_MESSAGE);
      }
      if (!tdlWorkerQueue.hasStorageData()) {
        throw new Error('TELEGRAM_AUTH_REQUIRED: Sign in to Telegram first to download Telegram media');
      }
      if (route.telegram && route.telegram.normalizedUrl && !route.isTelegramJson) {
        url = route.telegram.normalizedUrl;
      }
    }

    // 1. Telegram (tdl) isolated single-concurrency worker
    if (route.engine === 'tdl') {
      await this.downloadTelegramMedia(item, abortCtrl, route);
      return;
    }

    // 2. YouTube / yt-dlp video downloader via managed yt-dlp + FFmpeg + JS runtime
    if (route.engine === 'ytdlp' || item.force_ytdlp) {
      await this.downloadYouTubeVideo(item, abortCtrl);
      return;
    }

    // 2. HLS (.m3u8) or DASH (.mpd) playlist stream
    if (url.toLowerCase().includes('.m3u8') || url.toLowerCase().includes('.mpd')) {
      const destExt = path.extname(item.destination_path || '').toLowerCase();
      const audioOnlyRequest =
        String(item.quality || '').toLowerCase() === 'audio' ||
        destExt === '.m4a' ||
        destExt === '.mp3' ||
        destExt === '.aac';
      item.status = 'downloading';
      try {
        await streamDemuxer.downloadAndMuxHls(
          url,
          item.destination_path,
          {
            cookies,
            referrer,
            userAgent: user_agent,
            authorization,
            quality: item.quality,
            audioOnly: audioOnlyRequest,
            taskId: item.id,
            isPaused: () => {
              if (item.status === 'cancelled') return false;
              if (item.status === 'paused') return true;
              return Boolean(
                abortCtrl.signal.aborted &&
                abortCtrl.signal.reason &&
                abortCtrl.signal.reason.message === 'Paused'
              );
            }
          },
          (p) => {
            if (item.status === 'paused' || item.status === 'cancelled') return;
            if (p.phase === 'muxing' && item.status !== 'demuxing') {
              item.status = 'demuxing';
            } else if (p.phase !== 'muxing' && item.status === 'demuxing') {
              item.status = 'downloading';
            }
            item.downloaded_bytes = p.downloadedBytes;
            item.total_bytes = p.totalBytes > 0 ? p.totalBytes : 0;
            item.speed_bps = p.speedBps;
            item.eta_seconds = p.etaSeconds;
            const pct = Math.min(1, Math.max(0, p.totalBytes > 0 ? p.downloadedBytes / p.totalBytes : ((p.progressPct || 0) / 100)));
            const completedCount = Math.floor(pct * item.segments.length);
            item.segments.forEach((seg, idx) => {
              seg.is_completed = idx < completedCount;
            });
          },
          () => abortCtrl.signal.aborted
        );
      } catch (err) {
        if (item.status === 'paused' || item.status === 'cancelled' || abortCtrl.signal.aborted) {
          item.speed_bps = 0;
          if (item.status !== 'cancelled') this.saveTask(item);
          return;
        }
        throw err;
      }

      if (item.status === 'paused' || item.status === 'cancelled' || abortCtrl.signal.aborted) {
        item.speed_bps = 0;
        if (item.status !== 'cancelled') this.saveTask(item);
        return;
      }

      await this.finalizeCompletedDownload(
        item,
        item.destination_path,
        `[TurboGrab] Stream Download Completed: ${item.destination_path}`
      );
      return;
    }

    // 3. Direct multi-part HTTP range accelerator
    await this.downloadDirectMultiPart(item, abortCtrl);
  }

  async downloadResumableTrackToFile(trackUrl, trackFilePath, expectedSize, headers, abortCtrl, onProgressBytes) {
    const dir = path.dirname(trackFilePath);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

    let existingBytes = 0;
    if (fs.existsSync(trackFilePath)) {
      try {
        existingBytes = fs.statSync(trackFilePath).size;
      } catch (err) {
        console.warn('[TurboGrab Track Stat Notice]:', err && err.message ? err.message : err);
      }
    }

    if (expectedSize > 0 && existingBytes >= expectedSize) {
      if (existingBytes > expectedSize) {
        fs.truncateSync(trackFilePath, expectedSize);
        existingBytes = expectedSize;
      }
      if (onProgressBytes) onProgressBytes(existingBytes);
      return existingBytes;
    }

    let currentPos = existingBytes;
    let totalDownloaded = existingBytes;
    const maxRetries = 4;

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      if (abortCtrl.signal.aborted) {
        throw new Error('Paused');
      }

      const reqHeaders = { ...headers };
      if (currentPos > 0) {
        reqHeaders['Range'] = `bytes=${currentPos}-`;
      }

      let fileHandle = null;
      let streamDone = false;
      let reader = null;
      try {
        const res = await fetchWithTimeout(trackUrl, { headers: reqHeaders }, abortCtrl.signal, 25000);
        if (res.status === 416) {
          try { await res.body?.cancel(); } catch (_) {}
          if (expectedSize > 0 && currentPos >= expectedSize) {
            return currentPos;
          }
          // Existing partial file exceeded or mismatched remote range -> restart cleanly from 0
          currentPos = 0;
          totalDownloaded = 0;
          continue;
        }
        if (!res.ok) {
          try { await res.body?.cancel(); } catch (_) {}
          const err = new Error(`HTTP ${res.status} downloading YouTube track`);
          if (res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429) {
            err.fatal = true;
          }
          throw err;
        }

        if (currentPos > 0 && res.status === 200) {
          // Server ignored Range and restarted from byte 0
          currentPos = 0;
          totalDownloaded = 0;
        } else if (currentPos > 0 && res.status === 206) {
          const parsedCr = parseContentRange(res.headers.get('content-range'));
          if (parsedCr && parsedCr.start !== currentPos) {
            if (parsedCr.start === 0) {
              currentPos = 0;
              totalDownloaded = 0;
            } else {
              try { await res.body?.cancel(); } catch (_) {}
              throw new Error(`Invalid Content-Range start ${parsedCr.start} (expected ${currentPos})`);
            }
          }
        }

        fileHandle = await fs.promises.open(trackFilePath, currentPos > 0 ? 'r+' : 'w+');
        if (currentPos === 0) {
          await fileHandle.truncate(0);
        }

        const WRITE_BUFFER_SIZE = 256 * 1024;
        const writeBuf = Buffer.allocUnsafe(WRITE_BUFFER_SIZE);
        let bufOffset = 0;
        let bufStartPos = currentPos;

        const flushBuf = async () => {
          if (bufOffset > 0) {
            const lenToWrite = bufOffset;
            const writeAt = bufStartPos;
            bufStartPos += lenToWrite;
            bufOffset = 0;
            await fileHandle.write(writeBuf, 0, lenToWrite, writeAt);
          }
        };

        reader = res.body.getReader();
        try {
          while (true) {
            if (abortCtrl.signal.aborted) break;
            const { done, value } = await readChunkWithTimeout(reader, abortCtrl.signal, 30000);
            if (done) {
              streamDone = true;
              break;
            }
            let len = value.length;
            let srcOffset = 0;
            while (len > 0) {
              const space = WRITE_BUFFER_SIZE - bufOffset;
              const toCopy = Math.min(len, space);
              writeBuf.set(value.subarray(srcOffset, srcOffset + toCopy), bufOffset);
              bufOffset += toCopy;
              srcOffset += toCopy;
              len -= toCopy;
              currentPos += toCopy;
              totalDownloaded += toCopy;
              if (bufOffset >= WRITE_BUFFER_SIZE) {
                await flushBuf();
              }
            }
            if (onProgressBytes) onProgressBytes(totalDownloaded);
            if (this.speedLimitBps > 0) {
              await this.throttleBytes(value.length);
            }
          }
        } finally {
          await flushBuf().catch(() => {});
          if (!streamDone) {
            try { await reader.cancel(); } catch (_) {}
          }
        }

        if (abortCtrl.signal.aborted) {
          throw new Error('Paused');
        }
        if (expectedSize > 0 && currentPos < expectedSize) {
          throw new Error(`Premature EOF on YouTube track at ${currentPos}/${expectedSize}`);
        }
        try { await fileHandle.sync(); } catch (_) {}
        return currentPos;
      } catch (err) {
        if (abortCtrl.signal.aborted || err.fatal || attempt >= maxRetries) {
          throw err;
        }
        const backoff = Math.pow(2, attempt + 1) * 350 + Math.random() * 200;
        await new Promise(r => setTimeout(r, backoff));
      } finally {
        if (fileHandle) {
          try { await fileHandle.close(); } catch (_) {}
        }
      }
    }
    return currentPos;
  }

  async downloadWithYtDlp(url, dest, partPath, stagingDir, item, _ffmpegPath, abortCtrl) {
    return await ytdlpWorker.downloadWithYtDlp({
      url,
      partPath,
      stagingDir,
      item,
      abortCtrl,
      engineManager,
      moveFileAtomicFn: moveFileAtomic
    });
  }

  async downloadYouTubeVideo(item, abortCtrl) {
    const { url } = item;
    item.status = 'downloading';

    const stagingDir = this.getTaskStagingDir(item.id);
    if (!fs.existsSync(stagingDir)) fs.mkdirSync(stagingDir, { recursive: true });

    const reqQuality = (item.quality || '').toLowerCase();
    const isAudioOnly = reqQuality === 'audio' || reqQuality === 'mp3' || reqQuality === 'm4a';
    if (isAudioOnly && path.extname(item.filename).toLowerCase() !== '.mp3') {
      const safeBase = path.basename(item.filename, path.extname(item.filename));
      const audioFilename = sanitizeFilename(`${safeBase}.mp3`, 'audio.mp3');
      const resolvedAudio = this.resolveDestinationPath(audioFilename, item.destination_folder || null, null, item.id);
      item.filename = resolvedAudio.filename;
      item.category = resolvedAudio.category;
      item.destination_path = resolvedAudio.destPath;
    }

    const dest = item.destination_path;
    const partPath = `${dest}.part`;
    const cleanupPartOnly = () => {
      try { if (fs.existsSync(partPath)) fs.unlinkSync(partPath); } catch (_) {}
    };
    const cleanupAllStaging = () => {
      cleanupPartOnly();
      try { fs.rmSync(stagingDir, { recursive: true, force: true }); } catch (_) {}
    };

    try {
      this.saveTask(item);
      await ytdlpWorker.downloadWithYtDlp({
        url,
        partPath,
        stagingDir,
        item,
        abortCtrl,
        engineManager,
        moveFileAtomicFn: moveFileAtomic
      });

      const finalPartStat = fs.existsSync(partPath) ? fs.statSync(partPath) : null;
      if (!finalPartStat || finalPartStat.size === 0) {
        cleanupPartOnly();
        throw new Error('YouTube download produced an empty output file');
      }

      if (abortCtrl.signal.aborted || item.status === 'paused' || item.status === 'cancelled') {
        throw new Error(item.status === 'cancelled' ? 'Cancelled' : 'Paused');
      }

      // Update destination path if yt-dlp resolved a clearer title
      let finalDest = dest;
      if (item.filename && item.filename !== path.basename(dest)) {
        const resolvedTitleDest = this.resolveDestinationPath(item.filename, item.destination_folder || null, null, item.id);
        item.filename = resolvedTitleDest.filename;
        item.category = resolvedTitleDest.category;
        item.destination_path = resolvedTitleDest.destPath;
        finalDest = resolvedTitleDest.destPath;
      }

      moveFileAtomic(partPath, finalDest);
      cleanupAllStaging();

      await this.finalizeCompletedDownload(
        item,
        finalDest,
        `[TurboGrab] YouTube Video Download Completed: ${finalDest}`
      );
    } catch (err) {
      cleanupPartOnly();
      if (abortCtrl.signal.aborted || item.status === 'paused' || item.status === 'cancelled') {
        if (item.status === 'paused') {
          let stagedBytes = 0;
          try {
            if (fs.existsSync(stagingDir)) {
              for (const f of fs.readdirSync(stagingDir)) {
                if (f.endsWith('.part')) {
                  stagedBytes += fs.statSync(path.join(stagingDir, f)).size;
                }
              }
            }
          } catch (_) {}
          if (stagedBytes > 0) item.downloaded_bytes = stagedBytes;
          item.speed_bps = 0;
          this.saveTask(item);
        } else if (item.status === 'cancelled') {
          cleanupAllStaging();
        }
        return;
      }
      console.error('[YouTube Download Error]:', err);
      item.status = 'error';
      item.error_message = err.message;
      item.speed_bps = 0;
      this.saveTask(item);
      if (this.onNotification) this.onNotification('error', item);
      this.processQueue();
    }
  }

  async downloadTelegramMedia(item, abortCtrl, route) {
    const { url } = item;
    item.status = 'downloading';
    this.saveTask(item);

    try {
      const outDir = await tdlWorkerQueue.enqueueAndRun({
        url,
        item,
        abortCtrl,
        engineManager,
        isJsonExport: Boolean(route && route.isTelegramJson)
      });

      if (abortCtrl.signal.aborted || item.status === 'paused' || item.status === 'cancelled') {
        throw new Error(item.status === 'cancelled' ? 'Cancelled' : 'Paused');
      }

      item.destination_path = outDir;
      item.status = 'completed';
      item.speed_bps = 0;
      item.eta_seconds = 0;
      item.completed_at = Date.now();
      item.segments.forEach((s) => { s.is_completed = true; });
      this.saveTask(item);
      db.recordHistory(item);
      console.log(`[TurboGrab] Telegram Download Completed -> ${outDir}`);
      if (this.onNotification) this.onNotification('completed', item);
      this.processQueue();
    } catch (err) {
      if (abortCtrl.signal.aborted || item.status === 'paused' || item.status === 'cancelled') {
        if (item.status === 'paused') {
          item.speed_bps = 0;
          this.saveTask(item);
        }
        return;
      }
      console.error('[Telegram Download Error]:', err);
      item.status = 'error';
      item.error_message = err.message;
      item.speed_bps = 0;
      this.saveTask(item);
      if (this.onNotification) this.onNotification('error', item);
      this.processQueue();
    }
  }

  async fetchFollowingRedirects(initialUrl, method, baseHeaders, extraHeaders, signal, timeoutMs = 20000) {
    if (urlRouter.isTelegramUrl(initialUrl)) {
      throw new Error('HTTP_BLOCKED_TELEGRAM: Telegram URLs cannot use the native HTTP engine');
    }
    let currentUrl = initialUrl;
    let currentMethod = method;
    const cookieJar = new Map();
    const maxRedirects = 10;

    for (let hop = 0; hop <= maxRedirects; hop++) {
      const hopHeaders = buildHeadersForTarget(currentUrl, initialUrl, baseHeaders, extraHeaders, cookieJar);
      const resp = await fetchWithTimeout(
        currentUrl,
        {
          method: currentMethod,
          headers: hopHeaders,
          redirect: 'manual'
        },
        signal,
        timeoutMs
      );

      absorbSetCookies(resp, cookieJar);

      if ([301, 302, 303, 307, 308].includes(resp.status)) {
        const location = resp.headers.get('location');
        try { await resp.body?.cancel(); } catch (_) {}
        if (!location) {
          throw new Error(`HTTP ${resp.status} redirect missing Location header`);
        }
        if (hop === maxRedirects) {
          throw new Error(`Too many redirects (${maxRedirects}) resolving download URL`);
        }
        currentUrl = new URL(location, currentUrl).toString();
        if (urlRouter.isTelegramUrl(currentUrl)) {
          throw new Error('HTTP_BLOCKED_TELEGRAM: Redirected to Telegram URL which cannot use the native HTTP engine');
        }
        if (resp.status === 303 && currentMethod !== 'HEAD' && currentMethod !== 'GET') {
          currentMethod = 'GET';
        }
        continue;
      }

      return {
        response: resp,
        resolvedUrl: currentUrl,
        cookieJar
      };
    }
  }

  async probeDownload(url, baseHeaders, signal) {
    if (urlRouter.isTelegramUrl(url)) {
      throw new Error('HTTP_BLOCKED_TELEGRAM: Telegram URLs cannot use the native HTTP engine');
    }
    let probeResp = null;
    let resolvedUrl = url;
    let usedRangeGet = false;
    let cookieJar = new Map();

    const hostPref = netPool.getHostProbePreference(url);
    const skipHeadFastPath = Boolean(hostPref && hostPref.preferRangeGet);

    // 1. Try HEAD first unless per-host cache already learned this host prefers Range GET (saves 1 full RTT)
    if (!skipHeadFastPath) {
      try {
        const headRes = await this.fetchFollowingRedirects(url, 'HEAD', baseHeaders, {}, signal, 15000);
        probeResp = headRes.response;
        resolvedUrl = headRes.resolvedUrl;
        cookieJar = headRes.cookieJar;
        try { await probeResp.body?.cancel(); } catch (_) {}
      } catch (err) {
        if (signal.aborted) throw err;
        probeResp = null;
      }
    }

    const headStatus = probeResp ? probeResp.status : 0;
    const headContentLength = probeResp ? parseInt(probeResp.headers.get('content-length') || '0', 10) : 0;
    const needsRangeGetFallback =
      skipHeadFastPath ||
      !probeResp ||
      headStatus === 403 ||
      headStatus === 405 ||
      headStatus === 501 ||
      headStatus >= 400 ||
      !Number.isFinite(headContentLength) ||
      headContentLength <= 0;

    if (!skipHeadFastPath && !needsRangeGetFallback) {
      netPool.recordHostProbePreference(url, false);
      if (resolvedUrl && resolvedUrl !== url) netPool.recordHostProbePreference(resolvedUrl, false);
    }

    // 2. Direct or fallback GET Range: bytes=0-0
    if (needsRangeGetFallback) {
      usedRangeGet = true;
      const startProbeUrl = resolvedUrl || url;
      const getRes = await this.fetchFollowingRedirects(
        startProbeUrl,
        'GET',
        baseHeaders,
        { Range: 'bytes=0-0' },
        signal,
        20000
      );
      probeResp = getRes.response;
      resolvedUrl = getRes.resolvedUrl;
      for (const [k, v] of getRes.cookieJar.entries()) {
        cookieJar.set(k, v);
      }
      try { await probeResp.body?.cancel(); } catch (_) {}

      // If fast-path skipped HEAD on a 0-byte resource returning 416, fall back once to HEAD
      if (skipHeadFastPath && probeResp && probeResp.status === 416) {
        usedRangeGet = false;
        const headRes = await this.fetchFollowingRedirects(url, 'HEAD', baseHeaders, {}, signal, 15000);
        probeResp = headRes.response;
        resolvedUrl = headRes.resolvedUrl;
        for (const [k, v] of headRes.cookieJar.entries()) {
          cookieJar.set(k, v);
        }
        try { await probeResp.body?.cancel(); } catch (_) {}
        netPool.recordHostProbePreference(url, false);
      } else if (!skipHeadFastPath && probeResp && (probeResp.status === 200 || probeResp.status === 206)) {
        netPool.recordHostProbePreference(url, true);
        if (resolvedUrl && resolvedUrl !== url) netPool.recordHostProbePreference(resolvedUrl, true);
      }
    }

    if (!probeResp || (probeResp.status !== 200 && probeResp.status !== 206)) {
      const code = probeResp ? probeResp.status : 'NO_RESPONSE';
      const statusText = probeResp && probeResp.statusText ? ` ${probeResp.statusText}` : '';
      throw new Error(`HTTP ${code}${statusText}: Server rejected download request`);
    }

    let totalSize = 0;
    let acceptsRanges = false;

    if (probeResp.status === 206) {
      const cr = probeResp.headers.get('content-range') || '';
      const slashIdx = cr.indexOf('/');
      if (slashIdx !== -1) {
        const rawTotal = cr.slice(slashIdx + 1).trim();
        const parsedTotal = /^\d+$/.test(rawTotal) ? parseInt(rawTotal, 10) : 0;
        if (parsedTotal > 0) {
          totalSize = parsedTotal;
          acceptsRanges = true;
        }
      }
      if (totalSize === 0) {
        const cl = parseInt(probeResp.headers.get('content-length') || '0', 10);
        if (Number.isFinite(cl) && cl > 1) {
          totalSize = cl;
        }
        acceptsRanges = false;
      }
    } else {
      // HTTP 200 OK
      const cl = parseInt(probeResp.headers.get('content-length') || '0', 10);
      totalSize = Number.isFinite(cl) && cl > 0 ? cl : 0;
      const acceptRangesHeader = (probeResp.headers.get('accept-ranges') || '').toLowerCase().trim();
      // If we explicitly sent Range: bytes=0-0 and the server returned 200 instead of 206, do NOT trust Range
      acceptsRanges = !usedRangeGet && acceptRangesHeader === 'bytes' && totalSize > 0;
    }

    return {
      status: probeResp.status,
      headers: probeResp.headers,
      resolvedUrl,
      cookieJar,
      totalSize,
      acceptsRanges
    };
  }

  async downloadDirectMultiPart(item, abortCtrl) {
    const { url, cookies, referrer, authorization } = item;

    const baseHeaders = {
      'User-Agent': item.user_agent || DEFAULT_USER_AGENT
    };
    if (cookies) baseHeaders['Cookie'] = cookies;
    if (referrer) baseHeaders['Referer'] = referrer;
    if (authorization) baseHeaders['Authorization'] = authorization;

    // 1. Probe server capabilities, resolve redirect chain, and validate HTTP status
    const probe = await this.probeDownload(url, baseHeaders, abortCtrl.signal);
    const effectiveUrl = probe.resolvedUrl || url;
    item.resolved_url = effectiveUrl;

    const totalSize = probe.totalSize;
    const acceptsRanges = probe.acceptsRanges;
    const newEtag = probe.headers.get('etag');
    const newLastMod = probe.headers.get('last-modified');

    // Update filename from Content-Disposition or Content-Type MIME, preserving explicit destination_folder
    // and running duplicate-filename collision resolution AFTER updating filename
    const cd = probe.headers.get('content-disposition');
    const parsedName = parseContentDispositionFilename(cd);
    let filenameUpdated = false;
    if (parsedName) {
      const sanitized = sanitizeFilename(parsedName, item.filename);
      if (sanitized && sanitized !== item.filename) {
        item.filename = sanitized;
        filenameUpdated = true;
      }
    } else if (!path.extname(item.filename)) {
      const extFromMime = getExtensionFromMime(probe.headers.get('content-type'));
      if (extFromMime) {
        item.filename = sanitizeFilename(item.filename + extFromMime, item.filename);
        filenameUpdated = true;
      }
    }

    if (filenameUpdated) {
      const resolvedDest = this.resolveDestinationPath(
        item.filename,
        item.destination_folder || null,
        null,
        item.id
      );
      item.filename = resolvedDest.filename;
      item.category = resolvedDest.category;
      item.destination_path = resolvedDest.destPath;
    }

    item.total_bytes = totalSize;
    const dest = item.destination_path;
    const partPath = `${dest}.part`;

    // Ensure parent directory exists
    const destDir = path.dirname(dest);
    if (!fs.existsSync(destDir)) {
      fs.mkdirSync(destDir, { recursive: true });
    }

    // Free disk space pre-flight check
    if (totalSize > 0) {
      try {
        if (fs.statfsSync) {
          const fsStat = fs.statfsSync(destDir);
          const freeBytes = fsStat.bavail * fsStat.bsize;
          if (freeBytes < totalSize) {
            throw new Error(`Insufficient disk space: ${(freeBytes / (1024 * 1024)).toFixed(1)} MB available, ${(totalSize / (1024 * 1024)).toFixed(1)} MB required.`);
          }
        }
      } catch (err) {
        if (err.message && err.message.includes('Insufficient disk space')) {
          throw err;
        }
      }
    }

    // ETag & Last-Modified validation on resume to prevent corrupted data
    let isResuming = item.downloaded_bytes > 0 && fs.existsSync(partPath);
    if (!isResuming && item.downloaded_bytes > 0 && fs.existsSync(dest)) {
      // Migrate legacy partial file to .part
      try {
        moveFileAtomic(dest, partPath);
        isResuming = true;
      } catch (err) {
        console.warn('[TurboGrab Partial Migrate Notice]:', err && err.message ? err.message : err);
      }
    }

    if (isResuming) {
      const etagChanged = item.etag && newEtag && newEtag !== item.etag;
      const lastModChanged = item.last_modified && newLastMod && newLastMod !== item.last_modified;
      if (etagChanged || lastModChanged) {
        console.warn(`[TurboGrab Resume] Remote validator changed. Restarting clean download.`);
        item.downloaded_bytes = 0;
        isResuming = false;
        try { fs.unlinkSync(partPath); } catch (_) {}
      }
    }

    item.etag = newEtag;
    item.last_modified = newLastMod;
    this.saveTask(item);

    // Determine optimal concurrency based on configured mode and max_connections_per_task
    const maxAllowedConns = Math.min(32, Math.max(1, item.connections || getMaxConnectionsPerTaskSetting()));
    let numWorkers = maxAllowedConns;
    if (!acceptsRanges || totalSize <= 1024 * 512) {
      numWorkers = 1;
    } else if (item.mode === 'normal') {
      numWorkers = Math.min(maxAllowedConns, 4);
    } else if (item.mode === 'smart') {
      let smartTarget = 4;
      if (totalSize > 50 * 1024 * 1024) smartTarget = 16;
      else if (totalSize > 10 * 1024 * 1024) smartTarget = 8;
      numWorkers = Math.min(maxAllowedConns, smartTarget);
    } else if (item.mode === 'high_speed') {
      numWorkers = maxAllowedConns;
    }

    const runAbortCtrl = new AbortController();
    const onOuterAbort = () => runAbortCtrl.abort(abortCtrl.signal.reason);
    if (abortCtrl.signal.aborted) {
      runAbortCtrl.abort(abortCtrl.signal.reason);
    } else {
      abortCtrl.signal.addEventListener('abort', onOuterAbort, { once: true });
    }

    const requestHeadersForWorker = buildHeadersForTarget(
      effectiveUrl,
      url,
      baseHeaders,
      {},
      probe.cookieJar
    );

    let fileHandle = null;
    let activeDownloaded = isResuming ? item.downloaded_bytes : 0;
    const startTime = Date.now();
    let lastTime = startTime;
    let lastBytes = activeDownloaded;
    let usedMultiPart = false;
    const activeWorkerStates = new Map();

    try {
      fileHandle = await fs.promises.open(partPath, isResuming ? 'r+' : 'w+');
      if (totalSize > 0 && !isResuming) {
        try {
          await fileHandle.truncate(totalSize);
        } catch (err) {
          console.warn('[TurboGrab Prealloc Notice]:', err && err.message ? err.message : err);
        }
      }

      let fallbackToSingleStream = false;

      if (numWorkers > 1 && totalSize > 0) {
        usedMultiPart = true;
        const canRestoreSegments =
          isResuming &&
          Array.isArray(item.segments) &&
          item.segments.length >= 1 &&
          item.segments.some(s => s.end_byte > 0);

        if (canRestoreSegments) {
          item.segments = item.segments.map((s, idx) => {
            const start = Math.max(0, Math.min(s.start_byte, totalSize - 1));
            const end = Math.max(start, Math.min(s.end_byte, totalSize - 1));
            const cur = Math.min(Math.max(typeof s.current_offset === 'number' ? s.current_offset : start, start), end + 1);
            const done = cur > end || Boolean(s.is_completed);
            return {
              id: typeof s.id === 'number' ? s.id : idx,
              start_byte: start,
              end_byte: end,
              current_offset: done ? end + 1 : cur,
              speed_bps: 0,
              active_worker_id: null,
              is_completed: done
            };
          });
          activeDownloaded = item.segments.reduce(
            (sum, seg) => sum + Math.max(0, Math.min(seg.current_offset, seg.end_byte + 1) - seg.start_byte),
            0
          );
          item.downloaded_bytes = activeDownloaded;
          lastBytes = activeDownloaded;
        } else {
          const chunkSize = Math.ceil(totalSize / numWorkers);
          const freshSegments = [];
          for (let i = 0; i < numWorkers; i++) {
            const start = i * chunkSize;
            if (start >= totalSize) break;
            const end = Math.min((i + 1) * chunkSize - 1, totalSize - 1);
            freshSegments.push({
              id: i,
              start_byte: start,
              end_byte: end,
              current_offset: start,
              speed_bps: 0,
              active_worker_id: null,
              is_completed: false
            });
          }
          item.segments = freshSegments;
        }

        const assignedSegIds = new Set();
        const claimNextSegment = (workerIdx) => {
          // 1. First pick any unassigned incomplete segment (handles >numWorkers segments after resume)
          const pending = item.segments.find((s) => !s.is_completed && !assignedSegIds.has(s.id) && s.current_offset <= s.end_byte);
          if (pending) {
            assignedSegIds.add(pending.id);
            pending.active_worker_id = workerIdx;
            return {
              workerIdx,
              seg: pending,
              current: pending.current_offset,
              diskOffset: pending.current_offset,
              retries: 0
            };
          }

          // 2. Dynamic work-stealing from the slowest active worker without losing completed bytes
          let maxRem = 0;
          let victim = null;
          for (const other of activeWorkerStates.values()) {
            if (other.workerIdx !== workerIdx && other.seg) {
              const rem = other.seg.end_byte - other.current;
              if (rem > maxRem && rem > 1024 * 512) {
                maxRem = rem;
                victim = other;
              }
            }
          }

          if (victim) {
            const midpoint = victim.current + Math.floor((victim.seg.end_byte - victim.current) / 2);
            const stolenEnd = victim.seg.end_byte;
            victim.seg.end_byte = midpoint;

            const nextSegId = item.segments.reduce((m, s) => Math.max(m, s.id), -1) + 1;
            const stolenSeg = {
              id: nextSegId,
              start_byte: midpoint + 1,
              end_byte: stolenEnd,
              current_offset: midpoint + 1,
              speed_bps: 0,
              active_worker_id: workerIdx,
              is_completed: false
            };
            item.segments.push(stolenSeg);
            assignedSegIds.add(stolenSeg.id);
            return {
              workerIdx,
              seg: stolenSeg,
              current: stolenSeg.start_byte,
              diskOffset: stolenSeg.start_byte,
              retries: 0
            };
          }

          return null;
        };

        const WRITE_BUFFER_SIZE = 256 * 1024; // 256KB coalesced memory buffer per worker
        let fatalError = null;

        const runWorkerSlot = async (workerIdx) => {
          const writeBuf = Buffer.allocUnsafe(WRITE_BUFFER_SIZE);
          let bufOffset = 0;
          let bufStartPos = 0;
          let w = claimNextSegment(workerIdx);
          if (!w) return;
          activeWorkerStates.set(workerIdx, w);
          bufStartPos = w.current;

          const flushWorkerBuffer = async () => {
            if (bufOffset > 0 && w && w.seg) {
              const lenToWrite = bufOffset;
              const writeAt = bufStartPos;
              bufStartPos += lenToWrite;
              bufOffset = 0;
              await fileHandle.write(writeBuf, 0, lenToWrite, writeAt);
              w.diskOffset = writeAt + lenToWrite;
              w.seg.current_offset = w.diskOffset;
            }
          };

          try {
            while (w && !runAbortCtrl.signal.aborted) {
              if (w.current > w.seg.end_byte) {
                await flushWorkerBuffer();
                w.seg.current_offset = w.seg.end_byte + 1;
                w.seg.is_completed = true;
                w.seg.active_worker_id = null;

                w = claimNextSegment(workerIdx);
                if (!w) {
                  activeWorkerStates.delete(workerIdx);
                  break;
                }
                activeWorkerStates.set(workerIdx, w);
              }

              bufStartPos = w.current;
              bufOffset = 0;

              const rangeHeader = `bytes=${w.current}-${w.seg.end_byte}`;
              const chunkHeaders = { ...requestHeadersForWorker, Range: rangeHeader };

              try {
                const res = await fetchWithTimeout(
                  effectiveUrl,
                  { headers: chunkHeaders },
                  runAbortCtrl.signal,
                  25000
                );

                if (res.status === 429 || res.status === 503) {
                  try { await res.body?.cancel(); } catch (_) {}
                  w.retries++;
                  if (w.retries > 5) throw new Error(`HTTP ${res.status} rate limit exceeded`);
                  const retryAfter = parseInt(res.headers.get('retry-after') || '0', 10);
                  const delay = retryAfter > 0 ? retryAfter * 1000 : Math.pow(2, w.retries) * 500 + Math.random() * 400;
                  await new Promise(r => setTimeout(r, Math.min(delay, 15000)));
                  continue;
                }

                if (res.status === 200) {
                  // Server ignored Range header and returned full 200 OK — fall back cleanly to single-stream
                  try { await res.body?.cancel(); } catch (_) {}
                  const rangeErr = new Error('Server returned 200 OK instead of 206 Partial Content');
                  rangeErr.fallbackSingleStream = true;
                  rangeErr.fatal = true;
                  throw rangeErr;
                }

                if (res.status !== 206) {
                  try { await res.body?.cancel(); } catch (_) {}
                  const statusErr = new Error(`HTTP ${res.status} streaming range (expected 206 Partial Content)`);
                  if (res.status >= 400 && res.status < 500 && res.status !== 408) {
                    statusErr.fatal = true;
                  }
                  throw statusErr;
                }

                const reader = res.body.getReader();
                let streamDone = false;
                try {
                  while (w.current <= w.seg.end_byte) {
                    if (runAbortCtrl.signal.aborted) break;
                    const { done, value } = await readChunkWithTimeout(reader, runAbortCtrl.signal, 30000);
                    if (done) {
                      streamDone = true;
                      break;
                    }

                    let len = value.length;
                    // Boundary check in case work was stolen mid-flight
                    if (w.current + len - 1 > w.seg.end_byte) {
                      len = (w.seg.end_byte - w.current) + 1;
                    }
                    if (len <= 0) break;

                    const keptBytes = len;
                    let srcOffset = 0;
                    while (len > 0) {
                      const space = WRITE_BUFFER_SIZE - bufOffset;
                      const toCopy = Math.min(len, space);
                      writeBuf.set(value.subarray(srcOffset, srcOffset + toCopy), bufOffset);
                      bufOffset += toCopy;
                      srcOffset += toCopy;
                      len -= toCopy;
                      w.current += toCopy;
                      activeDownloaded += toCopy;

                      if (bufOffset >= WRITE_BUFFER_SIZE) {
                        await flushWorkerBuffer();
                      }
                    }

                    item.downloaded_bytes = totalSize > 0 ? Math.min(totalSize, activeDownloaded) : activeDownloaded;

                    if (this.speedLimitBps > 0) {
                      await this.throttleBytes(keptBytes);
                    }

                    const now = Date.now();
                    if (now - lastTime >= 200) {
                      const dt = (now - lastTime) / 1000;
                      const speed = Math.max(0, Math.round((activeDownloaded - lastBytes) / dt));
                      item.speed_bps = speed;
                      if (totalSize > activeDownloaded && speed > 0) {
                        item.eta_seconds = Math.round((totalSize - activeDownloaded) / speed);
                      }
                      lastTime = now;
                      lastBytes = activeDownloaded;

                      w.seg.current_offset = w.diskOffset;
                      w.seg.is_completed = w.current > w.seg.end_byte;
                    }
                  }
                  if (w.current > w.seg.end_byte && !streamDone && !runAbortCtrl.signal.aborted) {
                    const eofCheck = await readChunkWithTimeout(reader, runAbortCtrl.signal, 500).catch(() => null);
                    if (eofCheck && eofCheck.done) streamDone = true;
                  }
                } finally {
                  await flushWorkerBuffer();
                  if (!streamDone) {
                    try { await reader.cancel(); } catch (_) {}
                  }
                }

                if (w.current > w.seg.end_byte) {
                  w.seg.current_offset = w.seg.end_byte + 1;
                  w.seg.is_completed = true;
                  w.seg.active_worker_id = null;
                } else if (!runAbortCtrl.signal.aborted) {
                  // Server closed stream before end of range — retry remaining sub-range
                  throw new Error(`Premature EOF on worker ${workerIdx} at offset ${w.current} (expected ${w.seg.end_byte})`);
                }
              } catch (err) {
                await flushWorkerBuffer().catch(() => {});
                if (err && err.fallbackSingleStream) {
                  fallbackToSingleStream = true;
                  runAbortCtrl.abort(err);
                  throw err;
                }
                if (runAbortCtrl.signal.aborted) break;
                w.retries++;
                item.retry_count = (item.retry_count || 0) + 1;
                if (!err.fatal && w.retries <= 4) {
                  const backoff = Math.pow(2, w.retries) * 350 + Math.random() * 250;
                  await new Promise(r => setTimeout(r, backoff));
                } else {
                  fatalError = err;
                  runAbortCtrl.abort(err);
                  throw err;
                }
              }
            }
          } finally {
            await flushWorkerBuffer().catch(() => {});
            activeWorkerStates.delete(workerIdx);
          }
        };

        const workerIndices = Array.from({ length: Math.min(numWorkers, item.segments.length) }, (_, idx) => idx);
        const results = await Promise.allSettled(workerIndices.map(idx => runWorkerSlot(idx)));
        if (!abortCtrl.signal.aborted && !fallbackToSingleStream) {
          const rejected = results.find(r => r.status === 'rejected');
          if (fatalError) throw fatalError;
          if (rejected) throw rejected.reason;
        }
      }

      if (fallbackToSingleStream) {
        // Reset worker state cleanly for single-stream fallback
        usedMultiPart = false;
        activeWorkerStates.clear();
        isResuming = false;
        activeDownloaded = 0;
        item.downloaded_bytes = 0;
        lastBytes = 0;
        item.segments = [{
          id: 0,
          start_byte: 0,
          end_byte: totalSize > 0 ? totalSize - 1 : 0,
          current_offset: 0,
          speed_bps: 0,
          active_worker_id: 0,
          is_completed: false
        }];
      }

      if (numWorkers === 1 || totalSize === 0 || fallbackToSingleStream) {
        usedMultiPart = false;
        const singleAbortCtrl = new AbortController();
        const onOuterSingleAbort = () => singleAbortCtrl.abort(abortCtrl.signal.reason);
        if (abortCtrl.signal.aborted) {
          singleAbortCtrl.abort(abortCtrl.signal.reason);
        } else {
          abortCtrl.signal.addEventListener('abort', onOuterSingleAbort, { once: true });
        }
        try {
          // Single-stream with validated disk offset, strict Content-Range/416 handling & coalesced async writes
          const WRITE_BUFFER_SIZE = 256 * 1024;
          const writeBuf = Buffer.allocUnsafe(WRITE_BUFFER_SIZE);
          const allowRangeResume = acceptsRanges && !fallbackToSingleStream;
          let actualDiskOffset = 0;
          if (isResuming && allowRangeResume && fs.existsSync(partPath)) {
            try {
              actualDiskOffset = fs.statSync(partPath).size;
            } catch (_) {
              actualDiskOffset = item.downloaded_bytes || 0;
            }
          }
          let writePos = isResuming && allowRangeResume
            ? (totalSize > 0 ? Math.min(actualDiskOffset, totalSize) : actualDiskOffset)
            : 0;
          if (!isResuming || !allowRangeResume) {
            activeDownloaded = 0;
            writePos = 0;
            lastBytes = 0;
            try { await fileHandle.truncate(0); } catch (_) {}
          } else {
            activeDownloaded = writePos;
            lastBytes = writePos;
            item.downloaded_bytes = writePos;
          }

          let singleRetries = 0;
          let completedSingle = totalSize > 0 && writePos === totalSize;

          while (!completedSingle && !singleAbortCtrl.signal.aborted) {
            let bufOffset = 0;
            let bufStartPos = writePos;

            const flushSingleBuffer = async () => {
              if (bufOffset > 0) {
                const lenToWrite = bufOffset;
                const writeAt = bufStartPos;
                bufStartPos += lenToWrite;
                bufOffset = 0;
                await fileHandle.write(writeBuf, 0, lenToWrite, writeAt);
                writePos = writeAt + lenToWrite;
              }
            };

            try {
              const singleHeaders = { ...requestHeadersForWorker };
              if (writePos > 0 && allowRangeResume) {
                singleHeaders['Range'] = `bytes=${writePos}-`;
              }

              const res = await fetchWithTimeout(effectiveUrl, { headers: singleHeaders }, singleAbortCtrl.signal, 25000);
              if (res.status === 416) {
                try { await res.body?.cancel(); } catch (_) {}
                if (totalSize > 0 && writePos >= totalSize) {
                  await fileHandle.truncate(totalSize);
                  activeDownloaded = totalSize;
                  completedSingle = true;
                  break;
                }
                // Invalid local offset relative to remote file -> restart cleanly from byte 0
                writePos = 0;
                bufStartPos = 0;
                activeDownloaded = 0;
                lastBytes = 0;
                await fileHandle.truncate(0);
                continue;
              }
              if (res.status === 429 || res.status === 503) {
                try { await res.body?.cancel(); } catch (_) {}
                singleRetries++;
                if (singleRetries > 4) throw new Error(`HTTP ${res.status} rate limit exceeded`);
                const backoff = Math.pow(2, singleRetries) * 500 + Math.random() * 300;
                await new Promise(r => setTimeout(r, backoff));
                continue;
              }
              if (!res.ok) {
                try { await res.body?.cancel(); } catch (_) {}
                const err = new Error(`HTTP ${res.status}${res.statusText ? ` ${res.statusText}` : ''}`);
                if (res.status >= 400 && res.status < 500 && res.status !== 408) err.fatal = true;
                throw err;
              }

              if (writePos > 0 && res.status === 200) {
                // Server ignored Range header and sent full response -> reset from byte 0 cleanly
                writePos = 0;
                bufStartPos = 0;
                activeDownloaded = 0;
                lastBytes = 0;
                await fileHandle.truncate(0);
              } else if (writePos > 0 && res.status === 206) {
                const parsedCr = parseContentRange(res.headers.get('content-range'));
                if (parsedCr && parsedCr.start !== writePos) {
                  if (parsedCr.start === 0) {
                    writePos = 0;
                    bufStartPos = 0;
                    activeDownloaded = 0;
                    lastBytes = 0;
                    await fileHandle.truncate(0);
                  } else {
                    try { await res.body?.cancel(); } catch (_) {}
                    throw new Error(`Invalid Content-Range start ${parsedCr.start} (expected ${writePos})`);
                  }
                }
              }

              const reader = res.body.getReader();
              let singleStreamDone = false;
              try {
                while (true) {
                  if (singleAbortCtrl.signal.aborted) break;
                  const { done, value } = await readChunkWithTimeout(reader, singleAbortCtrl.signal, 30000);
                  if (done) {
                    singleStreamDone = true;
                    break;
                  }

                  let len = value.length;
                  if (totalSize > 0 && activeDownloaded + len > totalSize) {
                    len = Math.max(0, totalSize - activeDownloaded);
                  }
                  if (len <= 0) {
                    singleStreamDone = true;
                    break;
                  }
                  let srcOffset = 0;
                  while (len > 0) {
                    const space = WRITE_BUFFER_SIZE - bufOffset;
                    const toCopy = Math.min(len, space);
                    writeBuf.set(value.subarray(srcOffset, srcOffset + toCopy), bufOffset);
                    bufOffset += toCopy;
                    srcOffset += toCopy;
                    len -= toCopy;
                    activeDownloaded += toCopy;

                    if (bufOffset >= WRITE_BUFFER_SIZE) {
                      await flushSingleBuffer();
                    }
                  }

                  item.downloaded_bytes = totalSize > 0 ? Math.min(totalSize, activeDownloaded) : activeDownloaded;

                  if (this.speedLimitBps > 0) {
                    await this.throttleBytes(srcOffset);
                  }

                  const now = Date.now();
                  if (now - lastTime >= 200) {
                    const dt = (now - lastTime) / 1000;
                    const speed = Math.max(0, Math.round((activeDownloaded - lastBytes) / dt));
                    item.speed_bps = speed;
                    if (totalSize > activeDownloaded && speed > 0) {
                      item.eta_seconds = Math.round((totalSize - activeDownloaded) / speed);
                    }
                    lastTime = now;
                    lastBytes = activeDownloaded;

                    if (totalSize > 0) {
                      const pct = Math.min(1, activeDownloaded / totalSize);
                      const completedChunks = Math.floor(pct * item.segments.length);
                      item.segments.forEach((seg, idx) => {
                        seg.is_completed = idx < completedChunks;
                      });
                    }
                  }
                }
              } finally {
                await flushSingleBuffer();
                if (!singleStreamDone) {
                  try { await reader.cancel(); } catch (_) {}
                }
              }

              if (singleAbortCtrl.signal.aborted) break;

              if (totalSize > 0 && activeDownloaded < totalSize) {
                throw new Error(`Premature EOF at ${activeDownloaded} of ${totalSize} bytes`);
              }
              completedSingle = true;
            } catch (err) {
              await flushSingleBuffer().catch(() => {});
              if (singleAbortCtrl.signal.aborted) break;
              singleRetries++;
              item.retry_count = (item.retry_count || 0) + 1;
              if (!err.fatal && singleRetries <= 3) {
                const backoff = Math.pow(2, singleRetries) * 400 + Math.random() * 250;
                await new Promise(r => setTimeout(r, backoff));
              } else {
                throw err;
              }
            }
          }
        } finally {
          abortCtrl.signal.removeEventListener('abort', onOuterSingleAbort);
        }
      }

      if (!abortCtrl.signal.aborted) {
        try { await fileHandle.sync(); } catch (_) {}
      }
    } finally {
      abortCtrl.signal.removeEventListener('abort', onOuterAbort);
      if (fileHandle) {
        try { await fileHandle.close(); } catch (_) {}
      }
      if (abortCtrl.signal.aborted && item.status === 'paused') {
        if (usedMultiPart && Array.isArray(item.segments) && item.segments.length > 0) {
          const flushedTotal = item.segments.reduce(
            (sum, seg) => sum + Math.max(0, Math.min(seg.current_offset, seg.end_byte + 1) - seg.start_byte),
            0
          );
          item.downloaded_bytes = flushedTotal;
        } else if (fs.existsSync(partPath)) {
          try {
            item.downloaded_bytes = fs.statSync(partPath).size;
          } catch (err) {
            console.warn('[TurboGrab Part Stat Notice]:', err && err.message ? err.message : err);
          }
        }
        item.speed_bps = 0;
        this.saveTask(item);
      }
    }

    if (!abortCtrl.signal.aborted && item.status !== 'paused' && item.status !== 'cancelled') {
      const partStat = fs.existsSync(partPath) ? fs.statSync(partPath) : null;
      const actualDiskBytes = partStat ? partStat.size : 0;

      if (totalSize > 0) {
        const allSegmentsComplete = !usedMultiPart || item.segments.every(s => s.is_completed || s.current_offset > s.end_byte);
        if (actualDiskBytes !== totalSize || activeDownloaded !== totalSize || !allSegmentsComplete) {
          throw new Error(
            `Truncated download detected: expected ${totalSize} bytes, got ${actualDiskBytes} bytes on disk (${activeDownloaded} transferred).`
          );
        }
      }

      moveFileAtomic(partPath, dest);

      const finalBytes = totalSize > 0 ? totalSize : actualDiskBytes;
      item.total_bytes = finalBytes;
      item.downloaded_bytes = finalBytes;
      await this.finalizeCompletedDownload(
        item,
        dest,
        `[TurboGrab] File Download Completed: ${dest} (${finalBytes} bytes)`
      );
    }
  }

  async calculateChecksumAsync(id, filePath) {
    if (!filePath || !fs.existsSync(filePath)) return null;
    return await new Promise((resolve) => {
      try {
        const hash = crypto.createHash('sha256');
        const stream = fs.createReadStream(filePath);
        let settled = false;
        const done = (val) => {
          if (!settled) {
            settled = true;
            resolve(val);
          }
        };
        stream.on('data', (chunk) => hash.update(chunk));
        stream.on('end', () => {
          const digest = hash.digest('hex');
          const item = this.downloads.get(id);
          if (item) {
            item.verified_hash = digest;
            if (!item.checksum_sha256) {
              item.checksum_sha256 = digest;
            }
            this.saveTask(item);
            console.log(`[TurboGrab Integrity] SHA-256 for ${item.filename}: ${digest}`);
          }
          try { db.updateHistoryChecksum(id, digest); } catch (_) {}
          done(digest);
        });
        stream.on('error', (err) => {
          console.warn(`[TurboGrab Integrity Notice] SHA-256 failed for ${filePath}:`, err.message);
          done(null);
        });
      } catch (err) {
        console.warn(`[TurboGrab Integrity Notice] SHA-256 skipped:`, err.message);
        resolve(null);
      }
    });
  }

  pauseDownload(id) {
    const item = this.downloads.get(id);
    if (item && (item.status === 'downloading' || item.status === 'demuxing' || item.status === 'queued')) {
      item.status = 'paused';
      item.speed_bps = 0;
      const abort = this.activeAborts.get(id);
      if (abort) abort.abort(new Error('Paused'));
      this.saveTask(item);
      this.processQueue();
      return true;
    }
    return false;
  }

  resumeDownload(id) {
    const item = this.downloads.get(id);
    if (!item || item.status === 'cancelled' || item.status === 'completed') {
      return false;
    }
    if (item.status === 'downloading' || item.status === 'demuxing') {
      return false;
    }
    if (item.status === 'paused' || item.status === 'error' || item.status === 'queued') {
      const isTdl = urlRouter.classifyUrl(item.url).engine === 'tdl';
      const limit = isTdl ? tdlWorkerQueue.maxConcurrent : this.maxConcurrent;
      const active = isTdl ? this.getActiveTelegramCount() : this.getActiveCount();
      if (active >= limit) {
        item.status = 'queued';
        item.error_message = null;
        item.speed_bps = 0;
        this.saveTask(item);
        return true;
      }
      item.status = 'downloading';
      item.error_message = null;
      const abortCtrl = new AbortController();
      const prevPromise = this.activePromises.get(id) || null;
      this.activeAborts.set(id, abortCtrl);
      this.launchExecution(id, abortCtrl, prevPromise);
      return true;
    }
    return false;
  }

  async cancelDownload(id, deleteFile = false) {
    const item = this.downloads.get(id);
    const destPath = item ? item.destination_path : null;
    if (item) {
      item.status = 'cancelled';
      item.speed_bps = 0;
    }
    const abort = this.activeAborts.get(id);
    if (abort) abort.abort(new Error('Cancelled'));

    const activePromise = this.activePromises.get(id) || null;
    this.downloads.delete(id);
    this.activeAborts.delete(id);
    this.scheduledTriggerGuard.delete(id);
    try { db.deleteDownload(id); } catch (_) {}
    this.processQueue();

    // Wait for workers / file handles / FFmpeg to settle cleanly before deleting files (Windows safety)
    if (activePromise) {
      try {
        await Promise.race([
          activePromise.catch(() => {}),
          new Promise((r) => setTimeout(r, 3000))
        ]);
      } catch (err) {
        console.warn('[TurboGrab Cancel Wait Notice]:', err && err.message ? err.message : err);
      }
    }

    const safeTaskId = String(id).replace(/[^a-zA-Z0-9_-]/g, '_');
    const ytStagingDir = this.getTaskStagingDir(id);
    await unlinkWithRetry(ytStagingDir, true);
    const tdlJobDir = path.join(appPaths.getJobsDir(), safeTaskId);
    await unlinkWithRetry(tdlJobDir, true);

    if (destPath) {
      cleanupOrphanedTmpFiles([path.dirname(destPath)]);
      const partPath = `${destPath}.part`;
      const hlsTempDir = path.join(path.dirname(destPath), `.turbograb_tmp_${safeTaskId}`);
      await unlinkWithRetry(hlsTempDir, true);
      await unlinkWithRetry(partPath, false);
      if (deleteFile) {
        await unlinkWithRetry(destPath, false);
      }
    }
    return true;
  }

  bulkPause() {
    for (const item of this.downloads.values()) {
      if (item.status === 'downloading' || item.status === 'demuxing') {
        this.pauseDownload(item.id);
      }
    }
  }

  bulkResume() {
    for (const item of this.downloads.values()) {
      if (item.status === 'paused') {
        this.resumeDownload(item.id);
      }
    }
  }

  async bulkDelete(completedOnly = false) {
    const ops = [];
    for (const item of Array.from(this.downloads.values())) {
      if (!completedOnly || item.status === 'completed') {
        ops.push(this.cancelDownload(item.id, false));
      }
    }
    await Promise.allSettled(ops);
  }

  executeCompletionAction(action, downloadItem) {
    if (!action || action === 'none') return;
    if (action === 'notify') {
      if (this.onNotification && downloadItem) {
        this.onNotification('completed', downloadItem);
      }
      return;
    }
    if (this.onPowerAction) {
      try { this.onPowerAction(action, downloadItem); } catch (_) {}
      return;
    }
    try {
      if (action === 'shutdown') {
        if (process.platform === 'win32') spawn('shutdown', ['/s', '/t', '30'], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
      } else if (action === 'sleep') {
        if (process.platform === 'win32') spawn('rundll32.exe', ['powrprof.dll,SetSuspendState', '0,1,0'], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
      }
    } catch (_) {}
  }

  initSchedulerLoop() {
    this.schedulerInterval = setInterval(() => {
      try {
        const tasks = db.getScheduledTasks();
        const now = Date.now();
        for (const t of tasks) {
          const item = this.downloads.get(t.download_id);

          if (t.status === 'pending' && t.scheduled_time <= now) {
            if (this.scheduledTriggerGuard.has(t.id)) continue;
            this.scheduledTriggerGuard.add(t.id);

            if (!item || item.status === 'completed' || item.status === 'cancelled') {
              db.updateScheduledTaskStatus(t.id, item && item.status === 'completed' ? 'completed' : 'cancelled');
              this.scheduledTriggerGuard.delete(t.id);
              continue;
            }

            if (item.status === 'paused' || item.status === 'queued') {
              console.log(`[TurboGrab Scheduler] Triggering scheduled task for download ID: ${t.download_id}`);
              db.updateScheduledTaskStatus(t.id, 'running');
              this.resumeDownload(t.download_id);
            } else if (item.status === 'downloading' || item.status === 'demuxing') {
              db.updateScheduledTaskStatus(t.id, 'running');
            }
          } else if (t.status === 'running') {
            if (t.stop_time && t.stop_time <= now) {
              if (item && (item.status === 'downloading' || item.status === 'demuxing' || item.status === 'queued')) {
                console.log(`[TurboGrab Scheduler] Stop time reached; pausing download ID: ${t.download_id}`);
                this.pauseDownload(t.download_id);
              }
              db.updateScheduledTaskStatus(t.id, 'completed');
              this.scheduledTriggerGuard.delete(t.id);
              continue;
            }

            if (!item || item.status === 'cancelled') {
              db.updateScheduledTaskStatus(t.id, 'cancelled');
              this.scheduledTriggerGuard.delete(t.id);
            } else if (item.status === 'completed') {
              db.updateScheduledTaskStatus(t.id, 'completed');
              this.scheduledTriggerGuard.delete(t.id);
              this.executeCompletionAction(t.action_on_complete, item);
            } else if (item.status === 'error') {
              db.updateScheduledTaskStatus(t.id, 'cancelled');
              this.scheduledTriggerGuard.delete(t.id);
            }
          }
        }
      } catch (err) {
        console.warn('[TurboGrab Scheduler Error]:', err && err.message ? err.message : err);
      }
    }, 1000);
  }

  initAutoSaveLoop() {
    this.autoSaveInterval = setInterval(() => {
      try {
        for (const item of this.downloads.values()) {
          if (item.status === 'downloading' || item.status === 'demuxing') {
            this.saveTask(item);
          }
        }
      } catch (err) {
        console.warn('[TurboGrab AutoSave Error]:', err && err.message ? err.message : err);
      }
    }, 3000);
  }

  // Stop background timers (scheduler + autosave). Required for clean shutdown
  // in tests and prevents the Node process from hanging after script completion.
  dispose() {
    if (this.schedulerInterval) clearInterval(this.schedulerInterval);
    if (this.autoSaveInterval) clearInterval(this.autoSaveInterval);
    this.schedulerInterval = null;
    this.autoSaveInterval = null;
    try { engineManager.stopAutoUpdater(); } catch (_) {}
  }
}

const instance = new DownloadManager();
instance.parseContentDispositionFilename = parseContentDispositionFilename;
instance.sanitizeFilename = sanitizeFilename;
module.exports = instance;
