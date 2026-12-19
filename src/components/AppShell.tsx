import React from 'react';
import {
  BookOpen,
  Camera,
  ChevronDown,
  ClipboardList,
  LayoutGrid,
  Shirt,
  Sparkles,
} from 'lucide-react';
import { NavPage, UserProfile } from '../types';
import type { SaveStatus } from '../state/useAppData';
import type { CloudState } from '../cloud/useCloudSync';

export type DeviceTier = 'mobile' | 'tablet' | 'desktop';

interface AppShellProps {
  device: DeviceTier;
  activePage: NavPage;
  onNavigate: (page: NavPage) => void;
  currentUser: UserProfile;
  photoCount: number;
  saveStatus: SaveStatus;
  cloud: CloudState;
  photoSyncEnabled: boolean;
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
  { id: 'notes', index: '06', label: '筆記', shortLabel: '筆記', Icon: ClipboardList },
];

const CLOUD_LABEL = { guest: '訪客 · 存於本機', local: '已存於本機', idle: '已同步雲端', syncing: '同步中', pending: '待同步', login: '', error: '', loss: '' };

export const AppShell: React.FC<AppShellProps> = ({
  device,
  activePage,
  onNavigate,
  currentUser,
  photoCount,
  saveStatus,
  cloud,
  photoSyncEnabled,
  selectedCount,
  onOpenAccountModal,
  children,
}) => {
  const isMobile = device === 'mobile';
  const isDesktop = device === 'desktop';

  // 需要使用者注意的狀態，手機版也要看得到。
  const warn =
    saveStatus === 'failed'
      ? '儲存失敗'
      : cloud.kind === 'login'
        ? '請重新登入'
        : cloud.kind === 'error'
          ? '未同步'
          : cloud.kind === 'loss'
            ? '同步暫停'
            : cloud.kind === 'idle' && cloud.note
              ? '照片待處理'
              : '';

  /** 這台有東西還沒確定上雲端。 */
  const unsynced = cloud.kind === 'syncing' || cloud.kind === 'pending';

  return (
    <div className="min-h-screen ui-canvas flex flex-col">
      {/* Editorial Atelier Top Masthead */}
      <header className="safe-top-inset sticky top-0 z-30 atelier-glass border-b border-[var(--border-subtle)]">
        <div
          className={`mx-auto flex w-full max-w-[1920px] items-center justify-between gap-3 ${
            isMobile ? 'safe-px-3 py-2.5' : 'safe-px-4 py-2.5'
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
          {isDesktop && (
            <nav aria-label="主導覽" className="flex items-center gap-3 xl:gap-6">
              {NAV_ITEMS.map((item) => {
                const active = activePage === item.id;
                return (
                  <button
                    key={item.id}
                    onClick={() => onNavigate(item.id)}
                    aria-current={active ? 'page' : undefined}
                    className={`group relative flex items-baseline gap-1.5 whitespace-nowrap py-1 text-sm transition ${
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
            {(isDesktop || warn || cloud.kind !== 'guest') && (
              <div
                className={`flex items-center gap-1.5 text-[11px] ${
                  warn
                    ? 'font-semibold text-[var(--warn)]'
                    : !isDesktop
                    ? 'text-[var(--text-muted)]'
                    : 'hidden border-r border-[var(--border-subtle)] pr-3 text-[var(--text-muted)] xl:flex'
                }`}
                title={
                  cloud.kind === 'idle' && cloud.note
                    ? cloud.note
                    : cloud.kind === 'guest' || cloud.kind === 'local'
                      ? '資料只存在這台裝置的瀏覽器'
                      : photoSyncEnabled
                        ? '紀錄同步到 Google Sheets，照片同步到 Outfit 工作區'
                        : '紀錄同步到 Google Sheets'
                }
              >
                <span
                  className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                    warn || unsynced ? 'bg-[var(--warn)]' : 'bg-[var(--ok)]'
                  }`}
                />
                <span role="status" className="leading-tight">
                  {warn || (cloud.kind === 'syncing' && cloud.uploading
                    ? <>{cloud.text}<span className="block text-[10px]">請先別關閉</span></>
                    : saveStatus === 'saving' && cloud.kind !== 'syncing' ? '儲存中'
                    : !isDesktop && cloud.kind === 'idle' ? '已同步'
                    : CLOUD_LABEL[cloud.kind])}
                </span>
                {!warn && isDesktop && (
                  <span className="ui-mono text-[var(--text-secondary)]">{photoCount} 張照片</span>
                )}
              </div>
            )}
            <button
              onClick={onOpenAccountModal}
              aria-label={'切換使用者，目前為 ' + currentUser.displayName}
              aria-haspopup="dialog"
              className="flex items-center gap-2 border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs transition hover:border-[var(--border-strong)]"
            >
              <span className="ui-display flex h-5 w-5 items-center justify-center bg-[var(--text-primary)] text-[11px] font-semibold text-[var(--bg-canvas)]">
                {currentUser.avatarInitials}
              </span>
              <span className="min-w-0 text-left">
                <span className="block text-[10px] text-[var(--text-secondary)]">切換使用者</span>
                <span className="block max-w-[118px] truncate font-semibold">{currentUser.displayName}</span>
              </span>
              <ChevronDown className="h-3.5 w-3.5 text-[var(--text-muted)]" />
            </button>
          </div>
        </div>
      </header>

      {/* Main Content — Wide editorial frame with minimal side gutters */}
      <main
        className={`mx-auto w-full max-w-[1920px] flex-1 ${
          isMobile ? 'safe-px-3 pt-3 pb-24' : isDesktop ? 'safe-px-4 pt-3.5 pb-6' : 'safe-px-4 pt-3.5 pb-24'
        }`}
      >
        {children}
      </main>

      {/* Mobile Bottom Editorial Bar */}
      {!isDesktop && (
        <nav aria-label="主導覽" className="safe-px-nav fixed bottom-0 inset-x-0 z-30 atelier-glass border-t border-[var(--border-subtle)] py-2 pb-[calc(0.5rem+env(safe-area-inset-bottom))]">
          <div className="grid grid-cols-6 gap-1">
            {NAV_ITEMS.map(({ id, shortLabel, Icon }) => {
              const active = activePage === id;
              return (
                <button
                  key={id}
                  onClick={() => onNavigate(id)}
                  aria-current={active ? 'page' : undefined}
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
