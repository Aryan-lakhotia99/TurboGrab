import React, { useState, useMemo } from 'react';
import { DownloadItem, EngineStats } from '@/types';
import { DownloadQueueTable } from './DownloadQueueTable';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { formatBytes } from '@/lib/format';

interface DashboardViewProps {
  downloads: DownloadItem[];
  stats: EngineStats;
  searchQuery?: string;
  onOpenNewDownload: (initialUrl?: string) => void;
  onPasteUrl?: () => void;
  onOpenBatchDownload: () => void;
  onOpenMediaSniffer: () => void;
  onOpenSpeedLimiter: () => void;
  onOpenScheduleModal: () => void;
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
  onQuickDownload: (url: string) => void;
  onNavigateView: (view: any) => void;
  isDark?: boolean;
}

export const DashboardView: React.FC<DashboardViewProps> = ({
  downloads,
  searchQuery = '',
  onOpenNewDownload,
  onPasteUrl,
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
    const list = q
      ? downloads.filter(
          (d) =>
            d.filename.toLowerCase().includes(q) ||
            d.url.toLowerCase().includes(q) ||
            (d.category && d.category.toLowerCase().includes(q)) ||
            d.status.toLowerCase().includes(q)
        )
      : downloads;

    return [...list].sort((a, b) => {
      if (sortBy === 'name') return a.filename.localeCompare(b.filename);
      if (sortBy === 'size') return (b.total_bytes || 0) - (a.total_bytes || 0);
      if (sortBy === 'speed') return (b.speed_bps || 0) - (a.speed_bps || 0);
      return (b.created_at || 0) - (a.created_at || 0);
    });
  }, [downloads, searchQuery, sortBy]);

  const totalTransferred = useMemo(
    () => downloads.reduce((sum, d) => sum + (d.downloaded_bytes || 0), 0),
    [downloads]
  );

  return (
    <div className="flex-1 flex flex-col min-h-0 bg-background">
      {/* Subheader bar */}
      <div className="h-10 px-4 border-b border-border flex items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          <h1 className="text-xs font-semibold tracking-tight text-foreground">
            {searchQuery.trim()
              ? `Search: "${searchQuery.trim()}"`
              : 'All Downloads'}
          </h1>
          <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
            {filteredDownloads.length} items · {formatBytes(totalTransferred)} transferred
          </span>
        </div>

        <div className="flex items-center gap-2 shrink-0">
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
      </div>

      {/* High-Density Queue Table */}
      <DownloadQueueTable
        items={filteredDownloads}
        emptyTitle={searchQuery.trim() ? 'No matching downloads' : 'No downloads yet'}
        emptyDescription={
          searchQuery.trim()
            ? 'Adjust your search query or switch filters in the sidebar.'
            : 'Paste a URL from your clipboard (Ctrl+V), drop a link, or add a download manually.'
        }
        onPasteUrl={onPasteUrl}
        onOpenNewDownload={() => onOpenNewDownload()}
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
