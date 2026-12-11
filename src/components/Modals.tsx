import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Download,
  ImagePlus,
  Lock,
  Pencil,
  Plus,
  RotateCcw,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type {
  CategoryType,
  OutfitFeedback,
  OutfitSlot,
  UserProfile,
  WardrobeItem,
  WearStatus,
  Workspace,
} from '../types';
import { assetUrl, mainPhoto, processPhoto, type ProcessedPhoto } from '../utils/assets';
import { hexFromColorName } from '../engine/color';
import { CloudPanel, type CloudPanelProps } from './CloudPanel';
import { SLOT_CATEGORY } from '../engine/followup';

const CATEGORIES: CategoryType[] = ['外套', '上衣', '褲裙', '洋裝', '鞋', '包', '配件'];
const FIELD =
  'ui-pill w-full border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-xs focus:border-[var(--accent)] focus:outline-none';

/* =========================================================
   1. ITEM DETAIL MODAL (單品卡：檢視、編輯、補照、換主圖)
   ========================================================= */
export const ItemDetailModal: React.FC<{
  item: WardrobeItem | null;
  onClose: () => void;
  onPatch: (itemId: string, patch: Partial<WardrobeItem>) => Promise<void>;
  onAddPhotos: (itemId: string, photos: ProcessedPhoto[]) => Promise<void>;
  onDelete: (item: WardrobeItem) => void;
  onSelectMustWear: (itemId: string) => void;
  onOpenPrefConfirm: (rule: string, occasion: string, source: string) => void;
}> = ({ item, onClose, onPatch, onAddPhotos, onDelete, onSelectMustWear, onOpenPrefConfirm }) => {
  const [photoId, setPhotoId] = useState<string>();
  const [draft, setDraft] = useState<(Partial<WardrobeItem> & { tagText: string }) | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const photoInput = useRef<HTMLInputElement>(null);
  if (!item) return null;
  const activePhoto = item.photos.find((p) => p.photoId === photoId) ?? mainPhoto(item);

  const addPhotos = async (files: FileList | null) => {
    if (!files?.length || busy) return;
    setBusy(true);
    setError(null);
    try {
      const photos: ProcessedPhoto[] = [];
      for (const f of Array.from(files)) photos.push(await processPhoto(f));
      await onAddPhotos(item.itemId, photos);
    } catch (e) {
      setError(e instanceof Error ? e.message : '照片沒有存進去');
    } finally {
      setBusy(false);
    }
  };

  const commitPatch = async (patch: Partial<WardrobeItem>) => {
    setError(null);
    setBusy(true);
    try {
      await onPatch(item.itemId, patch);
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : '儲存失敗，請再試一次');
      return false;
    } finally {
      setBusy(false);
    }
  };

  const saveDraft = async () => {
    if (!draft?.name?.trim()) return;
    const { tagText, ...fields } = draft;
    const colorChanged = fields.color !== item.color;
    if (await commitPatch({
      ...fields,
      name: draft.name.trim(),
      colorHex: (colorChanged && hexFromColorName(fields.color || '')) || item.colorHex,
      tags: tagText.split(/[,，、\s]+/).filter(Boolean),
    })) setDraft(null);
  };

  const textFields: { key: 'color' | 'fit' | 'size' | 'material' | 'brand' | 'location'; label: string }[] = [
    { key: 'color', label: '顏色' },
    { key: 'fit', label: '版型' },
    { key: 'size', label: '尺寸' },
    { key: 'material', label: '材質' },
    { key: 'brand', label: '品牌' },
    { key: 'location', label: '收納位置' },
  ];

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
              {[item.itemId, item.category, item.brand].filter(Boolean).join(' · ')}
            </div>
            <h2 className="ui-display text-lg font-semibold sm:text-xl">{item.name}</h2>
          </div>
          <button
            onClick={onClose}
            aria-label="關閉"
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
                src={assetUrl(activePhoto?.url)}
                alt={item.name}
                className="h-full w-full object-cover"
              />
              <span className="ui-mono absolute left-2 top-2 rounded bg-black/65 px-2 py-0.5 text-[10px] text-white">
                {activePhoto?.photoId} · {activePhoto?.role}
              </span>
            </div>

            <div className="flex flex-wrap gap-2">
              {item.photos.map((ph) => (
                <button
                  key={ph.photoId}
                  onClick={() => setPhotoId(ph.photoId)}
                  aria-pressed={ph === activePhoto}
                  className={`h-14 w-11 overflow-hidden rounded border ui-plinth ${
                    ph === activePhoto ? 'border-[var(--accent)] ring-2 ring-[var(--accent)]' : 'border-[var(--border-subtle)] opacity-70'
                  }`}
                >
                  <img src={assetUrl(ph.url)} alt={ph.role} className="h-full w-full object-cover" />
                </button>
              ))}
              <input
                ref={photoInput}
                type="file"
                accept="image/*"
                multiple
                className="hidden"
                onChange={(e) => {
                  void addPhotos(e.target.files).finally(() => {
                    if (photoInput.current) photoInput.current.value = '';
                  });
                }}
              />
              <button
                onClick={() => photoInput.current?.click()}
                disabled={busy}
                aria-label="補照片"
                className="flex h-14 w-11 items-center justify-center rounded border border-dashed border-[var(--border-strong)] text-[var(--text-muted)] hover:border-[var(--accent)] hover:text-[var(--accent)]"
              >
                <ImagePlus className="h-4 w-4" />
              </button>
            </div>
            {activePhoto && activePhoto.photoId !== item.mainPhotoId && (
              <button
                disabled={busy}
                onClick={() => void commitPatch({ mainPhotoId: activePhoto.photoId })}
                className="text-[11px] font-medium text-[var(--accent)] hover:underline"
              >
                把這張設為主圖
              </button>
            )}
            {error && <p className="text-[11px] text-[var(--warn)]">{error}</p>}
          </div>

          {/* Right Details */}
          <div className="sm:col-span-7 flex flex-col justify-between space-y-4">
            {draft ? (
              <div className="space-y-2.5 text-xs">
                <label className="block">
                  <span className="mb-1 block text-[10px] text-[var(--text-muted)]">名稱（必填）</span>
                  <input
                    value={draft.name}
                    onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                    className={FIELD}
                  />
                </label>
                <div className="flex flex-wrap gap-1.5">
                  {CATEGORIES.map((c) => (
                    <button
                      key={c}
                      onClick={() => setDraft({ ...draft, category: c })}
                      className={`ui-pill px-2.5 py-1 text-xs ${
                        draft.category === c
                          ? 'ui-accent-btn'
                          : 'border border-[var(--border-subtle)] bg-[var(--bg-canvas)]'
                      }`}
                    >
                      {c}
                    </button>
                  ))}
                </div>
                <div className="grid grid-cols-2 gap-2.5">
                  {textFields.map((f) => (
                    <label key={f.key} className="block">
                      <span className="mb-1 block text-[10px] text-[var(--text-muted)]">{f.label}</span>
                      <input
                        value={draft[f.key] || ''}
                        onChange={(e) => setDraft({ ...draft, [f.key]: e.target.value })}
                        className={FIELD}
                      />
                    </label>
                  ))}
                </div>
                <label className="block">
                  <span className="mb-1 block text-[10px] text-[var(--text-muted)]">
                    標籤（例：防水、久走舒適、可疊穿，推薦時會參考）
                  </span>
                  <input
                    value={draft.tagText}
                    onChange={(e) => setDraft({ ...draft, tagText: e.target.value })}
                    className={FIELD}
                  />
                </label>
              </div>
            ) : (
              <div className="space-y-3 text-xs">
                <div className="grid grid-cols-2 gap-2.5">
                  {[
                    ...textFields
                      .filter((f) => f.key !== 'brand')
                      .map((f) => ({ label: f.label, value: item[f.key] || '未填' })),
                    { label: '實穿', value: `${item.wearCount} 次${item.lastWorn ? `（最近 ${item.lastWorn}）` : ''}` },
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
                {item.tags.length > 0 && (
                  <p className="text-[11px] text-[var(--text-secondary)]">標籤：{item.tags.join('、')}</p>
                )}

                <div>
                  <div className="mb-1.5 text-[11px] font-medium text-[var(--text-muted)]">
                    可穿狀態（封存後不再推薦，舊搭配與紀錄仍保留）
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {(['可穿', '清洗中', '收納中', '已封存'] as WearStatus[]).map((st) => (
                      <button
                        key={st}
                        onClick={() => void commitPatch({ wearStatus: st })}
                        disabled={busy}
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
                <details className="rounded-lg border border-[var(--border-subtle)] p-2.5">
                  <summary className="cursor-pointer font-medium">單品評價{item.feedback ? ' · ' + (item.feedback.sentiment === 'like' ? '喜歡' : '不適合') : ''}</summary>
                  <form className="mt-2 space-y-2" onSubmit={(e) => {
                    e.preventDefault();
                    const values = new FormData(e.currentTarget);
                    const sentiment = values.get('sentiment') as OutfitFeedback['sentiment'];
                    void commitPatch({ feedback: { sentiment, reasons: [], note: String(values.get('note') ?? '').trim() } });
                  }}>
                    <select name="sentiment" aria-label="單品評價" className={FIELD} defaultValue={item.feedback?.sentiment || 'like'}>
                      <option value="like">喜歡</option><option value="dislike">不適合</option>
                    </select>
                    <input name="note" aria-label="單品評價備註" className={FIELD} defaultValue={item.feedback?.note} maxLength={300} placeholder="評價備註" />
                    <div className="flex flex-wrap gap-2">
                      <button disabled={busy} type="submit" className="ui-accent-btn px-3 py-1.5 text-xs">儲存單品評價</button>
                      {item.feedback && <button type="button" className="text-[var(--accent)] underline"
                        onClick={() => onOpenPrefConfirm(item.feedback?.note ?? '', '', item.itemId)}>記為個人偏好</button>}
                    </div>
                  </form>
                </details>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-end gap-2 border-t border-[var(--border-subtle)] pt-3">
              {draft ? (
                <>
                  <button
                    onClick={() => setDraft(null)}
                    className="ui-pill border border-[var(--border-subtle)] px-4 py-2 text-xs text-[var(--text-secondary)]"
                  >
                    取消
                  </button>
                  <button
                    onClick={saveDraft}
                    disabled={busy || !draft.name?.trim()}
                    className="ui-accent-btn px-4 py-2 text-xs font-semibold disabled:opacity-50"
                  >
                    儲存
                  </button>
                </>
              ) : (
                <>
                  <button
                    onClick={() => onDelete(item)}
                    className="ui-pill mr-auto flex items-center gap-1 px-2 py-2 text-xs text-[var(--text-muted)] hover:text-[var(--warn)]"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    <span>刪除</span>
                  </button>
                  <button
                    onClick={() => setDraft({ ...pickEditable(item), tagText: item.tags.join('、') })}
                    className="ui-pill flex items-center gap-1.5 border border-[var(--border-subtle)] px-4 py-2 text-xs text-[var(--text-secondary)]"
                  >
                    <Pencil className="h-3.5 w-3.5" />
                    <span>編輯</span>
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
                      <span>設為今日必穿</span>
                    </button>
                  )}
                </>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

const pickEditable = ({ name, category, color, fit, size, material, brand, location }: WardrobeItem) => ({
  name,
  category,
  color,
  fit,
  size,
  material,
  brand,
  location,
});

/* =========================================================
   2. UNOWNED ITEM MODAL (我有但還沒入庫)
   ========================================================= */
export const UnownedItemModal: React.FC<{
  target: { proposalId: string; slotIndex: number; slot: OutfitSlot } | null;
  closetItems: WardrobeItem[];
  excludedIds: string[];
  onClose: () => void;
  onSubstituteCloset: (proposalId: string, slotIndex: number, item: WardrobeItem) => void;
  onConfirmUnlisted: (proposalId: string, slotIndex: number, desc: string) => void;
  onSkip: (proposalId: string, slotIndex: number) => void;
  onFormalIntake: () => void;
}> = ({ target, closetItems, excludedIds, onClose, onSubstituteCloset, onConfirmUnlisted, onSkip, onFormalIntake }) => {
  const [desc, setDesc] = useState(target?.slot.label || '');
  if (!target) return null;

  const { slot } = target.slot;
  const similar = closetItems.filter(
    (i) => i.wearStatus === '可穿' && i.category === SLOT_CATEGORY[slot] && !excludedIds.includes(i.itemId)
  );
  const optional = slot === '外套' || slot === '疊穿' || slot === '包袋' || slot === '配件';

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
          <h2 className="text-base font-semibold">你有「{target.slot.label}」或類似的嗎？</h2>
          <button onClick={onClose} aria-label="關閉" className="ui-pill p-1 text-[var(--text-muted)]">
            <X className="h-5 w-5" />
          </button>
        </div>

        {target.slot.unownedHint && (
          <div className="flex items-center gap-3 rounded-xl border border-[var(--warn)]/35 bg-[var(--warn-soft)] p-3 text-xs">
            <AlertCircle className="h-5 w-5 shrink-0 text-[var(--warn)]" />
            <p className="leading-relaxed text-[var(--text-primary)]">{target.slot.unownedHint}</p>
          </div>
        )}

        <div className="space-y-2">
          <div className="text-xs font-semibold">換成衣櫃裡的</div>
          {similar.length === 0 && (
            <p className="text-[11px] text-[var(--text-muted)]">衣櫃裡沒有可穿的同類單品。</p>
          )}
          <div className="grid max-h-56 grid-cols-1 gap-2 overflow-y-auto sm:grid-cols-2">
            {similar.map((it) => (
              <button
                key={it.itemId}
                onClick={() => {
                  onSubstituteCloset(target.proposalId, target.slotIndex, it);
                  onClose();
                }}
                className="flex items-center gap-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2 text-left transition hover:border-[var(--accent)]"
              >
                <img
                  src={assetUrl(mainPhoto(it)?.url)}
                  alt={it.name}
                  className="h-12 w-10 rounded object-cover ui-plinth"
                />
                <div className="min-w-0">
                  <div className="truncate text-xs font-medium">{it.name}</div>
                  <div className="ui-mono text-[10px] text-[var(--ok)]">{it.itemId}</div>
                </div>
              </button>
            ))}
          </div>
        </div>

        <div className="space-y-2 border-t border-[var(--border-subtle)] pt-3">
          <div className="text-xs font-semibold">我有，只是還沒入庫</div>
          <div className="flex gap-2">
            <input
              type="text"
              value={desc}
              onChange={(e) => setDesc(e.target.value)}
              aria-label="未入庫單品描述"
              className={`${FIELD} flex-1`}
            />
            <button
              disabled={!desc.trim()}
              onClick={() => {
                onConfirmUnlisted(target.proposalId, target.slotIndex, desc.trim());
                onClose();
              }}
              className="ui-accent-btn shrink-0 px-3.5 py-2 text-xs font-semibold disabled:opacity-50"
            >
              這次先用
            </button>
          </div>
        </div>

        {target.slot.status === 'owned_unlisted' && (
          <button onClick={onFormalIntake} className="ui-pill border border-[var(--accent)] px-3 py-1.5 text-xs text-[var(--accent)]">
            正式入庫並連回這套
          </button>
        )}
        {optional && (
          <div className="flex items-center justify-between border-t border-[var(--border-subtle)] pt-3">
            <span className="text-xs text-[var(--text-secondary)]">沒有，這套不加也可以</span>
            <button
              onClick={() => {
                onSkip(target.proposalId, target.slotIndex);
                onClose();
              }}
              className="ui-pill border border-[var(--border-strong)] px-3.5 py-1.5 text-xs font-semibold hover:border-[var(--accent)] hover:text-[var(--accent)]"
            >
              略過這件
            </button>
          </div>
        )}
      </div>
    </div>
  );
};

/* =========================================================
   3. ACCOUNT MODAL (切換衣櫃、備份)
   密碼由使用者自己的 Google 後端驗證，前端不保存也不比對密碼。
   ========================================================= */
export const AccountModal: React.FC<{
  open: boolean;
  onClose: () => void;
  profiles: UserProfile[];
  workspaces: Record<string, Workspace>;
  currentUser: UserProfile;
  cloud: CloudPanelProps;
  hasDemo: boolean;
  onClearDemo: () => void;
  onSwitchUser: (profileId: string) => void;
  onAddProfile: (displayName: string) => void;
  onExportBackup: () => void;
  onImportBackup: (file: File) => void;
  onResetData: () => void;
}> = ({
  open,
  onClose,
  profiles,
  workspaces,
  currentUser,
  cloud,
  hasDemo,
  onClearDemo,
  onSwitchUser,
  onAddProfile,
  onExportBackup,
  onImportBackup,
  onResetData,
}) => {
  const [newName, setNewName] = useState('');
  const backupInputRef = useRef<HTMLInputElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current;
    if (!open || !element) return;
    element.showModal();
    return () => element.close();
  }, [open]);
  if (!open) return null;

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
          {profiles.map((p) => {
            const isCurrent = p.profileId === currentUser.profileId;
            const ws = workspaces[p.profileId];
            return (
              <button
                key={p.profileId}
                type="button"
                disabled={isCurrent}
                onClick={() => onSwitchUser(p.profileId)}
                className={`flex w-full items-center justify-between rounded-xl border p-3 text-left transition ${
                  isCurrent
                    ? 'border-[var(--accent)] bg-[var(--accent-soft)]/50'
                    : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] hover:border-[var(--border-strong)]'
                }`}
              >
                <div className="flex items-center gap-3">
                  <div className="flex h-9 w-9 items-center justify-center rounded-full bg-[var(--text-primary)] text-xs font-bold text-[var(--bg-canvas)]">
                    {p.avatarInitials}
                  </div>
                  <div>
                    <div className="text-xs font-semibold">{p.displayName}</div>
                    <div className="ui-mono text-[10px] text-[var(--text-muted)]">
                      {ws?.items.length ?? 0} 件單品 · {ws?.savedOutfits.length ?? 0} 套搭配
                    </div>
                  </div>
                </div>
                <span className={`text-[11px] ${isCurrent ? 'ui-ok-soft px-1.5 py-0.5' : 'text-[var(--accent)]'}`}>
                  {isCurrent ? '使用中' : '切換'}
                </span>
              </button>
            );
          })}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (newName.trim()) onAddProfile(newName.trim());
            }}
            className="flex gap-2"
          >
            <input
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              aria-label="新使用者名稱"
              placeholder="新使用者名稱"
              maxLength={20}
              className={`${FIELD} flex-1`}
            />
            <button
              type="submit"
              disabled={!newName.trim()}
              className="ui-accent-btn flex shrink-0 items-center gap-1 px-3.5 py-2 text-xs font-semibold disabled:opacity-50"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>新增使用者</span>
            </button>
          </form>
        </div>

        <CloudPanel key={currentUser.profileId} {...cloud} />

        <details className="ui-pill border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3.5 text-xs space-y-2">
          <summary className="cursor-pointer font-semibold">本機資料與備份</summary>
          <div className="font-semibold">
            {cloud.link ? '這台裝置上的資料' : '資料只存在這台裝置的這個瀏覽器'}
          </div>
          <ul className="list-disc space-y-1 pl-4 text-[11px] leading-relaxed text-[var(--text-secondary)]">
            {cloud.link ? (
              <>
                <li>對話、今日條件、提案、入庫草稿和筆記只留在這台；衣櫃、靈感、搭配、實穿和偏好會同步。</li>
                <li>雲端只存縮小後的照片，原始照片請保留在手機或相簿。</li>
                <li>登入後，能用這個瀏覽器的人都看得到衣櫃。借用的電腦用完請按「全部重設」。</li>
              </>
            ) : (
              <>
                <li>手機和電腦不會自動同步；換裝置請連結雲端，或匯出備份再匯入。</li>
                <li>清除瀏覽資料會一起刪掉。iPhone 的 Safari 若連續多天沒開這個網站，也可能自動清除，請定期匯出。</li>
                <li>網站只留縮小後的照片，原始照片請保留在手機或相簿。</li>
                <li>沒有密碼：能用這個瀏覽器的人都看得到這裡的衣櫃。</li>
              </>
            )}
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
            <button
              type="button"
              onClick={onExportBackup}
              className="ui-pill flex items-center gap-1.5 border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1.5 text-[11px] font-medium hover:border-[var(--accent)]"
            >
              <Download className="h-3.5 w-3.5 text-[var(--accent)]" />
              <span>匯出備份</span>
            </button>
            <button
              type="button"
              onClick={() => backupInputRef.current?.click()}
              className="ui-pill flex items-center gap-1.5 border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1.5 text-[11px] font-medium hover:border-[var(--accent)]"
            >
              <Upload className="h-3.5 w-3.5 text-[var(--accent)]" />
              <span>匯入備份</span>
            </button>
            {hasDemo && (
              <button
                type="button"
                onClick={onClearDemo}
                className="ui-pill flex items-center gap-1.5 border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1.5 text-[11px] font-medium hover:border-[var(--accent)]"
              >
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
            <span>確認記為我的個人偏好</span>
          </div>
          <button onClick={onClose}>
            <X className="h-4 w-4 text-[var(--text-muted)]" />
          </button>
        </div>
        <p className="text-xs text-[var(--text-secondary)]">
          確認後，遇到相符場合會自動套用，也可以隨時停用。目前看得懂顏色、大地色／低飽和、好走、防水這幾類。
        </p>
        <div className="space-y-3">
          <div>
            <label htmlFor="preference-rule" className="mb-1 block text-[11px] text-[var(--text-muted)]">偏好規則</label>
            <textarea
              id="preference-rule"
              rows={2}
              value={rule}
              onChange={(e) => setRule(e.target.value)}
              className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5 text-xs"
            />
          </div>
          <div>
            <label htmlFor="preference-occasion" className="mb-1 block text-[11px] text-[var(--text-muted)]">適用場合（填「所有」表示每次都套用）</label>
            <input
              id="preference-occasion"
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
            取消
          </button>
          <button
            disabled={!rule.trim()}
            onClick={() => {
              onConfirm(rule.trim(), occasion.trim());
              onClose();
            }}
            className="ui-accent-btn flex items-center gap-1 px-4 py-1.5 text-xs font-semibold disabled:opacity-50"
          >
            <CheckCircle2 className="h-3.5 w-3.5" />
            <span>確認</span>
          </button>
        </div>
      </div>
    </div>
  );
};
