#!/usr/bin/env node
/**
 * TurboGrab Native Messaging Host
 * Length-prefixed JSON protocol bridge for Chrome, Edge, and Firefox (4-byte uint32LE framing, <= 1MB)
 */

const http = require('http');

const MAX_NATIVE_MESSAGE_BYTES = 1024 * 1024; // 1MB Chrome Native Messaging limit
const BRIDGE_HOST = '127.0.0.1';
const BRIDGE_PORT = 48123;

function sendNativeMessage(msgObj) {
  const jsonStr = JSON.stringify(msgObj);
  const buffer = Buffer.from(jsonStr, 'utf8');
  if (buffer.length > MAX_NATIVE_MESSAGE_BYTES) {
    const errBuf = Buffer.from(JSON.stringify({ version: 1, success: false, status: 'error', error: 'Response exceeds 1MB native messaging limit' }), 'utf8');
    const errHeader = Buffer.alloc(4);
    errHeader.writeUInt32LE(errBuf.length, 0);
    process.stdout.write(errHeader);
    process.stdout.write(errBuf);
    return;
  }
  const header = Buffer.alloc(4);
  header.writeUInt32LE(buffer.length, 0);

  process.stdout.write(header);
  process.stdout.write(buffer);
}

// Forward request to TurboGrab Desktop HTTP/WS bridge on 127.0.0.1:48123
function forwardToDesktop(msg) {
  return new Promise((resolve) => {
    const postData = JSON.stringify(msg);
    const headers = {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(postData),
      'Origin': 'turbograb-native-host'
    };
    const envToken = process.env.TURBOGRAB_BRIDGE_TOKEN;
    if (envToken && envToken.trim()) {
      headers['Authorization'] = `Bearer ${envToken.trim()}`;
    }

    const req = http.request({
      hostname: BRIDGE_HOST,
      port: BRIDGE_PORT,
      path: '/',
      method: 'POST',
      headers,
      timeout: 3500
    }, (res) => {
      const chunks = [];
      let totalBytes = 0;
      res.on('data', (chunk) => {
        totalBytes += chunk.length;
        if (totalBytes <= MAX_NATIVE_MESSAGE_BYTES) {
          chunks.push(chunk);
        }
      });
      res.on('end', () => {
        const body = Buffer.concat(chunks).toString('utf8');
        try {
          const parsed = JSON.parse(body);
          resolve(parsed);
        } catch (_) {
          resolve({
            version: 1,
            success: false,
            status: 'error',
            error: `Invalid JSON response from desktop bridge (HTTP ${res.statusCode})`,
            requestId: msg && msg.requestId
          });
        }
      });
    });

    req.on('error', (err) => {
      resolve({
        version: 1,
        success: false,
        status: 'error',
        error: `Desktop app connection failed: ${err.message}. Is TurboGrab running?`,
        requestId: msg && msg.requestId
      });
    });

    req.on('timeout', () => {
      req.destroy();
      resolve({
        version: 1,
        success: false,
        status: 'error',
        error: 'Desktop bridge request timed out',
        requestId: msg && msg.requestId
      });
    });

    req.write(postData);
    req.end();
  });
}

async function handleNativePayload(msgBuffer) {
  try {
    const rawJson = msgBuffer.toString('utf8');
    const parsed = JSON.parse(rawJson);

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      sendNativeMessage({ version: 1, success: false, status: 'error', error: 'Invalid message structure' });
      return;
    }

    if (parsed.type === 'PING' || parsed.command === 'ping') {
      sendNativeMessage({
        version: 1,
        success: true,
        type: 'PONG',
        status: 'connected',
        host: 'TurboGrab Native Host v1.0',
        requestId: parsed.requestId
      });
      return;
    }

    const response = await forwardToDesktop(parsed);
    sendNativeMessage(response);
  } catch (err) {
    sendNativeMessage({
      version: 1,
      success: false,
      status: 'error',
      error: `Failed to process message: ${err.message}`
    });
  }
}

// Length-prefixed uint32LE framing loop supporting multiple concatenated messages & partial chunks
let inputBuffer = Buffer.alloc(0);
let processingQueue = Promise.resolve();

process.stdin.on('readable', () => {
  let chunk;
  while ((chunk = process.stdin.read()) !== null) {
    inputBuffer = Buffer.concat([inputBuffer, chunk]);

    while (inputBuffer.length >= 4) {
      const msgLen = inputBuffer.readUInt32LE(0);

      if (msgLen === 0 || msgLen > MAX_NATIVE_MESSAGE_BYTES) {
        sendNativeMessage({
          version: 1,
          success: false,
          status: 'error',
          error: `Invalid native message length (${msgLen} bytes; must be 1..${MAX_NATIVE_MESSAGE_BYTES})`
        });
        inputBuffer = Buffer.alloc(0);
        process.exit(1);
      }

      if (inputBuffer.length < 4 + msgLen) {
        break;
      }

      const msgBuffer = Buffer.from(inputBuffer.subarray(4, 4 + msgLen));
      inputBuffer = inputBuffer.subarray(4 + msgLen);

      processingQueue = processingQueue.then(() => handleNativePayload(msgBuffer));
    }
  }
});

process.stdin.on('end', () => {
  processingQueue.finally(() => process.exit(0));
});
