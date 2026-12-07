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

  function setOnline(info) {
    connectionStatus.className = 'status-pill online';
    statusText.textContent = 'Connected';
    if (engineInfo && info) {
      const ver = info.version || '1.0.0';
      const port = info.port || 48123;
      engineInfo.textContent = `v${ver} • Port: ${port}`;
    }
  }

  function setOffline(info) {
    connectionStatus.className = 'status-pill offline';
    statusText.textContent = 'Disconnected';
    if (engineInfo) {
      const port = (info && info.port) || 48123;
      engineInfo.textContent = `Port: ${port}`;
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

  function createQualityPill(label, quality, extraClass, titleText) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = extraClass ? `q-pill ${extraClass}` : 'q-pill';
    btn.dataset.quality = quality;
    btn.title = titleText;
    btn.textContent = label;
    return btn;
  }

  function renderStreams(streams) {
    streamCount.textContent = String(streams.length);
    streamsList.textContent = '';

    if (streams.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'empty-state';
      empty.textContent = 'No media streams detected on active tab.';
      streamsList.appendChild(empty);
      return;
    }

    streams.forEach((s) => {
      const item = document.createElement('div');
      item.className = 'stream-item';

      const infoDiv = document.createElement('div');
      infoDiv.className = 'stream-info';

      const nameSpan = document.createElement('span');
      nameSpan.className = 'stream-name';
      const displayName = s.title || s.url || 'Media Stream';
      nameSpan.title = s.url || displayName;
      nameSpan.textContent = displayName;

      const metaSpan = document.createElement('span');
      metaSpan.className = 'stream-meta';

      const formatSpan = document.createElement('span');
      formatSpan.textContent = s.format || 'Stream';

      const sepSpan = document.createElement('span');
      sepSpan.textContent = '•';

      const resSpan = document.createElement('span');
      resSpan.textContent = s.maxQualityLabel ? `Max: ${s.maxQualityLabel}` : (s.resolution || 'Stream');

      metaSpan.appendChild(formatSpan);
      metaSpan.appendChild(sepSpan);
      metaSpan.appendChild(resSpan);
      infoDiv.appendChild(nameSpan);
      infoDiv.appendChild(metaSpan);

      const qualitiesDiv = document.createElement('div');
      qualitiesDiv.className = 'stream-qualities';

      function getTierPillClass(fmt) {
        if (fmt.isAudio || fmt.value === 'audio') return 'q-audio-pill';
        if (fmt.height >= 2160) return 'q-4k';
        if (fmt.height >= 1440) return 'q-2k';
        if (fmt.height >= 720) return 'q-1080';
        if (fmt.height >= 480) return 'q-480';
        return 'q-360';
      }

      function populateStreamPills(formatsList) {
        qualitiesDiv.textContent = '';
        const list = Array.isArray(formatsList) && formatsList.length > 0
          ? formatsList
          : [
              { value: 'best', badge: 'Best', label: 'Best Available Quality', height: 0, isAudio: false },
              { value: 'audio', badge: 'MP3', label: 'Audio Track (.mp3)', height: 0, isAudio: true }
            ];

        list.forEach((fmt) => {
          const pill = createQualityPill(
            fmt.badge || fmt.value,
            fmt.value,
            getTierPillClass(fmt),
            `Download ${fmt.label || fmt.value}`
          );
          pill.addEventListener('click', () => {
            const qual = pill.dataset.quality;
            const origText = pill.textContent;
            pill.textContent = '...';
            pill.style.opacity = '0.7';
            pill.disabled = true;

            chrome.runtime.sendMessage({
              type: 'START_DOWNLOAD',
              payload: {
                url: s.url,
                filename: s.title || '',
                referrer: s.pageUrl || '',
                quality: qual,
                is_stream: true
              }
            }, (resp) => {
              pill.disabled = false;
              pill.style.opacity = '1';
              const ok = !chrome.runtime.lastError && resp && resp.success;
              if (ok) {
                pill.textContent = '✓';
                pill.style.backgroundColor = '#10B981';
                pill.style.color = '#FFFFFF';
                showBanner(`Stream sent to TurboGrab (${origText})`, 'success');
                setOnline();
              } else {
                pill.textContent = '✕';
                pill.style.backgroundColor = '#EF4444';
                pill.style.color = '#FFFFFF';
                const errMsg = (resp && resp.error) || 'TurboGrab Desktop is offline on 127.0.0.1:48123';
                showBanner(errMsg, 'error');
                if (!resp || !resp.isConnected) setOffline();
              }
              setTimeout(() => {
                pill.textContent = origText;
                pill.style.backgroundColor = '';
                pill.style.color = '';
              }, 2500);
            });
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
              if (probeRes.isAudioOnly) formatSpan.textContent = 'Audio Only (.m3u8)';
              if (probeRes.maxQualityLabel) resSpan.textContent = `Max: ${probeRes.maxQualityLabel}`;
              populateStreamPills(probeRes.formats);
            }
          });
        }
      }

      item.appendChild(infoDiv);
      item.appendChild(qualitiesDiv);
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
            opt.textContent = fmt.label || fmt.badge || fmt.value;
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

    const selectedQual = manualQuality ? manualQuality.value : '1080p';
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
        showBanner(`Dispatched to TurboGrab (${selectedQual.toUpperCase()})!`, 'success');
      } else {
        const errMsg = (resp && resp.error) || 'Desktop Host is offline! Ensure TurboGrab is running on 127.0.0.1:48123.';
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
        showBanner('Connected to TurboGrab Desktop!', 'success');
      } else {
        setOffline(res.bridgeInfo || { port: res.port });
        showBanner('Desktop Host is offline on 127.0.0.1:48123.', 'error');
      }
    });
  });

  refreshStatus();
});
