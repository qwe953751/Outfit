import { deviceLoginText } from './chat-contract.mjs';

/**
 * 可信任的 Worker 裝置。值是 Ed25519 公鑰（base64url），本來就能公開；私鑰只留在那台電腦。
 * 新裝置執行 `node worker/worker.mjs --device-key` 取得公鑰，填進來並部署後就能登入，不需要密碼。
 * 換掉或清空公鑰並部署，那台就不能再登入；已經登入的憑證最多一小時後失效。
 */
export const DEVICE_KEYS = { mac: 'Lojr9YPAXrgnpsOUKm219g8_UNQZ0CJm30c6jkfU4XI', windows: '18hTL-ThuM6cjgB6pcQVSElk-ph-71WP-11WVzCH4-0' };

const LOGIN_WINDOW = 5 * 60_000;

export async function verifyDeviceLogin({ device, time, signature }, keys = DEVICE_KEYS, now = Date.now()) {
  if (!['mac', 'windows'].includes(device) || !keys[device]) return false;
  if (!Number.isInteger(time) || Math.abs(now - time) > LOGIN_WINDOW) return false;
  if (typeof signature !== 'string' || !/^[A-Za-z0-9_-]{86}$/.test(signature)) return false;
  const bytes = (text) => Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey('raw', bytes(keys[device]), 'Ed25519', false, ['verify']);
  return crypto.subtle.verify('Ed25519', key, bytes(signature), new TextEncoder().encode(deviceLoginText(device, time)));
}
