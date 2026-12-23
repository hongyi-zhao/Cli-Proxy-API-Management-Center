/** Scheduled and on-demand quota reads, separate from confirmed credit resets. */

import { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  captureQuotaCacheGeneration,
  commitIfQuotaCacheCurrent,
  useNotificationStore,
} from '@/stores';
import { confirmResetCredit } from '../providers/codex/confirmResetCredit';
import type { AuthFileItem } from '@/types';
import { getStatusFromError } from '@/utils/quota';
import { getQuotaCacheKey } from '@/utils/quota/identity';
import { enrichQuotaInBackground } from '../quotaEnrichment';
import { isQuotaBackoffState, nextCodexCheck, quotaRefreshDelay } from '../refreshPolicy';
import { getQuotaMap, getQuotaSetter, type QuotaAdapter, type QuotaCardState } from '../providers';

const getQuotaState = (adapter: QuotaAdapter, file: AuthFileItem): QuotaCardState | undefined =>
  getQuotaMap(adapter)[getQuotaCacheKey(file)];

export function useQuotaActions(disableControls: boolean) {
  const { t } = useTranslation();
  const showNotification = useNotificationStore((state) => state.showNotification);
  const [resettingQuotaName, setResettingQuotaName] = useState<string | null>(null);

  const readQuota = useCallback(
    async (
      file: AuthFileItem,
      adapter: QuotaAdapter,
      { openedAt = 0, immediate = false }: { openedAt?: number; immediate?: boolean } = {}
    ) => {
      if (disableControls || file.disabled) return;
      const cacheKey = getQuotaCacheKey(file);
      if (resettingQuotaName === cacheKey) return;
      const current = getQuotaState(adapter, file);
      if (current?.status === 'loading' || current?.refreshing) return;
      const startedAt = Date.now();
      // Only bypass the polling interval. The same per-credential lock and
      // session/file invalidation rules apply to both paths.
      if (
        (!immediate || isQuotaBackoffState(current)) &&
        quotaRefreshDelay(current, startedAt, openedAt) > 0
      )
        return;
      const cacheGeneration = captureQuotaCacheGeneration(file.name);
      const setQuota = getQuotaSetter(adapter);

      const previous =
        current?.status === 'success' && (current.checkedAt ?? 0) >= openedAt ? current : undefined;
      setQuota((prev) => ({
        ...prev,
        [cacheKey]: previous ? { ...previous, refreshing: true } : adapter.buildLoadingState(),
      }));

      try {
        const data = await adapter.fetchQuota(file, t, previous);
        commitIfQuotaCacheCurrent(cacheGeneration, () => {
          const checkedAt = Date.now();
          const result = adapter.buildSuccessState(data);
          const successState = {
            ...result,
            checkedAt,
            ...(adapter.type === 'codex' && {
              nextCheckAt: nextCodexCheck(startedAt, checkedAt, result.recoveryResetAt),
            }),
          };
          setQuota((prev) => ({
            ...prev,
            [cacheKey]: successState,
          }));
          void enrichQuotaInBackground(adapter, file, data, successState, t);
        });
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : t('common.unknown_error');
        const status = getStatusFromError(err);
        commitIfQuotaCacheCurrent(cacheGeneration, () => {
          setQuota((prev) => ({
            ...prev,
            [cacheKey]: { ...adapter.buildErrorState(message, status, err), checkedAt: Date.now() },
          }));
        });
      }
    },
    [disableControls, resettingQuotaName, t]
  );

  const resetQuota = useCallback(
    (file: AuthFileItem, adapter: QuotaAdapter) => {
      const resetQuotaFn = adapter.resetQuota;
      if (!resetQuotaFn) return;
      if (disableControls || file.disabled) return;
      const cacheKey = getQuotaCacheKey(file);
      const quota = getQuotaState(adapter, file);
      if (quota?.status === 'loading' || quota?.refreshing || resettingQuotaName === cacheKey)
        return;

      confirmResetCredit(file, quota, t, async (creditId) => {
        // A refresh or credential invalidation can replace the list while the picker is open.
        if (getQuotaState(adapter, file) !== quota) {
          showNotification(t('codex_quota.reset_credit_unavailable'), 'warning');
          return;
        }
        const cacheGeneration = captureQuotaCacheGeneration(file.name);
        const setQuota = getQuotaSetter(adapter);
        setResettingQuotaName(cacheKey);
        try {
          const state = await resetQuotaFn(file, t, creditId);
          commitIfQuotaCacheCurrent(cacheGeneration, () => {
            const checkedAt = Date.now();
            setQuota((prev) => ({
              ...prev,
              [cacheKey]: {
                ...state,
                checkedAt,
                ...(state.status === 'success' &&
                  adapter.type === 'codex' && {
                    nextCheckAt: nextCodexCheck(checkedAt, checkedAt, state.recoveryResetAt),
                  }),
              },
            }));
            if (state.status === 'error') {
              showNotification(state.error ?? t('common.unknown_error'), 'warning');
            } else {
              showNotification(t('codex_quota.reset_success', { name: file.name }), 'success');
            }
          });
        } catch (err: unknown) {
          const message = err instanceof Error ? err.message : t('common.unknown_error');
          commitIfQuotaCacheCurrent(cacheGeneration, () => {
            showNotification(t('codex_quota.reset_failed', { name: file.name, message }), 'error');
          });
        } finally {
          setResettingQuotaName((current) => (current === cacheKey ? null : current));
        }
      });
    },
    [disableControls, resettingQuotaName, showNotification, t]
  );

  return { resettingQuotaName, readQuota, resetQuota };
}
