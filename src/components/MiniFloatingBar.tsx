import React from 'react';
import { Zap, Play, Pause, Maximize2 } from 'lucide-react';
import { EngineStats } from '@/types';
import { formatSpeed } from '@/lib/format';
import { Button } from '@/components/ui/button';

interface MiniFloatingBarProps {
  stats: EngineStats;
  onRestore: () => void;
  onBulkPause: () => void;
  onBulkResume: () => void;
  isDark?: boolean;
}

export const MiniFloatingBar: React.FC<MiniFloatingBarProps> = ({
  stats,
  onRestore,
  onBulkPause,
  onBulkResume,
}) => {
  return (
    <div className="h-screen w-screen flex flex-col justify-between p-3.5 border border-border bg-card text-foreground select-none">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <div className="h-6 w-6 rounded bg-primary/15 border border-primary/30 flex items-center justify-center text-primary">
            <Zap className="h-3.5 w-3.5 stroke-[2]" />
          </div>
          <div>
            <span className="font-semibold text-xs tracking-tight block leading-tight">
              TurboGrab
            </span>
            <span className="font-mono text-[10px] tabular-nums text-muted-foreground">
              {stats.active_downloads} active
            </span>
          </div>
        </div>

        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          onClick={onRestore}
          title="Restore Window"
        >
          <Maximize2 className="h-3.5 w-3.5 stroke-[1.5]" />
        </Button>
      </div>

      <div className="p-2.5 rounded-md border border-border bg-background text-center">
        <span className="text-[10px] uppercase font-medium tracking-wider text-muted-foreground block">
          Throughput
        </span>
        <span className="font-mono font-semibold text-base tabular-nums text-primary">
          {formatSpeed(stats.global_speed_bps)}
        </span>
      </div>

      <div className="flex items-center gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={onBulkResume}
          className="flex-1"
        >
          <Play className="h-3 w-3 stroke-[1.5]" />
          <span>Resume</span>
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={onBulkPause}
          className="flex-1"
        >
          <Pause className="h-3 w-3 stroke-[1.5]" />
          <span>Pause</span>
        </Button>
      </div>
    </div>
  );
};
