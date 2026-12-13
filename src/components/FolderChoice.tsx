import React from 'react';

/** 連結資料夾的兩種方式（使用者 2026-12-13 選定樣板方案 3）：預設只用連結，另一張是授權 Google。 */
export type FolderMode = 'link' | 'oauth';

export const LINK_REQUIREMENT =
  '資料夾的「共用」要設成「知道連結的任何人」＋「編輯者」。拿到連結的人都能看、改、刪裡面的檔案，連結不要外流。';
export const GOOGLE_WARNING = 'Google 會顯示「Google 尚未驗證這個應用程式」，請按「進階」→「前往 Outfit」。';

const CARDS: { mode: FolderMode; title: string; badge?: string; text: string }[] = [
  {
    mode: 'link',
    title: '只用連結',
    badge: '預設',
    text: '不用授權。資料同步到試算表；原圖只留在拍照的裝置，其他裝置看不到照片。',
  },
  {
    mode: 'oauth',
    title: '授權 Google',
    text: '會跳出 Google 同意畫面。資料和原圖都存進你的雲端硬碟，每台都看得到照片。',
  },
];

/** 兩張選項卡（單選）。oauthOff：後端還沒設定 Google 授權，授權那張不能選。 */
export const ModeCards: React.FC<{ value: FolderMode; onChange: (mode: FolderMode) => void; oauthOff?: boolean; label: string }> = ({
  value,
  onChange,
  oauthOff,
  label,
}) => (
  <div role="radiogroup" aria-label={label} className="space-y-2">
    {CARDS.map((card) => {
      const on = value === card.mode;
      const off = card.mode === 'oauth' && oauthOff;
      return (
        <button
          key={card.mode}
          type="button"
          role="radio"
          aria-checked={on}
          disabled={off}
          onClick={() => onChange(card.mode)}
          className={`flex w-full items-start gap-2.5 rounded-[2px] border bg-[var(--bg-surface)] px-3 py-2.5 text-left transition disabled:opacity-50 ${
            on ? 'border-[var(--accent)] shadow-[inset_0_0_0_1px_var(--accent)]' : 'border-[var(--border-subtle)] hover:border-[var(--border-strong)]'
          }`}
        >
          <span
            aria-hidden="true"
            className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border-[1.5px] ${
              on ? 'border-[var(--accent)]' : 'border-[var(--border-strong)]'
            }`}
          >
            {on && <span className="h-2 w-2 rounded-full bg-[var(--accent)]" />}
          </span>
          <span>
            <span className="block text-xs font-semibold">
              {card.title}
              {card.badge && <span className="ml-1 text-[11px] font-normal text-[var(--text-muted)]">{card.badge}</span>}
            </span>
            <span className="mt-0.5 block text-[11px] leading-relaxed text-[var(--text-secondary)]">
              {off ? '管理者還沒完成 Google 授權的設定，先用連結；之後可以在「Google 雲端」再授權。' : card.text}
            </span>
          </span>
        </button>
      );
    })}
  </div>
);
