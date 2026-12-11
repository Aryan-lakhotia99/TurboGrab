const fs = require('fs');
const path = require('path');
const { spawnHidden } = require('./engineManager.cjs');

const PROGRESS_TEMPLATE =
  'download:TG_PROG|%(progress.status)s|%(progress.downloaded_bytes)s|%(progress.total_bytes)s|%(progress.total_bytes_estimate)s|%(progress.speed)s|%(progress.eta)s|%(info.title)s';

function parseByteUnit(numStr, unit) {
  const n = parseFloat(numStr);
  if (!Number.isFinite(n) || n < 0) return 0;
  const u = (unit || '').toUpperCase();
  if (u.startsWith('G')) return Math.round(n * 1024 * 1024 * 1024);
  if (u.startsWith('M')) return Math.round(n * 1024 * 1024);
  if (u.startsWith('K')) return Math.round(n * 1024);
  return Math.round(n);
}

function parseEtaClock(clockStr) {
  if (!clockStr) return 0;
  const parts = String(clockStr).trim().split(':').map((n) => parseInt(n, 10));
  if (parts.some((p) => !Number.isFinite(p))) return 0;
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  return parts[0] || 0;
}

/**
 * Parse structured TG_PROG lines or standard `[download]` lines emitted by yt-dlp `--newline`.
 */
function parseYtDlpOutputLine(line) {
  if (typeof line !== 'string') return null;
  const trimmed = line.trim();
  if (!trimmed) return null;

  if (trimmed.startsWith('TG_PROG|')) {
    const parts = trimmed.split('|');
    const status = parts[1] || 'downloading';
    const parseNum = (v) => {
      const n = Number(v);
      return Number.isFinite(n) && n >= 0 ? n : 0;
    };
    const downloadedBytes = Math.round(parseNum(parts[2]));
    const totalExact = Math.round(parseNum(parts[3]));
    const totalEst = Math.round(parseNum(parts[4]));
    const totalBytes = totalExact > 0 ? totalExact : totalEst;
    const speedBps = Math.round(parseNum(parts[5]));
    const etaSeconds = Math.round(parseNum(parts[6]));
    const title = parts[7] && parts[7] !== 'NA' ? parts[7].trim() : '';
    const pct = totalBytes > 0 ? Math.min(100, Math.max(0, (downloadedBytes / totalBytes) * 100)) : 0;
    return {
      status,
      downloadedBytes,
      totalBytes,
      speedBps,
      etaSeconds,
      pct,
      title
    };
  }

  if (/^\[(Merger|ExtractAudio|FixupM4a|VideoRemuxer)\]/i.test(trimmed)) {
    return { phase: 'demuxing', status: 'demuxing' };
  }

  const pctMatch = trimmed.match(
    /\[download\]\s+(\d+(?:\.\d+)?)%\s+of\s+~?\s*([\d.]+)([KMG]?i?B)(?:\s+at\s+([\d.]+)([KMG]?i?B)\/s)?(?:\s+ETA\s+([\d:]+))?/i
  );
  if (pctMatch) {
    const pct = Math.min(100, Math.max(0, parseFloat(pctMatch[1]) || 0));
    const totalBytes = parseByteUnit(pctMatch[2], pctMatch[3]);
    const downloadedBytes = totalBytes > 0 ? Math.round((pct / 100) * totalBytes) : 0;
    const speedBps = pctMatch[4] ? parseByteUnit(pctMatch[4], pctMatch[5]) : 0;
    const etaSeconds = pctMatch[6] ? parseEtaClock(pctMatch[6]) : 0;
    return {
      status: 'downloading',
      downloadedBytes,
      totalBytes,
      speedBps,
      etaSeconds,
      pct,
      title: ''
    };
  }

  return null;
}

function mapYtDlpError(stderrText, exitCode) {
  const raw = String(stderrText || '').trim();
  const lower = raw.toLowerCase();

  if (lower.includes('drm') || lower.includes('widevine') || lower.includes('playready')) {
    return {
      message: 'This video is DRM-protected and cannot be downloaded.',
      isFatal: true
    };
  }
  if (
    lower.includes('private video') ||
    lower.includes('sign in to confirm') ||
    lower.includes('login_required') ||
    lower.includes('members-only') ||
    lower.includes('join this channel')
  ) {
    return {
      message: 'Video is private, members-only, or requires account authentication.',
      isFatal: true,
      needsAuth: true
    };
  }
  if (lower.includes('video unavailable') || lower.includes('this live event will begin') || lower.includes('404')) {
    return {
      message: 'Video unavailable or removed by the publisher.',
      isFatal: true
    };
  }
  if (lower.includes('geo') || lower.includes('not made this video available in your country')) {
    return {
      message: 'Video is geo-restricted in this region.',
      isFatal: true
    };
  }

  const meaningfulLines = raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !/^(Deprecated Feature:|WARNING:|as a header is a potential security risk|they will be scoped|Please consider loading cookies)/i.test(l));
  const errLines = meaningfulLines.filter((l) => /^ERROR:/i.test(l));
  const chosen = (errLines.length > 0 ? errLines : meaningfulLines).slice(-2).join(' ').slice(-280);
  return {
    message: `yt-dlp failed (exit ${exitCode})${chosen ? `: ${chosen}` : ''}`,
    isFatal: false,
    needsAuth: false
  };
}

function killWithEscalation(proc) {
  if (!proc || proc.killed) return;
  try { proc.kill('SIGTERM'); } catch (_) {}
  const t = setTimeout(() => {
    try { if (!proc.killed) proc.kill('SIGKILL'); } catch (_) {}
  }, 1500);
  if (typeof t.unref === 'function') t.unref();
}

async function resolveYtDlpEnv(engineManager, { needFfmpeg = true } = {}) {
  const ytdlpPath = await engineManager.ensureEngine('ytdlp');
  let ffmpegPath = null;
  if (needFfmpeg) {
    try {
      ffmpegPath = await engineManager.ensureEngine('ffmpeg');
    } catch (_) {
      ffmpegPath = await engineManager.resolveBinary('ffmpeg');
    }
  }
  let jsRuntime = null;
  try {
    jsRuntime = await engineManager.resolveJsRuntime({ autoInstallDeno: true });
  } catch (err) {
    console.warn('[TurboGrab yt-dlp] JS runtime resolution notice:', err.message);
  }
  return { ytdlpPath, ffmpegPath, jsRuntime };
}

async function probeFormatsViaYtDlp(url, engineManager, formatQualityEntryFn) {
  const { ytdlpPath, jsRuntime } = await resolveYtDlpEnv(engineManager, { needFfmpeg: false });
  const args = ['--dump-single-json', '--no-playlist', '--no-warnings'];
  if (jsRuntime && Array.isArray(jsRuntime.cliArgs)) {
    args.push(...jsRuntime.cliArgs);
  }
  args.push(url);

  const infoJson = await new Promise((resolve, reject) => {
    const proc = spawnHidden(ytdlpPath, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    const timer = setTimeout(() => {
      killWithEscalation(proc);
      reject(new Error('yt-dlp metadata probe timed out'));
    }, 20000);
    proc.stdout.on('data', (c) => { out += c.toString(); });
    proc.stderr.on('data', (c) => { if (err.length < 4096) err += c.toString(); });
    proc.on('error', (e) => { clearTimeout(timer); reject(e); });
    proc.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0 && out.trim()) {
        try { resolve(JSON.parse(out)); } catch (parseErr) { reject(parseErr); }
      } else {
        const mapped = mapYtDlpError(err, code);
        reject(new Error(mapped.message));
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
  const formats = sortedHeights.map((entry) =>
    formatQualityEntryFn(entry.height, { fps: entry.fps, sizeBytes: entry.sizeBytes })
  );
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

async function expandPlaylistViaYtDlp(playlistUrl, engineManager) {
  const { ytdlpPath, jsRuntime } = await resolveYtDlpEnv(engineManager, { needFfmpeg: false });
  const args = ['--flat-playlist', '--dump-single-json', '--no-warnings'];
  if (jsRuntime && Array.isArray(jsRuntime.cliArgs)) {
    args.push(...jsRuntime.cliArgs);
  }
  args.push(playlistUrl);

  const rawJson = await new Promise((resolve, reject) => {
    const proc = spawnHidden(ytdlpPath, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    const timer = setTimeout(() => {
      killWithEscalation(proc);
      reject(new Error('Playlist expansion timed out'));
    }, 30000);
    proc.stdout.on('data', (c) => { out += c.toString(); });
    proc.stderr.on('data', (c) => { if (err.length < 4096) err += c.toString(); });
    proc.on('error', (e) => { clearTimeout(timer); reject(e); });
    proc.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0 && out.trim()) {
        try { resolve(JSON.parse(out)); } catch (e) { reject(e); }
      } else {
        reject(new Error(mapYtDlpError(err, code).message));
      }
    });
  });

  const entries = Array.isArray(rawJson.entries) ? rawJson.entries : [];
  return {
    playlistTitle: rawJson.title || 'YouTube Playlist',
    entries: entries
      .filter((e) => e && (e.url || e.webpage_url || e.id))
      .map((e) => ({
        url: e.webpage_url || (String(e.url || '').startsWith('http') ? e.url : `https://www.youtube.com/watch?v=${e.id}`),
        title: e.title || e.id || 'Playlist Video'
      }))
  };
}

function buildFormatArgs(quality, stagingDir) {
  const reqQuality = String(quality || '').toLowerCase();
  const isAudioOnly = reqQuality === 'audio' || reqQuality === 'mp3' || reqQuality === 'm4a';
  const stagedTemplate = path.join(stagingDir, isAudioOnly ? 'ytdlp_audio.%(ext)s' : 'ytdlp_video.%(ext)s');

  let targetHeight = reqQuality.replace(/[^0-9]/g, '');
  if (reqQuality.includes('4k') || reqQuality.includes('2160')) targetHeight = '2160';
  else if (reqQuality.includes('2k') || reqQuality.includes('1440')) targetHeight = '1440';

  if (isAudioOnly) {
    return {
      isAudioOnly: true,
      args: [
        '-f', 'bestaudio/best',
        '-x',
        '--audio-format', 'mp3',
        '--audio-quality', '2',
        '-o', stagedTemplate
      ]
    };
  }

  // Automatic best MP4-compatible video+audio unless user explicitly chose a lower height cap
  const formatSelector = targetHeight && targetHeight !== '1080' && targetHeight !== '2160'
    ? `bv*[height<=${targetHeight}][ext=mp4]+ba[ext=m4a]/b[height<=${targetHeight}][ext=mp4]/bv*[height<=${targetHeight}]+ba/b[height<=${targetHeight}]/bv*+ba/b`
    : 'bv*[ext=mp4]+ba[ext=m4a]/b[ext=mp4]/bv*+ba/b';

  return {
    isAudioOnly: false,
    args: [
      '-f', formatSelector,
      '--merge-output-format', 'mp4',
      '-o', stagedTemplate
    ]
  };
}

function buildYtDlpRunArgs({
  url,
  fmtArgs,
  ffmpegPath,
  jsRuntime,
  item,
  includeCookies = false,
  useEjsRemote = false
}) {
  const args = [
    '--newline',
    '--no-playlist',
    '--continue',
    '--no-warnings',
    '--progress-template', PROGRESS_TEMPLATE
  ];
  if (ffmpegPath && ffmpegPath !== 'ffmpeg') {
    args.push('--ffmpeg-location', path.dirname(ffmpegPath));
  }
  if (jsRuntime && Array.isArray(jsRuntime.cliArgs)) {
    args.push(...jsRuntime.cliArgs);
  }
  if (useEjsRemote) {
    args.push('--remote-components', 'ejs:github');
  }
  // Never pass YouTube cookies on the initial attempt (global Cookie headers force YouTube SABR-only
  // mode which drops video/audio formats); only send cookies if an authenticated fallback is requested.
  if (includeCookies && item && item.cookies) {
    args.push('--add-header', `Cookie:${item.cookies}`);
  }
  if (item && item.referrer) args.push('--referer', item.referrer);
  if (item && item.user_agent) args.push('--user-agent', item.user_agent);
  args.push(...fmtArgs, url);
  return args;
}

function runYtDlpSpawn({ binPath, args, isAudioOnly, item, abortCtrl }) {
  return new Promise((resolve, reject) => {
    const proc = spawnHidden(binPath, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stderrBuf = '';
    let settled = false;

    const onAbort = () => {
      killWithEscalation(proc);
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
    const handleOutputChunk = (chunk) => {
      const lines = chunk.toString().split(/\r?\n/);
      for (const line of lines) {
        const parsed = parseYtDlpOutputLine(line);
        if (!parsed) continue;
        if (parsed.phase === 'demuxing') {
          item.status = 'demuxing';
          item.speed_bps = 0;
          continue;
        }
        if (parsed.title && (!item.filename || item.filename.startsWith('video_') || item.filename === 'watch')) {
          const safeTitle = parsed.title.replace(/[\\/:*?"<>|]/g, '_').trim();
          if (safeTitle) {
            const ext = isAudioOnly ? '.mp3' : '.mp4';
            item.filename = safeTitle.endsWith(ext) ? safeTitle : `${safeTitle}${ext}`;
          }
        }
        if (parsed.totalBytes > 0) {
          item.total_bytes = Math.max(item.total_bytes || 0, parsed.totalBytes);
        }
        if (parsed.downloadedBytes > 0) {
          item.downloaded_bytes = Math.max(baseResumeOffset, parsed.downloadedBytes);
        }
        if (Number.isFinite(parsed.speedBps)) {
          item.speed_bps = parsed.speedBps;
        }
        if (Number.isFinite(parsed.etaSeconds)) {
          item.eta_seconds = parsed.etaSeconds;
        }
        if (Array.isArray(item.segments) && item.segments.length > 0 && parsed.pct >= 0) {
          const completedChunks = Math.floor((parsed.pct / 100) * item.segments.length);
          item.segments.forEach((seg, idx) => {
            seg.is_completed = idx < completedChunks;
          });
        }
      }
    };

    proc.stdout.on('data', handleOutputChunk);
    proc.stderr.on('data', (chunk) => {
      const str = chunk.toString();
      if (stderrBuf.length < 4096) stderrBuf += str;
      handleOutputChunk(chunk);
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
        const mapped = mapYtDlpError(stderrBuf, code);
        const err = new Error(mapped.message);
        err.isFatal = mapped.isFatal;
        err.needsAuth = mapped.needsAuth;
        err.rawStderr = stderrBuf;
        reject(err);
      }
    });
  });
}

async function downloadWithYtDlp({
  url,
  partPath,
  stagingDir,
  item,
  abortCtrl,
  engineManager,
  moveFileAtomicFn
}) {
  engineManager.beginJob('ytdlp');
  try {
    let { ytdlpPath, ffmpegPath, jsRuntime } = await resolveYtDlpEnv(engineManager, { needFfmpeg: true });
    if (abortCtrl.signal.aborted) throw new Error('Paused');

    if (!fs.existsSync(stagingDir)) fs.mkdirSync(stagingDir, { recursive: true });
    const { isAudioOnly, args: fmtArgs } = buildFormatArgs(item.quality, stagingDir);

    const runAttempt = async (binPath, { includeCookies = false, useEjsRemote = false } = {}) => {
      const args = buildYtDlpRunArgs({
        url,
        fmtArgs,
        ffmpegPath,
        jsRuntime,
        item,
        includeCookies,
        useEjsRemote
      });
      await runYtDlpSpawn({ binPath, args, isAudioOnly, item, abortCtrl });
    };

    try {
      await runAttempt(ytdlpPath, { includeCookies: false, useEjsRemote: false });
    } catch (firstErr) {
      if (abortCtrl.signal.aborted || firstErr.message === 'Paused') throw firstErr;

      // Fallback A: Private / age-gated / members-only video that genuinely requires browser cookies
      if (firstErr.needsAuth && item && item.cookies) {
        await runAttempt(ytdlpPath, { includeCookies: true, useEjsRemote: false });
      } else if (
        /requested format is not available|n challenge|unable to extract|http error 403/i.test(String(firstErr.message || firstErr.rawStderr || ''))
      ) {
        // Fallback B: Ensure latest managed yt-dlp.exe in AppData and enable ejs challenge component
        if (typeof engineManager.ensureManagedBinary === 'function') {
          try {
            const managedBin = await engineManager.ensureManagedBinary('ytdlp');
            if (managedBin) ytdlpPath = managedBin;
          } catch (_) {}
        }
        await runAttempt(ytdlpPath, { includeCookies: false, useEjsRemote: true });
      } else {
        throw firstErr;
      }
    }

    const expectedFile = path.join(stagingDir, isAudioOnly ? 'ytdlp_audio.mp3' : 'ytdlp_video.mp4');
    if (fs.existsSync(expectedFile)) {
      moveFileAtomicFn(expectedFile, partPath);
    } else {
      const files = fs.readdirSync(stagingDir).filter(
        (f) => !f.endsWith('.part') && !f.endsWith('.ytdl') && f !== 'meta.json'
      );
      if (files.length === 0) {
        throw new Error('yt-dlp completed without producing an output file');
      }
      moveFileAtomicFn(path.join(stagingDir, files[0]), partPath);
    }
  } finally {
    engineManager.endJob('ytdlp');
  }
}

module.exports = {
  PROGRESS_TEMPLATE,
  parseYtDlpOutputLine,
  mapYtDlpError,
  buildFormatArgs,
  buildYtDlpRunArgs,
  probeFormatsViaYtDlp,
  expandPlaylistViaYtDlp,
  downloadWithYtDlp
};
