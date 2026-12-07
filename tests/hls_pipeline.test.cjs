/**
 * TurboGrab HLS (.M3U8) Pipeline End-to-End Verification Suite
 * Exercises controlled local HTTP HLS fixtures & validates every output via FFprobe:
 *   1. Combined Audio/Video MPEG-TS HLS
 *   2. Master Playlist with Separate Video + #EXT-X-MEDIA:TYPE=AUDIO Renditions + Multi-Resolution + Auth/Redirects
 *   3. fMP4 / CMAF HLS (#EXT-X-MAP init + .m4s segments, separate video + audio)
 *   4. Single-file #EXT-X-BYTERANGE HLS + AES-128 (#EXT-X-KEY) decryption
 *   5. Audio-Only HLS identification & extraction (.m4a)
 *   6. Missing Video Rendition rejection (no false video success)
 *   7. Missing / 404 Audio Rendition clear error
 *   8. DRM (SAMPLE-AES / Widevine) clear rejection
 *   9. Network interruption retry & recovery
 *  10. Existing direct HTTP download regression guard
 */

const assert = require('assert');
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const streamDemuxer = require('../electron/engine/streamDemuxer.cjs');
const downloadManager = require('../electron/engine/downloadManager.cjs');

const ffmpegPath = streamDemuxer.getFFmpegPath();

function startServer(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        server,
        baseUrl: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise((res) => server.close(() => res()))
      });
    });
  });
}

async function waitForDownload(id, pred, timeoutMs = 25000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const item = downloadManager.downloads.get(id);
    if (pred(item)) return item;
    if (item && item.status === 'error') {
      throw new Error(`Task ${id} failed: ${item.error_message || 'unknown error'}`);
    }
    await new Promise((r) => setTimeout(r, 80));
  }
  const cur = downloadManager.downloads.get(id);
  throw new Error(`Timeout waiting for task ${id} (status=${cur?.status}, err=${cur?.error_message})`);
}

function buildFixtures(rootDir) {
  const muxedTsDir = path.join(rootDir, 'fix_muxed_ts');
  const sepTsDir = path.join(rootDir, 'fix_sep_ts');
  const fmp4Dir = path.join(rootDir, 'fix_fmp4');
  fs.mkdirSync(muxedTsDir, { recursive: true });
  fs.mkdirSync(sepTsDir, { recursive: true });
  fs.mkdirSync(fmp4Dir, { recursive: true });

  // 1. Combined A/V MPEG-TS segments (3s)
  execFileSync(ffmpegPath, [
    '-y',
    '-f', 'lavfi', '-i', 'testsrc=duration=3:size=320x180:rate=25',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=3',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '25', '-c:a', 'aac', '-b:a', '96k',
    '-f', 'hls', '-hls_time', '1', '-hls_playlist_type', 'vod',
    '-hls_segment_filename', path.join(muxedTsDir, 'mux_%d.ts'),
    path.join(muxedTsDir, 'index.m3u8')
  ], { stdio: 'ignore' });

  // 2. Separate Video-only (720p & 360p MPEG-TS) + Audio-only (AAC ADTS TS)
  execFileSync(ffmpegPath, [
    '-y', '-f', 'lavfi', '-i', 'testsrc=duration=3:size=1280x720:rate=25',
    '-an', '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '25',
    '-f', 'hls', '-hls_time', '1', '-hls_playlist_type', 'vod',
    '-hls_segment_filename', path.join(sepTsDir, 'v720_%d.ts'),
    path.join(sepTsDir, 'v720.m3u8')
  ], { stdio: 'ignore' });
  execFileSync(ffmpegPath, [
    '-y', '-f', 'lavfi', '-i', 'testsrc=duration=3:size=640x360:rate=25',
    '-an', '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '25',
    '-f', 'hls', '-hls_time', '1', '-hls_playlist_type', 'vod',
    '-hls_segment_filename', path.join(sepTsDir, 'v360_%d.ts'),
    path.join(sepTsDir, 'v360.m3u8')
  ], { stdio: 'ignore' });
  execFileSync(ffmpegPath, [
    '-y', '-f', 'lavfi', '-i', 'sine=frequency=660:duration=3',
    '-vn', '-c:a', 'aac', '-b:a', '128k',
    '-f', 'hls', '-hls_time', '1', '-hls_playlist_type', 'vod',
    '-hls_segment_filename', path.join(sepTsDir, 'aud_en_%d.ts'),
    path.join(sepTsDir, 'aud_en.m3u8')
  ], { stdio: 'ignore' });

  // 3. Separate fMP4 / CMAF Video (#EXT-X-MAP + .m4s) + fMP4 Audio (#EXT-X-MAP + .m4s)
  execFileSync(ffmpegPath, [
    '-y', '-f', 'lavfi', '-i', 'testsrc=duration=3:size=854x480:rate=25',
    '-an', '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '25',
    '-f', 'hls', '-hls_time', '1', '-hls_playlist_type', 'vod',
    '-hls_segment_type', 'fmp4',
    '-hls_fmp4_init_filename', 'v_init.mp4',
    '-hls_segment_filename', path.join(fmp4Dir, 'v_seg_%d.m4s'),
    path.join(fmp4Dir, 'v.m3u8')
  ], { cwd: fmp4Dir, stdio: 'ignore' });
  execFileSync(ffmpegPath, [
    '-y', '-f', 'lavfi', '-i', 'sine=frequency=880:duration=3',
    '-vn', '-c:a', 'aac', '-b:a', '128k',
    '-f', 'hls', '-hls_time', '1', '-hls_playlist_type', 'vod',
    '-hls_segment_type', 'fmp4',
    '-hls_fmp4_init_filename', 'a_init.mp4',
    '-hls_segment_filename', path.join(fmp4Dir, 'a_seg_%d.m4s'),
    path.join(fmp4Dir, 'a.m3u8')
  ], { cwd: fmp4Dir, stdio: 'ignore' });

  // 4. Single-file fMP4 ByteRange container (init + moof segments packed into one .mp4)
  execFileSync(ffmpegPath, [
    '-y',
    '-f', 'lavfi', '-i', 'testsrc=duration=3:size=426x240:rate=25',
    '-f', 'lavfi', '-i', 'sine=frequency=523:duration=3',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '25', '-c:a', 'aac', '-b:a', '96k',
    '-f', 'hls', '-hls_time', '1', '-hls_playlist_type', 'vod',
    '-hls_segment_type', 'fmp4', '-hls_flags', 'single_file',
    '-hls_fmp4_init_filename', 'single_init.mp4',
    '-hls_segment_filename', path.join(fmp4Dir, 'single_all.mp4'),
    path.join(fmp4Dir, 'single_br.m3u8')
  ], { cwd: fmp4Dir, stdio: 'ignore' });

  return { muxedTsDir, sepTsDir, fmp4Dir };
}

function assertValidAvOutput(probe, { minDuration = 2.0, expectedWidth = 0 } = {}) {
  assert.strictEqual(probe.hasVideo, true, 'Output must contain a decodable video stream');
  assert.strictEqual(probe.hasAudio, true, 'Output must contain a decodable audio stream');
  assert.ok(probe.videoStreams[0].codec_name, 'Video codec must be identifiable');
  assert.ok(probe.audioStreams[0].codec_name, 'Audio codec must be identifiable');
  assert.ok(probe.duration >= minDuration, `Duration (${probe.duration}s) must be >= ${minDuration}s`);
  const vDur = parseFloat(probe.videoStreams[0].duration || probe.duration);
  const aDur = parseFloat(probe.audioStreams[0].duration || probe.duration);
  assert.ok(Math.abs(vDur - aDur) <= 0.6, `Audio/Video durations must stay synchronized (v=${vDur}s, a=${aDur}s)`);
  if (expectedWidth > 0) {
    assert.strictEqual(Number(probe.videoStreams[0].width), expectedWidth, `Expected width ${expectedWidth}`);
  }
}

async function runTests() {
  console.log('================================================================');
  console.log('   TurboGrab Complete HLS (.M3U8) A/V Pipeline Verification');
  console.log('================================================================');

  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'turbograb_hls_suite_'));
  const fixtures = buildFixtures(tempRoot);
  const servers = [];
  const createdIds = [];

  try {
    // ------------------------------------------------------------------
    // Test 1: Combined Audio/Video MPEG-TS HLS
    // ------------------------------------------------------------------
    console.log('\n[1] Combined Audio/Video MPEG-TS HLS...');
    const srv1 = await startServer((req, res) => {
      const clean = req.url.split('?')[0];
      const filePath = path.join(fixtures.muxedTsDir, path.basename(clean));
      if (!fs.existsSync(filePath)) { res.writeHead(404); res.end(); return; }
      res.writeHead(200, { 'Content-Type': clean.endsWith('.m3u8') ? 'application/vnd.apple.mpegurl' : 'video/mp2t' });
      fs.createReadStream(filePath).pipe(res);
    });
    servers.push(srv1);

    const id1 = await downloadManager.startDownload({
      url: `${srv1.baseUrl}/index.m3u8`,
      filename: 'combined_ts.mp4',
      destination_folder: tempRoot,
      is_stream: true
    });
    createdIds.push(id1);
    const done1 = await waitForDownload(id1, (i) => i && i.status === 'completed');
    const probe1 = await streamDemuxer.runFFprobe(done1.destination_path);
    assertValidAvOutput(probe1, { expectedWidth: 320 });
    console.log(`  PASS: Combined MPEG-TS -> ${probe1.videoStreams[0].codec_name} + ${probe1.audioStreams[0].codec_name} (${probe1.duration.toFixed(2)}s)`);

    // ------------------------------------------------------------------
    // Test 2 & 3: Master Playlist with Separate Video & #EXT-X-MEDIA:TYPE=AUDIO + Multiple Qualities + Redirects/Headers/Tokens
    // ------------------------------------------------------------------
    console.log('\n[2] Master Playlist with Separate Video + Audio Renditions, Resolutions, Redirects & Headers...');
    const srv2 = await startServer((req, res) => {
      if (req.headers.cookie !== 'hls_auth=ok' || req.headers.referer !== 'https://player.example.test/watch') {
        res.writeHead(403);
        res.end('Forbidden');
        return;
      }
      if (req.url === '/redirect-master.m3u8') {
        res.writeHead(302, { Location: '/hls/master.m3u8?session=tok1' });
        res.end();
        return;
      }
      if (req.url === '/hls/master.m3u8?session=tok1') {
        res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
        res.end([
          '#EXTM3U',
          '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud-low",NAME="Alt Audio",DEFAULT=NO,AUTOSELECT=NO,URI="aud_wrong/aud.m3u8"',
          '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud-main",NAME="English",LANGUAGE="en",DEFAULT=YES,AUTOSELECT=YES,URI="audio/aud_en.m3u8?tk=99"',
          '#EXT-X-STREAM-INF:BANDWIDTH=600000,RESOLUTION=640x360,CODECS="avc1.64001f,mp4a.40.2",AUDIO="aud-main"',
          '360p/v360.m3u8?tk=99',
          '#EXT-X-STREAM-INF:BANDWIDTH=2800000,RESOLUTION=1280x720,CODECS="avc1.640028,mp4a.40.2",AUDIO="aud-main"',
          '720p/v720.m3u8?tk=99',
          '#EXT-X-STREAM-INF:BANDWIDTH=96000,CODECS="mp4a.40.2"',
          'audio/aud_en.m3u8?tk=99'
        ].join('\n'));
        return;
      }
      if (req.url === '/hls/720p/v720.m3u8?tk=99') {
        res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
        const raw = fs.readFileSync(path.join(fixtures.sepTsDir, 'v720.m3u8'), 'utf8')
          .replace(/(v720_\d+\.ts)/g, '$1?seg=v720');
        res.end(raw);
        return;
      }
      if (req.url === '/hls/360p/v360.m3u8?tk=99') {
        res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
        res.end(fs.readFileSync(path.join(fixtures.sepTsDir, 'v360.m3u8'), 'utf8'));
        return;
      }
      if (req.url === '/hls/audio/aud_en.m3u8?tk=99') {
        res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
        const raw = fs.readFileSync(path.join(fixtures.sepTsDir, 'aud_en.m3u8'), 'utf8')
          .replace(/(aud_en_\d+\.ts)/g, '../seg-audio/$1?seg=aud');
        res.end(raw);
        return;
      }
      const cleanName = path.basename(req.url.split('?')[0]);
      const segPath = path.join(fixtures.sepTsDir, cleanName);
      if (fs.existsSync(segPath)) {
        res.writeHead(200, { 'Content-Type': 'video/mp2t' });
        fs.createReadStream(segPath).pipe(res);
        return;
      }
      res.writeHead(404);
      res.end();
    });
    servers.push(srv2);

    const authHeaders = { cookies: 'hls_auth=ok', referrer: 'https://player.example.test/watch' };
    const probed2 = await downloadManager.probeMediaFormats(`${srv2.baseUrl}/redirect-master.m3u8`, authHeaders);
    assert.strictEqual(probed2.hasVideo, true);
    assert.strictEqual(probed2.hasAudio, true);
    assert.strictEqual(probed2.hasSeparateAudio, true);
    assert.deepStrictEqual(probed2.formats.map((f) => f.value), ['720p', '360p', 'audio'], 'Must sort video High->Low + audio');

    const id2 = await downloadManager.startDownload({
      url: `${srv2.baseUrl}/redirect-master.m3u8`,
      filename: 'separate_av_720p.mp4',
      destination_folder: tempRoot,
      quality: '720p',
      is_stream: true,
      ...authHeaders
    });
    createdIds.push(id2);
    const done2 = await waitForDownload(id2, (i) => i && i.status === 'completed');
    const probe2 = await streamDemuxer.runFFprobe(done2.destination_path);
    assertValidAvOutput(probe2, { expectedWidth: 1280 });
    console.log(`  PASS: Separate V+A Muxed -> ${probe2.videoStreams[0].width}x${probe2.videoStreams[0].height} ${probe2.videoStreams[0].codec_name} + ${probe2.audioStreams[0].codec_name} (${probe2.duration.toFixed(2)}s)`);

    // ------------------------------------------------------------------
    // Test 3: fMP4 / CMAF Separate Video + Audio (#EXT-X-MAP + .m4s)
    // ------------------------------------------------------------------
    console.log('\n[3] fMP4 / CMAF Separate Video + Audio (#EXT-X-MAP + .m4s)...');
    const srv3 = await startServer((req, res) => {
      if (req.url === '/cmaf/master.m3u8') {
        res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
        res.end([
          '#EXTM3U',
          '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="cmaf-aud",NAME="Default",DEFAULT=YES,URI="a.m3u8"',
          '#EXT-X-STREAM-INF:BANDWIDTH=1800000,RESOLUTION=854x480,CODECS="avc1.64001f,mp4a.40.2",AUDIO="cmaf-aud"',
          'v.m3u8'
        ].join('\n'));
        return;
      }
      const cleanName = path.basename(req.url.split('?')[0]);
      const fp = path.join(fixtures.fmp4Dir, cleanName);
      if (fs.existsSync(fp)) {
        res.writeHead(200, { 'Content-Type': cleanName.endsWith('.m3u8') ? 'application/vnd.apple.mpegurl' : 'video/mp4' });
        fs.createReadStream(fp).pipe(res);
        return;
      }
      res.writeHead(404);
      res.end();
    });
    servers.push(srv3);

    const id3 = await downloadManager.startDownload({
      url: `${srv3.baseUrl}/cmaf/master.m3u8`,
      filename: 'cmaf_480p.mp4',
      destination_folder: tempRoot,
      quality: '480p',
      is_stream: true
    });
    createdIds.push(id3);
    const done3 = await waitForDownload(id3, (i) => i && i.status === 'completed');
    const probe3 = await streamDemuxer.runFFprobe(done3.destination_path);
    assertValidAvOutput(probe3, { expectedWidth: 854 });
    console.log(`  PASS: fMP4/CMAF V+A -> ${probe3.videoStreams[0].width}x${probe3.videoStreams[0].height} ${probe3.videoStreams[0].codec_name} + ${probe3.audioStreams[0].codec_name} (${probe3.duration.toFixed(2)}s)`);

    // ------------------------------------------------------------------
    // Test 4: #EXT-X-BYTERANGE + #EXT-X-KEY (AES-128) Encryption
    // ------------------------------------------------------------------
    console.log('\n[4] #EXT-X-BYTERANGE single-file HLS & AES-128 decryption...');
    // 4a. Byte-range single-file fMP4
    const singleBrM3u8 = fs.readFileSync(path.join(fixtures.fmp4Dir, 'single_br.m3u8'), 'utf8');
    const singleBrData = fs.readFileSync(path.join(fixtures.fmp4Dir, 'single_all.mp4'));
    const srv4a = await startServer((req, res) => {
      if (req.url === '/br/single.m3u8') {
        res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
        res.end(singleBrM3u8);
        return;
      }
      if (req.url === '/br/single_all.mp4') {
        const m = String(req.headers.range || '').match(/bytes=(\d+)-(\d+)/);
        if (m) {
          const s = parseInt(m[1], 10);
          const e = parseInt(m[2], 10);
          const slice = singleBrData.subarray(s, e + 1);
          res.writeHead(206, { 'Content-Range': `bytes ${s}-${e}/${singleBrData.length}`, 'Content-Length': slice.length });
          res.end(slice);
          return;
        }
        res.writeHead(200, { 'Content-Length': singleBrData.length });
        res.end(singleBrData);
        return;
      }
      res.writeHead(404);
      res.end();
    });
    servers.push(srv4a);

    const outBr = path.join(tempRoot, 'byterange_out.mp4');
    await streamDemuxer.downloadAndMuxHls(`${srv4a.baseUrl}/br/single.m3u8`, outBr, { taskId: 'hls_br' }, null, () => false);
    const probe4a = await streamDemuxer.runFFprobe(outBr);
    assertValidAvOutput(probe4a, { expectedWidth: 426 });

    // 4b. AES-128 encrypted TS segments
    const aesKey = crypto.randomBytes(16);
    const aesIv = crypto.randomBytes(16);
    const encSegs = [0, 1, 2].map((idx) => {
      const plain = fs.readFileSync(path.join(fixtures.muxedTsDir, `mux_${idx}.ts`));
      const cipher = crypto.createCipheriv('aes-128-cbc', aesKey, aesIv);
      return Buffer.concat([cipher.update(plain), cipher.final()]);
    });
    const srv4b = await startServer((req, res) => {
      if (req.url === '/enc/play.m3u8') {
        res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
        res.end([
          '#EXTM3U',
          '#EXT-X-VERSION:3',
          '#EXT-X-TARGETDURATION:2',
          `#EXT-X-KEY:METHOD=AES-128,URI="/enc/key.bin",IV=0x${aesIv.toString('hex')}`,
          '#EXTINF:1.0,', 'seg0.ts',
          '#EXTINF:1.0,', 'seg1.ts',
          '#EXTINF:1.0,', 'seg2.ts',
          '#EXT-X-ENDLIST'
        ].join('\n'));
        return;
      }
      if (req.url === '/enc/key.bin') { res.writeHead(200); res.end(aesKey); return; }
      const sm = req.url.match(/^\/enc\/seg(\d)\.ts$/);
      if (sm) { res.writeHead(200); res.end(encSegs[parseInt(sm[1], 10)]); return; }
      res.writeHead(404); res.end();
    });
    servers.push(srv4b);

    const outAes = path.join(tempRoot, 'aes128_out.mp4');
    await streamDemuxer.downloadAndMuxHls(`${srv4b.baseUrl}/enc/play.m3u8`, outAes, { taskId: 'hls_aes' }, null, () => false);
    const probe4b = await streamDemuxer.runFFprobe(outAes);
    assertValidAvOutput(probe4b, { expectedWidth: 320 });
    console.log(`  PASS: ByteRange (${probe4a.duration.toFixed(2)}s) + AES-128 (${probe4b.duration.toFixed(2)}s) verified`);

    // ------------------------------------------------------------------
    // Test 5: Audio-Only HLS Classification + Extraction, vs Rejecting Missing Video on Video Request
    // ------------------------------------------------------------------
    console.log('\n[5] Audio-only classification, extraction, and missing-video rejection...');
    const srv5 = await startServer((req, res) => {
      const cleanName = path.basename(req.url.split('?')[0]);
      const fp = path.join(fixtures.sepTsDir, cleanName);
      if (fs.existsSync(fp)) {
        res.writeHead(200, { 'Content-Type': cleanName.endsWith('.m3u8') ? 'application/vnd.apple.mpegurl' : 'video/mp2t' });
        fs.createReadStream(fp).pipe(res);
        return;
      }
      res.writeHead(404);
      res.end();
    });
    servers.push(srv5);

    const probeAudOnly = await downloadManager.probeMediaFormats(`${srv5.baseUrl}/aud_en.m3u8`);
    assert.strictEqual(probeAudOnly.isAudioOnly, true, 'Audio-only playlist must be flagged isAudioOnly=true');
    assert.strictEqual(probeAudOnly.hasVideo, false);
    assert.strictEqual(probeAudOnly.hasAudio, true);
    assert.strictEqual(probeAudOnly.formats[0].value, 'audio');

    // Explicit audio extraction succeeds -> .m4a
    const idAudOk = await downloadManager.startDownload({
      url: `${srv5.baseUrl}/aud_en.m3u8`,
      filename: 'audio_track.m4a',
      quality: 'audio',
      destination_folder: tempRoot,
      is_stream: true
    });
    createdIds.push(idAudOk);
    const doneAud = await waitForDownload(idAudOk, (i) => i && i.status === 'completed');
    const pAud = await streamDemuxer.runFFprobe(doneAud.destination_path);
    assert.strictEqual(pAud.hasAudio, true);
    assert.strictEqual(pAud.hasVideo, false);

    // Trying to download audio-only playlist as a video (.mp4) MUST fail cleanly, NOT mark completed
    await assert.rejects(
      () => streamDemuxer.downloadAndMuxHls(
        `${srv5.baseUrl}/aud_en.m3u8`,
        path.join(tempRoot, 'should_fail_no_video.mp4'),
        { quality: '1080p', taskId: 'hls_no_vid' },
        null,
        () => false
      ),
      /audio only|no video/i,
      'Must reject audio-only HLS when video output was requested'
    );
    assert.ok(!fs.existsSync(path.join(tempRoot, 'should_fail_no_video.mp4')), 'Must not leave fake audio-only .mp4 file');
    console.log('  PASS: Audio-only identified accurately; audio-only rejected for video target');

    // ------------------------------------------------------------------
    // Test 6: Missing Audio Rendition Error + DRM Rejection + Segment Retry Recovery
    // ------------------------------------------------------------------
    console.log('\n[6] Missing audio rendition, DRM rejection, and segment retry recovery...');
    let flakeyHits = 0;
    const srv6 = await startServer((req, res) => {
      if (req.url === '/missing-audio/master.m3u8') {
        res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
        res.end([
          '#EXTM3U',
          '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="missing-aud",NAME="En",DEFAULT=YES,URI="404_audio.m3u8"',
          '#EXT-X-STREAM-INF:BANDWIDTH=2000000,RESOLUTION=1280x720,AUDIO="missing-aud"',
          'v720.m3u8'
        ].join('\n'));
        return;
      }
      if (req.url === '/drm/play.m3u8') {
        res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
        res.end([
          '#EXTM3U',
          '#EXT-X-KEY:METHOD=SAMPLE-AES-CENC,URI="https://license.example.com",KEYFORMAT="urn:uuid:edef8ba9-79d6-4ace-a3c8-27dcd51d21ed"',
          '#EXTINF:2.0,', 'enc.m4s',
          '#EXT-X-ENDLIST'
        ].join('\n'));
        return;
      }
      if (req.url === '/retry/mux_1.ts') {
        flakeyHits++;
        if (flakeyHits === 1) {
          res.destroy(); // Simulate sudden network interruption on attempt 1
          return;
        }
      }
      const cleanName = path.basename(req.url.split('?')[0]);
      const p1 = path.join(fixtures.muxedTsDir, cleanName);
      const p2 = path.join(fixtures.sepTsDir, cleanName);
      const target = fs.existsSync(p1) ? p1 : fs.existsSync(p2) ? p2 : null;
      if (target) {
        res.writeHead(200, { 'Content-Type': cleanName.endsWith('.m3u8') ? 'application/vnd.apple.mpegurl' : 'video/mp2t' });
        fs.createReadStream(target).pipe(res);
        return;
      }
      res.writeHead(404);
      res.end();
    });
    servers.push(srv6);

    await assert.rejects(
      () => streamDemuxer.downloadAndMuxHls(
        `${srv6.baseUrl}/missing-audio/master.m3u8`,
        path.join(tempRoot, 'missing_aud.mp4'),
        { taskId: 'hls_miss_aud' },
        null,
        () => false
      ),
      /audio rendition|404/i,
      'Missing separate audio rendition must fail clearly'
    );

    await assert.rejects(
      () => streamDemuxer.downloadAndMuxHls(
        `${srv6.baseUrl}/drm/play.m3u8`,
        path.join(tempRoot, 'drm.mp4'),
        { taskId: 'hls_drm' },
        null,
        () => false
      ),
      /DRM-protected/i,
      'DRM stream must fail with clear DRM error'
    );

    const retryOut = path.join(tempRoot, 'retry_recovered.mp4');
    await streamDemuxer.downloadAndMuxHls(
      `${srv6.baseUrl}/retry/index.m3u8`,
      retryOut,
      { taskId: 'hls_retry' },
      null,
      () => false
    );
    const probeRetry = await streamDemuxer.runFFprobe(retryOut);
    assertValidAvOutput(probeRetry, { expectedWidth: 320 });
    assert.ok(flakeyHits >= 2, 'Segment retry must recover after dropped socket');
    console.log('  PASS: Missing audio error, DRM rejection, and transient network retry recovery verified');

    // ------------------------------------------------------------------
    // Test 7: Direct HTTP Download Regression Check
    // ------------------------------------------------------------------
    console.log('\n[7] Normal direct HTTP Range download regression guard...');
    const rawBin = crypto.randomBytes(512 * 1024);
    const expectedHash = crypto.createHash('sha256').update(rawBin).digest('hex');
    const srv7 = await startServer((req, res) => {
      if (req.method === 'HEAD') {
        res.writeHead(200, { 'Content-Length': rawBin.length, 'Accept-Ranges': 'bytes' });
        res.end();
        return;
      }
      const m = String(req.headers.range || '').match(/bytes=(\d+)-(\d+)/);
      if (m) {
        const s = parseInt(m[1], 10);
        const e = parseInt(m[2], 10);
        const sl = rawBin.subarray(s, e + 1);
        res.writeHead(206, { 'Content-Range': `bytes ${s}-${e}/${rawBin.length}`, 'Content-Length': sl.length, 'Accept-Ranges': 'bytes' });
        res.end(sl);
        return;
      }
      res.writeHead(200, { 'Content-Length': rawBin.length });
      res.end(rawBin);
    });
    servers.push(srv7);

    const idHttp = await downloadManager.startDownload({
      url: `${srv7.baseUrl}/direct_file.bin`,
      filename: 'direct_regression.bin',
      destination_folder: tempRoot,
      connections: 8
    });
    createdIds.push(idHttp);
    const doneHttp = await waitForDownload(idHttp, (i) => i && i.status === 'completed');
    const actualHash = crypto.createHash('sha256').update(fs.readFileSync(doneHttp.destination_path)).digest('hex');
    assert.strictEqual(actualHash, expectedHash, 'Direct multi-chunk HTTP download SHA-256 must match');
    console.log('  PASS: Direct HTTP multi-connection regression check passed');

    console.log('\n================================================================');
    console.log('   ALL 7 HLS & A/V MULTIPLEXING SUITES PASSED! (0 Failures)');
    console.log('================================================================\n');
  } finally {
    for (const id of createdIds) {
      try { await downloadManager.cancelDownload(id, true); } catch (_) {}
      try { require('../electron/engine/db.cjs').getDb().prepare('DELETE FROM download_history WHERE id = ?').run(id); } catch (_) {}
    }
    for (const s of servers) {
      await s.close().catch(() => {});
    }
    try { fs.rmSync(tempRoot, { recursive: true, force: true }); } catch (_) {}
  }
}

runTests()
  .then(() => {
    downloadManager.dispose();
    process.exit(0);
  })
  .catch((err) => {
    console.error('\n❌ HLS Pipeline Suite Failure:', err);
    downloadManager.dispose();
    process.exit(1);
  });
