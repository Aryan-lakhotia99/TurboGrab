<div align="center">

<img src="public/logo.svg" alt="TurboGrab Logo" width="110" height="110" />

# TurboEXE 1.1 (TurboGrab)

**Open-source, privacy-first download accelerator & manager for Windows**

Pure Node.js engine • Electron • React 18 + TypeScript • WebExtension (MV3)

[![CI](https://github.com/Aryan-lakhotia99/TurboGrab/actions/workflows/ci.yml/badge.svg)](https://github.com/Aryan-lakhotia99/TurboGrab/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-%E2%89%A522.5-339933.svg)](https://nodejs.org)
[![Electron](https://img.shields.io/badge/Desktop-Electron-47848F.svg)](https://www.electronjs.org)
[![PRs Welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg)](CONTRIBUTING.md)

*Zero telemetry • 100% local • MIT licensed*

</div>

---

## ⚡ Overview

TurboGrab is a high-speed desktop download manager built for power users. It
combines a multi-connection parallel HTTP Range engine with dynamic work
stealing, byte-level resumption, an embedded SQLite database, and an optional
Chromium/Firefox extension that intercepts browser downloads and hands them to
the desktop engine over a loopback WebSocket bridge.

Everything runs on your machine. No accounts, no analytics, no cloud.

---

## 📊 Feature Comparison

| Feature | Browser Download | Legacy Tools (IDM, etc.) | TurboGrab |
|---|:---:|:---:|:---:|
| **License & cost** | Free (closed source) | Paid shareware | **Free & open source (MIT)** |
| **Parallel HTTP Range** | Single stream | Multi-part | **Up to 16 parallel streams + work stealing** |
| **Dynamic resumption** | Often fails | Yes | **`r+` byte-level offset resume w/ ETag validation** |
| **Browser integration** | Built-in | Proprietary bridge | **MV3 extension + loopback WebSocket** |
| **Embedded database** | Unindexed history | Proprietary format | **SQLite with WAL (`node:sqlite`)** |
| **Telemetry** | High | Closed source | **None — 100% local** |
| **Stack** | N/A | Monolithic binary | **Node.js + Electron + React** |

---

## 🖥️ Platform Support

| Platform | Status | Package |
|---|---|---|
| **Windows 10/11** (x64) | ✅ Released (`v1.1.0`) | NSIS installer ([`TurboEXE Setup 1.1.0.exe`](./Downloads/TurboEXE%20Setup%201.1.0.exe)) |

> **Scope note:** TurboEXE 1.1 ships exclusively for **Windows 10/11 (x64)**.
> macOS, Linux, and Android APK applications are not built or distributed.

---

## ⬇️ Downloads

### Recommended: GitHub Releases or [`Downloads/`](./Downloads)

Download the latest Windows build from [`Downloads/`](./Downloads) or the
**[Releases page](https://github.com/Aryan-lakhotia99/TurboGrab/releases)**.

### Current packages

| Package | Size | SHA-256 |
|---|---|---|
| `TurboEXE Setup 1.1.0.exe` (Windows x64) | 120.62 MB | `679D7D371E6667B35FCB4E3C7214BA37FE96F36ECD62A601EC25DFFBFB673CC7` |
| `TurboEXE-Browser-Extension-v1.1.0.zip` | 28.22 KB | `E036A4B3CF21246281D50E77DA367DCD3A65B05B68C0AC783735341CBBE642C5` |

These files are tracked in [`Downloads/`](./Downloads) via Git LFS (see its
[README](./Downloads/README.md)). Cloning the repository requires `git lfs pull`
to download LFS binaries locally.

### Verifying integrity (PowerShell)

```powershell
Get-FileHash -Algorithm SHA256 "TurboEXE Setup 1.1.0.exe"
```

> ⚠️ The Windows installer is currently **unsigned**. Windows SmartScreen may
> show an "unknown publisher" prompt until code signing is added.

---

## 🚀 Key Features

* **Parallel HTTP Range accelerator**
  * Configurable parallel streams (1, 2, 4, 8, or 16)
  * Dynamic work stealing with midpoint division — faster workers steal byte
    ranges from lagging ones
  * Non-truncating `r+` byte-level resumption with ETag/Last-Modified validation
  * Retry with exponential backoff and server `429` back-off handling
* **Smart destination & category routing**
  * Interactive destination folder prompt (IDM-style) before download starts
  * Automatic extension categorization: Videos, Music, Documents, Compressed,
    Programs, Images, Other
* **Genesis UI desktop workstation** (React 18 + Tailwind)
  * Dashboard, active queue, history, analytics, scheduled tasks, settings
  * Per-segment progress telemetry with visual heatmaps
  * SHA-256 integrity verification on every completed file
  * Global and per-task bandwidth throttling (token bucket)
* **Embedded SQLite database** — WAL journaling, instant state persistence
  across restarts
* **Browser extension (Chromium MV3 + Firefox)**
  * Loopback WebSocket bridge (`ws://127.0.0.1:48123`) with origin validation
  * Floating media download chip and context menu integration
  * Native messaging fallback host
* **Media pipeline** — YouTube video/audio extraction and HLS (`.m3u8`) /
  DASH (`.mpd`) stream downloading & muxing (requires FFmpeg, see below)

---

## 🛠️ Running from Source

### Prerequisites

| Requirement | Version | Notes |
|---|---|---|
| **Node.js** | **≥ 22.5** (24 LTS recommended) | Required for the built-in `node:sqlite` module |
| **npm** | ≥ 10 | |
| **FFmpeg** | any recent build | *Optional* — only needed for YouTube / HLS / DASH downloads. Must be on `PATH` (on Windows, the winget `Gyan.FFmpeg` install location is also detected) |
| **Git LFS** | any | Only if you want the release binaries via `git lfs pull` |

### Quick start (one command)

```bash
# 1. Install dependencies
npm install

# 2. Start Vite dev server + wait until ready + launch Electron
npm run dev:app
```

Or run in two terminals (`npm run dev` in Terminal A, `npm start` in Terminal B).

> When `http://localhost:1420/` is running (or `TURBOGRAB_MODE=development` is set),
> Electron loads the live Vite dev server even if `dist/` exists. When no dev
> server is running (or `TURBOGRAB_MODE=production` / packaged build), it loads `dist/index.html`.

### Production run (no dev server)

```bash
npm run build        # TypeScript check + Vite production build
npm run start:prod   # Electron loads dist/index.html
```

### Run the test suite

```bash
npm test
```

Runs the engine, Windows browser, file-type, and location-prompt suites on
Windows (mirrored in `windows-latest` CI).

### Package Windows installer

```bash
npm run package:win     # Windows NSIS installer -> release/TurboEXE Setup 1.1.0.exe
```

---

## 🧩 Browser Extension Setup

1. Launch TurboGrab (`npm start` or an installed build) so the loopback bridge
   is listening on `127.0.0.1:48123`.
2. Open **Browser Integration Hub** in the app sidebar to inspect connection
   status or register the Native Messaging host, or load the extension manually:
3. **Chromium (Chrome, Edge, Brave, Opera):**
   1. Open `chrome://extensions/` (or `edge://extensions/` / `brave://extensions/`).
   2. Enable **Developer mode** (toggle in the top-right corner).
   3. Click **Load unpacked** and select the repository's `extension/` folder.
   4. Click the **TurboGrab** toolbar icon and confirm the status pill reads
      **Desktop Connected** (`Port: 48123`).
   5. *(Optional)* To enable the Native Messaging fallback, copy the Extension ID
      from `chrome://extensions/` and register it in **Browser Integration Hub**.
4. **Firefox:**
   1. Copy `extension/` to a temporary directory and rename
      `firefox-manifest.json` to `manifest.json` (Firefox requires `manifest.json`).
   2. Open `about:debugging#/runtime/this-firefox` → **Load Temporary Add-on…**
      → select that `manifest.json`.

---

## 📁 Repository Structure

```text
TurboGrab/
├── electron/                 # Electron main process & download engine
│   ├── main.cjs              # App entry, IPC handlers, window lifecycle
│   ├── preload.cjs           # Sandboxed ContextBridge IPC surface
│   └── engine/               # downloadManager, SQLite, WS bridge, demuxer,
│                             # browser detection
├── src/                      # React 18 frontend (TypeScript + Tailwind)
│   ├── components/           # Genesis UI views & modals
│   ├── services/api.ts       # IPC client bridge (Electron + browser fallback)
│   └── types.ts              # Domain models
├── extension/                # Browser extension (Chromium MV3 + Firefox)
├── scripts/                  # Windows build & extension packaging scripts
├── tests/                    # Engine, Windows browser & UI integration suites
├── Documentation/            # Architecture, API, security & install guides
├── Downloads/                # Git LFS Windows installer & extension zip mirror
├── assets/                   # Screenshots
└── public/                   # Static assets
```

---

## 🔒 Security & Privacy

TurboGrab is designed security-first:

* Renderer runs fully sandboxed (`contextIsolation: true`, `nodeIntegration: false`,
  `sandbox: true`) with a minimal, explicit IPC surface
* The loopback bridge binds to `127.0.0.1` only and validates browser extension
  origins before accepting commands
* All filenames are sanitized against path traversal
* Downloaded executables are never auto-executed
* Zero telemetry — history and settings live in `~/.turbograb/turbograb.db`

Please report vulnerabilities privately — see
[SECURITY.md](.github/SECURITY.md). Technical details of the current
safeguards: [Documentation/SECURITY.md](Documentation/SECURITY.md).

---

## 🗺️ Roadmap

Planned milestones:

- [ ] Windows Authenticode code signing
- [ ] In-app auto-update via `electron-updater`
- [ ] Bundle FFmpeg for Windows (no PATH dependency)
- [ ] Publish the extension to the Chrome Web Store & AMO, pin extension IDs
- [ ] Electron fuses & asar integrity validation

---

## 🤝 Contributing

Contributions are welcome! Read [CONTRIBUTING.md](CONTRIBUTING.md) for the dev
setup, branch naming, and PR guidelines, and please follow the
[Code of Conduct](CODE_OF_CONDUCT.md).

## 🐛 Issues & Support

Found a bug or have a feature request? Please open an issue with the matching
template in the
[Issues tab](https://github.com/Aryan-lakhotia99/TurboGrab/issues).

## 📜 License

Distributed under the [MIT License](LICENSE).
