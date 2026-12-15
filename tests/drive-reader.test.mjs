import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import test from 'node:test';

const content = await readFile(new URL('../google/drive-reader/Code.gs', import.meta.url), 'utf8');
const secret = 'a'.repeat(64);
const bytes = Buffer.from('example');
const previewId = 'synthetic_preview';
const runId = randomUUID();
const lease = randomUUID();
const proof = createHmac('sha256', secret).update([runId, 'gpt', 'windows', lease].join(':')).digest('hex');
const fixture = { runId, lease, model: 'gpt', device: 'windows', fileId: previewId, proof };

function setup({ allow = true, spaces = ['appDataFolder'], key, storedKey = key } = {}) {
  const requests = [];
  const apiResult = (code, data, headers = {}) => ({
    getResponseCode: () => code, getHeaders: () => headers, getContentText: () => JSON.stringify(data), getContent: () => bytes,
  });
  const sandbox = {
    PropertiesService: { getScriptProperties: () => ({ getProperty: () => secret }) },
    ContentService: { MimeType: { JSON: 'json' }, createTextOutput: (text) => ({ setMimeType: () => JSON.parse(text) }) },
    Utilities: {
      computeHmacSha256Signature: (message, key) => Array.from(createHmac('sha256', key).update(message).digest()),
      base64Encode: (photo) => Buffer.from(photo).toString('base64'),
      base64Decode: (text) => Array.from(Buffer.from(text, 'base64')),
    },
    UrlFetchApp: { fetch: (url, options) => {
      requests.push({ url, options });
      if (options.method === 'put') {
        const range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(options.headers['Content-Range']);
        return Number(range[2]) + 1 === Number(range[3])
          ? apiResult(200, { id: previewId }) : apiResult(308, {}, { Range: 'bytes=0-' + range[2] });
      }
      if (url.includes('/functions/v1/')) return allow ? apiResult(200, { token: 'google-only', fileId: previewId, id: previewId, key }) : apiResult(403);
      if (url.includes('?fields=')) return apiResult(200, { id: previewId, size: bytes.length, spaces, mimeType: 'image/jpeg', appProperties: { outfit_key: storedKey } });
      return apiResult(200);
    } },
  };
  runInNewContext(content, sandbox);
  const relay = (body) => JSON.parse(JSON.stringify(sandbox.doPost({ contentLength: JSON.stringify(body).length, postData: { contents: JSON.stringify(body) } })));
  return { relay, requests };
}

test('Google 讀取服務驗證票據，只透過固定 Drive 純讀路徑回傳預覽圖', () => {
  const { relay, requests } = setup();
  assert.equal(relay({ ...fixture, proof: 'b'.repeat(64) }).error, 'denied');
  assert.equal(requests.length, 0);
  assert.deepEqual(relay(fixture), { image: bytes.toString('base64') });
  assert.deepEqual(requests.map((call) => call.options.method ?? 'get'), ['post', 'get', 'get']);
  assert.equal(requests[0].options.headers.Authorization, 'Bearer ' + secret);
  assert.ok(requests.slice(1).every(({ url, options }) => url.startsWith('https://www.googleapis.com/drive/v3/files/') &&
    options.headers.Authorization === 'Bearer google-only' && options.followRedirects === false));
});

test('讀取服務遇到已失效租約或 App 專屬空間外的照片，停止於下載前', () => {
  const denied = setup({ allow: false });
  assert.equal(denied.relay(fixture).error, 'denied');
  assert.equal(denied.requests.length, 1);
  const outside = setup({ spaces: ['drive'] });
  assert.equal(outside.relay(fixture).error, 'photo_invalid');
  assert.equal(outside.requests.length, 2);
});

test('瀏覽器上傳票據綁定 Google 網址及檔案大小，依 Google 回覆繼續分段', () => {
  const size = 2 * 1024 * 1024 + 4;
  const location = 'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&upload_id=allowed';
  const ticketFor = (patch) => {
    const ticket = JSON.stringify({ operation: 'upload', mimeType: 'image/heic', size, location, expires: Date.now() + 10_000, ...patch });
    return { ticket, proof: createHmac('sha256', secret).update('browser-photo-v1:' + ticket).digest('hex') };
  };
  const { relay, requests } = setup();
  const signed = ticketFor({});
  assert.equal(relay({ ...signed, proof: 'b'.repeat(64), start: 0, chunk: 'YQ==' }).error, 'denied');
  assert.equal(relay({ ...ticketFor({ expires: Date.now() - 1 }), start: 0, chunk: 'YQ==' }).error, 'drive_expired');
  assert.equal(relay({ ...ticketFor({ location: 'https://www.googleapis.com.evil.test/upload/drive/v3/files?upload_id=allowed' }),
    start: 0, chunk: 'YQ==' }).error, 'bad_request');
  assert.equal(relay({ ...signed, start: 1, chunk: 'YQ==' }).error, 'bad_request');
  assert.equal(requests.length, 0);

  const first = Buffer.alloc(2 * 1024 * 1024, 4);
  assert.deepEqual(relay({ ...signed, start: 0, chunk: first.toString('base64') }), { offset: first.length });
  const tail = Buffer.from([0, 127, 128, 255]);
  assert.deepEqual(relay({ ...signed, start: first.length, chunk: tail.toString('base64') }), { id: previewId });
  assert.deepEqual(requests.map(({ url, options }) => ({
    url, method: options.method, range: options.headers['Content-Range'], media: Buffer.from(options.payload).subarray(-4),
    redirect: options.followRedirects,
  })), [
    { url: location, method: 'put', range: `bytes 0-${first.length - 1}/${size}`, media: first.subarray(-4), redirect: false },
    { url: location, method: 'put', range: `bytes ${first.length}-${size - 1}/${size}`, media: tail, redirect: false },
  ]);
});

test('瀏覽器預覽票據須經後端確認，而且 Drive 檔案必須與簽名的照片雜湊相符', () => {
  const key = 'b'.repeat(64);
  const ticket = JSON.stringify({ operation: 'read', id: previewId, key, expires: Date.now() + 10_000 });
  const signature = createHmac('sha256', secret).update('browser-photo-v1:' + ticket).digest('hex');
  const open = setup({ key });
  assert.deepEqual(open.relay({ ticket, proof: signature }), { image: bytes.toString('base64'), mimeType: 'image/jpeg' });
  assert.equal(JSON.parse(open.requests[0].options.payload).action, 'drivePhotoReadGrant');
  const differentFile = setup({ key, storedKey: 'd'.repeat(64) });
  assert.equal(differentFile.relay({ ticket, proof: signature }).error, 'photo_invalid');
  assert.equal(differentFile.requests.length, 2);
});
