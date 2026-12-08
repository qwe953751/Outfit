import type { AppData, UserProfile, WardrobeItem, Workspace } from '../types';
import {
  DEMO_CONSTRAINTS,
  DEMO_INSPIRATIONS,
  DEMO_PREFERENCES,
  DEMO_SAVED_OUTFITS,
  DEMO_WARDROBE,
  DEMO_WEAR_LOGS,
} from '../data/demoData.ts';

export const DEFAULT_OCCASION = '休閒聚餐';
export const DEFAULT_PROFILE: UserProfile = {
  profileId: 'USR-FRANK',
  displayName: 'Frank',
  avatarInitials: 'FR',
};

export function emptyWorkspace(): Workspace {
  return {
    items: [],
    inspirations: [],
    constraints: [],
    proposals: [],
    messages: [],
    preferences: [],
    savedOutfits: [],
    wearLogs: [],
    occasion: DEFAULT_OCCASION,
  };
}

export function demoWorkspace(): Workspace {
  return {
    ...emptyWorkspace(),
    items: DEMO_WARDROBE,
    inspirations: DEMO_INSPIRATIONS,
    constraints: DEMO_CONSTRAINTS,
    preferences: DEMO_PREFERENCES,
    savedOutfits: DEMO_SAVED_OUTFITS,
    wearLogs: DEMO_WEAR_LOGS,
  };
}

export function initialAppData(): AppData {
  return {
    schemaVersion: 2,
    savedAt: '',
    currentUserId: DEFAULT_PROFILE.profileId,
    profiles: [DEFAULT_PROFILE],
    workspaces: { [DEFAULT_PROFILE.profileId]: demoWorkspace() },
  };
}

/** 用本地時區的日期；toISOString 在台灣早上 8 點前會變成昨天。 */
export function localDate(d = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function localTime(d = new Date()): string {
  return d.toTimeString().slice(0, 5);
}

/** 取既有編號的最大值 +1，刪除或封存中間的項目也不會撞號。 */
export function nextId(prefix: string, existing: Iterable<string>, offset = 0): string {
  let max = 0;
  for (const id of existing) {
    const m = id.startsWith(`${prefix}-`) ? /^(\d+)/.exec(id.slice(prefix.length + 1)) : null;
    if (m) max = Math.max(max, Number(m[1]));
  }
  return `${prefix}-${String(max + 1 + offset).padStart(4, '0')}`;
}

export function allPhotoIds(ws: Workspace): string[] {
  return [...ws.items, ...ws.inspirations].flatMap((e) => e.photos.map((p) => p.photoId));
}

const DEMO_ITEMS = new Map(DEMO_WARDROBE.map((i) => [i.itemId, i]));
const DEMO_INSPIRATION_IDS = new Set(DEMO_INSPIRATIONS.map((i) => i.inspirationId));
const DEMO_PREFERENCE_RULES = new Map(DEMO_PREFERENCES.map((p) => [p.preferenceId, p.rule]));
const DEMO_OUTFITS = new Map(DEMO_SAVED_OUTFITS.map((o) => [o.outfitId, o.title]));
const DEMO_WEARS = new Map(DEMO_WEAR_LOGS.map((w) => [w.wearId, w.notes]));

const isBundled = (url?: string) => /^(\.\/)?images\//.test(url || '');

/** 示範單品：編號相同、名稱沒改過、也沒有補上使用者自己的照片。 */
export function isDemoItem(item: WardrobeItem): boolean {
  const seed = DEMO_ITEMS.get(item.itemId);
  return Boolean(seed) && seed!.name === item.name && item.photos.every((p) => isBundled(p.url));
}

export function hasDemoContent(ws: Workspace): boolean {
  return ws.items.some(isDemoItem);
}

/** 只移除示範內容；使用者新增或改過的資料，以及它們引用到的單品，全部保留。 */
export function removeDemoContent(ws: Workspace): Workspace {
  const savedOutfits = ws.savedOutfits.filter((o) => DEMO_OUTFITS.get(o.outfitId) !== o.title);
  const wearLogs = ws.wearLogs.filter((w) => DEMO_WEARS.get(w.wearId) !== w.notes);
  const referenced = referencedItemIds({ savedOutfits, wearLogs });
  const items = ws.items.filter((i) => !isDemoItem(i) || referenced.has(i.itemId));
  const kept = new Set(items.map((i) => i.itemId));
  const usedInspirations = new Set(
    [...savedOutfits, ...wearLogs].map((x) => x.inspirationId).filter(Boolean)
  );
  const inspirations = ws.inspirations.filter(
    (i) =>
      !DEMO_INSPIRATION_IDS.has(i.inspirationId) ||
      !i.photos.every((p) => isBundled(p.url)) ||
      usedInspirations.has(i.inspirationId)
  );
  return {
    ...ws,
    items,
    inspirations,
    savedOutfits,
    wearLogs,
    preferences: ws.preferences.filter((p) => DEMO_PREFERENCE_RULES.get(p.preferenceId) !== p.rule),
    constraints: ws.constraints.filter((c) => kept.has(c.itemId)),
    proposals: [],
    selectedProposalId: undefined,
    run: undefined,
    attachedInspirationId: inspirations.some((i) => i.inspirationId === ws.attachedInspirationId)
      ? ws.attachedInspirationId
      : undefined,
  };
}

export function referencedItemIds(ws: Pick<Workspace, 'savedOutfits' | 'wearLogs'>): Set<string> {
  const ids = new Set<string>();
  ws.savedOutfits.forEach((o) => o.slots.forEach((s) => s.itemId && ids.add(s.itemId)));
  ws.wearLogs.forEach((w) => w.itemIds.forEach((id) => ids.add(id)));
  return ids;
}
