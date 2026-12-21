import { useEffect, useRef } from 'react';
import { usePageTransitionLayer } from '@/components/common/PageTransitionLayer';
import { isRuntimeOnlyAuthFile } from '@/features/authFiles/constants';
import { fileNeedsRecoverySignIn } from '@/features/authFiles/recoveryValue';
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
  const active = layer?.isCurrentLayer !== false;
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
    const schedule = () => {
      window.clearTimeout(timer);
      if (document.hidden || !navigator.onLine) return;
      timer = window.setTimeout(
        () => {
          if (document.hidden || !navigator.onLine) return;
          // The browser may round a timer down or the wall clock can move backwards.
          if (quotaRefreshDelay(quota, Date.now(), openedAt) > 0) return schedule();
          void readQuota(file, adapter, { openedAt });
        },
        quotaRefreshDelay(quota, Date.now(), openedAt)
      );
    };
    schedule();
    document.addEventListener('visibilitychange', schedule);
    window.addEventListener('online', schedule);
    window.addEventListener('offline', schedule);
    window.addEventListener('pageshow', schedule);
    window.addEventListener('focus', schedule);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', schedule);
      window.removeEventListener('online', schedule);
      window.removeEventListener('offline', schedule);
      window.removeEventListener('pageshow', schedule);
      window.removeEventListener('focus', schedule);
    };
  }, [active, adapter, confirming, disabled, eligible, file, quota, readQuota]);
  const polling = active && eligible && !disabled && !confirming;
  const checkNow = () => {
    if (!polling || document.hidden || !navigator.onLine) return;
    void readQuota(file, adapter, { immediate: true });
  };
  return { eligible, polling, checkNow };
}
