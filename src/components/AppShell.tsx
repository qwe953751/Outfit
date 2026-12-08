import React from 'react';
import {
  BookOpen,
  Camera,
  ChevronDown,
  LayoutGrid,
  Shirt,
  Sparkles,
} from 'lucide-react';
import { NavPage, UserProfile } from '../types';
import type { SaveStatus } from '../state/useAppData';

export type DeviceTier = 'mobile' | 'tablet' | 'desktop';

interface AppShellProps {
  device: DeviceTier;
  activePage: NavPage;
  onNavigate: (page: NavPage) => void;
  currentUser: UserProfile;
  photoCount: number;
  saveStatus: SaveStatus;
  selectedCount: number;
  onOpenAccountModal: () => void;
  children: React.ReactNode;
}

const NAV_ITEMS: {
  id: NavPage;
  index: string;
  label: string;
  shortLabel: string;
  Icon: React.FC<{ className?: string }>;
}[] = [
  { id: 'workbench', index: '01', label: '今日搭配', shortLabel: '搭配', Icon: Sparkles },
  { id: 'wardrobe', index: '02', label: '我的衣櫃', shortLabel: '衣櫃', Icon: Shirt },
  { id: 'intake', index: '03', label: '入庫與找衣', shortLabel: '找衣/入庫', Icon: Camera },
  { id: 'inspirations', index: '04', label: '靈感收藏', shortLabel: '靈感', Icon: LayoutGrid },
  { id: 'diary', index: '05', label: '搭配與實穿', shortLabel: '日記', Icon: BookOpen },
];

export const AppShell: React.FC<AppShellProps> = ({
  device,
  activePage,
  onNavigate,
  currentUser,
  photoCount,
  saveStatus,
  selectedCount,
  onOpenAccountModal,
  children,
}) => {
  const isMobile = device === 'mobile';
  const isDesktop = device === 'desktop';

  return (
    <div className="min-h-screen ui-canvas flex flex-col">
      {/* Editorial Atelier Top Masthead */}
      <header className="sticky top-0 z-30 atelier-glass border-b border-[var(--border-subtle)]">
        <div
          className={`mx-auto flex w-full max-w-[1920px] items-center justify-between gap-3 ${
            isMobile ? 'px-3 py-2.5' : 'px-4 py-2.5'
          }`}
        >
          {/* Brand Wordmark */}
          <button
            onClick={() => onNavigate('workbench')}
            className="flex items-baseline gap-2.5 text-left"
          >
            <span className="ui-display text-2xl font-semibold tracking-[0.14em] uppercase">
              OUTFIT
            </span>
            {!isMobile && (
              <span className="hidden text-[11px] tracking-[0.18em] uppercase text-[var(--text-muted)] xl:inline">
                PRIVATE ATELIER
              </span>
            )}
          </button>

          {/* Desktop / Tablet Editorial Nav Strip */}
          {!isMobile && (
            <nav className="flex items-center gap-5 lg:gap-7">
              {NAV_ITEMS.map((item) => {
                const active = activePage === item.id;
                return (
                  <button
                    key={item.id}
                    onClick={() => onNavigate(item.id)}
                    className={`group relative flex items-baseline gap-1.5 py-1 text-sm transition ${
                      active
                        ? 'text-[var(--text-primary)] font-semibold'
                        : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    <span className="ui-mono text-[10px] opacity-60">{item.index}</span>
                    <span>{item.label}</span>
                    {item.id === 'workbench' && selectedCount > 0 && (
                      <span className="ml-0.5 inline-flex h-4 min-w-4 items-center justify-center rounded-xs bg-[var(--accent)] px-1 text-[10px] font-medium text-[var(--accent-contrast)]">
                        {selectedCount}
                      </span>
                    )}
                    <span
                      className={`absolute bottom-0 left-0 h-[1.5px] bg-[var(--accent)] transition-all ${
                        active ? 'w-full' : 'w-0 group-hover:w-full'
                      }`}
                    />
                  </button>
                );
              })}
            </nav>
          )}

          {/* Right: 本機儲存狀態 + User Switcher */}
          <div className="flex items-center gap-3">
            {(isDesktop || saveStatus === 'failed') && (
              <div
                className={`flex items-center gap-1.5 text-[11px] ${
                  saveStatus === 'failed'
                    ? 'font-semibold text-[var(--warn)]'
                    : 'border-r border-[var(--border-subtle)] pr-3 text-[var(--text-muted)]'
                }`}
                title="資料存在這台裝置的瀏覽器，尚未同步到 Google Drive"
              >
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    saveStatus === 'failed' ? 'bg-[var(--warn)]' : 'bg-[var(--ok)]'
                  }`}
                />
                <span>
                  {saveStatus === 'failed' ? '儲存失敗' : saveStatus === 'saving' ? '儲存中' : '已存於本機'}
                </span>
                {saveStatus !== 'failed' && (
                  <span className="ui-mono text-[var(--text-secondary)]">{photoCount} 張照片</span>
                )}
              </div>
            )}
            <button
              onClick={onOpenAccountModal}
              className="flex items-center gap-2 border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs transition hover:border-[var(--border-strong)]"
            >
              <span className="ui-display flex h-5 w-5 items-center justify-center bg-[var(--text-primary)] text-[11px] font-semibold text-[var(--bg-canvas)]">
                {currentUser.avatarInitials}
              </span>
              <span className="font-medium">{currentUser.displayName}</span>
              <ChevronDown className="h-3.5 w-3.5 text-[var(--text-muted)]" />
            </button>
          </div>
        </div>
      </header>

      {/* Main Content — Wide editorial frame with minimal side gutters */}
      <main
        className={`mx-auto w-full max-w-[1920px] flex-1 ${
          isMobile ? 'px-3 pt-3 pb-24' : 'px-4 pt-3.5 pb-6'
        }`}
      >
        {children}
      </main>

      {/* Mobile Bottom Editorial Bar */}
      {isMobile && (
        <nav className="fixed bottom-0 inset-x-0 z-30 atelier-glass border-t border-[var(--border-subtle)] px-1.5 py-2 pb-[calc(0.5rem+env(safe-area-inset-bottom))]">
          <div className="grid grid-cols-5 gap-1">
            {NAV_ITEMS.map(({ id, shortLabel, Icon }) => {
              const active = activePage === id;
              return (
                <button
                  key={id}
                  onClick={() => onNavigate(id)}
                  className={`relative flex flex-col items-center gap-1 py-1.5 text-[10px] transition ${
                    active ? 'text-[var(--accent)] font-semibold' : 'text-[var(--text-muted)]'
                  }`}
                >
                  <Icon className="h-4 w-4" />
                  <span>{shortLabel}</span>
                  {id === 'workbench' && selectedCount > 0 && (
                    <span className="absolute top-0.5 right-2.5 flex h-4 min-w-4 items-center justify-center bg-[var(--accent)] px-1 text-[9px] text-white">
                      {selectedCount}
                    </span>
                  )}
                  {active && (
                    <span className="absolute -top-2 h-[2px] w-7 bg-[var(--accent)]" />
                  )}
                </button>
              );
            })}
          </div>
        </nav>
      )}
    </div>
  );
};
