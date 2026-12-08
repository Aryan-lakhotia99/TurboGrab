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

  let bannerTimer = null;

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

  function dispatchStreamDownload(streamItem, quality, triggerBtn) {
    const origText = triggerBtn.textContent;
    triggerBtn.textContent = 'Sending...';
    triggerBtn.disabled = true;

    chrome.runtime.sendMessage({
      type: 'START_DOWNLOAD',
      payload: {
        url: streamItem.url,
        filename: streamItem.title || '',
        referrer: streamItem.pageUrl || '',
        quality: quality || 'best',
        is_stream: true
      }
    }, (resp) => {
      triggerBtn.disabled = false;
      const ok = !chrome.runtime.lastError && resp && resp.success;
      if (ok) {
        triggerBtn.textContent = 'Sent';
        showBanner(`Sent to TurboGrab (${String(quality || 'best').toUpperCase()})`, 'success');
        setOnline();
      } else {
        triggerBtn.textContent = 'Retry';
        const errMsg = (resp && resp.error) || 'Desktop bridge offline on 127.0.0.1:48123';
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

      let selectedQuality = 'best';

      const sendBtn = document.createElement('button');
      sendBtn.type = 'button';
      sendBtn.className = 'btn-send';
      sendBtn.textContent = 'Send to TurboGrab';
      sendBtn.addEventListener('click', () => {
        dispatchStreamDownload(s, selectedQuality, sendBtn);
      });

      function populateStreamPills(formatsList) {
        qualitiesDiv.textContent = '';
        const list = Array.isArray(formatsList) && formatsList.length > 0
          ? formatsList.slice(0, 4)
          : [
              { value: 'best', badge: 'Best', label: 'Best Available Quality' },
              { value: 'audio', badge: 'MP3', label: 'Audio Track Only' }
            ];

        selectedQuality = list[0].value;

        list.forEach((fmt, idx) => {
          const pill = document.createElement('button');
          pill.type = 'button';
          pill.className = idx === 0 ? 'q-pill selected' : 'q-pill';
          pill.dataset.quality = fmt.value;
          pill.title = fmt.label || fmt.value;
          pill.textContent = fmt.badge || fmt.value;

          pill.addEventListener('click', () => {
            selectedQuality = fmt.value;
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
      } else {
        setOffline(res.bridgeInfo || { port: res.port });
        showBanner('Desktop bridge offline on 127.0.0.1:48123.', 'error');
      }
    });
  });

  refreshStatus();
});
