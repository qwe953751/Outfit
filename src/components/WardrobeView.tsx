import React, { useMemo, useState } from 'react';
import {
  ArrowRight,
  Camera,
  Check,
  Layers,
  Lock,
  Plus,
  Search,
  Sparkles,
  Tag,
  X,
} from 'lucide-react';
import {
  CategoryType,
  SelectedConstraint,
  SelectionRole,
  WardrobeItem,
  WearStatus,
} from '../types';
import { DeviceTier } from './AppShell';
import { assetUrl, mainPhoto } from '../utils/assets';
import { filterWardrobeItems, wardrobeFilterOptions } from '../state/workspace';

interface WardrobeViewProps {
  device: DeviceTier;
  items: WardrobeItem[];
  showDemoNotice: boolean;
  onClearDemo: () => void;
  selectedConstraints: SelectedConstraint[];
  onSetConstraint: (itemId: string, role: SelectionRole | null) => void;
  onOpenItem: (item: WardrobeItem) => void;
  onGoWorkbench: () => void;
  onGoIntake: (tab: 'upload' | 'match') => void;
}

const CATEGORIES: CategoryType[] = ['外套', '上衣', '褲裙', '洋裝', '鞋', '包', '配件'];
const STATUS_FILTERS: ('全部' | WearStatus)[] = ['全部', '可穿', '清洗中', '收納中', '已封存'];

const ROLE_META: Record<SelectionRole, { label: string; desc: string }> = {
  must: { label: '必穿', desc: '鎖定必用' },
  candidate: { label: '候選擇一', desc: '幫我挑一件' },
  layer: { label: '多件疊穿', desc: '同時搭配' },
};

export const WardrobeView: React.FC<WardrobeViewProps> = ({
  device,
  items,
  showDemoNotice,
  onClearDemo,
  selectedConstraints,
  onSetConstraint,
  onOpenItem,
  onGoWorkbench,
  onGoIntake,
}) => {
  const [selectedCategories, setSelectedCategories] = useState<CategoryType[]>([]);
  const [statusFilter, setStatusFilter] = useState<'全部' | WearStatus>('全部');
  const [query, setQuery] = useState('');
  const [color, setColor] = useState('');
  const [fit, setFit] = useState('');
  const [brand, setBrand] = useState('');
  const [collaboration, setCollaboration] = useState('');
  const [activeSelectionMode, setActiveSelectionMode] = useState<SelectionRole>('must');

  const isMobile = device === 'mobile';
  const isTablet = device === 'tablet';

  const toggleCategory = (cat: CategoryType) => {
    setSelectedCategories((prev) =>
      prev.includes(cat) ? prev.filter((c) => c !== cat) : [...prev, cat]
    );
  };

  const facetOptions = useMemo(
    () => ({
      color: wardrobeFilterOptions(items, 'color'),
      fit: wardrobeFilterOptions(items, 'fit'),
      brand: wardrobeFilterOptions(items, 'brand'),
      collaboration: wardrobeFilterOptions(items, 'collaboration'),
    }),
    [items]
  );

  const activeColor = color && facetOptions.color.includes(color) ? color : '';
  const activeFit = fit && facetOptions.fit.includes(fit) ? fit : '';
  const activeBrand = brand && facetOptions.brand.includes(brand) ? brand : '';
  const activeCollaboration =
    collaboration && facetOptions.collaboration.includes(collaboration) ? collaboration : '';

  const filteredItems = useMemo(
    () =>
      filterWardrobeItems(items, {
        categories: selectedCategories,
        status: statusFilter,
        query,
        color: activeColor,
        fit: activeFit,
        brand: activeBrand,
        collaboration: activeCollaboration,
      }),
    [items, selectedCategories, statusFilter, query, activeColor, activeFit, activeBrand, activeCollaboration]
  );

  const constraintMap = useMemo(() => {
    const map = new Map<string, SelectionRole>();
    selectedConstraints.forEach((c) => map.set(c.itemId, c.role));
    return map;
  }, [selectedConstraints]);

  const gridClass = isMobile
    ? 'grid-cols-2 gap-3'
    : isTablet
      ? 'grid-cols-3 gap-4'
      : 'grid-cols-4 xl:grid-cols-5 gap-5';

  return (
    <div className="space-y-5">
      {/* Header Row */}
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[var(--border-subtle)] pb-4">
        <div>
          <div className="ui-mono mb-1 text-[10px] tracking-[0.2em] uppercase text-[var(--text-muted)]">
            PRIVATE ARCHIVE
          </div>
          <h1
            className={`ui-display font-semibold tracking-tight ${
              isMobile ? 'text-2xl' : 'text-3xl lg:text-4xl'
            }`}
          >
            我的私人衣櫃
          </h1>
          <p className="mt-1 text-xs text-[var(--text-secondary)]">
            挑今天想穿的衣服，設成必穿、候選擇一或疊穿；類別可以多選。
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={() => onGoIntake('match')}
            className="ui-pill flex items-center gap-1.5 border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-2 text-xs font-medium text-[var(--text-primary)] transition hover:border-[var(--border-strong)]"
          >
            <Camera className="h-3.5 w-3.5 text-[var(--accent)]" />
            <span>拍照找衣服</span>
          </button>
          <button
            onClick={() => onGoIntake('upload')}
            className="ui-accent-btn flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold transition"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>新增單品</span>
          </button>
        </div>
      </div>

      {showDemoNotice && (
        <div className="flex flex-wrap items-center justify-between gap-2 border border-[var(--warn)]/35 bg-[var(--warn-soft)] px-3.5 py-2.5 text-xs">
          <span>目前衣櫃裡有示範單品，可以先試用；準備好就清空，換成你自己的。</span>
          <button
            onClick={onClearDemo}
            className="ui-pill bg-[var(--warn)] px-3 py-1.5 text-[11px] font-semibold text-white"
          >
            清空示範資料
          </button>
        </div>
      )}

      {/* Filter & Multi-Select Rule Panel */}
      <div className="ui-surface p-3.5 sm:p-4 space-y-3.5">
        {/* Search + Status Row */}
        <div className={`flex ${isMobile ? 'flex-col' : 'items-center justify-between'} gap-3`}>
          <div className="relative flex-1 max-w-md">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--text-muted)]" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜尋品名、顏色、品牌、聯名或編號（如 ITM-0001）..."
              className="ui-pill w-full border border-[var(--border-subtle)] bg-[var(--bg-canvas)] py-2 pl-9 pr-8 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery('')}
                aria-label="清除搜尋"
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          {/* Wear status pills */}
          <div className="flex items-center gap-1 overflow-x-auto no-scrollbar">
            {STATUS_FILTERS.map((st) => {
              const active = statusFilter === st;
              return (
                <button
                  key={st}
                  onClick={() => setStatusFilter(st)}
                  className={`ui-pill shrink-0 px-2.5 py-1 text-[11px] font-medium transition ${
                    active
                      ? 'bg-[var(--text-primary)] text-[var(--bg-canvas)]'
                      : 'text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]'
                  }`}
                >
                  {st}
                </button>
              );
            })}
          </div>
        </div>

        {/* Facet Dropdown Filters */}
        <div className="flex flex-wrap gap-2">
          {([
            { key: 'color', label: '顏色', value: activeColor, set: setColor },
            { key: 'fit', label: '版型', value: activeFit, set: setFit },
            { key: 'brand', label: '品牌', value: activeBrand, set: setBrand },
            { key: 'collaboration', label: '聯名', value: activeCollaboration, set: setCollaboration },
          ] as const).map(({ key, label, value, set }) => (
            <select
              key={key}
              aria-label={label + '篩選'}
              value={value}
              onChange={(e) => set(e.target.value)}
              className="ui-pill max-w-full border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-1.5 text-xs"
            >
              <option value="">所有{label}</option>
              {facetOptions[key].map((v) => (
                <option key={v} value={v}>
                  {v}
                </option>
              ))}
            </select>
          ))}
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border-subtle)] pt-3">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="mr-1 text-[11px] font-medium text-[var(--text-muted)]">
              類別多選：
            </span>
            <button
              onClick={() => setSelectedCategories([])}
              className={`ui-pill px-2.5 py-1 text-xs font-medium transition ${
                selectedCategories.length === 0
                  ? 'ui-accent-btn'
                  : 'border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:border-[var(--border-strong)]'
              }`}
            >
              全部 ({items.length})
            </button>
            {CATEGORIES.map((cat) => {
              const count = items.filter((i) => i.category === cat).length;
              const active = selectedCategories.includes(cat);
              return (
                <button
                  key={cat}
                  onClick={() => toggleCategory(cat)}
                  className={`ui-pill flex items-center gap-1 px-2.5 py-1 text-xs font-medium transition ${
                    active
                      ? 'ui-accent-btn'
                      : 'border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:border-[var(--border-strong)]'
                  }`}
                >
                  {active && <Check className="h-3 w-3" />}
                  <span>{cat}</span>
                  <span className="ui-mono text-[10px] opacity-70">{count}</span>
                </button>
              );
            })}
            {selectedCategories.length > 1 && (
              <span className="ml-1 text-[11px] text-[var(--accent)]">
                · 正同時檢視 {selectedCategories.join(' ＋ ')}
              </span>
            )}
          </div>

          {/* Click-to-select Role Mode (R05) */}
          <div className="flex items-center gap-1.5">
            <span className="text-[11px] text-[var(--text-muted)]">點選加入角色：</span>
            <div className="ui-pill flex items-center gap-0.5 bg-[var(--bg-subtle)] p-0.5">
              {(['must', 'candidate', 'layer'] as SelectionRole[]).map((role) => {
                const active = activeSelectionMode === role;
                return (
                  <button
                    key={role}
                    onClick={() => setActiveSelectionMode(role)}
                    className={`ui-pill px-2.5 py-1 text-[11px] font-medium transition ${
                      active
                        ? 'bg-[var(--bg-surface)] text-[var(--accent)] shadow-xs'
                        : 'text-[var(--text-secondary)]'
                    }`}
                  >
                    {ROLE_META[role].label}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </div>

      {/* Selected Today's Styling Tray */}
      {selectedConstraints.length > 0 && (
        <div className="ui-surface flex flex-wrap items-center justify-between gap-3 border-[var(--accent)]/35 bg-[var(--accent-soft)]/45 p-3.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="flex items-center gap-1.5 text-xs font-semibold text-[var(--accent)]">
              <Sparkles className="h-3.5 w-3.5" />
              今日搭配條件（{selectedConstraints.length} 件）
            </span>
            {selectedConstraints.map((c) => {
              const item = items.find((i) => i.itemId === c.itemId);
              if (!item) return null;
              return (
                <div
                  key={c.itemId}
                  className="ui-pill flex items-center gap-1.5 border border-[var(--border-subtle)] bg-[var(--bg-surface)] py-1 pl-1.5 pr-2 text-xs"
                >
                  <img
                    src={assetUrl(mainPhoto(item)?.url)}
                    alt={item.name}
                    className="h-5 w-5 rounded object-cover ui-plinth"
                  />
                  <span className="max-w-[120px] truncate font-medium">{item.name}</span>
                  <span className="ui-accent-soft px-1.5 py-0.5 text-[10px] font-semibold">
                    {ROLE_META[c.role].label}
                  </span>
                  <button
                    onClick={() => onSetConstraint(c.itemId, null)}
                    className="text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                    aria-label="移除"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
              );
            })}
          </div>
          <button
            onClick={onGoWorkbench}
            className="ui-accent-btn flex items-center gap-1.5 px-4 py-2 text-xs font-semibold"
          >
            <span>帶入今日搭配工作台</span>
            <ArrowRight className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Product Grid — Distinct Card Anatomy per Style */}
      <div className={`grid ${gridClass}`}>
        {filteredItems.map((item, idx) => {
          const role = constraintMap.get(item.itemId) || null;
          const isUnavailable = item.wearStatus !== '可穿';

          const handleToggleSelect = (e: React.MouseEvent) => {
            e.stopPropagation();
            if (isUnavailable) return;
            if (role === activeSelectionMode) {
              onSetConstraint(item.itemId, null);
            } else {
              onSetConstraint(item.itemId, activeSelectionMode);
            }
          };

          return (
            <article
              key={item.itemId}
              onClick={() => onOpenItem(item)}
              className={`group ui-surface relative flex cursor-pointer flex-col overflow-hidden transition duration-200 ${
                role
                  ? 'ring-2 ring-[var(--accent)]'
                  : 'hover:-translate-y-0.5 hover:border-[var(--border-strong)]'
              } ${isUnavailable ? 'opacity-70' : ''}`}
            >
              {/* Image Plinth */}
              <div className="relative aspect-[3/4] w-full overflow-hidden ui-plinth">
                <img
                  src={assetUrl(mainPhoto(item)?.url)}
                  alt={item.name}
                  loading="lazy"
                  className="h-full w-full object-cover transition duration-500 group-hover:scale-[1.03]"
                />

                {/* Top-Left Badge */}
                <div className="absolute left-2.5 top-2.5 flex flex-wrap gap-1">
                  <span className="bg-[var(--bg-canvas)]/90 px-2 py-0.5 ui-mono text-[10px] tracking-wider text-[var(--text-primary)] backdrop-blur-xs">
                    NO.{String(idx + 1).padStart(2, '0')}
                  </span>
                  {isUnavailable && (
                    <span className="ui-pill bg-amber-600/90 px-2 py-0.5 text-[10px] font-semibold text-white">
                      {item.wearStatus}
                    </span>
                  )}
                </div>

                {/* Top-Right Selection Action */}
                {!isUnavailable && (
                  <button
                    onClick={handleToggleSelect}
                    className={`ui-pill absolute right-2.5 top-2.5 flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold shadow-sm transition ${
                      role
                        ? 'ui-accent-btn'
                        : 'bg-white/92 text-neutral-900 backdrop-blur-xs hover:bg-white'
                    }`}
                  >
                    {role === 'must' ? (
                      <Lock className="h-3 w-3" />
                    ) : role === 'layer' ? (
                      <Layers className="h-3 w-3" />
                    ) : role === 'candidate' ? (
                      <Tag className="h-3 w-3" />
                    ) : (
                      <Plus className="h-3 w-3" />
                    )}
                    <span>{role ? ROLE_META[role].label : ROLE_META[activeSelectionMode].label}</span>
                  </button>
                )}

                {/* Bottom Subtle Photo Count */}
                {item.photos.length > 1 && (
                  <span className="ui-pill absolute bottom-2 right-2 bg-black/55 px-1.5 py-0.5 ui-mono text-[10px] text-white backdrop-blur-xs">
                    {item.photos.length} 張照片
                  </span>
                )}
              </div>

              {/* Card Body */}
              <div className="flex flex-1 flex-col justify-between p-3 sm:p-3.5">
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="ui-mono text-[10px] text-[var(--text-muted)]">
                      {[item.itemId, [item.brand, item.collaboration].filter(Boolean).join(' × ')].filter(Boolean).join(' · ')}
                    </span>
                    <span
                      className="h-2.5 w-2.5 shrink-0 rounded-full ring-1 ring-black/15"
                      style={{ backgroundColor: item.colorHex }}
                      title={item.color}
                    />
                  </div>
                  <h3 className="ui-display mt-1 line-clamp-2 text-[15px] font-semibold leading-snug">
                    {item.name}
                  </h3>
                </div>

                <div className="mt-2.5 flex items-center justify-between border-t border-[var(--border-subtle)] pt-2 text-[11px] text-[var(--text-muted)]">
                  <span>
                    {[item.color, item.fit].filter(Boolean).join(' · ')}
                  </span>
                  <span className="ui-mono">穿 {item.wearCount} 次</span>
                </div>
              </div>
            </article>
          );
        })}
      </div>

      {filteredItems.length === 0 && (
        <div className="ui-surface p-10 text-center text-sm text-[var(--text-muted)]">
          {items.length === 0
            ? '衣櫃還是空的，按右上角「新增單品」上傳第一件。'
            : '找不到符合篩選條件的單品，請調整類別或搜尋關鍵字。'}
        </div>
      )}
    </div>
  );
};
