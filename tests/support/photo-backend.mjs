/** 照片同步測試共用的帳號與 Google 雲端硬碟。 */
import crypto from 'node:crypto';
import { createBackend } from './fake-cloud.mjs';
import { session } from '../../src/cloud/client.ts';

/** 正式站現況：資料夾只開連結共用，服務帳號只有試算表的具名權限，帳號沒有任何照片授權紀錄。 */
export function photoBackend(t, { anyone = 'writer', ...google } = {}) {
  const b = createBackend();
  const { env, state } = b;
  Object.assign(state, google);
  env.GOOGLE_SHEETS_CLIENT_EMAIL = 'writer@project-test.iam.gserviceaccount.com';
  env.GOOGLE_OAUTH_CLIENT_ID = 'photo-client';
  env.GOOGLE_OAUTH_CLIENT_SECRET = 'photo-client-secret';
  env.OUTFIT_WORKER_ENABLED = 'true';
  env.OUTFIT_SPREADSHEET_ID = 'unused-default-sheet';
  const gmail = 'frank@example.test';
  const root = b.userFolder(gmail, { name: 'Frank', anyone });
  const sheet = b.userSheet(gmail, root, 'Outfit-Frank');
  state.users['frank@outfit.local'].app_metadata.outfit_sheet = sheet;
  b.addBook(sheet, 'Outfit-Frank');
  Object.assign(state.google.files.get(sheet), { editors: [env.GOOGLE_SHEETS_CLIENT_EMAIL], hideParentUntilNamed: true });
  /** 使用者在同意頁按「允許」：只給 drive.file，沒有挑任何檔案。 */
  const consent = (account = gmail, scope = 'https://www.googleapis.com/auth/drive.file') => {
    const code = 'consent-' + crypto.randomUUID();
    state.google.uploadGrants.set(code, { account, scope, picked: new Set() });
    return code;
  };
  t.mock.method(globalThis, 'fetch', (url, init) => b.browserFetch(url, init));
  return { b, env, state, gmail, root, sheet, consent, files: state.google.files,
    frank: async () => session({ access: await b.login(), refresh: '' }) };
}
