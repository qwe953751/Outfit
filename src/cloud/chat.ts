import type { ChatMessage, OutfitProposal, OutfitSlot, SelectedConstraint, Workspace } from '../types';
import { DEFAULT_OUTFIT_PROMPT } from '../state/outfitPrompt.ts';
import { localTime } from '../state/workspace.ts';
import { isStoredPhoto, toRows } from './rows.ts';

export const MAX_CHAT_PROMPT = 1200;

type ModelSlot = { slot: OutfitSlot['slot']; itemId: string };
type ModelCard = { title: string; style: string; reason: string; slots: ModelSlot[] };
type ModelResult = { reply: string; proposals: ModelCard[]; photoCount: number; modelName: string };
type Job = { state: 'queued' | 'working' | 'ok' | 'error'; device: 'windows' | 'mac'; error?: string; result?: ModelResult };

export interface ChatStatus {
  id: string;
  gpt: Job | null;
  gemini: Job | null;
  consensus: number[];
}

export interface ChatInput {
  id: string;
  kind: 'generate' | 'followup';
  prompt: string;
  photos: { id: string; entityType: string; entityId: string; role: string; fileId: string; hash: string }[];
  context: {
    occasion: string;
    temperature: number;
    temperatureSource: string;
    precipProb: number;
    weather: string;
    constraints: SelectedConstraint[];
    inspirationId?: string;
    history: Pick<ChatMessage, 'role' | 'text'>[];
    target?: { version: number; code: string; slots: ModelSlot[] };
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

export function outfitChatHistory(workspace: Pick<Workspace, 'outfitPrompt' | 'messages'>): ChatInput['context']['history'] {
  // 既有佇列接受最近八筆訊息，每筆上限 1,800 字。預留一筆給本輪的穿搭偏好。
  return [
    { role: 'user', text: '本輪穿搭參考（使用者已儲存的 Prompt，請以本輪問題和明確限制為準）\n' +
        (workspace.outfitPrompt ?? DEFAULT_OUTFIT_PROMPT) },
    ...workspace.messages.slice(-7).map(({ role, text }) => ({ role, text })),
  ];
}

export function chatPhotos(workspace: Workspace): ChatInput['photos'] | null {
  const photos = Object.values(toRows(workspace).Photos).map((p) => ({
    id: p.photo_id, entityType: p.entity_type, entityId: p.entity_id, role: p.role,
    fileId: p.preview_file_id, hash: p.photo_key,
  }));
  const ids = new Set(photos.filter((photo) => photo.entityType === 'item').map((photo) => photo.entityId));
  if (photos.some(({ fileId, hash }) => !fileId || !isStoredPhoto(hash)) ||
      workspace.items.some((item) => item.wearStatus === '可穿' && !ids.has(item.itemId))) return null;
  return photos;
}

function chatMessage(pending: PendingChat, type: 'user' | 'gpt' | 'consensus' | 'status', text: string): ChatMessage {
  return {
    id: pending.input.id + '/' + type,
    role: type === 'user' ? 'user' : 'agent',
    ...(type === 'user' ? {} : { author: type }),
    boundProposalCode: type === 'gpt' || type === 'user' ? pending.input.context.target?.code : undefined,
    timestamp: localTime(),
    text,
  };
}

export function appendChatMessage(workspace: Workspace, pending: PendingChat, type: Parameters<typeof chatMessage>[1], text: string) {
  const entry = chatMessage(pending, type, text);
  return workspace.messages.some((message) => message.id === entry.id)
    ? workspace : { ...workspace, messages: [...workspace.messages, entry] };
}

export const chatFinished = (status: ChatStatus) => {
  const finished = (job: Job | null) => !job || job.state === 'ok' || job.state === 'error';
  return Boolean(status.gpt) && finished(status.gpt) && finished(status.gemini);
};

export function chatProgress(status: ChatStatus): string {
  const gpt = status.gpt;
  if (!gpt) return '正在確認 Worker 裝置';
  if (gpt.state === 'ok') return 'GPT 已回覆，正在等 Gemini 比對';
  if (gpt.state === 'error') return 'GPT 未完成，正在收結本輪任務';
  const device = gpt.device === 'windows' ? 'Windows' : '私人 Mac';
  return gpt.state === 'working' ? device + ' 正在處理 GPT 搭配' : '等待 ' + device + ' 領取 GPT 任務';
}

function resolvedSlots(slots: ModelSlot[], workspace: Workspace): OutfitSlot[] | null {
  const items = new Map(workspace.items.filter((item) => item.wearStatus === '可穿').map((item) => [item.itemId, item.name]));
  const resolved: OutfitSlot[] = [];
  for (const { slot, itemId } of slots) {
    const label = items.get(itemId);
    if (!label) return null;
    resolved.push({ slot, itemId, label, status: 'in_closet' });
  }
  return resolved;
}

const primaryId = (pending: PendingChat, index: number) => pending.input.id + '/gpt/' + index;
function resultCard(pending: PendingChat, card: ModelCard, slots: OutfitSlot[], index: number): OutfitProposal {
  return {
    proposalId: primaryId(pending, index), group: 'gpt', code: index === 0 ? '今日首選' : 'GPT 候選 #' + (index + 1),
    title: card.title, vibeTag: card.style, appliedPreferences: [], currentVersion: 1,
    versions: [{ version: 1, slots, summary: slots.map((slot) => slot.label).join('＋'), reason: card.reason, timestamp: localTime() }],
  };
}

export function applyChatStatus(workspace: Workspace, status: ChatStatus, addVersion: AddVersion): Workspace {
  const pending = workspace.workerChat;
  if (!pending || pending.input.id !== status.id) return workspace;
  const result = status.gpt?.result;
  const { kind, prompt, context } = pending.input;
  let next = workspace;
  if (result && !next.messages.some((message) => message.id === status.id + '/gpt')) {
    let reply = result.reply;
    const applies = pending.originalRunAt === next.run?.createdAt;
    if (kind === 'generate' && applies) {
      const proposals = result.proposals.flatMap((card, index) => {
        const slots = resolvedSlots(card.slots, next);
        return slots ? [resultCard(pending, card, slots, index)] : [];
      });
      next = {
        ...next, proposals, selectedProposalId: proposals[0]?.proposalId,
        run: { source: 'worker', workerId: status.id, prompt, occasion: context.occasion,
          inspirationId: context.inspirationId ?? null, conditionKey: pending.conditionKey, createdAt: pending.startedAt, notes: [] },
      };
      if (proposals.length !== result.proposals.length) reply += '\n部分單品在等待時已變更，相關卡片已略過。';
    } else if (kind === 'followup' && result.proposals.length) {
      const [card] = result.proposals;
      const target = next.proposals.find((p) => p.proposalId === pending.targetId);
      const slots = resolvedSlots(card.slots, next);
      if (applies && target && slots && target.currentVersion === context.target?.version) {
        const edited = addVersion(target, slots, 'GPT 續聊', card.reason);
        next = { ...next, proposals: next.proposals.map((p) => p === target ? edited : p) };
      } else {
        reply += '\n原搭配版本或衣櫃已變更，這次回覆可供參考。';
      }
    } else if (kind === 'generate' && !applies) {
      reply += '\n等待期間已開啟另一套搭配，本輪回覆保留在對話中。';
    }
    next = appendChatMessage(next, pending, 'gpt', reply);
  }

  if (!chatFinished(status)) return pending.accepted ? next : { ...next, workerChat: { ...pending, accepted: true } };
  if (status.gpt?.state === 'error') {
    next = appendChatMessage(next, pending, 'status', (status.gpt.error || 'GPT 這輪未能完成') + '。請重新送出。');
  } else if (kind === 'generate' && status.gemini?.state === 'error') {
    next = appendChatMessage(next, pending, 'consensus', '共識暫缺。' + (status.gemini.error || 'Gemini 尚未能完成本輪比對。'));
  } else if (kind === 'generate' && result && status.gemini?.state === 'ok') {
    const shared = next.run?.workerId === status.id ? status.consensus.flatMap((index) => {
      const card = result.proposals[index];
      if (!card || !next.proposals.some((p) => p.proposalId === primaryId(pending, index))) return [];
      const slots = resolvedSlots(card.slots, next);
      if (!slots) return [];
      const code = '共識 #' + (status.consensus.indexOf(index) + 1);
      return [{ ...resultCard(pending, card, slots, index), proposalId: status.id + '/consensus/' + index, group: 'consensus' as const, code }];
    }) : [];
    if (shared.length) next = { ...next, proposals: [...next.proposals, ...shared] };
    next = appendChatMessage(next, pending, 'consensus', shared.length
      ? '已補上 ' + shared.length + ' 套共識搭配，可在右側另選。'
      : status.consensus.length ? '這輪有共識。原搭配或衣櫃已變更，摘要保留在對話。' : '這輪沒有高度重疊的搭配。');
  }
  return { ...next, workerChat: undefined };
}
