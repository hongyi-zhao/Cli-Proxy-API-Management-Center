import { QuotaErrorMessage } from '@/features/quota/components/QuotaErrorMessage';
import { QuotaUpdatedAt } from '@/features/quota/components/QuotaUpdatedAt';
import { useQuotaAutoRefresh } from '@/features/quota/hooks/useQuotaAutoRefresh';
import { useQuotaActions } from '@/features/quota/hooks/useQuotaActions';
import { useTranslation } from 'react-i18next';
import { useQuotaStore } from '@/stores';
import type { AuthFileItem, ClaudeQuotaState } from '@/types';
import { getQuotaCacheKey } from '@/utils/quota/identity';
import { isRuntimeOnlyAuthFile, type QuotaProviderType } from '@/features/authFiles/constants';
import { Button } from '@/components/ui/Button';
import { IconRefreshCw } from '@/components/ui/icons';
import { bindQuotaClasses } from '@/features/quota/types';
import { QUOTA_ADAPTERS } from '@/features/quota/providers';
import { hasClaudeUsageData } from '@/features/quota/providers/claude/data';
import styles from './AuthFileQuota.module.scss';

/** Bind the auth-file host's compact styles to the quota rendering contract. */
const compactQuotaClasses = bindQuotaClasses(styles, 'AuthFileQuota.module.scss');

export type AuthFileQuotaSectionProps = {
  file: AuthFileItem;
  quotaType: QuotaProviderType;
  disableControls: boolean;
};

export function AuthFileQuotaSection(props: AuthFileQuotaSectionProps) {
  const { file, quotaType, disableControls } = props;
  const { t } = useTranslation();
  const { resetQuota, resettingQuotaName } = useQuotaActions(disableControls);
  const adapter = QUOTA_ADAPTERS[quotaType];
  const cacheKey = getQuotaCacheKey(file);
  const resettingQuota = resettingQuotaName === cacheKey;

  const quota = useQuotaStore((state) => adapter.storeSelector(state)[cacheKey]);
  const retainedClaudeUsage =
    quotaType === 'claude' && hasClaudeUsageData(quota as ClaudeQuotaState | undefined);

  const { eligible, polling, checkNow, watchingRecovery } = useQuotaAutoRefresh(
    file,
    adapter,
    quota,
    disableControls || resettingQuota
  );
  if (!eligible) return null;

  const quotaStatus = quota?.status ?? 'idle';
  const canUseResetQuota =
    !disableControls && !resettingQuota && !quota?.refreshing && quotaStatus === 'success';
  const showResetQuotaAction = quota !== undefined && Boolean(adapter.canResetQuota?.(quota));
  const resetQuotaAction =
    adapter.resetQuota && showResetQuotaAction ? (
      <Button
        type="button"
        variant="secondary"
        size="sm"
        className={styles.quotaResetCreditButton}
        onClick={() => {
          if (!isRuntimeOnlyAuthFile(file)) resetQuota(file, adapter);
        }}
        disabled={!canUseResetQuota}
        loading={resettingQuota}
        title={t('codex_quota.reset_button')}
        aria-label={t('codex_quota.reset_button')}
      >
        {!resettingQuota && <IconRefreshCw size={14} />}
        {t('codex_quota.reset_button')}
      </Button>
    ) : undefined;

  return (
    <div className={styles.quotaSection}>
      {quotaStatus === 'idle' || quotaStatus === 'loading' ? (
        <div className={styles.quotaMessage} role="status">
          {t(`${adapter.i18nPrefix}.loading`)}
        </div>
      ) : quotaStatus === 'error' && quota ? (
        <div className={styles.quotaError}>
          <QuotaErrorMessage quota={quota} i18nPrefix={adapter.i18nPrefix} />
        </div>
      ) : quota && !retainedClaudeUsage ? (
        <adapter.Body quota={quota} classes={compactQuotaClasses} />
      ) : null}
      {retainedClaudeUsage && quota && <adapter.Body quota={quota} classes={compactQuotaClasses} />}
      {((quotaStatus === 'success' && quota?.checkedAt) ||
        quotaStatus === 'error' ||
        resetQuotaAction) && (
        <div className={styles.quotaCardActions}>
          <QuotaUpdatedAt
            quota={quota}
            polling={polling}
            watchingRecovery={watchingRecovery}
            onCheck={checkNow}
          />
          {resetQuotaAction}
        </div>
      )}
    </div>
  );
}
