import React, { useEffect, useState } from 'react';
import { Cloud, RefreshCw, Unlink } from 'lucide-react';
import type { CloudLink } from '../types';
import type { CloudState } from '../cloud/useCloudSync';
import type { GoogleWorkspace } from '../cloud/client';

const FIELD =
  'ui-pill w-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-xs focus:border-[var(--accent)] focus:outline-none';
const ACTION =
  'ui-pill flex items-center gap-1.5 border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1.5 text-[11px] font-medium hover:border-[var(--accent)] disabled:opacity-50';
const HINT = 'text-[11px] leading-relaxed text-[var(--text-secondary)]';

export interface CloudPanelProps {
  link: CloudLink;
  state: CloudState;
  onUnbind: () => void;
  onSync: (mode?: 'stop' | 'restore' | 'accept') => void;
  googleWorkspace: GoogleWorkspace | null;
  serviceAccount: string;
  onLinkDrive: (folder?: string) => Promise<void>;
  onLinkFolder: (folder?: string) => Promise<void>;
  onUnlinkDrive: () => Promise<void>;
}

export const CloudPanel: React.FC<CloudPanelProps> = ({
  link, state, onUnbind, onSync, googleWorkspace, serviceAccount, onLinkDrive, onLinkFolder, onUnlinkDrive,
}) => {
  const drive = link.drive;
  const connected = drive?.mode === 'workspace' && drive.linked && drive.ready;
  const legacySheet = drive?.mode === 'link';
  const legacyAuth = drive?.mode === 'legacy';
  const bound = drive?.folderUrl ?? '';
  const approved = googleWorkspace?.folderUrl ?? '';
  const photosReady = Boolean(googleWorkspace && (!googleWorkspace.ownerAuthorization || googleWorkspace.authorized));
  const [folder, setFolder] = useState(bound);
  const [mode, setMode] = useState<'link' | 'workspace'>(connected ? 'workspace' : 'link');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  useEffect(() => {
    setFolder(approved || bound);
    setMessage(null);
  }, [approved, bound, link.loginId]);
  useEffect(() => setMode(connected || drive?.mode === 'workspace' ? 'workspace' : 'link'), [connected, drive?.mode, link.loginId]);

  const act = async (fn: () => Promise<void>) => {
    setBusy(true);
    setMessage(null);
    try {
      await fn();
    } catch (err) {
      setMessage(err instanceof Error ? err.message : 'Google 操作失敗');
    } finally {
      setBusy(false);
    }
  };

  const driveLink = (url: string) => (
    <a href={url} target="_blank" rel="noreferrer" className="text-[var(--accent)] underline">
      開啟指定資料夾
    </a>
  );

  /** 試算表同步的狀態、異常與手動同步。 */
  const syncStatus = () => (
    <>
      <p className={HINT}>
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
      {state.kind === 'idle' && state.note && <p className="text-[11px] leading-relaxed text-[var(--warn)]">{state.note}</p>}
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
    </>
  );

  const syncButton = (
    <button type="button" disabled={state.kind === 'syncing'} onClick={() => onSync()} className={ACTION}>
      <RefreshCw className="h-3.5 w-3.5 text-[var(--accent)]" />
      <span>立即同步</span>
    </button>
  );
  const unlink = () => {
    if (window.confirm('解除後，各裝置停止同步此帳號的衣櫃。雲端試算表與照片會保留。確定要解除連結嗎？')) {
      void act(onUnlinkDrive);
    }
  };

  return (
    <div className="space-y-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3.5 text-xs">
      <div className="flex items-center gap-1.5 font-semibold">
        <Cloud className="h-3.5 w-3.5 text-[var(--accent)]" />
        <span>Google 雲端（試算表與照片）</span>
      </div>

      <form
        className="space-y-2 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2.5"
        onSubmit={(event) => {
          event.preventDefault();
          if (mode === 'workspace' && !photosReady) return;
          void act(() => mode === 'workspace' ? onLinkDrive(folder.trim()) : onLinkFolder(folder.trim()));
        }}
      >
        <label className="block">
          <span className={HINT}>Google Drive 資料夾連結</span>
          <input type="url" required value={folder} readOnly={Boolean(approved) || mode === 'workspace'} onChange={(event) => setFolder(event.target.value)}
            placeholder={mode === 'workspace' ? '等待管理者設定資料夾' : 'https://drive.google.com/drive/folders/…'} className={FIELD} />
        </label>
        {approved && (mode === 'link' || connected) && <p className={HINT}>{driveLink(approved)}</p>}
        <fieldset className="space-y-2">
          <legend className={HINT}>同步內容</legend>
          <label className="flex items-start gap-2 border border-[var(--border-subtle)] p-2">
            <input type="radio" name="cloud-sync-mode" checked={mode === 'link'} onChange={() => setMode('link')} />
            <span><strong>只同步紀錄</strong><br /><span className={HINT}>更新試算表，照片留在加入照片的裝置。</span></span>
          </label>
          <label className="flex items-start gap-2 border border-[var(--border-subtle)] p-2">
            <input type="radio" name="cloud-sync-mode" checked={mode === 'workspace'} onChange={() => setMode('workspace')} />
            <span><strong>同步紀錄與照片</strong><br /><span className={HINT}>更新試算表及原圖，其他裝置可看預覽。</span></span>
          </label>
        </fieldset>
        {mode === 'link' && !connected && !legacySheet && serviceAccount && (
          <p className={HINT}>請將編輯權限直接分享給 Outfit 服務帳號 <span className="break-all">{serviceAccount}</span>。</p>
        )}
        {mode === 'workspace' && !photosReady && (
          <p role="status" className={HINT}>照片同步等待管理者設定指定資料夾的 Google 權限。可先選「只同步紀錄」。</p>
        )}
        {mode === 'workspace' && photosReady && !connected && (
          <p className={HINT}>確認後，Outfit 會在這個已指定的資料夾同步紀錄與照片。</p>
        )}
        <button type="submit" disabled={busy || !folder.trim() || (mode === 'workspace' && !photosReady)}
          className="ui-accent-btn px-3.5 py-2 font-semibold disabled:opacity-50">
          {busy ? '檢查中…' : mode === 'workspace' && !connected ? '確認授權並綁定' : '套用同步設定'}
        </button>
      </form>

      {(connected || legacySheet || !googleWorkspace || googleWorkspace.ownerAuthorization) && link.sheetUrl && (
        <>
          {syncStatus()}
          <div className="flex flex-wrap gap-2">
            {syncButton}
            {!drive?.mode && <button type="button" onClick={onUnbind} className={ACTION}>解除試算表綁定</button>}
          </div>
        </>
      )}

      {legacySheet && (
        <p className={HINT}>
          目前只同步紀錄。照片留在加入照片的裝置{state.kind === 'idle' && state.held ? `（這台有 ${state.held} 張）` : ''}。
        </p>
      )}

      {(connected || legacySheet || legacyAuth) && bound && (
        <button type="button" disabled={busy} onClick={unlink} className={ACTION}>
          <Unlink className="h-3.5 w-3.5 text-[var(--accent)]" />
          <span>解除連結</span>
        </button>
      )}
      {message && <p role="alert" className="break-all text-[11px] text-[var(--warn)]">{message}</p>}
    </div>
  );
};
