import type { AppData, ChatMessage, OutfitFeedback, OutfitProposal, UserProfile, WearLog, Workspace } from '../types';
import { DEFAULT_PROFILE, emptyWorkspace } from './workspace.ts';
import { isSiteNote } from './notes.ts';

/** 舊版示範用的聊天與測試衣櫃，不是使用者寫的，遷移時不帶過來。 */
const V1_SEED_MESSAGES = new Set(['MSG-01', 'MSG-02', 'AMB-MSG-1']);
const V1_AMBER_SEED_ITEMS = new Set(['AMB-0001', 'AMB-0002']);

type Loose = Record<string, unknown>;
const isObject = (v: unknown): v is Loose => typeof v === 'object' && v !== null && !Array.isArray(v);
const list = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);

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
    schemaVersion: 4,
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
    workspaces[p.profileId] = {
      ...base,
      ...(ws as Partial<Workspace>),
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
      messages: list(ws.messages),
      preferences: list(ws.preferences),
      savedOutfits: list(ws.savedOutfits),
      wearLogs: list(ws.wearLogs),
    };
  }
  const current = String(raw.currentUserId || '');
  return {
    schemaVersion: 4,
    savedAt: String(raw.savedAt || ''),
    currentUserId: workspaces[current] ? current : profiles[0].profileId,
    profiles,
    workspaces,
    notes: list<unknown>(raw.notes).filter(isSiteNote),
    cloud: isObject(raw.cloud) ? (raw.cloud as unknown as AppData['cloud']) : undefined,
    city: isObject(raw.city) ? (raw.city as unknown as AppData['city']) : undefined,
  };
}

/** 讀取任何版本的快照或備份檔；格式不符回 null，呼叫端不可拿它覆蓋現有資料。 */
export function normalizeSnapshot(raw: unknown): AppData | null {
  if (!isObject(raw)) return null;
  if (raw.schemaVersion === 2 || raw.schemaVersion === 3 || raw.schemaVersion === 4) return fromWorkspaces(raw);
  if (raw.schemaVersion === 1 && Array.isArray(raw.frankItems)) return fromV1(raw);
  return null;
}
