export type ExpiryHealthStatus = 'expired' | 'expiring' | 'fresh';

export type ItemStatus = 'active' | 'consumed' | 'discarded';

export type TrayTheme = 'cool' | 'freeze' | 'warm' | 'clean' | 'neutral';

export type SpaceType = 'family' | 'shared' | 'personal';

export type SpaceTemplateId = 'home' | 'office' | 'dorm' | 'car' | 'custom';

export type ItemOwnership = 'personal' | 'public';

export interface StorageLocation {
  id: string;
  name: string;
  icon: string;
  sortOrder: number;
  group?: string;
  trayTheme?: TrayTheme;
  subtitle?: string;
  /** 收纳区图标（constants/icons.ts 的 ZONE_ICONS），不填则按名称/色调推断 */
  iconKey?: string;
}

export interface CategoryItem {
  id: string;
  name: string;
  icon: string;
}

export interface FreshPreset {
  id: string;
  name: string;
  categoryId: string;
  defaultLocationId: string;
  shelfLifeDays: number;
  openedShelfLifeDays: number | null;
  remindDaysBefore: number;
  freezerExtendDays: number | null;
  defaultUnit: string;
  iconKey: string;
  scenes?: SpaceTemplateId[];
}

export interface SpaceTemplate {
  id: SpaceTemplateId;
  name: string;
  /** 选模板时自动填入的空间名（≤10 字） */
  defaultName: string;
  desc: string;
  defaultSpaceType: SpaceType;
  locations: StorageLocation[];
}

export interface InventoryItem {
  _id?: string;
  spaceId: string;
  spaceName?: string;
  name: string;
  categoryId: string;
  locationId: string;
  quantity: number;
  unit: string;
  purchaseDate: string;
  shelfLifeDays: number;
  expireDate: string;
  isOpened: boolean;
  openedDate: string | null;
  openedShelfLifeDays: number | null;
  effectiveExpireDate: string;
  effectiveExpireTimestamp: number;
  remindDaysBefore: number;
  nextRemindTimestamp: number;
  status: ItemStatus;
  barcode: string | null;
  imageFileId: string | null;
  iconKey?: string;
  /** 图标是用户在图标库里手动选的（否则按名称自动匹配） */
  iconPicked?: boolean;
  /** 购入价格（元，可选），用于统计「少浪费了多少钱」 */
  price?: number | null;
  /** 常备品：用完或数量降到 restockAt 以下时自动加入待购 */
  isStaple?: boolean;
  restockAt?: number | null;
  ownership?: ItemOwnership;
  ownerOpenid?: string;
  ownerName?: string;
  notes: string;
  resolvedAt?: number | null;
  createdBy?: string;
  createdAt?: number;
  updatedAt?: number;
}

export interface RemindConfig {
  enabled: boolean;
  remindHour: number;
  webhookUrl?: string;
  mutedSpaceIds?: string[];
}

export interface UserProfile {
  _id?: string;
  openid: string;
  nickName: string;
  avatarUrl: string;
  currentSpaceId: string;
  subscribeQuota: number;
  remindConfig: RemindConfig;
  lastNotifiedDate: string;
  createdAt: number;
  updatedAt: number;
}

export interface FamilySpace {
  _id?: string;
  name: string;
  ownerOpenid: string;
  memberOpenids: string[];
  inviteCode: string;
  spaceType?: SpaceType;
  templateId?: SpaceTemplateId;
  locations: StorageLocation[];
  createdAt: number;
}

export interface SpaceSummaryItem {
  spaceId?: string;
  space: FamilySpace;
  itemCount: number;
  urgentCount: number;
}

export interface ShoppingItem {
  _id?: string;
  spaceId: string;
  spaceName?: string;
  name: string;
  categoryId: string;
  defaultLocationId: string;
  quantity: number;
  unit: string;
  shelfLifeDays?: number | null;
  checked: boolean;
  sourceItemId: string | null;
  /** 由常备品自动加入 */
  autoAdded?: boolean;
  createdAt: number;
}

export interface DashboardSummary {
  expiredCount: number;
  expiringCount: number;
  freshCount: number;
  urgentItems: InventoryItem[];
  freshItems: InventoryItem[];
  allActiveItems?: InventoryItem[];
}

export interface CategoryWasteStat {
  categoryId: string;
  consumedCount: number;
  discardedCount: number;
}

export interface MonthlyTrendPoint {
  yearMonth: string;
  label: string;
  consumedCount: number;
  discardedCount: number;
  timelyRate: number | null;
}

export interface MonthlyStats {
  yearMonth: string;
  consumedCount: number;
  discardedCount: number;
  activeCount: number;
  timelyRate: number | null;
  /** 有价格的物品：本月及时用完 / 浪费掉的金额（元） */
  consumedValue?: number;
  discardedValue?: number;
  trend?: MonthlyTrendPoint[];
  wasteByCategory?: CategoryWasteStat[];
  /** 最早有归档记录的月份（YYYY-MM），趋势图从这里开始画 */
  firstDataYearMonth?: string | null;
}

export interface SpaceMemberInfo {
  openid: string;
  nickName: string;
  avatarUrl?: string;
  role: 'owner' | 'member';
}

export interface NotificationLog {
  _id?: string;
  openid: string;
  spaceId: string;
  channel?: 'wechat' | 'webhook';
  itemIds: string[];
  summaryText: string;
  status: 'success' | 'failed';
  errCode: number | null;
  errMsg: string | null;
  sentAt: number;
}

export interface LocalExportPayload {
  version: number;
  exportedAt: number;
  spaces: FamilySpace[];
  items: InventoryItem[];
  shoppingList: ShoppingItem[];
}

export interface BarcodeProduct {
  barcode: string;
  name: string;
  categoryId: string;
  defaultLocationId: string;
  defaultShelfLifeDays?: number | null;
  spec?: string;
  source?: string;
}

export interface CloudResult<T> {
  code: number;
  message: string;
  data: T;
}
