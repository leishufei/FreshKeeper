import { InventoryItem } from '../models/types';

/**
 * 跨页面撤销：在详情页「已用完 / 丢弃」后返回首页，首页仍能弹出撤销条。
 * 小程序模块是单例，用模块变量即可在页面间传递，不必写入 globalData 类型。
 */
export interface PendingUndo {
  item: InventoryItem;
  text: string;
  canAddShop: boolean;
  createdAt: number;
}

/** 超过这个时长才回到首页，就不再弹撤销条，避免出现「过期」的撤销提示 */
const PENDING_UNDO_TTL_MS = 15000;

let pending: PendingUndo | null = null;

export function setPendingUndo(item: InventoryItem, text: string, canAddShop: boolean): void {
  pending = { item, text, canAddShop, createdAt: Date.now() };
}

export function takePendingUndo(): PendingUndo | null {
  const current = pending;
  pending = null;
  if (!current) return null;
  if (Date.now() - current.createdAt > PENDING_UNDO_TTL_MS) return null;
  return current;
}

/** 撤销条 / toast 里的物品名：超过 8 个字截断，避免把「撤销」按钮挤出去 */
export function shortName(name: string, max = 8): string {
  const chars = Array.from(String(name || ''));
  return chars.length > max ? `${chars.slice(0, max).join('')}…` : chars.join('');
}

/** 撤销条显示时长：8 秒，手指按住时暂停 */
export const UNDO_DURATION_MS = 8000;
