import React, { useEffect, useMemo, useState } from 'react';
import {
  AMBER_WARDROBE,
  FRANK_INSPIRATIONS,
  FRANK_WARDROBE,
  INITIAL_CHAT_MESSAGES,
  INITIAL_PREFERENCES,
  INITIAL_PROPOSALS,
  INITIAL_SAVED_OUTFITS,
  INITIAL_SELECTED_CONSTRAINTS,
  INITIAL_WEAR_LOGS,
  USER_PROFILES,
} from './data/mockData';
import {
  ChatMessage,
  InspirationItem,
  NavPage,
  OutfitProposal,
  OutfitSlot,
  PreferenceRule,
  SavedOutfit,
  SelectedConstraint,
  SelectionRole,
  StyleId,
  UserProfile,
  ViewportMode,
  WardrobeItem,
  WearLog,
  WearStatus,
} from './types';
import { ReviewBar } from './components/ReviewBar';
import { AppShell, DeviceTier } from './components/AppShell';
import { WardrobeView } from './components/WardrobeView';
import { WorkbenchView } from './components/WorkbenchView';
import { IntakeAndMatchView } from './components/IntakeAndMatchView';
import { InspirationView } from './components/InspirationView';
import { ArchiveDiaryView } from './components/ArchiveDiaryView';
import {
  AccountAndProvisionModal,
  ItemDetailModal,
  PreferenceConfirmModal,
  StyleCompareModal,
  UnownedItemModal,
} from './components/Modals';

function getInitialStyle(): StyleId {
  const params = new URLSearchParams(window.location.search);
  const s = params.get('style');
  if (s === 'atelier' || s === 'bento' || s === 'nocturne') return s;
  if (s === '1') return 'atelier';
  if (s === '2') return 'bento';
  if (s === '3') return 'nocturne';
  return 'atelier';
}

export function App() {
  const [styleId, setStyleId] = useState<StyleId>(getInitialStyle);
  const [viewportMode, setViewportMode] = useState<ViewportMode>('responsive');
  const [reviewCollapsed, setReviewCollapsed] = useState(false);
  const [windowWidth, setWindowWidth] = useState(
    typeof window !== 'undefined' ? window.innerWidth : 1440
  );

  const [activePage, setActivePage] = useState<NavPage>('workbench');
  const [intakeTab, setIntakeTab] = useState<'upload' | 'match'>('upload');

  // Users (F08 / F10)
  const [profiles, setProfiles] = useState<UserProfile[]>(USER_PROFILES);
  const [currentUserId, setCurrentUserId] = useState<string>('USR-FRANK');

  // Frank's Data
  const [frankItems, setFrankItems] = useState<WardrobeItem[]>(FRANK_WARDROBE);
  const [frankInspirations, setFrankInspirations] = useState<InspirationItem[]>(FRANK_INSPIRATIONS);
  const [frankConstraints, setFrankConstraints] = useState<SelectedConstraint[]>(
    INITIAL_SELECTED_CONSTRAINTS
  );
  const [frankProposals, setFrankProposals] = useState<OutfitProposal[]>(INITIAL_PROPOSALS);
  const [frankMessages, setFrankMessages] = useState<ChatMessage[]>(INITIAL_CHAT_MESSAGES);
  const [frankPreferences, setFrankPreferences] = useState<PreferenceRule[]>(INITIAL_PREFERENCES);
  const [frankSavedOutfits, setFrankSavedOutfits] = useState<SavedOutfit[]>(INITIAL_SAVED_OUTFITS);
  const [frankWearLogs, setFrankWearLogs] = useState<WearLog[]>(INITIAL_WEAR_LOGS);

  // Amber's Isolated Data (proves F08 account isolation)
  const [amberItems, setAmberItems] = useState<WardrobeItem[]>(AMBER_WARDROBE);
  const [amberConstraints, setAmberConstraints] = useState<SelectedConstraint[]>([]);
  const [amberMessages, setAmberMessages] = useState<ChatMessage[]>([
    {
      id: 'AMB-MSG-1',
      role: 'agent',
      text: '已切換至 Amber 的獨立衣櫃（28/28 張原圖核對完成）。這裡完全隔離，不顯示 Frank 的照片、靈感、對話或偏好。',
      timestamp: '21:20',
      catalogCount: '28 / 28 張已核對',
    },
  ]);

  const [selectedProposalId, setSelectedProposalId] = useState<string>('PROP-CL-01');
  const [attachedInspiration, setAttachedInspiration] = useState<InspirationItem | null>(
    FRANK_INSPIRATIONS[1]
  );

  // Modals & Toast
  const [activeItemModal, setActiveItemModal] = useState<WardrobeItem | null>(null);
  const [unownedModalTarget, setUnownedModalTarget] = useState<{
    proposalId: string;
    slotIndex: number;
    slot: OutfitSlot;
  } | null>(null);
  const [accountModalOpen, setAccountModalOpen] = useState(false);
  const [compareModalOpen, setCompareModalOpen] = useState(false);
  const [prefDraft, setPrefDraft] = useState<{ rule: string; occasion: string } | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const showToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 3200);
  };

  useEffect(() => {
    const onResize = () => setWindowWidth(window.innerWidth);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const handleSelectStyle = (next: StyleId) => {
    setStyleId(next);
    const url = new URL(window.location.href);
    url.searchParams.set('style', next);
    window.history.replaceState({}, '', url.toString());
  };

  const device: DeviceTier = useMemo(() => {
    if (viewportMode === 'mobile') return 'mobile';
    if (viewportMode === 'tablet') return 'tablet';
    if (windowWidth < 680) return 'mobile';
    if (windowWidth < 1120) return 'tablet';
    return 'desktop';
  }, [viewportMode, windowWidth]);

  const currentUser =
    profiles.find((p) => p.profileId === currentUserId) || profiles[0];
  const isFrank = currentUser.profileId === 'USR-FRANK';

  const activeItems = isFrank ? frankItems : amberItems;
  const activeConstraints = isFrank ? frankConstraints : amberConstraints;
  const activeInspirations = isFrank ? frankInspirations : [];
  const activeMessages = isFrank ? frankMessages : amberMessages;
  const activePreferences = isFrank ? frankPreferences : [];
  const activeSavedOutfits = isFrank ? frankSavedOutfits : [];
  const activeWearLogs = isFrank ? frankWearLogs : [];
  const activeProposals = isFrank ? frankProposals : frankProposals.slice(0, 2);

  // Handlers
  const handleSetConstraint = (itemId: string, role: SelectionRole | null) => {
    const updater = (prev: SelectedConstraint[]) => {
      const rest = prev.filter((c) => c.itemId !== itemId);
      return role ? [...rest, { itemId, role }] : rest;
    };
    if (isFrank) setFrankConstraints(updater);
    else setAmberConstraints(updater);
  };

  const handleUpdateItemStatus = (itemId: string, wearStatus: WearStatus) => {
    const updater = (prev: WardrobeItem[]) =>
      prev.map((i) => (i.itemId === itemId ? { ...i, wearStatus } : i));
    if (isFrank) setFrankItems(updater);
    else setAmberItems(updater);
    setActiveItemModal((cur) => (cur && cur.itemId === itemId ? { ...cur, wearStatus } : cur));
    showToast(`已更新 ${itemId} 狀態為「${wearStatus}」（已寫入 Sheets · Items）`);
  };

  const handleAddNewItem = (item: WardrobeItem) => {
    if (isFrank) setFrankItems((prev) => [item, ...prev]);
    else setAmberItems((prev) => [item, ...prev]);
    setProfiles((prev) =>
      prev.map((p) =>
        p.profileId === currentUser.profileId
          ? { ...p, totalPhotos: p.totalPhotos + 1, itemPhotos: p.itemPhotos + 1 }
          : p
      )
    );
    showToast(`已核對並入庫 ${item.itemId}「${item.name}」`);
  };

  const handleAddPhotoToExisting = (itemId: string) => {
    const updater = (prev: WardrobeItem[]) =>
      prev.map((i) =>
        i.itemId === itemId
          ? {
              ...i,
              photos: [
                ...i.photos,
                {
                  photoId: `PH-00${i.photos.length + 50}`,
                  entityType: 'item' as const,
                  entityId: itemId,
                  url: i.photos[0]?.url || '/images/beige-jacket.jpg',
                  originalFilename: 'IMG_ADDED_ANGLE.HEIC',
                  mimeType: 'image/heic',
                  driveFileId: `Drive-ADD-${Date.now().toString().slice(-3)}`,
                  role: '細節' as const,
                },
              ],
            }
          : i
      );
    if (isFrank) setFrankItems(updater);
    else setAmberItems(updater);
    showToast(`已沿用原編號 ${itemId} 補上新實拍照（Drive ＋ Photos 已核對）`);
  };

  // Workbench interactive follow-up & version bump (F07 / R09)
  const handleSendPrompt = (
    prompt: string,
    opts: { occasion: string; temp: number; wantTrends: boolean }
  ) => {
    const target = activeProposals.find((p) => p.proposalId === selectedProposalId) || activeProposals[0];
    const nowTime = new Date().toTimeString().slice(0, 5);
    const userMsg: ChatMessage = {
      id: `MSG-${Date.now()}`,
      role: 'user',
      text: prompt,
      timestamp: nowTime,
      boundProposalCode: target?.code,
    };

    let replyText = '';
    if (prompt.includes('只換鞋') && target) {
      const curVer =
        target.versions.find((v) => v.version === target.currentVersion) ||
        target.versions[target.versions.length - 1];
      const currentShoeSlot = curVer.slots.find((s) => s.slot === '鞋履');
      const swapToDerby = currentShoeSlot?.itemId === 'ITM-0008';
      const nextShoeItem = frankItems.find((i) => i.itemId === (swapToDerby ? 'ITM-0009' : 'ITM-0008'));
      if (nextShoeItem) {
        const nextVersionNum = target.versions.length + 1;
        const newSlots = curVer.slots.map((s) =>
          s.slot === '鞋履'
            ? {
                slot: '鞋履' as const,
                itemId: nextShoeItem.itemId,
                label: nextShoeItem.name,
                status: 'in_closet' as const,
              }
            : s
        );
        const newVer = {
          version: nextVersionNum,
          summary: `${curVer.summary}（鞋改為 ${nextShoeItem.name}）`,
          reason: swapToDerby
            ? '保留其餘所有單品與必穿限制，僅將鞋履換成霧黑厚底德比皮鞋（ITM-0009），讓晚餐整體更沉穩且修飾寬褲比例。'
            : '保留其餘所有單品與必穿限制，僅將鞋履換回奶油白麂皮德訓步行鞋（ITM-0008），飯後散步久走更舒適。',
          timestamp: nowTime,
          changeNote: `v${target.currentVersion} → v${nextVersionNum}：僅替換鞋履為 ${nextShoeItem.name}（其餘部位鎖定保留）`,
          slots: newSlots,
        };
        setFrankProposals((prev) =>
          prev.map((p) =>
            p.proposalId === target.proposalId
              ? { ...p, currentVersion: nextVersionNum, versions: [...p.versions, newVer] }
              : p
          )
        );
        replyText = `已以 ${target.code}（v${target.currentVersion}）為基礎，重新核對全圖庫並「只換鞋」生成 v${nextVersionNum}：改搭 ${nextShoeItem.itemId} ${nextShoeItem.name}，其餘必穿與單品完全保留。你可以點卡片上的 v1 / v${nextVersionNum} 隨時對照！`;
      }
    } else if (prompt.includes('下雨') && target) {
      const curVer =
        target.versions.find((v) => v.version === target.currentVersion) ||
        target.versions[target.versions.length - 1];
      const nextVersionNum = target.versions.length + 1;
      const newSlots = curVer.slots.map((s) =>
        s.slot === '鞋履'
          ? {
              slot: '鞋履' as const,
              itemId: 'ITM-0009',
              label: '霧黑厚底小牛皮德比皮鞋',
              status: 'in_closet' as const,
            }
          : s
      );
      setFrankProposals((prev) =>
        prev.map((p) =>
          p.proposalId === target.proposalId
            ? {
                ...p,
                currentVersion: nextVersionNum,
                versions: [
                  ...p.versions,
                  {
                    version: nextVersionNum,
                    summary: curVer.summary,
                    reason:
                      '因你鎖定 ITM-0001 米色棉質外套為必穿，網站未擅自更換外套（建議帶摺傘）；鞋履已為你改配防水耐磨的霧黑厚底德比皮鞋（ITM-0009）。若願意解鎖外套，可改穿防潑水橄欖綠長風衣 ITM-0002。',
                    timestamp: nowTime,
                    changeNote: `v${target.currentVersion} → v${nextVersionNum}：雨天調整鞋履為厚底德比鞋（保留必穿外套）`,
                    slots: newSlots,
                  },
                ],
              }
            : p
        )
      );
      replyText = `雨天檢查完成：已保留必穿外套 ITM-0001（未擅自更換），並將 ${target.code} 的鞋款升級為防濕耐磨的 ITM-0009 霧黑厚底德比鞋（已建立 v${nextVersionNum}）。若想換防潑水橄欖綠長風衣 ITM-0002，請先點上方移除外套必穿鎖定。`;
    } else if (prompt.includes('焦糖') && target) {
      const curVer =
        target.versions.find((v) => v.version === target.currentVersion) ||
        target.versions[target.versions.length - 1];
      const hasBag = curVer.slots.some((s) => s.slot === '包袋');
      const nextVersionNum = target.versions.length + 1;
      const newSlots: OutfitSlot[] = hasBag
        ? curVer.slots
        : [
            ...curVer.slots,
            {
              slot: '包袋',
              itemId: 'ITM-0010',
              label: '焦糖棕極簡皮革斜背托特包',
              status: 'in_closet',
            },
          ];
      setFrankProposals((prev) =>
        prev.map((p) =>
          p.proposalId === target.proposalId
            ? {
                ...p,
                currentVersion: nextVersionNum,
                versions: [
                  ...p.versions,
                  {
                    version: nextVersionNum,
                    summary: `${curVer.summary}＋焦糖棕斜背包`,
                    reason: '加入 ITM-0010 焦糖棕皮革斜背包後，替米色與深灰增加焦點暖度，剛好呼應你收藏的亮色包偏好。',
                    timestamp: nowTime,
                    changeNote: `v${target.currentVersion} → v${nextVersionNum}：加入 ITM-0010 焦糖棕斜背包`,
                    slots: newSlots,
                  },
                ],
              }
            : p
        )
      );
      replyText = `已將 ITM-0010 焦糖棕皮革斜背包加入 ${target.code}（產生 v${nextVersionNum}），整體暖色層次更完整！`;
    } else {
      replyText = `已以「${opts.occasion} · ${opts.temp}°C${opts.wantTrends ? ' · 含近期潮流查證' : ''}」條件，完整讀取 ${currentUser.totalPhotos}/${currentUser.totalPhotos} 張原圖並檢核必穿限制，已更新同頁兩組 OOTD 建議。點選任一張卡片可針對該版微調或儲存！`;
    }

    const agentMsg: ChatMessage = {
      id: `MSG-${Date.now() + 1}`,
      role: 'agent',
      text: replyText,
      timestamp: nowTime,
      boundProposalCode: target?.code,
      catalogCount: `${currentUser.totalPhotos} / ${currentUser.totalPhotos} 張已核對`,
    };

    if (isFrank) setFrankMessages((prev) => [...prev, userMsg, agentMsg]);
    else setAmberMessages((prev) => [...prev, userMsg, agentMsg]);
  };

  // F03A Unowned Item Resolution handlers
  const updateSlotInProposal = (
    proposalId: string,
    slotIndex: number,
    newSlot: OutfitSlot,
    changeNote: string
  ) => {
    setFrankProposals((prev) =>
      prev.map((p) => {
        if (p.proposalId !== proposalId) return p;
        const curVer =
          p.versions.find((v) => v.version === p.currentVersion) ||
          p.versions[p.versions.length - 1];
        const nextNum = p.versions.length + 1;
        const slots = curVer.slots.map((s, idx) => (idx === slotIndex ? newSlot : s));
        return {
          ...p,
          currentVersion: nextNum,
          versions: [
            ...p.versions,
            {
              ...curVer,
              version: nextNum,
              slots,
              changeNote,
              timestamp: new Date().toTimeString().slice(0, 5),
            },
          ],
        };
      })
    );
  };

  const handleSaveProposal = (proposal: OutfitProposal) => {
    const ver =
      proposal.versions.find((v) => v.version === proposal.currentVersion) ||
      proposal.versions[proposal.versions.length - 1];
    const newSaved: SavedOutfit = {
      outfitId: `OUT-000${frankSavedOutfits.length + 1}`,
      title: `${proposal.title}（${proposal.code} v${ver.version}）`,
      occasion: '週六休閒聚餐',
      createdAt: '2026-12-06',
      sourceGroup: proposal.group,
      inspirationId: attachedInspiration?.inspirationId,
      slots: ver.slots,
      notes: ver.reason,
      wearCount: 0,
    };
    setFrankSavedOutfits((prev) => [newSaved, ...prev]);
    showToast(`已儲存搭配 ${newSaved.outfitId}（寫入 Sheets · Outfits ＋ OutfitItems）`);
  };

  const handleRateProposal = (
    proposalId: string,
    sentiment: 'like' | 'dislike',
    reasons: string[]
  ) => {
    setFrankProposals((prev) =>
      prev.map((p) =>
        p.proposalId === proposalId ? { ...p, feedback: { sentiment, reasons } } : p
      )
    );
  };

  const handleConfirmPreference = (rule: string, occasion: string) => {
    const created: PreferenceRule = {
      preferenceId: `PREF-000${frankPreferences.length + 1}`,
      rule,
      occasion,
      source: '本次對話確認',
      enabled: true,
      updatedAt: '2026-12-06',
    };
    setFrankPreferences((prev) => [created, ...prev]);
    showToast(`已確認並寫入個人偏好 ${created.preferenceId}（下次相似場合自動帶入）`);
  };

  const frameWrapperClass =
    viewportMode === 'mobile'
      ? 'mx-auto my-5 w-[390px] max-w-full overflow-hidden rounded-[36px] border-[8px] border-neutral-800 shadow-[0_30px_90px_rgba(0,0,0,0.55)] h-[calc(100vh-5.5rem)] overflow-y-auto'
      : viewportMode === 'tablet'
        ? 'mx-auto my-5 w-[820px] max-w-full overflow-hidden rounded-[26px] border-[6px] border-neutral-800 shadow-[0_30px_90px_rgba(0,0,0,0.45)] h-[calc(100vh-5.5rem)] overflow-y-auto'
        : 'min-h-[calc(100vh-44px)]';

  return (
    <div
      className={`min-h-screen ${
        viewportMode !== 'responsive' ? 'bg-[#0C0D10]' : ''
      } theme-${styleId}`}
    >
      {/* Top 3-Style & Multi-Device Review Ribbon */}
      <ReviewBar
        styleId={styleId}
        onSelectStyle={handleSelectStyle}
        viewportMode={viewportMode}
        onSelectViewport={setViewportMode}
        collapsed={reviewCollapsed}
        onToggleCollapse={() => setReviewCollapsed((v) => !v)}
        onOpenCompare={() => setCompareModalOpen(true)}
        onOpenLoginPreview={() => setAccountModalOpen(true)}
      />

      {/* Responsive or Simulated Multi-Device Viewport Container */}
      <div className={`${frameWrapperClass} theme-${styleId}`}>
        <AppShell
          styleId={styleId}
          device={device}
          activePage={activePage}
          onNavigate={setActivePage}
          currentUser={currentUser}
          selectedCount={activeConstraints.length}
          onOpenAccountModal={() => setAccountModalOpen(true)}
        >
          {activePage === 'workbench' && (
            <WorkbenchView
              styleId={styleId}
              device={device}
              currentUser={currentUser}
              items={activeItems}
              constraints={activeConstraints}
              onRemoveConstraint={(id) => handleSetConstraint(id, null)}
              attachedInspiration={isFrank ? attachedInspiration : null}
              onClearInspiration={() => setAttachedInspiration(null)}
              preferences={activePreferences}
              proposals={activeProposals}
              selectedProposalId={selectedProposalId}
              onSelectProposal={setSelectedProposalId}
              onSwitchProposalVersion={(pid, ver) =>
                setFrankProposals((prev) =>
                  prev.map((p) => (p.proposalId === pid ? { ...p, currentVersion: ver } : p))
                )
              }
              messages={activeMessages}
              onSendPrompt={handleSendPrompt}
              onOpenItem={setActiveItemModal}
              onOpenUnownedModal={(proposalId, slotIndex, slot) =>
                setUnownedModalTarget({ proposalId, slotIndex, slot })
              }
              onSaveProposal={handleSaveProposal}
              onRateProposal={handleRateProposal}
              onOpenPrefConfirm={(rule, occasion) => setPrefDraft({ rule, occasion })}
              onGoWardrobe={() => setActivePage('wardrobe')}
              onGoInspirations={() => setActivePage('inspirations')}
            />
          )}

          {activePage === 'wardrobe' && (
            <WardrobeView
              styleId={styleId}
              device={device}
              items={activeItems}
              selectedConstraints={activeConstraints}
              onSetConstraint={handleSetConstraint}
              onOpenItem={setActiveItemModal}
              onGoWorkbench={() => setActivePage('workbench')}
              onGoIntake={(tab) => {
                setIntakeTab(tab);
                setActivePage('intake');
              }}
            />
          )}

          {activePage === 'intake' && (
            <IntakeAndMatchView
              styleId={styleId}
              device={device}
              initialTab={intakeTab}
              items={activeItems}
              onAddNewItem={handleAddNewItem}
              onAddPhotoToExisting={handleAddPhotoToExisting}
              onSelectForToday={(id) => {
                handleSetConstraint(id, 'must');
                showToast(`已確認 ${id} 並加入今日必穿單品`);
              }}
              onOpenItem={setActiveItemModal}
            />
          )}

          {activePage === 'inspirations' && (
            <InspirationView
              styleId={styleId}
              device={device}
              inspirations={activeInspirations}
              onAddInspiration={(ins) => setFrankInspirations((prev) => [ins, ...prev])}
              onUseForWorkbench={(ins) => {
                setAttachedInspiration(ins);
                setActivePage('workbench');
                showToast(`已帶入靈感「${ins.title}」至今日搭配工作台`);
              }}
            />
          )}

          {activePage === 'diary' && (
            <ArchiveDiaryView
              styleId={styleId}
              device={device}
              items={activeItems}
              inspirations={activeInspirations}
              savedOutfits={activeSavedOutfits}
              wearLogs={activeWearLogs}
              preferences={activePreferences}
              onTogglePreference={(prefId) =>
                setFrankPreferences((prev) =>
                  prev.map((p) => (p.preferenceId === prefId ? { ...p, enabled: !p.enabled } : p))
                )
              }
              onAddWearLog={(log) => {
                setFrankWearLogs((prev) => [log, ...prev]);
                showToast(`已新增實穿紀錄 ${log.wearId}（原圖進 Drive，不自動新增衣服）`);
              }}
              onReopenOutfit={(outfit) => {
                const locked = outfit.slots
                  .filter((s) => s.itemId && (s.slot === '外套' || s.slot === '下身'))
                  .map((s) => ({ itemId: s.itemId!, role: 'must' as const }));
                setFrankConstraints(locked);
                setActivePage('workbench');
                showToast(`已重開「${outfit.title}」回今日搭配工作台`);
              }}
              onOpenItem={setActiveItemModal}
              onOpenPrefConfirm={(rule, occasion) => setPrefDraft({ rule, occasion })}
            />
          )}
        </AppShell>
      </div>

      {/* Global Toast */}
      {toast && (
        <div className="fixed bottom-6 left-1/2 z-50 -translate-x-1/2 rounded-full bg-neutral-950/92 px-4 py-2.5 text-xs font-medium text-white shadow-2xl ring-1 ring-white/15 backdrop-blur-md">
          {toast}
        </div>
      )}

      {/* Modals */}
      <ItemDetailModal
        item={activeItemModal}
        onClose={() => setActiveItemModal(null)}
        onUpdateStatus={handleUpdateItemStatus}
        onSelectMustWear={(id) => {
          handleSetConstraint(id, 'must');
          showToast(`已將 ${id} 設為今日必穿單品`);
        }}
      />

      <UnownedItemModal
        target={unownedModalTarget}
        closetItems={activeItems}
        onClose={() => setUnownedModalTarget(null)}
        onSubstituteCloset={(pid, idx, item) => {
          updateSlotInProposal(
            pid,
            idx,
            { slot: '鞋履', itemId: item.itemId, label: item.name, status: 'in_closet' },
            `已用衣櫃單品 ${item.itemId}「${item.name}」替換未入庫鞋款`
          );
          showToast(`已沿用衣櫃單品 ${item.itemId} 替換完成`);
        }}
        onConfirmUnlisted={(pid, idx, desc) => {
          updateSlotInProposal(
            pid,
            idx,
            {
              slot: '鞋履',
              label: desc,
              status: 'owned_unlisted',
              unlistedNote: desc,
              unownedPreviewUrl: '/images/brown-loafers.jpg',
            },
            `已標記「已擁有・未入庫」暫用快照（稍後可進 F02 正式入庫）`
          );
          showToast('已標記為「已擁有・未入庫」，現在可以直接儲存這套搭配');
        }}
        onAskAiSwap={(pid, idx) => {
          const fallback = frankItems.find((i) => i.itemId === 'ITM-0009')!;
          updateSlotInProposal(
            pid,
            idx,
            {
              slot: '鞋履',
              itemId: fallback.itemId,
              label: fallback.name,
              status: 'substituted',
            },
            `AI 已自動從你的衣櫃改配 ${fallback.itemId}「${fallback.name}」`
          );
          showToast(`AI 已從你衣櫃改配 ${fallback.name}`);
        }}
      />

      <AccountAndProvisionModal
        open={accountModalOpen}
        onClose={() => setAccountModalOpen(false)}
        profiles={profiles}
        currentUser={currentUser}
        onSwitchUser={(id) => {
          setCurrentUserId(id);
          const next = profiles.find((p) => p.profileId === id);
          if (next) showToast(`已切換帳號至 ${next.displayName}（載入獨立 Drive 與 Sheets）`);
        }}
        onAddUserProfile={(created) => {
          setProfiles((prev) => [...prev, created]);
          showToast(`已自動建檔並綁定 ${created.displayName} 的 Drive 資料夾與試算表`);
        }}
      />

      <PreferenceConfirmModal
        draft={prefDraft}
        onClose={() => setPrefDraft(null)}
        onConfirm={handleConfirmPreference}
      />

      <StyleCompareModal
        open={compareModalOpen}
        currentStyle={styleId}
        onSelectStyle={handleSelectStyle}
        onClose={() => setCompareModalOpen(false)}
      />
    </div>
  );
}

export default App;
