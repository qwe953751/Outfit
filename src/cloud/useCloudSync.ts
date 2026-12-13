import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { AppData, CloudLink, PhotoRecord, Workspace } from '../types';
import { emptyWorkspace } from '../state/workspace';
import { resolvedPhotoUrl } from '../utils/assets';
import { contentKey, pruneOriginals, readOriginal, readPhoto, readStoredCloud, storeCloudPhoto, type PendingPhoto } from '../utils/storage';
import { applyMe, setDrive, setSheet, signedOut } from './account';
import { CloudError, lostLogin, session, type PullResult } from './client';
import { downloadFile, folderIdFrom, originalName, PREVIEW_SPACE, redirectUri, startDriveLink, takeDriveReturn, trashFile, uploadFile, type DriveAccess } from './drive';
import { diffRows, forgetMissing, replaceValues, resolveCollisions, suspiciousLoss, threeWay } from './merge';
import { fromRows, indexRows, isStoredPhoto, pendingOriginals, sameRows, toRows, withDriveFiles, type Row } from './rows';

export type CloudState =
  /** guest＝訪客；local＝已登入但沒綁定試算表，只存在這台。 */
  | { kind: 'guest' | 'local' | 'pending' }
  /**
   * 已同步。note：照片有要使用者知道的事（原圖還沒上傳、缺原圖、雲端硬碟授權失效）。
   * held：只用連結時留在這台的原圖張數（使用者選的，不算待處理）。
   */
  | { kind: 'idle'; note?: string; held?: number }
  /** 自動登入已失效，要重新輸入密碼；reason 是這次開站才知道的原因。 */
  | { kind: 'login'; reason?: string }
  | { kind: 'syncing'; text: string }
  | { kind: 'error'; text: string }
  | { kind: 'loss'; count: number };

/** 雲端少掉大半資料時怎麼辦：先停、用這台補回、確認刪除。 */
type LossMode = 'stop' | 'restore' | 'accept';

type Folder = keyof DriveAccess['folders'];
const isStop = (e: unknown) => e instanceof CloudError && ['cancelled', 'auth', 'forbidden'].includes(e.code);

export function useCloudSync(
  data: AppData,
  commit: (change: (prev: AppData) => AppData, photos?: PendingPhoto[]) => Promise<void>,
  getData: () => AppData,
  profileId: string,
  ready: boolean,
  /** 給使用者看的一句話（例如從 Google 授權畫面回來後）。 */
  notify: (text: string) => void = () => undefined
) {
  const [state, setState] = useState<CloudState>({ kind: 'guest' });
  const [serviceAccount, setServiceAccount] = useState('');
  const [googleClientId, setGoogleClientId] = useState('');
  /** 上次跳出來的異常提醒（例如雲端硬碟滿了）；同一件事每分鐘重試時不重複跳。 */
  const alerted = useRef('');
  const [, redraw] = useState(0);
  const running = useRef(false);
  /** 正在跑時又被叫到（例如切換使用者），跑完再跑一次最後要的那件。 */
  const queued = useRef<(() => Promise<void>) | null>(null);
  const ws = data.workspaces[profileId];
  const link = data.cloud?.[profileId];

  /** 交易內以最新資料套用；回傳的 promise 完成後 getData() 已是新資料。 */
  const patch = useCallback(
    (fn: (ws: Workspace, link: CloudLink) => { ws?: Workspace; link?: Partial<CloudLink> }, photos?: PendingPhoto[]) =>
      commit((prev) => {
        const current = prev.cloud?.[profileId];
        if (!current) return prev;
        const next = fn(prev.workspaces[profileId] ?? emptyWorkspace(), current);
        return {
          ...prev,
          workspaces: next.ws ? { ...prev.workspaces, [profileId]: next.ws } : prev.workspaces,
          cloud: { ...prev.cloud, [profileId]: { ...current, ...next.link } },
        };
      }, photos),
    [commit, profileId]
  );

  /** 目前登入中帳號的後端呼叫；換到的新憑證存回這台，其他分頁也讀得到。 */
  const connection = useCallback(() => {
    const started = getData().cloud?.[profileId];
    if (!started?.loginId) throw new CloudError('auth', '請先登入');
    const api = session(started, {
      save: (tokens) => patch((_, l) => ({ link: l.loginId === started.loginId ? tokens : {} })),
      load: async () => {
        const stored = (await readStoredCloud())?.[profileId];
        return stored?.loginId === started.loginId ? stored : undefined;
      },
    });
    // 中途登出、換帳號或解除綁定時停手，不把舊結果寫回去。
    const still = () => {
      const now = getData().cloud?.[profileId];
      if (now?.loginId !== started.loginId || now.sheetUrl !== started.sheetUrl) throw new CloudError('cancelled', '');
    };
    return { started, api, still };
  }, [getData, patch, profileId]);

  const syncOnce = useCallback(
    async (mode: LossMode) => {
      // 已登出或沒綁定時不做（可能是登出前排隊的同步）。
      const now = getData().cloud?.[profileId];
      if (!now?.loginId || !now.sheetUrl) return;
      const { api, still } = connection();
      const snapshot = () => getData().workspaces[profileId] ?? emptyWorkspace();
      setState({ kind: 'syncing', text: '同步中' });

      /* 使用者本人的 Google 雲端硬碟：這次同步要用到才向後端拿憑證；沒連結是 null。 */
      let access: DriveAccess | null | undefined;
      /** 只用連結（使用者 2026-12-13 指定）：試算表照常同步，原圖留在拍照的裝置，不算待處理。 */
      let linkOnly = false;
      let driveNote = '';
      let folderProblem = '';
      const drive = async (fresh = false): Promise<DriveAccess | null> => {
        if (!fresh && access !== undefined && (!access || access.expiresAt > Date.now() + 120_000)) return access;
        // 授權還在但資料夾打不開時是 linked、沒 ready：換個資料夾就好，不用再到 Google 授權。
        let authorized = false;
        try {
          const grant = await api.driveAccess();
          access = grant.linked ? { ...grant, expiresAt: Date.now() + grant.expiresIn * 1000 } : null;
          authorized = grant.linked;
          linkOnly = !grant.linked && grant.mode === 'link';
        } catch (e) {
          // 授權失效或資料夾打不開：照片先等，試算表照常同步。
          if (!(e instanceof CloudError && (e.code === 'drive_auth' || e.code === 'drive_folder'))) throw e;
          access = null;
          authorized = e.code === 'drive_folder';
          driveNote = e.message;
          if (e.code === 'drive_folder') folderProblem = e.message;
        }
        still();
        const known = getData().cloud?.[profileId]?.drive;
        if (!linkOnly && (authorized !== Boolean(known?.linked) || Boolean(access) !== Boolean(known?.ready))) {
          const folderUrl = access?.folderUrl ?? known?.folderUrl ?? '';
          await commit((prev) => setDrive(prev, profileId, { linked: authorized, mode: authorized ? 'oauth' : '', folderUrl, ready: Boolean(access) }));
        }
        return access;
      };
      /** 沒連結時回 undefined；憑證剛好過期就換一張再試一次。 */
      const onDrive = async <T,>(fn: (a: DriveAccess) => Promise<T>): Promise<T | undefined> => {
        const a = await drive();
        if (!a) return undefined;
        try {
          return await fn(a);
        } catch (e) {
          if (!(e instanceof CloudError && e.code === 'drive_expired')) throw e;
          const b = await drive(true);
          return b ? fn(b) : undefined;
        }
      };

      // 本機新照片用的是隨機編號，上傳前換成內容編號（照片、原圖和資料在同一個交易寫入）。
      const renamed = new Map<string, string>();
      const photos: PendingPhoto[] = [];
      for (const row of Object.values(toRows(snapshot()).Photos)) {
        const from = `idb:${row.photo_key}`;
        if (isStoredPhoto(row.photo_key) || row.photo_key.startsWith('images/') || renamed.has(from)) continue;
        const blob = await readPhoto(row.photo_key);
        if (!blob) continue;
        const original = await readOriginal(row.photo_key);
        const url = `idb:${await contentKey(blob)}`;
        renamed.set(from, url);
        photos.push({ url, blob, ...(original ? { original } : {}) });
      }
      if (renamed.size) await patch((w) => ({ ws: replaceValues(w, renamed) }), photos);

      // 原圖在這台的照片：原圖上傳到使用者雲端硬碟的原圖資料夾，縮小版放 App 專屬空間給其他裝置顯示。
      // 原圖不在這台的不上傳縮小版（雲端硬碟只放原圖，不拿縮小版充當原圖）。
      const todo: { key: string; row: Row; original?: Blob; preview?: Blob }[] = [];
      const seen = new Set<string>();
      for (const row of Object.values(toRows(snapshot()).Photos)) {
        const key = row.photo_key;
        if (!isStoredPhoto(key) || seen.has(key) || (row.drive_file_id && row.preview_file_id)) continue;
        seen.add(key);
        const original = row.drive_file_id ? undefined : await readOriginal(key);
        if (!row.drive_file_id && !original) continue;
        const preview = row.preview_file_id ? undefined : await readPhoto(key);
        todo.push({ key, row, original, preview });
      }
      let waiting = 0;
      let uploadError = '';
      let full = false;
      // 只用連結：沒有地方放原圖，留在這台，不顯示「上傳原圖」。
      if (todo.length) {
        // 這裡只是先問是哪一種；暫時的錯誤留給下面上傳時再試、記成「原圖上傳失敗」。
        await drive().catch((e) => {
          if (isStop(e)) throw e;
        });
      }
      if (linkOnly) waiting = todo.filter((t) => t.original).length;
      for (const [n, { key, row, original, preview }] of linkOnly ? [] : todo.entries()) {
        setState({ kind: 'syncing', text: `上傳原圖 ${n + 1}／${todo.length}` });
        try {
          const files = await onDrive(async (a) => {
            const out: Pick<PhotoRecord, 'driveFileId' | 'previewFileId'> = {};
            if (original) {
              out.driveFileId = await uploadFile(a, {
                parent: a.folders[(row.entity_type in a.folders ? row.entity_type : 'item') as Folder],
                name: originalName(row.photo_id, original, { name: row.original_filename, mimeType: row.mime_type }),
                blob: original,
                mimeType: original.type || row.mime_type || 'application/octet-stream',
                key,
              });
            }
            if (preview) {
              out.previewFileId = await uploadFile(a, { parent: PREVIEW_SPACE, name: `${key}.jpg`, blob: preview, mimeType: 'image/jpeg', key });
            }
            return out;
          });
          still();
          if (!files) {
            waiting += original ? 1 : 0;
            continue;
          }
          await patch((w) => ({ ws: withDriveFiles(w, key, files) }));
        } catch (e) {
          if (isStop(e)) throw e;
          uploadError = e instanceof Error ? e.message : '原圖上傳失敗';
          full = e instanceof CloudError && e.code === 'drive_full';
          break;
        }
      }

      for (let attempt = 0; ; attempt++) {
        const pulled: PullResult = await api.pull();
        still();
        const remote = indexRows(pulled.tables);
        let base = getData().cloud![profileId].base;
        const loss = suspiciousLoss(base, toRows(snapshot()), remote);
        if (loss && mode === 'stop') {
          setState({ kind: 'loss', count: loss });
          return;
        }
        if (loss && mode === 'restore') base = forgetMissing(base, remote);

        await patch((w) => ({ ws: resolveCollisions(w, base, remote), link: { base } }));
        const local = toRows(snapshot());
        const merged = threeWay(base, local, remote);

        const { upserts, deletes, changes } = diffRows(merged, remote);
        if (changes) {
          setState({ kind: 'syncing', text: `寫入 ${changes} 筆資料` });
          try {
            await api.push({ rev: pulled.rev, upserts, deletes });
          } catch (e) {
            if (e instanceof CloudError && e.code === 'conflict' && attempt < 3) continue;
            throw e;
          }
          still();
        }

        // 照片列刪掉了：雲端硬碟裡對應的原圖和預覽圖移到垃圾桶（30 天內可救回），還有別的照片列在用的不動。
        const inUse = new Set(Object.values(merged.Photos).flatMap((p) => [p.drive_file_id, p.preview_file_id]));
        const trash = [
          ...new Set(deletes.Photos.flatMap((id) => [remote.Photos[id]?.drive_file_id, remote.Photos[id]?.preview_file_id])),
        ].filter((id): id is string => Boolean(id) && !inUse.has(id));
        if (trash.length) {
          setState({ kind: 'syncing', text: `移除 ${trash.length} 個雲端硬碟檔案` });
          await onDrive(async (a) => {
            for (const id of trash) await trashFile(a, id);
          }).catch((e) => {
            if (isStop(e)) throw e;
            // 移不到垃圾桶不影響同步，檔案留在雲端硬碟，使用者可以自己刪。
          });
        }

        // 同步期間使用者可能又改了東西，再合併一次才寫回畫面。
        await patch((w) => {
          const safe = resolveCollisions(w, local, merged);
          return {
            ws: fromRows(threeWay(local, toRows(safe), merged), safe),
            link: { base: merged, lastSyncAt: new Date().toISOString(), name: pulled.name },
          };
        });
        break;
      }

      // 這台沒有的照片：從雲端硬碟下載預覽圖（內容和編號相符才收）。
      const rows = Object.values(toRows(snapshot()).Photos);
      const missing = [
        ...new Map(
          rows
            .filter((p) => isStoredPhoto(p.photo_key) && p.preview_file_id && !resolvedPhotoUrl(`idb:${p.photo_key}`))
            .map((p) => [p.photo_key, p.preview_file_id])
        ),
      ];
      let failed = 0;
      for (const [i, [key, id]] of missing.entries()) {
        setState({ kind: 'syncing', text: `下載照片 ${i + 1}／${missing.length}` });
        try {
          const blob = await onDrive((a) => downloadFile(a, id));
          if (blob === undefined) break;
          if (!blob) throw new Error('雲端硬碟沒有這張照片');
          await storeCloudPhoto(blob, key);
        } catch (e) {
          if (isStop(e)) throw e;
          failed++;
        }
        redraw((n) => n + 1);
        still();
      }

      // 已上傳到雲端硬碟的原圖不必再佔這台的空間。
      await pruneOriginals((saved) => pendingOriginals(Object.values(saved.workspaces))).catch(() => 0);

      const keys = new Map(Object.values(toRows(snapshot()).Photos).filter((p) => isStoredPhoto(p.photo_key)).map((p) => [p.photo_key, p]));
      let absent = 0;
      for (const [key, p] of keys) if (!p.drive_file_id && !(await readOriginal(key))) absent++;
      const unlinked = access === null && !linkOnly && (waiting > 0 || missing.length > 0);
      // 雲端硬碟滿了要主動跳提醒（使用者 2026-12-12 指定），同一件事不重複跳。
      // 綁定的資料夾打不開也要跳出原因，讓使用者自己排查（使用者 2026-12-13 指定）。
      const alert = full ? uploadError : folderProblem;
      if (alert && alerted.current !== alert) notify(alert);
      alerted.current = alert;
      // 走到這裡資料已經同步完；照片的問題放在 note（畫面顯示「照片待處理」），不說成沒同步。
      const note = [
        uploadError ? `原圖上傳失敗：${uploadError}` : '',
        failed ? `${failed} 張照片下載失敗` : '',
        driveNote,
        unlinked && !driveNote ? '照片要連結 Google 才會上傳與下載' : '',
        waiting && !linkOnly ? `${waiting} 張原圖還在這台，等待上傳` : '',
        absent && !linkOnly ? `${absent} 張照片的原圖不在雲端硬碟（拍照的裝置連上後會上傳；找不到原圖請重新上傳）` : '',
      ].filter(Boolean).join('；');
      setState({ kind: 'idle', ...(note ? { note } : {}), ...(linkOnly ? { held: waiting } : {}) });
    },
    [getData, patch, profileId, connection, commit, notify]
  );

  const run = useCallback(
    async (task: () => Promise<void>) => {
      if (running.current) {
        queued.current = task;
        return;
      }
      running.current = true;
      try {
        await task();
      } catch (e) {
        if (e instanceof CloudError && e.code === 'cancelled') return;
        // 只有登入真的作廢（換新被拒、帳號被刪、權限被拿掉）才要密碼；斷線或伺服器問題保留登入，之後自動重試。
        const reason = lostLogin(e);
        if (reason) {
          await commit((prev) => {
            const link = prev.cloud?.[profileId];
            return link ? { ...prev, cloud: { ...prev.cloud, [profileId]: signedOut(link) } } : prev;
          }).catch(() => undefined);
          setState({ kind: 'login', reason });
        } else if (e instanceof CloudError && e.code === 'unbound') {
          // 在別台解除了綁定。
          await commit((prev) => setSheet(prev, profileId, { name: '', sheetUrl: '' })).catch(() => undefined);
          setState({ kind: 'local' });
        } else setState({ kind: 'error', text: e instanceof Error ? e.message : '同步失敗' });
      } finally {
        running.current = false;
        const next = queued.current;
        queued.current = null;
        if (next) void run(next);
      }
    },
    [commit, profileId]
  );

  const sync = useCallback((mode: LossMode = 'stop') => run(() => syncOnce(mode)), [run, syncOnce]);

  // 開站、切換使用者、登入後：先問一次後端（確認登入還有效、拿角色與綁定的試算表），有綁定才同步。
  // 回到這個分頁或恢復連線時再同步。
  useEffect(() => {
    if (!ready) return;
    // 剛因登入失效清掉 loginId 時這裡會再跑一次，保留已知的原因。
    setState((prev) =>
      !link
        ? { kind: 'guest' }
        : !link.loginId
          ? prev.kind === 'login' ? prev : { kind: 'login' }
          : link.sheetUrl ? { kind: 'syncing', text: '同步中' } : { kind: 'local' }
    );
    if (!link?.loginId) return;
    void run(async () => {
      if (!getData().cloud?.[profileId]?.loginId) return;
      const { api, started } = connection();
      // 剛從 Google 授權畫面回來：把授權碼交給後端，在使用者的資料夾裡建好試算表與原圖資料夾。
      const back = takeDriveReturn();
      if (back.kind === 'cancelled') notify('已取消連結 Google');
      if (back.kind === 'code' && back.profileId === profileId && back.loginId === started.loginId) {
        try {
          const done = await api.linkDrive({
            code: back.code,
            verifier: back.verifier,
            redirectUri: redirectUri(),
            ...(back.folder ? { folder: back.folder } : {}),
          });
          notify(`已連結 Google：試算表「${done.name}」和原圖資料夾都在你的雲端硬碟`);
        } catch (e) {
          if (lostLogin(e)) throw e;
          notify(e instanceof Error ? `連結 Google 沒有完成：${e.message}` : '連結 Google 沒有完成');
        }
      }
      const me = await api.me();
      if (getData().cloud?.[profileId]?.loginId !== started.loginId) return;
      setServiceAccount(me.serviceAccount);
      setGoogleClientId(me.googleClientId ?? '');
      await commit((prev) => applyMe(prev, profileId, me));
      if (me.sheetUrl) await syncOnce('stop');
      else setState({ kind: 'local' });
    });
    const wake = () => {
      if (document.visibilityState === 'visible') void sync();
    };
    document.addEventListener('visibilitychange', wake);
    window.addEventListener('online', wake);
    return () => {
      document.removeEventListener('visibilitychange', wake);
      window.removeEventListener('online', wake);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 只在登入狀態或使用者改變時重新開始
  }, [ready, link?.loginId, profileId]);

  // 改動後幾秒自動上傳；失敗時每分鐘再試。等使用者決定怎麼處理遺失資料時不自動跑。
  useEffect(() => {
    if (!ready || !link?.loginId || !link.sheetUrl || !ws || (state.kind !== 'idle' && state.kind !== 'error')) return;
    const timer = setTimeout(
      () => {
        if (state.kind === 'error' || !sameRows(toRows(ws), link.base)) void sync();
      },
      state.kind === 'error' ? 60_000 : 3000
    );
    return () => clearTimeout(timer);
  }, [ready, ws, link, state, sync]);

  /** 綁定這個帳號自己的試算表（存在帳號設定，換裝置也跟著走），綁好馬上同步。 */
  const bindSheet = useCallback(
    async (url: string) => {
      const sheet = await connection().api.bindSheet(url);
      await commit((prev) => setSheet(prev, profileId, sheet));
      void sync();
    },
    [connection, commit, profileId, sync]
  );

  /** 解除綁定：之後衣櫃只存在這台；這台和試算表裡的資料都保留。 */
  const unbindSheet = useCallback(async () => {
    await connection().api.unbindSheet();
    await commit((prev) => setSheet(prev, profileId, { name: '', sheetUrl: '' }));
    setState({ kind: 'local' });
  }, [connection, commit, profileId]);

  /**
   * 連結 Google（使用者 2026-12-13 指定）：
   * - 沒連結時帶任意資料夾網址（上次綁定的或別的），整頁導到 Google 授權畫面，回到網站再建檔。
   * - 連結中不能換資料夾：不帶網址，就是「重新檢查」同一個資料夾，出問題回原因讓使用者自己排查；要換請先解除連結。
   */
  const linkDrive = useCallback(
    async (folder?: string) => {
      const link = getData().cloud?.[profileId];
      if (!link?.loginId) throw new CloudError('auth', '請先登入');
      if (link.drive?.linked) {
        const done = await connection().api.linkDrive({});
        await commit((prev) =>
          setDrive(setSheet(prev, profileId, { name: done.name, sheetUrl: done.sheetUrl }), profileId, { linked: true, mode: 'oauth', folderUrl: done.folderUrl, ready: true })
        );
        void sync();
        return;
      }
      if (!folderIdFrom(folder ?? '')) throw new Error('請貼上 Google 雲端硬碟資料夾的網址（https://drive.google.com/drive/folders/…）');
      if (!googleClientId) throw new Error('後端還沒設定 Google 授權，請管理者完成設定');
      window.location.assign(await startDriveLink(googleClientId, { profileId, loginId: link.loginId, folder }));
    },
    [getData, profileId, googleClientId, connection, commit, sync]
  );

  /**
   * 只用連結（使用者 2026-12-13 指定）：資料夾開「知道連結的任何人＝編輯者」，不授權 Google。
   * 帶網址＝綁定（解除連結後可以改貼別的）；不帶＝「重新檢查」同一個資料夾。出問題時丟出原因讓使用者排查。
   */
  const linkFolder = useCallback(
    async (folder?: string) => {
      if (folder && !folderIdFrom(folder)) throw new Error('請貼上 Google 雲端硬碟資料夾的網址（https://drive.google.com/drive/folders/…）');
      const done = await connection().api.linkFolder(folder);
      await commit((prev) =>
        setDrive(setSheet(prev, profileId, { name: done.name, sheetUrl: done.sheetUrl }), profileId, {
          linked: false,
          mode: 'link',
          folderUrl: done.folderUrl,
          ready: true,
        })
      );
      void sync();
    },
    [connection, commit, profileId, sync]
  );

  /** 解除連結：撤銷 Google 授權、停止同步試算表，之後衣櫃只存在這台；雲端硬碟裡的檔案不動。 */
  const unlinkDrive = useCallback(async () => {
    await connection().api.unlinkDrive();
    await commit((prev) =>
      setDrive(setSheet(prev, profileId, { name: '', sheetUrl: '' }), profileId, {
        linked: false,
        mode: '',
        folderUrl: prev.cloud?.[profileId]?.drive?.folderUrl ?? '',
        ready: false,
      })
    );
    setState({ kind: 'local' });
  }, [connection, commit, profileId]);

  /** 讓這台所有帳號的登入憑證在後端失效；離線時失敗也不影響本機。 */
  const signOutAll = useCallback(() => {
    for (const l of Object.values(getData().cloud ?? {})) {
      if (l.loginId) void session(l).logout().catch(() => undefined);
    }
  }, [getData]);

  // 有改動還沒上傳時，不能顯示「已同步」。
  const pending = useMemo(
    () => state.kind === 'idle' && Boolean(link?.sheetUrl && ws && !sameRows(toRows(ws), link.base)),
    [state.kind, link, ws]
  );

  return {
    state: pending ? ({ kind: 'pending' } as const) : state,
    link,
    serviceAccount,
    googleClientId,
    sync,
    bindSheet,
    unbindSheet,
    linkDrive,
    linkFolder,
    unlinkDrive,
    signOutAll,
    /** 目前登入中帳號的後端呼叫（刪帳號、管理帳號）。 */
    api: () => connection().api,
  };
}
