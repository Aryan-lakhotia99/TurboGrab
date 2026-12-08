const assert = require('assert');
const fs = require('fs');
const path = require('path');
const Module = require('module');
const ts = require('typescript');
const { JSDOM } = require('jsdom');

// Set up JSDOM global environment before importing React / ReactDOM
const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
  url: 'http://localhost:1420/'
});
global.window = dom.window;
global.document = dom.window.document;
global.HTMLElement = dom.window.HTMLElement;
global.HTMLFormElement = dom.window.HTMLFormElement;
global.HTMLInputElement = dom.window.HTMLInputElement;
global.HTMLSelectElement = dom.window.HTMLSelectElement;
global.HTMLButtonElement = dom.window.HTMLButtonElement;
global.Element = dom.window.Element;
global.SVGElement = dom.window.SVGElement;
global.DocumentFragment = dom.window.DocumentFragment;
global.NodeFilter = dom.window.NodeFilter;
global.MutationObserver = dom.window.MutationObserver;
global.getComputedStyle = dom.window.getComputedStyle;
if (!dom.window.requestAnimationFrame) {
  dom.window.requestAnimationFrame = (cb) => setTimeout(cb, 0);
}
if (!dom.window.cancelAnimationFrame) {
  dom.window.cancelAnimationFrame = (id) => clearTimeout(id);
}
global.requestAnimationFrame = dom.window.requestAnimationFrame;
global.cancelAnimationFrame = dom.window.cancelAnimationFrame;
global.Event = dom.window.Event;
global.CustomEvent = dom.window.CustomEvent;
global.MouseEvent = dom.window.MouseEvent;
global.KeyboardEvent = dom.window.KeyboardEvent;
global.Node = dom.window.Node;
global.localStorage = dom.window.localStorage;
if (!dom.window.matchMedia) {
  dom.window.matchMedia = () => ({
    matches: false,
    media: '',
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  });
}
global.matchMedia = dom.window.matchMedia;
if (!global.ResizeObserver) {
  global.ResizeObserver = class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}
if (!global.navigator) {
  Object.defineProperty(global, 'navigator', { value: dom.window.navigator, writable: true });
}
global.IS_REACT_ACT_ENVIRONMENT = true;

const srcDirRoot = path.resolve(__dirname, '..', 'src');
const originalResolveFilename = Module._resolveFilename;
Module._resolveFilename = function (request, parent, isMain, options) {
  if (typeof request === 'string' && request.startsWith('@/')) {
    return originalResolveFilename.call(this, path.join(srcDirRoot, request.slice(2)), parent, isMain, options);
  }
  return originalResolveFilename.call(this, request, parent, isMain, options);
};

// Register on-the-fly TypeScript/TSX loader using repo's typescript dependency
require.extensions['.ts'] = require.extensions['.tsx'] = function compileTs(module, filename) {
  const source = fs.readFileSync(filename, 'utf8');
  const transpiled = ts.transpileModule(source, {
    fileName: filename,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      jsx: ts.JsxEmit.ReactJSX,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
      allowSyntheticDefaultImports: true
    }
  });
  return module._compile(transpiled.outputText, filename);
};

// Stub icon library lightly so Lucide SVGs render cleanly in CJS test
const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'lucide-react') {
    return new Proxy({}, {
      get(_t, prop) {
        return function MockIcon() { return null; };
      }
    });
  }
  return originalLoad.apply(this, arguments);
};

const React = require('react');
const { act } = require('react');
const { createRoot } = require('react-dom/client');

const srcDir = path.resolve(__dirname, '..', 'src');

// Helper to dispatch React-compatible input events
function setInputValue(input, value) {
  const proto = Object.getPrototypeOf(input);
  const desc = Object.getOwnPropertyDescriptor(proto, 'value');
  if (desc && desc.set) desc.set.call(input, value);
  else input.value = value;
  input.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  input.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
}

async function flush() {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 25));
  });
}

async function runUiTests() {
  console.log('================================================================');
  console.log('   TurboGrab React UI & State Integration Verification Suite');
  console.log('================================================================');

  let clipboardReads = 0;
  const mockSettings = {
    theme: 'light',
    default_download_folder: path.join(require('os').tmpdir(), 'tg_ui_downloads'),
    max_connections_per_task: '8',
    download_mode: 'high_speed',
    clipboard_monitor: 'false',
    auto_organize: 'true'
  };
  let lastStartedParams = null;

  // Provide mocked electronAPI cleanly matching Electron preload contract
  window.electronAPI = {
    getAllDownloads: async () => [
      {
        id: 'dl_done',
        url: 'https://cdn.example.com/windows-sdk-2026.iso',
        filename: 'windows-sdk-2026.iso',
        destination_path: 'C:\\Downloads\\windows-sdk-2026.iso',
        total_bytes: 1000,
        downloaded_bytes: 1000,
        speed_bps: 0,
        eta_seconds: 0,
        status: 'completed',
        is_stream: false,
        segments: [],
        created_at: 2000,
        updated_at: 2000
      },
      {
        id: 'dl_paused',
        url: 'https://cdn.example.com/archive.zip',
        filename: 'archive-backup.zip',
        destination_path: 'C:\\Downloads\\archive.zip',
        total_bytes: 2000,
        downloaded_bytes: 500,
        speed_bps: 0,
        eta_seconds: 0,
        status: 'paused',
        is_stream: false,
        segments: [],
        created_at: 1000,
        updated_at: 1000
      }
    ],
    getQueueStats: async () => ({ global_speed_bps: 0, active_downloads: 0, total_downloads: 2, speed_limit_bps: 0 }),
    startDownload: async (params) => { lastStartedParams = params; return 'dl_new'; },
    getAllSettings: async () => ({ ...mockSettings }),
    setSetting: async (k, v) => { mockSettings[k] = String(v); return true; },
    getCategories: async () => [],
    saveCategory: async () => true,
    deleteCategory: async () => true,
    readClipboardText: async () => { clipboardReads++; return 'https://example.com/movie.mp4'; },
    checkBridgeStatus: async () => ({ bound: true, status: 'online', port: 48123, pid: 1234 }),
    detectBrowsers: async () => [],
    getSystemInfo: async () => ({ platform: 'win32', osName: 'Windows', osRelease: '10', arch: 'x64', hostname: 'test', homeDir: 'C:\\Users\\Test', nodeVersion: 'v24' }),
    getExtensionPath: async () => 'extension',
    probeMedia: async (url) => ({
      success: true,
      isYouTube: true,
      title: 'Sample Probed Clip',
      maxHeight: 720,
      maxQualityLabel: '720p',
      formats: [
        { value: '720p', height: 720, badge: '720p', label: 'HD 720p', isAudio: false },
        { value: '360p', height: 360, badge: '360p', label: 'Fast 360p', isAudio: false },
        { value: 'audio', height: 0, badge: 'MP3', label: 'Audio Track Only (.mp3)', isAudio: true }
      ]
    }),
    onPromptDownloadLocation: () => () => {},
    consumePendingPrompts: async () => [],
    selectDirectory: async () => path.join(require('os').tmpdir(), 'tg_selected_folder')
  };

  const App = require(path.join(srcDir, 'App.tsx')).default;
  const { NewDownloadModal } = require(path.join(srcDir, 'components', 'NewDownloadModal.tsx'));
  const { ScheduleDownloadModal } = require(path.join(srcDir, 'components', 'ScheduleDownloadModal.tsx'));
  const { MediaSnifferModal } = require(path.join(srcDir, 'components', 'MediaSnifferModal.tsx'));
  const { CategoriesView } = require(path.join(srcDir, 'components', 'CategoriesView.tsx'));

  const container = document.getElementById('root');
  const root = createRoot(container);

  // [UI Test 1]: Mount App, verify ExtensionBridgeStatus, Dark Mode Persistence, Dashboard Search, Wizard Button, Clipboard off
  console.log('\n[UI Test 1] App mounts ExtensionBridgeStatus, persists Dark Mode, filters Dashboard search, respects clipboard_monitor=false...');
  await act(async () => {
    root.render(React.createElement(App));
  });
  await flush();

  assert.ok(container.textContent.includes('Extension Bridge: 127.0.0.1:48123'), 'ExtensionBridgeStatus must be mounted');
  assert.ok(container.textContent.includes('windows-sdk-2026.iso') && container.textContent.includes('archive-backup.zip'), 'Dashboard shows both downloads initially');

  // Filter Dashboard via Navbar search
  const searchInput = container.querySelector('input[placeholder="Search downloads..."]');
  assert.ok(searchInput, 'Navbar search input exists');
  await act(async () => { setInputValue(searchInput, 'archive'); });
  assert.ok(!container.textContent.includes('windows-sdk-2026.iso'), 'Dashboard search filters out non-matching item');
  assert.ok(container.textContent.includes('archive-backup.zip'), 'Dashboard search retains matching item');
  await act(async () => { setInputValue(searchInput, ''); });
  assert.ok(container.textContent.includes('windows-sdk-2026.iso'), 'Clearing search restores full Dashboard list');

  // Toggle Dark Mode -> verify documentElement classList and persisted setting
  const darkBtn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent.includes('Dark Mode'));
  assert.ok(darkBtn, 'Dark mode toggle button exists');
  await act(async () => { darkBtn.click(); });
  assert.strictEqual(document.documentElement.classList.contains('dark'), true, 'documentElement must gain .dark class');
  assert.strictEqual(mockSettings.theme, 'dark', 'Theme must persist via api.setSetting');

  // Open Browser Integration -> Setup Wizard opens OnboardingWizardModal
  const biBtn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent.includes('Browser Integration'));
  await act(async () => { biBtn.click(); });
  await flush();
  const wizardBtn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent.includes('Setup Wizard'));
  assert.ok(wizardBtn, 'onOpenWizard must be passed to BrowserIntegrationView');
  await act(async () => { wizardBtn.click(); });
  await flush();
  assert.ok(container.textContent.includes('TurboEXE 1.1 Setup Wizard'), 'OnboardingWizardModal must open');

  // Ensure clipboard_monitor=false never polled clipboard
  assert.strictEqual(clipboardReads, 0, 'ClipboardPrompt must not poll when clipboard_monitor is false');
  console.log('  PASS: ExtensionBridgeStatus, OnboardingWizardModal, Dark Mode persistence, Dashboard Search & Clipboard guard verified');

  // [UI Test 2]: NewDownloadModal reset on close & submits connections/mode
  console.log('\n[UI Test 2] NewDownloadModal resets fields on close and forwards connections/mode...');
  let ndSubmit = null;
  let ndOpen = true;
  await act(async () => {
    root.render(React.createElement(NewDownloadModal, {
      isOpen: ndOpen,
      initialUrl: 'https://example.com/first.zip',
      onClose: () => { ndOpen = false; },
      onStartDownload: async (p) => { ndSubmit = p; },
      isDark: true
    }));
  });
  await flush();
  assert.ok(container.querySelector('input[type="url"]').value.includes('first.zip'));
  // Close & reopen without initialUrl -> must NOT keep first.zip
  await act(async () => {
    root.render(React.createElement(NewDownloadModal, {
      isOpen: false,
      onClose: () => {},
      onStartDownload: async () => {},
      isDark: true
    }));
  });
  await act(async () => {
    root.render(React.createElement(NewDownloadModal, {
      isOpen: true,
      onClose: () => {},
      onStartDownload: async (p) => { ndSubmit = p; },
      isDark: true
    }));
  });
  await flush();
  const reopenedUrlInput = container.querySelector('input[type="url"]');
  assert.strictEqual(reopenedUrlInput.value, '', 'Reopening NewDownloadModal must clear stale URL');
  await act(async () => { setInputValue(reopenedUrlInput, 'https://example.com/second.bin'); });
  await act(async () => { container.querySelector('form').dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true })); });
  await flush();
  assert.ok(ndSubmit && ndSubmit.url === 'https://example.com/second.bin' && ndSubmit.connections === 8 && ndSubmit.mode === 'high_speed', 'NewDownloadModal must forward settings-backed connections/mode');
  console.log('  PASS: NewDownloadModal state cleanup and connections/mode submission verified');

  // [UI Test 3]: ScheduleDownloadModal picks pausedOrQueued[0] instead of completed downloads[0]
  console.log('\n[UI Test 3] ScheduleDownloadModal initializes from pausedOrQueued[0]...');
  await act(async () => {
    root.render(React.createElement(ScheduleDownloadModal, {
      isOpen: true,
      onClose: () => {},
      downloads: [
        { id: 'completed_1', filename: 'done.iso', status: 'completed', total_bytes: 100, downloaded_bytes: 100, speed_bps: 0, eta_seconds: 0, url: 'https://x/done.iso', destination_path: 'C:/done.iso', is_stream: false, segments: [], created_at: 1, updated_at: 1 },
        { id: 'paused_2', filename: 'later.zip', status: 'paused', total_bytes: 100, downloaded_bytes: 20, speed_bps: 0, eta_seconds: 0, url: 'https://x/later.zip', destination_path: 'C:/later.zip', is_stream: false, segments: [], created_at: 2, updated_at: 2 }
      ],
      onScheduled: () => {},
      isDark: true
    }));
  });
  await flush();
  const schedSelect = container.querySelector('select');
  assert.strictEqual(schedSelect.value, 'paused_2', 'ScheduleDownloadModal must select paused_2 rather than completed_1');
  console.log('  PASS: ScheduleDownloadModal selection verified');

  // [UI Test 4]: MediaSnifferModal probes real backend and passes selected quality
  console.log('\n[UI Test 4] MediaSnifferModal real probe & quality propagation...');
  let sniffArgs = null;
  await act(async () => {
    root.render(React.createElement(MediaSnifferModal, {
      isOpen: true,
      onClose: () => {},
      onStartStreamDownload: (u, q, t) => { sniffArgs = { u, q, t }; },
      isDark: true
    }));
  });
  await flush();
  const streamInput = container.querySelector('input[type="url"]');
  await act(async () => { setInputValue(streamInput, 'https://www.youtube.com/watch?v=test123'); });
  const probeBtn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent.includes('Probe'));
  await act(async () => { probeBtn.click(); });
  await flush();
  assert.ok(container.textContent.includes('720p') && !container.textContent.includes('2160p'), 'MediaSnifferModal must render probed qualities up to 720p only');
  const mp3Option = Array.from(container.querySelectorAll('div')).find((d) => d.textContent && d.textContent.includes('Audio Track Only (.mp3)') && d.className.includes('cursor-pointer'));
  await act(async () => { mp3Option.click(); });
  const startMuxBtn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent.includes('Start Accelerated Demux'));
  await act(async () => { startMuxBtn.click(); });
  assert.deepStrictEqual(sniffArgs, { u: 'https://www.youtube.com/watch?v=test123', q: 'audio', t: 'Sample Probed Clip' });
  console.log('  PASS: MediaSnifferModal real probe & quality propagation verified');

  // [UI Test 5]: CategoriesView exposes Target Folder input & validates absolute folder
  console.log('\n[UI Test 5] CategoriesView custom folder input...');
  await act(async () => {
    root.render(React.createElement(CategoriesView, {
      onOpenFolder: () => {},
      isDark: true
    }));
  });
  await flush();
  const addCatBtn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent.includes('New Category'));
  await act(async () => { addCatBtn.click(); });
  const targetFolderInput = container.querySelector('input[placeholder*="absolute destination folder"]');
  assert.ok(targetFolderInput, 'CategoriesView modal must expose Target Folder input');
  console.log('  PASS: CategoriesView Target Folder input verified');

  await act(async () => { root.unmount(); });
  console.log('\n================================================================');
  console.log('   ALL 5 REACT UI & STATE INTEGRATION TESTS PASSED! (0 Failures)');
  console.log('================================================================\n');
}

runUiTests()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('\n❌ React UI Test Failure:', err);
    process.exit(1);
  });
