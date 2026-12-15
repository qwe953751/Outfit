const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const utf8 = (text) => new TextEncoder().encode(text);
const jwtAlgorithm = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' };
export const DRIVE_FILE = 'https://www.googleapis.com/auth/drive.file';
export const DRIVE_WRITE = 'https://www.googleapis.com/auth/drive';
export const DRIVE_READ = 'https://www.googleapis.com/auth/drive.readonly';
export const SHEETS_WRITE = 'https://www.googleapis.com/auth/spreadsheets';
export const isGoogleUserEmail = (email) => typeof email === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && !isServiceEmail(email);
export const isServiceEmail = (email) =>
  typeof email === 'string' && /^[a-z0-9._-]+@[a-z0-9.-]+\.gserviceaccount\.com$/i.test(email);

function base64Url(bytes) {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Cache the short-lived token for one identity and scope, including concurrent refreshes. */
function cachedToken(load) {
  let value;
  let expires = 0;
  let pending;
  return () => {
    if (expires > Date.now()) return Promise.resolve(value);
    pending ??= load().then((grant) => {
      value = grant.access_token;
      expires = Date.now() + Math.max(0, Math.min(3500, Number(grant.expires_in) || 0) - 60) * 1000;
      return value;
    }).finally(() => { pending = undefined; });
    return pending;
  };
}

async function requestToken(params, request) {
  const res = await request(TOKEN_URL, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(20_000),
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(params),
  });
  if (!res.ok) throw new Error('Google token HTTP ' + res.status);
  const grant = await res.json();
  if (typeof grant.access_token !== 'string' || !grant.access_token) throw new Error('Missing Google access token');
  return grant;
}

/** Accept only a Drive per-file grant. This function is used by setup and by the backend. */
export async function driveFileGrant(params, account, request = fetch) {
  const grant = await requestToken(params, request);
  if (String(grant.scope ?? '').trim() !== DRIVE_FILE) throw new Error('Incorrect Google Drive scope');
  const response = await request('https://www.googleapis.com/drive/v3/about?fields=user(emailAddress)', {
    headers: { Authorization: 'Bearer ' + grant.access_token }, redirect: 'error', signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Error('Cannot verify upload account');
  const { user } = await response.json();
  if (user?.emailAddress?.toLowerCase() !== account.toLowerCase()) throw new Error('Wrong Google upload account');
  return grant;
}

export function uploadAccountToken({ credentials, request = fetch }) {
  const { email, clientId, clientSecret, refreshToken } = credentials;
  return cachedToken(() => driveFileGrant({
    grant_type: 'refresh_token', client_id: clientId, client_secret: clientSecret, refresh_token: refreshToken,
  }, email, request));
}

/** Service accounts never use domain-wide delegation. */
export function serviceAccountToken({ credentials, scope, request = fetch }) {
  return cachedToken(async () => {
    const { email, privateKey } = credentials();
    const now = Math.floor(Date.now() / 1000);
    const head = { alg: 'RS256', typ: 'JWT' };
    const claim = { iss: email, scope, aud: TOKEN_URL, iat: now, exp: now + 3600 };
    const unsigned = [head, claim].map((value) => base64Url(utf8(JSON.stringify(value)))).join('.');
    const pem = privateKey.replace(/\\n/g, '\n').replace(/-----[A-Z ]+-----/g, '').replace(/[\s"]/g, '');
    const key = await crypto.subtle.importKey('pkcs8', Uint8Array.from(atob(pem), (c) => c.charCodeAt(0)),
      jwtAlgorithm, false, ['sign']);
    const signature = new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, utf8(unsigned)));
    return requestToken({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: unsigned + '.' + base64Url(signature),
    }, request);
  });
}
