import React, { useRef, useState } from 'react';
import {
  ArrowRight,
  CheckCircle2,
  ExternalLink,
  FolderOpen,
  Heart,
  Plus,
  Search,
  Sparkles,
  Tag,
  Upload,
  X,
} from 'lucide-react';
import { InspirationItem } from '../types';
import { DeviceTier } from './AppShell';
import { assetUrl, processUploadedImage } from '../utils/assets';

interface InspirationViewProps {
  device: DeviceTier;
  inspirations: InspirationItem[];
  onAddInspiration: (item: InspirationItem) => void;
  onUseForWorkbench: (item: InspirationItem) => void;
}

export const InspirationView: React.FC<InspirationViewProps> = ({
  device,
  inspirations,
  onAddInspiration,
  onUseForWorkbench,
}) => {
  const [query, setQuery] = useState('');
  const [showAddForm, setShowAddForm] = useState(false);
  const [newTitle, setNewTitle] = useState('寬鬆針織與卡其寬褲・雨日咖啡感');
  const [newSource, setNewSource] = useState('外部 AI 生成穿搭圖');
  const [newTags, setNewTags] = useState('大地色, 寬鬆輪廓, 咖啡廳');
  const [newNotes, setNewNotes] = useState('喜歡上寬下寬的垂墜比例，色調溫潤很適合 20°C 微涼天氣。');
  const [newPhotoUrl, setNewPhotoUrl] = useState<string>(assetUrl('images/insp-earth-tone.jpg'));
  const [newFilename, setNewFilename] = useState<string>('inspiration_ref.png');
  const [newMimeType, setNewMimeType] = useState<string>('image/png');
  const [saveToast, setSaveToast] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const handleUploadInspirationPhoto = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    try {
      const processed = await processUploadedImage(files[0]);
      setNewPhotoUrl(processed.dataUrl);
      setNewFilename(processed.originalFilename);
      setNewMimeType(processed.mimeType);
    } catch {
      // ignore
    }
  };

  const isMobile = device === 'mobile';
  const isTablet = device === 'tablet';

  const filtered = inspirations.filter((ins) => {
    if (!query.trim()) return true;
    const q = query.trim().toLowerCase();
    return `${ins.title} ${ins.inspirationId} ${ins.tags.join(' ')} ${ins.notes}`
      .toLowerCase()
      .includes(q);
  });

  const handleSaveNew = (e: React.FormEvent) => {
    e.preventDefault();
    const id = `INS-000${inspirations.length + 1}`;
    const photoId = `PH-010${inspirations.length + 1}`;
    const created: InspirationItem = {
      inspirationId: id,
      title: newTitle.trim() || '未命名靈感參考',
      sourceName: newSource.trim() || '外部參考圖',
      sourceUrl: 'https://example.com/ref',
      tags: newTags
        .split(/[,，\s]+/)
        .map((t) => t.trim())
        .filter(Boolean),
      notes: newNotes.trim(),
      mainPhotoId: photoId,
      photos: [
        {
          photoId,
          entityType: 'inspiration',
          entityId: id,
          url: newPhotoUrl,
          originalFilename: newFilename,
          mimeType: newMimeType,
          driveFileId: `Drive-INS-0${inspirations.length + 1}`,
          role: '參考主圖',
        },
      ],
      createdAt: '2026-12-06',
      linkedOutfitCount: 0,
    };
    onAddInspiration(created);
    setShowAddForm(false);
    setSaveToast(`已儲存 ${id}：原圖存入 Drive「靈感原圖／」，並寫入 Sheets（Inspirations ＋ Photos）`);
    setTimeout(() => setSaveToast(null), 4000);
  };

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[var(--border-subtle)] pb-4">
        <div>
          <div className="ui-mono mb-1 text-[10px] tracking-[0.2em] uppercase text-[var(--text-muted)]">
            F05 INSPIRATION ARCHIVE · DRIVE + SHEETS
          </div>
          <h1
            className={`ui-display font-semibold tracking-tight ${
              isMobile ? 'text-2xl' : 'text-3xl lg:text-4xl'
            }`}
          >
            靈感收藏板
          </h1>
          <p className="mt-1 text-xs text-[var(--text-secondary)]">
            獨立管理外部 AI 穿搭圖與雜誌截圖，絕不混入自有單品；點擊「用這張靈感搭配」即可帶入工作台用你的衣櫃重現。
          </p>
        </div>

        <button
          onClick={() => setShowAddForm((v) => !v)}
          className="ui-accent-btn flex items-center gap-1.5 px-4 py-2 text-xs font-semibold"
        >
          {showAddForm ? <X className="h-3.5 w-3.5" /> : <Plus className="h-3.5 w-3.5" />}
          <span>{showAddForm ? '收合表單' : '新增靈感 (F05)'}</span>
        </button>
      </div>

      {saveToast && (
        <div className="ui-ok-soft flex items-center gap-2 border border-[var(--ok)]/35 p-3 text-xs font-medium">
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          <span>{saveToast}</span>
        </div>
      )}

      {/* Add Inspiration Inline Drawer (F05) */}
      {showAddForm && (
        <form onSubmit={handleSaveNew} className="ui-surface p-4 sm:p-5 space-y-4">
          <div className="flex items-center justify-between border-b border-[var(--border-subtle)] pb-3">
            <div>
              <h2 className="text-sm font-semibold">新增穿搭靈感（自動存 Drive「靈感原圖／」）</h2>
              <p className="text-[11px] text-[var(--text-muted)]">
                收藏只建立靈感資料，AI 搭配時僅參考配色、比例與層次，不會誤判為已擁有衣物。
              </p>
            </div>
            <span className="ui-mono ui-accent-soft px-2 py-0.5 text-[10px]">
              Inspirations ＋ Photos
            </span>
          </div>

          <div className={`grid gap-4 ${isMobile ? 'grid-cols-1' : 'grid-cols-12'}`}>
            <div className={isMobile ? '' : 'col-span-4'}>
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                className="hidden"
                onChange={(e) => handleUploadInspirationPhoto(e.target.files)}
              />
              <div
                onClick={() => fileInputRef.current?.click()}
                className="group relative cursor-pointer overflow-hidden rounded-xl border border-[var(--border-subtle)] ui-plinth"
              >
                <img
                  src={newPhotoUrl}
                  alt="靈感參考主圖"
                  className="aspect-[3/4] w-full object-cover"
                />
                <span className="absolute left-2 top-2 rounded bg-[var(--accent)] px-2 py-0.5 text-[10px] font-semibold text-[var(--accent-contrast)]">
                  參考主圖（點擊上傳更換）
                </span>
                <div className="absolute inset-x-0 bottom-0 flex items-center justify-center gap-1.5 bg-black/65 py-1.5 text-[11px] font-medium text-white opacity-90 transition group-hover:opacity-100">
                  <Upload className="h-3.5 w-3.5" />
                  <span>選擇參考圖片</span>
                </div>
              </div>
            </div>

            <div className={`${isMobile ? '' : 'col-span-8'} space-y-3`}>
              <div>
                <label className="mb-1 block text-[11px] font-medium text-[var(--text-muted)]">
                  靈感標題（必填）
                </label>
                <input
                  type="text"
                  value={newTitle}
                  onChange={(e) => setNewTitle(e.target.value)}
                  className="ui-pill w-full border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-xs"
                />
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-[var(--text-muted)]">
                    來源名稱／網址（選填）
                  </label>
                  <input
                    type="text"
                    value={newSource}
                    onChange={(e) => setNewSource(e.target.value)}
                    className="ui-pill w-full border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-xs"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-[var(--text-muted)]">
                    風格標籤（逗號分隔）
                  </label>
                  <input
                    type="text"
                    value={newTags}
                    onChange={(e) => setNewTags(e.target.value)}
                    className="ui-pill w-full border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-xs"
                  />
                </div>
              </div>
              <div>
                <label className="mb-1 block text-[11px] font-medium text-[var(--text-muted)]">
                  喜歡什麼元素（配色、輪廓、層次）
                </label>
                <textarea
                  rows={3}
                  value={newNotes}
                  onChange={(e) => setNewNotes(e.target.value)}
                  className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 text-xs"
                />
              </div>
              <div className="flex justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setShowAddForm(false)}
                  className="ui-pill border border-[var(--border-subtle)] px-4 py-2 text-xs text-[var(--text-secondary)]"
                >
                  取消
                </button>
                <button
                  type="submit"
                  className="ui-accent-btn flex items-center gap-1.5 px-4 py-2 text-xs font-semibold"
                >
                  <FolderOpen className="h-3.5 w-3.5" />
                  <span>儲存靈感至 Drive ＋ Sheets</span>
                </button>
              </div>
            </div>
          </div>
        </form>
      )}

      {/* Search Bar */}
      <div className="relative max-w-md">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--text-muted)]" />
        <input
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="依標題、風格標籤、配色關鍵字搜尋靈感..."
          className="ui-pill w-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] py-2 pl-9 pr-4 text-xs"
        />
      </div>

      {/* Inspiration Cards Grid */}
      <div
        className={`grid gap-5 ${
          isMobile ? 'grid-cols-1' : isTablet ? 'grid-cols-2' : 'grid-cols-2'
        }`}
      >
        {filtered.map((ins) => (
          <article key={ins.inspirationId} className="ui-surface overflow-hidden">
            <div className={`grid ${isMobile ? 'grid-cols-1' : 'grid-cols-12'}`}>
              <div className={`relative ${isMobile ? 'aspect-[4/3]' : 'col-span-5'} ui-plinth`}>
                <img
                  src={ins.photos[0]?.url}
                  alt={ins.title}
                  className="h-full w-full object-cover"
                />
                <span className="ui-pill ui-mono absolute left-2.5 top-2.5 bg-black/65 px-2 py-0.5 text-[10px] text-white backdrop-blur-xs">
                  {ins.inspirationId}
                </span>
              </div>

              <div className={`${isMobile ? 'p-4' : 'col-span-7 p-5'} flex flex-col justify-between`}>
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between gap-2 text-[11px] text-[var(--text-muted)]">
                    <span className="flex items-center gap-1">
                      <ExternalLink className="h-3 w-3" />
                      {ins.sourceName}
                    </span>
                    <span className="ui-mono">{ins.createdAt}</span>
                  </div>

                  <h3 className="ui-display text-xl font-semibold leading-snug">
                    {ins.title}
                  </h3>

                  <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5 text-xs leading-relaxed text-[var(--text-secondary)]">
                    <div className="mb-1 flex items-center gap-1 text-[10px] font-semibold text-[var(--accent)]">
                      <Heart className="h-3 w-3" />
                      <span>喜歡的元素（帶給 Agent 參考）</span>
                    </div>
                    {ins.notes}
                  </div>

                  <div className="flex flex-wrap gap-1.5">
                    {ins.tags.map((t) => (
                      <span
                        key={t}
                        className="ui-pill flex items-center gap-1 bg-[var(--bg-subtle)] px-2 py-0.5 text-[10px] text-[var(--text-secondary)]"
                      >
                        <Tag className="h-2.5 w-2.5 opacity-70" />
                        {t}
                      </span>
                    ))}
                  </div>
                </div>

                <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-3">
                  <span className="ui-mono text-[10px] text-[var(--text-muted)]">
                    Drive ID: {ins.photos[0]?.driveFileId} · 已衍生 {ins.linkedOutfitCount} 套搭配
                  </span>
                  <button
                    onClick={() => onUseForWorkbench(ins)}
                    className="ui-accent-btn flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold"
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                    <span>用這張靈感搭配</span>
                    <ArrowRight className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            </div>
          </article>
        ))}
      </div>
    </div>
  );
};
