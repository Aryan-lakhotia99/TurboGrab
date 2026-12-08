const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { URL } = require('url');
const { spawn } = require('child_process');
const { Ytdl } = require('@distube/ytdl-core');
const streamDemuxer = require('./streamDemuxer.cjs');
const db = require('./db.cjs');

// Node 22/24's built-in fetch (native undici) provides HTTP/1.1 & connection pooling
// safely without cross-version Agent dispatcher teardown races.

const ytdl = new Ytdl();
const DOWNLOAD_DIR = path.join(os.homedir(), 'Downloads');
if (!fs.existsSync(DOWNLOAD_DIR)) fs.mkdirSync(DOWNLOAD_DIR, { recursive: true });

const DEFAULT_USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36';
const WINDOWS_RESERVED_RE = /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(\..*)?$/i;
const MAX_FORMAT_PROBE_CACHE = 100;
const FORMAT_PROBE_TTL_MS = 120000;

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
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  try {
    const u = new URL(rawUrl);
    const host = u.hostname.toLowerCase();
    const isYtHost = host === 'youtu.be' || host === 'youtube.com' || host.endsWith('.youtube.com');
    if (!isYtHost) return false;
    if (host === 'youtu.be') return u.pathname.length > 1;
    const p = u.pathname.toLowerCase();
    return (
      p.startsWith('/watch') ||
      p.startsWith('/shorts/') ||
      p.startsWith('/live/') ||
      p.startsWith('/embed/')
    );
  } catch (_) {
    return rawUrl.includes('youtube.com/watch') || rawUrl.includes('youtu.be/') || rawUrl.includes('youtube.com/shorts') || rawUrl.includes('youtube.com/live/');
  }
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
    return await fetch(targetUrl, { ...options, signal: timeoutCtrl.signal });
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
    const proc = spawn(ffmpegPath, args, { stdio: ['ignore', 'ignore', 'pipe'] });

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
      if (d.status === 'downloading' || d.status === 'demuxing') {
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
      label = `8K Ultra HD (${h}p)`;
      tierClass = 'q-4k';
    } else if (h >= 2160) {
      badge = '4K';
      label = `4K Ultra HD (${h}p)`;
      tierClass = 'q-4k';
    } else if (h >= 1440) {
      badge = '2K';
      label = `2K Quad HD (${h}p)`;
      tierClass = 'q-2k';
    } else if (h >= 1080) {
      badge = `${h}p`;
      label = `Full HD ${h}p`;
      tierClass = 'q-hd';
    } else if (h >= 720) {
      badge = `${h}p`;
      label = `HD ${h}p`;
      tierClass = 'q-hd';
    } else if (h >= 480) {
      badge = `${h}p`;
      label = `Standard ${h}p`;
    } else if (h >= 360) {
      badge = `${h}p`;
      label = `Fast ${h}p`;
    } else {
      badge = `${h}p`;
      label = `Low ${h}p`;
    }
    return {
      value: `${h}p`,
      height: h,
      badge,
      label,
      tierClass,
      isAudio: false,
      ...extra
    };
  }

  async probeFormatsViaYtDlp(url) {
    const infoJson = await new Promise((resolve, reject) => {
      const proc = spawn('yt-dlp', ['--dump-single-json', '--no-playlist', '--no-warnings', url], {
        stdio: ['ignore', 'pipe', 'pipe']
      });
      let out = '';
      let err = '';
      const timer = setTimeout(() => {
        try { proc.kill(); } catch (_) {}
        reject(new Error('yt-dlp metadata probe timed out'));
      }, 15000);
      proc.stdout.on('data', c => { out += c.toString(); });
      proc.stderr.on('data', c => { if (err.length < 2048) err += c.toString(); });
      proc.on('error', (e) => { clearTimeout(timer); reject(e); });
      proc.on('close', (code) => {
        clearTimeout(timer);
        if (code === 0 && out.trim()) {
          try { resolve(JSON.parse(out)); } catch (parseErr) { reject(parseErr); }
        } else {
          reject(new Error(`yt-dlp metadata failed (${code}): ${err.trim()}`));
        }
      });
    });

    const title = infoJson.title || '';
    const byHeight = new Map();
    let hasAudio = false;
    for (const f of (infoJson.formats || [])) {
      if (f.acodec && f.acodec !== 'none') hasAudio = true;
      const hasVideo = f.vcodec && f.vcodec !== 'none';
      const h = Number(f.height) || 0;
      if (!hasVideo || h <= 0) continue;
      const existing = byHeight.get(h);
      const sizeBytes = Number(f.filesize || f.filesize_approx || 0) || 0;
      if (!existing || sizeBytes > (existing.sizeBytes || 0)) {
        byHeight.set(h, { height: h, fps: Number(f.fps) || 0, sizeBytes });
      }
    }

    const sortedHeights = Array.from(byHeight.values()).sort((a, b) => b.height - a.height);
    const formats = sortedHeights.map((entry) => this.formatQualityEntry(entry.height, {
      fps: entry.fps,
      sizeBytes: entry.sizeBytes
    }));
    if (hasAudio) {
      formats.push({
        value: 'audio',
        height: 0,
        badge: 'MP3',
        label: 'Audio Track Only (.mp3)',
        tierClass: 'q-audio',
        isAudio: true
      });
    }
    const maxHeight = sortedHeights.length > 0 ? sortedHeights[0].height : 0;
    const maxQualityLabel = formats.length > 0 && !formats[0].isAudio ? formats[0].badge : (hasAudio ? 'MP3' : '');
    return {
      success: true,
      isYouTube: true,
      title,
      maxHeight,
      maxQualityLabel,
      formats
    };
  }

  async probeMediaFormats(rawUrl, options = {}) {
    const url = typeof rawUrl === 'string' ? rawUrl.trim() : '';
    if (!url) throw new Error('Missing URL');

    const hasCustomAuth = Boolean(options && (options.cookies || options.authorization || options.referrer));
    const cached = !hasCustomAuth ? this.formatProbeCache.get(url) : null;
    if (cached && Date.now() - cached.ts < 120000) {
      return cached.data;
    }

    let result = null;
    if (isYouTubeUrl(url)) {
      try {
        const info = await ytdl.getInfo(url);
        const title = (info && info.videoDetails && info.videoDetails.title) || '';
        const byHeight = new Map();
        let hasAudio = false;

        for (const f of (info.formats || [])) {
          if (f.hasAudio) hasAudio = true;
          if (!f.hasVideo) continue;
          let h = Number(f.height) || 0;
          if (!h && f.qualityLabel) {
            const m = String(f.qualityLabel).match(/(\d{3,4})p/i);
            if (m) h = parseInt(m[1], 10);
          }
          if (h <= 0) continue;

          const sizeBytes = parseInt(f.contentLength || '0', 10) || 0;
          const isMp4 = (f.mimeType || '').toLowerCase().includes('video/mp4') || f.container === 'mp4';
          const prev = byHeight.get(h);
          if (!prev || (!prev.isMp4 && isMp4) || (prev.isMp4 === isMp4 && sizeBytes > prev.sizeBytes)) {
            byHeight.set(h, { height: h, fps: Number(f.fps) || 0, sizeBytes, isMp4 });
          }
        }

        const sortedHeights = Array.from(byHeight.values()).sort((a, b) => b.height - a.height);
        if (sortedHeights.length === 0) {
          throw new Error('No video heights resolved via ytdl-core');
        }

        const formats = sortedHeights.map((entry) => this.formatQualityEntry(entry.height, {
          fps: entry.fps,
          sizeBytes: entry.sizeBytes
        }));
        if (hasAudio) {
          formats.push({
            value: 'audio',
            height: 0,
            badge: 'MP3',
            label: 'Audio Track Only (.mp3)',
            tierClass: 'q-audio',
            isAudio: true
          });
        }

        const maxHeight = sortedHeights[0].height;
        const maxQualityLabel = formats[0].badge;
        result = {
          success: true,
          isYouTube: true,
          title,
          maxHeight,
          maxQualityLabel,
          formats
        };
      } catch (ytdlErr) {
        try {
          result = await this.probeFormatsViaYtDlp(url);
        } catch (_) {
          throw ytdlErr;
        }
      }
    } else if (url.toLowerCase().includes('.m3u8')) {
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
            { value: 'audio', height: 0, badge: 'M4A', label: 'Audio Track Only (.m4a)', tierClass: 'q-audio', isAudio: true }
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
        const formats = sortedHeights.map((v) =>
          this.formatQualityEntry(v.height, { bandwidth: v.bandwidth })
        );
        if (formats.length === 0) {
          formats.push({
            value: 'best',
            height: 0,
            badge: 'HLS',
            label: `Best Available HLS (${hlsInfo.segmentCount || 'Master'} segments)`,
            tierClass: 'q-hd',
            isAudio: false
          });
        }
        if (hlsInfo.hasAudio) {
          formats.push({
            value: 'audio',
            height: 0,
            badge: 'M4A',
            label: 'Audio Track Only (.m4a)',
            tierClass: 'q-audio',
            isAudio: true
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
    } else if (url.toLowerCase().includes('.mpd')) {
      result = {
        success: true,
        isYouTube: false,
        isDash: true,
        title: '',
        maxHeight: 0,
        maxQualityLabel: 'DASH',
        formats: [
          { value: 'best', height: 0, badge: 'DASH', label: 'Best Available DASH Stream', tierClass: 'q-hd', isAudio: false }
        ]
      };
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
    return path.join(os.homedir(), '.turbograb', 'staging', safeId);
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
    if (active >= this.maxConcurrent) return;

    const availableSlots = this.maxConcurrent - active;
    const queuedItems = Array.from(this.downloads.values())
      .filter(d => d.status === 'queued' && !this.activeAborts.has(d.id))
      .sort((a, b) => a.created_at - b.created_at);

    for (let i = 0; i < Math.min(availableSlots, queuedItems.length); i++) {
      const item = queuedItems[i];
      item.status = 'downloading';
      item.error_message = null;
      this.saveTask(item);

      const abortCtrl = new AbortController();
      this.activeAborts.set(item.id, abortCtrl);
      this.launchExecution(item.id, abortCtrl, this.activePromises.get(item.id) || null);
    }
  }

  loadTasks() {
    try {
      const items = db.getAllDownloads();
      for (const item of items) {
        if (item.status === 'downloading' || item.status === 'demuxing') {
          item.status = 'paused';
        }
        item.speed_bps = 0;
        this.downloads.set(item.id, item);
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

  findDuplicate(url, filename) {
    for (const item of this.downloads.values()) {
      if (item.url === url && item.status !== 'error') {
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
    if (!isValidHttpUrl(url)) {
      throw new Error('Invalid download URL: only valid http:// and https:// URLs without control characters are supported');
    }

    // Deduplication check: respect duplicate_detection setting
    let dupDetectionEnabled = true;
    try {
      dupDetectionEnabled = db.getSetting('duplicate_detection') !== 'false';
    } catch (_) {}

    if (url && dupDetectionEnabled) {
      const duplicate = this.findDuplicate(url, filename);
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

    const wantsAudioHls = String(quality || '').toLowerCase() === 'audio' && !isYouTubeUrl(url);
    const defaultFallback = wantsAudioHls
      ? `audio_${Date.now()}.m4a`
      : (is_stream || isYouTubeUrl(url))
        ? `video_${Date.now()}.mp4`
        : `download_${Date.now()}`;
    filename = sanitizeFilename(filename || defaultFallback, defaultFallback);

    const ext = path.extname(filename);
    if (!ext && wantsAudioHls) {
      filename += '.m4a';
    } else if (!ext && (is_stream || isYouTubeUrl(url))) {
      filename += '.mp4';
    } else if (wantsAudioHls && ext.toLowerCase() === '.mp4') {
      filename = `${path.basename(filename, ext)}.m4a`;
    }

    const explicitFolder = destination_folder || (destination_path ? path.dirname(destination_path) : null);
    const resolvedDest = this.resolveDestinationPath(filename, explicitFolder, destination_path || null, id);

    const isYT = isYouTubeUrl(url);
    const isStream = is_stream || isYT || url.includes('.m3u8') || url.includes('.mpd');

    const settingMaxConns = getMaxConnectionsPerTaskSetting();
    const rawConns = Number(connections);
    const numConns = Number.isFinite(rawConns) && rawConns >= 1 && rawConns <= 32
      ? Math.round(rawConns)
      : settingMaxConns;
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

    const isActiveSlotAvailable = this.getActiveCount() < this.maxConcurrent;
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
      quality: quality || '1080p',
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

    const { url, cookies, referrer, user_agent, authorization } = item;

    // 1. YouTube video downloader using Ytdl + FFmpeg multiplexer
    if (isYouTubeUrl(url)) {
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
            isPaused: () => item.status === 'paused'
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

  async downloadWithYtDlp(url, dest, partPath, stagingDir, item, ffmpegPath, abortCtrl) {
    const reqQuality = (item.quality || '').toLowerCase();
    const isAudioOnly = reqQuality === 'audio' || reqQuality === 'mp3' || reqQuality === 'm4a';
    let targetHeight = reqQuality.replace(/[^0-9]/g, '');
    if (reqQuality.includes('4k') || reqQuality.includes('2160')) targetHeight = '2160';
    else if (reqQuality.includes('2k') || reqQuality.includes('1440')) targetHeight = '1440';

    if (!fs.existsSync(stagingDir)) fs.mkdirSync(stagingDir, { recursive: true });
    const stagedTemplate = path.join(stagingDir, isAudioOnly ? 'ytdlp_audio.%(ext)s' : 'ytdlp_video.%(ext)s');

    // Keep .part files and enable --continue so yt-dlp resumes across pauses
    const args = ['--newline', '--no-playlist', '--continue'];
    if (ffmpegPath && ffmpegPath !== 'ffmpeg') {
      args.push('--ffmpeg-location', path.dirname(ffmpegPath));
    }

    if (isAudioOnly) {
      args.push(
        '-f', 'bestaudio/best',
        '-x',
        '--audio-format', 'mp3',
        '--audio-quality', '2',
        '-o', stagedTemplate
      );
    } else {
      const formatSelector = targetHeight
        ? `bestvideo[height<=${targetHeight}][ext=mp4]+bestaudio[ext=m4a]/bestvideo[height<=${targetHeight}]+bestaudio/best[height<=${targetHeight}]/best`
        : 'bestvideo[ext=mp4]+bestaudio[ext=m4a]/bestvideo+bestaudio/best';
      args.push(
        '-f', formatSelector,
        '--merge-output-format', 'mp4',
        '-o', stagedTemplate
      );
    }
    args.push(url);

    await new Promise((resolve, reject) => {
      const proc = spawn('yt-dlp', args, { stdio: ['ignore', 'pipe', 'pipe'] });
      let stderrBuf = '';
      let settled = false;

      const onAbort = () => {
        killProcWithEscalation(proc);
        if (!settled) {
          settled = true;
          reject(new Error('Paused'));
        }
      };
      if (abortCtrl.signal.aborted) {
        onAbort();
        return;
      }
      abortCtrl.signal.addEventListener('abort', onAbort, { once: true });

      const baseResumeOffset = item.downloaded_bytes || 0;
      proc.stdout.on('data', (chunk) => {
        const lines = chunk.toString().split(/\r?\n/);
        for (const line of lines) {
          const pctMatch = line.match(/\[download\]\s+(\d+(?:\.\d+)?)%\s+of\s+~?\s*([\d.]+)([KMG]?i?B)(?:\s+at\s+([\d.]+)([KMG]?i?B)\/s)?/i);
          if (pctMatch) {
            const pct = parseFloat(pctMatch[1]) || 0;
            const parseSize = (numStr, unit) => {
              const n = parseFloat(numStr) || 0;
              const u = (unit || '').toUpperCase();
              if (u.startsWith('G')) return Math.round(n * 1024 * 1024 * 1024);
              if (u.startsWith('M')) return Math.round(n * 1024 * 1024);
              if (u.startsWith('K')) return Math.round(n * 1024);
              return Math.round(n);
            };
            const total = parseSize(pctMatch[2], pctMatch[3]);
            if (total > 0) {
              const computed = Math.round((pct / 100) * total);
              item.total_bytes = Math.max(item.total_bytes || 0, total);
              item.downloaded_bytes = Math.max(baseResumeOffset, computed);
            }
            if (pctMatch[4]) {
              item.speed_bps = parseSize(pctMatch[4], pctMatch[5]);
            }
            const completedChunks = Math.floor((pct / 100) * 16);
            item.segments.forEach((seg, idx) => {
              seg.is_completed = idx < completedChunks;
            });
          }
        }
      });

      proc.stderr.on('data', (chunk) => {
        if (stderrBuf.length < 4096) stderrBuf += chunk.toString();
      });

      proc.on('error', (err) => {
        abortCtrl.signal.removeEventListener('abort', onAbort);
        if (!settled) {
          settled = true;
          reject(err);
        }
      });

      proc.on('close', (code) => {
        abortCtrl.signal.removeEventListener('abort', onAbort);
        if (settled) return;
        settled = true;
        if (code === 0) {
          resolve();
        } else {
          reject(new Error(`yt-dlp exited with code ${code}${stderrBuf.trim() ? `: ${stderrBuf.trim().slice(-300)}` : ''}`));
        }
      });
    });

    const expectedFile = path.join(stagingDir, isAudioOnly ? 'ytdlp_audio.mp3' : 'ytdlp_video.mp4');
    if (fs.existsSync(expectedFile)) {
      moveFileAtomic(expectedFile, partPath);
    } else {
      const files = fs.readdirSync(stagingDir).filter(f => !f.endsWith('.part') && !f.endsWith('.ytdl') && f !== 'meta.json');
      if (files.length === 0) {
        throw new Error('yt-dlp finished without producing output file');
      }
      moveFileAtomic(path.join(stagingDir, files[0]), partPath);
    }
  }

  async downloadYouTubeVideo(item, abortCtrl) {
    const { url } = item;
    item.status = 'downloading';

    const stagingDir = this.getTaskStagingDir(item.id);
    if (!fs.existsSync(stagingDir)) fs.mkdirSync(stagingDir, { recursive: true });
    const metaPath = path.join(stagingDir, 'meta.json');

    let savedMeta = null;
    if (fs.existsSync(metaPath)) {
      try {
        savedMeta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
      } catch (err) {
        console.warn('[TurboGrab Meta Notice]:', err && err.message ? err.message : err);
      }
    }

    let info = null;
    try {
      info = await ytdl.getInfo(url);
      if (!savedMeta && info && info.videoDetails && info.videoDetails.title) {
        const safeTitle = sanitizeFilename(`${info.videoDetails.title}.mp4`, item.filename);
        const resolved = this.resolveDestinationPath(safeTitle, item.destination_folder || null, null, item.id);
        item.filename = resolved.filename;
        item.category = resolved.category;
        item.destination_path = resolved.destPath;
      }
    } catch (e) {
      console.warn('[Ytdl getInfo notice]:', e.message);
    }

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
    const ffmpegPath = streamDemuxer.getFFmpegPath();
    const trackHeaders = {
      'User-Agent': item.user_agent || DEFAULT_USER_AGENT,
      'Referer': 'https://www.youtube.com/'
    };

    const cleanupPartOnly = () => {
      try { if (fs.existsSync(partPath)) fs.unlinkSync(partPath); } catch (_) {}
    };
    const cleanupAllStaging = () => {
      cleanupPartOnly();
      try { fs.rmSync(stagingDir, { recursive: true, force: true }); } catch (_) {}
    };

    try {
      let ytdlSucceeded = false;
      let ytdlErr = null;

      try {
        if (!info) info = await ytdl.getInfo(url);

        if (isAudioOnly) {
          let audioFormat = savedMeta && savedMeta.audioItag
            ? info.formats.find(f => f.itag === savedMeta.audioItag)
            : null;
          if (!audioFormat) {
            audioFormat = info.formats.find(f => f.hasAudio && !f.hasVideo && (f.audioBitrate || 0) >= 128) ||
                          info.formats.find(f => f.hasAudio && !f.hasVideo) ||
                          info.formats.find(f => f.hasAudio);
          }
          if (!audioFormat || !audioFormat.url) throw new Error('No downloadable audio track found');

          const audioSize = parseInt(audioFormat.contentLength || '0', 10) || (savedMeta?.audioSize || 0);
          if (audioSize > 0) item.total_bytes = audioSize;

          const audioPart = path.join(stagingDir, 'audio.part');
          fs.writeFileSync(metaPath, JSON.stringify({
            isAudioOnly: true,
            audioItag: audioFormat.itag,
            audioSize
          }));

          let lastTime = Date.now();
          let lastBytes = fs.existsSync(audioPart) ? fs.statSync(audioPart).size : 0;
          item.downloaded_bytes = lastBytes;
          this.saveTask(item);

          await this.downloadResumableTrackToFile(audioFormat.url, audioPart, audioSize, trackHeaders, abortCtrl, (bytes) => {
            item.downloaded_bytes = bytes;
            const now = Date.now();
            if (now - lastTime >= 250) {
              const dt = (now - lastTime) / 1000;
              item.speed_bps = Math.round((bytes - lastBytes) / dt);
              if (item.total_bytes > bytes && item.speed_bps > 0) {
                item.eta_seconds = Math.round((item.total_bytes - bytes) / item.speed_bps);
              }
              lastTime = now;
              lastBytes = bytes;
              if (item.total_bytes > 0) {
                const pct = bytes / item.total_bytes;
                const completedChunks = Math.floor(pct * 16);
                item.segments.forEach((seg, idx) => { seg.is_completed = idx < completedChunks; });
              }
            }
          });

          if (abortCtrl.signal.aborted) throw new Error('Paused');

          // Stage 2: Convert audio.part to MP3 with abort support
          item.status = 'demuxing';
          await runFfmpegWithAbort(
            ffmpegPath,
            [
              '-loglevel', 'error',
              '-y',
              '-i', audioPart,
              '-f', 'mp3',
              '-c:a', 'libmp3lame',
              '-q:a', '2',
              partPath
            ],
            abortCtrl,
            item.status === 'cancelled' ? 'Cancelled' : 'Paused'
          );
        } else {
          const isMp4Video = (f) => (f.mimeType || '').toLowerCase().includes('video/mp4') || f.container === 'mp4';

          let videoFormat = savedMeta && savedMeta.videoItag
            ? info.formats.find(f => f.itag === savedMeta.videoItag)
            : null;
          let audioFormat = savedMeta && savedMeta.audioItag
            ? info.formats.find(f => f.itag === savedMeta.audioItag)
            : null;

          if (!videoFormat) {
            let targetNumber = reqQuality.replace(/[^0-9]/g, '');
            if (reqQuality.includes('4k') || reqQuality.includes('2160')) targetNumber = '2160';
            else if (reqQuality.includes('2k') || reqQuality.includes('1440')) targetNumber = '1440';
            const targetHeight = targetNumber ? parseInt(targetNumber, 10) : 0;

            const withHeight = info.formats
              .filter(f => f.hasVideo)
              .map(f => {
                let h = Number(f.height) || 0;
                if (!h && f.qualityLabel) {
                  const m = String(f.qualityLabel).match(/(\d{3,4})p/i);
                  if (m) h = parseInt(m[1], 10);
                }
                return { f, h };
              })
              .sort((a, b) => b.h - a.h);

            if (targetHeight > 0) {
              // Exact match first, otherwise cap at highest available <= targetHeight (never exceed real quality)
              const exact = withHeight.filter(x => x.h === targetHeight);
              const capped = exact.length > 0 ? exact : withHeight.filter(x => x.h > 0 && x.h <= targetHeight);
              const pickPool = capped.length > 0 ? capped : withHeight;
              videoFormat = (pickPool.find(x => !x.f.hasAudio && isMp4Video(x.f)) ||
                             pickPool.find(x => !x.f.hasAudio) ||
                             pickPool[0])?.f || null;
            }
            if (!videoFormat) {
              videoFormat = (withHeight.find(x => !x.f.hasAudio && isMp4Video(x.f)) ||
                             withHeight.find(x => !x.f.hasAudio) ||
                             withHeight[0])?.f || null;
            }
          }

          if (!audioFormat) {
            audioFormat = info.formats.find(f => f.hasAudio && !f.hasVideo && ((f.mimeType || '').includes('audio/mp4') || f.container === 'mp4')) ||
                          info.formats.find(f => f.hasAudio && !f.hasVideo) ||
                          info.formats.find(f => f.hasAudio);
          }

          if (!videoFormat || !videoFormat.url) {
            throw new Error('No downloadable video stream URL found');
          }

          const needsDualTrack = Boolean(audioFormat && audioFormat.url && (!videoFormat.hasAudio || videoFormat.itag !== audioFormat.itag));
          const videoSize = parseInt(videoFormat.contentLength || '0', 10) || (savedMeta?.videoSize || 0);
          const audioSize = needsDualTrack ? (parseInt(audioFormat.contentLength || '0', 10) || (savedMeta?.audioSize || 0)) : 0;
          const totalEstimated = videoSize + audioSize;
          if (totalEstimated > 0) item.total_bytes = totalEstimated;

          fs.writeFileSync(metaPath, JSON.stringify({
            isAudioOnly: false,
            videoItag: videoFormat.itag,
            audioItag: needsDualTrack ? audioFormat.itag : null,
            videoSize,
            audioSize
          }));

          const videoPart = path.join(stagingDir, 'video.part');
          const audioPart = path.join(stagingDir, 'audio.part');

          let videoBytes = fs.existsSync(videoPart) ? fs.statSync(videoPart).size : 0;
          let audioBytes = needsDualTrack && fs.existsSync(audioPart) ? fs.statSync(audioPart).size : 0;
          let lastTime = Date.now();
          let lastBytes = videoBytes + audioBytes;
          item.downloaded_bytes = lastBytes;
          if (item.total_bytes > 0) {
            const pct = lastBytes / item.total_bytes;
            const completedChunks = Math.floor(pct * 16);
            item.segments.forEach((seg, idx) => { seg.is_completed = idx < completedChunks; });
          }
          this.saveTask(item);

          const updateCombinedProgress = () => {
            item.downloaded_bytes = videoBytes + audioBytes;
            const now = Date.now();
            if (now - lastTime >= 250) {
              const dt = (now - lastTime) / 1000;
              const speed = Math.round((item.downloaded_bytes - lastBytes) / dt);
              item.speed_bps = speed;
              if (item.total_bytes > item.downloaded_bytes && speed > 0) {
                item.eta_seconds = Math.round((item.total_bytes - item.downloaded_bytes) / speed);
              }
              lastTime = now;
              lastBytes = item.downloaded_bytes;
              if (item.total_bytes > 0) {
                const pct = item.downloaded_bytes / item.total_bytes;
                const completedChunks = Math.floor(pct * 16);
                item.segments.forEach((seg, idx) => { seg.is_completed = idx < completedChunks; });
              }
            }
          };

          // Stage 1: Download both tracks concurrently with byte-range resumption
          const tasks = [
            this.downloadResumableTrackToFile(videoFormat.url, videoPart, videoSize, trackHeaders, abortCtrl, (b) => {
              videoBytes = b;
              updateCombinedProgress();
            })
          ];
          if (needsDualTrack) {
            tasks.push(
              this.downloadResumableTrackToFile(audioFormat.url, audioPart, audioSize, trackHeaders, abortCtrl, (b) => {
                audioBytes = b;
                updateCombinedProgress();
              })
            );
          }

          await Promise.all(tasks);
          if (abortCtrl.signal.aborted) throw new Error('Paused');

          // Stage 2: Mux local staged files cleanly with FFmpeg + abort support
          item.status = 'demuxing';
          if (needsDualTrack) {
            const videoCodecArg = isMp4Video(videoFormat) ? 'copy' : 'libx264';
            await runFfmpegWithAbort(
              ffmpegPath,
              [
                '-loglevel', 'error',
                '-y',
                '-i', videoPart,
                '-i', audioPart,
                '-c:v', videoCodecArg,
                '-c:a', 'aac',
                '-movflags', '+faststart',
                '-f', 'mp4',
                partPath
              ],
              abortCtrl,
              item.status === 'cancelled' ? 'Cancelled' : 'Paused'
            );
          } else {
            moveFileAtomic(videoPart, partPath);
          }
        }

        const partStat = fs.existsSync(partPath) ? fs.statSync(partPath) : null;
        if (!partStat || partStat.size < 1024) {
          throw new Error(`YouTube download produced invalid output (${partStat ? partStat.size : 0} bytes)`);
        }
        ytdlSucceeded = true;
      } catch (err) {
        ytdlErr = err;
        cleanupPartOnly();
        if (abortCtrl.signal.aborted || item.status === 'paused' || item.status === 'cancelled') {
          throw err;
        }
        console.warn('[TurboGrab YouTube] ytdl-core pipeline failed, attempting yt-dlp fallback:', err.message);
      }

      if (!ytdlSucceeded) {
        try {
          await this.downloadWithYtDlp(url, dest, partPath, stagingDir, item, ffmpegPath, abortCtrl);
        } catch (ytdlpErr) {
          cleanupPartOnly();
          if (abortCtrl.signal.aborted || item.status === 'paused' || item.status === 'cancelled') {
            throw ytdlpErr;
          }
          throw new Error(
            `YouTube download failed (${ytdlErr ? ytdlErr.message : 'unknown error'}; fallback: ${ytdlpErr.message})`
          );
        }
      }

      const finalPartStat = fs.existsSync(partPath) ? fs.statSync(partPath) : null;
      if (!finalPartStat || finalPartStat.size === 0) {
        cleanupPartOnly();
        throw new Error('YouTube download produced an empty output file');
      }

      if (abortCtrl.signal.aborted || item.status === 'paused' || item.status === 'cancelled') {
        throw new Error(item.status === 'cancelled' ? 'Cancelled' : 'Paused');
      }

      moveFileAtomic(partPath, dest);
      cleanupAllStaging();

      await this.finalizeCompletedDownload(
        item,
        dest,
        `[TurboGrab] YouTube Video Download Completed: ${dest}`
      );
    } catch (err) {
      cleanupPartOnly();
      if (abortCtrl.signal.aborted || item.status === 'paused' || item.status === 'cancelled') {
        // Keep stagingDir intact on pause so resume picks up from exact disk bytes!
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
          } catch (err) {
            console.warn('[TurboGrab Staging Stat Notice]:', err && err.message ? err.message : err);
          }
          if (stagedBytes > 0) {
            item.downloaded_bytes = stagedBytes;
          }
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

  async fetchFollowingRedirects(initialUrl, method, baseHeaders, extraHeaders, signal, timeoutMs = 20000) {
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
    let probeResp = null;
    let resolvedUrl = url;
    let usedRangeGet = false;
    let cookieJar = new Map();

    // 1. Try HEAD first (following redirects manually to preserve headers safely)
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

    const headStatus = probeResp ? probeResp.status : 0;
    const headContentLength = probeResp ? parseInt(probeResp.headers.get('content-length') || '0', 10) : 0;
    const needsRangeGetFallback =
      !probeResp ||
      headStatus === 403 ||
      headStatus === 405 ||
      headStatus === 501 ||
      headStatus >= 400 ||
      !Number.isFinite(headContentLength) ||
      headContentLength <= 0;

    // 2. Fallback to GET Range: bytes=0-0 if HEAD failed, returned 403/405/501/4xx/5xx, or lacked Content-Length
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
      if (this.getActiveCount() >= this.maxConcurrent) {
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

    if (destPath) {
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
        if (process.platform === 'win32') spawn('shutdown', ['/s', '/t', '30'], { detached: true, stdio: 'ignore' }).unref();
      } else if (action === 'sleep') {
        if (process.platform === 'win32') spawn('rundll32.exe', ['powrprof.dll,SetSuspendState', '0,1,0'], { detached: true, stdio: 'ignore' }).unref();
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
  }
}

const instance = new DownloadManager();
instance.parseContentDispositionFilename = parseContentDispositionFilename;
instance.sanitizeFilename = sanitizeFilename;
module.exports = instance;
