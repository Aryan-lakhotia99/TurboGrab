import React, { useState, useEffect } from 'react';
import { Trash2, Plus } from 'lucide-react';
import { toast } from 'sonner';
import { ScheduledTask } from '@/types';
import { api } from '@/services/api';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';

interface ScheduledViewProps {
  onOpenScheduleModal: () => void;
  isDark?: boolean;
}

export const ScheduledView: React.FC<ScheduledViewProps> = ({ onOpenScheduleModal }) => {
  const [tasks, setTasks] = useState<ScheduledTask[]>([]);

  const fetchTasks = async () => {
    try {
      const list = await api.getScheduledTasks();
      setTasks(list);
    } catch (e) {
      console.warn('Error fetching scheduled tasks:', e);
    }
  };

  useEffect(() => {
    fetchTasks();
    const interval = setInterval(fetchTasks, 3000);
    return () => clearInterval(interval);
  }, []);

  const handleDelete = async (id: string) => {
    await api.deleteScheduledTask(id);
    toast.info('Scheduled task removed');
    fetchTasks();
  };

  return (
    <div className="flex-1 flex flex-col min-h-0 bg-background">
      <div className="h-10 px-4 border-b border-border flex items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-3">
          <h1 className="text-xs font-semibold tracking-tight text-foreground">
            Scheduled Tasks
          </h1>
          <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
            {tasks.length} scheduled
          </span>
        </div>

        <Button type="button" size="sm" onClick={onOpenScheduleModal}>
          <Plus className="h-3.5 w-3.5 stroke-[1.5]" />
          <span>Add Schedule</span>
        </Button>
      </div>

      <div className="flex-1 overflow-auto">
        <Table>
          <TableHeader className="sticky top-0 z-10 bg-background">
            <TableRow className="hover:bg-transparent">
              <TableHead>Target</TableHead>
              <TableHead>Start Time</TableHead>
              <TableHead>Post-Action</TableHead>
              <TableHead>Status</TableHead>
              <TableHead className="text-right">Cancel</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {tasks.length === 0 ? (
              <TableRow className="hover:bg-transparent">
                <TableCell colSpan={5} className="text-center py-12 text-muted-foreground">
                  No scheduled tasks. Click "Add Schedule" to automate a paused or queued download.
                </TableCell>
              </TableRow>
            ) : (
              tasks.map((t) => (
                <TableRow key={t.id} className="h-11">
                  <TableCell className="font-medium max-w-xs truncate text-foreground">
                    {t.filename || t.download_id}
                  </TableCell>
                  <TableCell className="font-mono text-[11px] tabular-nums text-primary">
                    {new Date(t.scheduled_time).toLocaleString()}
                  </TableCell>
                  <TableCell className="font-mono text-[11px] text-muted-foreground">
                    {t.action_on_complete === 'notify' ? 'Notify' : t.action_on_complete || 'None'}
                  </TableCell>
                  <TableCell>
                    <Badge variant="secondary" className="font-mono text-[10px]">
                      {t.status.toUpperCase()}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-right">
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      onClick={() => handleDelete(t.id)}
                      className="text-muted-foreground hover:text-red-400"
                      title="Cancel Schedule"
                    >
                      <Trash2 className="h-3.5 w-3.5 stroke-[1.5]" />
                    </Button>
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </div>
    </div>
  );
};
