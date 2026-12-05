import type { Delivery } from '@ipove/shared';
import { normalize } from './matching.js';

const cityAliases: Record<string, string> = { თბილისი: 'tbilisi', ქუთაისი: 'kutaisi', ბათუმი: 'batumi' };
const tbilisiDay = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tbilisi', dateStyle: 'short' });

export const cityKey = (city: string) => cityAliases[normalize(city)] ?? normalize(city);
export const eta = (delivery: Delivery) => delivery.verified ? delivery.etaDays ?? Infinity : Infinity;

export function meetsDeadline(delivery: Delivery, deadline: string, now: Date): boolean {
  const days = eta(delivery);
  if (!Number.isFinite(days)) return false;
  const arrival = new Date(now.getTime() + days * 86_400_000);
  if (/^\d{4}-\d{2}-\d{2}$/.test(deadline)) return tbilisiDay.format(arrival) <= deadline;
  return arrival.getTime() <= Date.parse(deadline);
}
