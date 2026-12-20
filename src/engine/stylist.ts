import type {
  CategoryType,
  InspirationItem,
  OutfitProposal,
  OutfitSlot,
  PreferenceRule,
  SelectedConstraint,
  WardrobeItem,
  WearLog,
  WeatherData,
} from '../types';
import { COLOR_TABLE, harmony, hexToRgb, labDistance, rgbToLab, toneOf, type Tone } from './color.ts';

/**
 * 規則式搭配引擎：只看已填的單品資料（名稱、材質、標籤、顏色）、天氣、場合與已確認偏好。
 * 同樣的輸入永遠得到同樣的結果；沒有看照片，也沒有呼叫 AI 模型。
 */

export type SlotName = OutfitSlot['slot'];

export interface StyleContext {
  occasion: string;
  prompt: string;
  weather: Pick<WeatherData, 'apparentTemp' | 'precipProb' | 'weatherCode'>;
  preferences: PreferenceRule[];
  inspiration?: InspirationItem | null;
  wearLogs?: WearLog[];
  /** YYYY-MM-DD */
  today: string;
}

export interface Piece {
  key: string;
  itemId?: string;
  name: string;
  category: CategoryType;
  colorName: string;
  hex: string;
  text: string;
  tone: Tone;
  formality: number;
  warmth: number;
  rainproof: boolean;
  rainWeak: boolean;
  walk: number;
  /** 背心、開襟衫：底下一定要有內搭 */
  needsBase: boolean;
  layerable: boolean;
  lastWorn?: string;
  suggestion?: { why: string };
}

/* ---------- 單品屬性 ---------- */

const BASE_FORMALITY: Record<CategoryType, number> = {
  外套: 0.5,
  上衣: 0.42,
  褲裙: 0.5,
  洋裝: 0.55,
  鞋: 0.42,
  包: 0.5,
  配件: 0.5,
};

const clamp = (v: number, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, v));

function warmthOf(category: CategoryType, t: string): number {
  if (category === '外套') {
    if (/羽絨|鋪棉|大衣|毛呢|羔羊/.test(t)) return 3;
    if (/薄|防曬|輕量/.test(t)) return 0.8;
    return /風衣|長版|羊毛|刷毛/.test(t) ? 1.9 : 1.6;
  }
  if (category === '上衣') {
    if (/背心|馬甲/.test(t)) return /針織|羊毛/.test(t) ? 1 : 0.5;
    if (/高領|毛衣|厚|刷毛|羊毛|針織/.test(t)) return 1.6;
    if (/短袖|素 ?T|T ?恤|T-?shirt|polo|無袖|亞麻/i.test(t)) return 0.6;
    return 1;
  }
  if (category === '褲裙') {
    if (/短褲|短裙/.test(t)) return 0.3;
    return /羊毛|燈芯絨|刷毛|厚/.test(t) ? 1.2 : 0.8;
  }
  if (category === '洋裝') return /針織|羊毛|長袖|厚/.test(t) ? 2.3 : 1.4;
  return 0;
}

type Attributes = Omit<Piece, 'key' | 'itemId' | 'lastWorn' | 'suggestion'>;

function attributes(
  name: string,
  category: CategoryType,
  colorName: string,
  hex: string,
  extra: string
): Attributes {
  const t = `${name} ${extra}`;
  let formality = BASE_FORMALITY[category];
  if (/西裝|正式|商務|德比|牛津鞋|樂福|皮鞋|紳士|高跟/.test(t)) formality += 0.28;
  if (/襯衫|打褶|羊毛|垂墜|皮革/.test(t)) formality += 0.1;
  if (/素 ?T|T ?恤|帽T|連帽|運動|球鞋|步行鞋|德訓|牛仔|短褲|工裝|涼鞋|拖鞋/i.test(t)) formality -= 0.2;
  const leatherShoe = category === '鞋' && /皮鞋|德比|樂福|牛津鞋|靴/.test(t);
  return {
    name,
    category,
    colorName,
    hex,
    text: `${t} ${colorName}`,
    tone: toneOf(hex),
    formality: clamp(formality),
    warmth: warmthOf(category, t),
    rainproof: /防潑水|防水|防雨|雨天|雨靴|雨鞋|gore/i.test(t),
    rainWeak: /麂皮|絨面|帆布|植鞣|涼鞋/.test(t),
    walk: /高跟|尖頭/.test(t)
      ? 0.1
      : /步行|久走|運動|球鞋|跑鞋|德訓|小白鞋|sneaker/i.test(t)
        ? 0.95
        : leatherShoe
          ? 0.45
          : 0.6,
    needsBase: category === '上衣' && /背心|馬甲|開襟|罩衫/.test(t),
    layerable: category === '上衣' && /背心|馬甲|開襟|罩衫|疊穿/.test(t),
  };
}

export function toPiece(item: WardrobeItem): Piece {
  return {
    ...attributes(
      item.name,
      item.category,
      item.color || '',
      item.colorHex,
      `${item.fit || ''} ${item.material || ''} ${(item.tags || []).join(' ')}`
    ),
    key: item.itemId,
    itemId: item.itemId,
    lastWorn: item.lastWorn,
  };
}

/** 衣櫃外的建議款。`noun` 用來判斷使用者是不是已經有同一種東西。 */
const SUGGESTIONS: {
  name: string;
  noun: RegExp;
  category: CategoryType;
  color: string;
  hex: string;
  extra: string;
  why: string;
}[] = [
  { name: '深棕色皮革樂福鞋', noun: /樂福/, category: '鞋', color: '深棕', hex: '#553826', extra: '皮鞋', why: '比球鞋正式一點，又比綁帶皮鞋輕鬆' },
  { name: '黑色防水短靴', noun: /靴/, category: '鞋', color: '黑', hex: '#1B1B1D', extra: '防水', why: '下雨天不用擔心鞋面與鞋底' },
  { name: '白色皮革小白鞋', noun: /小白鞋|白.*(球鞋|步行鞋|德訓)/, category: '鞋', color: '白', hex: '#F7F6F3', extra: '步行', why: '好走，也最不挑下身顏色' },
  { name: '深藍色西裝外套', noun: /西裝外套|獵裝/, category: '外套', color: '深藍', hex: '#26334F', extra: '西裝', why: '套上就能應付會議或較正式的餐廳' },
  { name: '防潑水輕量風衣', noun: /風衣|雨衣|防潑水.*外套/, category: '外套', color: '卡其', hex: '#B59F78', extra: '防潑水 薄', why: '擋風擋雨，收起來也不佔空間' },
  { name: '深灰羊毛大衣', noun: /大衣/, category: '外套', color: '深灰', hex: '#45474B', extra: '羊毛 大衣', why: '低溫時一件就夠暖' },
  { name: '白色牛津襯衫', noun: /白.*襯衫/, category: '上衣', color: '白', hex: '#F7F6F3', extra: '襯衫 長袖 疊穿', why: '單穿或當內搭都成立' },
  { name: '淺灰圓領針織衫', noun: /針織衫|毛衣/, category: '上衣', color: '淺灰', hex: '#C4C5C7', extra: '針織', why: '比 T 恤保暖，也更有質感' },
  { name: '白色純棉 T 恤', noun: /素 ?T|T ?恤/i, category: '上衣', color: '白', hex: '#F7F6F3', extra: '短袖', why: '熱的時候最安全的基本款' },
  { name: '深色直筒牛仔褲', noun: /牛仔褲|丹寧/, category: '褲裙', color: '深藍', hex: '#26334F', extra: '牛仔', why: '日常場合最百搭的下身' },
  { name: '黑色直筒西裝褲', noun: /黑.*(西裝褲|長褲)/, category: '褲裙', color: '黑', hex: '#1B1B1D', extra: '西裝', why: '正式與休閒都能用' },
  { name: '卡其色休閒長褲', noun: /卡其/, category: '褲裙', color: '卡其', hex: '#B59F78', extra: '', why: '讓深色上身不會太沉' },
  { name: '深棕色極簡皮帶', noun: /皮帶|腰帶/, category: '配件', color: '深棕', hex: '#553826', extra: '皮革', why: '把腰線交代清楚，整套更完整' },
  { name: '炭灰羊毛圍巾', noun: /圍巾/, category: '配件', color: '深灰', hex: '#45474B', extra: '羊毛', why: '早晚降溫時最有感的一件' },
  { name: '黑色皮革托特包', noun: /托特/, category: '包', color: '黑', hex: '#1B1B1D', extra: '皮革', why: '裝得下日常用品，也撐得起正式場合' },
];

/* ---------- 情境 ---------- */

const OCCASIONS: { name: string; formality: number; words: RegExp; walk?: boolean; rain?: boolean }[] = [
  { name: '休閒聚餐', formality: 0.52, words: /聚餐|晚餐|吃飯|餐廳/ },
  { name: '週末咖啡', formality: 0.4, words: /咖啡|早午餐/ },
  { name: '商務會議', formality: 0.78, words: /會議|開會|面試|簡報|客戶/ },
  { name: '雨天通勤', formality: 0.52, words: /通勤|上班/, rain: true },
  { name: '戶外久走', formality: 0.3, words: /戶外|健行|爬山|旅行/, walk: true },
  { name: '展覽約會', formality: 0.56, words: /約會|看展|展覽/ },
];

export const OCCASION_NAMES = OCCASIONS.map((o) => o.name);

/** 句子裡講明場合時以句子為準，否則沿用上方選的場合。「上班」不等於下雨，所以不改場合名。 */
export function detectOccasion(prompt: string, fallback: string): string {
  const hit = OCCASIONS.find((o) => o.words.test(prompt) && (!o.rain || /雨/.test(prompt)));
  return hit?.name ?? fallback;
}

/** 講到場合或時間，是在問另一個情境，不是在聊眼前這套。 */
export const asksNewScene = (prompt: string): boolean =>
  OCCASIONS.some((o) => o.words.test(prompt)) ||
  /今[天晚]|明[天晚]|後天|[週周][一二三四五六日末]|禮拜|星期|出門|參加|[要想]去|去[看吃逛玩]/.test(prompt);

/** 搭配規則讀得懂、值得重新搭配的句子：問穿搭、換情境，或提到風格、天氣、顏色。 */
export const asksForOutfit = (prompt: string): boolean =>
  asksNewScene(prompt) ||
  /怎麼[穿搭配]|如何[穿搭配]|[穿搭配](?:什麼|甚麼|哪)|搭配|[搭配][一幾兩三]?套|幾套|重[搭配]|重新|推薦|建議|[想要]穿/.test(prompt) ||
  /正式|西裝|婚禮|輕鬆|隨性|休閒|走路|久走|散步|逛街|雨|冷|熱|低調|大地色|低飽和/.test(prompt) ||
  colorsIn(prompt).length > 0;

interface Scene {
  formality: number;
  walk: boolean;
  rain: boolean;
  targetWarmth: number;
  muted: boolean;
  liked: Tone[];
  disliked: Tone[];
  applied: string[];
  unreadable: string[];
  comfortable: Map<string, string>;
  preferWaterproof: boolean;
}

const WARMTH_CURVE: [number, number][] = [
  [2, 6.6],
  [8, 5.8],
  [12, 5],
  [16, 4.2],
  [20, 3.2],
  [24, 2],
  [28, 1.4],
];

function targetWarmth(temp: number): number {
  if (temp <= WARMTH_CURVE[0][0]) return WARMTH_CURVE[0][1];
  for (let i = 1; i < WARMTH_CURVE.length; i++) {
    const [t1, w1] = WARMTH_CURVE[i];
    const [t0, w0] = WARMTH_CURVE[i - 1];
    if (temp <= t1) return w0 + ((temp - t0) / (t1 - t0)) * (w1 - w0);
  }
  return WARMTH_CURVE[WARMTH_CURVE.length - 1][1];
}

function colorsIn(text: string): Tone[] {
  let rest = text;
  const found: Tone[] = [];
  const words = COLOR_TABLE.flatMap((c) => [c.name, ...c.words].map((w) => ({ w, hex: c.hex })))
    .filter(({ w }) => w.length >= 2)
    .sort((a, b) => b.w.length - a.w.length);
  for (const { w, hex } of words) {
    if (rest.includes(w)) {
      found.push(toneOf(hex));
      rest = rest.split(w).join(' ');
    }
  }
  for (const c of COLOR_TABLE) {
    const single = c.words.find((w) => w.length === 1 && new RegExp(`${w}色`).test(rest));
    if (single) found.push(toneOf(c.hex));
  }
  return found;
}

const NEGATIVE = /避免|不要|不喜歡|不穿|別穿|討厭/;

export function readScene(ctx: StyleContext): Scene {
  const base = OCCASIONS.find((o) => o.name === ctx.occasion) ?? OCCASIONS[0];
  const p = ctx.prompt;
  const scene: Scene = {
    formality: /正式|婚禮|西裝/.test(p) ? 0.8 : /輕鬆|隨性|休閒一點/.test(p) ? 0.35 : base.formality,
    walk: Boolean(base.walk) || /久走|走路|散步|逛街|逛一下|走很/.test(p),
    rain:
      Boolean(base.rain) ||
      ctx.weather.precipProb >= 45 ||
      (ctx.weather.weatherCode >= 51 && ctx.weather.weatherCode <= 99) ||
      /下雨|雨天|會雨/.test(p),
    targetWarmth: targetWarmth(ctx.weather.apparentTemp),
    muted: /低飽和|大地色|低調/.test(p),
    liked: p.split(/[，。；,;]+/).filter((clause) => !NEGATIVE.test(clause)).flatMap(colorsIn),
    disliked: p.split(/[，。；,;]+/).filter((clause) => NEGATIVE.test(clause)).flatMap(colorsIn),
    applied: [],
    unreadable: [],
    comfortable: new Map(),
    preferWaterproof: false,
  };
  for (const log of (ctx.wearLogs ?? []).slice(0, 20)) {
    if (log.occasion !== ctx.occasion || log.comfort !== '非常舒適') continue;
    for (const id of log.itemIds) if (!scene.comfortable.has(id)) scene.comfortable.set(id, log.wearId);
  }

  const where = `${ctx.occasion} ${p} ${scene.walk ? '久走 散步' : ''} ${scene.rain ? '雨天 下雨' : ''}`;
  for (const pref of ctx.preferences) {
    if (!pref.enabled) continue;
    const everywhere = !pref.occasion.trim() || /^(所有|全部|任何)(場合)?$/.test(pref.occasion.trim());
    const scopes = pref.occasion.split(/[／/、,，\s]+/).filter((s) => s.length >= 2);
    if (!everywhere && !scopes.some((s) => where.includes(s) || s.includes(ctx.occasion))) continue;

    const rule = pref.rule;
    const colors = colorsIn(rule);
    let understood = false;
    if (NEGATIVE.test(rule)) {
      scene.disliked.push(...colors);
      understood = colors.length > 0;
    } else {
      if (/步行鞋|好走|久走|走很久|舒適/.test(rule)) {
        scene.walk = true;
        understood = true;
      }
      if (/低飽和|大地色/.test(rule)) {
        scene.muted = true;
        understood = true;
      }
      if (/防潑水|防水/.test(rule)) {
        scene.preferWaterproof = true;
        understood = true;
      }
      if (colors.length > 0) {
        scene.liked.push(...colors);
        understood = true;
      }
    }
    (understood ? scene.applied : scene.unreadable).push(rule);
  }

  if (ctx.inspiration) {
    const ins = ctx.inspiration;
    scene.liked.push(...colorsIn(`${ins.title} ${ins.tags.join(' ')} ${ins.notes}`));
    if (/低飽和|大地色/.test(`${ins.tags.join(' ')} ${ins.notes}`)) scene.muted = true;
  }
  return scene;
}

/* ---------- 計分 ---------- */

export interface Look {
  slots: { slot: SlotName; piece: Piece }[];
  score: number;
}

const near = (tone: Tone, list: Tone[], limit = 20) =>
  list.some((t) => labDistance(t.lab, tone.lab) < limit);

function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);
}

function pieceScore(p: Piece, scene: Scene, today: string): number {
  let s = 1 - Math.abs(p.formality - scene.formality);
  if (scene.muted) s -= clamp((p.tone.chroma - 30) / 60) * 0.5;
  if (near(p.tone, scene.liked)) s += 0.16;
  if (near(p.tone, scene.disliked)) s -= 0.7;
  if (p.category === '鞋') {
    if (scene.walk) s += (p.walk - 0.6) * 0.9;
    if (scene.rain || scene.preferWaterproof) s += p.rainproof ? 0.35 : p.rainWeak ? -0.4 : 0;
  }
  if (p.category === '外套' && (scene.rain || scene.preferWaterproof)) s += p.rainproof ? 0.3 : p.rainWeak ? -0.25 : 0;
  if (p.lastWorn) {
    const days = daysBetween(p.lastWorn, today);
    if (days >= 0 && days < 3 && p.category !== '鞋' && p.category !== '包') s -= 0.12;
  }
  if (p.suggestion) s -= 0.1;
  if (p.itemId && scene.comfortable.has(p.itemId)) s += 0.12;
  return s;
}

const warmthSum = (pieces: Piece[]) => pieces.reduce((sum, p) => sum + p.warmth, 0);

export function scoreLook(pieces: Piece[], scene: Scene, today: string): number {
  if (pieces.length === 0) return 0;
  const single = pieces.reduce((sum, p) => sum + pieceScore(p, scene, today), 0) / pieces.length;
  let pairSum = 0;
  let pairs = 0;
  for (let i = 0; i < pieces.length; i++) {
    for (let j = i + 1; j < pieces.length; j++) {
      pairSum += harmony(pieces[i].tone, pieces[j].tone);
      pairs++;
    }
  }
  const loud = pieces.filter((p) => !p.tone.neutral && !p.tone.earth).length;
  const color = (pairs ? pairSum / pairs : 0.8) - Math.max(0, loud - 2) * 0.12;
  const warmth = 1 - Math.min(1, Math.abs(warmthSum(pieces) - scene.targetWarmth) / 2.6);
  const suggestions = pieces.filter((p) => p.suggestion).length;
  return single * 0.42 + color * 0.3 + warmth * 0.28 - suggestions * 0.06;
}

/* ---------- 必穿／候選／疊穿 ---------- */

interface Resolved {
  required: Piece[];
  layered: Set<string>;
  candidates: Map<CategoryType, Piece[]>;
  /** 有內容時不產生搭配，先請使用者決定 */
  conflicts: string[];
  notes: string[];
}

export function resolveConstraints(
  items: WardrobeItem[],
  constraints: SelectedConstraint[]
): Resolved {
  const out: Resolved = {
    required: [],
    layered: new Set(),
    candidates: new Map(),
    conflicts: [],
    notes: [],
  };
  const chosen = constraints
    .map((c) => ({ role: c.role, item: items.find((i) => i.itemId === c.itemId) }))
    .filter((c): c is { role: SelectedConstraint['role']; item: WardrobeItem } => Boolean(c.item));

  for (const { role, item } of chosen) {
    if (role === 'candidate') continue;
    if (item.wearStatus !== '可穿') {
      out.conflicts.push(`「${item.name}」目前是${item.wearStatus}，請改成可穿，或從條件移除。`);
      continue;
    }
    out.required.push(toPiece(item));
    if (role === 'layer') out.layered.add(item.itemId);
  }

  for (const category of ['外套', '上衣', '褲裙', '洋裝', '鞋'] as CategoryType[]) {
    const same = out.required.filter((p) => p.category === category);
    const free = same.filter((p) => !out.layered.has(p.key) && !p.layerable);
    if (same.length > 1 && (category === '鞋' || free.length > 1)) {
      out.conflicts.push(
        category === '鞋'
          ? `必穿裡有 ${same.length} 雙鞋（${same.map((p) => p.name).join('、')}），請留一雙，或改成「候選擇一」。`
          : `「${same.map((p) => p.name).join('」和「')}」都是${category}。要一起穿請設成「多件疊穿」，要挑一件請設成「候選擇一」。`
      );
    }
  }
  const dress = out.required.find((p) => p.category === '洋裝' && !out.layered.has(p.key));
  const bottom = out.required.find((p) => p.category === '褲裙' && !out.layered.has(p.key));
  if (dress && bottom) {
    out.conflicts.push(`「${dress.name}」和「${bottom.name}」同時必穿，要一起穿請把其中一件設成「多件疊穿」。`);
  }

  const pools = new Map<CategoryType, WardrobeItem[]>();
  for (const { role, item } of chosen) {
    if (role === 'candidate') pools.set(item.category, [...(pools.get(item.category) || []), item]);
  }
  for (const [category, pool] of pools) {
    if (out.required.some((p) => p.category === category) && category !== '配件') {
      out.notes.push(`${category}已有必穿單品，候選這次不使用。`);
      continue;
    }
    const wearable = pool.filter((i) => i.wearStatus === '可穿');
    if (wearable.length === 0) {
      out.conflicts.push(`候選的${category}目前都不能穿（${pool.map((i) => i.name).join('、')}）。`);
      continue;
    }
    out.candidates.set(category, wearable.map(toPiece));
  }
  return out;
}

/* ---------- 組合 ---------- */

const TOP_K = 12;

function enumerate(
  pool: Piece[],
  resolved: Resolved,
  scene: Scene,
  today: string,
  maxSuggestions: number
): Look[] {
  const { required, candidates } = resolved;
  const requiredOf = (c: CategoryType) => required.filter((p) => p.category === c);
  const ranked = (c: CategoryType, filter: (p: Piece) => boolean = () => true) => {
    const list = (candidates.get(c) ?? pool.filter((p) => p.category === c)).filter(filter);
    const top = [...list].sort((a, b) => pieceScore(b, scene, today) - pieceScore(a, scene, today));
    return candidates.has(c) ? top : top.slice(0, TOP_K);
  };

  // 上半身：內搭一件，必要時加一層背心／開襟衫。
  const uppers: Piece[][] = [];
  const reqTops = requiredOf('上衣');
  const freeBases = pool
    .filter((p) => p.category === '上衣' && !p.needsBase && !reqTops.some((r) => r.key === p.key))
    .sort((a, b) => pieceScore(b, scene, today) - pieceScore(a, scene, today))
    .slice(0, TOP_K);
  const freeLayers = pool
    .filter((p) => p.category === '上衣' && p.needsBase && !p.suggestion)
    .sort((a, b) => pieceScore(b, scene, today) - pieceScore(a, scene, today))
    .slice(0, 3);
  if (reqTops.length > 0) {
    const ordered = [...reqTops].sort((a, b) => Number(a.needsBase) - Number(b.needsBase));
    if (ordered[0].needsBase) freeBases.forEach((b) => uppers.push([b, ...ordered]));
    else {
      uppers.push(ordered);
      if (ordered.length === 1) freeLayers.forEach((l) => uppers.push([...ordered, l]));
    }
  } else if (candidates.has('上衣')) {
    for (const c of candidates.get('上衣')!) {
      if (c.needsBase) {
        const chosenKeys = new Set(candidates.get('上衣')!.map((x) => x.key));
        freeBases.filter((b) => !chosenKeys.has(b.key)).forEach((b) => uppers.push([b, c]));
      } else uppers.push([c]);
    }
  } else {
    for (const b of freeBases) {
      uppers.push([b]);
      freeLayers.forEach((l) => uppers.push([b, l]));
    }
  }

  const reqBottoms = requiredOf('褲裙');
  const reqDresses = requiredOf('洋裝');
  const bodies: { slot: SlotName; piece: Piece }[][] = [];
  const asUpper = (u: Piece[]) =>
    u.map((piece, i) => ({ slot: (i === 0 ? '上衣' : '疊穿') as SlotName, piece }));
  if (reqDresses.length === 0 && !candidates.has('洋裝')) {
    const bottoms = reqBottoms.length > 0 ? [reqBottoms] : ranked('褲裙').map((b) => [b]);
    for (const u of uppers) {
      for (const b of bottoms) {
        bodies.push([...asUpper(u), ...b.map((piece) => ({ slot: '下身' as SlotName, piece }))]);
      }
    }
  }
  if ((reqBottoms.length === 0 && !candidates.has('褲裙') && !candidates.has('上衣')) || reqDresses.length > 0) {
    const dresses = reqDresses.length > 0 ? [reqDresses] : ranked('洋裝').map((d) => [d]);
    for (const d of dresses) {
      bodies.push([
        ...reqTops.map((piece) => ({ slot: '疊穿' as SlotName, piece })),
        ...d.map((piece) => ({ slot: '下身' as SlotName, piece })),
        ...(reqDresses.length > 0 ? reqBottoms : []).map((piece) => ({ slot: '疊穿' as SlotName, piece })),
      ]);
    }
  }

  const shoes = requiredOf('鞋').length > 0 ? requiredOf('鞋') : ranked('鞋').slice(0, 8);
  const reqOuter = requiredOf('外套');
  const outers: Piece[][] =
    reqOuter.length > 0
      ? [reqOuter]
      : candidates.has('外套')
        ? candidates.get('外套')!.map((o) => [o])
        : [[], ...ranked('外套').slice(0, 8).map((o) => [o])];
  const extras = [...requiredOf('包'), ...requiredOf('配件')];
  const bags = requiredOf('包').length > 0 ? [] : ranked('包');
  const accessories = candidates.get('配件') ?? [];

  const looks: Look[] = [];
  for (const body of bodies) {
    for (const shoe of shoes) {
      for (const outer of outers) {
        const core = [
          ...outer.map((piece) => ({ slot: '外套' as SlotName, piece })),
          ...body,
          { slot: '鞋履' as SlotName, piece: shoe },
        ];
        if (core.filter((s) => s.piece.suggestion).length > maxSuggestions) continue;
        looks.push({ slots: core, score: scoreLook(core.map((s) => s.piece), scene, today) });
      }
    }
  }

  // 包與配件不影響骨架，留到排序後才挑，避免組合數爆炸。
  return looks
    .sort((a, b) => b.score - a.score)
    .slice(0, 600)
    .map((look) => {
      const slots = [
        ...look.slots,
        ...extras.map((piece) => ({
          slot: (piece.category === '包' ? '包袋' : '配件') as SlotName,
          piece,
        })),
      ];
      const pick = (list: Piece[]) =>
        [...list].sort(
          (a, b) =>
            scoreLook([...slots.map((s) => s.piece), b], scene, today) -
            scoreLook([...slots.map((s) => s.piece), a], scene, today)
        )[0];
      const bag = pick(bags);
      if (bag) slots.push({ slot: '包袋', piece: bag });
      const accessory = pick(accessories);
      if (accessory) slots.push({ slot: '配件', piece: accessory });
      return { ...look, slots };
    });
}

/** 依序挑分數高、又和已選的不太重複的組合。 */
function pickDiverse(looks: Look[], count: number, fixed: Set<string>): Look[] {
  const picked: Look[] = [];
  const free = (l: Look) =>
    l.slots.filter((s) => !fixed.has(s.piece.key) && s.slot !== '包袋').map((s) => s.piece.key);
  const pool = looks.map((look) => ({ look, keys: free(look) }));
  while (picked.length < count) {
    let best: (typeof pool)[number] | null = null;
    let bestValue = -Infinity;
    for (const entry of pool) {
      let overlap = 0;
      let duplicate = false;
      for (const p of picked) {
        const taken = new Set(free(p));
        const shared = entry.keys.filter((k) => taken.has(k)).length;
        overlap = Math.max(overlap, shared / Math.max(1, entry.keys.length, taken.size));
        if (shared === entry.keys.length && shared === taken.size) duplicate = true;
      }
      if (duplicate) continue;
      const value = entry.look.score - overlap * 0.24;
      if (value > bestValue) {
        bestValue = value;
        best = entry;
      }
    }
    if (!best) break;
    picked.push(best.look);
  }
  return picked;
}

/* ---------- 文字說明 ---------- */

const ORDER: SlotName[] = ['外套', '上衣', '疊穿', '下身', '鞋履', '包袋', '配件'];

export function explain(slots: Look['slots'], scene: Scene, ctx: StyleContext): string {
  const pieces = slots.map((s) => s.piece);
  const at = (slot: SlotName) => slots.find((s) => s.slot === slot)?.piece;
  const parts: string[] = [];

  const gap = warmthSum(pieces) - scene.targetWarmth;
  const layers = [at('外套') && '外套', at('疊穿') && '疊穿', at('上衣') && '內搭'].filter(Boolean);
  parts.push(
    `體感 ${ctx.weather.apparentTemp}°C，${layers.length > 1 ? `用${layers.join('＋')}調節溫差` : '單層就夠'}` +
      (gap < -1.2 ? '，這套偏薄，建議再帶一件' : gap > 1.2 ? '，這套偏暖，覺得熱就先脫一層' : '')
  );

  const colored = pieces.filter((p) => !p.tone.neutral && !p.tone.earth);
  const earthy = pieces.filter((p) => p.tone.earth);
  if (colored.length === 1) parts.push(`以${colored[0].colorName || '一個有彩色'}當唯一亮點，其餘收斂`);
  else if (colored.length === 0 && earthy.length > 0) parts.push('中性色配大地色，對比柔和');
  else if (colored.length === 0) parts.push('整套中性色，靠深淺做出層次');
  else parts.push('有彩色控制在相近或互補的色相');

  const shoe = at('鞋履');
  if (shoe) {
    if (scene.rain && shoe.rainproof) parts.push('鞋子不怕雨');
    else if (scene.rain && shoe.rainWeak) parts.push(`${shoe.name}怕水，出門前看一下雨勢`);
    else if (scene.walk && shoe.walk >= 0.9) parts.push('鞋子適合走路');
    else if (scene.walk && shoe.walk < 0.5) parts.push('鞋子不適合走太久');
  }
  const outer = at('外套');
  if (scene.rain && outer && !outer.rainproof) parts.push('外套不防水，記得帶傘');

  const logs = [...new Set(pieces.flatMap((p) => {
    const wearId = p.itemId ? scene.comfortable.get(p.itemId) : undefined;
    return wearId ? [wearId] : [];
  }))];
  if (logs.length) parts.push('參考同場合的舒適實穿 ' + logs.join('、'));

  return `${parts.join('；')}。`;
}

function vibe(slots: Look['slots'], scene: Scene): string {
  const pieces = slots.map((s) => s.piece);
  const shoe = slots.find((s) => s.slot === '鞋履')?.piece;
  const formality = pieces.reduce((s, p) => s + p.formality, 0) / pieces.length;
  const tags = [formality >= 0.58 ? '俐落正式' : formality >= 0.46 ? '休閒有型' : '輕鬆日常'];
  if (slots.some((s) => s.slot === '疊穿')) tags.push('有層次');
  if (scene.rain && shoe?.rainproof) tags.push('雨天可穿');
  else if (shoe && shoe.walk >= 0.9) tags.push('好走');
  return tags.join(' · ');
}

const shortColor = (p: Piece) => p.colorName || p.name.slice(0, 4);

function titleOf(slots: Look['slots'], used: Set<string>): string {
  const upper = slots.find((s) => s.slot === '外套') ?? slots.find((s) => s.slot === '上衣');
  const lower = slots.find((s) => s.slot === '下身');
  const shoe = slots.find((s) => s.slot === '鞋履');
  if (!upper || !lower) return slots.map((s) => shortColor(s.piece)).slice(0, 2).join('配');
  const inner = slots.find((s) => s.slot === '疊穿') ?? slots.find((s) => s.slot === '上衣');
  const accents = [inner && inner.piece.key !== upper.piece.key ? inner : undefined, shoe, inner];
  const titles = accents
    .filter((a) => a !== undefined)
    .map((a) => `${shortColor(upper.piece)}配${shortColor(lower.piece)}・${shortColor(a.piece)}${a.slot}`);
  const title = titles.find((t) => !used.has(t)) ?? titles[0];
  used.add(title);
  return title;
}

export function toSlots(look: Look['slots']): OutfitSlot[] {
  return [...look]
    .sort((a, b) => ORDER.indexOf(a.slot) - ORDER.indexOf(b.slot))
    .map(({ slot, piece }) =>
      piece.itemId
        ? { slot, itemId: piece.itemId, label: piece.name, status: 'in_closet' as const }
        : {
            slot,
            label: piece.name,
            status: 'unowned_pending' as const,
            unownedHint: `衣櫃裡沒有這件。${piece.suggestion?.why ?? ''}。你有類似的嗎？`,
          }
    );
}

/* ---------- 對外：產生兩組提案 ---------- */

export interface GenerateResult {
  proposals: OutfitProposal[];
  conflicts: string[];
  notes: string[];
  /** 衣櫃組不足 3 套時的原因 */
  closetNote?: string;
}

const CLOSET_COUNT = 3;
const IDEAL_COUNT = 3;

export function suggestionsFor(items: WardrobeItem[]): Piece[] {
  const owned = items.filter((i) => i.wearStatus !== '已封存');
  return SUGGESTIONS.filter((s) => !owned.some((i) => i.category === s.category && s.noun.test(i.name))).map(
    (s) => ({
      ...attributes(s.name, s.category, s.color, s.hex, s.extra),
      key: `new:${s.name}`,
      suggestion: { why: s.why },
    })
  );
}

export function generateProposals(
  items: WardrobeItem[],
  constraints: SelectedConstraint[],
  ctx: StyleContext,
  timestamp: string
): GenerateResult {
  const resolved = resolveConstraints(items, constraints);
  if (resolved.conflicts.length > 0) {
    return { proposals: [], conflicts: resolved.conflicts, notes: resolved.notes };
  }
  const scene = readScene(ctx);
  const wearable = items.filter((i) => i.wearStatus === '可穿').map(toPiece);
  const fixed = new Set(resolved.required.map((p) => p.key));

  const closet = pickDiverse(enumerate(wearable, resolved, scene, ctx.today, 0), CLOSET_COUNT, fixed);

  const extras = suggestionsFor(items);
  const accessories = extras.filter((p) => p.category === '配件' && (scene.targetWarmth > 4 || !/圍巾/.test(p.name)));
  const bodyExtras = extras.filter((p) => p.category !== '配件');
  const withExtras = enumerate([...wearable, ...bodyExtras], resolved, scene, ctx.today, 4)
    .map((look) => {
      if (look.slots.some((s) => s.piece.suggestion) || accessories.length === 0) return look;
      // 只多一件配件的幫助最小，排在真的換掉一件主要單品的後面。
      return {
        score: look.score - 0.08,
        slots: [...look.slots, { slot: '配件' as SlotName, piece: accessories[0] }],
      };
    })
    .filter((look) => look.slots.some((s) => s.piece.suggestion));
  const ideal = pickDiverse(withExtras, IDEAL_COUNT, fixed);

  const tags = [
    ...(resolved.required.length > 0 ? [`保留必穿 ${resolved.required.length} 件`] : []),
    ...(ctx.inspiration ? [`參考靈感 ${ctx.inspiration.inspirationId}`] : []),
    ...scene.applied.map((r) => (r.length > 16 ? `${r.slice(0, 16)}…` : r)),
  ];
  const titles = { ai_best: new Set<string>(), my_wardrobe: new Set<string>() };
  const build = (look: Look, group: 'ai_best' | 'my_wardrobe', index: number): OutfitProposal => {
    const add = look.slots.filter((s) => s.piece.suggestion).map((s) => s.piece);
    return {
      proposalId: `${group === 'ai_best' ? 'PROP-AI' : 'PROP-CL'}-${index + 1}`,
      group,
      code: group === 'ai_best' ? `理想 #${index + 1}` : `衣櫃 #${index + 1}`,
      title: titleOf(look.slots, titles[group]),
      vibeTag: vibe(look.slots, scene),
      appliedPreferences: tags,
      currentVersion: 1,
      versions: [
        {
          version: 1,
          summary: toSlots(look.slots).map((s) => s.label).join('＋'),
          reason:
            explain(look.slots, scene, ctx) +
            (add.length > 0 ? `建議補上${add.map((p) => `${p.name}（${p.suggestion!.why}）`).join('、')}。` : ''),
          timestamp,
          slots: toSlots(look.slots),
        },
      ],
    };
  };

  const notes = [...resolved.notes];
  if (scene.unreadable.length > 0) {
    notes.push(`這些偏好目前的規則看不懂，沒有套用：${scene.unreadable.join('、')}`);
  }
  return {
    proposals: [
      ...ideal.map((l, i) => build(l, 'ai_best', i)),
      ...closet.map((l, i) => build(l, 'my_wardrobe', i)),
    ],
    conflicts: [],
    notes,
    closetNote: closet.length < CLOSET_COUNT ? shortage(items, closet.length) : undefined,
  };
}

function shortage(items: WardrobeItem[], made: number): string {
  const wearable = items.filter((i) => i.wearStatus === '可穿');
  const count = (c: CategoryType) => wearable.filter((i) => i.category === c).length;
  const resting = items.filter((i) => i.wearStatus === '清洗中' || i.wearStatus === '收納中').length;
  const missing = [
    ...(count('洋裝') === 0 && count('上衣') === 0 ? ['上衣'] : []),
    ...(count('洋裝') === 0 && count('褲裙') === 0 ? ['褲裙'] : []),
    ...(count('鞋') === 0 ? ['鞋'] : []),
  ];
  return (
    (made === 0 ? '目前衣櫃還湊不出一整套' : `依目前條件只能湊出 ${made} 套不重複的搭配`) +
    (missing.length > 0
      ? `，還缺可穿的${missing.join('、')}`
      : `（可穿：上衣 ${count('上衣')}、褲裙 ${count('褲裙')}、洋裝 ${count('洋裝')}、鞋 ${count('鞋')}）`) +
    (resting > 0 ? `；另有 ${resting} 件清洗或收納中` : '') +
    '。'
  );
}

/** 顏色文字與代表色相近的單品；續聊指定「換成白鞋」時使用。 */
export function isColorLike(piece: Piece, hex: string): boolean {
  return labDistance(piece.tone.lab, rgbToLab(hexToRgb(hex))) < 22;
}
