/**
 * TurboEXE 1.1 Browser Extension Store Packager
 * Generates clean, store-ready archives for Microsoft Edge Add-ons and Firefox Add-ons (AMO).
 */

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const rootDir = path.resolve(__dirname, '..');
const extDir = path.join(rootDir, 'extension');
const releaseDir = path.join(rootDir, 'release');
const downloadsDir = path.join(rootDir, 'Downloads');

fs.mkdirSync(releaseDir, { recursive: true });
fs.mkdirSync(downloadsDir, { recursive: true });

const commonFiles = [
  'background.js',
  'content.js',
  'content.css',
  'popup.html',
  'popup.js',
  'popup.css',
  'icons'
];

function copyRelative(srcBase, dstBase, relPath) {
  const src = path.join(srcBase, relPath);
  const dst = path.join(dstBase, relPath);
  if (!fs.existsSync(src)) {
    throw new Error(`Missing required extension asset: ${src}`);
  }
  fs.cpSync(src, dst, { recursive: true });
}

function zipFolderContents(srcDir, destZip) {
  if (fs.existsSync(destZip)) fs.rmSync(destZip, { force: true });
  execFileSync(
    'powershell',
    [
      '-NoProfile',
      '-Command',
      `Compress-Archive -Path '${srcDir.replace(/'/g, "''")}\\*' -DestinationPath '${destZip.replace(/'/g, "''")}' -Force`
    ],
    { stdio: 'inherit' }
  );
}

const stageBase = fs.mkdtempSync(path.join(require('os').tmpdir(), 'turboexe_ext_pkg_'));
try {
  // 1. Microsoft Edge Add-ons store package
  const edgeStage = path.join(stageBase, 'edge');
  fs.mkdirSync(edgeStage, { recursive: true });
  copyRelative(extDir, edgeStage, 'manifest.json');
  for (const rel of commonFiles) copyRelative(extDir, edgeStage, rel);

  const edgeZipRelease = path.join(releaseDir, 'TurboEXE-Edge-Extension-v1.1.0.zip');
  zipFolderContents(edgeStage, edgeZipRelease);
  fs.copyFileSync(edgeZipRelease, path.join(downloadsDir, 'TurboEXE-Edge-Extension-v1.1.0.zip'));

  // 2. Firefox Add-ons (AMO) store package (renames firefox-manifest.json -> manifest.json)
  const firefoxStage = path.join(stageBase, 'firefox');
  fs.mkdirSync(firefoxStage, { recursive: true });
  fs.copyFileSync(path.join(extDir, 'firefox-manifest.json'), path.join(firefoxStage, 'manifest.json'));
  for (const rel of commonFiles) copyRelative(extDir, firefoxStage, rel);

  const firefoxZipRelease = path.join(releaseDir, 'TurboEXE-Firefox-Addon-v1.1.0.zip');
  zipFolderContents(firefoxStage, firefoxZipRelease);
  fs.copyFileSync(firefoxZipRelease, path.join(downloadsDir, 'TurboEXE-Firefox-Addon-v1.1.0.zip'));

  console.log('✓ Created Microsoft Edge store package:', edgeZipRelease);
  console.log('✓ Created Firefox AMO store package:', firefoxZipRelease);
} finally {
  fs.rmSync(stageBase, { recursive: true, force: true });
}
