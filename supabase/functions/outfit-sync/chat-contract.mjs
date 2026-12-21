export const WORKER_VERSION = 10;
/** 網站和後端之間的聊天契約。網站看到後端支援這一版才派工，後端收到其他版本就請使用者重新整理。 */
export const CHAT_CONTRACT = 2;
export const isReaderUrl = (url) => typeof url === 'string' && /^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec$/.test(url);
export const MAX_PHOTOS = 500;
export const MAX_PROMPT = 1200;
export const MAX_STYLE_PROMPT = 1500;
export const MAX_PROPOSALS = 7;
export const MAX_SIMILAR_ITEMS = 2;
export const MAX_QUERY_IMAGE = 1_000_000; // base64 characters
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

/** 一般穿法（不是衣櫃單品）只能用這些類型和色系，兩個模型的建議才能逐項比對。 */
export const GARMENTS = {
  上衣: ['T恤', '襯衫', 'Polo衫', '針織衫', '衛衣', '背心', '雪紡衫', '洋裝'],
  下身: ['牛仔褲', '西裝褲', '休閒長褲', '寬褲', '工裝褲', '運動褲', '短褲', '長裙', '短裙'],
  外套: ['西裝外套', '牛仔外套', '皮衣', '風衣', '大衣', '羽絨外套', '飛行外套', '運動外套', '針織外套', '襯衫外套', '防水外套'],
  疊穿: ['T恤', '襯衫', '針織衫', '背心', '針織外套', '襯衫外套'],
  鞋履: ['運動鞋', '休閒鞋', '樂福鞋', '皮鞋', '短靴', '長靴', '涼鞋', '高跟鞋', '平底鞋'],
  包袋: ['托特包', '斜背包', '肩背包', '後背包', '腰包', '手拿包'],
  配件: ['帽子', '圍巾', '皮帶', '眼鏡', '手錶', '項鍊', '耳環', '手環', '襪子', '雨具'],
};
export const GARMENT_COLORS = {
  黑: '#1B1B1D', 白: '#F7F6F3', 米白: '#EEE8DA', 灰: '#8B8D91', 卡其: '#B59F78', 棕: '#6B4630', 深藍: '#26334F', 藍: '#3F68A8',
  綠: '#4C6B4A', 紅: '#A82F35', 粉: '#E5B7BB', 橘: '#D97B35', 黃: '#E3C04D', 紫: '#735C8C', 銀: '#C4C5C7', 金: '#C9A54B', 多色: '#A89F91',
};
export const MAX_LABEL = 40;

export const SHOE_ONLY = /只\s*(?:要|想)?\s*(?:換|改|調整|替換)\s*(?:這雙)?\s*鞋/u;
export const ADJUSTMENT = /換|替換|改成|改用|調整|加上|加件|拿掉|除去|移除|用這件|太(?:熱|冷|正式|休閒)/u;
/** 明確說要用自己的衣服，才讀完整衣櫃。「不要用我的衣櫃」不算。 */
export const USE_CLOSET = /(?<!不(?:要|用|想)?(?:用|從)?(?:我)?(?:的)?)(?:我(?:自己)?(?:的)?|自己(?:的)?|現有(?:的)?)(?:衣櫃|衣櫥|衣服|單品)|從衣櫃|衣櫃(?:裡|裏|內|中)/u;

const EVENT_WORD = /演唱會|音樂節|音樂會|音樂祭|見面會|簽名會|巡迴|巡演|演奏會|音樂劇|頒獎典禮|首映|展覽|特展|球賽|馬拉松|漫展|同人展|嘉年華|concert|\btour\b|festival|fan\s?(?:meeting|con)|showcase/giu;
const EVENT_FILLER = /我們?|你們?|要|想|會|去|看|聽|到|參加|跟|和|與|陪|朋友|同事|家人|男友|女友|小孩|一場|某場|這場|那場|場次?|今天|今晚|明天|明晚|後天|下?(?:週|周|禮拜|星期)[一二三四五六日天末]?|晚上|早上|下午|中午|[0-9０-９]+[年月日號點]?|的|在|有|是|該|可以|適合|怎麼|如何|什麼|甚麼|穿搭?|搭配?|衣服|衣櫃|建議|推薦|請問?|幫我|給我|幾套|一套|嗎|呢|吧|啊|戶外|室內|大型|小型|第一次|台灣|臺灣|[台臺][北中南]|新北|桃園|高雄|日本|韓國|東京|大阪|首爾|what|wear|the|to|for|a|\s|[^\p{L}\p{N}]/giu;
/** 問題裡有沒有可以查證的具體活動：除了「演唱會」這類詞，還要留下名字。「看演唱會怎麼穿」不用查。 */
export const mentionsEvent = (prompt) => {
  const rest = String(prompt).replace(EVENT_WORD, '');
  return rest !== prompt && rest.replace(EVENT_FILLER, '').length >= 2;
};

const string = { type: 'string' };
const object = (properties) => ({
  type: 'object', additionalProperties: false, properties, required: Object.keys(properties),
});
const choice = (values) => ({ type: 'string', enum: values });
export const SIMILARITY_SCHEMA = object({
  matches: { type: 'array', maxItems: MAX_SIMILAR_ITEMS, items: object({ itemId: string, reason: string }) },
});

export function validateSimilarity(result, items) {
  if (!Array.isArray(result?.matches) || result.matches.length > MAX_SIMILAR_ITEMS) return null;
  const remaining = new Set(items.map((item) => item.item_id));
  const matches = [];
  for (const match of result.matches) {
    if (!remaining.delete(match?.itemId) || typeof match.reason !== 'string' || !match.reason.trim()) return null;
    matches.push({ itemId: match.itemId, reason: match.reason.trim().slice(0, 100) });
  }
  return { matches };
}
/** 衣櫃單品填 itemId，其餘三欄留空字串。一般穿法的 itemId 留空字串，填類型、色系和簡短描述。 */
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
        items: object({
          slot: choice(Object.keys(SLOT_CATEGORIES)),
          itemId: string,
          garment: choice(['', ...new Set(Object.values(GARMENTS).flat())]),
          color: choice(['', ...Object.keys(GARMENT_COLORS)]),
          label: string,
        }),
      },
    }),
  },
});

/** 活動查證的回覆。日期是活動當地日期，規則的 url 要是 sources 裡的一筆。 */
export const EVIDENCE_SCHEMA = object({
  identified: { type: 'boolean' },
  event: string,
  sessions: {
    type: 'array',
    items: object({ date: string, time: string, timezone: string, city: string, venue: string }),
  },
  rules: {
    type: 'array',
    items: object({ kind: choice(['official', 'fan']), text: string, applies: string, url: string }),
  },
  sources: { type: 'array', items: object({ title: string, publisher: string, url: string }) },
});

function validText(value, max) {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= max;
}
const clip = (value, max) => typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '';

/** 同一頁常有 www、追蹤參數或結尾斜線的差別，比對來源時忽略。 */
export function sourceKey(value) {
  let url;
  try { url = new URL(value); } catch { return ''; }
  if (url.protocol !== 'https:' || url.username || url.password) return '';
  for (const name of [...url.searchParams.keys()]) if (/^(utm_|hl$|fbclid$|gclid$|fr$)/.test(name)) url.searchParams.delete(name);
  url.searchParams.sort();
  return url.hostname.replace(/^www\./, '') + url.pathname.replace(/\/+$/, '') + url.search;
}

function localDay(timezone, now) {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  } catch { return ''; }
}

/**
 * 整理查證結果。seen 是模型這次真的搜尋到的網址，不在裡面的來源連同引用它的規則一起捨棄。
 * 場次結束與否用活動當地日期計算，不採用模型的說法。
 */
export function normalizeEvidence(raw, { now = new Date(), seen } = {}) {
  if (!raw || typeof raw.identified !== 'boolean' || !['sessions', 'rules', 'sources'].every((key) => Array.isArray(raw[key]))) return null;
  const found = seen && new Set([...seen].map(sourceKey));
  const sources = new Map();
  for (const source of raw.sources.slice(0, 20)) {
    const key = sourceKey(source?.url);
    if (!key || source.url.length > 600 || (found && !found.has(key)) || sources.has(key)) continue;
    sources.set(key, { title: clip(source.title, 120) || key, publisher: clip(source.publisher, 60), url: source.url });
  }
  const event = clip(raw.event, 160);
  if (!raw.identified || !event || !sources.size) {
    return { state: 'unidentified', event: '', sessions: [], rules: [], sources: [], checkedAt: now.toISOString() };
  }
  const sessions = raw.sessions.slice(0, 12).flatMap((entry) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(entry?.date) || Number.isNaN(Date.parse(entry.date))) return [];
    const timezone = localDay(entry.timezone, now) ? entry.timezone : '';
    return [{
      date: entry.date, time: /^\d{2}:\d{2}$/.test(entry.time) ? entry.time : '', timezone,
      city: clip(entry.city, 40), venue: clip(entry.venue, 80),
      ended: entry.date < localDay(timezone || 'Asia/Taipei', now),
    }];
  }).sort((a, b) => a.date.localeCompare(b.date) || a.time.localeCompare(b.time));
  const rules = raw.rules.slice(0, 12).flatMap((rule) => {
    const source = sources.get(sourceKey(rule?.url));
    return source && ['official', 'fan'].includes(rule.kind) && clip(rule.text, 300)
      ? [{ kind: rule.kind, text: clip(rule.text, 300), applies: clip(rule.applies, 80), url: source.url }] : [];
  });
  return { state: 'ok', event, sessions, rules, sources: [...sources.values()].slice(0, 8), checkedAt: now.toISOString() };
}

/** 比對用的代碼：衣櫃單品看編號，一般穿法看類型和色系。描述文字不參與比對。 */
export const slotKey = ({ itemId, garment, color }) => itemId ? 'item:' + itemId : garment + '/' + color;

export function validateSlots(slots, items, constraints, { complete = false, owned = false } = {}) {
  if (!Array.isArray(slots) || slots.length === 0 || slots.length > Object.keys(SLOT_CATEGORIES).length) return false;
  const byId = new Map(items.map((item) => [item.item_id, item]));
  const bySlot = new Map();
  const used = new Set();
  for (const entry of slots) {
    if (!entry || !Object.hasOwn(SLOT_CATEGORIES, entry.slot) || bySlot.has(entry.slot)) return false;
    if (entry.itemId) {
      const item = byId.get(entry.itemId);
      if (item?.wear_status !== '可穿' || !SLOT_CATEGORIES[entry.slot].includes(item.category) || used.has(entry.itemId)) return false;
      used.add(entry.itemId);
    } else if (owned || !GARMENTS[entry.slot].includes(entry.garment) || !Object.hasOwn(GARMENT_COLORS, entry.color)) return false;
    bySlot.set(entry.slot, entry);
  }
  const top = bySlot.get('上衣');
  const dress = top && (top.itemId ? byId.get(top.itemId).category : top.garment) === '洋裝';
  if (complete && (!top || dress === bySlot.has('下身'))) return false;
  return constraints.every(({ itemId, role }) => (
    role === 'candidate' || (role === 'layer' ? bySlot.get('疊穿')?.itemId === itemId : used.has(itemId))
  ));
}

const slotMap = (slots, excluded) => new Map(slots.filter((entry) => entry.slot !== excluded).map((entry) => [entry.slot, slotKey(entry)]));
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
    if (!validateSlots(proposal.slots, items, context.constraints, {
      complete: kind === 'generate', owned: kind === 'generate' && input.scope === 'closet',
    })) return null;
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
      slots: proposal.slots.map(({ slot, itemId, garment, color, label }) => itemId ? { slot, itemId }
        : { slot, itemId: '', garment, color, label: clip(label, MAX_LABEL) || color + garment }),
    });
  }
  return { reply: raw.reply.trim(), proposals };
}

export function consensusIndices(primary, second, constraints) {
  const fixed = new Set(constraints.filter(({ role }) => role !== 'candidate').map(slotKey));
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

/** Worker 登入時簽的內容，兩端共用。 */
export const deviceLoginText = (device, time) => 'outfit-worker-login\n' + device + '\n' + time;
