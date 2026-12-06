import React, { useMemo, useState } from 'react';
import {
  AlertCircle,
  Bookmark,
  Check,
  CheckCircle2,
  ExternalLink,
  History,
  Image as ImageIcon,
  Layers,
  Lock,
  MessageSquare,
  Send,
  ShieldCheck,
  Sparkles,
  Tag,
  Thermometer,
  ThumbsDown,
  ThumbsUp,
  TrendingUp,
  Wand2,
  X,
} from 'lucide-react';
import {
  ChatMessage,
  InspirationItem,
  OutfitProposal,
  OutfitSlot,
  PreferenceRule,
  SelectedConstraint,
  StyleId,
  UserProfile,
  WardrobeItem,
} from '../types';
import { DeviceTier } from './AppShell';

interface WorkbenchViewProps {
  styleId: StyleId;
  device: DeviceTier;
  currentUser: UserProfile;
  items: WardrobeItem[];
  constraints: SelectedConstraint[];
  onRemoveConstraint: (itemId: string) => void;
  attachedInspiration: InspirationItem | null;
  onClearInspiration: () => void;
  preferences: PreferenceRule[];
  proposals: OutfitProposal[];
  selectedProposalId: string;
  onSelectProposal: (proposalId: string) => void;
  onSwitchProposalVersion: (proposalId: string, version: number) => void;
  messages: ChatMessage[];
  onSendPrompt: (prompt: string, opts: { occasion: string; temp: number; wantTrends: boolean }) => void;
  onOpenItem: (item: WardrobeItem) => void;
  onOpenUnownedModal: (proposalId: string, slotIndex: number, slot: OutfitSlot) => void;
  onSaveProposal: (proposal: OutfitProposal) => void;
  onRateProposal: (proposalId: string, sentiment: 'like' | 'dislike', reasons: string[]) => void;
  onOpenPrefConfirm: (suggestedRule: string, suggestedOccasion: string) => void;
  onGoWardrobe: () => void;
  onGoInspirations: () => void;
}

const OCCASION_PRESETS = ['休閒聚餐', '週末咖啡', '商務會議', '雨天通勤', '戶外久走', '展覽約會'];
const FEEDBACK_REASONS = ['配色協調', '比例修長', '久走舒適', '太正式', '鞋不便走', '怕太熱'];

export const WorkbenchView: React.FC<WorkbenchViewProps> = ({
  styleId,
  device,
  currentUser,
  items,
  constraints,
  onRemoveConstraint,
  attachedInspiration,
  onClearInspiration,
  preferences,
  proposals,
  selectedProposalId,
  onSelectProposal,
  onSwitchProposalVersion,
  messages,
  onSendPrompt,
  onOpenItem,
  onOpenUnownedModal,
  onSaveProposal,
  onRateProposal,
  onOpenPrefConfirm,
  onGoWardrobe,
  onGoInspirations,
}) => {
  const [occasion, setOccasion] = useState('休閒聚餐');
  const [temp, setTemp] = useState(21);
  const [wantTrends, setWantTrends] = useState(true);
  const [promptInput, setPromptInput] = useState('');
  const [mobileGroupTab, setMobileGroupTab] = useState<'all' | 'ai_best' | 'my_wardrobe'>('all');
  const [savedNoticeId, setSavedNoticeId] = useState<string | null>(null);
  const [expandedFeedbackId, setExpandedFeedbackId] = useState<string | null>(null);
  const [showLowClosetDemo, setShowLowClosetDemo] = useState(false);

  const isMobile = device === 'mobile';
  const isDesktop = device === 'desktop';

  const itemMap = useMemo(() => {
    const map = new Map<string, WardrobeItem>();
    items.forEach((i) => map.set(i.itemId, i));
    return map;
  }, [items]);

  const aiProposals = useMemo(
    () => proposals.filter((p) => p.group === 'ai_best'),
    [proposals]
  );
  const closetProposals = useMemo(() => {
    const list = proposals.filter((p) => p.group === 'my_wardrobe');
    return showLowClosetDemo ? list.slice(0, 2) : list;
  }, [proposals, showLowClosetDemo]);

  const selectedProposal = proposals.find((p) => p.proposalId === selectedProposalId) || proposals[0];
  const activePrefs = preferences.filter((p) => p.enabled);

  const handleSubmitPrompt = (text?: string) => {
    const finalText = (text ?? promptInput).trim();
    if (!finalText) return;
    onSendPrompt(finalText, { occasion, temp, wantTrends });
    if (!text) setPromptInput('');
  };

  const handleSaveClick = (p: OutfitProposal) => {
    onSaveProposal(p);
    setSavedNoticeId(p.proposalId);
    setTimeout(() => setSavedNoticeId((cur) => (cur === p.proposalId ? null : cur)), 2400);
  };

  const renderProposalCard = (proposal: OutfitProposal) => {
    const activeVer =
      proposal.versions.find((v) => v.version === proposal.currentVersion) ||
      proposal.versions[proposal.versions.length - 1];
    const isSelected = proposal.proposalId === selectedProposalId;
    const isAi = proposal.group === 'ai_best';
    const hasPendingUnowned = activeVer.slots.some((s) => s.status === 'unowned_pending');
    const isJustSaved = savedNoticeId === proposal.proposalId;

    return (
      <div
        key={proposal.proposalId}
        onClick={() => onSelectProposal(proposal.proposalId)}
        className={`ui-surface relative cursor-pointer transition duration-200 ${
          isMobile ? 'p-3.5' : 'p-4'
        } ${
          isSelected
            ? styleId === 'nocturne'
              ? 'ring-1 ring-[var(--accent)] nocturne-glow'
              : 'ring-2 ring-[var(--accent)]'
            : 'hover:border-[var(--border-strong)]'
        }`}
      >
        {/* Top Row: Code + Version Switcher + Selection State */}
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <span
                className={`ui-pill ui-mono px-2 py-0.5 text-[10px] font-semibold ${
                  isAi ? 'ui-accent-soft' : 'ui-ok-soft'
                }`}
              >
                {proposal.code}
              </span>
              <span className="text-[11px] font-medium text-[var(--text-muted)]">
                {proposal.vibeTag}
              </span>
              {proposal.versions.length > 1 && (
                <div
                  className="ui-pill inline-flex items-center gap-0.5 border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-0.5"
                  onClick={(e) => e.stopPropagation()}
                >
                  {proposal.versions.map((ver) => (
                    <button
                      key={ver.version}
                      onClick={() => onSwitchProposalVersion(proposal.proposalId, ver.version)}
                      className={`ui-pill ui-mono px-1.5 py-0.5 text-[10px] font-semibold transition ${
                        proposal.currentVersion === ver.version
                          ? 'bg-[var(--accent)] text-[var(--accent-contrast)]'
                          : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      v{ver.version}
                    </button>
                  ))}
                </div>
              )}
            </div>
            <h3
              className={`font-semibold leading-snug ${
                styleId === 'atelier' ? 'ui-display text-lg' : 'text-sm sm:text-base'
              }`}
            >
              {proposal.title}
            </h3>
          </div>

          <div className="flex items-center gap-1.5">
            {isSelected && (
              <span className="ui-pill ui-accent-btn px-2 py-0.5 text-[10px] font-semibold">
                續聊鎖定中
              </span>
            )}
          </div>
        </div>

        {/* Version diff badge */}
        {activeVer.changeNote && (
          <div className="mt-2 flex items-center gap-1.5 rounded-md bg-[var(--accent-soft)] px-2.5 py-1 text-[11px] font-medium text-[var(--accent)]">
            <History className="h-3 w-3 shrink-0" />
            <span>{activeVer.changeNote}</span>
          </div>
        )}

        {/* Outfit Garment Thumbnails Strip */}
        <div className="mt-3 grid grid-cols-4 gap-2 sm:grid-cols-5">
          {activeVer.slots.map((slot, idx) => {
            const item = slot.itemId ? itemMap.get(slot.itemId) : undefined;
            const isPending = slot.status === 'unowned_pending';
            const isUnlisted = slot.status === 'owned_unlisted';
            const isLocked = slot.itemId && constraints.some((c) => c.itemId === slot.itemId && c.role === 'must');

            return (
              <button
                key={`${slot.slot}-${idx}`}
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  if (isPending || isUnlisted) {
                    onOpenUnownedModal(proposal.proposalId, idx, slot);
                  } else if (item) {
                    onOpenItem(item);
                  }
                }}
                className={`group flex flex-col overflow-hidden text-left transition ${
                  isPending
                    ? 'rounded-lg border border-dashed border-[var(--warn)] bg-[var(--warn-soft)]/50 p-1'
                    : isUnlisted
                      ? 'rounded-lg border border-[var(--ok)]/50 bg-[var(--ok-soft)]/40 p-1'
                      : 'rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-1 hover:border-[var(--border-strong)]'
                }`}
              >
                <div className="relative aspect-[3/4] w-full overflow-hidden rounded ui-plinth">
                  {item?.photos[0]?.url ? (
                    <img
                      src={item.photos[0].url}
                      alt={slot.label}
                      className="h-full w-full object-cover transition group-hover:scale-105"
                    />
                  ) : slot.unownedPreviewUrl ? (
                    <img
                      src={slot.unownedPreviewUrl}
                      alt={slot.label}
                      className="h-full w-full object-cover opacity-85"
                    />
                  ) : (
                    <div className="flex h-full w-full flex-col items-center justify-center p-1 text-center text-[10px] text-[var(--warn)]">
                      <AlertCircle className="mb-1 h-4 w-4" />
                      <span>AI 建議</span>
                    </div>
                  )}

                  {isLocked && (
                    <span
                      className="absolute left-1 top-1 flex h-4 w-4 items-center justify-center rounded-full bg-black/75 text-white"
                      title="已鎖定必穿"
                    >
                      <Lock className="h-2.5 w-2.5" />
                    </span>
                  )}
                  {isPending && (
                    <span className="absolute inset-x-0 bottom-0 bg-[var(--warn)] px-1 py-0.5 text-center text-[9px] font-bold text-white">
                      點我確認
                    </span>
                  )}
                  {isUnlisted && (
                    <span className="absolute inset-x-0 bottom-0 bg-[var(--ok)] px-1 py-0.5 text-center text-[9px] font-bold text-white">
                      暫用已擁有
                    </span>
                  )}
                </div>
                <div className="mt-1 px-0.5">
                  <div className="text-[9px] uppercase text-[var(--text-muted)]">{slot.slot}</div>
                  <div className="truncate text-[10px] font-medium text-[var(--text-primary)]">
                    {slot.label}
                  </div>
                </div>
              </button>
            );
          })}
        </div>

        {/* Styling Reason */}
        <p className="mt-3 text-xs leading-relaxed text-[var(--text-secondary)]">
          {activeVer.reason}
        </p>

        {/* F03A Callout if unowned pending */}
        {hasPendingUnowned && (
          <div
            className="mt-2.5 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--warn)]/35 bg-[var(--warn-soft)] px-2.5 py-2 text-[11px]"
            onClick={(e) => e.stopPropagation()}
          >
            <span className="font-medium text-[var(--warn)]">
              含衣櫃外建議單品：點擊虛線單品卡可選替換、標記「已擁有暫用」或請 AI 改配。
            </span>
            <button
              onClick={() => {
                const idx = activeVer.slots.findIndex((s) => s.status === 'unowned_pending');
                if (idx >= 0) onOpenUnownedModal(proposal.proposalId, idx, activeVer.slots[idx]);
              }}
              className="ui-pill bg-[var(--warn)] px-2.5 py-1 text-[10px] font-semibold text-white"
            >
              立即確認補件
            </button>
          </div>
        )}

        {/* Trend Citation if enabled */}
        {wantTrends && proposal.trendCitation && (
          <div
            className="mt-2.5 flex items-start gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-2 text-[11px]"
            onClick={(e) => e.stopPropagation()}
          >
            <TrendingUp className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="font-semibold text-[var(--text-primary)]">
                  近期潮流查證：{proposal.trendCitation.source}
                </span>
                <span className="ui-mono text-[10px] text-[var(--text-muted)]">
                  {proposal.trendCitation.date}
                </span>
                <ExternalLink className="h-3 w-3 text-[var(--text-muted)]" />
              </div>
              <p className="mt-0.5 text-[var(--text-secondary)]">{proposal.trendCitation.note}</p>
            </div>
          </div>
        )}

        {/* Applied Preferences / Traceability Chips */}
        <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
          {proposal.appliedPreferences.map((pref) => (
            <span
              key={pref}
              className="ui-pill border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-0.5 text-[10px] text-[var(--text-muted)]"
            >
              ✓ {pref}
            </span>
          ))}
        </div>

        {/* Action Row: Quick Refine, Feedback, Preference, Save */}
        <div
          className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-3"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              onClick={() => {
                onSelectProposal(proposal.proposalId);
                handleSubmitPrompt(`針對 ${proposal.code} 只換鞋`);
              }}
              className="ui-pill flex items-center gap-1 border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-primary)] transition hover:border-[var(--accent)] hover:text-[var(--accent)]"
            >
              <Wand2 className="h-3 w-3" />
              <span>只換鞋</span>
            </button>

            <button
              onClick={() => {
                onRateProposal(proposal.proposalId, 'like', ['比例修長']);
                setExpandedFeedbackId(
                  expandedFeedbackId === proposal.proposalId ? null : proposal.proposalId
                );
              }}
              className={`ui-pill flex items-center gap-1 px-2 py-1 text-[11px] transition ${
                proposal.feedback?.sentiment === 'like'
                  ? 'ui-ok-soft font-semibold'
                  : 'text-[var(--text-muted)] hover:bg-[var(--bg-subtle)]'
              }`}
              title="喜歡這版"
            >
              <ThumbsUp className="h-3.5 w-3.5" />
            </button>
            <button
              onClick={() => {
                onRateProposal(proposal.proposalId, 'dislike', ['鞋不便走']);
                setExpandedFeedbackId(proposal.proposalId);
              }}
              className={`ui-pill flex items-center gap-1 px-2 py-1 text-[11px] transition ${
                proposal.feedback?.sentiment === 'dislike'
                  ? 'ui-warn-soft font-semibold'
                  : 'text-[var(--text-muted)] hover:bg-[var(--bg-subtle)]'
              }`}
              title="不適合"
            >
              <ThumbsDown className="h-3.5 w-3.5" />
            </button>

            <button
              onClick={() =>
                onOpenPrefConfirm(
                  proposal.group === 'my_wardrobe'
                    ? '晚餐與散步場合優先「短版外套＋高腰寬褲＋步行鞋」'
                    : '聚餐場合偏好低飽和米灰配色與俐落輪廓',
                  occasion
                )
              }
              className="ui-pill px-2 py-1 text-[11px] text-[var(--text-muted)] transition hover:bg-[var(--bg-subtle)] hover:text-[var(--accent)]"
            >
              記為偏好
            </button>
          </div>

          <button
            onClick={() => handleSaveClick(proposal)}
            className={`ui-pill flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold transition ${
              isJustSaved ? 'ui-ok-soft' : 'ui-accent-btn'
            }`}
          >
            {isJustSaved ? (
              <>
                <Check className="h-3.5 w-3.5" />
                <span>已存入我的搭配</span>
              </>
            ) : (
              <>
                <Bookmark className="h-3.5 w-3.5" />
                <span>儲存這套</span>
              </>
            )}
          </button>
        </div>

        {/* Inline Feedback Reason Selector (F07 / R13) */}
        {expandedFeedbackId === proposal.proposalId && (
          <div
            className="mt-2.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5 text-[11px]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-1.5 flex items-center justify-between text-[var(--text-muted)]">
              <span>補充這次評價原因（連結至 {proposal.code} v{activeVer.version}）：</span>
              <button onClick={() => setExpandedFeedbackId(null)}>
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {FEEDBACK_REASONS.map((r) => {
                const chosen = proposal.feedback?.reasons.includes(r);
                return (
                  <button
                    key={r}
                    onClick={() => {
                      const prev = proposal.feedback?.reasons || [];
                      const next = chosen ? prev.filter((x) => x !== r) : [...prev, r];
                      onRateProposal(
                        proposal.proposalId,
                        proposal.feedback?.sentiment || 'like',
                        next
                      );
                    }}
                    className={`ui-pill px-2 py-0.5 text-[11px] transition ${
                      chosen
                        ? 'ui-accent-btn'
                        : 'border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)]'
                    }`}
                  >
                    {r}
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="space-y-5">
      {/* Page Title & Full-Catalog Status Banner */}
      <div
        className={`flex flex-wrap items-end justify-between gap-3 ${
          styleId === 'atelier' ? 'border-b border-[var(--border-subtle)] pb-4' : ''
        }`}
      >
        <div>
          {styleId === 'atelier' && (
            <div className="ui-mono mb-1 text-[10px] tracking-[0.2em] uppercase text-[var(--text-muted)]">
              F03 DUAL-TRACK STYLING WORKBENCH
            </div>
          )}
          <h1
            className={`ui-display font-semibold tracking-tight ${
              styleId === 'atelier'
                ? isMobile
                  ? 'text-2xl'
                  : 'text-4xl'
                : isMobile
                  ? 'text-xl'
                  : 'text-2xl'
            }`}
          >
            今日搭配工作台
          </h1>
          <p className="mt-1 text-xs text-[var(--text-secondary)]">
            問一次「今天怎麼穿」，同頁直出「AI 最佳 3–5 套」與「依我的衣櫃 3 套」，點選任一套即可續聊微調。
          </p>
        </div>

        {/* Full Catalog Verification Pill (R08) */}
        <div className="ui-surface flex items-center gap-2.5 px-3 py-2 text-xs">
          <ShieldCheck className="h-4 w-4 shrink-0 text-[var(--ok)]" />
          <div>
            <div className="font-semibold text-[var(--text-primary)]">
              全圖讀取已核對：
              <span className="ui-mono text-[var(--ok)]">
                {currentUser.totalPhotos}/{currentUser.totalPhotos}
              </span>
            </div>
            <div className="ui-mono text-[10px] text-[var(--text-muted)]">
              單品 {currentUser.itemPhotos} · 靈感 {currentUser.inspirationPhotos} · 實穿{' '}
              {currentUser.wearPhotos}
            </div>
          </div>
        </div>
      </div>

      {/* Top Styling Conditions Bar (R05 / R06) */}
      <section className="ui-surface p-3.5 sm:p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          {/* Occasion chips */}
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] font-medium text-[var(--text-muted)]">場合：</span>
            {OCCASION_PRESETS.map((occ) => {
              const active = occasion === occ;
              return (
                <button
                  key={occ}
                  onClick={() => setOccasion(occ)}
                  className={`ui-pill px-2.5 py-1 text-xs font-medium transition ${
                    active
                      ? 'ui-accent-btn'
                      : 'border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:border-[var(--border-strong)]'
                  }`}
                >
                  {occ}
                </button>
              );
            })}
          </div>

          {/* Manual Temp + Trend Toggle */}
          <div className="flex flex-wrap items-center gap-2.5">
            <div className="ui-pill flex items-center gap-2 border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-1 text-xs">
              <Thermometer className="h-3.5 w-3.5 text-[var(--accent)]" />
              <span className="ui-mono font-semibold">{temp}°C</span>
              <input
                type="range"
                min={10}
                max={34}
                value={temp}
                onChange={(e) => setTemp(Number(e.target.value))}
                className="w-16 accent-[var(--accent)]"
                aria-label="手動溫度"
              />
            </div>

            <button
              onClick={() => setWantTrends((v) => !v)}
              className={`ui-pill flex items-center gap-1.5 border px-2.5 py-1 text-xs font-medium transition ${
                wantTrends
                  ? 'border-[var(--accent)]/40 bg-[var(--accent-soft)] text-[var(--accent)]'
                  : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-muted)]'
              }`}
            >
              <TrendingUp className="h-3.5 w-3.5" />
              <span>近期潮流查證</span>
            </button>
          </div>
        </div>

        {/* Locked Items + Inspiration + Preferences Row */}
        <div className="flex flex-wrap items-center gap-2 border-t border-[var(--border-subtle)] pt-3">
          {constraints.map((c) => {
            const item = itemMap.get(c.itemId);
            if (!item) return null;
            return (
              <div
                key={c.itemId}
                className="ui-pill flex items-center gap-1.5 border border-[var(--accent)]/30 bg-[var(--accent-soft)]/50 py-1 pl-1.5 pr-2 text-xs"
              >
                <img
                  src={item.photos[0]?.url}
                  alt={item.name}
                  className="h-5 w-5 rounded object-cover ui-plinth"
                />
                <span className="font-medium text-[var(--text-primary)]">{item.name}</span>
                <span className="flex items-center gap-0.5 text-[10px] font-semibold text-[var(--accent)]">
                  {c.role === 'must' ? (
                    <>
                      <Lock className="h-2.5 w-2.5" /> 必穿
                    </>
                  ) : c.role === 'candidate' ? (
                    <>
                      <Tag className="h-2.5 w-2.5" /> 候選
                    </>
                  ) : (
                    <>
                      <Layers className="h-2.5 w-2.5" /> 疊穿
                    </>
                  )}
                </span>
                <button
                  onClick={() => onRemoveConstraint(c.itemId)}
                  className="text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            );
          })}

          <button
            onClick={onGoWardrobe}
            className="ui-pill border border-dashed border-[var(--border-strong)] px-2.5 py-1 text-xs text-[var(--text-secondary)] transition hover:border-[var(--accent)] hover:text-[var(--accent)]"
          >
            ＋ 從衣櫃加必穿／候選
          </button>

          {attachedInspiration ? (
            <div className="ui-pill flex items-center gap-1.5 border border-[var(--ok)]/35 bg-[var(--ok-soft)] py-1 pl-1.5 pr-2 text-xs">
              <img
                src={attachedInspiration.photos[0]?.url}
                alt={attachedInspiration.title}
                className="h-5 w-5 rounded object-cover"
              />
              <span className="font-medium text-[var(--ok)]">
                靈感：{attachedInspiration.title.slice(0, 12)}...
              </span>
              <button onClick={onClearInspiration} className="text-[var(--ok)]">
                <X className="h-3 w-3" />
              </button>
            </div>
          ) : (
            <button
              onClick={onGoInspirations}
              className="ui-pill flex items-center gap-1 border border-dashed border-[var(--border-strong)] px-2.5 py-1 text-xs text-[var(--text-secondary)] transition hover:border-[var(--accent)] hover:text-[var(--accent)]"
            >
              <ImageIcon className="h-3 w-3" />
              <span>帶入靈感圖</span>
            </button>
          )}

          {activePrefs.slice(0, 2).map((pref) => (
            <span
              key={pref.preferenceId}
              className="ui-pill bg-[var(--bg-subtle)] px-2.5 py-1 text-[11px] text-[var(--text-secondary)]"
            >
              ★ {pref.rule.slice(0, 18)}…
            </span>
          ))}
        </div>
      </section>

      {/* Main Split Layout: Chat Thread + Dual-Group OOTD Results */}
      <div
        className={`grid gap-5 ${
          isDesktop
            ? styleId === 'atelier'
              ? 'grid-cols-12 items-start'
              : 'grid-cols-12 items-start'
            : 'grid-cols-1'
        }`}
      >
        {/* Conversation & Prompt Panel */}
        <section
          className={`ui-surface flex flex-col overflow-hidden ${
            isDesktop ? 'col-span-4 sticky top-20' : ''
          }`}
        >
          <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-4 py-3">
            <div className="flex items-center gap-2">
              <MessageSquare className="h-4 w-4 text-[var(--accent)]" />
              <div>
                <div className="text-xs font-semibold">週六聚餐・米色外套＋深灰長褲</div>
                <div className="text-[10px] text-[var(--text-muted)]">
                  續聊目標：{selectedProposal?.code}（v{selectedProposal?.currentVersion}）
                </div>
              </div>
            </div>
            <span className="ui-mono ui-ok-soft px-2 py-0.5 text-[10px]">對話已存 Sheets</span>
          </div>

          {/* Messages */}
          <div className={`space-y-3 overflow-y-auto p-3.5 ${isDesktop ? 'max-h-[420px]' : 'max-h-[240px]'}`}>
            {messages.map((msg) => (
              <div
                key={msg.id}
                className={`flex flex-col ${msg.role === 'user' ? 'items-end' : 'items-start'}`}
              >
                <div
                  className={`max-w-[92%] px-3 py-2 text-xs leading-relaxed ${
                    msg.role === 'user'
                      ? 'ui-accent-btn'
                      : 'rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-primary)]'
                  }`}
                >
                  {msg.boundProposalCode && (
                    <div className="mb-1 ui-mono text-[10px] opacity-80">
                      ↳ 針對 {msg.boundProposalCode} 調整
                    </div>
                  )}
                  <p>{msg.text}</p>
                </div>
                <div className="mt-1 flex items-center gap-2 ui-mono text-[10px] text-[var(--text-muted)]">
                  <span>{msg.role === 'user' ? currentUser.displayName.split('（')[0] : 'Outfit Agent'}</span>
                  <span>{msg.timestamp}</span>
                  {msg.catalogCount && <span className="text-[var(--ok)]">· {msg.catalogCount}</span>}
                </div>
              </div>
            ))}
          </div>

          {/* Quick Follow-Up Chips + Input */}
          <div className="border-t border-[var(--border-subtle)] bg-[var(--bg-canvas)]/60 p-3 space-y-2.5">
            <div className="flex flex-wrap gap-1.5">
              {[
                `針對 ${selectedProposal?.code} 只換鞋`,
                '這套下雨能穿嗎？',
                '加上焦糖斜背包試試',
              ].map((quick) => (
                <button
                  key={quick}
                  onClick={() => handleSubmitPrompt(quick)}
                  className="ui-pill border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1 text-[11px] text-[var(--text-secondary)] transition hover:border-[var(--accent)] hover:text-[var(--accent)]"
                >
                  {quick}
                </button>
              ))}
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                handleSubmitPrompt();
              }}
              className="flex items-center gap-2"
            >
              <input
                type="text"
                value={promptInput}
                onChange={(e) => setPromptInput(e.target.value)}
                placeholder={`對 ${selectedProposal?.code} 說「只換鞋」或問新場合...`}
                className="ui-pill flex-1 border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
              />
              <button
                type="submit"
                className="ui-accent-btn flex h-8 w-8 shrink-0 items-center justify-center"
                aria-label="送出"
              >
                <Send className="h-3.5 w-3.5" />
              </button>
            </form>
          </div>
        </section>

        {/* Dual-Group OOTD Results Column (Same Page!) */}
        <section className={`${isDesktop ? 'col-span-8' : ''} space-y-4`}>
          {/* Mobile / Tablet Quick Filter + Low-Closet Edge Case Toggle */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1 rounded-lg bg-[var(--bg-subtle)] p-1">
              {(
                [
                  { id: 'all', label: `同頁看兩組 (${aiProposals.length + closetProposals.length})` },
                  { id: 'ai_best', label: `AI 最佳 (${aiProposals.length})` },
                  { id: 'my_wardrobe', label: `依我的衣櫃 (${closetProposals.length})` },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  onClick={() => setMobileGroupTab(tab.id)}
                  className={`ui-pill px-2.5 py-1 text-xs font-medium transition ${
                    mobileGroupTab === tab.id
                      ? 'bg-[var(--bg-surface)] text-[var(--accent)] shadow-xs'
                      : 'text-[var(--text-secondary)]'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            <button
              onClick={() => setShowLowClosetDemo((v) => !v)}
              className="text-[11px] text-[var(--text-muted)] underline decoration-dotted hover:text-[var(--text-primary)]"
            >
              {showLowClosetDemo ? '還原衣櫃 3 套' : '預覽衣櫃不足 3 套提示'}
            </button>
          </div>

          {/* Two Groups Side-by-Side (Bento / Nocturne desktop) or Structured Dual Tracks */}
          <div
            className={`grid gap-5 ${
              mobileGroupTab === 'all' && isDesktop && styleId !== 'atelier'
                ? 'grid-cols-2 items-start'
                : 'grid-cols-1'
            }`}
          >
            {/* Group A: AI 最佳 OOTD (3–5 套) */}
            {(mobileGroupTab === 'all' || mobileGroupTab === 'ai_best') && (
              <div className="space-y-3">
                <div className="flex items-center justify-between border-b border-[var(--border-subtle)] pb-2">
                  <div className="flex items-center gap-2">
                    <Sparkles className="h-4 w-4 text-[var(--accent)]" />
                    <h2
                      className={`font-semibold ${
                        styleId === 'atelier' ? 'ui-display text-xl' : 'text-sm'
                      }`}
                    >
                      AI 最佳 OOTD（{aiProposals.length} 套）
                    </h2>
                  </div>
                  <span className="text-[11px] text-[var(--text-muted)]">
                    依場合最佳比例 · 可含待確認單品
                  </span>
                </div>
                <div className="space-y-3">{aiProposals.map(renderProposalCard)}</div>
              </div>
            )}

            {/* Group B: 依我的衣櫃 (3 套) */}
            {(mobileGroupTab === 'all' || mobileGroupTab === 'my_wardrobe') && (
              <div className="space-y-3">
                <div className="flex items-center justify-between border-b border-[var(--border-subtle)] pb-2">
                  <div className="flex items-center gap-2">
                    <CheckCircle2 className="h-4 w-4 text-[var(--ok)]" />
                    <h2
                      className={`font-semibold ${
                        styleId === 'atelier' ? 'ui-display text-xl' : 'text-sm'
                      }`}
                    >
                      依我的衣櫃（{closetProposals.length} 套）
                    </h2>
                  </div>
                  <span className="text-[11px] text-[var(--text-muted)]">
                    100% 已入庫且可穿實拍單品
                  </span>
                </div>

                {showLowClosetDemo && (
                  <div className="rounded-lg border border-[var(--warn)]/35 bg-[var(--warn-soft)] p-3 text-xs text-[var(--warn)]">
                    <strong>衣櫃可成立套數說明（R07）：</strong>
                    因「ITM-0011 米白針織衫」目前標記為「清洗中」，且鎖定必穿 2 件，目前僅能組成 2 套不重複的實穿方案。你可直接挑選以下任一套，或至 AI 最佳組補確認單品。
                  </div>
                )}

                <div className="space-y-3">{closetProposals.map(renderProposalCard)}</div>
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  );
};
