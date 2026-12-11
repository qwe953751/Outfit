import React, { useState } from 'react';
import { Cloud, RefreshCw, Unlink } from 'lucide-react';
import type { CloudLink } from '../types';
import type { CloudState } from '../cloud/useCloudSync';

const FIELD =
  'ui-pill w-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-xs focus:border-[var(--accent)] focus:outline-none';
const ACTION =
  'ui-pill flex items-center gap-1.5 border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1.5 text-[11px] font-medium hover:border-[var(--accent)]';

export interface CloudPanelProps {
  link?: CloudLink;
  state: CloudState;
  onConnect: (password: string) => Promise<void>;
  onSync: (mode?: 'stop' | 'restore' | 'accept') => void;
  onDisconnect: () => void;
}

export const CloudPanel: React.FC<CloudPanelProps> = ({
  link,
  state,
  onConnect,
  onSync,
  onDisconnect,
}) => {
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const needsLogin = !link?.loginId;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setMessage(null);
    try {
      await onConnect(password);
      setPassword('');
    } catch (err) {
      setMessage(err instanceof Error ? err.message : '連結失敗');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3.5 text-xs">
      <div className="flex items-center gap-1.5 font-semibold">
        <Cloud className="h-3.5 w-3.5 text-[var(--accent)]" />
        <span>Google 雲端同步</span>
      </div>

      {needsLogin ? (
        <form onSubmit={submit} className="space-y-2">
          <p className="text-[11px] leading-relaxed text-[var(--text-secondary)]">
            {link
              ? '登入已失效，請重新輸入密碼。這台的資料還在。'
              : '連結後，衣櫃資料會存到你的 Google 試算表，照片存到私人雲端空間，手機和電腦共用。示範資料不會上傳，會從這個衣櫃移除。'}
          </p>
          <div className="flex gap-2">
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="衣櫃密碼"
              aria-label="衣櫃密碼"
              autoComplete="current-password"
              className={FIELD}
            />
            <button
              type="submit"
              disabled={busy || !password}
              className="ui-accent-btn shrink-0 px-3.5 py-2 font-semibold disabled:opacity-50"
            >
              {busy ? '連結中…' : link ? '登入' : '連結'}
            </button>
          </div>
          {link && (
            <button type="button" onClick={onDisconnect} className="text-[11px] text-[var(--text-muted)] hover:underline">
              改為只存在這台
            </button>
          )}
        </form>
      ) : (
        <>
          <p className="text-[11px] text-[var(--text-secondary)]">
            <a href={link!.sheetUrl} target="_blank" rel="noreferrer" className="text-[var(--accent)] underline">
              {link!.name}
            </a>
            {' · '}
            {state.kind === 'syncing'
              ? `${state.text}…`
              : link!.lastSyncAt
                ? `上次同步 ${new Date(link!.lastSyncAt).toLocaleString('zh-TW', { dateStyle: 'short', timeStyle: 'short' })}`
                : '還沒同步過'}
          </p>
          {state.kind === 'error' && <p className="text-[11px] text-[var(--warn)]">{state.text}</p>}
          {state.kind === 'loss' && (
            <div className="space-y-2 rounded-lg border border-[var(--warn)]/40 bg-[var(--warn-soft)] p-2.5">
              <p className="text-[11px] leading-relaxed text-[var(--warn)]">
                雲端少了 {state.count} 筆資料，同步已暫停，這台的還在。如果不是你刪的，請選「補回雲端」。
              </p>
              <div className="flex gap-2">
                <button type="button" onClick={() => onSync('restore')} className={ACTION}>
                  補回雲端
                </button>
                <button
                  type="button"
                  onClick={() => window.confirm(`這台也會刪掉這 ${state.count} 筆，確定嗎？`) && onSync('accept')}
                  className={ACTION}
                >
                  是我刪的，這台也刪
                </button>
              </div>
            </div>
          )}
          <div className="flex flex-wrap gap-2">
            <button type="button" disabled={state.kind === 'syncing'} onClick={() => onSync()} className={ACTION}>
              <RefreshCw className="h-3.5 w-3.5 text-[var(--accent)]" />
              <span>立即同步</span>
            </button>
            <button type="button" onClick={onDisconnect} className={ACTION}>
              <Unlink className="h-3.5 w-3.5 text-[var(--accent)]" />
              <span>解除連結</span>
            </button>
          </div>
        </>
      )}
      {message && <p className="break-all text-[11px] text-[var(--text-secondary)]">{message}</p>}
    </div>
  );
};
