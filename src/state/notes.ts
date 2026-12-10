import type { SiteNote, SiteNoteContent } from '../types';
import { nextId } from './workspace.ts';

export const NOTE_STATUSES = ['待處理', '處理中', '待確認', '已完成'] as const;
export const NOTE_CATEGORIES = ['功能', 'Bug', '待驗證'] as const;

export function isSiteNote(value: unknown): value is SiteNote {
  if (!value || typeof value !== 'object') return false;
  const note = value as SiteNote;
  return typeof note.id === 'string' && typeof note.title === 'string' && typeof note.body === 'string'
    && typeof note.author === 'string' && Number.isFinite(Date.parse(note.updatedAt))
    && NOTE_STATUSES.includes(note.status)
    && (note.section === 'maintenance' && NOTE_CATEGORIES.includes(note.category)
      || note.section === 'incidents' && typeof note.source === 'string' && Number.isFinite(Date.parse(note.occurredAt)));
}

export function saveSiteNote(notes: SiteNote[], content: SiteNoteContent, author: string, previous?: SiteNote): SiteNote[] {
  const current = previous && notes.find((note) => note.id === previous.id);
  if (previous && current?.updatedAt !== previous.updatedAt) throw new Error('紀錄已變更，請重新開啟後再編輯。');
  const note: SiteNote = {
    ...content, id: current?.id ?? nextId('NOTE', notes.map((entry) => entry.id)),
    author: current?.author ?? author,
    updatedAt: new Date(Math.max(Date.now(), current ? Date.parse(current.updatedAt) + 1 : 0)).toISOString(),
  };
  if (!isSiteNote(note) || !note.title.trim() || !note.body.trim()
    || (note.section === 'incidents' && !note.source.trim())) throw new Error('請填寫完整紀錄。');
  return [note, ...notes.filter((entry) => entry.id !== note.id)];
}
