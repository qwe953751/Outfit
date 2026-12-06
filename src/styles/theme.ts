import { StyleId } from '../types';

export interface StyleMeta {
  id: StyleId;
  index: string;
  name: string;
  subtitle: string;
  tagline: string;
  paletteSwatches: string[];
  highlights: string[];
  bestFor: string;
  navigationNote: string;
  typographyNote: string;
}

export const STYLE_META: Record<StyleId, StyleMeta> = {
  atelier: {
    id: 'atelier',
    index: '01',
    name: 'Editorial Atelier',
    subtitle: '暖紙雜誌畫報風',
    tagline: '像私人時裝 Lookbook，讓衣物實拍成為唯一主角',
    paletteSwatches: ['#F7F4EE', '#FFFFFF', '#1C1917', '#24594F', '#B4693E'],
    highlights: [
      '低飽和米白暖紙底色＋極細 1px 雜誌分隔線，長時間瀏覽不疲勞',
      '高對比襯線標題搭配清晰中文字體，單品編號以畫廊索引方式呈現',
      '頂部編排式報頭導覽，搭配跨頁雙欄工作台與 3:4 雜誌比例單品卡',
    ],
    bestFor: '重視穿搭美感、想把私人衣櫃當成精品畫冊與個人風格檔案來逛的使用者。',
    navigationNote: '桌面端頂部極簡報頭導覽 · 手機端暖紙低調底欄',
    typographyNote: 'Cormorant Garamond + Noto Serif TC / Plus Jakarta Sans',
  },
  bento: {
    id: 'bento',
    index: '02',
    name: 'Studio Bento',
    subtitle: '現代俐落工具風',
    tagline: '為每天 30 秒決定穿搭而生的高效卡片工作台',
    paletteSwatches: ['#F4F6F9', '#FFFFFF', '#0F172A', '#2563EB', '#10B981'],
    highlights: [
      '清爽冷白 Bento 圓角卡片系統，狀態標籤與篩選條件一眼掃描',
      '桌面端左側精簡導覽欄＋手機端懸浮膠囊導覽，拇指單手操作最順手',
      '兩組 OOTD 以清晰雙欄並排對比，條件列與快速改配指令觸手可及',
    ],
    bestFor: '重視每日出門效率、偏好 Apple / Linear 般直覺俐落互動與明確資訊層級的使用者。',
    navigationNote: '桌面端左側精簡導覽欄 · 手機端懸浮圓角膠囊底欄',
    typographyNote: 'Inter + Noto Sans TC（等寬數字對齊）',
  },
  nocturne: {
    id: 'nocturne',
    index: '03',
    name: 'Nocturne Showroom',
    subtitle: '暗黑精品衣帽間',
    tagline: '如夜間打光的私人更衣展間，讓衣物色彩與細節跳出來',
    paletteSwatches: ['#0B0C0E', '#15181E', '#F4F3EF', '#D6B27C', '#5EEAD4'],
    highlights: [
      '深霧黑炭底色＋柔和展台微光底盒，深淺色衣物實拍皆清晰立體',
      '香檳金重點強調搭配等寬字體同步狀態（Drive / Sheets / 全圖張數）',
      '暗色懸浮指令列與版本差異高亮，夜晚規劃明日穿搭護眼又具儀式感',
    ],
    bestFor: '喜歡暗黑模式、精品展間氛圍，以及清楚呈現 AI 核對數據與系統狀態的使用者。',
    navigationNote: '桌面端暗色膠囊指令頂欄 · 手機端香檳光暈玻璃底欄',
    typographyNote: 'Space Grotesk + JetBrains Mono + Noto Sans TC',
  },
};

export const STYLE_ORDER: StyleId[] = ['atelier', 'bento', 'nocturne'];
