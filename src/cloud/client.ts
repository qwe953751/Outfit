import type { CloudLink } from '../types';
import type { Row, TableName } from './rows.ts';

/**
 * 和 Investment 相同的做法：瀏覽器用公開的 publishable key 直接登入 Supabase Auth，
 * 帶著登入憑證呼叫 Edge Function；Google 金鑰只在 Edge Function secrets。
 * publishable key 本來就是公開的，資料要靠登入憑證與函式的權限檢查才拿得到。
 */
export const SUPABASE = {
  url: import.meta.env?.VITE_SUPABASE_URL || 'https://nnypwnvxpktylkptdnzu.supabase.co',
  publishableKey: import.meta.env?.VITE_SUPABASE_PUBLISHABLE_KEY || 'sb_publishable_VIXxl4cM3aV-brspV3DxGA_8uw9EJbG',
};
/** 帳號固定，使用者只輸入密碼；密碼只存在 Supabase Auth。 */
export const LOGIN_EMAIL = 'frank@outfit.local';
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

async function grant(type: 'password' | 'refresh_token', body: Record<string, string>): Promise<Tokens> {
  const { status, data } = await request<{ access_token?: string; refresh_token?: string }>(
    `/auth/v1/token?grant_type=${type}`,
    { method: 'POST', headers: { apikey: SUPABASE.publishableKey, 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
  );
  if (status === 200 && data.access_token && data.refresh_token) return { access: data.access_token, refresh: data.refresh_token };
  if (status === 429) throw new CloudError('locked', '嘗試太多次，請稍後再試');
  if (status >= 500) throw new CloudError('server', '登入服務暫時無法使用');
  if (type === 'password') throw new CloudError('password', data.error_code === 'invalid_credentials' ? '密碼不對' : `無法登入（${data.error_code ?? status}）`);
  throw new CloudError('auth', '請重新登入');
}

const callFunction = async <T>(access: string, action: string, body: Record<string, unknown>) => {
  const { status, data } = await request<T>(`/functions/v1/${FUNCTION}`, {
    method: 'POST',
    headers: { apikey: SUPABASE.publishableKey, Authorization: `Bearer ${access}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...body, action }),
  });
  if (status === 401 || data.error === 'auth') throw new CloudError('auth', '請重新登入');
  if (data.error) throw new CloudError(data.error, data.message || '雲端發生錯誤');
  if (status !== 200) throw new CloudError('server', `雲端發生錯誤（HTTP ${status}）`);
  return data as T;
};

export interface PullResult {
  name: string;
  sheetUrl: string;
  tables: Record<TableName, Row[]>;
  /** 雲端已有的照片編號。 */
  photos: string[];
  rev: string;
}

/** 登入後先問一次後端，確認這個帳號有權限，並拿試算表名稱。 */
export async function login(password: string) {
  const tokens = await grant('password', { email: LOGIN_EMAIL, password });
  try {
    return { ...tokens, ...(await callFunction<{ name: string; sheetUrl: string }>(tokens.access, 'open', {})) };
  } catch (e) {
    if (e instanceof CloudError && e.code === 'auth') throw new CloudError('forbidden', '這個帳號沒有 Outfit 的使用權限');
    throw e;
  }
}

/** 登入憑證約一小時到期；被拒時用 refresh token 換新一次再重試，換到的交給 onRenew 存起來。 */
export function session(tokens: Tokens, onRenew: (next: Tokens) => void = () => undefined) {
  let current: Tokens = { access: tokens.access, refresh: tokens.refresh };
  const send = async <T>(action: string, body: Record<string, unknown> = {}): Promise<T> => {
    try {
      return await callFunction<T>(current.access, action, body);
    } catch (e) {
      if (!(e instanceof CloudError) || e.code !== 'auth') throw e;
    }
    current = await grant('refresh_token', { refresh_token: current.refresh });
    onRenew(current);
    return callFunction<T>(current.access, action, body);
  };
  return {
    pull: () => send<PullResult>('pull'),
    push: (body: { rev: string; upserts: unknown; deletes: unknown }) => send<{ rev: string }>('push', body),
    putPhoto: (key: string, data: string) => send<{ ok: true }>('putPhoto', { key, data }),
    getPhotos: (keys: string[]) => send<{ photos: Record<string, string | null> }>('getPhotos', { keys }),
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
