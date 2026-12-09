import { InventoryItem, ShoppingItem } from '../models/types';
import { callCloud, isCloudReady } from './cloud';
import { localDb } from './local-db';

export async function listShoppingItems(spaceId: string): Promise<{ items: ShoppingItem[] }> {
  if (!isCloudReady()) {
    return localDb.listShoppingItems(spaceId);
  }
  return callCloud<{ items: ShoppingItem[] }>('itemManager', 'listShoppingItems', { spaceId });
}

export async function addShoppingItem(params: {
  spaceId: string;
  name: string;
  categoryId: string;
  defaultLocationId: string;
  quantity: number;
  unit: string;
  shelfLifeDays?: number | null;
  sourceItemId?: string | null;
}): Promise<{ item: ShoppingItem; merged?: boolean }> {
  if (!isCloudReady()) {
    return localDb.addShoppingItem({
      spaceId: params.spaceId,
      name: params.name,
      categoryId: params.categoryId,
      defaultLocationId: params.defaultLocationId,
      quantity: params.quantity,
      unit: params.unit,
      shelfLifeDays: params.shelfLifeDays ?? 7,
      sourceItemId: params.sourceItemId ?? null,
    });
  }
  return callCloud<{ item: ShoppingItem; merged?: boolean }>('itemManager', 'addShoppingItem', params);
}

export async function updateShoppingItem(params: {
  shoppingId: string;
  checked?: boolean;
  quantity?: number;
  name?: string;
  categoryId?: string;
  defaultLocationId?: string;
  unit?: string;
  shelfLifeDays?: number;
}): Promise<{ item: ShoppingItem }> {
  if (!isCloudReady()) {
    const patch: {
      checked?: boolean;
      quantity?: number;
      name?: string;
      categoryId?: string;
      defaultLocationId?: string;
      unit?: string;
      shelfLifeDays?: number;
    } = {};
    if (typeof params.checked === 'boolean') patch.checked = params.checked;
    if (typeof params.quantity === 'number') patch.quantity = params.quantity;
    if (typeof params.name === 'string') patch.name = params.name;
    if (typeof params.categoryId === 'string') patch.categoryId = params.categoryId;
    if (typeof params.defaultLocationId === 'string') patch.defaultLocationId = params.defaultLocationId;
    if (typeof params.unit === 'string') patch.unit = params.unit;
    if (typeof params.shelfLifeDays === 'number') patch.shelfLifeDays = params.shelfLifeDays;
    return localDb.updateShoppingItem(params.shoppingId, patch);
  }
  return callCloud<{ item: ShoppingItem }>('itemManager', 'updateShoppingItem', params);
}

export async function deleteShoppingItem(shoppingId: string): Promise<{ deleted: boolean }> {
  if (!isCloudReady()) {
    return localDb.deleteShoppingItem(shoppingId);
  }
  return callCloud<{ deleted: boolean }>('itemManager', 'deleteShoppingItem', { shoppingId });
}

export async function clearCheckedShoppingItems(
  spaceId: string
): Promise<{ removedCount: number }> {
  if (!isCloudReady()) {
    return localDb.clearCheckedShoppingItems(spaceId);
  }
  return callCloud<{ removedCount: number }>('itemManager', 'clearCheckedShoppingItems', {
    spaceId,
  });
}

export async function restockShoppingItems(
  spaceId: string,
  shoppingIds: string[]
): Promise<{ items: InventoryItem[] }> {
  if (!isCloudReady()) {
    return localDb.restockShoppingItems(shoppingIds);
  }
  return callCloud<{ items: InventoryItem[] }>('itemManager', 'restockShoppingItems', {
    spaceId,
    shoppingIds,
  });
}
