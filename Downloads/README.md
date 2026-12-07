# TurboEXE 1.1 Official Windows Downloads

This directory mirrors the Windows release deliverables for **TurboEXE 1.1**, tracked with **Git Large File Storage (Git LFS)**.

---

## 📦 Available Windows Packages

| Package | Version | Size | SHA-256 Checksum | Purpose |
|---|---|---|---|---|
| | [`TurboEXE Setup 1.1.0.exe`](./TurboEXE%20Setup%201.1.0.exe) | `1.1.0` | `120.63 MB` | `075D3C3B6F9421759E76C1FE1021538234900104BA4F14A9BD65217AC162832D` | Full Windows 10/11 (x64) NSIS Installer |
| [`TurboEXE-Edge-Extension-v1.1.0.zip`](./TurboEXE-Edge-Extension-v1.1.0.zip) | `1.1.0` | `25.87 KB` | `541B648FDC4E77CDD108270A459030A2263375408E1B3BF85E008CC4EBC59949` | Store-ready Microsoft Edge MV3 Extension |
| [`TurboEXE-Firefox-Addon-v1.1.0.zip`](./TurboEXE-Firefox-Addon-v1.1.0.zip) | `1.1.0` | `25.92 KB` | `BBA11E03748D92881818EF24DFE01BA25CC7BE039123B56F08015F196493073E` | Store-ready Mozilla Firefox MV3 Add-on (`manifest.json` at root) |
| [`TurboEXE-Browser-Extension-v1.1.0.zip`](./TurboEXE-Browser-Extension-v1.1.0.zip) | `1.1.0` | `29.32 KB` | `F9875E2987875F6038FC6E2AE06AFC0E12527054FA4ED841700953F28F644F56` | Complete Extension + Windows Native Host files |
| [`extension/`](./extension) | `1.1.0` | Directory | — | Unpacked Extension Directory |

---

## 🔒 Integrity Verification (Windows PowerShell)

```powershell
Get-FileHash -Path "TurboEXE Setup 1.1.0.exe" -Algorithm SHA256
```
Expected Hash:
```
075D3C3B6F9421759E76C1FE1021538234900104BA4F14A9BD65217AC162832D
```
