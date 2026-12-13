/* global chrome */
// TurboGrab Popup Controller

document.addEventListener('DOMContentLoaded', () => {
  const connectionStatus = document.getElementById('connectionStatus');
  const statusText = document.getElementById('statusText');
  const engineInfo = document.getElementById('engineInfo');
  const statusBanner = document.getElementById('statusBanner');
  const bannerText = document.getElementById('bannerText');
  const bannerClose = document.getElementById('bannerClose');
  const autoInterceptToggle = document.getElementById('autoInterceptToggle');
  const manualUrl = document.getElementById('manualUrl');
  const manualQuality = document.getElementById('manualQuality');
  const sendManualBtn = document.getElementById('sendManualBtn');
  const streamCount = document.getElementById('streamCount');
  const streamsList = document.getElementById('streamsList');
  const reconnectBtn = document.getElementById('reconnectBtn');
  const pageProbeSection = document.getElementById('pageProbeSection');
  const probeMaxBadge = document.getElementById('probeMaxBadge');
  const probeBody = document.getElementById('probeBody');

  let bannerTimer = null;
  let activeTabInfo = null;

  function isSupportedVideoPageUrl(rawUrl) {
    if (!rawUrl || typeof rawUrl !== 'string') return false;
    try {
      const u = new URL(rawUrl);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
      const host = u.hostname.toLowerCase();
      const p = u.pathname.toLowerCase();
      if (host === 'youtu.be') return p.length > 1;
      if (host === 'youtube.com' || host.endsWith('.youtube.com')) {
        return p.startsWith('/watch') || p.startsWith('/shorts/') || p.startsWith('/live/') || p.startsWith('/embed/');
      }
      return (
        host.includes('vimeo.com') ||
        host.includes('twitch.tv') ||
        host.includes('dailymotion.com') ||
        host.includes('tiktok.com') ||
        host.includes('instagram.com') ||
        host.includes('twitter.com') ||
        host.includes('x.com') ||
        host.includes('reddit.com') ||
        host.includes('facebook.com') ||
        host.includes('bilibili.com') ||
        host.includes('kick.com') ||
        host.includes('rumble.com') ||
        host.includes('soundcloud.com')
      );
    } catch (_) {
      return false;
    }
  }

  function formatDurationClock(seconds) {
    const s = Math.round(Number(seconds) || 0);
    if (!Number.isFinite(s) || s <= 0) return '';
    const hrs = Math.floor(s / 3600);
    const mins = Math.floor((s % 3600) / 60);
    const secs = s % 60;
    if (hrs > 0) return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
    return `${mins}:${String(secs).padStart(2, '0')}`;
  }

  function showBanner(message, kind = 'info') {
    if (!statusBanner || !bannerText) return;
    if (bannerTimer) {
      clearTimeout(bannerTimer);
      bannerTimer = null;
    }
    bannerText.textContent = message;
    statusBanner.className = `status-banner ${kind}`;
    bannerTimer = setTimeout(() => {
      statusBanner.classList.add('hidden');
    }, 4000);
  }

  if (bannerClose) {
    bannerClose.addEventListener('click', () => {
      statusBanner.classList.add('hidden');
    });
  }

  function formatEstimatedSize(bytes) {
    const n = Number(bytes);
    if (!Number.isFinite(n) || n <= 0) return '';
    const units = ['B', 'KB', 'MB', 'GB'];
    const i = Math.min(units.length - 1, Math.floor(Math.log(n) / Math.log(1024)));
    return `${(n / Math.pow(1024, i)).toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
  }

  function setOnline(info) {
    connectionStatus.className = 'status-pill online';
    statusText.textContent = 'Connected';
    if (engineInfo) {
      const port = (info && info.port) || 48123;
      engineInfo.textContent = `127.0.0.1:${port}`;
    }
  }

  function setOffline(info) {
    connectionStatus.className = 'status-pill offline';
    statusText.textContent = 'Disconnected';
    if (engineInfo) {
      const port = (info && info.port) || 48123;
      engineInfo.textContent = `127.0.0.1:${port}`;
    }
  }

  function showProbeLoading() {
    if (!pageProbeSection || !probeBody) return;
    pageProbeSection.classList.remove('hidden');
    if (probeMaxBadge) probeMaxBadge.textContent = '...';
    probeBody.textContent = '';

    const wrap = document.createElement('div');
    wrap.className = 'probe-loading';

    const row = document.createElement('div');
    row.className = 'probe-loading-row';
    const spinner = document.createElement('span');
    spinner.className = 'probe-spinner';
    const msg = document.createElement('span');
    msg.textContent = 'Probing available video qualities...';
    row.appendChild(spinner);
    row.appendChild(msg);

    const sk1 = document.createElement('div');
    sk1.className = 'probe-skeleton';
    const sk2 = document.createElement('div');
    sk2.className = 'probe-skeleton';

    wrap.appendChild(row);
    wrap.appendChild(sk1);
    wrap.appendChild(sk2);
    probeBody.appendChild(wrap);
  }

  function showProbeOffline() {
    if (!pageProbeSection || !probeBody) return;
    pageProbeSection.classList.remove('hidden');
    if (probeMaxBadge) probeMaxBadge.textContent = 'OFFLINE';
    probeBody.textContent = '';

    const notice = document.createElement('div');
    notice.className = 'probe-offline-notice';
    notice.textContent = 'TurboGrab desktop app is offline — launch it to fetch qualities & download';
    probeBody.appendChild(notice);
  }

  function startDirectQualityDownload({ url, title, referrer, fmt, formats, maxQualityLabel, triggerBtn }) {
    const origText = triggerBtn.textContent;
    triggerBtn.textContent = 'Starting...';
    triggerBtn.disabled = true;

    const qualLabel = fmt.label || fmt.badge || fmt.value;
    const isAudio = Boolean(fmt.isAudio || fmt.type === 'audio' || fmt.value === 'audio');

    chrome.runtime.sendMessage({
      type: 'START_DOWNLOAD',
      payload: {
        url,
        title: title || '',
        filename: title || '',
        referrer: referrer || url,
        quality: fmt.value || 'best',
        height: Number(fmt.height) || 0,
        audioOnly: isAudio,
        type: isAudio ? 'audio' : 'video',
        formatSelector: fmt.formatSelector || '',
        formats: Array.isArray(formats) ? formats : undefined,
        maxQualityLabel: maxQualityLabel || undefined,
        is_stream: true,
        direct: true
      }
    }, (resp) => {
      triggerBtn.disabled = false;
      const ok = !chrome.runtime.lastError && resp && resp.success;
      if (ok) {
        triggerBtn.textContent = 'Queued';
        triggerBtn.classList.add('queued');
        showBanner(`Downloading ${qualLabel} in TurboGrab...`, 'success');
        setOnline();
      } else {
        triggerBtn.textContent = 'Retry';
        const errMsg = (resp && resp.error) || 'TurboGrab desktop app is offline — launch it to fetch qualities & download';
        showBanner(errMsg, 'error');
        if (!resp || !resp.isConnected) setOffline();
      }
      setTimeout(() => {
        triggerBtn.classList.remove('queued');
        triggerBtn.textContent = origText;
      }, 2200);
    });
  }

  function renderProbeResult(tabUrl, tabTitle, probeRes) {
    if (!pageProbeSection || !probeBody) return;
    const formats = Array.isArray(probeRes && probeRes.formats) ? probeRes.formats : [];
    if (formats.length === 0) {
      pageProbeSection.classList.add('hidden');
      return;
    }

    pageProbeSection.classList.remove('hidden');
    const cleanTitle = (probeRes.title || tabTitle || tabUrl || 'Video Stream')
      .replace(/\s*-\s*YouTube$/i, '')
      .trim() || 'Video Stream';

    const topVideoFmt = formats.find((f) => !f.isAudio);
    if (probeMaxBadge) {
      probeMaxBadge.textContent = probeRes.maxQualityLabel || (topVideoFmt ? topVideoFmt.badge : 'AUDIO');
    }

    probeBody.textContent = '';

    const header = document.createElement('div');
    header.className = 'probe-video-header';

    const titleEl = document.createElement('span');
    titleEl.className = 'probe-video-title';
    titleEl.title = cleanTitle;
    titleEl.textContent = cleanTitle;
    header.appendChild(titleEl);

    const durText = formatDurationClock(probeRes.duration);
    if (durText) {
      const durEl = document.createElement('span');
      durEl.className = 'probe-duration';
      durEl.textContent = durText;
      header.appendChild(durEl);
    }

    const listEl = document.createElement('div');
    listEl.className = 'probe-quality-list';

    formats.forEach((fmt, idx) => {
      const row = document.createElement('div');
      row.className = 'probe-quality-row';

      const left = document.createElement('div');
      left.className = 'probe-quality-left';

      const qLabel = document.createElement('span');
      qLabel.className = fmt.isAudio ? 'probe-q-label audio' : 'probe-q-label';
      qLabel.textContent = fmt.label || fmt.badge || fmt.value;
      left.appendChild(qLabel);

      if ((fmt.isMax || idx === 0) && !fmt.isAudio) {
        const maxTag = document.createElement('span');
        maxTag.className = 'probe-max-tag';
        maxTag.textContent = 'BEST';
        left.appendChild(maxTag);
      }

      const sizeText = fmt.sizeLabel || formatEstimatedSize(fmt.sizeBytes);
      const fpsText = !fmt.isAudio && Number(fmt.fps) >= 50 ? `${Math.round(fmt.fps)}fps` : '';
      const metaParts = [fpsText, sizeText].filter(Boolean);
      if (metaParts.length > 0) {
        const metaEl = document.createElement('span');
        metaEl.className = 'probe-q-meta';
        metaEl.textContent = metaParts.join(' · ');
        left.appendChild(metaEl);
      }

      const dlBtn = document.createElement('button');
      dlBtn.type = 'button';
      dlBtn.className = fmt.isAudio ? 'probe-dl-btn audio' : 'probe-dl-btn';
      dlBtn.textContent = 'Download';
      dlBtn.addEventListener('click', () => {
        startDirectQualityDownload({
          url: tabUrl,
          title: cleanTitle,
          referrer: tabUrl,
          fmt,
          formats,
          maxQualityLabel: probeRes.maxQualityLabel || (topVideoFmt ? topVideoFmt.label || topVideoFmt.badge : ''),
          triggerBtn: dlBtn
        });
      });

      row.appendChild(left);
      row.appendChild(dlBtn);
      listEl.appendChild(row);
    });

    probeBody.appendChild(header);
    probeBody.appendChild(listEl);
  }

  function triggerAutoProbe(tab) {
    if (!tab || !tab.url || !isSupportedVideoPageUrl(tab.url)) {
      if (pageProbeSection) pageProbeSection.classList.add('hidden');
      return;
    }

    showProbeLoading();
    chrome.runtime.sendMessage({
      type: 'PROBE_FORMATS',
      url: tab.url,
      referrer: tab.url,
      tabId: tab.id
    }, (probeRes) => {
      if (chrome.runtime.lastError || !probeRes) {
        setOffline();
        showProbeOffline();
        return;
      }
      if (probeRes.success && Array.isArray(probeRes.formats) && probeRes.formats.length > 0) {
        setOnline();
        renderProbeResult(tab.url, tab.title || '', probeRes);
      } else if (!probeRes.isConnected) {
        setOffline();
        showProbeOffline();
      } else {
        if (pageProbeSection) pageProbeSection.classList.add('hidden');
      }
    });
  }

  function refreshStatus() {
    chrome.runtime.sendMessage({ type: 'GET_STATUS' }, (res) => {
      if (chrome.runtime.lastError || !res) {
        setOffline();
        return;
      }
      if (res.isConnected) {
        setOnline(res.bridgeInfo || { port: res.port });
      } else {
        setOffline(res.bridgeInfo || { port: res.port });
      }
      autoInterceptToggle.checked = !!res.autoIntercept;
    });

    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      if (chrome.runtime.lastError || !tabs || !tabs[0] || !tabs[0].id) {
        return;
      }
      activeTabInfo = tabs[0];
      triggerAutoProbe(activeTabInfo);

      chrome.runtime.sendMessage({ type: 'GET_TAB_MEDIA', tabId: tabs[0].id }, (res) => {
        if (chrome.runtime.lastError || !res) {
          return;
        }
        if (Array.isArray(res.media)) {
          renderStreams(res.media);
        }
      });
    });
  }

  function dispatchStreamDownload(streamItem, qualityOrFmt, triggerBtn) {
    const fmtObj = (qualityOrFmt && typeof qualityOrFmt === 'object')
      ? qualityOrFmt
      : { value: qualityOrFmt || 'best', isAudio: qualityOrFmt === 'audio', type: qualityOrFmt === 'audio' ? 'audio' : 'video' };
    const origText = triggerBtn.textContent;
    triggerBtn.textContent = 'Sending...';
    triggerBtn.disabled = true;

    const qualLabel = fmtObj.label || fmtObj.badge || fmtObj.value || 'best';

    chrome.runtime.sendMessage({
      type: 'START_DOWNLOAD',
      payload: {
        url: streamItem.url,
        title: streamItem.title || '',
        filename: streamItem.title || '',
        referrer: streamItem.pageUrl || '',
        quality: fmtObj.value || 'best',
        height: Number(fmtObj.height) || 0,
        audioOnly: Boolean(fmtObj.isAudio || fmtObj.value === 'audio'),
        type: (fmtObj.isAudio || fmtObj.value === 'audio') ? 'audio' : 'video',
        formatSelector: fmtObj.formatSelector || '',
        is_stream: true,
        direct: true
      }
    }, (resp) => {
      triggerBtn.disabled = false;
      const ok = !chrome.runtime.lastError && resp && resp.success;
      if (ok) {
        triggerBtn.textContent = 'Sent';
        showBanner(`Downloading ${qualLabel} in TurboGrab...`, 'success');
        setOnline();
      } else {
        triggerBtn.textContent = 'Retry';
        const errMsg = (resp && resp.error) || 'TurboGrab desktop app is offline — launch it to fetch qualities & download';
        showBanner(errMsg, 'error');
        if (!resp || !resp.isConnected) setOffline();
      }
      setTimeout(() => {
        triggerBtn.textContent = origText;
      }, 2000);
    });
  }

  function renderStreams(streams) {
    streamCount.textContent = String(streams.length);
    streamsList.textContent = '';

    if (streams.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'empty-state';
      empty.textContent = 'No downloadable streams detected on this tab.';
      streamsList.appendChild(empty);
      return;
    }

    streams.forEach((s) => {
      const item = document.createElement('div');
      item.className = 'stream-item';

      const topRow = document.createElement('div');
      topRow.className = 'stream-top';

      const infoDiv = document.createElement('div');
      infoDiv.className = 'stream-info';

      const nameSpan = document.createElement('span');
      nameSpan.className = 'stream-name';
      const displayName = s.title || s.url || 'Media Stream';
      nameSpan.title = s.url || displayName;
      nameSpan.textContent = displayName;

      const metaSpan = document.createElement('div');
      metaSpan.className = 'stream-meta';

      const formatText = document.createElement('span');
      formatText.textContent = s.format || 'Stream';
      metaSpan.appendChild(formatText);

      const estSize = formatEstimatedSize(s.size || s.contentLength);
      if (estSize) {
        const dot = document.createElement('span');
        dot.textContent = '·';
        const sizeSpan = document.createElement('span');
        sizeSpan.textContent = estSize;
        metaSpan.appendChild(dot);
        metaSpan.appendChild(sizeSpan);
      }

      infoDiv.appendChild(nameSpan);
      infoDiv.appendChild(metaSpan);

      const badge = document.createElement('span');
      badge.className = 'format-badge';
      badge.textContent = s.maxQualityLabel || s.resolution || (s.format ? s.format.toUpperCase() : 'HLS');

      topRow.appendChild(infoDiv);
      topRow.appendChild(badge);

      const actionRow = document.createElement('div');
      actionRow.className = 'stream-actions';

      const qualitiesDiv = document.createElement('div');
      qualitiesDiv.className = 'stream-qualities';

      let selectedFormat = { value: 'best', isAudio: false, type: 'video' };

      const sendBtn = document.createElement('button');
      sendBtn.type = 'button';
      sendBtn.className = 'btn-send';
      sendBtn.textContent = 'Send to TurboGrab';
      sendBtn.addEventListener('click', () => {
        dispatchStreamDownload(s, selectedFormat, sendBtn);
      });

      function populateStreamPills(formatsList) {
        qualitiesDiv.textContent = '';
        const list = Array.isArray(formatsList) && formatsList.length > 0
          ? formatsList
          : [
              { value: 'best', badge: 'Best', label: 'Best Available Quality' },
              { value: 'audio', badge: 'MP3', label: 'Audio Only', isAudio: true }
            ];

        selectedFormat = list[0];

        list.forEach((fmt, idx) => {
          const pill = document.createElement('button');
          pill.type = 'button';
          pill.className = idx === 0 ? 'q-pill selected' : 'q-pill';
          pill.dataset.quality = fmt.value;
          pill.title = fmt.label || fmt.value;
          pill.textContent = fmt.badge || fmt.value;

          pill.addEventListener('click', () => {
            selectedFormat = fmt;
            qualitiesDiv.querySelectorAll('.q-pill').forEach((el) => el.classList.remove('selected'));
            pill.classList.add('selected');
          });
          qualitiesDiv.appendChild(pill);
        });
      }

      if (Array.isArray(s.formats) && s.formats.length > 0) {
        populateStreamPills(s.formats);
      } else {
        populateStreamPills(null);
        const lowerStreamUrl = (s.url || '').toLowerCase();
        if (lowerStreamUrl.includes('youtube.com') || lowerStreamUrl.includes('youtu.be') || lowerStreamUrl.includes('.m3u8')) {
          chrome.runtime.sendMessage({ type: 'PROBE_FORMATS', url: s.url, referrer: s.pageUrl || '', tabId: s.tabId }, (probeRes) => {
            if (!chrome.runtime.lastError && probeRes && probeRes.success && Array.isArray(probeRes.formats) && probeRes.formats.length > 0) {
              if (probeRes.title) nameSpan.textContent = probeRes.title;
              if (probeRes.isAudioOnly) formatText.textContent = 'Audio (.m3u8)';
              if (probeRes.maxQualityLabel) badge.textContent = probeRes.maxQualityLabel;
              populateStreamPills(probeRes.formats);
            }
          });
        }
      }

      actionRow.appendChild(qualitiesDiv);
      actionRow.appendChild(sendBtn);

      item.appendChild(topRow);
      item.appendChild(actionRow);
      streamsList.appendChild(item);
    });
  }

  let manualProbeTimer = null;
  const defaultManualOptionsHtml = manualQuality ? manualQuality.innerHTML : '';

  if (manualUrl && manualQuality) {
    manualUrl.addEventListener('input', () => {
      if (manualProbeTimer) clearTimeout(manualProbeTimer);
      const val = manualUrl.value.trim();
      if (!val || (!val.includes('youtube.com') && !val.includes('youtu.be'))) {
        if (manualQuality.dataset.probedUrl) {
          delete manualQuality.dataset.probedUrl;
          manualQuality.innerHTML = defaultManualOptionsHtml;
        }
        return;
      }
      manualProbeTimer = setTimeout(() => {
        chrome.runtime.sendMessage({ type: 'PROBE_FORMATS', url: val }, (probeRes) => {
          if (chrome.runtime.lastError || !probeRes || !probeRes.success || !Array.isArray(probeRes.formats) || probeRes.formats.length === 0) {
            return;
          }
          if (manualUrl.value.trim() !== val) return;
          manualQuality.dataset.probedUrl = val;
          manualQuality.textContent = '';
          probeRes.formats.forEach((fmt, idx) => {
            const opt = document.createElement('option');
            opt.value = fmt.value;
            opt.textContent = fmt.badge || fmt.label || fmt.value;
            if (idx === 0) opt.selected = true;
            manualQuality.appendChild(opt);
          });
        });
      }, 350);
    });
  }

  autoInterceptToggle.addEventListener('change', () => {
    chrome.runtime.sendMessage({
      type: 'TOGGLE_AUTO_INTERCEPT',
      value: autoInterceptToggle.checked
    }, () => {
      void chrome.runtime.lastError;
    });
  });

  sendManualBtn.addEventListener('click', () => {
    const url = manualUrl.value.trim();
    if (!url) {
      showBanner('Paste an HTTP or HTTPS URL first.', 'info');
      return;
    }
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        showBanner('Only http:// and https:// URLs are supported.', 'error');
        return;
      }
    } catch (_) {
      showBanner('Please enter a valid URL.', 'error');
      return;
    }

    const selectedQual = manualQuality ? manualQuality.value : 'best';
    sendManualBtn.textContent = 'Sending...';
    sendManualBtn.disabled = true;

    let derivedName = 'Manual Download';
    try {
      const parsed = new URL(url);
      derivedName = decodeURIComponent(parsed.pathname.split('/').pop() || '') || parsed.hostname;
    } catch (_) {}

    chrome.runtime.sendMessage({
      type: 'START_DOWNLOAD',
      payload: {
        url,
        filename: derivedName,
        quality: selectedQual,
        is_stream: url.includes('.m3u8') || url.includes('.mpd') || url.includes('youtube.com') || url.includes('youtu.be')
      }
    }, (resp) => {
      sendManualBtn.textContent = 'Grab';
      sendManualBtn.disabled = false;
      if (!chrome.runtime.lastError && resp && resp.success) {
        manualUrl.value = '';
        setOnline();
        showBanner(`Sent to TurboGrab (${selectedQual.toUpperCase()})`, 'success');
      } else {
        const errMsg = (resp && resp.error) || 'Desktop bridge offline on 127.0.0.1:48123.';
        showBanner(errMsg, 'error');
        if (!resp || !resp.isConnected) setOffline();
      }
    });
  });

  reconnectBtn.addEventListener('click', () => {
    statusText.textContent = 'Connecting...';
    chrome.runtime.sendMessage({ type: 'RECONNECT' }, (res) => {
      if (chrome.runtime.lastError || !res) {
        setOffline();
        showBanner('Could not reach extension background worker.', 'error');
        return;
      }
      if (res.isConnected) {
        setOnline(res.bridgeInfo || { port: res.port });
        showBanner('Connected to TurboGrab Desktop', 'success');
        if (activeTabInfo) {
          triggerAutoProbe(activeTabInfo);
        }
      } else {
        setOffline(res.bridgeInfo || { port: res.port });
        if (activeTabInfo && isSupportedVideoPageUrl(activeTabInfo.url)) {
          showProbeOffline();
        }
        showBanner('TurboGrab desktop app is offline — launch it to fetch qualities & download', 'error');
      }
    });
  });

  refreshStatus();
});
