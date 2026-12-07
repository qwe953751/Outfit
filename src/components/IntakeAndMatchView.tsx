import React, { useRef, useState } from 'react';
import {
  AlertTriangle,
  Camera,
  Check,
  CheckCircle2,
  CloudUpload,
  FolderOpen,
  Layers,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Table2,
  Trash2,
  Upload,
} from 'lucide-react';
import { CategoryType, PhotoRecord, WardrobeItem } from '../types';
import { DeviceTier } from './AppShell';
import { assetUrl, processUploadedImage } from '../utils/assets';

interface IntakeAndMatchViewProps {
  device: DeviceTier;
  initialTab: 'upload' | 'match';
  items: WardrobeItem[];
  onAddNewItem: (item: WardrobeItem) => void;
  onAddPhotoToExisting: (itemId: string) => void;
  onSelectForToday: (itemId: string) => void;
  onOpenItem: (item: WardrobeItem) => void;
}

const CATEGORIES: CategoryType[] = ['外套', '上衣', '褲裙', '洋裝', '鞋', '包', '配件'];

export const IntakeAndMatchView: React.FC<IntakeAndMatchViewProps> = ({
  device,
  initialTab,
  items,
  onAddNewItem,
  onAddPhotoToExisting,
  onSelectForToday,
  onOpenItem,
}) => {
  const [activeTab, setActiveTab] = useState<'upload' | 'match'>(initialTab);
  const [uploadMode, setUploadMode] = useState<'single' | 'batch'>('single');
  const [name, setName] = useState('炭灰羊毛結構短版西裝外套');
  const [category, setCategory] = useState<CategoryType>('外套');
  const [color, setColor] = useState('暖沙米');
  const [brand, setBrand] = useState('AURALEE');
  const [size, setSize] = useState('L');
  const [location, setLocation] = useState('主衣櫃左區');
  const [simulateTimeout, setSimulateTimeout] = useState(false);

  // Real uploaded photos for F02 single-item intake
  const [draftPhotos, setDraftPhotos] = useState<
    { label: string; tag: '主圖' | '細節'; file: string; mimeType: string; url: string }[]
  >([
    {
      label: '正面主圖',
      tag: '主圖',
      file: 'IMG_5012.HEIC',
      mimeType: 'image/heic',
      url: assetUrl('images/beige-jacket.jpg'),
    },
    {
      label: '領口細節',
      tag: '細節',
      file: 'IMG_5013.HEIC',
      mimeType: 'image/heic',
      url: assetUrl('images/beige-jacket.jpg'),
    },
  ]);
  const [mainPhotoIndex, setMainPhotoIndex] = useState(0);
  const uploadInputRef = useRef<HTMLInputElement>(null);
  const matchInputRef = useRef<HTMLInputElement>(null);

  // Sync state machine (F06)
  const [syncStage, setSyncStage] = useState<
    'idle' | 'queued' | 'drive' | 'sheets' | 'retry_needed' | 'verified'
  >('idle');
  const [syncMessage, setSyncMessage] = useState('');
  const [pendingItemId, setPendingItemId] = useState('ITM-0012');

  // Photo match state (R04)
  const [matchSample, setMatchSample] = useState<'jacket' | 'trousers' | 'new_item' | 'custom'>('jacket');
  const [customMatchPhoto, setCustomMatchPhoto] = useState<string | null>(null);
  const [matchConfirmedId, setMatchConfirmedId] = useState<string | null>(null);

  const handleUploadFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const added: { label: string; tag: '主圖' | '細節'; file: string; mimeType: string; url: string }[] = [];
    for (const file of Array.from(files)) {
      try {
        const processed = await processUploadedImage(file);
        added.push({
          label: file.name.replace(/\.[^.]+$/, ''),
          tag: '細節',
          file: processed.originalFilename,
          mimeType: processed.mimeType,
          url: processed.dataUrl,
        });
      } catch {
        // skip unreadable file
      }
    }
    if (added.length > 0) {
      setDraftPhotos((prev) => {
        const isStillDemo = prev.length === 2 && prev[0].file === 'IMG_5012.HEIC';
        const next = isStillDemo ? added : [...prev, ...added];
        if (isStillDemo) setMainPhotoIndex(0);
        return next;
      });
    }
  };

  const handleMatchFile = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    try {
      const processed = await processUploadedImage(files[0]);
      setCustomMatchPhoto(processed.dataUrl);
      setMatchSample('custom');
      setMatchConfirmedId(null);
    } catch {
      // ignore
    }
  };

  const isMobile = device === 'mobile';
  const isDesktop = device === 'desktop';

  const duplicateCandidates = items.filter((i) => i.category === '外套').slice(0, 3);

  const matchCandidates =
    matchSample === 'jacket' || matchSample === 'custom'
      ? [
          { item: items[0], score: '候選 #1 · 領型與米色斜紋最接近' },
          { item: items[1], score: '候選 #2 · 同屬結構外套輪廓' },
          { item: items[3], score: '候選 #3 · 顏色明度相近' },
        ].filter((x) => x.item)
      : matchSample === 'trousers'
        ? [
            { item: items[5], score: '候選 #1 · 深灰雙打褶垂墜最接近' },
            { item: items[6], score: '候選 #2 · 同為直筒長褲剪裁' },
          ].filter((x) => x.item)
        : [];

  const runSyncFlow = (isRetry = false) => {
    const targetId = isRetry ? pendingItemId : `ITM-00${items.length + 1}`;
    setPendingItemId(targetId);

    if (isRetry) {
      setSyncStage('sheets');
      setSyncMessage(`沿用原檔案 ID（Drive-NEW-01）與編號 ${targetId}，只補寫 Sheets 避免重複建檔...`);
      setTimeout(() => {
        finishSync(targetId);
      }, 900);
      return;
    }

    setSyncStage('queued');
    setSyncMessage(`1/4 建立任務並保留穩定編號 ${targetId}與照片編號 PH-00${items.length + 20}`);
    setTimeout(() => {
      setSyncStage('drive');
      setSyncMessage('2/4 上傳原圖（HEIC 原檔保留）至私人 Drive「單品原圖／」...');
      setTimeout(() => {
        setSyncStage('sheets');
        setSyncMessage('3/4 原檔已驗證可讀，正在批次寫入 Sheets（Items ＋ Photos）...');
        setTimeout(() => {
          if (simulateTimeout) {
            setSyncStage('retry_needed');
            setSyncMessage(
              'Sheets 寫入逾時：Drive 原圖已安全保存（Drive-NEW-01），項目保留為「待同步」。按下重試將沿用同一編號只補寫表格。'
            );
          } else {
            finishSync(targetId);
          }
        }, 700);
      }, 650);
    }, 550);
  };

  const finishSync = (targetId: string) => {
    setSyncStage('verified');
    setSyncMessage(`4/4 核對完成！${targetId} 已發布至「我的衣櫃」，並保存於本機 IndexedDB。`);
    const orderedPhotos = [
      ...(draftPhotos[mainPhotoIndex] ? [draftPhotos[mainPhotoIndex]] : []),
      ...draftPhotos.filter((_, idx) => idx !== mainPhotoIndex),
    ];
    const photos: PhotoRecord[] = (orderedPhotos.length > 0 ? orderedPhotos : [
      {
        label: '主圖',
        tag: '主圖' as const,
        file: 'IMG_NEW_01.JPG',
        mimeType: 'image/jpeg',
        url: assetUrl('images/beige-jacket.jpg'),
      },
    ]).map((ph, idx) => ({
      photoId: `PH-${Date.now().toString().slice(-4)}-${idx + 1}`,
      entityType: 'item',
      entityId: targetId,
      url: ph.url,
      originalFilename: ph.file,
      mimeType: ph.mimeType,
      driveFileId: `Drive-NEW-${Date.now().toString().slice(-3)}-${idx + 1}`,
      role: idx === 0 ? '主圖' : '細節',
    }));

    const newItem: WardrobeItem = {
      itemId: targetId,
      name: name || '新入庫單品',
      category,
      color,
      colorHex: '#CBBBA4',
      fit: '微寬版',
      brand: brand || '自訂品牌',
      size: size || 'M',
      material: '棉質混紡',
      location: location || '主衣櫃',
      ownershipStatus: '已擁有',
      wearStatus: '可穿',
      mainPhotoId: photos[0].photoId,
      photos,
      tags: ['新入庫', '已核對'],
      wearCount: 0,
    };
    onAddNewItem(newItem);
  };

  return (
    <div className="space-y-5">
      {/* Header + Mode Tabs */}
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[var(--border-subtle)] pb-4">
        <div>
          <div className="ui-mono mb-1 text-[10px] tracking-[0.2em] uppercase text-[var(--text-muted)]">
            F02 INTAKE & R04 VISUAL CLOSET LOOKUP
          </div>
          <h1
            className={`ui-display font-semibold tracking-tight ${
              isMobile ? 'text-2xl' : 'text-3xl lg:text-4xl'
            }`}
          >
            單品入庫與拍照找衣
          </h1>
          <p className="mt-1 text-xs text-[var(--text-secondary)]">
            原圖直存私人 Google Drive、資料寫入原生 Sheets；拍照找衣只查本人衣櫃並由你確認。
          </p>
        </div>

        <div className="ui-pill flex items-center gap-1 border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1">
          <button
            onClick={() => setActiveTab('upload')}
            className={`ui-pill flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold transition ${
              activeTab === 'upload'
                ? 'ui-accent-btn'
                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            }`}
          >
            <CloudUpload className="h-3.5 w-3.5" />
            <span>新增單品入庫 (F02)</span>
          </button>
          <button
            onClick={() => setActiveTab('match')}
            className={`ui-pill flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold transition ${
              activeTab === 'match'
                ? 'ui-accent-btn'
                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            }`}
          >
            <Camera className="h-3.5 w-3.5" />
            <span>拍照找衣服 (R04)</span>
          </button>
        </div>
      </div>

      {/* TAB 1: ITEM INTAKE (F02 + F06) */}
      {activeTab === 'upload' && (
        <div className={`grid gap-5 ${isDesktop ? 'grid-cols-12 items-start' : 'grid-cols-1'}`}>
          {/* Left: Photo Upload + Single/Batch Mode */}
          <div className={`ui-surface p-4 sm:p-5 space-y-4 ${isDesktop ? 'col-span-5' : ''}`}>
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold">1. 上傳照片與分組</h2>
              <div className="ui-pill flex gap-1 bg-[var(--bg-subtle)] p-0.5 text-[11px]">
                <button
                  onClick={() => setUploadMode('single')}
                  className={`ui-pill px-2.5 py-1 font-medium ${
                    uploadMode === 'single'
                      ? 'bg-[var(--bg-surface)] text-[var(--accent)] shadow-xs'
                      : 'text-[var(--text-muted)]'
                  }`}
                >
                  單件多照
                </button>
                <button
                  onClick={() => setUploadMode('batch')}
                  className={`ui-pill px-2.5 py-1 font-medium ${
                    uploadMode === 'batch'
                      ? 'bg-[var(--bg-surface)] text-[var(--accent)] shadow-xs'
                      : 'text-[var(--text-muted)]'
                  }`}
                >
                  批次多件（40 張）
                </button>
              </div>
            </div>

            {uploadMode === 'single' ? (
              <div className="space-y-3">
                <input
                  ref={uploadInputRef}
                  type="file"
                  accept="image/*"
                  multiple
                  className="hidden"
                  onChange={(e) => handleUploadFiles(e.target.files)}
                />
                <div className="grid grid-cols-3 gap-2.5">
                  {draftPhotos.map((ph, i) => (
                    <div
                      key={`${ph.file}-${i}`}
                      onClick={() => setMainPhotoIndex(i)}
                      className={`group relative cursor-pointer overflow-hidden rounded-lg border ui-plinth ${
                        i === mainPhotoIndex
                          ? 'border-[var(--accent)] ring-2 ring-[var(--accent)]'
                          : 'border-[var(--border-subtle)]'
                      }`}
                    >
                      <img src={ph.url} alt={ph.label} className="aspect-[3/4] w-full object-cover" />
                      <span
                        className={`absolute left-1.5 top-1.5 rounded px-1.5 py-0.5 text-[9px] font-semibold ${
                          i === mainPhotoIndex
                            ? 'bg-[var(--accent)] text-[var(--accent-contrast)]'
                            : 'bg-black/65 text-white'
                        }`}
                      >
                        {i === mainPhotoIndex ? '主圖' : '點設主圖'}
                      </span>
                      {draftPhotos.length > 1 && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setDraftPhotos((prev) => prev.filter((_, idx) => idx !== i));
                            if (mainPhotoIndex >= i && mainPhotoIndex > 0) {
                              setMainPhotoIndex((m) => m - 1);
                            }
                          }}
                          className="absolute right-1 top-1 rounded bg-black/65 p-1 text-white opacity-0 transition group-hover:opacity-100"
                          title="移除此照"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      )}
                      <div className="bg-black/65 px-1.5 py-1 ui-mono text-[9px] text-white truncate">
                        {ph.file}
                      </div>
                    </div>
                  ))}
                  <button
                    type="button"
                    onClick={() => uploadInputRef.current?.click()}
                    className="flex aspect-[3/4] flex-col items-center justify-center rounded-lg border border-dashed border-[var(--border-strong)] bg-[var(--bg-canvas)] p-2 text-center text-xs text-[var(--text-muted)] transition hover:border-[var(--accent)] hover:text-[var(--accent)]"
                  >
                    <Upload className="mb-1.5 h-5 w-5" />
                    <span>拍照／選取原檔</span>
                    <span className="mt-0.5 text-[10px] opacity-75">可多選上傳</span>
                  </button>
                </div>
                <div className="rounded-lg bg-[var(--bg-canvas)] p-2.5 text-[11px] text-[var(--text-secondary)]">
                  點選照片即可設為主圖；上傳後自動保存至本機 IndexedDB，正式串接 Drive 後同步原檔至「單品原圖／」。
                </div>
              </div>
            ) : (
              <div className="space-y-2.5">
                <div className="rounded-lg border border-[var(--accent)]/30 bg-[var(--accent-soft)]/50 p-3 text-xs">
                  <div className="flex items-center gap-1.5 font-semibold text-[var(--accent)]">
                    <Layers className="h-4 w-4" />
                    <span>批次分組草稿（模擬 3 組待確認）</span>
                  </div>
                  <p className="mt-1 text-[11px] text-[var(--text-secondary)]">
                    可自由拆分或合併照片，每組將分配獨立單品編號；批次失敗可逐項重試。
                  </p>
                </div>
                {[
                  { group: '群組 A · 2 張', title: '米色外套（正面＋洗標）', status: '待確認', img: assetUrl('images/beige-jacket.jpg') },
                  { group: '群組 B · 1 張', title: '深灰寬長褲', status: '待確認', img: assetUrl('images/charcoal-trousers.jpg') },
                  { group: '群組 C · 2 張', title: '焦糖棕斜背包', status: '可合併／拆分', img: assetUrl('images/caramel-bag.jpg') },
                ].map((g) => (
                  <div
                    key={g.group}
                    className="flex items-center justify-between gap-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5"
                  >
                    <div className="flex items-center gap-2.5">
                      <img src={g.img} alt={g.title} className="h-11 w-9 rounded object-cover ui-plinth" />
                      <div>
                        <div className="ui-mono text-[10px] text-[var(--text-muted)]">{g.group}</div>
                        <div className="text-xs font-medium">{g.title}</div>
                      </div>
                    </div>
                    <span className="ui-pill ui-accent-soft px-2 py-0.5 text-[10px] font-semibold">
                      {g.status}
                    </span>
                  </div>
                ))}
              </div>
            )}

            {/* Duplicate Detection BEFORE Adding (F02 Step 3-4) */}
            <div className="border-t border-[var(--border-subtle)] pt-4 space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="flex items-center gap-1.5 text-xs font-semibold text-[var(--warn)]">
                  <Sparkles className="h-3.5 w-3.5" />
                  先辨認，再決定是否新增（僅比對本人衣櫃）
                </span>
              </div>
              <p className="text-[11px] text-[var(--text-secondary)]">
                系統找到你衣櫃中可能相同的單品。若為同一件，請直接補照沿用原編號，不會重複建檔。
              </p>
              <div className="space-y-2">
                {duplicateCandidates.map((cand) => (
                  <div
                    key={cand.itemId}
                    className="flex items-center justify-between gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <img
                        src={cand.photos[0]?.url}
                        alt={cand.name}
                        className="h-11 w-9 shrink-0 rounded object-cover ui-plinth"
                      />
                      <div className="min-w-0">
                        <div className="ui-mono text-[10px] text-[var(--text-muted)]">
                          {cand.itemId} · {cand.photos.length} 張原圖
                        </div>
                        <div className="truncate text-xs font-medium">{cand.name}</div>
                      </div>
                    </div>
                    <button
                      onClick={() => {
                        onAddPhotoToExisting(cand.itemId);
                        setSyncStage('verified');
                        setSyncMessage(
                          `已沿用原單品編號 ${cand.itemId}，將新照片補進 Drive「單品原圖」與 Photos 分頁！`
                        );
                      }}
                      className="ui-pill shrink-0 border border-[var(--accent)] px-2.5 py-1 text-[11px] font-semibold text-[var(--accent)] hover:bg-[var(--accent-soft)]"
                    >
                      是同一件，補照片
                    </button>
                  </div>
                ))}
              </div>
            </div>
          </div>

          {/* Right: Metadata Form + F06 Auto-Sync Pipeline */}
          <div className={`space-y-4 ${isDesktop ? 'col-span-7' : ''}`}>
            <div className="ui-surface p-4 sm:p-5 space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold">2. AI 建議欄位確認（新建單品）</h2>
                <span className="ui-mono ui-accent-soft px-2 py-0.5 text-[10px]">
                  預設：已擁有／可穿
                </span>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="sm:col-span-2">
                  <label className="mb-1 block text-[11px] font-medium text-[var(--text-muted)]">
                    單品名稱（必填）
                  </label>
                  <input
                    type="text"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    className="ui-pill w-full border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-xs text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                  />
                </div>

                <div className="sm:col-span-2">
                  <label className="mb-1.5 block text-[11px] font-medium text-[var(--text-muted)]">
                    類別（必填）
                  </label>
                  <div className="flex flex-wrap gap-1.5">
                    {CATEGORIES.map((c) => (
                      <button
                        key={c}
                        type="button"
                        onClick={() => setCategory(c)}
                        className={`ui-pill px-3 py-1 text-xs font-medium transition ${
                          category === c
                            ? 'ui-accent-btn'
                            : 'border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)]'
                        }`}
                      >
                        {c}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <label className="mb-1 block text-[11px] font-medium text-[var(--text-muted)]">
                    顏色
                  </label>
                  <input
                    type="text"
                    value={color}
                    onChange={(e) => setColor(e.target.value)}
                    className="ui-pill w-full border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-xs"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-[var(--text-muted)]">
                    品牌（選填）
                  </label>
                  <input
                    type="text"
                    value={brand}
                    onChange={(e) => setBrand(e.target.value)}
                    className="ui-pill w-full border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-xs"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-[var(--text-muted)]">
                    尺寸（選填）
                  </label>
                  <input
                    type="text"
                    value={size}
                    onChange={(e) => setSize(e.target.value)}
                    className="ui-pill w-full border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-xs"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-[var(--text-muted)]">
                    衣櫃收納位置（選填）
                  </label>
                  <input
                    type="text"
                    value={location}
                    onChange={(e) => setLocation(e.target.value)}
                    className="ui-pill w-full border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-xs"
                  />
                </div>
              </div>

              {/* Simulate Timeout Toggle for F06 Review */}
              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border-subtle)] pt-4">
                <label className="flex cursor-pointer items-center gap-2 text-xs text-[var(--text-secondary)]">
                  <input
                    type="checkbox"
                    checked={simulateTimeout}
                    onChange={(e) => setSimulateTimeout(e.target.checked)}
                    className="accent-[var(--warn)]"
                  />
                  <span>模擬「Drive 成功但 Sheets 逾時」（測試 F06 待同步補寫）</span>
                </label>

                <button
                  onClick={() => runSyncFlow(false)}
                  disabled={syncStage === 'queued' || syncStage === 'drive' || syncStage === 'sheets'}
                  className="ui-accent-btn flex items-center gap-1.5 px-5 py-2.5 text-xs font-semibold disabled:opacity-60"
                >
                  <Plus className="h-4 w-4" />
                  <span>確認入庫並自動存 Drive ＋ Sheets</span>
                </button>
              </div>
            </div>

            {/* F06 Live Sync Pipeline Visualizer */}
            <div className="ui-surface p-4 sm:p-5 space-y-3">
              <div className="flex items-center justify-between">
                <div className="text-xs font-semibold">F06 Drive 與 Sheets 自動存檔核對狀態</div>
                <span className="ui-mono text-[10px] text-[var(--text-muted)]">
                  目標：單品原圖／ ＋ Items & Photos
                </span>
              </div>

              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                {[
                  { key: 'queued', label: '1. 建立穩定編號', Icon: Layers },
                  { key: 'drive', label: '2. 原圖進 Drive', Icon: FolderOpen },
                  { key: 'sheets', label: '3. 寫入 Sheets', Icon: Table2 },
                  { key: 'verified', label: '4. 核對完成發布', Icon: CheckCircle2 },
                ].map((step, idx) => {
                  const stageOrder = ['idle', 'queued', 'drive', 'sheets', 'verified'];
                  const curIdx =
                    syncStage === 'retry_needed' ? 2 : stageOrder.indexOf(syncStage);
                  const done = curIdx > idx || (syncStage === 'verified' && idx === 3);
                  const active = curIdx === idx + 1 && syncStage !== 'verified';
                  const failedHere = syncStage === 'retry_needed' && idx === 2;

                  return (
                    <div
                      key={step.key}
                      className={`rounded-lg border p-2.5 text-xs transition ${
                        failedHere
                          ? 'border-[var(--warn)] bg-[var(--warn-soft)] text-[var(--warn)]'
                          : done
                            ? 'border-[var(--ok)]/40 bg-[var(--ok-soft)] text-[var(--ok)]'
                            : active
                              ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                              : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-muted)]'
                      }`}
                    >
                      <step.Icon className="mb-1 h-4 w-4" />
                      <div className="font-medium">{step.label}</div>
                    </div>
                  );
                })}
              </div>

              {syncMessage && (
                <div
                  className={`flex flex-wrap items-center justify-between gap-2 rounded-lg p-3 text-xs ${
                    syncStage === 'retry_needed'
                      ? 'border border-[var(--warn)]/40 bg-[var(--warn-soft)] text-[var(--warn)]'
                      : syncStage === 'verified'
                        ? 'border border-[var(--ok)]/40 bg-[var(--ok-soft)] text-[var(--ok)]'
                        : 'bg-[var(--bg-canvas)] text-[var(--text-secondary)]'
                  }`}
                >
                  <span className="flex items-center gap-2">
                    {syncStage === 'retry_needed' ? (
                      <AlertTriangle className="h-4 w-4 shrink-0" />
                    ) : (
                      <Check className="h-4 w-4 shrink-0" />
                    )}
                    <span>{syncMessage}</span>
                  </span>
                  {syncStage === 'retry_needed' && (
                    <button
                      onClick={() => runSyncFlow(true)}
                      className="ui-pill flex items-center gap-1 bg-[var(--warn)] px-3 py-1 text-xs font-semibold text-white"
                    >
                      <RefreshCw className="h-3.5 w-3.5" />
                      <span>從失敗階段補寫 Sheets</span>
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: PHOTO MATCH (R04) */}
      {activeTab === 'match' && (
        <div className={`grid gap-5 ${isDesktop ? 'grid-cols-12 items-start' : 'grid-cols-1'}`}>
          {/* Left: Query Photo Selector */}
          <div className={`ui-surface p-4 sm:p-5 space-y-4 ${isDesktop ? 'col-span-5' : ''}`}>
            <div>
              <h2 className="text-sm font-semibold">拍照或框選想找的衣服</h2>
              <p className="mt-1 text-xs text-[var(--text-secondary)]">
                只比對 Frank 的私人衣櫃，列出 3–5 件最可能候選並由你本人確認，絕不自動合併。
              </p>
            </div>

            <div className="grid grid-cols-3 gap-2">
              {(
                [
                  { id: 'jacket', label: '實拍米色外套', img: assetUrl('images/beige-jacket.jpg') },
                  { id: 'trousers', label: '實拍深灰長褲', img: assetUrl('images/charcoal-trousers.jpg') },
                  { id: 'new_item', label: '未建檔新鞋', img: assetUrl('images/brown-loafers.jpg') },
                ] as const
              ).map((sample) => (
                <button
                  key={sample.id}
                  onClick={() => {
                    setMatchSample(sample.id);
                    setMatchConfirmedId(null);
                  }}
                  className={`overflow-hidden rounded-lg border text-left transition ${
                    matchSample === sample.id
                      ? 'border-[var(--accent)] ring-2 ring-[var(--accent)]'
                      : 'border-[var(--border-subtle)] opacity-80 hover:opacity-100'
                  }`}
                >
                  <img
                    src={sample.img}
                    alt={sample.label}
                    className="aspect-[3/4] w-full object-cover ui-plinth"
                  />
                  <div className="p-1.5 text-center text-[10px] font-medium">{sample.label}</div>
                </button>
              ))}
            </div>

            <input
              ref={matchInputRef}
              type="file"
              accept="image/*"
              className="hidden"
              onChange={(e) => handleMatchFile(e.target.files)}
            />
            <button
              type="button"
              onClick={() => matchInputRef.current?.click()}
              className="w-full rounded-lg border border-dashed border-[var(--border-strong)] bg-[var(--bg-canvas)] p-4 text-center text-xs text-[var(--text-secondary)] transition hover:border-[var(--accent)] hover:text-[var(--accent)]"
            >
              {customMatchPhoto && matchSample === 'custom' ? (
                <div className="flex items-center justify-center gap-3">
                  <img
                    src={customMatchPhoto}
                    alt="自訂查詢照"
                    className="h-14 w-11 rounded object-cover ui-plinth"
                  />
                  <div className="text-left">
                    <div className="font-semibold text-[var(--accent)]">已載入你的實拍查詢照</div>
                    <div className="text-[11px] text-[var(--text-muted)]">點擊可更換另一張照片</div>
                  </div>
                </div>
              ) : (
                <>
                  <Camera className="mx-auto mb-1.5 h-5 w-5 text-[var(--accent)]" />
                  <div>點擊現場拍照或選取本機照片比對衣櫃</div>
                </>
              )}
            </button>
          </div>

          {/* Right: Ranked Closet Candidates */}
          <div className={`ui-surface p-4 sm:p-5 space-y-4 ${isDesktop ? 'col-span-7' : ''}`}>
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold">
                本人衣櫃比對結果（{matchCandidates.length} 件候選）
              </h2>
              <span className="ui-mono text-[10px] text-[var(--text-muted)]">
                相似度僅排序，須本人確認
              </span>
            </div>

            {matchCandidates.length > 0 ? (
              <div className="space-y-3">
                {matchCandidates.map(({ item, score }) => {
                  const confirmed = matchConfirmedId === item.itemId;
                  return (
                    <div
                      key={item.itemId}
                      className={`flex flex-wrap items-center justify-between gap-3 rounded-xl border p-3 transition ${
                        confirmed
                          ? 'border-[var(--ok)] bg-[var(--ok-soft)]/40'
                          : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)]'
                      }`}
                    >
                      <div
                        className="flex cursor-pointer items-center gap-3"
                        onClick={() => onOpenItem(item)}
                      >
                        <img
                          src={item.photos[0]?.url}
                          alt={item.name}
                          className="h-16 w-12 rounded object-cover ui-plinth"
                        />
                        <div>
                          <div className="ui-mono text-[10px] text-[var(--accent)]">{score}</div>
                          <div className="text-sm font-semibold">{item.name}</div>
                          <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                            {item.itemId} · {item.location} · {item.wearStatus}
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center gap-2">
                        <button
                          onClick={() => {
                            setMatchConfirmedId(item.itemId);
                            onSelectForToday(item.itemId);
                          }}
                          className="ui-accent-btn px-3 py-1.5 text-xs font-semibold"
                        >
                          {confirmed ? '✓ 已加入今日搭配' : '是這件 → 加入今日搭配'}
                        </button>
                        <button
                          onClick={() => onAddPhotoToExisting(item.itemId)}
                          className="ui-pill border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs text-[var(--text-secondary)] hover:border-[var(--border-strong)]"
                        >
                          補這張照
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="rounded-xl border border-dashed border-[var(--warn)]/50 bg-[var(--warn-soft)]/50 p-6 text-center space-y-3">
                <Search className="mx-auto h-7 w-7 text-[var(--warn)]" />
                <div className="text-sm font-semibold">衣櫃裡找不到相符的單品</div>
                <p className="text-xs text-[var(--text-secondary)]">
                  這雙深棕色樂福鞋似乎尚未建檔。你可以直接進入單品入庫建立新卡片，或先留待確認。
                </p>
                <button
                  onClick={() => {
                    setName('深棕色小牛皮樂福鞋');
                    setCategory('鞋');
                    setColor('深咖啡棕');
                    setActiveTab('upload');
                  }}
                  className="ui-accent-btn inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>前往新增這件單品 (F02)</span>
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
