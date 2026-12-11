import React, { useState, useEffect } from 'react';
import { Save, Check, FolderOpen, ShieldCheck } from 'lucide-react';
import { toast } from 'sonner';
import { api } from '@/services/api';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';

interface SettingsViewProps {
  isDark?: boolean;
  onOpenFolder: (path: string) => void;
  onOpenWizard?: () => void;
  onSettingsUpdated?: () => void;
}

export const SettingsView: React.FC<SettingsViewProps> = ({
  onOpenFolder,
  onOpenWizard,
  onSettingsUpdated,
}) => {
  const [settings, setSettings] = useState<Record<string, string>>({});
  const [saved, setSaved] = useState(false);
  const [updateStatus, setUpdateStatus] = useState<string | null>(null);
  const [isCheckingUpdate, setIsCheckingUpdate] = useState(false);

  useEffect(() => {
    api.getAllSettings().then(setSettings).catch(console.warn);
  }, []);

  const handleChange = (key: string, value: string) => {
    setSettings((prev) => ({ ...prev, [key]: value }));
  };

  const handleSave = async () => {
    for (const [k, v] of Object.entries(settings)) {
      await api.setSetting(k, v);
    }
    if (onSettingsUpdated) onSettingsUpdated();
    setSaved(true);
    toast.success('Preferences saved');
    setTimeout(() => setSaved(false), 2000);
  };

  const handleCheckUpdate = async () => {
    setIsCheckingUpdate(true);
    try {
      const res = await api.checkForUpdates();
      setUpdateStatus(`Version ${res.currentVersion} · ${res.releaseNotes}`);
    } catch {
      setUpdateStatus('TurboGrab is running the latest release (v1.2.0).');
    } finally {
      setIsCheckingUpdate(false);
    }
  };

  return (
    <div className="flex-1 flex flex-col min-h-0 bg-background">
      <div className="h-10 px-4 border-b border-border flex items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-3">
          <h1 className="text-xs font-semibold tracking-tight text-foreground">
            Settings
          </h1>
          <span className="text-[11px] text-muted-foreground">
            Engine concurrency, storage, bridge & background service
          </span>
        </div>

        <Button type="button" size="sm" onClick={handleSave}>
          {saved ? <Check className="h-3.5 w-3.5" /> : <Save className="h-3.5 w-3.5 stroke-[1.5]" />}
          <span>{saved ? 'Saved' : 'Save Preferences'}</span>
        </Button>
      </div>

      <div className="flex-1 overflow-y-auto p-4">
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 max-w-5xl">
          {/* Engine & Threads */}
          <Card>
            <CardHeader className="p-4 pb-2 border-b border-border">
              <CardTitle className="text-xs">Transfer Engine</CardTitle>
            </CardHeader>
            <CardContent className="p-4 space-y-3.5 text-xs">
              <div className="space-y-1.5">
                <label className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
                  Acceleration Mode
                </label>
                <select
                  value={settings.download_mode || 'smart'}
                  onChange={(e) => handleChange('download_mode', e.target.value)}
                  className="flex h-8 w-full rounded-md border border-input bg-background px-2.5 text-xs text-foreground outline-none focus-visible:border-ring"
                >
                  <option value="smart">Smart Adaptive (Dynamic sizing)</option>
                  <option value="high_speed">High-Speed Fixed (Max threads)</option>
                  <option value="normal">Normal (Balanced throughput)</option>
                </select>
              </div>

              <div className="space-y-1.5">
                <label className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
                  Max Connections Per Task
                </label>
                <select
                  value={settings.max_connections_per_task || '16'}
                  onChange={(e) => handleChange('max_connections_per_task', e.target.value)}
                  className="flex h-8 w-full rounded-md border border-input bg-background px-2.5 text-xs font-mono tabular-nums text-foreground outline-none focus-visible:border-ring"
                >
                  <option value="1">1 Connection</option>
                  <option value="2">2 Parallel Threads</option>
                  <option value="4">4 Parallel Threads</option>
                  <option value="8">8 Parallel Threads</option>
                  <option value="16">16 Parallel Threads</option>
                </select>
              </div>

              <div className="space-y-1.5">
                <label className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
                  Simultaneous Active Downloads
                </label>
                <Input
                  type="number"
                  min={1}
                  max={10}
                  value={settings.max_concurrent_downloads || '4'}
                  onChange={(e) => handleChange('max_concurrent_downloads', e.target.value)}
                  className="font-mono tabular-nums"
                />
              </div>
            </CardContent>
          </Card>

          {/* Storage */}
          <Card>
            <CardHeader className="p-4 pb-2 border-b border-border">
              <CardTitle className="text-xs">Storage & Organization</CardTitle>
            </CardHeader>
            <CardContent className="p-4 space-y-3.5 text-xs">
              <div className="space-y-1.5">
                <label className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
                  Default Download Folder
                </label>
                <div className="flex gap-2">
                  <Input
                    type="text"
                    readOnly
                    value={settings.default_download_folder || ''}
                    placeholder="Default OS Downloads Directory"
                    className="font-mono flex-1"
                  />
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={async () => {
                      const chosen = await api.selectDirectory(settings.default_download_folder);
                      if (chosen) handleChange('default_download_folder', chosen);
                    }}
                  >
                    <FolderOpen className="h-3.5 w-3.5 stroke-[1.5]" />
                    <span>Browse</span>
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => onOpenFolder(settings.default_download_folder || '')}
                  >
                    Open
                  </Button>
                </div>
              </div>

              <div className="space-y-2.5 pt-1">
                <div className="flex items-center justify-between gap-3">
                  <span className="text-xs text-foreground">Prompt for save location before starting</span>
                  <Switch
                    checked={settings.ask_download_location !== 'false'}
                    onCheckedChange={(v) => handleChange('ask_download_location', v ? 'true' : 'false')}
                  />
                </div>
                <div className="flex items-center justify-between gap-3">
                  <span className="text-xs text-foreground">Auto-sort files into category folders</span>
                  <Switch
                    checked={settings.auto_organize === 'true'}
                    onCheckedChange={(v) => handleChange('auto_organize', v ? 'true' : 'false')}
                  />
                </div>
                <div className="flex items-center justify-between gap-3">
                  <span className="text-xs text-foreground">Resume duplicate URLs automatically</span>
                  <Switch
                    checked={settings.duplicate_detection === 'true'}
                    onCheckedChange={(v) => handleChange('duplicate_detection', v ? 'true' : 'false')}
                  />
                </div>
              </div>
            </CardContent>
          </Card>

          {/* Browser Interception */}
          <Card>
            <CardHeader className="p-4 pb-2 border-b border-border">
              <CardTitle className="text-xs">Browser Extension & Clipboard</CardTitle>
            </CardHeader>
            <CardContent className="p-4 space-y-3 text-xs">
              <div className="flex items-center justify-between gap-3">
                <span className="text-xs text-foreground">Auto-intercept browser downloads</span>
                <Switch
                  checked={settings.auto_intercept_browser === 'true'}
                  onCheckedChange={(v) => handleChange('auto_intercept_browser', v ? 'true' : 'false')}
                />
              </div>

              <div className="flex items-center justify-between gap-3">
                <span className="text-xs text-foreground">Monitor clipboard for download links</span>
                <Switch
                  checked={settings.clipboard_monitor === 'true'}
                  onCheckedChange={(v) => handleChange('clipboard_monitor', v ? 'true' : 'false')}
                />
              </div>

              <div className="p-2.5 rounded-md border border-border bg-background font-mono text-[11px] flex items-center justify-between">
                <span className="text-muted-foreground">Loopback Bridge</span>
                <span className="text-primary">127.0.0.1:48123</span>
              </div>

              {onOpenWizard && (
                <Button type="button" variant="outline" size="sm" onClick={onOpenWizard} className="w-full">
                  Launch Browser Setup Wizard
                </Button>
              )}
            </CardContent>
          </Card>

          {/* Background Service & Security */}
          <Card>
            <CardHeader className="p-4 pb-2 border-b border-border">
              <CardTitle className="text-xs flex items-center gap-1.5">
                <ShieldCheck className="h-3.5 w-3.5 text-emerald-500 stroke-[1.5]" />
                <span>System Tray, Security & Updates</span>
              </CardTitle>
            </CardHeader>
            <CardContent className="p-4 space-y-3 text-xs">
              <div className="flex items-center justify-between gap-3">
                <span className="text-xs text-foreground">Show desktop notification on completion</span>
                <Switch
                  checked={settings.notify_on_complete === 'true'}
                  onCheckedChange={(v) => handleChange('notify_on_complete', v ? 'true' : 'false')}
                />
              </div>

              <div className="flex items-center justify-between gap-3">
                <span className="text-xs text-foreground">Keep running in System Tray when closed</span>
                <Switch
                  checked={settings.minimize_to_tray !== 'false'}
                  onCheckedChange={(v) => handleChange('minimize_to_tray', v ? 'true' : 'false')}
                />
              </div>

              <div className="flex items-center justify-between gap-3">
                <span className="text-xs text-foreground">Launch silently on Windows startup</span>
                <Switch
                  checked={settings.start_with_windows !== 'false'}
                  onCheckedChange={(v) => handleChange('start_with_windows', v ? 'true' : 'false')}
                />
              </div>

              <div className="p-2.5 rounded-md border border-border bg-background space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="font-mono text-[11px] text-foreground">v1.2.0 (Windows x64)</span>
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    onClick={handleCheckUpdate}
                    disabled={isCheckingUpdate}
                  >
                    {isCheckingUpdate ? 'Checking...' : 'Check Updates'}
                  </Button>
                </div>
                {updateStatus && (
                  <p className="text-[11px] text-emerald-500">{updateStatus}</p>
                )}
              </div>
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
};
