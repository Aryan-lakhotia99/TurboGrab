import React, { useState, useEffect } from 'react';
import { FolderTree, FolderOpen, Plus, Trash2, Check, Edit2 } from 'lucide-react';
import { CategoryItem } from '../types';
import { api } from '../services/api';

interface CategoriesViewProps {
  onOpenFolder: (path: string) => void;
  isDark: boolean;
}

export const CategoriesView: React.FC<CategoriesViewProps> = ({
  onOpenFolder,
  isDark,
}) => {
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

  const isAbsoluteFolder = (folder: string) => {
    return /^[a-zA-Z]:[\\/]/.test(folder) || folder.startsWith('/') || folder.startsWith('\\\\');
  };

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

    const exts = newExts.split(',').map(e => e.trim().replace('.', '').toLowerCase()).filter(Boolean);
    const cat: CategoryItem = {
      id: 'custom_' + Date.now(),
      name: trimmedName,
      extensions: exts,
      destination_folder: trimmedFolder,
      is_custom: true
    };

    await api.saveCategory(cat);
    setNewName('');
    setNewExts('');
    setNewFolder('');
    setFormError(null);
    setIsAdding(false);
    fetchCategories();
  };

  const handleDelete = async (id: string) => {
    await api.deleteCategory(id);
    fetchCategories();
  };

  return (
    <div className={`flex-1 flex flex-col h-full overflow-hidden p-6 space-y-4 ${
      isDark ? 'bg-gray-950 text-gray-100' : 'bg-genesis-background text-genesis-text-primary'
    }`}>
      {/* Header */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <div className="h-9 w-9 rounded-btn bg-genesis-primary/10 border border-genesis-primary/20 flex items-center justify-center text-genesis-primary">
            <FolderTree className="h-5 w-5" />
          </div>
          <div>
            <h1 className={`font-display font-bold text-lg ${isDark ? 'text-gray-100' : 'text-genesis-text-primary'}`}>
              Download Categories & Smart Sorting
            </h1>
            <p className={`text-xs ${isDark ? 'text-gray-400' : 'text-genesis-text-secondary'}`}>
              Configure automatic folder organization rules based on file extensions.
            </p>
          </div>
        </div>

        <button
          onClick={() => { setFormError(null); setIsAdding(true); }}
          className="px-3.5 py-2 text-xs font-medium text-white bg-genesis-primary hover:bg-genesis-primary-hover rounded-btn shadow-sm transition-all flex items-center gap-1.5"
        >
          <Plus className="h-3.5 w-3.5" />
          <span>New Category</span>
        </button>
      </div>

      {/* Categories Grid */}
      <div className="grid grid-cols-2 gap-4 overflow-y-auto flex-1">
        {categories.map((cat) => (
          <div
            key={cat.id}
            className={`p-4 rounded-card border shadow-sm flex flex-col justify-between space-y-3 ${
              isDark ? 'border-gray-800 bg-gray-900' : 'border-genesis-border bg-white'
            }`}
          >
            <div>
              <div className="flex items-center justify-between">
                <span className={`font-display font-bold text-sm ${isDark ? 'text-gray-100' : 'text-genesis-text-primary'}`}>
                  {cat.name}
                </span>
                {cat.is_custom && (
                  <button
                    onClick={() => handleDelete(cat.id)}
                    className="p-1 text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-950/30 rounded"
                    title="Delete Custom Category"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>

              <div className="mt-2 space-y-1 text-xs">
                <span className={`text-[11px] block ${isDark ? 'text-gray-400' : 'text-genesis-text-secondary'}`}>Target Folder:</span>
                <span className={`font-mono text-[11px] break-all block ${isDark ? 'text-gray-200' : 'text-genesis-text-primary'}`}>
                  {cat.destination_folder}
                </span>
              </div>
            </div>

            <div>
              <span className={`text-[10px] uppercase font-bold tracking-wider block mb-1 ${isDark ? 'text-gray-400' : 'text-genesis-text-secondary'}`}>
                Matched Extensions
              </span>
              <div className="flex flex-wrap gap-1">
                {cat.extensions.length === 0 ? (
                  <span className={`text-[10px] italic ${isDark ? 'text-gray-400' : 'text-genesis-text-secondary'}`}>All other extensions</span>
                ) : (
                  cat.extensions.map((ext) => (
                    <span
                      key={ext}
                      className={`px-1.5 py-0.5 rounded text-[10px] font-mono border font-medium ${
                        isDark ? 'bg-gray-950 border-gray-700 text-gray-300' : 'bg-genesis-background border-genesis-border'
                      }`}
                    >
                      .{ext}
                    </span>
                  ))
                )}
              </div>
            </div>

            <div className={`pt-2 border-t flex justify-end ${isDark ? 'border-gray-800' : 'border-genesis-border'}`}>
              <button
                onClick={() => onOpenFolder(cat.destination_folder)}
                className={`px-2.5 py-1 text-[11px] rounded border flex items-center gap-1 transition-all ${
                  isDark
                    ? 'border-gray-700 hover:bg-gray-800 text-gray-300'
                    : 'border-genesis-border hover:bg-genesis-muted text-genesis-text-secondary hover:text-genesis-text-primary'
                }`}
              >
                <FolderOpen className="h-3 w-3" />
                <span>Open Folder</span>
              </button>
            </div>
          </div>
        ))}
      </div>

      {/* Add Modal */}
      {isAdding && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-sm p-4">
          <form
            onSubmit={handleCreate}
            className={`w-full max-w-md rounded-card border shadow-genesis-modal p-6 space-y-4 ${
              isDark ? 'bg-gray-900 border-gray-800 text-gray-100' : 'bg-white border-genesis-border text-genesis-text-primary'
            }`}
          >
            <h3 className={`font-display font-bold text-base ${isDark ? 'text-gray-100' : 'text-genesis-text-primary'}`}>
              Create Custom Category
            </h3>

            {formError && (
              <div className={`p-2.5 rounded border text-xs ${
                isDark ? 'bg-red-950/50 border-red-900 text-red-200' : 'bg-red-50 border-red-200 text-red-700'
              }`}>
                {formError}
              </div>
            )}

            <div className="space-y-1">
              <label className={`text-xs font-semibold ${isDark ? 'text-gray-300' : 'text-genesis-text-secondary'}`}>Category Name</label>
              <input
                required
                type="text"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="e.g. 3D Models"
                className={`w-full px-3 py-2 text-xs rounded border outline-none focus:border-genesis-primary ${
                  isDark ? 'border-gray-700 bg-gray-950 text-gray-100' : 'border-genesis-border'
                }`}
              />
            </div>

            <div className="space-y-1">
              <label className={`text-xs font-semibold ${isDark ? 'text-gray-300' : 'text-genesis-text-secondary'}`}>Extensions (Comma separated)</label>
              <input
                type="text"
                value={newExts}
                onChange={(e) => setNewExts(e.target.value)}
                placeholder="obj, fbx, blend, stl"
                className={`w-full px-3 py-2 text-xs rounded border outline-none focus:border-genesis-primary ${
                  isDark ? 'border-gray-700 bg-gray-950 text-gray-100' : 'border-genesis-border'
                }`}
              />
            </div>

            <div className="space-y-1">
              <label className={`text-xs font-semibold ${isDark ? 'text-gray-300' : 'text-genesis-text-secondary'}`}>Target Folder</label>
              <div className="flex gap-2">
                <input
                  required
                  type="text"
                  value={newFolder}
                  onChange={(e) => { setNewFolder(e.target.value); if (formError) setFormError(null); }}
                  placeholder="Select an absolute destination folder..."
                  className={`flex-1 px-3 py-2 text-xs font-mono rounded border outline-none focus:border-genesis-primary ${
                    isDark ? 'border-gray-700 bg-gray-950 text-gray-100' : 'border-genesis-border'
                  }`}
                />
                <button
                  type="button"
                  onClick={handleBrowseFolder}
                  className={`px-3 py-2 text-xs font-medium rounded border flex items-center gap-1 shrink-0 ${
                    isDark ? 'border-gray-700 bg-gray-800 hover:bg-gray-700 text-gray-200' : 'border-genesis-border hover:bg-genesis-muted'
                  }`}
                >
                  <FolderOpen className="h-3.5 w-3.5 text-genesis-primary" />
                  <span>Browse...</span>
                </button>
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => { setFormError(null); setIsAdding(false); }}
                className={`px-4 py-2 text-xs rounded border ${
                  isDark ? 'border-gray-700 hover:bg-gray-800 text-gray-300' : 'border-genesis-border hover:bg-genesis-muted'
                }`}
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-4 py-2 text-xs font-medium text-white bg-genesis-primary hover:bg-genesis-primary-hover rounded"
              >
                Save Category
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
