const API = 'https://nnypwnvxpktylkptdnzu.supabase.co/functions/v1/outfit-sync';
const DRIVE = 'https://www.googleapis.com/drive/v3/files/';
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function json(value) {
  return ContentService.createTextOutput(JSON.stringify(value)).setMimeType(ContentService.MimeType.JSON);
}

function constantTimeEqual(a, b) {
  if (a.length !== b.length) return false;
  let mismatch = 0;
  for (let index = 0; index < a.length; index++) mismatch |= a.charCodeAt(index) ^ b.charCodeAt(index);
  return mismatch === 0;
}

function fetchJson(url, options) {
  const response = UrlFetchApp.fetch(url, { ...options, followRedirects: false, muteHttpExceptions: true });
  if (response.getResponseCode() !== 200) return null;
  return JSON.parse(response.getContentText());
}

function doGet() {
  return json({ reader: 3 });
}

function doPost(event) {
  try {
    if (!event?.postData?.contents || event.contentLength > BROWSER_POST_MAX) return json({ error: 'bad_request' });
    const body = JSON.parse(event.postData.contents);
    if (body?.ticket !== undefined) return browserRequest(body);
    if (event.contentLength > 2048) return json({ error: 'bad_request' });
    const { runId, lease, device, model, proof, fileId } = body;
    if (typeof runId !== 'string' || !UUID.test(runId) || typeof lease !== 'string' || !UUID.test(lease) ||
        !['windows', 'mac'].includes(device) || !['gpt', 'gemini'].includes(model) ||
        typeof fileId !== 'string' || !/^[A-Za-z0-9_-]{10,200}$/.test(fileId) ||
        typeof proof !== 'string' || !/^[0-9a-f]{64}$/.test(proof)) return json({ error: 'bad_request' });
    const secret = scriptKey();
    if (!secret || !/^[0-9a-f]{64}$/.test(secret)) return json({ error: 'not_ready' });
    const signature = signatureFor([runId, model, device, lease].join(':'), secret);
    if (!constantTimeEqual(signature, proof)) return json({ error: 'denied' });

    const grant = fetchJson(API, {
      method: 'post', contentType: 'application/json',
      headers: { Authorization: 'Bearer ' + secret },
      payload: JSON.stringify({ action: 'chatPhotoReadGrant', runId, lease, device, model, fileId }),
    });
    if (!grant?.token || grant.fileId !== fileId) return json({ error: 'denied' });

    return readPreview(fileId, grant.token);
  } catch {
    return json({ error: 'photo_invalid' });
  }
}

const BROWSER_CHUNK_BYTES = 2 * 1024 * 1024;
const BROWSER_POST_MAX = Math.ceil(BROWSER_CHUNK_BYTES / 3) * 4 + 2600;

function scriptKey() {
  return PropertiesService.getScriptProperties().getProperty('OUTFIT_DRIVE_READER_KEY');
}

function signatureFor(message, secret) {
  return Utilities.computeHmacSha256Signature(message, secret)
    .map((byte) => (byte & 255).toString(16).padStart(2, '0')).join('');
}

function browserRead(body, command, secret) {
  const grant = fetchJson(API, {
    method: 'post', contentType: 'application/json',
    headers: { Authorization: 'Bearer ' + secret },
    payload: JSON.stringify({ action: 'drivePhotoReadGrant', ticket: body.ticket, proof: body.proof }),
  });
  if (!grant?.token || grant.id !== command.id || grant.key !== command.key) return json({ error: 'denied' });
  return readPreview(command.id, grant.token, command.key);
}

function browserUpload(body, command) {
  const { location, mimeType, size } = command;
  const { chunk, start } = body;
  if (!/^https:\/\/www\.googleapis\.com\/upload\/drive\/v3\/files\?[^#\s]{1,1800}$/.test(location) ||
      !/[?&]upload_id=[^&#\s]+(?:&|$)/.test(location) ||
      !/^(image\/[a-z0-9.+-]{1,40}|application\/octet-stream)$/i.test(mimeType) ||
      !Number.isSafeInteger(size) || size < 1 || !Number.isSafeInteger(start) ||
      start < 0 || start % BROWSER_CHUNK_BYTES !== 0 || start >= size ||
      typeof chunk !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(chunk)) return json({ error: 'bad_request' });
  const length = Math.min(BROWSER_CHUNK_BYTES, size - start);
  if (chunk.length !== Math.ceil(length / 3) * 4) return json({ error: 'bad_request' });
  const bytes = Utilities.base64Decode(chunk);
  if (bytes.length !== length) return json({ error: 'bad_request' });
  const response = UrlFetchApp.fetch(location, {
    method: 'put', contentType: mimeType, followRedirects: false, muteHttpExceptions: true,
    headers: { 'Content-Range': 'bytes ' + start + '-' + (start + length - 1) + '/' + size },
    payload: bytes,
  });
  const status = response.getResponseCode();
  if (status === 308) {
    const header = Object.entries(response.getHeaders()).find(([name]) => name.toLowerCase() === 'range')?.[1];
    const last = /^bytes=0-(\d+)$/.exec(String(header));
    return json({ offset: last ? Number(last[1]) + 1 : 0 });
  }
  if (status === 200 || status === 201) {
    const id = JSON.parse(response.getContentText()).id;
    if (/^[A-Za-z0-9_-]{10,200}$/.test(id)) return json({ id });
  }
  if (status === 401 || status === 404 || status === 410) return json({ error: 'drive_expired' });
  if (status === 403) {
    const result = JSON.parse(response.getContentText());
    if (result.error?.errors?.some((item) => item.reason === 'storageQuotaExceeded')) return json({ error: 'drive_full' });
  }
  return json({ error: status === 429 || status >= 500 ? 'busy' : 'drive' });
}

function browserRequest(body) {
  const secret = scriptKey();
  if (!secret || !/^[0-9a-f]{64}$/.test(secret)) return json({ error: 'not_ready' });
  if (typeof body.ticket !== 'string' || body.ticket.length > 2500 || typeof body.proof !== 'string' ||
      !/^[0-9a-f]{64}$/.test(body.proof)) return json({ error: 'bad_request' });
  if (!constantTimeEqual(signatureFor('browser-photo-v1:' + body.ticket, secret), body.proof)) return json({ error: 'denied' });
  const command = JSON.parse(body.ticket);
  if (!Number.isSafeInteger(command.expires) || command.expires <= Date.now()) return json({ error: 'drive_expired' });
  switch (command.operation) {
    case 'read': return browserRead(body, command, secret);
    case 'upload': return browserUpload(body, command);
    default: return json({ error: 'bad_request' });
  }
}

function readPreview(fileId, token, key) {
  const auth = { Authorization: 'Bearer ' + token };
  const file = DRIVE + encodeURIComponent(fileId);
  const meta = fetchJson(file + '?fields=id,spaces,trashed,size,mimeType,appProperties', { headers: auth });
  if (meta?.id !== fileId || !meta.spaces?.includes('appDataFolder') || meta.trashed ||
      (key && meta.appProperties?.outfit_key !== key) ||
      !/^image\/(jpeg|png|webp)$/.test(meta.mimeType)) return json({ error: 'photo_invalid' });
  const size = Number(meta.size);
  if (!(size > 0 && size <= MAX_IMAGE_BYTES)) return json({ error: 'photo_limit' });
  const response = UrlFetchApp.fetch(file + '?alt=media', {
    method: 'get', headers: auth, followRedirects: false, muteHttpExceptions: true,
  });
  if (response.getResponseCode() !== 200) return json({ error: 'photo_invalid' });
  const bytes = response.getContent();
  if (bytes.length !== size) return json({ error: 'photo_invalid' });
  return json({ image: Utilities.base64Encode(bytes), ...(key ? { mimeType: meta.mimeType } : {}) });
}
