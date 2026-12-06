# TurboEXE 1.1 Official Windows Downloads

This directory mirrors the Windows release deliverables for **TurboEXE 1.1**, tracked with **Git Large File Storage (Git LFS)**.

---

## 📦 Available Windows Packages

| Package | Version | Size | SHA-256 Checksum | Purpose |
|---|---|---|---|---|
| | [`TurboEXE Setup 1.1.0.exe`](./TurboEXE%20Setup%201.1.0.exe) | `1.1.0` | `120.62 MB` | `54C5CEC47E5305BCE983A83B51B999B7E81362EDF162EDB3942FD413E5CCBA7B` | Full Windows 10/11 (x64) NSIS Installer |
| [`TurboEXE-Edge-Extension-v1.1.0.zip`](./TurboEXE-Edge-Extension-v1.1.0.zip) | `1.1.0` | `24.94 KB` | `88059367B40A0AB23902F454A4747C4B771EFBC91F32FB48A6149FCFEAEEF222` | Store-ready Microsoft Edge MV3 Extension |
| [`TurboEXE-Firefox-Addon-v1.1.0.zip`](./TurboEXE-Firefox-Addon-v1.1.0.zip) | `1.1.0` | `24.99 KB` | `B3FE48B6678BADB594E92FB17A3110AFED031CB4E1E3EB0DA34F493191CFC476` | Store-ready Mozilla Firefox MV3 Add-on (`manifest.json` at root) |
| [`TurboEXE-Browser-Extension-v1.1.0.zip`](./TurboEXE-Browser-Extension-v1.1.0.zip) | `1.1.0` | `28.22 KB` | `E036A4B3CF21246281D50E77DA367DCD3A65B05B68C0AC783735341CBBE642C5` | Complete Extension + Windows Native Host files |
| [`extension/`](./extension) | `1.1.0` | Directory | — | Unpacked Extension Directory |

---

## 🔒 Integrity Verification (Windows PowerShell)

```powershell
Get-FileHash -Path "TurboEXE Setup 1.1.0.exe" -Algorithm SHA256
```
Expected Hash:
```
54C5CEC47E5305BCE983A83B51B999B7E81362EDF162EDB3942FD413E5CCBA7B
```
