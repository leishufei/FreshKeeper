import { ExpiryHealthStatus } from '../models/types';

const MS_PER_DAY = 24 * 60 * 60 * 1000;

function pad2(n: number): string {
  return n < 10 ? `0${n}` : `${n}`;
}

function parseYMDParts(ymd: string): [number, number, number] | null {
  const match = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(String(ymd || '').trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (Number.isNaN(year) || Number.isNaN(month) || Number.isNaN(day)) return null;
  return [year, month, day];
}

/** 将 Date 格式化为 YYYY-MM-DD */
export function formatDateYMD(date: Date = new Date()): string {
  const y = date.getFullYear();
  const m = pad2(date.getMonth() + 1);
  const d = pad2(date.getDate());
  return `${y}-${m}-${d}`;
}

/** 获取当前年月 YYYY-MM */
export function getCurrentYearMonth(date: Date = new Date()): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}`;
}

/** 解析 YYYY-MM-DD 为本地当天 00:00:00 毫秒时间戳 */
export function parseYMDToTimestamp(ymd: string): number {
  const parts = parseYMDParts(ymd);
  if (!parts) {
    return Date.now();
  }
  const [year, month, day] = parts;
  return new Date(year, month - 1, day, 0, 0, 0, 0).getTime();
}

/** 在 YYYY-MM-DD 基础上加减指定天数（使用本地日历构造，规避夏令时偏移） */
export function addDaysToYMD(ymd: string, days: number): string {
  const parts = parseYMDParts(ymd);
  if (!parts) {
    const now = new Date();
    return formatDateYMD(new Date(now.getFullYear(), now.getMonth(), now.getDate() + days));
  }
  const [year, month, day] = parts;
  return formatDateYMD(new Date(year, month - 1, day + days));
}

/** 计算两个 YYYY-MM-DD 日期之间的精确日历天数差 (endYMD - startYMD) */
export function daysBetweenYMD(startYMD: string, endYMD: string): number {
  const startParts = parseYMDParts(startYMD);
  const endParts = parseYMDParts(endYMD);
  if (!startParts || !endParts) return 0;
  const startUtc = Date.UTC(startParts[0], startParts[1] - 1, startParts[2]);
  const endUtc = Date.UTC(endParts[0], endParts[1] - 1, endParts[2]);
  return Math.round((endUtc - startUtc) / MS_PER_DAY);
}

/**
 * 计算实际有效到期日：
 * 若未开封，返回原始 expireDate；
 * 若已开封且存在开封日期和开封后有效天数，取 min(expireDate, openedDate + openedShelfLifeDays)
 */
export function computeEffectiveExpireDate(input: {
  expireDate: string;
  isOpened?: boolean;
  openedDate?: string | null;
  openedShelfLifeDays?: number | null;
}): string {
  const { expireDate, isOpened, openedDate, openedShelfLifeDays } = input;
  if (!isOpened || !openedDate || !openedShelfLifeDays || openedShelfLifeDays <= 0) {
    return expireDate;
  }
  const openedExpire = addDaysToYMD(openedDate, openedShelfLifeDays);
  return openedExpire < expireDate ? openedExpire : expireDate;
}

/** 计算距实际到期日剩余天数（负数代表已过期天数，0 代表今日到期） */
export function getRemainingDays(
  effectiveExpireDate: string,
  todayYMD: string = formatDateYMD()
): number {
  return daysBetweenYMD(todayYMD, effectiveExpireDate);
}

/** 根据剩余天数与提前提醒天数判定红黄绿健康状态 */
export function getExpiryHealthStatus(
  remainingDays: number,
  remindDaysBefore: number
): ExpiryHealthStatus {
  if (remainingDays < 0) {
    return 'expired';
  }
  if (remainingDays <= remindDaysBefore) {
    return 'expiring';
  }
  return 'fresh';
}

/** 计算开始进入每日微信提醒池的起始时间戳 (00:00:00) */
export function computeNextRemindTimestamp(
  effectiveExpireDate: string,
  remindDaysBefore: number
): number {
  const safeDays = Math.max(0, remindDaysBefore);
  const remindStartYMD = addDaysToYMD(effectiveExpireDate, -safeDays);
  return parseYMDToTimestamp(remindStartYMD);
}

/** 计算保质期剩余进度百分比 (0..100)，用于物品卡片生命条可视化 */
export function computeShelfLifeProgress(
  purchaseDate: string,
  effectiveExpireDate: string,
  todayYMD: string = formatDateYMD()
): number {
  const remaining = daysBetweenYMD(todayYMD, effectiveExpireDate);
  if (remaining <= 0) {
    return 0;
  }
  const totalSpan = Math.max(1, daysBetweenYMD(purchaseDate, effectiveExpireDate));
  const ratio = Math.round((remaining / totalSpan) * 100);
  return Math.max(4, Math.min(100, ratio));
}

/** 微信订阅消息 thing* 字段严格限制 <= 20 字符，超长安全截断 */
export function truncateThingText(text: string, maxLen = 20): string {
  const normalized = (text || '').trim();
  if (normalized.length <= maxLen) {
    return normalized;
  }
  if (maxLen <= 1) {
    return normalized.slice(0, maxLen);
  }
  return `${normalized.slice(0, maxLen - 1)}…`;
}

/** 贴纸/网格卡短剩余天数文案 */
export function formatRemainingShort(days: number): string {
  if (days < 0) return `过期${Math.abs(days)}天`;
  if (days === 0) return '今天';
  if (days > 365) return `${Math.floor(days / 365)}年+`;
  if (days > 60) return `${Math.floor(days / 30)}个月`;
  return `${days}天`;
}

/** 详情/徽章长剩余天数文案与健康状态 */
export function formatRemainingLong(
  days: number,
  remindDaysBefore: number
): { status: ExpiryHealthStatus; label: string } {
  const status = getExpiryHealthStatus(days, remindDaysBefore);
  let label = `剩 ${days} 天`;
  if (days < 0) {
    label = `已过期 ${Math.abs(days)} 天`;
  } else if (days === 0) {
    label = '今天到期';
  } else if (days > 365) {
    label = `剩 ${Math.floor(days / 365)} 年+`;
  } else if (days > 60) {
    label = `剩 ${Math.floor(days / 30)} 个月`;
  }
  return { status, label };
}
