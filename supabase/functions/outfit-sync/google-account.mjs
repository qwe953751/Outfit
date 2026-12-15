const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const utf8 = (text) => new TextEncoder().encode(text);
const jwtAlgorithm = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' };
export const DRIVE_WRITE = 'https://www.googleapis.com/auth/drive';
export const DRIVE_READ = 'https://www.googleapis.com/auth/drive.readonly';
export const SHEETS_WRITE = 'https://www.googleapis.com/auth/spreadsheets';
export const isServiceEmail = (email) =>
  typeof email === 'string' && /^[a-z0-9._-]+@[a-z0-9.-]+\.gserviceaccount\.com$/i.test(email);

function base64Url(bytes) {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Cache only the short-lived token for this exact identity and scope. No domain-wide delegation. */
export function serviceAccountToken({ credentials, scope, request = fetch }) {
  let token = '';
  let expires = 0;
  let pending;
  async function refresh() {
    const { email, privateKey } = credentials();
    const now = Math.floor(Date.now() / 1000);
    const head = { alg: 'RS256', typ: 'JWT' };
    const claim = { iss: email, scope, aud: TOKEN_URL, iat: now, exp: now + 3600 };
    const unsigned = [head, claim].map((value) => base64Url(utf8(JSON.stringify(value)))).join('.');
    const pem = privateKey.replace(/\\n/g, '\n').replace(/-----[A-Z ]+-----/g, '').replace(/[\s"]/g, '');
    const key = await crypto.subtle.importKey('pkcs8', Uint8Array.from(atob(pem), (c) => c.charCodeAt(0)),
      jwtAlgorithm, false, ['sign']);
    const signature = new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, utf8(unsigned)));
    const res = await request(TOKEN_URL, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(20_000),
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
        assertion: unsigned + '.' + base64Url(signature),
      }),
    });
    if (!res.ok) throw new Error('Google service account HTTP ' + res.status);
    const grant = await res.json();
    if (typeof grant.access_token !== 'string' || !grant.access_token) throw new Error('Missing Google access token');
    token = grant.access_token;
    expires = Date.now() + Math.max(0, Math.min(3500, Number(grant.expires_in) || 0) - 60) * 1000;
    return token;
  }
  return () => {
    if (expires > Date.now()) return Promise.resolve(token);
    pending ??= refresh().finally(() => { pending = undefined; });
    return pending;
  };
}
