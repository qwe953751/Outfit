import type { AppData, CategoryType, InspirationItem, OutfitSlot, SavedOutfit, UserProfile, WardrobeItem, WearStatus, Workspace } from '../types';
import {
  DEMO_CONSTRAINTS,
  DEMO_INSPIRATIONS,
  DEMO_PREFERENCES,
  DEMO_SAVED_OUTFITS,
  DEMO_WARDROBE,
  DEMO_WEAR_LOGS,
} from '../data/demoData.ts';

export const DEFAULT_OCCASION = '休閒聚餐';
/** v5 以前預設的使用者；升級時對應到帳號 frank。 */
export const DEFAULT_PROFILE: UserProfile = {
  profileId: 'USR-FRANK',
  displayName: 'Frank',
  avatarInitials: 'FR',
};
/** 沒有登入時的使用者：每台都有，不用密碼，衣櫃從示範資料開始，只存在這台。 */
export const GUEST_PROFILE: UserProfile = {
  profileId: 'USR-GUEST',
  displayName: '訪客',
  avatarInitials: '訪',
};
export const isGuest = (profileId: string) => profileId === GUEST_PROFILE.profileId;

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
    schemaVersion: 8,
    savedAt: '',
    currentUserId: GUEST_PROFILE.profileId,
    profiles: [GUEST_PROFILE],
    workspaces: { [GUEST_PROFILE.profileId]: demoWorkspace() },
    notes: [],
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

export const hasPendingSlots = (slots: OutfitSlot[]) => slots.some((slot) => slot.status === 'unowned_pending');

export function outfitsWithInspirationCounts(ws: Workspace, savedOutfits: SavedOutfit[]): Workspace {
  const counts = new Map<string, number>();
  for (const { inspirationId } of savedOutfits) {
    if (inspirationId) counts.set(inspirationId, (counts.get(inspirationId) ?? 0) + 1);
  }
  return {
    ...ws,
    savedOutfits,
    inspirations: ws.inspirations.map((ins: InspirationItem) => ({
      ...ins, linkedOutfitCount: counts.get(ins.inspirationId) ?? 0,
    })),
  };
}

export function normalizeWebUrl(raw: string, label = '連結'): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (!/^https?:\/\//i.test(trimmed)) {
    throw new Error(`${label}須以 https:// 或 http:// 開頭`);
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`${label}格式不正確`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`${label}須以 https:// 或 http:// 開頭`);
  }
  return parsed.href;
}

export function isSafeWebUrl(raw?: string): raw is string {
  if (!raw) return false;
  try {
    const { protocol } = new URL(raw);
    return protocol === 'http:' || protocol === 'https:';
  } catch {
    return false;
  }
}

export function removeItemPhoto(item: WardrobeItem, photoId: string): WardrobeItem {
  if (!item.photos.some((p) => p.photoId === photoId)) return item;
  const remaining = item.photos.filter((p) => p.photoId !== photoId);
  if (remaining.length === 0) {
    throw new Error('單品至少須保留 1 張照片，請先補新照片再刪除');
  }
  const deletingMain = item.mainPhotoId === photoId || !remaining.some((p) => p.photoId === item.mainPhotoId);
  const nextMainId = deletingMain ? remaining[0].photoId : item.mainPhotoId;
  const photos = remaining.map((p) =>
    p.photoId === nextMainId
      ? { ...p, role: '主圖' as const }
      : p.role === '主圖'
        ? { ...p, role: '細節' as const }
        : p
  );
  return { ...item, mainPhotoId: nextMainId, photos };
}

export function itemMatchesQuery(item: WardrobeItem, query: string): boolean {
  const haystack = [item.name, item.itemId, item.category, item.color, item.fit, item.brand, item.collaboration ?? '', item.productCode ?? '', item.location, item.officialUrl ?? '', ...item.tags]
    .join(' ').toLowerCase();
  return query.trim().toLowerCase().split(/\s+/).every((word) => haystack.includes(word));
}

export type WardrobeFacetKey = 'color' | 'fit' | 'brand' | 'collaboration';

export interface WardrobeFilterCriteria {
  categories: CategoryType[];
  status: '全部' | WearStatus;
  query: string;
  color: string;
  fit: string;
  brand: string;
  collaboration?: string;
}

export function wardrobeFilterOptions(items: WardrobeItem[], key: WardrobeFacetKey): string[] {
  const values = new Set<string>();
  for (const item of items) {
    const value = (item[key] ?? '').trim();
    if (value) values.add(value);
  }
  return [...values].sort((a, b) => a.localeCompare(b, 'zh-Hant'));
}

export function filterWardrobeItems(items: WardrobeItem[], criteria: WardrobeFilterCriteria): WardrobeItem[] {
  const color = criteria.color.trim();
  const fit = criteria.fit.trim();
  const brand = criteria.brand.trim();
  const collaboration = (criteria.collaboration ?? '').trim();
  return items.filter((item) => {
    if (criteria.categories.length > 0 && !criteria.categories.includes(item.category)) {
      return false;
    }
    if (criteria.status !== '全部' && item.wearStatus !== criteria.status) {
      return false;
    }
    if (color && (item.color ?? '').trim() !== color) return false;
    if (fit && (item.fit ?? '').trim() !== fit) return false;
    if (brand && (item.brand ?? '').trim() !== brand) return false;
    if (collaboration && (item.collaboration ?? '').trim() !== collaboration) return false;
    return itemMatchesQuery(item, criteria.query);
  });
}

const DEMO_ITEMS = new Map(DEMO_WARDROBE.map((i) => [i.itemId, i]));
const DEMO_PREFERENCE_RULES = new Map(DEMO_PREFERENCES.map((p) => [p.preferenceId, p.rule]));
const DEMO_OUTFITS = new Map(DEMO_SAVED_OUTFITS.map((o) => [o.outfitId, o]));
const DEMO_WEARS = new Map(DEMO_WEAR_LOGS.map((w) => [w.wearId, w.notes]));

const isBundled = (url?: string) => /^(\.\/)?images\//.test(url || '');

/** 編輯過的示範卡會視為使用者資料。 */
export function isDemoItem(item: WardrobeItem): boolean {
  const seed = DEMO_ITEMS.get(item.itemId);
  const fields = ['name', 'category', 'color', 'colorHex', 'fit', 'brand', 'size', 'material', 'location', 'wearStatus', 'mainPhotoId'] as const;
  return Boolean(seed && fields.every((key) => seed[key] === item[key]) &&
    (seed.collaboration ?? '') === (item.collaboration ?? '') &&
    (seed.productCode ?? '') === (item.productCode ?? '') &&
    (seed.officialUrl ?? '') === (item.officialUrl ?? '') &&
    seed.tags.join() === item.tags.join() && !item.feedback &&
    seed.photos.length === item.photos.length &&
    item.photos.every((p) => isBundled(p.url)));
}

export function hasDemoContent(ws: Workspace): boolean {
  return ws.items.some(isDemoItem) || ws.inspirations.some(isDemoInspiration);
}

function isDemoInspiration(i: InspirationItem): boolean {
  return DEMO_INSPIRATIONS.some((seed) =>
    seed.inspirationId === i.inspirationId &&
    seed.title === i.title && seed.notes === i.notes &&
    seed.sourceName === i.sourceName && seed.sourceUrl === i.sourceUrl &&
    !i.occasion && seed.tags.join() === i.tags.join() &&
    seed.mainPhotoId === i.mainPhotoId && i.photos.every((p) => isBundled(p.url))
  );
}

/** 只移除示範內容；使用者新增或改過的資料，以及它們引用到的單品，全部保留。 */
export function removeDemoContent(ws: Workspace): Workspace {
  const wearLogs = ws.wearLogs.filter((w) => DEMO_WEARS.get(w.wearId) !== w.notes);
  const usedOutfits = new Set(wearLogs.map((log) => log.outfitId));
  const savedOutfits = ws.savedOutfits.filter((outfit) => {
    const seed = DEMO_OUTFITS.get(outfit.outfitId);
    return !seed || usedOutfits.has(outfit.outfitId) || outfit.title !== seed.title ||
      outfit.occasion !== seed.occasion || outfit.notes !== seed.notes ||
      outfit.inspirationId !== seed.inspirationId || Boolean(outfit.feedback) ||
      JSON.stringify(outfit.slots) !== JSON.stringify(seed.slots);
  });
  const referenced = referencedItemIds({ savedOutfits, wearLogs });
  const items = ws.items.filter((i) => !isDemoItem(i) || referenced.has(i.itemId));
  const kept = new Set(items.map((i) => i.itemId));
  const usedInspirations = new Set(
    [...savedOutfits, ...wearLogs].map((x) => x.inspirationId).filter(Boolean)
  );
  const inspirations = ws.inspirations.filter((i) =>
    !isDemoInspiration(i) || usedInspirations.has(i.inspirationId)
  );
  return outfitsWithInspirationCounts({
    ...ws,
    items,
    inspirations,
    wearLogs,
    preferences: ws.preferences.filter((p) => DEMO_PREFERENCE_RULES.get(p.preferenceId) !== p.rule),
    constraints: ws.constraints.filter((c) => kept.has(c.itemId)),
    proposals: [],
    selectedProposalId: undefined,
    run: undefined,
    workerChat: undefined,
    chatRetry: undefined,
    attachedInspirationId: inspirations.some((i) => i.inspirationId === ws.attachedInspirationId)
      ? ws.attachedInspirationId
      : undefined,
  }, savedOutfits);
}

/**
 * 新對話：清掉訊息、這輪搭配與重試內容，下一題不會帶到舊的對話。
 * 衣櫃、必穿單品、場合、偏好和已存的搭配保留。還有任務在跑時不清，免得結果回來找不到位置。
 */
export function startConversation(ws: Workspace): Workspace {
  if (ws.workerChat) return ws;
  return { ...ws, messages: [], proposals: [], selectedProposalId: undefined, run: undefined, chatRetry: undefined };
}

export function referencedItemIds(ws: Pick<Workspace, 'savedOutfits' | 'wearLogs'>): Set<string> {
  const ids = new Set<string>();
  ws.savedOutfits.forEach((o) => o.slots.forEach((s) => s.itemId && ids.add(s.itemId)));
  ws.wearLogs.forEach((w) => w.itemIds.forEach((id) => ids.add(id)));
  return ids;
}
