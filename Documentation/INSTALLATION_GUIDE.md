# TurboGrab 1.2 — Windows Installation & Setup Guide

## 1. Supported Operating System
TurboGrab `v1.2.0` targets **Windows 10 and Windows 11 (x64)**.

---

## 2. Installing or Running TurboGrab on Windows

### Option A: Windows Installer (`.exe`)
1. Download [`TurboGrab-Setup-1.2.0.exe`](https://github.com/Aryan-lakhotia99/TurboGrab/releases/download/v1.2.0/TurboGrab-Setup-1.2.0.exe) from the [Releases page](https://github.com/Aryan-lakhotia99/TurboGrab/releases/latest).
2. If Windows SmartScreen prompts *"Windows protected your PC"*, verify the SHA-256 hash against the Release notes (`Get-FileHash -Algorithm SHA256 "$HOME\Downloads\TurboGrab-Setup-1.2.0.exe"`), then click **More info → Run anyway**.
3. Follow the installer wizard (per-user install, Desktop & Start Menu shortcuts, optional silent background tray startup).

### Option B: Portable Executable (`.exe`)
1. Download [`TurboGrab-Portable-1.2.0.exe`](https://github.com/Aryan-lakhotia99/TurboGrab/releases/download/v1.2.0/TurboGrab-Portable-1.2.0.exe).
2. Double-click directly — no installer or administrator rights required. App data, SQLite history, and local engine binaries live cleanly in `%APPDATA%\TurboGrab`.

### Option C: Run or Package from Source
1. Install **Node.js ≥ 22.5** (`24 LTS` recommended).
2. Install **FFmpeg** (optional, required for 1080p/4K YouTube & HLS muxing): `winget install Gyan.FFmpeg`.
3. Clone and start:
   ```powershell
   npm install
   npm run dev:app
   ```
   Or build both Windows executables locally:
   ```powershell
   npm run package:win
   ```

---

## 3. Telegram Hub First-Time Setup (Optional)
1. Open the **Telegram** tab in the left workstation sidebar.
2. TurboGrab provisions the official `tdl` binary automatically into `%APPDATA%\TurboGrab\engines\` on first use.
3. Sign in locally with **Phone & Code (+ 2FA)**, **QR Code** (*Telegram Mobile → Settings → Devices → Link Desktop Device*), or **Telegram Desktop `tdata` Import**.
4. Browse any joined public channel, private channel/group, or Saved Messages, choose video/all/document filters, and download in oldest-to-newest series order with automatic resume and `FloodWait` pacing.

---

## 4. Browser Extension Integration
1. Keep **TurboGrab** running (local loopback bridge listens on `127.0.0.1:48123`).
2. Extract `TurboGrab-Browser-Extension-1.2.0.zip` (or load `extension/`) via **Developer mode → Load unpacked** in Chrome, Edge, or Brave, or via `about:debugging` in Firefox.
3. Open **Browser Integration** in TurboGrab to register your native messaging host (`com.turbograb.host`).
