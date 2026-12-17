import React from 'react';
import {
  Search,
  Plus,
  Pause,
  Play,
  Trash2,
  Gauge,
  MoreHorizontal,
  Layers,
  ListOrdered,
  Calendar,
  Radio,
  Minimize2,
  Maximize2,
} from 'lucide-react';
import { EngineStats } from '@/types';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';

interface NavbarProps {
  stats: EngineStats;
  searchQuery: string;
  searchInputRef?: React.RefObject<HTMLInputElement>;
  onSearchChange: (q: string) => void;
  onOpenNewDownload: () => void;
  onOpenBatchDownload: () => void;
  onOpenScheduleModal: () => void;
  onOpenSpeedLimiter: () => void;
  onOpenMediaSniffer: () => void;
  onBulkPause: () => void;
  onBulkResume: () => void;
  onBulkClearCompleted: () => void;
  queueMode: 'sequential' | 'parallel';
  onToggleQueueMode: () => void;
  isMiniMode: boolean;
  onToggleMiniMode: () => void;
  isDark?: boolean;
}

export const Navbar: React.FC<NavbarProps> = ({
  stats,
  searchQuery,
  searchInputRef,
  onSearchChange,
  onOpenNewDownload,
  onOpenBatchDownload,
  onOpenScheduleModal,
  onOpenSpeedLimiter,
  onOpenMediaSniffer,
  onBulkPause,
  onBulkResume,
  onBulkClearCompleted,
  queueMode,
  onToggleQueueMode,
  isMiniMode,
  onToggleMiniMode,
}) => {
  return (
    <header className="sticky top-0 z-30 h-12 w-full border-b border-border bg-card px-4 flex items-center justify-between gap-3 select-none shrink-0">
      {/* Instant Search */}
      <div className="relative flex items-center flex-1 min-w-[110px] max-w-xs">
        <Search className="h-3.5 w-3.5 stroke-[1.5] text-muted-foreground absolute left-2.5 pointer-events-none" />
        <Input
          ref={searchInputRef}
          type="text"
          value={searchQuery}
          onChange={(e) => onSearchChange(e.target.value)}
          placeholder="Search downloads..."
          className="h-8 pl-8 pr-3 lg:pr-14 bg-background border-border text-xs"
        />
        <kbd className="pointer-events-none absolute right-2 hidden lg:inline-flex items-center rounded border border-border bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
          Ctrl+F
        </kbd>
      </div>

      {/* Global Queue Actions + Primary CTA */}
      <div className="flex items-center gap-1.5 shrink-0">
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              aria-label="Pause All"
              onClick={onBulkPause}
              className="h-7 px-2 text-xs text-muted-foreground hover:text-foreground"
            >
              <Pause className="h-3.5 w-3.5 stroke-[1.5]" />
              <span className="hidden md:inline">Pause All</span>
            </Button>
          </TooltipTrigger>
          <TooltipContent>Pause all active transfers</TooltipContent>
        </Tooltip>

        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              aria-label="Resume All"
              onClick={onBulkResume}
              className="h-7 px-2 text-xs text-muted-foreground hover:text-foreground"
            >
              <Play className="h-3.5 w-3.5 stroke-[1.5]" />
              <span className="hidden md:inline">Resume All</span>
            </Button>
          </TooltipTrigger>
          <TooltipContent>Resume paused and queued transfers</TooltipContent>
        </Tooltip>

        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              aria-label="Clear Completed"
              onClick={onBulkClearCompleted}
              className="h-7 px-2 text-xs text-muted-foreground hover:text-foreground"
            >
              <Trash2 className="h-3.5 w-3.5 stroke-[1.5]" />
              <span className="hidden lg:inline">Clear Completed</span>
            </Button>
          </TooltipTrigger>
          <TooltipContent>Remove completed rows from queue</TooltipContent>
        </Tooltip>

        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant={queueMode === 'sequential' ? 'secondary' : 'ghost'}
              size="sm"
              aria-label={queueMode === 'sequential' ? 'Sequential Queue (1 at a time)' : 'Parallel Queue (3 at a time)'}
              onClick={onToggleQueueMode}
              className="h-7 px-2 text-xs gap-1.5 text-muted-foreground hover:text-foreground"
            >
              {queueMode === 'sequential' ? (
                <ListOrdered className="h-3.5 w-3.5 stroke-[1.5] text-primary" />
              ) : (
                <Layers className="h-3.5 w-3.5 stroke-[1.5]" />
              )}
              <span className="hidden md:inline">
                {queueMode === 'sequential' ? 'Sequential (1)' : 'Parallel (3)'}
              </span>
            </Button>
          </TooltipTrigger>
          <TooltipContent>
            {queueMode === 'sequential'
              ? 'Sequential: downloading 1 file at a time (click for Parallel)'
              : 'Parallel: downloading up to 3 files at once (click for Sequential)'}
          </TooltipContent>
        </Tooltip>

        <div className="h-4 w-px bg-border mx-0.5" />

        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={onOpenSpeedLimiter}
              className="h-7 px-2 font-mono text-[11px] tabular-nums"
            >
              <Gauge className="h-3.5 w-3.5 stroke-[1.5] text-muted-foreground" />
              <span>
                {stats.speed_limit_bps > 0
                  ? `${(stats.speed_limit_bps / (1024 * 1024)).toFixed(0)} MB/s`
                  : 'Unlimited'}
              </span>
            </Button>
          </TooltipTrigger>
          <TooltipContent>Configure bandwidth cap</TooltipContent>
        </Tooltip>

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="outline"
              size="icon-sm"
              title="More Tools"
              aria-label="More Tools"
            >
              <MoreHorizontal className="h-3.5 w-3.5 stroke-[1.5]" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-48">
            <DropdownMenuItem onClick={onOpenMediaSniffer}>
              <Radio className="h-3.5 w-3.5 stroke-[1.5]" />
              <span>Stream Sniffer</span>
            </DropdownMenuItem>
            <DropdownMenuItem onClick={onOpenBatchDownload}>
              <Layers className="h-3.5 w-3.5 stroke-[1.5]" />
              <span>Batch URLs</span>
              <DropdownMenuShortcut>Ctrl+B</DropdownMenuShortcut>
            </DropdownMenuItem>
            <DropdownMenuItem onClick={onOpenScheduleModal}>
              <Calendar className="h-3.5 w-3.5 stroke-[1.5]" />
              <span>Schedule Task</span>
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={onToggleMiniMode}>
              {isMiniMode ? (
                <Maximize2 className="h-3.5 w-3.5 stroke-[1.5]" />
              ) : (
                <Minimize2 className="h-3.5 w-3.5 stroke-[1.5]" />
              )}
              <span>{isMiniMode ? 'Restore Window' : 'Mini Floating Bar'}</span>
              <DropdownMenuShortcut>Ctrl+M</DropdownMenuShortcut>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>

        <Button
          type="button"
          size="sm"
          onClick={onOpenNewDownload}
          className="h-7 px-2.5 bg-primary hover:bg-primary/90 text-primary-foreground font-medium"
        >
          <Plus className="h-3.5 w-3.5 stroke-[2]" />
          <span>Add URL</span>
          <kbd className="ml-1 hidden lg:inline-flex items-center rounded bg-black/20 px-1 py-0.2 font-mono text-[9px] text-white/90">
            Ctrl+N
          </kbd>
        </Button>
      </div>
    </header>
  );
};
