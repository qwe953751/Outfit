import React, { useEffect, useState } from 'react';
import { Cloud, RefreshCw, Unlink } from 'lucide-react';
import type { CloudLink } from '../types';
import type { CloudState } from '../cloud/useCloudSync';
import { GOOGLE_WARNING, LINK_REQUIREMENT, ModeCards, type FolderMode } from './FolderChoice';

const FIELD =
  'ui-pill w-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-xs focus:border-[var(--accent)] focus:outline-none';
const ACTION =
  'ui-pill flex items-center gap-1.5 border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1.5 text-[11px] font-medium hover:border-[var(--accent)]';
const HINT = 'text-[11px] leading-relaxed text-[var(--text-secondary)]';

export interface CloudPanelProps {
  /** 登入中的帳號。 */
  link: CloudLink;
  state: CloudState;
  /** 舊做法綁定的試算表（例如 Frank 原本那份）解除綁定。 */
  onUnbind: () => void;
  onSync: (mode?: 'stop' | 'restore' | 'accept') => void;
  /** 後端設定的 Google OAuth 用戶端編號；空字串＝還不能連結。 */
  googleClientId: string;
  /**
   * 連結 Google（還沒授權會整頁導到 Google），沒連結時可以貼任意資料夾。
   * 連結中不能換資料夾：不帶網址就是「重新檢查」同一個資料夾；要換請先解除連結。
   */
  onLinkDrive: (folder?: string) => Promise<void>;
  /** 只用連結：帶網址＝綁定；不帶＝重新檢查同一個資料夾。 */
  onLinkFolder: (folder?: string) => Promise<void>;
  onUnlinkDrive: () => Promise<void>;
}

const Tag: React.FC<{ auth?: boolean }> = ({ auth }) => (
  <span
    className={`whitespace-nowrap rounded-[2px] border bg-[var(--bg-surface)] px-1.5 py-px text-[10px] ${
      auth ? 'border-[var(--accent)] text-[var(--accent)]' : 'border-[var(--border-strong)] text-[var(--text-secondary)]'
    }`}
  >
    {auth ? '已授權 Google' : '只用連結'}
  </span>
);

/**
 * 這個帳號自己的 Google：使用者貼上自己能編輯的雲端硬碟資料夾，授權一次，
 * 網站在裡面建好試算表「Outfit 衣櫃資料」和三個原圖資料夾。綁定存在帳號設定裡，換裝置登入也會自動同步。
 */
export const CloudPanel: React.FC<CloudPanelProps> = ({
  link, state, onUnbind, onSync, googleClientId, onLinkDrive, onLinkFolder, onUnlinkDrive,
}) => {
  const linked = Boolean(link.drive?.linked);
  /** 只用連結（沒授權 Google，靠資料夾的「知道連結的任何人＝編輯者」同步試算表）。 */
  const linkOnly = !linked && link.drive?.mode === 'link';
  /** 該模式要的都設定好了才算真的在存；只授權了、或只記下資料夾都還不算。 */
  const ready = (linked || linkOnly) && Boolean(link.drive?.ready) && Boolean(link.sheetUrl);
  const [mode, setMode] = useState<FolderMode>('link');
  /** 上次綁定的資料夾（建立帳號時或上次連結時貼的）：連結中不能換，解除連結後可以沿用或改貼別的。 */
  const bound = link.drive?.folderUrl ?? '';
  const [folder, setFolder] = useState(bound);
  // 帳號資料晚一點才問到時，補填上次綁定的資料夾（使用者已經在打字就不動）。
  useEffect(() => {
    if (bound) setFolder((f) => f || bound);
  }, [bound]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const folderLink = (label: string) =>
    bound ? (
      <a href={bound} target="_blank" rel="noreferrer" className="mx-0.5 text-[var(--accent)] underline">
        {label}
      </a>
    ) : (
      label
    );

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

  /** 還沒連結：貼資料夾，選只用連結或授權 Google（和新增使用者同一組選項卡）。 */
  const folderForm = (
    <form
      className="space-y-2"
      onSubmit={(e) => {
        e.preventDefault();
        void act(() => (mode === 'oauth' ? onLinkDrive(folder) : onLinkFolder(folder)));
      }}
    >
      <input
        type="url"
        value={folder}
        onChange={(e) => setFolder(e.target.value)}
        placeholder="https://drive.google.com/drive/folders/…"
        aria-label="Google 雲端硬碟資料夾網址"
        className={FIELD}
      />
      <p className={`${HINT} border-l-2 border-[var(--border-strong)] pl-2`}>{LINK_REQUIREMENT}</p>
      <ModeCards value={mode} onChange={setMode} oauthOff={!googleClientId} label="資料夾的連結方式" />
      <button type="submit" disabled={busy || !folder.trim()} className="ui-accent-btn px-3.5 py-2 font-semibold disabled:opacity-50">
        {busy ? (mode === 'oauth' ? '前往 Google…' : '連結中…') : mode === 'oauth' ? '前往 Google 授權' : '連結資料夾'}
      </button>
      {mode === 'oauth' && <p className={HINT}>{GOOGLE_WARNING}</p>}
    </form>
  );

  /** 授權 Google（只用連結的帳號升級用）：沿用同一個資料夾與試算表。 */
  const authorizeButton = (
    <button
      type="button"
      disabled={busy || !googleClientId || !bound}
      onClick={() => void act(() => onLinkDrive(bound))}
      className="ui-accent-btn px-3.5 py-2 font-semibold disabled:opacity-50"
    >
      {busy ? '前往 Google…' : '授權 Google'}
    </button>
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

  const unlinkButton = (
    <button
      type="button"
      disabled={busy}
      onClick={() =>
        window.confirm('解除後這個帳號在每台裝置都不再同步，衣櫃只存在各自的裝置，新照片的原圖留在拍照的裝置。雲端硬碟裡的試算表和原圖不會刪除，資料夾的共用設定也不會改。確定嗎？') &&
        void act(onUnlinkDrive)
      }
      className={ACTION}
    >
      <Unlink className="h-3.5 w-3.5 text-[var(--accent)]" />
      <span>解除連結</span>
    </button>
  );

  const syncButton = (
    <button type="button" disabled={state.kind === 'syncing'} onClick={() => onSync()} className={ACTION}>
      <RefreshCw className="h-3.5 w-3.5 text-[var(--accent)]" />
      <span>立即同步</span>
    </button>
  );

  return (
    <div className="space-y-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3.5 text-xs">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 font-semibold">
          <Cloud className="h-3.5 w-3.5 text-[var(--accent)]" />
          <span>Google 雲端（試算表與原圖）</span>
        </div>
        {(linked || linkOnly) && <Tag auth={linked} />}
      </div>

      {linkOnly && ready ? (
        <>
          <p className={HINT}>
            資料同步到你{folderLink('資料夾')}裡的試算表。原圖只留在拍照的裝置
            {state.kind === 'idle' && state.held ? `（這台有 ${state.held} 張）` : ''}，其他裝置看不到照片。
          </p>
          {syncStatus()}
          <div className="space-y-2 rounded-[2px] border border-dashed border-[var(--accent)] bg-[var(--bg-surface)] p-2.5">
            <p className={HINT}>
              想讓原圖也存進雲端硬碟、每台都看得到照片：授權一次 Google 就好，資料夾和試算表照舊。
              {googleClientId ? GOOGLE_WARNING : '（管理者還沒完成 Google 授權的設定，暫時不能授權。）'}
            </p>
            {authorizeButton}
          </div>
          <div className="flex flex-wrap gap-2">
            {syncButton}
            {unlinkButton}
          </div>
        </>
      ) : linkOnly ? (
        <>
          <div className="space-y-2 rounded-lg border border-[var(--warn)]/40 bg-[var(--warn-soft)] p-2.5">
            <p className="text-[11px] leading-relaxed text-[var(--warn)]">
              網站還沒接好這個{folderLink('資料夾')}，資料先存在這台。請確認資料夾的「共用」是「知道連結的任何人」＋「編輯者」；
              網站建不了試算表時，請在資料夾裡按「新增」→「Google 試算表」建一份空白的。處理好後按「重新檢查」。連結中不能更換資料夾，要換請先「解除連結」。
            </p>
            <button type="button" disabled={busy} onClick={() => void act(() => onLinkFolder())} className={ACTION}>
              <RefreshCw className="h-3.5 w-3.5 text-[var(--accent)]" />
              <span>{busy ? '檢查中…' : '重新檢查'}</span>
            </button>
          </div>
          <p className={HINT}>不想開連結共用：改按「授權 Google」，資料夾維持「限制」也能用。</p>
          <div className="flex flex-wrap items-center gap-2">
            {authorizeButton}
            {unlinkButton}
          </div>
        </>
      ) : ready ? (
        <>
          <p className={HINT}>
            資料和原圖存在你自己的雲端硬碟{folderLink('資料夾')}：試算表與單品原圖／靈感原圖／實穿原圖。
          </p>
          {syncStatus()}
          <div className="flex flex-wrap gap-2">
            {syncButton}
            {unlinkButton}
          </div>
        </>
      ) : linked ? (
        <>
          {link.sheetUrl && syncStatus()}
          <div className="space-y-2 rounded-lg border border-[var(--warn)]/40 bg-[var(--warn-soft)] p-2.5">
            <p className="text-[11px] leading-relaxed text-[var(--warn)]">
              Google 已授權，但綁定的{folderLink('資料夾')}還沒設定好，原圖先留在拍照的裝置。連結中不能更換資料夾：依下方或跳出的原因排查（例如請擁有者給你「編輯者」權限、從垃圾桶還原），處理好後按「重新檢查」。真的要改用別的資料夾，請先「解除連結」再重新綁定。
            </p>
            {state.kind === 'idle' && state.note && !message && <p className="text-[11px] leading-relaxed text-[var(--warn)]">{state.note}</p>}
            <button type="button" disabled={busy} onClick={() => void act(() => onLinkDrive())} className={ACTION}>
              <RefreshCw className="h-3.5 w-3.5 text-[var(--accent)]" />
              <span>{busy ? '檢查中…' : '重新檢查'}</span>
            </button>
          </div>
          <div className="flex flex-wrap gap-2">
            {link.sheetUrl && syncButton}
            {unlinkButton}
          </div>
        </>
      ) : (
        <>
          {link.sheetUrl && (
            <>
              {syncStatus()}
              <div className="flex flex-wrap gap-2">
                {syncButton}
                <button type="button" onClick={onUnbind} className={ACTION}>
                  <Unlink className="h-3.5 w-3.5 text-[var(--accent)]" />
                  <span>解除綁定</span>
                </button>
              </div>
            </>
          )}
          <p className={HINT}>
            {link.sheetUrl ? '原圖還沒有地方存，先留在拍照的裝置。' : '這個帳號還沒連結雲端硬碟，衣櫃只存在這台。'}
            貼上你自己 Google 雲端硬碟裡一個資料夾的網址（連結中不能更換，要換得先解除連結），
            {link.sheetUrl
              ? '選「只用連結」時上面這份試算表繼續使用；選「授權 Google」時另外建立單品原圖、靈感原圖、實穿原圖三個資料夾。'
              : '網站會在資料夾裡使用試算表「Outfit 衣櫃資料」；授權 Google 時另外建立單品原圖、靈感原圖、實穿原圖三個資料夾，都佔你自己的空間。'}
          </p>
          {folderForm}
          {bound && (
            <p className={HINT}>
              上面先填好上次綁定的{folderLink('資料夾')}，也可以改貼別的。換到別的資料夾時，網站會在新資料夾放入這台的衣櫃；舊資料夾裡的檔案不會搬過去，也不會刪。
            </p>
          )}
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
