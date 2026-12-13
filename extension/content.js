/* global chrome */
// TurboGrab Content Script: Media Player Sniffer & Genesis Grab-Chip

(function() {
  'use strict';

  if (window.__TURBOGRAB_CONTENT_LOADED__) return;
  window.__TURBOGRAB_CONTENT_LOADED__ = true;

  const IS_TOP_FRAME = (() => {
    try {
      return window.self === window.top;
    } catch (_) {
      return false;
    }
  })();

  const SNIFFED_URLS = new Set();
  let pageChip = null;
  let pageAnchorEl = null;

  // Safe wrapper for chrome.runtime.sendMessage to handle extension reloads gracefully
  function safeSendMessage(message, callback) {
    if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.id) {
      try {
        chrome.runtime.sendMessage(message, (res) => {
          if (chrome.runtime.lastError) {
            console.warn('[TurboGrab Extension notice]:', chrome.runtime.lastError.message);
            if (callback) callback({ success: false, error: chrome.runtime.lastError.message });
          } else {
            if (callback) callback(res || { success: true });
          }
        });
      } catch (err) {
        console.warn('[TurboGrab] Extension context changed. Please refresh this page.', err);
        if (callback) callback({ success: false, needsRefresh: true });
      }
    } else {
      if (callback) callback({ success: false, needsRefresh: true });
    }
  }

  function isMediaUrl(url) {
    if (!url || typeof url !== 'string') return false;
    const cleanUrl = url.toLowerCase().split('?')[0];
    return cleanUrl.endsWith('.m3u8') ||
           cleanUrl.endsWith('.mpd') ||
           cleanUrl.endsWith('.mp4') ||
           cleanUrl.endsWith('.mkv') ||
           cleanUrl.endsWith('.webm') ||
           cleanUrl.endsWith('.m4s') ||
           cleanUrl.endsWith('.ts') ||
           cleanUrl.endsWith('.mp3') ||
           cleanUrl.endsWith('.flac') ||
           cleanUrl.endsWith('.aac') ||
           url.includes('googlevideo.com') ||
           url.startsWith('blob:') ||
           window.location.hostname.includes('youtube.com') ||
           window.location.hostname.includes('youtu.be');
  }

  function detectFormat(url) {
    const cleanUrl = (url || '').toLowerCase();
    if (window.location.hostname.includes('youtube.com') || window.location.hostname.includes('youtu.be')) return 'YouTube Video';
    if (cleanUrl.includes('.m3u8')) return 'HLS (.m3u8)';
    if (cleanUrl.includes('.mpd')) return 'DASH (.mpd)';
    if (cleanUrl.includes('.mp4')) return 'MP4 Video';
    if (cleanUrl.includes('.webm')) return 'WebM Video';
    if (cleanUrl.includes('.mp3') || cleanUrl.includes('.flac') || cleanUrl.includes('.aac')) return 'Audio Stream';
    if (cleanUrl.startsWith('blob:')) return 'Dynamic Stream';
    return 'Media Stream';
  }

  function scoreHlsUrlPriority(rawUrl) {
    if (!rawUrl || typeof rawUrl !== 'string') return 0;
    const lower = rawUrl.toLowerCase();
    if (!lower.includes('.m3u8')) return 1;
    let score = 10;
    if (/(master|manifest|playlist|index\.m3u8)/i.test(lower)) score += 10;
    if (/(^|[\/_\-.])(audio|aud|sound|aac|mp3|subtitle|subtitles|caption|vtt)([\/_\-.?]|$)/i.test(lower)) score -= 8;
    return score;
  }

  function findSniffedStreamUrl() {
    const candidates = [];
    // 1. Check window.performance resource timings
    if (window.performance && typeof window.performance.getEntriesByType === 'function') {
      const entries = window.performance.getEntriesByType('resource');
      for (let i = 0; i < entries.length; i++) {
        const name = entries[i].name || '';
        const lower = name.toLowerCase();
        if (lower.includes('.m3u8') || lower.includes('.mpd') || lower.includes('.mp4')) {
          candidates.push(name);
        }
      }
    }
    // 2. Check SNIFFED_URLS
    for (const u of SNIFFED_URLS) {
      if (u && !u.startsWith('blob:') && u !== window.location.href && (u.includes('.m3u8') || u.includes('.mpd') || u.includes('.mp4') || u.includes('/stream') || u.includes('/hls'))) {
        candidates.push(u);
      }
    }
    if (candidates.length === 0) return null;
    // Prefer master HLS playlists over child audio/media playlists instead of blindly picking the last URL
    candidates.sort((a, b) => scoreHlsUrlPriority(b) - scoreHlsUrlPriority(a));
    return candidates[0];
  }

  function isYouTubeHost() {
    const h = window.location.hostname.toLowerCase();
    return h === 'youtu.be' || h === 'youtube.com' || h.endsWith('.youtube.com');
  }

  function isYouTubeVideoPage() {
    if (!isYouTubeHost()) return false;
    const p = window.location.pathname;
    return (
      window.location.hostname.toLowerCase() === 'youtu.be' ||
      p.startsWith('/watch') ||
      p.startsWith('/shorts/') ||
      p.startsWith('/live/') ||
      p.startsWith('/embed/')
    );
  }

  function getYouTubeVideoId(rawUrl = window.location.href) {
    try {
      const u = new URL(rawUrl, window.location.href);
      const host = u.hostname.toLowerCase();
      if (host === 'youtu.be') {
        return u.pathname.split('/').filter(Boolean)[0] || '';
      }
      if (u.pathname.startsWith('/watch')) {
        return u.searchParams.get('v') || '';
      }
      const match = u.pathname.match(/^\/(?:shorts|live|embed)\/([a-zA-Z0-9_-]{6,})/);
      if (match) return match[1];
    } catch (_) {}
    return '';
  }

  function getEffectiveUrl(url) {
    if (isYouTubeHost()) {
      return window.location.href;
    }
    if (!url || url.startsWith('blob:')) {
      const realStream = findSniffedStreamUrl();
      if (realStream) return realStream;
      return url;
    }
    return url;
  }

  function isDrmProtected(mediaEl) {
    if (mediaEl && mediaEl.mediaKeys) return true;
    return false;
  }

  const ytQualitiesByVideoId = new Map();
  let lastObservedHref = window.location.href;
  let lastObservedYouTubeVideoId = isYouTubeHost() ? getYouTubeVideoId() : '';

  function formatQualityEntry(height, extra = {}) {
    const h = Number(height) || 0;
    let badge = `${h}p`;
    let label = `${h}p`;
    let tierClass = '';
    if (h >= 4320) { badge = '8K'; label = `8K Ultra HD (${h}p)`; tierClass = 'q-4k'; }
    else if (h >= 2160) { badge = '4K'; label = `4K Ultra HD (${h}p)`; tierClass = 'q-4k'; }
    else if (h >= 1440) { badge = `${h}p`; label = `2K Quad HD (${h}p)`; tierClass = 'q-2k'; }
    else if (h >= 1080) { badge = `${h}p`; label = `Full HD ${h}p`; tierClass = 'q-hd'; }
    else if (h >= 720) { badge = `${h}p`; label = `HD ${h}p`; tierClass = 'q-hd'; }
    else if (h >= 480) { badge = `${h}p`; label = `Standard ${h}p`; }
    else if (h >= 360) { badge = `${h}p`; label = `Fast ${h}p`; }
    else { badge = `${h}p`; label = `Low ${h}p`; }
    if (extra.fps && Number(extra.fps) >= 50 && h >= 720) {
      label = `${label} · ${Math.round(extra.fps)}fps`;
    }
    return {
      value: `${h}p`,
      height: h,
      badge,
      label,
      tierClass,
      isAudio: false,
      ...extra
    };
  }

  function buildFormatsFromEntries(entries, hasAudio = true) {
    const sorted = (Array.isArray(entries) ? entries : [])
      .filter((e) => e && Number(e.height) > 0)
      .sort((a, b) => Number(b.height) - Number(a.height));
    const list = sorted.map((e) => formatQualityEntry(e.height, {
      fps: Number(e.fps) || 0,
      sizeBytes: Number(e.sizeBytes) || 0
    }));
    if (hasAudio !== false) {
      list.push({
        value: 'audio',
        height: 0,
        badge: 'MP3',
        label: 'Audio Track Only (.mp3 / .m4a)',
        tierClass: 'q-audio',
        isAudio: true
      });
    }
    const maxHeight = sorted.length > 0 ? Number(sorted[0].height) : 0;
    const maxQualityLabel = list.length > 0 && !list[0].isAudio ? list[0].badge : (hasAudio ? 'MP3' : '');
    return { formats: list, maxHeight, maxQualityLabel };
  }

  function requestMainWorldYouTubeQualities(videoId) {
    if (!isYouTubeHost()) return;
    try {
      window.postMessage({
        source: 'TURBOGRAB_CONTENT',
        type: 'REQUEST_YT_QUALITIES',
        videoId: videoId || getYouTubeVideoId()
      }, '*');
    } catch (_) {}
  }

  function setBadgeLabel(chipWrapper, labelText) {
    if (!chipWrapper) return;
    const badgeTextEl = chipWrapper.querySelector('.turbograb-badge-text');
    if (badgeTextEl) {
      badgeTextEl.textContent = labelText;
      return;
    }
    const badgeEl = chipWrapper.querySelector('.turbograb-badge');
    if (badgeEl) badgeEl.textContent = labelText;
  }

  function buildFallbackFormats(mediaEl) {
    if (isYouTubeHost()) {
      const vid = getYouTubeVideoId();
      const cached = vid ? ytQualitiesByVideoId.get(vid) : null;
      if (cached && Array.isArray(cached.formats) && cached.formats.length > 0) {
        return {
          formats: cached.formats,
          maxHeight: cached.maxHeight,
          maxQualityLabel: cached.maxQualityLabel,
          fromMainBridge: true
        };
      }
      // On YouTube, never use <video>.videoHeight (ABR starts at 360p/480p); wait for MAIN bridge / yt-dlp probe
      return {
        formats: [],
        maxHeight: 0,
        maxQualityLabel: '...',
        isPendingYouTube: true
      };
    }

    let observedHeight = 0;
    if (mediaEl && mediaEl.videoHeight > 0) {
      observedHeight = mediaEl.videoHeight;
    }

    if (observedHeight > 0) {
      const tiers = [2160, 1440, 1080, 720, 480, 360, 240, 180, 144];
      const available = tiers.filter((h) => h <= observedHeight);
      if (!available.includes(observedHeight)) {
        available.unshift(observedHeight);
        available.sort((a, b) => b - a);
      }
      const list = available.map((h) => formatQualityEntry(h));
      list.push({ value: 'audio', height: 0, badge: 'MP3', label: 'Audio Track Only (.mp3)', tierClass: 'q-audio', isAudio: true });
      return { formats: list, maxHeight: observedHeight, maxQualityLabel: list[0].badge };
    }

    // When dimensions are not yet known and probe has not returned, show honest Best Available only
    return {
      formats: [
        { value: 'best', height: 0, badge: 'AUTO', label: 'Best Available Quality', tierClass: 'q-hd', isAudio: false },
        { value: 'audio', height: 0, badge: 'MP3', label: 'Audio Track Only (.mp3)', tierClass: 'q-audio', isAudio: true }
      ],
      maxHeight: 0,
      maxQualityLabel: ''
    };
  }

  function renderChipQualityOptions(chipWrapper, popover, formats, isPending = false) {
    const container = popover.querySelector('.turbograb-quality-select');
    if (!container) return;
    container.textContent = '';

    const list = Array.isArray(formats) && formats.length > 0 ? formats : [];
    if (list.length === 0) {
      const loadingEl = document.createElement('div');
      loadingEl.className = 'turbograb-quality-loading';
      loadingEl.textContent = isPending ? 'Detecting available YouTube qualities...' : 'No selectable qualities found';
      container.appendChild(loadingEl);
      return;
    }

    const prevSelected = chipWrapper ? (chipWrapper.dataset.selectedQuality || '') : '';
    let activeIdx = list.findIndex((fmt) => fmt.value === prevSelected);
    if (activeIdx < 0) activeIdx = 0;

    const qualityEl = popover.querySelector('.turbograb-info-quality');

    list.forEach((fmt, idx) => {
      const isSelected = idx === activeIdx;
      const labelEl = document.createElement('label');
      labelEl.className = isSelected ? 'turbograb-quality-item selected' : 'turbograb-quality-item';

      const radio = document.createElement('input');
      radio.type = 'radio';
      radio.name = 'turbograb-q';
      radio.value = fmt.value;
      radio.dataset.height = String(fmt.height || 0);
      radio.dataset.badge = fmt.badge || fmt.value;
      radio.dataset.formatSelector = fmt.formatSelector || (
        fmt.isAudio ? 'bestaudio/best' : (Number(fmt.height) > 0 ? `bestvideo[height<=${fmt.height}]+bestaudio/best[height<=${fmt.height}]` : '')
      );
      if (isSelected) radio.checked = true;

      const applySelection = () => {
        container.querySelectorAll('.turbograb-quality-item').forEach((item) => item.classList.remove('selected'));
        labelEl.classList.add('selected');
        if (chipWrapper) {
          chipWrapper.dataset.selectedQuality = fmt.value;
          chipWrapper.dataset.selectedHeight = String(fmt.height || 0);
          chipWrapper.dataset.selectedFormatSelector = radio.dataset.formatSelector;
          setBadgeLabel(chipWrapper, fmt.badge || fmt.value);
        }
        if (qualityEl) {
          qualityEl.textContent = fmt.label || fmt.value;
        }
      };

      radio.addEventListener('change', applySelection);

      const badge = document.createElement('span');
      badge.className = fmt.tierClass ? `q-badge ${fmt.tierClass}` : 'q-badge';
      badge.textContent = fmt.badge || fmt.value;

      const textNode = document.createTextNode(` ${fmt.label || fmt.value}`);

      labelEl.appendChild(radio);
      labelEl.appendChild(badge);
      labelEl.appendChild(textNode);
      container.appendChild(labelEl);
    });

    const activeFmt = list[activeIdx];
    if (activeFmt && chipWrapper) {
      chipWrapper.__tgFormats = list;
      const topVideo = list.find((f) => !f.isAudio) || list[0];
      chipWrapper.__tgMaxQualityLabel = (topVideo && (topVideo.label || topVideo.badge)) || '';
      chipWrapper.dataset.selectedQuality = activeFmt.value;
      chipWrapper.dataset.selectedHeight = String(activeFmt.height || 0);
      chipWrapper.dataset.selectedFormatSelector = activeFmt.formatSelector || (
        activeFmt.isAudio ? 'bestaudio/best' : (Number(activeFmt.height) > 0 ? `bestvideo[height<=${activeFmt.height}]+bestaudio/best[height<=${activeFmt.height}]` : '')
      );
      setBadgeLabel(chipWrapper, activeFmt.badge || activeFmt.value);
    }
  }

  function mergeQualityFormatLists(primaryFormats, secondaryFormats) {
    const map = new Map();
    let audioFmt = null;
    const addList = (arr) => {
      if (!Array.isArray(arr)) return;
      for (const f of arr) {
        if (!f) continue;
        if (f.isAudio || f.value === 'audio') {
          if (!audioFmt) audioFmt = f;
          continue;
        }
        const key = Number(f.height) > 0 ? `h:${f.height}` : `v:${f.value}`;
        if (!map.has(key)) {
          map.set(key, f);
        }
      }
    };
    addList(primaryFormats);
    addList(secondaryFormats);

    const videoList = Array.from(map.values()).sort((a, b) => (Number(b.height) || 0) - (Number(a.height) || 0));
    if (audioFmt) videoList.push(audioFmt);
    return videoList;
  }

  function applyYouTubeQualitiesToChip(chipWrapper, ytData) {
    if (!chipWrapper || !chipWrapper.isConnected || !ytData) return;
    if (!isYouTubeHost()) return;
    const activeVid = chipWrapper.dataset.videoId || getYouTubeVideoId(chipWrapper.dataset.currentUrl);
    if (ytData.videoId && activeVid && ytData.videoId !== activeVid) return;

    const popover = chipWrapper.querySelector('.turbograb-popover');
    const qualityEl = popover ? popover.querySelector('.turbograb-info-quality') : null;
    if (ytData.title) {
      chipWrapper.dataset.ytTitle = ytData.title;
    }

    if (Array.isArray(ytData.formats) && ytData.formats.length > 0) {
      if (popover) renderChipQualityOptions(chipWrapper, popover, ytData.formats, false);
      if (qualityEl) {
        qualityEl.textContent = ytData.maxHeight > 0
          ? `Max: ${ytData.maxQualityLabel} (${ytData.maxHeight}p)`
          : (ytData.maxQualityLabel || 'Available');
      }
    }
  }

  function refreshChipQualities(chipWrapper, mediaEl, targetUrl, format, resolution, isProtected) {
    if (!chipWrapper || isProtected) return;
    const popover = chipWrapper.querySelector('.turbograb-popover');
    const qualityEl = popover ? popover.querySelector('.turbograb-info-quality') : null;
    const targetVideoId = isYouTubeHost() ? getYouTubeVideoId(targetUrl) : '';
    if (targetVideoId) {
      chipWrapper.dataset.videoId = targetVideoId;
      requestMainWorldYouTubeQualities(targetVideoId);
    }

    const fallback = buildFallbackFormats(mediaEl);
    if (popover) renderChipQualityOptions(chipWrapper, popover, fallback.formats, Boolean(fallback.isPendingYouTube));

    if (fallback.isPendingYouTube) {
      setBadgeLabel(chipWrapper, '...');
      if (qualityEl) qualityEl.textContent = 'Detecting available qualities...';
    } else {
      if (!chipWrapper.dataset.selectedQuality) {
        setBadgeLabel(chipWrapper, fallback.maxQualityLabel || format);
      }
      if (qualityEl) {
        qualityEl.textContent = fallback.maxHeight > 0
          ? `Max: ${fallback.maxQualityLabel} (${fallback.maxHeight}p)`
          : (resolution || 'Detecting...');
      }
    }

    // Fallback safety if MAIN world didn't deliver within 2.5s and desktop probe also hasn't returned
    if (fallback.isPendingYouTube && targetVideoId) {
      setTimeout(() => {
        if (!chipWrapper.isConnected || chipWrapper.dataset.videoId !== targetVideoId) return;
        const cached = ytQualitiesByVideoId.get(targetVideoId);
        if (cached && cached.formats && cached.formats.length > 0) return;
        if (chipWrapper.dataset.probedUrl === targetUrl) return;
        const autoFallback = [
          { value: 'best', height: 0, badge: 'AUTO', label: 'Best Available Quality', tierClass: 'q-hd', isAudio: false },
          { value: 'audio', height: 0, badge: 'MP3', label: 'Audio Track Only (.mp3 / .m4a)', tierClass: 'q-audio', isAudio: true }
        ];
        if (popover) renderChipQualityOptions(chipWrapper, popover, autoFallback, false);
        if (qualityEl) qualityEl.textContent = 'Best Available (Auto)';
      }, 2500);
    }

    safeSendMessage({ type: 'PROBE_FORMATS', url: targetUrl, referrer: window.location.href }, (res) => {
      if (chipWrapper.dataset.currentUrl !== targetUrl) return;

      if (!res || !res.success) {
        const cachedYt = targetVideoId ? ytQualitiesByVideoId.get(targetVideoId) : null;
        if (cachedYt && cachedYt.formats && cachedYt.formats.length > 0) {
          applyYouTubeQualitiesToChip(chipWrapper, cachedYt);
          return;
        }
        if (isYouTubeHost() && !chipWrapper.dataset.selectedQuality) {
          const autoFallback = [
            { value: 'best', height: 0, badge: 'AUTO', label: 'Best Available Quality', tierClass: 'q-hd', isAudio: false },
            { value: 'audio', height: 0, badge: 'MP3', label: 'Audio Track Only (.mp3 / .m4a)', tierClass: 'q-audio', isAudio: true }
          ];
          if (popover) renderChipQualityOptions(chipWrapper, popover, autoFallback, false);
          if (qualityEl) qualityEl.textContent = 'Best Available (Auto)';
        } else if (qualityEl && fallback.maxHeight > 0) {
          qualityEl.textContent = `Max: ${fallback.maxQualityLabel} (${fallback.maxHeight}p)`;
        }
        return;
      }

      if (res.isAudioOnly && mediaEl && mediaEl.videoHeight > 0) {
        // Probed URL turned out to be audio-only while player shows video; check for a master .m3u8 candidate
        const betterUrl = Array.from(SNIFFED_URLS)
          .filter((u) => u && u !== targetUrl && u.toLowerCase().includes('.m3u8'))
          .sort((a, b) => scoreHlsUrlPriority(b) - scoreHlsUrlPriority(a))[0];
        if (betterUrl && scoreHlsUrlPriority(betterUrl) > scoreHlsUrlPriority(targetUrl)) {
          chipWrapper.dataset.currentUrl = betterUrl;
          const infoUrl = popover ? popover.querySelector('.turbograb-info-url') : null;
          if (infoUrl) {
            infoUrl.textContent = betterUrl;
            infoUrl.title = betterUrl;
          }
          refreshChipQualities(chipWrapper, mediaEl, betterUrl, format, resolution, isProtected);
          return;
        }
      }

      if (Array.isArray(res.formats) && res.formats.length > 0) {
        chipWrapper.dataset.probedUrl = targetUrl;
        if (res.title) chipWrapper.dataset.ytTitle = res.title;
        const normalizedProbed = res.formats.map((f) => {
          if (!f || f.isAudio || f.value === 'audio') return f;
          if (Number(f.height) > 0) {
            return { ...formatQualityEntry(f.height), ...f, badge: formatQualityEntry(f.height).badge };
          }
          return f;
        });

        const cachedYt = targetVideoId ? ytQualitiesByVideoId.get(targetVideoId) : null;
        const mergedFormats = (cachedYt && Array.isArray(cachedYt.formats) && cachedYt.formats.length > 0)
          ? mergeQualityFormatLists(cachedYt.formats, normalizedProbed)
          : normalizedProbed;

        if (popover) renderChipQualityOptions(chipWrapper, popover, mergedFormats, false);
        const topFmt = mergedFormats.find((f) => !f.isAudio) || mergedFormats[0];
        const maxH = topFmt && Number(topFmt.height) > 0 ? Number(topFmt.height) : (res.maxHeight || 0);
        const maxLbl = (topFmt && topFmt.badge) || res.maxQualityLabel || '';

        if (qualityEl) {
          qualityEl.textContent = res.isAudioOnly
            ? 'Audio Track Only'
            : maxH > 0
              ? `Max: ${maxLbl} (${maxH}p)`
              : (maxLbl || resolution || 'Available');
        }
      } else if (qualityEl) {
        qualityEl.textContent = resolution || 'Source Quality';
      }
    });
  }

  window.addEventListener('message', (ev) => {
    if (ev.source !== window || !ev.data || typeof ev.data !== 'object') return;
    if (ev.data.source === 'TURBOGRAB_YT_MAIN' && ev.data.type === 'YT_QUALITIES') {
      const videoId = typeof ev.data.videoId === 'string' ? ev.data.videoId : getYouTubeVideoId();
      if (!videoId) return;
      const built = buildFormatsFromEntries(ev.data.entries, ev.data.hasAudio !== false);
      if (!built.formats || built.formats.length === 0) return;
      const data = {
        videoId,
        title: typeof ev.data.title === 'string' ? ev.data.title : '',
        hasAudio: ev.data.hasAudio !== false,
        formats: built.formats,
        maxHeight: built.maxHeight,
        maxQualityLabel: built.maxQualityLabel,
        timestamp: Date.now()
      };
      ytQualitiesByVideoId.set(videoId, data);

      if (pageChip && pageChip.isConnected && getYouTubeVideoId() === videoId) {
        applyYouTubeQualitiesToChip(pageChip, data);
      }
    }
  });

  function reportMedia(url, mediaEl, customFormat) {
    if (isYouTubeHost() && !isYouTubeVideoPage()) return;
    const effectiveUrl = getEffectiveUrl(url);
    if (!effectiveUrl || SNIFFED_URLS.has(effectiveUrl)) return;
    SNIFFED_URLS.add(effectiveUrl);

    const isProtected = isDrmProtected(mediaEl);
    const format = customFormat || detectFormat(url);
    const title = (document.title || 'Extracted Media Stream').replace(/\s*-\s*YouTube$/i, '').trim() || 'Extracted Media Stream';
    const resolution = isYouTubeHost()
      ? 'YouTube Adaptive'
      : (mediaEl && mediaEl.videoWidth ? `${mediaEl.videoWidth}x${mediaEl.videoHeight}` : 'Dynamic Auto');

    safeSendMessage({
      type: 'MEDIA_SNIFFED',
      media: {
        url: effectiveUrl,
        rawUrl: url,
        title: title,
        format: format,
        resolution: resolution,
        isProtected: isProtected,
        timestamp: Date.now()
      }
    });

    if (!IS_TOP_FRAME) return;

    const existingChip = (pageChip && pageChip.isConnected)
      ? pageChip
      : document.querySelector('.turbograb-chip-container');

    if (!existingChip) {
      const anchor = mediaEl || document.querySelector('video') || document.body || document.documentElement;
      attachGrabChip(anchor, effectiveUrl, format, resolution, isProtected);
    } else {
      pageChip = existingChip;
      if (mediaEl && mediaEl.tagName === 'VIDEO') {
        const curArea = (pageAnchorEl && pageAnchorEl.isConnected && pageAnchorEl.tagName === 'VIDEO')
          ? pageAnchorEl.clientWidth * pageAnchorEl.clientHeight
          : 0;
        const nextArea = mediaEl.clientWidth * mediaEl.clientHeight;
        if (!pageAnchorEl || !pageAnchorEl.isConnected || pageAnchorEl.tagName !== 'VIDEO' || nextArea > curArea) {
          pageAnchorEl = mediaEl;
        }
      }
      const curUrl = existingChip.dataset.currentUrl || '';
      const nextYtVid = isYouTubeHost() ? getYouTubeVideoId(effectiveUrl) : '';
      const curYtVid = existingChip.dataset.videoId || '';
      const shouldReplaceUrl =
        curUrl !== effectiveUrl &&
        (!curUrl ||
          curUrl.startsWith('blob:') ||
          curUrl === window.location.href ||
          (isYouTubeHost() && (nextYtVid !== curYtVid || curUrl !== effectiveUrl)) ||
          (effectiveUrl.toLowerCase().includes('.m3u8') && scoreHlsUrlPriority(effectiveUrl) > scoreHlsUrlPriority(curUrl)));
      if (shouldReplaceUrl) {
        existingChip.dataset.currentUrl = effectiveUrl;
        existingChip.dataset.videoId = nextYtVid;
        existingChip.dataset.selectedQuality = '';
        existingChip.dataset.selectedHeight = '';
        existingChip.dataset.probedUrl = '';
        existingChip.dataset.ytTitle = '';
        const infoUrl = existingChip.querySelector('.turbograb-info-url');
        if (infoUrl) {
          infoUrl.innerText = effectiveUrl;
          infoUrl.title = effectiveUrl;
        }
        const existingPopover = existingChip.querySelector('.turbograb-popover');
        if (existingPopover) existingPopover.classList.add('hidden');
        refreshChipQualities(existingChip, pageAnchorEl || mediaEl, effectiveUrl, format, resolution, isProtected);
      }
    }
  }

  function attachGrabChip(mediaEl, streamUrl, format, resolution, isProtected) {
    if (!IS_TOP_FRAME || !document.body) return;

    // Enforce strictly one TurboGrab chip per page
    document.querySelectorAll('.turbograb-chip-container').forEach((el) => el.remove());
    if (pageChip && pageChip.isConnected) pageChip.remove();
    pageAnchorEl = mediaEl || null;

    const chipWrapper = document.createElement('div');
    chipWrapper.className = 'turbograb-chip-container';
    chipWrapper.dataset.currentUrl = streamUrl;
    if (isYouTubeHost()) {
      chipWrapper.dataset.videoId = getYouTubeVideoId(streamUrl);
    }

    const chipBtn = document.createElement('button');
    chipBtn.className = `turbograb-grab-chip ${isProtected ? 'turbograb-chip-protected' : ''}`;
    chipBtn.title = 'Click to choose quality & download • Drag to move anywhere';
    chipBtn.innerHTML = `
      <span class="turbograb-drag-grip" aria-hidden="true">
        <svg width="10" height="14" viewBox="0 0 10 14" fill="currentColor">
          <circle cx="2.5" cy="2.5" r="1.2"/><circle cx="7.5" cy="2.5" r="1.2"/>
          <circle cx="2.5" cy="7" r="1.2"/><circle cx="7.5" cy="7" r="1.2"/>
          <circle cx="2.5" cy="11.5" r="1.2"/><circle cx="7.5" cy="11.5" r="1.2"/>
        </svg>
      </span>
      <svg class="turbograb-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5">
        <polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"></polygon>
      </svg>
      <span>TurboGrab</span>
      <span class="turbograb-badge"><span class="turbograb-badge-text"></span><svg class="turbograb-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" aria-hidden="true"><polyline points="6 9 12 15 18 9"></polyline></svg></span>
    `;
    const badgeEl = chipBtn.querySelector('.turbograb-badge');
    const badgeTextEl = chipBtn.querySelector('.turbograb-badge-text');
    if (badgeEl && isProtected) {
      badgeEl.classList.add('badge-protected');
    }
    if (badgeTextEl) {
      badgeTextEl.textContent = isProtected ? 'PROTECTED' : (isYouTubeHost() ? '...' : format);
    }

    const popover = document.createElement('div');
    popover.className = 'turbograb-popover hidden';
    popover.innerHTML = `
      <div class="turbograb-popover-header">
        <div class="turbograb-title-row">
          <svg class="turbograb-icon" viewBox="0 0 24 24" fill="none" stroke="#6366F1" stroke-width="2">
            <polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"></polygon>
          </svg>
          <span class="turbograb-popover-title"></span>
        </div>
        <span class="turbograb-close">&times;</span>
      </div>
      <div class="turbograb-popover-body">
        <div class="turbograb-info-row">
          <span class="turbograb-info-label">Format:</span>
          <span class="turbograb-info-val turbograb-info-format"></span>
        </div>
        <div class="turbograb-info-row">
          <span class="turbograb-info-label">Quality:</span>
          <span class="turbograb-info-val turbograb-info-quality"></span>
        </div>
        ${isProtected ? `
          <div class="turbograb-protected-notice">
            <span class="prot-title">🔒 Protected or Restricted Content</span>
            <p>Playback and authorized offline viewing are available through the supported platform. Direct file download is unavailable.</p>
          </div>
        ` : `
          <div class="turbograb-info-row">
            <span class="turbograb-info-label">Source URL:</span>
            <span class="turbograb-info-url"></span>
          </div>
          <div class="turbograb-quality-header">
            <span>Select Quality (High → Low):</span>
          </div>
          <div class="turbograb-quality-select"></div>
        `}
      </div>
      <div class="turbograb-popover-footer">
        <button class="turbograb-btn-secondary turbograb-copy-btn">Copy Link</button>
        ${isProtected ? `
          <button class="turbograb-btn-disabled" disabled>Download Unavailable</button>
        ` : `
          <button class="turbograb-btn-primary turbograb-send-btn">Download to Desktop</button>
        `}
      </div>
    `;

    // Populate all dynamic/untrusted text & attributes safely via textContent/setAttribute (no HTML injection)
    const titleEl = popover.querySelector('.turbograb-popover-title');
    if (titleEl) titleEl.textContent = isProtected ? 'Protected Media Stream' : 'Accelerate Video Download';

    const formatEl = popover.querySelector('.turbograb-info-format');
    if (formatEl) formatEl.textContent = String(format || 'Media Stream');

    const qualityEl = popover.querySelector('.turbograb-info-quality');
    if (qualityEl) {
      qualityEl.textContent = resolution || 'Dynamic Auto';
    }

    const urlEl = popover.querySelector('.turbograb-info-url');
    if (urlEl) {
      urlEl.textContent = String(streamUrl || '');
      urlEl.setAttribute('title', String(streamUrl || ''));
    }

    chipWrapper.appendChild(chipBtn);
    chipWrapper.appendChild(popover);
    refreshChipQualities(chipWrapper, mediaEl, streamUrl, format, resolution, isProtected);

    let customPos = null; // { left, top } in viewport coordinates once dragged by user
    let isDragging = false;
    let justDragged = false;

    function clampPosition(left, top) {
      const chipWidth = chipBtn.offsetWidth || 160;
      const chipHeight = chipBtn.offsetHeight || 34;
      const maxLeft = Math.max(8, window.innerWidth - chipWidth - 8);
      const maxTop = Math.max(8, window.innerHeight - chipHeight - 8);
      return {
        left: Math.min(Math.max(8, left), maxLeft),
        top: Math.min(Math.max(8, top), maxTop)
      };
    }

    function updatePopoverPlacement() {
      if (popover.classList.contains('hidden')) return;
      const chipRect = chipBtn.getBoundingClientRect();
      const popWidth = 320;
      const popHeight = popover.offsetHeight || 340;

      // Flip horizontally if there is not enough room to the left
      if (chipRect.right < popWidth + 12) {
        popover.style.left = '0px';
        popover.style.right = 'auto';
      } else {
        popover.style.left = 'auto';
        popover.style.right = '0px';
      }

      // Flip vertically if near the bottom of the viewport
      if (window.innerHeight - chipRect.bottom < popHeight + 16 && chipRect.top > popHeight + 16) {
        popover.style.top = 'auto';
        popover.style.bottom = '42px';
      } else {
        popover.style.top = '36px';
        popover.style.bottom = 'auto';
      }
    }

    function updatePosition() {
      if (!chipWrapper.isConnected) {
        cleanupChipListeners();
        if (pageChip === chipWrapper) {
          pageChip = null;
          pageAnchorEl = null;
        }
        return;
      }

      let anchor = pageAnchorEl;
      if (!anchor || !anchor.isConnected || anchor === document.body || anchor === document.documentElement) {
        const liveVideo = Array.from(document.querySelectorAll('video'))
          .filter((v) => v.isConnected && v.clientWidth > 0 && v.clientHeight > 0)
          .sort((a, b) => (b.clientWidth * b.clientHeight) - (a.clientWidth * a.clientHeight))[0];
        if (liveVideo) {
          anchor = liveVideo;
          pageAnchorEl = liveVideo;
        }
      }

      chipWrapper.style.display = 'block';
      let target;
      if (customPos) {
        target = clampPosition(customPos.left, customPos.top);
      } else if (anchor && anchor.isConnected && anchor !== document.body && anchor !== document.documentElement) {
        const rect = anchor.getBoundingClientRect();
        if (rect.width === 0 || rect.height === 0 || rect.bottom < 0 || rect.top > window.innerHeight) {
          target = clampPosition(window.innerWidth - (chipBtn.offsetWidth || 160) - 18, 18);
        } else {
          target = clampPosition(rect.right - (chipBtn.offsetWidth || 160) - 14, rect.top + 14);
        }
      } else {
        target = clampPosition(window.innerWidth - (chipBtn.offsetWidth || 160) - 18, 18);
      }

      chipWrapper.style.left = `${target.left}px`;
      chipWrapper.style.top = `${target.top}px`;
      updatePopoverPlacement();
    }

    function onDocumentClick(e) {
      if (popover.classList.contains('hidden')) return;
      if (!chipWrapper.contains(e.target)) {
        popover.classList.add('hidden');
      }
    }

    function onDocumentKeyDown(e) {
      if (e.key === 'Escape' && !popover.classList.contains('hidden')) {
        popover.classList.add('hidden');
      }
    }

    function cleanupChipListeners() {
      window.removeEventListener('scroll', updatePosition);
      window.removeEventListener('resize', updatePosition);
      document.removeEventListener('fullscreenchange', updatePosition);
      document.removeEventListener('click', onDocumentClick, true);
      document.removeEventListener('keydown', onDocumentKeyDown, true);
    }

    // Load user's saved position if previously dragged
    try {
      if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
        chrome.storage.local.get(['turbograbChipPos'], (res) => {
          if (!chrome.runtime.lastError && res && res.turbograbChipPos &&
              typeof res.turbograbChipPos.left === 'number' &&
              typeof res.turbograbChipPos.top === 'number') {
            customPos = res.turbograbChipPos;
            updatePosition();
          }
        });
      }
    } catch (_) {}

    function attachDragHandle(handleEl, ignoreSelector) {
      handleEl.addEventListener('mousedown', (e) => {
        if (e.button !== 0) return;
        if (ignoreSelector && e.target && e.target.closest(ignoreSelector)) return;

        const startX = e.clientX;
        const startY = e.clientY;
        const wrapperRect = chipWrapper.getBoundingClientRect();
        const originLeft = wrapperRect.left;
        const originTop = wrapperRect.top;
        let moved = false;

        const onMouseMove = (moveEvent) => {
          const dx = moveEvent.clientX - startX;
          const dy = moveEvent.clientY - startY;
          if (!moved && Math.hypot(dx, dy) < 4) return;
          if (!moved) {
            moved = true;
            isDragging = true;
            chipWrapper.classList.add('turbograb-dragging');
          }
          moveEvent.preventDefault();
          customPos = clampPosition(originLeft + dx, originTop + dy);
          chipWrapper.style.left = `${customPos.left}px`;
          chipWrapper.style.top = `${customPos.top}px`;
          updatePopoverPlacement();
        };

        const onMouseUp = () => {
          window.removeEventListener('mousemove', onMouseMove, true);
          window.removeEventListener('mouseup', onMouseUp, true);
          if (moved) {
            isDragging = false;
            justDragged = true;
            chipWrapper.classList.remove('turbograb-dragging');
            setTimeout(() => { justDragged = false; }, 120);
            try {
              if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local && customPos) {
                chrome.storage.local.set({ turbograbChipPos: customPos });
              }
            } catch (_) {}
          }
        };

        window.addEventListener('mousemove', onMouseMove, true);
        window.addEventListener('mouseup', onMouseUp, true);
      });
    }

    attachDragHandle(chipBtn, null);
    const popoverHeader = popover.querySelector('.turbograb-popover-header');
    if (popoverHeader) {
      attachDragHandle(popoverHeader, '.turbograb-close');
    }

    window.addEventListener('scroll', updatePosition, { passive: true });
    window.addEventListener('resize', updatePosition, { passive: true });
    document.addEventListener('fullscreenchange', updatePosition);
    document.addEventListener('click', onDocumentClick, true);
    document.addEventListener('keydown', onDocumentKeyDown, true);
    updatePosition();

    chipBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (justDragged || isDragging) return;
      popover.classList.toggle('hidden');
      updatePopoverPlacement();
    });

    popover.querySelector('.turbograb-close').addEventListener('click', (e) => {
      e.stopPropagation();
      popover.classList.add('hidden');
    });

    const copyBtn = popover.querySelector('.turbograb-copy-btn');
    if (copyBtn) {
      copyBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        const targetUrl = isYouTubeHost()
          ? window.location.href
          : (chipWrapper.dataset.currentUrl || streamUrl);
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(targetUrl).catch(() => {});
        }
        copyBtn.textContent = 'Copied!';
        setTimeout(() => { copyBtn.textContent = 'Copy Link'; }, 2000);
      });
    }

    const sendBtn = popover.querySelector('.turbograb-send-btn');
    if (sendBtn) {
      sendBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        sendBtn.textContent = 'Downloading...';
        const targetUrl = isYouTubeHost()
          ? window.location.href
          : (chipWrapper.dataset.currentUrl || streamUrl);
        const checkedRadio = popover.querySelector('input[name="turbograb-q"]:checked');
        const selectedQuality = (checkedRadio && checkedRadio.value)
          || chipWrapper.dataset.selectedQuality
          || 'best';
        const selectedHeight = checkedRadio && checkedRadio.dataset.height
          ? Number(checkedRadio.dataset.height)
          : (Number(chipWrapper.dataset.selectedHeight) || 0);
        const isAudioOnly = selectedQuality === 'audio';
        const selectedFormatSelector = (checkedRadio && checkedRadio.dataset.formatSelector)
          || chipWrapper.dataset.selectedFormatSelector
          || (isAudioOnly
            ? 'bestaudio/best'
            : (selectedHeight > 0 ? `bestvideo[height<=${selectedHeight}]+bestaudio/best[height<=${selectedHeight}]` : ''));
        const cleanTitle = (chipWrapper.dataset.ytTitle || document.title || 'Video Stream')
          .replace(/\s*-\s*YouTube$/i, '')
          .trim() || 'Video Stream';

        safeSendMessage({
          type: 'START_DOWNLOAD',
          payload: {
            url: targetUrl,
            pageUrl: window.location.href,
            referrer: window.location.href,
            title: cleanTitle,
            filename: cleanTitle,
            quality: selectedQuality,
            height: selectedHeight,
            audioOnly: isAudioOnly,
            type: isAudioOnly ? 'audio' : 'video',
            formatSelector: selectedFormatSelector,
            formats: Array.isArray(chipWrapper.__tgFormats) ? chipWrapper.__tgFormats : undefined,
            maxQualityLabel: chipWrapper.__tgMaxQualityLabel || undefined,
            is_stream: true,
            direct: true
          }
        }, (res) => {
          if (res && res.success) {
            sendBtn.textContent = 'Dispatched to App!';
            sendBtn.style.backgroundColor = '#10B981';
            setTimeout(() => {
              popover.classList.add('hidden');
              sendBtn.textContent = 'Download to Desktop';
              sendBtn.style.backgroundColor = '';
            }, 1500);
          } else if (res && res.needsRefresh) {
            sendBtn.textContent = 'Please Refresh Tab';
            sendBtn.style.backgroundColor = '#F59E0B';
            setTimeout(() => {
              sendBtn.textContent = 'Download to Desktop';
              sendBtn.style.backgroundColor = '';
            }, 3000);
          } else {
            sendBtn.textContent = 'App Offline';
            sendBtn.style.backgroundColor = '#EF4444';
            setTimeout(() => {
              sendBtn.textContent = 'Download to Desktop';
              sendBtn.style.backgroundColor = '';
            }, 2000);
          }
        });
      });
    }

    document.body.appendChild(chipWrapper);
    pageChip = chipWrapper;
  }

  function handleYouTubeRouteState() {
    if (!isYouTubeHost()) return;
    const currentHref = window.location.href;
    const currentVid = getYouTubeVideoId(currentHref);
    const routeChanged = currentHref !== lastObservedHref || currentVid !== lastObservedYouTubeVideoId;

    if (routeChanged) {
      lastObservedHref = currentHref;
      lastObservedYouTubeVideoId = currentVid;
      SNIFFED_URLS.clear();
    }

    if (!isYouTubeVideoPage()) {
      if (pageChip && pageChip.isConnected) {
        pageChip.remove();
      }
      pageChip = null;
      pageAnchorEl = null;
      return;
    }

    if (routeChanged && currentVid) {
      requestMainWorldYouTubeQualities(currentVid);
    }
  }

  function scanMediaPlayers() {
    handleYouTubeRouteState();

    if (isYouTubeHost()) {
      if (isYouTubeVideoPage()) {
        const vid = document.querySelector('video') || document.getElementById('movie_player') || document.body;
        if (vid) {
          reportMedia(window.location.href, vid, 'YouTube Video');
        }
      }
      return;
    }

    const mediaElements = document.querySelectorAll('video, audio');
    mediaElements.forEach((el) => {
      const src = el.currentSrc || el.src;
      if (src && isMediaUrl(src)) {
        reportMedia(src, el);
      }

      const sources = el.querySelectorAll('source');
      sources.forEach((s) => {
        const sSrc = s.src || s.getAttribute('src');
        if (sSrc && isMediaUrl(sSrc)) {
          reportMedia(sSrc, el);
        }
      });
    });

    if (window.performance && typeof window.performance.getEntriesByType === 'function') {
      const entries = window.performance.getEntriesByType('resource');
      for (let i = 0; i < entries.length; i++) {
        const entryName = entries[i].name;
        if (entryName.includes('.m3u8') || entryName.includes('.mpd')) {
          reportMedia(entryName, null, entryName.includes('.m3u8') ? 'HLS (.m3u8)' : 'DASH (.mpd)');
        }
      }
    }
  }

  let scanDebounceTimer = null;
  function scheduleScanMediaPlayers() {
    if (scanDebounceTimer) return;
    scanDebounceTimer = setTimeout(() => {
      scanDebounceTimer = null;
      scanMediaPlayers();
    }, 250);
  }

  const observer = new MutationObserver(() => {
    scheduleScanMediaPlayers();
  });

  observer.observe(document.documentElement, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['src', 'currentSrc']
  });

  function onSpaNavigate() {
    SNIFFED_URLS.clear();
    lastObservedHref = window.location.href;
    lastObservedYouTubeVideoId = isYouTubeHost() ? getYouTubeVideoId() : '';
    if (isYouTubeVideoPage() && lastObservedYouTubeVideoId) {
      requestMainWorldYouTubeQualities(lastObservedYouTubeVideoId);
    }
    scanMediaPlayers();
  }

  window.addEventListener('yt-navigate-finish', onSpaNavigate);
  window.addEventListener('yt-page-data-updated', onSpaNavigate);
  window.addEventListener('popstate', onSpaNavigate);

  if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.onMessage) {
    chrome.runtime.onMessage.addListener((request) => {
      if (request.type === 'NETWORK_MEDIA_DETECTED' && request.media) {
        if (!IS_TOP_FRAME) return;
        const media = request.media;
        if (isYouTubeHost() || (media.url && media.url.toLowerCase().includes('googlevideo.com/videoplayback'))) {
          return;
        }
        const videoEl = document.querySelector('video') || document.body;
        reportMedia(media.url, videoEl, media.format);
      }
    });
  }

  scanMediaPlayers();
  setInterval(scanMediaPlayers, 3000);

})();
