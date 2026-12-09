import { BarcodeProduct } from '../models/types';
import { callCloud, isCloudReady } from './cloud';
import { localDb } from './local-db';

export async function lookupBarcode(
  barcode: string
): Promise<{ hit: boolean; product: BarcodeProduct | null }> {
  if (!isCloudReady()) {
    return localDb.lookupBarcode(barcode);
  }
  return callCloud<{ hit: boolean; product: BarcodeProduct | null }>(
    'barcodeLookup',
    'lookupBarcode',
    { barcode }
  );
}

export async function saveBarcodeCache(product: BarcodeProduct): Promise<{ cached: boolean }> {
  if (!isCloudReady()) {
    return localDb.saveBarcodeCache(product);
  }
  return callCloud<{ cached: boolean }>(
    'barcodeLookup',
    'saveBarcodeCache',
    product as unknown as Record<string, unknown>
  );
}
