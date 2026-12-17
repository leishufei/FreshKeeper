import {
  DEFAULT_LOCATIONS,
  FREE_SPACE_LIMIT,
  SPACE_NAME_MAX,
  SUBSCRIBE_QUOTA_MAX,
  findFreezerLocation,
  getSpaceTemplate,
  resolveItemIconKey,
} from '../constants/presets';
import {
  BarcodeProduct,
  CategoryWasteStat,
  DashboardSummary,
  FamilySpace,
  InventoryItem,
  ItemOwnership,
  ItemStatus,
  LocalExportPayload,
  MonthlyStats,
  MonthlyTrendPoint,
  NotificationLog,
  RemindConfig,
  ShoppingItem,
  SpaceMemberInfo,
  SpaceSummaryItem,
  SpaceTemplateId,
  SpaceType,
  StorageLocation,
  UserProfile,
} from '../models/types';
import {
  addDaysToYMD,
  computeEffectiveExpireDate,
  computeNextRemindTimestamp,
  daysBetweenYMD,
  formatDateYMD,
  getCurrentYearMonth,
  getExpiryHealthStatus,
  getRemainingDays,
  parseYMDToTimestamp,
} from '../utils/date';
import { isAllowedHttpsWebhook } from '../utils/validator';

const STORAGE_KEY = 'fk_store_v3';

interface LocalStoreData {
  user: UserProfile;
  spaces: FamilySpace[];
  items: InventoryItem[];
  shoppingList: ShoppingItem[];
  barcodeCache: Record<string, BarcodeProduct>;
  notificationLogs: NotificationLog[];
}

const memoryFallback = new Map<string, string>();

function readStorage(): string {
  if (typeof wx !== 'undefined' && typeof wx.getStorageSync === 'function') {
    try {
      const val = wx.getStorageSync(STORAGE_KEY);
      return typeof val === 'string' ? val : val ? JSON.stringify(val) : '';
    } catch {
      return '';
    }
  }
  return memoryFallback.get(STORAGE_KEY) || '';
}

function writeStorage(data: LocalStoreData): void {
  const serialized = JSON.stringify(data);
  if (typeof wx !== 'undefined' && typeof wx.setStorageSync === 'function') {
    try {
      wx.setStorageSync(STORAGE_KEY, serialized);
      return;
    } catch {
      // ignore and fall through
    }
  }
  memoryFallback.set(STORAGE_KEY, serialized);
}

export function normalizePrice(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.round(n * 100) / 100;
}

export function normalizeRestockAt(v: unknown): number {
  const n = Math.floor(Number(v));
  return Number.isFinite(n) && n >= 0 ? Math.min(n, 99) : 0;
}

/** 常备品：在库→用完/丢弃，或数量从阈值之上降到阈值（含）以下时，自动加入待购 */
export function shouldStapleRestock(
  current: Pick<InventoryItem, 'isStaple' | 'restockAt' | 'status' | 'quantity'>,
  nextStatus: string,
  nextQuantity: number
): boolean {
  if (current.isStaple !== true || current.status !== 'active') return false;
  if (nextStatus === 'consumed' || nextStatus === 'discarded') return true;
  const threshold = normalizeRestockAt(current.restockAt);
  return nextStatus === 'active' && threshold > 0 && current.quantity > threshold && nextQuantity <= threshold;
}

function formatYearMonthOf(ts: number): string {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

function isItemVisibleForOnlyMine(item: InventoryItem, openid: string): boolean {
  if (item.ownership === 'public') return true;
  const owner = item.ownerOpenid || item.createdBy;
  return owner === openid;
}

function upsertShoppingRow(
  store: LocalStoreData,
  input: {
    spaceId: string;
    spaceName: string;
    name: string;
    categoryId: string;
    defaultLocationId: string;
    quantity: number;
    unit: string;
    shelfLifeDays?: number | null;
    sourceItemId?: string | null;
    autoAdded?: boolean;
  }
): { item: ShoppingItem; merged: boolean } {
  const cleanName = String(input.name || '').trim();
  const addQty = Math.max(1, Number(input.quantity) || 1);
  const idx = store.shoppingList.findIndex(
    (row) => row.spaceId === input.spaceId && !row.checked && row.name.trim() === cleanName
  );
  if (idx !== -1) {
    const existing = store.shoppingList[idx];
    const updated: ShoppingItem = {
      ...existing,
      quantity: Math.max(1, Number(existing.quantity) || 1) + addQty,
    };
    store.shoppingList[idx] = updated;
    return { item: updated, merged: true };
  }

  const now = Date.now();
  const newItem: ShoppingItem = {
    spaceId: input.spaceId,
    spaceName: input.spaceName,
    name: cleanName,
    categoryId: input.categoryId,
    defaultLocationId: input.defaultLocationId,
    quantity: addQty,
    unit: input.unit || '份',
    shelfLifeDays: input.shelfLifeDays ?? 7,
    sourceItemId: input.sourceItemId ?? null,
    autoAdded: Boolean(input.autoAdded),
    _id: `shop_${now}_${Math.floor(Math.random() * 1000)}`,
    checked: false,
    createdAt: now,
  };
  store.shoppingList.unshift(newItem);
  return { item: newItem, merged: false };
}

/** 种子示例物品的 id 规则（item_home_1 / item_office_3 / item_home_hist_1） */
const SAMPLE_ITEM_RE = /^item_(home|office)_/;
const LOCAL_MIGRATED_KEY = 'fk_local_migrated_at';

function buildSeedStore(): LocalStoreData {
  const now = Date.now();
  const today = formatDateYMD();
  const homeId = 'space_local_home';
  const officeId = 'space_local_office';
  const openid = 'local_owner';

  const makeItem = (input: {
    id: string;
    spaceId: string;
    name: string;
    categoryId: string;
    locationId: string;
    quantity: number;
    unit: string;
    purchaseOffset: number;
    expireOffset: number;
    remindDaysBefore: number;
    iconKey: string;
    ownership?: ItemOwnership;
    ownerOpenid?: string;
    ownerName?: string;
    isOpened?: boolean;
    openedOffset?: number;
    openedShelfLifeDays?: number;
    status?: ItemStatus;
    notes?: string;
    resolvedAt?: number | null;
  }): InventoryItem => {
    const purchaseDate = addDaysToYMD(today, input.purchaseOffset);
    const expireDate = addDaysToYMD(today, input.expireOffset);
    const isOpened = Boolean(input.isOpened);
    const openedDate = isOpened ? addDaysToYMD(today, input.openedOffset || 0) : null;
    const openedShelfLifeDays = isOpened ? input.openedShelfLifeDays || 3 : null;
    const effectiveExpireDate = computeEffectiveExpireDate({
      expireDate,
      isOpened,
      openedDate,
      openedShelfLifeDays,
    });
    const shelfLifeDays = Math.max(1, input.expireOffset - input.purchaseOffset);

    return {
      _id: input.id,
      spaceId: input.spaceId,
      name: input.name,
      categoryId: input.categoryId,
      locationId: input.locationId,
      quantity: input.quantity,
      unit: input.unit,
      purchaseDate,
      shelfLifeDays,
      expireDate,
      isOpened,
      openedDate,
      openedShelfLifeDays,
      effectiveExpireDate,
      effectiveExpireTimestamp: parseYMDToTimestamp(effectiveExpireDate),
      remindDaysBefore: input.remindDaysBefore,
      nextRemindTimestamp: computeNextRemindTimestamp(effectiveExpireDate, input.remindDaysBefore),
      status: input.status || 'active',
      barcode: null,
      imageFileId: null,
      iconKey: input.iconKey,
      ownership: input.ownership || 'public',
      ownerOpenid: input.ownerOpenid || openid,
      ownerName: input.ownerName || '我',
      notes: input.notes || '',
      resolvedAt: input.resolvedAt ?? null,
      createdBy: input.ownerOpenid || openid,
      createdAt: now - 3600 * 1000,
      updatedAt: now - 1800 * 1000,
    };
  };

  const homeTpl = getSpaceTemplate('home');
  const officeTpl = getSpaceTemplate('office');

  const spaces: FamilySpace[] = [
    {
      _id: homeId,
      name: '我的小家',
      ownerOpenid: openid,
      memberOpenids: [openid],
      inviteCode: '839201',
      spaceType: 'family',
      templateId: 'home',
      locations: homeTpl.locations.map((l) => ({ ...l })),
      createdAt: now - 86400 * 1000 * 10,
    },
    {
      _id: officeId,
      name: '公司茶水间',
      ownerOpenid: openid,
      memberOpenids: [openid, 'colleague_chen'],
      inviteCode: '520914',
      spaceType: 'shared',
      templateId: 'office',
      locations: officeTpl.locations.map((l) => ({ ...l })),
      createdAt: now - 86400 * 1000 * 5,
    },
  ];

  const items: InventoryItem[] = [
    // 我的小家（8件在库 + 2件本月已消耗）
    makeItem({
      id: 'item_home_1',
      spaceId: homeId,
      name: '有机杭白菜',
      categoryId: 'veggie_fruit',
      locationId: 'fridge_chill',
      quantity: 1,
      unit: '把',
      purchaseOffset: -4,
      expireOffset: -1,
      remindDaysBefore: 1,
      iconKey: 'greens',
      notes: '菜市场购入，尽快清炒',
    }),
    makeItem({
      id: 'item_home_2',
      spaceId: homeId,
      name: '巴氏鲜牛奶',
      categoryId: 'meat_egg_dairy',
      locationId: 'fridge_chill',
      quantity: 1,
      unit: '盒',
      purchaseOffset: -3,
      expireOffset: 4,
      remindDaysBefore: 2,
      iconKey: 'milk',
      isOpened: true,
      openedOffset: -2,
      openedShelfLifeDays: 3,
      notes: '已开封，按开封后 3 天重算',
    }),
    makeItem({
      id: 'item_home_3',
      spaceId: homeId,
      name: '冷鲜猪里脊',
      categoryId: 'meat_egg_dairy',
      locationId: 'fridge_chill',
      quantity: 2,
      unit: '盒',
      purchaseOffset: -1,
      expireOffset: 2,
      remindDaysBefore: 2,
      iconKey: 'meat',
      notes: '吃不完可一键转冷冻延期',
    }),
    makeItem({
      id: 'item_home_4',
      spaceId: homeId,
      name: '白灼大虾仁',
      categoryId: 'seafood',
      locationId: 'fridge_freeze',
      quantity: 1,
      unit: '袋',
      purchaseOffset: -15,
      expireOffset: 45,
      remindDaysBefore: 7,
      iconKey: 'shrimp',
    }),
    makeItem({
      id: 'item_home_5',
      spaceId: homeId,
      name: '手工鲜肉水饺',
      categoryId: 'ready_meal',
      locationId: 'fridge_freeze',
      quantity: 2,
      unit: '盒',
      purchaseOffset: -10,
      expireOffset: 28,
      remindDaysBefore: 7,
      iconKey: 'dumpling',
    }),
    makeItem({
      id: 'item_home_6',
      spaceId: homeId,
      name: '零添加生抽',
      categoryId: 'condiment',
      locationId: 'pantry',
      quantity: 1,
      unit: '瓶',
      purchaseOffset: -25,
      expireOffset: 180,
      remindDaysBefore: 14,
      iconKey: 'sauce',
      isOpened: true,
      openedOffset: -25,
      openedShelfLifeDays: 90,
    }),
    makeItem({
      id: 'item_home_7',
      spaceId: homeId,
      name: '玻璃酸钠滴眼液',
      categoryId: 'medicine',
      locationId: 'medicine_box',
      quantity: 1,
      unit: '支',
      purchaseOffset: -12,
      expireOffset: 180,
      remindDaysBefore: 7,
      iconKey: 'medicine',
      isOpened: true,
      openedOffset: -12,
      openedShelfLifeDays: 30,
      notes: '开封后 30 天内用完',
    }),
    makeItem({
      id: 'item_home_8',
      spaceId: homeId,
      name: '清透防晒乳',
      categoryId: 'skincare',
      locationId: 'vanity',
      quantity: 1,
      unit: '支',
      purchaseOffset: -30,
      expireOffset: 365,
      remindDaysBefore: 15,
      iconKey: 'skincare',
      isOpened: true,
      openedOffset: -30,
      openedShelfLifeDays: 120,
    }),
    makeItem({
      id: 'item_home_hist_1',
      spaceId: homeId,
      name: '鲜鸡蛋',
      categoryId: 'meat_egg_dairy',
      locationId: 'fridge_chill',
      quantity: 12,
      unit: '枚',
      purchaseOffset: -10,
      expireOffset: 20,
      remindDaysBefore: 5,
      iconKey: 'eggs',
      status: 'consumed',
      resolvedAt: now - 86400 * 1000,
    }),
    makeItem({
      id: 'item_home_hist_2',
      spaceId: homeId,
      name: '内酯豆腐',
      categoryId: 'veggie_fruit',
      locationId: 'fridge_chill',
      quantity: 1,
      unit: '盒',
      purchaseOffset: -3,
      expireOffset: 0,
      remindDaysBefore: 1,
      iconKey: 'tofu',
      status: 'consumed',
      resolvedAt: now - 3600 * 1000 * 6,
    }),

    // 公司茶水间（含 我的 / 公用 / @小陈）
    makeItem({
      id: 'item_office_1',
      spaceId: officeId,
      name: '照烧鸡腿三明治',
      categoryId: 'ready_meal',
      locationId: 'office_chill',
      quantity: 1,
      unit: '份',
      purchaseOffset: -1,
      expireOffset: 0,
      remindDaysBefore: 1,
      iconKey: 'sandwich',
      ownership: 'personal',
      ownerOpenid: openid,
      ownerName: '我',
    }),
    makeItem({
      id: 'item_office_2',
      spaceId: officeId,
      name: '冰美式冷萃液',
      categoryId: 'snack_drink',
      locationId: 'office_chill',
      quantity: 1,
      unit: '瓶',
      purchaseOffset: -3,
      expireOffset: 10,
      remindDaysBefore: 2,
      iconKey: 'coffee',
      ownership: 'personal',
      ownerOpenid: openid,
      ownerName: '我',
      isOpened: true,
      openedOffset: -3,
      openedShelfLifeDays: 5,
    }),
    makeItem({
      id: 'item_office_3',
      spaceId: officeId,
      name: '部门下午茶鲜奶',
      categoryId: 'meat_egg_dairy',
      locationId: 'office_chill',
      quantity: 1,
      unit: '盒',
      purchaseOffset: -2,
      expireOffset: 1,
      remindDaysBefore: 2,
      iconKey: 'milk',
      ownership: 'public',
      ownerOpenid: openid,
      ownerName: '公用',
    }),
    makeItem({
      id: 'item_office_4',
      spaceId: officeId,
      name: '无糖希腊酸奶',
      categoryId: 'meat_egg_dairy',
      locationId: 'office_chill',
      quantity: 2,
      unit: '杯',
      purchaseOffset: -7,
      expireOffset: -1,
      remindDaysBefore: 2,
      iconKey: 'yogurt',
      ownership: 'personal',
      ownerOpenid: 'colleague_chen',
      ownerName: '小陈',
    }),
    makeItem({
      id: 'item_office_5',
      spaceId: officeId,
      name: '速冻鸡胸丸',
      categoryId: 'ready_meal',
      locationId: 'fridge_freeze',
      quantity: 1,
      unit: '袋',
      purchaseOffset: -12,
      expireOffset: 35,
      remindDaysBefore: 7,
      iconKey: 'dumpling',
      ownership: 'personal',
      ownerOpenid: openid,
      ownerName: '我',
    }),
    makeItem({
      id: 'item_office_6',
      spaceId: officeId,
      name: '燕麦厚乳盒装',
      categoryId: 'snack_drink',
      locationId: 'desk_drawer',
      quantity: 3,
      unit: '盒',
      purchaseOffset: -15,
      expireOffset: 42,
      remindDaysBefore: 7,
      iconKey: 'uht_milk',
      ownership: 'personal',
      ownerOpenid: openid,
      ownerName: '我',
    }),
  ];

  const shoppingList: ShoppingItem[] = [
    {
      _id: 'shop_demo_1',
      spaceId: homeId,
      name: '鲜鸡蛋',
      categoryId: 'meat_egg_dairy',
      defaultLocationId: 'fridge_chill',
      quantity: 12,
      unit: '枚',
      shelfLifeDays: 30,
      checked: false,
      sourceItemId: 'item_home_hist_1',
      createdAt: now - 7200 * 1000,
    },
    {
      _id: 'shop_demo_2',
      spaceId: homeId,
      name: '旧庄蚝油',
      categoryId: 'condiment',
      defaultLocationId: 'pantry',
      quantity: 1,
      unit: '瓶',
      shelfLifeDays: 365,
      checked: true,
      sourceItemId: null,
      createdAt: now - 3600 * 1000,
    },
    {
      _id: 'shop_demo_3',
      spaceId: officeId,
      name: '挂耳黑咖啡',
      categoryId: 'snack_drink',
      defaultLocationId: 'desk_drawer',
      quantity: 1,
      unit: '盒',
      shelfLifeDays: 180,
      checked: false,
      sourceItemId: null,
      createdAt: now - 1800 * 1000,
    },
  ];

  const barcodeCache: Record<string, BarcodeProduct> = {
    '6901234567890': {
      barcode: '6901234567890',
      name: '巴氏鲜牛奶',
      categoryId: 'meat_egg_dairy',
      defaultLocationId: 'fridge_chill',
      defaultShelfLifeDays: 7,
      spec: '950ml',
      source: 'user_contributed',
    },
    '6922266412345': {
      barcode: '6922266412345',
      name: '零添加生抽',
      categoryId: 'condiment',
      defaultLocationId: 'pantry',
      defaultShelfLifeDays: 365,
      spec: '500ml',
      source: 'user_contributed',
    },
  };

  const notificationLogs: NotificationLog[] = [
    {
      _id: 'log_demo_1',
      openid,
      spaceId: homeId,
      channel: 'wechat',
      itemIds: ['item_home_1', 'item_home_2'],
      summaryText: '1件已过期，1件临期',
      status: 'success',
      errCode: 0,
      errMsg: null,
      sentAt: now - 3600 * 1000 * 4,
    },
  ];

  return {
    user: {
      _id: 'user_local_1',
      openid,
      nickName: '新鲜主理人',
      avatarUrl: '',
      currentSpaceId: homeId,
      subscribeQuota: 5,
      remindConfig: {
        enabled: true,
        remindHour: 8,
        webhookUrl: '',
        mutedSpaceIds: [],
      },
      lastNotifiedDate: '',
      createdAt: now,
      updatedAt: now,
    },
    spaces,
    items,
    shoppingList,
    barcodeCache,
    notificationLogs,
  };
}

/** 旧品牌「鲜期管家」时期的默认昵称 */
const LEGACY_DEFAULT_NICKNAME = '鲜期用户';

function loadStore(): LocalStoreData {
  const raw = readStorage();
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as LocalStoreData;
      if (parsed && parsed.user && Array.isArray(parsed.spaces) && parsed.spaces.length > 0 && Array.isArray(parsed.items)) {
        if (!Array.isArray(parsed.notificationLogs)) {
          parsed.notificationLogs = [];
        }
        if (!parsed.barcodeCache || typeof parsed.barcodeCache !== 'object') {
          parsed.barcodeCache = {};
        }
        if (!Array.isArray(parsed.shoppingList)) {
          parsed.shoppingList = [];
        }
        // 改名前的旧默认昵称，当作没设置过
        if (parsed.user.nickName === LEGACY_DEFAULT_NICKNAME) {
          parsed.user.nickName = '新鲜主理人';
        }
        return parsed;
      }
    } catch {
      // re-seed if corrupted
    }
  }
  const seeded = buildSeedStore();
  writeStorage(seeded);
  return seeded;
}

function saveStore(store: LocalStoreData): void {
  writeStorage(store);
}

function getSpaceById(store: LocalStoreData, spaceId?: string): FamilySpace {
  const targetId = spaceId || store.user.currentSpaceId;
  return store.spaces.find((s) => s._id === targetId) || store.spaces[0];
}

function assertLocalSpaceOwner(store: LocalStoreData, space: FamilySpace): void {
  if (space.ownerOpenid !== store.user.openid) {
    throw new Error('仅空间创建者可执行此操作');
  }
}

function getMonthRangeTimestamps(yearMonth: string): { monthStart: number; monthEnd: number } {
  const monthStart = parseYMDToTimestamp(`${yearMonth}-01`);
  const [y, m] = yearMonth.split('-').map(Number);
  const nextMonthYMD = m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, '0')}-01`;
  const monthEnd = parseYMDToTimestamp(nextMonthYMD);
  return { monthStart, monthEnd };
}

function getRecentMonths(targetYearMonth: string, count = 6): Array<{ yearMonth: string; label: string }> {
  const [y, m] = targetYearMonth.split('-').map(Number);
  const out: Array<{ yearMonth: string; label: string }> = [];
  for (let i = count - 1; i >= 0; i -= 1) {
    const d = new Date(y, m - 1 - i, 1);
    const yy = d.getFullYear();
    const mm = d.getMonth() + 1;
    out.push({
      yearMonth: `${yy}-${mm < 10 ? `0${mm}` : mm}`,
      label: `${mm}月`,
    });
  }
  return out;
}

export function resetLocalStore(): LocalStoreData {
  const seeded = buildSeedStore();
  saveStore(seeded);
  return seeded;
}

export const localDb = {
  initProfile(): { user: UserProfile; space: FamilySpace } {
    const store = loadStore();
    const space = getSpaceById(store);
    if (store.user.currentSpaceId !== space._id) {
      store.user.currentSpaceId = space._id || '';
      saveStore(store);
    }
    return { user: store.user, space };
  },

  updateProfile(input: string | { nickName?: string; avatarUrl?: string }): { user: UserProfile } {
    const store = loadStore();
    const patch = typeof input === 'string' ? { nickName: input } : input || {};
    const nextNickName =
      patch.nickName !== undefined
        ? String(patch.nickName || '').trim().slice(0, 24) || '新鲜主理人'
        : store.user.nickName;
    const nextAvatarUrl =
      patch.avatarUrl !== undefined ? String(patch.avatarUrl || '') : store.user.avatarUrl || '';

    store.user = {
      ...store.user,
      nickName: nextNickName,
      avatarUrl: nextAvatarUrl,
      updatedAt: Date.now(),
    };
    saveStore(store);
    return { user: store.user };
  },

  updateRemindConfig(config: RemindConfig): { remindConfig: RemindConfig } {
    const store = loadStore();
    const webhookUrl = String(config.webhookUrl || '').trim();
    if (webhookUrl && !isAllowedHttpsWebhook(webhookUrl)) {
      throw new Error('Webhook 地址必须为公网 https:// 地址');
    }
    const nextConfig: RemindConfig = {
      enabled: Boolean(config.enabled),
      remindHour: Math.min(23, Math.max(0, Math.floor(Number(config.remindHour) || 8))),
      webhookUrl,
      mutedSpaceIds: Array.isArray(config.mutedSpaceIds)
        ? Array.from(new Set(config.mutedSpaceIds.filter(Boolean)))
        : store.user.remindConfig.mutedSpaceIds || [],
    };
    store.user = {
      ...store.user,
      remindConfig: nextConfig,
      updatedAt: Date.now(),
    };
    saveStore(store);
    return { remindConfig: nextConfig };
  },

  listNotificationLogs(limit = 20): { logs: NotificationLog[] } {
    const store = loadStore();
    const safeLimit = Math.min(50, Math.max(1, Math.floor(Number(limit) || 20)));
    const logs = (store.notificationLogs || [])
      .slice()
      .sort((a, b) => b.sentAt - a.sentAt)
      .slice(0, safeLimit);
    return { logs };
  },

  testWebhook(webhookUrl?: string): { sent: boolean; simulated?: boolean; message: string } {
    const store = loadStore();
    const target = String(webhookUrl || store.user.remindConfig?.webhookUrl || '').trim();
    if (!isAllowedHttpsWebhook(target)) {
      throw new Error('请先填写有效的公网 https:// Webhook 地址');
    }
    const log: NotificationLog = {
      _id: `log_${Date.now()}`,
      openid: store.user.openid,
      spaceId: store.user.currentSpaceId,
      channel: 'webhook',
      itemIds: [],
      summaryText: '群机器人连通性测试（本机模拟）',
      status: 'success',
      errCode: 0,
      errMsg: null,
      sentAt: Date.now(),
    };
    store.notificationLogs.unshift(log);
    saveStore(store);
    return {
      sent: true,
      simulated: true,
      message: '已记录一条测试推送（仅本机模式，不会真实发送）',
    };
  },

  addSubscribeQuota(delta = 1): { subscribeQuota: number } {
    const store = loadStore();
    store.user = {
      ...store.user,
      subscribeQuota: Math.min(SUBSCRIBE_QUOTA_MAX, store.user.subscribeQuota + Math.max(1, delta)),
      updatedAt: Date.now(),
    };
    saveStore(store);
    return { subscribeQuota: store.user.subscribeQuota };
  },

  listMySpaces(): { spaces: FamilySpace[]; summaries: SpaceSummaryItem[]; currentSpaceId: string } {
    const store = loadStore();
    const today = formatDateYMD();
    const summaries: SpaceSummaryItem[] = store.spaces.map((space) => {
      const active = store.items.filter(
        (it) =>
          it.spaceId === space._id &&
          it.status === 'active' &&
          (space.spaceType !== 'shared' || isItemVisibleForOnlyMine(it, store.user.openid))
      );
      const urgentCount = active.filter(
        (it) => getRemainingDays(it.effectiveExpireDate, today) <= it.remindDaysBefore
      ).length;
      return { space, itemCount: active.length, urgentCount };
    });
    return {
      spaces: store.spaces,
      summaries,
      currentSpaceId: store.user.currentSpaceId,
    };
  },

  createSpace(params: {
    name: string;
    templateId?: SpaceTemplateId;
    spaceType?: SpaceType;
    locations?: StorageLocation[];
  }): { space: FamilySpace; members: SpaceMemberInfo[] } {
    const store = loadStore();
    const cleanName = String(params.name || '').trim().slice(0, SPACE_NAME_MAX);
    if (!cleanName) throw new Error('空间名称不能为空');
    if (FREE_SPACE_LIMIT > 0) {
      const ownedCount = store.spaces.filter((s) => s.ownerOpenid === store.user.openid).length;
      if (ownedCount >= FREE_SPACE_LIMIT) {
        throw new Error(`免费版最多创建 ${FREE_SPACE_LIMIT} 个空间，加入别人共享的空间不受限`);
      }
    }

    const tpl = getSpaceTemplate(params.templateId || 'custom');
    const now = Date.now();
    const newSpace: FamilySpace = {
      _id: `space_${now}_${Math.floor(Math.random() * 1000)}`,
      name: cleanName,
      ownerOpenid: store.user.openid,
      memberOpenids: [store.user.openid],
      inviteCode: String(Math.floor(100000 + Math.random() * 900000)),
      spaceType: params.spaceType || tpl.defaultSpaceType,
      templateId: tpl.id,
      locations:
        Array.isArray(params.locations) && params.locations.length > 0
          ? params.locations
          : tpl.locations.map((l) => ({ ...l })),
      createdAt: now,
    };
    store.spaces.push(newSpace);
    store.user = { ...store.user, currentSpaceId: newSpace._id || '', updatedAt: now };
    saveStore(store);
    return {
      space: newSpace,
      members: [{ openid: store.user.openid, nickName: store.user.nickName, role: 'owner' }],
    };
  },

  switchSpace(spaceId: string): { space: FamilySpace; members: SpaceMemberInfo[] } {
    const store = loadStore();
    const target = store.spaces.find((s) => s._id === spaceId);
    if (!target) throw new Error('空间不存在');
    store.user = { ...store.user, currentSpaceId: spaceId, updatedAt: Date.now() };
    saveStore(store);
    return this.getCurrentSpace(spaceId);
  },

  getCurrentSpace(spaceId?: string): { space: FamilySpace; members: SpaceMemberInfo[] } {
    const store = loadStore();
    const space = getSpaceById(store, spaceId);
    const members: SpaceMemberInfo[] = space.memberOpenids.map((oid) => ({
      openid: oid,
      nickName: oid === store.user.openid ? store.user.nickName : oid === 'colleague_chen' ? '小陈' : '空间成员',
      avatarUrl: oid === store.user.openid ? store.user.avatarUrl || '' : '',
      role: oid === space.ownerOpenid ? 'owner' : 'member',
    }));
    return { space, members };
  },

  createInviteCode(spaceId?: string): { inviteCode: string } {
    const store = loadStore();
    const space = getSpaceById(store, spaceId);
    assertLocalSpaceOwner(store, space);
    const inviteCode = String(Math.floor(100000 + Math.random() * 900000));
    space.inviteCode = inviteCode;
    saveStore(store);
    return { inviteCode };
  },

  renameSpace(spaceId: string, name: string): { name: string } {
    const store = loadStore();
    const space = getSpaceById(store, spaceId);
    assertLocalSpaceOwner(store, space);
    const clean = String(name || '').trim().slice(0, SPACE_NAME_MAX);
    if (!clean) throw new Error('空间名称不能为空');
    space.name = clean;
    saveStore(store);
    return { name: clean };
  },

  updateSpaceMeta(
    spaceId: string,
    patch: { name?: string; spaceType?: SpaceType }
  ): { space: FamilySpace } {
    const store = loadStore();
    const space = getSpaceById(store, spaceId);
    assertLocalSpaceOwner(store, space);
    if (patch.name !== undefined) {
      const clean = String(patch.name).trim().slice(0, SPACE_NAME_MAX);
      if (!clean) throw new Error('空间名称不能为空');
      space.name = clean;
    }
    if (patch.spaceType) {
      space.spaceType = patch.spaceType;
    }
    saveStore(store);
    return { space };
  },

  removeMember(
    spaceId: string,
    targetOpenid: string
  ): { space: FamilySpace; members: SpaceMemberInfo[] } {
    const store = loadStore();
    const space = getSpaceById(store, spaceId);
    assertLocalSpaceOwner(store, space);
    if (!targetOpenid || targetOpenid === store.user.openid) {
      throw new Error('不能移出自己，如需退出请使用退出空间');
    }
    if (!space.memberOpenids.includes(targetOpenid)) {
      throw new Error('该成员不在此空间中');
    }
    space.memberOpenids = space.memberOpenids.filter((id) => id !== targetOpenid);
    saveStore(store);
    return this.getCurrentSpace(space._id);
  },

  transferOwner(
    spaceId: string,
    targetOpenid: string
  ): { space: FamilySpace; members: SpaceMemberInfo[] } {
    const store = loadStore();
    const space = getSpaceById(store, spaceId);
    assertLocalSpaceOwner(store, space);
    if (!space.memberOpenids.includes(targetOpenid)) {
      throw new Error('目标用户不是当前空间成员');
    }
    space.ownerOpenid = targetOpenid;
    saveStore(store);
    return this.getCurrentSpace(space._id);
  },

  leaveSpace(spaceId: string): { nextSpaceId: string } {
    const store = loadStore();
    if (store.spaces.length <= 1) {
      throw new Error('至少需要保留 1 个空间');
    }
    store.spaces = store.spaces.filter((s) => s._id !== spaceId);
    store.items = store.items.filter((i) => i.spaceId !== spaceId);
    store.shoppingList = store.shoppingList.filter((s) => s.spaceId !== spaceId);
    const nextSpaceId = store.spaces[0]?._id || '';
    store.user = { ...store.user, currentSpaceId: nextSpaceId, updatedAt: Date.now() };
    saveStore(store);
    return { nextSpaceId };
  },

  updateLocations(
    spaceId: string,
    locations: StorageLocation[],
    fallbackLocationId?: string
  ): { locations: StorageLocation[]; migratedCount: number } {
    const store = loadStore();
    const space = getSpaceById(store, spaceId);
    assertLocalSpaceOwner(store, space);
    if (!Array.isArray(locations) || locations.length === 0) {
      throw new Error('储物位置至少保留 1 项');
    }
    const cleaned = locations.map((loc, idx) => ({
      ...loc,
      group: loc.group || '默认',
      trayTheme: loc.trayTheme || 'neutral',
      subtitle: loc.subtitle || '',
      sortOrder: idx + 1,
    }));
    const nextIds = new Set(cleaned.map((loc) => loc.id));
    const removedIds = new Set(
      (space.locations || []).map((loc) => loc.id).filter((id) => !nextIds.has(id))
    );
    const targetFallbackId =
      fallbackLocationId && nextIds.has(fallbackLocationId) ? fallbackLocationId : cleaned[0].id;

    space.locations = cleaned;
    let migratedCount = 0;
    if (removedIds.size > 0) {
      const now = Date.now();
      for (const item of store.items) {
        if (item.spaceId === space._id && removedIds.has(item.locationId)) {
          item.locationId = targetFallbackId;
          item.updatedAt = now;
          migratedCount += 1;
        }
      }
      for (const row of store.shoppingList) {
        if (row.spaceId === space._id && removedIds.has(row.defaultLocationId)) {
          row.defaultLocationId = targetFallbackId;
        }
      }
    }
    saveStore(store);
    return { locations: space.locations, migratedCount };
  },

  getDashboardSummary(spaceId?: string, onlyMine = false): DashboardSummary {
    const store = loadStore();
    const space = getSpaceById(store, spaceId);
    const today = formatDateYMD();
    let active = store.items
      .filter((item) => item.spaceId === space._id && item.status === 'active')
      .slice()
      .sort((a, b) => a.effectiveExpireTimestamp - b.effectiveExpireTimestamp);

    if (onlyMine) {
      active = active.filter((item) => isItemVisibleForOnlyMine(item, store.user.openid));
    }

    let expiredCount = 0;
    let expiringCount = 0;
    let freshCount = 0;
    const urgentItems: InventoryItem[] = [];
    const freshItems: InventoryItem[] = [];

    for (const item of active) {
      const days = getRemainingDays(item.effectiveExpireDate, today);
      const health = getExpiryHealthStatus(days, item.remindDaysBefore);
      if (health === 'expired') {
        expiredCount += 1;
        urgentItems.push(item);
      } else if (health === 'expiring') {
        expiringCount += 1;
        urgentItems.push(item);
      } else {
        freshCount += 1;
        freshItems.push(item);
      }
    }

    return {
      expiredCount,
      expiringCount,
      freshCount,
      urgentItems,
      freshItems,
      allActiveItems: active,
    };
  },

  listItems(params: {
    spaceId?: string;
    locationId?: string;
    categoryId?: string;
    status?: ItemStatus;
    keyword?: string;
    onlyMine?: boolean;
  }): { items: InventoryItem[] } {
    const store = loadStore();
    const status = params.status || 'active';
    const kw = String(params.keyword || '').trim().toLowerCase();
    const spaceNameMap = new Map<string, string>(
      store.spaces.map((s) => [s._id || '', s.name])
    );

    const isAllSpaces = params.spaceId === 'all';
    const targetSpaceId = isAllSpaces
      ? 'all'
      : getSpaceById(store, params.spaceId)._id || '';

    const filtered = store.items
      .filter((item) => {
        if (!isAllSpaces && item.spaceId !== targetSpaceId) return false;
        if (item.status !== status) return false;
        if (
          !isAllSpaces &&
          params.locationId &&
          params.locationId !== 'all' &&
          item.locationId !== params.locationId
        ) {
          return false;
        }
        if (params.categoryId && params.categoryId !== 'all' && item.categoryId !== params.categoryId) {
          return false;
        }
        if (params.onlyMine && !isItemVisibleForOnlyMine(item, store.user.openid)) {
          return false;
        }
        if (kw && !item.name.toLowerCase().includes(kw)) {
          return false;
        }
        return true;
      })
      .map((item) => ({
        ...item,
        spaceName: spaceNameMap.get(item.spaceId) || '我的空间',
      }))
      .sort((a, b) => a.effectiveExpireTimestamp - b.effectiveExpireTimestamp);

    return { items: filtered };
  },

  getItemDetail(itemId: string): { item: InventoryItem } {
    const store = loadStore();
    const found = store.items.find((i) => i._id === itemId);
    if (!found) throw new Error('物品不存在');
    return { item: found };
  },

  createItem(input: Omit<InventoryItem, '_id'>): { item: InventoryItem } {
    const store = loadStore();
    const space = getSpaceById(store, input.spaceId);
    const now = Date.now();
    const effectiveExpireDate = computeEffectiveExpireDate({
      expireDate: input.expireDate,
      isOpened: input.isOpened,
      openedDate: input.openedDate,
      openedShelfLifeDays: input.openedShelfLifeDays,
    });
    const defaultOwnership: ItemOwnership = space.spaceType === 'shared' ? 'personal' : 'public';
    const ownership = input.ownership || defaultOwnership;

    const newItem: InventoryItem = {
      ...input,
      _id: `item_${now}_${Math.floor(Math.random() * 1000)}`,
      spaceId: space._id || 'space_local_home',
      iconKey: resolveItemIconKey({
        iconKey: input.iconKey,
        iconPicked: input.iconPicked,
        name: input.name,
        categoryId: input.categoryId,
      }),
      iconPicked: Boolean(input.iconPicked),
      price: normalizePrice(input.price),
      isStaple: Boolean(input.isStaple),
      restockAt: input.isStaple ? normalizeRestockAt(input.restockAt) : null,
      ownership,
      ownerOpenid: input.ownerOpenid || store.user.openid,
      ownerName: input.ownerName || (ownership === 'public' ? '公用' : '我'),
      effectiveExpireDate,
      effectiveExpireTimestamp: parseYMDToTimestamp(effectiveExpireDate),
      nextRemindTimestamp: computeNextRemindTimestamp(effectiveExpireDate, input.remindDaysBefore),
      status: 'active',
      resolvedAt: null,
      createdBy: store.user.openid,
      createdAt: now,
      updatedAt: now,
    };
    store.items.unshift(newItem);
    saveStore(store);
    return { item: newItem };
  },

  batchCreateItems(inputs: Array<Omit<InventoryItem, '_id'>>): { items: InventoryItem[] } {
    const created: InventoryItem[] = [];
    for (const input of inputs) {
      created.push(this.createItem(input).item);
    }
    return { items: created };
  },

  updateItem(itemId: string, patch: Partial<InventoryItem>): { item: InventoryItem } {
    const store = loadStore();
    const idx = store.items.findIndex((i) => i._id === itemId);
    if (idx === -1) throw new Error('物品不存在');
    const safePatch: Partial<InventoryItem> = {};
    const forbidden = new Set(['status', 'resolvedAt', '_id', 'spaceId', 'createdBy', 'createdAt']);
    for (const [key, val] of Object.entries(patch)) {
      if (val !== undefined && !forbidden.has(key)) {
        (safePatch as Record<string, unknown>)[key] = val;
      }
    }
    const merged: InventoryItem = {
      ...store.items[idx],
      ...safePatch,
      spaceId: store.items[idx].spaceId,
      updatedAt: Date.now(),
    };
    // 没手动挑过图标时，名称/分类变了就重新匹配，避免旧图标残留
    merged.iconPicked = Boolean(merged.iconPicked);
    merged.iconKey = merged.iconPicked
      ? resolveItemIconKey({ iconKey: merged.iconKey, iconPicked: true, name: merged.name, categoryId: merged.categoryId })
      : resolveItemIconKey({ name: merged.name, categoryId: merged.categoryId });
    merged.price = normalizePrice(merged.price);
    merged.isStaple = Boolean(merged.isStaple);
    merged.restockAt = merged.isStaple ? normalizeRestockAt(merged.restockAt) : null;
    merged.effectiveExpireDate = computeEffectiveExpireDate({
      expireDate: merged.expireDate,
      isOpened: merged.isOpened,
      openedDate: merged.openedDate,
      openedShelfLifeDays: merged.openedShelfLifeDays,
    });
    merged.effectiveExpireTimestamp = parseYMDToTimestamp(merged.effectiveExpireDate);
    merged.nextRemindTimestamp = computeNextRemindTimestamp(
      merged.effectiveExpireDate,
      merged.remindDaysBefore
    );
    store.items[idx] = merged;
    saveStore(store);
    return { item: merged };
  },

  moveItemLocation(itemId: string, locationId: string): { item: InventoryItem } {
    const store = loadStore();
    const idx = store.items.findIndex((i) => i._id === itemId);
    if (idx === -1) throw new Error('物品不存在');
    const updated: InventoryItem = {
      ...store.items[idx],
      locationId,
      updatedAt: Date.now(),
    };
    store.items[idx] = updated;
    saveStore(store);
    return { item: updated };
  },

  deleteItem(itemId: string): { deleted: boolean } {
    const store = loadStore();
    store.items = store.items.filter((i) => i._id !== itemId);
    saveStore(store);
    return { deleted: true };
  },

  updateItemStatus(params: {
    itemId: string;
    status?: ItemStatus;
    deltaQuantity?: number;
    addToShoppingList?: boolean;
  }): { item: InventoryItem; shoppingItem: ShoppingItem | null; autoRestocked?: boolean } {
    const store = loadStore();
    const idx = store.items.findIndex((i) => i._id === params.itemId);
    if (idx === -1) throw new Error('物品不存在');

    const current = store.items[idx];
    if (typeof params.deltaQuantity === 'number' && current.status !== 'active' && params.status !== 'active') {
      throw new Error('已归档物品请先恢复在库后再调整数量');
    }

    let nextQuantity = current.quantity;
    let nextStatus = params.status || current.status;

    if (params.status === 'active') {
      nextQuantity = Math.max(1, Number(current.quantity) || 1);
    } else if (typeof params.deltaQuantity === 'number') {
      nextQuantity = Math.max(0, current.quantity + params.deltaQuantity);
      if (nextQuantity === 0 && !params.status) {
        nextStatus = 'consumed';
      }
    }

    const now = Date.now();
    const resolvedAt =
      nextStatus === 'consumed' || nextStatus === 'discarded' ? current.resolvedAt || now : null;

    const updated: InventoryItem = {
      ...current,
      quantity: nextQuantity,
      status: nextStatus,
      resolvedAt,
      updatedAt: now,
    };
    store.items[idx] = updated;

    let shoppingItem: ShoppingItem | null = null;
    let autoRestocked = false;
    const shouldAutoRestock =
      !params.addToShoppingList && shouldStapleRestock(current, nextStatus, nextQuantity);
    if (shouldAutoRestock) {
      const already = store.shoppingList.some(
        (row) => row.spaceId === current.spaceId && !row.checked && row.name.trim() === current.name.trim()
      );
      if (!already) {
        const space = getSpaceById(store, current.spaceId);
        shoppingItem = upsertShoppingRow(store, {
          spaceId: current.spaceId,
          spaceName: space.name,
          name: current.name,
          categoryId: current.categoryId,
          defaultLocationId: current.locationId,
          quantity: 1,
          unit: current.unit || '份',
          shelfLifeDays: current.shelfLifeDays || 7,
          sourceItemId: current._id || null,
          autoAdded: true,
        }).item;
        autoRestocked = true;
      }
    }
    if (params.addToShoppingList) {
      const space = getSpaceById(store, current.spaceId);
      const res = upsertShoppingRow(store, {
        spaceId: current.spaceId,
        spaceName: space.name,
        name: current.name,
        categoryId: current.categoryId,
        defaultLocationId: current.locationId,
        quantity: Math.max(1, current.quantity || 1),
        unit: current.unit || '份',
        shelfLifeDays: current.shelfLifeDays || 7,
        sourceItemId: current._id || null,
      });
      shoppingItem = res.item;
    }

    saveStore(store);
    return { item: updated, shoppingItem, autoRestocked };
  },

  markOpened(params: {
    itemId: string;
    isOpened?: boolean;
    openedDate?: string;
    openedShelfLifeDays?: number;
  }): { item: InventoryItem } {
    const store = loadStore();
    const idx = store.items.findIndex((i) => i._id === params.itemId);
    if (idx === -1) throw new Error('物品不存在');

    const current = store.items[idx];
    const isOpened = params.isOpened !== undefined ? params.isOpened : true;
    const openedDate = isOpened ? params.openedDate || formatDateYMD() : null;
    const openedShelfLifeDays = isOpened
      ? Math.max(1, Number(params.openedShelfLifeDays) || current.openedShelfLifeDays || 3)
      : null;

    const effectiveExpireDate = computeEffectiveExpireDate({
      expireDate: current.expireDate,
      isOpened,
      openedDate,
      openedShelfLifeDays,
    });

    const updated: InventoryItem = {
      ...current,
      isOpened,
      openedDate,
      openedShelfLifeDays,
      effectiveExpireDate,
      effectiveExpireTimestamp: parseYMDToTimestamp(effectiveExpireDate),
      nextRemindTimestamp: computeNextRemindTimestamp(effectiveExpireDate, current.remindDaysBefore),
      updatedAt: Date.now(),
    };
    store.items[idx] = updated;
    saveStore(store);
    return { item: updated };
  },

  transferToFreezer(params: { itemId: string; extendDays: number }): { item: InventoryItem } {
    const store = loadStore();
    const idx = store.items.findIndex((i) => i._id === params.itemId);
    if (idx === -1) throw new Error('物品不存在');

    const current = store.items[idx];
    const space = getSpaceById(store, current.spaceId);
    const freezer = findFreezerLocation(space.locations || DEFAULT_LOCATIONS);
    if (!freezer) {
      throw new Error('当前空间未配置冷冻收纳格');
    }

    const newExpireDate = addDaysToYMD(formatDateYMD(), Math.max(1, params.extendDays || 60));
    const effectiveExpireDate = newExpireDate;
    const shelfLifeDays = Math.max(1, daysBetweenYMD(current.purchaseDate, newExpireDate));

    const updated: InventoryItem = {
      ...current,
      locationId: freezer.id,
      shelfLifeDays,
      expireDate: newExpireDate,
      isOpened: false,
      openedDate: null,
      openedShelfLifeDays: null,
      effectiveExpireDate,
      effectiveExpireTimestamp: parseYMDToTimestamp(effectiveExpireDate),
      nextRemindTimestamp: computeNextRemindTimestamp(
        effectiveExpireDate,
        Math.max(1, current.remindDaysBefore || 3)
      ),
      updatedAt: Date.now(),
    };
    store.items[idx] = updated;
    saveStore(store);
    return { item: updated };
  },

  getMonthlyStats(spaceId?: string, yearMonth: string = getCurrentYearMonth()): MonthlyStats {
    const store = loadStore();
    const safeYearMonth = /^\d{4}-\d{2}$/.test(yearMonth) ? yearMonth : getCurrentYearMonth();
    const { monthStart, monthEnd } = getMonthRangeTimestamps(safeYearMonth);
    const trendBuckets = getRecentMonths(safeYearMonth, 6).map((b) => ({
      ...b,
      ...getMonthRangeTimestamps(b.yearMonth),
      consumedCount: 0,
      discardedCount: 0,
    }));

    const isAll = spaceId === 'all';
    const targetSpaceId = isAll ? 'all' : getSpaceById(store, spaceId)._id || '';

    let consumedCount = 0;
    let discardedCount = 0;
    let activeCount = 0;
    let consumedValue = 0;
    let discardedValue = 0;
    let firstDataTs = 0;
    const catMap = new Map<string, CategoryWasteStat>();

    for (const item of store.items) {
      if (!isAll && item.spaceId !== targetSpaceId) continue;
      if (item.status === 'active') {
        activeCount += 1;
        continue;
      }
      const ts = item.resolvedAt || item.updatedAt || item.createdAt || 0;
      if (ts > 0 && (firstDataTs === 0 || ts < firstDataTs)) firstDataTs = ts;
      if (ts >= monthStart && ts < monthEnd) {
        const cid = item.categoryId || 'daily';
        const entry = catMap.get(cid) || { categoryId: cid, consumedCount: 0, discardedCount: 0 };
        const value = normalizePrice(item.price) || 0;
        if (item.status === 'consumed') {
          consumedCount += 1;
          entry.consumedCount += 1;
          consumedValue += value;
        } else if (item.status === 'discarded') {
          discardedCount += 1;
          entry.discardedCount += 1;
          discardedValue += value;
        }
        catMap.set(cid, entry);
      }

      for (const b of trendBuckets) {
        if (ts >= b.monthStart && ts < b.monthEnd) {
          if (item.status === 'consumed') b.consumedCount += 1;
          if (item.status === 'discarded') b.discardedCount += 1;
        }
      }
    }

    const total = consumedCount + discardedCount;
    const trend: MonthlyTrendPoint[] = trendBuckets.map((b) => {
      const tot = b.consumedCount + b.discardedCount;
      return {
        yearMonth: b.yearMonth,
        label: b.label,
        consumedCount: b.consumedCount,
        discardedCount: b.discardedCount,
        timelyRate: tot > 0 ? Math.round((b.consumedCount / tot) * 100) : null,
      };
    });

    const wasteByCategory = Array.from(catMap.values()).sort(
      (a, b) => b.discardedCount - a.discardedCount || b.consumedCount - a.consumedCount
    );

    return {
      yearMonth: safeYearMonth,
      consumedCount,
      discardedCount,
      activeCount,
      timelyRate: total > 0 ? Math.round((consumedCount / total) * 100) : null,
      consumedValue: Math.round(consumedValue * 100) / 100,
      discardedValue: Math.round(discardedValue * 100) / 100,
      trend,
      wasteByCategory,
      firstDataYearMonth: firstDataTs > 0 ? formatYearMonthOf(firstDataTs) : null,
    };
  },

  listShoppingItems(spaceId?: string): { items: ShoppingItem[] } {
    const store = loadStore();
    const isAll = spaceId === 'all';
    const targetSpaceId = isAll ? 'all' : getSpaceById(store, spaceId)._id || '';
    const spaceNameMap = new Map<string, string>(
      store.spaces.map((s) => [s._id || '', s.name])
    );

    const rows = store.shoppingList
      .filter((row) => isAll || row.spaceId === targetSpaceId)
      .map((row) => ({
        ...row,
        spaceName: spaceNameMap.get(row.spaceId) || '我的空间',
      }))
      .sort((a, b) => b.createdAt - a.createdAt);

    return { items: rows };
  },

  addShoppingItem(
    input: Omit<ShoppingItem, '_id' | 'checked' | 'createdAt'>
  ): { item: ShoppingItem; merged: boolean } {
    const store = loadStore();
    const space = getSpaceById(store, input.spaceId);
    const res = upsertShoppingRow(store, {
      ...input,
      spaceId: space._id || 'space_local_home',
      spaceName: space.name,
    });
    saveStore(store);
    return res;
  },

  updateShoppingItem(
    shoppingId: string,
    patch: {
      checked?: boolean;
      quantity?: number;
      name?: string;
      categoryId?: string;
      defaultLocationId?: string;
      unit?: string;
      shelfLifeDays?: number;
    }
  ): { item: ShoppingItem } {
    const store = loadStore();
    const idx = store.shoppingList.findIndex((s) => s._id === shoppingId);
    if (idx === -1) throw new Error('待购条目不存在');
    const cleanPatch: Partial<ShoppingItem> = {};
    if (typeof patch.checked === 'boolean') cleanPatch.checked = patch.checked;
    if (typeof patch.quantity === 'number') {
      cleanPatch.quantity = Math.max(1, Number(patch.quantity) || 1);
    }
    if (typeof patch.name === 'string') {
      const cleanName = patch.name.trim();
      if (!cleanName) throw new Error('待购物品名称不能为空');
      cleanPatch.name = cleanName;
    }
    if (typeof patch.categoryId === 'string' && patch.categoryId) {
      cleanPatch.categoryId = patch.categoryId;
    }
    if (typeof patch.defaultLocationId === 'string' && patch.defaultLocationId) {
      cleanPatch.defaultLocationId = patch.defaultLocationId;
    }
    if (typeof patch.unit === 'string' && patch.unit.trim()) {
      cleanPatch.unit = patch.unit.trim();
    }
    if (typeof patch.shelfLifeDays === 'number' && patch.shelfLifeDays > 0) {
      cleanPatch.shelfLifeDays = Math.max(1, Math.floor(patch.shelfLifeDays));
    }

    const updated: ShoppingItem = {
      ...store.shoppingList[idx],
      ...cleanPatch,
    };
    updated.quantity = Math.max(1, Number(updated.quantity) || 1);
    store.shoppingList[idx] = updated;
    saveStore(store);
    return { item: updated };
  },

  clearCheckedShoppingItems(spaceId?: string): { removedCount: number } {
    const store = loadStore();
    const isAll = spaceId === 'all';
    const targetSpaceId = isAll ? 'all' : getSpaceById(store, spaceId)._id || '';
    const before = store.shoppingList.length;
    store.shoppingList = store.shoppingList.filter(
      (s) => !(s.checked && (isAll || s.spaceId === targetSpaceId))
    );
    const removedCount = before - store.shoppingList.length;
    saveStore(store);
    return { removedCount };
  },

  deleteShoppingItem(shoppingId: string): { deleted: boolean } {
    const store = loadStore();
    store.shoppingList = store.shoppingList.filter((s) => s._id !== shoppingId);
    saveStore(store);
    return { deleted: true };
  },

  restockShoppingItems(shoppingIds: string[]): { items: InventoryItem[] } {
    const store = loadStore();
    const today = formatDateYMD();
    const created: InventoryItem[] = [];
    const idSet = new Set(shoppingIds);

    for (const row of store.shoppingList) {
      if (!row._id || !idSet.has(row._id)) continue;
      const space = getSpaceById(store, row.spaceId);
      const shelfLifeDays = Math.max(1, Number(row.shelfLifeDays) || 7);
      const expireDate = addDaysToYMD(today, shelfLifeDays);
      const remindDaysBefore = shelfLifeDays <= 3 ? 1 : 2;
      const res = this.createItem({
        spaceId: row.spaceId,
        name: row.name,
        categoryId: row.categoryId,
        locationId: row.defaultLocationId || space.locations?.[0]?.id || 'fridge_chill',
        quantity: row.quantity || 1,
        unit: row.unit || '份',
        purchaseDate: today,
        shelfLifeDays,
        expireDate,
        isOpened: false,
        openedDate: null,
        openedShelfLifeDays: null,
        effectiveExpireDate: expireDate,
        effectiveExpireTimestamp: parseYMDToTimestamp(expireDate),
        remindDaysBefore,
        nextRemindTimestamp: computeNextRemindTimestamp(expireDate, remindDaysBefore),
        status: 'active',
        barcode: null,
        imageFileId: null,
        ownership: space.spaceType === 'shared' ? 'personal' : 'public',
        notes: '从待购清单快捷入库',
      });
      created.push({ ...res.item, spaceName: space.name });
    }

    const latest = loadStore();
    latest.shoppingList = latest.shoppingList.filter((s) => !s._id || !idSet.has(s._id));
    saveStore(latest);
    return { items: created };
  },

  lookupBarcode(barcode: string): { hit: boolean; product: BarcodeProduct | null } {
    const store = loadStore();
    const product = store.barcodeCache[barcode] || null;
    return { hit: Boolean(product), product };
  },

  saveBarcodeCache(product: BarcodeProduct): { cached: boolean } {
    const store = loadStore();
    store.barcodeCache[product.barcode] = product;
    saveStore(store);
    return { cached: true };
  },

  /** excludeSamples：迁移到云端时只带用户自己录的，不带首次体验的示例数据 */
  exportLocalBundle(options: { excludeSamples?: boolean } = {}): LocalExportPayload {
    const store = loadStore();
    if (!options.excludeSamples) {
      return {
        version: 1,
        exportedAt: Date.now(),
        spaces: store.spaces,
        items: store.items,
        shoppingList: store.shoppingList,
      };
    }
    const items = store.items.filter((i) => !SAMPLE_ITEM_RE.test(i._id || ''));
    const shoppingList = store.shoppingList.filter((r) => !/^shop_demo_/.test(r._id || ''));
    const usedSpaceIds = new Set([...items.map((i) => i.spaceId), ...shoppingList.map((r) => r.spaceId)]);
    return {
      version: 1,
      exportedAt: Date.now(),
      spaces: store.spaces.filter((sp) => usedSpaceIds.has(sp._id || '')),
      items,
      shoppingList,
    };
  },

  /** 是否还留着首次体验用的示例数据 */
  hasSampleData(): boolean {
    const store = loadStore();
    return store.items.some((i) => SAMPLE_ITEM_RE.test(i._id || ''));
  },

  /** 清掉示例数据：示例物品、示例待购、没有真实物品的示例空间 */
  clearSampleData(): { removedCount: number } {
    const store = loadStore();
    const before = store.items.length;
    store.items = store.items.filter((i) => !SAMPLE_ITEM_RE.test(i._id || ''));
    store.shoppingList = store.shoppingList.filter((r) => !/^shop_demo_/.test(r._id || ''));
    store.notificationLogs = (store.notificationLogs || []).filter((l) => !/^log_demo_/.test(l._id || ''));
    const officeHasReal = store.items.some((i) => i.spaceId === 'space_local_office');
    if (!officeHasReal && store.spaces.length > 1) {
      store.spaces = store.spaces.filter((sp) => sp._id !== 'space_local_office');
      store.shoppingList = store.shoppingList.filter((r) => r.spaceId !== 'space_local_office');
    }
    if (!store.spaces.some((sp) => sp._id === store.user.currentSpaceId)) {
      store.user = { ...store.user, currentSpaceId: store.spaces[0]?._id || '' };
    }
    saveStore(store);
    return { removedCount: before - store.items.length };
  },

  /**
   * 本机是否有「值得迁移」的数据：只算用户自己录的物品/待购，示例数据不算；
   * 迁移成功过就不再提示。只读存储，不会顺手生成示例数据。
   */
  hasLocalExportData(): boolean {
    try {
      if (typeof wx !== 'undefined' && wx.getStorageSync(LOCAL_MIGRATED_KEY)) return false;
    } catch {
      // 读不到标记就按没迁移过处理
    }
    const raw = readStorage();
    if (!raw) return false;
    try {
      const parsed = JSON.parse(raw) as LocalStoreData;
      if (!parsed) return false;
      const items = Array.isArray(parsed.items) ? parsed.items : [];
      const shopping = Array.isArray(parsed.shoppingList) ? parsed.shoppingList : [];
      return (
        items.some((i) => !SAMPLE_ITEM_RE.test(i._id || '')) ||
        shopping.some((r) => !/^shop_demo_/.test(r._id || ''))
      );
    } catch {
      return false;
    }
  },

  /** 迁移到云端成功后打标记，之后不再显示迁移入口 */
  markLocalMigrated(): void {
    try {
      if (typeof wx !== 'undefined') wx.setStorageSync(LOCAL_MIGRATED_KEY, Date.now());
    } catch {
      // 标记失败最多是下次还显示入口，导入本身会去重
    }
  },
};
