import React, { useState, useEffect, useMemo } from 'react';
import { Clock, Bell, AlertCircle } from 'lucide-react';
import { DownloadItem, ScheduledTask } from '@/types';
import { api } from '@/services/api';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

interface ScheduleDownloadModalProps {
  isOpen: boolean;
  onClose: () => void;
  downloads: DownloadItem[];
  onScheduled: () => void;
  isDark?: boolean;
}

export const ScheduleDownloadModal: React.FC<ScheduleDownloadModalProps> = ({
  isOpen,
  onClose,
  downloads,
  onScheduled,
}) => {
  const pausedOrQueued = useMemo(
    () => downloads.filter((d) => d.status === 'paused' || d.status === 'queued'),
    [downloads]
  );

  const [selectedDownloadId, setSelectedDownloadId] = useState(pausedOrQueued[0]?.id || '');
  const [scheduleTime, setScheduleTime] = useState('');
  const [stopTime, setStopTime] = useState('');
  const [actionOnComplete, setActionOnComplete] = useState<'notify' | 'shutdown' | 'sleep' | 'none'>('notify');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) {
      setScheduleTime('');
      setStopTime('');
      setActionOnComplete('notify');
      setError(null);
      return;
    }
    if (!selectedDownloadId || !pausedOrQueued.some((d) => d.id === selectedDownloadId)) {
      setSelectedDownloadId(pausedOrQueued[0]?.id || '');
    }
  }, [isOpen, pausedOrQueued, selectedDownloadId]);

  if (!isOpen) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const eligible = pausedOrQueued.find((d) => d.id === selectedDownloadId);
    if (!eligible) {
      setError('Please select a valid paused or queued download.');
      return;
    }
    if (!scheduleTime) {
      setError('Please select a scheduled start time.');
      return;
    }

    const timestamp = new Date(scheduleTime).getTime();
    if (isNaN(timestamp) || timestamp <= Date.now()) {
      setError('Scheduled start time must be in the future.');
      return;
    }

    let stopTimestamp: number | null = null;
    if (stopTime) {
      stopTimestamp = new Date(stopTime).getTime();
      if (isNaN(stopTimestamp) || stopTimestamp <= timestamp) {
        setError('Stop time must be after the scheduled start time.');
        return;
      }
    }

    const task: ScheduledTask = {
      id: 'sched_' + Date.now(),
      download_id: eligible.id,
      scheduled_time: timestamp,
      stop_time: stopTimestamp,
      action_on_complete: actionOnComplete,
      status: 'pending',
      created_at: Date.now(),
    };

    await api.addScheduledTask(task);
    onScheduled();
    onClose();
  };

  return (
    <Dialog open={isOpen} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Schedule Transfer</DialogTitle>
          <DialogDescription>
            Automate start/stop windows for paused or queued tasks.
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-3.5">
          {error && (
            <div className="flex items-center gap-2 p-2.5 rounded-md border border-red-500/30 bg-red-500/10 text-red-400 text-xs">
              <AlertCircle className="h-3.5 w-3.5 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          <div className="space-y-1.5">
            <label className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
              Paused or Queued Download
            </label>
            {pausedOrQueued.length === 0 ? (
              <div className="p-2.5 rounded-md border border-border bg-muted/40 text-xs text-muted-foreground">
                No paused or queued tasks available.
              </div>
            ) : (
              <select
                required
                value={selectedDownloadId}
                onChange={(e) => setSelectedDownloadId(e.target.value)}
                className="flex h-8 w-full rounded-md border border-input bg-background px-2.5 text-xs text-foreground outline-none focus-visible:border-ring"
              >
                {pausedOrQueued.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.filename} ({d.status})
                  </option>
                ))}
              </select>
            )}
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <label className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
                Start Time
              </label>
              <Input
                required
                type="datetime-local"
                value={scheduleTime}
                onChange={(e) => setScheduleTime(e.target.value)}
                className="font-mono"
              />
            </div>

            <div className="space-y-1.5">
              <label className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
                Stop Time (Optional)
              </label>
              <Input
                type="datetime-local"
                value={stopTime}
                onChange={(e) => setStopTime(e.target.value)}
                className="font-mono"
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <label className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
              Completion Action
            </label>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setActionOnComplete('notify')}
                className={`p-2 rounded-md border text-xs flex items-center gap-2 transition-colors ${
                  actionOnComplete === 'notify'
                    ? 'border-primary bg-primary/10 text-foreground font-medium'
                    : 'border-border bg-background text-muted-foreground hover:text-foreground'
                }`}
              >
                <Bell className="h-3.5 w-3.5 text-primary" />
                <span>Notify</span>
              </button>

              <button
                type="button"
                onClick={() => setActionOnComplete('none')}
                className={`p-2 rounded-md border text-xs flex items-center gap-2 transition-colors ${
                  actionOnComplete === 'none'
                    ? 'border-primary bg-primary/10 text-foreground font-medium'
                    : 'border-border bg-background text-muted-foreground hover:text-foreground'
                }`}
              >
                <Clock className="h-3.5 w-3.5" />
                <span>None</span>
              </button>
            </div>
          </div>

          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={pausedOrQueued.length === 0}>
              Confirm Schedule
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
};
