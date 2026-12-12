import React, { useState } from 'react';
import { KeyRound, ShieldCheck, Trash2 } from 'lucide-react';
import type { AccountSummary } from '../cloud/client';

const FIELD =
  'ui-pill w-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs focus:border-[var(--accent)] focus:outline-none';
const ACTION =
  'ui-pill flex items-center gap-1 border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1 text-[11px] font-medium hover:border-[var(--accent)] disabled:opacity-50';

export interface AdminPanelProps {
  /** 管理者自己的帳號 email，不能刪自己。 */
  selfEmail: string;
  load: () => Promise<{ users: AccountSummary[]; limit: number }>;
  onSetPassword: (user: AccountSummary, password: string) => Promise<void>;
  onDelete: (user: AccountSummary) => Promise<void>;
}

const day = (iso: string) => (iso ? new Date(iso).toLocaleDateString('zh-TW') : '還沒登入過');

/** 只有最高權限（Frank）看得到：所有帳號、重設密碼、刪除帳號。後端也會再檢查權限。 */
export const AdminPanel: React.FC<AdminPanelProps> = ({ selfEmail, load, onSetPassword, onDelete }) => {
  const [list, setList] = useState<{ users: AccountSummary[]; limit: number } | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);

  const refresh = async (keepMessage = false) => {
    if (!keepMessage) setMessage(null);
    try {
      setList(await load());
    } catch (err) {
      setMessage(err instanceof Error ? err.message : '帳號清單讀取失敗');
    }
  };
  const act = async (task: () => Promise<void>, done: string) => {
    setBusy(true);
    setMessage(null);
    try {
      await task();
      setMessage(done);
      setEditing(null);
      setPassword('');
      await refresh(true);
    } catch (err) {
      setMessage(err instanceof Error ? err.message : '操作失敗');
    } finally {
      setBusy(false);
    }
  };

  return (
    <details
      className="ui-pill border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3.5 text-xs"
      onToggle={(e) => (e.currentTarget.open && !list ? void refresh() : undefined)}
    >
      <summary className="flex cursor-pointer items-center gap-1.5 font-semibold">
        <ShieldCheck className="h-3.5 w-3.5 text-[var(--accent)]" />
        帳號管理（管理者）
      </summary>
      <div className="mt-2.5 space-y-2">
        {list && (
          <p className="text-[11px] leading-relaxed text-[var(--text-secondary)]">
            共 {list.users.length} 個帳號。未滿 {list.limit} 個時任何人都能自己建立帳號，滿了只有你能新增。
          </p>
        )}
        {list?.users.map((u) => {
          const self = `${u.account}@outfit.local` === selfEmail.toLowerCase();
          return (
            <div key={u.id} className="space-y-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="font-semibold">
                    {u.name} <span className="ui-mono font-normal text-[var(--text-muted)]">{u.account}</span>
                  </div>
                  <div className="ui-mono text-[10px] text-[var(--text-muted)]">
                    {u.role === 'owner' ? '最高權限' : '一般使用者'} · {u.sheet ? '已綁定試算表' : '沒有綁定試算表'} · 最近登入 {day(u.lastSignInAt)}
                  </div>
                </div>
                <div className="flex gap-1.5">
                  <button type="button" className={ACTION} disabled={busy} onClick={() => setEditing(editing === u.id ? null : u.id)}>
                    <KeyRound className="h-3 w-3 text-[var(--accent)]" />
                    重設密碼
                  </button>
                  {!self && (
                    <button
                      type="button"
                      className={ACTION}
                      disabled={busy}
                      onClick={() =>
                        window.confirm(`刪除帳號「${u.name}（${u.account}）」？雲端照片會一起刪除，無法復原；對方的 Google 試算表不會刪。`) &&
                        void act(() => onDelete(u), `已刪除 ${u.account}`)
                      }
                    >
                      <Trash2 className="h-3 w-3 text-[var(--warn)]" />
                      刪除
                    </button>
                  )}
                </div>
              </div>
              {editing === u.id && (
                <form
                  className="flex gap-2"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void act(() => onSetPassword(u, password), `已重設 ${u.account} 的密碼，其他裝置要用新密碼重新登入`);
                  }}
                >
                  <input
                    type="password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder={`${u.account} 的新密碼（至少 6 個字）`}
                    aria-label={`${u.account} 的新密碼`}
                    autoComplete="new-password"
                    className={FIELD}
                  />
                  <button type="submit" disabled={busy || password.length < 6} className="ui-accent-btn shrink-0 px-3 py-1.5 text-[11px] font-semibold disabled:opacity-50">
                    儲存
                  </button>
                </form>
              )}
            </div>
          );
        })}
        {message && (
          <p role="status" className="break-all text-[11px] text-[var(--text-secondary)]">
            {message}
          </p>
        )}
      </div>
    </details>
  );
};
