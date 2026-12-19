import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { AppData, CloudLink, PhotoRecord, Workspace } from '../types';
import { emptyWorkspace } from '../state/workspace';
import { resolvedPhotoUrl } from '../utils/assets';
import { contentKey, pruneOriginals, readOriginal, readPhoto, readStoredCloud, storeCloudPhoto, type PendingPhoto } from '../utils/storage';
import { applyMe, setDrive, setSheet, signedOut } from './account';
import { CloudError, lostLogin, session, type GoogleWorkspace, type PullResult } from './client';
import { clearRetiredDriveReturn, downloadFile, folderIdFrom, originalName, redirectToPhotoAuthorization, takePhotoAuthorization, trashFile, uploadFile } from './drive';
import { diffRows, forgetMissing, replaceValues, resolveCollisions, suspiciousLoss, threeWay } from './merge';
import { recordsThenPhotos } from './photoQueue';
import { TABLE_NAMES, fromRows, indexRows, isStoredPhoto, pendingOriginals, sameRows, toRows, withDriveFiles, type Row } from './rows';

export type CloudState =
  /** guest＝訪客；local＝已登入但沒綁定試算表，只存在這台。 */
  | { kind: 'guest' | 'local' | 'pending' }
  /**
   * 已同步。note：照片有要使用者知道的事（原圖還沒上傳、缺原圖、雲端硬碟授權失效）。
   * retry：有照片這次沒傳完或沒下載到，要自動再試。
   * held：只用連結時留在這台的原圖張數（使用者選的，不算待處理）。
   */
  | { kind: 'idle'; note?: string; retry?: boolean; held?: number }
  /** 自動登入已失效，要重新輸入密碼；reason 是這次開站才知道的原因。 */
  | { kind: 'login'; reason?: string }
  | { kind: 'syncing'; text: string; /** 正在上傳照片，離開網頁會中斷。 */ uploading?: boolean }
  | { kind: 'error'; text: string }
  | { kind: 'loss'; count: number };

/** 雲端少掉大半資料時怎麼辦：先停、用這台補回、確認刪除。 */
type LossMode = 'stop' | 'restore' | 'accept';

/** 頁面開著時多久看一次雲端有沒有其他裝置的更新。 */
const POLL_MS = 60_000;

const isStop = (e: unknown) => e instanceof CloudError && ['cancelled', 'auth', 'forbidden'].includes(e.code);

export function useCloudSync(
  data: AppData,
  commit: (change: (prev: AppData) => AppData, photos?: PendingPhoto[]) => Promise<void>,
  getData: () => AppData,
  profileId: string,
  ready: boolean,
  /** 顯示從舊 Google 授權頁返回時的提示。 */
  notify: (text: string) => void = () => undefined
) {
  const [state, setState] = useState<CloudState>({ kind: 'guest' });
  const [serviceAccount, setServiceAccount] = useState('');
  const [workspaceSetup, setWorkspaceSetup] = useState<{ loginId: string; workspace: GoogleWorkspace | null }>();
  /** 最近一次 Google 綁定要使用者處理的事，留在「Google 雲端」面板。 */
  const [driveNotice, setDriveNotice] = useState('');
  /** 上次跳出來的異常提醒（例如雲端硬碟滿了）；同一件事每分鐘重試時不重複跳。 */
  const alerted = useRef('');
  const [, redraw] = useState(0);
  const running = useRef(false);
  /** 正在跑時又被叫到（例如切換使用者），跑完再跑一次最後要的那件。 */
  const queued = useRef<(() => Promise<void>) | null>(null);
  const ws = data.workspaces[profileId];
  const link = data.cloud?.[profileId];
  const googleWorkspace = workspaceSetup?.loginId === link?.loginId ? workspaceSetup?.workspace ?? null : null;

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

      /* 專用工作區的照片傳輸只使用短效操作票據。 */
      let access: { folderUrl: string } | null | undefined;
      /** 只用連結（使用者 2026-12-13 指定）：試算表照常同步，原圖留在拍照的裝置，不算待處理。 */
      let linkOnly = now.drive?.mode !== 'workspace';
      const drive = async (fresh = false): Promise<{ folderUrl: string } | null> => {
        if (!fresh && access !== undefined) return access;
        const status = await api.drivePhotoStatus();
        access = status.mode === 'workspace' && status.linked && status.ready ? status : null;
        linkOnly = status.mode !== 'workspace';
        still();
        const known = getData().cloud?.[profileId]?.drive;
        if (status.mode !== known?.mode || status.linked !== known?.linked ||
            status.ready !== known?.ready || status.folderUrl !== known?.folderUrl) {
          await commit((prev) => setDrive(prev, profileId, status));
        }
        return access;
      };
      /** 沒連結時回 undefined；憑證剛好過期就換一張再試一次。 */
      const onDrive = async <T,>(fn: () => Promise<T>): Promise<T | undefined> => {
        const a = await drive();
        if (!a) return undefined;
        try {
          return await fn();
        } catch (e) {
          if (!(e instanceof CloudError && e.code === 'drive_expired')) throw e;
          const b = await drive(true);
          return b ? fn() : undefined;
        }
      };

      // 本機新照片用的是隨機編號，上傳前換成內容編號（照片、原圖和資料在同一個交易寫入）。
      const nameByContent = async () => {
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
      };

      const exchange = async (): Promise<boolean> => {
        await nameByContent();
        for (let attempt = 0; ; attempt++) {
          const pulled: PullResult = await api.pull();
          still();
          const remote = indexRows(pulled.tables);
          let base = getData().cloud![profileId].base;
          const loss = suspiciousLoss(base, toRows(snapshot()), remote);
          if (loss && mode === 'stop') {
            setState({ kind: 'loss', count: loss });
            return false;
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

          // 照片列刪掉了：雲端硬碟裡對應的原圖移到垃圾桶（30 天內可救回），還有別的照片列在用的不動。
          const inUse = new Set(Object.values(merged.Photos).flatMap((p) => [p.drive_file_id, p.preview_file_id]));
          const trash = new Map<string, string>();
          for (const photoId of deletes.Photos) {
            const row = remote.Photos[photoId];
            if (row?.drive_file_id && !inUse.has(row.drive_file_id) && isStoredPhoto(row.photo_key)) {
              trash.set(row.drive_file_id, row.photo_key);
            }
          }
          if (trash.size) {
            setState({ kind: 'syncing', text: `移除 ${trash.size} 個雲端硬碟檔案` });
            await onDrive(async () => {
              for (const [id, key] of trash) await trashFile(api, id, key);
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
          return true;
        }
      };

      // 原圖在這台的照片：原圖上傳到專用工作區的原圖資料夾，縮小版放同一工作區的預覽資料夾給其他裝置顯示。
      // 原圖不在這台的不上傳縮小版（雲端硬碟只放原圖，不拿縮小版充當原圖）。
      type Todo = { key: string; row: Row; original?: Blob; preview?: Blob };
      const collect = async (tried: ReadonlySet<string>): Promise<Todo[]> => {
        const todo: Todo[] = [];
        const seen = new Set(tried);
        for (const row of Object.values(toRows(snapshot()).Photos)) {
          const key = row.photo_key;
          if (!isStoredPhoto(key) || seen.has(key) || (row.drive_file_id && row.preview_file_id)) continue;
          seen.add(key);
          const original = row.drive_file_id ? undefined : await readOriginal(key);
          if (!row.drive_file_id && !original) continue;
          const preview = row.preview_file_id ? undefined : await readPhoto(key);
          if (original || preview) todo.push({ key, row, original, preview });
        }
        return todo;
      };
      let waiting = 0;
      let uploadError = '';
      let uploadAlert = '';
      const upload = async ({ key, row, original, preview }: Todo, n: number, total: number) => {
        setState({ kind: 'syncing', text: `上傳照片 ${n}／${total}`, uploading: true });
        try {
          const files = await onDrive(async () => {
            const out: Pick<PhotoRecord, 'driveFileId' | 'previewFileId'> = {};
            if (original) {
              out.driveFileId = await uploadFile(api, {
                kind: row.entity_type === 'inspiration' || row.entity_type === 'wear' ? row.entity_type : 'item',
                name: originalName(row.photo_id, original, { name: row.original_filename, mimeType: row.mime_type }),
                blob: original,
                mimeType: original.type || row.mime_type || 'application/octet-stream',
                key,
              });
            }
            if (preview) {
              out.previewFileId = await uploadFile(api, { kind: 'preview', name: `${key}.jpg`, blob: preview, mimeType: 'image/jpeg', key });
            }
            return out;
          });
          still();
          if (!files) {
            waiting += original ? 1 : 0;
            return 'skip' as const;
          }
          await patch((w) => ({ ws: withDriveFiles(w, key, files) }));
          return 'done' as const;
        } catch (e) {
          if (isStop(e)) throw e;
          uploadError = e instanceof Error ? e.message : '原圖上傳失敗';
          if (e instanceof CloudError && ['drive_full', 'drive_folder', 'drive_auth'].includes(e.code)) uploadAlert = uploadError;
          return 'failed' as const;
        }
      };

      const finished = await recordsThenPhotos({
        exchange,
        upload,
        // 只用連結：沒有地方放原圖，留在這台，不顯示「上傳照片」。
        collect: async (tried) => {
          // 即使這台沒有原圖，也要更新帳號的方案，避免將紀錄模式誤報成照片待上傳。
          await drive().catch((e) => {
            if (isStop(e)) throw e;
          });
          const todo = await collect(tried);
          if (!linkOnly) return todo;
          waiting = todo.filter((t) => t.original).length;
          return [];
        },
        hasNewRecords: () => {
          const local = toRows(snapshot());
          const { base } = getData().cloud![profileId];
          return TABLE_NAMES.some((t) => t !== 'Photos' && !sameRows({ ...base, [t]: local[t] }, base));
        },
      });
      if (!finished) return;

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
          const blob = await onDrive(() => downloadFile(api, id, key));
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
      if (!linkOnly) {
        for (const [key, p] of keys) if (!p.drive_file_id && !(await readOriginal(key))) absent++;
      }
      const unlinked = access === null && !linkOnly && (waiting > 0 || missing.length > 0);
      // 雲端硬碟滿了要主動跳提醒（使用者 2026-12-12 指定），同一件事不重複跳。
      // 綁定的資料夾打不開也要跳出原因，讓使用者自己排查（使用者 2026-12-13 指定）。
      if (uploadAlert && alerted.current !== uploadAlert) notify(uploadAlert);
      alerted.current = uploadAlert;
      // 走到這裡資料已經同步完；照片的問題放在 note（畫面顯示「照片待處理」），不說成沒同步。
      const note = [
        uploadError ? `原圖上傳失敗：${uploadError}` : '',
        failed ? `${failed} 張照片下載失敗` : '',
        unlinked ? '照片要連結 Google 才會上傳與下載' : '',
        waiting && !linkOnly ? `${waiting} 張原圖還在這台，等待上傳` : '',
        absent && !linkOnly ? `${absent} 張照片的原圖不在雲端硬碟（拍照的裝置連上後會上傳；找不到原圖請重新上傳）` : '',
      ].filter(Boolean).join('；');
      setState({ kind: 'idle', ...(note ? { note } : {}), ...(uploadError || failed ? { retry: true } : {}), ...(linkOnly ? { held: waiting } : {}) });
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
    setDriveNotice('');
    // 剛因登入失效清掉 loginId 時這裡會再跑一次，保留已知的原因。
    setState((prev) =>
      !link
        ? { kind: 'guest' }
        : !link.loginId
          ? prev.kind === 'login' ? prev : { kind: 'login' }
          : link.sheetUrl ? { kind: 'syncing', text: '同步中' } : { kind: 'local' }
    );
    if (clearRetiredDriveReturn()) notify('Google 授權方式已更新，請從「Google 雲端」連結 Outfit 專用工作區');
    if (!link?.loginId) return;
    void run(async () => {
      if (!getData().cloud?.[profileId]?.loginId) return;
      const { api, started } = connection();
      const stillSignedIn = () => getData().cloud?.[profileId]?.loginId === started.loginId;
      try {
        const callback = takePhotoAuthorization(started.loginId);
        if (callback) {
          setState({ kind: 'syncing', text: '正在綁定 Google 資料夾' });
          const { notice = '' } = await api.finishPersonalDrive(callback);
          if (stillSignedIn()) {
            setDriveNotice(notice);
            notify(notice || 'Google 授權完成，已綁定指定資料夾');
          }
        }
      } catch (error) {
        if (lostLogin(error)) throw error;
        if (stillSignedIn()) {
          // 提示幾秒就消失，原因留在「Google 雲端」面板。
          const reason = error instanceof Error ? error.message : 'Google 照片授權未完成';
          setDriveNotice(reason);
          notify(reason);
        }
      }
      const me = await api.me();
      if (!stillSignedIn()) return;
      setServiceAccount(me.serviceAccount);
      setWorkspaceSetup({ loginId: started.loginId, workspace: me.workspace ?? null });
      await commit((prev) => applyMe(prev, profileId, me));
      if (me.sheetUrl && (!me.workspace || me.drive.mode !== 'workspace' || me.drive.linked)) await syncOnce('stop');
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

  // 頁面開著不動時，定期看雲端有沒有其他裝置的更新；沒有變化就不動畫面，也不重寫本機資料。
  const idle = state.kind === 'idle';
  const retry = state.kind === 'idle' && Boolean(state.retry);
  useEffect(() => {
    if (!ready || !link?.loginId || !link.sheetUrl || !idle) return;
    const timer = setInterval(() => {
      if (document.visibilityState !== 'visible' || running.current) return;
      void run(async () => {
        if (!retry) {
          const { api, still } = connection();
          const pulled = await api.pull().catch((e) => {
            // 一時連不上不打擾使用者，下一輪再看；登入失效、試算表打不開等照常顯示。
            if (e instanceof CloudError && ['network', 'busy'].includes(e.code)) return null;
            throw e;
          });
          if (!pulled) return;
          still();
          if (sameRows(indexRows(pulled.tables), getData().cloud![profileId].base)) return;
        }
        await syncOnce('stop');
      });
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [ready, link?.loginId, link?.sheetUrl, idle, retry, run, connection, getData, profileId, syncOnce]);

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
   * 同步紀錄與照片：授權過就直接綁定，沒授權過（或已失效）就開 Google 同意頁，按「允許」回來自動完成。
   * 回傳 false＝正要離開這頁去同意。
   */
  const linkDrive = useCallback(
    async (folder?: string) => {
      const { api, still, started } = connection();
      const authorize = async () => {
        const result = await api.startPersonalDrive(folder);
        still();
        redirectToPhotoAuthorization(result, started.loginId);
        return false;
      };
      if (!googleWorkspace) throw new CloudError('drive_settings', '後端還沒設定 Google 照片授權，請聯絡管理者');
      if (folder && !folderIdFrom(folder)) throw new Error('請貼上 Google 雲端硬碟資料夾的網址（https://drive.google.com/drive/folders/…）');
      setDriveNotice('');
      if (googleWorkspace.ownerAuthorization && !googleWorkspace.authorized) return authorize();
      const done = await api.linkDrive(folder).catch((error) => {
        if (googleWorkspace.ownerAuthorization && error instanceof CloudError && error.code === 'drive_auth') return null;
        throw error;
      });
      if (!done) return authorize();
      still();
      await commit((prev) =>
        setDrive(setSheet(prev, profileId, { name: done.name, sheetUrl: done.sheetUrl }), profileId, {
          linked: true, mode: 'workspace', folderUrl: done.folderUrl, ready: true,
        })
      );
      setDriveNotice(done.notice ?? '');
      void sync();
      return true;
    },
    [profileId, connection, commit, sync, googleWorkspace]
  );

  /**
   * 只用連結：透過資料夾的 Google 共用設定讓指定服務帳號編輯試算表。
   * 帶網址＝綁定（解除連結後可以改貼別的）；不帶＝「重新檢查」同一個資料夾。出問題時丟出原因讓使用者排查。
   */
  const linkFolder = useCallback(
    async (folder?: string) => {
      if (folder && !folderIdFrom(folder)) throw new Error('請貼上 Google 雲端硬碟資料夾的網址（https://drive.google.com/drive/folders/…）');
      const { api, still } = connection();
      const done = await api.linkFolder(folder);
      still();
      await commit((prev) =>
        setDrive(setSheet(prev, profileId, { name: done.name, sheetUrl: done.sheetUrl }), profileId, {
          linked: false,
          mode: 'link',
          folderUrl: done.folderUrl,
          ready: true,
        })
      );
      setDriveNotice('');
      void sync();
    },
    [connection, commit, profileId, sync]
  );

  /** 解除連結：撤銷 Google 授權、停止同步試算表，之後衣櫃只存在這台；雲端硬碟裡的檔案不動。 */
  const unlinkDrive = useCallback(async () => {
    const { api, started } = connection();
    await api.unlinkDrive();
    const me = await api.me();
    setWorkspaceSetup({ loginId: started.loginId, workspace: me.workspace ?? null });
    await commit((prev) =>
      setDrive(setSheet(prev, profileId, { name: '', sheetUrl: '' }), profileId, {
        linked: false,
        mode: prev.cloud?.[profileId]?.drive?.mode === 'workspace' ? 'workspace' : '',
        folderUrl: prev.cloud?.[profileId]?.drive?.folderUrl ?? '',
        ready: false,
      })
    );
    setDriveNotice('');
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
    googleWorkspace,
    driveNotice,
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
