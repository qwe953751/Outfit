import React, { useRef, useState } from 'react';
import {
  ArrowRight,
  ExternalLink,
  Check,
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
import { assetUrl, processPhoto, type ProcessedPhoto } from '../utils/assets';

interface InspirationViewProps {
  device: DeviceTier;
  inspirations: InspirationItem[];
  onAddInspiration: (
    draft: Pick<InspirationItem, 'title' | 'sourceName' | 'sourceUrl' | 'tags' | 'notes'>,
    photo: ProcessedPhoto
  ) => Promise<void>;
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
  const [newTitle, setNewTitle] = useState('');
  const [newSource, setNewSource] = useState('');
  const [newTags, setNewTags] = useState('');
  const [newNotes, setNewNotes] = useState('');
  const [photo, setPhoto] = useState<ProcessedPhoto | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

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

  const isMobile = device === 'mobile';
  const isTablet = device === 'tablet';

  const filtered = inspirations.filter((ins) => {
    if (!query.trim()) return true;
    const q = query.trim().toLowerCase();
    return `${ins.title} ${ins.inspirationId} ${ins.tags.join(' ')} ${ins.notes}`
      .toLowerCase()
      .includes(q);
  });

  const handleSaveNew = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!photo || !newTitle.trim()) return;
    setSaving(true);
    setError(null);
    const source = newSource.trim();
    const link = /https?:\/\/\S+/.exec(source)?.[0] ?? '';
    try {
      await onAddInspiration(
        {
          title: newTitle.trim(),
          sourceName: source.replace(link, '').trim() || (link ? new URL(link).hostname : ''),
          sourceUrl: link,
          tags: newTags.split(/[,，、\s]+/).filter(Boolean),
          notes: newNotes.trim(),
        },
        photo
      );
      setNewTitle('');
      setNewSource('');
      setNewTags('');
      setNewNotes('');
      setPhoto(null);
      setShowAddForm(false);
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
            靈感收藏板
          </h1>
          <p className="mt-1 text-xs text-[var(--text-secondary)]">
            收藏參考圖，和自有單品分開。帶入工作台後，會依你寫的標題、標籤和備註裡的顏色與風格來搭。
          </p>
        </div>

        <button
          onClick={() => setShowAddForm((v) => !v)}
          className="ui-accent-btn flex items-center gap-1.5 px-4 py-2 text-xs font-semibold"
        >
          {showAddForm ? <X className="h-3.5 w-3.5" /> : <Plus className="h-3.5 w-3.5" />}
          <span>{showAddForm ? '收合表單' : '新增靈感'}</span>
        </button>
      </div>

      {/* Add Inspiration Inline Drawer (F05) */}
      {showAddForm && (
        <form onSubmit={handleSaveNew} className="ui-surface p-4 sm:p-5 space-y-4">
          <div className="flex items-center justify-between border-b border-[var(--border-subtle)] pb-3">
            <div>
              <h2 className="text-sm font-semibold">新增穿搭靈感</h2>
              <p className="text-[11px] text-[var(--text-muted)]">
                靈感裡的衣服不會算成你擁有的單品。
              </p>
            </div>
          </div>

          <div className={`grid gap-4 ${isMobile ? 'grid-cols-1' : 'grid-cols-12'}`}>
            <div className={isMobile ? '' : 'col-span-4'}>
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                className="hidden"
                onChange={(e) => void handlePhoto(e.target)}
              />
              <div
                onClick={() => fileInputRef.current?.click()}
                className="group relative cursor-pointer overflow-hidden rounded-xl border border-[var(--border-subtle)] ui-plinth"
              >
                {photo ? (
                  <img
                    src={photo.previewUrl}
                    alt="靈感參考主圖"
                    className="aspect-[3/4] w-full object-cover"
                  />
                ) : (
                  <div className="flex aspect-[3/4] w-full items-center justify-center text-xs text-[var(--text-muted)]">
                    圖片（必填）
                  </div>
                )}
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
                  喜歡什麼（寫出顏色最有用，例：米色外套配深灰褲）
                </label>
                <textarea
                  rows={3}
                  value={newNotes}
                  onChange={(e) => setNewNotes(e.target.value)}
                  className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 text-xs"
                />
              </div>
              {error && <p className="text-xs text-[var(--warn)]">{error}</p>}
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
                  disabled={saving || !photo || !newTitle.trim()}
                  className="ui-accent-btn flex items-center gap-1.5 px-4 py-2 text-xs font-semibold disabled:opacity-50"
                >
                  <Check className="h-3.5 w-3.5" />
                  <span>{saving ? '儲存中…' : '儲存靈感'}</span>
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

      {filtered.length === 0 && (
        <div className="ui-surface p-10 text-center text-sm text-[var(--text-muted)]">
          {inspirations.length === 0 ? '還沒有收藏靈感。' : '找不到符合的靈感。'}
        </div>
      )}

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
                  src={assetUrl(ins.photos[0]?.url)}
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
                    {/^https?:\/\//.test(ins.sourceUrl) ? (
                      <a
                        href={ins.sourceUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="flex items-center gap-1 hover:text-[var(--accent)]"
                      >
                        <ExternalLink className="h-3 w-3" />
                        {ins.sourceName || '來源'}
                      </a>
                    ) : (
                      <span>{ins.sourceName}</span>
                    )}
                    <span className="ui-mono">{ins.createdAt}</span>
                  </div>

                  <h3 className="ui-display text-xl font-semibold leading-snug">
                    {ins.title}
                  </h3>

                  {ins.notes && <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5 text-xs leading-relaxed text-[var(--text-secondary)]">
                    <div className="mb-1 flex items-center gap-1 text-[10px] font-semibold text-[var(--accent)]">
                      <Heart className="h-3 w-3" />
                      <span>喜歡的元素</span>
                    </div>
                    {ins.notes}
                  </div>}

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
                    已存 {ins.linkedOutfitCount} 套相關搭配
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
