import { useEffect, useRef, useState } from 'react';
import { MAX_QUERY_IMAGE } from '../../supabase/functions/outfit-sync/chat-contract.mjs';
import { processPhoto, type ProcessedPhoto } from '../utils/assets';
import type { session } from './client';

export interface SimilarityStatus {
  id: string;
  job: {
    state: 'queued' | 'working' | 'ok' | 'error';
    error?: string;
    result?: { matches: { itemId: string; reason: string }[] };
  } | null;
}

async function queryImage(photo: ProcessedPhoto): Promise<string> {
  let blob = photo.blob;
  if (blob.type !== 'image/jpeg' || blob.size > MAX_QUERY_IMAGE * 3 / 4) {
    const resized = await processPhoto(new File([blob], photo.originalFilename, { type: blob.type }), 640);
    URL.revokeObjectURL(resized.previewUrl);
    blob = resized.blob;
  }
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('搜尋用照片讀取失敗'));
    reader.onload = () => resolve(String(reader.result).split(',')[1]);
    reader.readAsDataURL(blob);
  });
}

export function useSimilaritySearch(
  photo: ProcessedPhoto | undefined,
  enabled: boolean,
  api: () => ReturnType<typeof session>,
) {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{ photo: ProcessedPhoto; attempt: number; status?: SimilarityStatus; error?: string }>();
  const latestApi = useRef(api);
  const sent = useRef<Promise<SimilarityStatus> | undefined>(undefined);
  latestApi.current = api;

  useEffect(() => {
    if (!photo || !enabled) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const update = (value: { status?: SimilarityStatus; error?: string }) => {
      if (active) setResult({ photo, attempt, ...value });
    };
    const search = async () => {
      try {
        const id = crypto.randomUUID();
        const image = await queryImage(photo);
        await sent.current?.catch(() => undefined);
        if (!active) return;
        const client = latestApi.current();
        const started = Date.now();
        function checkStatus(status: SimilarityStatus) {
          if (!active) return;
          if (status.job?.state === 'error') {
            update({ error: status.job.error || 'Gemini 搜尋未完成' });
          } else if (status.job?.state === 'ok' && status.job.result) {
            update({ status });
          } else if (!status.job || Date.now() - started > 10 * 60_000) {
            update({ error: '這次搜尋未完成' });
          } else {
            update({ status });
            timer = setTimeout(async () => {
              try {
                checkStatus(await client.similarityStatus(id));
              } catch (error) {
                failed(error);
              }
            }, 4000);
          }
        }
        const request = client.similarityStart(id, image);
        sent.current = request;
        try {
          checkStatus(await request);
        } finally {
          if (sent.current === request) sent.current = undefined;
        }
      } catch (error) {
        failed(error);
      }
    };
    const failed = (error: unknown) => update({ error: error instanceof Error ? error.message : '搜尋暫時無法使用' });
    timer = setTimeout(() => void search(), 350);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [photo, enabled, attempt]);

  const current = enabled && result && result.photo === photo && result.attempt === attempt ? result : undefined;
  return { job: current?.status?.job, error: current?.error, retry: () => setAttempt((value) => value + 1) };
}
