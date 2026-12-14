import { useEffect, useRef, useState } from 'react';
import type { Workspace } from '../types';
import type { session } from './client';
import { CloudError } from './client';
import { appendChatMessage, applyChatStatus, chatFinished, chatProgress, type PendingChat } from './chat';

const RETRYABLE = new Set(['network', 'busy', 'server', 'worker_queue']);

export function useWorkerChat(
  pending: PendingChat | undefined,
  loginId: string | undefined,
  profileId: string,
  api: () => ReturnType<typeof session>,
  save: (update: (workspace: Workspace) => Workspace) => Promise<void>,
  addVersion: Parameters<typeof applyChatStatus>[2],
) {
  const [progress, setProgress] = useState<{ id: string; text: string }>();
  const latest = useRef({ pending, api, addVersion });
  latest.current = { pending, api, addVersion };
  const id = pending?.input.id;

  useEffect(() => {
    const started = latest.current.pending;
    if (!started || !id || !loginId) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    let accepted = started.accepted === true;
    let errors = 0;
    const updateProgress = (text: string) => setProgress({ id, text });
    const poll = async () => {
      let delay = 3000;
      try {
        const client = latest.current.api();
        const status = accepted ? await client.chatStatus(id) : await client.chatStart(started.input);
        if (!active) return;
        await save((w) => applyChatStatus(w, status, latest.current.addVersion));
        accepted = true;
        errors = 0;
        if (chatFinished(status)) return;
        if (active) updateProgress(chatProgress(status));
      } catch (error) {
        if (!active) return;
        if (error instanceof CloudError && !RETRYABLE.has(error.code)) {
          await save((w) => w.workerChat?.input.id === id
            ? { ...appendChatMessage(w, started, 'status', error.message), workerChat: undefined } : w).catch(() => undefined);
          return;
        }
        if (Date.now() - Date.parse(started.startedAt) > 24 * 60 * 60_000) {
          await save((w) => w.workerChat?.input.id === id
            ? { ...appendChatMessage(w, started, 'status', '這輪已超過保留時間，請重新送出。'), workerChat: undefined } : w).catch(() => undefined);
          return;
        }
        updateProgress('暫時無法查詢 Worker，稍後會自動重試');
        delay = Math.min(30_000, 3000 * (2 ** ++errors));
      }
      if (active) timer = setTimeout(poll, delay);
    };
    void poll();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [id, loginId, profileId, save]);

  return id ? (progress?.id === id ? progress.text : '正在確認 Worker 裝置與照片清單') : undefined;
}
