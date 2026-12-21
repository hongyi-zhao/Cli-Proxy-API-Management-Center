import type { QuotaCardState } from './providers';

/** Retry throttled or unauthorized accounts less often. A new visit always rechecks a previous success. */
export function quotaRefreshDelay(
  state: QuotaCardState | undefined,
  now: number,
  openedAt = 0
): number {
  if (!state?.checkedAt || state.status === 'idle') return 0;
  const slowRetry = state.status === 'error' && [401, 403, 429].includes(state.errorStatus ?? 0);
  if (!slowRetry && state.checkedAt < openedAt) return 0;
  const interval = slowRetry ? 300_000 : 60_000;
  return Math.max(0, interval - Math.max(0, now - state.checkedAt));
}
