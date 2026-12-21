import type {
  CategoryType,
  InspirationItem,
  OutfitFeedback,
  OutfitSlot,
  PhotoRecord,
  WardrobeItem,
  WearLog,
  WearStatus,
  Workspace,
} from '../types';

/** 和 supabase/functions/outfit-sync/handler.js 的 TABLES 相同。第一欄是編號。 */
export const COLUMNS = {
  Items: ['item_id', 'name', 'category', 'color', 'color_hex', 'fit', 'brand', 'size', 'material', 'location', 'ownership_status', 'wear_status', 'main_photo_id', 'tags', 'wear_count', 'last_worn', 'feedback_json', 'official_url', 'collaboration', 'product_code'],
  Inspirations: ['inspiration_id', 'title', 'source_name', 'source_url', 'tags', 'notes', 'main_photo_id', 'created_at', 'linked_outfit_count', 'occasion'],
  Photos: ['photo_id', 'entity_type', 'entity_id', 'photo_key', 'role', 'sort', 'original_filename', 'mime_type', 'drive_file_id', 'preview_file_id'],
  Outfits: ['outfit_id', 'title', 'occasion', 'created_at', 'source_group', 'inspiration_id', 'notes', 'wear_count', 'slots_json', 'feedback_json'],
  WearLogs: ['wear_id', 'outfit_id', 'date', 'occasion', 'comfort', 'notes', 'item_ids', 'item_names_json', 'inspiration_id', 'outfit_title', 'unlisted_items_json'],
  Preferences: ['preference_id', 'rule', 'occasion', 'source', 'enabled', 'updated_at'],
} as const;

export type TableName = keyof typeof COLUMNS;
export type Row = Record<string, string>;
export type RowSet = Record<TableName, Record<string, Row>>;
export const TABLE_NAMES = Object.keys(COLUMNS) as TableName[];

const CATEGORIES = ['上衣', '外套', '褲裙', '洋裝', '鞋', '包', '配件'];
const STATUSES = ['可穿', '清洗中', '收納中', '已封存'];
const COMFORTS = ['非常舒適', '舒適', '普通', '偏累'];
const ROLES = ['主圖', '細節', '背面', '實穿', '參考主圖'];

const text = (v: unknown) => String(v ?? '').replace(/\r\n?/g, '\n');
const split = (v?: string) => (v || '').split(/[、,，]/).map((t) => t.trim()).filter(Boolean);
const count = (v?: string) => Math.max(0, Math.round(Number(v)) || 0);
const oneOf = <T extends string>(v: string | undefined, allowed: string[], fallback: T) =>
  (allowed.includes(v || '') ? v : fallback) as T;

function parse<T>(json: string | undefined, fallback: T): T {
  try {
    const v = JSON.parse(json || '');
    return v && Array.isArray(v) === Array.isArray(fallback) ? v : fallback;
  } catch {
    return fallback;
  }
}

/** 評價固定成同一種寫法，兩台算出的列才會一樣。 */
function feedbackText(f?: OutfitFeedback): string {
  if (!f) return '';
  return JSON.stringify({ sentiment: f.sentiment, reasons: f.reasons ?? [], ...(f.note ? { note: f.note } : {}) });
}

function parseFeedback(json: string | undefined): OutfitFeedback | undefined {
  try {
    const v = JSON.parse(json || '');
    if (!v || (v.sentiment !== 'like' && v.sentiment !== 'dislike')) return undefined;
    const reasons = Array.isArray(v.reasons) ? v.reasons.map(String) : [];
    return { sentiment: v.sentiment, reasons, ...(v.note ? { note: String(v.note) } : {}) };
  } catch {
    return undefined;
  }
}

export function emptyRows(): RowSet {
  return { Items: {}, Inspirations: {}, Photos: {}, Outfits: {}, WearLogs: {}, Preferences: {} };
}

/** 雲端回傳的列 → 以編號索引，只留網站認得的欄位。 */
export function indexRows(tables: Partial<Record<TableName, Row[]>>): RowSet {
  const out = emptyRows();
  for (const name of TABLE_NAMES) {
    for (const raw of tables[name] ?? []) {
      out[name][raw[COLUMNS[name][0]]] = Object.fromEntries(
        COLUMNS[name].map((c) => [c, text(raw[c])])
      );
    }
  }
  return out;
}

export const photoKey = (url: string) => url.replace(/^idb:/, '').replace(/^\.\//, '');
/** 有路徑或協定的是內建圖片或外部網址，其他都是這台資料庫的編號（含剛入庫、還沒換成內容編號的）。 */
export const photoUrl = (key: string) => (!key || /[/:]/.test(key) ? key : `idb:${key}`);
export const isStoredPhoto = (key: string) => /^[0-9a-f]{64}$/.test(key);
/** 沒有的欄位不放進物件，轉回來的資料才和原本完全一樣。 */
const driveFiles = (p: Row): Pick<PhotoRecord, 'driveFileId' | 'previewFileId'> => ({
  ...(p.drive_file_id ? { driveFileId: p.drive_file_id } : {}),
  ...(p.preview_file_id ? { previewFileId: p.preview_file_id } : {}),
});

/** 這台還要留著原圖的照片：還沒上傳到雲端硬碟的（含還沒換成內容編號的），以及入庫草稿裡的。 */
export function pendingOriginals(workspaces: Workspace[]): Set<string> {
  const keep = new Set<string>();
  for (const ws of workspaces) {
    for (const p of Object.values(toRows(ws).Photos)) if (!p.drive_file_id) keep.add(p.photo_key);
    for (const entry of ws.intakeDraft?.entries ?? []) {
      for (const photo of entry.photos) if (photo.url.startsWith('idb:')) keep.add(photo.url.slice(4));
    }
  }
  return keep;
}

/** 上傳完原圖或預覽圖後，把雲端硬碟的檔案編號記到所有用這張照片（同一個內容編號）的地方。 */
export function withDriveFiles(
  ws: Workspace,
  key: string,
  files: Pick<PhotoRecord, 'driveFileId' | 'previewFileId'>
): Workspace {
  const url = photoUrl(key);
  const set = (p: PhotoRecord) => (p.url === url ? { ...p, ...files } : p);
  return {
    ...ws,
    items: ws.items.map((i) => (i.photos.some((p) => p.url === url) ? { ...i, photos: i.photos.map(set) } : i)),
    inspirations: ws.inspirations.map((i) => (i.photos.some((p) => p.url === url) ? { ...i, photos: i.photos.map(set) } : i)),
    wearLogs: ws.wearLogs.map((l) =>
      l.photoUrl === url
        ? {
            ...l,
            ...(files.driveFileId ? { photoDriveFileId: files.driveFileId } : {}),
            ...(files.previewFileId ? { photoPreviewFileId: files.previewFileId } : {}),
          }
        : l
    ),
  };
}

export function toRows(ws: Workspace): RowSet {
  const tables: Record<TableName, Record<string, unknown>[]> = {
    Items: [],
    Inspirations: [],
    Photos: [],
    Outfits: [],
    WearLogs: [],
    Preferences: [],
  };
  const addPhotos = (type: PhotoRecord['entityType'], id: string, photos: PhotoRecord[]) =>
    photos.forEach((p, i) =>
      tables.Photos.push({
        photo_id: p.photoId,
        entity_type: type,
        entity_id: id,
        photo_key: photoKey(p.url),
        role: p.role,
        sort: i,
        original_filename: p.originalFilename,
        mime_type: p.mimeType,
        drive_file_id: p.driveFileId,
        preview_file_id: p.previewFileId,
      })
    );

  for (const i of ws.items) {
    tables.Items.push({
      item_id: i.itemId,
      name: i.name,
      category: i.category,
      color: i.color,
      color_hex: i.colorHex,
      fit: i.fit,
      brand: i.brand,
      size: i.size,
      material: i.material,
      location: i.location,
      ownership_status: i.ownershipStatus,
      wear_status: i.wearStatus,
      main_photo_id: i.mainPhotoId,
      tags: i.tags.join('、'),
      wear_count: i.wearCount,
      last_worn: i.lastWorn,
      feedback_json: feedbackText(i.feedback),
      official_url: i.officialUrl,
      collaboration: i.collaboration,
      product_code: i.productCode,
    });
    addPhotos('item', i.itemId, i.photos);
  }
  for (const i of ws.inspirations) {
    tables.Inspirations.push({
      inspiration_id: i.inspirationId,
      title: i.title,
      source_name: i.sourceName,
      source_url: i.sourceUrl,
      tags: i.tags.join('、'),
      notes: i.notes,
      main_photo_id: i.mainPhotoId,
      created_at: i.createdAt,
      linked_outfit_count: i.linkedOutfitCount,
      occasion: i.occasion,
    });
    addPhotos('inspiration', i.inspirationId, i.photos);
  }
  for (const o of ws.savedOutfits) {
    tables.Outfits.push({
      outfit_id: o.outfitId,
      title: o.title,
      occasion: o.occasion,
      created_at: o.createdAt,
      source_group: o.sourceGroup,
      inspiration_id: o.inspirationId,
      notes: o.notes,
      wear_count: o.wearCount,
      slots_json: JSON.stringify(o.slots),
      feedback_json: feedbackText(o.feedback),
    });
  }
  for (const l of ws.wearLogs) {
    tables.WearLogs.push({
      wear_id: l.wearId,
      outfit_id: l.outfitId,
      date: l.date,
      occasion: l.occasion,
      comfort: l.comfort,
      notes: l.notes,
      item_ids: l.itemIds.join('、'),
      item_names_json: JSON.stringify(l.itemNames ?? {}),
      inspiration_id: l.inspirationId,
      outfit_title: l.outfitTitle,
      unlisted_items_json: l.unlistedItems?.length ? JSON.stringify(l.unlistedItems) : '',
    });
    if (l.photoUrl) {
      tables.Photos.push({
        photo_id: `PH-${l.wearId}`,
        entity_type: 'wear',
        entity_id: l.wearId,
        photo_key: photoKey(l.photoUrl),
        role: '實穿',
        sort: 0,
        original_filename: l.photoOriginalFilename,
        mime_type: l.photoMimeType,
        drive_file_id: l.photoDriveFileId,
        preview_file_id: l.photoPreviewFileId,
      });
    }
  }
  for (const p of ws.preferences) {
    tables.Preferences.push({
      preference_id: p.preferenceId,
      rule: p.rule,
      occasion: p.occasion,
      source: p.source,
      enabled: p.enabled ? '是' : '否',
      updated_at: p.updatedAt,
    });
  }
  return indexRows(tables as unknown as Record<TableName, Row[]>);
}

/** 用同步後的列重建衣櫃；今日條件、提案、對話這些只屬於這台裝置的內容照舊。 */
export function fromRows(rows: RowSet, prev: Workspace): Workspace {
  if (sameRows(rows, toRows(prev))) return prev;

  const photosOf = new Map<string, PhotoRecord[]>();
  for (const p of Object.values(rows.Photos).sort((a, b) => count(a.sort) - count(b.sort))) {
    const key = `${p.entity_type}/${p.entity_id}`;
    photosOf.set(key, [
      ...(photosOf.get(key) ?? []),
      {
        photoId: p.photo_id,
        entityType: p.entity_type as PhotoRecord['entityType'],
        entityId: p.entity_id,
        url: photoUrl(p.photo_key),
        originalFilename: p.original_filename,
        mimeType: p.mime_type,
        role: oneOf<PhotoRecord['role']>(p.role, ROLES, '細節'),
        ...driveFiles(p),
      },
    ]);
  }
  const newest = (table: TableName) =>
    Object.values(rows[table]).sort((a, b) =>
      b[COLUMNS[table][0]].localeCompare(a[COLUMNS[table][0]], 'en', { numeric: true })
    );

  const items = newest('Items').map(
    (r): WardrobeItem => ({
      itemId: r.item_id,
      name: r.name || r.item_id,
      category: oneOf<CategoryType>(r.category, CATEGORIES, '配件'),
      color: r.color,
      colorHex: /^#[0-9a-f]{6}$/i.test(r.color_hex) ? r.color_hex : '#888888',
      fit: r.fit,
      brand: r.brand,
      size: r.size,
      material: r.material,
      location: r.location,
      ownershipStatus: '已擁有',
      wearStatus: oneOf<WearStatus>(r.wear_status, STATUSES, '可穿'),
      mainPhotoId: r.main_photo_id,
      photos: photosOf.get(`item/${r.item_id}`) ?? [],
      tags: split(r.tags),
      wearCount: count(r.wear_count),
      lastWorn: r.last_worn || undefined,
      feedback: parseFeedback(r.feedback_json),
      ...(r.official_url ? { officialUrl: r.official_url } : {}),
      ...(r.collaboration ? { collaboration: r.collaboration } : {}),
      ...(r.product_code ? { productCode: r.product_code } : {}),
    })
  );
  const inspirations = newest('Inspirations').map(
    (r): InspirationItem => ({
      inspirationId: r.inspiration_id,
      title: r.title || r.inspiration_id,
      sourceName: r.source_name,
      sourceUrl: r.source_url,
      tags: split(r.tags),
      notes: r.notes,
      mainPhotoId: r.main_photo_id,
      photos: photosOf.get(`inspiration/${r.inspiration_id}`) ?? [],
      createdAt: r.created_at,
      linkedOutfitCount: count(r.linked_outfit_count),
      occasion: r.occasion || undefined,
    })
  );
  const kept = new Set(items.map((i) => i.itemId));
  const wearPhotos = new Map(Object.values(rows.WearLogs).map((r) => [r.wear_id, photosOf.get(`wear/${r.wear_id}`)?.[0]]));
  return {
    ...prev,
    items,
    inspirations,
    savedOutfits: newest('Outfits').map((r) => ({
      outfitId: r.outfit_id,
      title: r.title,
      occasion: r.occasion,
      createdAt: r.created_at,
      sourceGroup: r.source_group === 'ai_best' || r.source_group === 'gpt' || r.source_group === 'gemini' || r.source_group === 'consensus'
        ? r.source_group : 'my_wardrobe',
      inspirationId: r.inspiration_id || undefined,
      slots: parse<OutfitSlot[]>(r.slots_json, []),
      notes: r.notes,
      wearCount: count(r.wear_count),
      feedback: parseFeedback(r.feedback_json),
    })),
    wearLogs: newest('WearLogs')
      .map((r): WearLog => {
        const photo = wearPhotos.get(r.wear_id);
        return {
          wearId: r.wear_id,
          outfitId: r.outfit_id || undefined,
          date: r.date,
          occasion: r.occasion,
          comfort: oneOf<WearLog['comfort']>(r.comfort, COMFORTS, '普通'),
          notes: r.notes,
          photoUrl: photo?.url,
          ...(photo?.originalFilename ? { photoOriginalFilename: photo.originalFilename } : {}),
          ...(photo?.mimeType ? { photoMimeType: photo.mimeType } : {}),
          ...(photo?.driveFileId ? { photoDriveFileId: photo.driveFileId } : {}),
          ...(photo?.previewFileId ? { photoPreviewFileId: photo.previewFileId } : {}),
          itemIds: split(r.item_ids),
          itemNames: parse<Record<string, string>>(r.item_names_json, {}),
          inspirationId: r.inspiration_id || undefined,
          outfitTitle: r.outfit_title || undefined,
          unlistedItems: parse<string[]>(r.unlisted_items_json, []).map(String).filter(Boolean),
        };
      })
      .sort((a, b) => b.date.localeCompare(a.date)),
    preferences: newest('Preferences').map((r) => ({
      preferenceId: r.preference_id,
      rule: r.rule,
      occasion: r.occasion,
      source: r.source,
      enabled: r.enabled === '是',
      updatedAt: r.updated_at,
    })),
    constraints: prev.constraints.filter((c) => kept.has(c.itemId)),
    attachedInspirationId: inspirations.some((i) => i.inspirationId === prev.attachedInspirationId)
      ? prev.attachedInspirationId
      : undefined,
  };
}

export function sameRow(a: Row | undefined, b: Row | undefined): boolean {
  if (!a || !b) return a === b;
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  return [...keys].every((k) => (a[k] ?? '') === (b[k] ?? ''));
}

export function sameRows(a: RowSet, b: RowSet): boolean {
  return TABLE_NAMES.every((t) => {
    const ids = new Set([...Object.keys(a[t]), ...Object.keys(b[t])]);
    return [...ids].every((id) => sameRow(a[t][id], b[t][id]));
  });
}
