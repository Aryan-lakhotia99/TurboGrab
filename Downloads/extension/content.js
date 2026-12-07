/* global chrome */
// TurboGrab Content Script: Media Player Sniffer & Genesis Grab-Chip

(function() {
  'use strict';

  const SNIFFED_URLS = new Set();
  const ACTIVE_CHIPS = new WeakMap();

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

  function buildFallbackFormats(mediaEl) {
    // Never guess or promise resolutions higher than what is genuinely observed on the player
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
      const list = available.map((h) => {
        let badge = `${h}p`;
        let label = `${h}p`;
        let tierClass = '';
        if (h >= 2160) { badge = '4K'; label = `4K Ultra HD (${h}p)`; tierClass = 'q-4k'; }
        else if (h >= 1440) { badge = '2K'; label = `2K Quad HD (${h}p)`; tierClass = 'q-2k'; }
        else if (h >= 1080) { badge = `${h}p`; label = `Full HD ${h}p`; tierClass = 'q-hd'; }
        else if (h >= 720) { badge = `${h}p`; label = `HD ${h}p`; tierClass = 'q-hd'; }
        else if (h >= 480) { badge = `${h}p`; label = `Standard ${h}p`; }
        else if (h >= 360) { badge = `${h}p`; label = `Fast ${h}p`; }
        else { badge = `${h}p`; label = `Low ${h}p`; }
        return { value: `${h}p`, height: h, badge, label, tierClass, isAudio: false };
      });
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

  function renderChipQualityOptions(popover, formats) {
    const container = popover.querySelector('.turbograb-quality-select');
    if (!container) return;
    container.textContent = '';

    const list = Array.isArray(formats) && formats.length > 0 ? formats : [];
    list.forEach((fmt, idx) => {
      const labelEl = document.createElement('label');
      labelEl.className = idx === 0 ? 'turbograb-quality-item selected' : 'turbograb-quality-item';

      const radio = document.createElement('input');
      radio.type = 'radio';
      radio.name = 'turbograb-q';
      radio.value = fmt.value;
      if (idx === 0) radio.checked = true;

      radio.addEventListener('change', () => {
        container.querySelectorAll('.turbograb-quality-item').forEach((item) => item.classList.remove('selected'));
        labelEl.classList.add('selected');
      });

      const badge = document.createElement('span');
      badge.className = fmt.tierClass ? `q-badge ${fmt.tierClass}` : 'q-badge';
      badge.textContent = fmt.badge || fmt.value;

      const textNode = document.createTextNode(` ${fmt.label || fmt.value}`);

      labelEl.appendChild(radio);
      labelEl.appendChild(badge);
      labelEl.appendChild(textNode);
      container.appendChild(labelEl);
    });
  }

  function refreshChipQualities(chipWrapper, mediaEl, targetUrl, format, resolution, isProtected) {
    if (!chipWrapper || isProtected) return;
    const popover = chipWrapper.querySelector('.turbograb-popover');
    const badgeEl = chipWrapper.querySelector('.turbograb-badge');
    const qualityEl = popover ? popover.querySelector('.turbograb-info-quality') : null;

    const fallback = buildFallbackFormats(mediaEl);
    if (popover) renderChipQualityOptions(popover, fallback.formats);
    if (badgeEl) {
      badgeEl.textContent = fallback.maxQualityLabel || format;
    }
    if (qualityEl) {
      qualityEl.textContent = fallback.maxHeight > 0
        ? `Detecting... (observed ${fallback.maxHeight}p)`
        : (resolution || 'Detecting...');
    }

    safeSendMessage({ type: 'PROBE_FORMATS', url: targetUrl, referrer: window.location.href }, (res) => {
      if (!res || !res.success || chipWrapper.dataset.currentUrl !== targetUrl) {
        if (qualityEl && fallback.maxHeight > 0 && chipWrapper.dataset.currentUrl === targetUrl) {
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
        if (popover) renderChipQualityOptions(popover, res.formats);
        if (badgeEl && res.maxQualityLabel) {
          badgeEl.textContent = res.maxQualityLabel;
        }
        if (qualityEl) {
          qualityEl.textContent = res.isAudioOnly
            ? 'Audio Track Only'
            : res.maxHeight > 0
              ? `Max: ${res.maxQualityLabel} (${res.maxHeight}p)`
              : (res.maxQualityLabel || resolution || 'Available');
        }
      } else if (qualityEl) {
        qualityEl.textContent = resolution || 'Source Quality';
      }
    });
  }

  function reportMedia(url, mediaEl, customFormat) {
    const effectiveUrl = getEffectiveUrl(url);
    if (!effectiveUrl || SNIFFED_URLS.has(effectiveUrl)) return;
    SNIFFED_URLS.add(effectiveUrl);

    const isProtected = isDrmProtected(mediaEl);
    const format = customFormat || detectFormat(url);
    const title = document.title || 'Extracted Media Stream';
    const resolution = mediaEl && mediaEl.videoWidth ? `${mediaEl.videoWidth}x${mediaEl.videoHeight}` : 'Dynamic Auto';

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

    if (mediaEl && !ACTIVE_CHIPS.has(mediaEl)) {
      attachGrabChip(mediaEl, effectiveUrl, format, resolution, isProtected);
    } else if (mediaEl && ACTIVE_CHIPS.has(mediaEl)) {
      const chip = ACTIVE_CHIPS.get(mediaEl);
      if (chip && chip.dataset.currentUrl !== effectiveUrl) {
        chip.dataset.currentUrl = effectiveUrl;
        const infoUrl = chip.querySelector('.turbograb-info-url');
        if (infoUrl) {
          infoUrl.innerText = effectiveUrl;
          infoUrl.title = effectiveUrl;
        }
        refreshChipQualities(chip, mediaEl, effectiveUrl, format, resolution, isProtected);
      }
    }
  }

  function attachGrabChip(mediaEl, streamUrl, format, resolution, isProtected) {
    if (ACTIVE_CHIPS.has(mediaEl)) return;

    const chipWrapper = document.createElement('div');
    chipWrapper.className = 'turbograb-chip-container';
    chipWrapper.dataset.currentUrl = streamUrl;

    const chipBtn = document.createElement('button');
    chipBtn.className = `turbograb-grab-chip ${isProtected ? 'turbograb-chip-protected' : ''}`;
    chipBtn.title = 'Click to open TurboGrab • Drag to move anywhere';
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
      <span class="turbograb-badge"></span>
    `;
    const badgeEl = chipBtn.querySelector('.turbograb-badge');
    if (badgeEl) {
      if (isProtected) badgeEl.classList.add('badge-protected');
      badgeEl.textContent = isProtected ? 'PROTECTED' : format;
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
      if (!mediaEl.isConnected) {
        cleanupChipListeners();
        if (chipWrapper.parentNode) chipWrapper.remove();
        return;
      }
      const rect = mediaEl.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0 || (!customPos && (rect.bottom < 0 || rect.top > window.innerHeight))) {
        chipWrapper.style.display = 'none';
        return;
      }
      chipWrapper.style.display = 'block';

      const target = customPos
        ? clampPosition(customPos.left, customPos.top)
        : clampPosition(rect.right - (chipBtn.offsetWidth || 160) - 14, rect.top + 14);

      chipWrapper.style.left = `${target.left}px`;
      chipWrapper.style.top = `${target.top}px`;
      updatePopoverPlacement();
    }

    function cleanupChipListeners() {
      window.removeEventListener('scroll', updatePosition);
      window.removeEventListener('resize', updatePosition);
      document.removeEventListener('fullscreenchange', updatePosition);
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

    popover.querySelectorAll('input[name="turbograb-q"]').forEach((radio) => {
      radio.addEventListener('change', () => {
        popover.querySelectorAll('.turbograb-quality-item').forEach(item => item.classList.remove('selected'));
        if (radio.parentElement) radio.parentElement.classList.add('selected');
      });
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
        const selectedQuality = checkedRadio ? checkedRadio.value : '1080p';

        safeSendMessage({
          type: 'START_DOWNLOAD',
          payload: {
            url: targetUrl,
            pageUrl: window.location.href,
            referrer: window.location.href,
            filename: document.title || 'Video Stream',
            quality: selectedQuality,
            is_stream: true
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
    ACTIVE_CHIPS.set(mediaEl, chipWrapper);
  }

  function scanMediaPlayers() {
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

    if (isYouTubeVideoPage()) {
      const vid = document.querySelector('video');
      if (vid) {
        reportMedia(window.location.href, vid, 'YouTube Video');
      }
    }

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

  window.addEventListener('yt-navigate-finish', () => {
    SNIFFED_URLS.clear();
    scanMediaPlayers();
  });

  window.addEventListener('popstate', () => {
    SNIFFED_URLS.clear();
    scanMediaPlayers();
  });

  if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.onMessage) {
    chrome.runtime.onMessage.addListener((request) => {
      if (request.type === 'NETWORK_MEDIA_DETECTED' && request.media) {
        const media = request.media;
        if (isYouTubeHost() || (media.url && media.url.toLowerCase().includes('googlevideo.com/videoplayback'))) {
          return;
        }
        // Upgrade blob/page-URL chips or lower-priority sub-playlist chips with master stream URLs,
        // without ever overwriting a master .m3u8 with an audio-only child .m3u8
        document.querySelectorAll('.turbograb-chip-container').forEach(chip => {
          const cur = chip.dataset.currentUrl || '';
          const shouldUpgrade =
            !cur ||
            cur.startsWith('blob:') ||
            cur === window.location.href ||
            (media.url.toLowerCase().includes('.m3u8') && scoreHlsUrlPriority(media.url) > scoreHlsUrlPriority(cur));
          if (shouldUpgrade && cur !== media.url) {
            chip.dataset.currentUrl = media.url;
            const infoUrl = chip.querySelector('.turbograb-info-url');
            if (infoUrl) {
              infoUrl.textContent = media.url;
              infoUrl.title = media.url;
            }
            const videoNode = document.querySelector('video');
            refreshChipQualities(chip, videoNode, media.url, media.format || detectFormat(media.url), media.resolution || '', false);
          }
        });
        const videoEl = document.querySelector('video') || document.querySelector('iframe') || document.body;
        reportMedia(media.url, videoEl, media.format);
      }
    });
  }

  scanMediaPlayers();
  setInterval(scanMediaPlayers, 3000);

})();
