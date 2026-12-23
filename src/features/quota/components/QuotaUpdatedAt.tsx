import { useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/Button';
import { IconRefreshCw } from '@/components/ui/icons';
import { createSharedClock } from '@/utils/time/sharedClock';
import type { QuotaCardState } from '../providers';
import { isQuotaBackoffState } from '../refreshPolicy';
import styles from './QuotaUpdatedAt.module.scss';

// One local clock updates the labels only. A tick is never a network request.
const clock = createSharedClock({ intervalMs: 1000 });

function NextCheck({ at }: { at: number }) {
  const { t } = useTranslation();
  const now = useSyncExternalStore(clock.subscribe, clock.getSnapshot, clock.getSnapshot);
  const count = Math.ceil((at - now) / 1000);
  if (count <= 0) return null;
  return (
    <>
      {' '}
      ·{' '}
      {t('quota_management.next_check', { duration: t('auth_files.cooldown_seconds', { count }) })}
    </>
  );
}

function listenForNetworkChange(update: () => void) {
  window.addEventListener('online', update);
  window.addEventListener('offline', update);
  return () => {
    window.removeEventListener('online', update);
    window.removeEventListener('offline', update);
  };
}

const isOnline = () => typeof navigator === 'undefined' || navigator.onLine !== false;

export function QuotaUpdatedAt({
  quota,
  polling,
  recoveryWatch,
  onCheck,
}: {
  quota?: QuotaCardState;
  polling: boolean;
  recoveryWatch?: { checkedAt?: number };
  onCheck: () => void;
}) {
  const { t, i18n } = useTranslation();
  const online = useSyncExternalStore(listenForNetworkChange, isOnline, isOnline);
  if (quota?.status !== 'success' && quota?.status !== 'error') return null;
  const checked = quota.status === 'success' && quota.checkedAt ? new Date(quota.checkedAt) : null;
  const label = checked
    ? t('logs.last_updated', { time: checked.toLocaleString(i18n.language) })
    : '';
  const busy = Boolean(quota.refreshing);
  const recovery =
    checked && quota.recoveryResetAt !== undefined && quota.recoveryResetAt > checked.getTime();
  const scheduled = polling && online && !busy && quota.nextCheckAt !== undefined;
  const observation = recoveryWatch?.checkedAt;
  const time = (at: Date) => (
    <time dateTime={at.toISOString()} title={at.toLocaleString(i18n.language)}>
      {at.toLocaleTimeString(i18n.language, { hour12: false })}
    </time>
  );
  const action = recovery ? 'quota_management.check_recovery' : 'quota_management.check_now';
  return (
    <span className={styles.row}>
      {recovery && checked ? (
        <span className={styles.recovery}>
          <span className={styles.status}>
            {t(
              scheduled && recoveryWatch
                ? 'quota_management.recovery_watch'
                : 'quota_management.recovery_exhausted'
            )}
          </span>
          <span className={styles.schedule}>
            <span>
              {t(
                observation ? 'quota_management.last_detection' : 'quota_management.last_full_check'
              )}
            </span>
            {time(observation ? new Date(observation) : checked)}
            {scheduled && quota.nextCheckAt !== undefined && (
              <>
                <span title={t('quota_management.full_check_hint')}>
                  {t('quota_management.next_full_check')}
                </span>
                {time(new Date(quota.nextCheckAt))}
              </>
            )}
          </span>
        </span>
      ) : (
        checked && (
          <span className={styles.time}>
            <time dateTime={checked.toISOString()} title={label} aria-label={label}>
              {checked.toLocaleTimeString(i18n.language, { hour12: false })}
            </time>
            {scheduled && quota.nextCheckAt !== undefined && <NextCheck at={quota.nextCheckAt} />}
          </span>
        )
      )}
      <Button
        type="button"
        size="sm"
        variant="secondary"
        className={styles.check}
        disabled={!polling || !online || busy || isQuotaBackoffState(quota)}
        aria-busy={busy}
        title={recovery ? t('quota_management.recovery_hint') : undefined}
        onClick={onCheck}
      >
        <IconRefreshCw size={13} aria-hidden="true" />
        {t(busy ? 'quota_management.checking' : action)}
      </Button>
    </span>
  );
}
