import React, { useState } from 'react';
import { Check } from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';

interface SpeedLimiterModalProps {
  isOpen: boolean;
  currentLimitBps: number;
  onClose: () => void;
  onSaveLimit: (limitBps: number) => void;
  isDark?: boolean;
}

export const SpeedLimiterModal: React.FC<SpeedLimiterModalProps> = ({
  isOpen,
  currentLimitBps,
  onClose,
  onSaveLimit,
}) => {
  const [selectedMb, setSelectedMb] = useState<number>(
    currentLimitBps > 0 ? Math.round(currentLimitBps / (1024 * 1024)) : 0
  );

  if (!isOpen) return null;

  const presets = [
    { label: 'Unlimited', detail: 'Full link speed', value: 0 },
    { label: '5 MB/s', detail: 'Background low-impact', value: 5 },
    { label: '10 MB/s', detail: 'Standard cap', value: 10 },
    { label: '25 MB/s', detail: 'High throughput', value: 25 },
    { label: '50 MB/s', detail: 'Ultra cap', value: 50 },
  ];

  const handleSave = () => {
    onSaveLimit(selectedMb * 1024 * 1024);
    onClose();
  };

  return (
    <Dialog open={isOpen} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>Bandwidth Limiter</DialogTitle>
          <DialogDescription>
            Throttle aggregate network throughput across active workers.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-1.5">
          {presets.map((p) => {
            const isSelected = selectedMb === p.value;
            return (
              <button
                key={p.value}
                type="button"
                onClick={() => setSelectedMb(p.value)}
                className={`w-full px-3 py-2 rounded-md border flex items-center justify-between text-xs transition-colors ${
                  isSelected
                    ? 'border-primary bg-primary/10 text-foreground'
                    : 'border-border bg-background text-foreground hover:bg-muted/50'
                }`}
              >
                <div className="flex items-center gap-2">
                  <span className="font-mono font-medium tabular-nums">{p.label}</span>
                  <span className="text-[11px] text-muted-foreground">{p.detail}</span>
                </div>
                {isSelected && <Check className="h-3.5 w-3.5 text-primary" />}
              </button>
            );
          })}
        </div>

        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button type="button" onClick={handleSave}>
            Apply Limit
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
