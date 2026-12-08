import React from 'react';
import {
  Play,
  Pause,
  RotateCcw,
  FolderOpen,
  Copy,
  Trash2,
  MoreHorizontal,
  Film,
  Music,
  FileArchive,
  FileText,
  Package,
  File,
  Download,
  ShieldCheck,
  AlertCircle,
  Eye,
  ExternalLink,
  ClipboardPaste,
} from 'lucide-react';
import { toast } from 'sonner';
import { DownloadItem } from '@/types';
import {
  classifyDownload,
  extractDomain,
  formatBytes,
  formatEta,
  formatSpeed,
} from '@/lib/format';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Progress } from '@/components/ui/progress';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';

interface DownloadQueueTableProps {
  items: DownloadItem[];
  emptyTitle?: string;
  emptyDescription?: string;
  onPasteUrl?: () => void;
  onOpenNewDownload?: () => void;
  onPause: (id: string) => void;
  onResume: (id: string) => void;
  onRetry: (id: string) => void;
  onCancel: (id: string, deleteFile?: boolean) => void;
  onOpenFolder: (filepath: string) => void;
  onOpenFile: (filepath: string) => void;
  onSelectDownload: (item: DownloadItem) => void;
}

const FileTypeIcon: React.FC<{ item: DownloadItem }> = ({ item }) => {
  const kind = classifyDownload(item);
  const cls = 'h-4 w-4 stroke-[1.5] shrink-0 text-muted-foreground';
  switch (kind) {
    case 'video':
      return <Film className="h-4 w-4 stroke-[1.5] shrink-0 text-primary" />;
    case 'audio':
      return <Music className={cls} />;
    case 'archive':
      return <FileArchive className={cls} />;
    case 'document':
      return <FileText className={cls} />;
    case 'software':
      return <Package className={cls} />;
    default:
      return <File className={cls} />;
  }
};

export const DownloadQueueTable: React.FC<DownloadQueueTableProps> = ({
  items,
  emptyTitle = 'No transfers queued',
  emptyDescription = 'Paste a direct link, drag a URL here, or capture streams from the browser extension.',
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
  const handleCopyUrl = (url: string) => {
    try {
      navigator.clipboard?.writeText(url);
      toast.info('URL copied to clipboard');
    } catch {
      toast.error('Unable to copy URL');
    }
  };

  if (items.length === 0) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center p-12 text-center">
        <div className="h-11 w-11 rounded-lg border border-border bg-card flex items-center justify-center text-muted-foreground mb-3">
          <Download className="h-5 w-5 stroke-[1.5]" />
        </div>
        <h3 className="text-sm font-semibold tracking-tight text-foreground">
          {emptyTitle}
        </h3>
        <p className="text-xs text-muted-foreground max-w-sm mt-1 mb-4">
          {emptyDescription}
        </p>
        <div className="flex items-center gap-2">
          {onPasteUrl && (
            <Button type="button" size="sm" onClick={onPasteUrl}>
              <ClipboardPaste className="h-3.5 w-3.5 stroke-[1.5]" />
              <span>Paste URL (Ctrl+V)</span>
            </Button>
          )}
          {onOpenNewDownload && (
            <Button type="button" variant="outline" size="sm" onClick={onOpenNewDownload}>
              Add URL Manually
            </Button>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="flex-1 overflow-auto">
      <Table className="table-fixed w-full">
        <TableHeader className="sticky top-0 z-10 bg-background border-b border-border">
          <TableRow className="hover:bg-transparent">
            <TableHead className="w-auto">Name</TableHead>
            <TableHead className="w-[140px]">Progress</TableHead>
            <TableHead className="w-[130px] text-right hidden lg:table-cell">Size</TableHead>
            <TableHead className="w-[86px] text-right">Speed</TableHead>
            <TableHead className="w-[62px] text-right hidden md:table-cell">ETA</TableHead>
            <TableHead className="w-[96px] text-right">Actions</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {items.map((item) => {
            const isDownloading = item.status === 'downloading' || item.status === 'demuxing';
            const isPaused = item.status === 'paused';
            const isQueued = item.status === 'queued';
            const isCompleted = item.status === 'completed';
            const isError = item.status === 'error';

            const rawPct =
              item.total_bytes > 0
                ? (item.downloaded_bytes / item.total_bytes) * 100
                : isCompleted
                ? 100
                : 0;
            const pct = Number.isFinite(rawPct) ? Math.min(100, Math.max(0, Math.round(rawPct))) : 0;
            const domain = item.is_stream ? 'HLS Stream' : extractDomain(item.url);

            const indicatorColor = isCompleted
              ? 'bg-emerald-500'
              : isError
              ? 'bg-red-500'
              : isPaused || isQueued
              ? 'bg-zinc-500'
              : 'bg-primary';

            return (
              <TableRow
                key={item.id}
                onDoubleClick={() => onSelectDownload(item)}
                className="group h-12 cursor-default border-b border-border/80 hover:bg-muted/40"
              >
                {/* Filename + Domain Badge */}
                <TableCell className="max-w-[340px]">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <FileTypeIcon item={item} />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <button
                          type="button"
                          onClick={() => onSelectDownload(item)}
                          className="text-xs font-medium tracking-tight text-foreground hover:text-primary truncate text-left"
                          title={item.filename}
                        >
                          {item.filename}
                        </button>
                        <Badge
                          variant={item.is_stream ? 'default' : 'secondary'}
                          className="text-[10px] font-mono px-1.5 py-0 h-4 shrink-0"
                        >
                          {domain}
                        </Badge>
                        {item.verified_hash && (
                          <Tooltip>
                            <TooltipTrigger asChild>
                              <ShieldCheck className="h-3.5 w-3.5 stroke-[1.5] text-emerald-500 shrink-0" />
                            </TooltipTrigger>
                            <TooltipContent>SHA-256 Verified</TooltipContent>
                          </Tooltip>
                        )}
                      </div>
                      {isError && (
                        <div className="flex items-center gap-1 text-[11px] text-red-400 truncate mt-0.5">
                          <AlertCircle className="h-3 w-3 shrink-0" />
                          <span className="truncate" title={item.error_message || 'Download failed'}>
                            {item.error_message || 'Transfer failed'}
                          </span>
                        </div>
                      )}
                    </div>
                  </div>
                </TableCell>

                {/* Slim 4px Progress Bar */}
                <TableCell>
                  <div className="flex items-center gap-2">
                    <Progress
                      value={pct}
                      className="h-1 flex-1 bg-muted"
                      indicatorClassName={indicatorColor}
                    />
                    <span className="font-mono text-[11px] tabular-nums text-muted-foreground w-9 text-right">
                      {item.total_bytes > 0 || isCompleted ? `${pct}%` : '--'}
                    </span>
                  </div>
                </TableCell>

                {/* Size */}
                <TableCell className="text-right font-mono text-[11px] tabular-nums text-muted-foreground hidden lg:table-cell">
                  <span className="text-foreground">{formatBytes(item.downloaded_bytes)}</span>
                  <span className="mx-1 text-muted-foreground/60">/</span>
                  <span>
                    {item.total_bytes > 0
                      ? formatBytes(item.total_bytes)
                      : isCompleted
                      ? formatBytes(item.downloaded_bytes)
                      : '--'}
                  </span>
                </TableCell>

                {/* Speed */}
                <TableCell className="text-right font-mono text-[11px] tabular-nums">
                  {isDownloading ? (
                    <span className="text-primary font-medium">{formatSpeed(item.speed_bps)}</span>
                  ) : isPaused ? (
                    <span className="text-muted-foreground">Paused</span>
                  ) : isQueued ? (
                    <span className="text-muted-foreground">Queued</span>
                  ) : isCompleted ? (
                    <span className="text-emerald-500">Done</span>
                  ) : isError ? (
                    <span className="text-red-400">Failed</span>
                  ) : (
                    <span className="text-muted-foreground">--</span>
                  )}
                </TableCell>

                {/* ETA */}
                <TableCell className="text-right font-mono text-[11px] tabular-nums text-muted-foreground hidden md:table-cell">
                  {isDownloading ? formatEta(item.eta_seconds) : '--:--'}
                </TableCell>

                {/* Hover Action Controls + Dropdown */}
                <TableCell className="text-right">
                  <div className="flex items-center justify-end gap-0.5">
                    <div className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity">
                      {isDownloading && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-xs"
                          onClick={() => onPause(item.id)}
                          title="Pause"
                        >
                          <Pause className="h-3.5 w-3.5 stroke-[1.5]" />
                        </Button>
                      )}
                      {(isPaused || isQueued) && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-xs"
                          onClick={() => onResume(item.id)}
                          title="Resume"
                        >
                          <Play className="h-3.5 w-3.5 stroke-[1.5] text-primary" />
                        </Button>
                      )}
                      {isError && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-xs"
                          onClick={() => onRetry(item.id)}
                          title="Retry"
                        >
                          <RotateCcw className="h-3.5 w-3.5 stroke-[1.5] text-red-400" />
                        </Button>
                      )}
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-xs"
                        onClick={() => onOpenFolder(item.destination_path)}
                        title="Open Folder"
                      >
                        <FolderOpen className="h-3.5 w-3.5 stroke-[1.5]" />
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-xs"
                        onClick={() => handleCopyUrl(item.url)}
                        title="Copy URL"
                      >
                        <Copy className="h-3.5 w-3.5 stroke-[1.5]" />
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-xs"
                        onClick={() => onCancel(item.id, false)}
                        title="Delete"
                        className="hover:text-red-400"
                      >
                        <Trash2 className="h-3.5 w-3.5 stroke-[1.5]" />
                      </Button>
                    </div>

                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-xs"
                          title="More actions"
                        >
                          <MoreHorizontal className="h-3.5 w-3.5 stroke-[1.5]" />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        <DropdownMenuItem onClick={() => onSelectDownload(item)}>
                          <Eye className="h-3.5 w-3.5 stroke-[1.5]" />
                          <span>Inspect Thread Heatmap</span>
                        </DropdownMenuItem>
                        {isCompleted && (
                          <DropdownMenuItem onClick={() => onOpenFile(item.destination_path)}>
                            <ExternalLink className="h-3.5 w-3.5 stroke-[1.5]" />
                            <span>Open File</span>
                          </DropdownMenuItem>
                        )}
                        <DropdownMenuItem onClick={() => onOpenFolder(item.destination_path)}>
                          <FolderOpen className="h-3.5 w-3.5 stroke-[1.5]" />
                          <span>Open Containing Folder</span>
                        </DropdownMenuItem>
                        <DropdownMenuItem onClick={() => handleCopyUrl(item.url)}>
                          <Copy className="h-3.5 w-3.5 stroke-[1.5]" />
                          <span>Copy Source URL</span>
                        </DropdownMenuItem>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem
                          variant="destructive"
                          onClick={() => onCancel(item.id, false)}
                        >
                          <Trash2 className="h-3.5 w-3.5 stroke-[1.5]" />
                          <span>Remove from Queue</span>
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          variant="destructive"
                          onClick={() => onCancel(item.id, true)}
                        >
                          <Trash2 className="h-3.5 w-3.5 stroke-[1.5]" />
                          <span>Delete Task & Disk File</span>
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </div>
  );
};
