import React, { useState, useEffect } from 'react';
import { FolderOpen, Plus, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { CategoryItem } from '@/types';
import { api } from '@/services/api';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';

interface CategoriesViewProps {
  onOpenFolder: (path: string) => void;
  isDark?: boolean;
}

export const CategoriesView: React.FC<CategoriesViewProps> = ({ onOpenFolder }) => {
  const [categories, setCategories] = useState<CategoryItem[]>([]);
  const [isAdding, setIsAdding] = useState(false);
  const [newName, setNewName] = useState('');
  const [newExts, setNewExts] = useState('');
  const [newFolder, setNewFolder] = useState('');
  const [formError, setFormError] = useState<string | null>(null);

  const fetchCategories = async () => {
    try {
      const list = await api.getCategories();
      setCategories(list);
    } catch (e) {
      console.warn('Error fetching categories:', e);
    }
  };

  useEffect(() => {
    fetchCategories();
  }, []);

  const isAbsoluteFolder = (folder: string) =>
    /^[a-zA-Z]:[\\/]/.test(folder) || folder.startsWith('/') || folder.startsWith('\\\\');

  const handleBrowseFolder = async () => {
    const chosen = await api.selectDirectory(newFolder || undefined);
    if (chosen) {
      setNewFolder(chosen);
      setFormError(null);
    }
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    const trimmedName = newName.trim();
    const trimmedFolder = newFolder.trim();
    if (!trimmedName) {
      setFormError('Category name is required.');
      return;
    }
    if (!trimmedFolder || !isAbsoluteFolder(trimmedFolder)) {
      setFormError('Please select or enter an absolute target folder path.');
      return;
    }

    const exts = newExts
      .split(',')
      .map((ext) => ext.trim().replace('.', '').toLowerCase())
      .filter(Boolean);

    const cat: CategoryItem = {
      id: 'custom_' + Date.now(),
      name: trimmedName,
      extensions: exts,
      destination_folder: trimmedFolder,
      is_custom: true,
    };

    await api.saveCategory(cat);
    toast.success(`Category "${trimmedName}" saved`);
    setNewName('');
    setNewExts('');
    setNewFolder('');
    setFormError(null);
    setIsAdding(false);
    fetchCategories();
  };

  const handleDelete = async (id: string) => {
    await api.deleteCategory(id);
    toast.info('Custom category removed');
    fetchCategories();
  };

  return (
    <div className="flex-1 flex flex-col min-h-0 bg-background">
      <div className="h-10 px-4 border-b border-border flex items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-3">
          <h1 className="text-xs font-semibold tracking-tight text-foreground">
            Sorting Rules & Categories
          </h1>
          <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
            {categories.length} rules
          </span>
        </div>
        <Button
          type="button"
          size="sm"
          onClick={() => {
            setFormError(null);
            setIsAdding(true);
          }}
        >
          <Plus className="h-3.5 w-3.5 stroke-[1.5]" />
          <span>New Category</span>
        </Button>
      </div>

      <div className="flex-1 overflow-y-auto p-4">
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
          {categories.map((cat) => (
            <Card key={cat.id} className="justify-between">
              <CardHeader className="p-3.5 pb-2">
                <div className="flex items-center justify-between gap-2">
                  <CardTitle className="text-xs">{cat.name}</CardTitle>
                  {cat.is_custom && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      onClick={() => handleDelete(cat.id)}
                      className="text-muted-foreground hover:text-red-400"
                      title="Delete Custom Category"
                    >
                      <Trash2 className="h-3.5 w-3.5 stroke-[1.5]" />
                    </Button>
                  )}
                </div>
                <div className="font-mono text-[11px] text-muted-foreground break-all pt-1">
                  {cat.destination_folder}
                </div>
              </CardHeader>

              <CardContent className="p-3.5 pt-2 space-y-3">
                <div className="flex flex-wrap gap-1">
                  {cat.extensions.length === 0 ? (
                    <span className="text-[11px] text-muted-foreground">All unmatched extensions</span>
                  ) : (
                    cat.extensions.map((ext) => (
                      <Badge key={ext} variant="secondary" className="font-mono text-[10px]">
                        .{ext}
                      </Badge>
                    ))
                  )}
                </div>

                <div className="pt-2 border-t border-border flex justify-end">
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    onClick={() => onOpenFolder(cat.destination_folder)}
                  >
                    <FolderOpen className="h-3 w-3 stroke-[1.5]" />
                    <span>Open Folder</span>
                  </Button>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      </div>

      {isAdding && (
        <Dialog open={isAdding} onOpenChange={(open) => !open && setIsAdding(false)}>
          <DialogContent className="sm:max-w-md">
            <DialogHeader>
              <DialogTitle>New Category Rule</DialogTitle>
              <DialogDescription>
                Route matching file extensions automatically to a dedicated directory.
              </DialogDescription>
            </DialogHeader>

            <form onSubmit={handleCreate} className="space-y-3.5">
              {formError && (
                <div className="p-2.5 rounded-md border border-red-500/30 bg-red-500/10 text-red-400 text-xs">
                  {formError}
                </div>
              )}

              <div className="space-y-1.5">
                <label className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
                  Category Name
                </label>
                <Input
                  required
                  type="text"
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder="e.g. 3D Models"
                />
              </div>

              <div className="space-y-1.5">
                <label className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
                  Extensions (comma-separated)
                </label>
                <Input
                  type="text"
                  value={newExts}
                  onChange={(e) => setNewExts(e.target.value)}
                  placeholder="obj, fbx, blend, stl"
                  className="font-mono"
                />
              </div>

              <div className="space-y-1.5">
                <label className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
                  Target Folder
                </label>
                <div className="flex gap-2">
                  <Input
                    required
                    type="text"
                    value={newFolder}
                    onChange={(e) => {
                      setNewFolder(e.target.value);
                      if (formError) setFormError(null);
                    }}
                    placeholder="Select an absolute destination folder..."
                    className="font-mono flex-1"
                  />
                  <Button type="button" variant="outline" size="sm" onClick={handleBrowseFolder}>
                    <FolderOpen className="h-3.5 w-3.5 stroke-[1.5]" />
                    <span>Browse</span>
                  </Button>
                </div>
              </div>

              <DialogFooter>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => {
                    setFormError(null);
                    setIsAdding(false);
                  }}
                >
                  Cancel
                </Button>
                <Button type="submit">Save Category</Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
};
