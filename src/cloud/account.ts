import type { AppData, CloudLink, UserProfile, Workspace } from '../types';
import { demoWorkspace, emptyWorkspace, GUEST_PROFILE, isGuest, nextId, removeDemoContent } from '../state/workspace.ts';
import { emptyRows } from './rows.ts';
import { normalizeDrive, type DirectoryEntry, type LoginResult, type Me } from './client.ts';

/**
 * 使用者與帳號：
 * - 沒登入就是訪客（每台都有、不用密碼、示範資料、只存在這台）。
 * - 其他使用者都是一個帳號（帳號＋密碼，存在 Supabase Auth），這台記得上次登入的是誰，開站自動登入。
 * - 一台同時只有一個帳號登入中；切換到別的帳號要輸入那個帳號的密碼，原本的登出。
 * - 帳號有沒有綁定試算表是另一回事：沒綁定時衣櫃只存在這台。
 */
const sameEmail = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const sheetKey = (url: string) => /\/spreadsheets\/d\/([^/?#]+)/.exec(url)?.[1] ?? url;
export const initials = (name: string) => name.trim().slice(0, 2).toUpperCase() || '?';

/** 這個帳號在這台的使用者編號。 */
export function profileOf(data: AppData, email: string): string | undefined {
  return Object.entries(data.cloud ?? {}).find(([id, link]) => data.workspaces[id] && sameEmail(link.email, email))?.[0];
}

/** 目前使用者是帳號、但這台的登入已失效（被登出、改密碼、權限被移除）：要重新輸入密碼或改用訪客。 */
export function needsLogin(data: AppData): boolean {
  const link = data.cloud?.[data.currentUserId];
  return Boolean(link && !link.loginId);
}

export const signedOut = (link: CloudLink): CloudLink => ({ ...link, loginId: '', access: '', refresh: '' });

export function blankLink(email: string, role: CloudLink['role']): CloudLink {
  return { email, role, loginId: '', access: '', refresh: '', name: '', sheetUrl: '', base: emptyRows() };
}

/** 換了綁定的試算表時從頭比對（不拿另一份的基準去判斷刪除）；剛綁定時示範資料不上傳，從衣櫃移除。 */
function withSheet(prev: AppData, profileId: string, link: CloudLink, sheet: { name: string; sheetUrl: string }): AppData {
  const changed = sheetKey(sheet.sheetUrl) !== sheetKey(link.sheetUrl);
  const ws = prev.workspaces[profileId] ?? emptyWorkspace();
  return {
    ...prev,
    workspaces: { ...prev.workspaces, [profileId]: changed && sheet.sheetUrl ? removeDemoContent(ws) : ws },
    cloud: {
      ...prev.cloud,
      [profileId]: {
        ...link,
        name: sheet.name || (changed ? '' : link.name),
        sheetUrl: sheet.sheetUrl,
        base: changed ? emptyRows() : link.base,
        lastSyncAt: changed ? undefined : link.lastSyncAt,
      },
    },
  };
}

/**
 * 登入成功：這個帳號成為目前使用者，其他帳號都登出（切回去要再輸入密碼）。
 * 這台第一次登入的帳號新增一位使用者：有綁定試算表的從空衣櫃開始、等同步下來；沒綁定的從示範資料開始。
 */
export function signIn(prev: AppData, result: LoginResult): AppData {
  let profileId = profileOf(prev, result.email);
  let next: AppData = prev;
  if (!profileId) {
    profileId = nextId('USR', prev.profiles.map((p) => p.profileId));
    next = {
      ...prev,
      profiles: [...prev.profiles, { profileId, displayName: result.name, avatarInitials: initials(result.name) }],
      workspaces: { ...prev.workspaces, [profileId]: result.sheetUrl ? emptyWorkspace() : demoWorkspace() },
    };
  }
  const cloud = Object.fromEntries(Object.entries(next.cloud ?? {}).map(([id, link]) => [id, signedOut(link)]));
  const link: CloudLink = {
    ...(cloud[profileId] ?? blankLink(result.email, result.role)),
    email: result.email,
    role: result.role,
    workerEnabled: result.workerEnabled === true,
    ...(result.drive ? { drive: normalizeDrive(result.drive) } : {}),
    access: result.access,
    refresh: result.refresh,
    loginId: crypto.randomUUID(),
  };
  return withSheet({ ...next, cloud, currentUserId: profileId }, profileId, link, { name: '', sheetUrl: result.sheetUrl });
}

/** 開站時問到的最新帳號資料（角色、綁定的試算表可能在別台改過）。 */
export function applyMe(prev: AppData, profileId: string, me: Me): AppData {
  const link = prev.cloud?.[profileId];
  if (!link) return prev;
  return withSheet(prev, profileId, { ...link, role: me.role, workerEnabled: me.workerEnabled === true, ...(me.drive ? { drive: normalizeDrive(me.drive) } : {}) }, { name: '', sheetUrl: me.sheetUrl });
}

/** 連結或解除這位使用者的 Google 雲端硬碟。 */
export function setDrive(prev: AppData, profileId: string, drive: NonNullable<CloudLink['drive']>): AppData {
  const link = prev.cloud?.[profileId];
  return link ? { ...prev, cloud: { ...prev.cloud, [profileId]: { ...link, drive } } } : prev;
}

/** 綁定或解除（網址空字串）這位使用者的試算表。 */
export function setSheet(prev: AppData, profileId: string, sheet: { name: string; sheetUrl: string }): AppData {
  const link = prev.cloud?.[profileId];
  return link ? withSheet(prev, profileId, link, sheet) : prev;
}

/** 登出目前的帳號，改用訪客；這位使用者的資料留在這台，切回來要輸入密碼。 */
export function signOut(prev: AppData): AppData {
  const cloud = Object.fromEntries(Object.entries(prev.cloud ?? {}).map(([id, link]) => [id, signedOut(link)]));
  return { ...prev, cloud, currentUserId: GUEST_PROFILE.profileId };
}

/** 帳號刪除後，把這位使用者和他在這台的資料一起移除。 */
export function forget(prev: AppData, profileId: string): AppData {
  const { [profileId]: _link, ...cloud } = prev.cloud ?? {};
  const { [profileId]: _ws, ...workspaces } = prev.workspaces;
  return {
    ...prev,
    profiles: prev.profiles.filter((p) => p.profileId !== profileId),
    workspaces,
    cloud,
    currentUserId: prev.currentUserId === profileId ? GUEST_PROFILE.profileId : prev.currentUserId,
  };
}

export interface SwitcherRow {
  key: string;
  name: string;
  initials: string;
  detail: string;
  guest: boolean;
  isCurrent: boolean;
  email?: string;
  role?: 'owner' | 'member';
}

/**
 * 切換畫面的清單：訪客，再來是後端的每個帳號（這台登入過的沿用本機名稱），
 * 最後是讀不到清單時這台記得的帳號。別人的衣櫃要輸入密碼才看得到，連件數都不顯示。
 */
export function switcherRows(
  profiles: UserProfile[],
  workspaces: Record<string, Workspace>,
  currentId: string,
  accounts: NonNullable<AppData['cloud']>,
  directory: DirectoryEntry[] | null
): SwitcherRow[] {
  const local = (p: UserProfile): SwitcherRow => {
    const link = accounts[p.profileId];
    const isCurrent = p.profileId === currentId;
    const ws = workspaces[p.profileId];
    const guest = isGuest(p.profileId);
    const account = link?.email.split('@')[0];
    return {
      key: guest ? 'guest' : link!.email.toLowerCase(),
      name: p.displayName,
      initials: p.avatarInitials,
      guest,
      isCurrent,
      email: link?.email,
      role: link?.role,
      detail: guest
        ? `不用密碼 · 只存在這台 · ${ws?.items.length ?? 0} 件單品`
        : isCurrent
          ? `帳號 ${account} · ${ws?.items.length ?? 0} 件單品 · ${link?.sheetUrl ? '已綁定試算表' : '只存在這台'}`
          : `帳號 ${account}`,
    };
  };
  const rows = profiles.filter((p) => isGuest(p.profileId) || accounts[p.profileId]).map(local);
  const guestRows = rows.filter((r) => r.guest);
  const known = new Map(rows.filter((r) => !r.guest).map((r) => [r.key, r]));
  const listed = (directory ?? []).map((entry): SwitcherRow => {
    const email = `${entry.account}@outfit.local`.toLowerCase();
    const mine = known.get(email);
    known.delete(email);
    return mine
      ? { ...mine, role: entry.role }
      : { key: email, name: entry.name, initials: initials(entry.name), detail: `帳號 ${entry.account}`, guest: false, isCurrent: false, email, role: entry.role };
  });
  // 清單讀到了卻沒有的本機帳號（已被刪除）仍列出，登入時會看到原因；目前使用者永遠排最前面。
  const all = [...guestRows, ...listed, ...known.values()];
  return [...all.filter((r) => r.isCurrent), ...all.filter((r) => !r.isCurrent)];
}
