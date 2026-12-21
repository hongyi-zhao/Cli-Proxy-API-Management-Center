import { useTranslation } from 'react-i18next';
import type { QuotaCardState } from '../providers';
import styles from './QuotaUpdatedAt.module.scss';

export function QuotaUpdatedAt({ quota }: { quota?: QuotaCardState }) {
  const { t, i18n } = useTranslation();
  if (quota?.status !== 'success' || !quota.checkedAt) return null;
  const checked = new Date(quota.checkedAt);
  const time = checked.toLocaleTimeString(i18n.language, { hour12: false });
  const label = t('logs.last_updated', { time: checked.toLocaleString(i18n.language) });
  return (
    <time className={styles.time} dateTime={checked.toISOString()} title={label} aria-label={label}>
      {time}
    </time>
  );
}
