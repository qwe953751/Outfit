import type { AppData } from '../types';
import { normalizeSnapshot } from '../state/migrate';
import { registerPhotoUrl, resolvedPhotoUrl } from './assets';

/**
 * 本機持久化。文字資料與照片分開存：改一句話不必重寫全部照片。
 * 舊版資料庫（outfit_atelier_db）只讀不寫，遷移後仍原樣留著當退路。
 */
const DB_NAME = 'outfit_wardrobe_db';
const STATE_STORE = 'state';
const PHOTO_STORE = 'photos';
const STATE_KEY = 'snapshot';

const LEGACY_DB = 'outfit_atelier_db';
const LEGACY_KEY = 'app_snapshot_v1';

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (!dbPromise) {
    dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        req.result.createObjectStore(STATE_STORE);
        req.result.createObjectStore(PHOTO_STORE);
      };
      req.onsuccess = () => {
        const db = req.result;
        // iOS 切到背景後可能關掉連線；下次使用時重新開啟。
        db.onclose = () => {
          dbPromise = null;
        };
        db.onversionchange = () => {
          db.close();
          dbPromise = null;
        };
        resolve(db);
      };
      req.onerror = () => reject(req.error);
    });
    dbPromise.catch(() => {
      dbPromise = null;
    });
  }
  return dbPromise;
}

async function read<T>(store: string, key: IDBValidKey): Promise<T | undefined> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const req = db.transaction(store, 'readonly').objectStore(store).get(key);
    req.onsuccess = () => resolve(req.result as T | undefined);
    req.onerror = () => reject(req.error);
  });
}

async function write(store: string, key: IDBValidKey, value: unknown): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(store, 'readwrite');
    tx.objectStore(store).put(value, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('寫入被中止'));
  });
}

/** 讀舊版快照。資料庫不存在時 indexedDB.open 會順手建一個空的，所以在升級階段中止。 */
function readLegacySnapshot(): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(LEGACY_DB);
    let missing = false;
    req.onupgradeneeded = () => {
      missing = true;
      req.transaction?.abort();
    };
    req.onerror = () => (missing ? resolve(undefined) : reject(req.error));
    req.onsuccess = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('state')) {
        db.close();
        resolve(undefined);
        return;
      }
      const get = db.transaction('state', 'readonly').objectStore('state').get(LEGACY_KEY);
      get.onsuccess = () => {
        db.close();
        resolve(get.result);
      };
      get.onerror = () => {
        db.close();
        reject(get.error);
      };
    };
  });
}

/* ---------- 照片 ---------- */

/** 寫入後讀回核對大小，確定真的存進去才回傳編號。 */
export async function savePhoto(blob: Blob): Promise<string> {
  const key = crypto.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  await write(PHOTO_STORE, key, blob);
  const stored = await read<Blob>(PHOTO_STORE, key);
  if (!stored || stored.size !== blob.size) throw new Error('照片寫入後核對不符');
  const url = `idb:${key}`;
  registerPhotoUrl(url, URL.createObjectURL(stored));
  return url;
}

/** 對資料中每一個照片網址套用轉換（單品、靈感、實穿共用一條路徑，避免漏掉其中一種）。 */
async function mapPhotoUrls(
  data: AppData,
  fn: (url: string) => Promise<string>
): Promise<AppData> {
  const workspaces: AppData['workspaces'] = {};
  for (const [id, ws] of Object.entries(data.workspaces)) {
    const items = [];
    for (const item of ws.items) {
      const photos = [];
      for (const p of item.photos || []) photos.push({ ...p, url: await fn(p.url) });
      items.push({ ...item, photos });
    }
    const inspirations = [];
    for (const ins of ws.inspirations) {
      const photos = [];
      for (const p of ins.photos || []) photos.push({ ...p, url: await fn(p.url) });
      inspirations.push({ ...ins, photos });
    }
    const wearLogs = [];
    for (const log of ws.wearLogs) {
      wearLogs.push(log.photoUrl ? { ...log, photoUrl: await fn(log.photoUrl) } : log);
    }
    workspaces[id] = { ...ws, items, inspirations, wearLogs };
  }
  return { ...data, workspaces };
}

/** 把內嵌的 data: 照片（舊版快照、備份檔）搬進照片庫。 */
export function storeInlinePhotos(data: AppData): Promise<AppData> {
  const done = new Map<string, string>();
  return mapPhotoUrls(data, async (url) => {
    if (!url?.startsWith('data:')) return url;
    const cached = done.get(url);
    if (cached) return cached;
    const saved = await savePhoto(await (await fetch(url)).blob());
    done.set(url, saved);
    return saved;
  });
}

async function registerStoredPhotos(data: AppData): Promise<void> {
  await mapPhotoUrls(data, async (url) => {
    if (url?.startsWith('idb:') && !resolvedPhotoUrl(url)) {
      const blob = await read<Blob>(PHOTO_STORE, url.slice(4));
      if (blob) registerPhotoUrl(url, URL.createObjectURL(blob));
    }
    return url;
  });
}

/* ---------- 快照 ---------- */

/** 沒有資料回 null；讀取失敗會丟出錯誤，呼叫端不可當成「沒有資料」而覆蓋。 */
export async function loadAppData(): Promise<AppData | null> {
  const current = await read<unknown>(STATE_STORE, STATE_KEY);
  if (current) {
    const data = normalizeSnapshot(current);
    if (!data) throw new Error('本機資料格式無法辨識');
    await registerStoredPhotos(data);
    return data;
  }
  const legacy = await readLegacySnapshot();
  if (!legacy) return null;
  const migrated = normalizeSnapshot(legacy);
  if (!migrated) throw new Error('舊版資料格式無法辨識');
  const stored = await storeInlinePhotos(migrated);
  await saveAppData(stored);
  return stored;
}

export async function saveAppData(data: AppData): Promise<void> {
  await write(STATE_STORE, STATE_KEY, data);
}

/** 請瀏覽器不要在空間不足時自動清掉；不支援或被拒絕都不影響使用。 */
export async function requestPersistentStorage(): Promise<void> {
  try {
    if (navigator.storage?.persist && !(await navigator.storage.persisted())) {
      await navigator.storage.persist();
    }
  } catch {
    // 瀏覽器不支援時沒有替代做法，靠使用者匯出備份
  }
}

/* ---------- 備份 ---------- */

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

/** 備份檔內嵌全部照片，拿到另一台裝置也能完整還原。缺任何一張就失敗，不產生殘缺的備份。 */
export async function buildBackup(data: AppData): Promise<Blob> {
  const full = await mapPhotoUrls(data, async (url) => {
    if (!url?.startsWith('idb:')) return url;
    const blob = await read<Blob>(PHOTO_STORE, url.slice(4));
    if (!blob) throw new Error('有照片讀不到，備份未產生');
    return blobToDataUrl(blob);
  });
  return new Blob([JSON.stringify({ ...full, savedAt: new Date().toISOString() })], {
    type: 'application/json',
  });
}

export async function readBackup(file: File): Promise<AppData | null> {
  const data = normalizeSnapshot(JSON.parse(await file.text()));
  return data ? storeInlinePhotos(data) : null;
}
