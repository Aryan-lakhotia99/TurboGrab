import React, { useState, useEffect, useMemo } from 'react';
import { X, Calendar, Clock, Bell, AlertCircle } from 'lucide-react';
import { DownloadItem, ScheduledTask } from '../types';
import { api } from '../services/api';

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
  isDark = false,
}) => {
  const pausedOrQueued = useMemo(
    () => downloads.filter(d => d.status === 'paused' || d.status === 'queued'),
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
    if (!selectedDownloadId || !pausedOrQueued.some(d => d.id === selectedDownloadId)) {
      setSelectedDownloadId(pausedOrQueued[0]?.id || '');
    }
  }, [isOpen, pausedOrQueued, selectedDownloadId]);

  if (!isOpen) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const eligible = pausedOrQueued.find(d => d.id === selectedDownloadId);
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
      created_at: Date.now()
    };

    await api.addScheduledTask(task);
    onScheduled();
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-sm p-4">
      <div className={`w-full max-w-lg rounded-card border shadow-genesis-modal overflow-hidden animate-in fade-in zoom-in-95 duration-150 ${
        isDark ? 'bg-gray-900 border-gray-800 text-gray-100' : 'bg-white border-genesis-border text-genesis-text-primary'
      }`}>
        {/* Header */}
        <div className={`flex items-center justify-between px-6 py-4 border-b ${
          isDark ? 'border-gray-800 bg-gray-950' : 'border-genesis-border bg-genesis-background'
        }`}>
          <div className="flex items-center gap-2.5">
            <div className="h-8 w-8 rounded-btn bg-genesis-primary flex items-center justify-center text-white">
              <Calendar className="h-4 w-4" />
            </div>
            <div>
              <h2 className={`font-display font-bold text-base ${isDark ? 'text-gray-100' : 'text-genesis-text-primary'}`}>
                Schedule Download Task
              </h2>
              <p className={`text-xs ${isDark ? 'text-gray-400' : 'text-genesis-text-secondary'}`}>
                Set exact start/stop times and post-transfer automation rules.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className={`p-1 rounded-btn transition-all ${
              isDark ? 'text-gray-400 hover:text-gray-200 hover:bg-gray-800' : 'text-genesis-text-secondary hover:text-genesis-text-primary hover:bg-genesis-muted'
            }`}
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Body */}
        <form onSubmit={handleSubmit} className="p-6 space-y-4">
          {error && (
            <div className={`flex items-center gap-2 p-3 rounded border text-xs ${
              isDark ? 'bg-red-950/50 border-red-900 text-red-200' : 'bg-red-50 border-red-200 text-red-700'
            }`}>
              <AlertCircle className="h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          <div className="space-y-1.5">
            <label className={`text-xs font-semibold uppercase tracking-wider ${isDark ? 'text-gray-400' : 'text-genesis-text-secondary'}`}>
              Select Paused or Queued Download
            </label>
            {pausedOrQueued.length === 0 ? (
              <div className={`p-3 rounded border text-xs ${
                isDark ? 'bg-amber-950/40 border-amber-900 text-amber-200' : 'bg-amber-50 border-amber-200 text-amber-800'
              }`}>
                No paused or queued downloads found. Please add or pause a download first.
              </div>
            ) : (
              <select
                required
                value={selectedDownloadId}
                onChange={(e) => setSelectedDownloadId(e.target.value)}
                className={`w-full px-3 py-2 text-xs rounded border outline-none focus:border-genesis-primary ${
                  isDark ? 'border-gray-700 bg-gray-950 text-gray-100' : 'border-genesis-border bg-genesis-background'
                }`}
              >
                {pausedOrQueued.map(d => (
                  <option key={d.id} value={d.id}>
                    {d.filename} ({d.status})
                  </option>
                ))}
              </select>
            )}
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <label className={`text-xs font-semibold uppercase tracking-wider ${isDark ? 'text-gray-400' : 'text-genesis-text-secondary'}`}>
                Scheduled Start Time
              </label>
              <input
                required
                type="datetime-local"
                value={scheduleTime}
                onChange={(e) => setScheduleTime(e.target.value)}
                className={`w-full px-3 py-2 text-xs font-mono rounded border outline-none focus:border-genesis-primary ${
                  isDark ? 'border-gray-700 bg-gray-950 text-gray-100' : 'border-genesis-border bg-genesis-background'
                }`}
              />
            </div>

            <div className="space-y-1.5">
              <label className={`text-xs font-semibold uppercase tracking-wider ${isDark ? 'text-gray-400' : 'text-genesis-text-secondary'}`}>
                Stop Time (Optional)
              </label>
              <input
                type="datetime-local"
                value={stopTime}
                onChange={(e) => setStopTime(e.target.value)}
                className={`w-full px-3 py-2 text-xs font-mono rounded border outline-none focus:border-genesis-primary ${
                  isDark ? 'border-gray-700 bg-gray-950 text-gray-100' : 'border-genesis-border bg-genesis-background'
                }`}
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <label className={`text-xs font-semibold uppercase tracking-wider ${isDark ? 'text-gray-400' : 'text-genesis-text-secondary'}`}>
              Action After Download Finishes
            </label>
            <div className="grid grid-cols-2 gap-2">
              <label
                onClick={() => setActionOnComplete('notify')}
                className={`p-2.5 rounded border text-xs cursor-pointer flex items-center gap-2 ${
                  actionOnComplete === 'notify'
                    ? 'border-genesis-primary bg-indigo-50/50 dark:bg-indigo-950/40 font-semibold'
                    : isDark ? 'border-gray-700' : 'border-genesis-border'
                }`}
              >
                <Bell className="h-4 w-4 text-genesis-primary" />
                <span>Show Notification</span>
              </label>

              <label
                onClick={() => setActionOnComplete('none')}
                className={`p-2.5 rounded border text-xs cursor-pointer flex items-center gap-2 ${
                  actionOnComplete === 'none'
                    ? 'border-genesis-primary bg-indigo-50/50 dark:bg-indigo-950/40 font-semibold'
                    : isDark ? 'border-gray-700' : 'border-genesis-border'
                }`}
              >
                <Clock className="h-4 w-4 text-gray-500" />
                <span>Do Nothing</span>
              </label>
            </div>
          </div>

          <div className={`flex items-center justify-end gap-3 pt-4 border-t ${isDark ? 'border-gray-800' : 'border-genesis-border'}`}>
            <button
              type="button"
              onClick={onClose}
              className={`px-4 py-2 text-xs font-medium rounded-btn border transition-all ${
                isDark
                  ? 'border-gray-700 bg-gray-800 text-gray-300 hover:bg-gray-700'
                  : 'border-genesis-border bg-white text-genesis-text-secondary hover:text-genesis-text-primary hover:bg-genesis-muted'
              }`}
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={pausedOrQueued.length === 0}
              className="px-5 py-2 text-xs font-medium text-white bg-genesis-primary hover:bg-genesis-primary-hover rounded-btn shadow-sm transition-all disabled:opacity-50"
            >
              Confirm Schedule
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
