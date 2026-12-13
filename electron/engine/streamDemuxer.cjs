const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { spawn, execFile } = require('child_process');
const appPaths = require('./appPaths.cjs');
const netPool = require('./netPool.cjs');

function getFFmpegPath() {
  if (process.env.FFMPEG_PATH && fs.existsSync(process.env.FFMPEG_PATH)) {
    return process.env.FFMPEG_PATH;
  }
  const managedFfmpeg = path.join(
    appPaths.getEnginesDir(),
    process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg'
  );
  if (fs.existsSync(managedFfmpeg)) {
    return managedFfmpeg;
  }
  if (process.platform === 'win32') {
    try {
      const wingetRoot = path.join(os.homedir(), 'AppData', 'Local', 'Microsoft', 'WinGet', 'Packages');
      if (fs.existsSync(wingetRoot)) {
        const pkgs = fs.readdirSync(wingetRoot).filter((d) => d.startsWith('Gyan.FFmpeg'));
        for (const pkg of pkgs) {
          const pkgDir = path.join(wingetRoot, pkg);
          const builds = fs.readdirSync(pkgDir).filter((d) => d.toLowerCase().includes('ffmpeg'));
          for (const b of builds) {
            const candidate = path.join(pkgDir, b, 'bin', 'ffmpeg.exe');
            if (fs.existsSync(candidate)) return candidate;
          }
          const direct = path.join(pkgDir, 'bin', 'ffmpeg.exe');
          if (fs.existsSync(direct)) return direct;
        }
      }
    } catch (_) {}
  }
  return 'ffmpeg';
}

function getFFprobePath() {
  if (process.env.FFPROBE_PATH && fs.existsSync(process.env.FFPROBE_PATH)) {
    return process.env.FFPROBE_PATH;
  }
  const ff = getFFmpegPath();
  if (ff && ff.toLowerCase().endsWith('ffmpeg.exe')) {
    const sibling = ff.slice(0, -'ffmpeg.exe'.length) + 'ffprobe.exe';
    if (fs.existsSync(sibling)) return sibling;
  } else if (ff && path.basename(ff).toLowerCase() === 'ffmpeg') {
    const sibling = path.join(path.dirname(ff), 'ffprobe');
    if (fs.existsSync(sibling)) return sibling;
  }
  return 'ffprobe';
}

function killProcessTree(proc) {
  if (!proc || proc.killed) return;
  try { proc.kill('SIGTERM'); } catch (_) {}
  const forceTimer = setTimeout(() => {
    try {
      if (!proc.killed) proc.kill('SIGKILL');
    } catch (_) {}
  }, 1500);
  if (typeof forceTimer.unref === 'function') forceTimer.unref();
}

const DEFAULT_USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36';

function buildRequestHeaders(options = {}) {
  const headers = {
    'User-Agent': options.userAgent || options.user_agent || DEFAULT_USER_AGENT
  };
  if (options.referrer) headers['Referer'] = options.referrer;
  if (options.cookies) headers['Cookie'] = options.cookies;
  if (options.authorization) headers['Authorization'] = options.authorization;
  return headers;
}

function parseM3u8Attributes(attrStr) {
  const attrs = {};
  if (!attrStr || typeof attrStr !== 'string') return attrs;
  const regex = /([A-Z0-9-]+)\s*=\s*(?:"([^"]*)"|([^,\s]*))/gi;
  let match;
  while ((match = regex.exec(attrStr)) !== null) {
    const key = match[1].toUpperCase();
    const val = match[2] !== undefined ? match[2] : match[3];
    attrs[key] = val;
  }
  return attrs;
}

function parseByteRange(rangeStr, prevEndExclusive = 0) {
  if (!rangeStr || typeof rangeStr !== 'string') return null;
  const parts = rangeStr.trim().split('@');
  const length = parseInt(parts[0], 10);
  if (!Number.isFinite(length) || length <= 0) return null;
  const start = parts.length > 1 && parts[1] !== '' ? parseInt(parts[1], 10) : prevEndExclusive;
  if (!Number.isFinite(start) || start < 0) return null;
  const end = start + length - 1;
  return { start, end, length, nextOffset: end + 1 };
}

function buildAes128Iv(ivHex, mediaSequence) {
  if (ivHex) {
    let cleaned = String(ivHex).trim().toLowerCase();
    if (cleaned.startsWith('0x')) cleaned = cleaned.slice(2);
    cleaned = cleaned.padStart(32, '0').slice(-32);
    return Buffer.from(cleaned, 'hex');
  }
  const buf = Buffer.alloc(16, 0);
  let seq = BigInt(Math.max(0, Number(mediaSequence) || 0));
  for (let i = 15; i >= 0 && seq > 0n; i--) {
    buf[i] = Number(seq & 0xffn);
    seq >>= 8n;
  }
  return buf;
}

function inspectKeyDrm(attrs) {
  const method = String(attrs.METHOD || '').toUpperCase();
  const keyFormat = String(attrs.KEYFORMAT || '').toLowerCase();
  if (!method || method === 'NONE' || method === 'AES-128') {
    return null;
  }
  if (
    keyFormat.includes('widevine') ||
    keyFormat.includes('apple.streamingkeydelivery') ||
    keyFormat.includes('playready') ||
    method === 'SAMPLE-AES' ||
    method === 'SAMPLE-AES-CTR' ||
    method === 'SAMPLE-AES-CENC'
  ) {
    return `DRM-protected HLS stream (${method}${keyFormat ? `, ${attrs.KEYFORMAT}` : ''}) cannot be downloaded`;
  }
  return `Unsupported HLS encryption method: ${method}`;
}

function isAudioOnlyCodecs(codecsStr) {
  if (!codecsStr || typeof codecsStr !== 'string') return false;
  const parts = codecsStr.toLowerCase().split(',').map((c) => c.trim()).filter(Boolean);
  if (parts.length === 0) return false;
  const videoPrefixes = ['avc', 'hvc', 'hev', 'vp8', 'vp9', 'vp0', 'av01', 'mp4v', 'dvh', 'dvhe', 'h263', 'h264', 'h265'];
  const audioPrefixes = ['mp4a', 'ac-3', 'ec-3', 'opus', 'vorbis', 'flac', 'mp3', 'alac'];
  const hasVideo = parts.some((c) => videoPrefixes.some((p) => c.startsWith(p)));
  const hasAudio = parts.some((c) => audioPrefixes.some((p) => c.startsWith(p)));
  return hasAudio && !hasVideo;
}

function codecsContainAudio(codecsStr) {
  if (!codecsStr || typeof codecsStr !== 'string') return false;
  const lower = codecsStr.toLowerCase();
  return ['mp4a', 'ac-3', 'ec-3', 'opus', 'vorbis', 'flac', 'mp3', 'alac'].some((p) => lower.includes(p));
}

function isMpegTsBuffer(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 4) return false;
  if (buf[0] === 0x47) {
    if (buf.length < 189 || buf[188] === 0x47) return true;
  }
  return false;
}

function isFmp4Buffer(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 8) return false;
  const box = buf.subarray(4, 8).toString('ascii');
  return box === 'ftyp' || box === 'styp' || box === 'moov' || box === 'moof' || box === 'sidx';
}

function resolveRelativeUrl(candidate, baseUrl) {
  if (!candidate) return '';
  try {
    return new URL(candidate, baseUrl).toString();
  } catch (_) {
    return candidate;
  }
}

class StreamDemuxer {
  constructor() {
    this.ffmpegPath = getFFmpegPath();
    this.ffprobePath = getFFprobePath();
  }

  runFFprobe(targetPath) {
    const ffprobeBin = this.ffprobePath || getFFprobePath();
    return new Promise((resolve, reject) => {
      execFile(
        ffprobeBin,
        ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', targetPath],
        { timeout: 20000, maxBuffer: 4 * 1024 * 1024, windowsHide: true },
        (err, stdout, stderr) => {
          if (err) {
            const msg = (stderr && stderr.toString().trim()) || err.message || 'ffprobe failed';
            const wrapped = new Error(msg);
            wrapped.code = err.code;
            reject(wrapped);
            return;
          }
          try {
            const parsed = JSON.parse(stdout || '{}');
            const streams = Array.isArray(parsed.streams) ? parsed.streams : [];
            const format = parsed.format || {};
            const videoStreams = streams.filter((s) => s.codec_type === 'video' && s.codec_name);
            const audioStreams = streams.filter((s) => s.codec_type === 'audio' && s.codec_name);
            const duration = parseFloat(format.duration) ||
              streams.reduce((mx, s) => Math.max(mx, parseFloat(s.duration) || 0), 0);
            resolve({
              formatName: String(format.format_name || '').toLowerCase(),
              duration,
              streams,
              videoStreams,
              audioStreams,
              hasVideo: videoStreams.length > 0,
              hasAudio: audioStreams.length > 0
            });
          } catch (parseErr) {
            reject(new Error(`Invalid ffprobe output: ${parseErr.message}`));
          }
        }
      );
    });
  }

  async downloadStreamWithFFmpeg(manifestUrl, destPath, options, onProgress, cancelCheck) {
    const opts = options || {};
    const isPausedCheck = typeof opts.isPaused === 'function' ? opts.isPaused : () => false;
    const { cookies, referrer, userAgent, user_agent, authorization } = opts;
    let headersStr = `User-Agent: ${userAgent || user_agent || DEFAULT_USER_AGENT}\r\n`;
    if (referrer) headersStr += `Referer: ${referrer}\r\n`;
    if (cookies) headersStr += `Cookie: ${cookies}\r\n`;
    if (authorization) headersStr += `Authorization: ${authorization}\r\n`;

    const destDir = path.dirname(destPath);
    if (!fs.existsSync(destDir)) {
      fs.mkdirSync(destDir, { recursive: true });
    }
    const partPath = `${destPath}.part`;

    const args = [
      '-y',
      '-headers', headersStr,
      '-i', manifestUrl,
      '-map', '0:v:0',
      '-map', '0:a:0?',
      '-c', 'copy',
      '-bsf:a', 'aac_adtstoasc',
      '-movflags', '+faststart',
      '-f', 'mp4',
      partPath
    ];

    await new Promise((resolve, reject) => {
      const proc = spawn(this.ffmpegPath, args, { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
      let cancelled = false;
      let settled = false;
      let stderrTail = '';

      const abortReason = () => (isPausedCheck() ? 'Paused' : 'Cancelled');

      const stopTimer = setInterval(() => {
        if (!settled && cancelCheck && cancelCheck()) {
          cancelled = true;
          clearInterval(stopTimer);
          killProcessTree(proc);
        }
      }, 250);

      const cleanup = () => clearInterval(stopTimer);

      proc.stderr.on('data', (data) => {
        if (cancelCheck && cancelCheck()) {
          cancelled = true;
          killProcessTree(proc);
          return;
        }
        const text = data.toString();
        if (stderrTail.length < 2048) stderrTail += text;
        const timeMatch = text.match(/time=(\d+):(\d+):(\d+\.\d+)/);
        if (timeMatch && onProgress) {
          const secs = parseInt(timeMatch[1], 10) * 3600 + parseInt(timeMatch[2], 10) * 60 + parseFloat(timeMatch[3]);
          const currentSize = fs.existsSync(partPath) ? fs.statSync(partPath).size : 0;
          onProgress({
            downloadedBytes: currentSize,
            totalBytes: 0,
            speedBps: Math.round(currentSize / (secs || 1)),
            etaSeconds: 0,
            progressPct: 0,
            phase: 'downloading'
          });
        }
      });

      proc.on('close', (code) => {
        cleanup();
        if (settled) return;
        settled = true;
        if (cancelled || (cancelCheck && cancelCheck())) {
          try { if (fs.existsSync(partPath)) fs.unlinkSync(partPath); } catch (_) {}
          reject(new Error(abortReason()));
          return;
        }
        if (code === 0 && fs.existsSync(partPath) && fs.statSync(partPath).size > 0) {
          resolve();
        } else {
          try { if (fs.existsSync(partPath)) fs.unlinkSync(partPath); } catch (_) {}
          reject(new Error(`FFmpeg exited with code ${code}${stderrTail.trim() ? `: ${stderrTail.trim().slice(-200)}` : ''}`));
        }
      });

      proc.on('error', (err) => {
        cleanup();
        if (settled) return;
        settled = true;
        try { if (fs.existsSync(partPath)) fs.unlinkSync(partPath); } catch (_) {}
        reject(err);
      });
    });

    await this.validateOutputMedia(partPath, { expectVideo: !opts.audioOnly, expectAudio: false });
    this.atomicMoveFile(partPath, destPath);
    return destPath;
  }

  parseMasterPlaylist(lines, resolvedPlaylistUrl) {
    const variants = [];
    const audioRenditions = [];

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (!line) continue;

      if (line.startsWith('#EXT-X-MEDIA:')) {
        const attrs = parseM3u8Attributes(line.slice('#EXT-X-MEDIA:'.length));
        if (String(attrs.TYPE || '').toUpperCase() === 'AUDIO') {
          audioRenditions.push({
            type: 'AUDIO',
            groupId: attrs['GROUP-ID'] || '',
            name: attrs.NAME || '',
            language: attrs.LANGUAGE || '',
            isDefault: String(attrs.DEFAULT || '').toUpperCase() === 'YES',
            autoselect: String(attrs.AUTOSELECT || '').toUpperCase() === 'YES',
            channels: attrs.CHANNELS || '',
            uri: attrs.URI ? resolveRelativeUrl(attrs.URI, resolvedPlaylistUrl) : null
          });
        }
        continue;
      }

      if (line.startsWith('#EXT-X-STREAM-INF:')) {
        const attrs = parseM3u8Attributes(line.slice('#EXT-X-STREAM-INF:'.length));
        const resMatch = attrs.RESOLUTION ? String(attrs.RESOLUTION).match(/(\d+)x(\d+)/i) : null;
        const width = resMatch ? parseInt(resMatch[1], 10) : 0;
        const height = resMatch ? parseInt(resMatch[2], 10) : 0;
        const bandwidth = attrs.BANDWIDTH ? parseInt(attrs.BANDWIDTH, 10) : 0;
        const codecs = attrs.CODECS || '';
        const audioGroup = attrs.AUDIO || null;
        const subtitlesGroup = attrs.SUBTITLES || null;
        const frameRate = attrs['FRAME-RATE'] ? parseFloat(attrs['FRAME-RATE']) : 0;

        let nextUri = '';
        for (let j = i + 1; j < lines.length; j++) {
          const candidate = lines[j];
          if (candidate && !candidate.startsWith('#')) {
            nextUri = candidate;
            i = j;
            break;
          }
        }
        if (nextUri) {
          const resolvedUrl = resolveRelativeUrl(nextUri, resolvedPlaylistUrl);
          const audioOnly = isAudioOnlyCodecs(codecs) || (width === 0 && height === 0 && audioGroup && !codecs);
          variants.push({
            url: resolvedUrl,
            width,
            height,
            bandwidth,
            codecs,
            audioGroup,
            subtitlesGroup,
            frameRate,
            isAudioOnly: Boolean(audioOnly)
          });
        }
      }
    }

    return { variants, audioRenditions };
  }

  // Backward-compatible helper preserving callers that inspect variants directly
  parseMasterVariants(lines, resolvedPlaylistUrl) {
    return this.parseMasterPlaylist(lines, resolvedPlaylistUrl).variants;
  }

  pickAudioRenditionForGroup(audioRenditions, groupId) {
    if (!groupId || !Array.isArray(audioRenditions) || audioRenditions.length === 0) {
      return { matched: [], preferred: null };
    }
    const matched = audioRenditions.filter((r) => r.groupId === groupId);
    if (matched.length === 0) return { matched: [], preferred: null };

    const withUri = matched.filter((r) => Boolean(r.uri));
    if (withUri.length > 0) {
      const preferred =
        withUri.find((r) => r.isDefault) ||
        withUri.find((r) => r.autoselect) ||
        withUri[0];
      return { matched, preferred };
    }
    // RFC 8216: EXT-X-MEDIA TYPE=AUDIO without URI indicates muxed audio inside main stream
    const muxedMarker = matched.find((r) => r.isDefault) || matched[0];
    return { matched, preferred: muxedMarker };
  }

  selectVariantUrl(variants, requestedQuality) {
    const picked = this.selectVariantObject(variants, requestedQuality);
    return picked ? picked.url : null;
  }

  selectVariantObject(variants, requestedQuality) {
    if (!Array.isArray(variants) || variants.length === 0) return null;
    const videoVariants = variants.filter((v) => !v.isAudioOnly);
    const pool = videoVariants.length > 0 ? videoVariants : variants;
    const sorted = [...pool].sort((a, b) => (b.height - a.height) || (b.bandwidth - a.bandwidth));

    const q = String(requestedQuality || '').toLowerCase();
    if (q === 'audio') {
      const audioVar = variants.find((v) => v.isAudioOnly);
      return audioVar || sorted[sorted.length - 1];
    }

    let targetHeight = 0;
    if (q.includes('4k') || q.includes('2160')) targetHeight = 2160;
    else if (q.includes('2k') || q.includes('1440')) targetHeight = 1440;
    else {
      const m = q.match(/(\d{3,4})/);
      if (m) targetHeight = parseInt(m[1], 10);
    }

    if (targetHeight > 0) {
      const exact = sorted.find((v) => v.height === targetHeight);
      if (exact) return exact;
      const capped = sorted.find((v) => v.height > 0 && v.height <= targetHeight);
      if (capped) return capped;
    }
    return sorted[0];
  }

  async fetchPlaylistText(playlistUrl, options = {}, timeoutMs = 30000) {
    netPool.preconnectUrl(playlistUrl, { warmTls: true });
    const headers = {
      'Accept-Encoding': 'gzip, br',
      ...buildRequestHeaders(options)
    };
    const resp = await netPool.fetchWithPool(playlistUrl, {
      headers,
      signal: AbortSignal.timeout(timeoutMs)
    });
    if (!resp.ok) {
      try { await resp.body?.cancel(); } catch (_) {}
      throw new Error(`HTTP ${resp.status} fetching playlist`);
    }
    const text = await resp.text();
    const resolvedUrl = resp.url || playlistUrl;
    const lines = text.split(/\r?\n/).map((l) => l.trim());
    if (!lines.some((l) => l.startsWith('#EXTM3U'))) {
      throw new Error('Response is not a valid M3U8 playlist');
    }
    return { text, resolvedUrl, lines };
  }

  parseMediaPlaylistLines(lines, resolvedPlaylistUrl) {
    const segments = [];
    let mediaSequence = 0;
    let targetDuration = 0;
    let hasEndList = false;
    let isFmp4 = false;
    let currentInit = null;
    let currentKey = null;
    let prevSegRangeEnd = 0;
    let pendingDuration = 0;
    let pendingByteRange = null;

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (!line) continue;

      if (line.startsWith('#EXT-X-MEDIA-SEQUENCE:')) {
        mediaSequence = parseInt(line.slice('#EXT-X-MEDIA-SEQUENCE:'.length), 10) || 0;
        continue;
      }
      if (line.startsWith('#EXT-X-TARGETDURATION:')) {
        targetDuration = parseFloat(line.slice('#EXT-X-TARGETDURATION:'.length)) || 0;
        continue;
      }
      if (line === '#EXT-X-ENDLIST') {
        hasEndList = true;
        continue;
      }
      if (line.startsWith('#EXT-X-KEY:')) {
        const attrs = parseM3u8Attributes(line.slice('#EXT-X-KEY:'.length));
        const drmReason = inspectKeyDrm(attrs);
        if (drmReason) {
          const err = new Error(drmReason);
          err.isDrm = true;
          throw err;
        }
        const method = String(attrs.METHOD || '').toUpperCase();
        if (method === 'NONE' || !method) {
          currentKey = null;
        } else if (method === 'AES-128') {
          if (!attrs.URI) {
            throw new Error('AES-128 HLS key missing URI');
          }
          currentKey = {
            method: 'AES-128',
            url: resolveRelativeUrl(attrs.URI, resolvedPlaylistUrl),
            ivHex: attrs.IV || null
          };
        }
        continue;
      }
      if (line.startsWith('#EXT-X-MAP:')) {
        const attrs = parseM3u8Attributes(line.slice('#EXT-X-MAP:'.length));
        if (attrs.URI) {
          isFmp4 = true;
          const mapRange = attrs.BYTERANGE ? parseByteRange(attrs.BYTERANGE, 0) : null;
          currentInit = {
            url: resolveRelativeUrl(attrs.URI, resolvedPlaylistUrl),
            byteRange: mapRange ? { start: mapRange.start, end: mapRange.end } : null
          };
        }
        continue;
      }
      if (line.startsWith('#EXT-X-BYTERANGE:')) {
        const br = parseByteRange(line.slice('#EXT-X-BYTERANGE:'.length), prevSegRangeEnd);
        if (br) {
          pendingByteRange = { start: br.start, end: br.end };
          prevSegRangeEnd = br.nextOffset;
        }
        continue;
      }
      if (line.startsWith('#EXTINF:')) {
        const durPart = line.slice('#EXTINF:'.length).split(',')[0];
        pendingDuration = parseFloat(durPart) || 0;
        continue;
      }
      if (line.startsWith('#')) {
        continue;
      }

      const segUrl = resolveRelativeUrl(line, resolvedPlaylistUrl);
      const cleanSegPath = segUrl.toLowerCase().split('?')[0];
      if (cleanSegPath.endsWith('.m4s') || cleanSegPath.endsWith('.mp4') || cleanSegPath.endsWith('.m4a') || cleanSegPath.endsWith('.cmfv') || cleanSegPath.endsWith('.cmfa')) {
        isFmp4 = true;
      }
      const seqNum = mediaSequence + segments.length;
      segments.push({
        index: segments.length,
        seqNum,
        url: segUrl,
        duration: pendingDuration,
        byteRange: pendingByteRange,
        initSegment: currentInit,
        key: currentKey
          ? {
              method: currentKey.method,
              url: currentKey.url,
              iv: buildAes128Iv(currentKey.ivHex, seqNum)
            }
          : null
      });
      pendingDuration = 0;
      pendingByteRange = null;
    }

    return { segments, targetDuration, hasEndList, isFmp4 };
  }

  async resolveHlsDownloadPlan(playlistUrl, options = {}, depth = 0) {
    if (depth > 5) {
      throw new Error('HLS master playlist redirect depth exceeded');
    }

    const { resolvedUrl, lines } = await this.fetchPlaylistText(playlistUrl, options, 30000);
    const isMaster = lines.some((l) => l.startsWith('#EXT-X-STREAM-INF:'));

    if (isMaster) {
      const master = this.parseMasterPlaylist(lines, resolvedUrl);
      const requestedQuality = String(options.quality || '').toLowerCase();
      const wantsAudioOnly = Boolean(options.audioOnly || requestedQuality === 'audio');

      if (wantsAudioOnly) {
        const defaultAudio =
          master.audioRenditions.find((r) => r.uri && r.isDefault) ||
          master.audioRenditions.find((r) => r.uri && r.autoselect) ||
          master.audioRenditions.find((r) => r.uri);
        if (defaultAudio && defaultAudio.uri) {
          const audioPlan = await this.parseMediaPlaylistRecursive(defaultAudio.uri, options, depth + 1);
          return {
            isMaster: true,
            audioOnlyMode: true,
            expectVideo: false,
            expectAudio: true,
            videoPlan: null,
            audioPlan,
            resolvedMasterUrl: resolvedUrl
          };
        }
        const chosenAudio = this.selectVariantObject(master.variants, 'audio');
        if (!chosenAudio) throw new Error('HLS master playlist contains no downloadable audio stream');
        const singlePlan = await this.parseMediaPlaylistRecursive(chosenAudio.url, options, depth + 1);
        return {
          isMaster: true,
          audioOnlyMode: true,
          expectVideo: false,
          expectAudio: true,
          videoPlan: null,
          audioPlan: singlePlan,
          resolvedMasterUrl: resolvedUrl
        };
      }

      const videoVariants = master.variants.filter((v) => !v.isAudioOnly);
      if (videoVariants.length === 0) {
        // Master only has audio-only variants
        const firstAudio = master.variants[0] || master.audioRenditions.find((r) => r.uri);
        const audioPlan = firstAudio && (firstAudio.url || firstAudio.uri)
          ? await this.parseMediaPlaylistRecursive(firstAudio.url || firstAudio.uri, options, depth + 1)
          : null;
        return {
          isMaster: true,
          audioOnlyMode: true,
          isAudioOnlyStream: true,
          expectVideo: false,
          expectAudio: Boolean(audioPlan),
          videoPlan: null,
          audioPlan,
          resolvedMasterUrl: resolvedUrl
        };
      }

      const selectedVariant = this.selectVariantObject(master.variants, options.quality);
      if (!selectedVariant) {
        throw new Error('HLS master playlist contains no matching video variant');
      }

      const videoPlan = await this.parseMediaPlaylistRecursive(selectedVariant.url, options, depth + 1);
      let audioPlan = null;
      let expectAudio = codecsContainAudio(selectedVariant.codecs);

      if (selectedVariant.audioGroup) {
        const { matched, preferred } = this.pickAudioRenditionForGroup(master.audioRenditions, selectedVariant.audioGroup);
        if (matched.length === 0) {
          throw new Error(`HLS master references missing audio group "${selectedVariant.audioGroup}"`);
        }
        if (preferred && preferred.uri) {
          expectAudio = true;
          try {
            audioPlan = await this.parseMediaPlaylistRecursive(preferred.uri, options, depth + 1);
          } catch (audioErr) {
            throw new Error(`Failed to fetch HLS audio rendition (${selectedVariant.audioGroup}): ${audioErr.message}`);
          }
        } else if (matched.some((r) => !r.uri)) {
          // Audio group exists with omitted URI -> muxed into video segments per RFC 8216
          expectAudio = true;
        }
      }

      return {
        isMaster: true,
        audioOnlyMode: false,
        isAudioOnlyStream: false,
        expectVideo: true,
        expectAudio,
        selectedVariant,
        videoPlan,
        audioPlan,
        resolvedMasterUrl: resolvedUrl
      };
    }

    // Single media playlist (could be muxed A/V, video-only, or audio-only)
    const mediaPlan = this.parseMediaPlaylistLines(lines, resolvedUrl);
    const wantsAudioOnly = Boolean(options.audioOnly || String(options.quality || '').toLowerCase() === 'audio');
    return {
      isMaster: false,
      audioOnlyMode: wantsAudioOnly,
      isAudioOnlyStream: false,
      expectVideo: !wantsAudioOnly,
      expectAudio: wantsAudioOnly,
      videoPlan: wantsAudioOnly ? null : mediaPlan,
      audioPlan: wantsAudioOnly ? mediaPlan : null,
      resolvedMasterUrl: resolvedUrl
    };
  }

  async parseMediaPlaylistRecursive(playlistUrl, options = {}, depth = 0) {
    if (depth > 5) throw new Error('HLS playlist redirect depth exceeded');
    const { resolvedUrl, lines } = await this.fetchPlaylistText(playlistUrl, options, 30000);
    if (lines.some((l) => l.startsWith('#EXT-X-STREAM-INF:'))) {
      const master = this.parseMasterPlaylist(lines, resolvedUrl);
      const chosen = this.selectVariantObject(master.variants, options.quality);
      if (!chosen) throw new Error('Nested HLS master contains no variants');
      return this.parseMediaPlaylistRecursive(chosen.url, options, depth + 1);
    }
    return this.parseMediaPlaylistLines(lines, resolvedUrl);
  }

  // Backward-compatible method returning array of resolved segment URLs
  async parseHls(playlistUrl, options = {}, depth = 0) {
    const plan = await this.resolveHlsDownloadPlan(playlistUrl, options, depth);
    const targetPlan = plan.videoPlan || plan.audioPlan;
    if (!targetPlan) return [];
    const urls = [];
    const seenInit = new Set();
    for (const seg of targetPlan.segments) {
      if (seg.initSegment && seg.initSegment.url && !seenInit.has(seg.initSegment.url)) {
        seenInit.add(seg.initSegment.url);
        urls.push(seg.initSegment.url);
      }
      urls.push(seg.url);
    }
    return urls;
  }

  async probeSingleMediaPlaylistContent(mediaPlan, options = {}) {
    if (!mediaPlan || !mediaPlan.segments || mediaPlan.segments.length === 0) {
      return { hasVideo: false, hasAudio: false, height: 0, width: 0 };
    }
    const firstSeg = mediaPlan.segments[0];
    const headers = buildRequestHeaders(options);
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'turbograb_hls_probe_'));
    const probePath = path.join(tmpDir, mediaPlan.isFmp4 ? 'probe.mp4' : 'probe.ts');

    try {
      const parts = [];
      if (firstSeg.initSegment && firstSeg.initSegment.url) {
        const initBuf = await this.fetchBinarySegment(
          firstSeg.initSegment.url,
          headers,
          firstSeg.initSegment.byteRange,
          () => false,
          1
        );
        parts.push(initBuf);
      }
      let segBuf = await this.fetchBinarySegment(
        firstSeg.url,
        headers,
        firstSeg.byteRange,
        () => false,
        1
      );
      if (firstSeg.key && firstSeg.key.method === 'AES-128') {
        const keyBuf = await this.fetchBinarySegment(firstSeg.key.url, headers, null, () => false, 1);
        segBuf = this.decryptAes128(segBuf, keyBuf, firstSeg.key.iv);
      }
      parts.push(segBuf);
      const combined = Buffer.concat(parts);
      if (!isMpegTsBuffer(combined) && !isFmp4Buffer(combined)) {
        return { hasVideo: true, hasAudio: false, height: 0, width: 0, rawPayload: true };
      }
      fs.writeFileSync(probePath, combined);
      const probe = await this.runFFprobe(probePath);
      const v0 = probe.videoStreams[0] || null;
      return {
        hasVideo: probe.hasVideo,
        hasAudio: probe.hasAudio,
        height: v0 ? (Number(v0.height) || 0) : 0,
        width: v0 ? (Number(v0.width) || 0) : 0,
        vCodec: v0 ? v0.codec_name : null,
        aCodec: probe.audioStreams[0] ? probe.audioStreams[0].codec_name : null
      };
    } catch (_) {
      return { hasVideo: true, hasAudio: false, height: 0, width: 0 };
    } finally {
      try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) {}
    }
  }

  async probeHlsVariants(playlistUrl, options = {}) {
    const { resolvedUrl, lines } = await this.fetchPlaylistText(playlistUrl, options, 15000);
    const isMaster = lines.some((l) => l.startsWith('#EXT-X-STREAM-INF:'));

    if (isMaster) {
      const master = this.parseMasterPlaylist(lines, resolvedUrl);
      const videoVariants = master.variants
        .filter((v) => !v.isAudioOnly && (v.height > 0 || v.bandwidth > 0))
        .sort((a, b) => (b.height - a.height) || (b.bandwidth - a.bandwidth));

      const hasSeparateAudio = master.audioRenditions.some((r) => Boolean(r.uri));
      const hasAnyAudio =
        master.audioRenditions.length > 0 ||
        master.variants.some((v) => v.isAudioOnly || codecsContainAudio(v.codecs));

      return {
        isMaster: true,
        hasVideo: videoVariants.length > 0,
        hasAudio: hasAnyAudio,
        isAudioOnly: videoVariants.length === 0 && hasAnyAudio,
        hasSeparateAudio,
        variants: videoVariants,
        audioRenditions: master.audioRenditions,
        segmentCount: 0
      };
    }

    const mediaPlan = this.parseMediaPlaylistLines(lines, resolvedUrl);
    const probed = await this.probeSingleMediaPlaylistContent(mediaPlan, options);
    const variants = probed.height > 0
      ? [{ url: resolvedUrl, width: probed.width, height: probed.height, bandwidth: 0, isAudioOnly: false }]
      : [];

    return {
      isMaster: false,
      hasVideo: probed.hasVideo,
      hasAudio: probed.hasAudio,
      isAudioOnly: !probed.hasVideo && probed.hasAudio,
      hasSeparateAudio: false,
      variants,
      audioRenditions: [],
      segmentCount: mediaPlan.segments.length
    };
  }

  decryptAes128(encryptedBuf, keyBuf, ivBuf) {
    if (!Buffer.isBuffer(keyBuf) || keyBuf.length !== 16) {
      throw new Error(`Invalid AES-128 key length (${keyBuf ? keyBuf.length : 0} bytes; expected 16)`);
    }
    const decipher = crypto.createDecipheriv('aes-128-cbc', keyBuf, ivBuf);
    return Buffer.concat([decipher.update(encryptedBuf), decipher.final()]);
  }

  async fetchBinarySegment(segUrl, baseHeaders, byteRange, cancelCheck, maxRetries = 3) {
    const reqHeaders = { ...baseHeaders };
    if (byteRange && Number.isFinite(byteRange.start) && Number.isFinite(byteRange.end)) {
      reqHeaders['Range'] = `bytes=${byteRange.start}-${byteRange.end}`;
    }
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      if (cancelCheck && cancelCheck()) {
        throw new Error('Cancelled');
      }
      const timeoutCtrl = new AbortController();
      const timer = setTimeout(() => timeoutCtrl.abort(), 30000);
      try {
        const r = await netPool.fetchWithPool(segUrl, { headers: reqHeaders, signal: timeoutCtrl.signal });
        if (!r.ok) {
          try { await r.body?.cancel(); } catch (_) {}
          const err = new Error(`HTTP ${r.status} fetching stream segment`);
          if (r.status === 401 || r.status === 403 || r.status === 404 || r.status === 410) {
            err.fatal = true;
          }
          throw err;
        }
        let buf = Buffer.from(await r.arrayBuffer());
        // If server ignored Range on a byte-range request and returned 200 full payload, slice requested bytes locally
        if (byteRange && r.status === 200 && buf.length > byteRange.end) {
          buf = buf.subarray(byteRange.start, byteRange.end + 1);
        }
        return buf;
      } catch (err) {
        if (err.fatal || attempt >= maxRetries || (cancelCheck && cancelCheck())) {
          throw err;
        }
        const backoff = Math.pow(2, attempt) * 400 + Math.random() * 200;
        await new Promise((res) => setTimeout(res, backoff));
      } finally {
        clearTimeout(timer);
      }
    }
  }

  async downloadTrackSegments(trackPlan, trackTempDir, headers, sharedState, onProgress, cancelCheck, isPausedCheck) {
    fs.mkdirSync(trackTempDir, { recursive: true });
    const segments = trackPlan.segments;
    const concurrency = 12;
    if (segments.length > 0 && segments[0].url) {
      netPool.preconnectUrl(segments[0].url, { warmTls: true });
    }
    const keyCache = new Map();
    const initCache = new Map();
    const segmentFiles = new Array(segments.length);
    const pendingIndices = [];

    for (let i = 0; i < segments.length; i++) {
      const segPath = path.join(trackTempDir, `seg_${String(i).padStart(5, '0')}.bin`);
      if (fs.existsSync(segPath)) {
        try {
          const st = fs.statSync(segPath);
          if (st.size > 0) {
            segmentFiles[i] = segPath;
            sharedState.totalBytesDownloaded += st.size;
            sharedState.completedSegments++;
            continue;
          }
        } catch (_) {}
      }
      pendingIndices.push(i);
    }

    // Download required init segments & AES-128 keys once per unique URL+range
    const getInitSegmentFile = async (initSeg) => {
      if (!initSeg || !initSeg.url) return null;
      const cacheKey = `${initSeg.url}#${initSeg.byteRange ? `${initSeg.byteRange.start}-${initSeg.byteRange.end}` : ''}`;
      if (initCache.has(cacheKey)) return initCache.get(cacheKey);
      const promise = (async () => {
        const hash = crypto.createHash('sha1').update(cacheKey).digest('hex').slice(0, 12);
        const initPath = path.join(trackTempDir, `init_${hash}.bin`);
        if (fs.existsSync(initPath) && fs.statSync(initPath).size > 0) {
          return initPath;
        }
        const initBuf = await this.fetchBinarySegment(initSeg.url, headers, initSeg.byteRange, cancelCheck);
        await fs.promises.writeFile(`${initPath}.tmp`, initBuf);
        await fs.promises.rename(`${initPath}.tmp`, initPath);
        return initPath;
      })();
      initCache.set(cacheKey, promise);
      return promise;
    };

    const getAesKey = async (keyUrl) => {
      if (keyCache.has(keyUrl)) return keyCache.get(keyUrl);
      const promise = this.fetchBinarySegment(keyUrl, headers, null, cancelCheck);
      keyCache.set(keyUrl, promise);
      return promise;
    };

    if (sharedState.completedSegments > 0 && onProgress) {
      const pct = sharedState.totalSegments > 0
        ? (sharedState.completedSegments / sharedState.totalSegments) * 100
        : 0;
      const estTotal = sharedState.totalSegments > 0
        ? Math.round((sharedState.totalBytesDownloaded / sharedState.completedSegments) * sharedState.totalSegments)
        : 0;
      onProgress({
        downloadedBytes: sharedState.totalBytesDownloaded,
        totalBytes: estTotal,
        speedBps: 0,
        etaSeconds: 0,
        progressPct: pct,
        segmentCount: sharedState.completedSegments,
        totalSegments: sharedState.totalSegments,
        phase: 'downloading'
      });
    }

    for (let i = 0; i < pendingIndices.length; i += concurrency) {
      if (cancelCheck && cancelCheck()) {
        throw new Error(isPausedCheck() ? 'Paused' : 'Cancelled');
      }

      const batchIndices = pendingIndices.slice(i, i + concurrency);
      await Promise.all(batchIndices.map(async (segIdx) => {
        const seg = segments[segIdx];
        if (seg.initSegment) {
          await getInitSegmentFile(seg.initSegment);
        }
        let buf = await this.fetchBinarySegment(seg.url, headers, seg.byteRange, cancelCheck);
        if (seg.key && seg.key.method === 'AES-128') {
          const keyBuf = await getAesKey(seg.key.url);
          buf = this.decryptAes128(buf, keyBuf, seg.key.iv);
        }
        const segPath = path.join(trackTempDir, `seg_${String(segIdx).padStart(5, '0')}.bin`);
        const segTmpPath = `${segPath}.tmp`;
        await fs.promises.writeFile(segTmpPath, buf);
        await fs.promises.rename(segTmpPath, segPath);
        segmentFiles[segIdx] = segPath;
        sharedState.totalBytesDownloaded += buf.length;
        sharedState.sessionBytes += buf.length;
        sharedState.completedSegments++;
      }));

      const elapsedSec = Math.max((Date.now() - sharedState.startTime) / 1000, 0.1);
      const speed = Math.round(sharedState.sessionBytes / elapsedSec);
      const estTotalBytes = sharedState.completedSegments > 0 && sharedState.totalSegments > 0
        ? Math.round((sharedState.totalBytesDownloaded / sharedState.completedSegments) * sharedState.totalSegments)
        : 0;
      const eta = speed > 0 && estTotalBytes > sharedState.totalBytesDownloaded
        ? Math.round((estTotalBytes - sharedState.totalBytesDownloaded) / speed)
        : 0;

      if (onProgress) {
        onProgress({
          downloadedBytes: sharedState.totalBytesDownloaded,
          totalBytes: estTotalBytes,
          speedBps: speed,
          etaSeconds: eta,
          progressPct: sharedState.totalSegments > 0
            ? (sharedState.completedSegments / sharedState.totalSegments) * 100
            : 0,
          segmentCount: sharedState.completedSegments,
          totalSegments: sharedState.totalSegments,
          phase: 'downloading'
        });
      }
    }

    const initResolvedPaths = new Array(segments.length).fill(null);
    for (let i = 0; i < segments.length; i++) {
      if (segments[i].initSegment) {
        initResolvedPaths[i] = await getInitSegmentFile(segments[i].initSegment);
      }
    }

    return { segmentFiles, initResolvedPaths };
  }

  async writeStreamFile(filePath, outStream) {
    await new Promise((resolve, reject) => {
      const rs = fs.createReadStream(filePath);
      rs.on('error', reject);
      rs.on('data', (chunk) => {
        if (!outStream.write(chunk)) {
          rs.pause();
          outStream.once('drain', () => rs.resume());
        }
      });
      rs.on('end', resolve);
    });
  }

  async assembleTrackFile(segments, segmentFiles, initResolvedPaths, trackOutPath) {
    const tmpTrackPath = `${trackOutPath}.assembling`;
    await new Promise(async (resolve, reject) => {
      const outStream = fs.createWriteStream(tmpTrackPath);
      let settled = false;
      const fail = (err) => {
        if (settled) return;
        settled = true;
        try { outStream.destroy(); } catch (_) {}
        try { if (fs.existsSync(tmpTrackPath)) fs.unlinkSync(tmpTrackPath); } catch (_) {}
        reject(err);
      };
      outStream.on('error', fail);
      outStream.on('finish', () => {
        if (settled) return;
        settled = true;
        resolve();
      });

      try {
        let lastWrittenInit = null;
        for (let i = 0; i < segments.length; i++) {
          const initPath = initResolvedPaths[i];
          if (initPath && initPath !== lastWrittenInit) {
            await this.writeStreamFile(initPath, outStream);
            lastWrittenInit = initPath;
          }
          const segFile = segmentFiles[i];
          if (!segFile || !fs.existsSync(segFile)) {
            throw new Error(`Missing downloaded segment index ${i}`);
          }
          await this.writeStreamFile(segFile, outStream);
        }
        outStream.end();
      } catch (err) {
        fail(err);
      }
    });

    this.atomicMoveFile(tmpTrackPath, trackOutPath);
    return trackOutPath;
  }

  atomicMoveFile(srcPath, destPath) {
    try {
      fs.renameSync(srcPath, destPath);
    } catch (err) {
      if (err && err.code === 'EXDEV') {
        fs.copyFileSync(srcPath, destPath);
        fs.unlinkSync(srcPath);
      } else {
        throw err;
      }
    }
  }

  spawnFFmpegCommand(args, cancelCheck, isPausedCheck) {
    return new Promise((resolve, reject) => {
      const proc = spawn(this.ffmpegPath, args, { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
      let settled = false;
      let cancelled = false;
      let stderrTail = '';

      proc.stderr.on('data', (chunk) => {
        const s = chunk.toString();
        if (stderrTail.length < 3072) stderrTail += s;
        else stderrTail = stderrTail.slice(-2048) + s;
      });

      const stopWatcher = setInterval(() => {
        if (!settled && cancelCheck && cancelCheck()) {
          cancelled = true;
          clearInterval(stopWatcher);
          killProcessTree(proc);
        }
      }, 250);

      proc.on('close', (code) => {
        clearInterval(stopWatcher);
        if (settled) return;
        settled = true;
        if (cancelled || (cancelCheck && cancelCheck())) {
          reject(new Error(isPausedCheck() ? 'Paused' : 'Cancelled'));
          return;
        }
        if (code === 0) {
          resolve();
        } else {
          reject(new Error(`FFmpeg exited with code ${code}${stderrTail.trim() ? `: ${stderrTail.trim().slice(-240)}` : ''}`));
        }
      });

      proc.on('error', (err) => {
        clearInterval(stopWatcher);
        if (settled) return;
        settled = true;
        reject(err);
      });
    });
  }

  async validateOutputMedia(filePath, { expectVideo = true, expectAudio = false } = {}) {
    if (!fs.existsSync(filePath) || fs.statSync(filePath).size === 0) {
      throw new Error('Muxed output file is missing or empty');
    }
    const probe = await this.runFFprobe(filePath);
    if (expectVideo && !probe.hasVideo) {
      throw new Error('Validation failed: final output file contains no video stream (audio-only stream rejected)');
    }
    if (expectAudio && !probe.hasAudio) {
      throw new Error('Validation failed: final output file is missing the audio stream');
    }
    if (!probe.hasVideo && !probe.hasAudio) {
      throw new Error('Validation failed: output contains no decodable media streams');
    }
    if (!Number.isFinite(probe.duration) || probe.duration <= 0) {
      throw new Error('Validation failed: output has invalid or zero playback duration');
    }
    return probe;
  }

  needsAdtsBsf(probe, containerExt) {
    if (!probe || !probe.audioStreams || probe.audioStreams.length === 0) return false;
    const isMp4Container = containerExt === '.mp4' || containerExt === '.mov' || containerExt === '.m4v' || containerExt === '.m4a';
    if (!isMp4Container) return false;
    const aacAudio = probe.audioStreams.some((s) => String(s.codec_name || '').toLowerCase() === 'aac');
    const isTs = probe.formatName.includes('mpegts') || probe.formatName.includes('aac');
    return aacAudio && isTs;
  }

  async remuxTracks(videoFile, audioFile, destPath, options, cancelCheck, isPausedCheck) {
    const ext = (path.extname(destPath) || '.mp4').toLowerCase();
    const partDest = `${destPath}.part`;

    let videoProbe = null;
    let audioProbe = null;
    if (videoFile) {
      videoProbe = await this.runFFprobe(videoFile);
    }
    if (audioFile) {
      audioProbe = await this.runFFprobe(audioFile);
    }

    const wantsAudioOnly = Boolean(options.audioOnlyMode);
    if (!wantsAudioOnly && videoProbe && !videoProbe.hasVideo) {
      throw new Error('Selected HLS playlist contains audio only and no video stream');
    }
    if (options.expectAudio && !audioFile && videoProbe && !videoProbe.hasAudio) {
      throw new Error('HLS stream expected audio, but no audio stream was found in the downloaded rendition');
    }
    if (audioFile && audioProbe && !audioProbe.hasAudio) {
      throw new Error('Downloaded HLS audio rendition contains no decodable audio stream');
    }

    const buildMuxArgs = (reencodeAudio = false) => {
      const args = ['-y'];
      if (videoFile && audioFile) {
        args.push('-i', videoFile, '-i', audioFile);
        args.push('-map', '0:v:0', '-map', '1:a:0');
        args.push('-c:v', 'copy');
        if (reencodeAudio) {
          args.push('-c:a', 'aac', '-b:a', '192k');
        } else {
          args.push('-c:a', 'copy');
          if (this.needsAdtsBsf(audioProbe, ext)) {
            args.push('-bsf:a', 'aac_adtstoasc');
          }
        }
      } else if (videoFile) {
        args.push('-i', videoFile);
        args.push('-map', '0:v:0');
        if (videoProbe && videoProbe.hasAudio) {
          args.push('-map', '0:a:0');
        }
        args.push('-c:v', 'copy');
        if (videoProbe && videoProbe.hasAudio) {
          if (reencodeAudio) {
            args.push('-c:a', 'aac', '-b:a', '192k');
          } else {
            args.push('-c:a', 'copy');
            if (this.needsAdtsBsf(videoProbe, ext)) {
              args.push('-bsf:a', 'aac_adtstoasc');
            }
          }
        }
      } else if (audioFile) {
        args.push('-i', audioFile);
        args.push('-vn', '-map', '0:a:0');
        if (ext === '.mp3') {
          args.push('-c:a', 'libmp3lame', '-q:a', '2', '-f', 'mp3');
        } else {
          args.push('-c:a', 'copy');
          if (this.needsAdtsBsf(audioProbe, ext)) {
            args.push('-bsf:a', 'aac_adtstoasc');
          }
        }
      }

      if (ext === '.mp4' || ext === '.mov' || ext === '.m4v' || ext === '.m4a') {
        args.push('-movflags', '+faststart');
        args.push('-f', ext === '.m4a' ? 'ipod' : ext === '.mov' ? 'mov' : 'mp4');
      } else if (ext === '.mkv') {
        args.push('-f', 'matroska');
      } else if (ext === '.ts') {
        args.push('-f', 'mpegts');
      }
      args.push(partDest);
      return args;
    };

    try {
      await this.spawnFFmpegCommand(buildMuxArgs(false), cancelCheck, isPausedCheck);
    } catch (muxErr) {
      if (cancelCheck && cancelCheck()) {
        try { if (fs.existsSync(partDest)) fs.unlinkSync(partDest); } catch (_) {}
        throw muxErr;
      }
      // Least-destructive compatible fallback: preserve video stream verbatim (-c:v copy) while transcoding incompatible audio to AAC
      const hasAudioInput = Boolean(audioFile || (videoProbe && videoProbe.hasAudio));
      if (!hasAudioInput || ext === '.mp3' || ext === '.mkv' || ext === '.ts') {
        try { if (fs.existsSync(partDest)) fs.unlinkSync(partDest); } catch (_) {}
        throw muxErr;
      }
      try { if (fs.existsSync(partDest)) fs.unlinkSync(partDest); } catch (_) {}
      await this.spawnFFmpegCommand(buildMuxArgs(true), cancelCheck, isPausedCheck);
    }

    const expectVideo = !wantsAudioOnly;
    const expectAudio = Boolean(audioFile || (videoProbe && videoProbe.hasAudio) || wantsAudioOnly);
    await this.validateOutputMedia(partDest, { expectVideo, expectAudio });
    this.atomicMoveFile(partDest, destPath);
    return destPath;
  }

  async downloadAndMuxHls(playlistUrl, destPath, options, onProgress, cancelCheck) {
    const opts = options || {};
    const isPausedCheck = typeof opts.isPaused === 'function' ? opts.isPaused : () => false;

    // For DASH (.mpd) manifests, stream cleanly via FFmpeg without falling through to M3U8 parser
    if (playlistUrl.toLowerCase().includes('.mpd')) {
      return await this.downloadStreamWithFFmpeg(playlistUrl, destPath, opts, onProgress, cancelCheck);
    }

    const plan = await this.resolveHlsDownloadPlan(playlistUrl, opts);
    if (plan.isAudioOnlyStream && !plan.audioOnlyMode) {
      throw new Error('HLS playlist contains audio only and no video stream');
    }

    const vSegCount = plan.videoPlan ? plan.videoPlan.segments.length : 0;
    const aSegCount = plan.audioPlan ? plan.audioPlan.segments.length : 0;
    if (vSegCount + aSegCount === 0) {
      throw new Error('Playlist contains zero media segments');
    }

    const destDir = path.dirname(destPath);
    if (!fs.existsSync(destDir)) {
      fs.mkdirSync(destDir, { recursive: true });
    }
    const safeTaskId = opts.taskId
      ? String(opts.taskId).replace(/[^a-zA-Z0-9_-]/g, '_')
      : `tmp_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const tempDir = path.join(destDir, `.turbograb_tmp_${safeTaskId}`);
    fs.mkdirSync(tempDir, { recursive: true });

    const headers = buildRequestHeaders(opts);
    const sharedState = {
      startTime: Date.now(),
      sessionBytes: 0,
      totalBytesDownloaded: 0,
      completedSegments: 0,
      totalSegments: vSegCount + aSegCount
    };

    let completedNormally = false;

    try {
      let videoTrackFile = null;
      let audioTrackFile = null;

      if (plan.videoPlan && vSegCount > 0) {
        const vRes = await this.downloadTrackSegments(
          plan.videoPlan,
          path.join(tempDir, 'video'),
          headers,
          sharedState,
          onProgress,
          cancelCheck,
          isPausedCheck
        );
        if (cancelCheck && cancelCheck()) {
          throw new Error(isPausedCheck() ? 'Paused' : 'Cancelled');
        }
        videoTrackFile = path.join(tempDir, plan.videoPlan.isFmp4 ? 'video_track.mp4' : 'video_track.ts');
        await this.assembleTrackFile(
          plan.videoPlan.segments,
          vRes.segmentFiles,
          vRes.initResolvedPaths,
          videoTrackFile
        );
      }

      if (plan.audioPlan && aSegCount > 0) {
        const aRes = await this.downloadTrackSegments(
          plan.audioPlan,
          path.join(tempDir, 'audio'),
          headers,
          sharedState,
          onProgress,
          cancelCheck,
          isPausedCheck
        );
        if (cancelCheck && cancelCheck()) {
          throw new Error(isPausedCheck() ? 'Paused' : 'Cancelled');
        }
        audioTrackFile = path.join(tempDir, plan.audioPlan.isFmp4 ? 'audio_track.m4a' : 'audio_track.ts');
        await this.assembleTrackFile(
          plan.audioPlan.segments,
          aRes.segmentFiles,
          aRes.initResolvedPaths,
          audioTrackFile
        );
      }

      if (cancelCheck && cancelCheck()) {
        throw new Error(isPausedCheck() ? 'Paused' : 'Cancelled');
      }

      if (onProgress) {
        onProgress({
          downloadedBytes: sharedState.totalBytesDownloaded,
          totalBytes: sharedState.totalBytesDownloaded,
          speedBps: 0,
          etaSeconds: 0,
          progressPct: 100,
          segmentCount: sharedState.completedSegments,
          totalSegments: sharedState.totalSegments,
          phase: 'muxing'
        });
      }

      await this.remuxTracks(
        videoTrackFile,
        audioTrackFile,
        destPath,
        {
          audioOnlyMode: plan.audioOnlyMode,
          expectAudio: plan.expectAudio || Boolean(audioTrackFile)
        },
        cancelCheck,
        isPausedCheck
      );

      completedNormally = true;
      return destPath;
    } finally {
      if (completedNormally || !isPausedCheck()) {
        try {
          fs.rmSync(tempDir, { recursive: true, force: true });
        } catch (_) {}
      }
    }
  }
}

module.exports = new StreamDemuxer();
module.exports.getFFmpegPath = getFFmpegPath;
module.exports.getFFprobePath = getFFprobePath;
