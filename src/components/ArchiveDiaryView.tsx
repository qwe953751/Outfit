import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Bookmark,
  Calendar,
  Camera,
  CheckCircle2,
  Plus,
  RotateCcw,
  SlidersHorizontal,
  Sparkles,
  Upload,
  X,
} from 'lucide-react';
import {
  InspirationItem,
  IntakeLink,
  PreferenceRule,
  SavedOutfit,
  WardrobeItem,
  WearLog,
} from '../types';
import { DeviceTier } from './AppShell';
import { GarmentTile } from './GarmentTile';
import { assetUrl, mainPhoto, processPhoto, type ProcessedPhoto } from '../utils/assets';
import { hasPendingSlots, localDate } from '../state/workspace';
import { OutfitEditor } from './OutfitEditor';

interface ArchiveDiaryViewProps {
  device: DeviceTier;
  items: WardrobeItem[];
  inspirations: InspirationItem[];
  savedOutfits: SavedOutfit[];
  wearLogs: WearLog[];
  preferences: PreferenceRule[];
  onTogglePreference: (prefId: string) => void;
  onAddWearLog: (
    draft: Omit<WearLog, 'wearId' | 'photoUrl' | 'itemNames'>,
    photo: ProcessedPhoto | null
  ) => Promise<void>;
  onReopenOutfit: (outfit: SavedOutfit) => void;
  onSaveOutfit: (outfit: SavedOutfit) => Promise<void>;
  onDuplicateOutfit: (id: string) => Promise<void>;
  onLinkIntake: (link: IntakeLink) => void;
  onOpenInspiration: (id: string) => void;
  onOpenItem: (item: WardrobeItem) => void;
  onOpenPrefConfirm: (rule: string, occasion: string, source?: string) => void;
  onEditPreference: (preference: PreferenceRule) => void;
}

export const ArchiveDiaryView: React.FC<ArchiveDiaryViewProps> = ({
  device,
  items,
  inspirations,
  savedOutfits,
  wearLogs,
  preferences,
  onTogglePreference,
  onAddWearLog,
  onReopenOutfit,
  onSaveOutfit,
  onDuplicateOutfit,
  onLinkIntake,
  onOpenInspiration,
  onOpenItem,
  onOpenPrefConfirm,
  onEditPreference,
}) => {
  const [subTab, setSubTab] = useState<'outfits' | 'diary' | 'preferences'>('outfits');
  const [showAddWear, setShowAddWear] = useState(false);
  const [wearDate, setWearDate] = useState(() => localDate());
  const [wearOccasion, setWearOccasion] = useState('');
  const [wearComfort, setWearComfort] = useState<WearLog['comfort']>('舒適');
  const [wearNotes, setWearNotes] = useState('');
  const [wearOutfitId, setWearOutfitId] = useState('');
  const [wearItemIds, setWearItemIds] = useState<string[]>([]);
  const [unlistedWorn, setUnlistedWorn] = useState<string[]>([]);
  const [editingId, setEditingId] = useState<string>();
  const [focusOutfitId, setFocusOutfitId] = useState<string>();
  const [duplicating, setDuplicating] = useState(false);
  const [outfitError, setOutfitError] = useState('');
  const [photo, setPhoto] = useState<ProcessedPhoto | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const wearPhotoInputRef = useRef<HTMLInputElement>(null);
  const outfitRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (subTab === 'outfits') outfitRef.current?.scrollIntoView({ block: 'center' });
  }, [focusOutfitId, subTab]);

  const handlePhoto = async (input: HTMLInputElement) => {
    const file = input.files?.[0];
    if (!file) return;
    setError(null);
    try {
      setPhoto(await processPhoto(file));
    } catch (e) {
      setError(e instanceof Error ? e.message : '讀不到這張照片');
    }
    input.value = '';
  };

  /** 選搭配只是先帶入單品，實際穿了哪些仍可逐件勾選。 */
  const chooseOutfit = (outfitId: string) => {
    setWearOutfitId(outfitId);
    const outfit = savedOutfits.find((o) => o.outfitId === outfitId);
    if (outfit) {
      setWearItemIds([...new Set(outfit.slots.flatMap((s) => s.itemId && itemMap.has(s.itemId) ? [s.itemId] : []))]);
      setUnlistedWorn(outfit.slots.filter((s) => s.status === 'owned_unlisted').map((s) => s.label));
      setWearOccasion(outfit.occasion);
    } else {
      setUnlistedWorn([]);
    }
  };

  const isMobile = device === 'mobile';
  const isDesktop = device === 'desktop';

  const itemMap = useMemo(() => {
    const m = new Map<string, WardrobeItem>();
    items.forEach((i) => m.set(i.itemId, i));
    return m;
  }, [items]);

  const linkedOutfit = savedOutfits.find((o) => o.outfitId === wearOutfitId);
  const unlistedSlots = linkedOutfit?.slots.filter((s) => s.status === 'owned_unlisted') ?? [];
  const canRecord = wearItemIds.length + unlistedWorn.length > 0;
  const handleSubmitWear = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving || !canRecord) return;
    setSaving(true);
    setError(null);
    try {
      await onAddWearLog(
        {
          outfitId: linkedOutfit?.outfitId,
          outfitTitle: linkedOutfit?.title,
          date: wearDate,
          occasion: wearOccasion.trim() || '日常',
          comfort: wearComfort,
          notes: wearNotes.trim(),
          itemIds: wearItemIds,
          unlistedItems: unlistedWorn,
          inspirationId: linkedOutfit?.inspirationId,
        },
        photo
      );
      setShowAddWear(false);
      setWearOccasion('');
      setWearNotes('');
      setWearOutfitId('');
      setWearItemIds([]);
      setUnlistedWorn([]);
      setWearDate(localDate());
      setWearComfort('舒適');
      setPhoto(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : '沒有存進去，請再試一次');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[var(--border-subtle)] pb-4">
        <div>
          <h1
            className={`ui-display font-semibold tracking-tight ${
              isMobile ? 'text-2xl' : 'text-3xl lg:text-4xl'
            }`}
          >
            我的搭配與實穿日記
          </h1>
          <p className="mt-1 text-xs text-[var(--text-secondary)]">
            重開存過的搭配、記錄實際穿了什麼，並管理個人偏好。
          </p>
        </div>

        <button
          onClick={() => {
            setSubTab('diary');
            setShowAddWear(true);
          }}
          className="ui-accent-btn flex items-center gap-1.5 px-4 py-2 text-xs font-semibold"
        >
          <Camera className="h-3.5 w-3.5" />
          <span>補登／記錄實穿</span>
        </button>
      </div>

      {/* Sub-navigation tabs */}
      <div className="ui-pill inline-flex flex-wrap items-center gap-1 border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1">
        {(
          [
            { id: 'outfits', label: `我的搭配 (${savedOutfits.length})`, Icon: Bookmark },
            { id: 'diary', label: `實穿日記 (${wearLogs.length})`, Icon: Calendar },
            { id: 'preferences', label: `個人偏好 (${preferences.filter((p) => p.enabled).length})`, Icon: SlidersHorizontal },
          ] as const
        ).map(({ id, label, Icon }) => (
          <button
            key={id}
            onClick={() => setSubTab(id)}
            className={`ui-pill flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold transition ${
              subTab === id
                ? 'ui-accent-btn'
                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            }`}
          >
            <Icon className="h-3.5 w-3.5" />
            <span>{label}</span>
          </button>
        ))}
      </div>

      {/* SUBTAB 1: SAVED OUTFITS (R11) */}
      {subTab === 'outfits' && savedOutfits.length === 0 && (
        <div className="ui-surface p-10 text-center text-sm text-[var(--text-muted)]">
          還沒有存過搭配。在今日搭配按「儲存這套」就會出現在這裡。
        </div>
      )}
      {subTab === 'outfits' && (
        <div className={`grid gap-4 ${isDesktop ? 'grid-cols-2' : 'grid-cols-1'}`}>
          {outfitError && <p role="alert" className="text-xs text-[var(--warn)]">{outfitError}</p>}
          {savedOutfits.map((outfit) => {
            const linkedIns = outfit.inspirationId
              ? inspirations.find((i) => i.inspirationId === outfit.inspirationId)
              : undefined;
            return (
              <article key={outfit.outfitId} ref={focusOutfitId === outfit.outfitId ? outfitRef : undefined}
                className="ui-surface p-4 sm:p-5 space-y-3.5">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="ui-mono ui-accent-soft px-2 py-0.5 text-[10px] font-semibold">
                        {outfit.outfitId}
                      </span>
                      <span className="text-[11px] text-[var(--text-muted)]">
                        {outfit.occasion} · {outfit.createdAt}
                      </span>
                    </div>
                    <h3 className="ui-display mt-1 text-xl font-semibold">
                      {outfit.title}
                    </h3>
                    {hasPendingSlots(outfit.slots) && <span className="text-xs text-[var(--warn)]">草稿 · 有待補單品</span>}
                  </div>
                  <span className="ui-pill ui-mono bg-[var(--bg-subtle)] px-2 py-0.5 text-[10px] text-[var(--text-secondary)]">
                    已穿 {outfit.wearCount} 次
                  </span>
                </div>

                {/* Slots strip */}
                <div className="grid grid-cols-4 gap-2 sm:grid-cols-5">
                  {outfit.slots.map((slot, idx) => {
                    const item = slot.itemId ? itemMap.get(slot.itemId) : undefined;
                    return (
                      <button
                        key={idx}
                        onClick={() => {
                          if (item) onOpenItem(item);
                          else if (slot.status === 'owned_unlisted') {
                            onLinkIntake({ source: 'outfit', id: outfit.outfitId, index: idx, slot });
                          } else if (slot.status === 'unowned_pending') setEditingId(outfit.outfitId);
                        }}
                        disabled={!item && slot.status !== 'owned_unlisted' && slot.status !== 'unowned_pending'}
                        className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-1 text-left transition hover:border-[var(--border-strong)]"
                      >
                        <div className="aspect-[3/4] w-full overflow-hidden rounded ui-plinth">
                          {mainPhoto(item) ? (
                            <img
                              src={assetUrl(mainPhoto(item)?.url)}
                              alt={slot.label}
                              className="h-full w-full object-cover"
                            />
                          ) : slot.garment && !slot.itemId && slot.status === 'unowned_pending' ? (
                            <GarmentTile garment={slot.garment} color={slot.garmentColor} />
                          ) : (
                            <div className="flex h-full items-center justify-center p-1 text-center text-[9px] text-[var(--ok)]">
                              {slot.itemId ? '單品已移除' : slot.status === 'unowned_pending' ? '選擇替代單品' : '正式入庫'}
                            </div>
                          )}
                        </div>
                        <div className="mt-1 truncate text-[10px] font-medium">{slot.label}</div>
                      </button>
                    );
                  })}
                </div>

                <p className="text-xs text-[var(--text-secondary)]">{outfit.notes}</p>
                {outfit.feedback && <p className="text-xs text-[var(--text-secondary)]">
                  {[outfit.feedback.sentiment === 'like' ? '喜歡' : '不適合', ...outfit.feedback.reasons, outfit.feedback.note].filter(Boolean).join(' · ')}
                </p>}

                {linkedIns && (
                  <button onClick={() => onOpenInspiration(linkedIns.inspirationId)}
                    className="flex items-center gap-2 rounded-lg bg-[var(--bg-canvas)] px-2.5 py-1.5 text-left text-[11px] text-[var(--accent)]">
                    <Sparkles className="h-3.5 w-3.5 text-[var(--accent)]" />
                    <span>連結靈感：{linkedIns.inspirationId} · {linkedIns.title}</span>
                  </button>
                )}

                <div className="flex flex-wrap items-center justify-end gap-2 border-t border-[var(--border-subtle)] pt-3">
                  <button onClick={() => setEditingId(outfit.outfitId)} className="ui-pill border border-[var(--border-subtle)] px-3 py-1.5 text-xs">編輯搭配</button>
                  <button disabled={duplicating} className="ui-pill border border-[var(--border-subtle)] px-3 py-1.5 text-xs"
                    onClick={() => {
                      setDuplicating(true);
                      setOutfitError('');
                      void onDuplicateOutfit(outfit.outfitId).catch((e) => setOutfitError(e instanceof Error ? e.message : '搭配複製失敗'))
                        .finally(() => setDuplicating(false));
                    }}>複製搭配</button>
                  <button
                    onClick={() => {
                      chooseOutfit(outfit.outfitId);
                      setSubTab('diary');
                      setShowAddWear(true);
                    }}
                    className="ui-pill border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] hover:border-[var(--border-strong)]"
                  >
                    記錄實穿
                  </button>
                  <button
                    onClick={() => onReopenOutfit(outfit)}
                    className="ui-accent-btn flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    <span>重開到工作台續調</span>
                  </button>
                </div>
                {editingId === outfit.outfitId && <OutfitEditor key={outfit.outfitId} outfit={outfit} items={items}
                  inspirations={inspirations} onSave={onSaveOutfit} onClose={() => setEditingId(undefined)} />}
              </article>
            );
          })}
        </div>
      )}

      {/* SUBTAB 2: WEAR DIARY (R12) */}
      {subTab === 'diary' && (
        <div className="space-y-4">
          {showAddWear && (
            <form onSubmit={handleSubmitWear} className="ui-surface p-4 sm:p-5 space-y-3.5">
              <div className="close-header border-b border-[var(--border-subtle)] pb-2.5">
                <div className="close-header-body">
                  <h2 className="text-sm font-semibold">記錄實穿</h2>
                  <p className="text-[11px] text-[var(--text-muted)]">
                    照片只放在日記，不會自動新增單品。
                  </p>
                </div>
                <button type="button" onClick={() => setShowAddWear(false)} aria-label="關閉" className="close-icon-btn">
                  <X className="h-4 w-4" />
                </button>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div>
                  <label htmlFor="wear-date" className="mb-1 block text-[11px] text-[var(--text-muted)]">實穿日期</label>
                  <input
                    type="date"
                    id="wear-date"
                    required
                    max={localDate()}
                    value={wearDate}
                    onChange={(e) => setWearDate(e.target.value)}
                    className="ui-pill w-full border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-xs"
                  />
                </div>
                <div>
                  <label htmlFor="wear-occasion" className="mb-1 block text-[11px] text-[var(--text-muted)]">場合</label>
                  <input
                    type="text"
                    id="wear-occasion"
                    value={wearOccasion}
                    onChange={(e) => setWearOccasion(e.target.value)}
                    className="ui-pill w-full border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-xs"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] text-[var(--text-muted)]">舒適度</label>
                  <select
                    value={wearComfort}
                    onChange={(e) => setWearComfort(e.target.value as WearLog['comfort'])}
                    className="ui-pill w-full border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-xs"
                  >
                    <option value="非常舒適">非常舒適</option>
                    <option value="舒適">舒適</option>
                    <option value="普通">普通</option>
                    <option value="偏累">偏累</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="mb-1 block text-[11px] text-[var(--text-muted)]">
                  從存過的搭配帶入（選填）
                </label>
                <select
                  value={wearOutfitId}
                  onChange={(e) => chooseOutfit(e.target.value)}
                  className="ui-pill w-full border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-xs"
                >
                  <option value="">不帶入</option>
                  {savedOutfits.map((o) => (
                    <option key={o.outfitId} value={o.outfitId}>
                      {o.outfitId} · {o.title}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <div className="mb-1 text-[11px] text-[var(--text-muted)]">
                  實際穿了哪些（必填，已選 {wearItemIds.length} 件）
                </div>
                <div className="flex max-h-40 flex-wrap gap-1.5 overflow-y-auto">
                  {items.map((i) => {
                      const on = wearItemIds.includes(i.itemId);
                      return (
                        <button
                          key={i.itemId}
                          type="button"
                          aria-pressed={on}
                          onClick={() =>
                            setWearItemIds((prev) =>
                              on ? prev.filter((id) => id !== i.itemId) : [...prev, i.itemId]
                            )
                          }
                          className={`ui-pill flex items-center gap-1.5 border py-0.5 pl-1 pr-2 text-[11px] ${
                            on
                              ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                              : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)]'
                          }`}
                        >
                          <img
                            src={assetUrl(mainPhoto(i)?.url)}
                            alt=""
                            className="h-5 w-5 rounded object-cover ui-plinth"
                          />
                          <span className="max-w-[130px] truncate">{i.name}</span>
                        </button>
                      );
                    })}
                </div>
                {unlistedSlots.length > 0 && <div className="mt-2 flex flex-wrap gap-2 text-xs">
                  {unlistedSlots.map((slot, i) => <label key={i} className="flex items-center gap-1">
                    <input type="checkbox" checked={unlistedWorn.includes(slot.label)} onChange={(e) =>
                      setUnlistedWorn(e.target.checked ? [...unlistedWorn, slot.label] : unlistedWorn.filter((label) => label !== slot.label))} />
                    {slot.label}（未入庫）
                  </label>)}
                </div>}
              </div>

              <div>
                <label className="mb-1 block text-[11px] text-[var(--text-muted)]">
                  心得
                </label>
                <textarea
                  rows={2}
                  value={wearNotes}
                  onChange={(e) => setWearNotes(e.target.value)}
                  className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 text-xs"
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <input
                    ref={wearPhotoInputRef}
                    type="file"
                    accept="image/*"
                    className="hidden"
                    onChange={(e) => void handlePhoto(e.target)}
                  />
                  <button
                    type="button"
                    onClick={() => wearPhotoInputRef.current?.click()}
                    className="ui-pill flex items-center gap-1.5 border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] hover:border-[var(--accent)]"
                  >
                    <Upload className="h-3.5 w-3.5 text-[var(--accent)]" />
                    <span>{photo ? '換照片' : '加照片（選填）'}</span>
                  </button>
                  {photo && (
                    <img
                      src={photo.previewUrl}
                      alt="實穿預覽"
                      className="h-9 w-7 rounded-xs border border-[var(--border-subtle)] object-cover ui-plinth"
                    />
                  )}
                  {error && <span className="text-xs text-[var(--warn)]">{error}</span>}
                </div>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => setShowAddWear(false)}
                    className="ui-pill border border-[var(--border-subtle)] px-4 py-1.5 text-xs"
                  >
                    取消
                  </button>
                  <button
                    type="submit"
                    disabled={saving || !canRecord}
                    className="ui-accent-btn flex items-center gap-1.5 px-4 py-1.5 text-xs font-semibold disabled:opacity-50"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    <span>{saving ? '儲存中…' : '儲存紀錄'}</span>
                  </button>
                </div>
              </div>
            </form>
          )}

          <div className={`grid gap-4 ${isDesktop ? 'grid-cols-2' : 'grid-cols-1'}`}>
            {wearLogs.map((log) => (
              <article key={log.wearId} className="ui-surface overflow-hidden">
                <div className={`grid ${isMobile ? 'grid-cols-1' : 'grid-cols-12'}`}>
                  <div className={`relative ${isMobile ? 'aspect-[4/3]' : 'col-span-5'} ui-plinth`}>
                    {log.photoUrl ? (
                      <img
                        src={assetUrl(log.photoUrl)}
                        alt={log.occasion}
                        className="h-full w-full object-cover"
                      />
                    ) : (
                      <div className="grid h-full grid-cols-2">
                        {log.itemIds.slice(0, 4).map((id) => (
                          <img
                            key={id}
                            src={assetUrl(mainPhoto(itemMap.get(id))?.url) || undefined}
                            alt=""
                            className="h-full w-full object-cover"
                          />
                        ))}
                      </div>
                    )}
                    <span className="ui-pill ui-mono absolute left-2.5 top-2.5 bg-black/65 px-2 py-0.5 text-[10px] text-white">
                      {log.date}
                    </span>
                  </div>

                  <div className={`${isMobile ? 'p-4' : 'col-span-7 p-4'} flex flex-col justify-between space-y-3`}>
                    <div className="space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <span className="ui-mono text-[10px] text-[var(--text-muted)]">
                          {log.wearId} {log.outfitId ? `· ${log.outfitId}` : ''}
                        </span>
                        <span className="ui-ok-soft px-2 py-0.5 text-[10px] font-semibold">
                          {log.comfort}
                        </span>
                      </div>
                      <h3 className="text-sm font-semibold">{log.occasion}</h3>
                      <p className="text-xs leading-relaxed text-[var(--text-secondary)]">
                        {log.notes}
                      </p>

                      {/* Reverse-lookup confirmed items */}
                      <div className="pt-1">
                        <div className="mb-1 text-[10px] text-[var(--text-muted)]">
                          穿了這些：
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          {log.itemIds.map((id) => {
                            const it = itemMap.get(id);
                            if (!it) {
                              const name = log.itemNames?.[id];
                              return name ? (
                                <span key={id} className="ui-pill bg-[var(--bg-subtle)] px-2 py-0.5 text-[10px]">
                                  {name}
                                </span>
                              ) : null;
                            }
                            return (
                              <button
                                key={id}
                                onClick={() => onOpenItem(it)}
                                className="ui-pill flex items-center gap-1 border border-[var(--border-subtle)] bg-[var(--bg-canvas)] py-0.5 pl-1 pr-2 text-[10px] hover:border-[var(--accent)]"
                              >
                                <img
                                  src={assetUrl(mainPhoto(it)?.url)}
                                  alt={it.name}
                                  className="h-4 w-4 rounded object-cover"
                                />
                                <span className="max-w-[90px] truncate">
                                  {log.itemNames?.[id] ?? it.name}
                                </span>
                              </button>
                            );
                          })}
                          {log.unlistedItems?.map((name, index) => <span key={index}
                            className="ui-pill bg-[var(--bg-subtle)] px-2 py-0.5 text-[10px]">{name}（未入庫）</span>)}
                        </div>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 border-t border-[var(--border-subtle)] pt-2.5 text-[11px]">
                      {savedOutfits.some((o) => o.outfitId === log.outfitId) && (
                        <button className="text-[var(--accent)] hover:underline" onClick={() => {
                          setFocusOutfitId(log.outfitId);
                          setSubTab('outfits');
                        }}>查看搭配{log.outfitTitle ? ' · ' + log.outfitTitle : ''}</button>
                      )}
                      {inspirations.some((ins) => ins.inspirationId === log.inspirationId) &&
                        <button className="text-[var(--accent)] hover:underline" onClick={() => onOpenInspiration(log.inspirationId!)}>查看靈感</button>}
                      <button
                        onClick={() =>
                          onOpenPrefConfirm(
                            log.notes.slice(0, 60),
                            log.occasion,
                            log.wearId
                          )
                        }
                        className="font-medium text-[var(--accent)] hover:underline"
                      >
                        將心得確認為個人偏好 →
                      </button>
                    </div>
                  </div>
                </div>
              </article>
            ))}
          </div>
        </div>
      )}

      {/* SUBTAB 3: CONFIRMED PREFERENCES (R13) */}
      {subTab === 'preferences' && (
        <div className="ui-surface p-4 sm:p-5 space-y-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-3">
            <div>
              <h2 className="text-sm font-semibold">個人偏好</h2>
              <p className="text-xs text-[var(--text-secondary)]">
                只有啟用中的偏好會套用到符合場合的推薦；單次評價不會變成偏好。
              </p>
            </div>
            <button
              onClick={() =>
                onOpenPrefConfirm('', '所有')
              }
              className="ui-accent-btn flex items-center gap-1 px-3 py-1.5 text-xs font-semibold"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>新增偏好規則</span>
            </button>
          </div>

          <div className="space-y-2.5">
            {preferences.map((pref) => (
              <div
                key={pref.preferenceId}
                className={`flex flex-wrap items-center justify-between gap-3 rounded-xl border p-3.5 transition ${
                  pref.enabled
                    ? 'border-[var(--border-subtle)] bg-[var(--bg-canvas)]'
                    : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)]/40 opacity-60'
                }`}
              >
                <div className="space-y-1 min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="ui-mono text-[10px] text-[var(--accent)]">
                      {pref.preferenceId}
                    </span>
                    <span className="ui-pill bg-[var(--bg-subtle)] px-2 py-0.5 text-[10px] text-[var(--text-secondary)]">
                      適用：{pref.occasion}
                    </span>
                    <span className="text-[10px] text-[var(--text-muted)]">
                      {pref.source} · {pref.updatedAt}
                    </span>
                  </div>
                  <div className="text-xs font-medium text-[var(--text-primary)]">{pref.rule}</div>
                </div>

                <button onClick={() => onEditPreference(pref)}
                  className="ui-pill border border-[var(--border-subtle)] px-3 py-1.5 text-xs">編輯偏好</button>
                <button
                  onClick={() => onTogglePreference(pref.preferenceId)}
                  className={`ui-pill flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold transition ${
                    pref.enabled
                      ? 'ui-ok-soft'
                      : 'border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-muted)]'
                  }`}
                >
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  <span>{pref.enabled ? '啟用中' : '已停用'}</span>
                </button>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
