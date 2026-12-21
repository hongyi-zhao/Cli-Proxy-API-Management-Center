import { useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { createSharedClock } from '@/utils/time/sharedClock';
import type { QuotaCardState } from '../providers';
import styles from './QuotaUpdatedAt.module.scss';

// One local clock updates the labels only. A tick is never a network request.
const clock = createSharedClock({ intervalMs: 1000 });

function NextCheck({ at }: { at: number }) {
  const { t } = useTranslation();
  const now = useSyncExternalStore(clock.subscribe, clock.getSnapshot, clock.getSnapshot);
  const count = Math.ceil((at - now) / 1000);
  if (count <= 0 || (typeof navigator !== 'undefined' && navigator.onLine === false)) return null;
  return (
    <>
      {' '}
      ·{' '}
      {t('quota_management.next_check', { duration: t('auth_files.cooldown_seconds', { count }) })}
    </>
  );
}

export function QuotaUpdatedAt({ quota, polling }: { quota?: QuotaCardState; polling: boolean }) {
  const { t, i18n } = useTranslation();
  if (quota?.status !== 'success' || !quota.checkedAt) return null;
  const checked = new Date(quota.checkedAt);
  const time = checked.toLocaleTimeString(i18n.language, { hour12: false });
  const label = t('logs.last_updated', { time: checked.toLocaleString(i18n.language) });
  return (
    <span className={styles.time}>
      <time dateTime={checked.toISOString()} title={label} aria-label={label}>
        {time}
      </time>
      {polling &&
        quota.nextCheckAt !== undefined &&
        (quota.refreshing ? (
          <> · {t('quota_management.checking')}</>
        ) : (
          <NextCheck at={quota.nextCheckAt} />
        ))}
    </span>
  );
}
