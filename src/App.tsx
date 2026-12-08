import { useCallback, useEffect, useMemo, useState } from 'react';
import type {
  ChatMessage,
  InspirationItem,
  NavPage,
  OutfitProposal,
  OutfitSlot,
  SelectionRole,
  WardrobeItem,
  WeatherData,
  WearLog,
  Workspace,
} from './types';
import { AppShell, DeviceTier } from './components/AppShell';
import { WardrobeView } from './components/WardrobeView';
import { WorkbenchView } from './components/WorkbenchView';
import { IntakeAndMatchView, NewItemDraft } from './components/IntakeAndMatchView';
import { InspirationView } from './components/InspirationView';
import { ArchiveDiaryView } from './components/ArchiveDiaryView';
import {
  AccountModal,
  ItemDetailModal,
  PreferenceConfirmModal,
  UnownedItemModal,
} from './components/Modals';
import {
  buildFallbackWeather,
  CITY_PRESETS,
  CityPreset,
  fetchWeatherByCoords,
  reverseGeocodeCity,
} from './utils/weather';
import type { ProcessedPhoto } from './utils/assets';
import { buildBackup, readBackup, requestPersistentStorage, savePhoto } from './utils/storage';
import { useAppData } from './state/useAppData';
import {
  allPhotoIds,
  emptyWorkspace,
  hasDemoContent,
  initialAppData,
  localDate,
  localTime,
  nextId,
  referencedItemIds,
  removeDemoContent,
} from './state/workspace';
import { detectOccasion, generateProposals, StyleContext } from './engine/stylist';
import { adjustProposal } from './engine/followup';

const message = (role: ChatMessage['role'], text: string, code?: string): ChatMessage => ({
  id: `MSG-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
  role,
  text,
  timestamp: localTime(),
  boundProposalCode: code,
});

/** 影響推薦的條件。天氣用整數溫度與是否有雨，避免小數變動就重算。 */
function conditionKey(ws: Workspace, weather: WeatherData): string {
  return JSON.stringify([
    ws.occasion,
    weather.apparentTemp,
    weather.precipProb >= 45,
    weather.weatherCode >= 51,
    ws.constraints,
    ws.attachedInspirationId,
    ws.preferences.filter((p) => p.enabled).map((p) => [p.rule, p.occasion]),
    ws.items.map((i) => [i.itemId, i.name, i.category, i.colorHex, i.wearStatus, i.material, i.tags, i.lastWorn]),
  ]);
}

function styleContext(ws: Workspace, weather: WeatherData, prompt: string): StyleContext {
  return {
    occasion: ws.occasion,
    prompt,
    weather,
    preferences: ws.preferences,
    inspiration: ws.inspirations.find((i) => i.inspirationId === ws.attachedInspirationId),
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
      prompt,
      conditionKey: conditionKey(ws, weather),
      createdAt: new Date().toISOString(),
      closetNote: r.closetNote,
      notes: [...r.conflicts, ...r.notes],
    },
  };
}

const untouched = (ws: Workspace) =>
  ws.proposals.every((p) => p.versions.length === 1 && !p.feedback);

function addVersion(
  p: OutfitProposal,
  slots: OutfitSlot[],
  changeNote: string,
  reason?: string
): OutfitProposal {
  const current = p.versions.find((v) => v.version === p.currentVersion) ?? p.versions[0];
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

export function App() {
  const { data, setData, status, saveStatus, updateWorkspace } = useAppData();
  const [windowWidth, setWindowWidth] = useState(window.innerWidth);
  const [activePage, setActivePage] = useState<NavPage>('workbench');
  const [intakeTab, setIntakeTab] = useState<'upload' | 'match'>('upload');

  const [weather, setWeather] = useState<WeatherData>(() => buildFallbackWeather(CITY_PRESETS[0]));
  const [weatherLoading, setWeatherLoading] = useState(false);
  const [weatherGeoError, setWeatherGeoError] = useState<string | null>(null);

  const [activeItemId, setActiveItemId] = useState<string | null>(null);
  const [unownedTarget, setUnownedTarget] = useState<{
    proposalId: string;
    slotIndex: number;
    slot: OutfitSlot;
  } | null>(null);
  const [accountOpen, setAccountOpen] = useState(false);
  const [prefDraft, setPrefDraft] = useState<{ rule: string; occasion: string } | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const profile = data.profiles.find((p) => p.profileId === data.currentUserId) ?? data.profiles[0];
  const profileId = profile.profileId;
  const ws = data.workspaces[profileId] ?? emptyWorkspace();
  const update = useCallback(
    (fn: (w: Workspace) => Workspace) => updateWorkspace(profileId, fn),
    [updateWorkspace, profileId]
  );

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 3600);
  }, []);

  /* ---------- 天氣 ---------- */

  const loadCity = useCallback(
    async (
      city: { name: string; region?: string; lat: number; lon: number; fallbackPreset?: CityPreset },
      remember = true
    ) => {
      setWeatherLoading(true);
      setWeatherGeoError(null);
      if (remember) {
        const { name, region, lat, lon } = city;
        setData((prev) => ({ ...prev, city: { name, region, lat, lon } }));
      }
      try {
        setWeather(await fetchWeatherByCoords(city.lat, city.lon, city.name, city.region, 'city'));
      } catch {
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
        setWeatherLoading(false);
      }
    },
    [setData]
  );

  const locate = useCallback(
    (manual: boolean) => {
      const useDefaultCity = async (reason: string) => {
        await loadCity(CITY_PRESETS[0], false);
        if (manual) setWeatherGeoError(reason);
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
            setWeather(
              await fetchWeatherByCoords(
                coords.latitude,
                coords.longitude,
                place.cityName,
                place.region,
                'geolocation'
              )
            );
            if (manual) setData((prev) => ({ ...prev, city: undefined }));
          } catch {
            setWeatherGeoError('已取得位置但天氣連線失敗，目前顯示的是參考值。');
          } finally {
            setWeatherLoading(false);
          }
        },
        () => void useDefaultCity('無法取得裝置定位權限（請允許定位，或直接於下方指定城市）。'),
        { enableHighAccuracy: false, timeout: 7000, maximumAge: 10 * 60 * 1000 }
      );
    },
    [loadCity, setData]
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

  // 還沒調整過的提案跟著條件自動更新；調整過的留給使用者決定要不要重來。
  useEffect(() => {
    if (status !== 'ready' || weatherLoading || !stale || !untouched(ws)) return;
    update((w) => regenerate(w, weather, w.run?.prompt ?? ''));
  }, [status, weatherLoading, stale, ws, weather, update]);

  const handleSendPrompt = (prompt: string) => {
    const target = ws.proposals.find((p) => p.proposalId === ws.selectedProposalId);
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
      return;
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
  };

  const replaceSlot = (proposalId: string, index: number, slot: OutfitSlot, note: string) =>
    update((w) => ({
      ...w,
      proposals: w.proposals.map((p) => {
        if (p.proposalId !== proposalId) return p;
        const cur = p.versions.find((v) => v.version === p.currentVersion) ?? p.versions[0];
        return addVersion(p, cur.slots.map((s, i) => (i === index ? slot : s)), note);
      }),
    }));

  const handleSaveProposal = (p: OutfitProposal) => {
    const ver = p.versions.find((v) => v.version === p.currentVersion) ?? p.versions[0];
    const outfitId = nextId('OUT', ws.savedOutfits.map((o) => o.outfitId));
    update((w) => ({
      ...w,
      savedOutfits: [
        {
          outfitId,
          title: p.title,
          occasion: w.occasion,
          createdAt: localDate(),
          sourceGroup: p.group,
          inspirationId: w.attachedInspirationId,
          slots: ver.slots,
          notes: ver.reason,
          wearCount: 0,
        },
        ...w.savedOutfits,
      ],
      inspirations: w.inspirations.map((i) =>
        i.inspirationId === w.attachedInspirationId
          ? { ...i, linkedOutfitCount: i.linkedOutfitCount + 1 }
          : i
      ),
    }));
    showToast(`已存入我的搭配（${outfitId}）`);
  };

  const setConstraint = (itemId: string, role: SelectionRole | null) =>
    update((w) => {
      const rest = w.constraints.filter((c) => c.itemId !== itemId);
      return { ...w, constraints: role ? [...rest, { itemId, role }] : rest };
    });

  /* ---------- 衣櫃 ---------- */

  const patchItem = (itemId: string, patch: Partial<WardrobeItem>) =>
    update((w) => ({
      ...w,
      items: w.items.map((i) => (i.itemId === itemId ? { ...i, ...patch } : i)),
    }));

  /** 先把照片全部寫進本機並核對，成功才建立單品；失敗會丟出錯誤給畫面顯示。 */
  const handleAddItems = async (drafts: NewItemDraft[]) => {
    const stored: string[][] = [];
    for (const d of drafts) {
      const urls: string[] = [];
      for (const ph of d.photos) urls.push(await savePhoto(ph.blob));
      stored.push(urls);
    }
    void requestPersistentStorage();
    update((w) => {
      const itemIds = w.items.map((i) => i.itemId);
      const photoIds = allPhotoIds(w);
      let photoOffset = 0;
      const created = drafts.map((d, n): WardrobeItem => {
        const itemId = nextId('ITM', itemIds, n);
        const photos = d.photos.map((ph, i) => ({
          photoId: nextId('PH', photoIds, photoOffset++),
          entityType: 'item' as const,
          entityId: itemId,
          url: stored[n][i],
          originalFilename: ph.originalFilename,
          mimeType: ph.mimeType,
          role: i === 0 ? ('主圖' as const) : ('細節' as const),
        }));
        return {
          itemId,
          name: d.name,
          category: d.category,
          color: d.color,
          colorHex: d.colorHex,
          fit: d.fit,
          brand: d.brand,
          size: d.size,
          material: d.material,
          location: d.location,
          ownershipStatus: '已擁有',
          wearStatus: '可穿',
          mainPhotoId: photos[0].photoId,
          photos,
          tags: d.tags,
          wearCount: 0,
        };
      });
      return { ...w, items: [...created, ...w.items] };
    });
    showToast(drafts.length === 1 ? `「${drafts[0].name}」已入庫` : `${drafts.length} 件單品已入庫`);
  };

  const handleAddPhotos = async (itemId: string, photos: ProcessedPhoto[]) => {
    const urls: string[] = [];
    for (const ph of photos) urls.push(await savePhoto(ph.blob));
    void requestPersistentStorage();
    update((w) => {
      const ids = allPhotoIds(w);
      return {
        ...w,
        items: w.items.map((i) =>
          i.itemId === itemId
            ? {
                ...i,
                photos: [
                  ...i.photos,
                  ...photos.map((ph, n) => ({
                    photoId: nextId('PH', ids, n),
                    entityType: 'item' as const,
                    entityId: itemId,
                    url: urls[n],
                    originalFilename: ph.originalFilename,
                    mimeType: ph.mimeType,
                    role: '細節' as const,
                  })),
                ],
              }
            : i
        ),
      };
    });
    showToast(`已把 ${photos.length} 張照片補到 ${itemId}`);
  };

  const handleDeleteItem = (item: WardrobeItem) => {
    if (referencedItemIds(ws).has(item.itemId)) {
      showToast('這件出現在已存搭配或實穿紀錄，請改用「已封存」');
      return;
    }
    if (!window.confirm(`刪除「${item.name}」？刪除後無法復原。`)) return;
    setActiveItemId(null);
    update((w) => ({
      ...w,
      items: w.items.filter((i) => i.itemId !== item.itemId),
      constraints: w.constraints.filter((c) => c.itemId !== item.itemId),
    }));
    showToast(`已刪除「${item.name}」`);
  };

  const handleClearDemo = () => {
    if (!window.confirm('清空示範單品、靈感、搭配與紀錄？你自己新增或改過的資料會保留。')) return;
    update(removeDemoContent);
    showToast('示範資料已清空，可以開始建立自己的衣櫃');
  };

  /* ---------- 靈感與實穿 ---------- */

  const handleAddInspiration = async (
    draft: Pick<InspirationItem, 'title' | 'sourceName' | 'sourceUrl' | 'tags' | 'notes'>,
    photo: ProcessedPhoto
  ) => {
    const url = await savePhoto(photo.blob);
    void requestPersistentStorage();
    update((w) => {
      const inspirationId = nextId('INS', w.inspirations.map((i) => i.inspirationId));
      const photoId = nextId('PH', allPhotoIds(w));
      const created: InspirationItem = {
        ...draft,
        inspirationId,
        mainPhotoId: photoId,
        photos: [
          {
            photoId,
            entityType: 'inspiration',
            entityId: inspirationId,
            url,
            originalFilename: photo.originalFilename,
            mimeType: photo.mimeType,
            role: '參考主圖',
          },
        ],
        createdAt: localDate(),
        linkedOutfitCount: 0,
      };
      return { ...w, inspirations: [created, ...w.inspirations] };
    });
    showToast(`已收藏靈感「${draft.title}」`);
  };

  const handleAddWearLog = async (
    draft: Omit<WearLog, 'wearId' | 'photoUrl' | 'itemNames'>,
    photo: ProcessedPhoto | null
  ) => {
    const photoUrl = photo ? await savePhoto(photo.blob) : undefined;
    update((w) => {
      const worn = new Set(draft.itemIds);
      const log: WearLog = {
        ...draft,
        wearId: nextId('WEAR', w.wearLogs.map((l) => l.wearId)),
        photoUrl,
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
    });
    showToast('已記錄這次實穿');
  };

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
    if (!window.confirm('匯入會取代這個瀏覽器目前的全部衣櫃資料。建議先匯出備份，確定要繼續嗎？')) return;
    try {
      const restored = await readBackup(file);
      if (!restored) {
        showToast('不是 Outfit 備份檔，沒有變更任何資料');
        return;
      }
      setData(restored);
      showToast('已還原備份');
    } catch {
      showToast('讀取備份失敗，沒有變更任何資料');
    }
  };

  const handleReset = () => {
    if (!window.confirm('重設會清掉這個瀏覽器裡全部衣櫃，回到示範資料，而且無法復原。確定嗎？')) return;
    setData({ ...initialAppData(), city: data.city });
    showToast('已回到示範資料');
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

  const photoCount = allPhotoIds(ws).length + ws.wearLogs.filter((l) => l.photoUrl).length;
  const activeItem = ws.items.find((i) => i.itemId === activeItemId) ?? null;
  const openItem = (item: WardrobeItem) => setActiveItemId(item.itemId);
  const attached = ws.inspirations.find((i) => i.inspirationId === ws.attachedInspirationId) ?? null;

  return (
    <div className="min-h-screen ui-canvas">
      <AppShell
        device={device}
        activePage={activePage}
        onNavigate={setActivePage}
        currentUser={profile}
        photoCount={photoCount}
        saveStatus={saveStatus}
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
            stale={stale && !untouched(ws)}
            occasion={ws.occasion}
            onChangeOccasion={(occasion) => update((w) => ({ ...w, occasion }))}
            onRegenerate={() => update((w) => regenerate(w, weather, w.run?.prompt ?? ''))}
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
            weather={weather}
            weatherLoading={weatherLoading}
            weatherGeoError={weatherGeoError}
            onRequestGeolocation={() => locate(true)}
            onSelectCity={(city) => void loadCity(city)}
            onSendPrompt={handleSendPrompt}
            onOpenItem={openItem}
            onOpenUnownedModal={(proposalId, slotIndex, slot) =>
              setUnownedTarget({ proposalId, slotIndex, slot })
            }
            onSaveProposal={handleSaveProposal}
            onRateProposal={(id, sentiment, reasons) =>
              update((w) => ({
                ...w,
                proposals: w.proposals.map((p) =>
                  p.proposalId === id ? { ...p, feedback: { sentiment, reasons } } : p
                ),
              }))
            }
            onOpenPrefConfirm={(rule, occasion) => setPrefDraft({ rule, occasion })}
            onGoWardrobe={() => setActivePage('wardrobe')}
            onGoInspirations={() => setActivePage('inspirations')}
          />
        )}

        {activePage === 'wardrobe' && (
          <WardrobeView
            device={device}
            items={ws.items}
            showDemoNotice={hasDemoContent(ws)}
            onClearDemo={handleClearDemo}
            selectedConstraints={ws.constraints}
            onSetConstraint={setConstraint}
            onOpenItem={openItem}
            onGoWorkbench={() => setActivePage('workbench')}
            onGoIntake={(tab) => {
              setIntakeTab(tab);
              setActivePage('intake');
            }}
          />
        )}

        {activePage === 'intake' && (
          <IntakeAndMatchView
            key={`${profileId}-${intakeTab}`}
            device={device}
            initialTab={intakeTab}
            items={ws.items}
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
            onAddInspiration={handleAddInspiration}
            onUseForWorkbench={(ins) => {
              update((w) => ({ ...w, attachedInspirationId: ins.inspirationId }));
              setActivePage('workbench');
              showToast(`已帶入靈感「${ins.title}」`);
            }}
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
            onReopenOutfit={(outfit) => {
              const wearable = new Set(
                ws.items.filter((i) => i.wearStatus === '可穿').map((i) => i.itemId)
              );
              const locked = outfit.slots.filter((s) => s.itemId && wearable.has(s.itemId) && s.slot !== '鞋履' && s.slot !== '包袋');
              const layered = new Set(outfit.slots.filter((s) => s.slot === '疊穿').map((s) => s.itemId));
              update((w) => ({
                ...w,
                constraints: locked.map((s) => ({
                  itemId: s.itemId!,
                  role: layered.has(s.itemId) ? 'layer' : 'must',
                })),
                attachedInspirationId: outfit.inspirationId,
                proposals: [],
                run: undefined,
              }));
              setActivePage('workbench');
              showToast(`已帶回「${outfit.title}」的主要單品，鞋與包可以重新搭`);
            }}
            onOpenItem={openItem}
            onOpenPrefConfirm={(rule, occasion) => setPrefDraft({ rule, occasion })}
          />
        )}
      </AppShell>

      {toast && (
        <div
          role="status"
          className={`fixed left-1/2 z-[60] w-max max-w-[92vw] -translate-x-1/2 rounded-xs bg-[#1C1917]/95 px-4 py-2.5 text-xs font-medium text-[#FBF9F5] shadow-2xl backdrop-blur-md ${
            device === 'mobile' ? 'bottom-24' : 'bottom-6'
          }`}
        >
          {toast}
        </div>
      )}

      <ItemDetailModal
        key={`item-${activeItemId}`}
        item={activeItem}
        onClose={() => setActiveItemId(null)}
        onPatch={patchItem}
        onAddPhotos={handleAddPhotos}
        onDelete={handleDeleteItem}
        onSelectMustWear={(id) => {
          setConstraint(id, 'must');
          showToast(`已將 ${id} 設為今日必穿`);
        }}
      />

      <UnownedItemModal
        key={`unowned-${unownedTarget?.proposalId}-${unownedTarget?.slotIndex}`}
        target={unownedTarget}
        closetItems={ws.items}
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
        onSkip={(pid, idx) =>
          update((w) => ({
            ...w,
            proposals: w.proposals.map((p) => {
              if (p.proposalId !== pid) return p;
              const cur = p.versions.find((v) => v.version === p.currentVersion) ?? p.versions[0];
              return addVersion(p, cur.slots.filter((_, i) => i !== idx), `略過${cur.slots[idx].label}`);
            }),
          }))
        }
      />

      <AccountModal
        key={`account-${accountOpen}`}
        open={accountOpen}
        onClose={() => setAccountOpen(false)}
        profiles={data.profiles}
        workspaces={data.workspaces}
        currentUser={profile}
        hasDemo={hasDemoContent(ws)}
        onClearDemo={handleClearDemo}
        onSwitchUser={(id) => {
          setData((prev) => ({ ...prev, currentUserId: id }));
          setAccountOpen(false);
          showToast(`已切換到 ${data.profiles.find((p) => p.profileId === id)?.displayName} 的衣櫃`);
        }}
        onAddProfile={(displayName) => {
          const id = nextId('USR', data.profiles.map((p) => p.profileId));
          setData((prev) => ({
            ...prev,
            currentUserId: id,
            profiles: [
              ...prev.profiles,
              { profileId: id, displayName, avatarInitials: displayName.slice(0, 2).toUpperCase() },
            ],
            workspaces: { ...prev.workspaces, [id]: emptyWorkspace() },
          }));
          setAccountOpen(false);
          showToast(`已建立 ${displayName} 的衣櫃`);
        }}
        onExportBackup={() => void handleExport()}
        onImportBackup={(file) => void handleImport(file)}
        onResetData={handleReset}
      />

      <PreferenceConfirmModal
        draft={prefDraft}
        onClose={() => setPrefDraft(null)}
        onConfirm={(rule, occasion) => {
          update((w) => ({
            ...w,
            preferences: [
              {
                preferenceId: nextId('PREF', w.preferences.map((p) => p.preferenceId)),
                rule,
                occasion,
                source: '本人確認',
                enabled: true,
                updatedAt: localDate(),
              },
              ...w.preferences,
            ],
          }));
          showToast('已記為個人偏好，符合場合時會套用');
        }}
      />
    </div>
  );
}

export default App;
