import React, { useEffect, useRef, useState } from 'react';
import { UserRound } from 'lucide-react';
import type { UserProfile } from '../types';

const FIELD =
  'ui-pill w-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2.5 text-sm focus:border-[var(--accent)] focus:outline-none';

/**
 * 重新登入畫面：目前使用者的自動登入失效（改了密碼、被登出、帳號被刪或權限被移除）時才出現。
 * 只能重新輸入密碼或改用訪客，不登入就看不到這位使用者的衣櫃。訪客不會看到這個畫面。
 */
export const LoginGate: React.FC<{
  profile: Pick<UserProfile, 'displayName' | 'avatarInitials'>;
  email: string;
  reason?: string;
  onLogin: (password: string) => Promise<void>;
  onGuest: () => void;
}> = ({ profile, email, reason, onLogin, onGuest }) => {
  const dialog = useRef<HTMLDialogElement>(null);
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    element.showModal();
    return () => element.close();
  }, []);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setMessage(null);
    try {
      await onLogin(password);
    } catch (err) {
      setMessage(err instanceof Error ? err.message : '登入失敗');
      setBusy(false);
    }
  };

  return (
    <dialog
      ref={dialog}
      aria-labelledby="login-heading"
      onCancel={(event) => event.preventDefault()}
      className="ui-canvas m-0 h-dvh max-h-none w-full max-w-none border-0 p-0 text-[var(--text-primary)] backdrop:bg-[var(--bg-canvas)]"
    >
      <div className="safe-modal-backdrop flex min-h-full flex-col items-center justify-center gap-6">
        <span className="ui-display text-3xl font-semibold tracking-[0.14em]">OUTFIT</span>
        <form onSubmit={submit} className="ui-surface w-full max-w-sm space-y-4 p-6">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[var(--text-primary)] text-xs font-bold text-[var(--bg-canvas)]">
              {profile.avatarInitials}
            </div>
            <div>
              <h1 id="login-heading" className="ui-display text-xl font-semibold">
                {profile.displayName} 的衣櫃
              </h1>
              <p className="flex items-center gap-1 break-all text-[11px] text-[var(--text-muted)]">
                <UserRound className="h-3 w-3 shrink-0 text-[var(--accent)]" />
                帳號 {email.split('@')[0]}
              </p>
            </div>
          </div>
          <p className="text-xs leading-relaxed text-[var(--text-secondary)]">
            {`${reason ?? '自動登入已失效'}。這台的資料還在，重新輸入密碼就能繼續使用，之後會再自動登入。`}
          </p>
          {/* 給密碼管理員辨識是哪個帳號。 */}
          <input type="email" name="username" autoComplete="username" value={email} readOnly tabIndex={-1} aria-hidden="true" className="sr-only" />
          <input
            type="password"
            name="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="密碼"
            aria-label="密碼"
            autoComplete="current-password"
            autoFocus
            className={FIELD}
          />
          <button
            type="submit"
            disabled={busy || !password}
            className="ui-accent-btn w-full py-2.5 text-sm font-semibold disabled:opacity-50"
          >
            {busy ? '登入中…' : '登入'}
          </button>
          {message && (
            <p role="alert" className="text-xs text-[var(--warn)]">
              {message}
            </p>
          )}
        </form>
        <button type="button" onClick={onGuest} className="text-xs text-[var(--text-muted)] hover:underline">
          改用訪客模式
        </button>
      </div>
    </dialog>
  );
};
