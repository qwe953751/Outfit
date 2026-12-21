import React, { useEffect, useRef, useState } from 'react';
import {
  Camera,
  CheckCircle2,
  CloudUpload,
  Loader2,
  Merge,
  Plus,
  Search,
  Sparkles,
  Split,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type { CategoryType, IntakeDraft, IntakeFields, IntakeLink, WardrobeItem, WearStatus } from '../types';
import { DeviceTier } from './AppShell';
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
  initialTab: 'upload' | 'match';
  items: WardrobeItem[];
  cloudLinked: boolean;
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
  onOpenItem: (item: WardrobeItem) => void;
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
  const photoHex = photos[0].descriptor.dominantHex;
  const color = (form.color ?? nearestColor(photoHex).name).trim();
  return {
    name: form.name.trim(),
    category: form.category!,
    color,
    colorHex: (form.color !== null && hexFromColorName(color)) || photoHex,
    fit: form.fit.trim(),
    brand: form.brand.trim(),
    collaboration: (form.collaboration ?? '').trim(),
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
  const [state, setState] = useState<{ photo?: ProcessedPhoto; matches: Match[]; unread: number }>({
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
      if (active) setState({ photo, matches: matches.slice(0, 5), unread });
    })();
    return () => {
      active = false;
    };
  }, [photo, items]);
  const ready = Boolean(photo) && state.photo === photo;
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
  initialTab,
  items,
  draft,
  startLink,
  cloudLinked,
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
  const [activeTab, setActiveTab] = useState<'upload' | 'match'>(initialTab);
  const [uploadMode, setUploadMode] = useState<'single' | 'batch'>('single');
  const [photos, setPhotos] = useState<ProcessedPhoto[]>([]);
  const [form, setForm] = useState<IntakeFields>(() => startLink ? {
    ...EMPTY_FORM, name: startLink.slot.label, category: SLOT_CATEGORY[startLink.slot.slot],
  } : EMPTY_FORM);
  const [groups, setGroups] = useState<BatchGroup[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [queryPhoto, setQueryPhoto] = useState<ProcessedPhoto | undefined>();
  const [queryDescriptor, setQueryDescriptor] = useState<ProcessedPhoto>();
  const [cropOpen, setCropOpen] = useState(false);
  const [manualQuery, setManualQuery] = useState('');
  const [duplicateSearch, setDuplicateSearch] = useState<{ photo: ProcessedPhoto; value: string }>();
  const [draftId, setDraftId] = useState<string>();
  const [link, setLink] = useState(startLink);
  const [confirmedId, setConfirmedId] = useState<string | null>(null);
  const nextGroup = useRef(1);
  const singleInput = useRef<HTMLInputElement>(null);
  const batchInput = useRef<HTMLInputElement>(null);
  const matchInput = useRef<HTMLInputElement>(null);

  const isMobile = device === 'mobile';
  const isDesktop = device === 'desktop';
  const duplicateQuery = duplicateSearch?.photo === photos[0] ? duplicateSearch?.value ?? '' : '';

  const duplicates = useSimilaritySearch(
    activeTab === 'upload' && uploadMode === 'single' && items.length ? photos[0] : undefined,
    similarityEnabled, similarityApi,
  );
  const lookup = useClosetMatches(queryDescriptor ?? queryPhoto, items);
  const lookupResults: { item: WardrobeItem; distance?: number }[] = manualQuery.trim()
    ? items.filter((i) => itemMatchesQuery(i, manualQuery)).slice(0, 20).map((item) => ({ item }))
    : lookup.matches;
  const similar = duplicates.job?.result?.matches;
  const duplicateResults: { item: WardrobeItem; reason?: string }[] = duplicateQuery.trim()
    ? items.filter((i) => itemMatchesQuery(i, duplicateQuery)).slice(0, MAX_SIMILAR_ITEMS).map((item) => ({ item }))
    : (similar ?? []).flatMap(({ itemId, reason }) => {
      const item = items.find((entry) => entry.itemId === itemId);
      return item ? [{ item, reason }] : [];
    }).slice(0, MAX_SIMILAR_ITEMS);
  let duplicateStatus = '等待 Gemini 搜尋衣櫃…';
  if (duplicateQuery.trim()) duplicateStatus = duplicateResults.length ? '手動查找結果' : '找不到符合的單品';
  else if (!items.length) duplicateStatus = '衣櫃還沒有單品';
  else if (!similarityEnabled) duplicateStatus = cloudLinked ? 'Gemini 搜尋目前無法使用' : '登入並綁定 Google 雲端後可用 Gemini 搜尋';
  else if (duplicates.error) duplicateStatus = duplicates.error;
  else if (similar) duplicateStatus = duplicateResults.length
    ? 'Gemini 找到相似單品，是同一件嗎？'
    : similar.length ? '搜尋到的單品尚未出現在這台衣櫃，請同步後再試' : 'Gemini 在已同步的衣櫃裡找不到相似單品';
  else if (duplicates.job?.state === 'working') duplicateStatus = 'Gemini 正在比對衣櫃…';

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

  const singleReady = photos.length > 0 && Boolean(form.name.trim()) && form.category !== null;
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
      setPhotos(entries[0].photos);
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
    setActiveTab('upload');
  }, '已載入暫存草稿。');

  const saveSingle = async () => {
    const ok = await run(
      '入庫中',
      () => onAddItems([toDraft(form, photos)], draft?.mode === 'single' ? draftId : undefined, link),
      `「${form.name.trim()}」已入庫，照片已存在這台裝置。`
    );
    if (ok) {
      setPhotos([]);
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
    <div className="space-y-5">
      {/* Header + Mode Tabs */}
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[var(--border-subtle)] pb-4">
        <div>
          <h1
            className={`ui-display font-semibold tracking-tight ${
              isMobile ? 'text-2xl' : 'text-3xl lg:text-4xl'
            }`}
          >
            單品入庫與拍照找衣
          </h1>
          <p className="mt-1 text-xs text-[var(--text-secondary)]">
            {cloudLinked
              ? '入庫後，原圖在同步時存進你連結的 Google 雲端硬碟；還沒連結雲端硬碟前，原圖先留在這台。'
              : '照片只在這台裝置處理與保存，不會上傳。'}
          </p>
        </div>

        <div className="ui-pill flex items-center gap-1 border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1">
          {(
            [
              { id: 'upload', label: '新增單品', Icon: CloudUpload },
              { id: 'match', label: '拍照找衣服', Icon: Camera },
            ] as const
          ).map(({ id, label, Icon }) => (
            <button
              key={id}
              onClick={() => {
                setActiveTab(id);
                setNotice(null);
              }}
              className={`ui-pill flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold transition ${
                activeTab === id
                  ? 'ui-accent-btn'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              <span>{label}</span>
            </button>
          ))}
        </div>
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
        aria-label="單件入庫照片"
        type="file"
        accept="image/*"
        multiple
        className="hidden"
        onChange={(e) => void pick(e.target, (p) => setPhotos((prev) => [...prev, ...p]))}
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
      <input
        ref={matchInput}
        aria-label="找衣照片"
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(e) =>
          void pick(e.target, (p) => {
            setQueryPhoto(p[0]);
            setQueryDescriptor(undefined);
            setManualQuery('');
            setCropOpen(false);
            setConfirmedId(null);
          })
        }
      />

      {/* TAB 1: ITEM INTAKE */}
      {activeTab === 'upload' && (
        <div
          className={`grid gap-5 ${
            isDesktop && uploadMode === 'single' ? 'grid-cols-12 items-start' : 'grid-cols-1'
          }`}
        >
          <div
            className={`ui-surface p-4 sm:p-5 space-y-4 ${
              isDesktop && uploadMode === 'single' ? 'col-span-5' : ''
            }`}
          >
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold">1. 照片</h2>
              <div className="ui-pill flex gap-1 bg-[var(--bg-subtle)] p-0.5 text-[11px]">
                {(
                  [
                    { id: 'single', label: '單件多照' },
                    { id: 'batch', label: '一次多件' },
                  ] as const
                ).map((m) => (
                  <button
                    key={m.id}
                    onClick={() => setUploadMode(m.id)}
                    disabled={Boolean(busy) || Boolean(link && m.id === 'batch')}
                    className={`ui-pill px-2.5 py-1 font-medium ${
                      uploadMode === m.id
                        ? 'bg-[var(--bg-surface)] text-[var(--accent)] shadow-xs'
                        : 'text-[var(--text-muted)]'
                    }`}
                  >
                    {m.label}
                  </button>
                ))}
              </div>
            </div>

            {uploadMode === 'single' ? (
              <>
                <div className="grid grid-cols-3 gap-2.5">
                  {photos.map((ph, i) => (
                    <div
                      key={ph.previewUrl}
                      onClick={() => setPhotos((prev) => [ph, ...prev.filter((x) => x !== ph)])}
                      className={`relative cursor-pointer overflow-hidden rounded-lg border ui-plinth ${
                        i === 0
                          ? 'border-[var(--accent)] ring-2 ring-[var(--accent)]'
                          : 'border-[var(--border-subtle)]'
                      }`}
                    >
                      <img
                        src={ph.previewUrl}
                        alt={ph.originalFilename}
                        className="aspect-[3/4] w-full object-cover"
                      />
                      <span
                        className={`absolute left-1.5 top-1.5 rounded px-1.5 py-0.5 text-[9px] font-semibold ${
                          i === 0
                            ? 'bg-[var(--accent)] text-[var(--accent-contrast)]'
                            : 'bg-black/65 text-white'
                        }`}
                      >
                        {i === 0 ? '主圖' : '點設主圖'}
                      </span>
                      <button
                        type="button"
                        disabled={Boolean(busy)}
                        aria-label="移除此照"
                        onClick={(e) => {
                          e.stopPropagation();
                          setPhotos((prev) => prev.filter((x) => x !== ph));
                        }}
                        className="absolute right-1 top-1 rounded bg-black/65 p-1 text-white hover:bg-[var(--warn)] disabled:opacity-50"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                  ))}
                  <button
                    type="button"
                    onClick={() => singleInput.current?.click()}
                    disabled={Boolean(busy)}
                    className="flex aspect-[3/4] flex-col items-center justify-center rounded-lg border border-dashed border-[var(--border-strong)] bg-[var(--bg-canvas)] p-2 text-center text-xs text-[var(--text-muted)] transition hover:border-[var(--accent)] hover:text-[var(--accent)]"
                  >
                    <Upload className="mb-1.5 h-5 w-5" />
                    <span>拍照或選照片</span>
                    <span className="mt-0.5 text-[10px] opacity-75">可多選</span>
                  </button>
                </div>
                {similarityEnabled && items.length > 0 && (
                  <p className="text-[11px] text-[var(--text-muted)]">主圖預覽會交給 Gemini 搜尋已同步的衣櫃。</p>
                )}

                {/* 先辨認，再決定是否新增 */}
                {photos.length > 0 && (
                  <div className="border-t border-[var(--border-subtle)] pt-4 space-y-2.5">
                    <div role="status" className="flex items-center gap-1.5 text-xs font-semibold text-[var(--warn)]">
                      <Sparkles aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
                      {duplicateStatus}
                    </div>
                    {duplicates.error && !duplicateQuery.trim() && (
                      <button type="button" onClick={duplicates.retry} className="text-xs font-semibold text-[var(--accent)]">
                        重試 Gemini 搜尋
                      </button>
                    )}
                    <input type="search" aria-label="手動查找相同單品" value={duplicateQuery}
                      onChange={(e) => setDuplicateSearch({ photo: photos[0], value: e.target.value })}
                      placeholder="依名稱或編號手動查找" className={FIELD} />
                    {duplicateResults.map(({ item, reason }) => (
                      <div
                        key={item.itemId}
                        className="flex items-center justify-between gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2"
                      >
                        <button
                          onClick={() => onOpenItem(item)}
                          className="flex min-w-0 items-center gap-2.5 text-left"
                        >
                          <img
                            src={assetUrl(mainPhoto(item)?.url)}
                            alt={item.name}
                            className="h-11 w-9 shrink-0 rounded object-cover ui-plinth"
                          />
                          <div className="min-w-0">
                            <div className="text-[10px] text-[var(--text-muted)]">
                              {item.itemId}{reason && ' · ' + reason}
                            </div>
                            <div className="truncate text-xs font-medium">{item.name}</div>
                          </div>
                        </button>
                        <button
                          disabled={Boolean(busy)}
                          onClick={async () => {
                            const ok = await run(
                              '補照片中',
                              () => onAddPhotos(item.itemId, photos, draft?.mode === 'single' ? draftId : undefined, link),
                              `照片已補到「${item.name}」，沒有新增單品。`
                            );
                            if (ok) {
                              setPhotos([]);
                              setDraftId(undefined);
                              setLink(undefined);
                            }
                          }}
                          className="ui-pill shrink-0 border border-[var(--accent)] px-2.5 py-1 text-[11px] font-semibold text-[var(--accent)] hover:bg-[var(--accent-soft)] disabled:opacity-50"
                        >
                          同一件，補照片
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </>
            ) : (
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
                {statusBar}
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
            )}
          </div>

          {uploadMode === 'single' && (
            <div className={`ui-surface p-4 sm:p-5 space-y-4 ${isDesktop ? 'col-span-7' : ''}`}>
              <h2 className="text-sm font-semibold">2. 單品資料</h2>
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

              {statusBar}
              <div className="flex flex-wrap items-center justify-end gap-3 border-t border-[var(--border-subtle)] pt-4">
                {!singleReady && (
                  <span className="text-[11px] text-[var(--text-muted)]">需要照片、名稱和類別</span>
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
            </div>
          )}
        </div>
      )}

      {/* TAB 2: PHOTO MATCH */}
      {activeTab === 'match' && (
        <div className={`grid gap-5 ${isDesktop ? 'grid-cols-12 items-start' : 'grid-cols-1'}`}>
          <div className={`ui-surface p-4 sm:p-5 space-y-4 ${isDesktop ? 'col-span-5' : ''}`}>
            <div>
              <h2 className="text-sm font-semibold">拍下想找的衣服</h2>
              <p className="mt-1 text-xs text-[var(--text-secondary)]">
                用顏色與輪廓比對你的衣櫃。單件、背景乾淨的照片最準；是不是同一件由你確認。
              </p>
            </div>
            <button
              type="button"
              onClick={() => matchInput.current?.click()}
              disabled={Boolean(busy)}
              className="w-full overflow-hidden rounded-lg border border-dashed border-[var(--border-strong)] bg-[var(--bg-canvas)] p-4 text-center text-xs text-[var(--text-secondary)] transition hover:border-[var(--accent)] hover:text-[var(--accent)]"
            >
              {queryPhoto ? (
                <>
                  <img
                    src={queryPhoto.previewUrl}
                    alt="要找的衣服"
                    className="mx-auto mb-2 max-h-72 rounded object-contain"
                  />
                  換一張
                </>
              ) : (
                <>
                  <Camera className="mx-auto mb-1.5 h-5 w-5 text-[var(--accent)]" />
                  拍照或選照片
                </>
              )}
            </button>
            {queryPhoto && (
              <div className="space-y-2">
                <button disabled={Boolean(busy)} onClick={() => setCropOpen((v) => !v)}
                  className="ui-pill border border-[var(--border-subtle)] px-3 py-1.5 text-xs">
                  {cropOpen ? '收合框選' : '框選照片中的單品'}
                </button>
                {queryDescriptor && <button disabled={Boolean(busy)} onClick={() => {
                  setQueryDescriptor(undefined);
                  setConfirmedId(null);
                }} className="ml-2 text-xs text-[var(--accent)] underline">改用整張比對</button>}
                {cropOpen && <PhotoCrop photo={queryPhoto} disabled={Boolean(busy)} onApply={(region) =>
                  void run('更新框選中', async () => {
                    setQueryDescriptor(await describePhotoRegion(queryPhoto, region));
                    setManualQuery('');
                    setConfirmedId(null);
                  }, '已依框選範圍比對。')} />}
              </div>
            )}
            {statusBar}
          </div>

          <div className={`ui-surface p-4 sm:p-5 space-y-4 ${isDesktop ? 'col-span-7' : ''}`}>
            <h2 className="text-sm font-semibold">
              {manualQuery.trim() ? `手動查找 · ${lookupResults.length} 件` : lookup.busy
                ? '比對中…'
                : queryPhoto
                  ? `找到 ${lookup.matches.length} 件可能的單品`
                  : '比對結果'}
            </h2>
            <div className="flex flex-wrap gap-2">
              <input type="search" aria-label="手動搜尋衣櫃" value={manualQuery}
                onChange={(e) => setManualQuery(e.target.value)} placeholder="依名稱、顏色或編號查找" className={FIELD + ' flex-1'} />
              <button onClick={onFindManually} className="text-xs text-[var(--accent)] underline">瀏覽我的衣櫃</button>
            </div>
            {lookup.unread > 0 && (
              <p className="text-[11px] text-[var(--warn)]">有 {lookup.unread} 張衣櫃照片讀不到，沒有列入比對。</p>
            )}

            {!queryPhoto && (
              <p className="text-xs text-[var(--text-muted)]">選一張照片後，最像的最多 5 件會列在這裡。</p>
            )}

            {lookupResults.map(({ item, distance }) => {
              const confirmed = confirmedId === item.itemId;
              return (
                <div
                  key={item.itemId}
                  className={`flex flex-wrap items-center justify-between gap-3 rounded-xl border p-3 transition ${
                    confirmed
                      ? 'border-[var(--ok)] bg-[var(--ok-soft)]/40'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)]'
                  }`}
                >
                  <button
                    className="flex items-center gap-3 text-left"
                    onClick={() => onOpenItem(item)}
                  >
                    <img
                      src={assetUrl(mainPhoto(item)?.url)}
                      alt={item.name}
                      className="h-16 w-12 rounded object-cover ui-plinth"
                    />
                    <div>
                      {distance !== undefined && <div className="text-[10px] text-[var(--accent)]">{matchLabel(distance)}</div>}
                      <div className="text-sm font-semibold">{item.name}</div>
                      <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                        {[item.itemId, item.location, item.wearStatus].filter(Boolean).join(' · ')}
                      </div>
                    </div>
                  </button>
                  <div className="flex items-center gap-2">
                    {item.wearStatus === '可穿' && (
                      <button
                        onClick={() => {
                          setConfirmedId(item.itemId);
                          onSelectForToday(item.itemId);
                        }}
                        className="ui-accent-btn px-3 py-1.5 text-xs font-semibold"
                      >
                        {confirmed ? '已加入今日搭配' : '是這件，今天穿'}
                      </button>
                    )}
                    {queryPhoto && <button
                      disabled={Boolean(busy)}
                      onClick={() =>
                        void run(
                          '補照片中',
                          () => onAddPhotos(item.itemId, [queryPhoto!]),
                          `照片已補到「${item.name}」。`
                        )
                      }
                      className="ui-pill border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs text-[var(--text-secondary)] hover:border-[var(--border-strong)] disabled:opacity-50"
                    >
                      補這張照
                    </button>}
                  </div>
                </div>
              );
            })}

            {queryPhoto && !lookup.busy && (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-dashed border-[var(--border-strong)] p-3 text-xs">
                <span className="flex items-center gap-2 text-[var(--text-secondary)]">
                  <Search className="h-4 w-4" />
                  {lookup.matches.length > 0 ? '都不是？' : '衣櫃裡找不到相似的單品。'}
                </span>
                <button
                  onClick={() => {
                    setPhotos([queryPhoto]);
                    setForm(EMPTY_FORM);
                    setLink(undefined);
                    setUploadMode('single');
                    setNotice(null);
                    setActiveTab('upload');
                  }}
                  className="ui-accent-btn inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>用這張新增單品</span>
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
