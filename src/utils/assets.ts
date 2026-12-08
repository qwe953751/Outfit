import { describePixels, SAMPLE_SIZE, type PhotoDescriptor } from '../engine/vision.ts';

/** `idb:<key>`（照片庫編號）→ 這次開站產生的 blob: 網址。 */
const photoUrls = new Map<string, string>();

export function registerPhotoUrl(url: string, objectUrl: string): void {
  photoUrls.set(url, objectUrl);
}

export function resolvedPhotoUrl(url: string): string | undefined {
  return photoUrls.get(url);
}

/**
 * 所有圖片網址的唯一解析點：內建圖（相容本機 / 與 GitHub Pages /Outfit/ 子路徑）、
 * 本機照片庫（idb:）、以及 data:／blob:／http(s)。
 */
export function assetUrl(path?: string): string {
  if (!path) return '';
  if (path.startsWith('idb:')) return photoUrls.get(path) || '';
  if (/^(data:|blob:|https?:\/\/)/.test(path)) return path;
  const clean = path.replace(/^\/+/, '');
  const base = import.meta.env.BASE_URL || './';
  return `${base.endsWith('/') ? base : `${base}/`}${clean}`;
}

export interface ProcessedPhoto {
  blob: Blob;
  previewUrl: string;
  originalFilename: string;
  mimeType: string;
  descriptor: PhotoDescriptor;
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('無法解碼圖片'));
    el.src = src;
  });
}

function describeImage(img: HTMLImageElement): PhotoDescriptor {
  const canvas = document.createElement('canvas');
  canvas.width = SAMPLE_SIZE;
  canvas.height = SAMPLE_SIZE;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('瀏覽器無法處理圖片');
  ctx.drawImage(img, 0, 0, SAMPLE_SIZE, SAMPLE_SIZE);
  const { data } = ctx.getImageData(0, 0, SAMPLE_SIZE, SAMPLE_SIZE);
  return describePixels(data, SAMPLE_SIZE, SAMPLE_SIZE, img.naturalWidth / img.naturalHeight);
}

/**
 * 把選取或拍攝的照片縮成可長期保存的 JPEG（同時去除 EXIF 定位），並取出顏色與輪廓特徵。
 * 瀏覽器無法解碼（例如 Chrome 開 HEIC）時直接回報，不存一張打不開的照片。
 */
export async function processPhoto(file: File, maxDimension = 1200): Promise<ProcessedPhoto> {
  const source = URL.createObjectURL(file);
  try {
    const img = await loadImage(source).catch(() => {
      throw new Error(
        /hei[cf]/i.test(`${file.type} ${file.name}`)
          ? `「${file.name}」是 HEIC，這個瀏覽器打不開；請用 iPhone／Mac 的 Safari 上傳，或先轉成 JPG`
          : `「${file.name}」不是可讀取的圖片`
      );
    });
    const scale = Math.min(1, maxDimension / Math.max(img.naturalWidth, img.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('瀏覽器無法處理圖片');
    // 去背 PNG 轉 JPEG 時透明處會變黑，先鋪白底。
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, 'image/jpeg', 0.84)
    );
    if (!blob) throw new Error(`「${file.name}」壓縮失敗`);
    const previewUrl = URL.createObjectURL(blob);
    return {
      blob,
      previewUrl,
      originalFilename: file.name,
      mimeType: file.type || 'image/jpeg',
      descriptor: describeImage(await loadImage(previewUrl)),
    };
  } finally {
    URL.revokeObjectURL(source);
  }
}

const descriptorCache = new Map<string, Promise<PhotoDescriptor>>();

/** 已入庫照片的特徵；同一張只算一次，失敗的不快取。 */
export function photoDescriptor(url: string): Promise<PhotoDescriptor> {
  let cached = descriptorCache.get(url);
  if (!cached) {
    cached = loadImage(assetUrl(url)).then(describeImage);
    cached.catch(() => descriptorCache.delete(url));
    descriptorCache.set(url, cached);
  }
  return cached;
}
