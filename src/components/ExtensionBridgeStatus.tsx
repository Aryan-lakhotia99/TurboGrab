import React, { useState, useEffect } from 'react';
import { api } from '@/services/api';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';

interface ExtensionBridgeStatusProps {
  isDark?: boolean;
  onOpenBridgeView?: () => void;
  compact?: boolean;
}

export const ExtensionBridgeStatus: React.FC<ExtensionBridgeStatusProps> = ({
  onOpenBridgeView,
  compact = false,
}) => {
  const [bridgeStatus, setBridgeStatus] = useState<{
    bound: boolean;
    status: string;
    port: number;
    pid?: number;
  }>({
    bound: false,
    status: 'checking',
    port: 48123,
  });

  useEffect(() => {
    let active = true;
    const poll = async () => {
      try {
        const res = await api.checkBridgeStatus();
        if (active) setBridgeStatus(res);
      } catch {
        if (active) setBridgeStatus({ bound: false, status: 'offline', port: 48123 });
      }
    };
    poll();
    const id = setInterval(poll, 5000);
    return () => {
      active = false;
      clearInterval(id);
    };
  }, []);

  const isOnline = bridgeStatus.bound || bridgeStatus.status === 'online';
  const port = bridgeStatus.port || 48123;

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          onClick={onOpenBridgeView}
          className="w-full flex items-center justify-between gap-2 rounded-md border border-border bg-muted/40 hover:bg-muted/80 px-2.5 py-1.5 text-left transition-colors"
        >
          <div className="flex items-center gap-2 min-w-0">
            <span
              className={`h-1.5 w-1.5 rounded-full shrink-0 ${
                isOnline ? 'bg-emerald-500' : 'bg-zinc-500'
              }`}
            />
            <span className="text-[11px] font-medium text-foreground truncate">
              {isOnline ? 'Connected' : 'Disconnected'}
            </span>
          </div>
          {!compact && (
            <span className="font-mono text-[10px] text-muted-foreground tabular-nums shrink-0">
              :{port}
            </span>
          )}
          <span className="sr-only">Extension Bridge: 127.0.0.1:{port}</span>
        </button>
      </TooltipTrigger>
      <TooltipContent side="right">
        Extension Bridge: 127.0.0.1:{port} ({isOnline ? 'Connected' : 'Disconnected'})
      </TooltipContent>
    </Tooltip>
  );
};
