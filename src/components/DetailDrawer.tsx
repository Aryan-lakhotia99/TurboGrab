import React from 'react';
import {
  X,
  FileCode,
  Layers,
  ShieldCheck,
  FolderOpen,
  Copy,
  AlertCircle,
  RotateCcw,
} from 'lucide-react';
import { toast } from 'sonner';
import { DownloadItem } from '@/types';
import { formatBytes, formatEta, formatSpeed } from '@/lib/format';
import { Button } from '@/components/ui/button';
import { Progress } from '@/components/ui/progress';
import { ScrollArea } from '@/components/ui/scroll-area';

interface DetailDrawerProps {
  item: DownloadItem | null;
  onClose: () => void;
  onOpenFolder: (path: string) => void;
  onRetry?: (id: string) => void;
  isDark?: boolean;
}

export const DetailDrawer: React.FC<DetailDrawerProps> = ({
  item,
  onClose,
  onOpenFolder,
  onRetry,
}) => {
  if (!item) return null;

  const copyToClipboard = (text: string, label: string) => {
    try {
      navigator.clipboard.writeText(text);
      toast.info(`${label} copied`);
    } catch {
      toast.error(`Unable to copy ${label.toLowerCase()}`);
    }
  };

  const rawPct =
    item.total_bytes > 0
      ? (item.downloaded_bytes / item.total_bytes) * 100
      : item.status === 'completed'
      ? 100
      : 0;
  const clampedPct = Number.isFinite(rawPct) ? Math.min(100, Math.max(0, rawPct)) : 0;
  const pctLabel =
    item.total_bytes > 0 || item.status === 'completed' ? `${clampedPct.toFixed(1)}%` : '--';

  return (
    <>
      <div
        className="fixed inset-0 z-30 bg-black/40 backdrop-blur-[1px]"
        onClick={onClose}
        aria-hidden="true"
      />
      <aside className="fixed inset-y-0 right-0 z-40 w-[420px] border-l border-border bg-card text-card-foreground flex flex-col">
      {/* Header */}
      <div className="h-12 px-4 border-b border-border flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <FileCode className="h-4 w-4 stroke-[1.5] text-primary shrink-0" />
          <h3 className="text-xs font-semibold tracking-tight truncate" title={item.filename}>
            {item.filename}
          </h3>
        </div>
        <Button type="button" variant="ghost" size="icon-xs" onClick={onClose} aria-label="Close details">
          <X className="h-3.5 w-3.5 stroke-[1.5]" />
        </Button>
      </div>

      {/* Body */}
      <ScrollArea className="flex-1 p-4">
        <div className="space-y-5 text-xs">
          {item.status === 'error' && (
            <div className="p-3 rounded-md border border-red-500/30 bg-red-500/10 text-red-400 space-y-2">
              <div className="flex items-start gap-2">
                <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="font-semibold text-xs">Transfer Failed</div>
                  <p className="text-[11px] font-mono break-words opacity-90">
                    {item.error_message || 'Download failed due to a network or server error.'}
                  </p>
                </div>
              </div>
              {onRetry && (
                <Button
                  type="button"
                  size="xs"
                  variant="destructive"
                  onClick={() => onRetry(item.id)}
                >
                  <RotateCcw className="h-3 w-3" />
                  <span>Retry Transfer</span>
                </Button>
              )}
            </div>
          )}

          {/* Transfer Progress */}
          <div className="p-3.5 rounded-md border border-border bg-background space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
                Transfer Progress
              </span>
              <span className="font-mono font-semibold text-xs tabular-nums text-primary">
                {pctLabel}
              </span>
            </div>

            <Progress
              value={clampedPct}
              className="h-1.5"
              indicatorClassName={
                item.status === 'completed'
                  ? 'bg-emerald-500'
                  : item.status === 'error'
                  ? 'bg-red-500'
                  : 'bg-primary'
              }
            />

            <div className="grid grid-cols-4 gap-2 pt-1 font-mono text-[11px] tabular-nums">
              <div>
                <span className="text-[10px] text-muted-foreground block">Downloaded</span>
                <span className="font-medium text-foreground">{formatBytes(item.downloaded_bytes)}</span>
              </div>
              <div>
                <span className="text-[10px] text-muted-foreground block">Total</span>
                <span className="font-medium text-foreground">
                  {item.total_bytes > 0
                    ? formatBytes(item.total_bytes)
                    : item.status === 'completed'
                    ? formatBytes(item.downloaded_bytes)
                    : '--'}
                </span>
              </div>
              <div>
                <span className="text-[10px] text-muted-foreground block">Speed</span>
                <span className="font-medium text-primary">
                  {item.status === 'downloading' ? formatSpeed(item.speed_bps) : '--'}
                </span>
              </div>
              <div>
                <span className="text-[10px] text-muted-foreground block">ETA</span>
                <span className="font-medium text-foreground">
                  {item.status === 'downloading' ? formatEta(item.eta_seconds) : '--:--'}
                </span>
              </div>
            </div>
          </div>

          {/* 16-Segment Thread Pool Heatmap */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground flex items-center gap-1.5">
                <Layers className="h-3.5 w-3.5 text-primary stroke-[1.5]" />
                <span>Segment Pool</span>
              </span>
              <span className="font-mono text-[10px] tabular-nums text-muted-foreground">
                {(item.segments || []).filter(s => s.is_completed).length} / {(item.segments || []).length} chunks
              </span>
            </div>

            <div className="grid grid-cols-8 gap-1.5 p-3 rounded-md border border-border bg-background">
              {(item.segments || []).length === 0 ? (
                <div className="col-span-8 text-center py-3 text-[11px] text-muted-foreground">
                  Single-stream or stream-muxed transfer
                </div>
              ) : (
                (item.segments || []).map((seg) => {
                  const rawSegPct = seg.is_completed
                    ? 100
                    : seg.end_byte > seg.start_byte
                    ? ((seg.current_offset - seg.start_byte) / (seg.end_byte - seg.start_byte)) * 100
                    : 0;
                  const segPct = Number.isFinite(rawSegPct) ? Math.min(100, Math.max(0, rawSegPct)) : 0;

                  return (
                    <div
                      key={seg.id}
                      title={`Thread #${seg.id + 1}: ${segPct.toFixed(0)}%`}
                      className="flex flex-col items-center gap-1"
                    >
                      <div className="w-full h-10 rounded-sm relative overflow-hidden border border-border bg-muted/60">
                        <div
                          className={`absolute bottom-0 w-full transition-all duration-150 ${
                            seg.is_completed ? 'bg-emerald-500' : 'bg-primary'
                          }`}
                          style={{ height: `${seg.is_completed ? 100 : segPct}%` }}
                        />
                      </div>
                      <span className="font-mono text-[9px] tabular-nums text-muted-foreground">
                        T{seg.id + 1}
                      </span>
                    </div>
                  );
                })
              )}
            </div>
          </div>

          {/* Metadata Table */}
          <div className="space-y-2">
            <span className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
              Transfer Metadata
            </span>
            <div className="rounded-md border border-border bg-background divide-y divide-border font-mono text-[11px]">
              <div className="flex justify-between px-3 py-2">
                <span className="text-muted-foreground">Category</span>
                <span>{item.category || 'Other'}</span>
              </div>
              <div className="flex justify-between px-3 py-2 tabular-nums">
                <span className="text-muted-foreground">Connections</span>
                <span>{item.connections || 16} threads</span>
              </div>
              <div className="flex justify-between px-3 py-2">
                <span className="text-muted-foreground">Mode</span>
                <span className="uppercase">{item.mode || 'smart'}</span>
              </div>
              <div className="flex justify-between px-3 py-2">
                <span className="text-muted-foreground">ETag</span>
                <span className="truncate max-w-[200px]">{item.etag || '--'}</span>
              </div>
              <div className="flex justify-between px-3 py-2 tabular-nums">
                <span className="text-muted-foreground">Retries</span>
                <span>{item.retry_count || 0}</span>
              </div>
            </div>
          </div>

          {/* SHA-256 Checksum */}
          <div className="space-y-2">
            <span className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground flex items-center gap-1.5">
              <ShieldCheck className="h-3.5 w-3.5 text-emerald-500 stroke-[1.5]" />
              <span>SHA-256 Integrity</span>
            </span>
            <div className="p-3 rounded-md border border-border bg-background font-mono text-[10px] break-all">
              {item.verified_hash ? (
                <div className="flex items-start justify-between gap-2 text-emerald-500">
                  <span>{item.verified_hash}</span>
                  <button
                    type="button"
                    onClick={() => copyToClipboard(item.verified_hash!, 'SHA-256')}
                    className="text-muted-foreground hover:text-foreground shrink-0"
                    title="Copy SHA-256"
                  >
                    <Copy className="h-3 w-3" />
                  </button>
                </div>
              ) : (
                <span className="text-muted-foreground">
                  Computed automatically upon completion.
                </span>
              )}
            </div>
          </div>

          {/* Target Path & Actions */}
          <div className="space-y-2">
            <span className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
              Destination Path
            </span>
            <div className="p-3 rounded-md border border-border bg-background space-y-2.5">
              <div
                className="font-mono text-[11px] text-foreground break-all"
                title={item.destination_path}
              >
                {item.destination_path}
              </div>
              <div className="flex gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => onOpenFolder(item.destination_path)}
                  className="flex-1"
                >
                  <FolderOpen className="h-3.5 w-3.5 stroke-[1.5]" />
                  <span>Open Folder</span>
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => copyToClipboard(item.url, 'URL')}
                  className="flex-1"
                >
                  <Copy className="h-3.5 w-3.5 stroke-[1.5]" />
                  <span>Copy URL</span>
                </Button>
              </div>
            </div>
          </div>
        </div>
      </ScrollArea>
    </aside>
    </>
  );
};
