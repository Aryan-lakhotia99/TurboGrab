/**
 * TurboEXE 1.1 Windows Browser Integration & Native Host Test Suite
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const browserDetector = require('../electron/engine/browserDetector.cjs');
const downloadManager = require('../electron/engine/downloadManager.cjs');

console.log('====================================================');
console.log('   TURBOEXE 1.1 WINDOWS BROWSER INTEGRATION SUITE   ');
console.log('====================================================\n');

// Test 1: Windows OS & Runtime Metadata
console.log('[Test 1]: Verifying Windows OS & Runtime Metadata...');
const sysInfo = browserDetector.getSystemInfo();
assert.strictEqual(sysInfo.platform, 'win32', 'TurboEXE 1.1 must run on Windows (win32)');
assert.strictEqual(sysInfo.osName, 'Windows', 'OS name must resolve to Windows');
assert(sysInfo.arch, 'CPU architecture must be detected');
console.log(`  ✓ System detected: ${sysInfo.osName} (${sysInfo.platform}) on ${sysInfo.arch}`);
console.log(`  ✓ Node.js runtime: ${sysInfo.nodeVersion}`);

// Test 2: Windows Browser Definitions & Guard
console.log('\n[Test 2]: Verifying Windows-Only Browser Catalog...');
const winBrowsers = browserDetector.getBrowserDefinitions();
assert(winBrowsers.some(b => b.id === 'chrome'), 'Windows catalog must include Chrome');
assert(winBrowsers.some(b => b.id === 'edge'), 'Windows catalog must include Edge');
assert(winBrowsers.some(b => b.id === 'firefox'), 'Windows catalog must include Firefox');
assert(winBrowsers.some(b => b.id === 'brave'), 'Windows catalog must include Brave');
assert(winBrowsers.some(b => b.id === 'opera'), 'Windows catalog must include Opera');

const origPlatform = browserDetector.platform;
browserDetector.platform = 'unsupported';
assert.deepStrictEqual(browserDetector.getBrowserDefinitions(), [], 'Non-Windows platforms must return empty catalog');
browserDetector.platform = origPlatform;
console.log(`  ✓ Windows browser catalog verified (${winBrowsers.length} browsers)`);

// Test 3: Host Browser Scan
console.log('\n[Test 3]: Scanning Windows Host for Installed Browsers...');
const detected = browserDetector.detectInstalledBrowsers();
assert(detected.length === winBrowsers.length, 'Scan must return all Windows browsers');
for (const b of detected) {
  console.log(`    - ${b.name}: ${b.isInstalled ? 'INSTALLED (' + b.executablePath + ')' : 'Not Installed'} | Native Host: ${b.isHostRegistered ? 'Registered' : 'Unregistered'}`);
}

// Test 4: Deduplication Verification
console.log('\n[Test 4]: Verifying Download Request Deduplication...');
const dupCheck = downloadManager.findDuplicate('https://example.com/unique_win_test.mp4', 'video.mp4');
assert(!dupCheck.isDuplicate, 'Brand new URL must not be flagged as duplicate');
console.log('  ✓ Pre-download deduplication check confirmed clean state');

// Test 5: Windows Native Host Batch Script (turbograb_host.bat)
console.log('\n[Test 5]: Verifying Windows Native Host Wrapper (turbograb_host.bat)...');
const batPath = path.resolve(__dirname, '..', 'extension', 'host', 'turbograb_host.bat');
assert(fs.existsSync(batPath), 'turbograb_host.bat must exist');
const batContent = fs.readFileSync(batPath, 'utf8');
assert(batContent.includes('native_host.cjs'), 'turbograb_host.bat must invoke native_host.cjs');
assert(!batContent.includes('src-tauri'), 'turbograb_host.bat must not reference legacy src-tauri');
console.log('  ✓ turbograb_host.bat syntax and Node execution target verified');

console.log('\n====================================================');
console.log('   ALL WINDOWS BROWSER TESTS PASSED! (0 Failures)   ');
console.log('====================================================\n');

downloadManager.dispose();
process.exit(0);
