# TurboGrab `v1.2.0` Official Windows Downloads

Official Windows installers, portable builds, and browser extension packages are distributed directly on the **[GitHub Releases Tab](https://github.com/Aryan-lakhotia99/TurboGrab/releases/latest)** to avoid Git LFS bloat.

---

## 📦 Latest Release (`v1.2.0`)

| Package | Version | Target | Download Link |
|---|---|---|---|
| **`TurboGrab-Setup-1.2.0.exe`** | `1.2.0` | Windows 10/11 (x64) NSIS Installer | [Download from Releases](https://github.com/Aryan-lakhotia99/TurboGrab/releases/download/v1.2.0/TurboGrab-Setup-1.2.0.exe) |
| **`TurboGrab-Portable-1.2.0.exe`** | `1.2.0` | Windows 10/11 (x64) Portable App | [Download from Releases](https://github.com/Aryan-lakhotia99/TurboGrab/releases/download/v1.2.0/TurboGrab-Portable-1.2.0.exe) |
| **`TurboGrab-Browser-Extension-1.2.0.zip`** | `1.2.0` | Chrome, Edge, Brave & Firefox MV3 Extension | [Download from Releases](https://github.com/Aryan-lakhotia99/TurboGrab/releases/download/v1.2.0/TurboGrab-Browser-Extension-1.2.0.zip) |

*Note: Legacy `v1.1.0` (`TurboEXE Setup 1.1.0.exe`) files remain archived in this directory for backwards compatibility with older README/tag links.*

---

## 🔒 Integrity Verification (Windows PowerShell)

Verify any downloaded `.exe` against the SHA-256 checksums published in the **`v1.2.0` GitHub Release notes**:

```powershell
Get-FileHash -Path "$HOME\Downloads\TurboGrab-Setup-1.2.0.exe" -Algorithm SHA256
Get-FileHash -Path "$HOME\Downloads\TurboGrab-Portable-1.2.0.exe" -Algorithm SHA256
```
