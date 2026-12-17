import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ArrowDownToLine, ClipboardList, FilePlus2, Search, X } from 'lucide-react';
import { NOTE_CATEGORIES, NOTE_STATUSES } from '../state/notes';
import { MAX_OUTFIT_PROMPT } from '../state/outfitPrompt';
import type { SiteNote, SiteNoteContent } from '../types';

const SECTIONS = { maintenance: '網站維護', incidents: '異常紀錄', prompt: '穿搭 Prompt' };
const FIELD = 'w-full min-w-0 ui-pill border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--accent)]';
const SECONDARY = 'ui-pill inline-flex items-center gap-1.5 border border-[var(--border-strong)] px-3 py-2 text-xs font-medium hover:border-[var(--accent)] disabled:opacity-50';
const dateFormat = new Intl.DateTimeFormat('zh-TW', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });

type Section = SiteNote['section'];
type Editor = { note?: SiteNote };
interface Props {
  notes: SiteNote[];
  initialSection: Section;
  promptOwner: string;
  outfitPrompt: string;
  onSavePrompt: (value: string, previous: string) => Promise<void>;
  onSave: (content: SiteNoteContent, previous?: SiteNote) => Promise<void>;
  onRemove: (note: SiteNote) => Promise<void>;
}

function noteTime(note: SiteNote) {
  return note.section === 'incidents' ? note.occurredAt : note.updatedAt;
}

function exportLog(note: SiteNote) {
  if (note.section !== 'incidents') return;
  const time = new Date(note.occurredAt).toLocaleString('zh-TW', { hour12: false });
  const log = [note.title, '發生時間 ' + time, '流程 ' + note.source, '狀態 ' + note.status, '登錄者 ' + note.author, '', note.body].join('\n');
  const url = URL.createObjectURL(new Blob([log], { type: 'text/plain;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = note.id + '.log';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

function Status({ value }: { value: SiteNote['status'] }) {
  const style = value === '已完成' ? 'ui-ok-soft' : value === '待確認' ? 'ui-warn-soft' :
    value === '處理中' ? 'bg-[#e6ebf3] text-[#3e587e]' : 'bg-[var(--bg-subtle)] text-[var(--text-secondary)]';
  return <span className={'ui-pill inline-block whitespace-nowrap px-2 py-0.5 text-[11px] font-medium ' + style}>{value}</span>;
}

function Choice<T extends string>({ label, value, options, onChange }: {
  label: string; value: T | ''; options: readonly T[]; onChange: (value: T | '') => void;
}) {
  return <div role="group" aria-label={label} className="flex flex-wrap items-center gap-1.5">
    <span className="mr-1 text-xs font-medium text-[var(--text-secondary)]">{label}</span>
    {(['', ...options] as (T | '')[]).map((option) => <button key={option || 'all'} type="button" aria-pressed={value === option}
      onClick={() => onChange(option)} className={'ui-pill border px-2.5 py-1 text-xs ' +
        (value === option ? 'border-[var(--accent)] bg-[var(--accent)] text-white' : 'border-[var(--border-strong)] bg-[var(--bg-surface)] hover:border-[var(--accent)]')}>
      {option || '全部'}
    </button>)}
  </div>;
}

function NoteEditor({ section, note, onSave, onRemove, onClose }: Pick<Props, 'onSave' | 'onRemove'> & {
  section: Section; note?: SiteNote; onClose: (notice?: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const edit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;
    const values = new FormData(event.currentTarget);
    const get = (field: string) => String(values.get(field) ?? '').trim();
    const common = { title: get('title'), body: get('body'), status: get('status') as SiteNote['status'] };
    setBusy(true);
    setError('');
    try {
      const content: SiteNoteContent = section === 'maintenance'
        ? { ...common, section, category: get('category') as (typeof NOTE_CATEGORIES)[number] }
        : { ...common, section, source: get('source'), occurredAt: new Date(get('occurredAt')).toISOString() };
      await onSave(content, note);
      onClose('已儲存紀錄');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '儲存失敗，請再試一次。');
    } finally { setBusy(false); }
  };
  return <form onSubmit={(e) => void edit(e)}>
    <header className="flex items-center justify-between gap-3 border-b border-[var(--border-subtle)] px-4 py-3 sm:px-5">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-sm font-semibold">{note ? '編輯紀錄' : section === 'maintenance' ? '新增筆記' : '新增異常紀錄'}</h3>
        {note && <span className="ui-mono text-[11px] text-[var(--text-secondary)]">{note.id} · {note.author}</span>}
      </div>
      <button type="button" aria-label="關閉編輯" disabled={busy} onClick={() => onClose()} className="p-1 text-[var(--text-secondary)] hover:text-[var(--accent)]"><X className="h-4 w-4" /></button>
    </header>
    <fieldset disabled={busy} className="grid min-w-0 gap-4 px-4 py-4 text-xs font-medium sm:px-5">
      <label className="grid gap-1.5">標題
        <input name="title" required maxLength={100} defaultValue={note?.title} placeholder={section === 'maintenance' ? '例如：手機版入庫流程驗收' : '例如：發布流程中斷'} className={FIELD} />
      </label>
      {section === 'incidents' && <div className="grid min-w-0 gap-3 sm:grid-cols-2">
        <label className="grid gap-1.5">流程／來源
          <input name="source" required maxLength={100} defaultValue={note?.section === 'incidents' ? note.source : ''} placeholder="例如：GitHub Pages 發布" className={FIELD} />
        </label>
        <label className="grid gap-1.5">發生時間
          <input name="occurredAt" type="datetime-local" required defaultValue={localDatetime(note?.section === 'incidents' ? note.occurredAt : undefined)} className={FIELD} />
        </label>
      </div>}
      <div className="grid gap-3 sm:grid-cols-2">
        {section === 'maintenance' && <label className="grid gap-1.5">類型
          <select name="category" defaultValue={note?.section === 'maintenance' ? note.category : NOTE_CATEGORIES[0]} className={FIELD}>
            {NOTE_CATEGORIES.map((category) => <option key={category}>{category}</option>)}
          </select>
        </label>}
        <label className="grid gap-1.5">狀態
          <select name="status" defaultValue={note?.status ?? NOTE_STATUSES[0]} className={FIELD}>
            {NOTE_STATUSES.map((status) => <option key={status}>{status}</option>)}
          </select>
        </label>
      </div>
      <label className="grid gap-1.5">{section === 'maintenance' ? '內容' : '異常內容／Log'}
        <textarea name="body" rows={8} required maxLength={30000} defaultValue={note?.body}
          placeholder={section === 'maintenance' ? '記下需求、重現步驟、驗收結果或下一步…' : '記下錯誤訊息、影響範圍與處理結果，或貼上 log…'}
          className={FIELD + ' resize-y leading-relaxed'} />
      </label>
      {error && <p role="alert" className="text-[var(--warn)]">{error}</p>}
      <div className="flex flex-wrap items-center gap-2">
        {note?.section === 'incidents' && <button type="button" className={SECONDARY} onClick={() => exportLog(note)}><ArrowDownToLine className="h-3.5 w-3.5" />匯出 log</button>}
        {note && <button type="button" className="px-2 py-2 text-xs text-[var(--warn)] hover:underline" onClick={async () => {
          if (!window.confirm('刪除「' + note.title + '」？')) return;
          setBusy(true);
          try {
            await onRemove(note);
            onClose('已刪除紀錄');
          } catch (cause) {
            setError(cause instanceof Error ? cause.message : '刪除失敗，請再試一次。');
          } finally { setBusy(false); }
        }}>刪除紀錄</button>}
        <button type="submit" className="ui-accent-btn ml-auto px-4 py-2.5 text-xs font-semibold disabled:opacity-50">{busy ? '處理中…' : '儲存紀錄'}</button>
      </div>
    </fieldset>
  </form>;
}

function localDatetime(value?: string) {
  const date = value ? new Date(value) : new Date();
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

function OutfitPromptEditor({ value, onSave }: { value: string; onSave: Props['onSavePrompt'] }) {
  const [draft, setDraft] = useState<{ value: string; base: string }>();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const text = draft?.value ?? value;
  const canSave = Boolean(draft && text.trim() && text.trim() !== value && !busy);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canSave || !draft) return;
    setBusy(true);
    setError('');
    try {
      await onSave(text.trim(), draft.base);
      setDraft(undefined);
      setNotice('已儲存 Prompt');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '儲存失敗，請再試一次。');
    } finally {
      setBusy(false);
    }
  }

  return <form className="ui-surface min-w-0" onSubmit={(event) => void submit(event)}>
    <div className="border-b border-[var(--border-subtle)] px-4 py-4 sm:px-5">
      <h2 className="ui-display text-2xl font-semibold">穿搭 Prompt</h2>
      <p className="mt-1 text-sm text-[var(--text-secondary)]">儲存在此瀏覽器的目前衣櫃。左側聊天室每次送出 AI 任務時會讀取已儲存的內容。</p>
    </div>
    <div className="grid gap-3 px-4 py-4 sm:px-5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <label htmlFor="outfit-prompt" className="text-sm font-semibold">Prompt 內容</label>
        <span className="ui-mono text-xs text-[var(--text-secondary)]">{text.length} / {MAX_OUTFIT_PROMPT}</span>
      </div>
      <textarea id="outfit-prompt" rows={11} required maxLength={MAX_OUTFIT_PROMPT} disabled={busy} value={text}
        className={FIELD + ' resize-y leading-relaxed'}
        onChange={(event) => {
          setDraft({ value: event.target.value, base: draft?.base ?? value });
          setNotice('');
          setError('');
        }} />
      <div className="flex flex-wrap items-center gap-3">
        {error && <p role="alert" className="text-sm text-[var(--warn)]">{error}</p>}
        {notice && <p role="status" className="text-sm text-[var(--accent)]">{notice}</p>}
        <button type="submit" disabled={!canSave} className="ui-accent-btn ml-auto px-4 py-2.5 text-sm font-semibold disabled:opacity-50">
          {busy ? '儲存中…' : '儲存 Prompt'}
        </button>
      </div>
    </div>
  </form>;
}

export function NotesView({ notes, initialSection, promptOwner, outfitPrompt, onSavePrompt, onSave, onRemove }: Props) {
  const [section, setSection] = useState<keyof typeof SECTIONS>(initialSection);
  const [category, setCategory] = useState<(typeof NOTE_CATEGORIES)[number] | ''>('');
  const [status, setStatus] = useState<SiteNote['status'] | ''>('');
  const [query, setQuery] = useState('');
  const [editor, setEditor] = useState<Editor | null>(
    () => window.innerWidth >= 800 ? { note: notes.find((note) => note.section === initialSection) } : null
  );
  const [notice, setNotice] = useState('');
  const editorRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (editor && window.innerWidth < 800) editorRef.current?.scrollIntoView({ block: 'nearest' });
  }, [editor]);

  const needle = query.trim().toLocaleLowerCase();
  const sectionNotes = notes.filter((note) => note.section === section);
  const filtered = sectionNotes.filter((note) =>
    (!category || note.section === 'maintenance' && note.category === category)
    && (!status || note.status === status)
    && [note.title, note.body, note.section === 'incidents' ? note.source : ''].some((text) => text.toLocaleLowerCase().includes(needle))
  ).sort((a, b) => noteTime(b).localeCompare(noteTime(a)));
  const close = (message?: string) => {
    setEditor(null);
    if (message) setNotice(message);
  };
  const open = (note?: SiteNote) => {
    setEditor({ note });
    setNotice('');
  };

  return <div className="mx-auto max-w-[1400px] space-y-4 pb-8">
    <header className="border-b border-[var(--border-subtle)] pb-3">
      <div className="flex flex-wrap items-end justify-between gap-2 py-2">
        <h1 className="ui-display text-3xl font-semibold sm:text-4xl">筆記</h1>
        <p className="text-[11px] text-[var(--text-secondary)]">此瀏覽器內共用</p>
      </div>
      <nav aria-label="筆記分類" className="flex flex-wrap gap-x-5">
        {(Object.keys(SECTIONS) as (keyof typeof SECTIONS)[]).map((key) => <button key={key} type="button" aria-pressed={section === key}
          onClick={() => { setSection(key); setCategory(''); setStatus(''); setQuery(''); setEditor(null); setNotice(''); }}
          className={'border-b-2 px-1 py-2 text-sm font-semibold ' + (section === key
            ? 'border-[var(--accent)] text-[var(--accent)]' : 'border-transparent text-[var(--text-secondary)] hover:text-[var(--accent)]')}>
          {SECTIONS[key]}
        </button>)}
      </nav>
    </header>
    {section === 'prompt' ? <OutfitPromptEditor key={promptOwner} value={outfitPrompt} onSave={onSavePrompt} /> : <>
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h2 className="ui-display text-2xl font-semibold">{SECTIONS[section]}</h2>
      <button type="button" className="ui-accent-btn inline-flex items-center gap-2 px-3.5 py-2 text-xs font-semibold" onClick={() => open()}>
        <FilePlus2 className="h-4 w-4" />{section === 'maintenance' ? '新增筆記' : '新增異常紀錄'}
      </button>
    </div>
    <div className="ui-subtle grid gap-3 p-3 sm:px-4 lg:grid-cols-[minmax(0,1fr)_minmax(220px,310px)] lg:items-center">
      <div className="space-y-2">
        {section === 'maintenance' && <Choice label="類型" value={category} options={NOTE_CATEGORIES} onChange={setCategory} />}
        <Choice label="狀態" value={status} options={NOTE_STATUSES} onChange={setStatus} />
      </div>
      <label className="relative block w-full">
        <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-[var(--text-secondary)]" />
        <input type="search" aria-label="搜尋紀錄" value={query} onChange={(e) => setQuery(e.target.value)}
          placeholder={section === 'maintenance' ? '搜尋標題或內容' : '搜尋標題、流程或 log'} className={FIELD + ' pl-9'} />
      </label>
    </div>
    {notice && <p role="status" className="ui-ok-soft px-3 py-2 text-xs">{notice}</p>}
    <div className="grid items-start gap-4 min-[800px]:grid-cols-[minmax(0,0.82fr)_minmax(0,1.18fr)]">
      <section aria-label="紀錄清單" className="ui-surface min-w-0">
        <header className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-4 py-3">
          <h3 className="flex items-center gap-2 text-sm font-semibold"><ClipboardList className="h-4 w-4 text-[var(--accent)]" />{section === 'maintenance' ? '筆記清單' : '異常清單'}</h3>
          <p className="ui-mono text-[11px] text-[var(--text-secondary)]">{filtered.length} / {sectionNotes.length} 筆</p>
        </header>
        {filtered.length ? <ul className="divide-y divide-[var(--border-subtle)]">
          {filtered.map((note) => <li key={note.id}>
            <button type="button" aria-pressed={editor?.note?.id === note.id} onClick={() => open(note)}
              className={'grid w-full gap-1.5 border-l-2 px-3.5 py-3 text-left transition-colors hover:bg-[var(--bg-elevated)] ' +
                (editor?.note?.id === note.id ? 'border-[var(--accent)] bg-[var(--accent-soft)]' : 'border-transparent')}>
              <span className="flex min-w-0 flex-wrap items-baseline gap-2">
                <span className="ui-mono shrink-0 text-[10px] text-[var(--text-secondary)]">{note.id}</span>
                <strong className="min-w-0 break-words text-sm">{note.title}</strong>
              </span>
              <span className="flex min-w-0 flex-wrap items-center gap-1.5">
                <span className="ui-pill max-w-full break-words bg-[var(--bg-subtle)] px-2 py-0.5 text-[11px]">{note.section === 'maintenance' ? note.category : note.source}</span>
                <Status value={note.status} />
                <time dateTime={noteTime(note)} className="ui-mono shrink-0 text-[10px] text-[var(--text-secondary)]">{dateFormat.format(new Date(noteTime(note)))}</time>
              </span>
              <span className="line-clamp-1 break-all text-xs text-[var(--text-secondary)]">{note.body}</span>
            </button>
          </li>)}
        </ul> : <p className="px-4 py-9 text-center text-xs text-[var(--text-secondary)]">{sectionNotes.length ? '沒有符合篩選的紀錄。' : '目前沒有紀錄。'}</p>}
      </section>
      {editor ? <section ref={editorRef} className="ui-surface min-w-0 scroll-mt-20">
        <NoteEditor key={editor.note ? editor.note.id + editor.note.updatedAt : section + '-new'} note={editor.note} section={section}
          onSave={onSave} onRemove={onRemove} onClose={close} />
      </section> : <div className="hidden ui-surface p-8 text-center text-sm text-[var(--text-secondary)] min-[800px]:block">選取紀錄即可查看與編輯。</div>}
    </div>
    </>}
  </div>;
}
