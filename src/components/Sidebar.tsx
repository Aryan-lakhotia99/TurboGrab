import React from 'react';
import {
  Download,
  ArrowDownCircle,
  CheckCircle2,
  PauseCircle,
  AlertCircle,
  Film,
  FileArchive,
  FileText,
  Package,
  Calendar,
  History,
  BarChart3,
  FolderTree,
  Compass,
  Settings,
  Sun,
  Moon,
  Zap,
  Send,
} from 'lucide-react';
import { DownloadItem, EngineStats, SidebarView } from '@/types';
import { classifyDownload, formatSpeed } from '@/lib/format';
import { ExtensionBridgeStatus } from './ExtensionBridgeStatus';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Separator } from '@/components/ui/separator';

interface SidebarProps {
  currentView: SidebarView;
  onSelectView: (view: SidebarView) => void;
  downloads: DownloadItem[];
  stats: EngineStats;
  isDark: boolean;
  onToggleTheme: () => void;
}

interface NavRow {
  id: SidebarView;
  label: string;
  icon: React.ReactNode;
  count?: number;
}

export const Sidebar: React.FC<SidebarProps> = ({
  currentView,
  onSelectView,
  downloads,
  stats,
  isDark,
  onToggleTheme,
}) => {
  const safeDownloads = Array.isArray(downloads) ? downloads : [];

  const counts = {
    all: safeDownloads.length,
    active: safeDownloads.filter(d => d.status === 'downloading' || d.status === 'demuxing').length,
    completed: safeDownloads.filter(d => d.status === 'completed').length,
    paused: safeDownloads.filter(d => d.status === 'paused' || d.status === 'queued').length,
    failed: safeDownloads.filter(d => d.status === 'error').length,
    video: safeDownloads.filter(d => classifyDownload(d) === 'video').length,
    archives: safeDownloads.filter(d => classifyDownload(d) === 'archive').length,
    documents: safeDownloads.filter(d => classifyDownload(d) === 'document').length,
    software: safeDownloads.filter(d => classifyDownload(d) === 'software').length,
  };

  const activeThreads = safeDownloads
    .filter(d => d.status === 'downloading' || d.status === 'demuxing')
    .reduce((sum, d) => {
      const segs = Array.isArray(d.segments)
        ? d.segments.filter(s => !s.is_completed && s.active_worker_id !== null).length
        : 0;
      return sum + (segs > 0 ? segs : (d.connections || 1));
    }, 0);

  const queueItems: NavRow[] = [
    { id: 'all', label: 'All Downloads', icon: <Download className="h-3.5 w-3.5 stroke-[1.5]" />, count: counts.all },
    { id: 'active', label: 'Downloading', icon: <ArrowDownCircle className="h-3.5 w-3.5 stroke-[1.5]" />, count: counts.active },
    { id: 'completed', label: 'Completed', icon: <CheckCircle2 className="h-3.5 w-3.5 stroke-[1.5]" />, count: counts.completed },
    { id: 'paused', label: 'Paused', icon: <PauseCircle className="h-3.5 w-3.5 stroke-[1.5]" />, count: counts.paused },
    { id: 'failed', label: 'Failed', icon: <AlertCircle className="h-3.5 w-3.5 stroke-[1.5]" />, count: counts.failed },
  ];

  const categoryItems: NavRow[] = [
    { id: 'video', label: 'Video / HLS', icon: <Film className="h-3.5 w-3.5 stroke-[1.5]" />, count: counts.video },
    { id: 'cat-archives', label: 'Archives', icon: <FileArchive className="h-3.5 w-3.5 stroke-[1.5]" />, count: counts.archives },
    { id: 'cat-documents', label: 'Documents', icon: <FileText className="h-3.5 w-3.5 stroke-[1.5]" />, count: counts.documents },
    { id: 'cat-software', label: 'Software', icon: <Package className="h-3.5 w-3.5 stroke-[1.5]" />, count: counts.software },
  ];

  const toolItems: NavRow[] = [
    { id: 'telegram', label: 'Telegram', icon: <Send className="h-3.5 w-3.5 stroke-[1.5]" /> },
    { id: 'scheduled', label: 'Scheduled', icon: <Calendar className="h-3.5 w-3.5 stroke-[1.5]" /> },
    { id: 'history', label: 'History', icon: <History className="h-3.5 w-3.5 stroke-[1.5]" /> },
    { id: 'categories', label: 'Rules', icon: <FolderTree className="h-3.5 w-3.5 stroke-[1.5]" /> },
    { id: 'analytics', label: 'Analytics', icon: <BarChart3 className="h-3.5 w-3.5 stroke-[1.5]" /> },
    { id: 'browser-integration', label: 'Browser Integration', icon: <Compass className="h-3.5 w-3.5 stroke-[1.5]" /> },
    { id: 'settings', label: 'Settings', icon: <Settings className="h-3.5 w-3.5 stroke-[1.5]" /> },
  ];

  const renderItem = (item: NavRow) => {
    const isActive =
      currentView === item.id ||
      (item.id === 'all' && currentView === 'dashboard');

    return (
      <button
        key={item.id}
        type="button"
        onClick={() => onSelectView(item.id)}
        className={`relative w-full flex items-center justify-between px-2.5 py-1.5 rounded-md text-xs font-medium transition-colors ${
          isActive
            ? 'bg-muted text-foreground'
            : 'text-muted-foreground hover:bg-muted/50 hover:text-foreground'
        }`}
      >
        {isActive && (
          <span className="absolute left-0 top-1.5 bottom-1.5 w-0.5 rounded-full bg-primary" />
        )}
        <span className="flex items-center gap-2 min-w-0">
          <span className={isActive ? 'text-primary' : 'text-muted-foreground'}>
            {item.icon}
          </span>
          <span className="truncate">{item.label}</span>
        </span>
        {item.count !== undefined && (
          <span
            className={`font-mono text-[10px] tabular-nums px-1.5 py-0.5 rounded ${
              isActive
                ? 'bg-primary/15 text-primary font-semibold'
                : 'text-muted-foreground'
            }`}
          >
            {item.count}
          </span>
        )}
      </button>
    );
  };

  return (
    <aside className="w-[220px] shrink-0 h-full border-r border-border bg-card flex flex-col justify-between select-none">
      {/* Top Wordmark + Bridge Status */}
      <div className="flex flex-col min-h-0 flex-1">
        <div className="px-3.5 pt-3.5 pb-3 border-b border-border space-y-2.5">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <div className="h-6 w-6 rounded-md bg-primary/15 border border-primary/30 flex items-center justify-center text-primary">
                <Zap className="h-3.5 w-3.5 stroke-[2]" />
              </div>
              <span className="font-semibold text-sm tracking-tight text-foreground">
                TurboGrab
              </span>
            </div>
            <span className="font-mono text-[10px] text-muted-foreground tabular-nums">
              v1.2
            </span>
          </div>

          <ExtensionBridgeStatus
            isDark={isDark}
            onOpenBridgeView={() => onSelectView('browser-integration')}
          />
        </div>

        <ScrollArea className="flex-1 min-h-0 px-2 py-2.5">
          <div className="space-y-4">
            <div>
              <div className="px-2.5 pb-1 text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
                Transfers
              </div>
              <div className="space-y-0.5">{queueItems.map(renderItem)}</div>
            </div>

            <Separator />

            <div>
              <div className="px-2.5 pb-1 text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
                Categories
              </div>
              <div className="space-y-0.5">{categoryItems.map(renderItem)}</div>
            </div>

            <Separator />

            <div>
              <div className="px-2.5 pb-1 text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
                Workstation
              </div>
              <div className="space-y-0.5">{toolItems.map(renderItem)}</div>
            </div>
          </div>
        </ScrollArea>
      </div>

      {/* Bottom Pinned Bandwidth / Thread Readout & Theme Switcher */}
      <div className="border-t border-border p-3 space-y-2 bg-card">
        <div className="flex items-center justify-between rounded-md border border-border bg-background px-2.5 py-1.5">
          <span className="text-[11px] font-mono tabular-nums text-foreground font-medium">
            ↓ {formatSpeed(stats.global_speed_bps)}
          </span>
          <span className="text-[11px] font-mono tabular-nums text-muted-foreground">
            · {activeThreads} {activeThreads === 1 ? 'Thread' : 'Threads'}
          </span>
        </div>

        <button
          type="button"
          onClick={onToggleTheme}
          className="w-full flex items-center justify-between px-2.5 py-1.5 rounded-md text-xs text-muted-foreground hover:bg-muted/60 hover:text-foreground transition-colors"
          title="Toggle Theme"
        >
          <span className="flex items-center gap-2">
            {isDark ? (
              <Sun className="h-3.5 w-3.5 stroke-[1.5]" />
            ) : (
              <Moon className="h-3.5 w-3.5 stroke-[1.5]" />
            )}
            <span>{isDark ? 'Light Mode' : 'Dark Mode'}</span>
          </span>
          <span className="font-mono text-[10px] text-muted-foreground">
            {isDark ? 'Dark' : 'Light'}
          </span>
        </button>
      </div>
    </aside>
  );
};
