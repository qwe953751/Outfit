import type { CategoryType, OutfitProposal, OutfitSlot, SelectedConstraint, WardrobeItem } from '../types';
import { hexFromColorName } from './color.ts';
import { declinesCloset } from '../cloud/round.ts';
import {
  asksForOutfit,
  asksNewScene,
  explain,
  isColorLike,
  readScene,
  scoreLook,
  toPiece,
  type Piece,
  type SlotName,
  type StyleContext,
} from './stylist.ts';

/** 針對選中的那一套做調整；不是在調整這套就回 null，由呼叫端決定重新搭配或說明看不懂。 */
export interface Adjustment {
  reply: string;
  slots?: OutfitSlot[];
  reason?: string;
  changeNote?: string;
}

const SLOT_WORDS: { slot: SlotName; category: CategoryType; words: RegExp }[] = [
  { slot: '鞋履', category: '鞋', words: /鞋|靴/ },
  { slot: '下身', category: '褲裙', words: /褲|裙|下身/ },
  { slot: '外套', category: '外套', words: /外套|風衣|大衣|夾克/ },
  { slot: '疊穿', category: '上衣', words: /背心|疊穿|開襟/ },
  { slot: '包袋', category: '包', words: /包/ },
  { slot: '配件', category: '配件', words: /配件|皮帶|圍巾|帽子|手錶/ },
  { slot: '上衣', category: '上衣', words: /上衣|內搭|襯衫|T ?恤|素 ?T|毛衣|針織/i },
];

export const SLOT_CATEGORY: Record<SlotName, CategoryType> = {
  外套: '外套',
  上衣: '上衣',
  疊穿: '上衣',
  下身: '褲裙',
  鞋履: '鞋',
  包袋: '包',
  配件: '配件',
};

const slotFor = (item: WardrobeItem): SlotName => {
  if (item.category === '洋裝') return '下身';
  if (item.category === '上衣') return toPiece(item).needsBase ? '疊穿' : '上衣';
  return SLOT_WORDS.find((s) => s.category === item.category)!.slot;
};

function bigrams(text: string): Set<string> {
  const t = text.replace(/[\s「」，。、！？!?]/g, '');
  const out = new Set<string>();
  for (let i = 0; i < t.length - 1; i++) out.add(t.slice(i, i + 2));
  return out;
}

/** 從句子裡找使用者指的是哪一件；至少兩個詞段吻合才算，避免亂認。 */
export function findMentionedItem(text: string, items: WardrobeItem[]): WardrobeItem | undefined {
  const byId = items.find((i) => text.toUpperCase().includes(i.itemId));
  if (byId) return byId;
  const grams = bigrams(text);
  let best: { item: WardrobeItem; hits: number } | undefined;
  for (const item of items) {
    const name = bigrams(`${item.name}${item.color || ''}`);
    const hits = [...grams].filter((g) => name.has(g)).length;
    if (hits >= 2 && (!best || hits > best.hits)) best = { item, hits };
  }
  return best?.item;
}

export function adjustProposal(
  text: string,
  proposal: OutfitProposal,
  items: WardrobeItem[],
  constraints: SelectedConstraint[],
  ctx: StyleContext
): Adjustment | null {
  const version =
    proposal.versions.find((v) => v.version === proposal.currentVersion) ?? proposal.versions[0];
  const slots = version.slots;
  const command = text.replace(/^針對\s*\S+\s*#?\d*\s*/, '');
  const byId = new Map(items.map((i) => [i.itemId, i]));
  const locked = new Set(constraints.filter((c) => c.role !== 'candidate').map((c) => c.itemId));
  const wearable = items.filter((i) => i.wearStatus === '可穿');
  const scene = readScene({ ...ctx, prompt: `${ctx.prompt} ${command}` });

  const piecesOf = (list: OutfitSlot[]) =>
    list
      .map((s) => (s.itemId ? byId.get(s.itemId) : undefined))
      .filter((i): i is WardrobeItem => Boolean(i))
      .map(toPiece);
  const reasonFor = (list: OutfitSlot[]) =>
    explain(
      list
        .filter((s) => s.itemId && byId.has(s.itemId))
        .map((s) => ({ slot: s.slot, piece: toPiece(byId.get(s.itemId!)!) })),
      scene,
      ctx
    );
  const result = (next: OutfitSlot[], changeNote: string, reply: string): Adjustment => ({
    slots: next,
    changeNote,
    reason: reasonFor(next),
    reply,
  });
  const ownedSlot = (slot: SlotName, p: Piece): OutfitSlot => ({
    slot,
    itemId: p.itemId,
    label: p.name,
    status: 'in_closet',
  });
  const place = (slot: SlotName, piece: Piece): OutfitSlot[] => {
    const i = slots.findIndex((s) => s.slot === slot);
    const next = ownedSlot(slot, piece);
    return i >= 0 ? slots.map((s, idx) => (idx === i ? next : s)) : [...slots, next];
  };
  const bestFor = (slot: SlotName, pool: Piece[]): Piece | undefined => {
    const rest = piecesOf(slots.filter((s) => s.slot !== slot));
    return [...pool].sort(
      (a, b) => scoreLook([...rest, b], scene, ctx.today) - scoreLook([...rest, a], scene, ctx.today)
    )[0];
  };
  const inLook = new Set(slots.map((s) => s.itemId).filter(Boolean));

  /* 換掉某個部位 */
  if (/換/.test(command) && !/換(個|一個)?場合/.test(command)) {
    // 「把鞋換成白色的」：部位看整句，但「換成」後面的字用來指定款式。
    const target = SLOT_WORDS.find((s) => s.words.test(command));
    if (target) {
      const current = slots.find((s) => s.slot === target.slot);
      if (current?.itemId && locked.has(current.itemId)) {
        return { reply: `「${current.label}」是你設定的必穿，我沒有更換。要換的話，先在上方條件把它移除。` };
      }
      const wantsVest = target.slot === '疊穿';
      const pool = wearable
        .filter((i) => i.category === target.category && !inLook.has(i.itemId))
        .map(toPiece)
        .filter((p) => target.category !== '上衣' || p.needsBase === wantsVest);
      if (pool.length === 0) {
        return { reply: `衣櫃裡沒有其他可穿的${target.slot === '鞋履' ? '鞋' : target.slot}可以換，這套維持不變。` };
      }
      const wish = command.split(/換成|換為/)[1] ?? '';
      const wishHex = wish ? hexFromColorName(wish) : null;
      const named = wish
        ? findMentionedItem(wish, wearable.filter((i) => pool.some((p) => p.itemId === i.itemId)))
        : undefined;
      const tinted = wishHex ? pool.filter((p) => isColorLike(p, wishHex)) : [];
      if (wish && !named && wishHex && tinted.length === 0) {
        return { reply: `衣櫃裡找不到符合「${wish.trim()}」又可穿的單品，這套維持不變。` };
      }
      // 先輪沒試過的，全部試過才重複。
      const tried = new Set(proposal.versions.flatMap((v) => v.slots.map((s) => s.itemId)));
      const choices = tinted.length > 0 ? tinted : pool;
      const fresh = choices.filter((p) => !tried.has(p.itemId));
      const pick = named ? toPiece(named) : bestFor(target.slot, fresh.length > 0 ? fresh : choices)!;
      return result(
        place(target.slot, pick),
        `${target.slot}：${current?.label ?? '無'} → ${pick.name}`,
        `${proposal.code} 的${target.slot}換成「${pick.name}」，其他單品都沒動。`
      );
    }
  }

  /* 加上某件 */
  // 「怎麼搭上衣」是在問上衣怎麼搭，「參加」「加班」也不是加一件。
  if (/(?<![參更])加(?!班)|(?:搭|配)上(?!衣(?!櫃|櫥))/.test(command)) {
    const item = findMentionedItem(command, items);
    const kind = SLOT_WORDS.find((s) => s.words.test(command));
    if (item && item.wearStatus !== '可穿') {
      return { reply: `「${item.name}」目前是${item.wearStatus}，沒有加進這套。` };
    }
    if (item && inLook.has(item.itemId)) return { reply: `「${item.name}」已經在這套裡了。` };
    if (item || kind) {
      const slot = item ? slotFor(item) : kind!.slot;
      const pool = wearable
        .filter((i) => i.category === SLOT_CATEGORY[slot] && !inLook.has(i.itemId))
        .map(toPiece)
        .filter((p) => slot !== '疊穿' || p.needsBase);
      const pick = item ? toPiece(item) : bestFor(slot, pool);
      if (!pick) return { reply: `衣櫃裡沒有可以加的${slot}。` };
      const current = slots.find((s) => s.slot === slot);
      if (current?.itemId && locked.has(current.itemId)) {
        return { reply: `${slot}已經是必穿的「${current.label}」，我沒有替換。` };
      }
      return result(
        place(slot, pick),
        current ? `${slot}：${current.label} → ${pick.name}` : `加上${pick.name}`,
        current
          ? `這套原本的${slot}「${current.label}」改成「${pick.name}」。`
          : `已把「${pick.name}」加進 ${proposal.code}。`
      );
    }
  }

  /* 拿掉某件（骨架單品不能拿掉） */
  if (/拿掉|去掉|移除|脫掉|不要(?!從)/.test(command)) {
    const target = SLOT_WORDS.find((s) => s.words.test(command));
    const current = target && slots.find((s) => s.slot === target.slot);
    if (current) {
      if (current.itemId && locked.has(current.itemId)) {
        return { reply: `「${current.label}」是必穿，我沒有拿掉。` };
      }
      if (['上衣', '下身', '鞋履'].includes(current.slot)) {
        return { reply: `${current.slot}拿掉就不成套了。可以說「換${current.slot === '鞋履' ? '鞋' : current.slot}」改成別件。` };
      }
      return result(
        slots.filter((s) => s !== current),
        `拿掉${current.label}`,
        `已從 ${proposal.code} 拿掉「${current.label}」。`
      );
    }
  }

  /* 這套下雨能穿嗎 */
  if (/雨/.test(command) && /這套|嗎|能穿|怎麼辦/.test(command)) {
    const risky: string[] = [];
    const changes: string[] = [];
    let next = slots;
    for (const slot of ['外套', '鞋履'] as SlotName[]) {
      const current = next.find((s) => s.slot === slot);
      const item = current?.itemId ? byId.get(current.itemId) : undefined;
      if (!current || !item || toPiece(item).rainproof) continue;
      const pool = wearable
        .filter((i) => i.category === SLOT_CATEGORY[slot] && !inLook.has(i.itemId))
        .map(toPiece)
        .filter((p) => p.rainproof);
      const pick = locked.has(item.itemId) ? undefined : bestFor(slot, pool);
      if (pick) {
        next = next.map((s) => (s === current ? ownedSlot(slot, pick) : s));
        changes.push(`${slot}改成「${pick.name}」`);
      } else {
        risky.push(`「${item.name}」${locked.has(item.itemId) ? '是必穿所以沒換' : '沒有防水的可以換'}`);
      }
    }
    const tail = risky.length > 0 ? `${risky.join('；')}，記得帶傘。` : '';
    if (changes.length === 0) {
      return { reply: risky.length > 0 ? `這套沒有調整：${tail}` : '可以，這套的外層與鞋子都標示防水或耐雨。' };
    }
    return result(next, `雨天調整：${changes.join('、')}`, `雨天的話，${changes.join('、')}。${tail}`);
  }

  /* 太熱／太冷 */
  if (/太熱|怕熱|會熱/.test(command)) {
    const drop = (['疊穿', '外套'] as SlotName[])
      .map((n) => slots.find((s) => s.slot === n))
      .find((s) => s && !(s.itemId && locked.has(s.itemId)));
    if (!drop) return { reply: '這套能脫的都是必穿或已經是單層了，建議改選更薄的內搭。' };
    return result(
      slots.filter((s) => s !== drop),
      `減一層：拿掉${drop.label}`,
      `先拿掉「${drop.label}」，少一層會涼一點。`
    );
  }
  if (/太冷|怕冷|會冷/.test(command)) {
    for (const slot of ['外套', '疊穿'] as SlotName[]) {
      if (slots.some((s) => s.slot === slot)) continue;
      const pool = wearable
        .filter((i) => i.category === SLOT_CATEGORY[slot] && !inLook.has(i.itemId))
        .map(toPiece)
        .filter((p) => slot === '外套' || p.needsBase);
      const pick = bestFor(slot, pool);
      if (pick) return result(place(slot, pick), `加一層：${pick.name}`, `加上「${pick.name}」，多一層比較暖。`);
    }
    return { reply: '衣櫃裡沒有可以再加的外套或背心了。' };
  }

  /* 這套的某個部位怎麼搭：說明這套現在的搭法，不重配。 */
  if (/怎麼(?:搭|配|穿)|如何(?:搭|配)|(?:搭|配)(?:什麼|甚麼|哪)/.test(command) && !asksNewScene(command) &&
      SLOT_WORDS.some((s) => s.words.test(command))) {
    const general = slots.some((s) => !s.itemId);
    return {
      reply: `${proposal.code} 這樣搭：${slots.map((s) => `${s.slot}「${s.label}」${s.itemId ? '' : '（建議）'}`).join('、')}。` +
        (general ? '標「建議」的不在你的衣櫃，可以當成添購或替換的參考。' : ''),
    };
  }

  if (declinesCloset(command) && !asksForOutfit(command)) {
    return { reply: '「理想搭配」那組不限你的衣櫃，可以直接從那裡挑；只有「依我的衣櫃」會限定已入庫的單品。搭配沒有更動。' };
  }

  return null;
}
