import type { AppData, SiteNote, Workspace } from '../types';
import { backupContents, normalizeSnapshot } from '../state/migrate';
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
      // 升級連線版本，讓仍開著的舊版分頁停止寫入新格式。
      const req = indexedDB.open(DB_NAME, 3);
      req.onupgradeneeded = (event) => {
        if (event.oldVersion === 0) {
          req.result.createObjectStore(STATE_STORE);
          req.result.createObjectStore(PHOTO_STORE);
        }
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

/** 雲端照片以內容雜湊當編號：同一張照片在任何裝置都是同一個編號，重傳不會重複。 */
export async function contentKey(blob: Blob): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export const readPhoto = (key: string) => read<Blob>(PHOTO_STORE, key);

/**
 * 原圖（選取時的原始檔案，保留檔名與格式）暫存在這台，和縮小後的照片放同一個庫、編號加上後綴。
 * 上傳到使用者的 Google 雲端硬碟後就刪掉，這台只留縮小版當顯示用的快取。
 */
const ORIGINAL = '#original';
export const readOriginal = (key: string) => read<Blob>(PHOTO_STORE, key + ORIGINAL);

/**
 * 刪掉不再需要的暫存原圖。要留哪些由 keepOf 依「同一個交易裡讀到的最新存檔」決定，
 * 同步途中剛入庫的照片不會被誤刪。
 */
export async function pruneOriginals(keepOf: (data: AppData) => Set<string>): Promise<number> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction([STATE_STORE, PHOTO_STORE], 'readwrite');
    const store = tx.objectStore(PHOTO_STORE);
    const request = tx.objectStore(STATE_STORE).get(STATE_KEY);
    let removed = 0;
    request.onsuccess = () => {
      const data = request.result === undefined ? null : normalizeSnapshot(request.result);
      if (!data) return;
      const keep = keepOf(data);
      const cursor = store.openKeyCursor();
      cursor.onsuccess = () => {
        const c = cursor.result;
        if (!c) return;
        const key = String(c.key);
        if (key.endsWith(ORIGINAL) && !keep.has(key.slice(0, -ORIGINAL.length))) {
          store.delete(c.key);
          removed++;
        }
        c.continue();
      };
    };
    tx.oncomplete = () => resolve(removed);
    tx.onerror = () => reject(tx.error);
  });
}

/** 存入從雲端下載的照片：先核對內容和編號相符，寫入後讀回核對大小。 */
export async function storeCloudPhoto(blob: Blob, key: string): Promise<void> {
  if ((await contentKey(blob)) !== key) throw new Error('下載的照片內容不符');
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(PHOTO_STORE, 'readwrite');
    tx.objectStore(PHOTO_STORE).put(blob, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  const stored = await read<Blob>(PHOTO_STORE, key);
  if (!stored || stored.size !== blob.size) throw new Error('照片寫入後核對不符');
  registerPhotoUrl(`idb:${key}`, URL.createObjectURL(stored));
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
    let intakeDraft = ws.intakeDraft;
    if (intakeDraft) {
      const entries = [];
      for (const entry of intakeDraft.entries) {
        const photos = [];
        for (const photo of entry.photos) photos.push({ ...photo, url: await fn(photo.url) });
        entries.push({ ...entry, photos });
      }
      intakeDraft = { ...intakeDraft, entries };
    }
    workspaces[id] = { ...ws, items, inspirations, wearLogs, intakeDraft };
  }
  return { ...data, workspaces };
}

export async function registerStoredPhotos(data: AppData): Promise<void> {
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
  return restoreSnapshot(migrated, true);
}

/** 直接讀資料庫裡的雲端登入資料：其他分頁可能剛換了新憑證，這個分頁畫面上的還是舊的。 */
export async function readStoredCloud(): Promise<AppData['cloud']> {
  const raw = await read<unknown>(STATE_STORE, STATE_KEY);
  return raw === undefined ? undefined : normalizeSnapshot(raw)?.cloud;
}

/** blob 是縮小後顯示用的照片；original 是原圖，要上傳到使用者的雲端硬碟。 */
export type PendingPhoto = { url: string; blob: Blob; original?: Blob };

export function pendingPhoto(blob: Blob, original?: Blob): PendingPhoto {
  const key = crypto.randomUUID?.() || Date.now() + '-' + Math.random().toString(36).slice(2);
  return { url: 'idb:' + key, blob, ...(original ? { original } : {}) };
}

/** 交易內以最新快照為基礎更新；照片和資料一起成功或回滾。 */
export async function commitAppData(
  apply: (current: AppData | null) => AppData,
  photos: PendingPhoto[] = []
): Promise<AppData> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(photos.length ? [STATE_STORE, PHOTO_STORE] : STATE_STORE, 'readwrite');
    const state = tx.objectStore(STATE_STORE);
    const request = state.get(STATE_KEY);
    let failure: unknown;
    let next: AppData;
    let wrote = false;
    request.onsuccess = () => {
      try {
        const raw = request.result;
        const current = raw === undefined ? null : normalizeSnapshot(raw);
        if (raw !== undefined && !current) throw new Error('本機資料格式無法辨識');
        next = apply(current);
        if (next === current) return;
        for (const { url, blob, original } of photos) {
          tx.objectStore(PHOTO_STORE).put(blob, url.slice(4));
          if (original) tx.objectStore(PHOTO_STORE).put(original, url.slice(4) + ORIGINAL);
        }
        next = { ...next, savedAt: new Date().toISOString() };
        state.put(next, STATE_KEY);
        wrote = true;
      } catch (error) {
        failure = error;
        tx.abort();
      }
    };
    tx.oncomplete = () => {
      if (wrote) {
        for (const { url, blob } of photos) registerPhotoUrl(url, URL.createObjectURL(blob));
      }
      resolve(next);
    };
    tx.onabort = () => reject(failure ?? tx.error ?? new Error('寫入被中止'));
  });
}

/** 解析完所有照片才替換快照，舊版首次遷移也不覆蓋另一個分頁剛寫入的資料。 */
export async function restoreSnapshot(data: AppData, onlyIfEmpty = false): Promise<AppData> {
  const photos = new Map<string, PendingPhoto>();
  const restored = await mapPhotoUrls(data, async (url) => {
    if (url?.startsWith('idb:')) {
      if (!await read<Blob>(PHOTO_STORE, url.slice(4))) throw new Error('備份中的照片讀不到');
      return url;
    }
    if (!url?.startsWith('data:')) return url;
    let photo = photos.get(url);
    if (!photo) {
      const response = await fetch(url);
      if (!response.ok) throw new Error('備份中的照片讀不到');
      photo = pendingPhoto(await response.blob());
      photos.set(url, photo);
    }
    return photo.url;
  });
  const result = await commitAppData(
    (current) => onlyIfEmpty && current ? current : restored,
    [...photos.values()]
  );
  await registerStoredPhotos(result);
  return result;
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

export function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

/**
 * 備份檔只含目前使用者的衣櫃和這台的筆記（不含其他使用者的資料），內嵌全部照片，拿到另一台裝置也能完整還原。
 * 缺任何一張就失敗，不產生殘缺的備份。
 */
export async function buildBackup(data: AppData): Promise<Blob> {
  const id = data.currentUserId;
  const mine: AppData = {
    ...data,
    profiles: data.profiles.filter((p) => p.profileId === id),
    workspaces: { [id]: { ...data.workspaces[id], workerChat: undefined } },
  };
  const full = await mapPhotoUrls(mine, async (url) => {
    if (!url?.startsWith('idb:')) return url;
    const blob = await read<Blob>(PHOTO_STORE, url.slice(4));
    if (!blob) throw new Error('有照片讀不到，備份未產生');
    return blobToDataUrl(blob);
  });
  // 登入憑證不能跟著備份檔外流。
  return new Blob([JSON.stringify({ ...full, cloud: undefined, savedAt: new Date().toISOString() })], {
    type: 'application/json',
  });
}

/** 讀備份檔，備份裡的照片轉成待寫入的照片，呼叫端和衣櫃同一個交易寫入。格式不符回 null。 */
export async function readBackup(file: File): Promise<{ workspace: Workspace; notes: SiteNote[]; photos: PendingPhoto[] } | null> {
  const contents = backupContents(JSON.parse(await file.text()));
  if (!contents) return null;
  const photos = new Map<string, PendingPhoto>();
  const mapped = await mapPhotoUrls({ workspaces: { backup: contents.workspace } } as unknown as AppData, async (url) => {
    if (url?.startsWith('idb:')) {
      if (!await read<Blob>(PHOTO_STORE, url.slice(4))) throw new Error('備份中的照片讀不到');
      return url;
    }
    if (!url?.startsWith('data:')) return url;
    let photo = photos.get(url);
    if (!photo) {
      const response = await fetch(url);
      if (!response.ok) throw new Error('備份中的照片讀不到');
      photo = pendingPhoto(await response.blob());
      photos.set(url, photo);
    }
    return photo.url;
  });
  return { workspace: mapped.workspaces.backup, notes: contents.notes, photos: [...photos.values()] };
}
