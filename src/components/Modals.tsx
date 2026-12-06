import React, { useState } from 'react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  ExternalLink,
  FolderCheck,
  KeyRound,
  Lock,
  Plus,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Table2,
  UserPlus,
  X,
} from 'lucide-react';
import {
  OutfitSlot,
  StyleId,
  UserProfile,
  WardrobeItem,
  WearStatus,
} from '../types';
import { STYLE_META, STYLE_ORDER } from '../styles/theme';

/* =========================================================
   1. ITEM DETAIL MODAL (單品卡)
   ========================================================= */
export const ItemDetailModal: React.FC<{
  item: WardrobeItem | null;
  onClose: () => void;
  onUpdateStatus: (itemId: string, status: WearStatus) => void;
  onSelectMustWear: (itemId: string) => void;
}> = ({ item, onClose, onUpdateStatus, onSelectMustWear }) => {
  const [photoIdx, setPhotoIdx] = useState(0);
  if (!item) return null;
  const activePhoto = item.photos[photoIdx] || item.photos[0];

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-3 backdrop-blur-xs sm:p-5"
      onClick={onClose}
    >
      <div
        className="ui-surface max-h-[90vh] w-full max-w-2xl overflow-y-auto p-4 sm:p-6"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-4 flex items-center justify-between border-b border-[var(--border-subtle)] pb-3">
          <div>
            <div className="ui-mono text-[11px] text-[var(--accent)]">
              {item.itemId} · {item.category} · {item.brand}
            </div>
            <h2 className="ui-display text-lg font-semibold sm:text-xl">{item.name}</h2>
          </div>
          <button
            onClick={onClose}
            className="ui-pill p-1.5 text-[var(--text-muted)] hover:bg-[var(--bg-subtle)]"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="grid grid-cols-1 gap-5 sm:grid-cols-12">
          {/* Left Gallery */}
          <div className="sm:col-span-5 space-y-2.5">
            <div className="relative aspect-[3/4] overflow-hidden rounded-xl border border-[var(--border-subtle)] ui-plinth">
              <img
                src={activePhoto?.url}
                alt={item.name}
                className="h-full w-full object-cover"
              />
              <span className="ui-mono absolute left-2 top-2 rounded bg-black/65 px-2 py-0.5 text-[10px] text-white">
                {activePhoto?.photoId} · {activePhoto?.role}
              </span>
            </div>

            {item.photos.length > 1 && (
              <div className="flex gap-2">
                {item.photos.map((ph, i) => (
                  <button
                    key={ph.photoId}
                    onClick={() => setPhotoIdx(i)}
                    className={`h-14 w-11 overflow-hidden rounded border ui-plinth ${
                      i === photoIdx ? 'border-[var(--accent)] ring-2 ring-[var(--accent)]' : 'border-[var(--border-subtle)] opacity-70'
                    }`}
                  >
                    <img src={ph.url} alt={ph.role} className="h-full w-full object-cover" />
                  </button>
                ))}
              </div>
            )}

            <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5 ui-mono text-[10px] text-[var(--text-muted)] space-y-1">
              <div>原檔：{activePhoto?.originalFilename} ({activePhoto?.mimeType})</div>
              <div>Drive ID：{activePhoto?.driveFileId}（可開啟未轉檔原圖）</div>
            </div>
          </div>

          {/* Right Details */}
          <div className="sm:col-span-7 flex flex-col justify-between space-y-4">
            <div className="space-y-3 text-xs">
              <div className="grid grid-cols-2 gap-2.5">
                {[
                  { label: '顏色', value: item.color },
                  { label: '版型', value: item.fit },
                  { label: '尺寸', value: item.size },
                  { label: '材質', value: item.material },
                  { label: '收納位置', value: item.location },
                  { label: '歷史實穿', value: `${item.wearCount} 次（最近 ${item.lastWorn || '尚未'}）` },
                ].map((f) => (
                  <div
                    key={f.label}
                    className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5"
                  >
                    <div className="text-[10px] text-[var(--text-muted)]">{f.label}</div>
                    <div className="mt-0.5 font-medium text-[var(--text-primary)]">{f.value}</div>
                  </div>
                ))}
              </div>

              <div>
                <div className="mb-1.5 text-[11px] font-medium text-[var(--text-muted)]">
                  可穿狀態（封存後不再推薦，但保留歷史搭配紀錄）
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {(['可穿', '清洗中', '收納中', '已封存'] as WearStatus[]).map((st) => (
                    <button
                      key={st}
                      onClick={() => onUpdateStatus(item.itemId, st)}
                      className={`ui-pill px-3 py-1 text-xs font-medium transition ${
                        item.wearStatus === st
                          ? 'ui-accent-btn'
                          : 'border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)]'
                      }`}
                    >
                      {st}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2 border-t border-[var(--border-subtle)] pt-3">
              <button
                onClick={onClose}
                className="ui-pill border border-[var(--border-subtle)] px-4 py-2 text-xs text-[var(--text-secondary)]"
              >
                關閉
              </button>
              {item.wearStatus === '可穿' && (
                <button
                  onClick={() => {
                    onSelectMustWear(item.itemId);
                    onClose();
                  }}
                  className="ui-accent-btn flex items-center gap-1.5 px-4 py-2 text-xs font-semibold"
                >
                  <Lock className="h-3.5 w-3.5" />
                  <span>設為今日必穿單品</span>
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

/* =========================================================
   2. F03A UNOWNED ITEM RESOLUTION MODAL (我有但還沒入庫)
   ========================================================= */
export const UnownedItemModal: React.FC<{
  target: { proposalId: string; slotIndex: number; slot: OutfitSlot } | null;
  closetItems: WardrobeItem[];
  onClose: () => void;
  onSubstituteCloset: (proposalId: string, slotIndex: number, item: WardrobeItem) => void;
  onConfirmUnlisted: (proposalId: string, slotIndex: number, desc: string) => void;
  onAskAiSwap: (proposalId: string, slotIndex: number) => void;
}> = ({ target, closetItems, onClose, onSubstituteCloset, onConfirmUnlisted, onAskAiSwap }) => {
  const [unlistedDesc, setUnlistedDesc] = useState('深棕色軟皮樂福鞋（鞋櫃下層，還沒拍照建檔）');
  if (!target) return null;

  const similarShoes = closetItems.filter((i) => i.wearStatus === '可穿' && i.category === '鞋');

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-3 backdrop-blur-xs sm:p-5"
      onClick={onClose}
    >
      <div
        className="ui-surface max-h-[90vh] w-full max-w-xl overflow-y-auto p-4 sm:p-6 space-y-4"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between border-b border-[var(--border-subtle)] pb-3">
          <div>
            <div className="ui-mono text-[10px] font-semibold text-[var(--warn)]">
              F03A · R17 待確認是否擁有
            </div>
            <h2 className="mt-0.5 text-base font-semibold">
              你有「{target.slot.label}」或類似單品嗎？
            </h2>
          </div>
          <button onClick={onClose} className="ui-pill p-1 text-[var(--text-muted)]">
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="flex items-center gap-3 rounded-xl border border-[var(--warn)]/35 bg-[var(--warn-soft)] p-3 text-xs">
          {target.slot.unownedPreviewUrl ? (
            <img
              src={target.slot.unownedPreviewUrl}
              alt={target.slot.label}
              className="h-16 w-12 shrink-0 rounded object-cover ui-plinth"
            />
          ) : (
            <AlertCircle className="h-6 w-6 shrink-0 text-[var(--warn)]" />
          )}
          <p className="leading-relaxed text-[var(--text-primary)]">
            {target.slot.unownedHint ||
              '這件單品目前不在你的已入庫清單中，請選擇以下三種方式之一處理：'}
          </p>
        </div>

        {/* Path 1: Pick similar item from closet */}
        <div className="space-y-2">
          <div className="text-xs font-semibold">方式一：有，直接換成我衣櫃裡的相近單品</div>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {similarShoes.map((shoe) => (
              <button
                key={shoe.itemId}
                onClick={() => {
                  onSubstituteCloset(target.proposalId, target.slotIndex, shoe);
                  onClose();
                }}
                className="flex items-center gap-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2 text-left transition hover:border-[var(--accent)]"
              >
                <img
                  src={shoe.photos[0]?.url}
                  alt={shoe.name}
                  className="h-12 w-10 rounded object-cover ui-plinth"
                />
                <div className="min-w-0">
                  <div className="truncate text-xs font-medium">{shoe.name}</div>
                  <div className="ui-mono text-[10px] text-[var(--ok)]">
                    {shoe.itemId} · 沿用原卡替換
                  </div>
                </div>
              </button>
            ))}
          </div>
        </div>

        {/* Path 2: Owned but not yet catalogued */}
        <div className="space-y-2 border-t border-[var(--border-subtle)] pt-3">
          <div className="text-xs font-semibold">方式二：有，但我還沒入庫（本次暫用快照）</div>
          <p className="text-[11px] text-[var(--text-muted)]">
            輸入款式與顏色，這套將標記「已擁有・未入庫」並可直接儲存搭配；之後想正式建檔再進 F02。
          </p>
          <div className="flex gap-2">
            <input
              type="text"
              value={unlistedDesc}
              onChange={(e) => setUnlistedDesc(e.target.value)}
              className="ui-pill flex-1 border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-xs"
            />
            <button
              onClick={() => {
                onConfirmUnlisted(target.proposalId, target.slotIndex, unlistedDesc);
                onClose();
              }}
              className="ui-accent-btn shrink-0 px-3.5 py-2 text-xs font-semibold"
            >
              確認本次暫用
            </button>
          </div>
        </div>

        {/* Path 3: Don't have it / let AI swap */}
        <div className="flex items-center justify-between border-t border-[var(--border-subtle)] pt-3">
          <span className="text-xs text-[var(--text-secondary)]">
            方式三：沒有這件，請 AI 直接以衣櫃現有鞋款重配
          </span>
          <button
            onClick={() => {
              onAskAiSwap(target.proposalId, target.slotIndex);
              onClose();
            }}
            className="ui-pill border border-[var(--border-strong)] px-3.5 py-1.5 text-xs font-semibold hover:border-[var(--accent)] hover:text-[var(--accent)]"
          >
            請 AI 找替代品
          </button>
        </div>
      </div>
    </div>
  );
};

/* =========================================================
   3. F08 LOGIN / SWITCHER + F10 NEW USER AUTO-PROVISION MODAL
   ========================================================= */
export const AccountAndProvisionModal: React.FC<{
  open: boolean;
  onClose: () => void;
  profiles: UserProfile[];
  currentUser: UserProfile;
  onSwitchUser: (profileId: string) => void;
  onAddUserProfile: (profile: UserProfile) => void;
}> = ({ open, onClose, profiles, currentUser, onSwitchUser, onAddUserProfile }) => {
  const [tab, setTab] = useState<'switch' | 'provision'>('switch');
  const [selectedId, setSelectedId] = useState(currentUser.profileId);
  const [password, setPassword] = useState('');
  const [authError, setAuthError] = useState<string | null>(null);
  const [authOk, setAuthOk] = useState<string | null>(null);

  // F10 Provisioning form
  const [newName, setNewName] = useState('Kevin');
  const [newUsername, setNewUsername] = useState('kevin');
  const [driveUrl, setDriveUrl] = useState(
    'https://drive.google.com/drive/folders/1KevInEditShareFolder_2026'
  );
  const [provStep, setProvStep] = useState<'idle' | 'checking' | 'readonly_error' | 'done'>('idle');

  if (!open) return null;

  const selectedTarget = profiles.find((p) => p.profileId === selectedId) || currentUser;

  const handleVerifySwitch = (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    setAuthOk(null);
    if (password.trim() !== selectedTarget.passwordDemo) {
      setAuthError(
        `密碼驗證失敗！已保留目前登入帳號「${currentUser.displayName}」與未儲存草稿。（示範密碼：${selectedTarget.passwordDemo}）`
      );
      return;
    }
    onSwitchUser(selectedTarget.profileId);
    setAuthOk(
      `已切換至 ${selectedTarget.displayName}，並載入固定綁定的 Drive 與 Sheets（原帳號進行中的任務維持隔離）。`
    );
    setPassword('');
    setTimeout(() => {
      setAuthOk(null);
      onClose();
    }, 1100);
  };

  const handleProvision = (e: React.FormEvent) => {
    e.preventDefault();
    setProvStep('checking');
    setTimeout(() => {
      if (driveUrl.includes('readonly') || driveUrl.includes('view')) {
        setProvStep('readonly_error');
        return;
      }
      const created: UserProfile = {
        profileId: `USR-${newUsername.toUpperCase()}`,
        displayName: newName.trim() || '新使用者',
        username: newUsername.trim() || 'guest',
        avatarInitials: (newName.trim() || 'NU').slice(0, 2).toUpperCase(),
        passwordDemo: `${newUsername.trim() || 'user'}2026`,
        driveFolderName: `Outfit 私人衣櫃（${newName.trim()}）`,
        driveFolderId: driveUrl.split('/').pop() || '1NewFolderID',
        sheetName: 'Outfit 衣櫃資料',
        spreadsheetId: `1ShT_${newUsername}_AutoCreated`,
        totalPhotos: 0,
        itemPhotos: 0,
        inspirationPhotos: 0,
        wearPhotos: 0,
        authStatus: '已授權',
      };
      onAddUserProfile(created);
      setProvStep('done');
    }, 850);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-3 backdrop-blur-xs sm:p-5"
      onClick={onClose}
    >
      <div
        className="ui-surface max-h-[90vh] w-full max-w-xl overflow-y-auto p-4 sm:p-6 space-y-4"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-[var(--border-subtle)] pb-3">
          <div>
            <div className="ui-mono text-[10px] text-[var(--accent)]">
              F08 密碼登入與切換 · F10 新增使用者與自動建檔
            </div>
            <h2 className="mt-0.5 text-base font-semibold">帳號管理與 Google 儲存綁定</h2>
          </div>
          <button onClick={onClose} className="ui-pill p-1 text-[var(--text-muted)]">
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Tabs */}
        <div className="ui-pill flex gap-1 bg-[var(--bg-subtle)] p-1">
          <button
            onClick={() => setTab('switch')}
            className={`ui-pill flex flex-1 items-center justify-center gap-1.5 py-1.5 text-xs font-semibold ${
              tab === 'switch'
                ? 'bg-[var(--bg-surface)] text-[var(--accent)] shadow-xs'
                : 'text-[var(--text-secondary)]'
            }`}
          >
            <KeyRound className="h-3.5 w-3.5" />
            <span>密碼登入／切換衣櫃 (F08)</span>
          </button>
          <button
            onClick={() => setTab('provision')}
            className={`ui-pill flex flex-1 items-center justify-center gap-1.5 py-1.5 text-xs font-semibold ${
              tab === 'provision'
                ? 'bg-[var(--bg-surface)] text-[var(--accent)] shadow-xs'
                : 'text-[var(--text-secondary)]'
            }`}
          >
            <UserPlus className="h-3.5 w-3.5" />
            <span>新增使用者自動建檔 (F10)</span>
          </button>
        </div>

        {/* TAB 1: F08 Login & Switcher */}
        {tab === 'switch' && (
          <form onSubmit={handleVerifySwitch} className="space-y-4">
            <div className="space-y-2">
              <div className="text-xs font-medium text-[var(--text-muted)]">
                選擇帳號（入口預設預選 Frank；不同帳號的 Drive、Sheets 與對話完全隔離）：
              </div>
              <div className="space-y-2">
                {profiles.map((p) => {
                  const chosen = p.profileId === selectedId;
                  const isCurrent = p.profileId === currentUser.profileId;
                  return (
                    <button
                      key={p.profileId}
                      type="button"
                      onClick={() => {
                        setSelectedId(p.profileId);
                        setAuthError(null);
                      }}
                      className={`flex w-full items-center justify-between rounded-xl border p-3 text-left transition ${
                        chosen
                          ? 'border-[var(--accent)] bg-[var(--accent-soft)]/50'
                          : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)]'
                      }`}
                    >
                      <div className="flex items-center gap-3">
                        <div className="flex h-9 w-9 items-center justify-center rounded-full bg-[var(--text-primary)] text-xs font-bold text-[var(--bg-canvas)]">
                          {p.avatarInitials}
                        </div>
                        <div>
                          <div className="flex items-center gap-2 text-xs font-semibold">
                            <span>{p.displayName}</span>
                            {isCurrent && (
                              <span className="ui-ok-soft px-1.5 py-0.5 text-[9px]">目前使用中</span>
                            )}
                          </div>
                          <div className="ui-mono text-[10px] text-[var(--text-muted)]">
                            Drive: {p.driveFolderId} · {p.totalPhotos} 張圖
                          </div>
                        </div>
                      </div>
                      <span className="ui-mono text-[10px] text-[var(--text-muted)]">
                        示範密碼：{p.passwordDemo}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-[var(--text-secondary)]">
                輸入「{selectedTarget.displayName}」的網站密碼
              </label>
              <div className="flex gap-2">
                <input
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={`輸入密碼（測試請填 ${selectedTarget.passwordDemo}，或亂填測試攔截）`}
                  className="ui-pill flex-1 border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-xs"
                />
                <button type="submit" className="ui-accent-btn px-4 py-2 text-xs font-semibold">
                  驗證並開啟
                </button>
              </div>
            </div>

            {authError && (
              <div className="ui-warn-soft rounded-lg border border-[var(--warn)]/40 p-3 text-xs">
                {authError}
              </div>
            )}
            {authOk && (
              <div className="ui-ok-soft rounded-lg border border-[var(--ok)]/40 p-3 text-xs">
                {authOk}
              </div>
            )}

            {/* Current Bound Drive & Sheet Details (F09) */}
            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3.5 text-xs space-y-1.5">
              <div className="flex items-center justify-between font-semibold">
                <span className="flex items-center gap-1.5">
                  <ShieldCheck className="h-4 w-4 text-[var(--ok)]" />
                  目前固定綁定的 Google 資料（F09）
                </span>
                <span className="ui-ok-soft px-2 py-0.5 text-[10px]">{currentUser.authStatus}</span>
              </div>
              <div className="ui-mono text-[11px] text-[var(--text-secondary)]">
                根目錄：{currentUser.driveFolderName}（{currentUser.driveFolderId}）
              </div>
              <div className="ui-mono text-[11px] text-[var(--text-secondary)]">
                原生試算表：{currentUser.sheetName}（{currentUser.spreadsheetId}）
              </div>
              <div className="text-[11px] text-[var(--text-muted)]">
                子資料夾：單品原圖／ · 靈感原圖／ · 實穿原圖／（同層放原生試算表）
              </div>
            </div>
          </form>
        )}

        {/* TAB 2: F10 Provisioning */}
        {tab === 'provision' && (
          <form onSubmit={handleProvision} className="space-y-3.5">
            <p className="text-xs text-[var(--text-secondary)]">
              管理者貼上該使用者的專屬 Google Drive「編輯分享連結」，系統驗證授權後將自動建好三個原圖資料夾與含完整分頁的原生 Google 試算表，並固定綁定 ID。
            </p>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-[11px] text-[var(--text-muted)]">顯示名稱</label>
                <input
                  type="text"
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  className="ui-pill w-full border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-xs"
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] text-[var(--text-muted)]">登入帳號</label>
                <input
                  type="text"
                  value={newUsername}
                  onChange={(e) => setNewUsername(e.target.value)}
                  className="ui-pill w-full border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-xs"
                />
              </div>
            </div>

            <div>
              <label className="mb-1 block text-[11px] text-[var(--text-muted)]">
                專用 Drive 資料夾編輯分享連結（若網址含 view 會模擬權限不足）
              </label>
              <input
                type="text"
                value={driveUrl}
                onChange={(e) => setDriveUrl(e.target.value)}
                className="ui-pill ui-mono w-full border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-[11px]"
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <button
                type="button"
                onClick={() =>
                  setDriveUrl('https://drive.google.com/drive/folders/1ReadOnly_view_link')
                }
                className="text-[11px] text-[var(--warn)] underline decoration-dotted"
              >
                改貼「只能檢視」連結測試權限擋下
              </button>
              <button
                type="submit"
                disabled={provStep === 'checking'}
                className="ui-accent-btn flex items-center gap-1.5 px-4 py-2 text-xs font-semibold"
              >
                {provStep === 'checking' ? (
                  <>
                    <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                    <span>驗證權限並自動建檔中...</span>
                  </>
                ) : (
                  <>
                    <Plus className="h-3.5 w-3.5" />
                    <span>驗證權限並自動建立資料夾＋Sheets</span>
                  </>
                )}
              </button>
            </div>

            {provStep === 'readonly_error' && (
              <div className="ui-warn-soft rounded-xl border border-[var(--warn)]/40 p-3 text-xs space-y-1">
                <div className="font-semibold">權限不足：此連結僅供檢視，無法建立檔案</div>
                <p>使用者保留為「待設定」，請將 Drive 資料夾編輯權授予網站帳號後重試。</p>
              </div>
            )}

            {provStep === 'done' && (
              <div className="ui-ok-soft rounded-xl border border-[var(--ok)]/40 p-3.5 text-xs space-y-2">
                <div className="flex items-center gap-1.5 font-semibold">
                  <FolderCheck className="h-4 w-4" />
                  <span>自動建檔與固定綁定完成！已新增至可切換帳號清單</span>
                </div>
                <div className="grid grid-cols-2 gap-1.5 ui-mono text-[10px]">
                  <span className="flex items-center gap-1">
                    <Check className="h-3 w-3" /> 單品原圖／
                  </span>
                  <span className="flex items-center gap-1">
                    <Check className="h-3 w-3" /> 靈感原圖／
                  </span>
                  <span className="flex items-center gap-1">
                    <Check className="h-3 w-3" /> 實穿原圖／
                  </span>
                  <span className="flex items-center gap-1">
                    <Table2 className="h-3 w-3" /> Outfit 衣櫃資料 (10 分頁)
                  </span>
                </div>
                <div className="flex items-center gap-1 text-[11px]">
                  <ExternalLink className="h-3 w-3" />
                  <span>下一步：由本人透過一次性連結設定網站密碼後啟用登入。</span>
                </div>
              </div>
            )}
          </form>
        )}
      </div>
    </div>
  );
};

/* =========================================================
   4. PREFERENCE CONFIRMATION MODAL (記為我的偏好 R13)
   ========================================================= */
export const PreferenceConfirmModal: React.FC<{
  draft: { rule: string; occasion: string } | null;
  onClose: () => void;
  onConfirm: (rule: string, occasion: string) => void;
}> = ({ draft, onClose, onConfirm }) => {
  const [rule, setRule] = useState(draft?.rule || '');
  const [occasion, setOccasion] = useState(draft?.occasion || '');

  React.useEffect(() => {
    if (draft) {
      setRule(draft.rule);
      setOccasion(draft.occasion);
    }
  }, [draft]);

  if (!draft) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-3 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        className="ui-surface w-full max-w-md p-5 space-y-4"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-[var(--border-subtle)] pb-2.5">
          <div className="flex items-center gap-1.5 text-sm font-semibold">
            <Sparkles className="h-4 w-4 text-[var(--accent)]" />
            <span>確認記為我的個人偏好（R13）</span>
          </div>
          <button onClick={onClose}>
            <X className="h-4 w-4 text-[var(--text-muted)]" />
          </button>
        </div>
        <p className="text-xs text-[var(--text-secondary)]">
          經你確認後將寫入 Sheets 的 Preferences 分頁，未來遇到相符場合時由 Agent 自動參考；之後也可隨時停用。
        </p>
        <div className="space-y-3">
          <div>
            <label className="mb-1 block text-[11px] text-[var(--text-muted)]">建議偏好規則</label>
            <textarea
              rows={2}
              value={rule}
              onChange={(e) => setRule(e.target.value)}
              className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5 text-xs"
            />
          </div>
          <div>
            <label className="mb-1 block text-[11px] text-[var(--text-muted)]">適用場合</label>
            <input
              type="text"
              value={occasion}
              onChange={(e) => setOccasion(e.target.value)}
              className="ui-pill w-full border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-xs"
            />
          </div>
        </div>
        <div className="flex justify-end gap-2 pt-1">
          <button
            onClick={onClose}
            className="ui-pill border border-[var(--border-subtle)] px-4 py-1.5 text-xs"
          >
            先留這次對話就好
          </button>
          <button
            onClick={() => {
              onConfirm(rule, occasion);
              onClose();
            }}
            className="ui-accent-btn flex items-center gap-1 px-4 py-1.5 text-xs font-semibold"
          >
            <CheckCircle2 className="h-3.5 w-3.5" />
            <span>確認寫入偏好</span>
          </button>
        </div>
      </div>
    </div>
  );
};

/* =========================================================
   5. 3-STYLE COMPARISON MODAL (3 種風格比較表)
   ========================================================= */
export const StyleCompareModal: React.FC<{
  open: boolean;
  currentStyle: StyleId;
  onSelectStyle: (id: StyleId) => void;
  onClose: () => void;
}> = ({ open, currentStyle, onSelectStyle, onClose }) => {
  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-3 backdrop-blur-sm sm:p-6"
      onClick={onClose}
    >
      <div
        className="max-h-[90vh] w-full max-w-5xl overflow-y-auto rounded-2xl border border-white/15 bg-[#121318] p-5 text-neutral-100 shadow-2xl sm:p-7"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-5 flex items-start justify-between gap-4 border-b border-white/10 pb-4">
          <div>
            <div className="font-mono text-[11px] tracking-widest uppercase text-amber-300">
              UI DIRECTION REVIEW · 3 DISTINCT SYSTEMS
            </div>
            <h2 className="mt-1 text-xl font-semibold sm:text-2xl">
              3 種風格方向總覽與比較（支援桌面／平板／手機多裝置）
            </h2>
            <p className="mt-1 text-xs text-neutral-400">
              三套風格皆完整對應 Doc/plan v1.5 所有流程（F01–F10），點任一卡片立即切換實機操作體驗。
            </p>
          </div>
          <button
            onClick={onClose}
            className="rounded-lg p-1.5 text-neutral-400 hover:bg-white/10 hover:text-white"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
          {STYLE_ORDER.map((id) => {
            const meta = STYLE_META[id];
            const active = id === currentStyle;
            return (
              <div
                key={id}
                className={`flex flex-col justify-between rounded-2xl border p-5 transition ${
                  active
                    ? 'border-amber-300/70 bg-white/8 ring-1 ring-amber-300/40'
                    : 'border-white/10 bg-white/[0.03] hover:border-white/25'
                }`}
              >
                <div className="space-y-3.5">
                  <div className="flex items-center justify-between">
                    <span className="font-mono text-xs text-amber-300">STYLE {meta.index}</span>
                    {active && (
                      <span className="rounded-full bg-amber-300 px-2 py-0.5 text-[10px] font-bold text-neutral-950">
                        目前預覽中
                      </span>
                    )}
                  </div>

                  <div>
                    <h3 className="text-lg font-bold text-white">{meta.name}</h3>
                    <div className="text-sm font-medium text-neutral-300">{meta.subtitle}</div>
                    <p className="mt-1 text-xs text-neutral-400">{meta.tagline}</p>
                  </div>

                  {/* Swatches */}
                  <div className="flex items-center gap-1.5">
                    {meta.paletteSwatches.map((hex) => (
                      <div
                        key={hex}
                        className="h-6 flex-1 rounded-md ring-1 ring-white/15"
                        style={{ backgroundColor: hex }}
                        title={hex}
                      />
                    ))}
                  </div>

                  <ul className="space-y-1.5 text-xs text-neutral-300">
                    {meta.highlights.map((h) => (
                      <li key={h} className="flex items-start gap-1.5">
                        <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-400" />
                        <span>{h}</span>
                      </li>
                    ))}
                  </ul>

                  <div className="space-y-1 rounded-xl bg-black/35 p-3 text-[11px] text-neutral-400">
                    <div>
                      <strong className="text-neutral-200">導覽架構：</strong>
                      {meta.navigationNote}
                    </div>
                    <div>
                      <strong className="text-neutral-200">適合情境：</strong>
                      {meta.bestFor}
                    </div>
                  </div>
                </div>

                <button
                  onClick={() => {
                    onSelectStyle(id);
                    onClose();
                  }}
                  className={`mt-5 w-full rounded-xl py-2.5 text-xs font-semibold transition ${
                    active
                      ? 'bg-amber-300 text-neutral-950'
                      : 'bg-white text-neutral-950 hover:bg-neutral-200'
                  }`}
                >
                  {active ? '繼續體驗此風格' : `切換預覽「${meta.subtitle}」`}
                </button>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};
