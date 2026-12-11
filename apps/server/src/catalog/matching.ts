import type { Product } from '@ipove/shared';
import type { CatalogEntry } from './adapters.js';

export const normalize = (value: string) => value.normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ');

const keyAttributes: Record<Product['category'], readonly string[]> = {
  headphones: ['color', 'memory'],
  kitchen: ['color', 'volume'],
  cosmetics: ['color', 'volume'],
  electronics: ['color', 'memory'],
};

function variantKey(product: Product): string | null {
  const attrs = new Map(Object.entries(product.attrs).map(([key, value]) => [normalize(key), normalize(value)]));
  const values = keyAttributes[product.category].map(key => attrs.get(key));
  const brand = normalize(product.brand);
  const model = normalize(product.model);
  if (!brand || !model || values.some(value => !value)) return null;
  return JSON.stringify([product.category, brand, model, ...values]);
}

export function matchProducts(entries: readonly CatalogEntry[]): CatalogEntry[] {
  const byGtin = new Map<string, Product>();
  const knownVariants = new Map<string, Set<Product>>();
  const withoutGtin = new Map<string, Product>();

  // Index barcodes first so a barcode-less listing cannot bridge conflicting GTINs.
  for (const { product } of entries) {
    const gtin = product.gtin?.trim();
    if (!gtin) continue;
    const canonical = byGtin.get(gtin) ?? product;
    byGtin.set(gtin, canonical);
    const key = variantKey(product);
    if (!key) continue;
    const candidates = knownVariants.get(key) ?? new Set<Product>();
    candidates.add(canonical);
    knownVariants.set(key, candidates);
  }

  return entries.map(({ product, offer }) => {
    const gtin = product.gtin?.trim();
    let canonical = gtin ? byGtin.get(gtin) ?? product : product;
    if (!gtin) {
      const key = variantKey(product);
      if (key) {
        const candidates = knownVariants.get(key);
        canonical = candidates?.size === 1
          ? [...candidates][0]
          : withoutGtin.get(key) ?? product;
        withoutGtin.set(key, canonical);
      }
    }
    return { product: canonical, offer: { ...offer, productId: canonical.id } };
  });
}
