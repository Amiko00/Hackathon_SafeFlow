import type { OrderStatus, Product } from '@ipove/shared';

const gel = new Intl.NumberFormat('ka-GE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const date = new Intl.DateTimeFormat('ka-GE', {
  dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Tbilisi',
});

export const money = (tetri: number) => `${gel.format(tetri / 100)} ₾`;
export const timestamp = (value: string) => date.format(new Date(value));
const stores: Record<string, string> = { 'store-demo': 'დემო მაღაზია', 'store-b': 'მაღაზია B', 'store-c': 'მაღაზია C',
  zoommer: 'Zoommer', alta: 'Alta' };
export const storeName = (storeId: string) => Object.hasOwn(stores, storeId) ? stores[storeId] : storeId;
export const categoryNames: Record<Product['category'], string> = {
  headphones: 'ყურსასმენები', kitchen: 'სამზარეულო', cosmetics: 'კოსმეტიკა', electronics: 'ელექტრონიკა',
};
export const statusNames: Record<OrderStatus, string> = {
  created: 'შეკვეთა შექმნილია', pending: 'გადახდა მუშავდება', needs_action: 'საჭიროა დამატებითი მოქმედება',
  paid: 'გადახდილია', failed: 'გადახდა ვერ შესრულდა', unknown: 'გადახდის შედეგი უცნობია',
  refund_pending: 'დაბრუნება მუშავდება', partially_refunded: 'თანხა ნაწილობრივ დაბრუნდა', refunded: 'თანხა დაბრუნდა',
};
export const attributeNames: Record<string, string> = { color: 'ფერი', volume: 'მოცულობა', memory: 'მეხსიერება' };
