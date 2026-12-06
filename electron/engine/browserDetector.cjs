const fs = require('fs');
const path = require('path');
const os = require('os');
const { execSync, spawn } = require('child_process');

class BrowserDetector {
  constructor() {
    this.platform = process.platform; // Windows desktop build ('win32')
  }

  /**
   * Get OS and system metadata for the onboarding wizard
   */
  getSystemInfo() {
    const osName = this.platform === 'win32' ? 'Windows' : 'Unsupported OS';

    return {
      platform: this.platform,
      osName,
      osRelease: os.release(),
      arch: process.arch, // 'x64' | 'arm64' | 'ia32'
      hostname: os.hostname(),
      homeDir: os.homedir(),
      nodeVersion: process.version
    };
  }

  /**
   * Get Windows browser definitions
   */
  getBrowserDefinitions() {
    if (this.platform !== 'win32') {
      return [];
    }

    const home = os.homedir();
    const progFiles = process.env['ProgramFiles'] || 'C:\\Program Files';
    const progFilesX86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    const localAppData = process.env['LocalAppData'] || path.join(home, 'AppData', 'Local');

    return [
      {
        id: 'chrome',
        name: 'Google Chrome',
        type: 'chromium',
        execPaths: [
          path.join(progFiles, 'Google\\Chrome\\Application\\chrome.exe'),
          path.join(progFilesX86, 'Google\\Chrome\\Application\\chrome.exe'),
          path.join(localAppData, 'Google\\Chrome\\Application\\chrome.exe')
        ],
        regKey: 'HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\com.turbograb.host',
        storeUrl: 'https://chromewebstore.google.com'
      },
      {
        id: 'edge',
        name: 'Microsoft Edge',
        type: 'chromium',
        execPaths: [
          path.join(progFilesX86, 'Microsoft\\Edge\\Application\\msedge.exe'),
          path.join(progFiles, 'Microsoft\\Edge\\Application\\msedge.exe'),
          path.join(localAppData, 'Microsoft\\Edge\\Application\\msedge.exe')
        ],
        regKey: 'HKCU\\Software\\Microsoft\\Edge\\NativeMessagingHosts\\com.turbograb.host',
        storeUrl: 'https://microsoftedge.microsoft.com/addons'
      },
      {
        id: 'firefox',
        name: 'Mozilla Firefox',
        type: 'gecko',
        execPaths: [
          path.join(progFiles, 'Mozilla Firefox\\firefox.exe'),
          path.join(progFilesX86, 'Mozilla Firefox\\firefox.exe'),
          path.join(localAppData, 'Mozilla Firefox\\firefox.exe')
        ],
        regKey: 'HKCU\\Software\\Mozilla\\NativeMessagingHosts\\com.turbograb.host',
        storeUrl: 'https://addons.mozilla.org'
      },
      {
        id: 'brave',
        name: 'Brave Browser',
        type: 'chromium',
        execPaths: [
          path.join(progFiles, 'BraveSoftware\\Brave-Browser\\Application\\brave.exe'),
          path.join(progFilesX86, 'BraveSoftware\\Brave-Browser\\Application\\brave.exe'),
          path.join(localAppData, 'BraveSoftware\\Brave-Browser\\Application\\brave.exe')
        ],
        regKey: 'HKCU\\Software\\BraveSoftware\\Brave-Browser\\NativeMessagingHosts\\com.turbograb.host',
        storeUrl: 'https://chromewebstore.google.com'
      },
      {
        id: 'opera',
        name: 'Opera',
        type: 'chromium',
        execPaths: [
          path.join(localAppData, 'Programs\\Opera\\opera.exe'),
          path.join(progFiles, 'Opera\\opera.exe'),
          path.join(progFilesX86, 'Opera\\opera.exe')
        ],
        regKey: 'HKCU\\Software\\Opera Software\\NativeMessagingHosts\\com.turbograb.host',
        storeUrl: 'https://addons.opera.com'
      }
    ];
  }

  /**
   * Scan system for installed browsers
   */
  detectInstalledBrowsers() {
    const browsers = this.getBrowserDefinitions();
    const results = [];

    for (const b of browsers) {
      let isInstalled = false;
      let detectedExe = null;

      for (const p of b.execPaths) {
        if (p && fs.existsSync(p)) {
          isInstalled = true;
          detectedExe = p;
          break;
        }
      }

      // Check if native host is registered AND points to a valid manifest on disk
      let isHostRegistered = false;

      if (this.platform === 'win32') {
        try {
          const query = execSync(`reg query "${b.regKey}" /ve`, { stdio: 'pipe' }).toString();
          const match = query.match(/REG_SZ\s+(.+)/i);
          const regPath = match && match[1] ? match[1].trim() : '';
          if (regPath && fs.existsSync(regPath)) {
            const parsed = JSON.parse(fs.readFileSync(regPath, 'utf8'));
            if (b.type === 'gecko') {
              isHostRegistered = Array.isArray(parsed.allowed_extensions) && parsed.allowed_extensions.length > 0;
            } else {
              isHostRegistered = Array.isArray(parsed.allowed_origins) && parsed.allowed_origins.some(
                (o) => typeof o === 'string' && /^chrome-extension:\/\/[a-p]{32}\/$/.test(o)
              );
            }
          }
        } catch (_) {
          isHostRegistered = false;
        }
      } else {
        isHostRegistered = false;
      }

      results.push({
        id: b.id,
        name: b.name,
        type: b.type,
        isInstalled,
        executablePath: detectedExe,
        isHostRegistered,
        storeUrl: b.storeUrl
      });
    }

    return results;
  }

  /**
   * Validate a 32-character Chromium extension ID (letters a-p).
   */
  isValidChromeExtensionId(id) {
    return typeof id === 'string' && /^[a-p]{32}$/.test(id.trim());
  }

  /**
   * Derive Chromium extension ID if manifest.json carries a public `key`, or accept explicit ID / env var.
   * Never invents placeholder IDs or uses wildcards.
   */
  resolveChromeAllowedOrigin(extensionId, rootDir) {
    const candidate = (extensionId || process.env.TURBOGRAB_EXTENSION_ID || '').trim();
    if (this.isValidChromeExtensionId(candidate)) {
      return `chrome-extension://${candidate}/`;
    }
    if (rootDir) {
      try {
        const manifestPath = path.join(rootDir, 'extension', 'manifest.json');
        if (fs.existsSync(manifestPath)) {
          const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
          if (manifest && typeof manifest.key === 'string' && manifest.key.trim()) {
            const crypto = require('crypto');
            const der = Buffer.from(manifest.key.trim(), 'base64');
            const hash = crypto.createHash('sha256').update(der).digest('hex').slice(0, 32);
            const derivedId = Array.from(hash).map((ch) => String.fromCharCode(97 + parseInt(ch, 16))).join('');
            if (this.isValidChromeExtensionId(derivedId)) {
              return `chrome-extension://${derivedId}/`;
            }
          }
        }
      } catch (_) {}
    }
    return null;
  }

  /**
   * Unregister obsolete Native Messaging Host entries cleanly.
   */
  unregisterNativeHost() {
    const results = [];
    if (this.platform === 'win32') {
      for (const b of this.getBrowserDefinitions()) {
        try {
          execSync(`reg delete "${b.regKey}" /f`, { stdio: 'pipe' });
          results.push({ key: b.regKey, success: true });
        } catch (err) {
          results.push({ key: b.regKey, success: false, error: err.message });
        }
      }
      const nativeDir = path.join(os.homedir(), '.turbograb', 'native-host');
      for (const f of ['com.turbograb.host.json', 'com.turbograb.host.firefox.json']) {
        const fp = path.join(nativeDir, f);
        try { if (fs.existsSync(fp)) fs.unlinkSync(fp); } catch (_) {}
      }
    } else {
      for (const b of this.getBrowserDefinitions()) {
        if (!b.nativeHostDir) continue;
        const targetFile = path.join(b.nativeHostDir, 'com.turbograb.host.json');
        try {
          if (fs.existsSync(targetFile)) fs.unlinkSync(targetFile);
          results.push({ path: targetFile, success: true });
        } catch (err) {
          results.push({ path: targetFile, success: false, error: err.message });
        }
      }
    }
    return results;
  }

  /**
   * Register Native Messaging Host on Windows.
   * Uses user-writable ~/.turbograb/native-host pointing to unpacked host launcher.
   */
  registerNativeHost(projectRoot, options = {}) {
    const rootDir = projectRoot || path.resolve(__dirname, '..', '..');
    const results = [];
    const allowedOrigin = this.resolveChromeAllowedOrigin(options && options.extensionId, rootDir);
    let firefoxId = 'turbograb-interceptor@turbograb.app';
    try {
      const ffManifestPath = path.join(rootDir, 'extension', 'firefox-manifest.json');
      if (fs.existsSync(ffManifestPath)) {
        const ffManifest = JSON.parse(fs.readFileSync(ffManifestPath, 'utf8'));
        const geckoId = ffManifest?.browser_specific_settings?.gecko?.id;
        if (typeof geckoId === 'string' && geckoId.trim()) {
          firefoxId = geckoId.trim();
        }
      }
    } catch (_) {}

    if (this.platform === 'win32') {
      const hostBatPath = path.join(rootDir, 'extension', 'host', 'turbograb_host.bat');
      const userNativeDir = path.join(os.homedir(), '.turbograb', 'native-host');
      fs.mkdirSync(userNativeDir, { recursive: true });

      const chromeManifest = path.join(userNativeDir, 'com.turbograb.host.json');
      const firefoxManifest = path.join(userNativeDir, 'com.turbograb.host.firefox.json');

      if (allowedOrigin) {
        fs.writeFileSync(chromeManifest, JSON.stringify({
          name: 'com.turbograb.host',
          description: 'TurboGrab Native Messaging Host for Chromium Browsers',
          path: hostBatPath,
          type: 'stdio',
          allowed_origins: [allowedOrigin]
        }, null, 2) + '\n', 'utf8');
      }

      fs.writeFileSync(firefoxManifest, JSON.stringify({
        name: 'com.turbograb.host',
        description: 'TurboGrab Native Messaging Host for Firefox',
        path: hostBatPath,
        type: 'stdio',
        allowed_extensions: [firefoxId]
      }, null, 2) + '\n', 'utf8');

      const chromiumKeys = [
        'HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\com.turbograb.host',
        'HKCU\\Software\\Microsoft\\Edge\\NativeMessagingHosts\\com.turbograb.host',
        'HKCU\\Software\\BraveSoftware\\Brave-Browser\\NativeMessagingHosts\\com.turbograb.host',
        'HKCU\\Software\\Opera Software\\NativeMessagingHosts\\com.turbograb.host'
      ];

      for (const key of chromiumKeys) {
        if (!allowedOrigin) {
          results.push({
            key,
            success: false,
            needsExtensionId: true,
            error: 'Missing Chromium Extension ID (load unpacked extension in chrome://extensions and paste its 32-character ID).'
          });
          continue;
        }
        try {
          execSync(`reg add "${key}" /ve /t REG_SZ /d "${chromeManifest}" /f`, { stdio: 'pipe' });
          results.push({ key, path: chromeManifest, success: true });
        } catch (err) {
          results.push({ key, success: false, error: err.message });
        }
      }

      const ffKey = 'HKCU\\Software\\Mozilla\\NativeMessagingHosts\\com.turbograb.host';
      try {
        execSync(`reg add "${ffKey}" /ve /t REG_SZ /d "${firefoxManifest}" /f`, { stdio: 'pipe' });
        results.push({ key: ffKey, path: firefoxManifest, success: true });
      } catch (err) {
        results.push({ key: ffKey, success: false, error: err.message });
      }
    } else {
      results.push({
        success: false,
        error: 'TurboEXE 1.1 native messaging registration is supported on Windows only.'
      });
    }

    return results;
  }
}

module.exports = new BrowserDetector();
