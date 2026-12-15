import React from 'react';

export type FolderMode = 'link' | 'workspace';

export const LINK_REQUIREMENT = '在 Google Drive 的「共用」中，直接將資料夾的編輯權限授給 Outfit 服務帳號。';

const CARDS: { mode: FolderMode; title: string; text: string }[] = [
  { mode: 'link', title: '只用連結', text: '同步指定資料夾的試算表，照片留在拍照的裝置。' },
  { mode: 'workspace', title: '授權 Google', text: '連結管理者指定的 Outfit 工作區，試算表存紀錄，雲端硬碟存照片。' },
];

export const ModeCards: React.FC<{ value: FolderMode; onChange: (mode: FolderMode) => void; label: string }> = ({
  value,
  onChange,
  label,
}) => (
  <div role="radiogroup" aria-label={label} className="space-y-2">
    {CARDS.map((card) => {
      const on = value === card.mode;
      return (
        <button
          key={card.mode}
          type="button"
          role="radio"
          aria-checked={on}
          onClick={() => onChange(card.mode)}
          className={`flex w-full items-start gap-2.5 rounded-[2px] border bg-[var(--bg-surface)] px-3 py-2.5 text-left transition ${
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
            </span>
            <span className="mt-0.5 block text-[11px] leading-relaxed text-[var(--text-secondary)]">
              {card.text}
            </span>
          </span>
        </button>
      );
    })}
  </div>
);
