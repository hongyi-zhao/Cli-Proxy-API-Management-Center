import type { QuotaCardState } from './providers';

const CODEX_POLL_MS = 15_000;
const CODEX_RECOVERY_MS = 5 * 60_000;

/** Anchor to actual request starts. Skip missed polls instead of catching up in a burst. */
export function nextCodexCheck(startedAt: number, completedAt: number, recoveryResetAt?: number) {
  if (recoveryResetAt !== undefined && recoveryResetAt > completedAt) {
    return Math.min(recoveryResetAt, completedAt + CODEX_RECOVERY_MS);
  }
  const elapsed = completedAt - startedAt;
  return (elapsed >= 0 && elapsed < CODEX_POLL_MS ? startedAt : completedAt) + CODEX_POLL_MS;
}

export const isQuotaBackoffState = (state?: QuotaCardState) =>
  state?.status === 'error' && [401, 403, 429].includes(state.errorStatus ?? 0);

/** Retry throttled or unauthorized accounts less often. A new visit always rechecks a previous success. */
export function quotaRefreshDelay(
  state: QuotaCardState | undefined,
  now: number,
  openedAt = 0
): number {
  if (!state?.checkedAt || state.status === 'idle') return 0;
  const slowRetry = isQuotaBackoffState(state);
  if (!slowRetry && state.checkedAt < openedAt) return 0;
  if (state.status === 'success' && state.nextCheckAt !== undefined) {
    // A system clock correction must not leave a future timestamp blocking all reads.
    return now < state.checkedAt ? 0 : Math.max(0, state.nextCheckAt - now);
  }
  const interval = slowRetry ? 300_000 : 60_000;
  return Math.max(0, interval - Math.max(0, now - state.checkedAt));
}
