import React from 'react';
import {
  ChevronUp,
  Columns3,
  KeyRound,
  Monitor,
  Palette,
  Smartphone,
  Tablet,
} from 'lucide-react';
import { StyleId, ViewportMode } from '../types';
import { STYLE_META, STYLE_ORDER } from '../styles/theme';

interface ReviewBarProps {
  styleId: StyleId;
  onSelectStyle: (style: StyleId) => void;
  viewportMode: ViewportMode;
  onSelectViewport: (mode: ViewportMode) => void;
  collapsed: boolean;
  onToggleCollapse: () => void;
  onOpenCompare: () => void;
  onOpenLoginPreview: () => void;
}

export const ReviewBar: React.FC<ReviewBarProps> = ({
  styleId,
  onSelectStyle,
  viewportMode,
  onSelectViewport,
  collapsed,
  onToggleCollapse,
  onOpenCompare,
  onOpenLoginPreview,
}) => {
  if (collapsed) {
    return (
      <div className="fixed bottom-20 right-4 z-50 sm:bottom-5 sm:right-5">
        <button
          onClick={onToggleCollapse}
          className="flex items-center gap-2 rounded-full bg-neutral-950/90 px-4 py-2 text-xs font-medium text-white shadow-xl backdrop-blur-md ring-1 ring-white/15 transition hover:scale-[1.02] hover:bg-neutral-900"
        >
          <Palette className="h-3.5 w-3.5 text-amber-300" />
          <span>風格預覽：{STYLE_META[styleId].subtitle}</span>
        </button>
      </div>
    );
  }

  return (
    <div className="sticky top-0 z-50 border-b border-white/10 bg-[#111215]/95 text-neutral-100 backdrop-blur-xl">
      <div className="mx-auto flex max-w-[1600px] flex-wrap items-center justify-between gap-2 px-3 py-2 sm:px-5">
        {/* Left: Title + 3 Style Switcher */}
        <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
          <div className="mr-1 hidden items-center gap-1.5 text-[11px] font-medium tracking-wider text-neutral-400 lg:flex">
            <span className="inline-block h-2 w-2 rounded-full bg-emerald-400" />
            <span>UI 風格評測</span>
          </div>
          <div className="flex items-center gap-1 rounded-lg bg-white/6 p-1 ring-1 ring-white/10">
            {STYLE_ORDER.map((id) => {
              const meta = STYLE_META[id];
              const active = id === styleId;
              return (
                <button
                  key={id}
                  onClick={() => onSelectStyle(id)}
                  className={`flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition ${
                    active
                      ? 'bg-white text-neutral-950 shadow-sm'
                      : 'text-neutral-300 hover:bg-white/10 hover:text-white'
                  }`}
                >
                  <span className="flex -space-x-1">
                    <span
                      className="inline-block h-2.5 w-2.5 rounded-full ring-1 ring-black/20"
                      style={{ backgroundColor: meta.paletteSwatches[0] }}
                    />
                    <span
                      className="inline-block h-2.5 w-2.5 rounded-full ring-1 ring-black/20"
                      style={{ backgroundColor: meta.paletteSwatches[3] }}
                    />
                  </span>
                  <span className="font-mono text-[10px] opacity-65">{meta.index}</span>
                  <span>{meta.subtitle}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Right: Multi-Device Viewport + Compare + Login Demo + Hide */}
        <div className="flex flex-wrap items-center gap-1.5">
          {/* Multi-device preview toggle */}
          <div className="hidden items-center gap-0.5 rounded-lg bg-white/6 p-1 ring-1 ring-white/10 md:flex">
            {(
              [
                { id: 'responsive', label: '桌面', Icon: Monitor },
                { id: 'tablet', label: '平板', Icon: Tablet },
                { id: 'mobile', label: '手機', Icon: Smartphone },
              ] as const
            ).map(({ id, label, Icon }) => {
              const active = viewportMode === id;
              return (
                <button
                  key={id}
                  onClick={() => onSelectViewport(id)}
                  className={`flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium transition ${
                    active
                      ? 'bg-amber-300/20 text-amber-200 ring-1 ring-amber-300/35'
                      : 'text-neutral-400 hover:bg-white/8 hover:text-neutral-100'
                  }`}
                  title={`切換為${label}檢視`}
                >
                  <Icon className="h-3.5 w-3.5" />
                  <span>{label}</span>
                </button>
              );
            })}
          </div>

          <button
            onClick={onOpenCompare}
            className="flex items-center gap-1 rounded-md bg-white/8 px-2.5 py-1.5 text-[11px] font-medium text-neutral-200 ring-1 ring-white/10 transition hover:bg-white/14"
          >
            <Columns3 className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">3 種風格對照</span>
            <span className="sm:hidden">對照</span>
          </button>

          <button
            onClick={onOpenLoginPreview}
            className="flex items-center gap-1 rounded-md bg-white/8 px-2.5 py-1.5 text-[11px] font-medium text-neutral-200 ring-1 ring-white/10 transition hover:bg-white/14"
          >
            <KeyRound className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">登入 / 建檔流程</span>
          </button>

          <button
            onClick={onToggleCollapse}
            className="flex items-center gap-1 rounded-md px-2 py-1.5 text-[11px] text-neutral-400 transition hover:bg-white/10 hover:text-white"
            title="收合頂部評測列，全螢幕體驗"
          >
            <ChevronUp className="h-3.5 w-3.5" />
            <span className="hidden xl:inline">收合</span>
          </button>
        </div>
      </div>
    </div>
  );
};
