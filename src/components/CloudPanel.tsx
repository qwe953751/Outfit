import React, { useState } from 'react';
import { Cloud, RefreshCw, Unlink } from 'lucide-react';
import type { CloudLink } from '../types';
import type { CloudState } from '../cloud/useCloudSync';

const FIELD =
  'ui-pill w-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-xs focus:border-[var(--accent)] focus:outline-none';
const ACTION =
  'ui-pill flex items-center gap-1.5 border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1.5 text-[11px] font-medium hover:border-[var(--accent)]';

export interface CloudPanelProps {
  /** 登入中的帳號。 */
  link: CloudLink;
  state: CloudState;
  /** 綁定時要把試算表分享給的 Google service account；還沒問到時是空字串。 */
  serviceAccount: string;
  onBind: (url: string) => Promise<void>;
  onUnbind: () => void;
  onSync: (mode?: 'stop' | 'restore' | 'accept') => void;
}

/** 這個帳號自己的 Google 試算表。綁定存在帳號設定裡，換裝置登入也會自動同步。 */
export const CloudPanel: React.FC<CloudPanelProps> = ({ link, state, serviceAccount, onBind, onUnbind, onSync }) => {
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const bind = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setMessage(null);
    try {
      await onBind(url);
      setUrl('');
    } catch (err) {
      setMessage(err instanceof Error ? err.message : '綁定失敗');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3.5 text-xs">
      <div className="flex items-center gap-1.5 font-semibold">
        <Cloud className="h-3.5 w-3.5 text-[var(--accent)]" />
        <span>Google 試算表同步</span>
      </div>

      {!link.sheetUrl ? (
        <form onSubmit={bind} className="space-y-2">
          <p className="text-[11px] leading-relaxed text-[var(--text-secondary)]">
            這個帳號還沒綁定試算表，衣櫃只存在這台。要在手機和電腦共用：在自己的 Google 雲端硬碟建一份空白試算表，分享給{' '}
            <span className="ui-mono break-all text-[var(--text-primary)]">{serviceAccount || 'Outfit 的服務帳號'}</span>
            （權限選「編輯者」），再把網址貼在這裡。綁定會存在帳號裡，換裝置登入也會自動同步；示範資料不會上傳。
          </p>
          <div className="flex gap-2">
            <input
              type="url"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://docs.google.com/spreadsheets/d/…"
              aria-label="Google 試算表網址"
              className={FIELD}
            />
            <button type="submit" disabled={busy || !url.trim()} className="ui-accent-btn shrink-0 px-3.5 py-2 font-semibold disabled:opacity-50">
              {busy ? '確認中…' : '綁定'}
            </button>
          </div>
        </form>
      ) : (
        <>
          <p className="text-[11px] text-[var(--text-secondary)]">
            <a href={link.sheetUrl} target="_blank" rel="noreferrer" className="text-[var(--accent)] underline">
              {link.name || '我的試算表'}
            </a>
            {' · '}
            {state.kind === 'syncing'
              ? `${state.text}…`
              : link.lastSyncAt
                ? `上次同步 ${new Date(link.lastSyncAt).toLocaleString('zh-TW', { dateStyle: 'short', timeStyle: 'short' })}`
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
            <button type="button" onClick={onUnbind} className={ACTION}>
              <Unlink className="h-3.5 w-3.5 text-[var(--accent)]" />
              <span>解除綁定</span>
            </button>
          </div>
        </>
      )}
      {message && (
        <p role="alert" className="break-all text-[11px] text-[var(--warn)]">
          {message}
        </p>
      )}
    </div>
  );
};
