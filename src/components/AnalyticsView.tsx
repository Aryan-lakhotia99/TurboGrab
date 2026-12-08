import React, { useState, useEffect } from 'react';
import { Activity, HardDrive, CheckCircle2, AlertTriangle } from 'lucide-react';
import { AnalyticsData } from '@/types';
import { api } from '@/services/api';
import { formatBytes } from '@/lib/format';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Progress } from '@/components/ui/progress';
import { Skeleton } from '@/components/ui/skeleton';

interface AnalyticsViewProps {
  isDark?: boolean;
}

export const AnalyticsView: React.FC<AnalyticsViewProps> = () => {
  const [data, setData] = useState<AnalyticsData | null>(null);

  useEffect(() => {
    api.getAnalytics().then(setData).catch(console.warn);
  }, []);

  if (!data) {
    return (
      <div className="flex-1 p-4 space-y-4 bg-background">
        <div className="grid grid-cols-4 gap-3">
          {Array.from({ length: 4 }).map((_, i) => (
            <Skeleton key={i} className="h-24 w-full" />
          ))}
        </div>
        <Skeleton className="h-56 w-full" />
      </div>
    );
  }

  const successRate =
    data.totalDownloads > 0
      ? ((data.completedDownloads / data.totalDownloads) * 100).toFixed(1)
      : '100.0';

  return (
    <div className="flex-1 flex flex-col min-h-0 bg-background">
      <div className="h-10 px-4 border-b border-border flex items-center justify-between shrink-0">
        <h1 className="text-xs font-semibold tracking-tight text-foreground">
          Transfer Analytics
        </h1>
        <span className="font-mono text-[11px] text-muted-foreground">
          All-time engine telemetry
        </span>
      </div>

      <div className="flex-1 overflow-y-auto p-4 space-y-4">
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <Card>
            <CardHeader className="p-3.5 pb-1.5 flex-row items-center justify-between">
              <span className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
                Total Transfers
              </span>
              <Activity className="h-3.5 w-3.5 text-primary stroke-[1.5]" />
            </CardHeader>
            <CardContent className="p-3.5 pt-0">
              <div className="text-xl font-semibold font-mono tabular-nums text-foreground">
                {data.totalDownloads}
              </div>
              <div className="text-[11px] text-muted-foreground mt-0.5">Tracked sessions</div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="p-3.5 pb-1.5 flex-row items-center justify-between">
              <span className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
                Data Transferred
              </span>
              <HardDrive className="h-3.5 w-3.5 text-primary stroke-[1.5]" />
            </CardHeader>
            <CardContent className="p-3.5 pt-0">
              <div className="text-xl font-semibold font-mono tabular-nums text-foreground">
                {formatBytes(data.totalBytes)}
              </div>
              <div className="text-[11px] text-muted-foreground mt-0.5">Range-allocated total</div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="p-3.5 pb-1.5 flex-row items-center justify-between">
              <span className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
                Success Rate
              </span>
              <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500 stroke-[1.5]" />
            </CardHeader>
            <CardContent className="p-3.5 pt-0">
              <div className="text-xl font-semibold font-mono tabular-nums text-emerald-500">
                {successRate}%
              </div>
              <div className="text-[11px] text-muted-foreground font-mono tabular-nums mt-0.5">
                {data.completedDownloads} completed
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="p-3.5 pb-1.5 flex-row items-center justify-between">
              <span className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
                Failed Tasks
              </span>
              <AlertTriangle className="h-3.5 w-3.5 text-red-400 stroke-[1.5]" />
            </CardHeader>
            <CardContent className="p-3.5 pt-0">
              <div className="text-xl font-semibold font-mono tabular-nums text-red-400">
                {data.failedDownloads}
              </div>
              <div className="text-[11px] text-muted-foreground mt-0.5">Dropped / errored</div>
            </CardContent>
          </Card>
        </div>

        <Card>
          <CardHeader className="p-4 pb-2 flex-row items-center justify-between">
            <CardTitle className="text-xs">Distribution by Category</CardTitle>
            <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
              {data.categoryBreakdown.length} classes
            </span>
          </CardHeader>
          <CardContent className="p-4 pt-2 space-y-3">
            {data.categoryBreakdown.length === 0 ? (
              <div className="text-center py-8 text-xs text-muted-foreground">
                No categorized downloads recorded yet.
              </div>
            ) : (
              data.categoryBreakdown.map((cat) => {
                const catPct =
                  data.totalDownloads > 0
                    ? Math.round((cat.count / data.totalDownloads) * 100)
                    : 0;
                return (
                  <div key={cat.category} className="space-y-1.5 text-xs">
                    <div className="flex justify-between items-center">
                      <span className="font-medium text-foreground">{cat.category}</span>
                      <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
                        {cat.count} files · {formatBytes(cat.bytes)} · {catPct}%
                      </span>
                    </div>
                    <Progress value={catPct} className="h-1" />
                  </div>
                );
              })
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
};
