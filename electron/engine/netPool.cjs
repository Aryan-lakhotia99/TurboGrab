const dns = require('dns');
const tls = require('tls');
const net = require('net');
const { URL } = require('url');
const { Agent, fetch: undiciFetch } = require('undici');

const DNS_CACHE_TTL_MS = 60 * 1000; // 60 seconds
const MAX_DNS_CACHE_ENTRIES = 256;
const HOST_RANGE_CACHE_TTL_MS = 30 * 60 * 1000; // 30 minutes
const MAX_HOST_RANGE_ENTRIES = 256;

const dnsCache = new Map();
const hostRangeCapabilityCache = new Map();
const preconnectThrottle = new Map();

let sharedDispatcher = null;

function cachedLookup(hostname, options, callback) {
  let opts = options;
  let cb = callback;
  if (typeof opts === 'function') {
    cb = opts;
    opts = {};
  }
  opts = opts && typeof opts === 'object' ? opts : {};

  if (!hostname || net.isIP(hostname)) {
    return dns.lookup(hostname, opts, cb);
  }

  const key = `${String(hostname).toLowerCase()}:${opts.family || 0}:${opts.hints || 0}:${Boolean(opts.all)}`;
  const now = Date.now();
  const cached = dnsCache.get(key);
  if (cached && now - cached.ts < DNS_CACHE_TTL_MS) {
    if (opts.all) {
      return process.nextTick(() => cb(null, cached.result.map((entry) => ({ ...entry }))));
    }
    return process.nextTick(() => cb(null, cached.address, cached.family));
  }

  dns.lookup(hostname, opts, (err, addressOrList, family) => {
    if (err) {
      return cb(err);
    }

    if (dnsCache.size >= MAX_DNS_CACHE_ENTRIES) {
      const oldestKey = dnsCache.keys().next().value;
      if (oldestKey !== undefined) dnsCache.delete(oldestKey);
    }

    if (opts.all && Array.isArray(addressOrList)) {
      dnsCache.set(key, {
        ts: Date.now(),
        result: addressOrList.map((entry) => ({ ...entry }))
      });
      return cb(null, addressOrList);
    }

    dnsCache.set(key, {
      ts: Date.now(),
      address: addressOrList,
      family
    });
    return cb(null, addressOrList, family);
  });
}

function getHttpDispatcher() {
  if (!sharedDispatcher) {
    sharedDispatcher = new Agent({
      allowH2: true,
      connections: 64,
      pipelining: 1,
      keepAliveTimeout: 10000,
      keepAliveMaxTimeout: 60000,
      connect: {
        autoSelectFamily: true,
        autoSelectFamilyAttemptTimeout: 250,
        lookup: cachedLookup
      }
    });
  }
  return sharedDispatcher;
}

function fetchWithPool(url, options = {}) {
  const opts = options && typeof options === 'object' ? { ...options } : {};
  if (!opts.dispatcher) {
    opts.dispatcher = getHttpDispatcher();
  }
  return undiciFetch(url, opts);
}

function warmDns(hostname) {
  if (!hostname || net.isIP(hostname)) return;
  try {
    cachedLookup(hostname, { all: true }, () => {});
  } catch (_) {}
}

/**
 * Pre-resolve DNS and optionally pre-warm TCP/TLS handshake (without sending an HTTP request)
 * so one-time signed URLs are never consumed prematurely.
 */
function preconnectUrl(rawUrl, { warmTls = false } = {}) {
  if (!rawUrl || typeof rawUrl !== 'string') return;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return;
    const host = parsed.hostname;
    if (!host) return;

    warmDns(host);

    if (!warmTls || host === '127.0.0.1' || host === 'localhost' || host === '::1') return;

    const originKey = parsed.origin;
    const lastWarm = preconnectThrottle.get(originKey) || 0;
    const now = Date.now();
    if (now - lastWarm < 30000) return;
    if (preconnectThrottle.size >= 128) {
      const oldest = preconnectThrottle.keys().next().value;
      if (oldest !== undefined) preconnectThrottle.delete(oldest);
    }
    preconnectThrottle.set(originKey, now);

    const port = parsed.port ? Number(parsed.port) : (parsed.protocol === 'https:' ? 443 : 80);
    if (parsed.protocol === 'https:') {
      const sock = tls.connect({
        host,
        port,
        servername: host,
        ALPNProtocols: ['h2', 'http/1.1'],
        lookup: cachedLookup,
        timeout: 2500
      });
      const cleanup = () => {
        try { sock.destroy(); } catch (_) {}
      };
      sock.once('secureConnect', cleanup);
      sock.once('timeout', cleanup);
      sock.once('error', cleanup);
      if (typeof sock.unref === 'function') sock.unref();
    } else {
      const sock = net.connect({
        host,
        port,
        lookup: cachedLookup,
        timeout: 2500
      });
      const cleanup = () => {
        try { sock.destroy(); } catch (_) {}
      };
      sock.once('connect', cleanup);
      sock.once('timeout', cleanup);
      sock.once('error', cleanup);
      if (typeof sock.unref === 'function') sock.unref();
    }
  } catch (_) {}
}

function getHostProbePreference(rawUrl) {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    const entry = hostRangeCapabilityCache.get(host);
    if (!entry) return null;
    if (Date.now() - entry.ts >= HOST_RANGE_CACHE_TTL_MS) {
      hostRangeCapabilityCache.delete(host);
      return null;
    }
    return entry;
  } catch (_) {
    return null;
  }
}

function recordHostProbePreference(rawUrl, preferRangeGet) {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    if (!host) return;
    if (hostRangeCapabilityCache.size >= MAX_HOST_RANGE_ENTRIES) {
      const oldest = hostRangeCapabilityCache.keys().next().value;
      if (oldest !== undefined) hostRangeCapabilityCache.delete(oldest);
    }
    hostRangeCapabilityCache.set(host, {
      preferRangeGet: Boolean(preferRangeGet),
      ts: Date.now()
    });
  } catch (_) {}
}

async function closePool() {
  const disp = sharedDispatcher;
  sharedDispatcher = null;
  if (disp) {
    try {
      await disp.close();
    } catch (_) {
      try { await disp.destroy(); } catch (_) {}
    }
  }
}

function getPoolMetrics() {
  return {
    dnsCacheSize: dnsCache.size,
    hostProbeCacheSize: hostRangeCapabilityCache.size,
    hasDispatcher: Boolean(sharedDispatcher)
  };
}

module.exports = {
  cachedLookup,
  getHttpDispatcher,
  fetchWithPool,
  warmDns,
  preconnectUrl,
  getHostProbePreference,
  recordHostProbePreference,
  closePool,
  getPoolMetrics
};
