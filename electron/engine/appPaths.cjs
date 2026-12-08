const path = require('path');
const os = require('os');
const fs = require('fs');

function getElectronApp() {
  try {
    if (process.versions && process.versions.electron && process.type === 'browser') {
      const electron = require('electron');
      if (electron && electron.app && typeof electron.app.getPath === 'function') {
        return electron.app;
      }
    }
  } catch (_) {}
  return null;
}

/**
 * Resolve persistent user data directory:
 * - Inside Electron (installed or portable): strictly `app.getPath('userData')`
 * - Overridable via `TURBOGRAB_USER_DATA_DIR` (tests)
 * - Standalone Node test fallback: `~/.turbograb`
 */
function getUserDataDir() {
  if (process.env.TURBOGRAB_USER_DATA_DIR) {
    return path.resolve(process.env.TURBOGRAB_USER_DATA_DIR);
  }
  const app = getElectronApp();
  if (app) {
    return app.getPath('userData');
  }
  return path.join(os.homedir(), '.turbograb');
}

function getEnginesDir() {
  if (process.env.TURBOGRAB_ENGINES_DIR) {
    return path.resolve(process.env.TURBOGRAB_ENGINES_DIR);
  }
  return path.join(getUserDataDir(), 'engines');
}

function getTdlStorageDir() {
  if (process.env.TURBOGRAB_TDL_STORAGE_DIR) {
    return path.resolve(process.env.TURBOGRAB_TDL_STORAGE_DIR);
  }
  return path.join(getUserDataDir(), 'tdl_storage');
}

function getJobsDir() {
  if (process.env.TURBOGRAB_JOBS_DIR) {
    return path.resolve(process.env.TURBOGRAB_JOBS_DIR);
  }
  return path.join(getUserDataDir(), 'jobs');
}

function getStagingDir() {
  return path.join(getUserDataDir(), 'staging');
}

function getNativeHostDir() {
  return path.join(getUserDataDir(), 'native-host');
}

function ensureDir(dirPath) {
  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true });
  }
  return dirPath;
}

module.exports = {
  getElectronApp,
  getUserDataDir,
  getEnginesDir,
  getTdlStorageDir,
  getJobsDir,
  getStagingDir,
  getNativeHostDir,
  ensureDir
};
