import type { ChatMessage, OutfitProposal, OutfitSlot, SelectedConstraint, Workspace } from '../types';
import { CHAT_CONTRACT, MAX_PROMPT, type EventEvidence } from '../../supabase/functions/outfit-sync/chat-contract.mjs';
import { DEFAULT_OUTFIT_PROMPT } from '../state/outfitPrompt.ts';
import { localTime } from '../state/workspace.ts';
import type { Round, RoundPhoto, RoundScope } from './round.ts';

export const MAX_CHAT_PROMPT = MAX_PROMPT;
/** 後端只保留一天的任務內容，過期後沒有東西可以重試。 */
export const CHAT_LIFETIME = 24 * 60 * 60_000;

type ModelSlot = { slot: OutfitSlot['slot']; itemId: string; garment?: string; color?: string; label?: string };
type ModelCard = { title: string; style: string; reason: string; slots: ModelSlot[] };
type ModelResult = { reply: string; proposals: ModelCard[]; photoCount: number; modelName: string };
type Job = { state: 'queued' | 'working' | 'ok' | 'error'; device: 'windows' | 'mac'; error?: string; result?: ModelResult };

export interface ChatStatus {
  id: string;
  gpt: Job | null;
  gemini: Job | null;
  consensus: number[];
  /** 有查活動的一輪才有。 */
  research?: Job;
  evidence?: (Pick<EventEvidence, 'state'> & Partial<EventEvidence>) | null;
}

/** 一輪的完整快照。重送、改派和重試都沿用同一份，不重新讀設定。 */
export interface ChatInput {
  id: string;
  contract: number;
  kind: 'generate' | 'followup';
  scope: RoundScope;
  textOnly: boolean;
  lookup: boolean;
  itemIds: string[];
  prompt: string;
  stylePrompt: string;
  photos: RoundPhoto[];
  context: {
    occasion: string;
    temperature: number;
    temperatureSource: string;
    precipProb: number;
    weather: string;
    constraints: SelectedConstraint[];
    inspirationId?: string;
    history: Pick<ChatMessage, 'role' | 'text'>[];
    target?: { version: number; code: string; slots: ModelSlot[]; others?: string[] };
  };
}

export interface PendingChat {
  input: ChatInput;
  accepted?: boolean;
  startedAt: string;
  originalRunAt?: string;
  conditionKey: string;
  targetId?: string;
}

type AddVersion = (proposal: OutfitProposal, slots: OutfitSlot[], note: string, reason?: string) => OutfitProposal;

type RoundConditions = Pick<ChatInput['context'], 'occasion' | 'temperature' | 'temperatureSource' | 'precipProb' | 'weather'>;

/** 把這一輪的範圍、已儲存的 Prompt、條件和最近對話固定成一份快照。 */
export function chatInput(
  workspace: Pick<Workspace, 'outfitPrompt' | 'messages'>, prompt: string, round: Round, conditions: RoundConditions,
): ChatInput {
  return {
    id: crypto.randomUUID(), contract: CHAT_CONTRACT, kind: round.kind, scope: round.scope, textOnly: round.textOnly,
    lookup: round.lookup, itemIds: round.itemIds, prompt, stylePrompt: workspace.outfitPrompt ?? DEFAULT_OUTFIT_PROMPT,
    photos: round.photos,
    context: {
      ...conditions, constraints: round.constraints, inspirationId: round.inspiration?.inspirationId, target: round.target,
      // 派工狀態和共識摘要是網站自己寫的，不佔最近對話的名額。兩個模型的回覆要分得出是誰說的。
      history: workspace.messages.filter(({ author }) => author !== 'status' && author !== 'consensus').slice(-8)
        .map(({ role, author, text }) => ({ role, text: author === 'gemini' ? 'Gemini：' + text : text })),
    },
  };
}

/** 重試沿用原本的內容，只換新的任務編號。textOnly 是同一輪改用文字條件。 */
export function retryChat(workspace: Workspace, textOnly = false): Workspace {
  const failed = workspace.chatRetry;
  if (!failed || workspace.workerChat) return workspace;
  return {
    ...workspace, chatRetry: undefined,
    workerChat: {
      ...failed, accepted: undefined, startedAt: new Date().toISOString(),
      // 新一輪的結果放進現在的畫面；續聊仍要對得上原本那一版。
      originalRunAt: failed.input.kind === 'generate' ? workspace.run?.createdAt : failed.originalRunAt,
      input: { ...failed.input, id: crypto.randomUUID(), ...(textOnly ? { textOnly: true, photos: [] } : {}) },
    },
  };
}

type Kind = 'user' | 'gpt' | 'gemini' | 'consensus' | 'status' | 'event';
export function appendChatMessage(workspace: Workspace, pending: PendingChat, type: Kind, text: string, evidence?: EventEvidence) {
  const id = pending.input.id + '/' + type;
  if (workspace.messages.some((message) => message.id === id)) return workspace;
  const entry: ChatMessage = {
    id, role: type === 'user' ? 'user' : 'agent',
    ...(type === 'user' ? {} : { author: type }),
    boundProposalCode: type === 'gpt' || type === 'user' ? pending.input.context.target?.code : undefined,
    timestamp: localTime(), text, ...(evidence ? { evidence } : {}),
  };
  return { ...workspace, messages: [...workspace.messages, entry] };
}

/** 這一輪沒有完成：說明原因，保留快照供重試。 */
export function failChat(workspace: Workspace, pending: PendingChat, reason: string, retry = true): Workspace {
  // v7 以前的快照不符合現在的派工格式，只能重新提問。
  const kept = retry && pending.input.contract === CHAT_CONTRACT;
  return {
    ...appendChatMessage(workspace, pending, 'status', reason.replace(/。$/, '') +
      (kept ? '。可以用同一份內容重試，或另開新一輪。' : '。')),
    workerChat: undefined, chatRetry: kept ? pending : undefined,
  };
}

const finished = (job: Job | null) => !job || job.state === 'ok' || job.state === 'error';
export const chatFinished = (status: ChatStatus) => Boolean(status.gpt) && finished(status.gpt) && finished(status.gemini);

const deviceName = (job: Job) => job.device === 'windows' ? 'Windows' : '私人 Mac';
export function chatProgress(status: ChatStatus): string {
  const { gpt, gemini, research } = status;
  if (!gpt) {
    if (!research || finished(research)) return '正在確認 Worker 裝置';
    return research.state === 'working' ? deviceName(research) + ' 正在查活動場次與服裝規定' : '等待 ' + deviceName(research) + ' 查活動資料';
  }
  if (gpt.state === 'ok') return 'GPT 已回覆，正在等 Gemini';
  if (gpt.state === 'error') return 'GPT 未完成，正在收結本輪任務';
  const ready = gemini?.state === 'ok' ? 'Gemini 已回覆，' : '';
  return ready + (gpt.state === 'working' ? deviceName(gpt) + ' 正在處理 GPT 搭配' : '等待 ' + deviceName(gpt) + ' 領取 GPT 任務');
}

const withDefaults = (evidence: NonNullable<ChatStatus['evidence']>): EventEvidence =>
  ({ event: '', sessions: [], rules: [], sources: [], checkedAt: '', ...evidence });

/** 查證結果的文字版，也會跟著最近對話給下一輪參考。來源連結另外顯示。 */
export function evidenceText({ state, event, sessions, rules }: EventEvidence): string {
  if (state === 'unidentified') return '沒有找到可以對應的公開活動，這輪依你描述的情境給一般建議。';
  if (state !== 'ok') return '活動查證這次沒有完成，這輪先給一般建議。出門前請自行確認場次與服裝規定。';
  const lines = (kind: 'official' | 'fan') => rules.filter((rule) => rule.kind === kind)
    .map((rule) => '・' + rule.text + (rule.applies ? '（' + rule.applies + '）' : ''));
  const official = lines('official');
  const fan = lines('fan');
  return [
    event,
    ...(sessions.length ? ['場次（當地時間）', ...sessions.map((entry) =>
      '・' + [entry.date, entry.time, entry.city, entry.venue].filter(Boolean).join(' ') + (entry.ended ? '，已結束' : ''))]
      : ['沒有查到場次時間']),
    ...(official.length ? ['主辦或場館的服裝規定', ...official] : ['沒有查到主辦或場館的服裝規定']),
    ...(fan.length ? ['粉絲應援（自由參加）', ...fan] : []),
  ].join('\n');
}

/** 對話框只顯示純文字。來源另外列成可點的連結，回覆裡的 Markdown 連結只留名稱。 */
const plainReply = (text: string) => text
  .replace(/\[([^\]\n]+)\]\(https?:[^)\s]+\)/g, '$1')
  .replace(/\*\*([^*\n]+)\*\*/g, '$1')
  .trim();

function resolvedSlots(slots: ModelSlot[], workspace: Workspace): OutfitSlot[] | null {
  const items = new Map(workspace.items.filter((item) => item.wearStatus === '可穿').map((item) => [item.itemId, item.name]));
  const resolved: OutfitSlot[] = [];
  for (const { slot, itemId, garment = '', color = '', label } of slots) {
    if (!itemId) {
      resolved.push({ slot, label: label || color + garment, status: 'unowned_pending', garment, garmentColor: color,
        unownedHint: '這是一般穿法建議，不在你的衣櫃裡。有類似的單品可以換上。' });
      continue;
    }
    const name = items.get(itemId);
    if (!name) return null;
    resolved.push({ slot, itemId, label: name, status: 'in_closet' });
  }
  return resolved;
}

type Model = 'gpt' | 'gemini';
const cardId = (pending: PendingChat, model: Model, index: number) => pending.input.id + '/' + model + '/' + index;
function resultCard(pending: PendingChat, model: Model, card: ModelCard, slots: OutfitSlot[], index: number): OutfitProposal {
  return {
    proposalId: cardId(pending, model, index), group: model,
    code: model === 'gemini' ? 'Gemini #' + (index + 1) : index === 0 ? '今日首選' : 'GPT 候選 #' + (index + 1),
    title: card.title, vibeTag: card.style, appliedPreferences: [], currentVersion: 1,
    versions: [{ version: 1, slots, summary: slots.map((slot) => slot.label).join('＋'), reason: card.reason, timestamp: localTime() }],
  };
}

/** 續聊的新版本：沒有交給模型的部位（未入庫、暫時不可穿）照原樣留著。 */
function followupSlots(target: OutfitProposal, pending: PendingChat, slots: OutfitSlot[]): OutfitSlot[] {
  const sent = new Set([...(pending.input.context.target?.slots ?? []), ...slots].map((entry) => entry.slot));
  const current = target.versions?.find((version) => version.version === target.currentVersion);
  return [...slots, ...(current?.slots.filter((entry) => !sent.has(entry.slot)) ?? [])];
}

/**
 * 新一輪：把一個模型的回覆和搭配卡放進工作台。先到的模型開新的一輪，晚到的加進同一輪，已選的卡保留。
 * GPT 的卡永遠排前面；Gemini 先到時不代選，等 GPT 的首選。
 */
function addModelResult(workspace: Workspace, pending: PendingChat, model: Model, result: ModelResult): Workspace {
  const { id, prompt, context } = pending.input;
  if (workspace.messages.some((message) => message.id === id + '/' + model)) return workspace;
  let reply = plainReply(result.reply);
  const joined = workspace.run?.workerId === id;
  let next = workspace;
  if (joined || pending.originalRunAt === workspace.run?.createdAt) {
    const cards = result.proposals.flatMap((card, index) => {
      const slots = resolvedSlots(card.slots, workspace);
      return slots ? [resultCard(pending, model, card, slots, index)] : [];
    });
    const others = joined ? workspace.proposals : [];
    next = {
      ...workspace, proposals: model === 'gpt' ? [...cards, ...others] : [...others, ...cards],
      selectedProposalId: (joined ? workspace.selectedProposalId : undefined) ?? (model === 'gpt' ? cards[0]?.proposalId : undefined),
      run: joined ? workspace.run : { source: 'worker', workerId: id, prompt, occasion: context.occasion,
        inspirationId: context.inspirationId ?? null, conditionKey: pending.conditionKey, createdAt: pending.startedAt, notes: [] },
    };
    if (cards.length !== result.proposals.length) reply += '\n部分單品在等待時已變更，相關卡片已略過。';
  } else {
    reply += '\n等待期間已開啟另一套搭配，本輪回覆保留在對話中。';
  }
  return appendChatMessage(next, pending, model, reply);
}

export function applyChatStatus(workspace: Workspace, status: ChatStatus, addVersion: AddVersion): Workspace {
  const pending = workspace.workerChat;
  if (!pending || pending.input.id !== status.id) return workspace;
  const result = status.gpt?.result;
  const { kind, context } = pending.input;
  let next = workspace;
  if (status.evidence) {
    const evidence = withDefaults(status.evidence);
    next = appendChatMessage(next, pending, 'event', evidenceText(evidence), evidence);
  }
  const second = status.gemini?.result;
  if (kind === 'generate') {
    if (result) next = addModelResult(next, pending, 'gpt', result);
    if (second) next = addModelResult(next, pending, 'gemini', second);
  } else if (result && !next.messages.some((message) => message.id === status.id + '/gpt')) {
    let reply = plainReply(result.reply);
    if (result.proposals.length) {
      const [card] = result.proposals;
      const target = next.proposals.find((p) => p.proposalId === pending.targetId);
      const slots = resolvedSlots(card.slots, next);
      if (pending.originalRunAt === next.run?.createdAt && target && slots && target.currentVersion === context.target?.version) {
        const edited = addVersion(target, followupSlots(target, pending, slots), 'GPT 續聊', card.reason);
        next = { ...next, proposals: next.proposals.map((p) => p === target ? edited : p) };
      } else {
        reply += '\n原搭配版本或衣櫃已變更，這次回覆可供參考。';
      }
    }
    next = appendChatMessage(next, pending, 'gpt', reply);
  }

  if (!chatFinished(status)) return pending.accepted ? next : { ...next, workerChat: { ...pending, accepted: true } };
  if (status.gpt?.state === 'error') {
    const reason = status.gpt.error || 'GPT 這輪未能完成';
    if (!second) return failChat(next, pending, reason);
    const chosen = next.run?.workerId === status.id ? next.selectedProposalId ?? next.proposals[0]?.proposalId : next.selectedProposalId;
    return failChat({ ...next, selectedProposalId: chosen }, pending, 'GPT 沒有完成（' + reason.replace(/。$/, '') + '），可以先看 Gemini 的搭配');
  }
  if (kind === 'generate' && status.gemini?.state === 'error') {
    next = appendChatMessage(next, pending, 'consensus', '共識暫缺：' + (status.gemini.error || 'Gemini 尚未能完成本輪比對') + '。GPT 的搭配不受影響。');
  } else if (kind === 'generate' && result && status.gemini?.state === 'ok') {
    const shared = next.run?.workerId === status.id ? status.consensus.flatMap((index) => {
      const card = result.proposals[index];
      if (!card || !next.proposals.some((p) => p.proposalId === cardId(pending, 'gpt', index))) return [];
      const slots = resolvedSlots(card.slots, next);
      if (!slots) return [];
      const code = '共識 #' + (status.consensus.indexOf(index) + 1);
      return [{ ...resultCard(pending, 'gpt', card, slots, index), proposalId: status.id + '/consensus/' + index, group: 'consensus' as const, code }];
    }) : [];
    if (shared.length) next = { ...next, proposals: [...next.proposals, ...shared] };
    next = appendChatMessage(next, pending, 'consensus', shared.length
      ? '已補上 ' + shared.length + ' 套共識搭配，可在右側另選。'
      : status.consensus.length ? '這輪有共識。原搭配或衣櫃已變更，摘要保留在對話。' : '本輪沒有共識：兩個模型的搭配沒有達到重疊門檻。');
  }
  return { ...next, workerChat: undefined };
}
