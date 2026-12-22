import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  ChatMessage,
  InspirationItem,
  IntakeDraft,
  IntakeFields,
  IntakeLink,
  NavPage,
  OutfitProposal,
  OutfitSlot,
  PreferenceRule,
  SavedOutfit,
  SelectionRole,
  WardrobeItem,
  WeatherData,
  WearLog,
  Workspace,
} from './types';
import { AppShell, DeviceTier } from './components/AppShell';
import { WardrobeView } from './components/WardrobeView';
import { WorkbenchView, type SendOptions } from './components/WorkbenchView';
import { IntakeAndMatchView, NewItemDraft } from './components/IntakeAndMatchView';
import { InspirationView, type InspirationDraft, type InspirationPhoto } from './components/InspirationView';
import { ArchiveDiaryView } from './components/ArchiveDiaryView';
import { NotesView } from './components/NotesView';
import { saveSiteNote } from './state/notes';
import { DEFAULT_OUTFIT_PROMPT, normalizeOutfitPrompt } from './state/outfitPrompt';
import {
  ItemDetailModal,
  PreferenceConfirmModal,
  UnownedItemModal,
  type PendingItemPhotoAction,
} from './components/Modals';
import {
  buildFallbackWeather,
  CITY_PRESETS,
  CityPreset,
  fetchWeatherByCoords,
  reverseGeocodeCity,
} from './utils/weather';
import type { ProcessedPhoto } from './utils/assets';
import { buildBackup, pendingPhoto, readBackup, requestPersistentStorage } from './utils/storage';
import { useAppData } from './state/useAppData';
import { useCloudSync } from './cloud/useCloudSync';
import { appendChatMessage, CHAT_LIFETIME, chatInput, MAX_CHAT_PROMPT, retryChat, type PendingChat } from './cloud/chat';
import { describeRound, planRound, roundBlock, type RoundRequest } from './cloud/round';
import { CHAT_CONTRACT } from '../supabase/functions/outfit-sync/chat-contract.mjs';
import { useWorkerChat } from './cloud/useWorkerChat';
import { forget, needsLogin, profileOf, signIn, signOut } from './cloud/account';
import { accountEmail, accountOf, directory, login, register, session, type NewAccount } from './cloud/client';
import { emptyRows } from './cloud/rows';
import { AccountModal } from './components/AccountModal';
import { LoginGate } from './components/LoginGate';
import {
  allPhotoIds,
  emptyWorkspace,
  hasDemoContent,
  hasPendingSlots,
  initialAppData,
  isGuest,
  localDate,
  localTime,
  nextId,
  outfitsWithInspirationCounts,
  referencedItemIds,
  removeDemoContent,
  removeItemPhoto,
  startConversation,
} from './state/workspace';
import { asksForOutfit, detectOccasion, generateProposals, StyleContext } from './engine/stylist';
import { adjustProposal, SLOT_CATEGORY } from './engine/followup';

const notesTab = new URLSearchParams(window.location.search).get('notesTab');

/**
 * 帳號的照片：縮小版和原圖一起存進這台，原圖等同步時上傳到使用者的 Google 雲端硬碟，上傳後就從這台刪掉。
 * 訪客沒有雲端硬碟，原圖留著也傳不出去，只存縮小版。
 */
const photoPreparer = (keepOriginal: boolean) => ({ blob, original, mimeType, originalFilename }: ProcessedPhoto) => ({
  ...pendingPhoto(blob, keepOriginal ? original : undefined), mimeType, originalFilename,
});

const visibleVersion = (p: OutfitProposal) =>
  p.versions.find((v) => v.version === p.currentVersion) ?? p.versions[0];

const message = (role: ChatMessage['role'], text: string, code?: string): ChatMessage => ({
  id: `MSG-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
  role,
  text,
  timestamp: localTime(),
  boundProposalCode: code,
});

/** 影響推薦的條件。天氣用整數溫度與是否有雨，避免小數變動就重算。 */
function conditionKey(ws: Workspace, weather: WeatherData): string {
  const inspiration = ws.inspirations.find((i) => i.inspirationId === ws.attachedInspirationId);
  return JSON.stringify([
    ws.occasion,
    ws.manualTemperature ?? weather.apparentTemp,
    weather.precipProb >= 45,
    weather.weatherCode >= 51,
    ws.constraints,
    inspiration && [inspiration.inspirationId, inspiration.title, inspiration.notes, inspiration.tags],
    ws.preferences.filter((p) => p.enabled).map((p) => [p.rule, p.occasion]),
    ws.items.map((i) => [i.itemId, i.name, i.category, i.colorHex, i.fit, i.wearStatus, i.material, i.tags, i.lastWorn]),
    ws.wearLogs.slice(0, 20).map((log) => [log.wearId, log.comfort, log.occasion]),
  ]);
}

function styleContext(ws: Workspace, weather: WeatherData, prompt: string): StyleContext {
  return {
    occasion: ws.occasion,
    prompt,
    weather: { ...weather, apparentTemp: ws.manualTemperature ?? weather.apparentTemp },
    preferences: ws.preferences,
    inspiration: ws.inspirations.find((i) => i.inspirationId === ws.attachedInspirationId),
    wearLogs: ws.wearLogs,
    today: localDate(),
  };
}

/** 重新產生兩組提案；條件互相衝突時清空並把原因寫進 notes。 */
function regenerate(ws: Workspace, weather: WeatherData, prompt: string): Workspace {
  const r = generateProposals(ws.items, ws.constraints, styleContext(ws, weather, prompt), localTime());
  const first = r.proposals.find((p) => p.group === 'my_wardrobe') ?? r.proposals[0];
  return {
    ...ws,
    proposals: r.proposals,
    selectedProposalId: first?.proposalId,
    run: {
      occasion: ws.occasion,
      inspirationId: ws.attachedInspirationId ?? null,
      prompt,
      conditionKey: conditionKey(ws, weather),
      createdAt: new Date().toISOString(),
      closetNote: r.closetNote,
      notes: [...r.conflicts, ...r.notes],
    },
  };
}

const untouched = (ws: Workspace) =>
  !ws.run?.reopenedOutfitId && ws.proposals.every((p) => p.versions.length === 1 && !p.versions[0]?.feedback);

function addVersion(
  p: OutfitProposal,
  slots: OutfitSlot[],
  changeNote: string,
  reason?: string
): OutfitProposal {
  const current = visibleVersion(p);
  const version = p.versions.length + 1;
  return {
    ...p,
    currentVersion: version,
    versions: [
      ...p.versions,
      {
        version,
        slots,
        changeNote: `v${p.currentVersion} → v${version}｜${changeNote}`,
        reason: reason ?? current.reason,
        summary: slots.map((s) => s.label).join('＋'),
        timestamp: localTime(),
      },
    ],
  };
}

function linkIntake(ws: Workspace, target: IntakeLink | undefined, item: WardrobeItem): Workspace {
  if (!target) return ws;
  const replace = (slots: OutfitSlot[]) => {
    const original = slots[target.index];
    if (!original || original.slot !== target.slot.slot ||
        original.status !== target.slot.status || original.label !== target.slot.label) return null;
    if (item.category !== SLOT_CATEGORY[original.slot] || item.wearStatus !== '可穿') {
      throw new Error('請選擇符合原部位且目前可穿的單品');
    }
    if (slots.some((s) => s.itemId === item.itemId)) throw new Error('這件單品已在同一套搭配中');
    return slots.map((s, i): OutfitSlot => i === target.index
      ? { slot: s.slot, itemId: item.itemId, label: item.name, status: 'in_closet' }
      : s);
  };
  if (target.source === 'outfit') {
    const outfit = ws.savedOutfits.find((o) => o.outfitId === target.id);
    const slots = outfit && replace(outfit.slots);
    if (!slots) throw new Error('原搭配已變更，請從搭配卡重新開啟入庫');
    return { ...ws, savedOutfits: ws.savedOutfits.map((o) => o === outfit ? { ...o, slots } : o) };
  }
  const proposal = ws.proposals.find((p) => p.proposalId === target.id);
  const version = proposal && visibleVersion(proposal);
  const slots = version?.version === target.version && ws.run?.createdAt === target.runAt && version
    ? replace(version.slots) : null;
  if (!proposal || !slots) throw new Error('原搭配已變更，請從搭配卡重新開啟入庫');
  return {
    ...ws,
    proposals: ws.proposals.map((p) => p === proposal ? addVersion(p, slots, '已正式入庫：' + item.name) : p),
  };
}

export function App() {
  const { data, getData, setData, status, saveStatus, commitWorkspace, commit } = useAppData();
  const [windowWidth, setWindowWidth] = useState(window.innerWidth);
  const [activePage, setActivePage] = useState<NavPage>(notesTab === 'my' || notesTab === 'exceptions' ? 'notes' : 'workbench');
  const [intakeLink, setIntakeLink] = useState<IntakeLink>();
  const [focusedInspirationId, setFocusedInspirationId] = useState<string>();

  const [weather, setWeather] = useState<WeatherData>(() => buildFallbackWeather(CITY_PRESETS[0]));
  const [weatherLoading, setWeatherLoading] = useState(false);
  const [weatherGeoError, setWeatherGeoError] = useState<string | null>(null);
  const weatherRequest = useRef(0);

  const [activeItemId, setActiveItemId] = useState<string | null>(null);
  const [pendingItemPhotoAction, setPendingItemPhotoAction] = useState<PendingItemPhotoAction | null>(null);
  const [unownedTarget, setUnownedTarget] = useState<{
    proposalId: string;
    slotIndex: number;
    slot: OutfitSlot;
    version: number;
    runAt?: string;
  } | null>(null);
  const [accountOpen, setAccountOpen] = useState(false);
  const [prefDraft, setPrefDraft] = useState<{
    rule: string; occasion: string; source?: string; preferenceId?: string;
  } | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const profile = data.profiles.find((p) => p.profileId === data.currentUserId) ?? data.profiles[0];
  const profileId = profile.profileId;
  const preparePhoto = photoPreparer(!isGuest(profileId));
  const ws = data.workspaces[profileId] ?? emptyWorkspace();
  const save = useCallback((fn: (w: Workspace) => Workspace, photos?: ReturnType<typeof pendingPhoto>[]) =>
    commitWorkspace(profileId, fn, photos), [commitWorkspace, profileId]);
  const update = useCallback((fn: (w: Workspace) => Workspace) => {
    void save(fn).catch(() => undefined);
  }, [save]);

  useEffect(() => {
    setActiveItemId(null);
    setPendingItemPhotoAction(null);
    setPrefDraft(null);
    setUnownedTarget(null);
    setIntakeLink(undefined);
    setFocusedInspirationId(undefined);
  }, [profileId]);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 3600);
  }, []);
  const cloud = useCloudSync(data, commit, getData, profileId, status === 'ready', showToast);

  /* ---------- 天氣 ---------- */

  const loadCity = useCallback(
    async (
      city: { name: string; region?: string; lat: number; lon: number; fallbackPreset?: CityPreset },
      remember = true
    ) => {
      const request = ++weatherRequest.current;
      setWeatherLoading(true);
      setWeatherGeoError(null);
      if (remember) {
        const { name, region, lat, lon } = city;
        setData((prev) => ({ ...prev, city: { name, region, lat, lon } }));
      }
      try {
        const next = await fetchWeatherByCoords(city.lat, city.lon, city.name, city.region, 'city');
        if (request === weatherRequest.current) setWeather(next);
      } catch {
        if (request !== weatherRequest.current) return;
        const preset = city.fallbackPreset ?? CITY_PRESETS.find((c) => c.name === city.name);
        setWeather(
          buildFallbackWeather({
            ...(preset ?? CITY_PRESETS[0]),
            name: city.name,
            region: city.region || '',
            lat: city.lat,
            lon: city.lon,
          })
        );
        setWeatherGeoError('天氣連線失敗，目前顯示的是參考值，不是即時天氣。');
      } finally {
        if (request === weatherRequest.current) setWeatherLoading(false);
      }
    },
    [setData]
  );

  const locate = useCallback(
    (manual: boolean) => {
      const request = ++weatherRequest.current;
      const useDefaultCity = async (reason: string) => {
        if (request !== weatherRequest.current) return;
        const fallback = data.city ?? CITY_PRESETS[0];
        const loading = loadCity(fallback, false);
        const fallbackRequest = weatherRequest.current;
        await loading;
        if (manual && fallbackRequest === weatherRequest.current) {
          setWeatherGeoError((prev) => prev ? reason + ' ' + prev : reason);
        }
      };
      if (!navigator.geolocation) {
        void useDefaultCity('此瀏覽器不支援自動定位，請改用下方搜尋指定城市。');
        return;
      }
      setWeatherLoading(true);
      setWeatherGeoError(null);
      navigator.geolocation.getCurrentPosition(
        async ({ coords }) => {
          try {
            const place = await reverseGeocodeCity(coords.latitude, coords.longitude);
            if (request !== weatherRequest.current) return;
            const next = await fetchWeatherByCoords(
                coords.latitude,
                coords.longitude,
                place.cityName,
                place.region,
                'geolocation'
            );
            if (request !== weatherRequest.current) return;
            setWeather(next);
            if (manual) setData((prev) => ({ ...prev, city: undefined }));
          } catch {
            await useDefaultCity('已取得位置，但未能讀取當地天氣。');
          } finally {
            if (request === weatherRequest.current) setWeatherLoading(false);
          }
        },
        () => void useDefaultCity('無法取得裝置定位權限（請允許定位，或直接於下方指定城市）。'),
        { enableHighAccuracy: false, timeout: 7000, maximumAge: 10 * 60 * 1000 }
      );
    },
    [data.city, loadCity, setData]
  );

  // 開站時：有指定過城市就用它，否則自動定位。
  useEffect(() => {
    if (status !== 'ready') return;
    if (data.city) void loadCity(data.city, false);
    else locate(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 只在資料載入完成時執行一次
  }, [status]);

  useEffect(() => {
    const onResize = () => setWindowWidth(window.innerWidth);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const device: DeviceTier = windowWidth < 720 ? 'mobile' : windowWidth < 1024 ? 'tablet' : 'desktop';

  /* ---------- 搭配 ---------- */

  const currentKey = useMemo(() => conditionKey(ws, weather), [ws, weather]);
  const stale = ws.run?.conditionKey !== currentKey;

  // 後端支援這一版契約、也綁定了試算表才派工，否則照舊用搭配規則回覆。
  const workerMode = Boolean(cloud.link?.loginId && cloud.link.sheetUrl && cloud.link.chat?.contract === CHAT_CONTRACT);
  const workerProgress = useWorkerChat(ws.workerChat, cloud.link?.loginId, profileId, cloud.api, save, addVersion);
  const startingChat = useRef(false);

  // Worker 搭配等到使用者提問或重配才送出。
  useEffect(() => {
    if (status !== 'ready' || weatherLoading || !stale || !untouched(ws) || workerMode ||
        ws.workerChat || ws.run?.source === 'worker') return;
    update((w) => untouched(w) && w.run?.conditionKey !== conditionKey(w, weather)
      ? regenerate(w, weather, w.run?.prompt ?? '') : w);
  }, [status, weatherLoading, stale, ws, weather, update, workerMode]);

  /** 送出前的預覽和真正送出用同一個規劃，畫面上寫的範圍就是模型拿到的範圍。 */
  const prepareRound = (prompt: string, { targetId, ...options }: SendOptions) => {
    const proposal = targetId ? ws.proposals.find((p) => p.proposalId === targetId) : undefined;
    const request: RoundRequest = { ...options, prompt, target: proposal && { proposal, version: visibleVersion(proposal) } };
    const round = planRound(ws, request);
    const block = roundBlock(round, {
      synced: cloud.state.kind === 'idle' && Boolean(cloud.link?.lastSyncAt),
      photos: Boolean(cloud.link?.chat?.photos && cloud.link.drive?.ready),
    });
    return { round, block, text: describeRound(round) };
  };

  const sendToWorker = (prompt: string, options: SendOptions): boolean => {
    const { round, block } = prepareRound(prompt, options);
    if (block) {
      showToast(block.text);
      return false;
    }
    if (prompt.length > MAX_CHAT_PROMPT) {
      showToast('穿搭問題最多 1,200 字。');
      return false;
    }
    const occasion = round.target ? ws.occasion : detectOccasion(prompt, ws.occasion);
    const pending = {
      startedAt: new Date().toISOString(), originalRunAt: ws.run?.createdAt,
      conditionKey: conditionKey({ ...ws, occasion }, weather), targetId: options.targetId,
    };
    const id = crypto.randomUUID();
    startingChat.current = true;
    void save((w) => {
      if (w.workerChat) return w;
      const task: PendingChat = { ...pending, input: { ...chatInput(w, prompt, round, {
        occasion, temperature: ws.manualTemperature ?? weather.apparentTemp,
        temperatureSource: ws.manualTemperature !== undefined ? '手動' : weather.source === 'fallback' ? '參考' : '目前體感',
        precipProb: weather.precipProb, weather: weather.conditionLabel,
      }), id } };
      return appendChatMessage({ ...w, occasion, workerChat: task, chatRetry: undefined }, task, 'user', prompt);
    })
      .catch(() => showToast('無法保存這次提問，請重試。'))
      .finally(() => { startingChat.current = false; });
    return true;
  };

  const handleSendPrompt = (prompt: string, options: SendOptions = {}): boolean => {
    if (ws.workerChat || startingChat.current) return false;
    if (workerMode) return sendToWorker(prompt, options);

    const target = ws.proposals.find((p) => p.proposalId === (options.targetId ?? ws.selectedProposalId));
    const adjustment =
      target &&
      adjustProposal(prompt, target, ws.items, ws.constraints, styleContext(ws, weather, ws.run?.prompt ?? ''));

    if (target && adjustment) {
      update((w) => ({
        ...w,
        proposals: adjustment.slots
          ? w.proposals.map((p) =>
              p.proposalId === target.proposalId
                ? addVersion(p, adjustment.slots!, adjustment.changeNote!, adjustment.reason)
                : p
            )
          : w.proposals,
        messages: [
          ...w.messages,
          message('user', prompt, target.code),
          message('agent', adjustment.reply, target.code),
        ],
      }));
      return true;
    }

    if (!asksForOutfit(prompt)) {
      update((w) => ({
        ...w,
        messages: [...w.messages, message('user', prompt), message('agent',
          '模型未啟用，搭配規則看不懂這句，所以搭配沒有更動。可以問「明天開會怎麼穿」，或對選中的一套說「只換鞋」「這套下雨能穿嗎」。')],
      }));
      return true;
    }

    update((w) => {
      const next = regenerate({ ...w, occasion: detectOccasion(prompt, w.occasion) }, weather, prompt);
      const closet = next.proposals.filter((p) => p.group === 'my_wardrobe').length;
      const ideal = next.proposals.length - closet;
      const reply =
        next.proposals.length > 0
          ? `依「${next.occasion}」、${weather.cityName}${weather.source === 'fallback' ? '參考氣溫' : '目前體感'} ${weather.apparentTemp}°C、降雨 ${weather.precipProb}%，配好理想 ${ideal} 套、衣櫃 ${closet} 套。${next.run?.closetNote ?? ''}${next.run?.notes.join(' ') ?? ''}`
          : `還不能配：${next.run?.notes.join(' ')}`;
      return { ...next, messages: [...w.messages, message('user', prompt), message('agent', reply)] };
    });
    return true;
  };

  const replaceSlot = (proposalId: string, index: number, slot: OutfitSlot | null, note: string) =>
    update((w) => ({
      ...w,
      proposals: w.proposals.map((p) => {
        if (!unownedTarget || p.proposalId !== proposalId || p.currentVersion !== unownedTarget.version ||
            w.run?.createdAt !== unownedTarget.runAt) return p;
        const cur = visibleVersion(p);
        if (!cur.slots[index]) return p;
        if (slot?.itemId && (!w.items.some((i) => i.itemId === slot.itemId && i.wearStatus === '可穿') ||
            cur.slots.some((s, i) => i !== index && s.itemId === slot.itemId))) return p;
        return addVersion(p, cur.slots.flatMap((s, i) => i === index ? (slot ? [slot] : []) : [s]), note);
      }),
    }));

  const handleSaveProposal = async (p: OutfitProposal) => {
    const ver = visibleVersion(p);
    const occasion = ws.run?.occasion ?? ws.occasion;
    const inspirationId = ws.run && ws.run.inspirationId !== undefined
      ? ws.run.inspirationId ?? undefined : ws.attachedInspirationId;
    try {
      await save((w) => {
        if (ver.slots.some((s) => s.itemId && !w.items.some((i) => i.itemId === s.itemId))) {
          throw new Error('有單品已移除，請重新搭配');
        }
        const outfitId = nextId('OUT', w.savedOutfits.map((o) => o.outfitId));
        return outfitsWithInspirationCounts(w, [
        {
          outfitId,
          title: p.title,
          occasion,
          createdAt: localDate(),
          sourceGroup: p.group,
          inspirationId,
          slots: ver.slots,
          notes: ver.reason,
          wearCount: 0,
          feedback: ver.feedback,
        },
        ...w.savedOutfits,
        ]);
      });
      showToast(hasPendingSlots(ver.slots) ? '已存為搭配草稿' : '已存入我的搭配');
      return true;
    } catch (error) {
      showToast(error instanceof Error ? error.message : '搭配儲存失敗，請重試');
      return false;
    }
  };

  const setConstraint = (itemId: string, role: SelectionRole | null) =>
    update((w) => {
      const rest = w.constraints.filter((c) => c.itemId !== itemId);
      return { ...w, constraints: role ? [...rest, { itemId, role }] : rest };
    });

  /* ---------- 衣櫃 ---------- */

  const patchItem = (itemId: string, patch: Partial<WardrobeItem>) =>
    save((w) => ({
      ...w,
      items: w.items.map((i) => {
        if (i.itemId !== itemId) return i;
        const photos = patch.mainPhotoId ? i.photos.map((photo) =>
          photo.photoId === patch.mainPhotoId ? { ...photo, role: '主圖' as const } :
          photo.role === '主圖' ? { ...photo, role: '細節' as const } : photo
        ) : i.photos;
        return { ...i, ...patch, photos };
      }),
    }));

  const handleAddItems = async (drafts: NewItemDraft[], draftId?: string, link?: IntakeLink) => {
    const stored = drafts.map((d) => d.photos.map(preparePhoto));
    await save((w) => {
      const itemIds = w.items.map((i) => i.itemId);
      const photoIds = allPhotoIds(w);
      let photoOffset = 0;
      let itemOffset = 0;
      const appended = new Map<string, WardrobeItem>();
      const created = drafts.flatMap((d, n): WardrobeItem[] => {
        const existing = d.existingItemId && (appended.get(d.existingItemId) ?? w.items.find((i) => i.itemId === d.existingItemId));
        if (d.existingItemId && !existing) throw new Error('有要補照的原單品已移除，請重新選擇');
        if (!existing && (!d.name || !d.category)) throw new Error('新單品需要名稱與類別');
        const itemId = existing ? existing.itemId : nextId('ITM', itemIds, itemOffset++);
        const needsMainPhoto = !existing || existing.photos.length === 0;
        const photos = d.photos.map((ph, i) => ({
          photoId: nextId('PH', photoIds, photoOffset++),
          entityType: 'item' as const,
          entityId: itemId,
          url: stored[n][i].url,
          originalFilename: ph.originalFilename,
          mimeType: ph.mimeType,
          role: i === 0 && needsMainPhoto ? ('主圖' as const) : ('細節' as const),
        }));
        if (existing) {
          appended.set(itemId, {
            ...existing,
            mainPhotoId: needsMainPhoto ? photos[0]?.photoId ?? '' : existing.mainPhotoId,
            photos: [...existing.photos, ...photos],
          });
          return [];
        }
        return [{
          itemId,
          name: d.name,
          category: d.category,
          color: d.color,
          colorHex: d.colorHex,
          fit: d.fit,
          brand: d.brand,
          ...(d.collaboration ? { collaboration: d.collaboration } : {}),
          ...(d.productCode ? { productCode: d.productCode } : {}),
          size: d.size,
          material: d.material,
          location: d.location,
          ...(d.officialUrl ? { officialUrl: d.officialUrl } : {}),
          ownershipStatus: '已擁有',
          wearStatus: d.wearStatus,
          mainPhotoId: photos[0]?.photoId ?? '',
          photos,
          tags: d.tags,
          wearCount: 0,
        }];
      });
      return linkIntake({
        ...w, items: [...created, ...w.items.map((i) => appended.get(i.itemId) ?? i)],
        intakeDraft: w.intakeDraft?.id === draftId ? undefined : w.intakeDraft,
      }, link, created[0]);
    }, stored.flat());
    void requestPersistentStorage();
    showToast(drafts.length === 1 && !drafts[0].existingItemId
      ? `「${drafts[0].name}」已入庫` : `${drafts.length} 組照片已儲存`);
  };

  const handleAddPhotos = async (itemId: string, photos: ProcessedPhoto[], draftId?: string, link?: IntakeLink) => {
    const stored = photos.map(preparePhoto);
    await save((w) => {
      const item = w.items.find((i) => i.itemId === itemId);
      if (!item) throw new Error('原單品已移除，請重新選擇');
      const ids = allPhotoIds(w);
      const needsMainPhoto = item.photos.length === 0;
      const added = stored.map(({ url, originalFilename, mimeType }, n) => ({
        photoId: nextId('PH', ids, n), entityType: 'item' as const,
        entityId: itemId, url, originalFilename, mimeType,
        role: needsMainPhoto && n === 0 ? ('主圖' as const) : ('細節' as const),
      }));
      const next = linkIntake(w, link, item);
      return {
        ...next,
        intakeDraft: next.intakeDraft?.id === draftId ? undefined : next.intakeDraft,
        items: next.items.map((i) => i === item ? {
          ...i,
          mainPhotoId: needsMainPhoto ? added[0]?.photoId ?? '' : i.mainPhotoId,
          photos: [...i.photos, ...added],
        } : i),
      };
    }, stored);
    void requestPersistentStorage();
    showToast(`已把 ${photos.length} 張照片補到 ${itemId}`);
  };

  const handleDeleteItemPhoto = async (itemId: string, photoId: string) => {
    await save((w) => {
      const target = w.items.find((i) => i.itemId === itemId);
      if (!target) throw new Error('原單品已移除');
      const updated = removeItemPhoto(target, photoId);
      return updated === target
        ? w
        : { ...w, items: w.items.map((i) => (i.itemId === itemId ? updated : i)) };
    });
    showToast(`已刪除照片 ${photoId}`);
  };

  const handleSaveDraft = async (
    mode: IntakeDraft['mode'],
    entries: { fields: IntakeFields; photos: ProcessedPhoto[] }[],
    link?: IntakeLink
  ) => {
    const id = crypto.randomUUID?.() || String(Date.now());
    const stored = entries.map((entry) => entry.photos.map(preparePhoto));
    await save((w) => ({
      ...w,
      intakeDraft: {
        id, mode, link,
        entries: entries.map(({ fields }, n) => ({
          fields,
          photos: stored[n].map(({ url, originalFilename, mimeType }) => ({ url, originalFilename, mimeType })),
        })),
      },
    }), stored.flat());
    return id;
  };

  const handleDeleteItem = async (item: WardrobeItem) => {
    if (referencedItemIds(ws).has(item.itemId)) {
      showToast('這件出現在已存搭配或實穿紀錄，請改用「已封存」');
      return;
    }
    if (!window.confirm(`刪除「${item.name}」？刪除後無法復原。`)) return;
    try {
      await save((w) => {
        if (referencedItemIds(w).has(item.itemId)) {
          throw new Error('這件出現在已存搭配或實穿紀錄，請改用「已封存」');
        }
        return {
          ...w,
          items: w.items.filter((i) => i.itemId !== item.itemId),
          constraints: w.constraints.filter((c) => c.itemId !== item.itemId),
        };
      });
      setActiveItemId(null);
      showToast(`已刪除「${item.name}」`);
    } catch (error) {
      showToast(error instanceof Error ? error.message : '刪除失敗，請重試');
    }
  };

  const handleClearDemo = () => {
    if (!window.confirm('清空示範單品、靈感、搭配與紀錄？你自己新增或改過的資料會保留。')) return;
    update(removeDemoContent);
    showToast('示範資料已清空，可以開始建立自己的衣櫃');
  };

  /* ---------- 靈感與實穿 ---------- */

  const handleSaveInspiration = async (
    draft: InspirationDraft,
    photos: InspirationPhoto[],
    inspirationId?: string
  ) => {
    const prepared = new Map(photos.flatMap((p) => 'blob' in p ? [[p, preparePhoto(p)] as const] : []));
    await save((w) => {
      const current = w.inspirations.find((ins) => ins.inspirationId === inspirationId);
      if (inspirationId && !current) throw new Error('原靈感已不存在');
      const id = inspirationId ?? nextId('INS', w.inspirations.map((i) => i.inspirationId));
      const allIds = allPhotoIds(w);
      let offset = 0;
      const selected = new Set(photos.flatMap((p) => 'photoId' in p ? [p.photoId] : []));
      const registered = [...photos, ...(current?.photos.filter((p) => !selected.has(p.photoId)) ?? [])]
        .map((p, i) => {
          const role = i === 0 ? '參考主圖' as const : '細節' as const;
          if ('photoId' in p) return { ...p, role };
          const photo = prepared.get(p)!;
          return {
            url: photo.url, originalFilename: p.originalFilename, mimeType: p.mimeType,
            photoId: nextId('PH', allIds, offset++), entityType: 'inspiration' as const,
            entityId: id, role,
          };
        });
      const saved: InspirationItem = {
        ...draft,
        inspirationId: id,
        mainPhotoId: registered[0].photoId,
        photos: registered,
        createdAt: current?.createdAt ?? localDate(),
        linkedOutfitCount: current?.linkedOutfitCount ?? 0,
      };
      return { ...w, inspirations: current ? w.inspirations.map((i) => i === current ? saved : i) : [saved, ...w.inspirations] };
    }, [...prepared.values()]);
    void requestPersistentStorage();
    showToast(inspirationId ? '已儲存靈感變更' : `已收藏靈感「${draft.title}」`);
  };

  const handleAddWearLog = async (
    draft: Omit<WearLog, 'wearId' | 'photoUrl' | 'itemNames'>,
    photo: ProcessedPhoto | null
  ) => {
    const prepared = photo ? preparePhoto(photo) : undefined;
    await save((w) => {
      const worn = new Set(draft.itemIds);
      if ([...worn].some((id) => !w.items.some((item) => item.itemId === id))) {
        throw new Error('有單品已移除，請重新選擇');
      }
      const log: WearLog = {
        ...draft,
        wearId: nextId('WEAR', w.wearLogs.map((l) => l.wearId)),
        photoUrl: prepared?.url,
        ...(prepared ? { photoOriginalFilename: prepared.originalFilename, photoMimeType: prepared.mimeType } : {}),
        itemNames: Object.fromEntries(
          w.items.filter((i) => worn.has(i.itemId)).map((i) => [i.itemId, i.name])
        ),
      };
      return {
        ...w,
        wearLogs: [log, ...w.wearLogs].sort((a, b) => b.date.localeCompare(a.date)),
        items: w.items.map((i) =>
          worn.has(i.itemId)
            ? {
                ...i,
                wearCount: i.wearCount + 1,
                lastWorn: !i.lastWorn || i.lastWorn < draft.date ? draft.date : i.lastWorn,
              }
            : i
        ),
        savedOutfits: w.savedOutfits.map((o) =>
          o.outfitId === draft.outfitId ? { ...o, wearCount: o.wearCount + 1 } : o
        ),
      };
    }, prepared ? [prepared] : []);
    if (prepared) void requestPersistentStorage();
    showToast('已記錄這次實穿');
  };

  const handleSaveOutfit = async (edited: SavedOutfit) => {
    await save((w) => {
      const current = w.savedOutfits.find((outfit) => outfit.outfitId === edited.outfitId);
      if (!current) throw new Error('原搭配已不存在');
      const retained = new Set(current.slots.map((s) => s.itemId));
      const wearable = new Set(w.items.filter((item) => item.wearStatus === '可穿').map((item) => item.itemId));
      const ids = edited.slots.flatMap((s) => s.itemId ? [s.itemId] : []);
      if (new Set(ids).size !== ids.length || ids.some((id) => !retained.has(id) && !wearable.has(id))) {
        throw new Error('替換單品需要可穿，且同件只能用一次');
      }
      return outfitsWithInspirationCounts(w, w.savedOutfits.map((o) => o === current ?
        { ...o, title: edited.title, occasion: edited.occasion, notes: edited.notes,
          slots: edited.slots, inspirationId: edited.inspirationId } : o));
    });
    showToast('已更新搭配');
  };

  const duplicateOutfit = async (outfitId: string) => {
    await save((w) => {
      const outfit = w.savedOutfits.find((o) => o.outfitId === outfitId);
      if (!outfit) throw new Error('原搭配已不存在');
      const copy = {
        ...outfit,
        outfitId: nextId('OUT', w.savedOutfits.map((o) => o.outfitId)),
        title: outfit.title + '（副本）',
        createdAt: localDate(),
        wearCount: 0,
      };
      return outfitsWithInspirationCounts(w, [copy, ...w.savedOutfits]);
    });
    showToast('已複製成新搭配');
  };

  const navigate = (page: NavPage) => {
    setActivePage(page);
    if (page !== 'intake') setIntakeLink(undefined);
    setFocusedInspirationId(undefined);
  };
  const openInspiration = (id: string) => {
    navigate('inspirations');
    setFocusedInspirationId(id);
  };
  const openLinkedIntake = (link: IntakeLink) => {
    setUnownedTarget(null);
    setIntakeLink(link);
    setActivePage('intake');
  };
  const openPreference = (rule: string, occasion: string, source?: string) =>
    setPrefDraft({ rule, occasion, source });
  const editPreference = (pref: PreferenceRule) => setPrefDraft(pref);

  /* ---------- 帳號與備份 ---------- */

  const handleExport = async () => {
    try {
      const url = URL.createObjectURL(await buildBackup(data));
      const a = document.createElement('a');
      a.href = url;
      a.download = `outfit-backup-${localDate()}.json`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
      showToast('已匯出備份（含全部照片）');
    } catch {
      showToast('備份失敗，沒有產生檔案');
    }
  };

  const handleImport = async (file: File) => {
    if (!window.confirm(`匯入會取代「${profile.displayName}」目前的衣櫃和這台的筆記。有綁定試算表時，匯入的內容會和試算表合併，不會刪掉試算表裡的資料。建議先匯出備份，確定要繼續嗎？`)) return;
    try {
      const restored = await readBackup(file);
      if (!restored) {
        showToast('不是 Outfit 備份檔，沒有變更任何資料');
        return;
      }
      await commit((prev) => {
        const link = prev.cloud?.[profileId];
        return {
          ...prev,
          workspaces: { ...prev.workspaces, [profileId]: restored.workspace },
          notes: restored.notes,
          // 和試算表從頭比對，只會補上、不會把試算表裡有的當成被刪掉。
          cloud: link ? { ...prev.cloud, [profileId]: { ...link, base: emptyRows() } } : prev.cloud,
        };
      }, restored.photos);
      showToast('已還原備份');
    } catch {
      showToast('讀取備份失敗，沒有變更任何資料');
    }
  };

  const handleReset = async () => {
    if (!window.confirm('全部重設會登出，並清除這台上所有使用者的衣櫃與筆記，回到訪客的示範資料，無法復原。帳號和試算表裡的資料不受影響；沒有綁定試算表的使用者，資料只在這台，會一起刪除。確定嗎？')) return;
    try {
      cloud.signOutAll();
      await commit((current) => ({ ...initialAppData(), city: current.city }));
      showToast('已重設，回到訪客模式');
    } catch {
      showToast('重設失敗，衣櫃資料保留');
    }
  };

  if (status !== 'ready') {
    return (
      <div className="ui-canvas flex min-h-screen flex-col items-center justify-center gap-3 p-6 text-center">
        <span className="ui-display text-3xl font-semibold tracking-[0.14em]">OUTFIT</span>
        <p className="max-w-sm text-sm text-[var(--text-secondary)]">
          {status === 'loading'
            ? '正在讀取衣櫃…'
            : '讀不到這個瀏覽器裡的衣櫃資料。為了不蓋掉原本的內容，網站先停在這裡。請重新整理；若使用無痕模式，請改用一般視窗。'}
        </p>
        {status === 'error' && (
          <button onClick={() => location.reload()} className="ui-accent-btn px-4 py-2 text-xs font-semibold">
            重新整理
          </button>
        )}
      </div>
    );
  }

  /* ---------- 帳號 ---------- */

  const account = data.cloud?.[profileId];
  const loggedIn = Boolean(account?.loginId);
  /** 一台只有一個帳號登入中：登入別的帳號或改用訪客時，原本的在後端登出（離線時只清這台）。 */
  const logoutRemote = () => {
    for (const link of Object.values(getData().cloud ?? {})) {
      if (link.loginId) void session(link).logout().catch(() => undefined);
    }
  };
  const signInAccount = async (name: string, password: string) => {
    const result = await login(name, password);
    if (profileOf(getData(), result.email) !== getData().currentUserId) logoutRemote();
    await commit((prev) => signIn(prev, result));
    setAccountOpen(false);
    showToast(`已登入 ${result.name}，這台之後會自動登入`);
  };
  const toGuest = async () => {
    logoutRemote();
    await commit(signOut);
    setAccountOpen(false);
    showToast('已切換到訪客模式');
  };
  /**
   * 新增使用者＝在雲端建立帳號。管理者建立後不切換；其他人建立後這台切換到新帳號。
   * 只用連結：後端建立時就接好資料夾裡的試算表（資料夾不能編輯時帳號照樣建立，跳出原因）；
   * 授權 Google：帳號本人登入後按「確認授權並綁定」，在 Google 同意一次就完成。
   */
  const registerAccount = async (form: NewAccount) => {
    const owner = loggedIn && account?.role === 'owner';
    const created = owner ? await cloud.api().register(form) : await register(form);
    const linkNote = created.link
      ? 'error' in created.link
        ? `資料夾還沒接好：${created.link.error}`
        : '資料用連結同步到資料夾裡的試算表，原圖留在拍照的裝置'
      : '';
    if (owner) {
      showToast(
        created.mode === 'workspace'
          ? `已建立帳號 ${created.account}；對方登入後在「Google 雲端」按「確認授權並綁定」即可`
          : `已建立帳號 ${created.account}${linkNote ? `；${linkNote}` : '，請對方用這個帳號登入'}`
      );
      return;
    }
    await signInAccount(form.account, form.password);
    if (created.mode === 'workspace') {
      showToast('已建立帳號，請在「Google 雲端」按「確認授權並綁定」完成連結');
      return;
    }
    if (linkNote) showToast(`已建立並登入 ${created.account}；${linkNote}`);
  };
  const deleteOwnAccount = async (password: string) => {
    await cloud.api().deleteAccount(password);
    await commit((prev) => forget(prev, profileId));
    setAccountOpen(false);
    showToast('帳號已刪除，回到訪客模式');
  };
  const showLogin = needsLogin(data) && account;

  const photoCount = allPhotoIds(ws).length + ws.wearLogs.filter((l) => l.photoUrl).length;
  const activeItem = ws.items.find((i) => i.itemId === activeItemId) ?? null;
  const openItem = (item: WardrobeItem, photoAction?: PendingItemPhotoAction) => {
    setActiveItemId(item.itemId);
    setPendingItemPhotoAction(photoAction ?? null);
  };
  const attached = ws.inspirations.find((i) => i.inspirationId === ws.attachedInspirationId) ?? null;

  return (
    <div className="min-h-screen ui-canvas">
      <AppShell
        device={device}
        activePage={activePage}
        onNavigate={navigate}
        currentUser={profile}
        photoCount={photoCount}
        saveStatus={saveStatus}
        cloud={cloud.state}
        photoSyncEnabled={Boolean(cloud.link?.drive?.mode === 'workspace' && cloud.link.drive.linked)}
        selectedCount={ws.constraints.length}
        onOpenAccountModal={() => setAccountOpen(true)}
      >
        {activePage === 'workbench' && (
          <WorkbenchView
            key={profileId}
            device={device}
            currentUser={profile}
            items={ws.items}
            constraints={ws.constraints}
            onRemoveConstraint={(id) => setConstraint(id, null)}
            attachedInspiration={attached}
            onClearInspiration={() => update((w) => ({ ...w, attachedInspirationId: undefined }))}
            preferences={ws.preferences}
            proposals={ws.proposals}
            run={ws.run}
            stale={stale && (workerMode ? Boolean(ws.run) : ws.run?.source === 'worker' || !untouched(ws))}
            workerMode={workerMode}
            workerProgress={workerProgress}
            onPreviewRound={prepareRound}
            retry={ws.chatRetry && Date.now() - Date.parse(ws.chatRetry.startedAt) < CHAT_LIFETIME ? {
              messageId: ws.chatRetry.input.id + '/status', photos: ws.chatRetry.input.photos.length > 0,
            } : undefined}
            onRetry={(textOnly) => update((w) => retryChat(w, textOnly))}
            occasion={ws.occasion}
            manualTemperature={ws.manualTemperature}
            onChangeTemperature={(manualTemperature) => update((w) => ({ ...w, manualTemperature }))}
            onChangeOccasion={(occasion) => update((w) => ({ ...w, occasion }))}
            onRegenerate={(options) => {
              if (!workerMode) update((w) => regenerate(w, weather, w.run?.prompt ?? ''));
              else handleSendPrompt(ws.run?.source === 'worker' && ws.run.prompt ? ws.run.prompt : '依目前條件重新搭配', options);
            }}
            selectedProposalId={ws.selectedProposalId}
            onSelectProposal={(id) => update((w) => ({ ...w, selectedProposalId: id }))}
            onSwitchProposalVersion={(pid, ver) =>
              update((w) => ({
                ...w,
                proposals: w.proposals.map((p) =>
                  p.proposalId === pid ? { ...p, currentVersion: ver } : p
                ),
              }))
            }
            messages={ws.messages}
            roundPending={Boolean(ws.workerChat && ws.workerChat.input.id === ws.run?.workerId)}
            onNewConversation={() => {
              if (!window.confirm('開始新對話？這裡的訊息和還沒儲存的搭配會清掉，無法復原。衣櫃、必穿單品和已存的搭配會保留。')) return false;
              update(startConversation);
              return true;
            }}
            weather={weather}
            weatherLoading={weatherLoading}
            weatherGeoError={weatherGeoError}
            onRequestGeolocation={() => locate(true)}
            onSelectCity={(city) => void loadCity(city)}
            onSendPrompt={handleSendPrompt}
            onOpenItem={openItem}
            onOpenUnownedModal={(proposalId, slotIndex, slot) => {
              const proposal = ws.proposals.find((p) => p.proposalId === proposalId);
              if (proposal) setUnownedTarget({
                proposalId, slotIndex, slot, version: proposal.currentVersion, runAt: ws.run?.createdAt,
              });
            }}
            onSaveProposal={handleSaveProposal}
            onRateProposal={(id, version, feedback) =>
              update((w) => ({
                ...w,
                proposals: w.proposals.map((p) =>
                  p.proposalId === id && w.run?.createdAt === ws.run?.createdAt ? {
                    ...p, versions: p.versions.map((v) => v.version === version ? { ...v, feedback } : v),
                  } : p
                ),
              }))
            }
            onOpenPrefConfirm={openPreference}
            onGoWardrobe={() => setActivePage('wardrobe')}
            onGoInspirations={() => navigate('inspirations')}
          />
        )}

        {activePage === 'wardrobe' && (
          <WardrobeView
            key={profileId}
            device={device}
            items={ws.items}
            showDemoNotice={hasDemoContent(ws)}
            onClearDemo={handleClearDemo}
            selectedConstraints={ws.constraints}
            onSetConstraint={setConstraint}
            onOpenItem={openItem}
            onGoWorkbench={() => setActivePage('workbench')}
            onGoIntake={() => navigate('intake')}
          />
        )}

        {activePage === 'intake' && (
          <IntakeAndMatchView
            key={`${profileId}-${intakeLink?.id ?? ''}-${intakeLink?.index ?? ''}`}
            device={device}
            items={ws.items}
            draft={ws.intakeDraft}
            startLink={intakeLink}
            onSaveDraft={handleSaveDraft}
            onDiscardDraft={(id) => save((w) => w.intakeDraft?.id === id ? { ...w, intakeDraft: undefined } : w)}
            onFindManually={() => navigate('wardrobe')}
            similarityEnabled={workerMode}
            similarityApi={cloud.api}
            onAddItems={handleAddItems}
            onAddPhotos={handleAddPhotos}
            onSelectForToday={(id) => {
              setConstraint(id, 'must');
              showToast(`已把 ${id} 加入今日必穿`);
            }}
            onOpenItem={openItem}
          />
        )}

        {activePage === 'inspirations' && (
          <InspirationView
            key={profileId}
            device={device}
            inspirations={ws.inspirations}
            focusId={focusedInspirationId}
            onSaveInspiration={handleSaveInspiration}
            onUseForWorkbench={(ins) => {
              update((w) => ({ ...w, attachedInspirationId: ins.inspirationId }));
              setActivePage('workbench');
              showToast(`已帶入靈感「${ins.title}」`);
            }}
          />
        )}

        {activePage === 'notes' && (
          <NotesView
            notes={data.notes}
            promptOwner={profileId}
            outfitPrompt={ws.outfitPrompt ?? DEFAULT_OUTFIT_PROMPT}
            onSavePrompt={(text, previous) => save((w) => {
              const outfitPrompt = normalizeOutfitPrompt(text);
              if (!outfitPrompt) throw new Error('請輸入 1 至 1,500 字的 Prompt。');
              if ((w.outfitPrompt ?? DEFAULT_OUTFIT_PROMPT) !== previous) {
                throw new Error('其他分頁已更新 Prompt。請重新開啟頁籤後再編輯。');
              }
              return { ...w, outfitPrompt };
            })}
            initialSection={notesTab === 'exceptions' ? 'incidents' : 'maintenance'}
            onSave={(content, previous) => commit((current) => ({
              ...current, notes: saveSiteNote(current.notes, content, profile.displayName, previous),
            }))}
            onRemove={(note) => commit((current) => {
              if (current.notes.find((entry) => entry.id === note.id)?.updatedAt !== note.updatedAt) {
                throw new Error('紀錄已變更，請重新開啟後再刪除。');
              }
              return { ...current, notes: current.notes.filter((entry) => entry.id !== note.id) };
            })}
          />
        )}

        {activePage === 'diary' && (
          <ArchiveDiaryView
            key={profileId}
            device={device}
            items={ws.items}
            inspirations={ws.inspirations}
            savedOutfits={ws.savedOutfits}
            wearLogs={ws.wearLogs}
            preferences={ws.preferences}
            onTogglePreference={(id) =>
              update((w) => ({
                ...w,
                preferences: w.preferences.map((p) =>
                  p.preferenceId === id ? { ...p, enabled: !p.enabled, updatedAt: localDate() } : p
                ),
              }))
            }
            onAddWearLog={handleAddWearLog}
            onSaveOutfit={handleSaveOutfit}
            onDuplicateOutfit={duplicateOutfit}
            onOpenInspiration={openInspiration}
            onLinkIntake={openLinkedIntake}
            onReopenOutfit={(outfit) => {
              update((w) => {
                const wearable = new Set(w.items.filter((i) => i.wearStatus === '可穿').map((i) => i.itemId));
                const next: Workspace = {
                  ...w,
                  occasion: outfit.occasion,
                  constraints: outfit.slots.flatMap((s) =>
                    s.itemId && wearable.has(s.itemId) && s.slot !== '鞋履' && s.slot !== '包袋'
                      ? [{ itemId: s.itemId, role: s.slot === '疊穿' ? 'layer' : 'must' }] : []
                  ),
                  attachedInspirationId: outfit.inspirationId,
                  selectedProposalId: outfit.outfitId,
                  proposals: [{
                    proposalId: outfit.outfitId, code: outfit.outfitId, title: outfit.title,
                    group: outfit.sourceGroup, vibeTag: '已存搭配', appliedPreferences: [],
                    currentVersion: 1,
                    versions: [{
                      version: 1, slots: outfit.slots, feedback: outfit.feedback,
                      summary: outfit.slots.map((slot) => slot.label).join('＋'),
                      reason: outfit.notes, timestamp: localTime(),
                    }],
                  }],
                };
                return { ...next, run: {
                  reopenedOutfitId: outfit.outfitId, inspirationId: outfit.inspirationId ?? null,
                  occasion: outfit.occasion, conditionKey: conditionKey(next, weather),
                  prompt: '', createdAt: new Date().toISOString(), notes: [],
                } };
              });
              setActivePage('workbench');
              showToast(`已重開「${outfit.title}」`);
            }}
            onOpenItem={openItem}
            onOpenPrefConfirm={openPreference}
            onEditPreference={editPreference}
          />
        )}
      </AppShell>

      {toast && (
        <div
          role="status"
          className={`fixed left-1/2 z-[60] w-max max-w-[calc(100vw-1.5rem-env(safe-area-inset-left,0px)-env(safe-area-inset-right,0px))] -translate-x-1/2 rounded-xs bg-[#1C1917]/95 px-4 py-2.5 text-xs font-medium text-[#FBF9F5] shadow-2xl backdrop-blur-md ${
            device === 'mobile' ? 'bottom-24' : 'bottom-6'
          }`}
        >
          {toast}
        </div>
      )}

      <ItemDetailModal
        key={`item-${profileId}-${activeItemId}`}
        item={activeItem}
        pendingPhotoAction={pendingItemPhotoAction && pendingItemPhotoAction.itemId === activeItem?.itemId ? pendingItemPhotoAction : undefined}
        onClearPendingPhotoAction={() => setPendingItemPhotoAction(null)}
        onClose={() => {
          setActiveItemId(null);
          setPendingItemPhotoAction(null);
        }}
        onPatch={patchItem}
        onAddPhotos={handleAddPhotos}
        onDeletePhoto={handleDeleteItemPhoto}
        onDelete={handleDeleteItem}
        onOpenPrefConfirm={openPreference}
        onSelectMustWear={(id) => {
          setConstraint(id, 'must');
          showToast(`已將 ${id} 設為今日必穿`);
        }}
      />

      <UnownedItemModal
        key={`unowned-${unownedTarget?.proposalId}-${unownedTarget?.slotIndex}`}
        target={unownedTarget}
        closetItems={ws.items}
        excludedIds={ws.proposals.find((p) => p.proposalId === unownedTarget?.proposalId)
          ?.versions.find((v) => v.version === unownedTarget?.version)?.slots.flatMap((s) => s.itemId ? [s.itemId] : []) ?? []}
        onClose={() => setUnownedTarget(null)}
        onSubstituteCloset={(pid, idx, item) =>
          replaceSlot(
            pid,
            idx,
            { slot: unownedTarget!.slot.slot, itemId: item.itemId, label: item.name, status: 'in_closet' },
            `改用衣櫃的${item.name}`
          )
        }
        onConfirmUnlisted={(pid, idx, desc) =>
          replaceSlot(
            pid,
            idx,
            { slot: unownedTarget!.slot.slot, label: desc, status: 'owned_unlisted', unlistedNote: desc },
            `${desc}：已擁有・未入庫`
          )
        }
        onSkip={(pid, idx) => replaceSlot(pid, idx, null, '略過' + unownedTarget?.slot.label)}
        onFormalIntake={() => {
          if (!unownedTarget) return;
          const { proposalId, slotIndex, slot, version, runAt } = unownedTarget;
          openLinkedIntake({ source: 'proposal', id: proposalId, index: slotIndex, slot, version, runAt });
        }}
      />

      <AccountModal
        key={`account-${accountOpen}`}
        open={accountOpen}
        onClose={() => setAccountOpen(false)}
        profiles={data.profiles}
        workspaces={data.workspaces}
        currentUser={profile}
        accounts={data.cloud ?? {}}
        cloud={account && loggedIn ? {
          link: account,
          state: cloud.state,
          onUnbind: () => {
            if (!window.confirm('解除後這個帳號在每台裝置都不再同步，衣櫃只存在各自的裝置；這台和試算表裡的資料都會保留。確定嗎？')) return;
            cloud.unbindSheet().then(() => showToast('已解除綁定'), (e) => showToast(e instanceof Error ? e.message : '解除失敗'));
          },
          onSync: (mode) => void cloud.sync(mode),
          googleWorkspace: cloud.googleWorkspace,
          notice: cloud.driveNotice,
          serviceAccount: cloud.serviceAccount,
          onLinkDrive: async (folder) => {
            try {
              if (!(await cloud.linkDrive(folder))) return;
            } catch (err) {
              // 跳出原因讓使用者自己排查；面板上也留著同一段說明。
              showToast(err instanceof Error ? err.message : 'Google 操作失敗');
              throw err;
            }
            showToast('已綁定指定資料夾，開始同步紀錄與照片');
          },
          onLinkFolder: async (folder) => {
            try {
              await cloud.linkFolder(folder);
            } catch (err) {
              showToast(err instanceof Error ? err.message : '連結資料夾失敗');
              throw err;
            }
            showToast('資料夾已接好，資料開始同步到裡面的試算表；原圖留在拍照的裝置');
          },
          onUnlinkDrive: async () => {
            await cloud.unlinkDrive();
            showToast('已解除連結，衣櫃只存在這台');
          },
        } : undefined}
        admin={account && loggedIn && account.role === 'owner' ? {
          selfEmail: account.email,
          load: () => cloud.api().listUsers(),
          onSetPassword: async (user, password) => {
            await cloud.api().setPassword(user.id, password);
          },
          onDelete: async (user) => {
            await cloud.api().deleteUser(user.id);
            // 這台也有這位使用者時一起移除。
            await commit((prev) => {
              const id = profileOf(prev, accountEmail(user.account));
              return id ? forget(prev, id) : prev;
            });
          },
        } : undefined}
        hasDemo={hasDemoContent(ws)}
        onClearDemo={handleClearDemo}
        loadDirectory={directory}
        onGuest={() => void toGuest().catch(() => showToast('切換失敗，請重試'))}
        onSignIn={signInAccount}
        onRegister={registerAccount}
        onLogout={() => void toGuest().catch(() => showToast('登出失敗，請重試'))}
        onDeleteAccount={deleteOwnAccount}
        onExportBackup={() => void handleExport()}
        onImportBackup={(file) => void handleImport(file)}
        onResetData={handleReset}
      />

      <PreferenceConfirmModal
        draft={prefDraft}
        onClose={() => setPrefDraft(null)}
        onConfirm={(rule, occasion) => {
          const draft = prefDraft;
          void save((w) => ({
            ...w,
            preferences: draft?.preferenceId ? w.preferences.map((pref) =>
              pref.preferenceId === draft.preferenceId ? { ...pref, rule, occasion, updatedAt: localDate() } : pref
            ) : [
              {
                preferenceId: nextId('PREF', w.preferences.map((p) => p.preferenceId)),
                rule,
                occasion,
                source: draft?.source || '本人確認',
                enabled: true,
                updatedAt: localDate(),
              },
              ...w.preferences,
            ],
          })).then(() => showToast('已儲存個人偏好'))
            .catch(() => showToast('偏好儲存失敗，請重試'));
        }}
      />

      {showLogin && (
        <LoginGate
          key={profileId}
          profile={profile}
          email={showLogin.email}
          reason={cloud.state.kind === 'login' ? cloud.state.reason : undefined}
          onLogin={(password) => signInAccount(accountOf(showLogin.email), password)}
          onGuest={() => void toGuest().catch(() => showToast('切換失敗，請重試'))}
        />
      )}
    </div>
  );
}

export default App;
