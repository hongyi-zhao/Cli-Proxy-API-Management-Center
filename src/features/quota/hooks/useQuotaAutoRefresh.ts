import { useEffect, useRef, useState } from 'react';
import { usePageTransitionLayer } from '@/components/common/PageTransitionLayer';
import { isRuntimeOnlyAuthFile } from '@/features/authFiles/constants';
import { fileNeedsRecoverySignIn } from '@/features/authFiles/recoveryValue';
import { authFilesApi } from '@/services/api';
import { normalizeAuthIndex } from '@/utils/authIndex';
import { useNotificationStore } from '@/stores';
import type { AuthFileItem } from '@/types';
import type { QuotaAdapter, QuotaCardState } from '../providers';
import { useQuotaActions } from './useQuotaActions';
import { quotaRefreshDelay } from '../refreshPolicy';

/** Read on entry and share in-flight reads. Background ticks never consume reset credits. */
export function useQuotaAutoRefresh(
  file: AuthFileItem,
  adapter: QuotaAdapter,
  quota: QuotaCardState | undefined,
  disabled: boolean
) {
  const layer = usePageTransitionLayer();
  const confirming = useNotificationStore((state) => state.confirmation.isOpen);
  const { readQuota } = useQuotaActions(disabled);
  const opened = useRef<number | null>(null);
  // A local poll is not a quota observation. Keep its upstream timestamp separate
  // from the full read, so it cannot postpone the next full check.
  const [observation, setObservation] = useState<{
    index: string;
    quota: QuotaCardState;
    at: number;
  }>();
  const active = layer?.isCurrentLayer !== false;
  const recoveryIndex =
    adapter.type === 'codex' &&
    file.codexRecoveryCheck &&
    quota?.status === 'success' &&
    quota.recoveryResetAt !== undefined
      ? normalizeAuthIndex(file.authIndex ?? file['auth_index'])
      : null;
  const eligible =
    !file.disabled &&
    !fileNeedsRecoverySignIn(file) &&
    !isRuntimeOnlyAuthFile(file) &&
    adapter.filterFn(file);

  useEffect(() => {
    if (!active || !eligible) {
      opened.current = null;
      return;
    }
    if (disabled || confirming) return;
    const now = Date.now();
    if (opened.current === null || opened.current > now) opened.current = now;
    const openedAt = opened.current;
    if (quota?.status === 'loading' || quota?.refreshing) return;
    let timer: number | undefined;
    let hintTimer: number | undefined;
    let hintRequest: AbortController | undefined;
    let disposed = false;
    // Ask only the local gateway for recovery. It coalesces usage checks with
    // real requests. Keep the reset/deadline timer independent of this hint.
    const watch = async () => {
      if (
        !quota ||
        !recoveryIndex ||
        disposed ||
        document.hidden ||
        !navigator.onLine ||
        hintRequest
      )
        return;
      hintRequest = new AbortController();
      const hint = await authFilesApi
        .checkCodexRecovery(recoveryIndex, hintRequest.signal)
        .catch(() => undefined);
      hintRequest = undefined;
      if (disposed || document.hidden || !navigator.onLine) return;
      if (hint?.refresh) {
        void readQuota(file, adapter, { immediate: true });
      } else {
        const at = hint?.usageCheckedAt;
        if (at !== undefined) {
          setObservation((old) =>
            old?.index === recoveryIndex && old.quota === quota && old.at >= at
              ? old
              : { index: recoveryIndex, quota, at }
          );
        }
        hintTimer = window.setTimeout(watch, 5000);
      }
    };
    const schedule = () => {
      window.clearTimeout(timer);
      window.clearTimeout(hintTimer);
      if (document.hidden || !navigator.onLine) return;
      const delay = quotaRefreshDelay(quota, Date.now(), openedAt);
      if (recoveryIndex && !hintRequest && delay > 5000) {
        hintTimer = window.setTimeout(watch, 5000);
      }
      timer = window.setTimeout(() => {
        if (document.hidden || !navigator.onLine) return;
        // The browser may round a timer down or the wall clock can move backwards.
        if (quotaRefreshDelay(quota, Date.now(), openedAt) > 0) return schedule();
        void readQuota(file, adapter, { openedAt });
      }, delay);
    };
    schedule();
    document.addEventListener('visibilitychange', schedule);
    window.addEventListener('online', schedule);
    window.addEventListener('offline', schedule);
    window.addEventListener('pageshow', schedule);
    window.addEventListener('focus', schedule);
    return () => {
      disposed = true;
      hintRequest?.abort();
      window.clearTimeout(hintTimer);
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', schedule);
      window.removeEventListener('online', schedule);
      window.removeEventListener('offline', schedule);
      window.removeEventListener('pageshow', schedule);
      window.removeEventListener('focus', schedule);
    };
  }, [active, adapter, confirming, disabled, eligible, file, quota, readQuota, recoveryIndex]);
  const polling = active && eligible && !disabled && !confirming;
  const checkNow = () => {
    if (!polling || document.hidden || !navigator.onLine) return;
    void readQuota(file, adapter, { immediate: true });
  };
  const recoveryWatch = recoveryIndex
    ? {
        checkedAt:
          observation?.index === recoveryIndex && observation.quota === quota
            ? observation.at
            : undefined,
      }
    : undefined;
  return { eligible, polling, checkNow, recoveryWatch };
}
