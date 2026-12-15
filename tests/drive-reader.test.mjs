import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import test from 'node:test';

const content = await readFile(new URL('../google/drive-reader/Code.gs', import.meta.url), 'utf8');
const secret = 'a'.repeat(64);
const bytes = Buffer.from('example');
const previewId = 'synthetic_preview';
const driveId = 'synthetic_drive';
const parent = 'synthetic_previews';
const key = createHash('sha256').update(bytes).digest('hex');
const signedRead = (changes = {}) => {
  const ticket = JSON.stringify({ operation: 'read', id: previewId, key, rootId: driveId, driveId, parent, expires: Date.now() + 10_000, ...changes });
  return { ticket, proof: createHmac('sha256', secret).update('browser-photo-v1:' + ticket).digest('hex') };
};

function setup({ allow = true, storedDrive = driveId, storedParents = [parent] } = {}) {
  const requests = [];
  const apiResult = (code, data, headers = {}) => ({
    getResponseCode: () => code, getHeaders: () => headers, getContentText: () => JSON.stringify(data), getContent: () => bytes,
  });
  const sandbox = {
    PropertiesService: { getScriptProperties: () => ({ getProperty: () => secret }) },
    ContentService: { MimeType: { JSON: 'json' }, createTextOutput: (text) => ({ setMimeType: () => JSON.parse(text) }) },
    Utilities: {
      DigestAlgorithm: { SHA_256: 'sha256' },
      computeDigest: (algorithm, data) => Array.from(createHash(algorithm).update(data).digest()),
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
      if (url.includes('/functions/v1/')) {
        const ticket = JSON.parse(JSON.parse(options.payload).ticket);
        return allow ? apiResult(200, { token: 'google-only', id: previewId, key: ticket.key, rootId: driveId, driveId: ticket.driveId, parent }) : apiResult(403);
      }
      if (url.includes('?fields=')) return apiResult(200, { id: previewId, size: bytes.length, driveId: storedDrive, parents: storedParents, mimeType: 'image/jpeg', trashed: false });
      return apiResult(200);
    } },
  };
  runInNewContext(content, sandbox);
  const relay = (body) => JSON.parse(JSON.stringify(sandbox.doPost({ contentLength: JSON.stringify(body).length, postData: { contents: JSON.stringify(body) } })));
  return { relay, requests, version: sandbox.doGet() };
}

test('Google 讀取服務只接受簽名的瀏覽器操作，核對 Drive 位置後才傳回預覽', () => {
  const { relay, requests, version } = setup();
  const fixture = signedRead();
  assert.equal(version.reader, 5);
  assert.equal(relay({ ...fixture, proof: 'b'.repeat(64) }).error, 'denied');
  assert.equal(relay({ runId: 'retired-worker-lease' }).error, 'bad_request');
  assert.equal(requests.length, 0);
  assert.deepEqual(relay(fixture), { image: bytes.toString('base64'), mimeType: 'image/jpeg' });
  assert.deepEqual(requests.map((call) => call.options.method ?? 'get'), ['post', 'get', 'get']);
  assert.equal(JSON.parse(requests[0].options.payload).action, 'drivePhotoReadGrant');
  assert.equal(requests[0].options.headers.Authorization, 'Bearer ' + secret);
  assert.ok(requests.slice(1).every(({ url, options }) => url.startsWith('https://www.googleapis.com/drive/v3/files/') &&
    url.includes('supportsAllDrives=true') && options.headers.Authorization === 'Bearer google-only' && options.followRedirects === false));
});

test('綁定失效、照片移出工作區或屬其他資料夾時，傳輸服務不下載檔案', () => {
  const denied = setup({ allow: false });
  assert.equal(denied.relay(signedRead()).error, 'denied');
  assert.equal(denied.requests.length, 1);
  for (const changed of [{ storedDrive: 'another_workspace' }, { storedParents: ['different_folder'] }]) {
    const outside = setup(changed);
    assert.equal(outside.relay(signedRead()).error, 'photo_invalid');
    assert.equal(outside.requests.length, 2);
  }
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

test('預覽檔案內容的 SHA-256 必須和操作票據相符', () => {
  const { relay, requests } = setup();
  assert.equal(relay(signedRead({ key: 'd'.repeat(64) })).error, 'photo_invalid');
  assert.equal(requests.length, 3);
});
