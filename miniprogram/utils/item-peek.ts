import { InventoryItem, StorageLocation } from '../models/types';

/**
 * 列表页点进详情时，把手上已有的物品数据带过去，详情页先直接显示，再后台刷新。
 * 只保留一份、只能取一次，取的时候核对 id。
 */
export interface ItemPeek {
  item: InventoryItem;
  locations: StorageLocation[];
  spaceType?: string;
}

let peek: ItemPeek | null = null;

export function setItemPeek(next: ItemPeek): void {
  peek = next;
}

export function takeItemPeek(itemId: string): ItemPeek | null {
  const p = peek;
  peek = null;
  if (!p || !itemId || p.item._id !== itemId) return null;
  return p;
}
