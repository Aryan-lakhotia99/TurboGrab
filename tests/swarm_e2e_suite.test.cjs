const assert = require('assert');
const path = require('path');
const fs = require('fs');
const os = require('os');
const http = require('http');
const crypto = require('crypto');

const db = require('../electron/engine/db.cjs');
const downloadManager = require('../electron/engine/downloadManager.cjs');
const wsServer = require('../electron/engine/wsServer.cjs');

function sha256Buffer(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function sha256File(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', reject);
  });
}

function makeDeterministicPayload(sizeBytes, seedLabel) {
  const buf = Buffer.allocUnsafe(sizeBytes);
  const block = crypto.createHash('sha256').update(seedLabel).digest();
  for (let offset = 0; offset < sizeBytes; offset += block.length) {
    const len = Math.min(block.length, sizeBytes - offset);
    block.copy(buf, offset, 0, len);
    // Mix offset bytes so every 32-byte block is distinct across the file
    if (len >= 4) {
      buf.writeUInt32BE((offset >>> 0), offset);
    }
  }
  return buf;
}

function parseRangeHeader(rangeHeader, totalLength) {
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

async function waitForDownload(taskId, predicate, timeoutMs = 20000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const item = downloadManager.downloads.get(taskId);
    if (predicate(item)) return item;
    if (item && item.status === 'error') {
      throw new Error(`Download ${taskId} failed: ${item.error_message || 'unknown error'}`);
    }
    await new Promise((r) => setTimeout(r, 40));
  }
  const latest = downloadManager.downloads.get(taskId);
  throw new Error(`Timed out waiting for download ${taskId} (status=${latest ? latest.status : 'missing'}, downloaded=${latest ? latest.downloaded_bytes : 0})`);
}

async function startHttpServer(handler) {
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

function cleanupTaskRecord(taskId) {
  if (!taskId) return;
  try {
    downloadManager.cancelDownload(taskId, true);
  } catch (_) {}
  try {
    db.getDb().prepare('DELETE FROM download_history WHERE id = ?').run(taskId);
  } catch (_) {}
}

async function runTests() {
  console.log('================================================================');
  console.log('   TurboGrab End-to-End Engine & Bridge Verification Suite');
  console.log('================================================================');

  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'turbograb_swarm_e2e_'));
  const origAskLocation = db.getSetting('ask_download_location');
  const servers = [];
  const createdTaskIds = [];

  try {
    // ------------------------------------------------------------------
    // Test 1: Multi-chunk 206 Partial Content (>= 2MB), SHA-256 & timing
    // ------------------------------------------------------------------
    console.log('\n[Test 1] Multi-chunk 206 Partial Content (>= 2MB) + SHA-256 + throughput...');
    const payload1 = makeDeterministicPayload(2.5 * 1024 * 1024, 'test1-multipart');
    const expectedHash1 = sha256Buffer(payload1);
    const rangeHeadersSeen = [];
    let inflightRanges = 0;
    let maxConcurrentRanges = 0;

    const srv1 = await startHttpServer((req, res) => {
      if (req.method === 'HEAD') {
        res.writeHead(200, {
          'Content-Length': payload1.length,
          'Accept-Ranges': 'bytes',
          'Content-Type': 'application/octet-stream'
        });
        res.end();
        return;
      }

      if (req.headers.range) {
        const range = parseRangeHeader(req.headers.range, payload1.length);
        if (!range) {
          res.writeHead(416, { 'Content-Range': `bytes */${payload1.length}` });
          res.end();
          return;
        }
        rangeHeadersSeen.push(req.headers.range);
        inflightRanges++;
        if (inflightRanges > maxConcurrentRanges) maxConcurrentRanges = inflightRanges;

        const slice = payload1.subarray(range.start, range.end + 1);
        res.writeHead(206, {
          'Content-Range': `bytes ${range.start}-${range.end}/${payload1.length}`,
          'Content-Length': slice.length,
          'Accept-Ranges': 'bytes',
          'Content-Type': 'application/octet-stream'
        });
        // Small delay on first write encourages overlapping parallel worker requests
        setTimeout(() => {
          res.end(slice, () => {
            inflightRanges--;
          });
        }, 15);
        return;
      }

      res.writeHead(200, { 'Content-Length': payload1.length, 'Accept-Ranges': 'bytes' });
      res.end(payload1);
    });
    servers.push(srv1);

    const t1Start = Date.now();
    const taskId1 = await downloadManager.startDownload({
      url: `${srv1.baseUrl}/multipart_payload.bin`,
      filename: 'multipart_payload.bin',
      destination_folder: tempRoot,
      connections: 8,
      mode: 'high_speed'
    });
    createdTaskIds.push(taskId1);

    const item1 = await waitForDownload(taskId1, (i) => i && i.status === 'completed');
    const t1Ms = Math.max(1, Date.now() - t1Start);
    const mbPerSec1 = ((payload1.length / (1024 * 1024)) / (t1Ms / 1000)).toFixed(2);

    assert.ok(fs.existsSync(item1.destination_path), 'Test 1 destination file must exist');
    assert.ok(!fs.existsSync(`${item1.destination_path}.part`), 'Test 1 .part file must be removed');
    assert.strictEqual(item1.total_bytes, payload1.length, 'Test 1 total_bytes must match payload');
    assert.strictEqual(item1.downloaded_bytes, payload1.length, 'Test 1 downloaded_bytes must match payload');
    assert.ok(rangeHeadersSeen.length >= 4, `Expected >= 4 Range requests, saw ${rangeHeadersSeen.length}`);
    assert.ok(maxConcurrentRanges >= 2, `Expected parallel Range requests, max concurrent was ${maxConcurrentRanges}`);

    const actualHash1 = await sha256File(item1.destination_path);
    assert.strictEqual(actualHash1, expectedHash1, 'Test 1 SHA-256 mismatch');
    console.log(`  PASS: ${(payload1.length / (1024 * 1024)).toFixed(2)} MB in ${t1Ms}ms (${mbPerSec1} MB/s), ${rangeHeadersSeen.length} Range requests (max parallel=${maxConcurrentRanges}), SHA-256=${actualHash1.slice(0, 16)}...`);

    // ------------------------------------------------------------------
    // Test 2: 405/403 on HEAD + 200 OK without Accept-Ranges -> single-stream fallback
    // ------------------------------------------------------------------
    console.log('\n[Test 2] HEAD 405/403 + 200 OK without Accept-Ranges -> single-stream fallback...');
    const payload2 = makeDeterministicPayload(768 * 1024, 'test2-fallback');
    const expectedHash2 = sha256Buffer(payload2);

    for (const headRejectStatus of [405, 403]) {
      let getCount = 0;
      const srv2 = await startHttpServer((req, res) => {
        if (req.method === 'HEAD') {
          res.writeHead(headRejectStatus, { 'Content-Type': 'text/plain' });
          res.end();
          return;
        }
        getCount++;
        // Ignore Range header and do not advertise Accept-Ranges
        res.writeHead(200, {
          'Content-Length': payload2.length,
          'Content-Type': 'application/octet-stream'
        });
        res.end(payload2);
      });
      servers.push(srv2);

      const taskId2 = await downloadManager.startDownload({
        url: `${srv2.baseUrl}/fallback_${headRejectStatus}.bin`,
        filename: `fallback_${headRejectStatus}.bin`,
        destination_folder: tempRoot,
        connections: 8,
        mode: 'high_speed'
      });
      createdTaskIds.push(taskId2);

      const item2 = await waitForDownload(taskId2, (i) => i && i.status === 'completed');
      assert.ok(fs.existsSync(item2.destination_path), `Test 2 (${headRejectStatus}) output must exist`);
      assert.ok(!fs.existsSync(`${item2.destination_path}.part`), `Test 2 (${headRejectStatus}) .part must be gone`);
      assert.ok(getCount >= 2, 'Expected probe GET Range=0-0 followed by fallback single-stream GET');
      const actualHash2 = await sha256File(item2.destination_path);
      assert.strictEqual(actualHash2, expectedHash2, `Test 2 (${headRejectStatus}) SHA-256 mismatch`);
      console.log(`  PASS: HEAD ${headRejectStatus} + 200 OK fallback completed cleanly (${getCount} GETs), SHA-256=${actualHash2.slice(0, 16)}...`);
    }

    // ------------------------------------------------------------------
    // Test 3: 302 -> 307 redirect chain + RFC 5987 filename* + destination_folder preservation
    // ------------------------------------------------------------------
    console.log('\n[Test 3] Multi-hop 302 -> 307 redirect + RFC 5987 Content-Disposition + custom folder...');
    const payload3 = makeDeterministicPayload(900 * 1024, 'test3-redirect-rfc5987');
    const expectedHash3 = sha256Buffer(payload3);
    const customSubDir = path.join(tempRoot, 'custom_reports_dir');
    fs.mkdirSync(customSubDir, { recursive: true });

    const srv3 = await startHttpServer((req, res) => {
      if (req.url === '/start') {
        res.writeHead(302, { Location: '/hop-307' });
        res.end();
        return;
      }
      if (req.url === '/hop-307') {
        res.writeHead(307, { Location: '/final-report' });
        res.end();
        return;
      }
      if (req.url === '/final-report') {
        const headers = {
          'Content-Disposition': "attachment; filename*=UTF-8''Test%20Report%20%E2%9C%93.pdf",
          'Content-Type': 'application/pdf',
          'Accept-Ranges': 'bytes'
        };
        if (req.method === 'HEAD') {
          res.writeHead(200, { ...headers, 'Content-Length': payload3.length });
          res.end();
          return;
        }
        if (req.headers.range) {
          const range = parseRangeHeader(req.headers.range, payload3.length);
          const slice = payload3.subarray(range.start, range.end + 1);
          res.writeHead(206, {
            ...headers,
            'Content-Range': `bytes ${range.start}-${range.end}/${payload3.length}`,
            'Content-Length': slice.length
          });
          res.end(slice);
          return;
        }
        res.writeHead(200, { ...headers, 'Content-Length': payload3.length });
        res.end(payload3);
        return;
      }
      res.writeHead(404);
      res.end('Not Found');
    });
    servers.push(srv3);

    const taskId3 = await downloadManager.startDownload({
      url: `${srv3.baseUrl}/start`,
      filename: 'initial_placeholder.bin',
      destination_folder: customSubDir,
      connections: 4,
      mode: 'high_speed'
    });
    createdTaskIds.push(taskId3);

    const item3 = await waitForDownload(taskId3, (i) => i && i.status === 'completed');
    assert.strictEqual(path.basename(item3.destination_path), 'Test Report ✓.pdf', 'RFC 5987 filename must be decoded');
    assert.strictEqual(path.dirname(item3.destination_path), customSubDir, 'Custom destination_folder must be preserved');
    assert.ok(fs.existsSync(item3.destination_path), 'Redirected file must exist on disk');
    assert.ok(!fs.existsSync(`${item3.destination_path}.part`), 'No leftover .part file allowed');
    const actualHash3 = await sha256File(item3.destination_path);
    assert.strictEqual(actualHash3, expectedHash3, 'Test 3 SHA-256 mismatch');
    console.log(`  PASS: Resolved filename="${item3.filename}" in "${customSubDir}", SHA-256=${actualHash3.slice(0, 16)}...`);

    // ------------------------------------------------------------------
    // Test 4: Protected endpoint requiring Cookie, Referer, User-Agent
    // ------------------------------------------------------------------
    console.log('\n[Test 4] Protected endpoint enforcing Cookie, Referer, and User-Agent...');
    const payload4 = makeDeterministicPayload(1.1 * 1024 * 1024, 'test4-auth-headers');
    const expectedHash4 = sha256Buffer(payload4);
    const expectedCookie = 'session=tok_9988; theme=dark';
    const expectedReferer = 'https://members.example.com/vault';
    const expectedUa = 'TurboGrab-ProtectedTest/3.1';
    let authHits = 0;

    const srv4 = await startHttpServer((req, res) => {
      const okCookie = (req.headers.cookie || '').includes('session=tok_9988');
      const okRef = req.headers.referer === expectedReferer;
      const okUa = req.headers['user-agent'] === expectedUa;
      if (!okCookie || !okRef || !okUa) {
        res.writeHead(403, { 'Content-Type': 'text/plain' });
        res.end('Forbidden: missing required headers');
        return;
      }
      authHits++;
      if (req.method === 'HEAD') {
        res.writeHead(200, {
          'Content-Length': payload4.length,
          'Accept-Ranges': 'bytes',
          'Content-Type': 'application/octet-stream'
        });
        res.end();
        return;
      }
      if (req.headers.range) {
        const range = parseRangeHeader(req.headers.range, payload4.length);
        const slice = payload4.subarray(range.start, range.end + 1);
        res.writeHead(206, {
          'Content-Range': `bytes ${range.start}-${range.end}/${payload4.length}`,
          'Content-Length': slice.length,
          'Accept-Ranges': 'bytes'
        });
        res.end(slice);
        return;
      }
      res.writeHead(200, { 'Content-Length': payload4.length, 'Accept-Ranges': 'bytes' });
      res.end(payload4);
    });
    servers.push(srv4);

    const taskId4 = await downloadManager.startDownload({
      url: `${srv4.baseUrl}/protected.bin`,
      filename: 'protected.bin',
      destination_folder: tempRoot,
      cookies: expectedCookie,
      referrer: expectedReferer,
      user_agent: expectedUa,
      connections: 4,
      mode: 'high_speed'
    });
    createdTaskIds.push(taskId4);

    const item4 = await waitForDownload(taskId4, (i) => i && i.status === 'completed');
    assert.ok(authHits >= 5, `Expected probe + 4 range requests authenticated, got ${authHits}`);
    const actualHash4 = await sha256File(item4.destination_path);
    assert.strictEqual(actualHash4, expectedHash4, 'Test 4 SHA-256 mismatch');
    console.log(`  PASS: ${authHits} authenticated requests (HEAD + Range workers), SHA-256=${actualHash4.slice(0, 16)}...`);

    // ------------------------------------------------------------------
    // Test 5a: Mid-chunk dropped socket recovery via retry/resume
    // ------------------------------------------------------------------
    console.log('\n[Test 5a] Mid-chunk dropped socket recovery via automatic retry...');
    const payload5a = makeDeterministicPayload(1.2 * 1024 * 1024, 'test5a-drop');
    const expectedHash5a = sha256Buffer(payload5a);
    let droppedOnce = false;

    const srv5a = await startHttpServer((req, res) => {
      if (req.method === 'HEAD') {
        res.writeHead(200, {
          'Content-Length': payload5a.length,
          'Accept-Ranges': 'bytes'
        });
        res.end();
        return;
      }
      if (req.headers.range) {
        const range = parseRangeHeader(req.headers.range, payload5a.length);
        const slice = payload5a.subarray(range.start, range.end + 1);
        res.writeHead(206, {
          'Content-Range': `bytes ${range.start}-${range.end}/${payload5a.length}`,
          'Content-Length': slice.length,
          'Accept-Ranges': 'bytes'
        });
        if (!droppedOnce && slice.length > 65536) {
          droppedOnce = true;
          res.write(slice.subarray(0, 32768), () => {
            res.socket.destroy();
          });
          return;
        }
        res.end(slice);
        return;
      }
      res.writeHead(200, { 'Content-Length': payload5a.length, 'Accept-Ranges': 'bytes' });
      res.end(payload5a);
    });
    servers.push(srv5a);

    const taskId5a = await downloadManager.startDownload({
      url: `${srv5a.baseUrl}/drop_mid_chunk.bin`,
      filename: 'drop_mid_chunk.bin',
      destination_folder: tempRoot,
      connections: 4,
      mode: 'high_speed'
    });
    createdTaskIds.push(taskId5a);

    const item5a = await waitForDownload(taskId5a, (i) => i && i.status === 'completed');
    assert.strictEqual(droppedOnce, true, 'Server must have dropped socket once');
    assert.ok((item5a.retry_count || 0) >= 1, 'Engine must record retry after dropped socket');
    const actualHash5a = await sha256File(item5a.destination_path);
    assert.strictEqual(actualHash5a, expectedHash5a, 'Test 5a SHA-256 mismatch');
    console.log(`  PASS: Recovered from mid-chunk socket drop (retries=${item5a.retry_count}), SHA-256=${actualHash5a.slice(0, 16)}...`);

    // ------------------------------------------------------------------
    // Test 5b: Explicit pauseDownload() + resumeDownload()
    // ------------------------------------------------------------------
    console.log('\n[Test 5b] Explicit pauseDownload() + resumeDownload() byte-exact completion...');
    const payload5b = makeDeterministicPayload(1.2 * 1024 * 1024, 'test5b-pause-resume');
    const expectedHash5b = sha256Buffer(payload5b);
    let throttleStream = true;

    const srv5b = await startHttpServer((req, res) => {
      if (req.method === 'HEAD') {
        res.writeHead(200, {
          'Content-Length': payload5b.length,
          'Accept-Ranges': 'bytes',
          'ETag': '"pause-resume-v1"'
        });
        res.end();
        return;
      }
      const range = req.headers.range
        ? parseRangeHeader(req.headers.range, payload5b.length)
        : { start: 0, end: payload5b.length - 1 };
      const slice = payload5b.subarray(range.start, range.end + 1);
      res.writeHead(req.headers.range ? 206 : 200, {
        ...(req.headers.range ? { 'Content-Range': `bytes ${range.start}-${range.end}/${payload5b.length}` } : {}),
        'Content-Length': slice.length,
        'Accept-Ranges': 'bytes',
        'ETag': '"pause-resume-v1"'
      });

      if (!throttleStream) {
        res.end(slice);
        return;
      }

      let pos = 0;
      const chunkSz = 32768;
      const timer = setInterval(() => {
        if (res.writableEnded || res.destroyed) {
          clearInterval(timer);
          return;
        }
        const nextEnd = Math.min(pos + chunkSz, slice.length);
        res.write(slice.subarray(pos, nextEnd));
        pos = nextEnd;
        if (pos >= slice.length) {
          clearInterval(timer);
          res.end();
        }
      }, 25);
      res.on('close', () => clearInterval(timer));
    });
    servers.push(srv5b);

    const taskId5b = await downloadManager.startDownload({
      url: `${srv5b.baseUrl}/pause_resume.bin`,
      filename: 'pause_resume.bin',
      destination_folder: tempRoot,
      connections: 4,
      mode: 'high_speed'
    });
    createdTaskIds.push(taskId5b);

    const midItem = await waitForDownload(
      taskId5b,
      (i) => i && i.status === 'downloading' && i.downloaded_bytes >= 65536
    );
    const bytesAtPauseTrigger = midItem.downloaded_bytes;
    downloadManager.pauseDownload(taskId5b);
    await new Promise((r) => setTimeout(r, 150));

    const pausedItem = downloadManager.downloads.get(taskId5b);
    assert.strictEqual(pausedItem.status, 'paused', 'Item status must be paused');
    assert.ok(pausedItem.downloaded_bytes > 0 && pausedItem.downloaded_bytes < payload5b.length, 'Paused download must have partial progress');
    assert.ok(fs.existsSync(`${pausedItem.destination_path}.part`), '.part staging file must exist while paused');

    throttleStream = false;
    downloadManager.resumeDownload(taskId5b);
    const completed5b = await waitForDownload(taskId5b, (i) => i && i.status === 'completed');
    assert.ok(!fs.existsSync(`${completed5b.destination_path}.part`), '.part must be removed after resume completion');
    const actualHash5b = await sha256File(completed5b.destination_path);
    assert.strictEqual(actualHash5b, expectedHash5b, 'Test 5b SHA-256 mismatch');
    console.log(`  PASS: Paused at ${bytesAtPauseTrigger} bytes, resumed cleanly to ${completed5b.downloaded_bytes} bytes, SHA-256=${actualHash5b.slice(0, 16)}...`);

    // ------------------------------------------------------------------
    // Test 5c: HLS (.m3u8) video stream pause/resume preserves segments
    // ------------------------------------------------------------------
    console.log('\n[Test 5c] HLS (.m3u8) video pause/resume preserves segments without restarting...');
    const { execFileSync } = require('child_process');
    const streamDemuxer = require('../electron/engine/streamDemuxer.cjs');
    const hlsFixtureDir = fs.mkdtempSync(path.join(tempRoot, 'hls_src_'));
    execFileSync(streamDemuxer.getFFmpegPath(), [
      '-y', '-f', 'lavfi', '-i', 'testsrc=duration=8:size=320x180:rate=25',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=8',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '25', '-c:a', 'aac', '-b:a', '64k',
      '-f', 'hls', '-hls_time', '1', '-hls_playlist_type', 'vod',
      '-hls_segment_filename', path.join(hlsFixtureDir, 'seg_%d.ts'),
      path.join(hlsFixtureDir, 'playlist.m3u8')
    ], { stdio: 'ignore' });
    const hlsSegments = Array.from({ length: 8 }, (_, idx) =>
      fs.readFileSync(path.join(hlsFixtureDir, `seg_${idx}.ts`))
    );
    const hlsSegmentHits = new Map();
    let delayHlsSegs = true;

    const srv5c = await startHttpServer((req, res) => {
      if (req.url === '/playlist.m3u8') {
        const lines = ['#EXTM3U', '#EXT-X-VERSION:3', '#EXT-X-TARGETDURATION:2'];
        for (let i = 0; i < hlsSegments.length; i++) {
          lines.push('#EXTINF:1.0,');
          lines.push(`/seg_${i}.ts`);
        }
        lines.push('#EXT-X-ENDLIST');
        res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
        res.end(lines.join('\n'));
        return;
      }
      const m = req.url.match(/^\/seg_(\d+)\.ts$/);
      if (m) {
        const idx = parseInt(m[1], 10);
        hlsSegmentHits.set(idx, (hlsSegmentHits.get(idx) || 0) + 1);
        const buf = hlsSegments[idx];
        const sendSeg = () => {
          res.writeHead(200, { 'Content-Type': 'video/mp2t', 'Content-Length': buf.length });
          res.end(buf);
        };
        if (delayHlsSegs && idx >= 4) {
          setTimeout(sendSeg, 200);
        } else {
          sendSeg();
        }
        return;
      }
      res.writeHead(404);
      res.end();
    });
    servers.push(srv5c);

    const taskId5c = await downloadManager.startDownload({
      url: `${srv5c.baseUrl}/playlist.m3u8`,
      filename: 'hls_video_resume.mp4',
      destination_folder: tempRoot,
      is_stream: true
    });
    createdTaskIds.push(taskId5c);

    await waitForDownload(
      taskId5c,
      (i) => i && (i.status === 'demuxing' || i.status === 'downloading') && i.downloaded_bytes > 0 && (hlsSegmentHits.get(3) || 0) > 0
    );
    await new Promise((r) => setTimeout(r, 80));
    downloadManager.pauseDownload(taskId5c);
    await new Promise((r) => setTimeout(r, 250));

    const paused5c = downloadManager.downloads.get(taskId5c);
    assert.strictEqual(paused5c.status, 'paused', 'HLS task must be paused');
    const hitsBeforeResume = new Map(hlsSegmentHits);
    const safeHlsId = String(taskId5c).replace(/[^a-zA-Z0-9_-]/g, '_');
    const hlsTempDir = path.join(tempRoot, `.turbograb_tmp_${safeHlsId}`);
    assert.ok(fs.existsSync(hlsTempDir), 'HLS temp segment dir must be preserved while paused');

    delayHlsSegs = false;
    downloadManager.resumeDownload(taskId5c);
    const completed5c = await waitForDownload(taskId5c, (i) => i && i.status === 'completed');
    assert.ok(!fs.existsSync(hlsTempDir), 'HLS temp segment dir must be cleaned up after completion');
    // Any segment already cached on disk before pause must NOT be re-fetched on resume
    const videoSegDir = path.join(hlsTempDir, 'video');
    for (let i = 0; i < 4; i++) {
      if ((hitsBeforeResume.get(i) || 0) > 0) {
        assert.strictEqual(
          hlsSegmentHits.get(i),
          hitsBeforeResume.get(i),
          `Segment ${i} must not be re-downloaded after pause/resume`
        );
      }
    }
    assert.ok(fs.existsSync(completed5c.destination_path), 'Completed HLS output must exist');
    const probe5c = await streamDemuxer.runFFprobe(completed5c.destination_path);
    assert.ok(probe5c.hasVideo && probe5c.hasAudio, 'Resumed HLS output must contain BOTH video and audio streams');
    console.log(`  PASS: HLS paused, preserved ${hlsTempDir}, skipped completed segments on resume, A/V verified (${probe5c.videoStreams[0].codec_name}+${probe5c.audioStreams[0].codec_name}, ${probe5c.duration.toFixed(1)}s)`);

    // ------------------------------------------------------------------
    // Test 5d: Resumable track Range resume (YouTube 2-stage track primitive)
    // ------------------------------------------------------------------
    console.log('\n[Test 5d] Resumable track downloadResumableTrackToFile() pause/resume...');
    const trackPayload = makeDeterministicPayload(1024 * 1024, 'test5d-yt-track');
    const expectedTrackHash = sha256Buffer(trackPayload);
    const trackRangesSeen = [];
    let stallAfterFirstChunk = true;

    const srv5d = await startHttpServer((req, res) => {
      trackRangesSeen.push(req.headers.range || 'FULL');
      const range = req.headers.range
        ? parseRangeHeader(req.headers.range, trackPayload.length)
        : { start: 0, end: trackPayload.length - 1 };
      const slice = trackPayload.subarray(range.start, range.end + 1);
      res.writeHead(req.headers.range ? 206 : 200, {
        ...(req.headers.range ? { 'Content-Range': `bytes ${range.start}-${range.end}/${trackPayload.length}` } : {}),
        'Content-Length': slice.length,
        'Accept-Ranges': 'bytes'
      });

      if (!stallAfterFirstChunk) {
        res.end(slice);
        return;
      }

      let pos = 0;
      const timer = setInterval(() => {
        if (res.writableEnded || res.destroyed) {
          clearInterval(timer);
          return;
        }
        const nextEnd = Math.min(pos + 65536, slice.length);
        res.write(slice.subarray(pos, nextEnd));
        pos = nextEnd;
        if (pos >= slice.length) {
          clearInterval(timer);
          res.end();
        }
      }, 30);
      res.on('close', () => clearInterval(timer));
    });
    servers.push(srv5d);

    const trackFile = path.join(tempRoot, 'yt_track_video.part');
    const abort5d1 = new AbortController();
    let seenBytesBeforePause = 0;
    const p1 = downloadManager.downloadResumableTrackToFile(
      `${srv5d.baseUrl}/videoplayback`,
      trackFile,
      trackPayload.length,
      { 'User-Agent': 'TurboGrab-Test' },
      abort5d1,
      (bytes) => {
        seenBytesBeforePause = bytes;
        if (bytes >= 256 * 1024 && !abort5d1.signal.aborted) {
          abort5d1.abort(new Error('Paused'));
        }
      }
    );
    await assert.rejects(p1, /Paused|Aborted/);
    const pausedSize5d = fs.statSync(trackFile).size;
    assert.ok(pausedSize5d >= 256 * 1024 && pausedSize5d < trackPayload.length, `Staged track must hold partial bytes on disk, got ${pausedSize5d}`);

    stallAfterFirstChunk = false;
    const abort5d2 = new AbortController();
    await downloadManager.downloadResumableTrackToFile(
      `${srv5d.baseUrl}/videoplayback`,
      trackFile,
      trackPayload.length,
      { 'User-Agent': 'TurboGrab-Test' },
      abort5d2,
      null
    );
    assert.strictEqual(trackRangesSeen[1], `bytes=${pausedSize5d}-`, 'Resume request must start at exact paused byte offset');
    assert.strictEqual(await sha256File(trackFile), expectedTrackHash, 'Test 5d resumed track SHA-256 mismatch');
    console.log(`  PASS: Track paused at ${pausedSize5d} bytes (reported ${seenBytesBeforePause}), resumed with Range ${trackRangesSeen[1]}, SHA-256=${expectedTrackHash.slice(0, 16)}...`);

    // ------------------------------------------------------------------
    // Test 6: Simulated Chrome extension handoff via wsServer.handleMessage
    // ------------------------------------------------------------------
    console.log('\n[Test 6] Chrome extension handoff via wsServer.handleMessage (accepted + prompting)...');
    const payload6 = makeDeterministicPayload(640 * 1024, 'test6-ext-handoff');
    const expectedHash6 = sha256Buffer(payload6);
    const handoffHeaders = [];

    const srv6 = await startHttpServer((req, res) => {
      handoffHeaders.push({
        method: req.method,
        cookie: req.headers.cookie,
        referer: req.headers.referer,
        ua: req.headers['user-agent']
      });
      if (req.method === 'HEAD') {
        res.writeHead(200, {
          'Content-Length': payload6.length,
          'Accept-Ranges': 'bytes',
          'Content-Type': 'application/octet-stream'
        });
        res.end();
        return;
      }
      if (req.headers.range) {
        const range = parseRangeHeader(req.headers.range, payload6.length);
        const slice = payload6.subarray(range.start, range.end + 1);
        res.writeHead(206, {
          'Content-Range': `bytes ${range.start}-${range.end}/${payload6.length}`,
          'Content-Length': slice.length,
          'Accept-Ranges': 'bytes'
        });
        res.end(slice);
        return;
      }
      res.writeHead(200, { 'Content-Length': payload6.length, 'Accept-Ranges': 'bytes' });
      res.end(payload6);
    });
    servers.push(srv6);

    // 6a: ask_download_location = 'false' -> accepted + completed file on disk
    db.setSetting('ask_download_location', 'false');
    const handoffFilename = `turbograb_e2e_handoff_${Date.now()}.bin`;
    const ackAccepted = await wsServer.handleMessage({
      version: 1,
      command: 'intercept_download',
      requestId: 'req_e2e',
      payload: {
        url: `${srv6.baseUrl}/${handoffFilename}`,
        filename: handoffFilename,
        referrer: 'https://ext-portal.example.com/item',
        cookies: 'ext_session=abc789',
        user_agent: 'TurboGrab-Chrome-E2E/1.0',
        is_stream: false
      }
    });

    assert.strictEqual(ackAccepted.success, true, 'Handoff ACK success must be true');
    assert.strictEqual(ackAccepted.status, 'accepted', 'Handoff status must be accepted when ask_download_location=false');
    assert.strictEqual(ackAccepted.requestId, 'req_e2e', 'requestId must echo back');
    assert.ok(ackAccepted.download_id, 'ACK must include download_id');
    createdTaskIds.push(ackAccepted.download_id);

    const item6 = await waitForDownload(ackAccepted.download_id, (i) => i && i.status === 'completed');
    assert.ok(fs.existsSync(item6.destination_path), 'Handoff downloaded file must exist on disk');
    const actualHash6 = await sha256File(item6.destination_path);
    assert.strictEqual(actualHash6, expectedHash6, 'Test 6 SHA-256 mismatch');
    assert.ok(
      handoffHeaders.some((h) => h.cookie === 'ext_session=abc789' && h.referer === 'https://ext-portal.example.com/item' && h.ua === 'TurboGrab-Chrome-E2E/1.0'),
      'Extension headers (cookie, referer, user_agent) must be forwarded to server'
    );
    console.log(`  PASS (6a): Extension ACK status=accepted id=${ackAccepted.download_id}, file=${item6.destination_path}, SHA-256=${actualHash6.slice(0, 16)}...`);

    // 6b: ask_download_location = 'true' + setInterceptHandler -> prompting
    db.setSetting('ask_download_location', 'true');
    let promptedPayload = null;
    wsServer.setInterceptHandler((p) => {
      promptedPayload = p;
      return true;
    });

    const ackPrompting = await wsServer.handleMessage({
      version: 1,
      command: 'intercept_download',
      requestId: 'req_e2e_prompt',
      payload: {
        url: `${srv6.baseUrl}/prompt_check.bin`,
        filename: 'prompt_check.bin',
        referrer: 'https://ext-portal.example.com/prompt',
        cookies: 'ext_session=prompt',
        user_agent: 'TurboGrab-Chrome-E2E/1.0',
        is_stream: false
      }
    });

    assert.strictEqual(ackPrompting.success, true, 'Prompting ACK success must be true');
    assert.strictEqual(ackPrompting.status, 'prompting', 'Status must be prompting when ask_download_location=true and handler returns true');
    assert.strictEqual(ackPrompting.requestId, 'req_e2e_prompt');
    assert.ok(promptedPayload && promptedPayload.user_agent === 'TurboGrab-Chrome-E2E/1.0', 'Intercept handler must receive normalized payload');
    console.log('  PASS (6b): ask_download_location=true with setInterceptHandler returned status=prompting');

    console.log('\n================================================================');
    console.log('   ALL 6 E2E ENGINE & BRIDGE TESTS PASSED! (0 Failures)');
    console.log('================================================================\n');
  } finally {
    wsServer.setInterceptHandler(null);
    db.setSetting('ask_download_location', origAskLocation !== null ? origAskLocation : 'true');
    for (const id of createdTaskIds) {
      cleanupTaskRecord(id);
    }
    for (const srv of servers) {
      await srv.close().catch(() => {});
    }
    try {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    } catch (_) {}
  }
}

runTests()
  .then(() => {
    downloadManager.dispose();
    process.exit(0);
  })
  .catch((err) => {
    console.error('\n❌ E2E Suite Failure:', err);
    downloadManager.dispose();
    process.exit(1);
  });
