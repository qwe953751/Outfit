import React, { useEffect, useState } from 'react';
import { Cloud, RefreshCw, Unlink } from 'lucide-react';
import type { CloudLink } from '../types';
import type { CloudState } from '../cloud/useCloudSync';
import type { GoogleWorkspace } from '../cloud/client';
import { canApplyPlan } from '../cloud/drive';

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
  /** 最近一次 Google 綁定要使用者處理的事（從同意頁回來時面板是關著的）。 */
  notice: string;
  onLinkDrive: (folder?: string) => Promise<void>;
  onLinkFolder: (folder?: string) => Promise<void>;
  onUnlinkDrive: () => Promise<void>;
}

export const CloudPanel: React.FC<CloudPanelProps> = ({
  link, state, onUnbind, onSync, googleWorkspace, serviceAccount, notice, onLinkDrive, onLinkFolder, onUnlinkDrive,
}) => {
  const drive = link.drive;
  const hasBinding = Boolean(link.sheetUrl);
  const connected = hasBinding && drive?.mode === 'workspace' && drive.linked && drive.ready;
  // 建帳號時填了資料夾的人還沒綁定，預設停在要他完成的那個選項。
  const currentMode = connected || (!hasBinding && drive?.mode === 'workspace') ? 'workspace' : 'link';
  const currentPlan = connected ? '同步紀錄與照片' : hasBinding ? '只同步紀錄' : '尚未綁定';
  const bound = drive?.folderUrl ?? '';
  const approved = googleWorkspace?.folderUrl ?? '';
  const needsConsent = Boolean(googleWorkspace?.ownerAuthorization && !googleWorkspace.authorized);
  const [folder, setFolder] = useState(approved || bound);
  const [mode, setMode] = useState<'link' | 'workspace'>(currentMode);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const showSettings = editing || !hasBinding;
  const applying = busy || state.kind === 'syncing';
  const canApply = !applying && canApplyPlan(mode, folder, googleWorkspace);

  useEffect(() => {
    setFolder(approved || bound);
    setMode(currentMode);
    setEditing(false);
    setMessage(null);
  }, [approved, bound, currentMode, hasBinding, link.loginId]);

  const edit = (open: boolean) => {
    setMode(currentMode);
    setFolder(approved || bound);
    setMessage(null);
    setEditing(open);
  };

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
    <button type="button" disabled={applying} onClick={() => onSync()} className={ACTION}>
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

      <section aria-label="目前的 Google 同步方案" className="space-y-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2.5">
        <p role="status">
          <span className={HINT}>目前方案</span>{' '}
          <strong>{currentPlan}</strong>
        </p>
        {hasBinding && !connected && (
          <p className={HINT}>
            新加入的照片留在原裝置{state.kind === 'idle' && state.held ? `（這台有 ${state.held} 張）` : ''}。
          </p>
        )}
        {link.sheetUrl && syncStatus()}
        {hasBinding && (
          <div className="flex flex-wrap gap-2">
            {link.sheetUrl && syncButton}
            {!showSettings && <button type="button" onClick={() => edit(true)} disabled={busy} className={ACTION}>變更方案</button>}
            <button type="button" disabled={applying} onClick={drive?.mode ? unlink : onUnbind} className={ACTION}>
              <Unlink className="h-3.5 w-3.5 text-[var(--accent)]" />
              解除綁定
            </button>
          </div>
        )}
      </section>

      {showSettings && (
        <form
          className="space-y-2 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2.5"
          onSubmit={(event) => {
            event.preventDefault();
            if (!canApply) return;
            void act(async () => {
              await (mode === 'workspace' ? onLinkDrive(folder.trim()) : onLinkFolder(folder.trim()));
              setEditing(false);
            });
          }}
        >
          <fieldset disabled={busy} className="space-y-2">
            <legend className="font-semibold">{hasBinding ? '變更同步方案' : '設定同步方案'}</legend>
            <label className="block">
              <span className={HINT}>Google Drive 資料夾連結</span>
              <input type="url" required value={folder} readOnly={Boolean(approved || (hasBinding && bound))}
                onChange={(event) => setFolder(event.target.value)}
                placeholder="https://drive.google.com/drive/folders/…" className={FIELD} />
            </label>
            {approved && (mode === 'link' || connected) && <p className={HINT}>{driveLink(approved)}</p>}
            <p className={HINT}>{hasBinding ? '套用後才會變更目前方案。' : '選擇同步內容。'}</p>
            <label className="flex items-start gap-2 border border-[var(--border-subtle)] p-2">
              <input type="radio" name="cloud-sync-mode" checked={mode === 'link'} onChange={() => setMode('link')} />
              <span><strong>只同步紀錄</strong><br /><span className={HINT}>更新試算表，照片留在加入照片的裝置。</span></span>
            </label>
            <label className="flex items-start gap-2 border border-[var(--border-subtle)] p-2">
              <input type="radio" name="cloud-sync-mode" checked={mode === 'workspace'} onChange={() => setMode('workspace')} />
              <span><strong>同步紀錄與照片</strong><br /><span className={HINT}>更新試算表及原圖，其他裝置可看預覽。</span></span>
            </label>
          </fieldset>
          {mode === 'link' && !hasBinding && serviceAccount && (
            <p className={HINT}>請將編輯權限直接分享給 Outfit 服務帳號 <span className="break-all">{serviceAccount}</span>。</p>
          )}
          {mode === 'workspace' && !googleWorkspace && (
            <p role="status" className={HINT}>正在確認帳號的 Google 設定。若一直停在這裡，請檢查網路後重新整理。</p>
          )}
          {mode === 'workspace' && needsConsent && (
            <p className={HINT}>
              按下後會開啟 Google 同意頁。用這個資料夾的 Google 帳號按「允許」，回來就完成綁定。這個授權只能存取 Outfit 自己建立的檔案，看不到你雲端硬碟裡的其他東西。
            </p>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <button type="submit" disabled={!canApply}
              className="ui-accent-btn px-3.5 py-2 font-semibold disabled:opacity-50">
              {busy ? '檢查中…' : mode === 'workspace' && !connected ? '確認授權並綁定' : hasBinding ? '套用方案' : '確認綁定'}
            </button>
            {hasBinding && <button type="button" onClick={() => edit(false)} disabled={busy} className={ACTION}>取消變更</button>}
          </div>
        </form>
      )}
      {(message ?? notice) && <p role="alert" className="break-words text-[11px] leading-relaxed text-[var(--warn)]">{message ?? notice}</p>}
    </div>
  );
};
