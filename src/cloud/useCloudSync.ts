import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { AppData, CloudLink, Workspace } from '../types';
import { emptyWorkspace } from '../state/workspace';
import { resolvedPhotoUrl } from '../utils/assets';
import { blobToDataUrl, contentKey, readPhoto, readStoredCloud, storeCloudPhoto, type PendingPhoto } from '../utils/storage';
import { applyMe, setSheet, signedOut } from './account';
import { CloudError, lostLogin, session, type PullResult } from './client';
import { diffRows, forgetMissing, replaceValues, resolveCollisions, suspiciousLoss, threeWay } from './merge';
import { fromRows, indexRows, isStoredPhoto, sameRows, toRows } from './rows';

export type CloudState =
  /** guest＝訪客；local＝已登入但沒綁定試算表，只存在這台。 */
  | { kind: 'guest' | 'local' | 'idle' | 'pending' }
  /** 自動登入已失效，要重新輸入密碼；reason 是這次開站才知道的原因。 */
  | { kind: 'login'; reason?: string }
  | { kind: 'syncing'; text: string }
  | { kind: 'error'; text: string }
  | { kind: 'loss'; count: number };

/** 雲端少掉大半資料時怎麼辦：先停、用這台補回、確認刪除。 */
type LossMode = 'stop' | 'restore' | 'accept';

const toBase64 = async (blob: Blob) => (await blobToDataUrl(blob)).split(',')[1];

export function useCloudSync(
  data: AppData,
  commit: (change: (prev: AppData) => AppData, photos?: PendingPhoto[]) => Promise<void>,
  getData: () => AppData,
  profileId: string,
  ready: boolean
) {
  const [state, setState] = useState<CloudState>({ kind: 'guest' });
  const [serviceAccount, setServiceAccount] = useState('');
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

      // 本機新照片用的是隨機編號，上傳前換成內容編號（照片和資料在同一個交易寫入）。
      const renamed = new Map<string, string>();
      const photos: PendingPhoto[] = [];
      for (const row of Object.values(toRows(snapshot()).Photos)) {
        const from = `idb:${row.photo_key}`;
        if (isStoredPhoto(row.photo_key) || row.photo_key.startsWith('images/') || renamed.has(from)) continue;
        const blob = await readPhoto(row.photo_key);
        if (!blob) continue;
        const url = `idb:${await contentKey(blob)}`;
        renamed.set(from, url);
        photos.push({ url, blob });
      }
      if (renamed.size) await patch((w) => ({ ws: replaceValues(w, renamed) }), photos);

      let lost = 0;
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

        // 照片先上傳，表格才寫入，避免表格指向不存在的照片。
        const stored = new Set(pulled.photos);
        const uploads = [...new Set(Object.values(merged.Photos).map((p) => p.photo_key))].filter(
          (key) => isStoredPhoto(key) && !stored.has(key)
        );
        lost = 0;
        for (const [n, key] of uploads.entries()) {
          setState({ kind: 'syncing', text: `上傳照片 ${n + 1}／${uploads.length}` });
          const blob = await readPhoto(key);
          if (blob) await api.putPhoto(key, await toBase64(blob));
          else lost++;
          still();
        }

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

      const missing = [
        ...new Set(
          Object.values(toRows(snapshot()).Photos)
            .map((p) => p.photo_key)
            .filter((k) => isStoredPhoto(k) && !resolvedPhotoUrl(`idb:${k}`))
        ),
      ];
      let failed = 0;
      for (let i = 0; i < missing.length; i += 6) {
        setState({ kind: 'syncing', text: `下載照片 ${i}／${missing.length}` });
        const { photos } = await api.getPhotos(missing.slice(i, i + 6));
        for (const [key, b64] of Object.entries(photos)) {
          try {
            if (!b64) throw new Error('雲端沒有這張照片');
            const blob = await (await fetch(`data:image/jpeg;base64,${b64}`)).blob();
            await storeCloudPhoto(blob, key);
          } catch {
            failed++;
          }
        }
        redraw((n) => n + 1);
        still();
      }
      const broken = Math.max(lost, failed);
      setState(broken ? { kind: 'error', text: `資料已同步，但有 ${broken} 張照片找不到檔案` } : { kind: 'idle' });
    },
    [getData, patch, profileId, connection]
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
      const me = await api.me();
      if (getData().cloud?.[profileId]?.loginId !== started.loginId) return;
      setServiceAccount(me.serviceAccount);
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
    sync,
    bindSheet,
    unbindSheet,
    signOutAll,
    /** 目前登入中帳號的後端呼叫（刪帳號、管理帳號）。 */
    api: () => connection().api,
  };
}
