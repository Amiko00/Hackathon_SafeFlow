import { deliverySchema, moneySchema, offerSchema, productSchema, quoteSchema, requirementsSchema } from '@ipove/shared';
import { z } from 'zod';

const identifier = z.string().trim().min(1);
const catalogItem = z.object({
  product: productSchema.pick({ id: true, category: true, gtin: true }),
  offer: offerSchema.omit({ title: true, description: true }),
  untrustedText: z.object({
    title: z.string(),
    description: z.string(),
    brand: z.string(),
    model: z.string(),
    attrs: z.record(z.string(), z.string()),
  }),
});
const rankedItem = catalogItem.extend({
  delivery: deliverySchema.nullable(), total: moneySchema.nullable(), preferences: z.array(z.string()),
});

export const searchProducts = {
  name: 'search_products',
  description: 'მოძებნე შეთავაზებები მომხმარებლის მოთხოვნების მიხედვით.',
  input: z.strictObject({ requirements: requirementsSchema.strict() }),
  output: z.object({
    best: rankedItem.nullable(),
    alternative: rankedItem.nullable(),
    rejected: z.array(z.object({ offerId: z.string(), reasons: z.array(z.string()) })),
    bestNonCheckout: rankedItem.nullable(),
  }),
};

export const getOffers = {
  name: 'get_offers',
  description: 'მოიძიე პროდუქტის შეთავაზებები მითითებულ ქალაქში.',
  input: z.strictObject({ productId: identifier, city: identifier }),
  output: z.object({ offers: z.array(catalogItem) }),
};

export const getCheckoutQuote = {
  name: 'get_checkout_quote',
  description: 'შექმენი ფასის შეთავაზება რაოდენობისა და მიწოდების ქალაქის მიხედვით.',
  input: z.strictObject({ offerId: identifier, qty: z.int().positive(), city: identifier }),
  output: quoteSchema,
};
