const fs = require('fs');
const path = require('path');
const engineManager = require('./engineManager.cjs');
const { getStorageArgs, getTdlStorageDir, tdlWorkerQueue } = require('./tdlWorker.cjs');

function resetIncompleteStorage() {
  try {
    const dir = getTdlStorageDir();
    if (fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  } catch (_) {}
}

function loadNodePty() {
  try {
    if (process.resourcesPath) {
      const unpackedPty = path.join(process.resourcesPath, 'app.asar.unpacked', 'node_modules', 'node-pty');
      if (fs.existsSync(unpackedPty)) {
        return require(unpackedPty);
      }
    }
  } catch (_) {}
  return require('node-pty');
}

const pty = loadNodePty();

function stripAnsi(text) {
  return String(text || '')
    // OSC sequences (e.g. window title)
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
    // CSI sequences
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '')
    // Single-char ESC sequences
    .replace(/\x1b[@-Z\\-_]/g, '')
    // Control chars except newline/CR/tab
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '');
}

/**
 * Extract contiguous Unicode QR block lines (`█`, `▄`, `▀`, spaces) from tdl QR output.
 */
function extractQrBlockLines(cleanText) {
  const lines = cleanText.split(/\r?\n|\r/);
  const qrLines = [];
  for (const line of lines) {
    const trimmedRight = line.replace(/\s+$/, '');
    if (/^[█▄▀ ]{21,}$/.test(trimmedRight) && /[█▄▀]/.test(trimmedRight)) {
      qrLines.push(trimmedRight);
    }
  }
  // Keep only the latest complete QR block if tdl refreshed it
  if (qrLines.length > 0) {
    // Find the last top-border line (solid `█` or `▀` row)
    let startIdx = 0;
    for (let i = qrLines.length - 1; i >= 0; i--) {
      if (/^█{21,}$/.test(qrLines[i].trim())) {
        // Check if previous line was not solid █ (top border or bottom border)
        if (i === 0 || !/^█{21,}$/.test(qrLines[i - 1].trim())) {
          startIdx = i;
        }
      }
    }
    const block = qrLines.slice(startIdx);
    // Avoid returning half-rendered QR blocks (< 10 rows)
    if (block.length >= 10) return block;
  }
  return null;
}

class TelegramAuthSession {
  constructor() {
    this.activePty = null;
    this.activeMode = null;
    this.step = 'idle';
  }

  cancelLogin(emitStep) {
    if (this.activePty) {
      try {
        this.activePty.kill();
      } catch (_) {}
      this.activePty = null;
    }
    this.activeMode = null;
    this.step = 'idle';
    if (emitStep) emitStep({ step: 'idle' });
  }

  async verifyAndEmitAuthenticated(emitStep) {
    tdlWorkerQueue.invalidateAuthCache();
    const status = await tdlWorkerQueue.checkAuthStatus(engineManager);
    if (status.connected) {
      this.step = 'authenticated';
      if (emitStep) emitStep({ step: 'authenticated', status });
      return status;
    }
    const errMsg = status.lastError || 'Telegram login did not complete. Please try again.';
    this.step = 'error';
    if (emitStep) emitStep({ step: 'error', error: errMsg });
    return status;
  }

  async startPhoneLogin(phone, emitStep) {
    const cleanPhone = String(phone || '').trim();
    if (!cleanPhone || cleanPhone.length < 6) {
      throw new Error('Please enter a valid phone number including country code (e.g. +91...)');
    }

    this.cancelLogin();
    resetIncompleteStorage();
    const tdlPath = await engineManager.ensureEngine('tdl');
    const args = [...getStorageArgs(), 'login', '-T', 'code'];

    this.activeMode = 'phone';
    this.step = 'connecting';
    if (emitStep) emitStep({ step: 'connecting' });

    const term = pty.spawn(tdlPath, args, {
      cols: 100,
      rows: 30,
      useConpty: true
    });
    this.activePty = term;

    let buffer = '';
    let sentPhone = false;
    let emittedCodePrompt = false;
    let emitted2faPrompt = false;

    term.onData((chunk) => {
      if (this.activePty !== term) return;
      buffer += stripAnsi(chunk);
      if (buffer.length > 8192) buffer = buffer.slice(-4096);
      const lower = buffer.toLowerCase();

      if (/(\[y\/n\]|\(y\/n\))/i.test(lower)) {
        term.write('y\r');
        buffer = '';
        return;
      }

      if (!sentPhone && /enter your phone number/i.test(lower)) {
        sentPhone = true;
        buffer = '';
        // Brief pause so Go survey/term enters raw line input mode cleanly
        setTimeout(() => {
          if (this.activePty === term) {
            term.write(`${cleanPhone}\r`);
          }
        }, 180);
        return;
      }

      if (sentPhone && !emittedCodePrompt && /enter\s*code\s*:|verification\s*code\s*:/i.test(lower)) {
        emittedCodePrompt = true;
        this.step = 'awaiting_code';
        if (emitStep) emitStep({ step: 'awaiting_code' });
        buffer = '';
        return;
      }

      if (!emitted2faPrompt && /(enter\s*2fa\s*password\s*:|cloud\s*password\s*:|2fa\s*password\s*:)/i.test(lower)) {
        emitted2faPrompt = true;
        this.step = 'awaiting_2fa';
        if (emitStep) emitStep({ step: 'awaiting_2fa' });
        buffer = '';
      }
    });

    term.onExit(({ exitCode }) => {
      if (this.activePty !== term) return;
      this.activePty = null;
      if (exitCode === 0) {
        this.verifyAndEmitAuthenticated(emitStep).catch((err) => {
          if (emitStep) emitStep({ step: 'error', error: err.message });
        });
      } else if (this.step !== 'idle') {
        const cleanLines = buffer
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean);
        const lastMsg = cleanLines.slice(-2).join(' ') || `Telegram login exited with code ${exitCode}`;
        this.step = 'error';
        if (emitStep) emitStep({ step: 'error', error: lastMsg });
      }
    });

    return { started: true, step: 'connecting' };
  }

  submitCode(code) {
    if (!this.activePty) {
      throw new Error('No active Telegram login session');
    }
    const clean = String(code || '').trim();
    if (!clean) throw new Error('Verification code is required');
    // Write straight to PTY stdin; never log or persist OTP
    this.activePty.write(`${clean}\r`);
    return { submitted: true };
  }

  submit2fa(password) {
    if (!this.activePty) {
      throw new Error('No active Telegram login session');
    }
    const val = String(password || '');
    if (!val) throw new Error('2FA password is required');
    // Write straight to PTY stdin; never log or persist 2FA password
    this.activePty.write(`${val}\r`);
    return { submitted: true };
  }

  async startQrLogin(emitStep) {
    this.cancelLogin();
    resetIncompleteStorage();
    const tdlPath = await engineManager.ensureEngine('tdl');
    const args = [...getStorageArgs(), 'login', '-T', 'qr'];

    this.activeMode = 'qr';
    this.step = 'connecting';
    if (emitStep) emitStep({ step: 'connecting' });

    const term = pty.spawn(tdlPath, args, {
      cols: 100,
      rows: 45,
      useConpty: true
    });
    this.activePty = term;

    let buffer = '';
    let lastQrSig = '';
    let emitted2faPrompt = false;

    term.onData((chunk) => {
      if (this.activePty !== term) return;
      buffer += stripAnsi(chunk);
      if (buffer.length > 16384) buffer = buffer.slice(-8192);

      if (/(\[y\/n\]|\(y\/n\))/i.test(buffer)) {
        term.write('y\r');
      }

      const uriMatch = buffer.match(/(tg:\/\/login\?token=[^\s]+)/i);
      const qrLines = extractQrBlockLines(buffer);
      const qrSig = (uriMatch ? uriMatch[1] : '') + '|' + (qrLines ? qrLines.join('\n') : '');
      if ((uriMatch || qrLines) && qrSig !== lastQrSig) {
        lastQrSig = qrSig;
        this.step = 'awaiting_qr';
        if (emitStep) {
          emitStep({
            step: 'awaiting_qr',
            qrUri: uriMatch ? uriMatch[1] : null,
            qrLines: qrLines || null
          });
        }
      }

      if (!emitted2faPrompt && /(enter\s*2fa\s*password\s*:|cloud\s*password\s*:|2fa\s*password\s*:)/i.test(buffer)) {
        emitted2faPrompt = true;
        this.step = 'awaiting_2fa';
        if (emitStep) emitStep({ step: 'awaiting_2fa' });
      }
    });

    term.onExit(({ exitCode }) => {
      if (this.activePty !== term) return;
      this.activePty = null;
      if (exitCode === 0) {
        this.verifyAndEmitAuthenticated(emitStep).catch((err) => {
          if (emitStep) emitStep({ step: 'error', error: err.message });
        });
      } else if (this.step !== 'idle') {
        const cleanLines = buffer
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean)
          .filter((l) => !/^[█▄▀ ]+$/.test(l));
        const lastMsg = cleanLines.slice(-2).join(' ') || `QR login exited with code ${exitCode}`;
        this.step = 'error';
        if (emitStep) emitStep({ step: 'error', error: lastMsg });
      }
    });

    return { started: true, step: 'connecting' };
  }

  async importDesktop({ passcode = '', desktopPath = '' } = {}, emitStep) {
    this.cancelLogin();
    resetIncompleteStorage();
    const tdlPath = await engineManager.ensureEngine('tdl');
    const args = [...getStorageArgs(), 'login', '-T', 'desktop'];
    if (passcode) args.push('-p', String(passcode));
    if (desktopPath) args.push('-d', String(desktopPath).trim());

    this.activeMode = 'desktop';
    this.step = 'connecting';
    if (emitStep) emitStep({ step: 'connecting' });

    return await new Promise((resolve) => {
      const term = pty.spawn(tdlPath, args, {
        cols: 100,
        rows: 30,
        useConpty: true
      });
      this.activePty = term;

      let buffer = '';

      term.onData((chunk) => {
        if (this.activePty !== term) return;
        buffer += stripAnsi(chunk);
        if (/(\[y\/n\]|\(y\/n\))/i.test(buffer)) {
          term.write('y\r');
        }
      });

      term.onExit(async ({ exitCode }) => {
        if (this.activePty !== term) return;
        this.activePty = null;
        if (exitCode === 0) {
          const status = await this.verifyAndEmitAuthenticated(emitStep);
          resolve({ ok: status.connected, status });
        } else {
          const clean = buffer.replace(/\s+/g, ' ').trim();
          let errMsg = clean || `Desktop import failed (exit ${exitCode})`;
          if (/tdata|not found|no such file|cannot find/i.test(clean)) {
            errMsg =
              'Official standalone Telegram Desktop session (tdata) was not found. Note: Microsoft Store version is not supported—use Phone & Code or QR Code login instead.';
          }
          this.step = 'error';
          if (emitStep) emitStep({ step: 'error', error: errMsg });
          resolve({ ok: false, error: errMsg });
        }
      });
    });
  }
}

module.exports = {
  TelegramAuthSession,
  telegramAuthSession: new TelegramAuthSession(),
  stripAnsi,
  extractQrBlockLines
};
