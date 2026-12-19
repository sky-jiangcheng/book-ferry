'use client';

import { useCallback, useEffect, useState } from 'react';
import { Activity, KeyRound, Loader2 } from 'lucide-react';

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { ApiKeysManagement } from '@/components/RAGChat/LLMSettingsDialog';

interface MonitorSummary {
  total?: number;
  s2xx?: number;
  s4xx?: number;
  s5xx?: number;
  s429?: number;
  avg_ms?: number;
  p95_ms?: number;
}

interface MonitorData {
  window_hours?: number;
  summary?: MonitorSummary;
  top_paths?: Array<{ path: string; count: number; avg_ms: number; errors: number }>;
  top_callers?: Array<{ caller_type: string; caller_id: string; count: number }>;
  recent_errors?: Array<{ ts: string; method: string; path: string; status: number; duration_ms: number; caller_type: string; error?: string }>;
}

/**
 * Admin console: merchant AK/SK management + API request monitoring.
 * Only reachable from the 管理控制台 button shown after admin login.
 */
export function AdminConsoleDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (value: boolean) => void;
}) {
  const [tab, setTab] = useState<'keys' | 'monitor'>('keys');
  const [data, setData] = useState<MonitorData | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const loadMonitor = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await fetch('/api/admin/monitor?hours=24', { cache: 'no-store' });
      if (res.ok) {
        setData((await res.json()) as MonitorData);
      } else {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        setError(body.error || '监控数据加载失败');
      }
    } catch {
      setError('监控数据加载失败');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (open && tab === 'monitor') loadMonitor();
  }, [open, tab, loadMonitor]);

  const s = data?.summary || {};

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl border-slate-700 bg-[#15181f] text-slate-200 shadow-2xl">
        <DialogHeader>
          <DialogTitle className="text-base text-slate-100">管理控制台</DialogTitle>
          <DialogDescription className="text-xs text-slate-500">
            商户 AK/SK 管理与接口请求监控（管理员功能）。
          </DialogDescription>
        </DialogHeader>

        <div className="grid grid-cols-2 rounded-lg border border-slate-700/70 bg-slate-900/50 p-1">
          {([
            ['keys', '商户接入', KeyRound],
            ['monitor', '接口监控', Activity],
          ] as const).map(([key, label, Icon]) => (
            <button
              key={key}
              type="button"
              onClick={() => setTab(key)}
              className={`flex items-center justify-center gap-1.5 rounded-md px-3 py-2 text-xs font-semibold transition-colors ${
                tab === key ? 'bg-amber-600 text-white shadow-sm' : 'text-slate-500 hover:text-slate-300'
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              {label}
            </button>
          ))}
        </div>

        {tab === 'keys' ? (
          <ApiKeysManagement />
        ) : (
          <div className="space-y-3 max-h-[360px] overflow-y-auto pr-1">
            <div className="flex items-center justify-between">
              <span className="text-[11px] text-slate-500">最近 {data?.window_hours ?? 24} 小时</span>
              <button
                type="button"
                onClick={loadMonitor}
                disabled={loading}
                className="text-[10px] text-amber-300/80 underline hover:text-amber-200 disabled:opacity-40"
              >
                {loading ? '刷新中…' : '刷新'}
              </button>
            </div>

            {loading && !data && (
              <div className="flex items-center justify-center py-8">
                <Loader2 className="h-5 w-5 animate-spin text-slate-500" />
              </div>
            )}

            {error && <p className="text-[11px] text-rose-400">{error}</p>}

            {data && (
              <>
                <div className="grid grid-cols-3 gap-2">
                  {[
                    ['总请求', s.total ?? 0],
                    ['2xx', s.s2xx ?? 0],
                    ['4xx', s.s4xx ?? 0],
                    ['5xx', s.s5xx ?? 0],
                    ['429 限流', s.s429 ?? 0],
                    ['平均 / p95 耗时', `${s.avg_ms ?? 0} / ${s.p95_ms ?? 0} ms`],
                  ].map(([label, value]) => (
                    <div key={String(label)} className="rounded-md border border-slate-700/60 bg-slate-900/30 px-2.5 py-2">
                      <div className="text-[10px] text-slate-500">{label}</div>
                      <div className="text-sm font-semibold text-slate-200">{String(value)}</div>
                    </div>
                  ))}
                </div>

                <div>
                  <div className="mb-1 text-[11px] font-semibold text-slate-300">Top 接口</div>
                  <div className="space-y-1">
                    {(data.top_paths || []).map((p) => (
                      <div key={p.path} className="flex items-center justify-between rounded border border-slate-800 px-2 py-1 text-[10px] text-slate-400">
                        <span className="truncate font-mono">{p.path}</span>
                        <span className="shrink-0 text-slate-500">
                          {p.count} 次 · {p.avg_ms}ms{p.errors ? ` · ${p.errors} 错` : ''}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>

                <div>
                  <div className="mb-1 text-[11px] font-semibold text-slate-300">调用方</div>
                  <div className="space-y-1">
                    {(data.top_callers || []).map((c) => (
                      <div key={`${c.caller_type}-${c.caller_id}`} className="flex items-center justify-between rounded border border-slate-800 px-2 py-1 text-[10px] text-slate-400">
                        <span className="truncate">{c.caller_type} · {c.caller_id}</span>
                        <span className="shrink-0 text-slate-500">{c.count} 次</span>
                      </div>
                    ))}
                  </div>
                </div>

                {(data.recent_errors || []).length > 0 && (
                  <div>
                    <div className="mb-1 text-[11px] font-semibold text-slate-300">最近错误</div>
                    <div className="space-y-1">
                      {(data.recent_errors || []).slice(0, 8).map((e, i) => (
                        <div key={i} className="rounded border border-rose-500/20 px-2 py-1 text-[10px] text-slate-400">
                          <span className="text-rose-400">{e.status}</span> {e.method} {e.path}
                          <span className="ml-1 text-slate-600">{new Date(e.ts).toLocaleString('zh-CN')}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}