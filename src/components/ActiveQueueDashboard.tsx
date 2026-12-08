import React, { useMemo, useState } from 'react';
import { DownloadItem, SidebarView } from '@/types';
import { classifyDownload } from '@/lib/format';
import { DownloadQueueTable } from './DownloadQueueTable';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';

interface ActiveQueueDashboardProps {
  downloads: DownloadItem[];
  currentView: SidebarView;
  searchQuery: string;
  onPasteUrl?: () => void;
  onOpenNewDownload?: () => void;
  onPause: (id: string) => void;
  onResume: (id: string) => void;
  onRetry: (id: string) => void;
  onCancel: (id: string, deleteFile?: boolean) => void;
  onOpenFolder: (filepath: string) => void;
  onOpenFile: (filepath: string) => void;
  onSelectDownload: (item: DownloadItem) => void;
  onBulkPause: () => void;
  onBulkResume: () => void;
  onBulkDelete: (completedOnly: boolean) => void;
  isDark?: boolean;
}

const VIEW_LABELS: Record<string, string> = {
  all: 'All Downloads',
  active: 'Downloading',
  queued: 'Queued',
  paused: 'Paused & Queued',
  completed: 'Completed',
  failed: 'Failed',
  video: 'Video / HLS',
  'cat-archives': 'Archives',
  'cat-documents': 'Documents',
  'cat-software': 'Software',
};

export const ActiveQueueDashboard: React.FC<ActiveQueueDashboardProps> = ({
  downloads,
  currentView,
  searchQuery,
  onPasteUrl,
  onOpenNewDownload,
  onPause,
  onResume,
  onRetry,
  onCancel,
  onOpenFolder,
  onOpenFile,
  onSelectDownload,
}) => {
  const [sortBy, setSortBy] = useState<'date' | 'name' | 'size' | 'speed'>('date');

  const filteredDownloads = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = downloads.filter((d) => {
      if (q) {
        const hit =
          d.filename.toLowerCase().includes(q) ||
          d.url.toLowerCase().includes(q) ||
          (d.category && d.category.toLowerCase().includes(q));
        if (!hit) return false;
      }

      if (currentView === 'active') return d.status === 'downloading' || d.status === 'demuxing';
      if (currentView === 'queued') return d.status === 'queued';
      if (currentView === 'paused') return d.status === 'paused' || d.status === 'queued';
      if (currentView === 'completed') return d.status === 'completed';
      if (currentView === 'failed') return d.status === 'error';
      if (currentView === 'video') return classifyDownload(d) === 'video';
      if (currentView === 'cat-archives') return classifyDownload(d) === 'archive';
      if (currentView === 'cat-documents') return classifyDownload(d) === 'document';
      if (currentView === 'cat-software') return classifyDownload(d) === 'software';
      return true;
    });

    return [...list].sort((a, b) => {
      if (sortBy === 'name') return a.filename.localeCompare(b.filename);
      if (sortBy === 'size') return (b.total_bytes || 0) - (a.total_bytes || 0);
      if (sortBy === 'speed') return (b.speed_bps || 0) - (a.speed_bps || 0);
      return (b.created_at || 0) - (a.created_at || 0);
    });
  }, [downloads, currentView, searchQuery, sortBy]);

  const title = VIEW_LABELS[currentView] || `${currentView} Downloads`;

  return (
    <div className="flex-1 flex flex-col min-h-0 bg-background">
      <div className="h-10 px-4 border-b border-border flex items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          <h1 className="text-xs font-semibold tracking-tight text-foreground">
            {title}
          </h1>
          <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
            {filteredDownloads.length} of {downloads.length}
          </span>
        </div>

        <Select value={sortBy} onValueChange={(v) => setSortBy(v as any)}>
          <SelectTrigger size="sm" className="w-[125px] h-7 text-[11px]">
            <SelectValue placeholder="Sort by" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="date">Newest First</SelectItem>
            <SelectItem value="name">Filename A-Z</SelectItem>
            <SelectItem value="size">Largest Size</SelectItem>
            <SelectItem value="speed">Fastest Speed</SelectItem>
          </SelectContent>
        </Select>
      </div>

      <DownloadQueueTable
        items={filteredDownloads}
        emptyTitle={`No tasks in ${title}`}
        emptyDescription="Add a URL or adjust your active filter view."
        onPasteUrl={onPasteUrl}
        onOpenNewDownload={onOpenNewDownload}
        onPause={onPause}
        onResume={onResume}
        onRetry={onRetry}
        onCancel={onCancel}
        onOpenFolder={onOpenFolder}
        onOpenFile={onOpenFile}
        onSelectDownload={onSelectDownload}
      />
    </div>
  );
};
