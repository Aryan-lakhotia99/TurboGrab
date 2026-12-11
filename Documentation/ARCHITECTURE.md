# TurboGrab Technical Architecture

TurboGrab (`v1.2.0`) is engineered as a decoupled, local-first multi-engine desktop workstation consisting of four primary subsystems:

```text
┌──────────────────────────────────────────────────────────────────────┐
│                      Browser Layer (MV3)                             │
│  - Standard HTTP/HTTPS interception & HLS media sniffer only         │
│  - Isolated from Telegram workflows (`extension/`)                   │
└────────────────────────────────┬─────────────────────────────────────┘
                                 │ WebSocket (127.0.0.1:48123) / Native Host
                                 ▼
┌──────────────────────────────────────────────────────────────────────┐
│                   Electron Main & Preload                            │
│  - main.cjs (Single-instance lock, tray, window lifecycle, IPC)      │
│  - preload.cjs (Sandboxed contextBridge API surface)                 │
└────────────────────────────────┬─────────────────────────────────────┘
                                 │ Direct Engine Dispatch
                                 ▼
┌──────────────────────────────────────────────────────────────────────┐
│               Unified Engine & Storage Layer                         │
│  - urlRouter.cjs (HTTP Range / YouTube / Telegram classification)    │
│  - downloadManager.cjs (16-thread work-stealing HTTP Range + WS)     │
│  - ytdlpWorker.cjs + streamDemuxer.cjs (YouTube 4K, HLS, FFmpeg)     │
│  - tdlWorker.cjs + telegramAuth.cjs (Serialized Telegram MTProto)    │
│  - engineManager.cjs (On-demand yt-dlp & tdl binary lock-safe swaps) │
│  - db.cjs (Embedded node:sqlite WAL database)                        │
└────────────────────────────────┬─────────────────────────────────────┘
                                 │ IPC Events & State Polling
                                 ▼
┌──────────────────────────────────────────────────────────────────────┐
│               React 18 + Tailwind + shadcn/ui                        │
│  - DownloadQueueTable, DetailDrawer (16-segment heatmap)             │
│  - Telegram Hub (OTP/QR auth, public/private/personal archive sync)  │
│  - Browser Integration Hub, Analytics, Rules, Scheduler, Settings    │
└──────────────────────────────────────────────────────────────────────┘
```

---

## 1. Multi-Threaded HTTP Range Engine & Dynamic Work-Stealing

### Segment Division
When an HTTP URL supports `Accept-Ranges: bytes` and `Content-Length > 1MB`, `downloadManager.cjs` divides total bytes into $N$ balanced chunks (up to 16 connections):
$$\text{Chunk Size} = \left\lceil \frac{L}{N} \right\rceil$$

### Dynamic Work-Stealing & Non-Destructive Resume
- Idle workers split remaining ranges of slower active segments at the midpoint to eliminate tail latency.
- Resumed transfers open partial files in `'r+'` mode with SQLite WAL segment offset tracking and `ETag` verification.

---

## 2. YouTube (`yt-dlp`) & Adaptive Stream Pipeline

- **YouTube & Video Sites:** `ytdlpWorker.cjs` executes the locally managed `yt-dlp` binary (`windowsHide: true`), parses structured progress and ETA metrics, and avoids deprecated Node extractors.
- **HLS & Stream Muxing:** `streamDemuxer.cjs` probes `.m3u8` master playlists and orchestrates FFmpeg audio/video muxing (`-c:v copy -c:a aac`).

---

## 3. Authorized Telegram Sync (`tdl`) & Session Isolation

- **Decoupled Storage & Auth:** `telegramAuth.cjs` and `tdlWorker.cjs` store local BoltDB credentials exclusively in `%APPDATA%\TurboGrab\tdl_storage` (`-n turbograb`), supporting in-app OTP/2FA, QR linking, and optional desktop `tdata` import.
- **Flood-Safe Concurrency:** Only one Telegram batch executes at a time (`maxConcurrentTelegramJobs = 1`) using balanced connections (`-t 8 -l 1 --pool 8 --delay 500ms`), `--continue` partial `.tmp` preservation, `~ETA` parsing, `FloodWait` countdown detection, and a 90s progress watchdog with lock cleanup.

---

## 4. SQLite Persistence (`node:sqlite` WAL)

State is stored locally inside `%APPDATA%\TurboGrab\turbograb.db` (and legacy `~/.turbograb/` paths resolved via `appPaths.cjs`) using built-in `node:sqlite` in `WAL` mode across `downloads`, `download_segments`, `download_categories`, `download_queues`, `scheduled_tasks`, `application_settings`, and `download_history`.
