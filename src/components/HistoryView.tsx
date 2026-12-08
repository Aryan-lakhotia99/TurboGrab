import React, { useState, useEffect } from 'react';
import {
  Search,
  Trash2,
  FileCode,
  FolderOpen,
  RefreshCw,
  Download,
} from 'lucide-react';
import { toast } from 'sonner';
import { HistoryItem } from '@/types';
import { api } from '@/services/api';
import { formatBytes } from '@/lib/format';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Badge } from '@/components/ui/badge';

interface HistoryViewProps {
  onReDownload: (url: string) => void;
  onOpenFolder: (path: string) => void;
  isDark?: boolean;
}

export const HistoryView: React.FC<HistoryViewProps> = ({
  onReDownload,
  onOpenFolder,
}) => {
  const [history, setHistory] = useState<HistoryItem[]>([]);
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('all');
  const [loading, setLoading] = useState(false);

  const fetchHistory = async () => {
    setLoading(true);
    try {
      const items = await api.getHistory(search, category);
      setHistory(items);
    } catch (e) {
      console.warn('Error fetching history:', e);
    }
    setLoading(false);
  };

  useEffect(() => {
    fetchHistory();
  }, [search, category]);

  const handleClear = async () => {
    if (confirm('Clear download history records? Files on disk will remain untouched.')) {
      await api.clearHistory();
      toast.info('Download history cleared');
      fetchHistory();
    }
  };

  const handleExport = () => {
    const dataStr = 'data:text/json;charset=utf-8,' + encodeURIComponent(JSON.stringify(history, null, 2));
    const downloadAnchor = document.createElement('a');
    downloadAnchor.setAttribute('href', dataStr);
    downloadAnchor.setAttribute('download', `turbograb_history_${Date.now()}.json`);
    document.body.appendChild(downloadAnchor);
    downloadAnchor.click();
    downloadAnchor.remove();
    toast.success('Exported history JSON');
  };

  return (
    <div className="flex-1 flex flex-col min-h-0 bg-background">
      <div className="h-10 px-4 border-b border-border flex items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-3">
          <h1 className="text-xs font-semibold tracking-tight text-foreground">
            Download History
          </h1>
          <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
            {history.length} records
          </span>
        </div>

        <div className="flex items-center gap-2">
          <Button type="button" variant="outline" size="xs" onClick={handleExport}>
            <Download className="h-3 w-3 stroke-[1.5]" />
            <span>Export JSON</span>
          </Button>
          <Button type="button" variant="destructive" size="xs" onClick={handleClear}>
            <Trash2 className="h-3 w-3 stroke-[1.5]" />
            <span>Clear History</span>
          </Button>
        </div>
      </div>

      <div className="px-4 py-2.5 border-b border-border flex items-center gap-2 shrink-0 bg-card/40">
        <div className="relative flex-1 max-w-sm">
          <Search className="h-3.5 w-3.5 text-muted-foreground absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <Input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filter history by filename or URL..."
            className="h-7 pl-8 text-xs"
          />
        </div>

        <select
          value={category}
          onChange={(e) => setCategory(e.target.value)}
          className="h-7 rounded-md border border-input bg-background px-2.5 text-xs text-foreground outline-none focus-visible:border-ring"
        >
          <option value="all">All Categories</option>
          <option value="Videos">Videos</option>
          <option value="Music">Music</option>
          <option value="Documents">Documents</option>
          <option value="Compressed Files">Compressed</option>
          <option value="Programs">Programs</option>
          <option value="Images">Images</option>
          <option value="Other Files">Other</option>
        </select>
      </div>

      <div className="flex-1 overflow-auto">
        <Table>
          <TableHeader className="sticky top-0 z-10 bg-background">
            <TableRow className="hover:bg-transparent">
              <TableHead>Filename</TableHead>
              <TableHead>Category</TableHead>
              <TableHead className="text-right">Size</TableHead>
              <TableHead>Completed</TableHead>
              <TableHead>SHA-256</TableHead>
              <TableHead className="text-right">Actions</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {history.length === 0 ? (
              <TableRow className="hover:bg-transparent">
                <TableCell colSpan={6} className="text-center py-12 text-muted-foreground">
                  {loading ? 'Loading history...' : 'No completed download records.'}
                </TableCell>
              </TableRow>
            ) : (
              history.map((item) => (
                <TableRow key={item.id} className="h-11">
                  <TableCell className="max-w-xs">
                    <div className="flex items-center gap-2 min-w-0">
                      <FileCode className="h-3.5 w-3.5 text-primary shrink-0 stroke-[1.5]" />
                      <span className="truncate font-medium text-foreground" title={item.filename}>
                        {item.filename}
                      </span>
                    </div>
                  </TableCell>
                  <TableCell>
                    <Badge variant="secondary" className="font-mono text-[10px]">
                      {item.category || 'Other'}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-right font-mono text-[11px] tabular-nums">
                    {formatBytes(item.file_size)}
                  </TableCell>
                  <TableCell className="font-mono text-[11px] tabular-nums text-muted-foreground">
                    {new Date(item.completed_at).toLocaleString()}
                  </TableCell>
                  <TableCell className="font-mono text-[10px] text-muted-foreground max-w-[130px] truncate" title={item.checksum_sha256 || 'N/A'}>
                    {item.checksum_sha256 || '--'}
                  </TableCell>
                  <TableCell className="text-right">
                    <div className="flex items-center justify-end gap-1">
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
                        onClick={() => onReDownload(item.url)}
                        title="Download Again"
                      >
                        <RefreshCw className="h-3.5 w-3.5 stroke-[1.5] text-primary" />
                      </Button>
                    </div>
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
