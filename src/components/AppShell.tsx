import React from 'react';
import {
  BookOpen,
  Camera,
  CheckCircle2,
  ChevronDown,
  Cloud,
  LayoutGrid,
  Shirt,
  Sparkles,
  UserCheck,
} from 'lucide-react';
import { NavPage, StyleId, UserProfile } from '../types';

export type DeviceTier = 'mobile' | 'tablet' | 'desktop';

interface AppShellProps {
  styleId: StyleId;
  device: DeviceTier;
  activePage: NavPage;
  onNavigate: (page: NavPage) => void;
  currentUser: UserProfile;
  selectedCount: number;
  onOpenAccountModal: () => void;
  children: React.ReactNode;
}

const NAV_ITEMS: {
  id: NavPage;
  index: string;
  label: string;
  shortLabel: string;
  en: string;
  Icon: React.FC<{ className?: string }>;
}[] = [
  {
    id: 'workbench',
    index: '01',
    label: '今日搭配',
    shortLabel: '搭配',
    en: 'STYLING',
    Icon: Sparkles,
  },
  {
    id: 'wardrobe',
    index: '02',
    label: '我的衣櫃',
    shortLabel: '衣櫃',
    en: 'ARCHIVE',
    Icon: Shirt,
  },
  {
    id: 'intake',
    index: '03',
    label: '入庫與找衣',
    shortLabel: '找衣/入庫',
    en: 'CAPTURE',
    Icon: Camera,
  },
  {
    id: 'inspirations',
    index: '04',
    label: '靈感收藏',
    shortLabel: '靈感',
    en: 'MOOD',
    Icon: LayoutGrid,
  },
  {
    id: 'diary',
    index: '05',
    label: '搭配與實穿',
    shortLabel: '日記',
    en: 'JOURNAL',
    Icon: BookOpen,
  },
];

export const AppShell: React.FC<AppShellProps> = ({
  styleId,
  device,
  activePage,
  onNavigate,
  currentUser,
  selectedCount,
  onOpenAccountModal,
  children,
}) => {
  const isMobile = device === 'mobile';
  const isDesktop = device === 'desktop';

  /* =========================================================
     STYLE 1: EDITORIAL ATELIER — Editorial Masthead + Hairlines
     ========================================================= */
  if (styleId === 'atelier') {
    return (
      <div className="min-h-full ui-canvas flex flex-col">
        {/* Top Editorial Masthead */}
        <header className="sticky top-0 z-30 atelier-glass border-b border-[var(--border-subtle)]">
          <div
            className={`mx-auto flex max-w-[1380px] items-center justify-between ${
              isMobile ? 'px-4 py-3' : 'px-8 py-4'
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
                <span className="text-[11px] tracking-[0.18em] uppercase text-[var(--text-muted)]">
                  PRIVATE ATELIER · v1.5
                </span>
              )}
            </button>

            {/* Desktop / Tablet Editorial Nav Strip */}
            {!isMobile && (
              <nav className="flex items-center gap-6">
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
                        <span className="ml-0.5 inline-flex h-4 min-w-4 items-center justify-center rounded-sm bg-[var(--accent)] px-1 text-[10px] font-medium text-[var(--accent-contrast)]">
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

            {/* Right: Drive Sync indicator + User Switcher */}
            <div className="flex items-center gap-3">
              {isDesktop && (
                <div className="flex items-center gap-1.5 border-r border-[var(--border-subtle)] pr-3 text-[11px] text-[var(--text-muted)]">
                  <span className="h-1.5 w-1.5 rounded-full bg-[var(--ok)]" />
                  <span>Drive · Sheets 已核對</span>
                  <span className="ui-mono text-[var(--text-secondary)]">
                    {currentUser.totalPhotos}
                  </span>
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

        {/* Main Content */}
        <main
          className={`mx-auto w-full max-w-[1380px] flex-1 ${
            isMobile ? 'px-4 pt-4 pb-24' : 'px-8 pt-7 pb-14'
          }`}
        >
          {children}
        </main>

        {/* Mobile Bottom Editorial Bar */}
        {isMobile && (
          <nav className="sticky bottom-0 z-30 atelier-glass border-t border-[var(--border-subtle)] px-1.5 py-2">
            <div className="grid grid-cols-5 gap-1">
              {NAV_ITEMS.map(({ id, shortLabel, Icon }) => {
                const active = activePage === id;
                return (
                  <button
                    key={id}
                    onClick={() => onNavigate(id)}
                    className={`relative flex flex-col items-center gap-1 py-1.5 text-[10px] transition ${
                      active
                        ? 'text-[var(--accent)] font-semibold'
                        : 'text-[var(--text-muted)]'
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
  }

  /* =========================================================
     STYLE 2: STUDIO BENTO — Desktop Left Sidebar / Mobile Floating Pill
     ========================================================= */
  if (styleId === 'bento') {
    return (
      <div className="min-h-full ui-canvas flex flex-col">
        <div className={`mx-auto flex w-full max-w-[1480px] flex-1 ${isDesktop ? 'gap-6 px-5 py-5' : 'flex-col'}`}>
          {/* Desktop Left Bento Sidebar */}
          {isDesktop && (
            <aside className="sticky top-16 flex h-[calc(100vh-5.5rem)] w-[236px] shrink-0 flex-col justify-between rounded-[24px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 shadow-[var(--shadow-card)]">
              <div>
                {/* Logo */}
                <button
                  onClick={() => onNavigate('workbench')}
                  className="mb-6 flex w-full items-center gap-3 rounded-2xl px-2 py-1.5 text-left"
                >
                  <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-[var(--accent)] text-white shadow-sm">
                    <Sparkles className="h-4 w-4" />
                  </div>
                  <div>
                    <div className="text-base font-bold tracking-tight">Outfit</div>
                    <div className="text-[11px] text-[var(--text-muted)]">AI 私人衣櫃工作台</div>
                  </div>
                </button>

                {/* Nav List */}
                <nav className="space-y-1">
                  {NAV_ITEMS.map(({ id, label, Icon }) => {
                    const active = activePage === id;
                    return (
                      <button
                        key={id}
                        onClick={() => onNavigate(id)}
                        className={`flex w-full items-center justify-between rounded-xl px-3 py-2.5 text-sm font-medium transition ${
                          active
                            ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                            : 'text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]/70 hover:text-[var(--text-primary)]'
                        }`}
                      >
                        <span className="flex items-center gap-2.5">
                          <Icon className="h-4 w-4" />
                          <span>{label}</span>
                        </span>
                        {id === 'workbench' && selectedCount > 0 && (
                          <span className="ui-mono rounded-full bg-[var(--accent)] px-2 py-0.5 text-[11px] font-semibold text-white">
                            {selectedCount}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </nav>
              </div>

              {/* Bottom Sync Card + User Account Switcher */}
              <div className="space-y-2.5">
                <div className="rounded-2xl bg-[var(--bg-canvas)] p-3 text-xs">
                  <div className="flex items-center justify-between font-medium text-[var(--text-primary)]">
                    <span className="flex items-center gap-1.5">
                      <Cloud className="h-3.5 w-3.5 text-[var(--ok)]" />
                      Drive ＋ Sheets
                    </span>
                    <span className="rounded-full bg-[var(--ok-soft)] px-2 py-0.5 text-[10px] font-semibold text-[var(--ok)]">
                      {currentUser.authStatus}
                    </span>
                  </div>
                  <div className="mt-1.5 text-[11px] text-[var(--text-muted)]">
                    全圖庫已核對{' '}
                    <span className="ui-mono font-semibold text-[var(--text-primary)]">
                      {currentUser.totalPhotos}
                    </span>{' '}
                    張原圖
                  </div>
                </div>

                <button
                  onClick={onOpenAccountModal}
                  className="flex w-full items-center justify-between rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2.5 text-left transition hover:border-[var(--border-strong)] hover:bg-[var(--bg-canvas)]"
                >
                  <div className="flex items-center gap-2.5">
                    <div className="flex h-8 w-8 items-center justify-center rounded-full bg-slate-900 text-xs font-bold text-white">
                      {currentUser.avatarInitials}
                    </div>
                    <div>
                      <div className="text-xs font-semibold">{currentUser.displayName}</div>
                      <div className="text-[10px] text-[var(--text-muted)]">切換帳號 / 權限</div>
                    </div>
                  </div>
                  <ChevronDown className="h-4 w-4 text-[var(--text-muted)]" />
                </button>
              </div>
            </aside>
          )}

          {/* Tablet / Mobile Top Bar */}
          {!isDesktop && (
            <header className="sticky top-0 z-30 bento-glass border-b border-[var(--border-subtle)] px-4 py-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2.5">
                  <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-[var(--accent)] text-white">
                    <Sparkles className="h-4 w-4" />
                  </div>
                  <div>
                    <div className="text-sm font-bold leading-tight">Outfit</div>
                    <div className="flex items-center gap-1 text-[10px] text-[var(--ok)]">
                      <CheckCircle2 className="h-3 w-3" />
                      <span className="ui-mono">{currentUser.totalPhotos} 張原圖同步</span>
                    </div>
                  </div>
                </div>

                {/* Tablet compact inline nav */}
                {device === 'tablet' && (
                  <nav className="flex items-center gap-1 rounded-full bg-[var(--bg-subtle)] p-1">
                    {NAV_ITEMS.map(({ id, shortLabel }) => {
                      const active = activePage === id;
                      return (
                        <button
                          key={id}
                          onClick={() => onNavigate(id)}
                          className={`rounded-full px-3 py-1 text-xs font-medium transition ${
                            active
                              ? 'bg-white text-[var(--accent)] shadow-sm'
                              : 'text-[var(--text-secondary)]'
                          }`}
                        >
                          {shortLabel}
                        </button>
                      );
                    })}
                  </nav>
                )}

                <button
                  onClick={onOpenAccountModal}
                  className="flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-white px-2.5 py-1 text-xs font-medium shadow-xs"
                >
                  <span className="flex h-5 w-5 items-center justify-center rounded-full bg-slate-900 text-[10px] font-bold text-white">
                    {currentUser.avatarInitials}
                  </span>
                  <span>{currentUser.displayName.split('（')[0]}</span>
                  <ChevronDown className="h-3 w-3 text-[var(--text-muted)]" />
                </button>
              </div>
            </header>
          )}

          {/* Main Area */}
          <main
            className={`min-w-0 flex-1 ${
              isDesktop ? 'pb-10' : isMobile ? 'px-3.5 pt-4 pb-24' : 'px-5 pt-5 pb-10'
            }`}
          >
            {children}
          </main>
        </div>

        {/* Mobile Floating Pill Bottom Dock */}
        {isMobile && (
          <div className="sticky bottom-3 z-30 mx-3 mb-2">
            <nav className="bento-glass grid grid-cols-5 rounded-full border border-[var(--border-subtle)] p-1.5 shadow-[var(--shadow-float)]">
              {NAV_ITEMS.map(({ id, shortLabel, Icon }) => {
                const active = activePage === id;
                return (
                  <button
                    key={id}
                    onClick={() => onNavigate(id)}
                    className={`relative flex flex-col items-center gap-0.5 rounded-full py-1.5 text-[10px] font-medium transition ${
                      active
                        ? 'bg-[var(--accent)] text-white shadow-sm'
                        : 'text-[var(--text-secondary)]'
                    }`}
                  >
                    <Icon className="h-4 w-4" />
                    <span>{shortLabel}</span>
                    {id === 'workbench' && selectedCount > 0 && !active && (
                      <span className="absolute top-0.5 right-2 h-2 w-2 rounded-full bg-[var(--accent)]" />
                    )}
                  </button>
                );
              })}
            </nav>
          </div>
        )}
      </div>
    );
  }

  /* =========================================================
     STYLE 3: NOCTURNE SHOWROOM — Luxury Obsidian Command Header
     ========================================================= */
  return (
    <div className="min-h-full ui-canvas flex flex-col">
      {/* Dark Frosted Command Header */}
      <header className="sticky top-0 z-30 nocturne-glass border-b border-[var(--border-subtle)]">
        <div
          className={`mx-auto flex max-w-[1440px] items-center justify-between gap-3 ${
            isMobile ? 'px-4 py-3' : 'px-7 py-3.5'
          }`}
        >
          {/* Brand */}
          <button
            onClick={() => onNavigate('workbench')}
            className="flex items-center gap-3 text-left"
          >
            <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-[var(--border-strong)] bg-[var(--accent-soft)] text-[var(--accent)]">
              <Sparkles className="h-4 w-4" />
            </div>
            <div>
              <div className="ui-display flex items-center gap-2 text-sm font-semibold tracking-[0.16em] uppercase">
                <span>OUTFIT</span>
                <span className="ui-mono rounded bg-white/8 px-1.5 py-0.5 text-[9px] font-normal tracking-normal text-[var(--accent)]">
                  SHOWROOM
                </span>
              </div>
              {!isMobile && (
                <div className="ui-mono text-[10px] text-[var(--text-muted)]">
                  DRIVE+SHEETS · {currentUser.totalPhotos}/{currentUser.totalPhotos} VERIFIED
                </div>
              )}
            </div>
          </button>

          {/* Desktop/Tablet Translucent Capsule Nav */}
          {!isMobile && (
            <nav className="flex items-center gap-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1">
              {NAV_ITEMS.map(({ id, label, Icon }) => {
                const active = activePage === id;
                return (
                  <button
                    key={id}
                    onClick={() => onNavigate(id)}
                    className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                      active
                        ? 'bg-[var(--accent)] text-[var(--accent-contrast)] font-semibold shadow-sm'
                        : 'text-[var(--text-secondary)] hover:bg-white/6 hover:text-[var(--text-primary)]'
                    }`}
                  >
                    <Icon className="h-3.5 w-3.5" />
                    <span>{label}</span>
                    {id === 'workbench' && selectedCount > 0 && (
                      <span
                        className={`ui-mono ml-0.5 rounded px-1.5 py-0.2 text-[10px] ${
                          active
                            ? 'bg-black/20 text-[var(--accent-contrast)]'
                            : 'bg-[var(--accent-soft)] text-[var(--accent)]'
                        }`}
                      >
                        {selectedCount}
                      </span>
                    )}
                  </button>
                );
              })}
            </nav>
          )}

          {/* Right: Account Switcher */}
          <button
            onClick={onOpenAccountModal}
            className="flex items-center gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs transition hover:border-[var(--border-strong)]"
          >
            <UserCheck className="h-3.5 w-3.5 text-[var(--ok)]" />
            <span className="font-medium text-[var(--text-primary)]">
              {currentUser.displayName.split('（')[0]}
            </span>
            <ChevronDown className="h-3.5 w-3.5 text-[var(--text-muted)]" />
          </button>
        </div>
      </header>

      {/* Main Content */}
      <main
        className={`mx-auto w-full max-w-[1440px] flex-1 ${
          isMobile ? 'px-3.5 pt-4 pb-24' : 'px-7 pt-6 pb-14'
        }`}
      >
        {children}
      </main>

      {/* Mobile Dark Glass Dock */}
      {isMobile && (
        <nav className="sticky bottom-0 z-30 nocturne-glass border-t border-[var(--border-subtle)] px-2 py-2">
          <div className="grid grid-cols-5 gap-1">
            {NAV_ITEMS.map(({ id, shortLabel, Icon }) => {
              const active = activePage === id;
              return (
                <button
                  key={id}
                  onClick={() => onNavigate(id)}
                  className={`flex flex-col items-center gap-1 rounded-lg py-1.5 text-[10px] font-medium transition ${
                    active
                      ? 'bg-[var(--accent-soft)] text-[var(--accent)] ring-1 ring-[var(--border-strong)]'
                      : 'text-[var(--text-muted)]'
                  }`}
                >
                  <Icon className="h-4 w-4" />
                  <span>{shortLabel}</span>
                </button>
              );
            })}
          </div>
        </nav>
      )}
    </div>
  );
};
