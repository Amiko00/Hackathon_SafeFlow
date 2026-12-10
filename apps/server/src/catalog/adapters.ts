import { readFileSync } from 'node:fs';
import { parse } from 'csv-parse/sync';
import { offerSchema, productSchema } from '@ipove/shared';
import type { Offer, Product } from '@ipove/shared';

export type CatalogEntry = { product: Product; offer: Offer };

type Listing = Omit<Offer, 'id' | 'productId' | 'storeId' | 'canCheckout' | 'source' | 'url'> & {
  product: Omit<Product, 'id'>;
};

function listing(storeId: string, { product, ...fields }: Listing): CatalogEntry {
  const id = `${storeId}:${fields.sku}`;
  return {
    product: productSchema.parse({ ...product, id: `product:${id}` }),
    offer: offerSchema.parse({
      ...fields,
      id,
      productId: `product:${id}`,
      storeId,
      source: 'test data',
      url: `https://${storeId}.example/${encodeURIComponent(fields.sku)}`,
      canCheckout: storeId === 'store-demo',
    }),
  };
}

export function readDemoJson(input: string): CatalogEntry[] {
  return (JSON.parse(input) as Listing[]).map(row => listing('store-demo', row));
}

type NestedItem = {
  code: string;
  text: { title: string; description: string };
  inventory: { tetri: number; units: number | null; warranty: number | null };
  shipping: Record<string, { tetri: number; days: number | null; verified: boolean }>;
  identity: Listing['product'];
};

export function readNestedJson(input: string): CatalogEntry[] {
  const feed = JSON.parse(input) as { feed: { updated: string; items: NestedItem[] } };
  return feed.feed.items.map(item => listing('store-c', {
    sku: item.code,
    ...item.text,
    price: item.inventory.tetri,
    stock: item.inventory.units,
    warrantyMonths: item.inventory.warranty,
    deliveries: Object.entries(item.shipping).map(([city, shipping]) => ({
      city, fee: shipping.tetri, etaDays: shipping.days, verified: shipping.verified,
    })),
    product: item.identity,
    fetchedAt: feed.feed.updated,
  }));
}

export function readStoreCsv(input: string): CatalogEntry[] {
  const rows = parse(input, { bom: true, columns: true, skip_empty_lines: true }) as Record<string, string>[];
  const nullableInteger = (value: string) => value === '' ? null : Number(value);
  return rows.filter(row => {
    const price = nullableInteger(row.cost_tetri.trim());
    if (price !== null && Number.isSafeInteger(price)) return true;
    console.warn(row.item_code);
    return false;
  }).map(row => listing('store-b', {
    sku: row.item_code,
    title: row.label,
    description: row.details,
    price: Number(row.cost_tetri),
    stock: nullableInteger(row.units_left),
    warrantyMonths: nullableInteger(row.cover_months),
    fetchedAt: row.updated,
    product: {
      category: row.family as Product['category'],
      brand: row.maker,
      model: row.series,
      gtin: row.barcode || null,
      attrs: Object.fromEntries(['color', 'memory', 'volume']
        .filter(key => row[key]).map(key => [key, row[key]])),
    },
    deliveries: ['Tbilisi', 'Kutaisi', 'Batumi'].flatMap(city => {
      const fee = nullableInteger(row[city.toLowerCase() + '_fee']);
      if (fee === null) return [];
      return [{ city, fee, etaDays: nullableInteger(row[city.toLowerCase() + '_days']), verified: true }];
    }),
  }));
}

export function readSyntheticStores(): CatalogEntry[] {
  return [
    ...readDemoJson(readFileSync(new URL('../../data/store-demo.json', import.meta.url), 'utf8')),
    ...readStoreCsv(readFileSync(new URL('../../data/store-b.csv', import.meta.url), 'utf8')),
    ...readNestedJson(readFileSync(new URL('../../data/store-c.json', import.meta.url), 'utf8')),
  ];
}
