const http = require('http');
const { spawn } = require('child_process');
const path = require('path');

const rootDir = path.resolve(__dirname, '..');
const isWin = process.platform === 'win32';
const npmCmd = isWin ? 'npm.cmd' : 'npm';

function probeVite() {
  return new Promise((resolve) => {
    const req = http.get('http://127.0.0.1:1420/', { timeout: 500 }, (res) => {
      res.resume();
      resolve(res.statusCode >= 200 && res.statusCode < 500);
    });
    req.on('error', () => resolve(false));
    req.on('timeout', () => {
      req.destroy();
      resolve(false);
    });
  });
}

async function main() {
  let viteProc = null;
  const alreadyUp = await probeVite();

  if (!alreadyUp) {
    console.log('[TurboGrab Dev] Starting Vite dev server on http://localhost:1420/ ...');
    viteProc = spawn(npmCmd, ['run', 'dev'], {
      cwd: rootDir,
      stdio: 'inherit',
      shell: isWin
    });

    const deadline = Date.now() + 20000;
    while (Date.now() < deadline) {
      if (await probeVite()) break;
      await new Promise((r) => setTimeout(r, 300));
    }
  }

  console.log('[TurboGrab Dev] Launching Electron desktop shell...');
  const electronBin = require('electron');
  const electronProc = spawn(electronBin, ['electron/main.cjs'], {
    cwd: rootDir,
    stdio: 'inherit',
    env: { ...process.env, TURBOGRAB_MODE: 'development' }
  });

  const cleanup = () => {
    if (viteProc && !viteProc.killed) {
      try {
        viteProc.kill();
      } catch (_) {}
    }
  };

  process.on('SIGINT', () => {
    cleanup();
    process.exit(0);
  });
  process.on('SIGTERM', () => {
    cleanup();
    process.exit(0);
  });

  electronProc.on('close', (code) => {
    cleanup();
    process.exit(code || 0);
  });
}

main().catch((err) => {
  console.error('[TurboGrab Dev Error]:', err);
  process.exit(1);
});
