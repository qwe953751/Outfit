import { labDistance, rgbToHex, rgbToLab, type Lab, type Rgb } from './color.ts';

/**
 * 在瀏覽器內比對照片：顏色分布＋輪廓，不上傳、不呼叫模型。
 * 只負責「把像的排前面」，是不是同一件永遠由使用者確認。
 */
export const SAMPLE_SIZE = 64;
const GRID = 8;
const L_BINS = 6;
const AB_BINS = 8;

export interface PhotoDescriptor {
  histogram: Float32Array;
  shape: Float32Array;
  aspect: number;
  dominantHex: string;
}

function median(values: number[]): number {
  const s = [...values].sort((a, b) => a - b);
  return s[s.length >> 1];
}

export function describePixels(
  rgba: ArrayLike<number>,
  width: number,
  height: number,
  imageAspect = 1
): PhotoDescriptor {
  const rgb: Rgb[] = [];
  const lab: Lab[] = [];
  for (let i = 0; i < width * height; i++) {
    const px: Rgb = [rgba[i * 4], rgba[i * 4 + 1], rgba[i * 4 + 2]];
    rgb.push(px);
    lab.push(rgbToLab(px));
  }

  // 背景＝畫面外框的中位色；與背景差異夠大的像素才算衣服。
  const border: Lab[] = [];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (x < 3 || y < 3 || x >= width - 3 || y >= height - 3) border.push(lab[y * width + x]);
    }
  }
  const background: Lab = [0, 1, 2].map((c) => median(border.map((p) => p[c]))) as Lab;
  let mask = lab.map((p) => labDistance(p, background) > 13);
  const coverage = mask.filter(Boolean).length / mask.length;
  if (coverage < 0.06 || coverage > 0.94) {
    // 白衣放白牆、或衣服塞滿畫面：改看中央橢圓。
    mask = lab.map((_, i) => {
      const dx = ((i % width) / width - 0.5) / 0.36;
      const dy = (Math.floor(i / width) / height - 0.5) / 0.42;
      return dx * dx + dy * dy <= 1;
    });
  }

  let [x0, y0, x1, y1] = [width, height, 0, 0];
  const histogram = new Float32Array(L_BINS * AB_BINS * AB_BINS);
  let weightSum = 0;
  const soft = (v: number, bins: number) => {
    const p = Math.max(0, Math.min(bins - 1, v));
    const lo = Math.min(bins - 2, Math.floor(p));
    return { lo, t: p - lo };
  };
  for (let i = 0; i < lab.length; i++) {
    if (!mask[i]) continue;
    const x = i % width;
    const y = Math.floor(i / width);
    x0 = Math.min(x0, x);
    x1 = Math.max(x1, x);
    y0 = Math.min(y0, y);
    y1 = Math.max(y1, y);
    const dist = Math.hypot(x / width - 0.5, y / height - 0.5);
    const w = Math.exp(-dist * dist * 5);
    weightSum += w;
    // 相鄰色階按比例分攤，光線略變時分布不會整個跳格。
    const L = soft((lab[i][0] / 100) * (L_BINS - 1), L_BINS);
    const A = soft(((lab[i][1] + 42) / 84) * (AB_BINS - 1), AB_BINS);
    const B = soft(((lab[i][2] + 42) / 84) * (AB_BINS - 1), AB_BINS);
    for (const dl of [0, 1])
      for (const da of [0, 1])
        for (const db of [0, 1]) {
          const part =
            (dl ? L.t : 1 - L.t) * (da ? A.t : 1 - A.t) * (db ? B.t : 1 - B.t) * w;
          histogram[((L.lo + dl) * AB_BINS + A.lo + da) * AB_BINS + B.lo + db] += part;
        }
  }
  for (let i = 0; i < histogram.length; i++) histogram[i] /= weightSum || 1;

  const boxW = Math.max(1, x1 - x0 + 1);
  const boxH = Math.max(1, y1 - y0 + 1);
  const shape = new Float32Array(GRID * GRID);
  const cells = new Float32Array(GRID * GRID);
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const cell =
        Math.min(GRID - 1, Math.floor(((y - y0) / boxH) * GRID)) * GRID +
        Math.min(GRID - 1, Math.floor(((x - x0) / boxW) * GRID));
      cells[cell]++;
      if (mask[y * width + x]) shape[cell]++;
    }
  }
  for (let i = 0; i < shape.length; i++) shape[i] /= cells[i] || 1;

  return {
    histogram,
    shape,
    aspect: (boxW / boxH) * imageAspect,
    dominantHex: dominantColor(rgb, lab, mask),
  };
}

/** 佔最多的顏色群的平均色（不是整件平均，否則條紋會混出不存在的顏色）。 */
function dominantColor(rgb: Rgb[], lab: Lab[], mask: boolean[]): string {
  const picked = lab.map((_, i) => i).filter((i) => mask[i]);
  let best: number[] = [];
  const step = Math.max(1, Math.floor(picked.length / 60));
  for (let s = 0; s < picked.length; s += step) {
    const group = picked.filter((i) => labDistance(lab[i], lab[picked[s]]) < 14);
    if (group.length > best.length) best = group;
  }
  if (best.length === 0) return '#96918A';
  const sum = best.reduce<Rgb>(
    (acc, i) => [acc[0] + rgb[i][0], acc[1] + rgb[i][1], acc[2] + rgb[i][2]],
    [0, 0, 0]
  );
  return rgbToHex([sum[0] / best.length, sum[1] / best.length, sum[2] / best.length]);
}

/** 0＝幾乎相同，1＝完全不同。 */
export function descriptorDistance(a: PhotoDescriptor, b: PhotoDescriptor): number {
  let overlap = 0;
  for (let i = 0; i < a.histogram.length; i++) overlap += Math.min(a.histogram[i], b.histogram[i]);
  let shape = 0;
  for (let i = 0; i < a.shape.length; i++) shape += Math.abs(a.shape[i] - b.shape[i]);
  const aspect = Math.min(1, Math.abs(Math.log(a.aspect / b.aspect)));
  return 0.6 * (1 - overlap) + 0.28 * (shape / a.shape.length) + 0.12 * aspect;
}

/** 超過這個距離就不當成候選，顯示「找不到」。數值由示範照片的變形測試決定。 */
export const MATCH_THRESHOLD = 0.5;

export function matchLabel(distance: number): string {
  if (distance < 0.2) return '顏色與輪廓都很接近';
  if (distance < 0.35) return '顏色或輪廓接近';
  return '部分相似';
}
