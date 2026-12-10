import type { Order } from '@ipove/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { canPoll, pollOrder } from './order-polling';

const pending: Order = {
  id: 'order', mandateId: 'mandate', quoteId: 'quote', status: 'pending', payId: null,
  amount: 10, refunded: 0, simulated: true, createdAt: '2026-12-08T20:00:00Z',
};

describe('order polling', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('polls an unknown order only when it has a payment ID', () => {
    expect(canPoll({ ...pending, status: 'unknown', payId: null })).toBe(false);
    expect(canPoll({ ...pending, status: 'unknown', payId: 'payment' })).toBe(true);
  });

  it('reads every two seconds and stops at sixty seconds', async () => {
    const refresh = vi.fn(async () => pending);
    const onStop = vi.fn();
    pollOrder(refresh, vi.fn(), onStop);
    await vi.advanceTimersByTimeAsync(1_999);
    expect(refresh).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(refresh).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(56_000);
    expect(refresh).toHaveBeenCalledTimes(29);
    expect(onStop).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(onStop).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(refresh).toHaveBeenCalledTimes(29);
  });

  it('does not overlap slow requests and stops on a terminal result', async () => {
    const paid = { ...pending, status: 'paid' as const };
    const refresh = vi.fn(() => new Promise<Order>(resolve => setTimeout(() => resolve(paid), 5_000)));
    const onStop = vi.fn();
    const onOrder = vi.fn();
    pollOrder(refresh, onOrder, onStop);
    await vi.advanceTimersByTimeAsync(7_000);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(onOrder).toHaveBeenCalledWith(paid);
    expect(onStop).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('aborts an in-flight request when the window expires', async () => {
    let activeSignal: AbortSignal | undefined;
    const refresh = vi.fn((signal: AbortSignal) => {
      activeSignal = signal;
      return new Promise<Order>(() => {});
    });
    const onStop = vi.fn();
    pollOrder(refresh, vi.fn(), onStop);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(activeSignal?.aborted).toBe(true);
    expect(onStop).toHaveBeenCalledOnce();
    expect(refresh).toHaveBeenCalledTimes(1);
  });
});
