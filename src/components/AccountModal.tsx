import React, { useEffect, useRef, useState } from 'react';
import { Download, Lock, LogOut, RotateCcw, Trash2, Upload, X } from 'lucide-react';
import type { AppData, UserProfile, Workspace } from '../types';
import { ACCOUNT_PATTERN, MIN_PASSWORD, type DirectoryEntry, type NewAccount } from '../cloud/client';
import { switcherRows } from '../cloud/account';
import { folderIdFrom } from '../cloud/drive';
import { isGuest } from '../state/workspace';
import { CloudPanel, type CloudPanelProps } from './CloudPanel';
import { GOOGLE_WARNING, LINK_REQUIREMENT, ModeCards, type FolderMode } from './FolderChoice';
import { AdminPanel, type AdminPanelProps } from './AdminPanel';

const FIELD =
  'ui-pill w-full border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-xs focus:border-[var(--accent)] focus:outline-none';
const ACTION =
  'ui-pill flex items-center gap-1.5 border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1.5 text-[11px] font-medium hover:border-[var(--accent)]';
const HINT = 'text-[11px] leading-relaxed text-[var(--text-muted)]';
const LABEL = 'mb-1 block text-[11px] font-semibold text-[var(--text-secondary)]';

/** 送出表單：忙碌中鎖住按鈕，失敗時顯示後端或登入給的原因。 */
function useSubmit() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (task: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await task();
    } catch (err) {
      setError(err instanceof Error ? err.message : '操作失敗，請重試');
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, run };
}

const ErrorLine: React.FC<{ text: string | null }> = ({ text }) =>
  text ? (
    <p role="alert" className="text-[11px] text-[var(--warn)]">
      {text}
    </p>
  ) : null;

/** 切換到這台的另一個帳號：輸入那個帳號的密碼。 */
const PasswordRow: React.FC<{ email: string; onSubmit: (password: string) => Promise<void> }> = ({ email, onSubmit }) => {
  const [password, setPassword] = useState('');
  const { busy, error, run } = useSubmit();
  return (
    <form className="space-y-1.5 px-1" onSubmit={(e) => { e.preventDefault(); void run(() => onSubmit(password)); }}>
      <input type="email" name="username" autoComplete="username" value={email} readOnly tabIndex={-1} aria-hidden="true" className="sr-only" />
      <div className="flex gap-2">
        <input
          type="password"
          name="password"
          autoFocus
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          placeholder="密碼"
          aria-label={`帳號 ${email.split('@')[0]} 的密碼`}
          autoComplete="current-password"
          className={FIELD}
        />
        <button type="submit" disabled={busy || !password} className="ui-accent-btn shrink-0 px-3.5 py-2 text-xs font-semibold disabled:opacity-50">
          {busy ? '登入中…' : '登入'}
        </button>
      </div>
      <ErrorLine text={error} />
    </form>
  );
};

export const AccountModal: React.FC<{
  open: boolean;
  onClose: () => void;
  profiles: UserProfile[];
  workspaces: Record<string, Workspace>;
  currentUser: UserProfile;
  /** 每位使用者的帳號（訪客沒有）。 */
  accounts: NonNullable<AppData['cloud']>;
  /** 目前帳號登入中時才有。 */
  cloud?: CloudPanelProps;
  /** 目前是最高權限帳號時才有。 */
  admin?: AdminPanelProps;
  /** 能登入的帳號（不用登入就能讀）；讀不到時改顯示手動輸入帳號。 */
  loadDirectory: () => Promise<DirectoryEntry[]>;
  onGuest: () => void;
  onSignIn: (account: string, password: string) => Promise<void>;
  onRegister: (account: NewAccount) => Promise<void>;
  onLogout: () => void;
  onDeleteAccount: (password: string) => Promise<void>;
  hasDemo: boolean;
  onClearDemo: () => void;
  onExportBackup: () => void;
  onImportBackup: (file: File) => void;
  onResetData: () => void;
}> = ({
  open,
  onClose,
  profiles,
  workspaces,
  currentUser,
  accounts,
  cloud,
  admin,
  loadDirectory,
  onGuest,
  onSignIn,
  onRegister,
  onLogout,
  onDeleteAccount,
  hasDemo,
  onClearDemo,
  onExportBackup,
  onImportBackup,
  onResetData,
}) => {
  const [unlocking, setUnlocking] = useState<string | null>(null);
  const [directory, setDirectory] = useState<DirectoryEntry[] | null>(null);
  const [listState, setListState] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [signIn, setSignIn] = useState({ account: '', password: '' });
  const [form, setForm] = useState({ account: '', password: '', folder: '' });
  const [mode, setMode] = useState<FolderMode>('link');
  const [deletePassword, setDeletePassword] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const signInForm = useSubmit();
  const registerForm = useSubmit();
  const deleteForm = useSubmit();
  const backupInputRef = useRef<HTMLInputElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current;
    if (!open || !element) return;
    element.showModal();
    return () => element.close();
  }, [open]);
  useEffect(() => {
    if (!open) return;
    let alive = true;
    loadDirectory().then(
      (users) => alive && (setDirectory(users), setListState('ready')),
      () => alive && setListState('failed')
    );
    return () => {
      alive = false;
    };
  }, [open, loadDirectory]);
  if (!open) return null;

  const current = accounts[currentUser.profileId];
  const loggedIn = Boolean(current?.loginId);
  const isOwner = loggedIn && current?.role === 'owner';
  const account = form.account.trim().toLowerCase();
  const accountOk = ACCOUNT_PATTERN.test(account);
  const synced = Boolean(loggedIn && current?.sheetUrl);
  const rows = switcherRows(profiles, workspaces, currentUser.profileId, accounts, directory);

  return (
    <dialog ref={dialog} aria-labelledby="account-heading"
      className="ui-surface m-auto max-h-[90vh] w-[calc(100%-1.5rem)] max-w-xl overflow-y-auto p-4 text-[var(--text-primary)] backdrop:bg-black/65 backdrop:backdrop-blur-xs sm:p-6"
      onCancel={(event) => { event.preventDefault(); onClose(); }}
      onClick={(event) => {
        if (event.target !== dialog.current) return;
        const box = event.currentTarget.getBoundingClientRect();
        if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) onClose();
      }}>
      <div className="space-y-4">
        <div className="flex items-center justify-between border-b border-[var(--border-subtle)] pb-3">
          <h2 id="account-heading" className="ui-display text-2xl font-semibold">切換使用者</h2>
          <button autoFocus onClick={onClose} aria-label="關閉" className="ui-pill p-1 text-[var(--text-muted)]">
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="space-y-2">
          {rows.map((row) => {
            const open = unlocking === row.key;
            return (
              <div key={row.key} className="space-y-1.5">
                <button
                  type="button"
                  disabled={row.isCurrent}
                  aria-expanded={!row.guest && !row.isCurrent ? open : undefined}
                  onClick={() => (row.guest ? onGuest() : setUnlocking(open ? null : row.key))}
                  className={`flex w-full items-center justify-between rounded-xl border p-3 text-left transition ${
                    row.isCurrent
                      ? 'border-[var(--accent)] bg-[var(--accent-soft)]/50'
                      : open
                        ? 'border-[var(--accent)] bg-[var(--bg-canvas)]'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] hover:border-[var(--border-strong)]'
                  }`}
                >
                  <div className="flex items-center gap-3">
                    <div className="flex h-9 w-9 items-center justify-center rounded-full bg-[var(--text-primary)] text-xs font-bold text-[var(--bg-canvas)]">
                      {row.initials}
                    </div>
                    <div>
                      <div className="flex items-center gap-1 text-xs font-semibold">
                        {row.name}
                        {row.role === 'owner' && <span className="ui-mono text-[10px] font-normal text-[var(--accent)]">管理者</span>}
                      </div>
                      <div className="ui-mono text-[10px] text-[var(--text-muted)]">{row.detail}</div>
                    </div>
                  </div>
                  <span className={`flex items-center gap-1 text-[11px] ${row.isCurrent ? 'ui-ok-soft px-1.5 py-0.5' : 'text-[var(--accent)]'}`}>
                    {row.isCurrent ? '使用中' : row.guest ? '切換' : <><Lock className="h-3 w-3" aria-hidden="true" />登入</>}
                  </span>
                </button>
                {open && row.email && !row.isCurrent && (
                  <PasswordRow email={row.email} onSubmit={(password) => onSignIn(row.email!, password)} />
                )}
              </div>
            );
          })}
          {listState === 'loading' && <p className={HINT}>正在讀取帳號清單…</p>}
        </div>

        {isGuest(currentUser.profileId) && (
          <p className={HINT}>點自己的名字、輸入密碼就能登入，這台之後會自動登入。訪客不用登入，衣櫃從示範資料開始、只存在這台。</p>
        )}

        {listState === 'failed' && (
          <details className="ui-pill border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3.5 text-xs">
            <summary className="cursor-pointer font-semibold">讀不到帳號清單：直接輸入帳號登入</summary>
            <form
              className="mt-2.5 space-y-2"
              onSubmit={(e) => {
                e.preventDefault();
                void signInForm.run(() => onSignIn(signIn.account, signIn.password));
              }}
            >
              <div className="flex gap-2">
                <input
                  name="username"
                  value={signIn.account}
                  onChange={(e) => setSignIn({ ...signIn, account: e.target.value })}
                  placeholder="帳號"
                  aria-label="帳號"
                  autoComplete="username"
                  autoCapitalize="none"
                  className={FIELD}
                />
                <input
                  type="password"
                  name="password"
                  value={signIn.password}
                  onChange={(e) => setSignIn({ ...signIn, password: e.target.value })}
                  placeholder="密碼"
                  aria-label="密碼"
                  autoComplete="current-password"
                  className={FIELD}
                />
                <button
                  type="submit"
                  disabled={signInForm.busy || !signIn.account.trim() || !signIn.password}
                  className="ui-accent-btn shrink-0 px-3.5 py-2 font-semibold disabled:opacity-50"
                >
                  {signInForm.busy ? '登入中…' : '登入'}
                </button>
              </div>
              <ErrorLine text={signInForm.error} />
            </form>
          </details>
        )}

        <details className="ui-pill border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3.5 text-xs">
          <summary className="cursor-pointer font-semibold">新增使用者（建立帳號）</summary>
          <form
            className="mt-2.5 space-y-2"
            onSubmit={(e) => {
              e.preventDefault();
              void registerForm.run(async () => {
                const folder = form.folder.trim();
                if (folder && !folderIdFrom(folder)) throw new Error('請貼上 Google 雲端硬碟資料夾的網址（https://drive.google.com/drive/folders/…）');
                await onRegister({ account, password: form.password, ...(folder ? { folder, mode } : {}) });
                setForm({ account: '', password: '', folder: '' });
                setMode('link');
              });
            }}
          >
            <label className="block">
              <span className={LABEL}>帳號（也是顯示的名字）</span>
              <input
                name="username"
                value={form.account}
                onChange={(e) => setForm({ ...form, account: e.target.value })}
                placeholder="英文字母或數字"
                autoComplete="off"
                autoCapitalize="none"
                aria-invalid={Boolean(form.account) && !accountOk}
                className={FIELD}
              />
            </label>
            <label className="block">
              <span className={LABEL}>密碼</span>
              <input
                type="password"
                name="new-password"
                value={form.password}
                onChange={(e) => setForm({ ...form, password: e.target.value })}
                placeholder={`至少 ${MIN_PASSWORD} 個字`}
                autoComplete="new-password"
                className={FIELD}
              />
            </label>
            <label className="block">
              <span className={LABEL}>Google 雲端硬碟資料夾網址</span>
              <input
                type="url"
                value={form.folder}
                onChange={(e) => setForm({ ...form, folder: e.target.value })}
                placeholder="https://drive.google.com/drive/folders/…"
                className={FIELD}
              />
            </label>
            <p className={HINT}>
              帳號用 3～20 個英文字母或數字，切換使用者時就顯示這個名字；密碼至少 {MIN_PASSWORD} 個字。資料夾可以之後再填，沒填時衣櫃只存在登入的那台。
            </p>
            <p className={`${HINT} border-l-2 border-[var(--border-strong)] pl-2`}>{LINK_REQUIREMENT}</p>
            <ModeCards value={mode} onChange={setMode} label="資料夾的連結方式" />
            <button
              type="submit"
              disabled={registerForm.busy || !accountOk || form.password.length < MIN_PASSWORD}
              className="ui-accent-btn px-3.5 py-2 font-semibold disabled:opacity-50"
            >
              {registerForm.busy ? '建立中…' : mode === 'oauth' && form.folder.trim() && !isOwner ? '建立並前往 Google 授權' : '建立帳號'}
            </button>
            {mode === 'oauth' && <p className={HINT}>{isOwner ? '你是管理者：建立後不會切換，請對方用自己的帳號登入後，在「Google 雲端」按「授權 Google」。' : GOOGLE_WARNING}</p>}
            {!isOwner && <p className={HINT}>帳號未滿 10 個時任何人都能建立，滿了只有管理者 Frank 能新增；建立後這台會切換到新帳號。</p>}
            <ErrorLine text={registerForm.error} />
          </form>
        </details>

        {current && loggedIn && (
          <div className="space-y-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3.5 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="font-semibold">目前帳號 {current.email.split('@')[0]}</div>
                <div className="text-[11px] text-[var(--text-muted)]">
                  {isOwner ? '最高權限（管理者），所有操作都可以' : '一般使用者'} · 這台會自動登入
                </div>
              </div>
              <div className="flex gap-2">
                <button type="button" onClick={onLogout} className={ACTION}>
                  <LogOut className="h-3.5 w-3.5 text-[var(--accent)]" />
                  <span>登出</span>
                </button>
                {!isOwner && (
                  <button type="button" onClick={() => setConfirmDelete(!confirmDelete)} className={ACTION} aria-expanded={confirmDelete}>
                    <Trash2 className="h-3.5 w-3.5 text-[var(--warn)]" />
                    <span>刪除帳號</span>
                  </button>
                )}
              </div>
            </div>
            {confirmDelete && !isOwner && (
              <form
                className="space-y-2 rounded-lg border border-[var(--warn)]/40 bg-[var(--warn-soft)] p-2.5"
                onSubmit={(e) => {
                  e.preventDefault();
                  void deleteForm.run(() => onDeleteAccount(deletePassword));
                }}
              >
                <p className="text-[11px] leading-relaxed text-[var(--warn)]">
                  刪除後這個帳號不能再登入，這台上的衣櫃一起刪除，無法復原；Google 試算表和雲端硬碟裡的原圖是你自己的檔案，不會刪。請輸入密碼確認。
                </p>
                <div className="flex gap-2">
                  <input
                    type="password"
                    value={deletePassword}
                    onChange={(e) => setDeletePassword(e.target.value)}
                    placeholder="密碼"
                    aria-label="輸入密碼確認刪除帳號"
                    autoComplete="current-password"
                    className={FIELD}
                  />
                  <button
                    type="submit"
                    disabled={deleteForm.busy || !deletePassword}
                    className="ui-pill shrink-0 border border-[var(--warn)] bg-[var(--warn)] px-3.5 py-2 font-semibold text-white disabled:opacity-50"
                  >
                    {deleteForm.busy ? '刪除中…' : '永久刪除'}
                  </button>
                </div>
                <ErrorLine text={deleteForm.error} />
              </form>
            )}
          </div>
        )}

        {cloud && <CloudPanel key={currentUser.profileId} {...cloud} />}
        {admin && <AdminPanel {...admin} />}

        <details className="ui-pill border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3.5 text-xs space-y-2">
          <summary className="cursor-pointer font-semibold">本機資料與備份</summary>
          <div className="font-semibold">{synced ? '這台裝置上的資料' : '資料只存在這台裝置的這個瀏覽器'}</div>
          <ul className="list-disc space-y-1 pl-4 text-[11px] leading-relaxed text-[var(--text-secondary)]">
            {synced ? (
              <>
                <li>對話、今日條件、提案、入庫草稿和筆記只留在這台；衣櫃、靈感、搭配、實穿和偏好會同步。</li>
                <li>試算表和原圖都在你自己的 Google 雲端硬碟（連結時貼的資料夾）；原圖上傳前先留在拍照的裝置，清除瀏覽資料會一起刪掉。</li>
              </>
            ) : (
              <>
                <li>手機和電腦不會自動同步；換裝置請在下面連結 Google，或匯出備份再匯入。</li>
                <li>清除瀏覽資料會一起刪掉。iPhone 的 Safari 若連續多天沒開這個網站，也可能自動清除，請定期匯出。</li>
                <li>
                  {isGuest(currentUser.profileId)
                    ? '訪客只留縮小後的照片，原始照片請保留在手機或相簿。'
                    : '原圖先留在這台；連結 Google 後，同步時存進你的雲端硬碟。'}
                </li>
              </>
            )}
            <li>備份只含目前這位使用者的衣櫃和這台的筆記；匯入會取代目前這位使用者的衣櫃。</li>
            <li>借用的電腦用完請登出，或按「全部重設」移除這台上所有使用者的資料。</li>
          </ul>
          <input
            ref={backupInputRef}
            type="file"
            accept="application/json,.json"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) onImportBackup(file);
              e.target.value = '';
            }}
          />
          <div className="flex flex-wrap gap-2 pt-0.5">
            <button type="button" onClick={onExportBackup} className={ACTION}>
              <Download className="h-3.5 w-3.5 text-[var(--accent)]" />
              <span>匯出備份</span>
            </button>
            <button type="button" onClick={() => backupInputRef.current?.click()} className={ACTION}>
              <Upload className="h-3.5 w-3.5 text-[var(--accent)]" />
              <span>匯入備份</span>
            </button>
            {hasDemo && (
              <button type="button" onClick={onClearDemo} className={ACTION}>
                <Trash2 className="h-3.5 w-3.5 text-[var(--accent)]" />
                <span>清空示範資料</span>
              </button>
            )}
            <button
              type="button"
              onClick={onResetData}
              className="ui-pill flex items-center gap-1.5 border border-[var(--warn)]/40 bg-[var(--warn-soft)] px-3 py-1.5 text-[11px] font-medium text-[var(--warn)]"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>全部重設</span>
            </button>
          </div>
        </details>
      </div>
    </dialog>
  );
};
