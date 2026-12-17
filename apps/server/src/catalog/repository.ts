import type { Database } from 'better-sqlite3';
import type { Delivery, Offer, Product } from '@ipove/shared';
import { readSyntheticStores } from './adapters.js';
import type { CatalogEntry } from './adapters.js';
import { matchProducts } from './matching.js';

export function seedCatalog(db: Database, extra: readonly CatalogEntry[] = []): void {
  const entries = matchProducts([...readSyntheticStores(), ...extra]);
  const saveProduct = db.prepare(`
    INSERT INTO products (id, category, brand, model, gtin, attrs)
    VALUES (@id, @category, @brand, @model, @gtin, @attrs)
    ON CONFLICT(id) DO UPDATE SET category=excluded.category, brand=excluded.brand,
      model=excluded.model, gtin=excluded.gtin, attrs=excluded.attrs
  `);
  const saveOffer = db.prepare(`
    INSERT INTO offers (
      id, product_id, store_id, sku, title, description, price, stock, warranty_months,
      url, source, fetched_at, can_checkout
    ) VALUES (
      @id, @productId, @storeId, @sku, @title, @description, @price, @stock,
      @warrantyMonths, @url, @source, @fetchedAt, @canCheckout
    )
    ON CONFLICT(id) DO UPDATE SET product_id=excluded.product_id, title=excluded.title,
      description=excluded.description, price=excluded.price, stock=excluded.stock,
      warranty_months=excluded.warranty_months, url=excluded.url, source=excluded.source,
      fetched_at=excluded.fetched_at, can_checkout=excluded.can_checkout
  `);
  const clearDeliveries = db.prepare('DELETE FROM deliveries WHERE offer_id = ?');
  const saveDelivery = db.prepare(`
    INSERT INTO deliveries (offer_id, city, fee, eta_days, verified)
    VALUES (@offerId, @city, @fee, @etaDays, @verified)
  `);
  db.transaction(() => {
    const products = new Map(entries.map(({ product }) => [product.id, product]));
    for (const product of products.values()) {
      saveProduct.run({ ...product, attrs: JSON.stringify(product.attrs) });
    }
    for (const { offer } of entries) {
      saveOffer.run({ ...offer, canCheckout: Number(offer.canCheckout) });
      clearDeliveries.run(offer.id);
      for (const delivery of offer.deliveries) {
        saveDelivery.run({ ...delivery, offerId: offer.id, verified: Number(delivery.verified) });
      }
    }
  }).immediate();
}

type ProductRow = Omit<Product, 'attrs'> & { attrs: string };
type OfferRow = Omit<Offer, 'deliveries' | 'canCheckout'> & { canCheckout: number };
type DeliveryRow = Omit<Delivery, 'verified'> & { verified: number; offerId: string };

export function readCatalog(db: Database): CatalogEntry[] {
  const products = db.prepare('SELECT * FROM products').all() as ProductRow[];
  const byId = new Map(products.map(row => [row.id, { ...row, attrs: JSON.parse(row.attrs) as Product['attrs'] }]));
  const deliveries = db.prepare(`
    SELECT offer_id AS offerId, city, fee, eta_days AS etaDays, verified
    FROM deliveries ORDER BY city
  `).all() as DeliveryRow[];
  const byOffer = new Map<string, Delivery[]>();
  for (const { offerId, verified, ...delivery } of deliveries) {
    const entries = byOffer.get(offerId) ?? [];
    entries.push({ ...delivery, verified: Boolean(verified) });
    byOffer.set(offerId, entries);
  }
  const offers = db.prepare(`
    SELECT id, product_id AS productId, store_id AS storeId, sku, title, description,
      price, stock, warranty_months AS warrantyMonths, url, source,
      fetched_at AS fetchedAt, can_checkout AS canCheckout
    FROM offers ORDER BY id
  `).all() as OfferRow[];
  return offers.map(row => {
    const product = byId.get(row.productId);
    if (!product) throw new Error(`Missing product for offer ${row.id}`);
    return {
      product,
      offer: { ...row, canCheckout: Boolean(row.canCheckout), deliveries: byOffer.get(row.id) ?? [] },
    };
  });
}
