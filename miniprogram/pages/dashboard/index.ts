import {
  canItemTransferToFreezer,
  DEFAULT_LOCATIONS,
  findPresetByName,
  FRESH_FOOD_PRESETS,
  getLocationName,
  getPresetsForTray,
  adaptPresetForFreezer,
  getRecommendedFreezerExtendDays,
  getZoneIconPath,
  guessPresetByName,
  inferTrayTheme,
  inferZoneTone,
  QUICK_DURATION_OPTIONS,
  resolveItemIconPath,
  resolveOpenedDays,
  resolvePresetLocationId,
  UNIT_OPTIONS,
  ZoneTone,
} from '../../constants/presets';
import {
  FamilySpace,
  FreshPreset,
  InventoryItem,
  ItemOwnership,
  SpaceSummaryItem,
  SpaceTemplateId,
  StorageLocation,
  TrayTheme,
} from '../../models/types';
import { lookupBarcode } from '../../services/barcode.service';
import {
  batchCreateItems,
  batchTransferToFreezer,
  batchUpdateItemStatus,
  createItem,
  getDashboardSummary,
  markItemOpened,
  moveItemLocation,
  transferItemToFreezer,
  updateItemStatus,
} from '../../services/item.service';
import { addShoppingItem } from '../../services/shopping.service';
import {
  initUserProfile,
  listMySpaces,
  switchSpace,
} from '../../services/space.service';
import {
  maybeAutoTopUpQuota,
  requestAndAccumulateSubscribeQuota,
} from '../../services/subscribe.service';
import {
  addDaysToYMD,
  computeEffectiveExpireDate,
  computeNextRemindTimestamp,
  formatDateYMD,
  formatRemainingShort,
  getExpiryHealthStatus,
  getRemainingDays,
  parseYMDToTimestamp,
} from '../../utils/date';
import { parsePositiveInt } from '../../utils/validator';
import { tapFeedback } from '../../utils/feedback';
import { shortName, takePendingUndo, UNDO_DURATION_MS } from '../../utils/undo';
import { takePendingBatchOpen } from '../../utils/nav-intent';
import { setItemPeek } from '../../utils/item-peek';
import { parseQuickItems } from '../../utils/parse';
import { localDb } from '../../services/local-db';
import { isCloudReady } from '../../services/cloud';
import { invalidateProfileCache } from '../../services/profile-cache';

interface TrayView {
  id: string;
  name: string;
  subtitle: string;
  group: string;
  trayTheme: TrayTheme;
  tone: ZoneTone;
  zoneIcon: string;
  totalCount: number;
  visibleItems: InventoryItem[];
  hasOverflow: boolean;
  expanded: boolean;
  /** 只有 1~2 件：横向紧凑排布，省首屏高度 */
  compact: boolean;
  isOrphan?: boolean;
}

interface TodayRowView {
  _id: string;
  name: string;
  iconPath: string;
  imageFileId: string;
  locationName: string;
  badgeText: string;
  health: 'expired' | 'expiring';
  canFreeze: boolean;
}

interface QuickParsedView {
  key: string;
  name: string;
  quantity: number;
  unit: string;
  categoryId: string;
  shelfLifeDays: number;
  remindDaysBefore: number;
  locationId: string;
  locationName: string;
  iconKey: string;
}

interface ActionItemView extends InventoryItem {
  locationName: string;
  iconPath: string;
  remainingDays: number;
  canFreeze: boolean;
  freezerExtendDays: number;
  ownerLabel: string;
}

interface UrgentItemView {
  _id: string;
  name: string;
  iconPath: string;
  imageFileId: string;
  badgeText: string;
  healthStatus: 'expired' | 'expiring';
}

/** 首页「今天要处理」横滑条最多展示的数量 */
const URGENT_STRIP_LIMIT = 12;
/** 每个收纳区默认展示的件数；横版小卡每行 2 张，取偶数避免最后一行空一格 */
const TRAY_PREVIEW_COUNT = 6;

/** 完成类动效时长（与 app.less 的 fkPopOut 一致） */
const POP_OUT_MS = 240;

const VIEW_MODE_STORAGE_KEY = 'fk_dashboard_view_mode';
const SWIPE_HINT_STORAGE_KEY = 'fk_swipe_hint_done';
const GUIDE_STORAGE_KEY = 'fk_guide_done_v1';
const BACKUP_AT_STORAGE_KEY = 'fk_last_backup_at';
const BACKUP_SNOOZE_STORAGE_KEY = 'fk_backup_snooze_at';
/** 超过这个件数、且这么久没备份，就提醒一次 */
const BACKUP_REMIND_MIN_ITEMS = 30;
const BACKUP_REMIND_INTERVAL_MS = 30 * 24 * 3600 * 1000;
/** 「临期先吃」只看能吃的分类 */
const EDIBLE_CATEGORY_IDS = new Set(['veggie_fruit', 'meat_egg_dairy', 'seafood', 'ready_meal', 'snack_drink']);

function readStorageNumber(key: string): number {
  try {
    return Number(wx.getStorageSync(key)) || 0;
  } catch {
    return 0;
  }
}

type HealthTone = 'expired' | 'expiring' | 'fresh';

interface ZoneAnchor {
  id: string;
  name: string;
  tone: ZoneTone;
  count: number;
}

interface ExpiryRowView {
  _id: string;
  name: string;
  iconPath: string;
  imageFileId: string;
  locationName: string;
  quantity: number;
  unit: string;
  isOpened: boolean;
  effectiveExpireDate: string;
  badgeText: string;
  health: HealthTone;
}

interface ExpiryGroupView {
  key: string;
  title: string;
  tone: HealthTone;
  items: ExpiryRowView[];
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 读取导航栏尺寸（自定义导航栏需要与右上角胶囊按钮对齐） */
function readNavMetrics(): { statusBarHeight: number; navInnerHeight: number; navHeight: number; capsuleSpace: number; windowWidth: number } {
  let statusBarHeight = 20;
  let windowWidth = 375;
  try {
    const win = wx.getWindowInfo();
    statusBarHeight = win.statusBarHeight || 20;
    windowWidth = win.windowWidth || 375;
  } catch (err) {
    console.warn('读取窗口信息失败，使用默认导航尺寸', err);
  }
  let navInnerHeight = 44;
  let capsuleSpace = 96;
  try {
    const menu = wx.getMenuButtonBoundingClientRect();
    if (menu && menu.height) {
      navInnerHeight = (menu.top - statusBarHeight) * 2 + menu.height;
      capsuleSpace = windowWidth - menu.left + 8;
    }
  } catch (err) {
    console.warn('读取胶囊按钮位置失败，使用默认导航尺寸', err);
  }
  return { statusBarHeight, navInnerHeight, navHeight: statusBarHeight + navInnerHeight, capsuleSpace, windowWidth };
}

function buildOverviewMessage(expired: number, expiring: number, fresh: number): { msg: string; tone: HealthTone | 'empty' } {
  if (expired > 0) return { msg: `有 ${expired} 件已过期，建议尽快清理`, tone: 'expired' };
  if (expiring > 0) return { msg: `${expiring} 件快到期了，记得优先用掉`, tone: 'expiring' };
  if (fresh > 0) return { msg: `全部 ${fresh} 件状态良好，鲜鲜帮你盯着保质期`, tone: 'fresh' };
  return { msg: '', tone: 'empty' };
}

/** 首页快照：只在云端模式下存，用来冷启动秒开 */
const DASH_SNAPSHOT_KEY = 'fk_dash_snapshot_v1';
const DASH_SNAPSHOT_MAX_ITEMS = 300;

interface DashboardSnapshot {
  savedAt: number;
  patch: Record<string, unknown>;
  items: InventoryItem[];
}

function readDashboardSnapshot(): DashboardSnapshot | null {
  if (!isCloudReady()) return null;
  try {
    const raw = wx.getStorageSync(DASH_SNAPSHOT_KEY) as DashboardSnapshot | '';
    if (!raw || typeof raw !== 'object' || !raw.patch || !Array.isArray(raw.items)) return null;
    return raw;
  } catch (err) {
    console.warn('读取首页快照失败', err);
    return null;
  }
}

function saveDashboardSnapshot(patch: Record<string, unknown>, items: InventoryItem[]) {
  if (!isCloudReady()) return;
  const snapshot: DashboardSnapshot = {
    savedAt: Date.now(),
    patch,
    items: items.slice(0, DASH_SNAPSHOT_MAX_ITEMS),
  };
  wx.setStorage({
    key: DASH_SNAPSHOT_KEY,
    data: snapshot,
    fail: (err) => console.warn('保存首页快照失败', err),
  });
}

interface BatchPresetView extends FreshPreset {
  targetLocationName: string;
}

type StatusFilter = 'all' | 'expired' | 'expiring' | 'fresh';

Page({
  data: {
    previewCount: TRAY_PREVIEW_COUNT,
    loaded: false,
    currentOpenid: '',
    currentNickName: '新鲜主理人',
    spaceId: '',
    // 不放默认空间名：首次加载时标题不会先闪「我的小家」再跳成真实名字
    spaceName: '',
    spaceType: 'family' as 'family' | 'shared' | 'personal',
    templateId: 'home' as SpaceTemplateId,
    locations: DEFAULT_LOCATIONS as StorageLocation[],
    subscribeQuota: 0,

    expiredCount: 0,
    expiringCount: 0,
    freshCount: 0,
    totalCount: 0,
    shownExpired: 0,
    shownExpiring: 0,
    shownFresh: 0,
    overviewMsg: '',
    overviewTone: 'empty' as HealthTone | 'empty',
    /** 今天要处理（已过期 + 临期）总件数 */
    todayCount: 0,
    /** 临期先吃：可以吃的临期物品名 */
    eatFirstMap: {} as Record<string, boolean>,
    /** 备份提醒（仅本地模式） */
    backupHint: '',
    /** 第一次进入：新手引导 */
    showGuide: false,
    guideHasSample: false,
    /** 到期视角：第一行左滑演示，只演示一次 */
    swipeHint: false,
    /** 分区锚点：当前滚动到的收纳区 */
    activeZoneId: '',
    zoneScrollIntoView: '',

    // 自定义导航栏
    statusBarHeight: 20,
    navInnerHeight: 44,
    navHeight: 64,
    capsuleSpace: 96,

    viewMode: 'zone' as 'zone' | 'expiry',
    zoneAnchors: [] as ZoneAnchor[],
    expiryGroups: [] as ExpiryGroupView[],
    leavingId: '',
    introAnim: false,

    groupTabs: ['全部'] as string[],
    activeGroup: '全部',
    statusFilter: 'all' as StatusFilter,
    onlyMine: false,
    expandedMap: {} as Record<string, boolean>,
    trayViews: [] as TrayView[],
    urgentItems: [] as UrgentItemView[],

    undoBar: null as { text: string; canAddShop: boolean } | null,

    // Sheet 5: 今天要处理（提醒直达，批量处理）
    showTodaySheet: false,
    todayRows: [] as TodayRowView[],
    todaySelectedMap: {} as Record<string, boolean>,
    todaySelectedCount: 0,
    todayCanFreezeCount: 0,
    todayBusy: false,

    // Sheet 1: 空间切换 & 新建
    showSpaceModal: false,
    spaceListLoading: false,
    spaceSummaries: [] as SpaceSummaryItem[],
    showCreateSpace: false,
    spaceNames: [] as string[],

    // Sheet 2: +放入 3秒速录抽屉
    showQuickAddModal: false,
    quickTargetLocationId: '',
    quickTargetLocationName: '',
    quickPresets: [] as FreshPreset[],
    quickDurationOptions: QUICK_DURATION_OPTIONS,
    quickActiveDays: 7,
    quickIsFreeze: false,
    quickExpirePreview: addDaysToYMD(formatDateYMD(), 7),
    quickName: '',
    quickCategoryId: 'daily',
    quickIconKey: '',
    quickQty: 1,
    quickUnitIndex: 0,
    units: UNIT_OPTIONS,
    quickRemindDays: 1,
    quickOwnership: 'personal' as ItemOwnership,
    quickSaving: false,

    // Sheet 3: 物品贴纸快捷操作抽屉
    selectedStickerId: '',
    actionItem: null as ActionItemView | null,
    actionAddShop: false,
    actionPanel: 'none' as 'none' | 'open' | 'move',
    actionOpenedDaysText: '3',
    actionOpenPreview: '',
    actionBusy: false,

    // Sheet 4: 买菜速录
    showBatchModal: false,
    batchOwnership: 'personal' as ItemOwnership,
    batchTab: 'recommended' as 'recommended' | 'all',
    batchTotalCount: FRESH_FOOD_PRESETS.length,
    batchPresets: [] as BatchPresetView[],
    selectedPresetIds: [] as string[],
    selectedPresetMap: {} as Record<string, boolean>,
    batchQtyMap: {} as Record<string, number>,
    batchSaving: false,
    batchQuickText: '',
    batchParsed: [] as QuickParsedView[],
  },

  _undoItems: [] as InventoryItem[],
  _undoTimer: null as ReturnType<typeof setTimeout> | null,
  _countAnimated: false,
  _windowWidth: 375,
  _windowHeight: 667,
  /** 在库物品全集：只在逻辑层用，不进 data，减少 setData 体积 */
  _allActiveItems: [] as InventoryItem[],
  _openTodayOnLoad: false,
  _spaceModalOpenedAt: 0,
  _zoneObserver: null as WechatMiniprogram.IntersectionObserver | null,

  onLoad(query: Record<string, string | undefined>) {
    const metrics = readNavMetrics();
    this._windowWidth = metrics.windowWidth;
    try {
      this._windowHeight = wx.getWindowInfo().windowHeight || 667;
    } catch {
      this._windowHeight = 667;
    }
    // 订阅消息「点击查看」带 from=remind：加载完直接弹出「今天要处理」
    this._openTodayOnLoad = Boolean(query && query.from === 'remind');
    let viewMode: 'zone' | 'expiry' = 'zone';
    try {
      if (wx.getStorageSync(VIEW_MODE_STORAGE_KEY) === 'expiry') viewMode = 'expiry';
    } catch (err) {
      console.warn('读取首页视角失败', err);
    }
    this.setData({
      statusBarHeight: metrics.statusBarHeight,
      navInnerHeight: metrics.navInnerHeight,
      navHeight: metrics.navHeight,
      capsuleSpace: metrics.capsuleSpace,
      viewMode,
    });
    this.applyDashboardSnapshot();
  },

  /** 冷启动先画上次的首页数据，云端数据回来后再覆盖，省掉首屏等待和「我的小家」默认标题闪一下 */
  applyDashboardSnapshot() {
    const snapshot = readDashboardSnapshot();
    if (!snapshot) return;
    this._allActiveItems = snapshot.items;
    this._countAnimated = true;
    const p = snapshot.patch;
    this.setData(
      {
        ...p,
        shownExpired: Number(p.expiredCount) || 0,
        shownExpiring: Number(p.expiringCount) || 0,
        shownFresh: Number(p.freshCount) || 0,
      },
      () => this.rebuildTrays()
    );
  },

  async onShow() {
    // 从录入页顶部切到「买菜速录」回来：直接打开速录抽屉（首页数据已在，不用等刷新）
    if (takePendingBatchOpen()) this.onOpenBatchModal();
    await this.loadDashboard();
    // 从详情页「已用完 / 丢弃」返回时，补上撤销条
    const pendingUndo = takePendingUndo();
    if (pendingUndo) this.showUndo([pendingUndo.item], pendingUndo.text, pendingUndo.canAddShop);
    if (this._openTodayOnLoad) {
      this._openTodayOnLoad = false;
      if (this.data.todayCount > 0) this.onOpenTodaySheet();
    }
    this.checkFirstRunGuide();
  },

  /** 首屏数字从 0 滚动到目标值，只在冷启动播放一次 */
  animateCounts(expired: number, expiring: number, fresh: number) {
    if (this._countAnimated) {
      this.setData({ shownExpired: expired, shownExpiring: expiring, shownFresh: fresh });
      return;
    }
    this._countAnimated = true;
    const steps = 10;
    let i = 0;
    const tick = () => {
      i += 1;
      const ratio = 1 - Math.pow(1 - i / steps, 3);
      this.setData({
        shownExpired: Math.round(expired * ratio),
        shownExpiring: Math.round(expiring * ratio),
        shownFresh: Math.round(fresh * ratio),
      });
      if (i < steps) setTimeout(tick, 36);
    };
    tick();
    // 收纳区卡片依次淡入，播完关掉，避免之后每次刷新都闪
    this.setData({ introAnim: true });
    setTimeout(() => this.setData({ introAnim: false }), 900);
  },

  onHide() {
    this.clearUndoTimer();
    if (this.data.undoBar) {
      this._undoItems = [];
      this.setData({ undoBar: null });
    }
  },

  onUnload() {
    this.clearUndoTimer();
    this.disconnectZoneObserver();
  },

  clearUndoTimer() {
    if (this._undoTimer) {
      clearTimeout(this._undoTimer);
      this._undoTimer = null;
    }
  },

  /** 撤销条：8 秒后自动消失；手指按在条上时暂停计时，松开后重新计 8 秒 */
  showUndo(items: InventoryItem[], text: string, canAddShop: boolean) {
    this.clearUndoTimer();
    this._undoItems = items;
    this.setData({ undoBar: { text, canAddShop } });
    this.startUndoTimer();
  },

  startUndoTimer() {
    this.clearUndoTimer();
    this._undoTimer = setTimeout(() => {
      this._undoTimer = null;
      this._undoItems = [];
      this.setData({ undoBar: null });
    }, UNDO_DURATION_MS);
  },

  onUndoTouchStart() {
    this.clearUndoTimer();
  },

  onUndoTouchEnd() {
    if (this.data.undoBar) this.startUndoTimer();
  },

  async onPullDownRefresh() {
    // 下拉刷新时强制重新取用户资料，不用内存缓存
    invalidateProfileCache();
    try {
      await this.loadDashboard();
    } finally {
      wx.stopPullDownRefresh();
    }
  },

  async loadDashboard() {
    try {
      const app = getApp<IAppOption>();
      const profileRes = await initUserProfile();
      const space = profileRes.space;
      const spaceId = space._id || '';
      const openid = profileRes.user.openid;
      const currentNickName = profileRes.user.nickName || '新鲜主理人';

      app.globalData.openid = openid;
      app.globalData.currentSpaceId = spaceId;

      const locations = (space.locations && space.locations.length > 0 ? space.locations : DEFAULT_LOCATIONS).map(
        (loc) => ({
          ...loc,
          group: loc.group || '默认',
          trayTheme: inferTrayTheme(loc),
          subtitle: loc.subtitle || '',
        })
      );

      const onlyMine = space.spaceType === 'shared' ? this.data.onlyMine : false;
      const summary = await getDashboardSummary(spaceId, onlyMine);

      const overview = buildOverviewMessage(summary.expiredCount, summary.expiringCount, summary.freshCount);
      this._allActiveItems = summary.allActiveItems || [...summary.urgentItems, ...summary.freshItems];
      this.refreshBackupHint(summary.expiredCount + summary.expiringCount + summary.freshCount);

      const spaceChanged = Boolean(this.data.spaceId) && this.data.spaceId !== spaceId;
      const patch = {
        loaded: true,
        currentOpenid: openid,
        currentNickName,
        spaceId,
        spaceName: space.name,
        spaceType: space.spaceType || 'family',
        templateId: space.templateId || 'home',
        locations,
        subscribeQuota: profileRes.user.subscribeQuota,
        expiredCount: summary.expiredCount,
        expiringCount: summary.expiringCount,
        freshCount: summary.freshCount,
        totalCount: summary.expiredCount + summary.expiringCount + summary.freshCount,
        overviewMsg: overview.msg,
        overviewTone: overview.tone,
        todayCount: summary.expiredCount + summary.expiringCount,
        onlyMine,
      };
      this.setData(spaceChanged ? { ...patch, activeZoneId: '' } : patch, () => {
        this.rebuildTrays();
        this.animateCounts(summary.expiredCount, summary.expiringCount, summary.freshCount);
        if (spaceChanged) this.resetZoneScroll();
      });
      saveDashboardSnapshot(patch, this._allActiveItems);
    } catch (err) {
      console.error('加载收纳格看板失败:', err);
      wx.showToast({ title: '加载数据失败，请重试', icon: 'none' });
    }
  },

  /** 换了空间后，分区胶囊横向滚动回到最左边 */
  resetZoneScroll() {
    const first = this.data.zoneAnchors[0];
    if (!first) return;
    this.setData({ zoneScrollIntoView: '' }, () => {
      this.setData({ zoneScrollIntoView: `zc-${first.id}` });
    });
  },

  rebuildTrays() {
    const { locations, statusFilter, expandedMap } = this.data;
    const allActiveItems = this._allActiveItems;
    const today = formatDateYMD();

    const filteredItems = allActiveItems.filter((item) => {
      if (statusFilter === 'all') return true;
      const days = getRemainingDays(item.effectiveExpireDate, today);
      const health = getExpiryHealthStatus(days, item.remindDaysBefore);
      return health === statusFilter;
    });

    const knownLocationIds = new Set(locations.map((loc) => loc.id));

    // 「需尽快处理」：跨收纳格汇总已过期 + 临期物品，按到期日升序（allActiveItems 已按到期排序）
    const urgentItems: UrgentItemView[] = [];
    for (const item of allActiveItems) {
      if (urgentItems.length >= URGENT_STRIP_LIMIT) break;
      if (!item._id) continue;
      const days = getRemainingDays(item.effectiveExpireDate, today);
      const health = getExpiryHealthStatus(days, item.remindDaysBefore ?? 1);
      if (health === 'fresh') continue;
      urgentItems.push({
        _id: item._id,
        name: item.name,
        imageFileId: item.imageFileId || '',
        iconPath: item.imageFileId
          ? item.imageFileId
          : resolveItemIconPath({ iconKey: item.iconKey, iconPicked: item.iconPicked, name: item.name, categoryId: item.categoryId }),
        badgeText: formatRemainingShort(days),
        healthStatus: health,
      });
    }

    const trayViews: TrayView[] = locations
      .map((loc) => {
        const trayItems = filteredItems.filter((it) => it.locationId === loc.id);
        const expanded = Boolean(expandedMap[loc.id]);
        const hasOverflow = trayItems.length > TRAY_PREVIEW_COUNT;
        const visibleItems = expanded || !hasOverflow ? trayItems : trayItems.slice(0, TRAY_PREVIEW_COUNT);

        const tone = inferZoneTone(loc);
        return {
          id: loc.id,
          name: loc.name,
          subtitle: loc.subtitle || '',
          group: loc.group || '默认',
          trayTheme: inferTrayTheme(loc),
          tone,
          zoneIcon: getZoneIconPath(tone, loc),
          totalCount: trayItems.length,
          visibleItems,
          hasOverflow,
          expanded,
          // 所有收纳区统一用横版小卡（每行 2 张），不再按件数切换
          compact: true,
        };
      })
      .filter((tray) => statusFilter === 'all' || tray.totalCount > 0);

    {
      const orphanItems = filteredItems.filter((it) => !knownLocationIds.has(it.locationId));
      if (orphanItems.length > 0) {
        const expanded = Boolean(expandedMap.__orphan);
        const hasOverflow = orphanItems.length > TRAY_PREVIEW_COUNT;
        trayViews.push({
          id: '__orphan',
          name: '未归位',
          subtitle: '原收纳格已删除',
          group: '默认',
          trayTheme: 'neutral',
          tone: 'neutral',
          zoneIcon: getZoneIconPath('neutral'),
          totalCount: orphanItems.length,
          visibleItems: expanded || !hasOverflow ? orphanItems : orphanItems.slice(0, TRAY_PREVIEW_COUNT),
          hasOverflow,
          expanded,
          compact: true,
          isOrphan: true,
        });
      }
    }

    const zoneAnchors: ZoneAnchor[] = trayViews.map((tray) => ({
      id: tray.id,
      name: tray.name,
      tone: tray.tone,
      count: tray.totalCount,
    }));

    // 临期先吃：还没过期、能吃的临期物品，按到期先后取前 3 个，直接标在「今天要处理」那排物品上
    const eatFirstMap: Record<string, boolean> = {};
    const eatFirstNames: string[] = [];
    for (const item of allActiveItems) {
      if (eatFirstNames.length >= 3) break;
      if (!EDIBLE_CATEGORY_IDS.has(item.categoryId)) continue;
      const days = getRemainingDays(item.effectiveExpireDate, today);
      if (days < 0) continue;
      if (getExpiryHealthStatus(days, item.remindDaysBefore ?? 1) !== 'expiring') continue;
      if (eatFirstNames.includes(item.name)) continue;
      eatFirstNames.push(item.name);
      if (item._id) eatFirstMap[item._id] = true;
    }

    const activeZoneId =
      this.data.activeZoneId && zoneAnchors.some((z) => z.id === this.data.activeZoneId)
        ? this.data.activeZoneId
        : zoneAnchors[0]?.id || '';

    this.setData(
      {
        trayViews,
        urgentItems,
        zoneAnchors,
        activeZoneId,
        eatFirstMap,
        expiryGroups: this.buildExpiryGroups(filteredItems, today),
      },
      () => this.observeZones()
    );
  },

  disconnectZoneObserver() {
    if (this._zoneObserver) {
      this._zoneObserver.disconnect();
      this._zoneObserver = null;
    }
  },

  /** 分区锚点随滚动高亮：观察吸顶栏下方一条窄带，哪个收纳区经过这条带就点亮哪个 */
  observeZones() {
    this.disconnectZoneObserver();
    if (this.data.viewMode !== 'zone' || this.data.trayViews.length === 0) return;
    const zoneBarPx = Math.round((104 * this._windowWidth) / 750);
    const bandTop = this.data.navHeight + zoneBarPx + 8;
    const observer = this.createIntersectionObserver({ observeAll: true });
    observer
      .relativeToViewport({ top: -bandTop, bottom: -(this._windowHeight - bandTop - 24) })
      .observe('.tray-anchor', (res) => {
        if (!res.intersectionRatio) return;
        const id = String((res.dataset as Record<string, string>).zone || '');
        if (!id || id === this.data.activeZoneId) return;
        this.setData({ activeZoneId: id, zoneScrollIntoView: `zc-${id}` });
      });
    this._zoneObserver = observer;
  },

  /** 到期视角：已过期 / 3 天内 / 7 天内 / 30 天内 / 更久 */
  buildExpiryGroups(items: InventoryItem[], today: string): ExpiryGroupView[] {
    const defs: Array<{ key: string; title: string; tone: HealthTone; test: (d: number) => boolean }> = [
      { key: 'expired', title: '已过期', tone: 'expired', test: (d) => d < 0 },
      { key: 'd3', title: '3 天内到期', tone: 'expiring', test: (d) => d >= 0 && d <= 3 },
      { key: 'd7', title: '7 天内到期', tone: 'expiring', test: (d) => d > 3 && d <= 7 },
      { key: 'd30', title: '30 天内到期', tone: 'fresh', test: (d) => d > 7 && d <= 30 },
      { key: 'later', title: '更久以后', tone: 'fresh', test: (d) => d > 30 },
    ];
    const rows = items
      .filter((item) => Boolean(item._id))
      .map((item) => {
        const days = getRemainingDays(item.effectiveExpireDate, today);
        const health = getExpiryHealthStatus(days, item.remindDaysBefore ?? 1) as HealthTone;
        const row: ExpiryRowView = {
          _id: item._id as string,
          name: item.name,
          imageFileId: item.imageFileId || '',
          iconPath: item.imageFileId
            ? item.imageFileId
            : resolveItemIconPath({ iconKey: item.iconKey, iconPicked: item.iconPicked, name: item.name, categoryId: item.categoryId }),
          locationName: getLocationName(item.locationId, this.data.locations),
          quantity: item.quantity,
          unit: item.unit || '',
          isOpened: Boolean(item.isOpened),
          effectiveExpireDate: item.effectiveExpireDate,
          badgeText: formatRemainingShort(days),
          health,
        };
        return { row, days };
      })
      .sort((a, b) => a.days - b.days);

    return defs
      .map((def) => ({
        key: def.key,
        title: def.title,
        tone: def.tone,
        items: rows.filter((r) => def.test(r.days)).map((r) => r.row),
      }))
      .filter((g) => g.items.length > 0);
  },

  onSwitchViewMode(e: WechatMiniprogram.BaseEvent) {
    const mode = String(e.currentTarget.dataset.mode || 'zone') === 'expiry' ? 'expiry' : 'zone';
    if (mode === this.data.viewMode) return;
    this.setData({ viewMode: mode }, () => {
      this.observeZones();
      if (mode === 'expiry') this.maybePlaySwipeHint();
    });
    try {
      wx.setStorageSync(VIEW_MODE_STORAGE_KEY, mode);
    } catch (err) {
      console.warn('保存首页视角失败', err);
    }
  },

  /** 第一次看到可左滑的列表时，第一行自动左滑露出按钮再收回，只演示一次 */
  maybePlaySwipeHint() {
    if (this.data.expiryGroups.length === 0) return;
    try {
      if (wx.getStorageSync(SWIPE_HINT_STORAGE_KEY)) return;
      wx.setStorageSync(SWIPE_HINT_STORAGE_KEY, 1);
    } catch {
      return;
    }
    setTimeout(() => this.setData({ swipeHint: true }), 400);
  },

  /** 分区锚点：滚动到对应收纳区，扣掉导航栏和吸顶栏的高度 */
  onJumpZone(e: WechatMiniprogram.BaseEvent) {
    const id = String(e.currentTarget.dataset.id || '');
    if (!id) return;
    this.setData({ activeZoneId: id });
    const zoneBarPx = Math.round((104 * this._windowWidth) / 750);
    wx.pageScrollTo({
      selector: `#tray-${id}`,
      offsetTop: -(this.data.navHeight + zoneBarPx),
      duration: 260,
    });
  },

  findActiveItem(id: string): InventoryItem | undefined {
    return this._allActiveItems.find((it) => it._id === id);
  },

  onTapExpiryRow(e: WechatMiniprogram.CustomEvent) {
    const item = this.findActiveItem(String(e.detail.rowId || ''));
    if (!item) return;
    this.onTapSticker({ detail: { item } } as unknown as WechatMiniprogram.CustomEvent);
  },

  onSwipeAction(e: WechatMiniprogram.CustomEvent) {
    const item = this.findActiveItem(String(e.detail.rowId || ''));
    if (!item) return;
    if (e.detail.action === 'consume') {
      this.consumeItem(item, false);
    } else if (e.detail.action === 'discard') {
      this.confirmDiscardItem(item);
    }
  },

  onTapUrgentItem(e: WechatMiniprogram.BaseEvent) {
    const id = String(e.currentTarget.dataset.id || '');
    const item = this.findActiveItem(id);
    if (!item) return;
    this.onTapSticker({ detail: { item } } as unknown as WechatMiniprogram.CustomEvent);
  },

  onTapStatusPill(e: WechatMiniprogram.BaseEvent) {
    const next = String(e.currentTarget.dataset.status || 'all') as StatusFilter;
    if (next === 'all' || this.data.statusFilter === next) {
      this.setData({ statusFilter: 'all' }, () => this.rebuildTrays());
      return;
    }

    const countMap: Record<Exclude<StatusFilter, 'all'>, number> = {
      expired: this.data.expiredCount,
      expiring: this.data.expiringCount,
      fresh: this.data.freshCount,
    };
    const labelMap: Record<Exclude<StatusFilter, 'all'>, string> = {
      expired: '已过期',
      expiring: '临期',
      fresh: '新鲜',
    };
    if (countMap[next] === 0) {
      wx.showToast({ title: `暂无${labelMap[next]}物品`, icon: 'none' });
      return;
    }
    this.setData({ statusFilter: next }, () => this.rebuildTrays());
  },

  onToggleOnlyMine() {
    this.setData({ onlyMine: !this.data.onlyMine }, () => this.loadDashboard());
  },

  onToggleTrayExpand(e: WechatMiniprogram.BaseEvent) {
    const id = String(e.currentTarget.dataset.id || '');
    if (!id) return;
    const nextMap = { ...this.data.expandedMap, [id]: !this.data.expandedMap[id] };
    this.setData({ expandedMap: nextMap }, () => this.rebuildTrays());
  },

  async onRenewSubscribe() {
    const res = await requestAndAccumulateSubscribeQuota(true);
    if (res.accepted) {
      const nextQuota =
        typeof res.subscribeQuota === 'number' ? res.subscribeQuota : this.data.subscribeQuota + 1;
      this.setData({ subscribeQuota: nextQuota });
      wx.showToast({ title: '提醒次数 +1', icon: 'none' });
      return;
    }
    wx.showToast({ title: '未获得授权，可稍后再试', icon: 'none' });
  },

  onGoSearch() {
    wx.navigateTo({ url: '/pages/inventory/index?focus=1' });
  },

  /** 顶部「+ 录入」直接进录入页；要一次放多件，在录入页顶部切到「买菜速录」 */
  onOpenAddMenu() {
    wx.navigateTo({ url: '/pages/item-editor/index?from=dashboard' });
  },

  // ---------- Sheet 1: 多空间切换 & 快速新建 ----------
  async onOpenSpaceModal() {
    // 有上次的空间列表就先弹出来，后台再刷新；第一次打开也立即弹出并显示加载中
    this.setData({ showSpaceModal: true, spaceListLoading: this.data.spaceSummaries.length === 0 });
    this._spaceModalOpenedAt = Date.now();
    try {
      const res = await listMySpaces();
      this.setData({
        spaceListLoading: false,
        spaceSummaries: res.summaries.map((s) => ({ ...s, spaceId: s.space._id || '' })),
        spaceNames: res.summaries.map((s) => s.space.name),
      });
    } catch (err) {
      this.setData({ spaceListLoading: false });
      const message = err instanceof Error ? err.message : '加载空间列表失败';
      wx.showToast({ title: message, icon: 'none' });
    }
  },

  onCloseSpaceModal() {
    this.setData({ showSpaceModal: false });
  },

  async onSelectSpace(e: WechatMiniprogram.BaseEvent) {
    const id = String(e.currentTarget.dataset.id || '');
    // 弹窗已关（收起动画中）或刚弹出就收到的点击一律不算，防止点 × 关闭时误切空间
    if (!id || !this.data.showSpaceModal || Date.now() - this._spaceModalOpenedAt < 300) return;
    if (id === this.data.spaceId) {
      this.setData({ showSpaceModal: false });
      return;
    }
    this.setData({ showSpaceModal: false });
    wx.showLoading({ title: '切换中', mask: true });
    try {
      await switchSpace(id);
      wx.hideLoading();
      this.setData({
        activeGroup: '全部',
        statusFilter: 'all',
        expandedMap: {},
      });
      this.loadDashboard();
    } catch (err) {
      wx.hideLoading();
      const message = err instanceof Error ? err.message : '切换空间失败';
      wx.showToast({ title: message, icon: 'none' });
    }
  },

  onOpenCreateSpace() {
    this.setData({ showSpaceModal: false, showCreateSpace: true });
  },

  onCloseCreateSpace() {
    this.setData({ showCreateSpace: false });
  },

  onSpaceCreated(e: WechatMiniprogram.CustomEvent<{ space: FamilySpace }>) {
    const name = e.detail.space.name;
    this.setData({
      showCreateSpace: false,
      activeGroup: '全部',
      statusFilter: 'all',
      expandedMap: {},
    });
    wx.showToast({ title: `已切换到「${name}」`, icon: 'none' });
    this.loadDashboard();
  },

  onGoFamilyManage() {
    this.setData({ showSpaceModal: false });
    wx.navigateTo({ url: '/pages/family/index' });
  },

  // ---------- Sheet 2: 点击格子「+ 放入」3秒速录 ----------
  refreshQuickPreview(days?: number) {
    const safeDays = Math.max(1, days ?? this.data.quickActiveDays);
    this.setData({
      quickExpirePreview: addDaysToYMD(formatDateYMD(), safeDays),
    });
  },

  onTapPutInTray(e: WechatMiniprogram.BaseEvent) {
    const locationId = String(e.currentTarget.dataset.id || '');
    const loc = this.data.locations.find((l) => l.id === locationId) || this.data.locations[0];
    if (!loc) return;

    const presets = getPresetsForTray(loc, this.data.templateId);
    // 冷冻格默认按冷冻保存算：+3 月、提前 7 天提醒
    const isFreeze = inferTrayTheme(loc) === 'freeze';
    const defaultDays = isFreeze ? 90 : 7;

    this.setData(
      {
        showQuickAddModal: true,
        quickTargetLocationId: loc.id,
        quickTargetLocationName: loc.name,
        quickPresets: presets,
        quickName: '',
        quickCategoryId: 'daily',
        quickIconKey: '',
        quickActiveDays: defaultDays,
        quickIsFreeze: isFreeze,
        quickQty: 1,
        quickUnitIndex: 0,
        quickRemindDays: isFreeze ? 7 : 1,
        quickOwnership: this.data.spaceType === 'shared' ? 'personal' : 'public',
      },
      () => this.refreshQuickPreview(defaultDays)
    );
  },

  onCloseQuickAdd() {
    this.setData({ showQuickAddModal: false });
  },

  onQuickNameInput(e: WechatMiniprogram.Input) {
    const value = e.detail.value;
    const found = findPresetByName(value);
    const matched =
      found && this.data.quickIsFreeze ? adaptPresetForFreezer(found, this.data.quickTargetLocationId) : found;
    if (matched) {
      const unitIndex = Math.max(0, UNIT_OPTIONS.indexOf(matched.defaultUnit));
      this.setData(
        {
          quickName: value,
          quickCategoryId: matched.categoryId,
          quickIconKey: matched.iconKey,
          quickRemindDays: matched.remindDaysBefore,
          quickActiveDays: matched.shelfLifeDays,
          quickUnitIndex: unitIndex,
        },
        () => this.refreshQuickPreview(matched.shelfLifeDays)
      );
      return;
    }

    this.setData({
      quickName: value,
      quickIconKey: '',
      quickCategoryId: 'daily',
    });
  },

  onSelectQuickPreset(e: WechatMiniprogram.BaseEvent) {
    const id = String(e.currentTarget.dataset.id || '');
    const preset = this.data.quickPresets.find((p) => p.id === id);
    if (!preset) return;
    const unitIndex = Math.max(0, UNIT_OPTIONS.indexOf(preset.defaultUnit));
    this.setData(
      {
        quickName: preset.name,
        quickCategoryId: preset.categoryId,
        quickIconKey: preset.iconKey,
        quickActiveDays: preset.shelfLifeDays,
        quickUnitIndex: unitIndex,
        quickRemindDays: preset.remindDaysBefore,
      },
      () => this.refreshQuickPreview(preset.shelfLifeDays)
    );
  },

  onSelectQuickDuration(e: WechatMiniprogram.BaseEvent) {
    const days = Number(e.currentTarget.dataset.days || 7);
    this.setData({ quickActiveDays: days }, () => this.refreshQuickPreview(days));
  },

  onDecQuickQty() {
    this.setData({ quickQty: Math.max(1, this.data.quickQty - 1) });
  },

  onIncQuickQty() {
    this.setData({ quickQty: this.data.quickQty + 1 });
  },

  onQuickUnitChange(e: WechatMiniprogram.PickerChange) {
    this.setData({ quickUnitIndex: Number(e.detail.value) });
  },

  onSelectQuickOwnership(e: WechatMiniprogram.BaseEvent) {
    const val = String(e.currentTarget.dataset.val || 'personal') as ItemOwnership;
    this.setData({ quickOwnership: val });
  },

  async onQuickScan() {
    try {
      const scanRes = await wx.scanCode({ scanType: ['barCode'] });
      const lookup = await lookupBarcode(scanRes.result);
      if (lookup.hit && lookup.product) {
        const days = lookup.product.defaultShelfLifeDays || 30;
        this.setData(
          {
            quickName: lookup.product.name,
            quickCategoryId: lookup.product.categoryId || 'daily',
            quickIconKey: '',
            quickActiveDays: days,
          },
          () => this.refreshQuickPreview(days)
        );
        wx.showToast({ title: '已识别条码商品', icon: 'success' });
      } else {
        this.setData({ showQuickAddModal: false });
        wx.navigateTo({
          url: `/pages/item-editor/index?locationId=${this.data.quickTargetLocationId}&barcode=${encodeURIComponent(scanRes.result)}`,
        });
      }
    } catch {
      // ignore cancel
    }
  },

  onGoFullEditorFromQuick() {
    const locId = this.data.quickTargetLocationId;
    const name = this.data.quickName.trim();
    const unit = this.data.units[this.data.quickUnitIndex] || '份';
    const params = [
      `locationId=${encodeURIComponent(locId)}`,
      `name=${encodeURIComponent(name)}`,
      `qty=${encodeURIComponent(String(this.data.quickQty))}`,
      `unit=${encodeURIComponent(unit)}`,
      `days=${encodeURIComponent(String(this.data.quickActiveDays))}`,
      `categoryId=${encodeURIComponent(this.data.quickCategoryId)}`,
      `iconKey=${encodeURIComponent(this.data.quickIconKey)}`,
    ];
    this.setData({ showQuickAddModal: false });
    wx.navigateTo({
      url: `/pages/item-editor/index?${params.join('&')}`,
    });
  },

  async onConfirmQuickAdd() {
    if (this.data.quickSaving) return;
    const name = this.data.quickName.trim();
    if (!name) {
      wx.showToast({ title: '请输入物品名称或点击上方预设', icon: 'none' });
      return;
    }

    this.setData({ quickSaving: true });
    try {
      await requestAndAccumulateSubscribeQuota(false);
      const today = formatDateYMD();
      const days = Math.max(1, this.data.quickActiveDays);
      const expireDate = addDaysToYMD(today, days);
      const remindDays = days <= 3 ? 1 : this.data.quickRemindDays;
      const unit = this.data.units[this.data.quickUnitIndex] || '份';

      await createItem({
        spaceId: this.data.spaceId,
        name,
        categoryId: this.data.quickCategoryId,
        locationId: this.data.quickTargetLocationId,
        quantity: this.data.quickQty,
        unit,
        purchaseDate: today,
        shelfLifeDays: days,
        expireDate,
        isOpened: false,
        openedDate: null,
        openedShelfLifeDays: null,
        effectiveExpireDate: expireDate,
        effectiveExpireTimestamp: parseYMDToTimestamp(expireDate),
        remindDaysBefore: remindDays,
        nextRemindTimestamp: computeNextRemindTimestamp(expireDate, remindDays),
        status: 'active',
        barcode: null,
        imageFileId: null,
        iconKey: this.data.quickIconKey || undefined,
        ownership: this.data.quickOwnership,
        ownerName:
          this.data.quickOwnership === 'public' ? '公用' : this.data.currentNickName || '我',
        notes: '',
      });

      this.setData({ showQuickAddModal: false });
      wx.showToast({ title: `已放入「${this.data.quickTargetLocationName}」`, icon: 'none' });
      this.loadDashboard();
    } catch (err) {
      const message = err instanceof Error ? err.message : '放入失败，请重试';
      wx.showToast({ title: message, icon: 'none' });
    } finally {
      this.setData({ quickSaving: false });
    }
  },

  // ---------- Sheet 3: 物品贴纸快捷操作抽屉 ----------
  computeOpenPreview(item: InventoryItem, daysText: string): string {
    const defaultDays = resolveOpenedDays(item);
    const days = parsePositiveInt(daysText, defaultDays);
    return computeEffectiveExpireDate({
      expireDate: item.expireDate,
      isOpened: true,
      openedDate: formatDateYMD(),
      openedShelfLifeDays: days,
    });
  },

  onTapSticker(e: WechatMiniprogram.CustomEvent) {
    const item = e.detail.item as InventoryItem;
    if (!item || !item._id) return;

    const remainingDays = getRemainingDays(item.effectiveExpireDate);
    const iconPath = item.imageFileId
      ? item.imageFileId
      : resolveItemIconPath({ iconKey: item.iconKey, iconPicked: item.iconPicked, name: item.name, categoryId: item.categoryId });

    let ownerLabel = '';
    if (this.data.spaceType === 'shared') {
      ownerLabel =
        item.ownership === 'public'
          ? '公用'
          : !this.data.currentOpenid || (item.ownerOpenid || item.createdBy) === this.data.currentOpenid
          ? '我的'
          : `@${item.ownerName || '成员'}`;
    }

    const actionItem: ActionItemView = {
      ...item,
      locationName: getLocationName(item.locationId, this.data.locations),
      iconPath,
      remainingDays,
      canFreeze: canItemTransferToFreezer(item, this.data.locations),
      freezerExtendDays: getRecommendedFreezerExtendDays(item),
      ownerLabel,
    };

    const openedDays = resolveOpenedDays(item);
    const daysText = String(openedDays);

    this.setData({
      selectedStickerId: item._id,
      actionItem,
      actionAddShop: false,
      actionPanel: 'none',
      actionOpenedDaysText: daysText,
      actionOpenPreview: this.computeOpenPreview(item, daysText),
    });
  },

  onCloseActionSheet() {
    this.setData({
      selectedStickerId: '',
      actionItem: null,
      actionPanel: 'none',
    });
  },

  onToggleActionAddShop() {
    this.setData({ actionAddShop: !this.data.actionAddShop });
  },

  onOpenActionOpenPanel() {
    const item = this.data.actionItem;
    if (!item) return;
    const nextPanel = this.data.actionPanel === 'open' ? 'none' : 'open';
    const defaultDays = resolveOpenedDays(item);
    const daysText = String(defaultDays);
    this.setData({
      actionPanel: nextPanel,
      actionOpenedDaysText: daysText,
      actionOpenPreview: this.computeOpenPreview(item, daysText),
    });
  },

  onOpenActionMovePanel() {
    const nextPanel = this.data.actionPanel === 'move' ? 'none' : 'move';
    this.setData({ actionPanel: nextPanel });
  },

  onActionOpenedDaysInput(e: WechatMiniprogram.Input) {
    const text = e.detail.value;
    const item = this.data.actionItem;
    this.setData({
      actionOpenedDaysText: text,
      actionOpenPreview: item ? this.computeOpenPreview(item, text) : this.data.actionOpenPreview,
    });
  },

  onActionOpenedDaysBlur() {
    const item = this.data.actionItem;
    const fallback = item ? resolveOpenedDays(item) : 3;
    const safeVal = parsePositiveInt(this.data.actionOpenedDaysText, fallback);
    const daysText = String(safeVal);
    this.setData({
      actionOpenedDaysText: daysText,
      actionOpenPreview: item ? this.computeOpenPreview(item, daysText) : this.data.actionOpenPreview,
    });
  },

  async onActionDecrement() {
    const item = this.data.actionItem;
    if (!item || !item._id || this.data.actionBusy) return;
    this.setData({ actionBusy: true });
    try {
      await updateItemStatus({ itemId: item._id, deltaQuantity: -1 });
      const nextQuota = await maybeAutoTopUpQuota(this.data.subscribeQuota);
      if (nextQuota !== null) this.setData({ subscribeQuota: nextQuota });
      this.onCloseActionSheet();
      const remainQty = Math.max(0, item.quantity - 1);
      if (remainQty <= 0) {
        this.showUndo([item], `已用完「${shortName(item.name)}」`, true);
      } else {
        wx.showToast({ title: `还剩 ${remainQty}${item.unit}`, icon: 'none' });
      }
      this.loadDashboard();
    } catch (err) {
      const message = err instanceof Error ? err.message : '操作失败';
      wx.showToast({ title: message, icon: 'none' });
    } finally {
      this.setData({ actionBusy: false });
    }
  },

  async onActionConsume() {
    const item = this.data.actionItem;
    if (!item || !item._id || this.data.actionBusy) return;
    await this.consumeItem(item, this.data.actionAddShop);
  },

  /** 已用完：贴纸缩小淡出 + 轻震动 + 正向文案，可撤销 */
  async consumeItem(item: InventoryItem, addShop: boolean) {
    if (!item._id || this.data.actionBusy) return;
    this.setData({ actionBusy: true });
    try {
      if (this.data.actionItem) this.onCloseActionSheet();
      this.setData({ leavingId: item._id });
      tapFeedback();
      const [res] = await Promise.all([
        updateItemStatus({
          itemId: item._id,
          status: 'consumed',
          addToShoppingList: addShop,
        }),
        wait(POP_OUT_MS),
      ]);
      const nextQuota = await maybeAutoTopUpQuota(this.data.subscribeQuota);
      if (nextQuota !== null) this.setData({ subscribeQuota: nextQuota });

      const name = shortName(item.name);
      const text = addShop
        ? `已用完「${name}」并加入待购`
        : res && res.autoRestocked
        ? `已用完「${name}」· 常备品已加入待购`
        : `已用完「${name}」· 又少浪费 1 件`;
      this.showUndo([item], text, !addShop && !(res && res.autoRestocked));
      await this.loadDashboard();
    } catch (err) {
      const message = err instanceof Error ? err.message : '操作失败';
      wx.showToast({ title: message, icon: 'none' });
    } finally {
      this.setData({ actionBusy: false, leavingId: '' });
    }
  },

  onActionDiscard() {
    const item = this.data.actionItem;
    if (!item || !item._id || this.data.actionBusy) return;
    this.confirmDiscardItem(item);
  },

  confirmDiscardItem(item: InventoryItem) {
    if (!item._id || this.data.actionBusy) return;
    wx.showModal({
      title: `确认丢弃「${item.name}」？`,
      content: '将计入本月浪费统计',
      confirmText: '丢弃',
      confirmColor: '#dc2626',
      success: async (res) => {
        if (!res.confirm || !item._id) return;
        this.setData({ actionBusy: true });
        try {
          if (this.data.actionItem) this.onCloseActionSheet();
          this.setData({ leavingId: item._id });
          await Promise.all([updateItemStatus({ itemId: item._id, status: 'discarded' }), wait(POP_OUT_MS)]);
          this.showUndo([item], `已丢弃「${shortName(item.name)}」`, false);
          await this.loadDashboard();
        } catch (err) {
          const message = err instanceof Error ? err.message : '操作失败';
          wx.showToast({ title: message, icon: 'none' });
        } finally {
          this.setData({ actionBusy: false, leavingId: '' });
        }
      },
    });
  },

  async onActionConfirmOpened() {
    const item = this.data.actionItem;
    if (!item || !item._id || this.data.actionBusy) return;
    const days = parsePositiveInt(this.data.actionOpenedDaysText, resolveOpenedDays(item));
    this.setData({ actionBusy: true });
    try {
      const res = await markItemOpened({
        itemId: item._id,
        isOpened: true,
        openedDate: formatDateYMD(),
        openedShelfLifeDays: days,
      });
      this.onCloseActionSheet();
      const nextDate = res.item.effectiveExpireDate;
      const tip =
        nextDate === item.expireDate
          ? '已标记开封（到期日不变）'
          : `已开封，到期日改为 ${nextDate}`;
      wx.showToast({ title: tip, icon: 'none' });
      this.loadDashboard();
    } catch (err) {
      const message = err instanceof Error ? err.message : '操作失败';
      wx.showToast({ title: message, icon: 'none' });
    } finally {
      this.setData({ actionBusy: false });
    }
  },

  async onActionCancelOpened() {
    const item = this.data.actionItem;
    if (!item || !item._id || this.data.actionBusy) return;
    this.setData({ actionBusy: true });
    try {
      await markItemOpened({
        itemId: item._id,
        isOpened: false,
      });
      this.onCloseActionSheet();
      wx.showToast({ title: '已取消开封，恢复包装到期日', icon: 'none' });
      this.loadDashboard();
    } catch (err) {
      const message = err instanceof Error ? err.message : '操作失败';
      wx.showToast({ title: message, icon: 'none' });
    } finally {
      this.setData({ actionBusy: false });
    }
  },

  async onActionFreeze() {
    const item = this.data.actionItem;
    if (!item || !item._id || this.data.actionBusy) return;
    const extendDays = item.freezerExtendDays || 60;
    this.setData({ actionBusy: true });
    try {
      await transferItemToFreezer({ itemId: item._id, extendDays });
      const nextQuota = await maybeAutoTopUpQuota(this.data.subscribeQuota);
      if (nextQuota !== null) this.setData({ subscribeQuota: nextQuota });
      this.onCloseActionSheet();
      wx.showToast({ title: `已移入冷冻 (+${extendDays}天)`, icon: 'none' });
      this.loadDashboard();
    } catch (err) {
      const message = err instanceof Error ? err.message : '转冷冻失败';
      wx.showToast({ title: message, icon: 'none' });
    } finally {
      this.setData({ actionBusy: false });
    }
  },

  async onActionMoveLocation(e: WechatMiniprogram.BaseEvent) {
    const item = this.data.actionItem;
    const locId = String(e.currentTarget.dataset.id || '');
    if (!item || !item._id || !locId || locId === item.locationId || this.data.actionBusy) return;
    this.setData({ actionBusy: true });
    try {
      await moveItemLocation(item._id, locId);
      this.onCloseActionSheet();
      wx.showToast({
        title: `已移至「${getLocationName(locId, this.data.locations)}」`,
        icon: 'none',
      });
      this.loadDashboard();
    } catch (err) {
      const message = err instanceof Error ? err.message : '移动失败';
      wx.showToast({ title: message, icon: 'none' });
    } finally {
      this.setData({ actionBusy: false });
    }
  },

  onActionGoDetail() {
    const item = this.data.actionItem;
    if (!item || !item._id) return;
    this.onCloseActionSheet();
    setItemPeek({ item, locations: this.data.locations, spaceType: this.data.spaceType });
    wx.navigateTo({ url: `/pages/item-detail/index?id=${item._id}` });
  },

  async onUndo() {
    const items = this._undoItems;
    this.clearUndoTimer();
    this._undoItems = [];
    this.setData({ undoBar: null });
    if (!items.length) return;
    try {
      for (const item of items) {
        if (item._id) await updateItemStatus({ itemId: item._id, status: 'active' });
      }
      wx.showToast({ title: '已恢复', icon: 'success' });
      this.loadDashboard();
    } catch (err) {
      const message = err instanceof Error ? err.message : '恢复失败';
      wx.showToast({ title: message, icon: 'none' });
    }
  },

  async onUndoAddShop() {
    const item = this._undoItems[0];
    this.clearUndoTimer();
    this._undoItems = [];
    this.setData({ undoBar: null });
    if (!item) return;
    try {
      const res = await addShoppingItem({
        spaceId: this.data.spaceId,
        name: item.name,
        categoryId: item.categoryId,
        defaultLocationId: item.locationId,
        quantity: Math.max(1, item.quantity || 1),
        unit: item.unit || '份',
        shelfLifeDays: item.shelfLifeDays || 7,
        sourceItemId: item._id || null,
      });
      wx.showToast({
        title: res.merged ? '已在清单中，数量 +1' : '已加入待购清单',
        icon: 'none',
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : '加入待购失败';
      wx.showToast({ title: message, icon: 'none' });
    }
  },

  // ---------- Sheet 5: 今天要处理（提醒直达 + 批量） ----------
  onOpenTodaySheet() {
    const today = formatDateYMD();
    const rows: TodayRowView[] = [];
    for (const item of this._allActiveItems) {
      if (!item._id) continue;
      const days = getRemainingDays(item.effectiveExpireDate, today);
      const health = getExpiryHealthStatus(days, item.remindDaysBefore ?? 1);
      if (health === 'fresh') continue;
      rows.push({
        _id: item._id,
        name: item.name,
        imageFileId: item.imageFileId || '',
        iconPath: item.imageFileId
          ? item.imageFileId
          : resolveItemIconPath({ iconKey: item.iconKey, iconPicked: item.iconPicked, name: item.name, categoryId: item.categoryId }),
        locationName: getLocationName(item.locationId, this.data.locations),
        badgeText: formatRemainingShort(days),
        health: health as 'expired' | 'expiring',
        canFreeze: canItemTransferToFreezer(item, this.data.locations),
      });
    }
    if (rows.length === 0) {
      wx.showToast({ title: '今天没有要处理的', icon: 'none' });
      return;
    }
    const map: Record<string, boolean> = {};
    rows.forEach((r) => {
      map[r._id] = true;
    });
    this.setData({ showTodaySheet: true, todayRows: rows, todaySelectedMap: map }, () => this.refreshTodayCounts());
  },

  onCloseTodaySheet() {
    this.setData({ showTodaySheet: false });
  },

  refreshTodayCounts() {
    const map = this.data.todaySelectedMap;
    const selected = this.data.todayRows.filter((r) => map[r._id]);
    this.setData({
      todaySelectedCount: selected.length,
      todayCanFreezeCount: selected.filter((r) => r.canFreeze).length,
    });
  },

  onToggleTodayRow(e: WechatMiniprogram.BaseEvent) {
    const id = String(e.currentTarget.dataset.id || '');
    if (!id) return;
    this.setData({ [`todaySelectedMap.${id}`]: !this.data.todaySelectedMap[id] }, () => this.refreshTodayCounts());
  },

  onToggleTodayAll() {
    const allOn = this.data.todaySelectedCount === this.data.todayRows.length;
    const map: Record<string, boolean> = {};
    this.data.todayRows.forEach((r) => {
      map[r._id] = !allOn;
    });
    this.setData({ todaySelectedMap: map }, () => this.refreshTodayCounts());
  },

  async onTodayBatch(e: WechatMiniprogram.BaseEvent) {
    const action = String(e.currentTarget.dataset.action || '');
    if (this.data.todayBusy) return;
    const map = this.data.todaySelectedMap;
    const selectedRows = this.data.todayRows.filter((r) => map[r._id]);
    if (selectedRows.length === 0) {
      wx.showToast({ title: '先勾选要处理的物品', icon: 'none' });
      return;
    }
    if (action === 'discard') {
      const res = await wx.showModal({
        title: `丢弃 ${selectedRows.length} 件？`,
        content: '会计入本月浪费统计，8 秒内可撤销',
        confirmText: '丢弃',
        confirmColor: '#dc2626',
      });
      if (!res.confirm) return;
    }
    const ids = (action === 'freeze' ? selectedRows.filter((r) => r.canFreeze) : selectedRows).map((r) => r._id);
    if (ids.length === 0) {
      wx.showToast({ title: '选中的物品都不适合冷冻', icon: 'none' });
      return;
    }
    const snapshot = ids
      .map((id) => this.findActiveItem(id))
      .filter((it): it is InventoryItem => Boolean(it));
    this.setData({ todayBusy: true });
    try {
      tapFeedback();
      if (action === 'freeze') {
        const out = await batchTransferToFreezer(ids, 60);
        wx.showToast({ title: `已转冷冻 ${out.okCount} 件`, icon: 'none' });
      } else {
        const status = action === 'discard' ? 'discarded' : 'consumed';
        const out = await batchUpdateItemStatus(ids, status);
        const verb = status === 'consumed' ? '已用完' : '已丢弃';
        const extra = out.autoRestockedCount > 0 ? ` · ${out.autoRestockedCount} 件常备品已加入待购` : '';
        this.showUndo(snapshot, `${verb} ${out.okCount} 件${extra}`, false);
      }
      this.setData({ showTodaySheet: false });
      await this.loadDashboard();
    } catch (err) {
      const message = err instanceof Error ? err.message : '处理失败';
      wx.showToast({ title: message, icon: 'none' });
    } finally {
      this.setData({ todayBusy: false });
    }
  },

  // ---------- 备份提醒（仅本地模式：数据只在这台手机上） ----------
  refreshBackupHint(total: number) {
    let hint = '';
    if (!isCloudReady() && total >= BACKUP_REMIND_MIN_ITEMS) {
      const now = Date.now();
      const lastBackup = readStorageNumber(BACKUP_AT_STORAGE_KEY);
      const snoozed = readStorageNumber(BACKUP_SNOOZE_STORAGE_KEY);
      if (now - lastBackup > BACKUP_REMIND_INTERVAL_MS && now - snoozed > BACKUP_REMIND_INTERVAL_MS) {
        hint = lastBackup
          ? `已记录 ${total} 件，超过 30 天没备份了`
          : `已记录 ${total} 件，数据只存在这台手机上`;
      }
    }
    if (hint !== this.data.backupHint) this.setData({ backupHint: hint });
  },

  onGoBackup() {
    wx.switchTab({ url: '/pages/profile/index' });
  },

  onSnoozeBackup() {
    try {
      wx.setStorageSync(BACKUP_SNOOZE_STORAGE_KEY, Date.now());
    } catch (err) {
      console.warn('记录备份提醒失败', err);
    }
    this.setData({ backupHint: '' });
  },

  // ---------- 新手引导 ----------
  checkFirstRunGuide() {
    try {
      if (wx.getStorageSync(GUIDE_STORAGE_KEY)) return;
    } catch {
      return;
    }
    const hasSample = !isCloudReady() && localDb.hasSampleData();
    this.setData({ showGuide: true, guideHasSample: hasSample });
  },

  finishGuide() {
    try {
      wx.setStorageSync(GUIDE_STORAGE_KEY, 1);
    } catch (err) {
      console.warn('记录新手引导失败', err);
    }
    this.setData({ showGuide: false });
  },

  onGuideKeepSample() {
    this.finishGuide();
  },

  onGuideClearSample() {
    this.finishGuide();
    if (!isCloudReady()) {
      localDb.clearSampleData();
      this.loadDashboard();
    }
    wx.showToast({ title: '示例已清空，录入第一件吧', icon: 'none' });
  },

  onGuideStartAdd() {
    this.finishGuide();
    this.onGoAddFull();
  },

  // ---------- Sheet 4: 买菜速录 ----------
  buildBatchPresetsView(tab: 'recommended' | 'all'): BatchPresetView[] {
    const loc = this.data.locations[0];
    const source = tab === 'all' ? FRESH_FOOD_PRESETS : getPresetsForTray(loc, this.data.templateId);
    return source.map((p) => {
      const resolvedId = resolvePresetLocationId(p, this.data.locations);
      return {
        ...p,
        targetLocationName: getLocationName(resolvedId, this.data.locations),
      };
    });
  },

  onOpenBatchModal() {
    const batchPresets = this.buildBatchPresetsView('recommended');
    this.setData({
      showBatchModal: true,
      batchOwnership: this.data.spaceType === 'shared' ? 'personal' : 'public',
      batchTab: 'recommended',
      batchPresets,
      selectedPresetIds: [],
      selectedPresetMap: {},
      batchQtyMap: {},
      batchQuickText: '',
      batchParsed: [],
    });
  },

  onBatchQuickInput(e: WechatMiniprogram.Input) {
    this.setData({ batchQuickText: e.detail.value });
  },

  /** 一句话速录：「牛奶2盒 鸡蛋一打 西兰花」→ 拆成多件，按名称补全保质期和位置 */
  onParseBatchQuick() {
    const parsed = parseQuickItems(this.data.batchQuickText);
    if (parsed.length === 0) {
      wx.showToast({ title: '没认出物品，用空格或逗号隔开试试', icon: 'none' });
      return;
    }
    const existing = [...this.data.batchParsed];
    for (const p of parsed) {
      const preset = guessPresetByName(p.name);
      const locId = resolvePresetLocationId(preset, this.data.locations);
      const row: QuickParsedView = {
        key: `${p.name}_${Date.now()}_${existing.length}`,
        name: p.name,
        quantity: p.quantity,
        unit: p.unit || preset.defaultUnit,
        categoryId: preset.categoryId,
        shelfLifeDays: preset.shelfLifeDays,
        remindDaysBefore: preset.remindDaysBefore,
        locationId: locId,
        locationName: getLocationName(locId, this.data.locations),
        iconKey: preset.iconKey,
      };
      const same = existing.find((r) => r.name === row.name);
      if (same) same.quantity += row.quantity;
      else existing.push(row);
    }
    tapFeedback();
    this.setData({ batchParsed: existing, batchQuickText: '' });
  },

  onRemoveParsed(e: WechatMiniprogram.BaseEvent) {
    const key = String(e.currentTarget.dataset.key || '');
    this.setData({ batchParsed: this.data.batchParsed.filter((r) => r.key !== key) });
  },

  onSelectBatchOwnership(e: WechatMiniprogram.BaseEvent) {
    const val = String(e.currentTarget.dataset.val || 'personal') as ItemOwnership;
    this.setData({ batchOwnership: val });
  },

  onSwitchBatchTab(e: WechatMiniprogram.BaseEvent) {
    const tab = String(e.currentTarget.dataset.tab || 'recommended') as 'recommended' | 'all';
    if (tab === this.data.batchTab) return;
    this.setData({
      batchTab: tab,
      batchPresets: this.buildBatchPresetsView(tab),
    });
  },

  onCloseBatchModal() {
    this.setData({ showBatchModal: false });
  },

  onToggleBatchPreset(e: WechatMiniprogram.BaseEvent) {
    const id = String(e.currentTarget.dataset.id || '');
    if (!id) return;
    const map = { ...this.data.selectedPresetMap };
    const qtyMap = { ...this.data.batchQtyMap };
    map[id] = !map[id];
    if (map[id] && !qtyMap[id]) {
      qtyMap[id] = 1;
    }
    const selectedPresetIds = Object.keys(map).filter((k) => map[k]);
    this.setData({ selectedPresetMap: map, selectedPresetIds, batchQtyMap: qtyMap });
  },

  onAdjustBatchQty(e: WechatMiniprogram.BaseEvent) {
    const id = String(e.currentTarget.dataset.id || '');
    const delta = Number(e.currentTarget.dataset.delta || 0);
    if (!id || !delta) return;
    const current = this.data.batchQtyMap[id] || 1;
    const nextQty = Math.max(1, current + delta);
    this.setData({
      batchQtyMap: { ...this.data.batchQtyMap, [id]: nextQty },
    });
  },

  async onConfirmBatchAdd() {
    if (this.data.batchSaving) return;
    const ids = this.data.selectedPresetIds;
    if (ids.length === 0 && this.data.batchParsed.length === 0) {
      wx.showToast({ title: '请至少选择 1 项物品', icon: 'none' });
      return;
    }

    this.setData({ batchSaving: true });
    try {
      await requestAndAccumulateSubscribeQuota(false);
      const today = formatDateYMD();
      const presets: FreshPreset[] = FRESH_FOOD_PRESETS.filter((p) => ids.includes(p.id));
      const ownership: ItemOwnership =
        this.data.spaceType === 'shared' ? this.data.batchOwnership : 'public';
      const ownerName = ownership === 'public' ? '公用' : this.data.currentNickName || '我';

      const payloads = presets.map((p) => {
        const targetLoc = resolvePresetLocationId(p, this.data.locations);
        const expireDate = addDaysToYMD(today, p.shelfLifeDays);
        return {
          spaceId: this.data.spaceId,
          name: p.name,
          categoryId: p.categoryId,
          locationId: targetLoc,
          quantity: Math.max(1, this.data.batchQtyMap[p.id] || 1),
          unit: p.defaultUnit,
          purchaseDate: today,
          shelfLifeDays: p.shelfLifeDays,
          expireDate,
          isOpened: false,
          openedDate: null,
          openedShelfLifeDays: null,
          effectiveExpireDate: expireDate,
          effectiveExpireTimestamp: parseYMDToTimestamp(expireDate),
          remindDaysBefore: p.remindDaysBefore,
          nextRemindTimestamp: computeNextRemindTimestamp(expireDate, p.remindDaysBefore),
          status: 'active' as const,
          barcode: null,
          imageFileId: null,
          iconKey: p.iconKey,
          ownership,
          ownerName,
          notes: '买菜速录放入',
        };
      });

      for (const r of this.data.batchParsed) {
        const expireDate = addDaysToYMD(today, r.shelfLifeDays);
        payloads.push({
          spaceId: this.data.spaceId,
          name: r.name,
          categoryId: r.categoryId,
          locationId: r.locationId,
          quantity: Math.max(1, r.quantity),
          unit: r.unit,
          purchaseDate: today,
          shelfLifeDays: r.shelfLifeDays,
          expireDate,
          isOpened: false,
          openedDate: null,
          openedShelfLifeDays: null,
          effectiveExpireDate: expireDate,
          effectiveExpireTimestamp: parseYMDToTimestamp(expireDate),
          remindDaysBefore: r.remindDaysBefore,
          nextRemindTimestamp: computeNextRemindTimestamp(expireDate, r.remindDaysBefore),
          status: 'active' as const,
          barcode: null,
          imageFileId: null,
          iconKey: r.iconKey,
          ownership,
          ownerName,
          notes: '一句话速录放入',
        });
      }

      await batchCreateItems(this.data.spaceId, payloads);
      this.setData({ showBatchModal: false });
      wx.showToast({ title: `已放入 ${payloads.length} 件物品`, icon: 'none' });
      this.loadDashboard();
    } catch (err) {
      const message = err instanceof Error ? err.message : '放入失败';
      wx.showToast({ title: message, icon: 'none' });
    } finally {
      this.setData({ batchSaving: false });
    }
  },

  noop() {
    // prevent modal backdrop tap
  },

  onGoAddFull() {
    wx.navigateTo({ url: '/pages/item-editor/index' });
  },

  /** 开启右上角「转发给朋友」：只分享小程序首页，不带任何物品或空间信息 */
  onShareAppMessage() {
    return {
      title: '还新鲜吗 · 记下保质期，快过期时提醒你',
      path: '/pages/dashboard/index',
    };
  },
});
