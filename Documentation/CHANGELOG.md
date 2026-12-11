# TurboGrab Changelog

All notable changes to TurboGrab are documented in this file.

---

## [v1.2.0] - 2026-12-08

### Added
- **Authorized Telegram Channel & Personal Cloud Sync (`tdlWorker.cjs` + `telegramAuth.cjs`):**
  - Native in-app **Telegram Hub** (`TelegramView.tsx`) supporting Phone + OTP + optional Cloud 2FA, QR code linking, and optional standalone Telegram Desktop `tdata` import.
  - Browse joined public channels, private channels/groups you belong to, and Saved Messages, or paste `t.me/...` / `t.me/c/...` links directly.
  - Platform-respectful serialized single-job queue (`maxConcurrentTelegramJobs = 1`), `--takeout` switch, balanced 1:1 thread/pool transfer (`-t 8 -l 1 --pool 8 --delay 500ms`), live `~ETA` & multi-file batch byte accounting, non-destructive `.tmp` resume preservation across pauses (`--continue`), `FloodWait` countdown visibility, and a 90-second stall/EOF auto-recovery watchdog.
- **YouTube & Adaptive Video Pipeline (`ytdlpWorker.cjs`):**
  - Replaced legacy JS extractors with external `yt-dlp` execution and `windowsHide: true` spawning, supporting 1080p/4K streams, Shorts, playlists, and audio extraction alongside FFmpeg muxing.
- **Unified URL Router & Self-Updating Engine Manager (`urlRouter.cjs`, `engineManager.cjs`, `appPaths.cjs`):**
  - Routes standard HTTP/HTTPS links, YouTube/video URLs, and Telegram links automatically.
  - Official on-demand binary management (`yt-dlp` and `tdl`) stored locally inside AppData with Pure-Node ZIP extraction and lock-safe atomic `.new` -> active binary swaps.
- **Modern Workstation UI Redesign & Portable Windows Build:**
  - Rebuilt React 18 interface with Tailwind CSS, shadcn/ui components, `DownloadQueueTable.tsx`, Light & Dark modes, and live 16-segment thread heatmap inspection.
  - Added standalone Windows x64 **Portable** executable (`TurboGrab-Portable-1.2.0.exe`) alongside the NSIS Setup installer (`TurboGrab-Setup-1.2.0.exe`).

### Security & Guardrails
- Isolated Chromium/Edge/Firefox MV3 browser extension (`extension/`) strictly from all Telegram logic to stay compliant with browser store policies.
- Automated test coverage in `tests/external_engines.test.cjs` enforcing `windowsHide: true`, extension isolation, BoltDB session hygiene, and safe download path resolution.

---

## [v1.1.0] - 2026-11-02

### Added
- **Full Desktop Queue UI & Multi-View Sidebar:**
  - Detailed task inspection drawer with real-time 16-segment thread heatmaps and SHA-256 integrity verification.
  - Batch URL Downloader modal, Task Scheduler, Download History, Categories rules, Analytics, Settings, and Mini Floating Bar.
- **Embedded SQLite WAL Database (`node:sqlite`):**
  - Zero-external-dependency persistence for tasks, segments, categories, queues, scheduler, history, and settings with automatic schema migration.
- **Browser Extension Improvements:**
  - Context menu actions and Protocol v1 loopback bridge with origin checks and rate limiting.

### Fixed
- Byte-exact `'r+'` file resumption, Vite `base: './'` production asset loading, and single-instance port lock (`127.0.0.1:48123`).

---

## [v1.0.0] - 2026-11-01

### Initial Release
- Multi-threaded 16-worker HTTP Range accelerator with dynamic work-stealing.
- Manifest V3 browser extension with floating Grab-Chip and native messaging host.
- Electron desktop workstation interface.
