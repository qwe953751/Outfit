export type Rgb = [number, number, number];
export type Lab = [number, number, number];

export function hexToRgb(hex: string): Rgb {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
  if (!m) return [150, 145, 138];
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export function rgbToHex([r, g, b]: Rgb): string {
  const h = (v: number) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0');
  return `#${h(r)}${h(g)}${h(b)}`.toUpperCase();
}

export function rgbToLab([r, g, b]: Rgb): Lab {
  const lin = (v: number) => {
    const c = v / 255;
    return c > 0.04045 ? ((c + 0.055) / 1.055) ** 2.4 : c / 12.92;
  };
  const [R, G, B] = [lin(r), lin(g), lin(b)];
  const f = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const x = f((R * 0.4124 + G * 0.3576 + B * 0.1805) / 0.95047);
  const y = f(R * 0.2126 + G * 0.7152 + B * 0.0722);
  const z = f((R * 0.0193 + G * 0.1192 + B * 0.9505) / 1.08883);
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}

export function labDistance(a: Lab, b: Lab): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

/** 上傳照片時建議的顏色名稱；也用來理解「喜歡大地色」「不要黑色」這類文字。 */
export const COLOR_TABLE: { name: string; hex: string; words: string[] }[] = [
  { name: '白', hex: '#F7F6F3', words: ['白'] },
  { name: '米白', hex: '#EEE8DA', words: ['米白', '奶油', '象牙', '杏'] },
  { name: '米色', hex: '#D8C7AF', words: ['米色', '沙', '米', '燕麥'] },
  { name: '卡其', hex: '#B59F78', words: ['卡其', '駝'] },
  { name: '焦糖棕', hex: '#9C5E34', words: ['焦糖', '橘棕'] },
  { name: '深棕', hex: '#553826', words: ['深棕', '咖啡', '栗', '棕', '褐'] },
  { name: '淺灰', hex: '#C4C5C7', words: ['淺灰', '銀'] },
  { name: '灰', hex: '#8B8D91', words: ['灰'] },
  { name: '深灰', hex: '#45474B', words: ['深灰', '炭灰', '鐵灰'] },
  { name: '黑', hex: '#1B1B1D', words: ['黑'] },
  { name: '深藍', hex: '#26334F', words: ['深藍', '藏青', '海軍', '丹寧', '牛仔'] },
  { name: '藍', hex: '#3F68A8', words: ['藍'] },
  { name: '淺藍', hex: '#A9BFD6', words: ['淺藍', '霧藍', '水藍', '灰藍'] },
  { name: '橄欖綠', hex: '#5E6850', words: ['橄欖', '軍綠', '墨綠'] },
  { name: '綠', hex: '#3F8357', words: ['綠'] },
  { name: '酒紅', hex: '#6E2531', words: ['酒紅', '磚紅', '勃艮第'] },
  { name: '紅', hex: '#BF3434', words: ['紅'] },
  { name: '粉', hex: '#E5B7BB', words: ['粉'] },
  { name: '橘', hex: '#D97B35', words: ['橘', '橙'] },
  { name: '黃', hex: '#E3C04D', words: ['黃', '芥末'] },
  { name: '紫', hex: '#735C8C', words: ['紫'] },
];

const TABLE_LAB = COLOR_TABLE.map((c) => ({ ...c, lab: rgbToLab(hexToRgb(c.hex)) }));

export function nearestColor(hex: string): { name: string; hex: string } {
  const lab = rgbToLab(hexToRgb(hex));
  return TABLE_LAB.reduce((best, c) =>
    labDistance(c.lab, lab) < labDistance(best.lab, lab) ? c : best
  );
}

/** 從使用者手打的顏色文字找代表色；最長的詞優先（「深灰」不會被當成「灰」）。 */
export function hexFromColorName(text: string): string | null {
  let best: { hex: string; length: number } | null = null;
  for (const c of COLOR_TABLE) {
    for (const w of [c.name, ...c.words]) {
      if (text.includes(w) && (!best || w.length > best.length)) best = { hex: c.hex, length: w.length };
    }
  }
  return best?.hex ?? null;
}

export interface Tone {
  lab: Lab;
  chroma: number;
  /** Lab 色相角 0–360 */
  hue: number;
  neutral: boolean;
  /** 米、駝、棕、橄欖等低飽和暖色 */
  earth: boolean;
}

export function toneOf(hex: string): Tone {
  const lab = rgbToLab(hexToRgb(hex));
  const chroma = Math.hypot(lab[1], lab[2]);
  const hue = (Math.atan2(lab[2], lab[1]) * 180) / Math.PI + (lab[2] < 0 ? 360 : 0);
  const neutral = chroma < 9 || (lab[0] > 88 && chroma < 13) || (lab[0] < 22 && chroma < 14);
  return { lab, chroma, hue, neutral, earth: !neutral && hue >= 35 && hue <= 138 && chroma < 46 };
}

/** 兩件單品的配色分數 0–1。中性色百搭；有彩色看色相距離，避開不上不下的中段。 */
export function harmony(a: Tone, b: Tone): number {
  const contrast = Math.abs(a.lab[0] - b.lab[0]);
  if (a.neutral && b.neutral) return contrast >= 18 ? 0.9 : 0.76;
  if (a.neutral || b.neutral) return contrast >= 12 ? 0.88 : 0.76;
  const raw = Math.abs(a.hue - b.hue);
  const gap = Math.min(raw, 360 - raw);
  if (a.earth && b.earth) return contrast >= 10 ? 0.88 : 0.72;
  if (gap < 28) return contrast >= 12 ? 0.8 : 0.68;
  if (a.earth || b.earth) return 0.7;
  if (gap < 70) return 0.58;
  if (gap < 150) return 0.4;
  return 0.5;
}
