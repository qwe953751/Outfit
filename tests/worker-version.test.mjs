import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { WORKER_VERSION } from '../supabase/functions/outfit-sync/chat-contract.mjs';

const recordedVersion = 10;
const recordedFingerprint = '30f32755ebc33437c96334ff1f4f8d7272629eaf740be323eaa1397fc883db00';
const root = new URL('../', import.meta.url);
const shared = ['chat-contract.mjs', 'google-account.mjs'].map((name) => 'supabase/functions/outfit-sync/' + name);
const worker = readdirSync(new URL('worker/', root)).filter((name) => name.endsWith('.mjs')).map((name) => 'worker/' + name);
const hash = createHash('sha256');
for (const name of [...shared, ...worker].sort()) {
  const contents = readFileSync(new URL(name, root), 'utf8').replace(/\r\n?/g, '\n')
    .replace(/^export const WORKER_VERSION = \d+;$/m, 'export const WORKER_VERSION;');
  hash.update(name + '\n' + contents + '\n');
}
const current = hash.digest('hex');

test('Worker 改版時更新協定版本與指紋', () => {
  const next = WORKER_VERSION === recordedVersion ? recordedVersion + 1 : WORKER_VERSION;
  assert.ok(current === recordedFingerprint && WORKER_VERSION === recordedVersion,
    'Worker 程式已變更。請將共用協定和測試版本升至 v' + next + '，並更新指紋為 ' + current);
});
