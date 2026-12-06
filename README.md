<div align="center">

<img src="assets/social-preview.png" alt="TurboEXE 1.1 (TurboGrab) for Windows" width="100%" />

# TurboEXE 1.1 (TurboGrab)

**Open-source, zero-telemetry download accelerator & stream manager for Windows 10 & 11**

[![Latest Release](https://img.shields.io/github/v/release/Aryan-lakhotia99/TurboGrab?label=Download%20v1.1.0&color=6366f1&style=for-the-badge)](https://github.com/Aryan-lakhotia99/TurboGrab/releases/latest)
[![Windows 10/11](https://img.shields.io/badge/Platform-Windows%2010%20%2F%2011%20(x64)-0078D6?style=for-the-badge&logo=windows)](https://github.com/Aryan-lakhotia99/TurboGrab/releases/latest)
[![CI](https://img.shields.io/github/actions/workflow/status/Aryan-lakhotia99/TurboGrab/ci.yml?label=Windows%20CI&style=for-the-badge)](https://github.com/Aryan-lakhotia99/TurboGrab/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-10b981?style=for-the-badge)](LICENSE)

[**Download Windows Installer (`.exe`)**](https://github.com/Aryan-lakhotia99/TurboGrab/releases/download/v1.1.0/TurboEXE.Setup.1.1.0.exe) •
[**View All Releases**](https://github.com/Aryan-lakhotia99/TurboGrab/releases) •
[**Edge & Firefox Extensions**](#-browser-extension-setup) •
[**Report a Bug**](https://github.com/Aryan-lakhotia99/TurboGrab/issues)

</div>

---

## ⚡ Why TurboEXE (TurboGrab)?

TurboEXE 1.1 is a fast, modern, 100% local **IDM alternative for Windows** built with Node.js, Electron, React 18, and TypeScript. It accelerates direct file transfers across up to 16 dynamic range threads, supports byte-exact pause/resume without restarting downloads from 0%, verifies completed files with SHA-256, and pairs seamlessly with Microsoft Edge and Mozilla Firefox.

---

## 🖥️ Interface Preview

<div align="center">
  <img src="assets/screenshots/01-dashboard.png" alt="TurboEXE 1.1 Mission Control Dashboard (Light Mode)" width="49%" />
  <img src="assets/screenshots/03-dark-mode.png" alt="TurboEXE 1.1 Mission Control Dashboard (Dark Mode)" width="49%" />
</div>

<p align="center">
  <img src="assets/screenshots/02-browser-hub.png" alt="TurboEXE 1.1 Windows Browser Integration Hub" width="82%" />
</p>

---

## ⬇️ Quick Install (Windows 10 / 11 x64)

### Step 1: Download & Run the Windows Installer

| Package | Version | Size | SHA-256 Checksum | Download |
|---|---|---|---|---|
| **Windows x64 Installer** | `v1.1.0` | `120.62 MB` | `54C5CEC47E5305BCE983A83B51B999B7E81362EDF162EDB3942FD413E5CCBA7B` | [Download `.exe`](https://github.com/Aryan-lakhotia99/TurboGrab/releases/download/v1.1.0/TurboEXE.Setup.1.1.0.exe) |
| **Microsoft Edge Extension** | `v1.1.0` | `24.94 KB` | `88059367B40A0AB23902F454A4747C4B771EFBC91F32FB48A6149FCFEAEEF222` | [`Downloads/TurboEXE-Edge-Extension-v1.1.0.zip`](./Downloads/TurboEXE-Edge-Extension-v1.1.0.zip) |
| **Firefox Add-on (AMO)** | `v1.1.0` | `24.99 KB` | `B3FE48B6678BADB594E92FB17A3110AFED031CB4E1E3EB0DA34F493191CFC476` | [`Downloads/TurboEXE-Firefox-Addon-v1.1.0.zip`](./Downloads/TurboEXE-Firefox-Addon-v1.1.0.zip) |

> **Windows SmartScreen Note:** Because this open-source build is currently unsigned, Windows SmartScreen may display *"Windows protected your PC"*. Click **More info → Run anyway** to proceed, and optionally verify the SHA-256 checksum in PowerShell:
> ```powershell
> Get-FileHash -Algorithm SHA256 "$HOME\Downloads\TurboEXE.Setup.1.1.0.exe"
> ```

WinGet manifests for `v1.1.0` are also included under [`packaging/winget/`](./packaging/winget).

---

## 📊 Feature Comparison

| Feature | Browser Download | Legacy Tools (IDM, etc.) | **TurboEXE 1.1** |
|---|:---:|:---:|:---:|
| **License & Cost** | Free (closed source) | Paid shareware | **Free & Open Source (MIT)** |
| **Parallel HTTP Range** | Single stream | Multi-part | **Up to 16 streams + dynamic work stealing** |
| **True Pause / Resume** | Often restarts | Yes | **Byte-exact `r+` resume + ETag validation** |
| **Light & Dark Mode** | Basic | Dated UI | **Modern React 18 UI + segment heatmap** |
| **Browser Integration** | Built-in | Proprietary hook | **Edge & Firefox MV3 extension + loopback WS** |
| **Embedded Database** | Unindexed | Proprietary format | **SQLite WAL (`node:sqlite`) — 100% local** |
| **Telemetry / Accounts** | High | Closed source | **Zero — no accounts, no tracking** |

---

## ✨ Core Capabilities

* **High-Speed Parallel Range Engine**
  * Up to 16 parallel HTTP Range workers with midpoint **work stealing**
  * Automatic single-stream fallback when servers return `HEAD 403/405` or `200 OK`
  * Redirect chain (`301–308`), RFC 5987 UTF-8 filename extraction, and auth header forwarding (`Cookie`, `Referer`, `User-Agent`, `Authorization`)
  * Retry with exponential backoff + `429` rate-limit handling
* **Reliable Pause, Resume & Task Scheduling**
  * Persists segment ranges and work-stolen child segments in embedded SQLite WAL (`~/.turbograb/turbograb.db`)
  * Start/stop time windows and completion actions (notify, sleep, shutdown)
  * Automatic extension-based folder sorting (Videos, Music, Documents, Compressed, Programs, Images, Other) with optional IDM-style save prompt
* **Media Pipeline & Integrity**
  * Real-time HLS (`.m3u8`) master variant probing ordered High -> Low without fabricating unavailable resolutions
  * Streaming SHA-256 verification recorded directly in download history
  * Global token-bucket bandwidth throttling

---

## 🧩 Browser Extension Setup

1. Start **TurboEXE 1.1** on Windows (`127.0.0.1:48123` bridge listens automatically).
2. **Microsoft Edge:**
   - Extract [`Downloads/TurboEXE-Edge-Extension-v1.1.0.zip`](./Downloads/TurboEXE-Edge-Extension-v1.1.0.zip) (or use [`extension/`](./extension)).
   - Open `edge://extensions/`, enable **Developer mode**, and click **Load unpacked** (select the extracted folder).
3. **Mozilla Firefox:**
   - Open `about:debugging#/runtime/this-firefox` → **Load Temporary Add-on…** and select [`Downloads/TurboEXE-Firefox-Addon-v1.1.0.zip`](./Downloads/TurboEXE-Firefox-Addon-v1.1.0.zip) (or the extracted `manifest.json`).
4. **Native Messaging (Optional):** Copy your Extension ID into TurboEXE's **Browser Integration Hub** and click **Integrate**, or run `install-chrome-integration.bat <extension-id>`.

---

## 🛠️ Building & Running from Source (Windows)

| Requirement | Version | Notes |
|---|---|---|
| **Windows** | Windows 10 / 11 (x64) | Target desktop platform |
| **Node.js** | **≥ 22.5** (24 LTS recommended) | Required for built-in `node:sqlite` |
| **FFmpeg** | Any recent build | *Optional* — only needed for HLS/YouTube muxing (`PATH` or `winget install Gyan.FFmpeg`) |

```powershell
# Install dependencies
npm install

# Run Vite dev server + Electron app together
npm run dev:app

# Or run tests and build the Windows NSIS installer
npm test
npm run package:win
```

---

## 📁 Repository Structure

```text
TurboGrab/
├── electron/                 # Electron main process, SQLite WAL & parallel HTTP engine
├── src/                      # React 18 TypeScript + Tailwind UI (Light & Dark modes)
├── extension/                # MV3 Browser extension (Edge & Firefox) + Windows native host
├── packaging/winget/         # WinGet manifests for v1.1.0
├── scripts/                  # Dev launcher & Edge/Firefox extension packager
├── tests/                    # Engine, Windows browser, E2E & React UI test suites
├── Downloads/                # Packaged Windows installer & extension archives
├── Documentation/            # Architecture, API, security & Windows install docs
└── assets/                   # Windows UI screenshots & social preview banner
```

---

## 🔒 Security & Privacy

* Sandboxed Electron renderer (`contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`)
* Bridge binds strictly to `127.0.0.1:48123` with extension-origin validation
* Filename & destination path-traversal sanitization (`resolveDestinationPath`)
* Zero auto-execution of downloaded files and zero telemetry

See [SECURITY.md](.github/SECURITY.md) and [Documentation/SECURITY.md](Documentation/SECURITY.md).

---

## 🗺️ Roadmap

- [ ] Publish extension on Microsoft Edge Add-ons & Firefox Add-ons (AMO)
- [ ] Submit WinGet manifest (`winget install TurboEXE`)
- [ ] Windows Authenticode code signing (eliminate SmartScreen prompt)
- [ ] In-app auto-updater via `electron-updater`
- [ ] Optional bundled Windows FFmpeg binary

---

## 🤝 Contributing & License

Contributions are welcome! See [CONTRIBUTING.md](CONTRIBUTING.md) and [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).
Licensed under the [MIT License](LICENSE).
