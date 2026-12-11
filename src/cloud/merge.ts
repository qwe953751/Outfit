import type { Workspace } from '../types';
import { nextId } from '../state/workspace.ts';
import { TABLE_NAMES, emptyRows, sameRow, toRows, type Row, type RowSet, type TableName } from './rows.ts';

/** 兩台都加過的次數要相加，不能取其中一台的數字。 */
const COUNTERS = new Set(['wear_count', 'linked_outfit_count']);

function mergeRow(base: Row, local: Row, remote: Row): Row {
  const out: Row = {};
  for (const k of Object.keys({ ...remote, ...local })) {
    const [b, l, r] = [base[k] ?? '', local[k] ?? '', remote[k] ?? ''];
    if (COUNTERS.has(k)) out[k] = String(Math.max(0, Number(r) + Number(l) - Number(b)) || 0);
    else if (k === 'last_worn' && l !== b && r !== b) out[k] = l > r ? l : r;
    else out[k] = l === b ? r : l;
  }
  return out;
}

/**
 * 逐列三方合併：base 是上次同步完的樣子。
 * 只有一邊改就用那邊；兩邊改不同欄位都保留；同一欄位都改，用這台的。
 * 一邊刪除、另一邊有修改時保留，不丟資料。
 */
export function threeWay(base: RowSet, local: RowSet, remote: RowSet): RowSet {
  const out = emptyRows();
  const revived = new Map<string, RowSet>();
  for (const t of TABLE_NAMES) {
    const ids = new Set([...Object.keys(local[t]), ...Object.keys(remote[t])]);
    for (const id of ids) {
      const [b, l, r] = [base[t][id], local[t][id], remote[t][id]];
      if (l && r) {
        // 沒有共同基準但確定是同一筆（例如重新連結）時，以雲端為準。
        out[t][id] = b ? mergeRow(b, l, r) : r;
      } else {
        const only = (l ?? r)!;
        if (!b) out[t][id] = only;
        else if (!sameRow(only, b)) {
          out[t][id] = only;
          revived.set(id, l ? local : remote);
        }
      }
    }
  }
  // 單品被救回來時，照片也要一起回來。
  for (const [id, side] of revived) {
    for (const p of Object.values(side.Photos)) {
      if (p.entity_id === id) out.Photos[p.photo_id] ??= p;
    }
  }
  return out;
}

export function diffRows(target: RowSet, remote: RowSet) {
  const upserts = {} as Record<TableName, Row[]>;
  const deletes = {} as Record<TableName, string[]>;
  let changes = 0;
  for (const t of TABLE_NAMES) {
    upserts[t] = Object.entries(target[t])
      .filter(([id, row]) => !sameRow(row, remote[t][id]))
      .map(([, row]) => row);
    deletes[t] = Object.keys(remote[t]).filter((id) => !target[t][id]);
    changes += upserts[t].length + deletes[t].length;
  }
  return { upserts, deletes, changes };
}

/** 雲端一次少掉某個分頁的大半資料，多半是試算表被誤刪，不能直接跟著刪。 */
export function suspiciousLoss(base: RowSet, local: RowSet, remote: RowSet): number {
  let lost = 0;
  for (const t of TABLE_NAMES) {
    if (t === 'Photos') continue;
    const known = Object.keys(base[t]);
    const missing = known.filter((id) => local[t][id] && !remote[t][id]).length;
    const emptied = missing > 1 && Object.keys(remote[t]).length === 0;
    if (emptied || (missing > 5 && missing * 2 > known.length)) lost += missing;
  }
  return lost;
}

/** 把雲端少掉的資料當成這台新增的，重新補上去。 */
export function forgetMissing(base: RowSet, remote: RowSet): RowSet {
  const out = emptyRows();
  for (const t of TABLE_NAMES) {
    for (const [id, row] of Object.entries(base[t])) if (remote[t][id]) out[t][id] = row;
  }
  return out;
}

function sameEntity(t: TableName, id: string, local: RowSet, remote: RowSet): boolean {
  const [l, r] = [local[t][id], remote[t][id]];
  if (t === 'Photos') return l.photo_key === r.photo_key && l.entity_id === r.entity_id;
  if (t === 'Outfits') return l.created_at === r.created_at && l.slots_json === r.slots_json;
  if (t === 'WearLogs') return l.date === r.date && l.item_ids === r.item_ids;
  if (t === 'Preferences') return l.rule === r.rule;
  const keys = (s: RowSet) =>
    Object.values(s.Photos)
      .filter((p) => p.entity_id === id)
      .map((p) => p.photo_key);
  const [a, b] = [keys(local), keys(remote)];
  if (a.length && b.length) return a.some((k) => b.includes(k));
  return (l.name ?? l.title) === (r.name ?? r.title);
}

/** 把衣櫃裡完整等於舊值的字串全部換掉（編號、照片網址），包含搭配、日記與提案裡的引用。 */
export function replaceValues(ws: Workspace, map: Map<string, string>): Workspace {
  if (map.size === 0) return ws;
  return JSON.parse(
    JSON.stringify(ws).replace(/"((?:[^"\\]|\\.)*)"/g, (whole, value) =>
      map.has(value) ? JSON.stringify(map.get(value)) : whole
    )
  );
}

/** 兩台離線時各自新增，可能編到同一個號碼；這台的改用新號碼，兩筆都留下。 */
export function resolveCollisions(ws: Workspace, base: RowSet, remote: RowSet): Workspace {
  const local = toRows(ws);
  const map = new Map<string, string>();
  for (const t of TABLE_NAMES) {
    const taken = [...Object.keys(local[t]), ...Object.keys(remote[t])];
    for (const id of Object.keys(local[t])) {
      if (base[t][id] || !remote[t][id] || sameEntity(t, id, local, remote)) continue;
      // 實穿照的編號跟著實穿紀錄走，不單獨改。
      if (t === 'Photos' && local[t][id].entity_type === 'wear') continue;
      const fresh = nextId(id.replace(/-\d+$/, ''), taken);
      taken.push(fresh);
      map.set(id, fresh);
    }
  }
  return replaceValues(ws, map);
}
