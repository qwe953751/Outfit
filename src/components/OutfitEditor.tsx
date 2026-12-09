import { useState, type FormEvent } from 'react';
import { SLOT_CATEGORY } from '../engine/followup';
import type { InspirationItem, OutfitSlot, SavedOutfit, WardrobeItem } from '../types';

const FIELD = 'w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-xs';

interface Props {
  outfit: SavedOutfit;
  items: WardrobeItem[];
  inspirations: InspirationItem[];
  onSave: (outfit: SavedOutfit) => Promise<void>;
  onClose: () => void;
}

export function OutfitEditor({ outfit, items, inspirations, onSave, onClose }: Props) {
  const [draft, setDraft] = useState(outfit);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const replace = (index: number, itemId: string) => {
    const item = items.find((i) => i.itemId === itemId);
    setDraft((prev) => ({
      ...prev,
      slots: prev.slots.map((slot, i): OutfitSlot => {
        if (i !== index) return slot;
        if (!item) return outfit.slots[index];
        return { slot: slot.slot, itemId, label: item.name, status: 'in_closet' };
      }),
    }));
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (saving || !draft.title.trim() || !draft.occasion.trim()) return;
    setSaving(true);
    setError('');
    try {
      await onSave({ ...draft, title: draft.title.trim(), occasion: draft.occasion.trim(), notes: draft.notes.trim() });
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : '搭配儲存失敗，請重試');
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={submit} className="space-y-3 border-t border-[var(--border-subtle)] pt-3">
      <fieldset disabled={saving} className="grid min-w-0 gap-2 text-xs sm:grid-cols-2">
        <label className="grid gap-1">搭配名稱
          <input className={FIELD} required value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} />
        </label>
        <label className="grid gap-1">搭配場合
          <input className={FIELD} required value={draft.occasion} onChange={(e) => setDraft({ ...draft, occasion: e.target.value })} />
        </label>
        <label className="grid gap-1 sm:col-span-2">關聯靈感
          <select className={FIELD} value={draft.inspirationId ?? ''}
            onChange={(e) => setDraft({ ...draft, inspirationId: e.target.value || undefined })}>
            <option value="">無</option>
            {inspirations.map((ins) => <option key={ins.inspirationId} value={ins.inspirationId}>{ins.title}</option>)}
          </select>
        </label>
        {draft.slots.map((slot, index) => {
          const original = outfit.slots[index];
          const used = new Set(draft.slots.filter((_, i) => i !== index).map((s) => s.itemId));
          const category = items.find((i) => i.itemId === original.itemId)?.category ?? SLOT_CATEGORY[slot.slot];
          const options = items.filter((item) =>
            item.itemId !== original.itemId && !used.has(item.itemId) && item.wearStatus === '可穿' &&
            item.category === category
          );
          return (
            <label key={index} className="grid gap-1">
              修改{slot.slot}
              <select className={FIELD} value={slot.itemId === original.itemId ? '' : slot.itemId ?? ''}
                onChange={(e) => replace(index, e.target.value)}>
                <option value="" disabled={Boolean(original.itemId && used.has(original.itemId))}>保留 {original.label}</option>
                {options.map((item) => <option key={item.itemId} value={item.itemId}>{item.name}</option>)}
              </select>
            </label>
          );
        })}
        <label className="grid gap-1 sm:col-span-2">搭配備註
          <textarea rows={3} className={FIELD} value={draft.notes} onChange={(e) => setDraft({ ...draft, notes: e.target.value })} />
        </label>
      </fieldset>
      {error && <p role="alert" className="text-xs text-[var(--warn)]">{error}</p>}
      <div className="flex flex-wrap justify-end gap-2">
        <button type="button" disabled={saving} onClick={onClose} className="ui-pill border border-[var(--border-subtle)] px-3 py-1.5 text-xs">取消編輯</button>
        <button type="submit" disabled={saving || !draft.title.trim() || !draft.occasion.trim()}
          className="ui-accent-btn px-3 py-1.5 text-xs font-semibold disabled:opacity-50">
          {saving ? '儲存中…' : '儲存搭配變更'}
        </button>
      </div>
    </form>
  );
}
