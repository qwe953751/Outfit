import { normalizeDrive } from '../cloud/client.ts';
import type { AppData, ChatMessage, CloudLink, OutfitFeedback, OutfitProposal, SiteNote, UserProfile, WearLog, Workspace } from '../types';
import { DEFAULT_PROFILE, demoWorkspace, emptyWorkspace, GUEST_PROFILE, isGuest, localTime } from './workspace.ts';
import { normalizeOutfitPrompt } from './outfitPrompt.ts';
import { isSiteNote } from './notes.ts';
import { emptyRows } from '../cloud/rows.ts';
import { CHAT_CONTRACT } from '../../supabase/functions/outfit-sync/chat-contract.mjs';

/** 舊版示範用的聊天與測試衣櫃，不是使用者寫的，遷移時不帶過來。 */
const V1_SEED_MESSAGES = new Set(['MSG-01', 'MSG-02', 'AMB-MSG-1']);
const V1_AMBER_SEED_ITEMS = new Set(['AMB-0001', 'AMB-0002']);

/** v5 以前雲端帳號固定是 Frank 的，舊的連結和預設使用者都屬於它。 */
const V4_CLOUD_EMAIL = 'frank@outfit.local';

type Loose = Record<string, unknown>;
const isObject = (v: unknown): v is Loose => typeof v === 'object' && v !== null && !Array.isArray(v);
const list = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);
const text = (v: unknown) => (typeof v === 'string' ? v : '');

const toPending = (v: unknown) => isObject(v) && isObject(v.input) && typeof v.input.id === 'string' && typeof v.startedAt === 'string' &&
  Array.isArray(v.input.photos) && isObject(v.input.context) ? v as unknown as NonNullable<Workspace['workerChat']> : undefined;

function toProfile(raw: Loose): UserProfile {
  const displayName = String(raw.displayName || '未命名衣櫃');
  return {
    profileId: String(raw.profileId),
    displayName,
    avatarInitials: String(raw.avatarInitials || displayName.slice(0, 2).toUpperCase()),
  };
}

function cleanMessages(raw: unknown): ChatMessage[] {
  return list<ChatMessage>(raw)
    .filter((m) => m && !V1_SEED_MESSAGES.has(m.id))
    .map(({ id, role, text, timestamp, boundProposalCode }) => ({
      id,
      role,
      text,
      timestamp,
      boundProposalCode,
    }));
}

/**
 * schemaVersion 1（frankItems／amberItems 兩組固定欄位）→ 每位使用者一份 workspace。
 * 單品、靈感、搭配、實穿、偏好全部保留；寫死的提案與虛構潮流來源不帶過來，改由引擎重新產生。
 */
function fromV1(raw: Loose): AppData {
  const profiles = list<Loose>(raw.profiles)
    .filter((p) => isObject(p) && p.profileId)
    .map(toProfile);
  if (!profiles.some((p) => p.profileId === DEFAULT_PROFILE.profileId)) {
    profiles.unshift(DEFAULT_PROFILE);
  }

  const workspaces: Record<string, Workspace> = {};
  for (const p of profiles) workspaces[p.profileId] = emptyWorkspace();

  workspaces[DEFAULT_PROFILE.profileId] = {
    ...emptyWorkspace(),
    items: list(raw.frankItems),
    inspirations: list(raw.frankInspirations),
    constraints: list(raw.frankConstraints),
    messages: cleanMessages(raw.frankMessages),
    preferences: list(raw.frankPreferences),
    savedOutfits: list(raw.frankSavedOutfits),
    wearLogs: list<WearLog>(raw.frankWearLogs),
  };

  const amberItems = list<{ itemId: string }>(raw.amberItems);
  const amberTouched =
    amberItems.some((i) => !V1_AMBER_SEED_ITEMS.has(i.itemId)) ||
    cleanMessages(raw.amberMessages).length > 0;
  if (amberTouched) {
    if (!workspaces['USR-AMBER']) {
      profiles.push({ profileId: 'USR-AMBER', displayName: 'Amber', avatarInitials: 'AM' });
    }
    workspaces['USR-AMBER'] = {
      ...emptyWorkspace(),
      items: amberItems as Workspace['items'],
      constraints: list(raw.amberConstraints),
      messages: cleanMessages(raw.amberMessages),
    };
  } else {
    delete workspaces['USR-AMBER'];
  }

  const kept = profiles.filter((p) => workspaces[p.profileId]);
  const current = String(raw.currentUserId || '');
  return {
    schemaVersion: 8,
    savedAt: String(raw.savedAt || ''),
    currentUserId: workspaces[current] ? current : DEFAULT_PROFILE.profileId,
    profiles: kept,
    workspaces,
    notes: [],
  };
}

function fromWorkspaces(raw: Loose): AppData | null {
  if (!isObject(raw.workspaces)) return null;
  const profiles = list<Loose>(raw.profiles)
    .filter((p) => isObject(p) && p.profileId)
    .map(toProfile);
  if (profiles.length === 0) return null;

  const workspaces: Record<string, Workspace> = {};
  for (const p of profiles) {
    const ws = raw.workspaces[p.profileId];
    const base = emptyWorkspace();
    if (!isObject(ws)) {
      workspaces[p.profileId] = base;
      continue;
    }
    const { workerChat: storedChat, chatRetry: storedRetry, outfitPrompt: storedPrompt, ...stored } = ws;
    const outfitPrompt = normalizeOutfitPrompt(storedPrompt);
    const workerChat = toPending(storedChat);
    const chatRetry = toPending(storedRetry);
    // v7 以前的內容不符合現在的派工格式。已被後端接受的可以續查，還沒送到的請使用者重新送出。
    const resumable = workerChat && (workerChat.accepted || workerChat.input.contract === CHAT_CONTRACT);
    workspaces[p.profileId] = {
      ...base,
      ...(stored as Partial<Workspace>),
      ...(resumable ? { workerChat } : {}),
      ...(chatRetry?.input.contract === CHAT_CONTRACT ? { chatRetry } : {}),
      ...(outfitPrompt ? { outfitPrompt } : {}),
      items: list(ws.items),
      inspirations: list(ws.inspirations),
      constraints: list(ws.constraints),
      proposals: list<OutfitProposal & { feedback?: OutfitFeedback }>(ws.proposals)
        .map(({ feedback, ...proposal }) => feedback ? {
          ...proposal,
          versions: proposal.versions.map((v) =>
            v.version === proposal.currentVersion ? { ...v, feedback: v.feedback ?? feedback } : v
          ),
        } : proposal),
      messages: [
        ...list<ChatMessage>(ws.messages),
        ...(workerChat && !resumable ? [{
          id: workerChat.input.id + '/status', role: 'agent' as const, author: 'status' as const,
          text: '網站已更新，上一個問題還沒送出。請重新送出。', timestamp: localTime(),
        }] : []),
      ],
      preferences: list(ws.preferences),
      savedOutfits: list(ws.savedOutfits),
      wearLogs: list(ws.wearLogs),
    };
  }
  const current = String(raw.currentUserId || '');
  return {
    schemaVersion: 8,
    savedAt: String(raw.savedAt || ''),
    currentUserId: workspaces[current] ? current : profiles[0].profileId,
    profiles,
    workspaces,
    notes: list<unknown>(raw.notes).filter(isSiteNote),
    city: isObject(raw.city) ? (raw.city as unknown as AppData['city']) : undefined,
  };
}


function toLink(raw: Loose, legacy: boolean): CloudLink {
  return {
    email: text(raw.email) || V4_CLOUD_EMAIL,
    // v4 以前只有 Frank 能登入。
    role: raw.role === 'owner' || raw.role === 'member' ? raw.role : legacy ? 'owner' : 'member',
    loginId: text(raw.loginId),
    access: text(raw.access),
    refresh: text(raw.refresh),
    name: text(raw.name),
    sheetUrl: text(raw.sheetUrl),
    base: isObject(raw.base) ? (raw.base as unknown as CloudLink['base']) : emptyRows(),
    lastSyncAt: text(raw.lastSyncAt) || undefined,
    ...(isObject(raw.chat) && typeof raw.chat.contract === 'number'
      ? { chat: { contract: raw.chat.contract, photos: raw.chat.photos === true } } : {}),
    // 雲端硬碟連結狀態以後端為準，這裡只是畫面用的快取；格式不對就當作不知道，等下次向後端確認。
    ...(isObject(raw.drive) && typeof raw.drive.linked === 'boolean'
      ? {
          drive: normalizeDrive({
            linked: raw.drive.linked,
            mode: text(raw.drive.mode),
            folderUrl: text(raw.drive.folderUrl),
            ready: raw.drive.ready === true,
          }),
        }
      : {}),
  };
}

/**
 * 每位使用者都是一個帳號，沒登入時是訪客。
 * v4 以前（legacy）：雲端帳號固定是 Frank 的，有連結的使用者（或原本的預設使用者）對應到帳號 frank；
 * 其他沒有帳號的使用者連同資料一起移除（使用者 2026-12-12 決定）。沒登入中的帳號就從訪客開始。
 */
function withAccounts(data: AppData, rawCloud: unknown, legacy: boolean): AppData {
  const links: Record<string, CloudLink> = {};
  if (isObject(rawCloud)) {
    for (const [id, link] of Object.entries(rawCloud)) {
      if (data.workspaces[id] && !isGuest(id) && isObject(link)) links[id] = toLink(link, legacy);
    }
  }
  if (legacy) {
    const linked = Object.keys(links);
    const frank = linked.includes(data.currentUserId)
      ? data.currentUserId
      : linked[0] ?? (data.workspaces[DEFAULT_PROFILE.profileId] ? DEFAULT_PROFILE.profileId : undefined);
    for (const id of linked) if (id !== frank) delete links[id];
    if (frank && !links[frank]) {
      links[frank] = { email: V4_CLOUD_EMAIL, role: 'owner', loginId: '', access: '', refresh: '', name: '', sheetUrl: '', base: emptyRows() };
    }
  }
  // 同一個帳號只對應一位使用者。
  const seen = new Set<string>();
  for (const [id, link] of Object.entries(links)) {
    const email = link.email.trim().toLowerCase();
    if (seen.has(email)) delete links[id];
    seen.add(email);
  }
  const profiles = [GUEST_PROFILE, ...data.profiles.filter((p) => links[p.profileId])];
  const workspaces: Record<string, Workspace> = { [GUEST_PROFILE.profileId]: data.workspaces[GUEST_PROFILE.profileId] ?? demoWorkspace() };
  for (const p of profiles) workspaces[p.profileId] ??= data.workspaces[p.profileId];
  const current = data.currentUserId;
  const keep = legacy ? Boolean(links[current]?.loginId) : Boolean(workspaces[current]);
  return {
    ...data,
    profiles,
    workspaces,
    cloud: Object.keys(links).length ? links : undefined,
    currentUserId: keep ? current : GUEST_PROFILE.profileId,
  };
}

const parse = (raw: Loose): AppData | null => {
  if ([2, 3, 4, 5, 6, 7, 8].some((version) => raw.schemaVersion === version)) return fromWorkspaces(raw);
  if (raw.schemaVersion === 1 && Array.isArray(raw.frankItems)) return fromV1(raw);
  return null;
};

/** 讀取任何版本的快照；格式不符回 null，呼叫端不可拿它覆蓋現有資料。 */
export function normalizeSnapshot(raw: unknown): AppData | null {
  if (!isObject(raw)) return null;
  const data = parse(raw);
  return data && withAccounts(data, raw.cloud, ![5, 6, 7, 8].some((version) => raw.schemaVersion === version));
}

/** 備份檔只還原一位使用者的衣櫃（舊版多人備份取當時使用中的那位）和筆記；帳號不跟著備份檔走。 */
export function backupContents(raw: unknown): { workspace: Workspace; notes: SiteNote[] } | null {
  if (!isObject(raw)) return null;
  const data = parse(raw);
  const workspace = data && (data.workspaces[data.currentUserId] ?? Object.values(data.workspaces)[0]);
  if (!workspace) return null;
  const { workerChat: _pending, chatRetry: _retry, ...rest } = workspace;
  return { workspace: rest, notes: data.notes };
}
