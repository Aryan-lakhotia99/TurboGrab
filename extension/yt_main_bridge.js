// TurboGrab MAIN-world YouTube Player Bridge
// Runs in page context on youtube.com / youtu.be to read true available stream resolutions
// without violating YouTube CSP or relying on low-res <video>.videoHeight playback buffers.

(function () {
  'use strict';

  if (window.__TURBOGRAB_YT_MAIN_LOADED__) return;
  window.__TURBOGRAB_YT_MAIN_LOADED__ = true;

  const QUALITY_LEVEL_TO_HEIGHT = {
    highres: 4320,
    hd2880: 2880,
    hd2160: 2160,
    hd1440: 1440,
    hd1080: 1080,
    hd720: 720,
    large: 480,
    medium: 360,
    small: 240,
    tiny: 144
  };

  let lastPostedKey = '';
  let pollTimer = null;
  let cachedPlayerResponse = null;

  function getCurrentVideoId() {
    try {
      const u = new URL(window.location.href);
      const host = u.hostname.toLowerCase();
      if (host === 'youtu.be') {
        const seg = u.pathname.split('/').filter(Boolean)[0];
        return seg || '';
      }
      if (u.pathname.startsWith('/watch')) {
        return u.searchParams.get('v') || '';
      }
      const match = u.pathname.match(/^\/(?:shorts|live|embed)\/([a-zA-Z0-9_-]{6,})/);
      if (match) return match[1];
    } catch (_) {}
    return '';
  }

  function extractFromPlayerResponse(resp, expectedVideoId) {
    if (!resp || typeof resp !== 'object') return null;
    const respVideoId = resp.videoDetails && resp.videoDetails.videoId ? String(resp.videoDetails.videoId) : '';
    if (expectedVideoId && respVideoId && respVideoId !== expectedVideoId) {
      return null;
    }

    const sd = resp.streamingData;
    if (!sd || typeof sd !== 'object') return null;

    const allFormats = [
      ...(Array.isArray(sd.adaptiveFormats) ? sd.adaptiveFormats : []),
      ...(Array.isArray(sd.formats) ? sd.formats : [])
    ];
    if (allFormats.length === 0) return null;

    const byHeight = new Map();
    let hasAudio = false;

    for (const f of allFormats) {
      if (!f || typeof f !== 'object') continue;
      const mime = String(f.mimeType || f.mime || '').toLowerCase();
      if (mime.startsWith('audio/') || f.audioQuality || (Number(f.audioChannels) || 0) > 0) {
        hasAudio = true;
      }
      const isAudioOnlyMime = mime.startsWith('audio/');
      const height = Number(f.height) || 0;
      if (isAudioOnlyMime || height <= 0) continue;

      const fps = Number(f.fps) || 0;
      const sizeBytes = Number(f.contentLength) || 0;
      const prev = byHeight.get(height);
      if (!prev || fps > prev.fps || (fps === prev.fps && sizeBytes > prev.sizeBytes)) {
        byHeight.set(height, { height, fps, sizeBytes });
      }
    }

    if (byHeight.size === 0) return null;

    return {
      videoId: respVideoId || expectedVideoId || '',
      title: resp.videoDetails && resp.videoDetails.title ? String(resp.videoDetails.title) : '',
      hasAudio,
      formatsByHeight: byHeight
    };
  }

  function extractFromMoviePlayerLevels(expectedVideoId) {
    try {
      const player = document.getElementById('movie_player');
      if (!player) return null;

      if (expectedVideoId && typeof player.getVideoData === 'function') {
        const vData = player.getVideoData();
        const playerVid = vData && vData.video_id ? String(vData.video_id) : '';
        if (playerVid && playerVid !== expectedVideoId) {
          return null;
        }
      }

      if (typeof player.getAvailableQualityLevels !== 'function') return null;
      const rawLevels = player.getAvailableQualityLevels();
      const levels = Array.isArray(rawLevels)
        ? rawLevels
        : (typeof rawLevels === 'string' ? rawLevels.split(',') : []);

      const byHeight = new Map();
      for (const lvl of levels) {
        const key = String(lvl || '').trim().toLowerCase();
        const h = QUALITY_LEVEL_TO_HEIGHT[key];
        if (h && !byHeight.has(h)) {
          byHeight.set(h, { height: h, fps: 0, sizeBytes: 0 });
        }
      }
      if (byHeight.size === 0) return null;

      let title = '';
      try {
        if (typeof player.getVideoData === 'function') {
          const vd = player.getVideoData();
          if (vd && vd.title) title = String(vd.title);
        }
      } catch (_) {}

      return {
        videoId: expectedVideoId || '',
        title,
        hasAudio: true,
        formatsByHeight: byHeight
      };
    } catch (_) {
      return null;
    }
  }

  function collectQualities(expectedVideoId) {
    const vid = expectedVideoId || getCurrentVideoId();
    const player = document.getElementById('movie_player');

    let prData = null;
    if (cachedPlayerResponse) {
      prData = extractFromPlayerResponse(cachedPlayerResponse, vid);
    }
    if (!prData && player && typeof player.getPlayerResponse === 'function') {
      try {
        prData = extractFromPlayerResponse(player.getPlayerResponse(), vid);
      } catch (_) {}
    }
    if (!prData && window.ytInitialPlayerResponse) {
      prData = extractFromPlayerResponse(window.ytInitialPlayerResponse, vid);
    }

    const levelData = extractFromMoviePlayerLevels(vid);
    if (!prData && !levelData) return null;

    const merged = new Map();
    if (levelData) {
      for (const [h, info] of levelData.formatsByHeight.entries()) {
        merged.set(h, info);
      }
    }
    if (prData) {
      for (const [h, info] of prData.formatsByHeight.entries()) {
        merged.set(h, info);
      }
    }

    const entries = Array.from(merged.values()).sort((a, b) => b.height - a.height);
    if (entries.length === 0) return null;

    return {
      videoId: (prData && prData.videoId) || vid,
      title: (prData && prData.title) || (levelData && levelData.title) || '',
      hasAudio: prData ? prData.hasAudio : true,
      hasFullStreamingData: Boolean(prData),
      entries
    };
  }

  function postQualities(data, force = false) {
    if (!data || !Array.isArray(data.entries) || data.entries.length === 0) return false;
    const heightsKey = data.entries.map((e) => `${e.height}@${e.fps}`).join(',');
    const key = `${data.videoId}|${heightsKey}|${data.hasAudio ? 1 : 0}|${data.title}`;
    if (!force && key === lastPostedKey) return true;
    lastPostedKey = key;

    window.postMessage({
      source: 'TURBOGRAB_YT_MAIN',
      type: 'YT_QUALITIES',
      videoId: data.videoId,
      title: data.title,
      hasAudio: data.hasAudio,
      entries: data.entries
    }, '*');
    return true;
  }

  function probeAndBroadcast(expectedVideoId, force = false) {
    const vid = expectedVideoId || getCurrentVideoId();
    if (!vid) return;

    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }

    const immediate = collectQualities(vid);
    if (immediate) {
      postQualities(immediate, force);
      if (immediate.hasFullStreamingData) return;
    }

    let attempts = 0;
    const maxAttempts = 30; // ~6 seconds
    pollTimer = setInterval(() => {
      attempts += 1;
      const currentVid = getCurrentVideoId();
      if (!currentVid || currentVid !== vid || attempts > maxAttempts) {
        clearInterval(pollTimer);
        pollTimer = null;
        return;
      }
      const res = collectQualities(vid);
      if (res) {
        postQualities(res, false);
        if (res.hasFullStreamingData) {
          clearInterval(pollTimer);
          pollTimer = null;
        }
      }
    }, 200);
  }

  function captureEventPlayerResponse(ev) {
    try {
      const d = ev && ev.detail;
      if (!d || typeof d !== 'object') return;
      const pr =
        d.playerResponse ||
        (d.response && d.response.playerResponse) ||
        (d.pageData && d.pageData.playerResponse);
      if (pr && typeof pr === 'object' && pr.streamingData) {
        cachedPlayerResponse = pr;
      }
    } catch (_) {}
  }

  window.addEventListener('yt-navigate-start', () => {
    cachedPlayerResponse = null;
    lastPostedKey = '';
  });

  window.addEventListener('yt-navigate-finish', (ev) => {
    captureEventPlayerResponse(ev);
    lastPostedKey = '';
    probeAndBroadcast(getCurrentVideoId(), true);
  });

  window.addEventListener('yt-page-data-updated', (ev) => {
    captureEventPlayerResponse(ev);
    probeAndBroadcast(getCurrentVideoId(), false);
  });

  window.addEventListener('yt-player-updated', () => {
    probeAndBroadcast(getCurrentVideoId(), false);
  });

  window.addEventListener('message', (ev) => {
    if (ev.source !== window || !ev.data || typeof ev.data !== 'object') return;
    if (ev.data.source === 'TURBOGRAB_CONTENT' && ev.data.type === 'REQUEST_YT_QUALITIES') {
      const requestedVid = typeof ev.data.videoId === 'string' ? ev.data.videoId : getCurrentVideoId();
      probeAndBroadcast(requestedVid, true);
    }
  });

  if (getCurrentVideoId()) {
    probeAndBroadcast(getCurrentVideoId(), true);
  }
})();
