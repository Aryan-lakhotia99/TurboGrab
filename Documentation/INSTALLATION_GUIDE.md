# TurboEXE 1.1 — Windows Desktop Installation & Deployment Guide

## 1. Supported Operating Systems
TurboEXE 1.1 is built exclusively for **Windows Desktop**:
- **Windows**: Windows 10 and Windows 11 (x64)

*(macOS, Linux, and Android APK packages are not distributed.)*

---

## 2. Windows Installation

### Option A: Standard NSIS Installer (.exe)
1. Download `TurboEXE Setup 1.1.0.exe` from [`Downloads/`](../Downloads) or GitHub Releases.
2. Run `TurboEXE Setup 1.1.0.exe`.
3. Select your installation folder (Default: `%LocalAppData%\Programs\TurboEXE`).
4. TurboEXE automatically creates:
   - Desktop shortcut (`TurboEXE`)
   - Start Menu shortcut
   - Windows Registry uninstaller
5. Launch **TurboEXE** from your Start Menu or Desktop.

### Option B: Developer / Source Launch
1. Ensure Node.js 22.5+ (Node 24 recommended) is installed.
2. Double-click `TurboGrab.bat` or `Start-TurboGrab-With-Chrome.bat`, or run:
   ```cmd
   npm install
   npm run build
   npm run start:prod
   ```

---

## 3. Browser Extension Integration Workflow
When TurboEXE 1.1 launches, open **Browser Integration Hub** or the **Setup Wizard**:
1. **System Detection**: Verifies Windows environment and CPU architecture.
2. **Browser Selection**: Detects Chrome, Edge, Firefox, Brave, and Opera.
3. **Extension Load**: Load `extension/` unpacked in `chrome://extensions/` (`Developer mode`).
4. **Native Host Registration**: Paste your 32-character Extension ID in **Browser Integration Hub** and click **Integrate** (writes manifests in `%USERPROFILE%\.turbograb\native-host` and `HKCU\Software\...\NativeMessagingHosts`).
5. **Connection Verification**: Real-time heartbeat probe confirms the loopback WebSocket bridge (`127.0.0.1:48123`).
