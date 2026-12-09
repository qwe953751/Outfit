import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ArrowRight, ExternalLink, Heart, Pencil, Plus, Search, Sparkles, Upload, X } from 'lucide-react';
import type { InspirationItem, PhotoRecord } from '../types';
import type { DeviceTier } from './AppShell';
import { assetUrl, mainPhoto, processPhoto, type ProcessedPhoto } from '../utils/assets';

export type InspirationDraft = Pick<InspirationItem, 'title' | 'sourceName' | 'sourceUrl' | 'tags' | 'notes' | 'occasion'>;
export type InspirationPhoto = PhotoRecord | ProcessedPhoto;

const EMPTY = { title: '', sourceName: '', sourceUrl: '', notes: '', occasion: '', tagText: '' };
const FIELD = 'ui-pill w-full border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-xs';
const SECONDARY = 'ui-pill border border-[var(--border-subtle)] px-3 py-1.5 text-xs hover:border-[var(--accent)]';
const preview = (p: InspirationPhoto) => 'previewUrl' in p ? p.previewUrl : assetUrl(p.url);

interface InspirationViewProps {
  device: DeviceTier;
  inspirations: InspirationItem[];
  focusId?: string;
  onSaveInspiration: (draft: InspirationDraft, photos: InspirationPhoto[], id?: string) => Promise<void>;
  onUseForWorkbench: (item: InspirationItem) => void;
}

export function InspirationView({ device, inspirations, focusId, onSaveInspiration, onUseForWorkbench }: InspirationViewProps) {
  const [query, setQuery] = useState('');
  const [editor, setEditor] = useState<{ id?: string } | null>(null);
  const [form, setForm] = useState(EMPTY);
  const [photos, setPhotos] = useState<InspirationPhoto[]>([]);
  const [saving, setSaving] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [activeImages, setActiveImages] = useState<Record<string, string>>({});
  const fileInput = useRef<HTMLInputElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const focusedCard = useRef<HTMLElement>(null);

  useEffect(() => {
    focusedCard.current?.scrollIntoView({ block: 'center' });
  }, [focusId]);
  useEffect(() => {
    if (editor) {
      formRef.current?.scrollIntoView({ block: 'start' });
      formRef.current?.querySelector<HTMLInputElement>('input[name="title"]')?.focus({ preventScroll: true });
    }
  }, [editor]);

  const open = (ins?: InspirationItem) => {
    setError('');
    const primary = mainPhoto(ins);
    setPhotos(primary && ins ? [primary, ...ins.photos.filter((p) => p !== primary)] : []);
    setForm(ins ? {
      title: ins.title, sourceName: ins.sourceName, sourceUrl: ins.sourceUrl,
      notes: ins.notes, occasion: ins.occasion ?? '', tagText: ins.tags.join('、'),
    } : EMPTY);
    setEditor({ id: ins?.inspirationId });
  };

  const addPhotos = async (input: HTMLInputElement) => {
    const files = Array.from(input.files ?? []);
    input.value = '';
    if (!files.length) return;
    setLoading(true);
    setError('');
    const accepted: ProcessedPhoto[] = [];
    const errors: string[] = [];
    for (const file of files) {
      try {
        accepted.push(await processPhoto(file));
      } catch (e) {
        errors.push(e instanceof Error ? e.message : file.name);
      }
    }
    setPhotos((all) => [...all, ...accepted]);
    setError(errors.join('；'));
    setLoading(false);
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (loading || saving || !photos.length || !form.title.trim()) return;
    setSaving(true);
    setError('');
    try {
      const { tagText, ...fields } = form;
      const sourceUrl = fields.sourceUrl.trim();
      if (sourceUrl && !/^https?:\/\//i.test(sourceUrl)) throw new Error('來源網址須以 https:// 或 http:// 開頭');
      const parsed = sourceUrl ? new URL(sourceUrl) : null;
      await onSaveInspiration({
        title: fields.title.trim(), sourceName: fields.sourceName.trim() || parsed?.hostname || '',
        sourceUrl: parsed?.href ?? '', notes: fields.notes.trim(), occasion: fields.occasion.trim() || undefined,
        tags: [...new Set(tagText.split(/[,，、]+/).map((t) => t.trim()).filter(Boolean))],
      }, photos, editor?.id);
      setEditor(null);
      setPhotos([]);
    } catch (e) {
      setError(e instanceof Error ? e.message : '靈感儲存失敗，請重試');
    } finally {
      setSaving(false);
    }
  };

  const filtered = inspirations.filter((ins) =>
    [ins.title, ins.inspirationId, ins.sourceName, ins.occasion, ins.notes, ...ins.tags]
      .join(' ').toLowerCase().includes(query.trim().toLowerCase())
  );
  const busy = loading || saving;
  const mobile = device === 'mobile';

  return (
    <div className="space-y-5">
      <header className="flex flex-wrap items-end justify-between gap-4 border-b border-[var(--border-subtle)] pb-4">
        <div>
          <h1 className="ui-display text-2xl font-semibold tracking-tight sm:text-3xl lg:text-4xl">靈感收藏板</h1>
          <p className="mt-1 text-xs text-[var(--text-secondary)]">用收藏的配色、風格與備註作為搭配參考。</p>
        </div>
        <button disabled={busy} onClick={() => editor ? setEditor(null) : open()} className="ui-accent-btn flex items-center gap-1.5 px-4 py-2 text-xs font-semibold disabled:opacity-50">
          {editor ? <X className="h-3.5 w-3.5" /> : <Plus className="h-3.5 w-3.5" />}
          {editor ? '收合表單' : '新增靈感'}
        </button>
      </header>

      {editor && (
        <form ref={formRef} onSubmit={submit} className="ui-surface space-y-4 p-4 sm:p-5">
          <h2 className="border-b border-[var(--border-subtle)] pb-3 text-sm font-semibold">{editor.id ? '編輯靈感' : '新增穿搭靈感'}</h2>
          <fieldset disabled={busy} className="grid min-w-0 gap-4 sm:grid-cols-12">
            <div className="space-y-2 sm:col-span-4">
              {photos[0] && <img src={preview(photos[0])} alt="靈感主圖預覽" className="max-h-72 w-full rounded-lg object-contain ui-plinth" />}
              <input ref={fileInput} type="file" accept="image/*" multiple className="hidden" aria-label="靈感參考圖" onChange={(e) => void addPhotos(e.currentTarget)} />
              {photos.length > 1 && (
                <div className="flex flex-wrap gap-1.5">
                  {photos.map((p, i) => (
                    <div key={preview(p) + i} className="relative">
                      <button type="button" aria-label={'將第 ' + (i + 1) + ' 張設為主圖'} aria-pressed={i === 0}
                        onClick={() => setPhotos([p, ...photos.filter((_, index) => index !== i)])}
                        className={'h-14 w-11 overflow-hidden rounded border-2 ' + (i === 0 ? 'border-[var(--accent)]' : 'border-transparent')}>
                        <img src={preview(p)} alt="" className="h-full w-full object-cover" />
                      </button>
                      {'blob' in p && <button type="button" aria-label={'移除第 ' + (i + 1) + ' 張新圖'}
                        onClick={() => setPhotos((all) => all.filter((_, index) => index !== i))}
                        className="absolute -right-1 -top-1 rounded-full bg-black/75 p-0.5 text-white"><X className="h-3 w-3" /></button>}
                    </div>
                  ))}
                </div>
              )}
              <button type="button" onClick={() => fileInput.current?.click()} className={SECONDARY + ' flex w-full items-center justify-center gap-1.5'}>
                <Upload className="h-3.5 w-3.5" /> {photos.length ? '補上參考圖' : '選擇參考圖片（必填）'}
              </button>
            </div>
            <div className="grid gap-3 text-xs sm:col-span-8 sm:grid-cols-2">
              {([
                ['title', '靈感標題（必填）'], ['occasion', '場合'],
                ['sourceName', '來源名稱'], ['sourceUrl', '來源網址'], ['tagText', '風格標籤（逗號分隔）'],
              ] as const).map(([key, label]) => (
                <label key={key} className="grid content-start gap-1">
                  {label}
                  <input name={key} type={key === 'sourceUrl' ? 'url' : 'text'} required={key === 'title'}
                    value={form[key]} onChange={(e) => setForm({ ...form, [key]: e.target.value })} className={FIELD} />
                </label>
              ))}
              <label className="grid gap-1 sm:col-span-2">
                喜歡的元素／備註
                <textarea rows={3} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })}
                  className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 text-xs" />
              </label>
            </div>
          </fieldset>
          {error && <p role="alert" className="text-xs text-[var(--warn)]">{error}</p>}
          <div className="flex justify-end gap-2">
            <button type="button" disabled={busy} onClick={() => setEditor(null)} className={SECONDARY}>取消</button>
            <button type="submit" disabled={busy || !photos.length || !form.title.trim()}
              className="ui-accent-btn px-4 py-2 text-xs font-semibold disabled:opacity-50">
              {saving ? '儲存中…' : loading ? '處理圖片中…' : '儲存靈感'}
            </button>
          </div>
        </form>
      )}

      <label className="relative block max-w-md">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--text-muted)]" />
        <input type="search" aria-label="搜尋靈感" value={query} onChange={(e) => setQuery(e.target.value)}
          placeholder="搜尋標題、風格、場合或配色…" className={FIELD + ' pl-9'} />
      </label>

      {filtered.length === 0 && (
        <p className="ui-surface p-10 text-center text-sm text-[var(--text-muted)]">
          {inspirations.length === 0 ? '還沒有收藏靈感。' : '找不到符合的靈感。'}
        </p>
      )}

      <div className="grid gap-5 min-[720px]:grid-cols-2">
        {filtered.map((ins) => {
          const id = ins.inspirationId;
          const shown = ins.photos.find((p) => p.photoId === activeImages[id]) ?? mainPhoto(ins);
          return (
            <article key={id} ref={id === focusId ? focusedCard : undefined} className="ui-surface overflow-hidden">
              <div className={mobile ? 'grid' : 'grid grid-cols-12'}>
                <div className={mobile ? '' : 'col-span-5'}>
                  {shown && (
                    <a href={assetUrl(shown.url)} aria-label={'開啟參考圖：' + ins.title} target="_blank" rel="noreferrer"
                      className="relative block aspect-[4/3] overflow-hidden ui-plinth min-[720px]:aspect-[3/4]">
                      <img src={assetUrl(shown.url)} alt={ins.title} className="h-full w-full object-cover" />
                      <span className="ui-pill ui-mono absolute left-2.5 top-2.5 bg-black/65 px-2 py-0.5 text-[10px] text-white">{id}</span>
                    </a>
                  )}
                  {ins.photos.length > 1 && (
                    <div className="flex flex-wrap gap-1 p-2">
                      {ins.photos.map((p, i) => (
                        <button key={p.photoId} aria-label={'查看第 ' + (i + 1) + ' 張參考圖'} aria-pressed={p === shown}
                          onClick={() => setActiveImages((all) => ({ ...all, [id]: p.photoId }))}
                          className={'h-10 w-8 overflow-hidden rounded border-2 ' + (p === shown ? 'border-[var(--accent)]' : 'border-transparent')}>
                          <img src={assetUrl(p.url)} alt="" className="h-full w-full object-cover" />
                        </button>
                      ))}
                    </div>
                  )}
                </div>
                <div className={'flex min-w-0 flex-col justify-between p-4 ' + (mobile ? '' : 'col-span-7')}>
                  <div className="space-y-2.5">
                    <div className="flex flex-wrap justify-between gap-1 text-[11px] text-[var(--text-muted)]">
                      {/^https?:\/\//i.test(ins.sourceUrl) ? (
                        <a href={ins.sourceUrl} target="_blank" rel="noreferrer" className="flex items-center gap-1 break-all hover:text-[var(--accent)]">
                          <ExternalLink className="h-3 w-3 shrink-0" /> {ins.sourceName || '來源'}
                        </a>
                      ) : <span>{ins.sourceName}</span>}
                      <span className="ui-mono">{ins.createdAt}</span>
                    </div>
                    <h3 className="ui-display break-words text-xl font-semibold">{ins.title}</h3>
                    {ins.notes && <p className="flex gap-1.5 break-words rounded-lg bg-[var(--bg-canvas)] p-2.5 text-xs text-[var(--text-secondary)]">
                      <Heart className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" /> <span className="min-w-0">{ins.notes}</span>
                    </p>}
                    <div className="flex flex-wrap gap-1.5">
                      {[...new Set([ins.occasion, ...ins.tags].filter(Boolean))].map((t) => (
                        <span key={t} className="ui-pill bg-[var(--bg-subtle)] px-2 py-0.5 text-[10px]">{t}</span>
                      ))}
                    </div>
                  </div>
                  <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-[var(--border-subtle)] pt-3">
                    <span className="w-full text-[10px] text-[var(--text-muted)]">已存 {ins.linkedOutfitCount} 套相關搭配</span>
                    <button disabled={busy} onClick={() => open(ins)} className={SECONDARY + ' flex items-center gap-1'}>
                      <Pencil className="h-3 w-3" /> 編輯靈感
                    </button>
                    <button onClick={() => onUseForWorkbench(ins)} className="ui-accent-btn flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold">
                      <Sparkles className="h-3.5 w-3.5" /> 用這張靈感搭配 <ArrowRight className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              </div>
            </article>
          );
        })}
      </div>
    </div>
  );
}
