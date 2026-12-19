/**
 * 同步的先後順序：紀錄先寫進試算表，照片再一張一張上傳，傳完補上照片編號。
 * 手機上傳到一半被鎖屏、切走或斷線時，單品已經在雲端，其他裝置看得到。
 */
export interface PhotoQueue<T extends { key: string }> {
  /** 和試算表雙向同步一次；回 false＝要先等使用者決定，不再往下做。 */
  exchange: () => Promise<boolean>;
  /** 這台還沒上傳的照片，跳過 tried 裡這次已經處理過的。 */
  collect: (tried: ReadonlySet<string>) => Promise<T[]>;
  /** done＝編號已記到這台；skip＝現在沒地方放；failed＝這次先停。 */
  upload: (photo: T, n: number, total: number) => Promise<'done' | 'skip' | 'failed'>;
  /** 上傳期間使用者又加了或改了紀錄，要先寫上雲端。 */
  hasNewRecords: () => boolean;
}

export async function recordsThenPhotos<T extends { key: string }>(queue: PhotoQueue<T>): Promise<boolean> {
  if (!(await queue.exchange())) return false;
  const tried = new Set<string>();
  for (;;) {
    const todo = await queue.collect(tried);
    let uploaded = false;
    let failed = false;
    for (const [n, photo] of todo.entries()) {
      tried.add(photo.key);
      const result = await queue.upload(photo, n + 1, todo.length);
      uploaded ||= result === 'done';
      failed = result === 'failed';
      if (failed || queue.hasNewRecords()) break;
    }
    if (!todo.length) return true;
    if ((uploaded || queue.hasNewRecords()) && !(await queue.exchange())) return false;
    if (failed) return true;
  }
}
