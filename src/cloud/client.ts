import type { CloudLink } from '../types';
import type { Row, TableName } from './rows.ts';

import type { ChatInput, ChatStatus } from './chat';
import type { SimilarityStatus } from './useSimilaritySearch';

/**
 * 和 Investment 相同的做法：瀏覽器用公開的 publishable key 直接登入 Supabase Auth，
 * 帶著登入憑證呼叫 Edge Function；Google 金鑰只在 Edge Function secrets。
 * publishable key 本來就是公開的，資料要靠登入憑證與函式的權限檢查才拿得到。
 */
export const SUPABASE = {
  url: import.meta.env?.VITE_SUPABASE_URL || 'https://nnypwnvxpktylkptdnzu.supabase.co',
  publishableKey: import.meta.env?.VITE_SUPABASE_PUBLISHABLE_KEY || 'sb_publishable_VIXxl4cM3aV-brspV3DxGA_8uw9EJbG',
};
const FUNCTION = 'outfit-sync';

export class CloudError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

async function request<T>(path: string, init: RequestInit): Promise<{ status: number; data: T & { error?: string; message?: string; error_code?: string } }> {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), 120_000);
  try {
    const res = await fetch(`${SUPABASE.url}${path}`, { ...init, cache: 'no-store', signal: abort.signal });
    const text = await res.text();
    return { status: res.status, data: text ? JSON.parse(text) : {} };
  } catch {
    throw new CloudError('network', navigator.onLine === false ? '目前沒有網路' : '連不到雲端');
  } finally {
    clearTimeout(timer);
  }
}

export type Tokens = Pick<CloudLink, 'access' | 'refresh'>;

/** 帳號是 3～20 個英文字母或數字；Supabase Auth 要 email，所以登入時接上 @outfit.local。 */
export const ACCOUNT_PATTERN = /^[a-z0-9]{3,20}$/;
export const MIN_PASSWORD = 6;
export const accountEmail = (account: string) => {
  const text = account.trim().toLowerCase();
  return text.includes('@') ? text : `${text}@outfit.local`;
};
export const accountOf = (email: string) => email.split('@')[0];

/** 後端說的這個帳號：角色、顯示名稱、有沒有綁定試算表（空字串＝沒有，只存在這台）。 */
export interface Me {
  account: string;
  email: string;
  name: string;
  role: 'owner' | 'member';
  sheetUrl: string;
  /** 綁定試算表時要分享給的 Google service account。 */
  serviceAccount: string;
  /** 本人的 Google 雲端硬碟資料夾，見 DriveStatus。 */
  drive: DriveStatus;
  workspace?: GoogleWorkspace | null;
  chat?: ChatAccess | null;
}

/** contract 是後端支援的聊天契約版本；photos 是這個帳號能不能附照片。 */
export interface ChatAccess {
  contract: number;
  photos: boolean;
}

export interface GoogleWorkspace {
  folderUrl: string;
  writerEmail: string;
  type?: 'folder' | 'shared';
  requested?: boolean;
  /** 照片由本人的 Google 授權存取；authorized 是已經按過「允許」。 */
  ownerAuthorization?: boolean;
  authorized?: boolean;
}

/** 照片同步綁定完成。notice 是已綁定、但要使用者知道的事。 */
export interface DriveLinked {
  linked: true;
  folderUrl: string;
  name: string;
  sheetUrl: string;
  notice?: string;
}

export type DriveMode = 'workspace' | 'link' | 'legacy' | '';
export interface DriveStatus {
  linked: boolean;
  mode?: DriveMode;
  folderUrl: string;
  ready: boolean;
}

/** 舊版後端送回的個人授權只供畫面提示遷移。 */
export function normalizeDrive(drive: Omit<DriveStatus, 'mode'> & { mode?: string }): DriveStatus {
  if (drive.mode === 'workspace') return { ...drive, mode: 'workspace' };
  if (drive.mode === 'link') return { ...drive, mode: 'link', linked: false };
  const legacy = drive.linked || drive.mode === 'oauth' || drive.mode === 'legacy';
  return { ...drive, mode: legacy ? 'legacy' : '', linked: false, ready: false };
}

/** 單一照片操作的短效授權。傳輸服務只接受後端簽發的操作。 */
export interface DrivePhotoTicket {
  url: string;
  ticket: string;
  proof: string;
}
export interface EdgePhotoUpload {
  transport: 'edge';
  ticket: string;
}
export interface EdgePhotoRead {
  transport: 'edge';
  image?: string;
  mimeType?: string;
}
export interface PhotoChunkResult {
  id?: string;
  offset?: number;
  error?: string;
}
export type LoginResult = Tokens & Me;

export interface AccountSummary {
  id: string;
  account: string;
  name: string;
  role: 'owner' | 'member';
  sheet: boolean;
  createdAt: string;
  lastSignInAt: string;
}

export interface NewAccount {
  /** 帳號就是顯示的名字（使用者 2026-12-13 指定，不另填名稱）。 */
  account: string;
  password: string;
  /** 舊版網頁才送；沒送時後端用帳號當名字。 */
  name?: string;
  /** 選填：舊版網頁用的試算表網址（新版改填雲端硬碟資料夾）。 */
  sheet?: string;
  /** 選填：這個使用者自己能編輯的 Google 雲端硬碟資料夾網址。 */
  folder?: string;
  /** workspace 由本人登入後在 Google 同意一次才綁定；link 建立帳號時一併綁定。 */
  mode?: 'link' | 'workspace';
}

/** 建立帳號的結果。link：只用連結時接資料夾的結果（失敗時 error 是原因，帳號照樣建立）。 */
export interface Registered {
  account: string;
  email: string;
  mode?: DriveMode;
  link?: { error: string } | { mode: 'link'; folderUrl: string; name: string; sheetUrl: string };
}

async function grant(type: 'password' | 'refresh_token', body: Record<string, string>): Promise<Tokens> {
  const { status, data } = await request<{ access_token?: string; refresh_token?: string }>(
    `/auth/v1/token?grant_type=${type}`,
    { method: 'POST', headers: { apikey: SUPABASE.publishableKey, 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
  );
  if (status === 200 && data.access_token && data.refresh_token) return { access: data.access_token, refresh: data.refresh_token };
  if (status === 429) throw new CloudError('locked', '嘗試太多次，請稍後再試');
  if (status >= 500) throw new CloudError('server', '登入服務暫時無法使用');
  if (type === 'password') throw new CloudError('password', data.error_code === 'invalid_credentials' ? '帳號或密碼不對' : `無法登入（${data.error_code ?? status}）`);
  // 換新被拒＝這次登入已作廢（改密碼、從所有裝置登出或帳號被停用），要重新輸入密碼。
  throw new CloudError('auth', '登入已失效，可能改過密碼或已登出所有裝置');
}

const callFunction = async <T>(access: string, action: string, body: Record<string, unknown>) => {
  const { status, data } = await request<T>(`/functions/v1/${FUNCTION}`, {
    method: 'POST',
    headers: {
      apikey: SUPABASE.publishableKey,
      ...(access ? { Authorization: `Bearer ${access}` } : {}),
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ ...body, action }),
  });
  if (status === 401 || data.error === 'auth') throw new CloudError('auth', '登入已失效');
  if (data.error) throw new CloudError(data.error, data.message || '雲端發生錯誤');
  if (status !== 200) throw new CloudError('server', `雲端發生錯誤（HTTP ${status}）`);
  return data as T;
};

export interface PullResult {
  name: string;
  sheetUrl: string;
  tables: Record<TableName, Row[]>;
  rev: string;
}

/** 用帳號和密碼登入（密碼只存在 Supabase Auth）；登入後問一次後端，確認有權限，並拿角色與綁定的試算表。 */
export async function login(account: string, password: string): Promise<LoginResult> {
  const tokens = await grant('password', { email: accountEmail(account), password });
  try {
    return { ...tokens, ...(await callFunction<Me>(tokens.access, 'me', {})) };
  } catch (e) {
    if (e instanceof CloudError && e.code === 'auth') throw new CloudError('forbidden', '這個帳號沒有 Outfit 的使用權限');
    throw e;
  }
}

export interface DirectoryEntry {
  account: string;
  name: string;
  role: 'owner' | 'member';
}

/** 能登入的帳號清單（不用登入）：切換使用者畫面直接列出，點了只要輸入密碼。 */
export const directory = async () => (await callFunction<{ users: DirectoryEntry[] }>('', 'directory', {})).users;

/** 訪客自己註冊（帳號未滿上限時）；已登入的管理者呼叫時改用 session().register。 */
export const register = (account: NewAccount) => callFunction<Registered>('', 'register', { ...account });

/** 自動登入已作廢、要使用者重新輸入密碼時，回傳原因；網路或伺服器的暫時問題回 undefined，之後自動重試。 */
export function lostLogin(e: unknown): string | undefined {
  if (!(e instanceof CloudError)) return undefined;
  if (e.code === 'auth') return e.message;
  if (e.code === 'forbidden') return '這個帳號已沒有 Outfit 的使用權限';
  return undefined;
}

export interface TokenStore {
  /** 存下換到的新憑證；回傳的 promise 完成後，其他分頁才讀得到。 */
  save: (next: Tokens) => Promise<void>;
  /** 讀目前存著的憑證（可能剛被其他分頁換新）；這次登入已不在就回 undefined。 */
  load: () => Promise<Tokens | undefined>;
}

/**
 * Supabase 的 refresh token 只能用一次；同一個 token 隔太久又被拿來換，會被當成外洩，整個登入作廢。
 * 所以同一個瀏覽器同時只讓一處換新（Web Locks 跨分頁），換之前先看別處是不是剛換過，換到的存好才放手。
 */
const RENEW_LOCK = 'outfit-cloud-renew';
let renewing: Promise<unknown> = Promise.resolve();
function exclusive<T>(task: () => Promise<T>): Promise<T> {
  const locks = typeof navigator === 'undefined' ? undefined : navigator.locks;
  // request 會等 callback 回傳的 promise 完成才放鎖，並回傳它的結果（型別定義少攤平一層）。
  if (locks?.request) return locks.request(RENEW_LOCK, task) as unknown as Promise<T>;
  // 不支援 Web Locks 的舊瀏覽器：至少同一個分頁內不重疊。
  const result = renewing.then(task, task);
  renewing = result.catch(() => undefined);
  return result;
}

const NO_STORE: TokenStore = { save: async () => undefined, load: async () => undefined };

/** 登入憑證約一小時到期；被拒時換新再重試。 */
export function session(tokens: Tokens, store: TokenStore = NO_STORE) {
  let current: Tokens = { access: tokens.access, refresh: tokens.refresh };
  const renew = (stale: Tokens) =>
    exclusive(async () => {
      const stored = await store.load();
      if (stored?.refresh && stored.refresh !== stale.refresh) return stored;
      const next = await grant('refresh_token', { refresh_token: stale.refresh });
      await store.save(next);
      return next;
    });
  // 別處存的憑證可能也已過期，所以最多換兩次：第一次可能只是拿到別處存的，第二次才真的換新。
  const send = async <T>(action: string, body: Record<string, unknown> = {}): Promise<T> => {
    for (let attempt = 0; ; attempt++) {
      try {
        return await callFunction<T>(current.access, action, body);
      } catch (e) {
        if (!(e instanceof CloudError) || e.code !== 'auth' || attempt === 2) throw e;
      }
      current = await renew(current);
    }
  };
  return {
    me: () => send<Me>('me'),
    chatStart: (input: ChatInput) => send<ChatStatus>('chatStart', { ...input }),
    chatStatus: (id: string) => send<ChatStatus>('chatStatus', { id }),
    similarityStart: (id: string, image: string) => send<SimilarityStatus>('similarityStart', { id, image }),
    similarityStatus: (id: string) => send<SimilarityStatus>('similarityStatus', { id }),
    bindSheet: (url: string) => send<{ name: string; sheetUrl: string }>('bindSheet', { url }),
    unbindSheet: () => send<{ ok: true }>('unbindSheet'),
    /** 刪除自己的帳號，要再輸入一次密碼。 */
    deleteAccount: (password: string) => send<{ ok: true }>('deleteAccount', { password }),
    /** 以下只有管理者能用。 */
    register: (account: NewAccount) => send<Registered>('register', { ...account }),
    listUsers: () => send<{ users: AccountSummary[]; limit: number }>('listUsers'),
    setPassword: (userId: string, password: string) => send<{ ok: true }>('setPassword', { userId, password }),
    deleteUser: (userId: string) => send<{ ok: true }>('deleteUser', { userId }),
    pull: () => send<PullResult>('pull'),
    push: (body: { rev: string; upserts: unknown; deletes: unknown }) => send<{ rev: string }>('push', body),
    linkDrive: (folder?: string) => send<DriveLinked>('linkDrive', folder ? { folder } : {}),
    startPersonalDrive: (folder?: string) => send<{ state: string; url: string }>('startPersonalDrive', folder ? { folder } : {}),
    finishPersonalDrive: (values: { state: string; code: string }) => send<DriveLinked>('finishPersonalDrive', values),
    /** 只同步紀錄；帶資料夾是套用設定，不帶則重新檢查。 */
    linkFolder: (folder?: string) =>
      send<{ mode: 'link'; folderUrl: string; name: string; sheetUrl: string }>('linkFolder', folder ? { folder } : {}),
    unlinkDrive: () => send<{ linked: false }>('unlinkDrive'),
    drivePhotoStatus: () => send<DriveStatus>('driveAccess', { relay: true }).then(normalizeDrive),
    drivePhotoUploadStart: (body: { kind: string; name: string; mimeType: string; size: number; key: string }) =>
      send<DrivePhotoTicket | EdgePhotoUpload | { id: string }>('drivePhotoUploadStart', body),
    drivePhotoUploadChunk: (body: { ticket: string; start: number; chunk: string }) =>
      send<PhotoChunkResult>('drivePhotoUploadChunk', body),
    drivePhotoRead: (id: string, key: string) => send<DrivePhotoTicket | EdgePhotoRead>('drivePhotoRead', { id, key }),
    drivePhotoTrash: (id: string, key: string) => send<{ trashed: boolean }>('drivePhotoTrash', { id, key }),
    /** 只登出這台裝置。 */
    logout: async () => {
      const { status } = await request('/auth/v1/logout?scope=local', {
        method: 'POST',
        headers: { apikey: SUPABASE.publishableKey, Authorization: `Bearer ${current.access}` },
      });
      if (status >= 400) throw new CloudError('server', '登出失敗');
    },
  };
}
