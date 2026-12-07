import {
  ChatMessage,
  InspirationItem,
  OutfitProposal,
  PreferenceRule,
  SavedOutfit,
  SelectedConstraint,
  UserProfile,
  WardrobeItem,
  WearLog,
} from '../types';

const DB_NAME = 'outfit_atelier_db';
const DB_VERSION = 1;
const STORE_NAME = 'state';
const STATE_KEY = 'app_snapshot_v1';

export interface PersistedAppState {
  schemaVersion: 1;
  savedAt: string;
  currentUserId: string;
  profiles: UserProfile[];
  frankItems: WardrobeItem[];
  frankInspirations: InspirationItem[];
  frankConstraints: SelectedConstraint[];
  frankProposals: OutfitProposal[];
  frankMessages: ChatMessage[];
  frankPreferences: PreferenceRule[];
  frankSavedOutfits: SavedOutfit[];
  frankWearLogs: WearLog[];
  amberItems: WardrobeItem[];
  amberConstraints: SelectedConstraint[];
  amberMessages: ChatMessage[];
  selectedCityName?: string;
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB open failed'));
  });
}

export async function loadPersistedState(): Promise<PersistedAppState | null> {
  try {
    const db = await openDb();
    return await new Promise<PersistedAppState | null>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(STATE_KEY);
      req.onsuccess = () => resolve((req.result as PersistedAppState) || null);
      req.onerror = () => reject(req.error);
    });
  } catch {
    try {
      const raw = localStorage.getItem(STATE_KEY);
      return raw ? (JSON.parse(raw) as PersistedAppState) : null;
    } catch {
      return null;
    }
  }
}

export async function savePersistedState(state: PersistedAppState): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(state, STATE_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    try {
      localStorage.setItem(STATE_KEY, JSON.stringify(state));
    } catch {
      // Ignore quota errors in restricted/private mode
    }
  }
}

export async function clearPersistedState(): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(STATE_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // ignore
  }
  try {
    localStorage.removeItem(STATE_KEY);
  } catch {
    // ignore
  }
}
