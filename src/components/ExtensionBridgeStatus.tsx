import React, { useState, useEffect } from 'react';
import { ChevronUp, ChevronDown, Copy } from 'lucide-react';
import { api } from '../services/api';

interface ExtensionBridgeStatusProps {
  isDark?: boolean;
}

export const ExtensionBridgeStatus: React.FC<ExtensionBridgeStatusProps> = ({ isDark = false }) => {
  const [isOpen, setIsOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [bridgeStatus, setBridgeStatus] = useState<{ bound: boolean; status: string; port: number; pid?: number }>({
    bound: false,
    status: 'checking',
    port: 48123
  });

  useEffect(() => {
    let active = true;
    const poll = async () => {
      try {
        const res = await api.checkBridgeStatus();
        if (active) setBridgeStatus(res);
      } catch (_) {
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

  const copyPath = () => {
    navigator.clipboard?.writeText('chrome://extensions').catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <div className="fixed bottom-3 right-6 z-30 select-none">
      <div className={`rounded-panel border transition-all text-xs overflow-hidden ${
        isDark
          ? 'bg-gray-900 border-gray-800 text-gray-100 shadow-lg'
          : 'bg-white border-genesis-border shadow-genesis-flat hover:shadow-genesis-hover'
      }`}>
        <div
          onClick={() => setIsOpen(!isOpen)}
          className={`px-3 py-2 flex items-center gap-2.5 cursor-pointer ${
            isDark ? 'hover:bg-gray-800/70' : 'hover:bg-genesis-muted/50'
          }`}
        >
          <span className="relative flex h-2 w-2">
            {isOnline ? (
              <>
                <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75"></span>
                <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-500"></span>
              </>
            ) : (
              <span className="relative inline-flex rounded-full h-2 w-2 bg-amber-500"></span>
            )}
          </span>
          <span className={`font-semibold text-[11px] ${isDark ? 'text-gray-100' : 'text-genesis-text-primary'}`}>
            Extension Bridge: 127.0.0.1:{bridgeStatus.port || 48123}
          </span>
          <span className={`text-[10px] font-mono px-1.5 py-0.5 rounded-tag border ${
            isOnline
              ? 'bg-emerald-50 text-emerald-600 border-emerald-200 dark:bg-emerald-950/60 dark:text-emerald-300 dark:border-emerald-800'
              : 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/60 dark:text-amber-300 dark:border-amber-800'
          }`}>
            {isOnline ? 'ONLINE' : 'OFFLINE'}
          </span>
          {isOpen
            ? <ChevronDown className={`h-3.5 w-3.5 ${isDark ? 'text-gray-400' : 'text-genesis-text-secondary'}`} />
            : <ChevronUp className={`h-3.5 w-3.5 ${isDark ? 'text-gray-400' : 'text-genesis-text-secondary'}`} />}
        </div>

        {isOpen && (
          <div className={`p-3 border-t space-y-2 max-w-sm ${
            isDark ? 'border-gray-800 bg-gray-950' : 'border-genesis-border bg-genesis-background'
          }`}>
            <p className={`text-[11px] leading-normal ${isDark ? 'text-gray-400' : 'text-genesis-text-secondary'}`}>
              TurboGrab core engine is {isOnline ? 'listening' : 'inactive'} on loopback WebSocket port{' '}
              <code className="font-mono text-genesis-primary">{bridgeStatus.port || 48123}</code> and Native Messaging host.
            </p>
            <div className={`space-y-1 text-[11px] font-mono p-2 rounded-btn border ${
              isDark ? 'bg-gray-900 border-gray-800 text-gray-200' : 'bg-white border-genesis-border text-genesis-text-primary'
            }`}>
              <div className="flex items-center justify-between">
                <span>To load in Chrome/Brave/Edge:</span>
                <button onClick={copyPath} className="text-genesis-primary hover:underline text-[10px] flex items-center gap-1">
                  <Copy className="h-2.5 w-2.5" />
                  <span>{copied ? 'Copied' : 'chrome://extensions'}</span>
                </button>
              </div>
              <ol className={`list-decimal list-inside space-y-0.5 text-[10px] ${isDark ? 'text-gray-400' : 'text-genesis-text-secondary'}`}>
                <li>Enable "Developer mode"</li>
                <li>Click "Load unpacked"</li>
                <li>Select the <code className="text-genesis-primary">extension</code> folder</li>
              </ol>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
