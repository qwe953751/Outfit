import { useCallback, useEffect, useRef, useState } from 'react';
import type { AppData, Workspace } from '../types';
import { commitAppData, loadAppData, registerStoredPhotos, restoreSnapshot, type PendingPhoto } from '../utils/storage';
import { initialAppData } from './workspace';

export type SaveStatus = 'saved' | 'saving' | 'failed';
type Change = (data: AppData) => AppData;

export function useAppData() {
  const [data, setSnapshot] = useState<AppData>(initialAppData);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [saveStatus, setSaveStatus] = useState<SaveStatus>('saved');
  const channel = useRef<BroadcastChannel | null>(null);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  // 最近一次存好或讀到的快照；雲端同步在非同步流程中用它拿當下最新的資料。
  const latest = useRef(data);
  const show = useCallback((next: AppData) => {
    latest.current = next;
    setSnapshot(next);
  }, []);
  const getData = useCallback(() => latest.current, []);

  const enqueue = useCallback(<T,>(task: () => Promise<T>): Promise<T> => {
    const result = queue.current.then(task);
    queue.current = result.catch(() => undefined);
    return result;
  }, []);

  const persist = useCallback((write: () => Promise<AppData>) => enqueue(async () => {
    setSaveStatus('saving');
    try {
      const saved = await write();
      await registerStoredPhotos(saved);
      show(saved);
      setSaveStatus('saved');
      channel.current?.postMessage('saved');
    } catch (error) {
      setSaveStatus('failed');
      throw error;
    }
  }), [enqueue, show]);

  const commit = useCallback((change: Change, photos?: PendingPhoto[]) =>
    persist(() => commitAppData((current) => change(current ?? initialAppData()), photos)), [persist]);

  const setData = useCallback((change: Change) => {
    void commit(change).catch(() => undefined);
  }, [commit]);

  const restore = useCallback((next: AppData) => persist(() => restoreSnapshot(next)), [persist]);

  useEffect(() => {
    let active = true;
    const reload = async () => {
      const saved = await loadAppData();
      if (active && saved) show(saved);
    };
    void enqueue(reload)
      .then(() => active && setStatus('ready'))
      .catch(() => active && setStatus('error'));
    const bc = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('outfit-sync');
    channel.current = bc;
    if (bc) bc.onmessage = () => void enqueue(reload).catch(() => undefined);
    return () => {
      active = false;
      bc?.close();
      channel.current = null;
    };
  }, [enqueue, show]);

  const commitWorkspace = useCallback(
    (profileId: string, update: (ws: Workspace) => Workspace, photos?: PendingPhoto[]) =>
      commit((current) => {
        const workspace = current.workspaces[profileId];
        if (!workspace) throw new Error('原衣櫃已不存在，沒有儲存資料');
        const changed = update(workspace);
        return changed === workspace ? current : {
          ...current, workspaces: { ...current.workspaces, [profileId]: changed },
        };
      }, photos),
    [commit]
  );

  return { data, getData, setData, status, saveStatus, commitWorkspace, restore, commit };
}
