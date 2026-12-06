export type NavPage = 'workbench' | 'wardrobe' | 'intake' | 'inspirations' | 'diary';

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
  driveFileId: string;
  role: '主圖' | '細節' | '背面' | '實穿' | '參考主圖';
}

export interface WardrobeItem {
  itemId: string;
  name: string;
  category: CategoryType;
  color: string;
  colorHex: string;
  fit: string;
  brand: string;
  size: string;
  material: string;
  location: string;
  ownershipStatus: '已擁有';
  wearStatus: WearStatus;
  mainPhotoId: string;
  photos: PhotoRecord[];
  tags: string[];
  wearCount: number;
  lastWorn?: string;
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
}

export interface ProposalVersion {
  version: number;
  summary: string;
  reason: string;
  slots: OutfitSlot[];
  timestamp: string;
  changeNote?: string;
}

export interface OutfitProposal {
  proposalId: string;
  group: 'ai_best' | 'my_wardrobe';
  code: string;
  title: string;
  vibeTag: string;
  matchScore: string;
  appliedPreferences: string[];
  trendCitation?: {
    source: string;
    date: string;
    url: string;
    note: string;
  };
  currentVersion: number;
  versions: ProposalVersion[];
  feedback?: {
    sentiment: 'like' | 'dislike';
    reasons: string[];
    note?: string;
  };
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'agent';
  text: string;
  timestamp: string;
  boundProposalCode?: string;
  catalogCount?: string;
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
  sourceGroup: 'ai_best' | 'my_wardrobe';
  inspirationId?: string;
  slots: OutfitSlot[];
  notes: string;
  wearCount: number;
}

export interface WearLog {
  wearId: string;
  outfitId?: string;
  date: string;
  occasion: string;
  comfort: '非常舒適' | '舒適' | '普通' | '偏累';
  notes: string;
  photoUrl: string;
  driveFileId: string;
  itemIds: string[];
  inspirationId?: string;
}

export interface UserProfile {
  profileId: string;
  displayName: string;
  username: string;
  avatarInitials: string;
  passwordDemo: string;
  driveFolderName: string;
  driveFolderId: string;
  sheetName: string;
  spreadsheetId: string;
  totalPhotos: number;
  itemPhotos: number;
  inspirationPhotos: number;
  wearPhotos: number;
  authStatus: '已授權' | '待重新授權';
}
