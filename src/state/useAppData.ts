import { useCallback, useEffect, useRef, useState } from 'react';
import type { AppData, Workspace } from '../types';
import { loadAppData, saveAppData } from '../utils/storage';
import { emptyWorkspace, initialAppData } from './workspace';

export type SaveStatus = 'saved' | 'saving' | 'failed';

/**
 * 全站資料的唯一來源。
 * - 讀取失敗時停在 error，不拿示範資料蓋掉使用者的衣櫃。
 * - 改動後 300ms 存檔；手機切到別的 App 時立刻存。
 * - 同一瀏覽器開兩個分頁時，另一頁存檔後這頁會跟上，不會互相蓋掉。
 */
export function useAppData() {
  const [data, setData] = useState<AppData>(initialAppData);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [saveStatus, setSaveStatus] = useState<SaveStatus>('saved');
  const latest = useRef(data);
  const persisted = useRef<AppData | null>(null);
  const channel = useRef<BroadcastChannel | null>(null);
  const queue = useRef<Promise<void>>(Promise.resolve());
  latest.current = data;

  const adopt = useCallback((next: AppData) => {
    persisted.current = next;
    latest.current = next;
    setData(next);
  }, []);

  const flush = useCallback(() => {
    queue.current = queue.current.then(async () => {
      const snapshot = latest.current;
      if (persisted.current === snapshot) return;
      try {
        await saveAppData({ ...snapshot, savedAt: new Date().toISOString() });
        persisted.current = snapshot;
        setSaveStatus(latest.current === snapshot ? 'saved' : 'saving');
        channel.current?.postMessage('saved');
      } catch {
        setSaveStatus('failed');
      }
    });
    return queue.current;
  }, []);

  useEffect(() => {
    let active = true;
    loadAppData()
      .then((saved) => {
        if (!active) return;
        if (saved) adopt(saved);
        else persisted.current = latest.current;
        setStatus('ready');
      })
      .catch(() => active && setStatus('error'));
    return () => {
      active = false;
    };
  }, [adopt]);

  useEffect(() => {
    if (status !== 'ready' || persisted.current === data) return;
    setSaveStatus('saving');
    const timer = setTimeout(flush, 300);
    return () => clearTimeout(timer);
  }, [data, status, flush]);

  useEffect(() => {
    if (status !== 'ready') return;
    const onHide = () => {
      if (document.visibilityState === 'hidden') void flush();
    };
    document.addEventListener('visibilitychange', onHide);
    window.addEventListener('pagehide', flush);
    let bc: BroadcastChannel | null = null;
    if (typeof BroadcastChannel !== 'undefined') {
      bc = new BroadcastChannel('outfit-sync');
      bc.onmessage = () => {
        // 這頁還有沒存的改動時以這頁為準，存檔後對方會再跟上。
        if (persisted.current !== latest.current) return;
        loadAppData()
          .then((saved) => {
            if (saved && persisted.current === latest.current) adopt(saved);
          })
          .catch(() => undefined);
      };
      channel.current = bc;
    }
    return () => {
      document.removeEventListener('visibilitychange', onHide);
      window.removeEventListener('pagehide', flush);
      bc?.close();
      channel.current = null;
    };
  }, [status, flush, adopt]);

  const updateWorkspace = useCallback(
    (profileId: string, fn: (ws: Workspace) => Workspace) =>
      setData((prev) => ({
        ...prev,
        workspaces: {
          ...prev.workspaces,
          [profileId]: fn(prev.workspaces[profileId] ?? emptyWorkspace()),
        },
      })),
    []
  );

  return { data, setData, status, saveStatus, updateWorkspace };
}
