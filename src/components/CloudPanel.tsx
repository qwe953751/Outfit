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
  const [folder, setFolder] = useState(bound);
  const [target, setTarget] = useState(approved);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  useEffect(() => {
    setFolder(bound);
    setMessage(null);
  }, [bound, link.loginId]);
  useEffect(() => setTarget(approved), [approved, link.loginId]);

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

      <div className="space-y-2 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2.5">
        <p className={HINT}>
          Google Sheets 存衣櫃紀錄，Google Drive 存原圖與預覽。網站可讀寫指定的 Outfit 工作區，Worker 可讀取同一工作區。
        </p>
        {googleWorkspace ? (
          <p className={HINT}>
            {driveLink(googleWorkspace.folderUrl)}
            {googleWorkspace.type === 'folder' && ' · 僅限這個共用資料夾'}
            {!connected && <> · 網站服務帳號 <span className="break-all">{googleWorkspace.writerEmail}</span></>}
          </p>
        ) : (
          <p className={HINT}>{bound && connected ? driveLink(bound) : bound && drive?.mode === 'workspace' ? '已收到資料夾連結，權限完成後會自動連結。' : '管理者尚未指定 Outfit 工作區。'}</p>
        )}
        {legacyAuth && <p className={HINT}>舊版個人 Google 授權已停用。確認既有資料遷入工作區後，再按「授權 Google」。</p>}
        <form className="space-y-2" onSubmit={(event) => {
          event.preventDefault();
          void act(() => onLinkDrive(target.trim()));
        }}>
          {googleWorkspace && !connected && (
            <label className="block">
              <span className={HINT}>Google Drive 資料夾連結</span>
              <input
                type="url" required value={target} onChange={(event) => setTarget(event.target.value)} className={FIELD}
              />
            </label>
          )}
          <button type="submit" disabled={busy || !googleWorkspace || !target.trim()}
            className="ui-accent-btn px-3.5 py-2 font-semibold disabled:opacity-50">
            {busy ? '檢查中…' : connected ? '重新檢查工作區' : '授權 Google'}
          </button>
        </form>
      </div>

      {(connected || !googleWorkspace) && link.sheetUrl && (
        <>
          {syncStatus()}
          <div className="flex flex-wrap gap-2">
            {syncButton}
            {!drive?.mode && <button type="button" onClick={onUnbind} className={ACTION}>解除試算表綁定</button>}
          </div>
        </>
      )}

      {!googleWorkspace && legacySheet && (
        <p className={HINT}>
          目前只同步試算表。照片留在拍照的裝置{state.kind === 'idle' && state.held ? `（這台有 ${state.held} 張）` : ''}。
        </p>
      )}

      {!googleWorkspace && !legacyAuth && drive?.mode !== 'workspace' && (!legacySheet || !drive?.ready) && (
        <form
          className="space-y-2"
          onSubmit={(event) => {
            event.preventDefault();
            void act(() => onLinkFolder(legacySheet ? undefined : folder));
          }}
        >
          <label className="block">
            <span className={HINT}>只用連結（只同步試算表）</span>
            <input
              type="url"
              value={folder}
              readOnly={legacySheet}
              onChange={(event) => setFolder(event.target.value)}
              placeholder="https://drive.google.com/drive/folders/…"
              className={FIELD}
            />
          </label>
          <p className={HINT}>將資料夾的編輯權限直接分享給 Outfit 服務帳號。{serviceAccount && <> 帳號 <span className="break-all">{serviceAccount}</span></>}</p>
          <button type="submit" disabled={busy || !folder.trim()} className={ACTION}>
            {legacySheet ? '重新檢查' : '連結試算表資料夾'}
          </button>
        </form>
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
