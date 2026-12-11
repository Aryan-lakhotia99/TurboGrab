# TurboGrab Security & Privacy Policy (`v1.2.0`)

Security is a foundational pillar of TurboGrab across the Electron workstation, download engines, and MV3 browser extension. For vulnerability disclosures, see [`.github/SECURITY.md`](../.github/SECURITY.md).

---

## 1. Electron Renderer Isolation & Sandboxing
* **`contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`** are strictly enforced on the main `BrowserWindow`.
* Only explicit typed IPC methods are exposed via `contextBridge` in [`electron/preload.cjs`](../electron/preload.cjs).
* Single-instance locking prevents duplicate bridge listeners and BoltDB lock contention.

---

## 2. Subprocess & Binary Safety
* **Hidden Child Execution (`windowsHide: true`):** All calls to `FFmpeg`, `yt-dlp`, and `tdl` enforce `execFile` / `spawn` argument arrays (no shell string interpolation) with `windowsHide: true`.
* **Zero Auto-Execution:** Downloaded programs (`.exe`, `.msi`, `.bat`, `.ps1`) are **never** executed automatically.
* **Lock-Safe Atomic Engine Updates:** `engineManager.cjs` validates GitHub release artifacts, extracts official binaries via pure Node ZIP handling, and defers file swaps until zero active transfers are running.

---

## 3. Path Traversal & Filename Sanitization
* Inbound filenames and Telegram/YouTube output paths pass through strict sanitization stripping control characters and relative traversal tokens (`../`, `..\\`), enforcing safe destination resolution.

---

## 4. Loopback Bridge & Extension Isolation
* **Loopback-Only Binding (`127.0.0.1:48123`):** External network hosts cannot reach the bridge.
* **Extension Origin Validation & Rate Limiting:** Non-extension web origins (`http://localhost:*`, arbitrary websites) are rejected with `403 Forbidden`, with inbound messages rate-limited (40 requests / 5s).
* **Extension Store Isolation:** [`extension/`](../extension) contains zero Telegram/MTProto functionality and interacts solely with standard web downloads and browser media capture.

---

## 5. Cryptographic Integrity & Session Privacy
* Streaming SHA-256 verification records hashes directly in SQLite history.
* Telegram BoltDB session storage (`tdl_storage`) and SQLite databases stay exclusively inside local user AppData with sensitive inputs redacted from logs.
