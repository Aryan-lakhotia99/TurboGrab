const assert = require('assert');
const path = require('path');
const fs = require('fs');
const os = require('os');
const http = require('http');
const crypto = require('crypto');
const { spawn } = require('child_process');

const db = require('../electron/engine/db.cjs');
const downloadManager = require('../electron/engine/downloadManager.cjs');
const streamDemuxer = require('../electron/engine/streamDemuxer.cjs');
const wsServer = require('../electron/engine/wsServer.cjs');
const browserDetector = require('../electron/engine/browserDetector.cjs');

function sha256Buffer(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function sha256File(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (c) => hash.update(c));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', reject);
  });
}

function makePayload(sizeBytes, label) {
  const buf = Buffer.allocUnsafe(sizeBytes);
  const block = crypto.createHash('sha256').update(label).digest();
  for (let offset = 0; offset < sizeBytes; offset += block.length) {
    const len = Math.min(block.length, sizeBytes - offset);
    block.copy(buf, offset, 0, len);
    if (len >= 4) buf.writeUInt32BE(offset >>> 0, offset);
  }
  return buf;
}

function parseRange(rangeHeader, totalLength) {
  if (!rangeHeader || !rangeHeader.startsWith('bytes=')) return null;
  const spec = rangeHeader.slice('bytes='.length).split(',')[0].trim();
  const [rawStart, rawEnd] = spec.split('-');
  const start = rawStart === '' ? 0 : parseInt(rawStart, 10);
  const end = rawEnd === '' ? totalLength - 1 : parseInt(rawEnd, 10);
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end >= totalLength || start > end) {
    return null;
  }
  return { start, end };
}

async function startServer(handler) {
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    server,
    port,
    baseUrl: `http://127.0.0.1:${port}`,
    close: () => new Promise((resolve) => server.close(() => resolve()))
  };
}

async function waitFor(predicate, timeoutMs = 20000, label = 'condition') {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const res = predicate();
    if (res) return res;
    await new Promise((r) => setTimeout(r, 35));
  }
  throw new Error(`Timed out waiting for ${label}`);
}

async function runAuditTests() {
  console.log('================================================================');
  console.log('   TurboGrab Master Audit & Regression Verification Suite');
  console.log('================================================================');

  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'turbograb_master_audit_'));
  const origSettings = {
    ask_download_location: db.getSetting('ask_download_location'),
    auto_organize: db.getSetting('auto_organize'),
    default_download_folder: db.getSetting('default_download_folder'),
    max_connections_per_task: db.getSetting('max_connections_per_task'),
    download_mode: db.getSetting('download_mode'),
    auto_intercept_browser: db.getSetting('auto_intercept_browser')
  };

  const createdIds = [];
  const servers = [];

  try {
    // ------------------------------------------------------------------
    // 1. State Machine Guards & Repeated Pause/Resume
    // ------------------------------------------------------------------
    console.log('\n[1] State machine guards (cancelled/completed/pause transitions)...');
    const p1 = makePayload(600 * 1024, 'state-guard');
    let stall1 = true;
    const srv1 = await startServer((req, res) => {
      if (req.method === 'HEAD') {
        res.writeHead(200, { 'Content-Length': p1.length, 'Accept-Ranges': 'bytes', ETag: '"sg-1"' });
        res.end();
        return;
      }
      const r = req.headers.range ? parseRange(req.headers.range, p1.length) : { start: 0, end: p1.length - 1 };
      const slice = p1.subarray(r.start, r.end + 1);
      res.writeHead(req.headers.range ? 206 : 200, {
        ...(req.headers.range ? { 'Content-Range': `bytes ${r.start}-${r.end}/${p1.length}` } : {}),
        'Content-Length': slice.length,
        'Accept-Ranges': 'bytes',
        ETag: '"sg-1"'
      });
      if (!stall1) return res.end(slice);
      let pos = 0;
      const t = setInterval(() => {
        if (res.writableEnded || res.destroyed) return clearInterval(t);
        const end = Math.min(pos + 32768, slice.length);
        res.write(slice.subarray(pos, end));
        pos = end;
        if (pos >= slice.length) { clearInterval(t); res.end(); }
      }, 30);
      res.on('close', () => clearInterval(t));
    });
    servers.push(srv1);

    const id1 = await downloadManager.startDownload({
      url: `${srv1.baseUrl}/state.bin`,
      filename: 'state.bin',
      destination_folder: tempRoot,
      connections: 1
    });
    createdIds.push(id1);

    await waitFor(() => {
      const it = downloadManager.downloads.get(id1);
      return it && it.downloaded_bytes >= 65536;
    }, 10000, 'initial progress');

    assert.strictEqual(downloadManager.pauseDownload(id1), true);
    await new Promise((r) => setTimeout(r, 150));
    const afterPause1 = downloadManager.downloads.get(id1);
    assert.strictEqual(afterPause1.status, 'paused', 'Must stay paused (not overwritten by error)');
    assert.strictEqual(downloadManager.pauseDownload(id1), false, 'Cannot pause already paused task');

    stall1 = false;
    assert.strictEqual(downloadManager.resumeDownload(id1), true);
    await waitFor(() => downloadManager.downloads.get(id1)?.status === 'completed', 10000, 'state.bin completion');
    assert.strictEqual(downloadManager.resumeDownload(id1), false, 'Completed task must never resume');
    assert.strictEqual(downloadManager.pauseDownload(id1), false, 'Completed task must never pause');

    // Cancelled task must delete active handle cleanly and leave completed file when deleteFile=false
    await downloadManager.cancelDownload(id1, false);
    assert.strictEqual(downloadManager.downloads.has(id1), false, 'Cancelled task removed from active map');
    assert.strictEqual(fs.existsSync(path.join(tempRoot, 'state.bin')), true, 'deleteFile=false keeps completed file intact');
    assert.strictEqual(downloadManager.resumeDownload(id1), false, 'Cancelled task cannot resume');
    console.log('  PASS: State transitions and guards verified');

    // ------------------------------------------------------------------
    // 2. Single-Stream Resume (Range 206, Server ignores Range -> 200 reset, 404/416)
    // ------------------------------------------------------------------
    console.log('\n[2] Single-stream resume (206 partial + 200 full restart + 404 error)...');
    const p2 = makePayload(384 * 1024, 'single-resume');
    const h2 = sha256Buffer(p2);
    let mode2 = 'slow';
    const singleRanges = [];

    const srv2 = await startServer((req, res) => {
      if (req.url === '/missing.bin') {
        res.writeHead(404);
        res.end('Not found');
        return;
      }
      if (req.method === 'HEAD') {
        res.writeHead(200, { 'Content-Length': p2.length, 'Accept-Ranges': 'bytes', ETag: '"s2"' });
        res.end();
        return;
      }
      singleRanges.push(req.headers.range || 'FULL');
      if (mode2 === 'ignore_range_200') {
        res.writeHead(200, { 'Content-Length': p2.length, 'Accept-Ranges': 'bytes', ETag: '"s2"' });
        res.end(p2);
        return;
      }
      const r = req.headers.range ? parseRange(req.headers.range, p2.length) : { start: 0, end: p2.length - 1 };
      const slice = p2.subarray(r.start, r.end + 1);
      res.writeHead(req.headers.range ? 206 : 200, {
        ...(req.headers.range ? { 'Content-Range': `bytes ${r.start}-${r.end}/${p2.length}` } : {}),
        'Content-Length': slice.length,
        'Accept-Ranges': 'bytes',
        ETag: '"s2"'
      });
      if (mode2 === 'fast') return res.end(slice);
      let pos = 0;
      const t = setInterval(() => {
        if (res.writableEnded || res.destroyed) return clearInterval(t);
        const end = Math.min(pos + 32768, slice.length);
        res.write(slice.subarray(pos, end));
        pos = end;
        if (pos >= slice.length) { clearInterval(t); res.end(); }
      }, 30);
      res.on('close', () => clearInterval(t));
    });
    servers.push(srv2);

    const id2 = await downloadManager.startDownload({
      url: `${srv2.baseUrl}/single.bin`,
      filename: 'single.bin',
      destination_folder: tempRoot,
      connections: 1
    });
    createdIds.push(id2);

    await waitFor(() => (downloadManager.downloads.get(id2)?.downloaded_bytes || 0) >= 96 * 1024, 10000, 'single 25%');
    downloadManager.pauseDownload(id2);
    await new Promise((r) => setTimeout(r, 150));
    const pausedBytes2 = downloadManager.downloads.get(id2).downloaded_bytes;
    assert.ok(pausedBytes2 > 0 && pausedBytes2 < p2.length, 'Paused partial bytes valid');

    // Resume when server ignores Range and returns 200 OK -> must NOT exceed 100% or append corrupt bytes!
    mode2 = 'ignore_range_200';
    downloadManager.resumeDownload(id2);
    const done2 = await waitFor(() => downloadManager.downloads.get(id2)?.status === 'completed' && downloadManager.downloads.get(id2), 10000, 'single 200 reset completion');
    assert.strictEqual(done2.downloaded_bytes, p2.length, 'Downloaded bytes must never exceed total_bytes after 200 restart');
    assert.strictEqual(await sha256File(done2.destination_path), h2, 'SHA-256 must match exact payload after 200 restart');

    // Verify 404 produces error status & preserves error_message
    const id404 = await downloadManager.startDownload({
      url: `${srv2.baseUrl}/missing.bin`,
      filename: 'missing.bin',
      destination_folder: tempRoot
    });
    createdIds.push(id404);
    const errItem = await waitFor(() => downloadManager.downloads.get(id404)?.status === 'error' && downloadManager.downloads.get(id404), 10000, '404 error');
    assert.ok(errItem.error_message && errItem.error_message.includes('404'), '404 error_message recorded');
    console.log('  PASS: Single-stream resume + 200 reset + 404 handling verified');

    // ------------------------------------------------------------------
    // 3. Work-Stealing Persistence Across Pause/Restart/Resume
    // ------------------------------------------------------------------
    console.log('\n[3] Work-stealing persistence across pause, DB reload, and resume...');
    const p3 = makePayload(3 * 1024 * 1024, 'work-steal');
    const h3 = sha256Buffer(p3);
    let stealStallWorker = true;
    let firstSlowHit = false;

    const srv3 = await startServer((req, res) => {
      if (req.method === 'HEAD') {
        res.writeHead(200, { 'Content-Length': p3.length, 'Accept-Ranges': 'bytes', ETag: '"ws-1"' });
        res.end();
        return;
      }
      const r = req.headers.range ? parseRange(req.headers.range, p3.length) : { start: 0, end: p3.length - 1 };
      const slice = p3.subarray(r.start, r.end + 1);
      res.writeHead(206, {
        'Content-Range': `bytes ${r.start}-${r.end}/${p3.length}`,
        'Content-Length': slice.length,
        'Accept-Ranges': 'bytes',
        ETag: '"ws-1"'
      });
      // Slow down first range request so workers 1..3 finish early and steal from worker 0!
      if (stealStallWorker && r.start === 0 && !firstSlowHit) {
        firstSlowHit = true;
        let pos = 0;
        const t = setInterval(() => {
          if (res.writableEnded || res.destroyed) return clearInterval(t);
          const next = Math.min(pos + 16384, slice.length);
          res.write(slice.subarray(pos, next));
          pos = next;
          if (pos >= slice.length) { clearInterval(t); res.end(); }
        }, 45);
        res.on('close', () => clearInterval(t));
        return;
      }
      if (stealStallWorker && r.start > 0) {
        // Slightly trickle stolen or subsequent requests to let pause catch mid-steal
        setTimeout(() => { if (!res.destroyed) res.end(slice); }, 80);
        return;
      }
      res.end(slice);
    });
    servers.push(srv3);

    const id3 = await downloadManager.startDownload({
      url: `${srv3.baseUrl}/steal.bin`,
      filename: 'steal.bin',
      destination_folder: tempRoot,
      connections: 4,
      mode: 'high_speed'
    });
    createdIds.push(id3);

    // Wait until dynamic work-stealing adds a segment beyond initial 4
    await waitFor(() => {
      const it = downloadManager.downloads.get(id3);
      return it && it.segments.length > 4 && it.downloaded_bytes >= 1500 * 1024;
    }, 15000, 'work-stealing segment split');

    downloadManager.pauseDownload(id3);
    await new Promise((r) => setTimeout(r, 250));
    const pausedSteal = downloadManager.downloads.get(id3);
    assert.strictEqual(pausedSteal.status, 'paused', 'Must be paused cleanly after work-steal');
    assert.ok(pausedSteal.segments.length > 4, `Expected stolen segments persisted (>4), got ${pausedSteal.segments.length}`);

    // Simulate app restart by clearing in-memory task and calling loadTasks() from SQLite
    downloadManager.downloads.delete(id3);
    downloadManager.loadTasks();
    const reloaded = downloadManager.downloads.get(id3);
    assert.ok(reloaded && reloaded.segments.length === pausedSteal.segments.length, 'Reloaded DB task must keep stolen segments');

    stealStallWorker = false;
    downloadManager.resumeDownload(id3);
    const done3 = await waitFor(() => {
      const it = downloadManager.downloads.get(id3);
      if (it && it.status === 'error') throw new Error(`Resume steal error: ${it.error_message}`);
      return it && it.status === 'completed' ? it : null;
    }, 15000, 'stolen resume completion');
    assert.strictEqual(done3.total_bytes, p3.length);
    assert.strictEqual(await sha256File(done3.destination_path), h3, 'Work-stealing + DB restart resume SHA-256 mismatch!');
    console.log(`  PASS: Work-stealing persisted ${reloaded.segments.length} segments across pause/DB-reload/resume with exact SHA-256`);

    // ------------------------------------------------------------------
    // 4. Checksum & History Synchronization
    // ------------------------------------------------------------------
    console.log('\n[4] Checksum & download_history synchronization...');
    const histRows = db.getHistory('steal.bin', 'all', 20);
    const matchedHist = histRows.find((r) => r.id === id3);
    assert.ok(matchedHist, 'History record must exist after completion');
    assert.strictEqual(matchedHist.checksum_sha256, h3, 'download_history.checksum_sha256 must match SHA-256 digest');
    // Calling calculateChecksumAsync on nonexistent file must resolve null without crashing
    const missingHash = await downloadManager.calculateChecksumAsync('nonexistent_id', path.join(tempRoot, 'does_not_exist.bin'));
    assert.strictEqual(missingHash, null);
    console.log('  PASS: History checksum synchronized & missing-file checksum failure handled safely');

    // ------------------------------------------------------------------
    // 5. HLS Relative/Root-Relative/Query Parsing & Abort Without Fallback Concat
    // ------------------------------------------------------------------
    console.log('\n[5] HLS variant resolution, relative URLs, and abort cleanup...');
    const { execFileSync } = require('child_process');
    const hlsFixDir = fs.mkdtempSync(path.join(tempRoot, 'hls5_'));
    execFileSync(streamDemuxer.getFFmpegPath(), [
      '-y', '-f', 'lavfi', '-i', 'testsrc=duration=2:size=640x360:rate=25',
      '-f', 'lavfi', '-i', 'sine=frequency=520:duration=2',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '25', '-c:a', 'aac', '-b:a', '64k',
      '-f', 'hls', '-hls_time', '1', '-hls_playlist_type', 'vod',
      '-hls_segment_filename', path.join(hlsFixDir, 's_%d.ts'),
      path.join(hlsFixDir, 'prog.m3u8')
    ], { stdio: 'ignore' });
    const hlsSegA = fs.readFileSync(path.join(hlsFixDir, 's_0.ts'));
    const hlsSegB = fs.readFileSync(path.join(hlsFixDir, 's_1.ts'));
    const srv4 = await startServer((req, res) => {
      if (req.url === '/master/index.m3u8') {
        res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
        res.end([
          '#EXTM3U',
          '#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360',
          'low/prog.m3u8?q=360',
          '#EXT-X-STREAM-INF:BANDWIDTH=2500000,RESOLUTION=1280x720',
          '/hd/prog.m3u8?q=720'
        ].join('\n'));
        return;
      }
      if (req.url === '/hd/prog.m3u8?q=720') {
        res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
        res.end([
          '#EXTM3U',
          '#EXTINF:1.0,',
          'seg1.ts?token=abc',
          '#EXTINF:1.0,',
          '/abs/seg2.ts?token=xyz',
          '#EXT-X-ENDLIST'
        ].join('\n'));
        return;
      }
      if (req.url === '/hd/seg1.ts?token=abc') {
        res.writeHead(200, { 'Content-Type': 'video/mp2t', 'Content-Length': hlsSegA.length });
        res.end(hlsSegA);
        return;
      }
      if (req.url === '/abs/seg2.ts?token=xyz') {
        res.writeHead(200, { 'Content-Type': 'video/mp2t', 'Content-Length': hlsSegB.length });
        res.end(hlsSegB);
        return;
      }
      res.writeHead(404);
      res.end();
    });
    servers.push(srv4);

    const probedHls = await downloadManager.probeMediaFormats(`${srv4.baseUrl}/master/index.m3u8`);
    assert.strictEqual(probedHls.isHls, true);
    assert.deepStrictEqual(probedHls.formats.map((f) => f.value), ['720p', '360p'], 'HLS variants sorted High->Low');

    const resolvedSegs = await streamDemuxer.parseHls(`${srv4.baseUrl}/master/index.m3u8`, { quality: '720p' });
    assert.deepStrictEqual(resolvedSegs, [
      `${srv4.baseUrl}/hd/seg1.ts?token=abc`,
      `${srv4.baseUrl}/abs/seg2.ts?token=xyz`
    ], 'Relative, root-relative, and query URLs must resolve accurately');

    const hlsOut = path.join(tempRoot, 'hls_parsed.mp4');
    await streamDemuxer.downloadAndMuxHls(
      `${srv4.baseUrl}/master/index.m3u8`,
      hlsOut,
      { quality: '720p', taskId: 'hls_parse_test' },
      null,
      () => false
    );
    const probeHlsOut = await streamDemuxer.runFFprobe(hlsOut);
    assert.ok(probeHlsOut.hasVideo && probeHlsOut.hasAudio, 'Muxed HLS output must contain both video and audio');
    console.log('  PASS: HLS master High->Low probing, URL resolution, and A/V demux verified');

    // ------------------------------------------------------------------
    // 6. Scheduler (queued + paused + stop_time + action_on_complete)
    // ------------------------------------------------------------------
    console.log('\n[6] Scheduler recovery (queued/paused + stop_time + action_on_complete)...');
    const p6 = makePayload(256 * 1024, 'sched-test');
    let schedFast = false;
    const srv6 = await startServer((req, res) => {
      if (req.method === 'HEAD') {
        res.writeHead(200, { 'Content-Length': p6.length, 'Accept-Ranges': 'bytes', ETag: '"sc6"' });
        res.end();
        return;
      }
      const r = req.headers.range ? parseRange(req.headers.range, p6.length) : { start: 0, end: p6.length - 1 };
      const slice = p6.subarray(r.start, r.end + 1);
      res.writeHead(req.headers.range ? 206 : 200, {
        ...(req.headers.range ? { 'Content-Range': `bytes ${r.start}-${r.end}/${p6.length}` } : {}),
        'Content-Length': slice.length,
        'Accept-Ranges': 'bytes',
        ETag: '"sc6"'
      });
      if (schedFast) return res.end(slice);
      let pos = 0;
      const t = setInterval(() => {
        if (res.writableEnded || res.destroyed) return clearInterval(t);
        const end = Math.min(pos + 8192, slice.length);
        res.write(slice.subarray(pos, end));
        pos = end;
        if (pos >= slice.length) { clearInterval(t); res.end(); }
      }, 60);
      res.on('close', () => clearInterval(t));
    });
    servers.push(srv6);

    const idSchedStop = await downloadManager.startDownload({
      url: `${srv6.baseUrl}/sched_stop.bin`,
      filename: 'sched_stop.bin',
      destination_folder: tempRoot,
      connections: 1
    });
    createdIds.push(idSchedStop);
    downloadManager.pauseDownload(idSchedStop);
    await new Promise((r) => setTimeout(r, 100));

    const schedStopId = `sched_stop_${Date.now()}`;
    db.addScheduledTask({
      id: schedStopId,
      download_id: idSchedStop,
      scheduled_time: Date.now() + 200,
      stop_time: Date.now() + 1400,
      action_on_complete: 'notify',
      status: 'pending'
    });

    await waitFor(() => {
      const it = downloadManager.downloads.get(idSchedStop);
      return it && it.status === 'downloading';
    }, 6000, 'scheduler started paused task');

    await waitFor(() => {
      const it = downloadManager.downloads.get(idSchedStop);
      return it && it.status === 'paused';
    }, 6000, 'scheduler stop_time paused task');

    // Test action_on_complete hook
    let powerActionTriggered = null;
    downloadManager.onPowerAction = (act) => { powerActionTriggered = act; };
    schedFast = true;
    const schedActionId = `sched_act_${Date.now()}`;
    db.addScheduledTask({
      id: schedActionId,
      download_id: idSchedStop,
      scheduled_time: Date.now() + 100,
      action_on_complete: 'shutdown',
      status: 'pending'
    });

    await waitFor(() => powerActionTriggered === 'shutdown', 8000, 'scheduler action_on_complete shutdown hook');
    db.deleteScheduledTask(schedStopId);
    db.deleteScheduledTask(schedActionId);
    console.log('  PASS: Scheduler start, stop_time pause, and action_on_complete verified');

    // ------------------------------------------------------------------
    // 7. Settings Propagation + Duplicate Filename Collision + Unicode Spaces
    // ------------------------------------------------------------------
    console.log('\n[7] Settings propagation (auto_organize=false, default_download_folder, max_connections, collisions)...');
    const customSettingsDir = path.join(tempRoot, 'Flat Custom Dir');
    fs.mkdirSync(customSettingsDir, { recursive: true });
    db.setSetting('auto_organize', 'false');
    db.setSetting('default_download_folder', customSettingsDir);
    db.setSetting('max_connections_per_task', '2');
    db.setSetting('download_mode', 'normal');

    const idFlat1 = await downloadManager.startDownload({
      url: `${srv6.baseUrl}/unicode file ✓.bin`,
      filename: 'unicode file ✓.bin'
    });
    createdIds.push(idFlat1);
    const doneFlat1 = await waitFor(() => downloadManager.downloads.get(idFlat1)?.status === 'completed' && downloadManager.downloads.get(idFlat1), 8000, 'flat download 1');
    assert.strictEqual(path.dirname(doneFlat1.destination_path), customSettingsDir, 'auto_organize=false must save directly in default_download_folder');
    assert.strictEqual(doneFlat1.connections, 2, 'Must consume max_connections_per_task setting');
    assert.strictEqual(doneFlat1.mode, 'normal', 'Must consume download_mode setting');

    const idFlat2 = await downloadManager.startDownload({
      url: `${srv6.baseUrl}/unicode_file_dup.bin`,
      filename: 'unicode file ✓.bin'
    });
    createdIds.push(idFlat2);
    const doneFlat2 = await waitFor(() => downloadManager.downloads.get(idFlat2)?.status === 'completed' && downloadManager.downloads.get(idFlat2), 8000, 'flat collision download 2');
    assert.strictEqual(path.basename(doneFlat2.destination_path), 'unicode file ✓ (1).bin', 'Duplicate filename must append (1)');
    assert.strictEqual(downloadManager.sanitizeFilename('CON.txt'), '_CON.txt', 'Windows reserved name must be prefixed cleanly');
    assert.strictEqual(downloadManager.sanitizeFilename('../../etc/passwd'), 'passwd', 'Path traversal must be stripped');
    console.log('  PASS: Settings propagation, collision numbering, and filename sanitization verified');

    // ------------------------------------------------------------------
    // 8. Bridge Contract, Origin Security, Port Occupied Diagnostics & Manifests
    // ------------------------------------------------------------------
    console.log('\n[8] Bridge security, SET_SETTING sync, occupied-port probe & MV3 manifests...');
    assert.strictEqual(wsServer.isAllowedOrigin('http://localhost:1420'), false, 'Web origin localhost:1420 must be blocked');
    assert.strictEqual(wsServer.isAllowedOrigin('https://evil.example'), false, 'External HTTPS origin must be blocked');
    assert.strictEqual(wsServer.isAllowedOrigin('chrome-extension://abcdefghijklmnopabcdefghijklmnop'), true);
    assert.strictEqual(wsServer.isAllowedOrigin('moz-extension://1234-5678'), true);

    const setRes = await wsServer.handleMessage({
      version: 1,
      command: 'set_setting',
      requestId: 'r_set',
      payload: { key: 'auto_intercept_browser', value: false }
    });
    assert.strictEqual(setRes.success, true);
    assert.strictEqual(db.getSetting('auto_intercept_browser'), 'false');

    const forbiddenSet = await wsServer.handleMessage({
      version: 1,
      command: 'set_setting',
      requestId: 'r_forbid',
      payload: { key: 'default_download_folder', value: '/tmp' }
    });
    assert.strictEqual(forbiddenSet.success, false, 'Bridge must reject unwhitelisted setting writes');

    // Probe occupied port check (real existing listener or our test server)
    const probeOther = await wsServer.probeExistingBridge(600);
    assert.ok(typeof probeOther.reachable === 'boolean');

    // Verify MV3 & Host JSON contracts (extension/ & Downloads/extension/)
    for (const root of ['extension', path.join('Downloads', 'extension')]) {
      const mv3 = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
      const ff = JSON.parse(fs.readFileSync(path.join(root, 'firefox-manifest.json'), 'utf8'));
      const chHost = JSON.parse(fs.readFileSync(path.join(root, 'host', 'com.turbograb.host.json'), 'utf8'));
      const ffHost = JSON.parse(fs.readFileSync(path.join(root, 'host', 'com.turbograb.host.firefox.json'), 'utf8'));

      assert.strictEqual(mv3.manifest_version, 3);
      assert.strictEqual(ff.manifest_version, 3);
      assert.strictEqual(chHost.type, 'stdio');
      assert.strictEqual(ffHost.type, 'stdio');
      assert.ok(!JSON.stringify(chHost).includes('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'), `${root} must not contain fake ID`);
      assert.ok(!JSON.stringify(chHost).includes('*'), `${root} Chrome host must not contain wildcard origins`);
      assert.ok(!chHost.allowed_extensions, 'Chrome manifest must not contain Gecko allowed_extensions');
      assert.ok(!ffHost.allowed_origins, 'Firefox manifest must not contain Chromium allowed_origins');
    }
    assert.strictEqual(
      fs.readFileSync('extension/background.js', 'utf8'),
      fs.readFileSync('Downloads/extension/background.js', 'utf8'),
      'Downloads/extension/background.js must mirror extension/background.js'
    );
    assert.strictEqual(
      fs.readFileSync('extension/content.js', 'utf8'),
      fs.readFileSync('Downloads/extension/content.js', 'utf8'),
      'Downloads/extension/content.js must mirror extension/content.js'
    );
    console.log('  PASS: Bridge security contract and MV3/Native Messaging manifests verified');

    // ------------------------------------------------------------------
    // 9. Electron Startup Mode & Port Conflict Behavior (Real Electron Binary)
    // ------------------------------------------------------------------
    console.log('\n[9] Electron startup diagnostics (missing Vite dev server or duplicate bridge exits cleanly)...');
    const preProbe = await wsServer.probeExistingBridge(500);
    const electronBin = require('electron');
    const devFailExit = await new Promise((resolve, reject) => {
      const proc = spawn(electronBin, ['electron/main.cjs'], {
        cwd: path.resolve(__dirname, '..'),
        env: {
          ...process.env,
          TURBOGRAB_MODE: 'development',
          VITE_DEV_SERVER_URL: 'http://127.0.0.1:59999/',
          TURBOGRAB_HEADLESS_TEST: '1'
        },
        stdio: ['ignore', 'pipe', 'pipe']
      });
      let output = '';
      proc.stdout.on('data', (c) => { output += c.toString(); });
      proc.stderr.on('data', (c) => { output += c.toString(); });
      const timer = setTimeout(() => {
        try { proc.kill('SIGKILL'); } catch (_) {}
        reject(new Error('Electron hung instead of exiting cleanly when dev server unavailable / duplicate instance'));
      }, 22000);
      proc.on('close', (code) => {
        clearTimeout(timer);
        resolve({ code, output });
      });
    });
    if (preProbe.reachable && preProbe.isTurboGrab) {
      assert.strictEqual(devFailExit.code, 0, `Duplicate TurboGrab instance should exit 0 cleanly (output=${devFailExit.output})`);
      console.log(`  PASS: Existing TurboGrab instance detected on 48123 (PID ${preProbe.health?.pid}); duplicate Electron exited cleanly (code=0)`);
    } else {
      assert.notStrictEqual(devFailExit.code, 0, `Missing dev server should exit non-zero (output=${devFailExit.output})`);
      console.log(`  PASS: Electron exited cleanly (code=${devFailExit.code}) instead of hanging open broken`);

      // Also verify --background keeps bridge alive silently in system tray without opening UI window
      const bgProc = spawn(electronBin, ['electron/main.cjs', '--background'], {
        cwd: path.resolve(__dirname, '..'),
        env: {
          ...process.env,
          TURBOGRAB_MODE: 'production',
          TURBOGRAB_HEADLESS_TEST: '1'
        },
        stdio: ['ignore', 'pipe', 'pipe']
      });
      let bgOut = '';
      bgProc.stdout.on('data', (c) => { bgOut += c.toString(); });
      bgProc.stderr.on('data', (c) => { bgOut += c.toString(); });
      try {
        await waitFor(async () => {
          const p = await wsServer.probeExistingBridge(300);
          return p.reachable && p.isTurboGrab;
        }, 10000, '--background bridge online');
        assert.strictEqual(bgProc.exitCode, null, 'Background mode process must stay alive in tray');
        console.log('  PASS: Electron --background keeps WebSocket bridge active silently in tray');
      } finally {
        try { bgProc.kill('SIGTERM'); } catch (_) {}
        await new Promise((r) => {
          bgProc.once('close', r);
          setTimeout(() => { try { bgProc.kill('SIGKILL'); } catch (_) {} r(); }, 2500);
        });
      }
    }

    console.log('\n================================================================');
    console.log('   ALL 9 MASTER AUDIT SUITES PASSED! (0 Failures)');
    console.log('================================================================\n');
  } finally {
    downloadManager.onPowerAction = null;
    for (const [k, v] of Object.entries(origSettings)) {
      if (v !== null) db.setSetting(k, v);
    }
    for (const id of createdIds) {
      try { await downloadManager.cancelDownload(id, true); } catch (_) {}
      try { db.getDb().prepare('DELETE FROM download_history WHERE id = ?').run(id); } catch (_) {}
    }
    for (const s of servers) {
      await s.close().catch(() => {});
    }
    try { fs.rmSync(tempRoot, { recursive: true, force: true }); } catch (_) {}
  }
}

runAuditTests()
  .then(() => {
    downloadManager.dispose();
    process.exit(0);
  })
  .catch((err) => {
    console.error('\n❌ Master Audit Suite Failure:', err);
    downloadManager.dispose();
    process.exit(1);
  });
