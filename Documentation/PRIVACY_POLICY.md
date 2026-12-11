# TurboGrab — Privacy & Local Data Policy (`v1.2.0`)

## 1. 100% Local-First Architecture
TurboGrab runs completely on your Windows device. All download orchestration, SQLite indexing, SHA-256 verification, and media processing occur locally with zero telemetry servers.

## 2. Network & Credential Handling
- **Zero Telemetry / Analytics:** TurboGrab collects no usage telemetry, crash uploads, or personal identifiers.
- **Browser Loopback Only:** Extension communication happens exclusively on `127.0.0.1:48123` and Windows Native Messaging (`stdio`) pipes. Captured browser cookies/headers stay in local process/task state only for authenticated downloads.
- **Local Telegram BoltDB Session:** When you sign into the optional **Telegram** view, your session key is created directly between your PC and Telegram's servers via `tdl` and stored locally inside `%APPDATA%\TurboGrab\tdl_storage`. TurboGrab never relays OTPs, 2FA passwords, or session files to any third-party host.

## 3. On-Device Data Storage
- Queue metadata, categories, schedules, and history reside locally in `%APPDATA%\TurboGrab\turbograb.db` (`node:sqlite` WAL).
- Optional external engine binaries (`yt-dlp.exe`, `tdl.exe`) reside in `%APPDATA%\TurboGrab\engines\` and can be removed at any time along with your local session via **Log Out** in the Telegram view.
