import { useEffect } from 'react';
import { usePageTransitionLayer } from '@/components/common/PageTransitionLayer';
import { isRuntimeOnlyAuthFile } from '@/features/authFiles/constants';
import { fileNeedsRecoverySignIn } from '@/features/authFiles/recoveryValue';
import { useNotificationStore } from '@/stores';
import type { AuthFileItem } from '@/types';
import type { QuotaAdapter, QuotaCardState } from '../providers';
import { useQuotaActions } from './useQuotaActions';
import { quotaRefreshDelay } from '../refreshPolicy';

/** One timer per mounted card. The shared quota state owns freshness across routes. */
export function useQuotaAutoRefresh(
  file: AuthFileItem,
  adapter: QuotaAdapter,
  quota: QuotaCardState | undefined,
  disabled: boolean
) {
  const layer = usePageTransitionLayer();
  const confirming = useNotificationStore((state) => state.confirmation.isOpen);
  const { refreshQuota } = useQuotaActions(disabled);
  const paused = disabled || confirming || layer?.isCurrentLayer === false;

  useEffect(() => {
    if (
      paused ||
      file.disabled ||
      fileNeedsRecoverySignIn(file) ||
      isRuntimeOnlyAuthFile(file) ||
      !adapter.filterFn(file)
    )
      return;
    if (quota?.status === 'loading' || quota?.refreshing) return;
    let timer: number | undefined;
    const schedule = () => {
      window.clearTimeout(timer);
      if (document.hidden || !navigator.onLine) return;
      timer = window.setTimeout(
        () => {
          if (document.hidden || !navigator.onLine) return;
          // The browser may round a timer down or the wall clock can move backwards.
          if (quotaRefreshDelay(quota, Date.now()) > 0) return schedule();
          void refreshQuota(file, adapter, 'auto');
        },
        quotaRefreshDelay(quota, Date.now())
      );
    };
    schedule();
    document.addEventListener('visibilitychange', schedule);
    window.addEventListener('online', schedule);
    window.addEventListener('offline', schedule);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', schedule);
      window.removeEventListener('online', schedule);
      window.removeEventListener('offline', schedule);
    };
  }, [adapter, file, paused, quota, refreshQuota]);
}
