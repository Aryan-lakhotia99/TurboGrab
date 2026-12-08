import { DownloadItem } from '@/types';

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0.0 MB';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(sizes.length - 1, Math.floor(Math.log(bytes) / Math.log(k)));
  const val = bytes / Math.pow(k, i);
  return `${val.toFixed(i === 0 ? 0 : 1)} ${sizes[i]}`;
}

export function formatSpeed(bps: number): string {
  if (!Number.isFinite(bps) || bps <= 0) return '0.0 MB/s';
  const mbps = bps / (1024 * 1024);
  if (mbps < 1) return `${(bps / 1024).toFixed(1)} KB/s`;
  return `${mbps.toFixed(1)} MB/s`;
}

export function formatEta(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '--:--';
  const total = Math.round(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  if (h > 0) return `${pad(h)}:${pad(m)}:${pad(s)}`;
  return `${pad(m)}:${pad(s)}`;
}

export function extractDomain(rawUrl: string): string {
  if (!rawUrl) return 'direct';
  try {
    const host = new URL(rawUrl).hostname.replace(/^www\./i, '');
    return host || 'direct';
  } catch {
    return 'direct';
  }
}

export function getExtension(filename: string): string {
  const clean = (filename || '').toLowerCase().split('?')[0];
  const idx = clean.lastIndexOf('.');
  return idx >= 0 ? clean.slice(idx + 1) : '';
}

const ARCHIVE_EXTS = new Set(['zip', 'rar', '7z', 'tar', 'gz', 'bz2', 'xz', 'iso', 'img']);
const DOC_EXTS = new Set(['pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'txt', 'md', 'csv', 'rtf', 'epub']);
const SOFTWARE_EXTS = new Set(['exe', 'msi', 'msix', 'apk', 'deb', 'rpm', 'dmg', 'pkg', 'appimage', 'bat', 'cmd']);
const VIDEO_EXTS = new Set(['mp4', 'mkv', 'webm', 'mov', 'avi', 'm4v', 'flv', 'ts', 'm3u8', 'mpd']);
const AUDIO_EXTS = new Set(['mp3', 'm4a', 'flac', 'wav', 'ogg', 'aac', 'opus']);

export type FileCategoryKind = 'video' | 'audio' | 'archive' | 'document' | 'software' | 'other';

export function classifyDownload(item: Pick<DownloadItem, 'filename' | 'category' | 'is_stream' | 'url'>): FileCategoryKind {
  if (item.is_stream) return 'video';
  const ext = getExtension(item.filename || item.url || '');
  const cat = (item.category || '').toLowerCase();

  if (VIDEO_EXTS.has(ext) || cat.includes('video')) return 'video';
  if (AUDIO_EXTS.has(ext) || cat.includes('music') || cat.includes('audio')) return 'audio';
  if (ARCHIVE_EXTS.has(ext) || cat.includes('compressed') || cat.includes('archive')) return 'archive';
  if (DOC_EXTS.has(ext) || cat.includes('document')) return 'document';
  if (SOFTWARE_EXTS.has(ext) || cat.includes('program') || cat.includes('software')) return 'software';
  return 'other';
}
