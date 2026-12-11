import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { AppData, CloudLink, Workspace } from '../types';
import { emptyWorkspace, removeDemoContent } from '../state/workspace';
import { resolvedPhotoUrl } from '../utils/assets';
import { blobToDataUrl, contentKey, readPhoto, storeCloudPhoto, type PendingPhoto } from '../utils/storage';
import { CloudError, login, session, type PullResult } from './client';
import { diffRows, forgetMissing, replaceValues, resolveCollisions, suspiciousLoss, threeWay } from './merge';
import { emptyRows, fromRows, indexRows, isStoredPhoto, sameRows, toRows } from './rows';

export type CloudState =
  | { kind: 'off' | 'idle' | 'pending' | 'login' }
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
  const [state, setState] = useState<CloudState>({ kind: 'off' });
  const [, redraw] = useState(0);
  const running = useRef(false);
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

  const syncOnce = useCallback(
    async (mode: LossMode) => {
      const started = getData().cloud?.[profileId];
      if (!started?.loginId) return;
      const api = session(started, (tokens) =>
        void patch((_, l) => ({ link: l.loginId === started.loginId ? tokens : {} })).catch(() => undefined)
      );
      // 中途解除連結或換帳號時停手，不把舊結果寫回去。
      const still = () => {
        if (getData().cloud?.[profileId]?.loginId !== started.loginId) throw new CloudError('cancelled', '');
      };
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
            link: { base: merged, lastSyncAt: new Date().toISOString(), name: pulled.name, sheetUrl: pulled.sheetUrl },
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
    [getData, patch, profileId]
  );

  const sync = useCallback(
    async (mode: LossMode = 'stop') => {
      if (running.current) return;
      running.current = true;
      try {
        await syncOnce(mode);
      } catch (e) {
        if (e instanceof CloudError && e.code === 'cancelled') return;
        if (e instanceof CloudError && e.code === 'auth') {
          await patch(() => ({ link: { loginId: '', access: '', refresh: '' } })).catch(() => undefined);
          setState({ kind: 'login' });
        } else setState({ kind: 'error', text: e instanceof Error ? e.message : '同步失敗' });
      } finally {
        running.current = false;
      }
    },
    [syncOnce, patch]
  );

  // 開站、切換衣櫃、登入後，以及回到這個分頁或恢復連線時同步。
  useEffect(() => {
    if (!ready) return;
    setState(!link ? { kind: 'off' } : link.loginId ? { kind: 'syncing', text: '同步中' } : { kind: 'login' });
    if (!link?.loginId) return;
    void sync();
    const wake = () => {
      if (document.visibilityState === 'visible') void sync();
    };
    document.addEventListener('visibilitychange', wake);
    window.addEventListener('online', wake);
    return () => {
      document.removeEventListener('visibilitychange', wake);
      window.removeEventListener('online', wake);
    };
  }, [ready, sync, link?.loginId]);

  // 改動後幾秒自動上傳；失敗時每分鐘再試。等使用者決定怎麼處理遺失資料時不自動跑。
  useEffect(() => {
    if (!ready || !link?.loginId || !ws || (state.kind !== 'idle' && state.kind !== 'error')) return;
    const timer = setTimeout(
      () => {
        if (state.kind === 'error' || !sameRows(toRows(ws), link.base)) void sync();
      },
      state.kind === 'error' ? 60_000 : 3000
    );
    return () => clearTimeout(timer);
  }, [ready, ws, link, state, sync]);

  const connect = useCallback(
    async (password: string) => {
      if (Object.keys(getData().cloud ?? {}).some((id) => id !== profileId)) throw new Error('這個雲端已經連到另一個衣櫃');
      const result = await login(password);
      await commit((prev) => {
        const old = prev.cloud?.[profileId];
        return {
          ...prev,
          workspaces: {
            ...prev.workspaces,
            [profileId]: removeDemoContent(prev.workspaces[profileId] ?? emptyWorkspace()),
          },
          cloud: {
            ...prev.cloud,
            [profileId]: {
              ...result,
              loginId: crypto.randomUUID(),
              base: old?.sheetUrl === result.sheetUrl ? old.base : emptyRows(),
            },
          },
        };
      });
    },
    [getData, commit, profileId]
  );

  /** 讓這台所有衣櫃的登入憑證在後端失效；離線時失敗也不影響本機重設。 */
  const signOutAll = useCallback(() => {
    for (const l of Object.values(getData().cloud ?? {})) {
      if (l.loginId) void session(l).logout().catch(() => undefined);
    }
  }, [getData]);

  const disconnect = useCallback(async () => {
    const current = getData().cloud?.[profileId];
    if (current?.loginId) void session(current).logout().catch(() => undefined);
    await commit((prev) => {
      const { [profileId]: _removed, ...rest } = prev.cloud ?? {};
      return { ...prev, cloud: rest };
    });
  }, [getData, commit, profileId]);

  // 有改動還沒上傳時，不能顯示「已同步」。
  const pending = useMemo(
    () => state.kind === 'idle' && Boolean(link && ws && !sameRows(toRows(ws), link.base)),
    [state.kind, link, ws]
  );

  return { state: pending ? ({ kind: 'pending' } as const) : state, link, sync, connect, disconnect, signOutAll };
}
