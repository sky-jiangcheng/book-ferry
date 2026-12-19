'use client';

import { useCallback, useEffect, useState } from 'react';
import { ShieldCheck, ShieldOff, LogOut, KeyRound, X } from 'lucide-react';

import { AdminConsoleDialog } from '@/components/RAGChat/AdminConsoleDialog';

/**
 * Top-bar identity widget: shows 访客/管理员 status and provides the admin
 * login entry. Admin login sets an HttpOnly cookie (`bf_admin_session`);
 * the merchant AK/SK keys are managed from the 管理控制台.
 */
export function AdminAuthBar() {
  const [state, setState] = useState<'loading' | 'guest' | 'admin'>('loading');
  const [configured, setConfigured] = useState(true);
  const [loginOpen, setLoginOpen] = useState(false);
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [consoleOpen, setConsoleOpen] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const res = await fetch('/api/auth/admin', { cache: 'no-store' });
      const data = (await res.json()) as { authenticated?: boolean; configured?: boolean };
      setState(data.authenticated ? 'admin' : 'guest');
      setConfigured(data.configured !== false);
    } catch {
      setState('guest');
    }
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const submitLogin = async () => {
    if (!password || busy) return;
    setBusy(true);
    setError('');
    try {
      const res = await fetch('/api/auth/admin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password }),
      });
      if (res.ok) {
        setPassword('');
        setLoginOpen(false);
        setState('admin');
        return;
      }
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      setError(data.error || '登录失败');
    } catch (err) {
      setError(err instanceof Error ? err.message : '网络错误');
    } finally {
      setBusy(false);
    }
  };

  const logout = async () => {
    try {
      await fetch('/api/auth/admin', { method: 'DELETE' });
    } catch {
      /* ignore */
    }
    setState('guest');
    setConsoleOpen(false);
  };

  if (state === 'loading') {
    return <span className="text-[10px] text-slate-600">…</span>;
  }

  return (
    <div className="flex items-center gap-2">
      {state === 'admin' ? (
        <>
          <span
            title="当前身份：管理员 — 可查询、导出并维护设置"
            className="inline-flex items-center gap-1 rounded-full border border-amber-400/40 bg-amber-400/10 px-2.5 py-1 text-[10px] font-semibold text-amber-200"
          >
            <ShieldCheck className="h-3 w-3" />
            管理员 · 已登录
          </span>
          <button
            type="button"
            onClick={() => setConsoleOpen(true)}
            className="inline-flex items-center gap-1 rounded-md border border-slate-700 px-2.5 py-1.5 text-[10px] font-semibold text-slate-300 hover:border-amber-500/50 hover:text-amber-200 transition-colors"
          >
            <KeyRound className="h-3 w-3" />
            管理控制台
          </button>
          <button
            type="button"
            onClick={logout}
            className="inline-flex items-center gap-1 rounded-md px-2 py-1.5 text-[10px] text-slate-500 hover:text-slate-300 transition-colors"
            title="退出管理员登录"
          >
            <LogOut className="h-3 w-3" />
            退出
          </button>
        </>
      ) : (
        <>
          <span
            title="当前身份：访客 — 仅可查询；导出需管理员登录或商户 AK/SK"
            className="inline-flex items-center gap-1 rounded-full border border-slate-700 bg-slate-900/50 px-2.5 py-1 text-[10px] font-semibold text-slate-400"
          >
            <ShieldOff className="h-3 w-3" />
            访客 · 仅查询
          </span>
          <button
            type="button"
            onClick={() => {
              setError('');
              setLoginOpen(true);
            }}
            className="inline-flex items-center gap-1 rounded-md border border-amber-500/40 px-2.5 py-1.5 text-[10px] font-semibold text-amber-200 hover:bg-amber-500/10 transition-colors"
          >
            <ShieldCheck className="h-3 w-3" />
            管理员登录
          </button>
        </>
      )}

      {/* Login modal */}
      {loginOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" role="dialog" aria-modal="true">
          <div className="w-full max-w-sm rounded-xl border border-slate-700 bg-[#15181f] p-5 shadow-2xl">
            <div className="mb-3 flex items-center justify-between">
              <h3 className="text-sm font-semibold text-slate-100">管理员登录</h3>
              <button
                type="button"
                onClick={() => setLoginOpen(false)}
                className="text-slate-500 hover:text-slate-300"
                aria-label="关闭"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <p className="mb-3 text-[11px] leading-5 text-slate-500">
              登录后可维护设置（馆别管理）、管理商户 AK/SK 并导出书单。普通访客仅可查询。
            </p>
            {!configured && (
              <p className="mb-2 rounded border border-rose-500/40 bg-rose-500/10 px-2 py-1.5 text-[10px] text-rose-300">
                服务端未配置 ADMIN_PASSWORD，无法登录。
              </p>
            )}
            <input
              type="password"
              autoFocus
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') submitLogin();
              }}
              placeholder="管理员密码"
              className="w-full rounded-md border border-slate-700 bg-[#101216] px-2.5 py-2 text-xs text-slate-200 outline-none focus:border-amber-500/60"
            />
            {error && <p className="mt-1 text-[10px] text-rose-400">{error}</p>}
            <button
              type="button"
              onClick={submitLogin}
              disabled={busy || !password}
              className="mt-3 w-full rounded-md bg-amber-600 px-3 py-2 text-xs font-semibold text-white hover:bg-amber-500 disabled:opacity-40"
            >
              {busy ? '登录中…' : '登录'}
            </button>
          </div>
        </div>
      )}

      <AdminConsoleDialog open={consoleOpen} onOpenChange={setConsoleOpen} />
    </div>
  );
}