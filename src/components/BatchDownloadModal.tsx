import React, { useState } from 'react';
import { Upload, Download } from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';

interface BatchDownloadModalProps {
  isOpen: boolean;
  onClose: () => void;
  onStartBatch: (items: { url: string; filename?: string; category?: string }[]) => void;
  isDark?: boolean;
}

export const BatchDownloadModal: React.FC<BatchDownloadModalProps> = ({
  isOpen,
  onClose,
  onStartBatch,
}) => {
  const [urlsText, setUrlsText] = useState('');

  if (!isOpen) return null;

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      const reader = new FileReader();
      reader.onload = (event) => {
        const content = event.target?.result as string;
        if (content) {
          setUrlsText((prev) => (prev ? `${prev}\n${content.trim()}` : content.trim()));
        }
      };
      reader.readAsText(file);
    }
  };

  const validLines = urlsText
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.startsWith('http://') || l.startsWith('https://') || l.startsWith('tg://') || /^@[a-zA-Z][a-zA-Z0-9_]{2,}$/.test(l));

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (validLines.length === 0) return;
    onStartBatch(validLines.map((url) => ({ url })));
    setUrlsText('');
    onClose();
  };

  return (
    <Dialog open={isOpen} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Batch URL Import</DialogTitle>
          <DialogDescription>
            Paste one HTTP/HTTPS URL per line or import from a .txt file.
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-3.5">
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <label className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
                URL List
              </label>
              <label className="cursor-pointer inline-flex items-center gap-1 text-[11px] text-primary hover:underline">
                <Upload className="h-3 w-3" />
                <span>Import .txt</span>
                <input type="file" accept=".txt" className="hidden" onChange={handleFileUpload} />
              </label>
            </div>
            <textarea
              required
              rows={7}
              value={urlsText}
              onChange={(e) => setUrlsText(e.target.value)}
              placeholder={'https://example.com/file1.zip\nhttps://example.com/file2.iso'}
              className="w-full p-2.5 text-xs font-mono rounded-md border border-input bg-background text-foreground outline-none focus-visible:border-ring resize-none"
            />
          </div>

          <div className="text-[11px] font-mono tabular-nums text-muted-foreground">
            Valid URLs detected: <span className="text-primary font-semibold">{validLines.length}</span>
          </div>

          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={validLines.length === 0}>
              <Download className="h-3.5 w-3.5 stroke-[1.5]" />
              <span>Queue {validLines.length} Downloads</span>
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
};
