import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  Camera,
  CheckCircle2,
  Eye,
  ImagePlus,
  Loader2,
  Merge,
  Plus,
  Search,
  Split,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type { CategoryType, IntakeDraft, IntakeFields, IntakeLink, WardrobeItem, WearStatus } from '../types';
import { DeviceTier } from './AppShell';
import type { PendingItemPhotoAction } from './Modals';
import { describePhotoRegion, mainPhoto, assetUrl, photoDescriptor, processPhoto, reopenPhoto, type PhotoRegion, type ProcessedPhoto } from '../utils/assets';
import { descriptorDistance, MATCH_THRESHOLD, matchLabel } from '../engine/vision';
import { hexFromColorName, nearestColor } from '../engine/color';
import { SLOT_CATEGORY } from '../engine/followup';
import { itemMatchesQuery, normalizeWebUrl } from '../state/workspace';
import { MAX_SIMILAR_ITEMS } from '../../supabase/functions/outfit-sync/chat-contract.mjs';
import { useSimilaritySearch } from '../cloud/useSimilaritySearch';

export interface NewItemDraft {
  name: string;
  category: CategoryType;
  color: string;
  colorHex: string;
  fit: string;
  brand: string;
  collaboration: string;
  productCode: string;
  size: string;
  material: string;
  location: string;
  officialUrl: string;
  tags: string[];
  wearStatus: WearStatus;
  existingItemId?: string;
  photos: ProcessedPhoto[];
}

interface IntakeAndMatchViewProps {
  device: DeviceTier;
  items: WardrobeItem[];
  similarityEnabled: boolean;
  similarityApi: Parameters<typeof useSimilaritySearch>[2];
  draft?: IntakeDraft;
  startLink?: IntakeLink;
  onAddItems: (drafts: NewItemDraft[], draftId?: string, link?: IntakeLink) => Promise<void>;
  onAddPhotos: (itemId: string, photos: ProcessedPhoto[], draftId?: string, link?: IntakeLink) => Promise<void>;
  onSaveDraft: (mode: IntakeDraft['mode'], entries: { fields: IntakeFields; photos: ProcessedPhoto[] }[], link?: IntakeLink) => Promise<string>;
  onDiscardDraft: (id: string) => Promise<void>;
  onFindManually: () => void;
  onSelectForToday: (itemId: string) => void;
  onOpenItem: (item: WardrobeItem, pendingPhotoAction?: PendingItemPhotoAction) => void;
}

const CATEGORIES: CategoryType[] = ['外套', '上衣', '褲裙', '洋裝', '鞋', '包', '配件'];
const FIELD =
  'ui-pill w-full border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-xs text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none';

const EMPTY_FORM: IntakeFields = {
  name: '',
  category: null,
  color: null,
  fit: '',
  brand: '',
  collaboration: '',
  productCode: '',
  size: '',
  material: '',
  location: '',
  officialUrl: '',
  tagText: '',
  wearStatus: '可穿',
};

interface BatchGroup {
  id: number;
  photos: ProcessedPhoto[];
  name: string;
  category: CategoryType | null;
  existingItemId?: string;
}

const errorText = (e: unknown) =>
  e instanceof DOMException && e.name === 'QuotaExceededError'
    ? '這個瀏覽器的儲存空間不足，沒有入庫。請先匯出備份並清出空間。'
    : e instanceof Error
      ? e.message
      : '沒有存進去，請再試一次';

async function readFiles(files: FileList | null) {
  const photos: ProcessedPhoto[] = [];
  const errors: string[] = [];
  for (const f of Array.from(files ?? [])) {
    try {
      photos.push(await processPhoto(f));
    } catch (e) {
      errors.push(errorText(e));
    }
  }
  return { photos, errors };
}

function toDraft(form: IntakeFields, photos: ProcessedPhoto[]): NewItemDraft {
  const photoHex = photos[0]?.descriptor.dominantHex;
  const color = (form.color ?? (photoHex ? nearestColor(photoHex).name : '')).trim();
  return {
    name: form.name.trim(),
    category: form.category!,
    color,
    colorHex: (form.color !== null && hexFromColorName(color)) || photoHex || '#888888',
    fit: form.fit.trim(),
    brand: form.brand.trim(),
    collaboration: (form.collaboration ?? '').trim(),
    productCode: (form.productCode ?? '').trim(),
    size: form.size.trim(),
    material: form.material.trim(),
    location: form.location.trim(),
    officialUrl: normalizeWebUrl(form.officialUrl ?? '', '官網連結'),
    tags: form.tagText.split(/[,，、\s]+/).filter(Boolean),
    wearStatus: form.wearStatus ?? '可穿',
    existingItemId: form.existingItemId,
    photos,
  };
}

interface Match {
  item: WardrobeItem;
  distance: number;
}

/** 拿一張照片和衣櫃每件單品的所有照片比，取最接近的一張當該件分數。 */
function useClosetMatches(photo: ProcessedPhoto | undefined, items: WardrobeItem[]) {
  const [state, setState] = useState<{ photo?: ProcessedPhoto; items?: WardrobeItem[]; matches: Match[]; unread: number }>({
    matches: [],
    unread: 0,
  });
  useEffect(() => {
    if (!photo) return;
    let active = true;
    void (async () => {
      const matches: Match[] = [];
      let unread = 0;
      for (const item of items) {
        let best = Infinity;
        for (const ph of item.photos) {
          try {
            best = Math.min(best, descriptorDistance(photo.descriptor, await photoDescriptor(ph.url)));
          } catch {
            unread++;
          }
          if (!active) return;
        }
        if (best < MATCH_THRESHOLD) matches.push({ item, distance: best });
      }
      matches.sort((a, b) => a.distance - b.distance);
      if (active) setState({ photo, items, matches: matches.slice(0, 5), unread });
    })();
    return () => {
      active = false;
    };
  }, [photo, items]);
  const ready = Boolean(photo) && state.photo === photo && state.items === items;
  return { busy: Boolean(photo) && !ready, matches: ready ? state.matches : [], unread: ready ? state.unread : 0 };
}

function BatchMatch({ photo, items, value, onChange, disabled }: {
  photo: ProcessedPhoto; items: WardrobeItem[]; value?: string;
  onChange: (itemId?: string) => void; disabled: boolean;
}) {
  const { matches, busy } = useClosetMatches(photo, items);
  const selected = items.find((item) => item.itemId === value);
  const options = matches.map((entry) => entry.item);
  if (selected && !options.some((item) => item.itemId === selected.itemId)) options.unshift(selected);
  if (!busy && !options.length && !value) return null;
  return (
    <label className="grid gap-1 text-[11px] text-[var(--text-secondary)]">
      {busy ? '比對同件中…' : '是否要補照到既有單品？'}
      <select value={value ?? ''} disabled={disabled || busy} className={FIELD}
        onChange={(e) => onChange(e.target.value || undefined)}>
        <option value="">新建單品</option>
        {value && !selected && <option value={value}>原單品已移除</option>}
        {options.map((item) => <option key={item.itemId} value={item.itemId}>{item.name} · {item.itemId}</option>)}
      </select>
    </label>
  );
}

const FULL_REGION = { x: 0, y: 0, width: 1, height: 1 };
function PhotoCrop({ photo, onApply, disabled }: {
  photo: ProcessedPhoto; onApply: (region: PhotoRegion) => void; disabled: boolean;
}) {
  const [region, setRegion] = useState(FULL_REGION);
  const point = (e: React.PointerEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const limit = (n: number) => Math.max(0, Math.min(1, n));
    return { x: limit((e.clientX - rect.left) / rect.width), y: limit((e.clientY - rect.top) / rect.height) };
  };
  const start = useRef<{ x: number; y: number } | null>(null);
  return (
    <div className="space-y-2 rounded-lg border border-[var(--border-subtle)] p-2 text-xs">
      <p>拖曳框選單品，或用下方滑桿調整邊界。</p>
      <div className="relative mx-auto w-fit max-w-full touch-none overflow-hidden"
        onPointerDown={(e) => {
          if (disabled || e.button !== 0) return;
          start.current = point(e);
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => {
          if (!start.current) return;
          const a = start.current;
          const b = point(e);
          setRegion({ x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(a.x - b.x), height: Math.abs(a.y - b.y) });
        }}
        onPointerUp={() => { start.current = null; }}
        onPointerCancel={() => { start.current = null; }}>
        <img src={photo.previewUrl} alt="框選用照片" draggable={false} className="block max-h-64 max-w-full" />
        <div className="pointer-events-none absolute border-2 border-white shadow-[0_0_0_500px_rgba(0,0,0,.4)]"
          style={{ left: region.x * 100 + '%', top: region.y * 100 + '%', width: region.width * 100 + '%', height: region.height * 100 + '%' }} />
      </div>
      <div className="grid grid-cols-2 gap-x-2 gap-y-1">
        {(['x', 'y', 'width', 'height'] as const).map((key, i) => (
          <label key={key} className="grid gap-0.5">
            {['左側', '上側', '寬度', '高度'][i]}
            <input type="range" min={0} max={1} step={0.01} value={region[key]} disabled={disabled}
              onChange={(e) => {
                const value = e.currentTarget.valueAsNumber;
                setRegion((r) => {
                  const next = { ...r, [key]: value };
                  return { ...next, width: Math.min(next.width, 1 - next.x), height: Math.min(next.height, 1 - next.y) };
                });
              }} />
          </label>
        ))}
      </div>
      <button className="ui-accent-btn px-3 py-1.5 text-xs disabled:opacity-50"
        disabled={disabled || region.width < 0.05 || region.height < 0.05} onClick={() => onApply(region)}>比對框選範圍</button>
    </div>
  );
}

export const IntakeAndMatchView: React.FC<IntakeAndMatchViewProps> = ({
  device,
  items,
  draft,
  startLink,
  similarityEnabled,
  similarityApi,
  onAddItems,
  onAddPhotos,
  onSaveDraft,
  onDiscardDraft,
  onFindManually,
  onSelectForToday,
  onOpenItem,
}) => {
  const [formOpen, setFormOpen] = useState(false);
  const [uploadMode, setUploadMode] = useState<'single' | 'batch'>('single');
  const [photos, setPhotos] = useState<ProcessedPhoto[]>([]);
  const [form, setForm] = useState<IntakeFields>(() => startLink ? {
    ...EMPTY_FORM, name: startLink.slot.label, category: SLOT_CATEGORY[startLink.slot.slot],
  } : EMPTY_FORM);
  const [groups, setGroups] = useState<BatchGroup[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [queryDescriptor, setQueryDescriptor] = useState<ProcessedPhoto>();
  const [cropOpen, setCropOpen] = useState(false);
  const [manualQuery, setManualQuery] = useState('');
  const [draftId, setDraftId] = useState<string>();
  const [link, setLink] = useState(startLink);
  const [confirmedId, setConfirmedId] = useState<string | null>(null);
  const [confirmAppendId, setConfirmAppendId] = useState<string | null>(null);
  const [preferLocalMatch, setPreferLocalMatch] = useState(false);
  const nextGroup = useRef(1);
  const singleInput = useRef<HTMLInputElement>(null);
  const batchInput = useRef<HTMLInputElement>(null);
  const formHeading = useRef<HTMLHeadingElement>(null);
  const resultsHeading = useRef<HTMLHeadingElement>(null);

  const isMobile = device === 'mobile';
  const isDesktop = device === 'desktop';

  const queryPhoto = uploadMode === 'single' ? photos[0] : undefined;
  const useGemini = similarityEnabled && !queryDescriptor && !preferLocalMatch;
  const similarity = useSimilaritySearch(useGemini && items.length ? queryPhoto : undefined, useGemini, similarityApi);
  const useLocal = !useGemini || Boolean(similarity.error);
  const lookup = useClosetMatches(useLocal && items.length ? queryDescriptor ?? queryPhoto : undefined, items);
  const similar = similarity.job?.result?.matches;
  const geminiMatches = (similar ?? []).flatMap(({ itemId, reason }) => {
    const item = items.find((entry) => entry.itemId === itemId);
    return item ? [{ item, reason }] : [];
  }).slice(0, MAX_SIMILAR_ITEMS);

  const searching = Boolean(queryPhoto && items.length && (useLocal ? lookup.busy : !similar));
  const isManualSearch = Boolean(manualQuery.trim());
  const results: { item: WardrobeItem; distance?: number; reason?: string }[] = isManualSearch
    ? items.filter((item) => itemMatchesQuery(item, manualQuery)).slice(0, 20).map((item) => ({ item }))
    : useLocal ? lookup.matches : geminiMatches;

  let searchStatus = useGemini
    ? '主圖預覽會交給 Gemini 比對已同步的衣櫃。'
    : '選好照片後，系統會自動搜尋你的衣櫃。';
  if (isManualSearch) searchStatus = results.length ? '手動查找結果' : '找不到符合的單品。';
  else if (queryPhoto) {
    if (!items.length) searchStatus = '衣櫃還沒有單品。';
    else if (searching) searchStatus = useLocal ? '正在用本機比對衣櫃照片…'
      : similarity.job?.state === 'working' ? 'Gemini 正在比對衣櫃…' : '正在準備 Gemini 搜尋…';
    else if (results.length) searchStatus = useLocal ? '找到可能相似的單品。' : 'Gemini 找到可能相似的單品。';
    else if (similar?.length) searchStatus = '找到的單品還未同步到這台裝置。';
    else searchStatus = '衣櫃裡沒有找到相似單品。';
  }

  const changePrimaryPhoto = (next: ProcessedPhoto[]) => {
    if (next[0] !== photos[0]) {
      setQueryDescriptor(undefined);
      setCropOpen(false);
      setManualQuery('');
      setConfirmedId(null);
      setConfirmAppendId(null);
      setPreferLocalMatch(false);
    }
    setPhotos(next);
  };

  const setIntakeFormOpen = (open: boolean) => {
    setConfirmAppendId(null);
    setFormOpen(open);
    requestAnimationFrame(() => (open ? formHeading : resultsHeading).current?.focus());
  };

  const appendSinglePhotosToItem = async (item: WardrobeItem) => {
    const ok = await run(
      '補照片中',
      () => onAddPhotos(item.itemId, photos, draft?.mode === 'single' ? draftId : undefined, link),
      `照片已補到「${item.name}」，沒有新增單品。`
    );
    if (ok) {
      changePrimaryPhoto([]);
      setFormOpen(false);
      setDraftId(undefined);
      setLink(undefined);
      setForm(EMPTY_FORM);
    }
    return ok;
  };

  const pick = async (
    input: HTMLInputElement,
    use: (photos: ProcessedPhoto[]) => void
  ) => {
    const files = input.files;
    if (!files?.length) return;
    setNotice(null);
    setBusy(`處理照片中（${files.length} 張）`);
    const r = await readFiles(files);
    input.value = '';
    setBusy(null);
    if (r.photos.length > 0) use(r.photos);
    if (r.errors.length > 0) setNotice({ ok: false, text: r.errors.join('；') });
  };

  const run = async (label: string, work: () => Promise<void>, done: string) => {
    setBusy(label);
    setNotice(null);
    try {
      await work();
      setNotice({ ok: true, text: done });
      return true;
    } catch (e) {
      setNotice({ ok: false, text: errorText(e) });
      return false;
    } finally {
      setBusy(null);
    }
  };

  const singleReady = Boolean(form.name.trim()) && form.category !== null;
  const batchReady = groups.length > 0 && groups.every((g) => g.existingItemId || (g.name.trim() && g.category));

  const saveDraft = () => run('儲存草稿中', async () => {
    const entries = uploadMode === 'single' ? [{ fields: form, photos }] : groups.map((group) => ({
      fields: { ...EMPTY_FORM, name: group.name, category: group.category, existingItemId: group.existingItemId },
      photos: group.photos,
    }));
    setDraftId(await onSaveDraft(uploadMode, entries, link));
  }, '草稿已暫存，可離開後再繼續。');

  const resumeDraft = (saved: IntakeDraft) => run('讀取草稿中', async () => {
    const entries = await Promise.all(saved.entries.map(async (entry) => ({
      ...entry, photos: await Promise.all(entry.photos.map(reopenPhoto)),
    })));
    if (saved.mode === 'single') {
      changePrimaryPhoto(entries[0].photos);
      setForm(entries[0].fields);
    } else {
      setGroups(entries.map((entry) => ({
        id: nextGroup.current++, photos: entry.photos, name: entry.fields.name,
        category: entry.fields.category, existingItemId: entry.fields.existingItemId,
      })));
    }
    setLink(saved.link);
    setDraftId(saved.id);
    setUploadMode(saved.mode);
    setFormOpen(saved.mode === 'single');
    setConfirmAppendId(null);
  }, '已載入暫存草稿。');

  const saveSingle = async () => {
    const ok = await run(
      '入庫中',
      () => onAddItems([toDraft(form, photos)], draft?.mode === 'single' ? draftId : undefined, link),
      photos.length
        ? `「${form.name.trim()}」已入庫，照片已存在這台裝置。`
        : `「${form.name.trim()}」已入庫，可在衣櫃補照片。`
    );
    if (ok) {
      changePrimaryPhoto([]);
      setFormOpen(false);
      setDraftId(undefined);
      setLink(undefined);
      setForm({ ...EMPTY_FORM, category: form.category, location: form.location });
    }
  };

  const saveBatch = async () => {
    const ok = await run(
      `入庫 ${groups.length} 件中`,
      () =>
        onAddItems(
          groups.map((g) => toDraft({ ...EMPTY_FORM, ...g }, g.photos)),
          draft?.mode === 'batch' ? draftId : undefined
        ),
      `${groups.length} 件已入庫。尺寸、材質、標籤可以之後在單品卡補。`
    );
    if (ok) {
      setGroups([]);
      setDraftId(undefined);
    }
  };

  const patchGroup = (id: number, patch: Partial<BatchGroup>) =>
    setGroups((prev) => prev.map((g) => (g.id === id ? { ...g, ...patch } : g)));

  const suggestedColor = photos[0] ? nearestColor(photos[0].descriptor.dominantHex).name : '';

  const statusBar = (busy || notice) && (
    <div
      role="status"
      className={`flex items-center gap-2 rounded-lg border p-3 text-xs ${
        busy
          ? 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)]'
          : notice!.ok
            ? 'border-[var(--ok)]/40 bg-[var(--ok-soft)] text-[var(--ok)]'
            : 'border-[var(--warn)]/40 bg-[var(--warn-soft)] text-[var(--warn)]'
      }`}
    >
      {busy ? (
        <Loader2 className="h-4 w-4 shrink-0 animate-spin" />
      ) : (
        notice!.ok && <CheckCircle2 className="h-4 w-4 shrink-0" />
      )}
      <span>{busy ? `${busy}…` : notice!.text}</span>
    </div>
  );


  return (
    <div className="space-y-4 sm:space-y-5">
      <div className="border-b border-[var(--border-subtle)] pb-4">
        <h1 className={`ui-display font-semibold tracking-tight ${isMobile ? 'text-2xl' : 'text-3xl lg:text-4xl'}`}>
          拍照找衣與入庫
        </h1>
        <p className="mt-1 text-xs leading-relaxed text-[var(--text-secondary)]">
          可直接新增單品，也可上傳照片搜尋衣櫃、補到既有單品。
        </p>
      </div>

      {draft && draft.id !== draftId && (
        <div className="ui-surface flex flex-wrap items-center gap-3 px-4 py-3 text-xs">
          <span className="font-medium">有一份暫存入庫草稿</span>
          <button disabled={Boolean(busy)} onClick={() => void resumeDraft(draft)}
            className="ui-accent-btn px-3 py-1.5 font-semibold">繼續草稿</button>
          <button disabled={Boolean(busy)} onClick={() => {
            if (window.confirm('捨棄這份暫存草稿？')) {
              void run('移除中', () => onDiscardDraft(draft.id), '已捨棄草稿。');
            }
          }} className="text-[var(--text-muted)] hover:underline">捨棄草稿</button>
        </div>
      )}

      <input
        ref={singleInput}
        aria-label="上傳衣物照片"
        type="file"
        accept="image/*"
        multiple
        className="hidden"
        onChange={(e) =>
          void pick(e.target, (p) => {
            changePrimaryPhoto([...photos, ...p]);
            setConfirmAppendId(null);
          })
        }
      />
      <input
        ref={batchInput}
        aria-label="批次入庫照片"
        type="file"
        accept="image/*"
        multiple
        className="hidden"
        onChange={(e) =>
          void pick(e.target, (p) =>
            setGroups((prev) => [
              ...prev,
              ...p.map((photo) => ({ id: nextGroup.current++, photos: [photo], name: '', category: null })),
            ])
          )
        }
      />

      <div className={`grid gap-4 sm:gap-5 ${isDesktop && uploadMode === 'single' ? 'grid-cols-[minmax(0,5fr)_minmax(0,7fr)] items-start' : 'grid-cols-1'}`}>
        <section aria-labelledby="intake-photos" className="ui-surface min-w-0 space-y-4 p-4 sm:p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 id="intake-photos" className="text-sm font-semibold">{uploadMode === 'single' ? '衣物照片（選填）' : '批次入庫'}</h2>
            {!link && (
              <button
                type="button"
                disabled={Boolean(busy)}
                onClick={() => {
                  setConfirmAppendId(null);
                  setUploadMode(uploadMode === 'single' ? 'batch' : 'single');
                }}
                className="ui-pill border border-[var(--border-subtle)] px-3 py-1.5 text-xs text-[var(--text-secondary)] hover:border-[var(--accent)] hover:text-[var(--accent)] disabled:opacity-50"
              >
                {uploadMode === 'single' ? '一次多件' : '返回單件上傳'}
              </button>
            )}
          </div>
          {link && !formOpen && (
            <p className="text-xs text-[var(--accent)]">完成後連回搭配的{link.slot.slot}</p>
          )}

          {uploadMode === 'batch' ? (
            <>
              <button
                type="button"
                onClick={() => batchInput.current?.click()}
                disabled={Boolean(busy)}
                className="w-full rounded-lg border border-dashed border-[var(--border-strong)] bg-[var(--bg-canvas)] p-4 text-center text-xs text-[var(--text-secondary)] transition hover:border-[var(--accent)] hover:text-[var(--accent)]"
              >
                <Upload className="mx-auto mb-1.5 h-5 w-5 text-[var(--accent)]" />
                一次選多張，每張先當成一件；同一件的照片可以合併
              </button>
              <div className={`grid gap-2.5 ${isDesktop ? 'grid-cols-2' : 'grid-cols-1'}`}>
                {groups.map((g, i) => (
                  <div
                    key={g.id}
                    className="space-y-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5"
                  >
                    <div className="flex gap-2.5">
                      <div className="flex max-w-[40%] shrink-0 flex-wrap gap-1.5">
                        {g.photos.map((ph, n) => (
                          <div key={ph.previewUrl} className="relative">
                            <button
                              type="button"
                              disabled={Boolean(busy)}
                              aria-label={'將第 ' + (n + 1) + ' 張設為該組主圖'}
                              aria-pressed={n === 0}
                              onClick={() => patchGroup(g.id, { photos: [ph, ...g.photos.filter((p) => p !== ph)] })}
                              className={'block h-12 w-9 overflow-hidden rounded border-2 ' + (n === 0 ? 'border-[var(--accent)]' : 'border-transparent')}
                            >
                              <img src={ph.previewUrl} alt={ph.originalFilename} className="h-full w-full object-cover ui-plinth" />
                            </button>
                            <button
                              type="button"
                              disabled={Boolean(busy)}
                              aria-label={'移除該組第 ' + (n + 1) + ' 張照片'}
                              onClick={() =>
                                setGroups((prev) =>
                                  prev.flatMap((x) => {
                                    if (x.id !== g.id) return [x];
                                    const rest = x.photos.filter((p) => p !== ph);
                                    return rest.length > 0 ? [{ ...x, photos: rest }] : [];
                                  })
                                )
                              }
                              className="absolute -right-1 -top-1 rounded-full bg-black/75 p-0.5 text-white hover:bg-[var(--warn)] disabled:opacity-50"
                            >
                              <X className="h-2.5 w-2.5" />
                            </button>
                          </div>
                        ))}
                      </div>
                      <div className="min-w-0 flex-1 space-y-1.5">
                        <input
                          value={g.name}
                          onChange={(e) => patchGroup(g.id, { name: e.target.value })}
                          placeholder={`名稱（必填，照片偏${nearestColor(g.photos[0].descriptor.dominantHex).name}）`}
                          className={FIELD}
                        />
                        <div className="flex flex-wrap gap-1">
                          {CATEGORIES.map((c) => (
                            <button
                              key={c}
                              onClick={() => patchGroup(g.id, { category: c })}
                              className={`ui-pill px-2 py-0.5 text-[11px] ${
                                g.category === c
                                  ? 'ui-accent-btn'
                                  : 'border border-[var(--border-subtle)] bg-[var(--bg-surface)]'
                              }`}
                            >
                              {c}
                            </button>
                          ))}
                        </div>
                      </div>
                    </div>
                    <BatchMatch photo={g.photos[0]} items={items} value={g.existingItemId}
                      onChange={(existingItemId) => patchGroup(g.id, { existingItemId })} disabled={Boolean(busy)} />
                    <div className="flex flex-wrap items-center gap-3 text-[11px] text-[var(--text-muted)]">
                      <span className="ui-mono">{g.photos.length} 張</span>
                      {i > 0 && (
                        <button
                          className="flex items-center gap-1 hover:text-[var(--accent)]"
                          onClick={() =>
                            setGroups((prev) =>
                              prev
                                .map((x, n) =>
                                  n === i - 1 ? { ...x, photos: [...x.photos, ...g.photos] } : x
                                )
                                .filter((x) => x.id !== g.id)
                            )
                          }
                        >
                          <Merge className="h-3 w-3" /> 併入前一件
                        </button>
                      )}
                      {g.photos.length > 1 && (
                        <button
                          className="flex items-center gap-1 hover:text-[var(--accent)]"
                          onClick={() =>
                            setGroups((prev) =>
                              prev.flatMap((x) =>
                                x.id !== g.id
                                  ? [x]
                                  : x.photos.map((photo, n) =>
                                      n === 0
                                        ? { ...x, photos: [photo] }
                                        : { id: nextGroup.current++, photos: [photo], name: '', category: x.category }
                                    )
                              )
                            )
                          }
                        >
                          <Split className="h-3 w-3" /> 拆開
                        </button>
                      )}
                      <button
                        className="ml-auto flex items-center gap-1 hover:text-[var(--warn)]"
                        onClick={() => setGroups((prev) => prev.filter((x) => x.id !== g.id))}
                      >
                        <Trash2 className="h-3 w-3" /> 移除
                      </button>
                    </div>
                  </div>
                ))}
              </div>
              {groups.length > 0 && (
                <div className="flex flex-wrap items-center justify-end gap-3">
                  {!batchReady && (
                    <span className="text-[11px] text-[var(--text-muted)]">每件都要有名稱和類別</span>
                  )}
                  <button disabled={Boolean(busy)} onClick={() => void saveDraft()}
                    className="ui-pill border border-[var(--border-subtle)] px-4 py-2 text-xs disabled:opacity-50">暫存草稿</button>
                  <button
                    onClick={() => void saveBatch()}
                    disabled={!batchReady || Boolean(busy)}
                    className="ui-accent-btn flex items-center gap-1.5 px-5 py-2.5 text-xs font-semibold disabled:opacity-50"
                  >
                    <Plus className="h-4 w-4" />
                    <span>{groups.length} 件全部入庫</span>
                  </button>
                </div>
              )}
            </>
          ) : (
            <>
              {photos.length > 0 ? (
                <div className="grid max-w-[28.25rem] grid-cols-3 gap-2.5">
                  {photos.map((photo, i) => (
                    <div key={photo.previewUrl} className="relative">
                      <button
                        type="button"
                        disabled={Boolean(busy)}
                        aria-label={`設為主圖 ${photo.originalFilename}`}
                        aria-pressed={i === 0}
                        onClick={() => changePrimaryPhoto([photo, ...photos.filter((entry) => entry !== photo)])}
                        className={`relative block aspect-[3/4] w-full overflow-hidden rounded-lg border ui-plinth ${
                          i === 0 ? 'border-[var(--accent)] ring-1 ring-[var(--accent)]' : 'border-[var(--border-subtle)]'
                        }`}
                      >
                        <img src={photo.previewUrl} alt={photo.originalFilename} className="h-full w-full object-cover" />
                        <span className={`absolute bottom-1.5 left-1.5 rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                          i === 0 ? 'bg-[var(--accent)] text-[var(--accent-contrast)]' : 'bg-black/65 text-white'
                        }`}>{i === 0 ? '比對主圖' : '設為主圖'}</span>
                      </button>
                      <button
                        type="button"
                        disabled={Boolean(busy)}
                        aria-label={`移除照片 ${photo.originalFilename}`}
                        onClick={() => {
                          changePrimaryPhoto(photos.filter((entry) => entry !== photo));
                          setConfirmAppendId(null);
                        }}
                        className="absolute right-1 top-1 rounded bg-black/65 p-1.5 text-white hover:bg-[var(--warn)] disabled:opacity-50"
                      >
                        <Trash2 aria-hidden="true" className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ))}
                  <button
                    type="button"
                    onClick={() => singleInput.current?.click()}
                    disabled={Boolean(busy)}
                    className="flex aspect-[3/4] w-full flex-col items-center justify-center gap-1.5 rounded-lg border border-dashed border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2 text-center text-xs text-[var(--text-secondary)] hover:border-[var(--accent)] hover:text-[var(--accent)] disabled:opacity-50"
                  >
                    <ImagePlus aria-hidden="true" className="h-5 w-5" />
                    加入照片
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => singleInput.current?.click()}
                  disabled={Boolean(busy)}
                  className="flex min-h-40 w-full flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-[var(--border-strong)] bg-[var(--bg-canvas)] px-4 py-5 text-center transition hover:border-[var(--accent)] hover:bg-[var(--accent-soft)] disabled:opacity-50 sm:min-h-48"
                >
                  <span className="grid h-10 w-10 place-items-center rounded-lg bg-[var(--accent-soft)] text-[var(--accent)]">
                    <Camera aria-hidden="true" className="h-5 w-5" />
                  </span>
                  <span className="text-sm font-semibold text-[var(--accent)]">拍照或選照片</span>
                  <span className="text-xs text-[var(--text-secondary)]">同一件可選多張，以主圖搜尋</span>
                </button>
              )}

              {queryPhoto && !formOpen && (
                <div className="space-y-2.5">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                    <button type="button" aria-expanded={cropOpen} disabled={Boolean(busy)} onClick={() => setCropOpen(!cropOpen)}
                      className="text-xs text-[var(--text-secondary)] underline hover:text-[var(--accent)]">
                      {cropOpen ? '收合框選' : '框選單品'}
                    </button>
                    {queryDescriptor && (
                      <button type="button" disabled={Boolean(busy)} onClick={() => {
                        setQueryDescriptor(undefined);
                        setConfirmAppendId(null);
                      }} className="text-xs text-[var(--accent)] underline">改用整張比對</button>
                    )}
                    {similarityEnabled && !queryDescriptor && !similarity.error && items.length > 0 && (
                      <button type="button" disabled={Boolean(busy)} onClick={() => {
                        setPreferLocalMatch(!preferLocalMatch);
                        setConfirmAppendId(null);
                      }} className="text-xs text-[var(--text-secondary)] underline hover:text-[var(--accent)]">
                        {preferLocalMatch ? '切回 Gemini 搜尋' : '改用本機比對'}
                      </button>
                    )}
                  </div>
                  {cropOpen && <PhotoCrop photo={queryPhoto} disabled={Boolean(busy)} onApply={(region) =>
                    void run('更新框選中', async () => {
                      setQueryDescriptor(await describePhotoRegion(queryPhoto, region));
                      setCropOpen(false);
                      setManualQuery('');
                      setConfirmedId(null);
                      setConfirmAppendId(null);
                    }, '已依框選範圍比對。')} />}
                </div>
              )}
            </>
          )}
          {(!formOpen || uploadMode === 'batch') && statusBar}
        </section>

        {uploadMode === 'single' && (
          <section className="ui-surface min-w-0 space-y-4 p-4 sm:p-5" aria-labelledby={formOpen ? 'intake-form' : 'intake-results'}>
            {formOpen ? (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 id="intake-form" ref={formHeading} tabIndex={-1} className="text-sm font-semibold">新增單品資料</h2>
                  <button type="button" onClick={() => setIntakeFormOpen(false)} disabled={Boolean(busy)}
                    className="inline-flex items-center gap-1.5 text-xs text-[var(--accent)] hover:underline disabled:opacity-50">
                    <ArrowLeft aria-hidden="true" className="h-3.5 w-3.5" />
                    {queryPhoto || isManualSearch ? '返回搜尋結果' : '返回'}
                  </button>
                </div>
                {statusBar}
                {link && (
                  <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--accent)]">
                    入庫後連回搭配的{link.slot.slot}
                    <button type="button" className="underline" onClick={() => setLink(undefined)}>取消連結</button>
                  </div>
                )}
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <label className="sm:col-span-2">
                    <span className="mb-1 block text-[11px] font-medium text-[var(--text-muted)]">
                      名稱（必填）
                    </span>
                    <input
                      value={form.name}
                      onChange={(e) => setForm({ ...form, name: e.target.value })}
                      placeholder="例：米色短版外套"
                      className={FIELD}
                    />
                  </label>

                  <div className="sm:col-span-2">
                    <span className="mb-1.5 block text-[11px] font-medium text-[var(--text-muted)]">
                      類別（必填）
                    </span>
                    <div className="flex flex-wrap gap-1.5">
                      {CATEGORIES.map((c) => (
                        <button
                          key={c}
                          type="button"
                          onClick={() => setForm({ ...form, category: c })}
                          className={`ui-pill px-3 py-1 text-xs font-medium transition ${
                            form.category === c
                              ? 'ui-accent-btn'
                              : 'border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)]'
                          }`}
                        >
                          {c}
                        </button>
                      ))}
                    </div>
                  </div>

                  <label>
                    <span className="mb-1 flex items-center gap-1.5 text-[11px] font-medium text-[var(--text-muted)]">
                      顏色{photos[0] && form.color === null && '（依照片建議，可修改）'}
                    </span>
                    <input
                      value={form.color ?? suggestedColor}
                      onChange={(e) => setForm({ ...form, color: e.target.value })}
                      className={FIELD}
                    />
                  </label>
                  {(
                    [
                      { key: 'material', label: '材質', hint: '例：羊毛、防潑水尼龍' },
                      { key: 'fit', label: '版型', hint: '例：寬鬆、短版' },
                      { key: 'size', label: '尺寸', hint: '' },
                      { key: 'brand', label: '品牌', hint: '' },
                      { key: 'collaboration', label: '聯名', hint: '例：McGREGOR COLLECTION' },
                      { key: 'productCode', label: '貨號', hint: '例：479616 或 241-479616(54-31)' },
                      { key: 'location', label: '收納位置', hint: '' },
                    ] as const
                  ).map((f) => (
                    <label key={f.key}>
                      <span className="mb-1 block text-[11px] font-medium text-[var(--text-muted)]">
                        {f.label}
                      </span>
                      <input
                        value={form[f.key] ?? ''}
                        onChange={(e) => setForm({ ...form, [f.key]: e.target.value })}
                        placeholder={f.hint}
                        className={FIELD}
                      />
                    </label>
                  ))}
                  <label>
                    <span className="mb-1 block text-[11px] text-[var(--text-muted)]">可穿狀態</span>
                    <select value={form.wearStatus ?? '可穿'} onChange={(e) => setForm({ ...form, wearStatus: e.target.value as WearStatus })}
                      className={FIELD}>
                      <option>可穿</option><option>清洗中</option><option>收納中</option>
                    </select>
                  </label>
                  <label className="sm:col-span-2">
                    <span className="mb-1 block text-[11px] font-medium text-[var(--text-muted)]">
                      官網連結
                    </span>
                    <input
                      type="url"
                      value={form.officialUrl ?? ''}
                      onChange={(e) => setForm({ ...form, officialUrl: e.target.value })}
                      placeholder="例：https://..."
                      className={FIELD}
                    />
                  </label>
                  <label className="sm:col-span-2">
                    <span className="mb-1 block text-[11px] font-medium text-[var(--text-muted)]">
                      標籤（推薦時會參考，例：防水、久走舒適、可疊穿）
                    </span>
                    <input
                      value={form.tagText}
                      onChange={(e) => setForm({ ...form, tagText: e.target.value })}
                      className={FIELD}
                    />
                  </label>
                </div>

                <div className="flex flex-wrap items-center justify-end gap-3 border-t border-[var(--border-subtle)] pt-4">
                  {!singleReady && (
                    <span className="text-[11px] text-[var(--text-muted)]">名稱和類別為必填</span>
                  )}
                  <button disabled={Boolean(busy) || (!photos.length && !form.name.trim())}
                    onClick={() => void saveDraft()} className="ui-pill border border-[var(--border-subtle)] px-4 py-2 text-xs disabled:opacity-50">
                    暫存草稿
                  </button>
                  <button
                    onClick={() => void saveSingle()}
                    disabled={!singleReady || Boolean(busy)}
                    className="ui-accent-btn flex items-center gap-1.5 px-5 py-2.5 text-xs font-semibold disabled:opacity-50"
                  >
                    <Plus className="h-4 w-4" />
                    <span>確認入庫</span>
                  </button>
                </div>
              </>
            ) : (
              <>
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h2 id="intake-results" ref={resultsHeading} tabIndex={-1} className="text-sm font-semibold">衣櫃搜尋結果</h2>
                    {(!searching || isManualSearch) && (
                      <button type="button" onClick={() => setIntakeFormOpen(true)} disabled={Boolean(busy)}
                        className={`inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold disabled:opacity-50 ${
                          queryPhoto
                            ? 'ui-pill border border-[var(--accent)] text-[var(--accent)] hover:bg-[var(--accent-soft)]'
                            : 'ui-accent-btn'
                        }`}>
                        <Plus aria-hidden="true" className="h-4 w-4" /> 新增單品
                      </button>
                    )}
                  </div>
                  <p role="status" className="flex items-center gap-2 text-xs leading-relaxed text-[var(--text-secondary)]">
                    {searching && !isManualSearch && <Loader2 aria-hidden="true" className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--accent)]" />}
                    {searchStatus}
                  </p>
                </div>
                {similarity.error && (
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[var(--text-secondary)]">
                    <p>Gemini 搜尋失敗，已改用本機比對。</p>
                    <button type="button" onClick={similarity.retry} disabled={Boolean(busy)}
                      className="font-medium text-[var(--accent)] underline disabled:opacity-50">重試 Gemini 搜尋</button>
                  </div>
                )}
                {useLocal && lookup.unread > 0 && (
                  <p className="text-xs text-[var(--warn)]">有 {lookup.unread} 張衣櫃照片讀不到，未列入比對。</p>
                )}
                <div className="flex flex-wrap items-center gap-2">
                  <div className="relative min-w-40 flex-1">
                    <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
                    <input type="search" aria-label="手動搜尋衣櫃" value={manualQuery}
                      onChange={(e) => {
                        setManualQuery(e.target.value);
                        setConfirmAppendId(null);
                      }} placeholder="依名稱、顏色或編號查找" className={FIELD + ' pl-9'} />
                  </div>
                  <button type="button" onClick={onFindManually} className="text-xs text-[var(--accent)] underline">瀏覽衣櫃</button>
                </div>
                {results.map(({ item, distance, reason }) => {
                  const confirmed = confirmedId === item.itemId;
                  const confirmingAppend = confirmAppendId === item.itemId;
                  const pendingAction: PendingItemPhotoAction | undefined = queryPhoto ? {
                    itemId: item.itemId,
                    count: photos.length,
                    label: `確認是同一件，補入這 ${photos.length} 張照片`,
                    onConfirm: () => appendSinglePhotosToItem(item),
                  } : undefined;
                  return (
                    <div
                      key={item.itemId}
                      className={`rounded-xl border p-3 space-y-2.5 transition ${
                        confirmed
                          ? 'border-[var(--ok)] bg-[var(--ok-soft)]/40'
                          : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)]'
                      }`}
                    >
                      <div className="flex items-start gap-3">
                        <button
                          type="button"
                          className="shrink-0 overflow-hidden rounded-md ui-plinth focus:outline-none focus:ring-2 focus:ring-[var(--accent)]"
                          onClick={() => onOpenItem(item, pendingAction)}
                          aria-label={`查看單品「${item.name}」`}
                        >
                          <img
                            src={assetUrl(mainPhoto(item)?.url)}
                            alt={item.name}
                            className="h-16 w-12 object-cover"
                          />
                        </button>
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-[var(--text-muted)]">
                            {distance !== undefined && (
                              <span className="font-semibold text-[var(--accent)]">{matchLabel(distance)}</span>
                            )}
                            <span className="ui-mono">{item.itemId}</span>
                            <span>·</span><span>{item.category}</span>
                            {item.location && <><span>·</span><span>{item.location}</span></>}
                            <span>·</span>
                            <span>{item.wearStatus}</span>
                          </div>
                          <div className="text-sm font-semibold leading-snug text-[var(--text-primary)]">{item.name}</div>
                          {reason && (
                            <p className="rounded-md bg-[var(--bg-surface)] px-2.5 py-1.5 text-[11px] leading-relaxed text-[var(--text-secondary)]">
                              {reason}
                            </p>
                          )}
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 border-t border-[var(--border-subtle)] pt-2.5">
                        {queryPhoto && (
                          <button
                            type="button"
                            disabled={Boolean(busy)}
                            onClick={() => setConfirmAppendId(confirmingAppend ? null : item.itemId)}
                            className="ui-accent-btn inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold disabled:opacity-50"
                          >
                            <ImagePlus className="h-3.5 w-3.5" />
                            <span>補照到此單品</span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => onOpenItem(item, pendingAction)}
                          className="ui-pill inline-flex items-center gap-1.5 border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] hover:border-[var(--accent)] hover:text-[var(--accent)]"
                        >
                          <Eye className="h-3.5 w-3.5" />
                          <span>查看單品</span>
                        </button>
                        {item.wearStatus === '可穿' && (
                          <button
                            type="button"
                            onClick={() => {
                              setConfirmedId(item.itemId);
                              onSelectForToday(item.itemId);
                            }}
                            className="ui-pill border border-[var(--border-subtle)] px-3 py-1.5 text-xs hover:border-[var(--accent)]"
                          >
                            {confirmed ? '已加入今日必穿' : '是這件，今天穿'}
                          </button>
                        )}
                      </div>

                      {confirmingAppend && queryPhoto && (
                        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--warn)]/40 bg-[var(--warn-soft)] px-3 py-2 text-xs">
                          <span className="text-[var(--text-primary)]">
                            確定把這 {photos.length} 張照片補進「{item.name}」？
                          </span>
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              disabled={Boolean(busy)}
                              onClick={() => void appendSinglePhotosToItem(item)}
                              className="ui-accent-btn px-3 py-1 text-xs font-semibold disabled:opacity-50"
                            >
                              確認補照片
                            </button>
                            <button
                              type="button"
                              disabled={Boolean(busy)}
                              onClick={() => setConfirmAppendId(null)}
                              className="ui-pill border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1 text-xs text-[var(--text-secondary)]"
                            >
                              取消
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </>
            )}
          </section>
        )}
      </div>
    </div>
  );
};
