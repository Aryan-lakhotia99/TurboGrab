const assert = require('assert');
const fs = require('fs');
const path = require('path');
const os = require('os');
const zlib = require('zlib');

process.env.TURBOGRAB_HEADLESS_TEST = '1';

const urlRouter = require('../electron/engine/urlRouter.cjs');
const ytdlpWorker = require('../electron/engine/ytdlpWorker.cjs');
const tdlWorker = require('../electron/engine/tdlWorker.cjs');
const engineManagerModule = require('../electron/engine/engineManager.cjs');

/**
 * Build a minimal valid PKZIP archive containing one deflated file entry for testing extractBinaryFromZipBuffer.
 */
function buildTestZipBuffer(entryName, contentBuf) {
  const compressed = zlib.deflateRawSync(contentBuf);
  const nameBuf = Buffer.from(entryName, 'utf8');

  // Local file header (30 bytes + name)
  const localHeader = Buffer.alloc(30 + nameBuf.length);
  localHeader.writeUInt32LE(0x04034b50, 0);
  localHeader.writeUInt16LE(20, 4); // version needed
  localHeader.writeUInt16LE(0, 6);  // flags
  localHeader.writeUInt16LE(8, 8);  // method: deflate
  localHeader.writeUInt32LE(compressed.length, 18);
  localHeader.writeUInt32LE(contentBuf.length, 22);
  localHeader.writeUInt16LE(nameBuf.length, 26);
  localHeader.writeUInt16LE(0, 28);
  nameBuf.copy(localHeader, 30);

  const cdOffset = localHeader.length + compressed.length;

  // Central directory header (46 bytes + name)
  const cdHeader = Buffer.alloc(46 + nameBuf.length);
  cdHeader.writeUInt32LE(0x02014b50, 0);
  cdHeader.writeUInt16LE(20, 4);
  cdHeader.writeUInt16LE(20, 6);
  cdHeader.writeUInt16LE(0, 8);
  cdHeader.writeUInt16LE(8, 10); // method: deflate
  cdHeader.writeUInt32LE(compressed.length, 20);
  cdHeader.writeUInt32LE(contentBuf.length, 24);
  cdHeader.writeUInt16LE(nameBuf.length, 28);
  cdHeader.writeUInt16LE(0, 30);
  cdHeader.writeUInt16LE(0, 32);
  cdHeader.writeUInt32LE(0, 42); // local header offset
  nameBuf.copy(cdHeader, 46);

  // End of Central Directory (22 bytes)
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  cdHeader.copy(Buffer.alloc(0));
  eocd.writeUInt16LE(1, 8);
  eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(cdHeader.length, 12);
  eocd.writeUInt32LE(cdOffset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([localHeader, compressed, cdHeader, eocd]);
}

async function runTests() {
  console.log('====================================================');
  console.log('   TurboGrab External Engines Test Suite');
  console.log('====================================================');

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'turbograb-ext-engines-'));

  try {
    // ------------------------------------------------------------------
    // 1. URL Router Tests
    // ------------------------------------------------------------------
    console.log('\n[Test 1]: URL Router Classification & Validation...');
    assert.deepStrictEqual(urlRouter.classifyUrl('https://cdn.example.com/archive.zip'), {
      engine: 'http',
      isPlaylist: false,
      isTelegramJson: false
    });
    assert.deepStrictEqual(urlRouter.classifyUrl('https://stream.example.com/live/master.m3u8'), {
      engine: 'http',
      isPlaylist: false,
      isTelegramJson: false
    });
    assert.deepStrictEqual(urlRouter.classifyUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ'), {
      engine: 'ytdlp',
      isPlaylist: false,
      isTelegramJson: false
    });
    assert.deepStrictEqual(urlRouter.classifyUrl('https://youtu.be/dQw4w9WgXcQ'), {
      engine: 'ytdlp',
      isPlaylist: false,
      isTelegramJson: false
    });
    assert.deepStrictEqual(urlRouter.classifyUrl('https://www.youtube.com/shorts/abc123def'), {
      engine: 'ytdlp',
      isPlaylist: false,
      isTelegramJson: false
    });
    assert.deepStrictEqual(urlRouter.classifyUrl('https://music.youtube.com/watch?v=abc123def'), {
      engine: 'ytdlp',
      isPlaylist: false,
      isTelegramJson: false
    });
    assert.deepStrictEqual(urlRouter.classifyUrl('https://www.youtube.com/playlist?list=PL123456'), {
      engine: 'ytdlp',
      isPlaylist: true,
      isTelegramJson: false
    });
    assert.strictEqual(urlRouter.classifyUrl('https://t.me/channel_name/42').engine, 'tdl');
    assert.strictEqual(urlRouter.classifyUrl('https://t.me/channel_name/42').telegram.isSinglePost, true);
    assert.strictEqual(urlRouter.classifyUrl('https://telegram.me/c/1234567/99').engine, 'tdl');
    assert.strictEqual(urlRouter.classifyUrl('https://telegram.me/c/1234567/99').telegram.isSinglePost, true);
    assert.strictEqual(urlRouter.classifyUrl('https://t.me/c/1234567/10/99').telegram.topicId, '10');
    assert.strictEqual(urlRouter.classifyUrl('https://t.me/ChaiAurCodeCourse').engine, 'tdl');
    assert.strictEqual(urlRouter.classifyUrl('https://t.me/ChaiAurCodeCourse').telegram.isSinglePost, false);
    assert.strictEqual(urlRouter.classifyUrl('https://web.telegram.org/k/#@ChaiAurCodeCourse').engine, 'tdl');
    assert.strictEqual(urlRouter.classifyUrl('https://web.telegram.org/k/#@ChaiAurCodeCourse').telegram.normalizedUrl, 'https://t.me/ChaiAurCodeCourse');
    assert.strictEqual(urlRouter.classifyUrl('https://web.telegram.org/a/#-100123456789').telegram.normalizedUrl, 'https://t.me/c/123456789');
    assert.strictEqual(urlRouter.classifyUrl('https://t.me/+SecretInvite123').telegram.isInvite, true);
    assert.strictEqual(urlRouter.classifyUrl('https://t.me/joinchat/SecretInvite123').telegram.isInvite, true);
    assert.strictEqual(urlRouter.classifyUrl('tg://resolve?domain=channel_name').engine, 'tdl');

    const sampleTdlJson = path.join(tmpRoot, 'tdl-export.json');
    fs.writeFileSync(sampleTdlJson, JSON.stringify({ messages: [{ id: 101, file: 'video.mp4' }] }), 'utf8');
    assert.strictEqual(urlRouter.classifyUrl(sampleTdlJson).engine, 'tdl');
    assert.strictEqual(urlRouter.classifyUrl(sampleTdlJson).isTelegramJson, true);
    assert.strictEqual(urlRouter.isValidSupportedInput(sampleTdlJson), true);
    assert.strictEqual(urlRouter.isValidSupportedInput('https://example.com/file.bin\nmalicious'), false);
    assert.strictEqual(urlRouter.isValidSupportedInput('ftp://example.com/file.bin'), false);
    console.log('  ✓ URL routing and validation verified across HTTP, YouTube, Shorts, Playlists, Telegram, and JSON exports');

    // ------------------------------------------------------------------
    // 2. yt-dlp Progress & Error Mapping Tests
    // ------------------------------------------------------------------
    console.log('\n[Test 2]: yt-dlp Output Parsing & Error Mapping...');
    const structured = ytdlpWorker.parseYtDlpOutputLine(
      'TG_PROG|downloading|5242880|10485760|NA|2097152|3|Sample Video'
    );
    assert.strictEqual(structured.status, 'downloading');
    assert.strictEqual(structured.downloadedBytes, 5242880);
    assert.strictEqual(structured.totalBytes, 10485760);
    assert.strictEqual(structured.speedBps, 2097152);
    assert.strictEqual(structured.etaSeconds, 3);
    assert.strictEqual(structured.pct, 50);
    assert.strictEqual(structured.title, 'Sample Video');

    const fallback = ytdlpWorker.parseYtDlpOutputLine(
      '[download]  40.0% of 100.00MiB at  10.00MiB/s ETA 01:05'
    );
    assert.strictEqual(fallback.status, 'downloading');
    assert.strictEqual(fallback.pct, 40);
    assert.strictEqual(fallback.totalBytes, 100 * 1024 * 1024);
    assert.strictEqual(fallback.speedBps, 10 * 1024 * 1024);
    assert.strictEqual(fallback.etaSeconds, 65);

    const mergeLine = ytdlpWorker.parseYtDlpOutputLine('[Merger] Merging formats into "out.mp4"');
    assert.strictEqual(mergeLine.phase, 'demuxing');

    const nanSafe = ytdlpWorker.parseYtDlpOutputLine('TG_PROG|downloading|NA|NA|NA|NA|NA|NA');
    assert.strictEqual(nanSafe.downloadedBytes, 0);
    assert.strictEqual(nanSafe.totalBytes, 0);
    assert.strictEqual(nanSafe.speedBps, 0);
    assert.strictEqual(nanSafe.etaSeconds, 0);
    assert.strictEqual(nanSafe.title, '');

    assert.strictEqual(ytdlpWorker.mapYtDlpError('ERROR: This video is DRM protected (Widevine)', 1).isFatal, true);
    assert.match(ytdlpWorker.mapYtDlpError('ERROR: Private video. Sign in if you have been granted access', 1).message, /private/i);
    assert.strictEqual(ytdlpWorker.mapYtDlpError('ERROR: Sign in to confirm your age', 1).needsAuth, true);
    const cleanedNoiseErr = ytdlpWorker.mapYtDlpError(
      'Deprecated Feature: Passing cookies as a header is a potential security risk\nWARNING: Only images are available\nERROR: [youtube] xyz: Requested format is not available',
      1
    );
    assert(!cleanedNoiseErr.message.includes('security risk'), 'mapYtDlpError should strip leading cookie warning noise');
    assert(cleanedNoiseErr.message.includes('Requested format is not available'));

    const ytDefaultArgs = ytdlpWorker.buildYtDlpRunArgs({
      url: 'https://www.youtube.com/watch?v=DoH2Gok9jsM',
      fmtArgs: ['-f', 'best', '-o', 'out.mp4'],
      ffmpegPath: null,
      jsRuntime: { cliArgs: ['--js-runtimes', 'node:node.exe'] },
      item: { cookies: 'SID=secret; LOGIN_INFO=abc', referrer: 'https://www.youtube.com/watch?v=DoH2Gok9jsM', user_agent: 'Mozilla/5.0' },
      includeCookies: false,
      useEjsRemote: false
    });
    assert(!ytDefaultArgs.includes('--add-header'), 'Initial YouTube yt-dlp run must NOT forward browser Cookie header (causes SABR format drop)');
    const ytAuthFallbackArgs = ytdlpWorker.buildYtDlpRunArgs({
      url: 'https://www.youtube.com/watch?v=DoH2Gok9jsM',
      fmtArgs: ['-f', 'best', '-o', 'out.mp4'],
      ffmpegPath: null,
      jsRuntime: null,
      item: { cookies: 'SID=secret' },
      includeCookies: true,
      useEjsRemote: true
    });
    assert(ytAuthFallbackArgs.includes('--add-header') && ytAuthFallbackArgs.includes('Cookie:SID=secret'));
    assert(ytAuthFallbackArgs.includes('--remote-components') && ytAuthFallbackArgs.includes('ejs:github'));

    // Quality selector mapping (1080p, 1440p, 2160p/4K, 720p, audio, best)
    const fmt1080 = ytdlpWorker.buildFormatArgs('1080p', tmpRoot);
    assert.strictEqual(fmt1080.isAudioOnly, false);
    assert(fmt1080.args[1].includes('height<=1080'), `1080p must enforce height<=1080 (got ${fmt1080.args[1]})`);

    const fmt4k = ytdlpWorker.buildFormatArgs('4K', tmpRoot);
    assert(fmt4k.args[1].includes('height<=2160'), `4K must enforce height<=2160 (got ${fmt4k.args[1]})`);

    const fmt1440 = ytdlpWorker.buildFormatArgs('1440p', tmpRoot);
    assert(fmt1440.args[1].includes('height<=1440'), `1440p must enforce height<=1440 (got ${fmt1440.args[1]})`);

    const fmt720 = ytdlpWorker.buildFormatArgs('720p', tmpRoot);
    assert(fmt720.args[1].includes('height<=720'), `720p must enforce height<=720 (got ${fmt720.args[1]})`);

    const fmtBest = ytdlpWorker.buildFormatArgs('best', tmpRoot);
    assert.strictEqual(fmtBest.isAudioOnly, false);
    assert(!fmtBest.args[1].includes('height<='), 'best should not impose a height cap');

    const fmtAudio = ytdlpWorker.buildFormatArgs('audio', tmpRoot);
    assert.strictEqual(fmtAudio.isAudioOnly, true);
    assert.strictEqual(fmtAudio.args[1], 'bestaudio/best');

    assert(ytDefaultArgs.includes('--concurrent-fragments') && ytDefaultArgs[ytDefaultArgs.indexOf('--concurrent-fragments') + 1] === '6', 'yt-dlp should pass --concurrent-fragments 6');
    assert(ytDefaultArgs.includes('--http-chunk-size') && ytDefaultArgs[ytDefaultArgs.indexOf('--http-chunk-size') + 1] === '10M', 'yt-dlp should pass --http-chunk-size 10M');
    const netPool = require('../electron/engine/netPool.cjs');
    netPool.recordHostProbePreference('https://cdn.example.com/file.bin', true);
    assert.strictEqual(netPool.getHostProbePreference('https://cdn.example.com/other.mp4')?.preferRangeGet, true);
    await new Promise((resolve, reject) => {
      netPool.cachedLookup('localhost', { all: true }, (err, res1) => {
        if (err) return reject(err);
        netPool.cachedLookup('localhost', { all: true }, (err2, res2) => {
          if (err2) return reject(err2);
          assert(Array.isArray(res1) && res1.length > 0 && Array.isArray(res2));
          resolve();
        });
      });
    });

    console.log('  ✓ yt-dlp structured & fallback progress, concurrent fragments, netPool DNS/probe cache, cookie-free default, quality mapping, and error mapping verified');

    // ------------------------------------------------------------------
    // 3. tdl Anti-Ban Flags, FloodWait, Validation & Queue Isolation
    // ------------------------------------------------------------------
    console.log('\n[Test 3]: tdl Safety Flags, FloodWait Parsing, Validation & Single-Concurrency Queue...');
    assert.strictEqual(tdlWorker.TDL_NAMESPACE, 'turbograb');
    for (const requiredFlag of ['--skip-same', '--continue', '--rewrite-ext', '--group', '-t', '-l', '--pool', '--delay', '--disable-progress-ps']) {
      assert(tdlWorker.TDL_SAFE_FLAGS.includes(requiredFlag), `Missing required tdl safety flag: ${requiredFlag}`);
    }
    const storageArgs = tdlWorker.getStorageArgs();
    assert(storageArgs[0] === '--storage' && storageArgs[1].startsWith('type=bolt,path='), 'Must enforce isolated bolt storage');
    assert(storageArgs.includes('-n') && storageArgs.includes('turbograb'), 'Must enforce -n turbograb namespace');
    assert.strictEqual(tdlWorker.tdlWorkerQueue.maxConcurrent, 1);

    // Series-wise ascending Message ID sort + videos-only filter + sticker.webm exclusion test
    const seriesExportPath = path.join(tmpRoot, 'series-export.json');
    fs.writeFileSync(
      seriesExportPath,
      JSON.stringify({
        messages: [
          { id: 30, type: 'video', file: 'lecture_03.mp4' },
          { id: 10, type: 'photo', file: 'thumbnail.jpg' },
          { id: 15, type: 'message', file: 'sticker.webm' },
          { id: 20, type: 'video', file: 'lecture_02.mp4' },
          { id: 25, type: 'document', file: 'notes.pdf' }
        ]
      }),
      'utf8'
    );
    const videoCount = tdlWorker.validateAndSanitizeExportJson(seriesExportPath, { mediaFilter: 'videos', sortOrder: 'asc' });
    assert.strictEqual(videoCount, 2);
    const sortedVideos = JSON.parse(fs.readFileSync(seriesExportPath, 'utf8')).messages;
    assert.deepStrictEqual(sortedVideos.map((m) => m.id), [20, 30]);

    // HTTP Safety Net: Telegram URLs must NEVER hit HTTP engine
    const dm = require('../electron/engine/downloadManager.cjs');
    const emptyTgStorage = path.join(tmpRoot, 'empty-tg-storage');
    process.env.TURBOGRAB_TDL_STORAGE_DIR = emptyTgStorage;
    await assert.rejects(() => dm.probeDownload('https://t.me/ChaiAurCodeCourse', {}, new AbortController().signal), /HTTP_BLOCKED_TELEGRAM/);
    await assert.rejects(() => dm.fetchFollowingRedirects('https://web.telegram.org/k/#@ChaiAurCodeCourse', 'HEAD', {}, {}, new AbortController().signal), /HTTP_BLOCKED_TELEGRAM/);
    await assert.rejects(() => dm.startDownload({ url: 'https://t.me/ChaiAurCodeCourse' }), /TELEGRAM_AUTH_REQUIRED/);
    await assert.rejects(() => dm.startDownload({ url: 'https://t.me/+InviteHashXYZ' }), /invite link/i);
    // Distinct Telegram topics on the same group URL must not collide in findDuplicate
    dm.downloads.set('tg_topic_1', {
      id: 'tg_topic_1',
      url: 'https://t.me/c/2504334675',
      status: 'downloading',
      telegram_opts: { chatId: '2504334675', topicId: '49', filter: 'videos' }
    });
    assert.strictEqual(
      dm.findDuplicate('https://t.me/c/2504334675', 'Topic2', { chatId: '2504334675', topicId: '14194', filter: 'videos' }).isDuplicate,
      false
    );
    assert.strictEqual(
      dm.findDuplicate('https://t.me/c/2504334675', 'Topic1', { chatId: '2504334675', topicId: '49', filter: 'videos' }).isDuplicate,
      true
    );
    dm.downloads.delete('tg_topic_1');
    delete process.env.TURBOGRAB_TDL_STORAGE_DIR;
    dm.dispose();

    assert.strictEqual(tdlWorker.parseFloodWaitSeconds('rpc error: FLOOD_WAIT_45'), 45);
    assert.strictEqual(tdlWorker.parseFloodWaitSeconds('Telegram FloodWait: 18s remaining'), 18);
    assert.strictEqual(tdlWorker.parseFloodWaitSeconds('normal download output'), null);

    const tdlProg = tdlWorker.parseTdlOutputLine('[2/5] lecture_02.mp4 50.0% 10.0 MiB / 20.0 MiB 2.5 MiB/s ETA 1m15s');
    assert.strictEqual(tdlProg.batchCurrent, 2);
    assert.strictEqual(tdlProg.batchTotal, 5);
    assert.strictEqual(tdlProg.currentFile, 'lecture_02.mp4');
    assert.strictEqual(tdlProg.pct, 50);
    assert.strictEqual(tdlProg.downloadedBytes, 10 * 1024 * 1024);
    assert.strictEqual(tdlProg.totalBytes, 20 * 1024 * 1024);
    assert.strictEqual(tdlProg.etaSeconds, 75);

    const tdlV20Prog = tdlWorker.parseTdlOutputLine('\x1b[A\x1b[Klecture.mp4 ... 50.0% [====>] [10.00 MB in 2.0s; 5.00 MB/s]');
    assert.strictEqual(tdlV20Prog.pct, 50);
    assert.strictEqual(tdlV20Prog.downloadedBytes, 10 * 1024 * 1024);
    assert.strictEqual(tdlV20Prog.totalBytes, 20 * 1024 * 1024);
    assert.strictEqual(tdlV20Prog.speedBps, 5 * 1024 * 1024);
    assert.strictEqual(tdlV20Prog.currentFile, 'lecture.mp4');

    const tdlDoneProg = tdlWorker.parseTdlOutputLine('TLE ... done! [4.00 KB in 423ms; 8.00 KB/s]');
    assert.strictEqual(tdlDoneProg.isDoneLine, true);
    assert.strictEqual(tdlDoneProg.pct, 100);
    assert.strictEqual(tdlDoneProg.downloadedBytes, 4 * 1024);

    const tdlEtaProg = tdlWorker.parseTdlOutputLine('Hitesh ... 1.6% [........] [21.00 MB in 14.092s; ~ETA: 23m15s; 1.49 MB/s]');
    assert.strictEqual(tdlEtaProg.pct, 1.6);
    assert.strictEqual(tdlEtaProg.downloadedBytes, 21 * 1024 * 1024);
    assert.strictEqual(tdlEtaProg.etaSeconds, 23 * 60 + 15);
    assert(tdlEtaProg.speedBps > 1024 * 1024);

    // Export JSON sanitization
    const sanitizePath = path.join(tmpRoot, 'dirty-export.json');
    fs.writeFileSync(
      sanitizePath,
      JSON.stringify({
        messages: [
          null,
          { id: 0, file: 'bad.mp4' },
          { id: 10, text: 'text-only message without media' },
          { id: 11, file: 'valid_clip.mp4' }
        ]
      }),
      'utf8'
    );
    const validCount = tdlWorker.validateAndSanitizeExportJson(sanitizePath);
    assert.strictEqual(validCount, 1);
    const cleaned = JSON.parse(fs.readFileSync(sanitizePath, 'utf8'));
    assert.strictEqual(cleaned.messages.length, 1);
    assert.strictEqual(cleaned.messages[0].id, 11);

    const emptyExportPath = path.join(tmpRoot, 'empty-export.json');
    fs.writeFileSync(emptyExportPath, JSON.stringify({ messages: [{ id: 1, text: 'no file' }] }), 'utf8');
    assert.throws(() => tdlWorker.validateAndSanitizeExportJson(emptyExportPath), /No downloadable media/);

    // Orphaned .tmp cleanup
    const tmpCleanDir = path.join(tmpRoot, 'tmp-cleanup');
    fs.mkdirSync(tmpCleanDir, { recursive: true });
    fs.writeFileSync(path.join(tmpCleanDir, 'partial.tmp'), 'abc');
    fs.writeFileSync(path.join(tmpCleanDir, 'keep.mp4'), 'xyz');
    tdlWorker.cleanupOrphanedTmpFiles([tmpCleanDir]);
    assert.strictEqual(fs.existsSync(path.join(tmpCleanDir, 'partial.tmp')), false);
    assert.strictEqual(fs.existsSync(path.join(tmpCleanDir, 'keep.mp4')), true);

    // Unauth error when binary not installed
    const isolatedMgr = new engineManagerModule.EngineManager({
      enginesDir: path.join(tmpRoot, 'empty-engines')
    });
    // Temporarily ensure resolveBinary doesn't pick up a global tdl if none exists or test explicitly with mocked resolveBinary
    isolatedMgr.resolveBinary = async () => null;
    const authRes = await tdlWorker.tdlWorkerQueue.checkAuthStatus(isolatedMgr);
    assert.strictEqual(authRes.connected, false);
    assert.strictEqual(authRes.error, tdlWorker.UNAUTH_MESSAGE);

    // Single-concurrency serialization check on TdlWorkerQueue
    const q = new tdlWorker.TdlWorkerQueue();
    let concurrentPeak = 0;
    let currentRunning = 0;
    const order = [];
    q.executeTelegramJob = async ({ url }) => {
      currentRunning++;
      concurrentPeak = Math.max(concurrentPeak, currentRunning);
      order.push(`start:${url}`);
      await new Promise((r) => setTimeout(r, 30));
      order.push(`end:${url}`);
      currentRunning--;
      return { ok: true };
    };
    const ac1 = new AbortController();
    const ac2 = new AbortController();
    await Promise.all([
      q.enqueueAndRun({ url: 'job1', item: { id: 'j1' }, abortCtrl: ac1, engineManager: isolatedMgr }),
      q.enqueueAndRun({ url: 'job2', item: { id: 'j2' }, abortCtrl: ac2, engineManager: isolatedMgr })
    ]);
    assert.strictEqual(concurrentPeak, 1);
    assert.deepStrictEqual(order, ['start:job1', 'end:job1', 'start:job2', 'end:job2']);
    console.log('  ✓ tdl safety flags, FloodWait, export JSON sanitization, .tmp cleanup & isolated serial queue verified');

    // ------------------------------------------------------------------
    // 4. EngineManager: ZIP Extraction, Offline/Cadence Skip & Lock-Safe Swap
    // ------------------------------------------------------------------
    console.log('\n[Test 4]: EngineManager ZIP Extraction, Offline/Cadence Checks & Lock-Safe Atomic Swap...');
    const payload = Buffer.from('FAKE_TDL_BINARY_V2');
    const zipBuf = buildTestZipBuffer(process.platform === 'win32' ? 'nested/tdl.exe' : 'nested/tdl', payload);
    const extracted = engineManagerModule.extractBinaryFromZipBuffer(
      zipBuf,
      process.platform === 'win32' ? 'tdl.exe' : 'tdl'
    );
    assert.strictEqual(extracted.toString('utf8'), 'FAKE_TDL_BINARY_V2');

    // Offline check -> silent skip
    const offlineDir = path.join(tmpRoot, 'offline-engines');
    const offlineMgr = new engineManagerModule.EngineManager({
      enginesDir: offlineDir,
      fetchFn: async () => { throw new Error('ENETUNREACH'); }
    });
    const offlineRes = await offlineMgr.checkAndUpdateAll();
    assert.deepStrictEqual(offlineRes, { skipped: true, reason: 'offline' });

    // Cadence (< 12h) -> skip before network call
    let fetchCalled = false;
    offlineMgr.writeVersions({ last_checked_at: Date.now() - 1000, engines: {}, pending: {} });
    offlineMgr.fetchFn = async () => {
      fetchCalled = true;
      return { status: 200, ok: true };
    };
    const cadenceRes = await offlineMgr.checkAndUpdateAll();
    assert.deepStrictEqual(cadenceRes, { skipped: true, reason: 'cadence' });
    assert.strictEqual(fetchCalled, false);

    // Lock-safe deferred atomic swap when activeJobs > 0 -> applies when jobs drop to 0
    const swapDir = path.join(tmpRoot, 'swap-engines');
    const fakeStreamFromString = (str) => {
      const { Readable } = require('stream');
      return Readable.toWeb(Readable.from([Buffer.from(str)]));
    };
    const swapMgr = new engineManagerModule.EngineManager({
      enginesDir: swapDir,
      fetchFn: async () => ({
        ok: true,
        status: 200,
        body: fakeStreamFromString('NEW_YTDLP_VERSION_CONTENT')
      })
    });
    swapMgr.ensureEnginesDir();
    const activeBin = swapMgr.getBinaryPath('ytdlp');
    fs.writeFileSync(activeBin, 'OLD_YTDLP_VERSION_CONTENT');

    swapMgr.beginJob('ytdlp');
    assert.strictEqual(swapMgr.getActiveJobCount('ytdlp'), 1);

    const stagedRes = await swapMgr.downloadAndStageBinary(
      'ytdlp',
      { url: 'https://example.invalid/yt-dlp.exe', archive: 'raw', exeName: path.basename(activeBin) },
      '2026.12.01'
    );
    assert.strictEqual(stagedRes.deferred, true);
    assert.strictEqual(stagedRes.swapped, false);
    assert.strictEqual(fs.readFileSync(activeBin, 'utf8'), 'OLD_YTDLP_VERSION_CONTENT');
    assert.strictEqual(fs.existsSync(`${activeBin}.new`), true);

    await swapMgr.endJob('ytdlp');
    // Wait a tick for async applyPendingUpdate triggered inside endJob
    await new Promise((r) => setTimeout(r, 80));
    assert.strictEqual(swapMgr.getActiveJobCount('ytdlp'), 0);
    assert.strictEqual(fs.readFileSync(activeBin, 'utf8'), 'NEW_YTDLP_VERSION_CONTENT');
    assert.strictEqual(fs.existsSync(`${activeBin}.new`), false);
    console.log('  ✓ Pure-Node ZIP extraction, offline/cadence skipping, and lock-safe atomic swap verified');

    // ------------------------------------------------------------------
    // 5. Static Guardrail Checks (Zero flashing windows, Extension Lockdown, Zero binaries in repo)
    // ------------------------------------------------------------------
    console.log('\n[Test 5]: Static Guardrails (windowsHide, Extension Lockdown, No Repo Binaries)...');
    const streamDemuxerSrc = fs.readFileSync(path.join(__dirname, '..', 'electron', 'engine', 'streamDemuxer.cjs'), 'utf8');
    const downloadMgrSrc = fs.readFileSync(path.join(__dirname, '..', 'electron', 'engine', 'downloadManager.cjs'), 'utf8');
    assert(!/\bexecFile\s*\((?![^;]*windowsHide:\s*true)/s.test(streamDemuxerSrc), 'streamDemuxer.cjs execFile calls must enforce windowsHide: true');
    assert(!/\bspawn\s*\((?![^;]*windowsHide:\s*true)/s.test(streamDemuxerSrc), 'streamDemuxer.cjs spawn calls must enforce windowsHide: true');
    assert(!downloadMgrSrc.includes('@distube/ytdl-core'), 'Legacy @distube/ytdl-core must not remain in downloadManager.cjs');
    assert(!downloadMgrSrc.includes('ytdl-core'), 'Legacy ytdl-core references must not remain in downloadManager.cjs');

    const extDir = path.join(__dirname, '..', 'extension');
    for (const file of fs.readdirSync(extDir)) {
      if (/\.(js|html|json|css)$/i.test(file)) {
        const txt = fs.readFileSync(path.join(extDir, file), 'utf8');
        assert(!/telegram|t\.me\/|\btdl\b/i.test(txt), `Chrome extension file ${file} must contain zero Telegram/tdl references`);
      }
    }

    for (const checkDir of ['electron', 'src', 'extension']) {
      const fullDir = path.join(__dirname, '..', checkDir);
      const walk = (dir) => {
        for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
          const p = path.join(dir, ent.name);
          if (ent.isDirectory()) walk(p);
          else assert(!/\.exe$/i.test(ent.name), `Found unexpected .exe artifact inside repo: ${p}`);
        }
      };
      walk(fullDir);
    }
    console.log('  ✓ Static guardrails verified (windowsHide: true, Chrome extension Telegram-free, zero .exe artifacts)');

    console.log('\n====================================================');
    console.log('   ALL EXTERNAL ENGINE TESTS PASSED! (0 Failures)');
    console.log('====================================================\n');
  } finally {
    try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch (_) {}
  }
}

runTests().catch((err) => {
  console.error('\n❌ External Engine Test Failure:', err);
  process.exit(1);
});
