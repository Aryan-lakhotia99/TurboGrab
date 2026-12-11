const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawnHidden, execFileHidden } = require('./engineManager.cjs');
const urlRouter = require('./urlRouter.cjs');
const appPaths = require('./appPaths.cjs');

const TDL_NAMESPACE = 'turbograb';
const TDL_SAFE_FLAGS = [
  '--skip-same',
  '--continue',
  '--rewrite-ext',
  '--group',
  '-t',
  '8',
  '-l',
  '1',
  '--pool',
  '8',
  '--delay',
  '500ms',
  '--reconnect-timeout',
  '0',
  '--disable-progress-ps'
];
const UNAUTH_MESSAGE =
  "Telegram session not connected. Sign in from the Telegram tab to download Telegram links.";

function getTdlStorageDir() {
  return appPaths.getTdlStorageDir();
}

function getStorageArgs() {
  const storagePath = getTdlStorageDir().replace(/\\/g, '/');
  return ['--storage', `type=bolt,path=${storagePath}`, '-n', TDL_NAMESPACE];
}

function getJobsBaseDir() {
  return appPaths.getJobsDir();
}

function parseByteUnit(numStr, unit) {
  const n = parseFloat(numStr);
  if (!Number.isFinite(n) || n < 0) return 0;
  const u = (unit || '').toUpperCase();
  if (u.startsWith('G')) return Math.round(n * 1024 * 1024 * 1024);
  if (u.startsWith('M')) return Math.round(n * 1024 * 1024);
  if (u.startsWith('K')) return Math.round(n * 1024);
  return Math.round(n);
}

/**
 * Extract FloodWait backoff duration (seconds) from tdl stderr/stdout.
 * Returns null if line does not contain a FloodWait / rate-limit wait directive.
 */
function parseFloodWaitSeconds(text) {
  if (typeof text !== 'string' || !text) return null;
  const m1 = text.match(/FLOOD_WAIT[_\s:]*(\d+)/i);
  if (m1) return Math.max(1, parseInt(m1[1], 10));

  const m2 = text.match(/FloodWait[^\d]*(\d+)\s*(?:s|sec|seconds?)?/i);
  if (m2) return Math.max(1, parseInt(m2[1], 10));

  const m3 = text.match(/(?:wait|retry\s+after|too\s+many\s+requests)[^\d]{0,20}(\d+)\s*(?:s|sec|seconds?)/i);
  if (m3) return Math.max(1, parseInt(m3[1], 10));

  return null;
}

/**
 * Parse tdl download stdout/stderr progress lines into standard TurboGrab fields.
 * Supports patterns like:
 *   `video.mp4  45.2%  [====>  ]  12.4 MiB / 27.4 MiB  3.2 MiB/s  ETA 5s`
 *   `[3/12] Downloading lecture_03.mp4 (42%) 1.8 MB/s`
 */
function parseTdlOutputLine(line) {
  if (typeof line !== 'string') return null;
  const trimmed = line
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '')
    .trim();
  if (!trimmed) return null;

  const batchMatch = trimmed.match(/\[(\d+)\s*\/\s*(\d+)\]/);
  const batchCurrent = batchMatch ? parseInt(batchMatch[1], 10) : null;
  const batchTotal = batchMatch ? parseInt(batchMatch[2], 10) : null;

  const pctMatch = trimmed.match(/(\d+(?:\.\d+)?)%/);
  const isDoneLine = /\bdone!\s*\[/i.test(trimmed);
  const sizePairMatch = trimmed.match(/([\d.]+)\s*([KMG]?i?B)\s*\/\s*([\d.]+)\s*([KMG]?i?B)/i);
  // tdl v0.20.x bracket format: `[21.00 MB in 14.092s; ~ETA: 23m15s; 1.49 MB/s]` or `done! [3.65 KB in 423ms; 7.30 KB/s]`
  const bracketDownloadedMatch = trimmed.match(/\[([\d.]+)\s*([KMG]?i?B)\s+in\b/i);
  const speedMatch = trimmed.match(/([\d.]+)\s*([KMG]?i?B)\/s/i);
  const etaMatch = trimmed.match(/~?ETA[:\s]*(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?/i);

  if (!pctMatch && !sizePairMatch && !bracketDownloadedMatch && !speedMatch && !batchMatch && !isDoneLine) {
    return null;
  }

  let downloadedBytes = sizePairMatch
    ? parseByteUnit(sizePairMatch[1], sizePairMatch[2])
    : bracketDownloadedMatch
    ? parseByteUnit(bracketDownloadedMatch[1], bracketDownloadedMatch[2])
    : 0;
  let totalBytes = sizePairMatch ? parseByteUnit(sizePairMatch[3], sizePairMatch[4]) : 0;
  const pct = isDoneLine
    ? 100
    : pctMatch
    ? Math.min(100, Math.max(0, parseFloat(pctMatch[1]) || 0))
    : null;

  if (downloadedBytes === 0 && totalBytes > 0 && pct !== null) {
    downloadedBytes = Math.round((pct / 100) * totalBytes);
  } else if (totalBytes === 0 && downloadedBytes > 0 && pct !== null && pct > 0) {
    totalBytes = Math.round(downloadedBytes / (pct / 100));
  }

  const speedBps = speedMatch ? parseByteUnit(speedMatch[1], speedMatch[2]) : 0;
  let etaSeconds = 0;
  if (etaMatch && (etaMatch[1] || etaMatch[2] || etaMatch[3])) {
    etaSeconds =
      (parseInt(etaMatch[1] || '0', 10) * 3600) +
      (parseInt(etaMatch[2] || '0', 10) * 60) +
      parseInt(etaMatch[3] || '0', 10);
  } else if (speedBps > 0 && totalBytes > downloadedBytes) {
    etaSeconds = Math.round((totalBytes - downloadedBytes) / speedBps);
  }

  // Extract current filename if present after any leading [i/N] batch prefix
  let currentFile = '';
  const withoutBatch = trimmed.replace(/^\s*\[\d+\s*\/\s*\d+\]\s*/, '');
  const fileMatch = withoutBatch.match(/([\w.()[\]-]+(?:\s+[\w.()[\]-]+)*\.(?:mp4|mkv|webm|mov|avi|zip|rar|7z|pdf|mp3|m4a|png|jpg|bin))/i);
  if (fileMatch) {
    currentFile = fileMatch[1].trim();
  }

  return {
    pct,
    isDoneLine,
    downloadedBytes,
    totalBytes,
    speedBps,
    etaSeconds,
    batchCurrent,
    batchTotal,
    currentFile
  };
}

function classifyExportMessage(msg) {
  const type = String(msg.type || '').toLowerCase();
  const mime = String(msg.mime || msg.raw?.media?.document?.mime_type || '').toLowerCase();
  const file = String(msg.file || '').toLowerCase();

  // Animated Telegram stickers (sticker.webm / .tgs) should not be treated as course/channel videos
  const baseName = path.basename(file);
  if (type === 'sticker' || baseName === 'sticker.webm' || baseName.endsWith('.tgs')) {
    return 'photo';
  }

  const isVideo =
    type === 'video' ||
    mime.startsWith('video/') ||
    /\.(mp4|mkv|webm|mov|avi|m4v|ts|flv)$/i.test(file);
  if (isVideo) return 'video';

  const isPhotoOrSticker =
    type === 'photo' ||
    mime.startsWith('image/') ||
    /\.(jpg|jpeg|png|webp|gif|bmp|tgs)$/i.test(file);
  if (isPhotoOrSticker) return 'photo';

  const isAudio =
    type === 'audio' ||
    type === 'voice' ||
    mime.startsWith('audio/') ||
    /\.(mp3|m4a|ogg|opus|flac|wav|aac)$/i.test(file);
  if (isAudio) return 'audio';

  return 'document';
}

/**
 * Validate, filter, and ascending-sort tdl chat export JSON before handing it to `tdl dl`.
 * Protects against truncated exports or empty non-media records and ensures series order (oldest -> newest).
 */
function validateAndSanitizeExportJson(exportPath, options = {}) {
  const mediaFilter = options.mediaFilter || 'all';
  const sortOrder = options.sortOrder || 'asc';

  if (!fs.existsSync(exportPath)) {
    throw new Error('Telegram export JSON file was not created');
  }
  const raw = fs.readFileSync(exportPath, 'utf8').trim();
  if (!raw) {
    throw new Error('Telegram export JSON is empty');
  }

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new Error(`Invalid Telegram export JSON: ${err.message}`);
  }

  const isArrayRoot = Array.isArray(parsed);
  const rawMessages = isArrayRoot ? parsed : (parsed && Array.isArray(parsed.messages) ? parsed.messages : null);
  if (!rawMessages) {
    throw new Error('Telegram export JSON is missing messages list');
  }

  let validMessages = rawMessages.filter((msg) => {
    if (!msg || typeof msg !== 'object') return false;
    const hasId = Number.isFinite(Number(msg.id)) && Number(msg.id) > 0;
    const hasFile = Boolean(msg.file || (msg.raw && msg.raw.media));
    if (!hasId || !hasFile) return false;

    if (mediaFilter === 'videos') {
      return classifyExportMessage(msg) === 'video';
    }
    if (mediaFilter === 'documents') {
      return classifyExportMessage(msg) === 'document';
    }
    return true;
  });

  if (validMessages.length === 0) {
    throw new Error(
      mediaFilter === 'videos'
        ? 'No downloadable videos found in Telegram target'
        : mediaFilter === 'documents'
        ? 'No downloadable documents found in Telegram target'
        : 'No downloadable media entries found in Telegram target'
    );
  }

  if (sortOrder === 'asc') {
    validMessages = [...validMessages].sort((a, b) => Number(a.id) - Number(b.id));
  }

  const normalized = isArrayRoot ? validMessages : { ...parsed, messages: validMessages };
  fs.writeFileSync(exportPath, JSON.stringify(normalized, null, 2), 'utf8');
  return validMessages.length;
}

function cleanupOrphanedTmpFiles(dirs) {
  for (const dir of dirs) {
    if (!dir || !fs.existsSync(dir)) continue;
    try {
      const entries = fs.readdirSync(dir, { withFileTypes: true });
      for (const entry of entries) {
        const full = path.join(dir, entry.name);
        if (entry.isFile() && entry.name.toLowerCase().endsWith('.tmp')) {
          try { fs.unlinkSync(full); } catch (_) {}
        }
      }
    } catch (_) {}
  }
}

function parseTelegramTarget(rawUrl) {
  const trimmed = String(rawUrl || '').trim();
  try {
    const parsed = new URL(trimmed);
    const parts = parsed.pathname.split('/').filter(Boolean);
    // Forms: t.me/<channel>/<msgId> | t.me/c/<chatId>/<msgId> | t.me/<channel>
    if (parts[0] === 'c' && parts.length >= 2) {
      return {
        chat: parts[1],
        messageId: parts[2] && /^\d+$/.test(parts[2]) ? parts[2] : null,
        url: trimmed
      };
    }
    if (parts.length >= 1) {
      return {
        chat: parts[0],
        messageId: parts[1] && /^\d+$/.test(parts[1]) ? parts[1] : null,
        url: trimmed
      };
    }
  } catch (_) {}
  return { chat: null, messageId: null, url: trimmed };
}

function killWithEscalation(proc) {
  if (!proc || proc.killed) return;
  try { proc.kill('SIGTERM'); } catch (_) {}
  const t = setTimeout(() => {
    try { if (!proc.killed) proc.kill('SIGKILL'); } catch (_) {}
  }, 1500);
  if (typeof t.unref === 'function') t.unref();
}

async function abortableSleep(ms, abortCtrl) {
  if (abortCtrl && abortCtrl.signal.aborted) {
    throw new Error('Paused');
  }
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      if (abortCtrl) abortCtrl.signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error('Paused'));
    };
    if (abortCtrl) abortCtrl.signal.addEventListener('abort', onAbort, { once: true });
  });
}

class TdlWorkerQueue {
  constructor() {
    this.maxConcurrent = 1; // Strict Rule 4: isolated single-concurrency Telegram queue
    this.runningCount = 0;
    this.pendingQueue = [];
    this.boltChain = Promise.resolve();
    this.cachedAuthStatus = null;
    this.cachedAuthAt = 0;
    this.cachedChats = null;
  }

  runWithBoltLock(fn) {
    const run = this.boltChain.then(() => fn());
    this.boltChain = run.catch(() => {});
    return run;
  }

  invalidateAuthCache() {
    this.cachedAuthStatus = null;
    this.cachedAuthAt = 0;
    this.cachedChats = null;
  }

  hasStorageData() {
    const dir = getTdlStorageDir();
    try {
      if (!fs.existsSync(dir)) return false;
      const entries = fs.readdirSync(dir);
      return entries.length > 0;
    } catch (_) {
      return false;
    }
  }

  async checkAuthStatus(engineManager) {
    const tdlPath = await engineManager.resolveBinary('tdl');
    if (!tdlPath) {
      return {
        engineInstalled: false,
        engineVersion: null,
        authState: 'unauthenticated',
        connected: false,
        installed: false,
        chatCount: 0,
        namespace: TDL_NAMESPACE,
        lastError: UNAUTH_MESSAGE,
        error: UNAUTH_MESSAGE
      };
    }

    let engineVersion = null;
    try {
      engineVersion = await engineManager.getLocalBinaryVersion('tdl', tdlPath);
    } catch (_) {}

    if (!this.hasStorageData()) {
      this.invalidateAuthCache();
      return {
        engineInstalled: true,
        engineVersion,
        authState: 'unauthenticated',
        connected: false,
        installed: true,
        chatCount: 0,
        namespace: TDL_NAMESPACE,
        lastError: null,
        error: UNAUTH_MESSAGE
      };
    }

    // Never spawn an overlapping BoltDB `chat ls` process while another Telegram download or probe holds tdl_storage,
    // and reuse a recent verified session result within 30s to keep UI checks instant.
    if (this.runningCount > 0 || (this.cachedAuthStatus && (Date.now() - this.cachedAuthAt) < 30000)) {
      return {
        engineInstalled: true,
        engineVersion,
        authState: 'authenticated',
        connected: true,
        installed: true,
        chatCount: (this.cachedAuthStatus && this.cachedAuthStatus.chatCount) || (Array.isArray(this.cachedChats) ? this.cachedChats.length : 0),
        namespace: TDL_NAMESPACE,
        lastError: null
      };
    }

    try {
      const { stdout } = await this.runWithBoltLock(() =>
        execFileHidden(
          tdlPath,
          [...getStorageArgs(), 'chat', 'ls', '-o', 'json'],
          { timeout: 45000 }
        )
      );
      let chats = [];
      try {
        const parsed = JSON.parse(String(stdout || '[]'));
        if (Array.isArray(parsed)) chats = parsed;
      } catch (_) {}
      const result = {
        engineInstalled: true,
        engineVersion,
        authState: 'authenticated',
        connected: true,
        installed: true,
        chatCount: chats.length,
        namespace: TDL_NAMESPACE,
        lastError: null
      };
      this.cachedAuthStatus = result;
      this.cachedAuthAt = Date.now();
      return result;
    } catch (err) {
      const msg = String(err?.stderr || err?.stdout || err?.message || UNAUTH_MESSAGE).trim();
      const lower = msg.toLowerCase();
      if (lower.includes('not authorized') || lower.includes('please login first')) {
        this.invalidateAuthCache();
        return {
          engineInstalled: true,
          engineVersion,
          authState: 'unauthenticated',
          connected: false,
          installed: true,
          chatCount: 0,
          namespace: TDL_NAMESPACE,
          lastError: 'Telegram sign-in did not complete (if your account uses 2FA Cloud Password, enter it when prompted or retry login).',
          error: UNAUTH_MESSAGE
        };
      }
      const isExpired = lower.includes('expired') || lower.includes('revoked') || lower.includes('auth_key');
      if (isExpired) {
        this.invalidateAuthCache();
        return {
          engineInstalled: true,
          engineVersion,
          authState: 'expired',
          connected: false,
          installed: true,
          chatCount: 0,
          namespace: TDL_NAMESPACE,
          lastError: msg,
          error: msg
        };
      }
      // Large accounts paginate many dialogs or collide temporarily on Windows BoltDB file locking while already signed in
      const isTransientLockOrTimeout = Boolean(
        err?.killed ||
        err?.signal === 'SIGTERM' ||
        err?.code === 'ETIMEDOUT' ||
        lower.includes('used by another process') ||
        lower.includes('timeout')
      );
      if (isTransientLockOrTimeout && this.hasStorageData()) {
        const fallback = {
          engineInstalled: true,
          engineVersion,
          authState: 'authenticated',
          connected: true,
          installed: true,
          chatCount: Array.isArray(this.cachedChats) ? this.cachedChats.length : 0,
          namespace: TDL_NAMESPACE,
          lastError: null
        };
        this.cachedAuthStatus = fallback;
        this.cachedAuthAt = Date.now();
        return fallback;
      }
      return {
        engineInstalled: true,
        engineVersion,
        authState: 'unauthenticated',
        connected: false,
        installed: true,
        chatCount: 0,
        namespace: TDL_NAMESPACE,
        lastError: msg,
        error: msg
      };
    }
  }

  async listChats(engineManager) {
    if (this.runningCount > 0 && Array.isArray(this.cachedChats) && this.cachedChats.length > 0) {
      return this.cachedChats;
    }
    const tdlPath = await engineManager.ensureEngine('tdl');
    const { stdout } = await this.runWithBoltLock(() =>
      execFileHidden(
        tdlPath,
        [...getStorageArgs(), 'chat', 'ls', '-o', 'json'],
        { timeout: 90000 }
      )
    );
    const parsed = JSON.parse(String(stdout || '[]'));
    const list = Array.isArray(parsed) ? parsed : [];
    const mapped = list.map((c) => ({
      id: String(c.id ?? c.ID ?? ''),
      visible_name: String(c.visible_name || c.title || c.username || c.id || 'Unnamed Chat'),
      username: c.username ? String(c.username) : null,
      type: String(c.type || 'channel').toLowerCase(),
      topics: Array.isArray(c.topics) ? c.topics : []
    }));
    this.cachedChats = mapped;
    this.cachedAuthStatus = {
      engineInstalled: true,
      engineVersion: this.cachedAuthStatus?.engineVersion || null,
      authState: 'authenticated',
      connected: true,
      installed: true,
      chatCount: mapped.length,
      namespace: TDL_NAMESPACE,
      lastError: null
    };
    this.cachedAuthAt = Date.now();
    return mapped;
  }

  async startQrLogin(engineManager) {
    const tdlPath = await engineManager.ensureEngine('tdl');
    return {
      started: false,
      namespace: TDL_NAMESPACE,
      binaryPath: tdlPath,
      command: `"${tdlPath}" ${getStorageArgs().join(' ')} login -T qr`
    };
  }

  async logout(_engineManager) {
    this.invalidateAuthCache();
    const storageDir = getTdlStorageDir();
    if (fs.existsSync(storageDir)) {
      fs.rmSync(storageDir, { recursive: true, force: true });
    }
    return { loggedOut: true, authState: 'unauthenticated', namespace: TDL_NAMESPACE };
  }

  async enqueueAndRun(jobArgs) {
    if (this.runningCount >= this.maxConcurrent) {
      await new Promise((resolve, reject) => {
        const entry = { resolve, reject };
        const onAbort = () => {
          const idx = this.pendingQueue.indexOf(entry);
          if (idx !== -1) this.pendingQueue.splice(idx, 1);
          reject(new Error('Paused'));
        };
        if (jobArgs.abortCtrl.signal.aborted) {
          reject(new Error('Paused'));
          return;
        }
        jobArgs.abortCtrl.signal.addEventListener('abort', onAbort, { once: true });
        entry.cleanupAbort = () => jobArgs.abortCtrl.signal.removeEventListener('abort', onAbort);
        this.pendingQueue.push(entry);
      });
    }

    this.runningCount++;
    try {
      return await this.executeTelegramJob(jobArgs);
    } finally {
      this.runningCount = Math.max(0, this.runningCount - 1);
      const next = this.pendingQueue.shift();
      if (next) {
        if (next.cleanupAbort) next.cleanupAbort();
        next.resolve();
      }
    }
  }

  async executeTelegramJob({ url, item, abortCtrl, engineManager, isJsonExport }) {
    engineManager.beginJob('tdl');
    const safeJobId = String(item.id).replace(/[^a-zA-Z0-9_-]/g, '_');
    const jobDir = path.join(getJobsBaseDir(), safeJobId);
    const outDir = item.destination_folder
      ? path.resolve(item.destination_folder)
      : path.dirname(item.destination_path);

    try {
      const parsedTarget = urlRouter.parseTelegramInput(url);
      if (parsedTarget.isInvite) {
        const err = new Error(urlRouter.INVITE_ERROR_MESSAGE);
        err.isFatal = true;
        throw err;
      }

      const tdlPath = await engineManager.ensureEngine('tdl');
      if (abortCtrl.signal.aborted) throw new Error('Paused');

      // Instant local session check before running tdl (tdl itself verifies auth on DC in ~1.5s without blocking 15s on chat ls)
      if (!this.hasStorageData()) {
        const err = new Error(UNAUTH_MESSAGE);
        err.isFatal = true;
        throw err;
      }

      if (!fs.existsSync(jobDir)) fs.mkdirSync(jobDir, { recursive: true });
      if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });
      // Preserve partial .tmp files inside outDir so --continue can resume interrupted transfers
      cleanupOrphanedTmpFiles([jobDir]);

      const tgOpts = item.telegram_opts || {};
      const takeoutFlag = tgOpts.takeout ? ['--takeout'] : [];
      const storageArgs = getStorageArgs();

      let completedBatchBytes = 0;
      let lastFileDoneMark = '';
      const progressCb = (line) => {
        const parsed = parseTdlOutputLine(line);
        if (!parsed) return;
        if (parsed.isDoneLine && parsed.downloadedBytes > 0) {
          const doneKey = `${parsed.currentFile}|${parsed.downloadedBytes}|${parsed.batchCurrent || 0}`;
          if (doneKey !== lastFileDoneMark) {
            lastFileDoneMark = doneKey;
            completedBatchBytes += parsed.downloadedBytes;
          }
          item.downloaded_bytes = Math.max(item.downloaded_bytes || 0, completedBatchBytes);
          item.total_bytes = Math.max(item.total_bytes || 0, item.downloaded_bytes);
        } else {
          if (parsed.downloadedBytes > 0) {
            item.downloaded_bytes = completedBatchBytes + parsed.downloadedBytes;
          }
          if (parsed.totalBytes > 0) {
            item.total_bytes = Math.max(item.total_bytes || 0, completedBatchBytes + parsed.totalBytes);
          }
        }
        if (parsed.speedBps > 0) item.speed_bps = parsed.speedBps;
        if (parsed.etaSeconds > 0) {
          item.eta_seconds = parsed.etaSeconds;
        } else if (item.speed_bps > 0 && item.total_bytes > item.downloaded_bytes) {
          item.eta_seconds = Math.round((item.total_bytes - item.downloaded_bytes) / item.speed_bps);
        }
        if (parsed.currentFile) {
          item.filename = parsed.batchTotal
            ? `[${parsed.batchCurrent}/${parsed.batchTotal}] ${parsed.currentFile}`
            : parsed.currentFile;
        }
        if (Array.isArray(item.segments) && item.segments.length > 0 && parsed.pct !== null) {
          const doneCount = Math.floor((parsed.pct / 100) * item.segments.length);
          item.segments.forEach((seg, idx) => { seg.is_completed = idx < doneCount; });
        }
      };

      // Wait for any in-flight BoltDB storage read (`chat ls`) before launching `tdl dl` / `chat export`
      await this.runWithBoltLock(() => Promise.resolve());

      // Smart Execution Path 1: Single Post / Album URL -> `tdl dl -u <url> --group`
      const isBatchWithRange = Boolean(tgOpts.rangeFrom || tgOpts.rangeTo || tgOpts.latestLimit || tgOpts.topicId || tgOpts.chatId);
      if (parsedTarget.isSinglePost && !isJsonExport && !isBatchWithRange) {
        const dlArgs = [
          ...storageArgs,
          'dl',
          '-u',
          parsedTarget.normalizedUrl,
          '-d',
          outDir,
          ...takeoutFlag,
          ...TDL_SAFE_FLAGS
        ];
        try {
          await this.runTdlCommandWithFloodWait(tdlPath, dlArgs, abortCtrl, item, progressCb);
          let totalOnDisk = 0;
          for (const ent of fs.readdirSync(outDir, { withFileTypes: true })) {
            if (ent.isFile() && !ent.name.endsWith('.tmp') && (!parsedTarget.messageId || ent.name.includes(`_${parsedTarget.messageId}_`))) {
              totalOnDisk += fs.statSync(path.join(outDir, ent.name)).size;
            }
          }
          if (totalOnDisk > 0) {
            item.downloaded_bytes = Math.max(item.downloaded_bytes || 0, totalOnDisk);
            item.total_bytes = Math.max(item.total_bytes || 0, item.downloaded_bytes);
            return outDir;
          }
          // If t.me/c/<chatId>/<id> produced 0 bytes, it may be a Forum Topic link (e.g. t.me/c/2504334675/49) — fall through to topic export
          if (parsedTarget.topicId || !parsedTarget.chat || !parsedTarget.messageId) {
            return outDir;
          }
        } catch (singleErr) {
          if (abortCtrl.signal.aborted || singleErr.message === 'Paused' || parsedTarget.topicId || !parsedTarget.chat || !parsedTarget.messageId) {
            throw singleErr;
          }
        }
      }

      // Smart Execution Path 2: Full Channel / Batch / Topic Export -> Filter + Ascending Sort -> `tdl dl -f`
      let exportJsonPath = isJsonExport ? url.trim() : path.join(jobDir, 'export.json');

      if (!isJsonExport) {
        const targetChat = tgOpts.chatId || parsedTarget.chat;
        const exportArgs = [...storageArgs, 'chat', 'export', '-o', exportJsonPath];
        if (targetChat) {
          exportArgs.push('-c', String(targetChat));
        }
        const inferredTopicId = tgOpts.topicId || parsedTarget.topicId || (parsedTarget.isSinglePost && parsedTarget.messageId ? parsedTarget.messageId : null);
        if (tgOpts.topicId || parsedTarget.topicId) {
          exportArgs.push('--topic', String(tgOpts.topicId || parsedTarget.topicId));
        }
        if (tgOpts.rangeFrom && tgOpts.rangeTo) {
          exportArgs.push('-T', 'id', '-i', `${tgOpts.rangeFrom},${tgOpts.rangeTo}`);
        } else if (Number(tgOpts.latestLimit) > 0) {
          exportArgs.push('-T', 'last', '-i', String(Math.round(Number(tgOpts.latestLimit))));
        } else if (parsedTarget.messageId && !tgOpts.topicId && !parsedTarget.topicId) {
          // Topic link fallback (`t.me/c/<chatId>/<topicId>`) after single-post yielded no media
          exportArgs.push('--topic', String(inferredTopicId));
        } else if (parsedTarget.messageId) {
          exportArgs.push('-T', 'id', '-i', `${parsedTarget.messageId},${parsedTarget.messageId}`);
        }

        await this.runTdlCommandWithFloodWait(tdlPath, exportArgs, abortCtrl, item, () => {});
      } else {
        const copyTarget = path.join(jobDir, 'export.json');
        fs.copyFileSync(exportJsonPath, copyTarget);
        exportJsonPath = copyTarget;
      }

      let mediaFilter = tgOpts.filter || (isJsonExport ? 'all' : 'videos');
      let mediaCount = 0;
      try {
        mediaCount = validateAndSanitizeExportJson(exportJsonPath, { mediaFilter, sortOrder: 'asc' });
      } catch (filterErr) {
        // Fallback: if user targeted a single post or mixed group with default Videos Only and it holds docs/photos, export All Media
        if (mediaFilter !== 'all' && !tgOpts.strictFilter && /No downloadable (videos|documents) found/i.test(filterErr.message || '')) {
          mediaCount = validateAndSanitizeExportJson(exportJsonPath, { mediaFilter: 'all', sortOrder: 'asc' });
        } else {
          throw filterErr;
        }
      }
      const baseDisplayName = String(item.filename || '')
        .replace(/_telegram$/i, '')
        .replace(/(?:\s*\(\d+\s+media\))+$/i, '')
        .trim();
      item.filename = baseDisplayName
        ? `${baseDisplayName} (${mediaCount} media)`
        : `Telegram_${safeJobId} (${mediaCount} media)`;

      const dlArgs = [
        ...storageArgs,
        'dl',
        '-f',
        exportJsonPath,
        '-d',
        outDir,
        '--template',
        '{{ printf "%06d" .MessageID }}_{{ filenamify .FileName }}',
        ...takeoutFlag,
        ...TDL_SAFE_FLAGS
      ];
      await this.runTdlCommandWithFloodWait(tdlPath, dlArgs, abortCtrl, item, progressCb);

      try {
        let dirTotal = 0;
        for (const ent of fs.readdirSync(outDir, { withFileTypes: true })) {
          if (ent.isFile() && !ent.name.endsWith('.tmp')) {
            dirTotal += fs.statSync(path.join(outDir, ent.name)).size;
          }
        }
        if (dirTotal > 0) {
          item.downloaded_bytes = Math.max(item.downloaded_bytes || 0, dirTotal);
          item.total_bytes = Math.max(item.total_bytes || 0, item.downloaded_bytes);
        }
      } catch (_) {}

      return outDir;
    } catch (err) {
      if (item.status === 'cancelled') {
        cleanupOrphanedTmpFiles([jobDir, outDir]);
      } else if (abortCtrl.signal.aborted || err.message === 'Paused') {
        cleanupOrphanedTmpFiles([jobDir]);
      }
      throw err;
    } finally {
      engineManager.endJob('tdl');
    }
  }

  async cleanupStaleTurboGrabTdlLocks() {
    if (process.platform !== 'win32') return;
    try {
      const storageMarker = getTdlStorageDir().replace(/\\/g, '/').toLowerCase();
      await execFileHidden(
        'powershell',
        [
          '-NoProfile',
          '-Command',
          `Get-CimInstance Win32_Process -Filter "Name='tdl.exe'" | Where-Object { $_.CommandLine -and $_.CommandLine.Replace('\\','/').ToLower().Contains('${storageMarker}') } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`
        ],
        { timeout: 5000 }
      );
    } catch (_) {}
  }

  async runTdlCommandWithFloodWait(tdlPath, args, abortCtrl, item, onLine) {
    const isDownloadCmd = Array.isArray(args) && args.includes('dl');
    const STALL_TIMEOUT_MS = isDownloadCmd ? 90000 : 120000;
    const maxRetries = 6;

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      let floodWaitSec = null;
      let stderrTail = '';
      let stalledOut = false;

      try {
        await new Promise((resolve, reject) => {
          const proc = spawnHidden(tdlPath, args, { stdio: ['ignore', 'pipe', 'pipe'] });
          let settled = false;
          let lastByteSeen = -1;
          let lastActivityAt = Date.now();

          const watchdog = setInterval(() => {
            if (settled || floodWaitSec !== null) return;
            if (Date.now() - lastActivityAt > STALL_TIMEOUT_MS) {
              stalledOut = true;
              clearInterval(watchdog);
              killWithEscalation(proc);
              if (!settled) {
                settled = true;
                reject(new Error('TDL_STALLED_TIMEOUT'));
              }
            }
          }, 5000);
          if (typeof watchdog.unref === 'function') watchdog.unref();

          const cleanupAll = () => {
            clearInterval(watchdog);
            abortCtrl.signal.removeEventListener('abort', onAbort);
          };

          const onAbort = () => {
            cleanupAll();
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

          let outputTail = '';
          const appendOutput = (text) => {
            if (outputTail.length < 6144) outputTail += text;
            else outputTail = outputTail.slice(-4096) + text;
          };

          const inspectChunk = (chunk) => {
            const text = chunk.toString();
            appendOutput(text);
            const lines = text.split(/\r?\n|\r/);
            for (const line of lines) {
              const fw = parseFloodWaitSeconds(line);
              if (fw !== null) {
                floodWaitSec = fw;
                lastActivityAt = Date.now();
              }
              const parsed = parseTdlOutputLine(line);
              if (parsed) {
                if (parsed.isDoneLine || parsed.downloadedBytes > lastByteSeen) {
                  lastByteSeen = parsed.downloadedBytes;
                  lastActivityAt = Date.now();
                } else if (!isDownloadCmd) {
                  lastActivityAt = Date.now();
                }
              } else if (!isDownloadCmd && line.trim()) {
                lastActivityAt = Date.now();
              }
              onLine(line);
            }
          };

          proc.stdout.on('data', inspectChunk);
          proc.stderr.on('data', (chunk) => {
            const text = chunk.toString();
            if (stderrTail.length < 4096) stderrTail += text;
            inspectChunk(chunk);
          });

          proc.on('error', (err) => {
            cleanupAll();
            if (!settled) {
              settled = true;
              reject(err);
            }
          });

          proc.on('close', (code) => {
            cleanupAll();
            if (settled) return;
            settled = true;
            if (code === 0) resolve();
            else reject(new Error(stderrTail.trim() || outputTail.trim() || `tdl exited with code ${code}`));
          });
        });
        return;
      } catch (err) {
        if (err.message === 'Paused' || abortCtrl.signal.aborted) throw err;

        const lower = String(err.message || '').toLowerCase();
        if (/\b(not authorized|please login first|auth_key_unregistered|auth_key_invalid|session_revoked|session_expired|user_deactivated)\b/i.test(lower)) {
          this.invalidateAuthCache();
          const authErr = new Error(UNAUTH_MESSAGE);
          authErr.isFatal = true;
          throw authErr;
        }

        if (lower.includes('used by another process') && attempt < maxRetries) {
          console.warn('[TurboGrab tdl] Detected stale BoltDB lock; releasing orphaned tdl process and retrying...');
          await this.cleanupStaleTurboGrabTdlLocks();
          await abortableSleep(1200, abortCtrl);
          continue;
        }

        if ((stalledOut || lower.includes('tdl_stalled_timeout') || lower.includes('eof') || lower.includes('connection reset')) && attempt < maxRetries) {
          console.warn(`[TurboGrab tdl] Transfer stalled or socket reset (attempt ${attempt + 1}/${maxRetries}); auto-resuming via --continue...`);
          item.speed_bps = 0;
          await abortableSleep(2000, abortCtrl);
          continue;
        }

        if (floodWaitSec !== null && attempt < maxRetries) {
          const waitSec = floodWaitSec + 2;
          console.warn(`[TurboGrab tdl] FloodWait ${floodWaitSec}s detected; backing off ${waitSec}s before retry.`);
          item.speed_bps = 0;
          item.eta_seconds = waitSec;
          await abortableSleep(waitSec * 1000, abortCtrl);
          continue;
        }

        throw err;
      }
    }
  }
}

const tdlWorkerQueue = new TdlWorkerQueue();

module.exports = {
  TDL_NAMESPACE,
  TDL_SAFE_FLAGS,
  UNAUTH_MESSAGE,
  getTdlStorageDir,
  getStorageArgs,
  TdlWorkerQueue,
  tdlWorkerQueue,
  parseFloodWaitSeconds,
  parseTdlOutputLine,
  classifyExportMessage,
  validateAndSanitizeExportJson,
  cleanupOrphanedTmpFiles,
  parseTelegramTarget
};
