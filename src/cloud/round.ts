import type { InspirationItem, OutfitProposal, PhotoRecord, ProposalVersion, SelectedConstraint, WardrobeItem, Workspace } from '../types';
import {
  ADJUSTMENT, GARMENTS, GARMENT_COLORS, MAX_PHOTOS, SHOE_ONLY, SLOT_CATEGORIES, USE_CLOSET, mentionsEvent, type SlotName,
} from '../../supabase/functions/outfit-sync/chat-contract.mjs';
import { isStoredPhoto, photoKey } from './rows.ts';

export type RoundScope = 'general' | 'selected' | 'closet';
export interface RoundPhoto { id: string; entityType: string; entityId: string; role: string; fileId: string; hash: string }

/** 這一輪要交給模型的範圍。送出前顯示給使用者看，送出時照這份內容派工。 */
export interface Round {
  kind: 'generate' | 'followup';
  scope: RoundScope;
  itemIds: string[];
  constraints: SelectedConstraint[];
  inspiration?: InspirationItem;
  /** 續聊的原版本裡，能交給模型核對的部位。其餘部位由網站保留。 */
  target?: ReturnType<typeof targetOf>;
  textOnly: boolean;
  photos: RoundPhoto[];
  /** 範圍裡還沒有可用預覽圖的單品或靈感名稱；有的話這輪不能附照片。 */
  missing: string[];
  tooMany: boolean;
  /** 會先查活動場次與 dress code。 */
  lookup: boolean;
}

const PARTS: [RegExp, SlotName[]][] = [
  [/鞋|靴/u, ['鞋履']],
  [/外套|大衣|夾克|風衣/u, ['外套']],
  [/褲|裙|下身/u, ['下身']],
  [/上衣|襯衫|T\s?恤|針織|毛衣|洋裝|內搭/iu, ['上衣', '疊穿']],
  [/包包|包袋|背包|提袋|(?:換|加|配)[^，。]{0,4}包/u, ['包袋']],
  [/配件|帽|圍巾|皮帶|項鍊|手錶/u, ['配件']],
];

/** 「不需要從衣櫃」「不用衣櫃裡的」「別穿自己的衣服」。「要不要從衣櫃挑」是在問，不算。 */
const NOT_CLOSET = /(?<!要(?=不要)|需(?=不需)|想(?=不想)|用(?=不用))(?:不(?:一定)?(?:需要?|要|用|必|想|限|從|看|穿)|別|免|無須|無需|毋須|沒有?要)(?:再|只|去|從|用|看|挑|拿|選|穿|搭|限|於|在|我|自己|的|現有)*(?:衣櫃|衣櫥|衣服|單品)(?:裡|裏|內|中)?/gu;
export const declinesCloset = (prompt: string) => prompt.search(NOT_CLOSET) >= 0;
/** 先拿掉否定的那一段，剩下的還有說要用自己的衣服才算。 */
const wantsCloset = (prompt: string) => USE_CLOSET.test(prompt.replace(NOT_CLOSET, ''));

const wearable = (items: WardrobeItem[]) => items.filter((item) => item.wearStatus === '可穿');

/** 可穿的衣櫃單品送編號，標準化的一般穿法送類型與色系。未入庫或不可穿的部位只附文字說明。 */
function targetOf(code: string, version: ProposalVersion, itemIds: Set<string>) {
  const slots: { slot: SlotName; itemId: string; garment?: string; color?: string; label?: string }[] = [];
  const others: string[] = [];
  for (const { slot, itemId, garment = '', garmentColor = '', label } of version.slots) {
    if (slots.some((entry) => entry.slot === slot)) others.push(slot + '：' + label);
    else if (itemId && itemIds.has(itemId)) slots.push({ slot, itemId });
    else if (!itemId && GARMENTS[slot].includes(garment) && Object.hasOwn(GARMENT_COLORS, garmentColor)) {
      slots.push({ slot, itemId: '', garment, color: garmentColor, label });
    } else others.push(slot + '：' + label);
  }
  return { version: version.version, code, slots, others };
}

/** 續聊要帶哪些單品：問看法只帶原套；改部位時加上那個部位、指定或點名的可穿單品，沒說部位就帶全部可穿單品。 */
function followupItems(ws: Workspace, prompt: string, version: ProposalVersion, closet: boolean) {
  const keep = new Set(version.slots.flatMap((slot) => slot.itemId ? [slot.itemId] : []));
  const items = wearable(ws.items);
  // 整套都是一般穿法、也沒說要用自己的衣櫃，就繼續給一般建議。
  if (!ADJUSTMENT.test(prompt) || (!keep.size && !closet && !ws.constraints.length)) return items.filter((item) => keep.has(item.itemId));
  const shoeOnly = SHOE_ONLY.test(prompt);
  const parts = shoeOnly ? (['鞋履'] as SlotName[]) : PARTS.flatMap(([words, slots]) => words.test(prompt) ? slots : []);
  const categories = new Set(parts.flatMap((slot) => SLOT_CATEGORIES[slot]));
  const picked = new Set(shoeOnly ? [] : ws.constraints.map((entry) => entry.itemId));
  const named = (item: WardrobeItem) => (item.name.trim() !== '' && prompt.includes(item.name)) ||
    (/這件|指定/u.test(prompt) && picked.has(item.itemId) && !keep.has(item.itemId));
  const everything = !categories.size && (keep.size > 0 || closet) && !items.some(named);
  return items.filter((item) => everything || keep.has(item.itemId) || picked.has(item.itemId) || named(item) || categories.has(item.category));
}

export interface RoundRequest {
  prompt: string;
  /** 續聊的目標卡片；沒有就是新一輪。 */
  target?: { proposal: OutfitProposal; version: ProposalVersion };
  /** 使用者打開「用我的衣櫃搭」。問題裡明講也算。 */
  closet?: boolean;
  /** 改用文字條件：不附任何照片。 */
  textOnly?: boolean;
  /** 使用者關掉活動查證。 */
  skipLookup?: boolean;
}

export function planRound(ws: Workspace, { prompt, target, closet = false, textOnly = false, skipLookup = false }: RoundRequest): Round {
  const fromCloset = closet || wantsCloset(prompt);
  let scope: RoundScope;
  let items: WardrobeItem[];
  let inspiration = ws.inspirations.find((entry) => entry.inspirationId === ws.attachedInspirationId);
  let noPhotos = textOnly;
  if (target) {
    items = followupItems(ws, prompt, target.version, fromCloset);
    if (!/靈感|參考圖|這張圖/u.test(prompt)) inspiration = undefined;
    // 問看法用文字就夠，不用等照片。
    noPhotos ||= !ADJUSTMENT.test(prompt) && !inspiration;
    scope = items.length ? 'selected' : 'general';
  } else if (fromCloset) {
    items = wearable(ws.items);
    scope = 'closet';
  } else {
    const picked = new Set(ws.constraints.map((entry) => entry.itemId));
    items = wearable(ws.items).filter((item) => picked.has(item.itemId));
    scope = items.length ? 'selected' : 'general';
  }

  const ids = new Set(items.map((item) => item.itemId));
  const kept = new Set(target?.version.slots.map((slot) => slot.itemId));
  const manifest = (entityType: string, entityId: string, entries: PhotoRecord[]) => entries.map((photo): RoundPhoto => ({
    id: photo.photoId, entityType, entityId, role: photo.role, fileId: photo.previewFileId ?? '', hash: photoKey(photo.url),
  }));
  const photos = noPhotos ? [] : [
    ...items.flatMap((item) => manifest('item', item.itemId, item.photos)),
    ...(inspiration ? manifest('inspiration', inspiration.inspirationId, inspiration.photos) : []),
  ];
  const ready = new Map<string, boolean>();
  for (const { entityId, fileId, hash } of photos) {
    ready.set(entityId, ready.get(entityId) !== false && Boolean(fileId) && isStoredPhoto(hash));
  }
  return {
    kind: target ? 'followup' : 'generate', scope, inspiration, photos, textOnly: noPhotos,
    itemIds: [...ids],
    // 續聊時，原套沒有的指定單品當優先參考；硬性要求會讓「只換鞋」這類調整永遠配不出來。
    constraints: ws.constraints.filter((entry) => ids.has(entry.itemId))
      .map((entry) => !target || kept.has(entry.itemId) ? entry : { ...entry, role: 'candidate' }),
    target: target && targetOf(target.proposal.code, target.version, ids),
    missing: noPhotos ? [] : [
      ...items.filter((item) => !ready.get(item.itemId)).map((item) => item.name),
      ...(inspiration && !ready.get(inspiration.inspirationId) ? [inspiration.title] : []),
    ],
    tooMany: photos.length > MAX_PHOTOS, lookup: !target && !skipLookup && mentionsEvent(prompt),
  };
}

/** 送出範圍的說明，直接顯示在輸入欄上方。 */
export function describeRound(round: Round): string {
  const parts = [
    round.scope === 'closet' ? `完整可穿衣櫃 ${round.itemIds.length} 件`
      : round.itemIds.length ? `${round.kind === 'followup' ? '這套與可換單品' : '選定單品'} ${round.itemIds.length} 件` : '',
    round.inspiration ? '靈感 1 則' : '',
  ].filter(Boolean);
  const pictures = round.photos.length ? `${round.photos.length} 張照片` : '不附照片';
  return `${parts.length ? parts.join('、') : '只送文字條件'}，${pictures}`;
}

export interface RoundBlock { text: string; /** 改用文字條件就能送出。 */ textOnly: boolean }

/** 這輪現在能不能送。純文字條件不看同步和照片；無關的缺圖不會擋。 */
export function roundBlock(round: Round, { synced, photos }: { synced: boolean; photos: boolean }): RoundBlock | undefined {
  if (round.scope === 'closet' && !round.itemIds.length) {
    return { text: '衣櫃裡還沒有可穿的單品，請先入庫，或關掉「用我的衣櫃搭」。', textOnly: false };
  }
  if ((round.itemIds.length || round.inspiration) && !synced) {
    return { text: '這輪會用到衣櫃紀錄，請等 Google 同步完成再送出。', textOnly: false };
  }
  if (round.textOnly) return undefined;
  if (round.tooMany) {
    return { text: `這輪有 ${round.photos.length} 張照片，超過 ${MAX_PHOTOS} 張上限。請縮小範圍，或改用文字條件。`, textOnly: true };
  }
  if ((round.itemIds.length || round.inspiration) && !photos) {
    return { text: '還沒授權 Google 照片，模型看不到圖。可到「Google 雲端」授權，或改用文字條件。', textOnly: true };
  }
  if (round.missing.length) {
    const names = round.missing.slice(0, 3).map((name) => `「${name}」`).join('、');
    const rest = round.missing.length > 3 ? `等 ${round.missing.length} 件` : '';
    return { text: `${names}${rest}還沒有同步好的照片。請先同步或補拍，或改用文字條件。`, textOnly: true };
  }
  return undefined;
}
