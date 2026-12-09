import type { Order } from '@ipove/shared';

export function canPoll(status: Order['status']): boolean {
  return ['created', 'pending', 'needs_action', 'unknown', 'refund_pending'].includes(status);
}

export function pollOrder(
  refresh: (signal: AbortSignal) => Promise<Order>,
  onOrder: (order: Order) => void,
  onStop: () => void,
): () => void {
  const controller = new AbortController();
  const deadline = Date.now() + 60_000;
  let inFlight = false;
  const stop = () => {
    controller.abort();
    clearInterval(interval);
    clearTimeout(timeout);
  };
  const finish = () => {
    stop();
    onStop();
  };
  const interval = setInterval(async () => {
    if (controller.signal.aborted || inFlight || Date.now() >= deadline) return;
    inFlight = true;
    try {
      const order = await refresh(controller.signal);
      if (controller.signal.aborted || Date.now() >= deadline) return;
      onOrder(order);
      if (!canPoll(order.status)) finish();
    } catch {
      // A transient status-read error can be checked again within the same window.
    } finally {
      inFlight = false;
    }
  }, 2_000);
  const timeout = setTimeout(finish, 60_000);
  return stop;
}
