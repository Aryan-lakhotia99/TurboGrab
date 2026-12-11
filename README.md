<div align="center">

<img src="assets/social-preview.png" alt="TurboGrab 1.2 for Windows" width="100%" />

# TurboGrab 1.2

**Open-source, local-first Windows download accelerator, stream manager & personal archive workstation**

[![Latest Release](https://img.shields.io/github/v/release/Aryan-lakhotia99/TurboGrab?label=Download%20v1.2.0&color=6366f1&style=for-the-badge)](https://github.com/Aryan-lakhotia99/TurboGrab/releases/latest)
[![Windows 10/11](https://img.shields.io/badge/Platform-Windows%2010%20%2F%2011%20(x64)-0078D6?style=for-the-badge&logo=windows)](https://github.com/Aryan-lakhotia99/TurboGrab/releases/latest)
[![CI](https://img.shields.io/github/actions/workflow/status/Aryan-lakhotia99/TurboGrab/ci.yml?label=Windows%20CI&style=for-the-badge)](https://github.com/Aryan-lakhotia99/TurboGrab/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-10b981?style=for-the-badge)](LICENSE)

[**Download Installer (`v1.2.0`)**](https://github.com/Aryan-lakhotia99/TurboGrab/releases/download/v1.2.0/TurboGrab-Setup-1.2.0.exe) •
[**Portable App (`.exe`)**](https://github.com/Aryan-lakhotia99/TurboGrab/releases/download/v1.2.0/TurboGrab-Portable-1.2.0.exe) •
[**All Releases**](https://github.com/Aryan-lakhotia99/TurboGrab/releases) •
[**Telegram Sync Guide**](#-telegram-channel--personal-archive-sync) •
[**Browser Extensions**](#-browser-extension-setup)

</div>

---

## ⚡ Why TurboGrab 1.2?

**TurboGrab 1.2** is a fast, modern, 100% local **IDM alternative and personal download workstation for Windows 10 & 11**, built with Node.js, Electron, React 18, TypeScript, Tailwind CSS, and shadcn/ui.

Version `1.2.0` unifies four local transfer pipelines in one clean desktop interface:
1. **16-Thread Parallel HTTP Range Engine** with midpoint work-stealing, byte-exact pause/resume, and SHA-256 verification.
2. **YouTube & Adaptive Video Pipeline (`yt-dlp` + FFmpeg)** supporting 1080p/4K videos, Shorts, playlists, audio extraction, and HLS `.m3u8` stream probing.
3. **Authorized Telegram Channel & Personal Cloud Sync (`tdl`)** for backing up course lectures, study cohorts, and personal media offline using your own signed-in Telegram session.
4. **Chromium & Firefox MV3 Browser Extensions** connected strictly over local loopback (`127.0.0.1:48123`) and native messaging.

---

## 🖥️ Interface Preview (v1.2.0)

<div align="center">
  <img src="assets/screenshots/01-dashboard.png" alt="TurboGrab 1.2 Light Mode Queue Dashboard" width="49%" />
  <img src="assets/screenshots/03-dark-mode.png" alt="TurboGrab 1.2 Dark Mode & 16-Segment Thread Heatmap Drawer" width="49%" />
</div>

<div align="center">
  <img src="assets/screenshots/05-telegram-hub.png" alt="TurboGrab 1.2 Telegram Channel & Personal Cloud Sync Hub" width="49%" />
  <img src="assets/screenshots/02-browser-hub.png" alt="TurboGrab 1.2 Windows Browser Integration Hub" width="49%" />
</div>

<p align="center">
  <img src="assets/screenshots/04-analytics.png" alt="TurboGrab 1.2 Transfer Analytics" width="76%" />
</p>

---

## ⬇️ Download & Quick Install (Windows 10 / 11 x64)

| Package | Version | Notes | Download |
|---|---|---|---|
| **Windows x64 Installer** | `v1.2.0` | NSIS Setup wizard, Start Menu/Desktop shortcuts, background tray support | [`TurboGrab-Setup-1.2.0.exe`](https://github.com/Aryan-lakhotia99/TurboGrab/releases/download/v1.2.0/TurboGrab-Setup-1.2.0.exe) |
| **Windows x64 Portable** | `v1.2.0` | Single self-contained executable — zero installation required | [`TurboGrab-Portable-1.2.0.exe`](https://github.com/Aryan-lakhotia99/TurboGrab/releases/download/v1.2.0/TurboGrab-Portable-1.2.0.exe) |
| **Browser Extension Archive** | `v1.2.0` | MV3 extension (`extension/`) for Chrome, Edge, Brave & Firefox | [`TurboGrab-Browser-Extension-1.2.0.zip`](https://github.com/Aryan-lakhotia99/TurboGrab/releases/download/v1.2.0/TurboGrab-Browser-Extension-1.2.0.zip) |

> **Checksum & SmartScreen Verification:** Exact SHA-256 checksums for every build are published automatically in the [GitHub Release notes](https://github.com/Aryan-lakhotia99/TurboGrab/releases/latest). Because this open-source release is currently unsigned, Windows SmartScreen may prompt *"Windows protected your PC"* — click **More info → Run anyway** after verifying the file hash in PowerShell:
> ```powershell
> Get-FileHash -Algorithm SHA256 "$HOME\Downloads\TurboGrab-Setup-1.2.0.exe"
> ```

---

## ✈️ Telegram Channel & Personal Archive Sync

TurboGrab `v1.2.0` includes an optional, user-authorized **Telegram Hub** powered by [`tdl`](https://github.com/iyear/tdl) (downloaded on demand into `%APPDATA%\TurboGrab\engines\` only if you enable Telegram sync). It is designed as a **personal offline backup and study-archiving assistant** for media you already have legitimate access to:

* **Supports All Authorized Telegram Contexts:**
  * **Public Channels & Posts:** Save public lectures, open tutorials, and shared archives via `t.me/channel` or `t.me/channel/123`.
  * **Private Channels & Study Groups:** Back up videos, documents, and course series from private channels or groups you are already a member of (`t.me/c/...` or selected directly from your joined list).
  * **Personal Account & Saved Messages:** Sync notes, voice memos, PDFs, and personal files stored in your own **Saved Messages** or accessible chats straight to local organized folders.
* **100% Local-First Authentication:**
  * Sign in natively inside TurboGrab via **Phone + OTP (+ optional 2FA cloud password)**, **QR code scan** (*Telegram → Settings → Devices → Link Desktop Device*), or optional **Telegram Desktop `tdata` import**.
  * Your encrypted BoltDB session stays strictly on your PC inside `%APPDATA%\TurboGrab\tdl_storage` — never transmitted to external servers or third-party APIs.
* **Platform-Respectful & Flood-Safe Pacing:**
  * **Serialized Single-Job Queue:** Processes one Telegram batch at a time (`maxConcurrentTelegramJobs = 1`) instead of spamming concurrent jobs.
  * **Balanced Connection Pool:** Uses 1:1 thread-to-connection mapping (`-t 8 -l 1 --pool 8 --delay 500ms`) with optional Telegram `--takeout` session support for large personal exports.
  * **Automatic `FloodWait` Cooldowns & Stall Recovery:** Detects Telegram rate-limit notices cleanly with visible countdowns, preserves partial `.tmp` chunks across pauses (`--continue`), tracks live `~ETA` and batch totals past multi-file boundaries, and recovers automatically from transient EOF/socket stalls.
* **Extension Store Isolation:** Chrome/Edge/Firefox extensions remain strictly separated from Telegram features (`0` Telegram code or UI inside `extension/`).

> **Responsible Use Notice:** TurboGrab only interacts with channels, groups, and messages already permitted to your signed-in Telegram account. Please use this feature responsibly for personal offline archiving and study backups, while respecting content creators' rights, channel permissions, and Telegram's Terms of Service.

---

## ✨ What's New & Core Capabilities (v1.2.0)

* **High-Speed Parallel Range Engine**
  * Up to 16 parallel HTTP Range workers with dynamic **midpoint work-stealing**
  * Automatic fallback to single-stream downloads on `HEAD 403/405` or non-Range `200 OK` responses
  * Byte-exact `'r+'` resume with ETag verification, redirect following (`301–308`), and header forwarding (`Cookie`, `Referer`, `User-Agent`, `Authorization`)
* **YouTube & Adaptive Streaming (`yt-dlp` + FFmpeg)**
  * Automatic URL routing for YouTube watch links, Shorts, and playlists with resolution/audio selection
  * Real-time HLS (`.m3u8`) master playlist probing (High → Low) and lossless/AAC muxing via FFmpeg
  * Lock-safe `EngineManager` auto-updater checks for `yt-dlp` and `tdl` releases asynchronously without interrupting active transfers
* **Modern Windows Desktop Workstation**
  * Light & Dark themes built with React 18, TypeScript, Tailwind CSS, and shadcn/ui components
  * Live **16-Segment Thread Pool Heatmap** drawer with per-chunk speed metrics and streaming **SHA-256 integrity checks**
  * Embedded **SQLite WAL (`node:sqlite`)** database stored locally in `~/.turbograb` / `%APPDATA%\TurboGrab`, plus Mini Floating Bar, Batch URL importer, Task Scheduler, Speed Limiter, and background System Tray mode

---

## 📊 Feature Comparison

| Feature | Browser Built-In | Legacy Managers (IDM, etc.) | **TurboGrab 1.2** |
|---|:---:|:---:|:---:|
| **License & Cost** | Free (closed source) | Paid shareware | **Free & Open Source (MIT)** |
| **Parallel HTTP Range** | Single stream | Multi-part | **16 streams + dynamic work-stealing** |
| **YouTube & HLS Streams** | Manual / none | Limited | **`yt-dlp` + FFmpeg 4K/playlists + HLS `.m3u8`** |
| **Telegram Personal Sync** | None | None | **In-app OTP/QR login, public/private/personal archive & FloodWait pacing** |
| **True Pause / Resume** | Often restarts | Yes | **Byte-exact `r+` & `.tmp` continuation** |
| **Desktop Packaging** | Built-in | Installer only | **Windows Installer (`.exe`) + Portable (`.exe`)** |
| **Telemetry / Tracking** | High | Closed source | **Zero — 100% local SQLite & session storage** |

---

## 🧩 Browser Extension Setup

> The browser extension handles **standard web downloads and page video/HLS capture only** (no Telegram code is shipped in the extension).

1. Start **TurboGrab 1.2** on Windows (`127.0.0.1:48123` local bridge starts automatically).
2. Download and extract [`TurboGrab-Browser-Extension-1.2.0.zip`](https://github.com/Aryan-lakhotia99/TurboGrab/releases/download/v1.2.0/TurboGrab-Browser-Extension-1.2.0.zip) (or use the local [`extension/`](./extension) directory).
3. **Google Chrome / Microsoft Edge / Brave:**
   - Open `chrome://extensions/` (or `edge://extensions/`), enable **Developer mode**, and click **Load unpacked** targeting the extracted extension folder.
4. **Mozilla Firefox:**
   - Open `about:debugging#/runtime/this-firefox` → **Load Temporary Add-on…** and select `manifest.json` (from [`Downloads/TurboEXE-Firefox-Addon-v1.1.0.zip`](./Downloads/TurboEXE-Firefox-Addon-v1.1.0.zip) or `extension/firefox-manifest.json`).
5. **Optional Native Messaging:** Copy your Extension ID into TurboGrab's **Browser Integration** view and click **Save ID & Register**, or run `install-chrome-integration.bat <extension-id>`.

---

## 🛠️ Building & Running from Source (Windows)

| Requirement | Version | Notes |
|---|---|---|
| **Windows** | Windows 10 / 11 (x64) | Target desktop platform |
| **Node.js** | **≥ 22.5** (`24 LTS` recommended) | Required for built-in `node:sqlite` |
| **FFmpeg** | Any recent build | *Optional* — needed for 1080p/4K YouTube & HLS muxing (`winget install Gyan.FFmpeg`) |

```powershell
# Install dependencies
npm install

# Run Vite dev server + Electron app together
npm run dev:app

# Run all verification suites
npm test
node tests/external_engines.test.cjs
node tests/swarm_e2e_suite.test.cjs
node tests/frontend_ui.test.cjs

# Build production frontend & Windows Installer + Portable EXEs
npm run package:win
```

---

## 📁 Repository Structure

```text
TurboGrab/
├── electron/
│   ├── engine/               # HTTP Range manager, yt-dlp, tdl, telegramAuth, EngineManager & SQLite WAL
│   ├── main.cjs              # Sandboxed Electron main window, tray lifecycle & IPC handlers
│   └── preload.cjs           # Strict contextBridge API surface
├── src/                      # React 18 TypeScript + Tailwind + shadcn/ui views (Dashboard, Telegram, Analytics, Settings)
├── extension/                # MV3 Browser extension (Chrome, Edge, Brave, Firefox) + Windows native host
├── scripts/                  # Dev launcher & store extension packager
├── tests/                    # Unit, external-engine, Windows browser, E2E & React UI test suites
├── Documentation/            # Architecture, changelog, engine specs, privacy & security docs
├── packaging/winget/         # WinGet manifest templates
└── assets/                   # TurboGrab v1.2 UI screenshots & GitHub social preview
```

---

## 🔒 Security & Privacy

* **Strict Electron Isolation:** `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true` on the renderer.
* **Loopback-Only Bridge:** Bound solely to `127.0.0.1:48123` with extension-origin validation (non-extension web origins rejected with `403`).
* **Safe File Handling:** Path traversal filtering, filename sanitization, never auto-executing downloaded binaries, and local-only BoltDB / SQLite storage.
* See [SECURITY.md](.github/SECURITY.md), [Documentation/SECURITY.md](Documentation/SECURITY.md), and [Documentation/PRIVACY_POLICY.md](Documentation/PRIVACY_POLICY.md).

---

## 🤝 Contributing & License

Contributions and bug reports are welcome! See [CONTRIBUTING.md](CONTRIBUTING.md) and [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).
Licensed under the [MIT License](LICENSE).
