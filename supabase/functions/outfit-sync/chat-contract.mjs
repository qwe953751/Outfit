export const WORKER_VERSION = 2;
export const isReaderUrl = (url) => typeof url === 'string' && /^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec$/.test(url);
export const MAX_PHOTOS = 500;
export const MAX_PROMPT = 1200;
export const MAX_PROPOSALS = 7;
export const APPDATA_SCOPE = 'https://www.googleapis.com/auth/drive.appdata';
export const isPhotoHash = (value) => /^[0-9a-f]{64}$/.test(value);
export const isDriveId = (value) => /^[A-Za-z0-9_-]{10,200}$/.test(value);

export const SLOT_CATEGORIES = {
  上衣: ['上衣', '洋裝'],
  下身: ['褲裙'],
  外套: ['外套'],
  疊穿: ['外套', '上衣'],
  鞋履: ['鞋'],
  包袋: ['包'],
  配件: ['配件'],
};
export const SHOE_ONLY = /只\s*(?:要|想)?\s*(?:換|改|調整|替換)\s*(?:這雙)?\s*鞋/u;

const string = { type: 'string' };
const object = (properties) => ({
  type: 'object', additionalProperties: false, properties, required: Object.keys(properties),
});
export const RESULT_SCHEMA = object({
  reply: string,
  proposals: {
    type: 'array',
    items: object({
      title: string,
      style: string,
      reason: string,
      slots: {
        type: 'array',
        items: object({ slot: { type: 'string', enum: Object.keys(SLOT_CATEGORIES) }, itemId: string }),
      },
    }),
  },
});

function validText(value, max) {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= max;
}

export function validateSlots(slots, items, constraints, { complete = false } = {}) {
  if (!Array.isArray(slots) || slots.length === 0 || slots.length > Object.keys(SLOT_CATEGORIES).length) return false;
  const byId = new Map(items.map((item) => [item.item_id, item]));
  const bySlot = new Map();
  const used = new Set();
  for (const entry of slots) {
    if (!entry || !Object.hasOwn(SLOT_CATEGORIES, entry.slot)) return false;
    const item = byId.get(entry.itemId);
    if (item?.wear_status !== '可穿' || !SLOT_CATEGORIES[entry.slot].includes(item.category) ||
        bySlot.has(entry.slot) || used.has(entry.itemId)) return false;
    bySlot.set(entry.slot, entry.itemId);
    used.add(entry.itemId);
  }
  const top = byId.get(bySlot.get('上衣'));
  if (complete && (!top || (top.category === '洋裝' ? bySlot.has('下身') : !bySlot.has('下身')))) return false;
  return constraints.every(({ itemId, role }) => (
    role === 'candidate' || (role === 'layer' ? bySlot.get('疊穿') === itemId : used.has(itemId))
  ));
}

const ADJUSTMENT = /換|替換|改成|改用|調整|加上|加件|拿掉|除去|移除|用這件|太(?:熱|冷|正式|休閒)/u;
const slotMap = (slots, excluded) => new Map(slots.filter((entry) => entry.slot !== excluded).map((entry) => [entry.slot, entry.itemId]));
const sameSlots = (left, right) => left.size === right.size && [...left].every(([slot, id]) => right.get(slot) === id);

export function validateResult(raw, input) {
  if (!raw || !validText(raw.reply, 3600) || !Array.isArray(raw.proposals)) return null;
  const { kind, context, items } = input;
  const target = context.target?.slots ?? [];
  const originals = slotMap(target);
  const proposals = [];
  if (kind === 'followup' && !ADJUSTMENT.test(input.prompt)) return { reply: raw.reply.trim(), proposals };
  const seen = new Set();
  if (raw.proposals.length > (kind === 'generate' ? MAX_PROPOSALS : 1)) return null;
  for (const proposal of raw.proposals) {
    if (!proposal || !validText(proposal.title, 90) || !validText(proposal.style, 70) || !validText(proposal.reason, 1400)) return null;
    if (!validateSlots(proposal.slots, items, context.constraints, { complete: kind === 'generate' })) return null;
    const proposed = slotMap(proposal.slots);
    if (kind === 'followup') {
      if (!target.length) return null;
      if (SHOE_ONLY.test(input.prompt) &&
          (!sameSlots(slotMap(target, '鞋履'), slotMap(proposal.slots, '鞋履')) || !proposed.has('鞋履'))) return null;
      if (sameSlots(originals, proposed)) continue;
    }
    const signature = JSON.stringify([...proposed].sort());
    if (seen.has(signature)) continue;
    seen.add(signature);
    proposals.push({
      title: proposal.title.trim(), style: proposal.style.trim(), reason: proposal.reason.trim(),
      slots: proposal.slots.map(({ slot, itemId }) => ({ slot, itemId })),
    });
  }
  return { reply: raw.reply.trim(), proposals };
}

export function consensusIndices(primary, second, constraints) {
  const fixed = new Set(constraints.filter(({ role }) => role !== 'candidate').map(({ itemId }) => itemId));
  const seen = new Set();
  const matches = [];
  const others = second.map(({ slots }) => slotMap(slots));
  for (const [index, card] of primary.entries()) {
    const first = slotMap(card.slots);
    if (!first.has('上衣') || !first.has('下身')) continue;
    for (const other of others) {
      if (first.get('上衣') !== other.get('上衣') || first.get('下身') !== other.get('下身')) continue;
      let comparable = 0;
      const shared = [];
      for (const slot of Object.keys(SLOT_CATEGORIES)) {
        const a = first.get(slot);
        const b = other.get(slot);
        if ((!a || fixed.has(a)) && (!b || fixed.has(b))) continue;
        comparable++;
        if (a === b) shared.push([slot, a]);
      }
      if (shared.length < 2 || shared.length * 3 < comparable * 2) continue;
      const key = JSON.stringify([first.get('上衣'), first.get('下身'), shared]);
      if (seen.has(key)) continue;
      seen.add(key);
      matches.push(index);
      break;
    }
    if (matches.length === 5) break;
  }
  return matches;
}
