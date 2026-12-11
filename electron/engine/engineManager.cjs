const fs = require('fs');
const path = require('path');
const os = require('os');
const zlib = require('zlib');
const { spawn, execFile } = require('child_process');
const { pipeline } = require('stream/promises');
const { Readable } = require('stream');
const appPaths = require('./appPaths.cjs');

const TWELVE_HOURS_MS = 12 * 60 * 60 * 1000;
const THIRTY_MINUTES_MS = 30 * 60 * 1000;
const INITIAL_UPDATE_DELAY_MS = 5000;
const CONNECTIVITY_TIMEOUT_MS = 3000;

function getDefaultEnginesDir() {
  return appPaths.getEnginesDir();
}

function binaryName(base) {
  return process.platform === 'win32' ? `${base}.exe` : base;
}

/**
 * Spawn helper enforcing Windows console suppression (`windowsHide: true`, zero flashing CMD windows).
 */
function spawnHidden(command, args = [], options = {}) {
  return spawn(command, args, {
    ...options,
    windowsHide: true
  });
}

function execFileHidden(command, args = [], options = {}) {
  return new Promise((resolve, reject) => {
    execFile(
      command,
      args,
      { ...options, windowsHide: true },
      (error, stdout, stderr) => {
        if (error) {
          error.stdout = stdout;
          error.stderr = stderr;
          reject(error);
          return;
        }
        resolve({ stdout: stdout || '', stderr: stderr || '' });
      }
    );
  });
}

/**
 * Zero-dependency ZIP single-file extractor using `node:zlib` (no flashing PowerShell/shell).
 * Scans the ZIP End of Central Directory & Central Directory headers to extract `targetBasename`.
 */
function extractBinaryFromZipBuffer(zipBuf, targetBasename) {
  if (!Buffer.isBuffer(zipBuf) || zipBuf.length < 22) {
    throw new Error('Invalid ZIP buffer');
  }

  const wanted = targetBasename.toLowerCase();
  // Locate End of Central Directory signature 0x06054b50
  let eocdOffset = -1;
  const searchStart = Math.max(0, zipBuf.length - 65557);
  for (let i = zipBuf.length - 22; i >= searchStart; i--) {
    if (zipBuf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) {
    throw new Error('ZIP EOCD record not found');
  }

  const cdOffset = zipBuf.readUInt32LE(eocdOffset + 16);
  const totalEntries = zipBuf.readUInt16LE(eocdOffset + 10);
  let pos = cdOffset;

  for (let idx = 0; idx < totalEntries && pos + 46 <= zipBuf.length; idx++) {
    const sig = zipBuf.readUInt32LE(pos);
    if (sig !== 0x02014b50) break;

    const method = zipBuf.readUInt16LE(pos + 10);
    const compSize = zipBuf.readUInt32LE(pos + 20);
    const nameLen = zipBuf.readUInt16LE(pos + 28);
    const extraLen = zipBuf.readUInt16LE(pos + 30);
    const commentLen = zipBuf.readUInt16LE(pos + 32);
    const localHeaderOffset = zipBuf.readUInt32LE(pos + 42);

    const entryName = zipBuf.subarray(pos + 46, pos + 46 + nameLen).toString('utf8');
    pos += 46 + nameLen + extraLen + commentLen;

    const entryBase = path.posix.basename(entryName.replace(/\\/g, '/')).toLowerCase();
    if (entryBase !== wanted) continue;

    if (localHeaderOffset + 30 > zipBuf.length || zipBuf.readUInt32LE(localHeaderOffset) !== 0x04034b50) {
      throw new Error(`Invalid local header for ${entryName}`);
    }
    const lhNameLen = zipBuf.readUInt16LE(localHeaderOffset + 26);
    const lhExtraLen = zipBuf.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + lhNameLen + lhExtraLen;
    const compData = zipBuf.subarray(dataStart, dataStart + compSize);

    if (method === 0) return Buffer.from(compData);
    if (method === 8) return zlib.inflateRawSync(compData);
    throw new Error(`Unsupported ZIP compression method (${method}) for ${entryName}`);
  }

  throw new Error(`Executable ${targetBasename} not found in archive`);
}

function findExecutableOnPath(cmdName) {
  const pathEnv = process.env.PATH || '';
  const exts = process.platform === 'win32'
    ? (process.env.PATHEXT || '.EXE;.CMD;.BAT').split(';').filter(Boolean)
    : [''];
  const dirs = pathEnv.split(path.delimiter).filter(Boolean);

  for (const dir of dirs) {
    if (process.platform === 'win32') {
      for (const ext of exts) {
        const candidate = path.join(dir, cmdName.endsWith(ext) ? cmdName : `${cmdName}${ext}`);
        try {
          if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
        } catch (_) {}
      }
    } else {
      const candidate = path.join(dir, cmdName);
      try {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
      } catch (_) {}
    }
  }
  return null;
}

class EngineManager {
  constructor(options = {}) {
    this.enginesDir = options.enginesDir ? path.resolve(options.enginesDir) : getDefaultEnginesDir();
    this.versionsFile = path.join(this.enginesDir, 'versions.json');
    this.fetchFn = options.fetchFn || ((u, opts) => fetch(u, opts));
    this.activeJobs = {
      ytdlp: 0,
      tdl: 0,
      ffmpeg: 0,
      deno: 0
    };
    this.pendingUpdates = new Map();
    this.inflightInstalls = new Map();
    this.startupTimer = null;
    this.pollTimer = null;
    this.isCheckingUpdates = false;
  }

  ensureEnginesDir() {
    if (!fs.existsSync(this.enginesDir)) {
      fs.mkdirSync(this.enginesDir, { recursive: true });
    }
  }

  getBinaryPath(name) {
    return path.join(this.enginesDir, binaryName(name === 'ytdlp' ? 'yt-dlp' : name));
  }

  readVersions() {
    try {
      if (fs.existsSync(this.versionsFile)) {
        const parsed = JSON.parse(fs.readFileSync(this.versionsFile, 'utf8'));
        if (parsed && typeof parsed === 'object') {
          return {
            last_checked_at: Number(parsed.last_checked_at) || 0,
            engines: (parsed.engines && typeof parsed.engines === 'object') ? parsed.engines : {},
            pending: (parsed.pending && typeof parsed.pending === 'object') ? parsed.pending : {}
          };
        }
      }
    } catch (_) {}
    return { last_checked_at: 0, engines: {}, pending: {} };
  }

  writeVersions(data) {
    this.ensureEnginesDir();
    const tmp = `${this.versionsFile}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(tmp, this.versionsFile);
  }

  beginJob(engineName) {
    if (!(engineName in this.activeJobs)) {
      this.activeJobs[engineName] = 0;
    }
    this.activeJobs[engineName]++;
  }

  endJob(engineName) {
    if (!(engineName in this.activeJobs)) return;
    this.activeJobs[engineName] = Math.max(0, this.activeJobs[engineName] - 1);
    if (this.activeJobs[engineName] === 0 && this.pendingUpdates.has(engineName)) {
      this.applyPendingUpdate(engineName).catch((err) => {
        console.warn(`[TurboGrab EngineUpdater] Deferred swap failed for ${engineName}:`, err.message);
      });
    }
  }

  getActiveJobCount(engineName) {
    return this.activeJobs[engineName] || 0;
  }

  async resolveBinary(name) {
    const managed = this.getBinaryPath(name);
    if (fs.existsSync(managed)) return managed;

    if (name === 'ffmpeg') {
      try {
        const streamDemuxer = require('./streamDemuxer.cjs');
        const detected = streamDemuxer.getFFmpegPath();
        if (detected && detected !== 'ffmpeg' && fs.existsSync(detected)) {
          return detected;
        }
      } catch (_) {}
      const onPath = findExecutableOnPath('ffmpeg');
      if (onPath) return onPath;
    }

    if (name === 'deno') {
      const onPath = findExecutableOnPath('deno');
      if (onPath) return onPath;
    }

    if (name === 'ytdlp') {
      const onPath = findExecutableOnPath('yt-dlp');
      if (onPath) return onPath;
    }

    if (name === 'tdl') {
      const onPath = findExecutableOnPath('tdl');
      if (onPath) return onPath;
    }

    return null;
  }

  async resolveJsRuntime({ autoInstallDeno = true } = {}) {
    // 1. Prefer managed or PATH deno (enabled by default in yt-dlp)
    const managedDeno = this.getBinaryPath('deno');
    if (fs.existsSync(managedDeno)) {
      return { runtime: 'deno', path: managedDeno, cliArgs: ['--js-runtimes', `deno:${managedDeno}`] };
    }
    const pathDeno = findExecutableOnPath('deno');
    if (pathDeno) {
      return { runtime: 'deno', path: pathDeno, cliArgs: ['--js-runtimes', `deno:${pathDeno}`] };
    }

    // 2. Check system node v20+ on PATH
    const pathNode = findExecutableOnPath('node');
    if (pathNode) {
      try {
        const { stdout } = await execFileHidden(pathNode, ['--version'], { timeout: 3000 });
        const major = parseInt(String(stdout).trim().replace(/^v/i, '').split('.')[0], 10);
        if (Number.isFinite(major) && major >= 20) {
          return { runtime: 'node', path: pathNode, cliArgs: ['--js-runtimes', `node:${pathNode}`] };
        }
      } catch (_) {}
    }

    // 3. Auto-fetch official deno binary if neither exists
    if (autoInstallDeno) {
      const installedDeno = await this.ensureEngine('deno');
      return { runtime: 'deno', path: installedDeno, cliArgs: ['--js-runtimes', `deno:${installedDeno}`] };
    }

    return null;
  }

  async checkConnectivity() {
    try {
      const res = await this.fetchFn('https://api.github.com/zen', {
        method: 'GET',
        headers: { 'User-Agent': 'TurboGrab-EngineManager/1.1' },
        signal: AbortSignal.timeout(CONNECTIVITY_TIMEOUT_MS)
      });
      return res && res.status < 500;
    } catch (_) {
      return false;
    }
  }

  async fetchLatestGitHubRelease(repoSlug) {
    const res = await this.fetchFn(`https://api.github.com/repos/${repoSlug}/releases/latest`, {
      headers: {
        'User-Agent': 'TurboGrab-EngineManager/1.1',
        'Accept': 'application/vnd.github+json'
      },
      signal: AbortSignal.timeout(15000)
    });
    if (!res.ok) {
      throw new Error(`GitHub release lookup failed (${res.status}) for ${repoSlug}`);
    }
    return await res.json();
  }

  selectReleaseAsset(engineName, release) {
    const assets = Array.isArray(release.assets) ? release.assets : [];
    const plat = process.platform;
    const arch = process.arch;

    if (engineName === 'ytdlp') {
      const wanted = plat === 'win32'
        ? 'yt-dlp.exe'
        : plat === 'darwin'
        ? 'yt-dlp_macos'
        : 'yt-dlp_linux';
      const found = assets.find((a) => String(a.name).toLowerCase() === wanted.toLowerCase());
      if (found) return { url: found.browser_download_url, archive: 'raw', exeName: binaryName('yt-dlp') };
      if (plat === 'win32') {
        return { url: 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe', archive: 'raw', exeName: 'yt-dlp.exe' };
      }
      throw new Error(`No yt-dlp release asset matched ${plat}/${arch}`);
    }

    if (engineName === 'tdl') {
      const osToken = plat === 'win32' ? 'windows' : plat === 'darwin' ? 'macos' : 'linux';
      const archTokens = arch === 'arm64' ? ['arm64'] : ['64bit', 'amd64', 'x86_64'];
      const found = assets.find((a) => {
        const n = String(a.name).toLowerCase();
        return n.includes(osToken) && archTokens.some((tok) => n.includes(tok)) && (n.endsWith('.zip') || n.endsWith('.tar.gz'));
      });
      if (!found) throw new Error(`No tdl release asset matched ${plat}/${arch}`);
      return {
        url: found.browser_download_url,
        archive: found.name.toLowerCase().endsWith('.zip') ? 'zip' : 'targz',
        exeName: binaryName('tdl')
      };
    }

    if (engineName === 'deno') {
      const targetTriple = plat === 'win32'
        ? 'x86_64-pc-windows-msvc'
        : plat === 'darwin'
        ? (arch === 'arm64' ? 'aarch64-apple-darwin' : 'x86_64-apple-darwin')
        : (arch === 'arm64' ? 'aarch64-unknown-linux-gnu' : 'x86_64-unknown-linux-gnu');
      const found = assets.find((a) => String(a.name).includes(targetTriple) && String(a.name).endsWith('.zip'));
      if (!found) throw new Error(`No deno release asset matched ${targetTriple}`);
      return { url: found.browser_download_url, archive: 'zip', exeName: binaryName('deno') };
    }

    if (engineName === 'ffmpeg') {
      const osToken = plat === 'win32' ? 'win64' : plat === 'darwin' ? 'macos' : 'linux64';
      const found = assets.find((a) => {
        const n = String(a.name).toLowerCase();
        return n.includes(osToken) && !n.includes('shared') && (n.endsWith('.zip') || n.endsWith('.tar.xz'));
      });
      if (!found) throw new Error(`No ffmpeg release asset matched ${plat}/${arch}`);
      return {
        url: found.browser_download_url,
        archive: found.name.toLowerCase().endsWith('.zip') ? 'zip' : 'tarxz',
        exeName: binaryName('ffmpeg')
      };
    }

    throw new Error(`Unknown managed engine: ${engineName}`);
  }

  async downloadAndStageBinary(engineName, assetInfo, versionTag) {
    this.ensureEnginesDir();
    const targetPath = this.getBinaryPath(engineName);
    const stagedPath = `${targetPath}.new`;
    try { if (fs.existsSync(stagedPath)) fs.unlinkSync(stagedPath); } catch (_) {}

    const res = await this.fetchFn(assetInfo.url, {
      headers: { 'User-Agent': 'TurboGrab-EngineManager/1.1' },
      signal: AbortSignal.timeout(120000)
    });
    if (!res.ok) {
      throw new Error(`Failed downloading ${engineName} asset (${res.status})`);
    }

    if (assetInfo.archive === 'raw') {
      const ws = fs.createWriteStream(stagedPath);
      await pipeline(Readable.fromWeb(res.body), ws);
    } else if (assetInfo.archive === 'zip') {
      const arrayBuf = await res.arrayBuffer();
      const extracted = extractBinaryFromZipBuffer(Buffer.from(arrayBuf), assetInfo.exeName);
      fs.writeFileSync(stagedPath, extracted);
    } else if (assetInfo.archive === 'targz') {
      const tmpArchive = `${targetPath}.tar.gz`;
      const extractDir = `${targetPath}.extract`;
      try {
        const arrayBuf = await res.arrayBuffer();
        fs.writeFileSync(tmpArchive, Buffer.from(arrayBuf));
        fs.mkdirSync(extractDir, { recursive: true });
        await execFileHidden('tar', ['-xzf', tmpArchive, '-C', extractDir], { timeout: 60000 });
        const extractedBin = path.join(extractDir, assetInfo.exeName);
        if (!fs.existsSync(extractedBin)) {
          throw new Error(`Extracted binary missing: ${extractedBin}`);
        }
        fs.copyFileSync(extractedBin, stagedPath);
      } finally {
        try { fs.rmSync(tmpArchive, { force: true }); } catch (_) {}
        try { fs.rmSync(extractDir, { recursive: true, force: true }); } catch (_) {}
      }
    } else {
      throw new Error(`Unsupported archive type: ${assetInfo.archive}`);
    }

    const stat = fs.statSync(stagedPath);
    if (!stat || stat.size === 0) {
      try { fs.unlinkSync(stagedPath); } catch (_) {}
      throw new Error(`Downloaded ${engineName} binary is empty`);
    }
    if (process.platform !== 'win32') {
      fs.chmodSync(stagedPath, 0o755);
    }

    // Lock-safe atomic swap guard
    if (this.getActiveJobCount(engineName) > 0) {
      this.pendingUpdates.set(engineName, { stagedPath, targetPath, version: versionTag });
      const meta = this.readVersions();
      meta.pending[engineName] = { version: versionTag, queued_at: Date.now() };
      this.writeVersions(meta);
      console.log(`[TurboGrab EngineUpdater] Deferred atomic swap for ${engineName} (${versionTag}) while active jobs > 0`);
      return { swapped: false, deferred: true, path: targetPath };
    }

    await this.swapFileAtomic(stagedPath, targetPath);
    this.pendingUpdates.delete(engineName);
    const meta = this.readVersions();
    meta.engines[engineName] = {
      version: versionTag,
      path: targetPath,
      updated_at: Date.now()
    };
    delete meta.pending[engineName];
    this.writeVersions(meta);
    return { swapped: true, deferred: false, path: targetPath };
  }

  async swapFileAtomic(stagedPath, targetPath) {
    if (!fs.existsSync(stagedPath)) return false;
    const stat = fs.statSync(stagedPath);
    if (!stat || stat.size === 0) {
      throw new Error(`Staged binary ${stagedPath} is empty`);
    }
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        fs.renameSync(stagedPath, targetPath);
        if (process.platform !== 'win32') {
          fs.chmodSync(targetPath, 0o755);
        }
        return true;
      } catch (err) {
        if (attempt === 4) throw err;
        await new Promise((r) => setTimeout(r, 120 * (attempt + 1)));
      }
    }
    return false;
  }

  async applyPendingUpdate(engineName) {
    if (this.getActiveJobCount(engineName) > 0) {
      return { applied: false, reason: 'active_jobs' };
    }
    const pending = this.pendingUpdates.get(engineName);
    if (!pending) return { applied: false, reason: 'none' };

    await this.swapFileAtomic(pending.stagedPath, pending.targetPath);
    this.pendingUpdates.delete(engineName);
    const meta = this.readVersions();
    meta.engines[engineName] = {
      version: pending.version,
      path: pending.targetPath,
      updated_at: Date.now()
    };
    delete meta.pending[engineName];
    this.writeVersions(meta);
    console.log(`[TurboGrab EngineUpdater] Applied deferred update for ${engineName} -> ${pending.version}`);
    return { applied: true, version: pending.version };
  }

  async ensureEngine(engineName, onProgress = null) {
    const existing = await this.resolveBinary(engineName);
    if (existing) return existing;
    return await this.ensureManagedBinary(engineName, onProgress);
  }

  async ensureManagedBinary(engineName, onProgress = null) {
    const managed = this.getBinaryPath(engineName);
    if (fs.existsSync(managed)) return managed;

    const inflightKey = `managed:${engineName}`;
    if (this.inflightInstalls.has(inflightKey)) {
      return await this.inflightInstalls.get(inflightKey);
    }

    const installPromise = (async () => {
      const repoMap = {
        ytdlp: 'yt-dlp/yt-dlp',
        tdl: 'iyear/tdl',
        deno: 'denoland/deno',
        ffmpeg: 'yt-dlp/FFmpeg-Builds'
      };
      const repo = repoMap[engineName];
      if (!repo) throw new Error(`Unknown engine: ${engineName}`);

      if (onProgress) {
        onProgress({ phase: 'provisioning', engine: engineName });
      }
      console.log(`[TurboGrab EngineManager] Provisioning managed ${engineName} from official ${repo} release...`);
      const release = await this.fetchLatestGitHubRelease(repo);
      const asset = this.selectReleaseAsset(engineName, release);
      const versionTag = String(release.tag_name || release.name || 'latest').trim();
      const res = await this.downloadAndStageBinary(engineName, asset, versionTag);
      return res.path;
    })().finally(() => {
      this.inflightInstalls.delete(inflightKey);
    });

    this.inflightInstalls.set(inflightKey, installPromise);
    return await installPromise;
  }

  async getLocalBinaryVersion(engineName, binPath) {
    try {
      if (engineName === 'ytdlp') {
        const { stdout } = await execFileHidden(binPath, ['--version'], { timeout: 5000 });
        return String(stdout).trim();
      }
      if (engineName === 'tdl') {
        const { stdout } = await execFileHidden(binPath, ['version'], { timeout: 5000 });
        const m = String(stdout).match(/v?\d+\.\d+\.\d+/i);
        return m ? m[0].replace(/^v/i, '') : String(stdout).trim().split(/\r?\n/)[0];
      }
    } catch (_) {}
    const meta = this.readVersions();
    return meta.engines?.[engineName]?.version || null;
  }

  normalizeVersion(ver) {
    return String(ver || '').trim().replace(/^v/i, '');
  }

  async checkAndUpdateAll({ force = false } = {}) {
    if (this.isCheckingUpdates) return { skipped: true, reason: 'in_progress' };
    this.isCheckingUpdates = true;

    try {
      const meta = this.readVersions();
      const now = Date.now();
      if (!force && meta.last_checked_at > 0 && (now - meta.last_checked_at) < TWELVE_HOURS_MS) {
        return { skipped: true, reason: 'cadence' };
      }

      const online = await this.checkConnectivity();
      if (!online) {
        return { skipped: true, reason: 'offline' };
      }

      meta.last_checked_at = now;
      this.writeVersions(meta);

      const results = {};
      const checks = [
        { engine: 'ytdlp', repo: 'yt-dlp/yt-dlp' },
        { engine: 'tdl', repo: 'iyear/tdl' }
      ];

      for (const { engine, repo } of checks) {
        const managedBin = this.getBinaryPath(engine);
        if (!fs.existsSync(managedBin)) {
          results[engine] = 'not_installed';
          continue;
        }
        try {
          const localVer = this.normalizeVersion(await this.getLocalBinaryVersion(engine, managedBin));
          const release = await this.fetchLatestGitHubRelease(repo);
          const remoteVer = this.normalizeVersion(release.tag_name || release.name);
          if (!remoteVer || localVer === remoteVer) {
            results[engine] = 'up_to_date';
            continue;
          }
          const asset = this.selectReleaseAsset(engine, release);
          const swapRes = await this.downloadAndStageBinary(engine, asset, release.tag_name || remoteVer);
          results[engine] = swapRes.deferred ? `deferred:${remoteVer}` : `updated:${remoteVer}`;
        } catch (err) {
          console.warn(`[TurboGrab EngineUpdater] Update check notice for ${engine}:`, err.message);
          results[engine] = `error:${err.message}`;
        }
      }

      return { skipped: false, results };
    } finally {
      this.isCheckingUpdates = false;
    }
  }

  startAutoUpdater() {
    if (process.env.TURBOGRAB_HEADLESS_TEST === '1' || process.env.TURBOGRAB_DISABLE_AUTO_UPDATER === '1') {
      return;
    }
    this.stopAutoUpdater();

    this.startupTimer = setTimeout(() => {
      this.checkAndUpdateAll().catch(() => {});
    }, INITIAL_UPDATE_DELAY_MS);
    if (typeof this.startupTimer.unref === 'function') this.startupTimer.unref();

    this.pollTimer = setInterval(() => {
      this.checkAndUpdateAll().catch(() => {});
    }, THIRTY_MINUTES_MS);
    if (typeof this.pollTimer.unref === 'function') this.pollTimer.unref();
  }

  stopAutoUpdater() {
    if (this.startupTimer) {
      clearTimeout(this.startupTimer);
      this.startupTimer = null;
    }
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }
}

const instance = new EngineManager();
instance.EngineManager = EngineManager;
instance.spawnHidden = spawnHidden;
instance.execFileHidden = execFileHidden;
instance.extractBinaryFromZipBuffer = extractBinaryFromZipBuffer;
instance.TWELVE_HOURS_MS = TWELVE_HOURS_MS;

module.exports = instance;
