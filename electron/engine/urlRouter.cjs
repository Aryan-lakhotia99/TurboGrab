const fs = require('fs');
const path = require('path');

/**
 * Inspect whether a local JSON file matches tdl export schema (`{ messages: [...] }` or array of messages).
 */
function isTdlExportJsonFile(rawInput) {
  if (typeof rawInput !== 'string') return false;
  const trimmed = rawInput.trim();
  if (!trimmed.toLowerCase().endsWith('.json')) return false;
  if (/^https?:\/\//i.test(trimmed)) return false;

  try {
    if (!fs.existsSync(trimmed) || !fs.statSync(trimmed).isFile()) return false;
    const content = fs.readFileSync(trimmed, 'utf8');
    const parsed = JSON.parse(content);
    if (Array.isArray(parsed)) {
      return parsed.length === 0 || (typeof parsed[0] === 'object' && parsed[0] !== null && ('id' in parsed[0] || 'file' in parsed[0] || 'type' in parsed[0]));
    }
    if (parsed && typeof parsed === 'object' && Array.isArray(parsed.messages)) {
      return true;
    }
  } catch (_) {}
  return false;
}

const TELEGRAM_HOSTS = new Set([
  't.me',
  'www.t.me',
  'telegram.me',
  'www.telegram.me',
  'telegram.dog',
  'www.telegram.dog',
  'web.telegram.org'
]);

function isTelegramHost(hostname) {
  const host = String(hostname || '').toLowerCase();
  if (!host) return false;
  if (TELEGRAM_HOSTS.has(host)) return true;
  return host.endsWith('.t.me') || host.endsWith('.telegram.me') || host.endsWith('.telegram.org');
}

const INVITE_ERROR_MESSAGE =
  "This is an invite link. Join this channel once in your Telegram app first, then click 'Refresh Chats' in the Telegram tab to download from it.";

function parseTelegramInput(rawInput) {
  const original = typeof rawInput === 'string' ? rawInput.trim() : '';
  const empty = {
    isTelegram: false,
    isInvite: false,
    isSinglePost: false,
    isJsonExport: false,
    normalizedUrl: original,
    chat: null,
    topicId: null,
    messageId: null,
    original
  };
  if (!original) return empty;

  if (isTdlExportJsonFile(original)) {
    return {
      ...empty,
      isTelegram: true,
      isJsonExport: true,
      normalizedUrl: original
    };
  }

  // Support bare @username shorthand
  if (/^@[a-zA-Z][a-zA-Z0-9_]{2,}$/.test(original)) {
    const username = original.slice(1);
    return {
      ...empty,
      isTelegram: true,
      chat: username,
      normalizedUrl: `https://t.me/${username}`
    };
  }

  if (/^tg:\/\//i.test(original)) {
    return {
      ...empty,
      isTelegram: true,
      isInvite: /tg:\/\/join\b/i.test(original),
      normalizedUrl: original
    };
  }

  try {
    const parsed = new URL(original);
    if (!isTelegramHost(parsed.hostname)) return empty;

    const host = parsed.hostname.toLowerCase();

    // Normalize web.telegram.org/a/#-100123456 or web.telegram.org/k/#@username
    if (host === 'web.telegram.org' || host.endsWith('.telegram.org')) {
      const hash = decodeURIComponent(String(parsed.hash || '').replace(/^#/, '').trim());
      if (hash.startsWith('@')) {
        const username = hash.slice(1).split(/[/?\s]/)[0];
        if (username) {
          return {
            ...empty,
            isTelegram: true,
            chat: username,
            normalizedUrl: `https://t.me/${username}`
          };
        }
      } else if (/^-?\d+$/.test(hash)) {
        const cleanId = hash.startsWith('-100') ? hash.slice(4) : hash.replace(/^-/, '');
        return {
          ...empty,
          isTelegram: true,
          chat: hash,
          normalizedUrl: `https://t.me/c/${cleanId}`
        };
      }
      return {
        ...empty,
        isTelegram: true,
        normalizedUrl: original
      };
    }

    const parts = parsed.pathname.split('/').filter(Boolean);
    if (parts.length === 0) {
      return { ...empty, isTelegram: true };
    }

    // Invite links: t.me/+hash or t.me/joinchat/hash
    if (parts[0].startsWith('+') || parts[0].toLowerCase() === 'joinchat') {
      return {
        ...empty,
        isTelegram: true,
        isInvite: true,
        normalizedUrl: original
      };
    }

    // Private channel/group: t.me/c/<chatId>/<msgId> or t.me/c/<chatId>/<topicId>/<msgId>
    if (parts[0] === 'c' && parts.length >= 2) {
      const chatId = parts[1];
      if (parts.length >= 4 && /^\d+$/.test(parts[2]) && /^\d+$/.test(parts[3])) {
        return {
          ...empty,
          isTelegram: true,
          isSinglePost: true,
          chat: chatId,
          topicId: parts[2],
          messageId: parts[3],
          normalizedUrl: `https://t.me/c/${chatId}/${parts[2]}/${parts[3]}`
        };
      }
      if (parts.length >= 3 && /^\d+$/.test(parts[2])) {
        return {
          ...empty,
          isTelegram: true,
          isSinglePost: true,
          chat: chatId,
          messageId: parts[2],
          normalizedUrl: `https://t.me/c/${chatId}/${parts[2]}`
        };
      }
      return {
        ...empty,
        isTelegram: true,
        chat: chatId,
        normalizedUrl: `https://t.me/c/${chatId}`
      };
    }

    // Public channel/group: t.me/<username>, t.me/<username>/<msgId>, t.me/<username>/<topicId>/<msgId>
    const username = parts[0].replace(/^@/, '');
    if (parts.length >= 3 && /^\d+$/.test(parts[1]) && /^\d+$/.test(parts[2])) {
      return {
        ...empty,
        isTelegram: true,
        isSinglePost: true,
        chat: username,
        topicId: parts[1],
        messageId: parts[2],
        normalizedUrl: `https://t.me/${username}/${parts[1]}/${parts[2]}`
      };
    }
    if (parts.length >= 2 && /^\d+$/.test(parts[1])) {
      return {
        ...empty,
        isTelegram: true,
        isSinglePost: true,
        chat: username,
        messageId: parts[1],
        normalizedUrl: `https://t.me/${username}/${parts[1]}`
      };
    }

    return {
      ...empty,
      isTelegram: true,
      chat: username,
      normalizedUrl: `https://t.me/${username}`
    };
  } catch (_) {}

  return empty;
}

function isTelegramUrl(rawInput) {
  return parseTelegramInput(rawInput).isTelegram;
}

function isYouTubeUrl(rawInput) {
  if (typeof rawInput !== 'string') return false;
  try {
    const parsed = new URL(rawInput.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    return (
      host === 'youtu.be' ||
      host === 'youtube.com' ||
      host === 'www.youtube.com' ||
      host === 'm.youtube.com' ||
      host === 'music.youtube.com' ||
      host.endsWith('.youtube.com')
    );
  } catch (_) {
    return false;
  }
}

function isYouTubePlaylistUrl(rawInput) {
  if (!isYouTubeUrl(rawInput)) return false;
  try {
    const parsed = new URL(rawInput.trim());
    const pathname = parsed.pathname.toLowerCase();
    if (pathname.startsWith('/playlist')) return Boolean(parsed.searchParams.get('list'));
    // Standalone watch URLs with ?v= & ?list= treat single video unless explicitly a playlist page
    return false;
  } catch (_) {
    return false;
  }
}

/**
 * Classify a submitted URL/path into one of TurboGrab's backend engines:
 * - 'tdl': Telegram links (t.me, telegram.me, tg://) or local tdl export .json files
 * - 'ytdlp': YouTube video / Shorts / Live / Music / Playlist URLs
 * - 'http': Native HTTP/HTTPS multi-connection & HLS/DASH engine
 */
function classifyUrl(rawInput) {
  const input = typeof rawInput === 'string' ? rawInput.trim() : '';
  if (!input) {
    return { engine: 'http', isPlaylist: false, isTelegramJson: false };
  }

  const tg = parseTelegramInput(input);
  if (tg.isTelegram) {
    return {
      engine: 'tdl',
      isPlaylist: false,
      isTelegramJson: tg.isJsonExport,
      telegram: tg
    };
  }

  if (isYouTubeUrl(input)) {
    return {
      engine: 'ytdlp',
      isPlaylist: isYouTubePlaylistUrl(input),
      isTelegramJson: false
    };
  }

  return { engine: 'http', isPlaylist: false, isTelegramJson: false };
}

function isValidSupportedInput(rawInput) {
  if (typeof rawInput !== 'string') return false;
  const trimmed = rawInput.trim();
  if (!trimmed || /[\x00-\x1f\x7f]/.test(trimmed)) return false;

  if (isTdlExportJsonFile(trimmed)) return true;
  if (/^@[a-zA-Z][a-zA-Z0-9_]{2,}$/.test(trimmed)) return true;

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return Boolean(parsed.hostname);
    }
    if (parsed.protocol === 'tg:') {
      return true;
    }
    return false;
  } catch (_) {
    return false;
  }
}

module.exports = {
  classifyUrl,
  parseTelegramInput,
  isTelegramUrl,
  isTelegramHost,
  isTdlExportJsonFile,
  isYouTubeUrl,
  isYouTubePlaylistUrl,
  isValidSupportedInput,
  INVITE_ERROR_MESSAGE
};
