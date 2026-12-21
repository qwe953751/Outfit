/** 給網站用的型別。內容和檢查規則以 chat-contract.mjs 為準，前後端共用同一份。 */
export type SlotName = '外套' | '上衣' | '疊穿' | '下身' | '鞋履' | '包袋' | '配件';
export interface EventEvidence {
  state: 'ok' | 'unidentified' | 'unavailable';
  event: string;
  sessions: { date: string; time: string; timezone: string; city: string; venue: string; ended: boolean }[];
  rules: { kind: 'official' | 'fan'; text: string; applies: string; url: string }[];
  sources: { title: string; publisher: string; url: string }[];
  checkedAt: string;
}
export const CHAT_CONTRACT: 2;
export const MAX_PHOTOS: number;
export const MAX_PROMPT: number;
export const MAX_STYLE_PROMPT: number;
export const MAX_LABEL: number;
export const MAX_SIMILAR_ITEMS: number;
export const MAX_QUERY_IMAGE: number;
export const SLOT_CATEGORIES: Record<SlotName, string[]>;
export const GARMENTS: Record<SlotName, string[]>;
export const GARMENT_COLORS: Record<string, string>;
export const SHOE_ONLY: RegExp;
export const ADJUSTMENT: RegExp;
export const USE_CLOSET: RegExp;
export function mentionsEvent(prompt: string): boolean;
