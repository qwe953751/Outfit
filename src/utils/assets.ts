/**
 * Resolves public static asset paths safely across both local dev (/)
 * and GitHub Pages subpath (/Outfit/) or custom domains.
 */
export function assetUrl(path: string): string {
  if (!path) return '';
  if (
    path.startsWith('data:') ||
    path.startsWith('blob:') ||
    path.startsWith('http://') ||
    path.startsWith('https://')
  ) {
    return path;
  }
  const clean = path.replace(/^\/+/, '');
  const base = import.meta.env.BASE_URL || './';
  return `${base.endsWith('/') ? base : `${base}/`}${clean}`;
}

export interface ProcessedImageResult {
  dataUrl: string;
  originalFilename: string;
  mimeType: string;
  width: number;
  height: number;
}

/**
 * Reads a user-selected image file (desktop upload or mobile camera capture)
 * and creates a display-ready WebP/JPEG preview while preserving original file metadata.
 */
export async function processUploadedImage(
  file: File,
  maxDimension = 1200,
  quality = 0.84
): Promise<ProcessedImageResult> {
  const rawDataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('無法讀取圖片檔案'));
    reader.readAsDataURL(file);
  });

  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('瀏覽器無法直接解碼此圖片格式'));
      el.src = rawDataUrl;
    });

    const scale = Math.min(1, maxDimension / Math.max(img.width || 1, img.height || 1));
    const width = Math.max(1, Math.round(img.width * scale));
    const height = Math.max(1, Math.round(img.height * scale));

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      return {
        dataUrl: rawDataUrl,
        originalFilename: file.name,
        mimeType: file.type || 'image/jpeg',
        width: img.width,
        height: img.height,
      };
    }

    ctx.drawImage(img, 0, 0, width, height);
    const compressed = canvas.toDataURL('image/jpeg', quality);

    return {
      dataUrl: compressed,
      originalFilename: file.name,
      mimeType: file.type || 'image/jpeg',
      width,
      height,
    };
  } catch {
    // Fallback if browser cannot decode format (e.g. HEIC on non-Safari desktop)
    return {
      dataUrl: rawDataUrl,
      originalFilename: file.name,
      mimeType: file.type || 'application/octet-stream',
      width: 0,
      height: 0,
    };
  }
}
