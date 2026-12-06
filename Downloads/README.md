# TurboEXE 1.1 Official Windows Downloads

This directory contains the release distribution binaries for **TurboEXE 1.1 (Windows-only)**, tracked using **Git Large File Storage (Git LFS)**.

*(macOS, Linux, and Android APK packages are not distributed.)*

---

## 📦 Available Download Packages (Windows)

| Platform | Package | Size | SHA-256 Checksum | Tracking |
|---|---|---|---|---|
| **Windows 10 / 11 (x64)** | [`TurboEXE Setup 1.1.0.exe`](./TurboEXE%20Setup%201.1.0.exe) | 120.62 MB | `679D7D371E6667B35FCB4E3C7214BA37FE96F36ECD62A601EC25DFFBFB673CC7` | Git LFS |
| **Browser Extension (Zip)** | [`TurboEXE-Browser-Extension-v1.1.0.zip`](./TurboEXE-Browser-Extension-v1.1.0.zip) | 28.22 KB | `E036A4B3CF21246281D50E77DA367DCD3A65B05B68C0AC783735341CBBE642C5` | Direct / Git LFS |
| **Browser Extension (Unpacked)** | [`extension/`](./extension) | Directory | Ready to Load (`chrome://extensions`) | Direct Repository |

---

## 🚀 How to Download

### Method 1: Web Browser Download from GitHub
1. Click on [`TurboEXE Setup 1.1.0.exe`](./TurboEXE%20Setup%201.1.0.exe).
2. Click **Download** / **View raw** on GitHub.
3. Run `TurboEXE Setup 1.1.0.exe` to install **TurboEXE 1.1**.

### Method 2: Git LFS Clone / Pull
If you cloned the repository with Git, pull the installer binary using:
```powershell
git lfs install
git lfs pull
```

---

## 🔒 Checksum Verification (Windows PowerShell)

To verify the integrity of the Windows installer:
```powershell
Get-FileHash -Path "TurboEXE Setup 1.1.0.exe" -Algorithm SHA256
```
Expected Hash:
```
679D7D371E6667B35FCB4E3C7214BA37FE96F36ECD62A601EC25DFFBFB673CC7
```
