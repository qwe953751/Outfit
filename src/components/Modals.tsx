import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Cloud,
  Download,
  ExternalLink,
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
  PhotoRecord,
  UserProfile,
  WardrobeItem,
  WearStatus,
  Workspace,
} from '../types';
import { assetUrl, mainPhoto, processPhoto, type ProcessedPhoto } from '../utils/assets';
import { hexFromColorName } from '../engine/color';
import { SLOT_CATEGORY } from '../engine/followup';
import { isSafeWebUrl, normalizeWebUrl } from '../state/workspace';

const CATEGORIES: CategoryType[] = ['外套', '上衣', '褲裙', '洋裝', '鞋', '包', '配件'];
const FIELD =
  'ui-pill w-full border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-xs focus:border-[var(--accent)] focus:outline-none';

export interface PendingItemPhotoAction {
  itemId: string;
  count: number;
  label: string;
  onConfirm: () => Promise<boolean>;
}

/* =========================================================
   1. ITEM DETAIL MODAL (單品卡：檢視、編輯、補照、換主圖、刪照片)
   ========================================================= */
export const ItemDetailModal: React.FC<{
  item: WardrobeItem | null;
  pendingPhotoAction?: PendingItemPhotoAction;
  onClearPendingPhotoAction?: () => void;
  onClose: () => void;
  onPatch: (itemId: string, patch: Partial<WardrobeItem>) => Promise<void>;
  onAddPhotos: (itemId: string, photos: ProcessedPhoto[]) => Promise<void>;
  onDeletePhoto: (itemId: string, photoId: string) => Promise<void>;
  onDelete: (item: WardrobeItem) => void;
  onSelectMustWear: (itemId: string) => void;
  onOpenPrefConfirm: (rule: string, occasion: string, source: string) => void;
}> = ({
  item,
  pendingPhotoAction,
  onClearPendingPhotoAction,
  onClose,
  onPatch,
  onAddPhotos,
  onDeletePhoto,
  onDelete,
  onSelectMustWear,
  onOpenPrefConfirm,
}) => {
  const [photoId, setPhotoId] = useState<string>();
  const [draft, setDraft] = useState<(Partial<WardrobeItem> & { tagText: string }) | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [photoActionDone, setPhotoActionDone] = useState(false);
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

  const deleteActivePhoto = async (photo: PhotoRecord) => {
    if (busy) return;
    if (item.photos.length <= 1) {
      setError('單品至少須保留 1 張照片，請先補新照片再刪除');
      return;
    }
    const isMain = photo.photoId === item.mainPhotoId;
    const prompt = isMain
      ? `刪除主圖（${photo.photoId}）？刪除後將由另一張照片自動設為主圖，且無法復原。`
      : `刪除這張照片（${photo.photoId}）？刪除後無法復原。`;
    if (!window.confirm(prompt)) return;
    setError(null);
    setBusy(true);
    try {
      const nextPhoto = item.photos.find((p) => p.photoId !== photo.photoId);
      await onDeletePhoto(item.itemId, photo.photoId);
      setPhotoId(nextPhoto?.photoId);
    } catch (e) {
      setError(e instanceof Error ? e.message : '刪除照片失敗，請再試一次');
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
    const { tagText, officialUrl, collaboration, productCode, ...fields } = draft;
    let normalizedUrl: string;
    try {
      normalizedUrl = normalizeWebUrl(officialUrl ?? '', '官網連結');
    } catch (e) {
      setError(e instanceof Error ? e.message : '官網連結格式不正確');
      return;
    }
    const colorChanged = fields.color !== item.color;
    if (await commitPatch({
      ...fields,
      name: draft.name.trim(),
      collaboration: (collaboration ?? '').trim() || undefined,
      productCode: (productCode ?? '').trim() || undefined,
      officialUrl: normalizedUrl || undefined,
      colorHex: (colorChanged && hexFromColorName(fields.color || '')) || item.colorHex,
      tags: tagText.split(/[,，、\s]+/).filter(Boolean),
    })) setDraft(null);
  };

  const textFields: {
    key: 'color' | 'fit' | 'size' | 'material' | 'brand' | 'collaboration' | 'productCode' | 'location';
    label: string;
    hint?: string;
    full?: boolean;
  }[] = [
    { key: 'color', label: '顏色' },
    { key: 'fit', label: '版型' },
    { key: 'size', label: '尺寸' },
    { key: 'material', label: '材質' },
    { key: 'brand', label: '品牌' },
    { key: 'collaboration', label: '聯名', hint: '例：McGREGOR COLLECTION' },
    { key: 'productCode', label: '貨號', hint: '例：479616 或 241-479616(54-31)' },
    { key: 'location', label: '收納位置' },
  ];
  const brandLine = [item.brand, item.collaboration].filter(Boolean).join(' × ');

  return (
    <div
      className="safe-modal-backdrop fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        className="ui-surface safe-modal-panel w-full max-w-2xl overflow-y-auto p-4 sm:p-6"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="close-header mb-4 border-b border-[var(--border-subtle)] pb-3">
          <div className="close-header-body">
            <div className="ui-mono text-[11px] text-[var(--accent)]">
              {[item.itemId, item.category, brandLine].filter(Boolean).join(' · ')}
            </div>
            <h2 className="ui-display text-lg font-semibold sm:text-xl">{item.name}</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="關閉"
            className="close-icon-btn"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {pendingPhotoAction && !photoActionDone && (
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2.5 rounded-lg border border-[var(--accent)]/40 bg-[var(--accent-soft)] px-3.5 py-2.5 text-xs">
            <span className="font-medium text-[var(--text-primary)]">
              比對剛上傳的 {pendingPhotoAction.count} 張照片：確認是這件單品嗎？
            </span>
            <button
              type="button"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                setError(null);
                try {
                  const ok = await pendingPhotoAction.onConfirm();
                  if (ok) {
                    setPhotoActionDone(true);
                    onClearPendingPhotoAction?.();
                  }
                } catch (e) {
                  setError(e instanceof Error ? e.message : '補照片失敗，請再試一次');
                } finally {
                  setBusy(false);
                }
              }}
              className="ui-accent-btn inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold disabled:opacity-50"
            >
              <ImagePlus className="h-3.5 w-3.5" />
              <span>{pendingPhotoAction.label}</span>
            </button>
          </div>
        )}

        <div className="grid grid-cols-1 gap-5 sm:grid-cols-12">
          {/* Left Gallery */}
          <div className="sm:col-span-5 space-y-2.5">
            <div className="relative aspect-[3/4] overflow-hidden rounded-xl border border-[var(--border-subtle)] ui-plinth">
              {activePhoto ? (
                <>
                  <img src={assetUrl(activePhoto.url)} alt={item.name} className="h-full w-full object-cover" />
                  <span className="ui-mono absolute left-2 top-2 rounded bg-black/65 px-2 py-0.5 text-[10px] text-white">
                    {activePhoto.photoId} · {activePhoto.role}
                  </span>
                </>
              ) : (
                <button
                  type="button"
                  aria-label="補照片"
                  onClick={() => photoInput.current?.click()}
                  disabled={busy}
                  className="flex h-full w-full flex-col items-center justify-center gap-2 text-sm text-[var(--accent)] hover:bg-[var(--accent-soft)] disabled:opacity-50"
                >
                  <ImagePlus aria-hidden="true" className="h-5 w-5" /> 補照片
                </button>
              )}
            </div>

            <div className="flex flex-wrap gap-2">
              {item.photos.map((ph) => (
                <button
                  key={ph.photoId}
                  type="button"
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
                aria-label="單品補照檔案"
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
              {activePhoto && (
                <button
                  type="button"
                  onClick={() => photoInput.current?.click()}
                  disabled={busy}
                  aria-label="補照片"
                  className="flex h-14 w-11 items-center justify-center rounded border border-dashed border-[var(--border-strong)] text-[var(--text-muted)] hover:border-[var(--accent)] hover:text-[var(--accent)]"
                >
                  <ImagePlus className="h-4 w-4" />
                </button>
              )}
            </div>
            {activePhoto && (
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
                {activePhoto.photoId !== item.mainPhotoId && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void commitPatch({ mainPhotoId: activePhoto.photoId })}
                    className="text-[11px] font-medium text-[var(--accent)] hover:underline disabled:opacity-50"
                  >
                    把這張設為主圖
                  </button>
                )}
                {item.photos.length > 1 ? (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void deleteActivePhoto(activePhoto)}
                    aria-label={`刪除照片 ${activePhoto.photoId}`}
                    className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--warn)] hover:underline disabled:opacity-50"
                  >
                    <Trash2 className="h-3 w-3" />
                    <span>刪除此照片</span>
                  </button>
                ) : (
                  <span className="text-[11px] text-[var(--text-muted)]">至少保留 1 張照片（可先補新照再刪）</span>
                )}
              </div>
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
                    <label key={f.key} className={f.full ? 'col-span-2 block' : 'block'}>
                      <span className="mb-1 block text-[10px] text-[var(--text-muted)]">{f.label}</span>
                      <input
                        value={draft[f.key] || ''}
                        onChange={(e) => setDraft({ ...draft, [f.key]: e.target.value })}
                        placeholder={f.hint}
                        className={FIELD}
                      />
                    </label>
                  ))}
                </div>
                <label className="block">
                  <span className="mb-1 block text-[10px] text-[var(--text-muted)]">官網連結</span>
                  <input
                    type="url"
                    value={draft.officialUrl ?? ''}
                    onChange={(e) => setDraft({ ...draft, officialUrl: e.target.value })}
                    placeholder="例：https://..."
                    className={FIELD}
                  />
                </label>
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
                    ...textFields.map((f) => ({ label: f.label, value: item[f.key] || '未填', full: false })),
                    { label: '實穿', value: `${item.wearCount} 次${item.lastWorn ? `（最近 ${item.lastWorn}）` : ''}`, full: true },
                  ].map((f) => (
                    <div
                      key={f.label}
                      className={`${f.full ? 'col-span-2 ' : ''}rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5`}
                    >
                      <div className="text-[10px] text-[var(--text-muted)]">{f.label}</div>
                      <div className="mt-0.5 break-words font-medium text-[var(--text-primary)]">{f.value}</div>
                    </div>
                  ))}
                  <div className="col-span-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5">
                    <div className="text-[10px] text-[var(--text-muted)]">官網連結</div>
                    {isSafeWebUrl(item.officialUrl) ? (
                      <a
                        href={item.officialUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="mt-0.5 inline-flex max-w-full items-center gap-1 break-all font-medium text-[var(--accent)] hover:underline"
                      >
                        <ExternalLink className="h-3.5 w-3.5 shrink-0" />
                        <span>{item.officialUrl}</span>
                      </a>
                    ) : (
                      <div className="mt-0.5 break-all font-medium text-[var(--text-primary)]">
                        {item.officialUrl || '未填'}
                      </div>
                    )}
                  </div>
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

const pickEditable = ({ name, category, color, fit, size, material, brand, collaboration, productCode, location, officialUrl }: WardrobeItem) => ({
  name,
  category,
  color,
  fit,
  size,
  material,
  brand,
  collaboration: collaboration ?? '',
  productCode: productCode ?? '',
  location,
  officialUrl: officialUrl ?? '',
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
      className="safe-modal-backdrop fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        className="ui-surface safe-modal-panel w-full max-w-xl overflow-y-auto p-4 sm:p-6 space-y-4"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="close-header border-b border-[var(--border-subtle)] pb-3">
          <div className="close-header-body">
            <h2 className="text-base font-semibold">你有「{target.slot.label}」或類似的嗎？</h2>
          </div>
          <button type="button" onClick={onClose} aria-label="關閉" className="close-icon-btn">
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
      className="safe-modal-backdrop fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        className="ui-surface safe-modal-panel w-full max-w-md overflow-y-auto p-5 space-y-4"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="close-header border-b border-[var(--border-subtle)] pb-2.5">
          <div className="close-header-body flex items-center gap-1.5 text-sm font-semibold">
            <Sparkles className="h-4 w-4 shrink-0 text-[var(--accent)]" />
            <span>確認記為我的個人偏好</span>
          </div>
          <button type="button" onClick={onClose} aria-label="關閉" className="close-icon-btn">
            <X className="h-4 w-4" />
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
