import React, { useState, useEffect } from 'react';
import {
  Globe,
  CheckCircle2,
  AlertCircle,
  ExternalLink,
  ShieldCheck,
  RefreshCw,
  FolderOpen,
  Download,
  Terminal,
} from 'lucide-react';
import { toast } from 'sonner';
import { api } from '@/services/api';
import { DetectedBrowser } from '@/types';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';

interface BrowserIntegrationViewProps {
  isDark?: boolean;
  onOpenWizard?: () => void;
}

export const BrowserIntegrationView: React.FC<BrowserIntegrationViewProps> = ({
  onOpenWizard,
}) => {
  const [browsers, setBrowsers] = useState<DetectedBrowser[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [registerStatus, setRegisterStatus] = useState<string | null>(null);
  const [activeMessage, setActiveMessage] = useState<string | null>(null);
  const [extensionPath, setExtensionPath] = useState<string>('');
  const [extensionIdInput, setExtensionIdInput] = useState<string>('');

  const fetchBrowsers = async () => {
    setIsLoading(true);
    try {
      const [detected, extP, settings] = await Promise.all([
        api.detectBrowsers(),
        api.getExtensionPath(),
        api.getAllSettings(),
      ]);
      setBrowsers(detected);
      setExtensionPath(extP);
      if (settings && settings.chrome_extension_id && !extensionIdInput) {
        setExtensionIdInput(settings.chrome_extension_id);
      }
    } catch (err) {
      console.error('Error detecting browsers:', err);
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    fetchBrowsers();
  }, []);

  const handleOpenExtensionFolder = async () => {
    try {
      const res = await api.openExtensionFolder();
      if (res && res.path) {
        setActiveMessage(`Opened extension folder: ${res.path}`);
        toast.info('Opened extension directory');
      }
    } catch {}
    setTimeout(() => setActiveMessage(null), 4000);
  };

  const handleExportToDownloads = async () => {
    setActiveMessage('Exporting extension to Downloads...');
    try {
      const res = await api.exportExtensionToDownloads();
      if (res && res.success) {
        const msg = `Exported to ${res.path || 'Downloads/TurboGrab-Extension'}`;
        setActiveMessage(msg);
        toast.success(msg);
      }
    } catch {}
    setTimeout(() => setActiveMessage(null), 4000);
  };

  const handleRegisterNativeHost = async () => {
    setRegisterStatus('Registering OS Native Host keys...');
    try {
      const results = await api.registerNativeHost(extensionIdInput.trim() || undefined);
      const allOk = results.every((r: any) => r.success);
      const needsId = results.some((r: any) => r.needsExtensionId);
      if (allOk) {
        setRegisterStatus('Native Messaging Host registered for all detected browsers.');
        toast.success('Native Messaging Host registered');
      } else if (needsId) {
        setRegisterStatus('Firefox registered. Enter your 32-character Chromium Extension ID below for Chrome/Edge.');
        toast.info('Enter Chromium Extension ID to complete Chrome/Edge registration');
      } else {
        setRegisterStatus('Registration partially completed.');
      }
      fetchBrowsers();
    } catch (err: any) {
      const msg = `Registration failed: ${err.message}`;
      setRegisterStatus(msg);
      toast.error(msg);
    }
    setTimeout(() => setRegisterStatus(null), 5000);
  };

  const handleLaunchBrowser = async (b: DetectedBrowser) => {
    setActiveMessage(`Launching ${b.name} with extension...`);
    try {
      await api.launchBrowserExtension(b.id);
    } catch {}
    setTimeout(() => setActiveMessage(null), 3000);
  };

  const handleOpenStore = async (b: DetectedBrowser) => {
    await api.openExternalUrl(b.storeUrl);
  };

  return (
    <div className="flex-1 flex flex-col min-h-0 bg-background">
      <div className="h-10 px-4 border-b border-border flex items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-3">
          <h1 className="text-xs font-semibold tracking-tight text-foreground">
            Browser Integration
          </h1>
          <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
            {browsers.filter((b) => b.isInstalled).length} of {browsers.length} detected
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          {onOpenWizard && (
            <Button type="button" size="xs" onClick={onOpenWizard}>
              Setup Wizard
            </Button>
          )}
          <Button type="button" variant="outline" size="xs" onClick={fetchBrowsers} disabled={isLoading}>
            <RefreshCw className={`h-3 w-3 ${isLoading ? 'animate-spin' : ''}`} />
            <span>Scan</span>
          </Button>
          <Button type="button" variant="outline" size="xs" onClick={handleRegisterNativeHost}>
            <ShieldCheck className="h-3 w-3 text-emerald-500" />
            <span>Register Native Host</span>
          </Button>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto p-4 space-y-4">
        {registerStatus && (
          <div className="px-3 py-2 rounded-md border border-emerald-500/30 bg-emerald-500/10 text-emerald-500 text-xs flex items-center gap-2">
            <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
            <span>{registerStatus}</span>
          </div>
        )}

        {activeMessage && (
          <div className="px-3 py-2 rounded-md border border-primary/30 bg-primary/10 text-primary text-xs">
            {activeMessage}
          </div>
        )}

        {/* Detected Browsers Table */}
        <Card>
          <CardHeader className="p-3.5 pb-2 border-b border-border flex-row items-center justify-between">
            <CardTitle className="text-xs">Detected Browsers</CardTitle>
            <span className="font-mono text-[10px] text-muted-foreground">127.0.0.1:48123</span>
          </CardHeader>
          <Table>
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead>Browser</TableHead>
                <TableHead>Install Status</TableHead>
                <TableHead>Native Messaging Host</TableHead>
                <TableHead className="text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {browsers.map((b) => (
                <TableRow key={b.id} className="h-11">
                  <TableCell>
                    <div className="flex items-center gap-2">
                      <Globe className="h-3.5 w-3.5 text-primary stroke-[1.5]" />
                      <div>
                        <span className="font-medium text-foreground block leading-tight">{b.name}</span>
                        <span className="text-[10px] text-muted-foreground">
                          {b.type === 'chromium' ? 'Manifest V3' : 'WebExtensions'}
                        </span>
                      </div>
                    </div>
                  </TableCell>
                  <TableCell>
                    {b.isInstalled ? (
                      <Badge variant="success">Installed</Badge>
                    ) : (
                      <Badge variant="secondary">Not Found</Badge>
                    )}
                  </TableCell>
                  <TableCell>
                    {b.isHostRegistered ? (
                      <Badge variant="default" className="font-mono">
                        com.turbograb.host
                      </Badge>
                    ) : (
                      <Badge variant="secondary" className="gap-1">
                        <AlertCircle className="h-3 w-3" />
                        <span>Unregistered</span>
                      </Badge>
                    )}
                  </TableCell>
                  <TableCell className="text-right">
                    <div className="flex items-center justify-end gap-1.5">
                      {b.isInstalled ? (
                        <>
                          <Button type="button" size="xs" onClick={() => handleLaunchBrowser(b)}>
                            Launch
                          </Button>
                          <Button
                            type="button"
                            variant="outline"
                            size="icon-xs"
                            onClick={() => handleOpenStore(b)}
                            title="Open Store Page"
                          >
                            <ExternalLink className="h-3 w-3" />
                          </Button>
                        </>
                      ) : (
                        <Button type="button" variant="outline" size="xs" onClick={() => handleOpenStore(b)}>
                          Get Browser
                        </Button>
                      )}
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Card>

        {/* Manual / Unpacked Extension Loading */}
        <Card>
          <CardHeader className="p-4 pb-2 flex-row items-center justify-between gap-2">
            <div>
              <CardTitle className="text-xs flex items-center gap-1.5">
                <Terminal className="h-3.5 w-3.5 text-primary stroke-[1.5]" />
                <span>Unpacked Extension & Host Binding</span>
              </CardTitle>
            </div>
            <div className="flex items-center gap-2">
              <Button type="button" variant="outline" size="xs" onClick={handleOpenExtensionFolder}>
                <FolderOpen className="h-3 w-3 stroke-[1.5]" />
                <span>Open Folder</span>
              </Button>
              <Button type="button" size="xs" onClick={handleExportToDownloads}>
                <Download className="h-3 w-3 stroke-[1.5]" />
                <span>Export to Downloads</span>
              </Button>
            </div>
          </CardHeader>
          <CardContent className="p-4 pt-2 space-y-3 text-xs">
            <div className="p-2.5 rounded-md border border-border bg-background font-mono text-[11px] text-primary select-all break-all">
              {extensionPath || 'Downloads\\TurboGrab-Extension'}
            </div>

            <div className="flex gap-2">
              <Input
                type="text"
                value={extensionIdInput}
                onChange={(e) => setExtensionIdInput(e.target.value)}
                placeholder="Paste 32-letter Chromium Extension ID from chrome://extensions..."
                className="font-mono flex-1"
              />
              <Button type="button" variant="outline" size="sm" onClick={handleRegisterNativeHost}>
                Save ID & Register
              </Button>
            </div>

            <ol className="list-decimal list-inside text-[11px] text-muted-foreground space-y-1">
              <li>Open <code className="text-foreground">chrome://extensions</code> or <code className="text-foreground">edge://extensions</code>.</li>
              <li>Enable <strong className="text-foreground">Developer mode</strong> and select <strong className="text-foreground">Load unpacked</strong>.</li>
              <li>Select the <code className="text-primary">extension</code> folder shown above.</li>
            </ol>
          </CardContent>
        </Card>
      </div>
    </div>
  );
};
