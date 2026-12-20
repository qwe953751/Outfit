import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Bookmark,
  Check,
  CheckCircle2,
  Columns2,
  History,
  Info,
  Image as ImageIcon,
  Layers,
  Lock,
  MessageSquare,
  MessageSquarePlus,
  Rows2,
  Send,
  RefreshCw,
  Shirt,
  Sparkles,
  Tag,
  ThumbsDown,
  ThumbsUp,
  Wand2,
  X,
} from 'lucide-react';
import {
  ChatMessage,
  InspirationItem,
  OutfitFeedback,
  OutfitProposal,
  OutfitSlot,
  PreferenceRule,
  RunInfo,
  SelectedConstraint,
  UserProfile,
  WardrobeItem,
  WeatherData,
} from '../types';
import { DeviceTier } from './AppShell';
import { WeatherWidget } from './WeatherWidget';
import { CityPreset } from '../utils/weather';
import { assetUrl, mainPhoto } from '../utils/assets';
import { sendsOnEnter } from '../utils/composer';
import { OCCASION_NAMES } from '../engine/stylist';
import type { RoundBlock } from '../cloud/round';
import { GarmentTile } from './GarmentTile';

/** 送出一輪時使用者明確選的入口與範圍。沒有 targetId 就是新搭配。 */
export interface SendOptions {
  targetId?: string;
  closet?: boolean;
  textOnly?: boolean;
  skipLookup?: boolean;
}

interface WorkbenchViewProps {
  device: DeviceTier;
  currentUser: UserProfile;
  items: WardrobeItem[];
  constraints: SelectedConstraint[];
  onRemoveConstraint: (itemId: string) => void;
  attachedInspiration: InspirationItem | null;
  onClearInspiration: () => void;
  preferences: PreferenceRule[];
  proposals: OutfitProposal[];
  run?: RunInfo;
  /** 條件已變、但提案調整過，等使用者決定要不要重配 */
  stale: boolean;
  occasion: string;
  manualTemperature?: number;
  onChangeTemperature: (value?: number) => void;
  onChangeOccasion: (occasion: string) => void;
  onRegenerate: (options: SendOptions) => void;
  workerMode: boolean;
  workerProgress?: string;
  /** 這輪會送出的範圍，以及現在不能送的原因。 */
  onPreviewRound: (prompt: string, options: SendOptions) => { text: string; block?: RoundBlock; round: { lookup: boolean; photos: unknown[] } };
  /** 沒有完成、可以用同一份內容重試的一輪。 */
  retry?: { messageId: string; photos: boolean };
  onRetry: (textOnly: boolean) => void;
  selectedProposalId?: string;
  onSelectProposal: (proposalId: string) => void;
  onSwitchProposalVersion: (proposalId: string, version: number) => void;
  messages: ChatMessage[];
  /** 畫面上這一輪還有模型沒回覆。 */
  roundPending: boolean;
  /** 清掉對話重新開始；使用者取消時回傳 false。 */
  onNewConversation: () => boolean;
  weather: WeatherData;
  weatherLoading: boolean;
  weatherGeoError: string | null;
  onRequestGeolocation: () => void;
  onSelectCity: (city: {
    name: string;
    region?: string;
    lat: number;
    lon: number;
    fallbackPreset?: CityPreset;
  }) => void;
  onSendPrompt: (prompt: string, options?: SendOptions) => boolean;
  onOpenItem: (item: WardrobeItem) => void;
  onOpenUnownedModal: (proposalId: string, slotIndex: number, slot: OutfitSlot) => void;
  onSaveProposal: (proposal: OutfitProposal) => Promise<boolean>;
  onRateProposal: (proposalId: string, version: number, feedback: OutfitFeedback) => void;
  onOpenPrefConfirm: (suggestedRule: string, suggestedOccasion: string, source?: string) => void;
  onGoWardrobe: () => void;
  onGoInspirations: () => void;
}

const shorten = (text: string, max: number) =>
  text.length > max ? `${text.slice(0, max)}…` : text;

const AUTHOR_NAMES: Record<NonNullable<ChatMessage['author']>, string> = {
  gpt: 'GPT', gemini: 'Gemini', event: '活動查證', consensus: '共識摘要', status: '任務狀態',
};
const MODEL_NOTICE = '送出後，問題、穿搭 Prompt、偏好、最近對話，以及輸入欄上方列出的單品和照片會交給 OpenAI GPT 與 Google Gemini。續聊只用 GPT。';

const isTouch = () => window.matchMedia('(pointer: coarse)').matches;
/** 輸入框最多長到約六行，再多就在框內捲動。 */
const COMPOSER_MAX_HEIGHT = 132;

const scrollToMessage = (list: HTMLElement, index: number) => {
  const message = list.querySelectorAll<HTMLElement>('[data-message]')[index];
  if (message) list.scrollTop += message.getBoundingClientRect().top - list.getBoundingClientRect().top - 12;
};

const FEEDBACK_REASONS = ['配色協調', '比例修長', '久走舒適', '太正式', '鞋不便走', '怕太熱'];

export const WorkbenchView: React.FC<WorkbenchViewProps> = ({
  device,
  currentUser,
  items,
  constraints,
  onRemoveConstraint,
  attachedInspiration,
  onClearInspiration,
  preferences,
  proposals,
  run,
  stale,
  occasion,
  manualTemperature,
  onChangeTemperature,
  onChangeOccasion,
  onRegenerate,
  workerMode,
  workerProgress,
  onPreviewRound,
  retry,
  onRetry,
  selectedProposalId,
  onSelectProposal,
  onSwitchProposalVersion,
  messages,
  roundPending,
  onNewConversation,
  weather,
  weatherLoading,
  weatherGeoError,
  onRequestGeolocation,
  onSelectCity,
  onSendPrompt,
  onOpenItem,
  onOpenUnownedModal,
  onSaveProposal,
  onRateProposal,
  onOpenPrefConfirm,
  onGoWardrobe,
  onGoInspirations,
}) => {
  const [promptInput, setPromptInput] = useState('');
  const [followup, setFollowup] = useState(false);
  const [closet, setCloset] = useState(false);
  const [textOnly, setTextOnly] = useState(false);
  const [skipLookup, setSkipLookup] = useState(false);
  const [groupFilter, setGroupFilter] = useState<'all' | OutfitProposal['group']>('all');
  const [splitColumns, setSplitColumns] = useState(true);
  const [savedNoticeId, setSavedNoticeId] = useState<string | null>(null);
  const [savingId, setSavingId] = useState<string | null>(null);
  const [expandedFeedbackId, setExpandedFeedbackId] = useState<string | null>(null);
  const messagesRef = useRef<HTMLDivElement>(null);
  const composerRef = useRef<HTMLTextAreaElement>(null);

  const [showNotice, setShowNotice] = useState(false);
  /** 捲在上面時到的第一則新回覆。 */
  const [unread, setUnread] = useState<number>();
  const atBottom = useRef(true);
  const shownCount = useRef(0);

  // 新回覆從開頭顯示，長回覆不用往回捲。正在往上讀舊內容時不移動畫面，只提示有新回覆。
  useLayoutEffect(() => {
    const el = messagesRef.current;
    const from = shownCount.current;
    shownCount.current = messages.length;
    if (!el || messages.length <= from) {
      setUnread(undefined);
      atBottom.current = true;
      return;
    }
    if (from === 0) el.scrollTop = el.scrollHeight;
    else if (messages[from].role === 'user' || atBottom.current) scrollToMessage(el, from);
    else setUnread((first) => first ?? from);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 只在訊息增減時移動
  }, [messages.length]);

  const onMessagesScroll = (el: HTMLDivElement) => {
    atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
    if (atBottom.current) setUnread(undefined);
  };

  useLayoutEffect(() => {
    const el = composerRef.current;
    if (!el) return;
    el.style.height = 'auto';
    const full = el.scrollHeight + el.offsetHeight - el.clientHeight;
    el.style.height = `${Math.min(full, COMPOSER_MAX_HEIGHT)}px`;
    el.style.overflowY = full > COMPOSER_MAX_HEIGHT ? 'auto' : 'hidden';
  }, [promptInput]);

  const isMobile = device === 'mobile';
  const isDesktop = device === 'desktop';

  const itemMap = useMemo(() => {
    const map = new Map<string, WardrobeItem>();
    items.forEach((i) => map.set(i.itemId, i));
    return map;
  }, [items]);

  const modelGroups = run?.source === 'worker' || (workerMode && !run);
  const groups = (modelGroups ? [
    { id: 'gpt' as const, title: 'GPT 首選與候選', hint: '依今日條件排序' },
    { id: 'gemini' as const, title: 'Gemini 搭配', hint: 'Gemini 自己的推薦' },
    { id: 'consensus' as const, title: '共識搭配', hint: '兩個模型選得相近' },
  ] : [
    { id: 'ai_best' as const, title: '理想搭配', hint: '衣櫃之外再補一件會更好' },
    { id: 'my_wardrobe' as const, title: '依我的衣櫃', hint: '只用已入庫且可穿的單品' },
  ]).map((group) => ({ ...group, cards: proposals.filter((p) => p.group === group.id) }))
    // 以前的搭配和 Gemini 沒完成的那輪，沒有 Gemini 卡片可看。
    .filter((group) => group.id !== 'gemini' || group.cards.length > 0 || roundPending);
  const activeGroup = groups.some((group) => group.id === groupFilter) ? groupFilter : 'all';

  const selectedProposal =
    proposals.find((p) => p.proposalId === selectedProposalId) || proposals[0];
  const activePrefs = preferences.filter((p) => p.enabled);

  // 訂閱模型由使用者明確選「新搭配」或「續聊這套」；搭配規則沿用原本依文字判斷的方式。
  const continuing = workerMode && followup && Boolean(selectedProposal);
  const optionsFor = (follow: boolean): SendOptions => !workerMode ? {} : follow
    ? { targetId: selectedProposal?.proposalId, textOnly } : { closet, textOnly, skipLookup };
  const preview = workerMode ? onPreviewRound(promptInput.trim(), optionsFor(continuing)) : undefined;

  const handleSubmitPrompt = (text?: string, follow = continuing) => {
    const finalText = (text ?? promptInput).trim();
    if (!finalText || workerProgress) return;
    if (!onSendPrompt(finalText, optionsFor(follow))) return;
    if (!text) setPromptInput('');
    setFollowup(follow);
    setTextOnly(false);
    setSkipLookup(false);
    // 送出後游標留在輸入框；觸控裝置不重新叫出鍵盤。
    if (!isTouch()) composerRef.current?.focus();
  };

  const bag = items.find((i) => i.category === '包' && i.wearStatus === '可穿');
  const quickPrompts = [
    { label: '今天怎麼穿？', text: '今天怎麼穿？', follow: false },
    ...(selectedProposal ? [
      { label: '只換鞋', text: `針對 ${selectedProposal.code} 只換鞋`, follow: true },
      { label: '下雨能穿嗎？', text: '這套下雨能穿嗎？', follow: true },
      ...(bag ? [{ label: `加上${shorten(bag.name, 6)}`, text: `加上${bag.name}`, follow: true }] : []),
    ] : []),
  ];

  const handleSaveClick = async (p: OutfitProposal) => {
    if (savingId) return;
    setSavingId(p.proposalId);
    try {
      if (await onSaveProposal(p)) {
        setSavedNoticeId(p.proposalId);
        setTimeout(() => setSavedNoticeId((cur) => (cur === p.proposalId ? null : cur)), 2400);
      }
    } finally {
      setSavingId(null);
    }
  };

  const renderProposalCard = (proposal: OutfitProposal) => {
    const activeVer =
      proposal.versions.find((v) => v.version === proposal.currentVersion) ||
      proposal.versions[proposal.versions.length - 1];
    const isSelected = proposal.proposalId === selectedProposalId;
    const primary = proposal.group === 'ai_best' || proposal.group === 'gpt';
    const hasPendingUnowned = activeVer.slots.some((s) => s.status === 'unowned_pending');
    const toConfirm = activeVer.slots.findIndex((s) => s.status === 'unowned_pending' && !s.garment);
    const isJustSaved = savedNoticeId === proposal.proposalId;
    const feedback = activeVer.feedback;
    const feedbackId = proposal.proposalId + ':' + activeVer.version;
    const rate = (value: OutfitFeedback) => onRateProposal(proposal.proposalId, activeVer.version, value);

    return (
      <div
        key={proposal.proposalId}
        onClick={() => {
          onSelectProposal(proposal.proposalId);
          setFollowup(true);
        }}
        className={`ui-surface relative cursor-pointer transition duration-200 ${
          isMobile ? 'p-3.5' : 'p-4'
        } ${
          isSelected
            ? 'ring-2 ring-[var(--accent)]'
            : 'hover:border-[var(--border-strong)]'
        }`}
      >
        {/* Top Row: Code + Version Switcher + Selection State */}
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <span
                className={`ui-pill ui-mono px-2 py-0.5 text-[10px] font-semibold ${
                  primary ? 'ui-accent-soft' : 'ui-ok-soft'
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
            <h3 className="ui-display text-lg font-semibold leading-snug sm:text-[19px]">
              {proposal.title}
            </h3>
          </div>

          {isSelected && (
            <span className="ui-pill ui-accent-btn px-2 py-0.5 text-[10px] font-semibold">
              {workerMode && !followup ? '已選' : '續聊鎖定中'}
            </span>
          )}
        </div>

        {/* Version diff badge */}
        {activeVer.changeNote && (
          <div className="mt-2 flex items-center gap-1.5 rounded-xs bg-[var(--accent-soft)] px-2.5 py-1 text-[11px] font-medium text-[var(--accent)]">
            <History className="h-3 w-3 shrink-0" />
            <span>{activeVer.changeNote}</span>
          </div>
        )}

        {/* Outfit Garment Thumbnails Strip */}
        <div
          className={`mt-3 grid gap-2 ${
            activeVer.slots.length <= 4 ? 'grid-cols-4' : 'grid-cols-4 sm:grid-cols-5'
          }`}
        >
          {activeVer.slots.map((slot, idx) => {
            const item = slot.itemId ? itemMap.get(slot.itemId) : undefined;
            const isGeneral = slot.status === 'unowned_pending' && Boolean(slot.garment);
            const isPending = slot.status === 'unowned_pending' && !isGeneral;
            const isUnlisted = slot.status === 'owned_unlisted';
            const isLocked =
              slot.itemId &&
              constraints.some((c) => c.itemId === slot.itemId && c.role === 'must');

            return (
              <button
                key={`${slot.slot}-${idx}`}
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  if (isPending || isUnlisted || isGeneral) {
                    onOpenUnownedModal(proposal.proposalId, idx, slot);
                  } else if (item) {
                    onOpenItem(item);
                  }
                }}
                className={`group flex flex-col overflow-hidden text-left transition ${
                  isPending
                    ? 'border border-dashed border-[var(--warn)] bg-[var(--warn-soft)]/50 p-1'
                    : isGeneral
                      ? 'border border-dashed border-[var(--border-strong)] bg-[var(--bg-canvas)] p-1 hover:border-[var(--accent)]'
                    : isUnlisted
                      ? 'border border-[var(--ok)]/50 bg-[var(--ok-soft)]/40 p-1'
                      : 'border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-1 hover:border-[var(--border-strong)]'
                }`}
              >
                <div className="relative aspect-[3/4] w-full overflow-hidden ui-plinth">
                  {mainPhoto(item) ? (
                    <img
                      src={assetUrl(mainPhoto(item)?.url)}
                      alt={slot.label}
                      className="h-full w-full object-cover transition duration-300 group-hover:scale-105"
                    />
                  ) : isGeneral ? (
                    <GarmentTile garment={slot.garment!} color={slot.garmentColor} />
                  ) : slot.unownedPreviewUrl ? (
                    <img
                      src={assetUrl(slot.unownedPreviewUrl)}
                      alt={slot.label}
                      className="h-full w-full object-cover opacity-85"
                    />
                  ) : (
                    <div className="flex h-full w-full flex-col items-center justify-center p-1 text-center text-[10px] text-[var(--warn)]">
                      <AlertCircle className="mb-1 h-4 w-4" />
                      <span>{isUnlisted ? '未入庫' : '建議添購'}</span>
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
                  {isGeneral && (
                    <span className="absolute inset-x-0 bottom-0 bg-[var(--bg-surface)]/90 px-1 py-0.5 text-center text-[9px] text-[var(--text-secondary)]">
                      一般穿法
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
        {toConfirm < 0 && hasPendingUnowned && (
          <p className="mt-2 text-[11px] text-[var(--text-muted)]">
            標「一般穿法」的部位不在你的衣櫃，點開可以換成自己的單品。
          </p>
        )}
        {toConfirm >= 0 && (
          <div
            className="mt-2.5 flex flex-wrap items-center justify-between gap-2 border border-[var(--warn)]/35 bg-[var(--warn-soft)] px-2.5 py-2 text-[11px]"
            onClick={(e) => e.stopPropagation()}
          >
            <span className="font-medium text-[var(--warn)]">
              有單品待確認，可選衣櫃替代品、標記已擁有或先存草稿。
            </span>
            <button
              onClick={() => onOpenUnownedModal(proposal.proposalId, toConfirm, activeVer.slots[toConfirm])}
              className="ui-pill bg-[var(--warn)] px-2.5 py-1 text-[10px] font-semibold text-white"
            >
              確認這件
            </button>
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

        {/* Action Row */}
        <div
          className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-3"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              disabled={Boolean(workerProgress)}
              onClick={() => {
                onSelectProposal(proposal.proposalId);
                setFollowup(true);
                if (!workerProgress) onSendPrompt(`針對 ${proposal.code} 只換鞋`, { targetId: proposal.proposalId, textOnly });
              }}
              className="ui-pill flex items-center gap-1 border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-primary)] transition hover:border-[var(--accent)] hover:text-[var(--accent)]"
            >
              <Wand2 className="h-3 w-3" />
              <span>只換鞋</span>
            </button>

            <button
              onClick={() => {
                rate({ ...feedback, sentiment: 'like', reasons: feedback?.reasons ?? [] });
                setExpandedFeedbackId(feedbackId);
              }}
              className={`ui-pill flex items-center gap-1 px-2 py-1 text-[11px] transition ${
                feedback?.sentiment === 'like'
                  ? 'ui-ok-soft font-semibold'
                  : 'text-[var(--text-muted)] hover:bg-[var(--bg-subtle)]'
              }`}
              title="喜歡這版"
              aria-pressed={feedback?.sentiment === 'like'}
            >
              <ThumbsUp className="h-3.5 w-3.5" />
            </button>
            <button
              onClick={() => {
                rate({ ...feedback, sentiment: 'dislike', reasons: feedback?.reasons ?? [] });
                setExpandedFeedbackId(feedbackId);
              }}
              className={`ui-pill flex items-center gap-1 px-2 py-1 text-[11px] transition ${
                feedback?.sentiment === 'dislike'
                  ? 'ui-warn-soft font-semibold'
                  : 'text-[var(--text-muted)] hover:bg-[var(--bg-subtle)]'
              }`}
              title="不適合"
              aria-pressed={feedback?.sentiment === 'dislike'}
            >
              <ThumbsDown className="h-3.5 w-3.5" />
            </button>

            <button
              onClick={() =>
                onOpenPrefConfirm(
                  feedback?.note || `喜歡${activeVer.slots
                    .map((s) => (s.itemId ? itemMap.get(s.itemId)?.color : ''))
                    .filter((c, i, all) => c && all.indexOf(c) === i)
                    .slice(0, 3)
                    .join('、')}這組配色`,
                  run?.occasion ?? occasion,
                  proposal.code + ' v' + activeVer.version
                )
              }
              className="ui-pill px-2 py-1 text-[11px] text-[var(--text-muted)] transition hover:bg-[var(--bg-subtle)] hover:text-[var(--accent)]"
            >
              記為偏好
            </button>
          </div>

          <button
            onClick={() => void handleSaveClick(proposal)}
            disabled={Boolean(savingId)}
            className={`ui-pill flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold transition ${
              isJustSaved ? 'ui-ok-soft' : 'ui-accent-btn'
            }`}
          >
            {isJustSaved ? (
              <>
                <Check className="h-3.5 w-3.5" />
                <span>{hasPendingUnowned ? '已存為搭配草稿' : '已存入我的搭配'}</span>
              </>
            ) : (
              <>
                <Bookmark className="h-3.5 w-3.5" />
                <span>{savingId === proposal.proposalId ? '儲存中…' : hasPendingUnowned ? '存為搭配草稿' : '儲存這套'}</span>
              </>
            )}
          </button>
        </div>

        {/* Inline Feedback Reason Selector */}
        {feedback && <p className="mt-2 text-[11px] text-[var(--text-muted)]">
          {[feedback.sentiment === 'like' ? '喜歡這版' : '不適合', ...feedback.reasons, feedback.note].filter(Boolean).join(' · ')}
        </p>}
        {expandedFeedbackId === feedbackId && (
          <div
            className="mt-2.5 border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5 text-[11px]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="close-header mb-1.5 text-[var(--text-muted)]">
              <span className="close-header-body">
                補充這次評價原因（連結至 {proposal.code} v{activeVer.version}）：
              </span>
              <button type="button" onClick={() => setExpandedFeedbackId(null)} aria-label="關閉" className="close-icon-btn close-icon-btn-sm">
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {FEEDBACK_REASONS.map((r) => {
                const chosen = feedback?.reasons.includes(r);
                return (
                  <button
                    key={r}
                    onClick={() => {
                      const prev = feedback?.reasons || [];
                      const next = chosen ? prev.filter((x) => x !== r) : [...prev, r];
                      rate({ ...feedback, sentiment: feedback?.sentiment ?? 'like', reasons: next });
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
            <form key={feedbackId} className="mt-2 flex flex-wrap gap-2" onSubmit={(e) => {
              e.preventDefault();
              const contents = new FormData(e.currentTarget);
              const note = String(contents.get('feedback') ?? '').trim();
              rate({ sentiment: feedback?.sentiment ?? 'like', reasons: feedback?.reasons ?? [], note });
              setExpandedFeedbackId(null);
            }}>
              <input name="feedback" aria-label="本版評價備註" maxLength={300} defaultValue={feedback?.note}
                className="ui-pill min-w-0 flex-1 border border-[var(--border-subtle)] px-2 py-1"
                placeholder="本版評價備註" />
              <button type="submit" className="ui-accent-btn px-2 py-1 text-[11px]">儲存備註</button>
            </form>
          </div>
        )}
      </div>
    );
  };

  return (
    <div
      className={
        isDesktop
          ? 'grid h-[calc(100vh-5.6rem)] min-h-[620px] grid-cols-[320px_minmax(0,1fr)] grid-rows-[auto_auto_minmax(0,1fr)] gap-x-3.5 gap-y-3 xl:grid-cols-[392px_minmax(0,1fr)]'
          : 'space-y-4'
      }
    >
      {/* Compact Page Title & Full-Catalog Status Banner */}
      <div className={`flex flex-wrap items-center justify-between gap-2.5 border-b border-[var(--border-subtle)] pb-2.5 ${isDesktop ? 'col-start-2 row-start-1' : ''}`}>
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
          <h1
            className={`ui-display font-semibold tracking-tight ${
              isMobile ? 'text-2xl' : 'text-2xl lg:text-3xl'
            }`}
          >
            今日搭配工作台
          </h1>
          <p className="text-xs text-[var(--text-secondary)]">
            問一次「今天怎麼穿」，同頁比較各組提案；點選任一套就能接著調整。
          </p>
        </div>

        <div className="ui-surface flex items-center gap-2 px-2.5 py-1.5 text-xs">
          <Shirt className="h-3.5 w-3.5 shrink-0 text-[var(--ok)]" />
          <span className="font-semibold text-[var(--text-primary)]">
            可穿{' '}
            <span className="ui-mono text-[var(--ok)]">
              {items.filter((i) => i.wearStatus === '可穿').length}/{items.length}
            </span>{' '}
            件
          </span>
        </div>
      </div>

      {/* Top Styling Conditions Bar (Occasion + Live Auto/City Weather + Trends + Constraints) */}
      <section className={`ui-surface px-3 py-2.5 space-y-2 ${isDesktop ? 'col-start-2 row-start-2' : ''}`}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          {/* Occasion chips */}
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] font-medium text-[var(--text-muted)]">場合：</span>
            {OCCASION_NAMES.map((occ) => {
              const active = occasion === occ;
              return (
                <button
                  key={occ}
                  onClick={() => onChangeOccasion(occ)}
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
              {!OCCASION_NAMES.includes(occasion) && (
                <span className="ui-accent-soft px-2.5 py-1 text-xs">{occasion}</span>
              )}
          </div>

          {/* Live Geolocation / City Weather */}
          <div className="flex flex-wrap items-center gap-2">
            <WeatherWidget
              weather={weather}
              loading={weatherLoading}
              geoError={weatherGeoError}
              onRequestGeolocation={onRequestGeolocation}
              onSelectCity={onSelectCity}
            />
            <form key={manualTemperature ?? 'auto'} className="flex flex-wrap items-center gap-1" onSubmit={(e) => {
              e.preventDefault();
              const value = new FormData(e.currentTarget).get('temperature');
              onChangeTemperature(value === '' ? undefined : Number(value));
            }}>
              <input type="number" name="temperature" aria-label="手動搭配溫度" placeholder="°C"
                defaultValue={manualTemperature} min={-90} max={65} step={1}
                className="ui-pill w-16 border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-1 text-xs" />
              <button className="ui-pill border border-[var(--border-subtle)] px-2 py-1 text-[11px]">套用氣溫</button>
              {manualTemperature !== undefined && <button type="button" onClick={() => onChangeTemperature()}
                className="text-[11px] text-[var(--accent)] underline">恢復天氣氣溫</button>}
            </form>
          </div>
        </div>

        {/* Locked Items + Inspiration + Preferences Row */}
        <div className="flex flex-wrap items-center gap-1.5 border-t border-[var(--border-subtle)] pt-2">
          {constraints.map((c) => {
            const item = itemMap.get(c.itemId);
            if (!item) return null;
            return (
              <div
                key={c.itemId}
                className="ui-pill flex items-center gap-1.5 border border-[var(--accent)]/30 bg-[var(--accent-soft)]/50 py-0.5 pl-1 pr-2 text-xs"
              >
                <img
                  src={assetUrl(mainPhoto(item)?.url)}
                  alt={item.name}
                  className="h-5 w-5 rounded-xs object-cover ui-plinth"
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
            className="ui-pill border border-dashed border-[var(--border-strong)] px-2.5 py-0.5 text-xs text-[var(--text-secondary)] transition hover:border-[var(--accent)] hover:text-[var(--accent)]"
          >
            ＋ 從衣櫃加必穿／候選
          </button>

          {attachedInspiration ? (
            <div className="ui-pill flex items-center gap-1.5 border border-[var(--ok)]/35 bg-[var(--ok-soft)] py-0.5 pl-1 pr-2 text-xs">
              <img
                src={assetUrl(mainPhoto(attachedInspiration)?.url)}
                alt={attachedInspiration.title}
                className="h-5 w-5 rounded-xs object-cover"
              />
              <span className="font-medium text-[var(--ok)]">
                靈感：{shorten(attachedInspiration.title, 12)}
              </span>
              <button onClick={onClearInspiration} className="text-[var(--ok)]">
                <X className="h-3 w-3" />
              </button>
            </div>
          ) : (
            <button
              onClick={onGoInspirations}
              className="ui-pill flex items-center gap-1 border border-dashed border-[var(--border-strong)] px-2.5 py-0.5 text-xs text-[var(--text-secondary)] transition hover:border-[var(--accent)] hover:text-[var(--accent)]"
            >
              <ImageIcon className="h-3 w-3" />
              <span>帶入靈感圖</span>
            </button>
          )}

          {activePrefs.slice(0, 2).map((pref) => (
            <span
              key={pref.preferenceId}
              className="ui-pill bg-[var(--bg-subtle)] px-2 py-0.5 text-[11px] text-[var(--text-secondary)]"
            >
              ★ {shorten(pref.rule, 18)}
            </span>
          ))}
        </div>
      </section>

      {/* 桌機：左側聊天佔滿整頁高度，標題、條件和搭配都在右欄。其他裝置依序往下排。 */}
      <div className={isDesktop ? 'contents' : 'grid grid-cols-1 gap-3.5'}>
        <section
          className={`ui-surface flex flex-col overflow-hidden ${
            isDesktop ? 'col-start-1 row-span-3 row-start-1 min-h-0' : 'min-h-[340px]'
          }`}
        >
          {/* Compact Chat Header */}
          <div className="shrink-0 flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-3 py-2.5">
            <div className="flex min-w-0 items-center gap-2">
              <MessageSquare className="h-4 w-4 shrink-0 text-[var(--accent)]" />
              <div className="min-w-0">
                <div className="truncate text-xs font-semibold">
                  {run?.prompt ? shorten(run.prompt, 22) : `${occasion}・今天怎麼穿`}
                </div>
                <div className="truncate text-[10px] text-[var(--text-muted)]">
                  {workerMode && !continuing ? '這次開新搭配' : selectedProposal
                    ? `續聊目標：${selectedProposal.code}（v${selectedProposal.currentVersion}）`
                    : '還沒有搭配可以調整'}
                </div>
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              {workerMode && (
                <button type="button" onClick={() => setShowNotice((open) => !open)} aria-expanded={showNotice}
                  aria-label="送出哪些內容給模型" title="送出哪些內容給模型"
                  className={`ui-pill p-1.5 transition hover:text-[var(--accent)] ${showNotice ? 'text-[var(--accent)]' : 'text-[var(--text-muted)]'}`}>
                  <Info className="h-3.5 w-3.5" />
                </button>
              )}
              <button type="button"
                disabled={Boolean(workerProgress) || (!messages.length && run?.source !== 'worker')}
                title={workerProgress ? '等這一輪完成再開始新對話' : '清掉訊息，重新開始'}
                onClick={() => {
                  if (!onNewConversation()) return;
                  setFollowup(false);
                  setGroupFilter('all');
                  if (!isTouch()) composerRef.current?.focus();
                }}
                className="ui-pill flex items-center gap-1 border border-[var(--border-subtle)] px-2 py-1 text-[11px] text-[var(--text-secondary)] transition hover:border-[var(--accent)] hover:text-[var(--accent)] disabled:pointer-events-none disabled:opacity-50">
                <MessageSquarePlus className="h-3.5 w-3.5" />
                <span>新對話</span>
              </button>
            </div>
          </div>

          {!workerMode && (
            <p className="shrink-0 border-b border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-[11px] leading-relaxed text-[var(--text-secondary)]">
              目前由搭配規則回覆，模型未啟用。
            </p>
          )}
          {workerMode && showNotice && messages.length > 0 && (
            <p className="shrink-0 border-b border-[var(--border-subtle)] px-3 py-2 text-[11px] leading-relaxed text-[var(--text-secondary)]">
              {MODEL_NOTICE}
            </p>
          )}

          {/* Scrollable Messages — occupies 100% remaining vertical height */}
          <div
            ref={messagesRef}
            onScroll={(e) => onMessagesScroll(e.currentTarget)}
            className={`flex-1 min-h-0 space-y-2.5 overflow-y-auto px-2.5 py-3 ${
              isDesktop ? '' : 'max-h-[48vh]'
            }`}
          >
            {messages.length === 0 && (
              <p className="px-1 text-xs leading-relaxed text-[var(--text-muted)]">
                先選場合，或直接問「明天開會穿什麼」。選中一套可以問「這套下雨能穿嗎」或說「只換鞋」。
                {workerMode && ' 沒有照片也能先拿到一般穿法。要用自己的衣服，打開「用我的衣櫃搭」或到衣櫃指定單品。'}
              </p>
            )}
            {workerMode && messages.length === 0 && (
              <p className="px-1 text-[11px] leading-relaxed text-[var(--text-muted)]">{MODEL_NOTICE}</p>
            )}
            {messages.map((msg) => (
              <div
                key={msg.id}
                data-message
                className={`flex flex-col ${msg.role === 'user' ? 'items-end' : 'items-start'}`}
              >
                <div
                  className={`max-w-[97%] px-2.5 py-2 text-xs leading-relaxed ${
                    msg.role === 'user'
                      ? 'ui-accent-btn'
                      : 'border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-primary)]'
                  }`}
                >
                  {msg.boundProposalCode && (
                    <div className="mb-1 ui-mono text-[10px] opacity-80">
                      ↳ 針對 {msg.boundProposalCode} 調整
                    </div>
                  )}
                  <p className="whitespace-pre-line [overflow-wrap:anywhere]">{msg.text}</p>
                  {msg.evidence && msg.evidence.sources.length > 0 && (
                    <div className="mt-2 space-y-1 border-t border-[var(--border-subtle)] pt-1.5 text-[11px]">
                      <div className="text-[10px] text-[var(--text-muted)]">
                        來源（{new Date(msg.evidence.checkedAt).toLocaleString('zh-TW', { dateStyle: 'short', timeStyle: 'short' })} 查證）
                      </div>
                      {msg.evidence.sources.filter((source) => source.url.startsWith('https://')).map((source) => (
                        <a key={source.url} href={source.url} target="_blank" rel="noopener noreferrer"
                          className="block text-[var(--accent)] underline underline-offset-2 [overflow-wrap:anywhere]">
                          {source.title}{source.publisher && `（${source.publisher}）`}
                        </a>
                      ))}
                    </div>
                  )}
                  {retry?.messageId === msg.id && !workerProgress && (
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      <button onClick={() => onRetry(false)} className="ui-accent-btn px-2.5 py-1 text-[11px] font-semibold">
                        重試這輪
                      </button>
                      {retry.photos && (
                        <button onClick={() => onRetry(true)}
                          className="ui-pill border border-[var(--border-strong)] px-2.5 py-1 text-[11px] hover:border-[var(--accent)]">
                          改用文字條件重試
                        </button>
                      )}
                    </div>
                  )}
                </div>
                <div className="mt-1 flex items-center gap-1.5 ui-mono text-[10px] text-[var(--text-muted)]">
                  <span>
                    {msg.role === 'user' ? currentUser.displayName :
                      msg.author ? AUTHOR_NAMES[msg.author] : '搭配助手'}
                  </span>
                  <span>{msg.timestamp}</span>
                </div>
              </div>
            ))}
          </div>

          {unread !== undefined && (
            <button type="button" onClick={() => {
              const el = messagesRef.current;
              if (el) scrollToMessage(el, unread);
              setUnread(undefined);
            }} className="ui-accent-soft shrink-0 px-3 py-1.5 text-left text-[11px] font-medium">
              有新回覆，點這裡看
            </button>
          )}
          {workerProgress && (
            <p role="status" className="shrink-0 px-3 py-1.5 text-[11px] text-[var(--text-muted)]">
              {workerProgress}
            </p>
          )}
          {/* Pinned Bottom Quick Chips + Composer */}
          <div className="shrink-0 border-t border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 p-2.5 space-y-2">
            {preview && (
              <>
                <div role="group" aria-label="這次要做什麼" className="grid grid-cols-2 gap-1 bg-[var(--bg-subtle)] p-1">
                  {[false, true].map((follow) => (
                    <button
                      key={String(follow)}
                      type="button"
                      aria-pressed={continuing === follow}
                      disabled={follow && !selectedProposal}
                      onClick={() => setFollowup(follow)}
                      className={`ui-pill truncate px-2 py-1 text-[11px] font-medium transition disabled:opacity-50 ${
                        continuing === follow
                          ? 'bg-[var(--bg-surface)] text-[var(--accent)] shadow-xs'
                          : 'text-[var(--text-secondary)]'
                      }`}
                    >
                      {!follow ? '新搭配' : selectedProposal ? `續聊 ${selectedProposal.code} v${selectedProposal.currentVersion}` : '續聊這套'}
                    </button>
                  ))}
                </div>
                {!continuing && (
                  <label className="flex items-center gap-1.5 text-[11px] text-[var(--text-secondary)]">
                    <input type="checkbox" checked={closet} onChange={(e) => setCloset(e.target.checked)}
                      className="accent-[var(--accent)]" />
                    用我的衣櫃搭（全部可穿單品）
                  </label>
                )}
                <p className="text-[11px] leading-relaxed text-[var(--text-muted)]">
                  本輪送出：{preview.text}
                  {textOnly && (
                    <button type="button" onClick={() => setTextOnly(false)} className="ml-1 text-[var(--accent)] underline">恢復附照片</button>
                  )}
                </p>
                {preview.block && (
                  <div className="space-y-1.5 bg-[var(--warn-soft)] px-2 py-1.5 text-[11px] leading-relaxed text-[var(--warn)]">
                    <p>{preview.block.text}</p>
                    {preview.block.textOnly && (
                      <button type="button" onClick={() => setTextOnly(true)}
                        className="ui-pill border border-[var(--warn)] px-2 py-0.5 font-semibold">
                        改用文字條件
                      </button>
                    )}
                  </div>
                )}
                {preview.round.lookup && (
                  <p className="text-[11px] leading-relaxed text-[var(--text-muted)]">
                    會先上網查這場活動的場次與服裝規定，再開始搭配。
                    <button type="button" onClick={() => setSkipLookup(true)} className="ml-1 text-[var(--accent)] underline">不用查</button>
                  </p>
                )}
              </>
            )}
            <div className="flex flex-wrap gap-1">
              {quickPrompts.map(({ label, text: quick, follow }) => (
                <button
                  key={quick}
                  disabled={Boolean(workerProgress)}
                  onClick={() => handleSubmitPrompt(quick, follow)}
                  className="ui-pill border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 text-[11px] text-[var(--text-secondary)] transition hover:border-[var(--accent)] hover:text-[var(--accent)]"
                >
                  {label}
                </button>
              ))}
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                handleSubmitPrompt();
              }}
              className="flex items-end gap-1.5"
            >
              <textarea
                ref={composerRef}
                aria-label="穿搭問題"
                rows={1}
                value={promptInput}
                maxLength={1200}
                onChange={(e) => setPromptInput(e.target.value)}
                onKeyDown={(e) => {
                  if (!sendsOnEnter({ key: e.key, shiftKey: e.shiftKey, isComposing: e.nativeEvent.isComposing, keyCode: e.keyCode }, isTouch())) return;
                  e.preventDefault();
                  handleSubmitPrompt();
                }}
                placeholder={
                  continuing ? `對 ${selectedProposal.code} 說「只換鞋」` : !workerMode && selectedProposal
                    ? `對 ${selectedProposal.code} 說「只換鞋」，或問新場合` : '今天怎麼穿？'
                }
                className="ui-pill block min-w-0 flex-1 resize-none border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-2 text-xs leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
              />
              <button
                type="submit"
                className="ui-accent-btn flex h-8 w-8 shrink-0 items-center justify-center"
                aria-label="送出"
                disabled={Boolean(workerProgress) || !promptInput.trim()}
              >
                <Send className="h-3.5 w-3.5" />
              </button>
            </form>
          </div>
        </section>

        {/* Right: Expanded Dual-Group OOTD Canvas */}
        <section
          className={`min-w-0 space-y-3.5 ${
            isDesktop ? 'col-start-2 row-start-3 min-h-0 overflow-y-auto pr-1 pb-4' : ''
          }`}
        >
          {/* Group Tabs + Layout Switcher */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <div className="flex items-center gap-1 bg-[var(--bg-subtle)] p-1">
                {[
                  { id: 'all' as const, label: `全部 (${groups.reduce((sum, group) => sum + group.cards.length, 0)})` },
                  ...groups.map(({ id, title, cards }) => ({ id, label: `${title} (${cards.length})` })),
                ].map((tab) => (
                  <button
                    key={tab.id}
                    onClick={() => setGroupFilter(tab.id)}
                    className={`ui-pill px-2.5 py-1 text-xs font-medium transition ${
                      activeGroup === tab.id
                        ? 'bg-[var(--bg-surface)] text-[var(--accent)] shadow-xs'
                        : 'text-[var(--text-secondary)]'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>

              {isDesktop && activeGroup === 'all' && (
                <div className="hidden items-center gap-0.5 border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-0.5 xl:flex">
                  <button
                    onClick={() => setSplitColumns(true)}
                    className={`flex items-center gap-1 px-2 py-1 text-[11px] transition ${
                      splitColumns
                        ? 'bg-[var(--accent-soft)] font-semibold text-[var(--accent)]'
                        : 'text-[var(--text-muted)]'
                    }`}
                    title="各組並排對照"
                  >
                    <Columns2 className="h-3.5 w-3.5" />
                    <span>雙欄並排</span>
                  </button>
                  <button
                    onClick={() => setSplitColumns(false)}
                    className={`flex items-center gap-1 px-2 py-1 text-[11px] transition ${
                      !splitColumns
                        ? 'bg-[var(--accent-soft)] font-semibold text-[var(--accent)]'
                        : 'text-[var(--text-muted)]'
                    }`}
                    title="大圖單欄檢視"
                  >
                    <Rows2 className="h-3.5 w-3.5" />
                    <span>寬幅單欄</span>
                  </button>
                </div>
              )}
            </div>

          </div>

          {(stale || run?.reopenedOutfitId) && (
            <div className="flex flex-wrap items-center justify-between gap-2 border border-[var(--accent)]/30 bg-[var(--accent-soft)] px-3 py-2 text-xs">
              <span>{run?.reopenedOutfitId ? '已重開儲存時的搭配，可續調或依目前條件重新產生。' : '場合、天氣或單品條件已變更，可保留目前版本或重新搭配。'}</span>
              <button
                disabled={Boolean(workerProgress)}
                onClick={() => onRegenerate(optionsFor(false))}
                className="ui-accent-btn flex items-center gap-1.5 px-3 py-1 text-[11px] font-semibold"
              >
                <RefreshCw className="h-3 w-3" />
                <span>依新條件重配</span>
              </button>
            </div>
          )}
          {run && run.notes.length > 0 && (
            <div className="space-y-1 border border-[var(--warn)]/35 bg-[var(--warn-soft)] px-3 py-2 text-xs text-[var(--warn)]">
              {run.notes.map((n) => (
                <p key={n}>{n}</p>
              ))}
            </div>
          )}

          {/* Two Groups Side-by-Side (Expanded OOTD Area) */}
          {run?.reopenedOutfitId ? (
            <div className="space-y-3">{proposals.map(renderProposalCard)}</div>
          ) : <div
            className={`grid gap-4 ${
              activeGroup === 'all' && isDesktop && splitColumns
                ? 'grid-cols-1 xl:grid-cols-2 items-start'
                : 'grid-cols-1'
            }`}
          >
            {(activeGroup === 'all' ? [groups.slice(0, 1), groups.slice(1)] : [groups.filter((group) => group.id === activeGroup)])
              .map((column) => (
                <div key={column[0].id} className="min-w-0 space-y-5">
                  {column.map(({ id, title, hint, cards }) => {
                    const Icon = id === 'consensus' || id === 'my_wardrobe' ? CheckCircle2 : Sparkles;
                    const waiting = roundPending && cards.length === 0;
                    return (
                      <div key={id} className="space-y-3">
                        <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-2">
                          <div className="flex items-center gap-2">
                            <Icon className={`h-4 w-4 shrink-0 ${Icon === CheckCircle2 ? 'text-[var(--ok)]' : 'text-[var(--accent)]'}`} />
                            <h2 className="ui-display text-xl font-semibold">
                              {title}（{cards.length} 套）
                            </h2>
                          </div>
                          <span className="text-[11px] text-[var(--text-muted)]">
                            {waiting ? (id === 'consensus' ? '等兩邊都回覆再比對' : '還在等回覆') : modelGroups && !cards.length ? '' : hint}
                          </span>
                        </div>
                        {id === 'my_wardrobe' && run?.closetNote && (
                          <div className="border border-[var(--warn)]/35 bg-[var(--warn-soft)] p-3 text-xs text-[var(--warn)]">
                            {run.closetNote}
                          </div>
                        )}
                        {cards.map(renderProposalCard)}
                      </div>
                    );
                  })}
                </div>
              ))}
          </div>}
        </section>
      </div>
    </div>
  );
};
