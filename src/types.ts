export type NavPage = 'workbench' | 'wardrobe' | 'intake' | 'inspirations' | 'diary' | 'notes';

export type CategoryType = '上衣' | '外套' | '褲裙' | '洋裝' | '鞋' | '包' | '配件';

export type WearStatus = '可穿' | '清洗中' | '收納中' | '已封存';

export type SelectionRole = 'must' | 'candidate' | 'layer';

export interface WeatherData {
  cityName: string;
  region?: string;
  lat: number;
  lon: number;
  temperature: number;
  apparentTemp: number;
  tempMax?: number;
  tempMin?: number;
  precipProb: number;
  weatherCode: number;
  conditionLabel: string;
  source: 'geolocation' | 'city' | 'fallback';
  updatedAt: string;
}

export interface PhotoRecord {
  photoId: string;
  entityType: 'item' | 'inspiration' | 'wear';
  entityId: string;
  url: string;
  originalFilename: string;
  mimeType: string;
  role: '主圖' | '細節' | '背面' | '實穿' | '參考主圖';
  /** 原圖在使用者 Google 雲端硬碟的檔案編號；空的表示還在拍照那台、還沒上傳。 */
  driveFileId?: string;
  /** 給其他裝置顯示用的預覽圖，儲存在 Outfit 工作區的預覽資料夾。 */
  previewFileId?: string;
}

export type PhotoSource = Pick<PhotoRecord, 'url' | 'originalFilename' | 'mimeType'>;

export interface IntakeFields {
  name: string;
  category: CategoryType | null;
  color: string | null;
  fit: string;
  brand: string;
  collaboration?: string;
  productCode?: string;
  size: string;
  material: string;
  location: string;
  officialUrl?: string;
  tagText: string;
  wearStatus?: WearStatus;
  existingItemId?: string;
}

export interface IntakeDraft {
  id: string;
  mode: 'single' | 'batch';
  entries: { fields: IntakeFields; photos: PhotoSource[] }[];
  link?: IntakeLink;
}

export interface IntakeLink {
  source: 'outfit' | 'proposal';
  id: string;
  index: number;
  slot: OutfitSlot;
  version?: number;
  runAt?: string;
}

export interface OutfitFeedback {
  sentiment: 'like' | 'dislike';
  reasons: string[];
  note?: string;
}

export interface WardrobeItem {
  itemId: string;
  name: string;
  category: CategoryType;
  color: string;
  colorHex: string;
  fit: string;
  brand: string;
  collaboration?: string;
  productCode?: string;
  size: string;
  material: string;
  location: string;
  officialUrl?: string;
  ownershipStatus: '已擁有';
  wearStatus: WearStatus;
  mainPhotoId: string;
  photos: PhotoRecord[];
  tags: string[];
  wearCount: number;
  lastWorn?: string;
  feedback?: OutfitFeedback;
}

export interface SelectedConstraint {
  itemId: string;
  role: SelectionRole;
}

export interface InspirationItem {
  inspirationId: string;
  title: string;
  sourceName: string;
  sourceUrl: string;
  tags: string[];
  notes: string;
  occasion?: string;
  mainPhotoId: string;
  photos: PhotoRecord[];
  createdAt: string;
  linkedOutfitCount: number;
}

export interface OutfitSlot {
  slot: '外套' | '上衣' | '疊穿' | '下身' | '鞋履' | '包袋' | '配件';
  itemId?: string;
  label: string;
  status: 'in_closet' | 'unowned_pending' | 'owned_unlisted' | 'substituted';
  unownedHint?: string;
  unownedPreviewUrl?: string;
  unlistedNote?: string;
  /** 模型給的一般穿法（不是衣櫃單品）：標準化的類型與色系。 */
  garment?: string;
  garmentColor?: string;
}

export interface ProposalVersion {
  version: number;
  summary: string;
  reason: string;
  slots: OutfitSlot[];
  timestamp: string;
  changeNote?: string;
  feedback?: OutfitFeedback;
}

export interface OutfitProposal {
  proposalId: string;
  group: 'ai_best' | 'my_wardrobe' | 'gpt' | 'gemini' | 'consensus';
  code: string;
  title: string;
  vibeTag: string;
  appliedPreferences: string[];
  currentVersion: number;
  versions: ProposalVersion[];
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'agent';
  text: string;
  timestamp: string;
  boundProposalCode?: string;
  author?: 'gpt' | 'gemini' | 'consensus' | 'status' | 'event';
  /** 活動查證的結果與來源。 */
  evidence?: import('../supabase/functions/outfit-sync/chat-contract.mjs').EventEvidence;
}

export interface PreferenceRule {
  preferenceId: string;
  rule: string;
  occasion: string;
  source: string;
  enabled: boolean;
  updatedAt: string;
}

export interface SavedOutfit {
  outfitId: string;
  title: string;
  occasion: string;
  createdAt: string;
  sourceGroup: OutfitProposal['group'];
  inspirationId?: string;
  slots: OutfitSlot[];
  notes: string;
  wearCount: number;
  feedback?: OutfitFeedback;
}

export interface WearLog {
  wearId: string;
  outfitId?: string;
  outfitTitle?: string;
  date: string;
  occasion: string;
  comfort: '非常舒適' | '舒適' | '普通' | '偏累';
  notes: string;
  photoUrl?: string;
  /** 實穿照片的原檔資訊與雲端硬碟檔案編號，和 PhotoRecord 同義。 */
  photoOriginalFilename?: string;
  photoMimeType?: string;
  photoDriveFileId?: string;
  photoPreviewFileId?: string;
  itemIds: string[];
  /** 當次單品名稱快照：之後改名、封存或刪除單品，舊紀錄仍看得懂。 */
  itemNames?: Record<string, string>;
  unlistedItems?: string[];
  inspirationId?: string;
}

export interface UserProfile {
  profileId: string;
  displayName: string;
  avatarInitials: string;
}

/** 產生目前這批提案時用的條件；條件變了就知道提案過期。 */
export interface RunInfo {
  occasion: string;
  inspirationId?: string | null;
  reopenedOutfitId?: string;
  prompt: string;
  source?: 'worker';
  workerId?: string;
  conditionKey: string;
  createdAt: string;
  closetNote?: string;
  notes: string[];
}

/** 一位使用者的完整衣櫃。每個 profileId 各有一份，互不共用。 */
export interface Workspace {
  items: WardrobeItem[];
  inspirations: InspirationItem[];
  constraints: SelectedConstraint[];
  proposals: OutfitProposal[];
  messages: ChatMessage[];
  preferences: PreferenceRule[];
  savedOutfits: SavedOutfit[];
  wearLogs: WearLog[];
  occasion: string;
  selectedProposalId?: string;
  attachedInspirationId?: string;
  run?: RunInfo;
  manualTemperature?: number;
  intakeDraft?: IntakeDraft;
  outfitPrompt?: string;
  /** 送出後還在等結果的一輪。 */
  workerChat?: import('./cloud/chat').PendingChat;
  /** 沒有完成的一輪，重試時沿用同一份內容。 */
  chatRetry?: import('./cloud/chat').PendingChat;
}

export interface SavedCity {
  name: string;
  region?: string;
  lat: number;
  lon: number;
}

export type SiteNoteStatus = '待處理' | '處理中' | '待確認' | '已完成';
export type SiteNoteContent = { title: string; body: string; status: SiteNoteStatus } & (
  | { section: 'maintenance'; category: '功能' | 'Bug' | '待驗證' }
  | { section: 'incidents'; source: string; occurredAt: string }
);

export type SiteNote = SiteNoteContent & {
  id: string;
  author: string;
  updatedAt: string;
};

/** 一位使用者自己的雲端連結；沒有連結的使用者只存在這台。 */
/** 一位使用者的帳號與在這台的登入狀態（訪客沒有）。 */
export interface CloudLink {
  /** 登入帳號（Supabase Auth 的 email，例如 amy@outfit.local）；密碼就是這個帳號的密碼。 */
  email: string;
  /** owner＝最高權限（Frank），member＝一般使用者。以後端為準，這裡只決定畫面上顯示什麼。 */
  role: 'owner' | 'member';
  /** 後端開放的聊天契約版本，以及能不能附照片；沒有就用搭配規則回覆。 */
  chat?: import('./cloud/client').ChatAccess;
  /** 這次登入的編號，換新憑證時不變。空字串＝已登出或登入失效，切換回來要再輸入密碼。 */
  loginId: string;
  access: string;
  refresh: string;
  /** 綁定的試算表名稱與網址；網址空字串＝沒有綁定雲端，衣櫃只存在這台。 */
  name: string;
  sheetUrl: string;
  /** 上次同步完的內容，用來分辨是哪一邊改的。 */
  base: import('./cloud/rows').RowSet;
  lastSyncAt?: string;
  /** 這個帳號有沒有連結本人的 Google 雲端硬碟（原圖存放處），以後端為準。 */
  drive?: import('./cloud/client').DriveStatus;
}

export interface AppData {
  schemaVersion: 8;
  savedAt: string;
  currentUserId: string;
  profiles: UserProfile[];
  workspaces: Record<string, Workspace>;
  notes: SiteNote[];
  /** 使用者手動指定的城市；沒有就自動定位。 */
  city?: SavedCity;
  /** 各使用者的帳號與登入狀態（訪客沒有）。和衣櫃同一份存檔，基準不會跟資料脫節；備份檔不含這段。 */
  cloud?: Record<string, CloudLink>;
}
