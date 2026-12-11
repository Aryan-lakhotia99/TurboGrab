# TurboGrab — Multi-Engine Download & Archive Architecture (`v1.2.0`)

## 1. Multi-Threaded HTTP Range Chunking
For direct HTTP/HTTPS downloads, TurboGrab maximizes throughput with work-stealing Range requests:
1. **Pre-flight Probe (`HEAD` / Range `GET`)**:
   - Inspects `Accept-Ranges: bytes`, `Content-Length`, `ETag`, and `Content-Disposition` (including RFC 5987 UTF-8 filenames) across redirects.
   - Falls back cleanly to single-stream download when servers return `HEAD 403/405` or non-Range `200 OK`.
2. **Parallel Workers & Work-Stealing**:
   - Up to 16 Range workers download byte ranges in parallel; finished workers split lagging segments at the midpoint.
3. **SHA-256 Integrity & Organization**:
   - Completed transfers compute SHA-256 checksums and auto-route into user-configured category folders.

---

## 2. YouTube (`yt-dlp`) & HLS Pipeline
1. **URL Classification**: `urlRouter.cjs` detects YouTube watch URLs, Shorts, and playlists and dispatches them to `ytdlpWorker.cjs`.
2. **Quality & Muxing**: Fetches user-selected resolution (`1080p`, `4K`, or audio-only) and merges adaptive streams with FFmpeg (`streamDemuxer.cjs`).
3. **HLS (`.m3u8`) Playlists**: Enumerates real master variants (ordered High → Low) without fabricating missing qualities, skipping already completed segments on resume.

---

## 3. Telegram Channel & Personal Account Sync (`tdl`)
TurboGrab's Telegram workflow helps users create local offline backups from authorized public channels, joined private channels/groups, and personal Saved Messages:
- **Balanced MTProto Pacing**: Executes with `--skip-same --continue --rewrite-ext --group -t 8 -l 1 --pool 8 --delay 500ms --reconnect-timeout 0 --disable-progress-ps`.
- **Resumable Transfers & Watchdog**: Preserves partial `.tmp` files across pauses (only deleting `.tmp` chunks when explicitly cancelled), accurately parses `~ETA` and multi-file batch byte totals, detects Telegram `FloodWait` cooldowns transparently, and automatically recovers from stale BoltDB locks or stalled sockets after 90 seconds of zero byte progress.
- **Lock-Safe Engine Updater (`EngineManager`)**: Checks official GitHub releases on a 12-hour cadence and defers atomic binary swaps until active engine jobs drop to `0`.
