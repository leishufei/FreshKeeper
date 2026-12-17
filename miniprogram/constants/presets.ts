import {
  CategoryItem,
  FreshPreset,
  SpaceTemplate,
  SpaceTemplateId,
  SpaceType,
  StorageLocation,
  TrayTheme,
} from '../models/types';
import {
  CATEGORY_FALLBACK_ICON,
  DEFAULT_ITEM_ICON,
  getItemIconPath,
  getZoneIconFile,
  isKnownItemIcon,
  matchIconByName,
  resolveZoneIconKey,
  inferCategoryByName,
} from './icons';

export interface TrayThemeMeta {
  id: TrayTheme;
  name: string;
  bg: string;
  border: string;
  ledge: string;
  dot: string;
}

export const TRAY_THEME_OPTIONS: TrayThemeMeta[] = [
  { id: 'cool', name: '冷鲜蓝', bg: '#ECF4FB', border: '#D2E4F5', ledge: '#BFD9F2', dot: '#3B82F6' },
  { id: 'freeze', name: '冰霜蓝', bg: '#E4EEFA', border: '#C2D9F4', ledge: '#A9CAEF', dot: '#0284C7' },
  { id: 'warm', name: '暖木米', bg: '#F7F1E7', border: '#E6D9C5', ledge: '#D8C4A7', dot: '#D97706' },
  { id: 'clean', name: '净白格', bg: '#F6F8F7', border: '#DFE6E2', ledge: '#CBD5CF', dot: '#10B981' },
  { id: 'neutral', name: '柔雾灰', bg: '#F1F2F4', border: '#DDE0E5', ledge: '#C7CCD4', dot: '#64748B' },
];

export const DEFAULT_LOCATIONS: StorageLocation[] = [
  { id: 'fridge_chill', name: '冰箱冷藏', icon: '冷', sortOrder: 1, group: '冷鲜', trayTheme: 'cool', subtitle: '4°C 保鲜' },
  { id: 'fridge_freeze', name: '冰箱冷冻', icon: '冻', sortOrder: 2, group: '冷鲜', trayTheme: 'freeze', subtitle: '-18°C 深冻' },
  { id: 'pantry', name: '厨房储物柜', icon: '柜', sortOrder: 3, group: '橱柜', trayTheme: 'warm', subtitle: '常温避光' },
  { id: 'medicine_box', name: '家庭药箱', icon: '药', sortOrder: 4, group: '药妆', trayTheme: 'clean', subtitle: '常备药品' },
  { id: 'vanity', name: '洗漱化妆台', icon: '妆', sortOrder: 5, group: '药妆', trayTheme: 'clean', subtitle: '开封护肤' },
];

export const SPACE_TEMPLATES: SpaceTemplate[] = [
  {
    id: 'home',
    defaultName: '我的家',
    name: '居家空间',
    desc: '冰箱、厨房柜、家庭药箱与化妆台',
    defaultSpaceType: 'family',
    locations: DEFAULT_LOCATIONS.map((loc) => ({ ...loc })),
  },
  {
    id: 'office',
    defaultName: '公司茶水间',
    name: '公司茶水间',
    desc: '公共冷藏、速冻冰格与工位零食抽屉',
    defaultSpaceType: 'shared',
    locations: [
      { id: 'office_chill', name: '公共冷藏层', icon: '冷', sortOrder: 1, group: '茶水间', trayTheme: 'cool', subtitle: '4°C 共享' },
      { id: 'fridge_freeze', name: '速冻冰格', icon: '冻', sortOrder: 2, group: '茶水间', trayTheme: 'freeze', subtitle: '速冻备餐' },
      { id: 'desk_drawer', name: '工位零食抽屉', icon: '抽', sortOrder: 3, group: '工位', trayTheme: 'warm', subtitle: '常温零食' },
      { id: 'desk_care', name: '桌面护理', icon: '护', sortOrder: 4, group: '工位', trayTheme: 'neutral', subtitle: '护眼 / 喷雾' },
    ],
  },
  {
    id: 'dorm',
    defaultName: '宿舍',
    name: '宿舍 / 合租',
    desc: '合租公用冰箱、个人书桌与洗护收纳',
    defaultSpaceType: 'shared',
    locations: [
      { id: 'dorm_chill', name: '公共冷藏', icon: '冷', sortOrder: 1, group: '冰箱', trayTheme: 'cool', subtitle: '分格保鲜' },
      { id: 'fridge_freeze', name: '公共冷冻', icon: '冻', sortOrder: 2, group: '冰箱', trayTheme: 'freeze', subtitle: '速冻区' },
      { id: 'dorm_desk', name: '个人书桌柜', icon: '桌', sortOrder: 3, group: '桌面', trayTheme: 'warm', subtitle: '泡面零食' },
      { id: 'dorm_bath', name: '洗漱收纳', icon: '洗', sortOrder: 4, group: '洗护', trayTheme: 'clean', subtitle: '护肤日用' },
    ],
  },
  {
    id: 'car',
    defaultName: '车载备品',
    name: '车载 / 随身',
    desc: '车内饮品、后备箱备品与应急包',
    defaultSpaceType: 'personal',
    locations: [
      { id: 'car_cabin', name: '车内储物', icon: '车', sortOrder: 1, group: '车内', trayTheme: 'neutral', subtitle: '饮水 / 湿巾' },
      { id: 'car_trunk', name: '后备箱', icon: '箱', sortOrder: 2, group: '车内', trayTheme: 'neutral', subtitle: '玻璃水 / 备品' },
      { id: 'car_kit', name: '随身应急包', icon: '包', sortOrder: 3, group: '随身', trayTheme: 'clean', subtitle: '常备药' },
    ],
  },
  {
    id: 'custom',
    defaultName: '新空间',
    name: '自定义空间',
    desc: '空白极简托盘，自由规划你的收纳位置',
    defaultSpaceType: 'personal',
    locations: [
      { id: 'custom_main', name: '常用收纳格', icon: '格', sortOrder: 1, group: '默认', trayTheme: 'neutral', subtitle: '常温存放' },
      { id: 'custom_cool', name: '冷鲜格', icon: '冷', sortOrder: 2, group: '冷鲜', trayTheme: 'cool', subtitle: '低温保鲜' },
    ],
  },
];

/**
 * 本地预览模式下每人最多可创建的空间数（0 = 不限，只算自己创建的，加入别人的不算）。
 * 云端以 spaceManager 的环境变量 FREE_SPACE_LIMIT 为准。
 */
export const FREE_SPACE_LIMIT = 0;

/**
 * 微信提醒次数最多攒多少次。每日汇总一天最多发 1 条，30 次约够一个月；
 * 云端 userCenter 的 SUBSCRIBE_QUOTA_MAX 与此保持一致。
 */
export const SUBSCRIBE_QUOTA_MAX = 30;

/** 空间名称最长字数（新建与改名共用） */
export const SPACE_NAME_MAX = 10;

/** 按模板默认名生成不与已有空间重名的名称：我的家 → 我的家2 → 我的家3 */
export function buildUniqueSpaceName(base: string, existingNames: string[]): string {
  const taken = new Set((existingNames || []).map((n) => String(n || '').trim()));
  const clean = String(base || '').trim().slice(0, SPACE_NAME_MAX) || '新空间';
  if (!taken.has(clean)) return clean;
  for (let i = 2; i < 100; i += 1) {
    const suffix = String(i);
    const candidate = clean.slice(0, SPACE_NAME_MAX - suffix.length) + suffix;
    if (!taken.has(candidate)) return candidate;
  }
  return clean;
}

export const DEFAULT_CATEGORIES: CategoryItem[] = [
  { id: 'veggie_fruit', name: '蔬菜水果', icon: '' },
  { id: 'meat_egg_dairy', name: '肉禽蛋奶', icon: '' },
  { id: 'seafood', name: '海鲜水产', icon: '' },
  { id: 'ready_meal', name: '熟食便当', icon: '' },
  { id: 'condiment', name: '粮油调味', icon: '' },
  { id: 'snack_drink', name: '零食饮料', icon: '' },
  { id: 'medicine', name: '医药保健', icon: '' },
  { id: 'skincare', name: '美妆护肤', icon: '' },
  { id: 'daily', name: '家居日用', icon: '' },
  { id: 'auto_supply', name: '车载耗材', icon: '' },
];

export const UNIT_OPTIONS: string[] = ['份', '盒', '袋', '瓶', '把', '斤', 'g', '枚', '支', '罐', '杯', '个'];

export const REMIND_DAY_OPTIONS: number[] = [0, 1, 2, 3, 5, 7, 14, 15, 30];

export const FREEZER_EXTEND_OPTIONS: number[] = [30, 60, 90];

export const QUICK_DURATION_OPTIONS: Array<{ label: string; days: number }> = [
  { label: '+2天', days: 2 },
  { label: '+3天', days: 3 },
  { label: '+1周', days: 7 },
  { label: '+1月', days: 30 },
  { label: '+3月', days: 90 },
  { label: '+1年', days: 365 },
];

export const FREEZABLE_CATEGORIES = new Set<string>([
  'veggie_fruit',
  'meat_egg_dairy',
  'seafood',
  'ready_meal',
]);

export const FRESH_FOOD_PRESETS: FreshPreset[] = [
  {
    id: 'leafy_veggie',
    name: '绿叶蔬菜',
    categoryId: 'veggie_fruit',
    defaultLocationId: 'fridge_chill',
    shelfLifeDays: 3,
    openedShelfLifeDays: null,
    remindDaysBefore: 1,
    freezerExtendDays: null,
    defaultUnit: '把',
    iconKey: 'greens',
    scenes: ['home', 'dorm'],
  },
  {
    id: 'root_veggie',
    name: '根茎蔬菜',
    categoryId: 'veggie_fruit',
    defaultLocationId: 'fridge_chill',
    shelfLifeDays: 14,
    openedShelfLifeDays: null,
    remindDaysBefore: 3,
    freezerExtendDays: null,
    defaultUnit: '斤',
    iconKey: 'root',
    scenes: ['home'],
  },
  {
    id: 'fresh_meat',
    name: '鲜猪牛羊肉',
    categoryId: 'meat_egg_dairy',
    defaultLocationId: 'fridge_chill',
    shelfLifeDays: 3,
    openedShelfLifeDays: 2,
    remindDaysBefore: 1,
    freezerExtendDays: 90,
    defaultUnit: '盒',
    iconKey: 'meat',
    scenes: ['home'],
  },
  {
    id: 'frozen_meat',
    name: '速冻水饺/肉类',
    categoryId: 'ready_meal',
    defaultLocationId: 'fridge_freeze',
    shelfLifeDays: 90,
    openedShelfLifeDays: null,
    remindDaysBefore: 7,
    freezerExtendDays: null,
    defaultUnit: '盒',
    iconKey: 'dumpling',
    scenes: ['home', 'office', 'dorm'],
  },
  {
    id: 'fresh_seafood',
    name: '鲜活鱼虾',
    categoryId: 'seafood',
    defaultLocationId: 'fridge_chill',
    shelfLifeDays: 2,
    openedShelfLifeDays: null,
    remindDaysBefore: 1,
    freezerExtendDays: 60,
    defaultUnit: '袋',
    iconKey: 'fish',
    scenes: ['home'],
  },
  {
    id: 'fresh_milk',
    name: '巴氏鲜牛奶',
    categoryId: 'meat_egg_dairy',
    defaultLocationId: 'fridge_chill',
    shelfLifeDays: 7,
    openedShelfLifeDays: 3,
    remindDaysBefore: 2,
    freezerExtendDays: null,
    defaultUnit: '盒',
    iconKey: 'milk',
    scenes: ['home', 'office', 'dorm'],
  },
  {
    id: 'uht_milk',
    name: '燕麦厚乳/常温奶',
    categoryId: 'snack_drink',
    defaultLocationId: 'pantry',
    shelfLifeDays: 180,
    openedShelfLifeDays: 3,
    remindDaysBefore: 7,
    freezerExtendDays: null,
    defaultUnit: '盒',
    iconKey: 'uht_milk',
    scenes: ['home', 'office', 'dorm'],
  },
  {
    id: 'sandwich',
    name: '三明治/便当',
    categoryId: 'ready_meal',
    defaultLocationId: 'office_chill',
    shelfLifeDays: 2,
    openedShelfLifeDays: 1,
    remindDaysBefore: 1,
    freezerExtendDays: null,
    defaultUnit: '份',
    iconKey: 'sandwich',
    scenes: ['office', 'dorm'],
  },
  {
    id: 'iced_coffee',
    name: '冰美式冷萃液',
    categoryId: 'snack_drink',
    defaultLocationId: 'office_chill',
    shelfLifeDays: 14,
    openedShelfLifeDays: 5,
    remindDaysBefore: 2,
    freezerExtendDays: null,
    defaultUnit: '瓶',
    iconKey: 'coffee',
    scenes: ['office', 'home', 'dorm'],
  },
  {
    id: 'yogurt',
    name: '冷藏酸奶',
    categoryId: 'meat_egg_dairy',
    defaultLocationId: 'office_chill',
    shelfLifeDays: 14,
    openedShelfLifeDays: 1,
    remindDaysBefore: 2,
    freezerExtendDays: null,
    defaultUnit: '杯',
    iconKey: 'yogurt',
    scenes: ['office', 'home', 'dorm'],
  },
  {
    id: 'eggs',
    name: '鲜鸡蛋',
    categoryId: 'meat_egg_dairy',
    defaultLocationId: 'fridge_chill',
    shelfLifeDays: 30,
    openedShelfLifeDays: null,
    remindDaysBefore: 5,
    freezerExtendDays: null,
    defaultUnit: '枚',
    iconKey: 'eggs',
    scenes: ['home'],
  },
  {
    id: 'tofu',
    name: '豆腐豆制品',
    categoryId: 'veggie_fruit',
    defaultLocationId: 'fridge_chill',
    shelfLifeDays: 3,
    openedShelfLifeDays: 1,
    remindDaysBefore: 1,
    freezerExtendDays: 30,
    defaultUnit: '盒',
    iconKey: 'tofu',
    scenes: ['home'],
  },
  {
    id: 'sauce',
    name: '调味酱料',
    categoryId: 'condiment',
    defaultLocationId: 'pantry',
    shelfLifeDays: 365,
    openedShelfLifeDays: 90,
    remindDaysBefore: 14,
    freezerExtendDays: null,
    defaultUnit: '瓶',
    iconKey: 'sauce',
    scenes: ['home', 'dorm'],
  },
  {
    id: 'eye_drops',
    name: '眼药水/常备药',
    categoryId: 'medicine',
    defaultLocationId: 'medicine_box',
    shelfLifeDays: 730,
    openedShelfLifeDays: 30,
    remindDaysBefore: 7,
    freezerExtendDays: null,
    defaultUnit: '支',
    iconKey: 'drops',
    scenes: ['home', 'office', 'dorm', 'car'],
  },
  {
    id: 'skincare',
    name: '防晒/精华面霜',
    categoryId: 'skincare',
    defaultLocationId: 'vanity',
    shelfLifeDays: 1095,
    openedShelfLifeDays: 180,
    remindDaysBefore: 15,
    freezerExtendDays: null,
    defaultUnit: '支',
    iconKey: 'skincare',
    scenes: ['home', 'office', 'dorm'],
  },
  {
    id: 'water_filter',
    name: '滤芯/牙刷头',
    categoryId: 'daily',
    defaultLocationId: 'pantry',
    shelfLifeDays: 90,
    openedShelfLifeDays: 90,
    remindDaysBefore: 7,
    freezerExtendDays: null,
    defaultUnit: '个',
    iconKey: 'filter',
    scenes: ['home', 'dorm', 'office'],
  },
  {
    id: 'car_fluid',
    name: '玻璃水/车载矿泉水',
    categoryId: 'auto_supply',
    defaultLocationId: 'car_trunk',
    shelfLifeDays: 365,
    openedShelfLifeDays: null,
    remindDaysBefore: 15,
    freezerExtendDays: null,
    defaultUnit: '瓶',
    iconKey: 'fluid',
    scenes: ['car'],
  },
  {
    id: 'fruit',
    name: '新鲜水果',
    categoryId: 'veggie_fruit',
    defaultLocationId: 'fridge_chill',
    shelfLifeDays: 5,
    openedShelfLifeDays: 1,
    remindDaysBefore: 1,
    freezerExtendDays: null,
    defaultUnit: '个',
    iconKey: 'fruit',
    scenes: ['home', 'office', 'dorm'],
  },
  {
    id: 'bread',
    name: '面包吐司',
    categoryId: 'ready_meal',
    defaultLocationId: 'pantry',
    shelfLifeDays: 3,
    openedShelfLifeDays: 2,
    remindDaysBefore: 1,
    freezerExtendDays: 30,
    defaultUnit: '袋',
    iconKey: 'bread',
    scenes: ['home', 'office', 'dorm'],
  },
  {
    id: 'bottled_drink',
    name: '饮料果汁',
    categoryId: 'snack_drink',
    defaultLocationId: 'pantry',
    shelfLifeDays: 180,
    openedShelfLifeDays: 2,
    remindDaysBefore: 7,
    freezerExtendDays: null,
    defaultUnit: '瓶',
    iconKey: 'drink',
    scenes: ['home', 'office', 'dorm', 'car'],
  },
  {
    id: 'supplement',
    name: '维生素/保健品',
    categoryId: 'medicine',
    defaultLocationId: 'medicine_box',
    shelfLifeDays: 730,
    openedShelfLifeDays: 180,
    remindDaysBefore: 15,
    freezerExtendDays: null,
    defaultUnit: '瓶',
    iconKey: 'vitamin',
    scenes: ['home', 'office'],
  },
  {
    id: 'grain',
    name: '米面杂粮',
    categoryId: 'condiment',
    defaultLocationId: 'pantry',
    shelfLifeDays: 365,
    openedShelfLifeDays: 90,
    remindDaysBefore: 15,
    freezerExtendDays: null,
    defaultUnit: '袋',
    iconKey: 'grain',
    scenes: ['home', 'dorm'],
  },
];

export function getLocationName(locationId: string, locations = DEFAULT_LOCATIONS): string {
  const found = locations.find((item) => item.id === locationId);
  return found ? found.name : '其他位置';
}

export function getCategoryName(categoryId: string): string {
  const found = DEFAULT_CATEGORIES.find((item) => item.id === categoryId);
  return found ? found.name : '其他物品';
}

export function getSpaceTemplate(templateId?: SpaceTemplateId): SpaceTemplate {
  return SPACE_TEMPLATES.find((t) => t.id === templateId) || SPACE_TEMPLATES[0];
}

export function getSpaceTypeLabel(spaceType?: SpaceType): string {
  if (spaceType === 'shared') return '合租/同事';
  if (spaceType === 'personal') return '个人空间';
  return '家庭共享';
}

export function inferTrayTheme(loc: Pick<StorageLocation, 'id' | 'trayTheme'>): TrayTheme {
  if (loc.trayTheme) return loc.trayTheme;
  if (loc.id.includes('freeze')) return 'freeze';
  if (loc.id.includes('chill') || loc.id.includes('cool')) return 'cool';
  if (loc.id.includes('pantry') || loc.id.includes('desk')) return 'warm';
  if (loc.id.includes('medicine') || loc.id.includes('vanity') || loc.id.includes('bath')) return 'clean';
  return 'neutral';
}

export function findFreezerLocation(locations: StorageLocation[]): StorageLocation | undefined {
  return locations.find(
    (loc) => loc.id === 'fridge_freeze' || loc.trayTheme === 'freeze' || loc.name.includes('冷冻') || loc.name.includes('冰格')
  );
}

export function getRecommendedFreezerExtendDays(item: {
  name?: string;
  categoryId?: string;
}): number {
  const matched = findPresetByName(item.name || '');
  if (matched && typeof matched.freezerExtendDays === 'number' && matched.freezerExtendDays > 0) {
    return matched.freezerExtendDays;
  }
  const fallbackByCategory: Record<string, number> = {
    meat_egg_dairy: 90,
    seafood: 60,
    veggie_fruit: 30,
    ready_meal: 60,
  };
  return fallbackByCategory[item.categoryId || ''] || 60;
}

export function resolveRemindOptionIndex(days: number): number {
  const target = Number.isFinite(Number(days)) ? Number(days) : 1;
  const exactIdx = REMIND_DAY_OPTIONS.indexOf(target);
  if (exactIdx >= 0) return exactIdx;

  let bestIdx = 0;
  let minDiff = Math.abs(REMIND_DAY_OPTIONS[0] - target);
  for (let i = 1; i < REMIND_DAY_OPTIONS.length; i += 1) {
    const diff = Math.abs(REMIND_DAY_OPTIONS[i] - target);
    if (diff < minDiff) {
      minDiff = diff;
      bestIdx = i;
    }
  }
  return bestIdx;
}

const OPENED_DAYS_BY_CATEGORY: Record<string, number> = {
  condiment: 90,
  medicine: 30,
  skincare: 180,
  daily: 90,
  auto_supply: 180,
  snack_drink: 3,
  meat_egg_dairy: 3,
  ready_meal: 1,
  veggie_fruit: 2,
  seafood: 1,
};

/** 推导物品建议开封后有效天数 */
export function resolveOpenedDays(item: {
  name?: string;
  categoryId?: string;
  openedShelfLifeDays?: number | null;
}): number {
  if (typeof item.openedShelfLifeDays === 'number' && item.openedShelfLifeDays > 0) {
    return item.openedShelfLifeDays;
  }
  const matched = findPresetByName(item.name || '');
  if (matched && typeof matched.openedShelfLifeDays === 'number' && matched.openedShelfLifeDays > 0) {
    return matched.openedShelfLifeDays;
  }
  return OPENED_DAYS_BY_CATEGORY[item.categoryId || ''] || 7;
}

/** 根据物品预设与当前空间的收纳格列表解析目标收纳格 ID */
export function resolvePresetLocationId(
  preset: FreshPreset,
  locations: StorageLocation[]
): string {
  if (!Array.isArray(locations) || locations.length === 0) {
    return preset.defaultLocationId;
  }
  if (locations.some((l) => l.id === preset.defaultLocationId)) {
    return preset.defaultLocationId;
  }
  const def = preset.defaultLocationId || '';
  if (def.includes('freeze')) {
    const freezer = findFreezerLocation(locations);
    if (freezer) return freezer.id;
  }
  if (def.includes('chill')) {
    const cool = locations.find((l) => l.trayTheme === 'cool');
    if (cool) return cool.id;
  }
  if (def.includes('pantry') || def.includes('desk')) {
    const warm = locations.find((l) => l.trayTheme === 'warm');
    if (warm) return warm.id;
  }
  if (def === 'medicine_box' || def === 'vanity' || def.includes('bath')) {
    const clean = locations.find((l) => l.trayTheme === 'clean');
    if (clean) return clean.id;
  }
  return locations[0].id;
}

export function canItemTransferToFreezer(
  item: { name?: string; categoryId?: string; locationId?: string; status?: string },
  locations: StorageLocation[]
): boolean {
  if (item.status && item.status !== 'active') return false;
  if (!FREEZABLE_CATEGORIES.has(item.categoryId || '')) return false;
  const matched = findPresetByName(item.name || '');
  if (matched && matched.freezerExtendDays === null) return false;
  const freezer = findFreezerLocation(locations);
  if (!freezer) return false;
  const currentLoc = locations.find((l) => l.id === item.locationId);
  if (item.locationId === freezer.id || currentLoc?.trayTheme === 'freeze') return false;
  return true;
}

/** 旧版本按分类兜底时写进 iconKey 的值：这些不是用户选的，按新规则重新匹配 */
const LEGACY_CATEGORY_ICON: Record<string, string> = {
  veggie_fruit: 'greens',
  meat_egg_dairy: 'milk',
  seafood: 'shrimp',
  ready_meal: 'sandwich',
  condiment: 'sauce',
  snack_drink: 'snack',
  medicine: 'medicine',
  skincare: 'skincare',
  daily: 'daily',
  auto_supply: 'car',
};

export function resolveItemIconKey(input: {
  iconKey?: string;
  iconPicked?: boolean;
  name?: string;
  categoryId?: string;
}): string {
  // 顺序：手动选的图标 → 名称关键词 → 保质期预设 → 旧数据里存的图标 → 分类专属兜底 → 通用「其他」
  if (input.iconPicked && isKnownItemIcon(input.iconKey)) return String(input.iconKey);
  const byName = matchIconByName(input.name || '');
  if (byName) return byName;
  const matched = findPresetByName(input.name || '');
  if (matched && isKnownItemIcon(matched.iconKey)) return matched.iconKey;
  const cat = input.categoryId || '';
  if (isKnownItemIcon(input.iconKey) && input.iconKey !== LEGACY_CATEGORY_ICON[cat]) return String(input.iconKey);
  return CATEGORY_FALLBACK_ICON[cat] || DEFAULT_ITEM_ICON;
}

export function resolveItemIconPath(input: {
  iconKey?: string;
  iconPicked?: boolean;
  name?: string;
  categoryId?: string;
}): string {
  return getItemIconPath(resolveItemIconKey(input));
}

/** 收纳区视觉色调（仅用于界面配色与图标，不影响收纳逻辑） */
export type ZoneTone = 'cool' | 'freeze' | 'warm' | 'mint' | 'blush' | 'neutral';

export function inferZoneTone(loc: { id: string; name?: string; trayTheme?: TrayTheme }): ZoneTone {
  const id = loc.id || '';
  const name = loc.name || '';
  if (/vanity|bath|care/.test(id) || /化妆|洗漱|洗护|护理|梳妆/.test(name)) return 'blush';
  const theme = inferTrayTheme(loc);
  if (theme === 'clean') return 'mint';
  if (theme === 'cool' || theme === 'freeze' || theme === 'warm' || theme === 'neutral') return theme;
  return 'neutral';
}

export function getZoneIconPath(tone: ZoneTone, loc?: { iconKey?: string; name?: string }): string {
  return getZoneIconFile(resolveZoneIconKey(loc || {}, tone), tone);
}

/** 本来就冻着放的，或有冷冻保存天数的预设 */
export function isFreezablePreset(preset: FreshPreset): boolean {
  return (
    preset.defaultLocationId === 'fridge_freeze' ||
    (typeof preset.freezerExtendDays === 'number' && preset.freezerExtendDays > 0)
  );
}

/** 放进冷冻格时用的预设：保质期换成冷冻保存天数，提前 7 天提醒，目标位置就是这个冷冻格 */
export function adaptPresetForFreezer(preset: FreshPreset, freezerLocationId: string): FreshPreset {
  if (preset.defaultLocationId === 'fridge_freeze') {
    return { ...preset, defaultLocationId: freezerLocationId };
  }
  const days = typeof preset.freezerExtendDays === 'number' && preset.freezerExtendDays > 0 ? preset.freezerExtendDays : preset.shelfLifeDays;
  return {
    ...preset,
    defaultLocationId: freezerLocationId,
    shelfLifeDays: days,
    remindDaysBefore: Math.max(preset.remindDaysBefore, 7),
  };
}

export function getPresetsForTray(
  location?: StorageLocation,
  templateId?: SpaceTemplateId
): FreshPreset[] {
  const theme = location ? inferTrayTheme(location) : 'neutral';
  if (theme === 'freeze' && location) {
    // 冷冻格只推荐能冻的东西，保质期按冷冻算（巴氏奶、燕麦奶这类不该出现在这里）
    return FRESH_FOOD_PRESETS.filter(isFreezablePreset)
      .map((preset) => adaptPresetForFreezer(preset, location.id))
      .sort((a, b) => Number(b.scenes?.includes(templateId || 'home')) - Number(a.scenes?.includes(templateId || 'home')))
      .slice(0, 8);
  }
  const scored = FRESH_FOOD_PRESETS.map((preset) => {
    let score = 0;
    if (location && preset.defaultLocationId === location.id) score += 4;
    if (templateId && preset.scenes?.includes(templateId)) score += 3;
    if (theme === 'freeze' && preset.defaultLocationId === 'fridge_freeze') score += 4;
    if (theme === 'cool' && (preset.categoryId === 'veggie_fruit' || preset.categoryId === 'meat_egg_dairy' || preset.categoryId === 'ready_meal')) score += 2;
    if (theme === 'warm' && (preset.categoryId === 'condiment' || preset.categoryId === 'snack_drink')) score += 2;
    if (theme === 'clean' && (preset.categoryId === 'medicine' || preset.categoryId === 'skincare' || preset.categoryId === 'daily')) score += 3;
    if (templateId === 'car' && preset.categoryId === 'auto_supply') score += 5;
    return { preset, score };
  });
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, 8).map((s) => s.preset);
}

/** 按物品名称模糊匹配内置保质期速查预设 */
export function findPresetByName(name: string): FreshPreset | undefined {
  const normalized = String(name || '').trim().toLowerCase();
  if (!normalized) return undefined;

  const exact = FRESH_FOOD_PRESETS.find((p) => p.name.toLowerCase() === normalized);
  if (exact) return exact;

  const keywordMap: Array<{ keywords: string[]; presetId: string }> = [
    { keywords: ['青菜', '菠菜', '生菜', '白菜', '油麦', '韭菜', '芹菜', '绿叶'], presetId: 'leafy_veggie' },
    { keywords: ['土豆', '萝卜', '洋葱', '红薯', '山药', '南瓜', '番茄', '西红柿'], presetId: 'root_veggie' },
    { keywords: ['猪', '牛', '羊', '排骨', '里脊', '五花', '鸡胸', '鸡腿', '鲜肉'], presetId: 'fresh_meat' },
    { keywords: ['冻肉', '水饺', '汤圆', '肥牛', '丸子', '鸡胸丸'], presetId: 'frozen_meat' },
    { keywords: ['鱼', '虾', '蟹', '贝', '海鲜', '三文鱼'], presetId: 'fresh_seafood' },
    { keywords: ['巴氏', '鲜奶', '鲜牛奶'], presetId: 'fresh_milk' },
    { keywords: ['纯牛奶', '常温奶', '燕麦', '厚乳'], presetId: 'uht_milk' },
    { keywords: ['三明治', '便当', '饭团', '盒饭', '沙拉'], presetId: 'sandwich' },
    { keywords: ['咖啡', '美式', '冷萃', '拿铁'], presetId: 'iced_coffee' },
    { keywords: ['酸奶', '优酪乳', '养乐多'], presetId: 'yogurt' },
    { keywords: ['鸡蛋', '鸭蛋', '鹌鹑蛋'], presetId: 'eggs' },
    { keywords: ['豆腐', '豆干', '豆浆', '千张'], presetId: 'tofu' },
    { keywords: ['酱油', '生抽', '老抽', '蚝油', '醋', '料酒', '豆瓣酱', '调味'], presetId: 'sauce' },
    { keywords: ['眼药水', '滴眼液', '布洛芬', '感冒', '药', '创可贴'], presetId: 'eye_drops' },
    { keywords: ['面霜', '精华', '乳液', '防晒', '水乳', '面膜', '护肤'], presetId: 'skincare' },
    { keywords: ['滤芯', '刷头', '湿巾', '隐形眼镜'], presetId: 'water_filter' },
    { keywords: ['玻璃水', '车载', '矿泉水', '防冻液'], presetId: 'car_fluid' },
    { keywords: ['水果', '苹果', '香蕉', '草莓', '葡萄', '橙子', '橘子', '柚子', '芒果', '西瓜', '蓝莓', '车厘子', '樱桃', '猕猴桃', '桃子', '梨'], presetId: 'fruit' },
    { keywords: ['面包', '吐司', '蛋糕', '贝果', '馒头', '花卷'], presetId: 'bread' },
    { keywords: ['果汁', '可乐', '汽水', '饮料', '啤酒', '茶饮', '苏打水'], presetId: 'bottled_drink' },
    { keywords: ['维生素', '鱼油', '钙片', '益生菌', '保健品', '蛋白粉'], presetId: 'supplement' },
    { keywords: ['大米', '面条', '挂面', '面粉', '杂粮', '方便面'], presetId: 'grain' },
  ];

  for (const entry of keywordMap) {
    if (entry.keywords.some((kw) => normalized.includes(kw))) {
      return FRESH_FOOD_PRESETS.find((p) => p.id === entry.presetId);
    }
  }
  return undefined;
}

/** 没有预设时按分类给的默认值：保质期、存放位置、单位 */
const CATEGORY_GUESS: Record<string, { days: number; loc: string; unit: string }> = {
  veggie_fruit: { days: 5, loc: 'fridge_chill', unit: '份' },
  meat_egg_dairy: { days: 5, loc: 'fridge_chill', unit: '份' },
  seafood: { days: 2, loc: 'fridge_chill', unit: '份' },
  ready_meal: { days: 3, loc: 'fridge_chill', unit: '份' },
  condiment: { days: 180, loc: 'pantry', unit: '瓶' },
  snack_drink: { days: 90, loc: 'pantry', unit: '份' },
  medicine: { days: 365, loc: 'medicine_box', unit: '盒' },
  skincare: { days: 365, loc: 'vanity', unit: '支' },
  daily: { days: 365, loc: 'pantry', unit: '个' },
  auto_supply: { days: 365, loc: 'pantry', unit: '个' },
};

/**
 * 按名称猜一个「预设」：先查保质期词典，查不到就用名称关键词推分类，再按分类给默认保质期和位置。
 * 一句话速录、拍照识别都靠它补全字段。
 */
export function guessPresetByName(name: string): FreshPreset {
  const clean = String(name || '').trim();
  const matched = findPresetByName(clean);
  if (matched) return { ...matched, name: clean };
  const categoryId = inferCategoryByName(clean) || 'daily';
  const g = CATEGORY_GUESS[categoryId] || CATEGORY_GUESS.daily;
  return {
    id: `guess_${clean}`,
    name: clean,
    categoryId,
    defaultLocationId: g.loc,
    shelfLifeDays: g.days,
    openedShelfLifeDays: null,
    remindDaysBefore: g.days <= 7 ? 1 : g.days <= 60 ? 3 : 7,
    freezerExtendDays: null,
    defaultUnit: g.unit,
    iconKey: resolveItemIconKey({ name: clean, categoryId }),
  };
}
