import React, { useState, useEffect, useCallback, useRef } from 'react';
import QRCode from 'qrcode';
import {
  Send,
  RefreshCw,
  LogOut,
  Phone,
  QrCode,
  MonitorDown,
  Download,
  Search,
  ShieldCheck,
  Lock,
  Loader2,
  AlertCircle,
  CheckCircle2,
  ListOrdered,
  X,
} from 'lucide-react';
import { toast } from 'sonner';
import { api, StartDownloadParams } from '@/services/api';
import { TelegramAuthStepPayload, TelegramChatItem, TelegramStatus } from '@/types';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Switch } from '@/components/ui/switch';
import { Progress } from '@/components/ui/progress';
import { ScrollArea } from '@/components/ui/scroll-area';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip';

interface TelegramViewProps {
  pendingUrl: string;
  onClearPendingUrl: () => void;
  onStartDownload: (params: StartDownloadParams) => Promise<void>;
  onNavigateToDownloads: () => void;
}

/**
 * Render tdl's Unicode half-block QR matrix onto a crisp high-DPI canvas with white quiet zone.
 */
const QrBlockCanvas: React.FC<{ lines: string[] }> = ({ lines }) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !lines.length) return;
    const cols = Math.max(...lines.map((l) => l.length));
    const rows = lines.length * 2;
    const scale = Math.max(3, Math.floor(200 / Math.max(cols, rows)));
    const quiet = scale * 3;
    canvas.width = cols * scale + quiet * 2;
    canvas.height = rows * scale + quiet * 2;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    ctx.fillStyle = '#09090b';
    for (let r = 0; r < lines.length; r++) {
      const line = lines[r];
      for (let c = 0; c < line.length; c++) {
        const ch = line[c];
        const x = quiet + c * scale;
        const yTop = quiet + r * 2 * scale;
        const yBot = yTop + scale;
        if (ch === '█') {
          ctx.fillRect(x, yTop, scale, scale * 2);
        } else if (ch === '▀') {
          ctx.fillRect(x, yTop, scale, scale);
        } else if (ch === '▄') {
          ctx.fillRect(x, yBot, scale, scale);
        }
      }
    }
  }, [lines]);

  return <canvas ref={canvasRef} className="block rounded" />;
};

export const TelegramView: React.FC<TelegramViewProps> = ({
  pendingUrl,
  onClearPendingUrl,
  onStartDownload,
  onNavigateToDownloads,
}) => {
  const [status, setStatus] = useState<TelegramStatus>({
    engineInstalled: false,
    engineVersion: null,
    authState: 'checking',
    connected: false,
    installed: false,
    chatCount: 0,
  });
  const [isProvisioning, setIsProvisioning] = useState(false);
  const [provisionPct, setProvisionPct] = useState(25);

  // Auth flow state
  const [loginMethod, setLoginMethod] = useState<'phone' | 'qr' | 'desktop'>('phone');
  const [authStep, setAuthStep] = useState<TelegramAuthStepPayload['step']>('idle');
  const [authError, setAuthError] = useState<string | null>(null);
  const [phoneInput, setPhoneInput] = useState('');
  const [codeInput, setCodeInput] = useState('');
  const [twoFaInput, setTwoFaInput] = useState('');
  const [qrLines, setQrLines] = useState<string[] | null>(null);
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [desktopPasscode, setDesktopPasscode] = useState('');
  const [desktopPath, setDesktopPath] = useState('');

  // Quick Link Downloader state
  const [quickUrl, setQuickUrl] = useState(pendingUrl || '');
  const [quickFilter, setQuickFilter] = useState<'videos' | 'all' | 'documents'>('videos');
  const [quickTakeout, setQuickTakeout] = useState(false);
  const [isSubmittingQuick, setIsSubmittingQuick] = useState(false);

  // Chats Browser state
  const [chats, setChats] = useState<TelegramChatItem[]>([]);
  const [isLoadingChats, setIsLoadingChats] = useState(false);
  const [chatSearch, setChatSearch] = useState('');
  const [chatTypeFilter, setChatTypeFilter] = useState<'all' | 'channels' | 'groups'>('all');

  // Batch Channel Modal state
  const [batchTarget, setBatchTarget] = useState<TelegramChatItem | null>(null);
  const [batchRangeMode, setBatchRangeMode] = useState<'all' | 'latest' | 'range'>('all');
  const [batchLatestN, setBatchLatestN] = useState('50');
  const [batchFromId, setBatchFromId] = useState('');
  const [batchToId, setBatchToId] = useState('');
  const [batchTopicId, setBatchTopicId] = useState('');
  const [batchFilter, setBatchFilter] = useState<'videos' | 'all' | 'documents'>('videos');
  const [batchTakeout, setBatchTakeout] = useState(false);

  useEffect(() => {
    if (pendingUrl) {
      setQuickUrl(pendingUrl);
    }
  }, [pendingUrl]);

  const loadChats = useCallback(async () => {
    setIsLoadingChats(true);
    try {
      const list = await api.telegramListChats();
      setChats(list);
    } catch (err: any) {
      toast.error(err?.message || 'Failed to load Telegram chats');
    } finally {
      setIsLoadingChats(false);
    }
  }, []);

  const refreshStatus = useCallback(async () => {
    setStatus((prev) => ({ ...prev, authState: 'checking' }));
    try {
      const s = await api.telegramGetStatus();
      setStatus(s);
      if (!s.engineInstalled) {
        setIsProvisioning(true);
        setProvisionPct(35);
        try {
          const installed = await api.telegramInstallEngine();
          setProvisionPct(100);
          if (installed.status) {
            setStatus(installed.status);
          } else {
            const refreshed = await api.telegramGetStatus();
            setStatus(refreshed);
          }
        } catch (err: any) {
          toast.error(err?.message || 'Failed to set up Telegram engine');
        } finally {
          setIsProvisioning(false);
        }
      } else if (s.connected) {
        loadChats();
      }
    } catch (err: any) {
      setStatus((prev) => ({
        ...prev,
        authState: 'unauthenticated',
        connected: false,
        lastError: err?.message || 'Failed to evaluate Telegram status',
      }));
    }
  }, [loadChats]);

  useEffect(() => {
    refreshStatus();

    const unsubStep = api.onTelegramAuthStep(async (payload) => {
      setAuthStep(payload.step);
      if (payload.error) {
        setAuthError(payload.error);
      } else if (payload.step !== 'error') {
        setAuthError(null);
      }

      if (payload.qrLines) {
        setQrLines(payload.qrLines);
      }
      if (payload.qrUri) {
        try {
          const url = await QRCode.toDataURL(payload.qrUri, {
            width: 210,
            margin: 2,
            color: { dark: '#09090b', light: '#ffffff' },
          });
          setQrDataUrl(url);
        } catch {
          setQrDataUrl(null);
        }
      }

      if (payload.step === 'authenticated') {
        setCodeInput('');
        setTwoFaInput('');
        setQrLines(null);
        setQrDataUrl(null);
        if (payload.status) {
          setStatus(payload.status);
        } else {
          const next = await api.telegramGetStatus();
          setStatus(next);
        }
        toast.success('Telegram connected! You can now download public & private media.');
        loadChats();
      }
    });

    const unsubInstall = api.onTelegramInstallProgress(() => {
      setProvisionPct(70);
    });

    return () => {
      unsubStep();
      unsubInstall();
    };
  }, [refreshStatus, loadChats]);

  const handleStartPhone = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    setAuthStep('connecting');
    try {
      await api.telegramLoginStartPhone(phoneInput);
    } catch (err: any) {
      setAuthStep('error');
      setAuthError(err?.message || 'Failed to start phone login');
    }
  };

  const handleSubmitCode = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    try {
      await api.telegramLoginSubmitCode(codeInput);
      setCodeInput('');
    } catch (err: any) {
      setAuthError(err?.message || 'Failed to submit verification code');
    }
  };

  const handleSubmit2fa = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    try {
      await api.telegramLoginSubmit2fa(twoFaInput);
      setTwoFaInput('');
    } catch (err: any) {
      setAuthError(err?.message || 'Failed to submit 2FA password');
    }
  };

  const handleStartQr = async () => {
    setAuthError(null);
    setQrLines(null);
    setQrDataUrl(null);
    setAuthStep('connecting');
    try {
      await api.telegramLoginStartQr();
    } catch (err: any) {
      setAuthStep('error');
      setAuthError(err?.message || 'Failed to start QR login');
    }
  };

  const handleDesktopImport = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    setAuthStep('connecting');
    try {
      const res = await api.telegramLoginImportDesktop({
        passcode: desktopPasscode,
        desktopPath: desktopPath.trim(),
      });
      setDesktopPasscode('');
      if (!res.ok && res.error) {
        setAuthStep('error');
        setAuthError(res.error);
      }
    } catch (err: any) {
      setAuthStep('error');
      setAuthError(err?.message || 'Desktop session import failed');
    }
  };

  const handleCancelLogin = async () => {
    await api.telegramCancelLogin();
    setAuthStep('idle');
    setAuthError(null);
    setCodeInput('');
    setTwoFaInput('');
    setQrLines(null);
    setQrDataUrl(null);
  };

  const handleLogout = async () => {
    try {
      await api.telegramLogout();
      setChats([]);
      setAuthStep('idle');
      setStatus((prev) => ({
        ...prev,
        authState: 'unauthenticated',
        connected: false,
        chatCount: 0,
      }));
      toast.info('Signed out of Telegram');
    } catch (err: any) {
      toast.error(err?.message || 'Failed to sign out');
    }
  };

  const handleQuickDownload = async (e: React.FormEvent) => {
    e.preventDefault();
    const target = quickUrl.trim();
    if (!target) return;
    if (!api.isTelegramUrl(target)) {
      toast.error('Enter a valid Telegram link (t.me/..., telegram.me/..., web.telegram.org/..., or @username)');
      return;
    }
    setIsSubmittingQuick(true);
    try {
      await onStartDownload({
        url: target,
        is_stream: true,
        telegram_opts: {
          filter: quickFilter,
          takeout: quickTakeout,
        },
      });
      onClearPendingUrl();
      setQuickUrl('');
    } catch (err: any) {
      toast.error(err?.message || 'Failed to start Telegram download');
    } finally {
      setIsSubmittingQuick(false);
    }
  };

  const handleStartBatch = async () => {
    if (!batchTarget) return;
    const chatUrl = batchTarget.username
      ? `https://t.me/${batchTarget.username}`
      : `https://t.me/c/${String(batchTarget.id).replace(/^-100/, '')}`;

    const tgOpts: StartDownloadParams['telegram_opts'] = {
      chatId: batchTarget.id,
      filter: batchFilter,
      takeout: batchTakeout,
    };

    if (batchRangeMode === 'latest') {
      const limit = parseInt(batchLatestN, 10);
      if (Number.isFinite(limit) && limit > 0) {
        tgOpts.latestLimit = limit;
      }
    } else if (batchRangeMode === 'range') {
      const from = parseInt(batchFromId, 10);
      const to = parseInt(batchToId, 10);
      if (!Number.isFinite(from) || !Number.isFinite(to) || from <= 0 || to < from) {
        toast.error('Enter a valid Message ID range (From <= To)');
        return;
      }
      tgOpts.rangeFrom = from;
      tgOpts.rangeTo = to;
    }

    if (batchTopicId.trim()) {
      tgOpts.topicId = batchTopicId.trim();
    }

    const chosenTopic = batchTarget.topics?.find((t) => String(t.id) === batchTopicId.trim());
    const batchDisplayName = chosenTopic
      ? `${batchTarget.visible_name} - ${chosenTopic.title}`
      : batchTarget.visible_name;

    try {
      await onStartDownload({
        url: chatUrl,
        filename: `${batchDisplayName}_telegram`,
        is_stream: true,
        telegram_opts: tgOpts,
      });
      setBatchTarget(null);
    } catch (err: any) {
      toast.error(err?.message || 'Failed to start channel batch download');
    }
  };

  const filteredChats = chats.filter((chat) => {
    const q = chatSearch.trim().toLowerCase();
    const matchesSearch =
      !q ||
      chat.visible_name.toLowerCase().includes(q) ||
      (chat.username && chat.username.toLowerCase().includes(q)) ||
      chat.id.includes(q);
    if (!matchesSearch) return false;
    if (chatTypeFilter === 'channels') return chat.type.includes('channel');
    if (chatTypeFilter === 'groups') return chat.type.includes('group') || chat.type.includes('chat');
    return true;
  });

  const renderStatusBadge = () => {
    if (status.authState === 'checking' || isProvisioning) {
      return (
        <Badge variant="outline" className="gap-1.5 text-[11px] font-medium">
          <Loader2 className="h-3 w-3 animate-spin" />
          {isProvisioning ? 'Installing Engine...' : 'Checking...'}
        </Badge>
      );
    }
    if (status.connected) {
      return (
        <Badge
          variant="outline"
          className="gap-1.5 border-emerald-500/30 bg-emerald-500/10 text-emerald-400 text-[11px] font-medium"
        >
          <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
          Connected
        </Badge>
      );
    }
    if (status.authState === 'expired') {
      return (
        <Badge
          variant="outline"
          className="gap-1.5 border-red-500/30 bg-red-500/10 text-red-400 text-[11px] font-medium"
        >
          <AlertCircle className="h-3 w-3" />
          Session Expired
        </Badge>
      );
    }
    return (
      <Badge
        variant="outline"
        className="gap-1.5 border-amber-500/30 bg-amber-500/10 text-amber-400 text-[11px] font-medium"
      >
        <span className="h-1.5 w-1.5 rounded-full bg-amber-400" />
        Not Signed In
      </Badge>
    );
  };

  return (
    <div className="h-full flex flex-col bg-background overflow-hidden">
      {/* Top Status Header */}
      <div className="shrink-0 border-b border-border bg-card/50 px-6 py-4 flex items-center justify-between gap-4">
        <div className="flex items-center gap-3 min-w-0">
          <div className="h-8 w-8 rounded-md border border-border bg-card flex items-center justify-center text-primary shrink-0">
            <Send className="h-4 w-4 stroke-[1.5]" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2.5">
              <h1 className="text-base font-semibold tracking-tight text-foreground">
                Telegram
              </h1>
              {renderStatusBadge()}
              {status.engineVersion && (
                <Badge variant="secondary" className="font-mono text-[10px] tabular-nums">
                  tdl v{status.engineVersion}
                </Badge>
              )}
            </div>
            <p className="text-xs text-muted-foreground mt-0.5 truncate">
              Sync authorized public/private channels, groups &amp; saved media locally with FloodWait pacing
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {status.connected && (
            <>
              <Button
                variant="outline"
                size="sm"
                onClick={loadChats}
                disabled={isLoadingChats}
                className="h-8 text-xs gap-1.5"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${isLoadingChats ? 'animate-spin' : ''}`} />
                Refresh Chats
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={handleLogout}
                className="h-8 text-xs gap-1.5 text-muted-foreground hover:text-destructive"
              >
                <LogOut className="h-3.5 w-3.5" />
                Log Out
              </Button>
            </>
          )}
        </div>
      </div>

      {/* Main Content */}
      <ScrollArea className="flex-1 min-h-0">
        <div className="max-w-4xl mx-auto p-6 space-y-5">
          {isProvisioning ? (
            <div className="rounded-lg border border-border bg-card p-6 space-y-3">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-foreground">Setting up Telegram engine...</span>
                <span className="font-mono tabular-nums text-muted-foreground">{provisionPct}%</span>
              </div>
              <Progress value={provisionPct} className="h-1.5" />
              <p className="text-xs text-muted-foreground">
                Downloading official decoupled tdl binary into your TurboGrab app data folder.
              </p>
            </div>
          ) : !status.connected ? (
            /* View A — Clean Authentication Card */
            <div className="rounded-lg border border-border bg-card p-6 space-y-5">
              <div className="flex items-start justify-between gap-4">
                <div>
                  <h2 className="text-sm font-semibold tracking-tight text-foreground">
                    Connect Your Telegram Account
                  </h2>
                  <p className="text-xs text-muted-foreground mt-1">
                    Sign in once to download videos, documents, and albums from your public or private Telegram channels.
                  </p>
                </div>
                {(authStep === 'connecting' || authStep === 'awaiting_code' || authStep === 'awaiting_2fa' || authStep === 'awaiting_qr') && (
                  <Button variant="ghost" size="sm" onClick={handleCancelLogin} className="h-7 text-xs gap-1">
                    <X className="h-3.5 w-3.5" />
                    Cancel
                  </Button>
                )}
              </div>

              {pendingUrl && (
                <div className="rounded-md border border-primary/30 bg-primary/5 px-3 py-2 text-xs flex items-center justify-between gap-2">
                  <span className="text-foreground truncate">
                    Pending link ready after sign-in: <span className="font-mono">{pendingUrl}</span>
                  </span>
                </div>
              )}

              {authError && (
                <div className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive flex items-center gap-2">
                  <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                  <span>{authError}</span>
                </div>
              )}

              <Tabs
                value={loginMethod}
                onValueChange={(v) => {
                  handleCancelLogin();
                  setLoginMethod(v as 'phone' | 'qr' | 'desktop');
                }}
              >
                <TabsList className="grid w-full grid-cols-3 h-9">
                  <TabsTrigger value="phone" className="text-xs gap-1.5">
                    <Phone className="h-3.5 w-3.5" />
                    Phone & Code
                  </TabsTrigger>
                  <TabsTrigger value="qr" className="text-xs gap-1.5">
                    <QrCode className="h-3.5 w-3.5" />
                    QR Code
                  </TabsTrigger>
                  <TabsTrigger value="desktop" className="text-xs gap-1.5">
                    <MonitorDown className="h-3.5 w-3.5" />
                    Desktop Import
                  </TabsTrigger>
                </TabsList>

                <TabsContent value="phone" className="pt-4 space-y-4">
                  {authStep === 'awaiting_code' ? (
                    <form onSubmit={handleSubmitCode} className="space-y-3 max-w-sm">
                      <label className="block text-xs font-medium uppercase tracking-wider text-muted-foreground">
                        Telegram Verification Code
                      </label>
                      <Input
                        value={codeInput}
                        onChange={(e) => setCodeInput(e.target.value)}
                        placeholder="Enter 5-digit code from Telegram"
                        className="h-9 font-mono tabular-nums"
                        autoFocus
                      />
                      <Button type="submit" size="sm" className="h-8 text-xs">
                        Verify Code
                      </Button>
                    </form>
                  ) : authStep === 'awaiting_2fa' ? (
                    <form onSubmit={handleSubmit2fa} className="space-y-3 max-w-sm">
                      <label className="block text-xs font-medium uppercase tracking-wider text-muted-foreground">
                        Two-Step Verification (Cloud Password)
                      </label>
                      <Input
                        type="password"
                        value={twoFaInput}
                        onChange={(e) => setTwoFaInput(e.target.value)}
                        placeholder="Enter your Telegram 2FA password"
                        className="h-9"
                        autoFocus
                      />
                      <Button type="submit" size="sm" className="h-8 text-xs">
                        Submit 2FA Password
                      </Button>
                    </form>
                  ) : (
                    <form onSubmit={handleStartPhone} className="space-y-3 max-w-sm">
                      <label className="block text-xs font-medium uppercase tracking-wider text-muted-foreground">
                        Phone Number (with country code)
                      </label>
                      <div className="flex gap-2">
                        <Input
                          value={phoneInput}
                          onChange={(e) => setPhoneInput(e.target.value)}
                          placeholder="+91 9876543210"
                          className="h-9 font-mono"
                          disabled={authStep === 'connecting'}
                        />
                        <Button type="submit" size="sm" className="h-9 text-xs shrink-0" disabled={authStep === 'connecting'}>
                          {authStep === 'connecting' ? (
                            <>
                              <Loader2 className="h-3.5 w-3.5 animate-spin mr-1.5" />
                              Sending...
                            </>
                          ) : (
                            'Send Code'
                          )}
                        </Button>
                      </div>
                      <p className="text-[11px] text-muted-foreground">
                        Recommended. Telegram will send a login code directly to your Telegram app or SMS.
                      </p>
                    </form>
                  )}
                </TabsContent>

                <TabsContent value="qr" className="pt-4 space-y-4">
                  {authStep === 'awaiting_2fa' ? (
                    <form onSubmit={handleSubmit2fa} className="space-y-3 max-w-sm">
                      <label className="block text-xs font-medium uppercase tracking-wider text-muted-foreground">
                        Two-Step Verification (Cloud Password)
                      </label>
                      <Input
                        type="password"
                        value={twoFaInput}
                        onChange={(e) => setTwoFaInput(e.target.value)}
                        placeholder="Enter your Telegram 2FA password"
                        className="h-9"
                        autoFocus
                      />
                      <Button type="submit" size="sm" className="h-8 text-xs">
                        Unlock Session
                      </Button>
                    </form>
                  ) : (
                    <div className="flex flex-col sm:flex-row items-start gap-5">
                      <div className="rounded-lg border border-border bg-white p-3 min-w-[180px] min-h-[180px] flex items-center justify-center">
                        {qrDataUrl ? (
                          <img src={qrDataUrl} alt="Telegram Login QR Code" className="w-44 h-44 block" />
                        ) : qrLines ? (
                          <QrBlockCanvas lines={qrLines} />
                        ) : authStep === 'connecting' ? (
                          <div className="flex flex-col items-center gap-2 text-zinc-700 text-xs">
                            <Loader2 className="h-5 w-5 animate-spin" />
                            <span>Generating QR...</span>
                          </div>
                        ) : (
                          <span className="text-xs text-zinc-500 text-center px-3">
                            Click Generate QR to display code
                          </span>
                        )}
                      </div>

                      <div className="space-y-3 text-xs">
                        <ol className="space-y-1.5 text-muted-foreground list-decimal list-inside">
                          <li>Open Telegram on your phone</li>
                          <li>Go to <span className="text-foreground font-medium">Settings → Devices → Link Desktop Device</span></li>
                          <li>Scan the QR code</li>
                        </ol>
                        <Button size="sm" variant="outline" onClick={handleStartQr} className="h-8 text-xs gap-1.5">
                          <RefreshCw className="h-3.5 w-3.5" />
                          {qrLines || qrDataUrl ? 'Refresh QR' : 'Generate QR Code'}
                        </Button>
                      </div>
                    </div>
                  )}
                </TabsContent>

                <TabsContent value="desktop" className="pt-4 space-y-4">
                  <form onSubmit={handleDesktopImport} className="space-y-3 max-w-md">
                    <div>
                      <label className="block text-xs font-medium uppercase tracking-wider text-muted-foreground mb-1.5">
                        Local Passcode (optional)
                      </label>
                      <Input
                        type="password"
                        value={desktopPasscode}
                        onChange={(e) => setDesktopPasscode(e.target.value)}
                        placeholder="Leave empty if Telegram Desktop has no passcode"
                        className="h-9"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium uppercase tracking-wider text-muted-foreground mb-1.5">
                        Custom tdata Folder (optional)
                      </label>
                      <Input
                        value={desktopPath}
                        onChange={(e) => setDesktopPath(e.target.value)}
                        placeholder="Auto-detect official Telegram Desktop tdata folder"
                        className="h-9 font-mono text-xs"
                      />
                    </div>
                    <Button type="submit" size="sm" className="h-8 text-xs gap-1.5" disabled={authStep === 'connecting'}>
                      {authStep === 'connecting' ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <MonitorDown className="h-3.5 w-3.5" />
                      )}
                      Import Telegram Desktop Session
                    </Button>
                    <p className="text-[11px] text-muted-foreground">
                      Works with the official standalone Telegram Desktop client (Microsoft Store version uses sandboxed storage).
                    </p>
                  </form>
                </TabsContent>
              </Tabs>

              <div className="pt-3 border-t border-border flex items-center gap-2 text-[11px] text-muted-foreground">
                <Lock className="h-3.5 w-3.5 text-emerald-500 shrink-0" />
                <span>100% local session. Your credentials never leave this PC and are never sent to any external server.</span>
              </div>
            </div>
          ) : (
            /* View B — Logged In Workspace */
            <>
              {/* Quick Link Downloader Card */}
              <div className="rounded-lg border border-border bg-card p-5 space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <h2 className="text-sm font-semibold tracking-tight text-foreground">
                      Quick Link Downloader
                    </h2>
                    <p className="text-xs text-muted-foreground mt-0.5">
                      Paste any public or private post, album, or channel URL (`t.me/channel/123`, `t.me/c/.../123`, `t.me/channel`).
                    </p>
                  </div>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={onNavigateToDownloads}
                    className="h-7 text-xs text-primary"
                  >
                    View Queue →
                  </Button>
                </div>

                <form onSubmit={handleQuickDownload} className="space-y-3">
                  <div className="flex gap-2">
                    <Input
                      value={quickUrl}
                      onChange={(e) => setQuickUrl(e.target.value)}
                      placeholder="https://t.me/ChaiAurCodeCourse or https://t.me/c/123456789/42"
                      className="h-9 font-mono text-xs flex-1"
                    />
                    <Button type="submit" size="sm" className="h-9 px-4 text-xs gap-1.5 shrink-0" disabled={isSubmittingQuick}>
                      {isSubmittingQuick ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
                      Download
                    </Button>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-4 pt-1">
                    <div className="flex items-center gap-3">
                      <span className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
                        Media Filter
                      </span>
                      <Select value={quickFilter} onValueChange={(v) => setQuickFilter(v as 'videos' | 'all' | 'documents')}>
                        <SelectTrigger className="h-7 w-[140px] text-xs">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="videos">Videos Only</SelectItem>
                          <SelectItem value="all">All Media</SelectItem>
                          <SelectItem value="documents">Documents Only</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>

                    <div className="flex items-center gap-2">
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <label className="text-xs text-muted-foreground cursor-pointer flex items-center gap-2">
                            <span>Takeout Mode</span>
                            <Switch checked={quickTakeout} onCheckedChange={setQuickTakeout} />
                          </label>
                        </TooltipTrigger>
                        <TooltipContent>
                          <p className="text-xs max-w-xs">Recommended for large channel batches to reduce Telegram rate limits (--takeout).</p>
                        </TooltipContent>
                      </Tooltip>
                    </div>
                  </div>
                </form>
              </div>

              {/* Joined Channels & Groups Browser */}
              <div className="rounded-lg border border-border bg-card p-5 space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <h2 className="text-sm font-semibold tracking-tight text-foreground">
                      Your Channels & Groups
                    </h2>
                    <p className="text-xs text-muted-foreground mt-0.5">
                      Browse and batch-download any joined private or public channel in series order.
                    </p>
                  </div>
                  <div className="flex items-center gap-1.5">
                    {(['all', 'channels', 'groups'] as const).map((tab) => (
                      <Button
                        key={tab}
                        variant={chatTypeFilter === tab ? 'secondary' : 'ghost'}
                        size="sm"
                        onClick={() => setChatTypeFilter(tab)}
                        className="h-7 px-2.5 text-xs capitalize"
                      >
                        {tab}
                      </Button>
                    ))}
                  </div>
                </div>

                <div className="relative">
                  <Search className="h-3.5 w-3.5 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2" />
                  <Input
                    value={chatSearch}
                    onChange={(e) => setChatSearch(e.target.value)}
                    placeholder="Filter channels and groups by name, @username, or ID..."
                    className="h-8 pl-8 text-xs"
                  />
                </div>

                <div className="rounded-md border border-border divide-y divide-border max-h-[360px] overflow-y-auto">
                  {isLoadingChats ? (
                    <div className="p-8 flex items-center justify-center gap-2 text-xs text-muted-foreground">
                      <Loader2 className="h-4 w-4 animate-spin" />
                      Loading your Telegram chats...
                    </div>
                  ) : filteredChats.length === 0 ? (
                    <div className="p-8 text-center text-xs text-muted-foreground">
                      {chats.length === 0
                        ? 'No joined channels found yet. Click Refresh Chats after joining a channel.'
                        : 'No chats match your filter.'}
                    </div>
                  ) : (
                    filteredChats.map((chat) => (
                      <div
                        key={chat.id}
                        className="px-3.5 py-2.5 flex items-center justify-between gap-3 hover:bg-muted/40 transition-colors"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="text-xs font-medium text-foreground truncate">
                              {chat.visible_name}
                            </span>
                            <Badge variant="outline" className="text-[10px] capitalize px-1.5 py-0">
                              {chat.type}
                            </Badge>
                          </div>
                          <div className="text-[11px] font-mono tabular-nums text-muted-foreground truncate mt-0.5">
                            {chat.username ? `@${chat.username}` : `ID: ${chat.id}`}
                          </div>
                        </div>
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => {
                            setBatchTarget(chat);
                            setBatchRangeMode('all');
                            setBatchFilter('videos');
                            setBatchTopicId('');
                          }}
                          className="h-7 text-xs gap-1.5 shrink-0"
                        >
                          <Download className="h-3 w-3" />
                          Download
                        </Button>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </>
          )}
        </div>
      </ScrollArea>

      {/* Channel Batch Download Modal */}
      <Dialog open={Boolean(batchTarget)} onOpenChange={(open) => !open && setBatchTarget(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="text-sm font-semibold tracking-tight">
              Batch Download: {batchTarget?.visible_name}
            </DialogTitle>
            <DialogDescription className="text-xs">
              Configure what to export and download from this Telegram channel.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 py-2">
            <div className="flex flex-wrap gap-2">
              <Badge variant="outline" className="text-[11px] gap-1 border-emerald-500/30 bg-emerald-500/10 text-emerald-400">
                <ListOrdered className="h-3 w-3" />
                Series Order (Oldest → Newest)
              </Badge>
              <Badge variant="outline" className="text-[11px] gap-1">
                <ShieldCheck className="h-3 w-3 text-primary" />
                FloodWait Rate-Limit Pacing ON
              </Badge>
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
                Message Range
              </label>
              <Select value={batchRangeMode} onValueChange={(v) => setBatchRangeMode(v as 'all' | 'latest' | 'range')}>
                <SelectTrigger className="h-8 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Messages</SelectItem>
                  <SelectItem value="latest">Latest N Messages</SelectItem>
                  <SelectItem value="range">Message ID Range (From – To)</SelectItem>
                </SelectContent>
              </Select>
            </div>

            {batchRangeMode === 'latest' && (
              <div className="flex items-center gap-2">
                {['20', '50', '100'].map((preset) => (
                  <Button
                    key={preset}
                    type="button"
                    size="sm"
                    variant={batchLatestN === preset ? 'secondary' : 'outline'}
                    onClick={() => setBatchLatestN(preset)}
                    className="h-7 text-xs font-mono tabular-nums"
                  >
                    {preset}
                  </Button>
                ))}
                <Input
                  type="number"
                  min={1}
                  value={batchLatestN}
                  onChange={(e) => setBatchLatestN(e.target.value)}
                  className="h-7 text-xs font-mono tabular-nums w-24"
                />
              </div>
            )}

            {batchRangeMode === 'range' && (
              <div className="grid grid-cols-2 gap-2">
                <Input
                  type="number"
                  min={1}
                  placeholder="From ID"
                  value={batchFromId}
                  onChange={(e) => setBatchFromId(e.target.value)}
                  className="h-8 text-xs font-mono tabular-nums"
                />
                <Input
                  type="number"
                  min={1}
                  placeholder="To ID"
                  value={batchToId}
                  onChange={(e) => setBatchToId(e.target.value)}
                  className="h-8 text-xs font-mono tabular-nums"
                />
              </div>
            )}

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <label className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
                  Media Filter
                </label>
                <Select value={batchFilter} onValueChange={(v) => setBatchFilter(v as 'videos' | 'all' | 'documents')}>
                  <SelectTrigger className="h-8 text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="videos">Videos Only (Default)</SelectItem>
                    <SelectItem value="all">All Media</SelectItem>
                    <SelectItem value="documents">Documents Only</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
                  Forum Topic {batchTarget?.topics?.length ? `(${batchTarget.topics.length})` : '(Optional)'}
                </label>
                {batchTarget?.topics && batchTarget.topics.length > 0 ? (
                  <Select
                    value={batchTopicId || '__all__'}
                    onValueChange={(v) => setBatchTopicId(v === '__all__' ? '' : v)}
                  >
                    <SelectTrigger className="h-8 text-xs">
                      <SelectValue placeholder="All Topics" />
                    </SelectTrigger>
                    <SelectContent className="max-h-60">
                      <SelectItem value="__all__">All Topics (Full Group)</SelectItem>
                      {batchTarget.topics.map((topic) => (
                        <SelectItem key={topic.id} value={String(topic.id)}>
                          {topic.title} (#{topic.id})
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                ) : (
                  <Input
                    type="number"
                    placeholder="Forum topic ID"
                    value={batchTopicId}
                    onChange={(e) => setBatchTopicId(e.target.value)}
                    className="h-8 text-xs font-mono tabular-nums"
                  />
                )}
              </div>
            </div>

            <div className="flex items-center justify-between rounded-md border border-border px-3 py-2">
              <div>
                <div className="text-xs font-medium text-foreground">Takeout Mode</div>
                <div className="text-[11px] text-muted-foreground">Reduces FloodWait on large exports</div>
              </div>
              <Switch checked={batchTakeout} onCheckedChange={setBatchTakeout} />
            </div>
          </div>

          <DialogFooter>
            <Button variant="outline" size="sm" onClick={() => setBatchTarget(null)} className="h-8 text-xs">
              Cancel
            </Button>
            <Button size="sm" onClick={handleStartBatch} className="h-8 text-xs gap-1.5">
              <CheckCircle2 className="h-3.5 w-3.5" />
              Start Batch Download
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
};
