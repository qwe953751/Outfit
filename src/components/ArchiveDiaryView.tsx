import React, { useMemo, useRef, useState } from 'react';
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
  PreferenceRule,
  SavedOutfit,
  WardrobeItem,
  WearLog,
} from '../types';
import { DeviceTier } from './AppShell';
import { assetUrl, processUploadedImage } from '../utils/assets';

interface ArchiveDiaryViewProps {
  device: DeviceTier;
  items: WardrobeItem[];
  inspirations: InspirationItem[];
  savedOutfits: SavedOutfit[];
  wearLogs: WearLog[];
  preferences: PreferenceRule[];
  onTogglePreference: (prefId: string) => void;
  onAddWearLog: (log: WearLog) => void;
  onReopenOutfit: (outfit: SavedOutfit) => void;
  onOpenItem: (item: WardrobeItem) => void;
  onOpenPrefConfirm: (rule: string, occasion: string) => void;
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
  onOpenItem,
  onOpenPrefConfirm,
}) => {
  const [subTab, setSubTab] = useState<'outfits' | 'diary' | 'preferences'>('outfits');
  const [showAddWear, setShowAddWear] = useState(false);
  const [wearDate, setWearDate] = useState('2026-12-06');
  const [wearOccasion, setWearOccasion] = useState('週六晚餐與散步');
  const [wearComfort, setWearComfort] = useState<WearLog['comfort']>('非常舒適');
  const [wearNotes, setWearNotes] = useState('短版米色外套配寬褲比例很穩，飯後步行穿奶油白德訓鞋完全不累。');
  const [wearOutfitId, setWearOutfitId] = useState<string>(savedOutfits[0]?.outfitId || '');
  const [wearPhotoUrl, setWearPhotoUrl] = useState<string>(assetUrl('images/wear-saturday-cafe.jpg'));
  const wearPhotoInputRef = useRef<HTMLInputElement>(null);

  const handleUploadWearPhoto = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    try {
      const processed = await processUploadedImage(files[0]);
      setWearPhotoUrl(processed.dataUrl);
    } catch {
      // ignore
    }
  };

  const isMobile = device === 'mobile';
  const isDesktop = device === 'desktop';

  const itemMap = useMemo(() => {
    const m = new Map<string, WardrobeItem>();
    items.forEach((i) => m.set(i.itemId, i));
    return m;
  }, [items]);

  const handleSubmitWear = (e: React.FormEvent) => {
    e.preventDefault();
    const linked = savedOutfits.find((o) => o.outfitId === wearOutfitId);
    const ids = linked
      ? linked.slots.map((s) => s.itemId).filter((x): x is string => Boolean(x))
      : ['ITM-0001', 'ITM-0003', 'ITM-0006', 'ITM-0008'];
    const created: WearLog = {
      wearId: `WEAR-000${wearLogs.length + 1}`,
      outfitId: linked?.outfitId,
      date: wearDate,
      occasion: wearOccasion,
      comfort: wearComfort,
      notes: wearNotes,
      photoUrl: wearPhotoUrl,
      driveFileId: `Drive-WEAR-0${wearLogs.length + 1}`,
      itemIds: ids,
      inspirationId: linked?.inspirationId,
    };
    onAddWearLog(created);
    setShowAddWear(false);
    setSubTab('diary');
  };

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[var(--border-subtle)] pb-4">
        <div>
          <div className="ui-mono mb-1 text-[10px] tracking-[0.2em] uppercase text-[var(--text-muted)]">
            R11 SAVED LOOKS · R12 WEAR JOURNAL · R13 PREFERENCES
          </div>
          <h1
            className={`ui-display font-semibold tracking-tight ${
              isMobile ? 'text-2xl' : 'text-3xl lg:text-4xl'
            }`}
          >
            我的搭配與實穿日記
          </h1>
          <p className="mt-1 text-xs text-[var(--text-secondary)]">
            重開已儲存搭配、上傳實穿照反查單品與靈感，並管理已確認的個人穿搭偏好。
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
      {subTab === 'outfits' && (
        <div className={`grid gap-4 ${isDesktop ? 'grid-cols-2' : 'grid-cols-1'}`}>
          {savedOutfits.map((outfit) => {
            const linkedIns = outfit.inspirationId
              ? inspirations.find((i) => i.inspirationId === outfit.inspirationId)
              : undefined;
            return (
              <article key={outfit.outfitId} className="ui-surface p-4 sm:p-5 space-y-3.5">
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
                        onClick={() => item && onOpenItem(item)}
                        className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-1 text-left transition hover:border-[var(--border-strong)]"
                      >
                        <div className="aspect-[3/4] w-full overflow-hidden rounded ui-plinth">
                          {item?.photos[0]?.url ? (
                            <img
                              src={item.photos[0].url}
                              alt={slot.label}
                              className="h-full w-full object-cover"
                            />
                          ) : (
                            <div className="flex h-full items-center justify-center p-1 text-center text-[9px] text-[var(--ok)]">
                              未入庫快照
                            </div>
                          )}
                        </div>
                        <div className="mt-1 truncate text-[10px] font-medium">{slot.label}</div>
                      </button>
                    );
                  })}
                </div>

                <p className="text-xs text-[var(--text-secondary)]">{outfit.notes}</p>

                {linkedIns && (
                  <div className="flex items-center gap-2 rounded-lg bg-[var(--bg-canvas)] px-2.5 py-1.5 text-[11px] text-[var(--text-muted)]">
                    <Sparkles className="h-3.5 w-3.5 text-[var(--accent)]" />
                    <span>連結靈感：{linkedIns.inspirationId} · {linkedIns.title}</span>
                  </div>
                )}

                <div className="flex flex-wrap items-center justify-end gap-2 border-t border-[var(--border-subtle)] pt-3">
                  <button
                    onClick={() => {
                      setWearOutfitId(outfit.outfitId);
                      setSubTab('diary');
                      setShowAddWear(true);
                    }}
                    className="ui-pill border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] hover:border-[var(--border-strong)]"
                  >
                    補實穿照
                  </button>
                  <button
                    onClick={() => onReopenOutfit(outfit)}
                    className="ui-accent-btn flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    <span>重開到工作台續調</span>
                  </button>
                </div>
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
              <div className="flex items-center justify-between border-b border-[var(--border-subtle)] pb-2.5">
                <div>
                  <h2 className="text-sm font-semibold">記錄實穿（原圖進 Drive「實穿原圖／」）</h2>
                  <p className="text-[11px] text-[var(--text-muted)]">
                    實穿照片會保存單品快照並連回搭配，但絕不自動新增單品進衣櫃（F04 規則）。
                  </p>
                </div>
                <button type="button" onClick={() => setShowAddWear(false)}>
                  <X className="h-4 w-4 text-[var(--text-muted)]" />
                </button>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div>
                  <label className="mb-1 block text-[11px] text-[var(--text-muted)]">實穿日期</label>
                  <input
                    type="date"
                    value={wearDate}
                    onChange={(e) => setWearDate(e.target.value)}
                    className="ui-pill w-full border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-xs"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] text-[var(--text-muted)]">場合</label>
                  <input
                    type="text"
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
                  連結已儲存搭配（確認所穿單品）
                </label>
                <select
                  value={wearOutfitId}
                  onChange={(e) => setWearOutfitId(e.target.value)}
                  className="ui-pill w-full border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-xs"
                >
                  {savedOutfits.map((o) => (
                    <option key={o.outfitId} value={o.outfitId}>
                      {o.outfitId} · {o.title}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="mb-1 block text-[11px] text-[var(--text-muted)]">
                  實穿心得（供下次相近場合參考）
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
                    onChange={(e) => handleUploadWearPhoto(e.target.files)}
                  />
                  <button
                    type="button"
                    onClick={() => wearPhotoInputRef.current?.click()}
                    className="ui-pill flex items-center gap-1.5 border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] hover:border-[var(--accent)]"
                  >
                    <Upload className="h-3.5 w-3.5 text-[var(--accent)]" />
                    <span>上傳／拍攝實穿照</span>
                  </button>
                  <img
                    src={wearPhotoUrl}
                    alt="實穿預覽"
                    className="h-9 w-7 rounded-xs border border-[var(--border-subtle)] object-cover ui-plinth"
                  />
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
                    className="ui-accent-btn flex items-center gap-1.5 px-4 py-1.5 text-xs font-semibold"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    <span>寫入 WearLogs ＋ Photos</span>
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
                    <img
                      src={log.photoUrl}
                      alt={log.occasion}
                      className="h-full w-full object-cover"
                    />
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
                          已確認實穿單品快照（點擊反查單品卡）：
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          {log.itemIds.map((id) => {
                            const it = itemMap.get(id);
                            if (!it) return null;
                            return (
                              <button
                                key={id}
                                onClick={() => onOpenItem(it)}
                                className="ui-pill flex items-center gap-1 border border-[var(--border-subtle)] bg-[var(--bg-canvas)] py-0.5 pl-1 pr-2 text-[10px] hover:border-[var(--accent)]"
                              >
                                <img
                                  src={it.photos[0]?.url}
                                  alt={it.name}
                                  className="h-4 w-4 rounded object-cover"
                                />
                                <span className="max-w-[90px] truncate">{it.name}</span>
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center justify-between border-t border-[var(--border-subtle)] pt-2.5 text-[11px]">
                      <span className="ui-mono text-[10px] text-[var(--text-muted)]">
                        {log.driveFileId}
                      </span>
                      <button
                        onClick={() =>
                          onOpenPrefConfirm(
                            `類似「${log.occasion}」行程優先參考 ${log.wearId} 的單品舒適度配置`,
                            log.occasion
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
              <h2 className="text-sm font-semibold">已確認的個人偏好（Sheets · Preferences）</h2>
              <p className="text-xs text-[var(--text-secondary)]">
                只有你親自確認並啟用的規則，才會跨次帶入相符情境的 AI 推薦；臨時點評不會隨意覆蓋偏好。
              </p>
            </div>
            <button
              onClick={() =>
                onOpenPrefConfirm('20–24°C 室內外溫差大時，偏好可穿脫的輕外套層次', '微涼春秋日')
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
