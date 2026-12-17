import {
  DashboardSummary,
  InventoryItem,
  ItemStatus,
  LocalExportPayload,
  MonthlyStats,
  ShoppingItem,
} from '../models/types';
import { callCloud, isCloudReady } from './cloud';
import { localDb } from './local-db';
import { callMutation } from './profile-cache';

export async function getDashboardSummary(
  spaceId: string,
  onlyMine = false
): Promise<DashboardSummary> {
  if (!isCloudReady()) {
    return localDb.getDashboardSummary(spaceId, onlyMine);
  }
  return callCloud<DashboardSummary>('itemManager', 'getDashboardSummary', { spaceId, onlyMine });
}

export async function listItems(params: {
  spaceId: string;
  locationId?: string;
  categoryId?: string;
  status?: ItemStatus;
  keyword?: string;
  onlyMine?: boolean;
}): Promise<{ items: InventoryItem[] }> {
  if (!isCloudReady()) {
    return localDb.listItems(params);
  }
  return callCloud<{ items: InventoryItem[] }>('itemManager', 'listItems', params);
}

export async function getItemDetail(itemId: string): Promise<{ item: InventoryItem }> {
  if (!isCloudReady()) {
    return localDb.getItemDetail(itemId);
  }
  return callCloud<{ item: InventoryItem }>('itemManager', 'getItemDetail', { itemId });
}

export async function createItem(item: Omit<InventoryItem, '_id'>): Promise<{ item: InventoryItem }> {
  if (!isCloudReady()) {
    return localDb.createItem(item);
  }
  return callCloud<{ item: InventoryItem }>(
    'itemManager',
    'createItem',
    item as unknown as Record<string, unknown>
  );
}

export async function batchCreateItems(
  spaceId: string,
  items: Array<Omit<InventoryItem, '_id'>>
): Promise<{ items: InventoryItem[] }> {
  if (!isCloudReady()) {
    return localDb.batchCreateItems(items);
  }
  return callCloud<{ items: InventoryItem[] }>('itemManager', 'batchCreateItems', {
    spaceId,
    items,
  });
}

export async function updateItem(
  itemId: string,
  patch: Partial<InventoryItem>
): Promise<{ item: InventoryItem }> {
  if (!isCloudReady()) {
    return localDb.updateItem(itemId, patch);
  }
  return callCloud<{ item: InventoryItem }>('itemManager', 'updateItem', { itemId, patch });
}

export async function moveItemLocation(
  itemId: string,
  locationId: string
): Promise<{ item: InventoryItem }> {
  if (!isCloudReady()) {
    return localDb.moveItemLocation(itemId, locationId);
  }
  return callCloud<{ item: InventoryItem }>('itemManager', 'moveItemLocation', {
    itemId,
    locationId,
  });
}

export async function deleteItem(itemId: string): Promise<{ deleted: boolean }> {
  if (!isCloudReady()) {
    return localDb.deleteItem(itemId);
  }
  return callCloud<{ deleted: boolean }>('itemManager', 'deleteItem', { itemId });
}

export async function updateItemStatus(params: {
  itemId: string;
  status?: ItemStatus;
  deltaQuantity?: number;
  addToShoppingList?: boolean;
}): Promise<{ item: InventoryItem; shoppingItem?: ShoppingItem | null; autoRestocked?: boolean }> {
  if (!isCloudReady()) {
    return localDb.updateItemStatus(params);
  }
  return callCloud<{ item: InventoryItem; shoppingItem?: ShoppingItem | null; autoRestocked?: boolean }>(
    'itemManager',
    'updateItemStatus',
    params
  );
}

export async function markItemOpened(params: {
  itemId: string;
  isOpened?: boolean;
  openedDate?: string;
  openedShelfLifeDays?: number;
}): Promise<{ item: InventoryItem }> {
  if (!isCloudReady()) {
    return localDb.markOpened(params);
  }
  return callCloud<{ item: InventoryItem }>('itemManager', 'markOpened', params);
}

export async function transferItemToFreezer(params: {
  itemId: string;
  extendDays: number;
}): Promise<{ item: InventoryItem }> {
  if (!isCloudReady()) {
    return localDb.transferToFreezer(params);
  }
  return callCloud<{ item: InventoryItem }>('itemManager', 'transferToFreezer', params);
}

export async function getMonthlyStats(spaceId: string, yearMonth?: string): Promise<MonthlyStats> {
  if (!isCloudReady()) {
    return localDb.getMonthlyStats(spaceId, yearMonth);
  }
  return callCloud<MonthlyStats>('itemManager', 'getMonthlyStats', { spaceId, yearMonth });
}

export async function importLocalBundle(
  bundle: LocalExportPayload
): Promise<{ importedSpaces: number; importedItems: number; importedShopping: number }> {
  if (!isCloudReady()) {
    throw new Error('当前未开通云同步，暂无法迁移');
  }
  return callMutation<{ importedSpaces: number; importedItems: number; importedShopping: number }>(
    'itemManager',
    'importLocalBundle',
    bundle as unknown as Record<string, unknown>
  );
}

/** 批量改状态（用完/丢弃）。逐条调用，单条失败不影响其他条，返回成功数与自动补货数 */
export async function batchUpdateItemStatus(
  itemIds: string[],
  status: ItemStatus
): Promise<{ okCount: number; failCount: number; autoRestockedCount: number }> {
  let okCount = 0;
  let failCount = 0;
  let autoRestockedCount = 0;
  for (const itemId of itemIds) {
    try {
      const res = await updateItemStatus({ itemId, status });
      okCount += 1;
      if (res && res.autoRestocked) autoRestockedCount += 1;
    } catch {
      failCount += 1;
    }
  }
  return { okCount, failCount, autoRestockedCount };
}

/** 批量移动到另一个收纳格 */
export async function batchMoveItems(
  itemIds: string[],
  locationId: string
): Promise<{ okCount: number; failCount: number }> {
  let okCount = 0;
  let failCount = 0;
  for (const itemId of itemIds) {
    try {
      await moveItemLocation(itemId, locationId);
      okCount += 1;
    } catch {
      failCount += 1;
    }
  }
  return { okCount, failCount };
}

/** 批量转冷冻（跳过不能冷冻的） */
export async function batchTransferToFreezer(
  itemIds: string[],
  extendDays: number
): Promise<{ okCount: number; failCount: number }> {
  let okCount = 0;
  let failCount = 0;
  for (const itemId of itemIds) {
    try {
      await transferItemToFreezer({ itemId, extendDays });
      okCount += 1;
    } catch {
      failCount += 1;
    }
  }
  return { okCount, failCount };
}

/** 拍照识别日期：仅云端模式可用。云函数只返回识别出的文字行，日期由 utils/parse.ts 在本地解析 */
export async function recognizeTextFromImage(fileID: string): Promise<{ lines: string[]; text: string }> {
  if (!isCloudReady()) {
    throw new Error('拍照识别需要开启云端同步');
  }
  return callCloud<{ lines: string[]; text: string }>('ocrDate', 'recognize', { fileID });
}
