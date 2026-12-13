const http = require('http');
const WebSocket = require('ws');
const downloadManager = require('./downloadManager.cjs');
const db = require('./db.cjs');

const PORT = 48123;
const MAX_BODY_BYTES = 1024 * 1024; // 1MB request guard
let server = null;
let wss = null;
let onInterceptHandler = null;
let bridgeBound = false;

function setInterceptHandler(fn) {
  onInterceptHandler = fn;
}

function getAutoInterceptSetting() {
  try {
    return db.getSetting('auto_intercept_browser') !== 'false';
  } catch (_) {
    return true;
  }
}

function broadcastWsEvent(payload) {
  if (!wss || !wss.clients) return;
  const msg = JSON.stringify({ version: 1, ...payload });
  for (const client of wss.clients) {
    if (client && client.readyState === WebSocket.OPEN) {
      try {
        client.send(msg);
      } catch (_) {}
    }
  }
}

function probeExistingBridge(timeoutMs = 1000) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (val) => {
      if (!settled) {
        settled = true;
        resolve(val);
      }
    };
    const req = http.get(`http://127.0.0.1:${PORT}/health`, { timeout: timeoutMs }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        try {
          const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          const isTurboGrab = Boolean(parsed && typeof parsed.engine === 'string' && parsed.engine.startsWith('TurboGrab'));
          done({
            reachable: res.statusCode === 200,
            isTurboGrab,
            health: parsed
          });
        } catch (_) {
          done({ reachable: true, isTurboGrab: false, health: null });
        }
      });
    });
    req.on('error', () => done({ reachable: false, isTurboGrab: false, health: null }));
    req.on('timeout', () => {
      req.destroy();
      done({ reachable: false, isTurboGrab: false, health: null });
    });
  });
}

function isAllowedOrigin(origin) {
  if (!origin) return true; // Direct extension sockets or native messaging host
  const lower = String(origin).toLowerCase().trim();
  // SECURITY: Only browser-extension schemes and our native host are allowed.
  // Local web pages (http://localhost:*, http://127.0.0.1:*) and arbitrary
  // websites are REJECTED so they cannot drive downloads on the user's machine.
  return lower.startsWith('chrome-extension://') ||
         lower.startsWith('moz-extension://') ||
         lower === 'turbograb-native-host';
}

function getConfiguredBridgeToken() {
  const envToken = process.env.TURBOGRAB_BRIDGE_TOKEN;
  if (envToken && envToken.trim()) return envToken.trim();
  try {
    const dbToken = db.getSetting('bridge_auth_token');
    if (dbToken && String(dbToken).trim()) return String(dbToken).trim();
  } catch (_) {}
  return '';
}

function extractRequestToken(req, bodyObj) {
  const authHeader = req && req.headers ? req.headers.authorization : '';
  if (typeof authHeader === 'string' && authHeader.toLowerCase().startsWith('bearer ')) {
    return authHeader.slice(7).trim();
  }
  const headerToken = req && req.headers ? req.headers['x-turbograb-token'] : '';
  if (typeof headerToken === 'string' && headerToken.trim()) {
    return headerToken.trim();
  }
  if (bodyObj && typeof bodyObj.token === 'string') {
    return bodyObj.token.trim();
  }
  return '';
}

function sanitizeHeaderValue(val) {
  if (typeof val !== 'string') return '';
  return val.replace(/[\r\n\0]/g, '').trim();
}

function isPlainObject(val) {
  return Boolean(val && typeof val === 'object' && !Array.isArray(val));
}

function isValidHttpUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  if (/[\x00-\x1f\x7f]/.test(rawUrl)) return false;
  try {
    const parsed = new URL(rawUrl.trim());
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch (_) {
    return false;
  }
}

function getHealthPayload() {
  return {
    version: '1.0.0',
    status: 'online',
    engine: 'TurboGrab Download Engine v1.0',
    platform: process.platform,
    arch: process.arch,
    port: PORT,
    pid: process.pid,
    bound: bridgeBound || Boolean(server && server.listening),
    auto_intercept_browser: getAutoInterceptSetting(),
    active_downloads: downloadManager.getActiveCount(),
    total_downloads: downloadManager.downloads.size,
    timestamp: Date.now()
  };
}

function normalizeDownloadPayload(raw, command, type) {
  const safeName = typeof raw.filename === 'string' && raw.filename.trim()
    ? raw.filename.trim()
    : (typeof raw.title === 'string' && raw.title.trim() ? raw.title.trim() : undefined);
  const rawConns = Number(raw.connections);
  const safeConns = Number.isFinite(rawConns) && rawConns >= 1 && rawConns <= 32 ? Math.round(rawConns) : 16;
  const mediaType = String(raw.type || '').toLowerCase() === 'audio' || raw.audioOnly || String(raw.quality || '').toLowerCase() === 'audio'
    ? 'audio'
    : 'video';
  const formatSelector = typeof raw.formatSelector === 'string'
    ? raw.formatSelector.trim()
    : (typeof raw.format_selector === 'string' ? raw.format_selector.trim() : '');
  const isDirect = Boolean(
    raw.direct === true ||
    raw.skipPrompt === true ||
    command === 'start_stream' ||
    command === 'direct_download' ||
    Boolean(formatSelector)
  );
  return {
    url: typeof raw.url === 'string' ? raw.url.trim() : '',
    filename: safeName,
    filesize: Math.max(0, Number(raw.filesize ?? raw.fileSize ?? 0) || 0),
    referrer: sanitizeHeaderValue(raw.referrer),
    cookies: sanitizeHeaderValue(raw.cookies),
    user_agent: sanitizeHeaderValue(raw.user_agent || raw.userAgent) || undefined,
    authorization: sanitizeHeaderValue(raw.authorization || raw.Authorization) || undefined,
    is_stream: Boolean(command === 'start_stream' || raw.is_stream || raw.isStream || formatSelector),
    connections: safeConns,
    mode: typeof raw.mode === 'string' ? raw.mode : 'smart',
    quality: mediaType === 'audio'
      ? 'audio'
      : (typeof raw.quality === 'string' && raw.quality.trim()
        ? raw.quality.trim()
        : (Number(raw.height) > 0 ? `${Math.round(Number(raw.height))}p` : 'best')),
    height: Number(raw.height) || 0,
    audioOnly: mediaType === 'audio',
    type: mediaType,
    formatSelector,
    formats: Array.isArray(raw.formats)
      ? raw.formats
          .filter((f) => f && typeof f === 'object' && typeof f.value === 'string')
          .slice(0, 24)
          .map((f) => ({
            value: String(f.value),
            height: Number(f.height) || 0,
            badge: String(f.badge || f.value),
            label: String(f.label || f.badge || f.value),
            isAudio: Boolean(f.isAudio || f.type === 'audio' || f.value === 'audio'),
            type: (f.isAudio || f.type === 'audio' || f.value === 'audio') ? 'audio' : 'video',
            formatSelector: typeof f.formatSelector === 'string' ? f.formatSelector : undefined,
            sizeLabel: typeof f.sizeLabel === 'string' ? f.sizeLabel : undefined,
            fps: Number(f.fps) || 0,
            isMax: Boolean(f.isMax)
          }))
      : undefined,
    maxQualityLabel: typeof raw.maxQualityLabel === 'string' ? raw.maxQualityLabel : undefined,
    direct: isDirect,
    destination_folder: typeof raw.destination_folder === 'string' ? raw.destination_folder : undefined,
    action: command || type || 'start_download'
  };
}

async function handleMessage(data, meta = {}) {
  if (!isPlainObject(data)) {
    return { version: 1, success: false, status: 'error', error: 'Invalid message payload', httpStatus: 400 };
  }

  const { type, command, payload, requestId } = data;

  // Handshake & PING
  if (type === 'HANDSHAKE' || type === 'PING' || command === 'ping') {
    return {
      version: 1,
      success: true,
      type: 'PONG',
      status: 'connected',
      engine: 'TurboGrab Download Engine v1.0',
      auto_intercept_browser: getAutoInterceptSetting(),
      requestId
    };
  }

  // Sync allowed bridge setting (extension <-> desktop)
  if (command === 'set_setting' || type === 'SET_SETTING') {
    const rawPayload = isPlainObject(payload) ? payload : data;
    const key = typeof rawPayload.key === 'string' ? rawPayload.key.trim() : '';
    if (key !== 'auto_intercept_browser') {
      return {
        version: 1,
        success: false,
        status: 'error',
        error: `Setting '${key}' cannot be modified over extension bridge`,
        httpStatus: 403,
        requestId
      };
    }
    const boolStr = rawPayload.value === true || rawPayload.value === 'true' ? 'true' : 'false';
    db.setSetting('auto_intercept_browser', boolStr);
    downloadManager.updateSetting('auto_intercept_browser', boolStr);
    return {
      version: 1,
      success: true,
      status: 'ok',
      key: 'auto_intercept_browser',
      value: boolStr,
      requestId
    };
  }

  // START / INTERCEPT DOWNLOAD
  if (
    command === 'intercept_download' ||
    command === 'start_download' ||
    command === 'start_stream' ||
    command === 'direct_download' ||
    type === 'ADD_DOWNLOAD'
  ) {
    const rawPayload = isPlainObject(payload) ? payload : (payload === undefined ? data : null);
    if (!rawPayload || !rawPayload.url) {
      return {
        version: 1,
        success: false,
        status: 'error',
        error: 'Missing download URL',
        httpStatus: 400,
        requestId
      };
    }

    const normalized = normalizeDownloadPayload(rawPayload, command, type);
    if (!isValidHttpUrl(normalized.url)) {
      return {
        version: 1,
        success: false,
        status: 'error',
        error: 'Invalid download URL: only http:// and https:// URLs are supported',
        httpStatus: 400,
        requestId
      };
    }

    console.log(`\n⚡ [DOWNLOAD DISPATCH] -> URL: ${normalized.url} (Quality: ${normalized.quality})`);

    const isDirectRestRoute = meta && meta.route === '/api/download';
    const shouldSkipPrompt = isDirectRestRoute || normalized.direct;

    // Check if user has enabled "Always prompt for download location before starting (IDM style)"
    // Skip the modal & focus steal for direct extension quality-selected background downloads.
    const askLocation = db.getSetting('ask_download_location');
    if (!shouldSkipPrompt && askLocation !== 'false' && onInterceptHandler) {
      const handled = onInterceptHandler(normalized);
      if (handled) {
        return {
          version: 1,
          success: true,
          status: 'prompting',
          action: command || type,
          requestId
        };
      }
    }

    try {
      const taskId = await downloadManager.startDownload({
        url: normalized.url,
        filename: normalized.filename,
        filesize: normalized.filesize,
        cookies: normalized.cookies,
        referrer: normalized.referrer,
        user_agent: normalized.user_agent,
        authorization: normalized.authorization,
        is_stream: normalized.is_stream,
        connections: normalized.connections,
        mode: normalized.mode,
        quality: normalized.quality,
        height: normalized.height,
        audioOnly: normalized.audioOnly,
        type: normalized.type,
        formatSelector: normalized.formatSelector,
        destination_folder: normalized.destination_folder
      });

      if (!taskId) {
        return {
          version: 1,
          success: false,
          status: 'error',
          error: 'Download engine did not return a task ID',
          httpStatus: 500,
          requestId
        };
      }

      if (isDirectRestRoute) {
        return {
          version: 1,
          success: true,
          status: 'queued',
          downloadId: taskId,
          download_id: taskId,
          quality: normalized.quality,
          type: normalized.type,
          action: 'direct_download',
          requestId
        };
      }

      return {
        version: 1,
        success: true,
        status: 'accepted',
        download_id: taskId,
        downloadId: taskId,
        action: command || type,
        requestId
      };
    } catch (err) {
      return {
        version: 1,
        success: false,
        status: 'error',
        error: err && err.message ? err.message : 'Failed to start download',
        httpStatus: 500,
        requestId
      };
    }
  }

  // PROBE AVAILABLE FORMATS / QUALITIES FOR A VIDEO URL
  if (command === 'probe_formats' || type === 'PROBE_FORMATS') {
    const rawP = isPlainObject(payload) ? payload : data;
    const targetUrl = typeof (rawP && rawP.url ? rawP.url : data.url) === 'string'
      ? (rawP && rawP.url ? rawP.url : data.url).trim()
      : '';
    if (!isValidHttpUrl(targetUrl)) {
      return {
        version: 1,
        success: false,
        status: 'error',
        error: 'Invalid URL for format probing',
        httpStatus: 400,
        requestId
      };
    }
    try {
      const probeOpts = rawP && typeof rawP === 'object' ? {
        cookies: typeof rawP.cookies === 'string' ? rawP.cookies : '',
        referrer: typeof rawP.referrer === 'string' ? rawP.referrer : '',
        userAgent: typeof rawP.user_agent === 'string' ? rawP.user_agent : '',
        authorization: typeof rawP.authorization === 'string' ? rawP.authorization : '',
        allowYtDlpFallback: Boolean(rawP.allowYtDlpFallback || (meta && meta.route === '/api/probe'))
      } : {};
      const probeResult = await downloadManager.probeMediaFormats(targetUrl, probeOpts);
      if (meta && meta.route === '/api/probe') {
        return {
          version: 1,
          success: true,
          status: 'ok',
          url: targetUrl,
          ...probeResult,
          payload: probeResult,
          requestId
        };
      }
      return {
        version: 1,
        success: true,
        status: 'ok',
        payload: probeResult,
        requestId
      };
    } catch (err) {
      return {
        version: 1,
        success: false,
        status: 'error',
        error: err && err.message ? err.message : 'Failed to probe media formats',
        httpStatus: 500,
        requestId
      };
    }
  }

  // GET STATS
  if (type === 'GET_STATS' || command === 'get_stats') {
    const stats = downloadManager.getStats();
    return {
      version: 1,
      success: true,
      type: 'STATS_RESPONSE',
      payload: stats,
      requestId
    };
  }

  // GET ALL DOWNLOADS
  if (type === 'GET_DOWNLOADS' || command === 'get_downloads') {
    const list = downloadManager.getAll();
    return {
      version: 1,
      success: true,
      type: 'DOWNLOADS_RESPONSE',
      payload: list,
      requestId
    };
  }

  // CONTROLS (Pause, Resume, Cancel)
  if (command === 'pause_download' || type === 'PAUSE_DOWNLOAD') {
    if (!isPlainObject(payload) || typeof payload.id !== 'string' || !payload.id.trim()) {
      return { version: 1, success: false, status: 'error', error: 'Missing download id', httpStatus: 400, requestId };
    }
    downloadManager.pauseDownload(payload.id.trim());
    return { version: 1, success: true, status: 'accepted', requestId };
  }

  if (command === 'resume_download' || type === 'RESUME_DOWNLOAD') {
    if (!isPlainObject(payload) || typeof payload.id !== 'string' || !payload.id.trim()) {
      return { version: 1, success: false, status: 'error', error: 'Missing download id', httpStatus: 400, requestId };
    }
    downloadManager.resumeDownload(payload.id.trim());
    return { version: 1, success: true, status: 'accepted', requestId };
  }

  if (command === 'cancel_download' || type === 'CANCEL_DOWNLOAD') {
    if (!isPlainObject(payload) || typeof payload.id !== 'string' || !payload.id.trim()) {
      return { version: 1, success: false, status: 'error', error: 'Missing download id', httpStatus: 400, requestId };
    }
    downloadManager.cancelDownload(payload.id.trim(), !!payload.deleteFile);
    return { version: 1, success: true, status: 'accepted', requestId };
  }

  return {
    version: 1,
    success: false,
    status: 'unknown_command',
    error: `Unknown command: ${command || type || 'none'}`,
    httpStatus: 400,
    requestId
  };
}

function sendJsonResponse(res, statusCode, payload) {
  const { httpStatus: _omit, ...body } = payload || {};
  res.writeHead(statusCode, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

function initWsServer(options = {}) {
  const bindPort = Number.isFinite(Number(options && options.port)) ? Number(options.port) : PORT;
  if (server) {
    const activeAddr = server.address();
    return Promise.resolve({
      bound: bridgeBound || Boolean(server.listening),
      port: activeAddr && typeof activeAddr === 'object' ? activeAddr.port : bindPort,
      pid: process.pid
    });
  }

  return new Promise((resolve) => {
    let settled = false;
    const finish = (result) => {
      if (!settled) {
        settled = true;
        resolve(result);
      }
    };

    server = http.createServer(async (req, res) => {
      const origin = req.headers.origin;
      if (origin && !isAllowedOrigin(origin)) {
        console.warn(`[TurboGrab Security] Blocked unauthorized HTTP origin: ${origin}`);
        sendJsonResponse(res, 403, { version: 1, success: false, status: 'error', error: 'Unauthorized Origin' });
        return;
      }

      // SECURITY: Only reflect CORS headers for validated browser-extension origins.
      if (origin && isAllowedOrigin(origin)) {
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Origin, Authorization, X-TurboGrab-Token');
        res.setHeader('Access-Control-Max-Age', '86400');
        res.setHeader('Vary', 'Origin');
      }

      if (req.method === 'OPTIONS') {
        res.writeHead(204);
        res.end();
        return;
      }

      const reqPath = (req.url || '/').split('?')[0];

      if (req.method === 'GET') {
        if (reqPath === '/' || reqPath === '/health') {
          sendJsonResponse(res, 200, getHealthPayload());
        } else {
          sendJsonResponse(res, 404, { version: 1, success: false, status: 'error', error: 'Not Found' });
        }
        return;
      }

      if (req.method === 'POST') {
        const isRestProbe = reqPath === '/api/probe';
        const isRestDownload = reqPath === '/api/download';
        if (reqPath !== '/' && reqPath !== '/native-api' && !isRestProbe && !isRestDownload) {
          sendJsonResponse(res, 404, { version: 1, success: false, status: 'error', error: 'Not Found' });
          return;
        }

        const chunks = [];
        let size = 0;
        let aborted = false;

        // Protect against Slowloris / incomplete hanging POST body reads, then clear once body finishes
        const bodyReadTimer = setTimeout(() => {
          if (aborted || res.writableEnded) return;
          aborted = true;
          try {
            sendJsonResponse(res, 408, { version: 1, success: false, status: 'error', error: 'Request Timeout' });
          } catch (_) {}
          try { req.destroy(); } catch (_) {}
        }, 5000);

        req.on('error', () => {
          clearTimeout(bodyReadTimer);
          aborted = true;
        });

        req.on('data', (chunk) => {
          if (aborted) return;
          size += chunk.length;
          if (size > MAX_BODY_BYTES) {
            clearTimeout(bodyReadTimer);
            aborted = true;
            try {
              sendJsonResponse(res, 413, { version: 1, success: false, status: 'error', error: 'Payload too large' });
            } catch (_) {}
            try { req.destroy(); } catch (_) {}
            return;
          }
          chunks.push(chunk);
        });

        req.on('end', async () => {
          clearTimeout(bodyReadTimer);
          if (aborted) return;
          const bodyStr = Buffer.concat(chunks).toString('utf8');
          let parsed;
          try {
            parsed = JSON.parse(bodyStr || '{}');
          } catch (err) {
            sendJsonResponse(res, 400, { version: 1, success: false, status: 'error', error: `Malformed JSON: ${err.message}` });
            return;
          }

          if (!isPlainObject(parsed)) {
            sendJsonResponse(res, 400, { version: 1, success: false, status: 'error', error: 'Request JSON must be an object' });
            return;
          }

          const expectedToken = getConfiguredBridgeToken();
          if (expectedToken && extractRequestToken(req, parsed) !== expectedToken) {
            sendJsonResponse(res, 401, { version: 1, success: false, status: 'error', error: 'Unauthorized bridge token' });
            return;
          }

          let dispatchMsg = parsed;
          if (isRestProbe) {
            dispatchMsg = {
              version: 1,
              command: 'probe_formats',
              requestId: parsed.requestId,
              payload: { ...parsed, allowYtDlpFallback: true }
            };
          } else if (isRestDownload) {
            dispatchMsg = {
              version: 1,
              command: 'direct_download',
              requestId: parsed.requestId,
              payload: { ...parsed, direct: true }
            };
          }

          try {
            const response = await handleMessage(dispatchMsg, { route: reqPath });
            const statusCode = response.httpStatus || (response.success === false ? 400 : 200);
            sendJsonResponse(res, statusCode, response);
          } catch (err) {
            sendJsonResponse(res, 500, { version: 1, success: false, status: 'error', error: err.message });
          }
        });
        return;
      }

      sendJsonResponse(res, 405, { version: 1, success: false, status: 'error', error: 'Method Not Allowed' });
    });
    server.requestTimeout = 30000;
    server.headersTimeout = 5000;

    server.on('error', async (err) => {
      bridgeBound = false;
      try { server.close(); } catch (_) {}
      server = null;

      if (err.code === 'EADDRINUSE') {
        const probe = bindPort === PORT ? await probeExistingBridge(1000) : { isTurboGrab: false, health: null };
        const ownerPid = probe.health && probe.health.pid ? probe.health.pid : null;
        const ownerType = probe.isTurboGrab ? 'turbograb' : 'other';
        console.warn(
          ownerType === 'turbograb'
            ? `[TurboGrab Notice] Port ${bindPort} is already owned by TurboGrab instance (PID ${ownerPid || 'unknown'}).`
            : `[TurboGrab Error] Port ${bindPort} is already occupied by another process.`
        );
        finish({
          bound: false,
          port: bindPort,
          reason: 'EADDRINUSE',
          ownerType,
          ownerPid,
          health: probe.health
        });
      } else {
        console.error('[TurboGrab] WebSocket HTTP server error:', err.message);
        finish({
          bound: false,
          port: bindPort,
          reason: err.code || 'ERROR',
          ownerType: 'error',
          error: err.message
        });
      }
    });

    try {
      server.listen(bindPort, '127.0.0.1', () => {
        bridgeBound = true;
        console.log(`[TurboGrab] WebSocket & Native Bridge listening on 127.0.0.1:${bindPort} (PID ${process.pid})`);

        wss = new WebSocket.Server({
          server,
          maxPayload: MAX_BODY_BYTES,
          verifyClient: (info, callback) => {
            const origin = info.origin || info.req.headers.origin;
            if (!isAllowedOrigin(origin)) {
              console.warn(`[TurboGrab Security] Blocked unauthorized origin connection: ${origin}`);
              callback(false, 403, 'Unauthorized Origin');
              return;
            }
            const expectedToken = getConfiguredBridgeToken();
            if (expectedToken) {
              const reqToken = extractRequestToken(info.req, null);
              if (reqToken && reqToken !== expectedToken) {
                callback(false, 401, 'Unauthorized Token');
                return;
              }
            }
            callback(true);
          }
        });

        wss.on('error', (err) => {
          console.warn('[TurboGrab] WebSocket server warning:', err.message);
        });

        wss.on('connection', (ws, req) => {
          const clientOrigin = req.headers.origin || 'extension';
          console.log(`[TurboGrab Extension Connected] from ${clientOrigin} on ws://127.0.0.1:${bindPort}`);

          const safeWsSend = (obj) => {
            if (ws && ws.readyState === WebSocket.OPEN) {
              try {
                ws.send(JSON.stringify(obj));
              } catch (_) {}
            }
          };

          ws.on('error', (err) => {
            console.warn(`[TurboGrab WS Client Error] (${clientOrigin}):`, err && err.message ? err.message : err);
            // Let ws library flush RFC 1009 close frame for maxPayload errors; terminate on raw socket failures
            if (!err || err.code !== 'WS_ERR_UNSUPPORTED_MESSAGE_LENGTH') {
              try { ws.terminate(); } catch (_) {}
            }
          });

          const rateLimiter = { count: 0, resetTime: Date.now() + 5000 };
          let wsAuthed = !getConfiguredBridgeToken() || extractRequestToken(req, null) === getConfiguredBridgeToken();

          safeWsSend({
            version: 1,
            type: 'WELCOME',
            engine: 'TurboGrab Download Engine v1.0',
            speed_mode: 'Intelligent Work-Stealing',
            auto_intercept_browser: getAutoInterceptSetting(),
            status: 'online'
          });

          ws.on('message', async (message) => {
            try {
              const now = Date.now();
              if (now > rateLimiter.resetTime) {
                rateLimiter.count = 0;
                rateLimiter.resetTime = now + 5000;
              }
              rateLimiter.count++;
              if (rateLimiter.count > 40) {
                safeWsSend({ version: 1, success: false, status: 'error', error: 'Rate limit exceeded' });
                return;
              }

              const rawStr = Buffer.isBuffer(message) ? message.toString('utf8') : String(message || '');
              const data = JSON.parse(rawStr);
              if (!isPlainObject(data)) {
                safeWsSend({ version: 1, success: false, status: 'error', error: 'WebSocket JSON must be an object' });
                return;
              }
              const expectedToken = getConfiguredBridgeToken();
              if (expectedToken && !wsAuthed) {
                if (data.token === expectedToken) {
                  wsAuthed = true;
                } else {
                  safeWsSend({
                    version: 1,
                    success: false,
                    status: 'error',
                    error: 'Unauthorized bridge token',
                    requestId: data.requestId
                  });
                  return;
                }
              }

              const response = await handleMessage(data);
              const { httpStatus: _omit, ...cleanResponse } = response;
              safeWsSend(cleanResponse);
            } catch (err) {
              console.error('[WS Message Error]:', err.message);
              safeWsSend({ version: 1, success: false, status: 'error', error: 'Malformed message JSON' });
            }
          });
        });

        finish({ bound: true, port: bindPort, pid: process.pid });
      });
    } catch (err) {
      bridgeBound = false;
      console.warn('[TurboGrab] Server initialization notice:', err.message);
      finish({ bound: false, port: bindPort, reason: err.code || 'ERROR', ownerType: 'error', error: err.message });
    }
  });
}

function closeWsServer() {
  bridgeBound = false;
  if (wss) {
    try {
      for (const client of wss.clients) {
        try { client.terminate(); } catch (_) {}
      }
      wss.close();
    } catch (_) {}
    wss = null;
  }
  if (server) {
    try { server.close(); } catch (_) {}
    server = null;
  }
}

module.exports = {
  PORT,
  initWsServer,
  closeWsServer,
  handleMessage,
  setInterceptHandler,
  broadcastWsEvent,
  probeExistingBridge,
  isAllowedOrigin,
  isValidHttpUrl,
  getHealthPayload
};
