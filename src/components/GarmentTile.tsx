import React from 'react';
import { GARMENT_COLORS } from '../../supabase/functions/outfit-sync/chat-contract.mjs';

/** 一般穿法沒有照片，用色系底色加類型名稱表示。 */
export const GarmentTile: React.FC<{ garment: string; color?: string }> = ({ garment, color = '' }) => (
  <div
    className="flex h-full w-full items-center justify-center p-1"
    style={{ backgroundColor: GARMENT_COLORS[color] }}
  >
    <span className="bg-[var(--bg-surface)]/90 px-1.5 py-0.5 text-center text-[10px] font-medium text-[var(--text-primary)]">
      {color}{garment}
    </span>
  </div>
);
