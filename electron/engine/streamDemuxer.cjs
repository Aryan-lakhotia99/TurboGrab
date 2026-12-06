const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn } = require('child_process');

function getFFmpegPath() {
  if (process.env.FFMPEG_PATH && fs.existsSync(process.env.FFMPEG_PATH)) {
    return process.env.FFMPEG_PATH;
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

class StreamDemuxer {
  constructor() {
    this.ffmpegPath = getFFmpegPath();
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
      '-c', 'copy',
      '-bsf:a', 'aac_adtstoasc',
      '-f', 'mp4',
      partPath
    ];

    return new Promise((resolve, reject) => {
      const proc = spawn(this.ffmpegPath, args, { stdio: ['ignore', 'ignore', 'pipe'] });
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
            totalBytes: Math.round(currentSize * 1.25),
            speedBps: Math.round(currentSize / (secs || 1)),
            etaSeconds: 5,
            progressPct: 75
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
          try {
            fs.renameSync(partPath, destPath);
          } catch (err) {
            if (err && err.code === 'EXDEV') {
              fs.copyFileSync(partPath, destPath);
              fs.unlinkSync(partPath);
            } else {
              reject(err);
              return;
            }
          }
          resolve(destPath);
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
  }

  parseMasterVariants(lines, resolvedPlaylistUrl) {
    const variants = [];
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (line.startsWith('#EXT-X-STREAM-INF:')) {
        const attrStr = line.slice('#EXT-X-STREAM-INF:'.length);
        const resMatch = attrStr.match(/RESOLUTION\s*=\s*(\d+)x(\d+)/i);
        const bwMatch = attrStr.match(/BANDWIDTH\s*=\s*(\d+)/i);
        const width = resMatch ? parseInt(resMatch[1], 10) : 0;
        const height = resMatch ? parseInt(resMatch[2], 10) : 0;
        const bandwidth = bwMatch ? parseInt(bwMatch[1], 10) : 0;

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
          let resolvedUrl = nextUri;
          try {
            resolvedUrl = new URL(nextUri, resolvedPlaylistUrl).toString();
          } catch (_) {}
          variants.push({ url: resolvedUrl, width, height, bandwidth });
        }
      }
    }
    return variants;
  }

  async probeHlsVariants(playlistUrl, options = {}) {
    const headers = buildRequestHeaders(options);
    const resp = await fetch(playlistUrl, {
      headers,
      signal: AbortSignal.timeout(15000)
    });
    if (!resp.ok) {
      try { await resp.body?.cancel(); } catch (_) {}
      throw new Error(`HTTP ${resp.status} probing stream manifest`);
    }
    const text = await resp.text();
    const resolvedUrl = resp.url || playlistUrl;
    const lines = text.split(/\r?\n/).map((l) => l.trim());
    if (!lines.some((l) => l.startsWith('#EXTM3U'))) {
      throw new Error('Response is not a valid M3U8 playlist');
    }

    const variants = this.parseMasterVariants(lines, resolvedUrl)
      .filter((v) => v.height > 0 || v.bandwidth > 0)
      .sort((a, b) => (b.height - a.height) || (b.bandwidth - a.bandwidth));

    const segCount = lines.filter((l) => l && !l.startsWith('#')).length;
    return {
      isMaster: variants.length > 0,
      variants,
      segmentCount: segCount
    };
  }

  selectVariantUrl(variants, requestedQuality) {
    if (!variants.length) return null;
    const sorted = [...variants].sort((a, b) => (b.height - a.height) || (b.bandwidth - a.bandwidth));
    const q = String(requestedQuality || '').toLowerCase();
    let targetHeight = 0;
    if (q.includes('4k') || q.includes('2160')) targetHeight = 2160;
    else if (q.includes('2k') || q.includes('1440')) targetHeight = 1440;
    else {
      const m = q.match(/(\d{3,4})/);
      if (m) targetHeight = parseInt(m[1], 10);
    }

    if (targetHeight > 0) {
      const exact = sorted.find((v) => v.height === targetHeight);
      if (exact) return exact.url;
      const capped = sorted.find((v) => v.height > 0 && v.height <= targetHeight);
      if (capped) return capped.url;
    }
    return sorted[0].url;
  }

  async parseHls(playlistUrl, options = {}, depth = 0) {
    if (depth > 5) {
      throw new Error('HLS master playlist redirect depth exceeded');
    }
    const headers = buildRequestHeaders(options);
    const resp = await fetch(playlistUrl, {
      headers,
      signal: AbortSignal.timeout(30000)
    });
    if (!resp.ok) {
      try { await resp.body?.cancel(); } catch (_) {}
      throw new Error(`HTTP ${resp.status} fetching playlist`);
    }
    const text = await resp.text();
    const resolvedPlaylistUrl = resp.url || playlistUrl;
    const lines = text.split(/\r?\n/).map(l => l.trim());

    const isMaster = lines.some(l => l.startsWith('#EXT-X-STREAM-INF'));
    if (isMaster) {
      const variants = this.parseMasterVariants(lines, resolvedPlaylistUrl);
      if (variants.length > 0) {
        const chosenUrl = this.selectVariantUrl(variants, options.quality);
        return this.parseHls(chosenUrl, options, depth + 1);
      }
    }

    const segments = [];
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (!line) continue;
      if (line.startsWith('#EXT-X-MAP:')) {
        const uriMatch = line.match(/URI\s*=\s*"([^"]+)"/i);
        if (uriMatch && uriMatch[1]) {
          try {
            segments.push(new URL(uriMatch[1], resolvedPlaylistUrl).toString());
          } catch (_) {}
        }
        continue;
      }
      if (!line.startsWith('#')) {
        let fullUrl = line;
        try {
          fullUrl = new URL(line, resolvedPlaylistUrl).toString();
        } catch (_) {}
        segments.push(fullUrl);
      }
    }

    return segments;
  }

  async fetchSegmentWithRetry(segUrl, headers, cancelCheck) {
    const maxRetries = 3;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      if (cancelCheck && cancelCheck()) {
        throw new Error('Cancelled');
      }
      const timeoutCtrl = new AbortController();
      const timer = setTimeout(() => timeoutCtrl.abort(), 30000);
      try {
        const r = await fetch(segUrl, { headers, signal: timeoutCtrl.signal });
        if (!r.ok) {
          try { await r.body?.cancel(); } catch (_) {}
          const err = new Error(`HTTP ${r.status} fetching stream segment`);
          if (r.status === 401 || r.status === 403 || r.status === 404 || r.status === 410) {
            err.fatal = true;
          }
          throw err;
        }
        return Buffer.from(await r.arrayBuffer());
      } catch (err) {
        if (err.fatal || attempt >= maxRetries || (cancelCheck && cancelCheck())) {
          throw err;
        }
        const backoff = Math.pow(2, attempt) * 400 + Math.random() * 200;
        await new Promise(res => setTimeout(res, backoff));
      } finally {
        clearTimeout(timer);
      }
    }
  }

  async concatFallbackFiles(orderedFiles, destPath) {
    const partPath = `${destPath}.part`;
    await new Promise(async (resolve, reject) => {
      const outStream = fs.createWriteStream(partPath);
      let settled = false;
      const fail = (err) => {
        if (settled) return;
        settled = true;
        try { outStream.destroy(); } catch (_) {}
        try { if (fs.existsSync(partPath)) fs.unlinkSync(partPath); } catch (_) {}
        reject(err);
      };

      outStream.on('error', fail);
      outStream.on('finish', () => {
        if (settled) return;
        settled = true;
        try {
          fs.renameSync(partPath, destPath);
        } catch (err) {
          if (err && err.code === 'EXDEV') {
            try {
              fs.copyFileSync(partPath, destPath);
              fs.unlinkSync(partPath);
            } catch (copyErr) {
              reject(copyErr);
              return;
            }
          } else {
            reject(err);
            return;
          }
        }
        resolve(destPath);
      });

      try {
        for (const file of orderedFiles) {
          const data = await fs.promises.readFile(file);
          if (!outStream.write(data)) {
            await new Promise((resDrain) => outStream.once('drain', resDrain));
          }
        }
        outStream.end();
      } catch (err) {
        fail(err);
      }
    });
  }

  async downloadAndMuxHls(playlistUrl, destPath, options, onProgress, cancelCheck) {
    const opts = options || {};
    const isPausedCheck = typeof opts.isPaused === 'function' ? opts.isPaused : () => false;

    // For DASH (.mpd) manifests, stream cleanly via FFmpeg without falling through to M3U8 parser
    if (playlistUrl.toLowerCase().includes('.mpd')) {
      return await this.downloadStreamWithFFmpeg(playlistUrl, destPath, opts, onProgress, cancelCheck);
    }

    const segments = await this.parseHls(playlistUrl, opts);
    if (!segments.length) throw new Error('Playlist contains zero media segments');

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
    const downloadedFiles = new Array(segments.length);
    const concurrency = 8;
    let totalBytesDownloaded = 0;
    let completedSegments = 0;

    // Inspect already-completed segments on resume so progress never resets to 0
    const pendingIndices = [];
    for (let i = 0; i < segments.length; i++) {
      const segPath = path.join(tempDir, `seg_${String(i).padStart(5, '0')}.ts`);
      if (fs.existsSync(segPath)) {
        try {
          const st = fs.statSync(segPath);
          if (st.size > 0) {
            downloadedFiles[i] = segPath;
            totalBytesDownloaded += st.size;
            completedSegments++;
            continue;
          }
        } catch (_) {}
      }
      pendingIndices.push(i);
    }

    if (completedSegments > 0 && onProgress) {
      const estTotalBytes = Math.round((totalBytesDownloaded / completedSegments) * segments.length);
      onProgress({
        downloadedBytes: totalBytesDownloaded,
        totalBytes: estTotalBytes,
        speedBps: 0,
        etaSeconds: 0,
        progressPct: (completedSegments / segments.length) * 100,
        segmentCount: completedSegments,
        totalSegments: segments.length
      });
    }

    const startTime = Date.now();
    let sessionBytes = 0;
    let completedNormally = false;

    try {
      for (let i = 0; i < pendingIndices.length; i += concurrency) {
        if (cancelCheck && cancelCheck()) {
          throw new Error(isPausedCheck() ? 'Paused' : 'Cancelled');
        }

        const batchIndices = pendingIndices.slice(i, i + concurrency);
        await Promise.all(batchIndices.map(async (segIdx) => {
          const segUrl = segments[segIdx];
          const segPath = path.join(tempDir, `seg_${String(segIdx).padStart(5, '0')}.ts`);
          const segTmpPath = `${segPath}.tmp`;
          const buf = await this.fetchSegmentWithRetry(segUrl, headers, cancelCheck);
          await fs.promises.writeFile(segTmpPath, buf);
          await fs.promises.rename(segTmpPath, segPath);
          downloadedFiles[segIdx] = segPath;
          totalBytesDownloaded += buf.length;
          sessionBytes += buf.length;
          completedSegments++;
        }));

        const elapsedSec = Math.max((Date.now() - startTime) / 1000, 0.1);
        const speed = Math.round(sessionBytes / elapsedSec);
        const estTotalBytes = completedSegments > 0
          ? Math.round((totalBytesDownloaded / completedSegments) * segments.length)
          : 0;
        const eta = speed > 0 && estTotalBytes > totalBytesDownloaded
          ? Math.round((estTotalBytes - totalBytesDownloaded) / speed)
          : 0;

        if (onProgress) {
          onProgress({
            downloadedBytes: totalBytesDownloaded,
            totalBytes: estTotalBytes,
            speedBps: speed,
            etaSeconds: eta,
            progressPct: (completedSegments / segments.length) * 100,
            segmentCount: completedSegments,
            totalSegments: segments.length
          });
        }
      }

      if (cancelCheck && cancelCheck()) {
        throw new Error(isPausedCheck() ? 'Paused' : 'Cancelled');
      }

      const orderedFiles = downloadedFiles.filter(Boolean);
      const concatList = orderedFiles.map(f => `file '${f.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`).join('\n');
      const listFile = path.join(tempDir, 'list.txt');
      await fs.promises.writeFile(listFile, concatList);

      const partDest = `${destPath}.part`;
      await new Promise((resolve, reject) => {
        const proc = spawn(this.ffmpegPath, [
          '-y',
          '-f', 'concat',
          '-safe', '0',
          '-i', listFile,
          '-c', 'copy',
          '-f', 'mp4',
          partDest
        ], { stdio: 'ignore' });

        let settled = false;
        let cancelled = false;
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
            try { if (fs.existsSync(partDest)) fs.unlinkSync(partDest); } catch (_) {}
            reject(new Error(isPausedCheck() ? 'Paused' : 'Cancelled'));
            return;
          }
          if (code === 0 && fs.existsSync(partDest) && fs.statSync(partDest).size > 0) {
            try {
              fs.renameSync(partDest, destPath);
              resolve();
            } catch (err) {
              if (err && err.code === 'EXDEV') {
                fs.copyFileSync(partDest, destPath);
                fs.unlinkSync(partDest);
                resolve();
              } else {
                reject(err);
              }
            }
          } else {
            try { if (fs.existsSync(partDest)) fs.unlinkSync(partDest); } catch (_) {}
            this.concatFallbackFiles(orderedFiles, destPath).then(resolve).catch(reject);
          }
        });
        proc.on('error', () => {
          clearInterval(stopWatcher);
          if (settled) return;
          settled = true;
          if (cancelled || (cancelCheck && cancelCheck())) {
            try { if (fs.existsSync(partDest)) fs.unlinkSync(partDest); } catch (_) {}
            reject(new Error(isPausedCheck() ? 'Paused' : 'Cancelled'));
            return;
          }
          try { if (fs.existsSync(partDest)) fs.unlinkSync(partDest); } catch (_) {}
          this.concatFallbackFiles(orderedFiles, destPath).then(resolve).catch(reject);
        });
      });

      completedNormally = true;
      return destPath;
    } finally {
      // Preserve downloaded segments when paused; only delete tempDir on completion or non-pause abort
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
