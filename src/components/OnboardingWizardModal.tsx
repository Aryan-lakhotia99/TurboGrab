import React, { useState, useEffect } from 'react';
import {
  Globe,
  CheckCircle2,
  ExternalLink,
  ShieldCheck,
  RefreshCw,
  ArrowRight,
  ArrowLeft,
  Check,
  Monitor,
  Cpu,
  Play,
} from 'lucide-react';
import { api } from '@/services/api';
import { DetectedBrowser, SystemInfo } from '@/types';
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
import { Progress } from '@/components/ui/progress';
import { Badge } from '@/components/ui/badge';

interface OnboardingWizardModalProps {
  isOpen: boolean;
  onClose: () => void;
  isDark?: boolean;
}

export const OnboardingWizardModal: React.FC<OnboardingWizardModalProps> = ({
  isOpen,
  onClose,
}) => {
  const [currentStep, setCurrentStep] = useState<number>(1);
  const [systemInfo, setSystemInfo] = useState<SystemInfo | null>(null);
  const [browsers, setBrowsers] = useState<DetectedBrowser[]>([]);
  const [selectedBrowserIds, setSelectedBrowserIds] = useState<string[]>([]);
  const [isRegistering, setIsRegistering] = useState<boolean>(false);
  const [registerResult, setRegisterResult] = useState<string | null>(null);
  const [isTestingConnection, setIsTestingConnection] = useState<boolean>(false);
  const [connectionStatus, setConnectionStatus] = useState<'checking' | 'connected' | 'offline'>('checking');
  const [connectionDetails, setConnectionDetails] = useState<any>(null);
  const [extensionIdInput, setExtensionIdInput] = useState<string>('');

  useEffect(() => {
    if (isOpen) {
      loadSystemAndBrowsers();
    }
  }, [isOpen]);

  const loadSystemAndBrowsers = async () => {
    try {
      const [sys, bList, settings] = await Promise.all([
        api.getSystemInfo(),
        api.detectBrowsers(),
        api.getAllSettings(),
      ]);
      setSystemInfo(sys);
      setBrowsers(bList);
      if (settings && settings.chrome_extension_id) {
        setExtensionIdInput(settings.chrome_extension_id);
      }
      const installed = bList.filter((b) => b.isInstalled).map((b) => b.id);
      setSelectedBrowserIds(installed.length > 0 ? installed : ['chrome']);
    } catch (err) {
      console.error('Error loading onboarding metadata:', err);
    }
  };

  const handleToggleBrowser = (id: string) => {
    if (selectedBrowserIds.includes(id)) {
      if (selectedBrowserIds.length > 1) {
        setSelectedBrowserIds(selectedBrowserIds.filter((bId) => bId !== id));
      }
    } else {
      setSelectedBrowserIds([...selectedBrowserIds, id]);
    }
  };

  const handleRegisterHost = async () => {
    setIsRegistering(true);
    setRegisterResult('Registering Native Messaging Host keys...');
    try {
      const results = await api.registerNativeHost(extensionIdInput.trim() || undefined);
      const allOk = results.every((r: any) => r.success);
      const needsId = results.some((r: any) => r.needsExtensionId);
      if (allOk) {
        setRegisterResult('Native Messaging Host registered.');
      } else if (needsId) {
        setRegisterResult('Firefox registered. Enter your 32-character Chromium Extension ID for Chrome/Edge.');
      } else {
        setRegisterResult('Registration partially completed.');
      }
      const refreshed = await api.detectBrowsers();
      setBrowsers(refreshed);
    } catch (err: any) {
      setRegisterResult(`Registration error: ${err.message}`);
    } finally {
      setIsRegistering(false);
    }
  };

  const testConnection = async () => {
    setIsTestingConnection(true);
    setConnectionStatus('checking');
    try {
      const data = await api.checkBridgeStatus();
      setConnectionDetails(data);
      setConnectionStatus(data && (data.bound || data.status === 'online') ? 'connected' : 'offline');
    } catch {
      setConnectionStatus('offline');
      setConnectionDetails(null);
    } finally {
      setIsTestingConnection(false);
    }
  };

  const handleFinish = () => {
    try {
      localStorage.setItem('turbograb_onboarding_completed', 'true');
    } catch {}
    onClose();
  };

  if (!isOpen) return null;

  return (
    <Dialog open={isOpen} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-xl max-h-[88vh] flex flex-col">
        <DialogHeader>
          <div className="flex items-center justify-between pr-6">
            <div>
              <DialogTitle>TurboEXE 1.1 Setup Wizard</DialogTitle>
              <DialogDescription className="font-mono text-[11px] tabular-nums mt-0.5">
                Step {currentStep} of 6 · Browser Integration
              </DialogDescription>
            </div>
            <Button type="button" variant="ghost" size="xs" onClick={handleFinish}>
              Skip Setup
            </Button>
          </div>
          <Progress value={(currentStep / 6) * 100} className="h-1 mt-2" />
        </DialogHeader>

        <div className="flex-1 overflow-y-auto py-2 space-y-4">
          {currentStep === 1 && (
            <div className="space-y-3 py-2">
              <h3 className="text-sm font-semibold tracking-tight text-foreground">
                Welcome to TurboGrab
              </h3>
              <p className="text-xs text-muted-foreground">
                Configure your Windows local bridge and link Chromium or Firefox extensions for instant URL interception and stream capture.
              </p>
              <div className="p-3 rounded-md border border-border bg-background space-y-1.5">
                <div className="flex items-center gap-2 text-xs font-medium text-foreground">
                  <ShieldCheck className="h-3.5 w-3.5 text-primary stroke-[1.5]" />
                  <span>Local Native Bridge Architecture</span>
                </div>
                <p className="text-[11px] text-muted-foreground">
                  All transfers stay local on 127.0.0.1:48123 using multi-connection HTTP Range workers and local FFmpeg A/V remuxing.
                </p>
              </div>
            </div>
          )}

          {currentStep === 2 && (
            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <div className="p-3 rounded-md border border-border bg-background flex items-center gap-2.5">
                  <Monitor className="h-4 w-4 text-primary stroke-[1.5]" />
                  <div>
                    <span className="text-[10px] uppercase tracking-wider text-muted-foreground block">OS</span>
                    <span className="text-xs font-medium">{systemInfo?.osName || 'Windows'}</span>
                  </div>
                </div>
                <div className="p-3 rounded-md border border-border bg-background flex items-center gap-2.5">
                  <Cpu className="h-4 w-4 text-primary stroke-[1.5]" />
                  <div>
                    <span className="text-[10px] uppercase tracking-wider text-muted-foreground block">Runtime</span>
                    <span className="text-xs font-mono uppercase">{systemInfo?.arch || 'x64'}</span>
                  </div>
                </div>
              </div>

              <div className="p-3 rounded-md border border-border bg-background space-y-2">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium">Detected Browsers</span>
                  <span className="font-mono text-[11px] tabular-nums text-primary">
                    {browsers.filter((b) => b.isInstalled).length} / {browsers.length}
                  </span>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {browsers.map((b) => (
                    <Badge key={b.id} variant={b.isInstalled ? 'success' : 'secondary'}>
                      {b.name}
                    </Badge>
                  ))}
                </div>
              </div>
            </div>
          )}

          {currentStep === 3 && (
            <div className="space-y-2">
              {browsers.map((b) => {
                const isSelected = selectedBrowserIds.includes(b.id);
                return (
                  <button
                    key={b.id}
                    type="button"
                    disabled={!b.isInstalled}
                    onClick={() => b.isInstalled && handleToggleBrowser(b.id)}
                    className={`w-full p-2.5 rounded-md border flex items-center justify-between text-left transition-colors ${
                      !b.isInstalled
                        ? 'opacity-40 cursor-not-allowed border-border'
                        : isSelected
                        ? 'border-primary bg-primary/10'
                        : 'border-border bg-background hover:bg-muted/50'
                    }`}
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <Globe className="h-4 w-4 text-primary stroke-[1.5] shrink-0" />
                      <div className="min-w-0">
                        <span className="text-xs font-medium text-foreground block">{b.name}</span>
                        <span className="text-[10px] font-mono text-muted-foreground truncate block max-w-sm">
                          {b.executablePath || 'Not found'}
                        </span>
                      </div>
                    </div>
                    {isSelected && b.isInstalled && <Check className="h-3.5 w-3.5 text-primary shrink-0" />}
                  </button>
                );
              })}
            </div>
          )}

          {currentStep === 4 && (
            <div className="space-y-3">
              <div className="p-3 rounded-md border border-border bg-background space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium">Register Native Messaging Host</span>
                  <Button type="button" size="xs" onClick={handleRegisterHost} disabled={isRegistering}>
                    {isRegistering ? 'Registering...' : 'Register Host Keys'}
                  </Button>
                </div>
                <Input
                  type="text"
                  value={extensionIdInput}
                  onChange={(e) => setExtensionIdInput(e.target.value)}
                  placeholder="Optional 32-letter Chromium Extension ID..."
                  className="font-mono"
                />
                {registerResult && <p className="text-[11px] text-emerald-500">{registerResult}</p>}
              </div>

              <div className="space-y-1.5">
                {browsers
                  .filter((b) => selectedBrowserIds.includes(b.id))
                  .map((b) => (
                    <div
                      key={b.id}
                      className="p-2.5 rounded-md border border-border bg-background flex items-center justify-between"
                    >
                      <span className="text-xs font-medium">{b.name}</span>
                      <div className="flex items-center gap-1.5">
                        <Button
                          type="button"
                          variant="outline"
                          size="xs"
                          onClick={() => api.openExternalUrl(b.storeUrl)}
                        >
                          <ExternalLink className="h-3 w-3" />
                          <span>Store</span>
                        </Button>
                        <Button
                          type="button"
                          size="xs"
                          onClick={() => api.launchBrowserExtension(b.id)}
                        >
                          <Play className="h-3 w-3" />
                          <span>Launch</span>
                        </Button>
                      </div>
                    </div>
                  ))}
              </div>
            </div>
          )}

          {currentStep === 5 && (
            <div className="space-y-2.5">
              <div className="p-3 rounded-md border border-border bg-background flex items-center justify-between">
                <div className="flex items-center gap-2.5">
                  <span className="h-2 w-2 rounded-full bg-emerald-500" />
                  <div>
                    <span className="text-xs font-medium block">Desktop Transfer Engine</span>
                    <span className="font-mono text-[11px] text-muted-foreground">127.0.0.1:48123</span>
                  </div>
                </div>
                <Badge variant="success">ONLINE</Badge>
              </div>

              <div className="p-3 rounded-md border border-border bg-background flex items-center justify-between">
                <div className="flex items-center gap-2.5">
                  <span
                    className={`h-2 w-2 rounded-full ${
                      connectionStatus === 'connected'
                        ? 'bg-emerald-500'
                        : connectionStatus === 'offline'
                        ? 'bg-red-500'
                        : 'bg-zinc-500'
                    }`}
                  />
                  <div>
                    <span className="text-xs font-medium block">Extension Bridge Probe</span>
                    <span className="font-mono text-[11px] text-muted-foreground">
                      {connectionStatus === 'connected'
                        ? `Active on 127.0.0.1:${connectionDetails?.port || 48123}`
                        : connectionStatus === 'offline'
                        ? 'Offline on 127.0.0.1:48123'
                        : 'Click Test Now to verify listener'}
                    </span>
                  </div>
                </div>
                <Button type="button" size="xs" onClick={testConnection} disabled={isTestingConnection}>
                  <RefreshCw className={`h-3 w-3 ${isTestingConnection ? 'animate-spin' : ''}`} />
                  <span>Test Now</span>
                </Button>
              </div>
            </div>
          )}

          {currentStep === 6 && (
            <div className="py-4 text-center space-y-2">
              <div className="h-10 w-10 mx-auto rounded-lg border border-emerald-500/30 bg-emerald-500/10 flex items-center justify-center text-emerald-500">
                <CheckCircle2 className="h-5 w-5 stroke-[1.5]" />
              </div>
              <h3 className="text-sm font-semibold tracking-tight">Setup Complete</h3>
              <p className="text-xs text-muted-foreground max-w-sm mx-auto">
                Your desktop download manager is linked to your browser extension and ready to intercept transfers.
              </p>
            </div>
          )}
        </div>

        <DialogFooter className="sm:justify-between">
          <div>
            {currentStep > 1 && (
              <Button type="button" variant="outline" size="sm" onClick={() => setCurrentStep((p) => p - 1)}>
                <ArrowLeft className="h-3.5 w-3.5" />
                <span>Back</span>
              </Button>
            )}
          </div>
          <div>
            {currentStep < 6 ? (
              <Button type="button" size="sm" onClick={() => setCurrentStep((p) => p + 1)}>
                <span>{currentStep === 1 ? 'Get Started' : 'Next'}</span>
                <ArrowRight className="h-3.5 w-3.5" />
              </Button>
            ) : (
              <Button type="button" size="sm" onClick={handleFinish}>
                <span>Done</span>
              </Button>
            )}
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
