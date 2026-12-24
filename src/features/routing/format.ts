import type { TFunction } from 'i18next';
import type { RoutingSettings } from '@/types/routing';

export function formatRoutingDuration(t: TFunction, seconds: number): string {
  if (seconds < 60) return t('routing.duration_seconds', { count: Math.max(1, seconds) });
  if (seconds < 3600) return t('routing.duration_minutes', { count: Math.ceil(seconds / 60) });
  return t('routing.duration_hours', { count: Math.ceil(seconds / 3600) });
}

export const SETTING_LABEL_KEYS: Record<keyof RoutingSettings, string> = {
  preference: 'routing.pref_label',
  strategy: 'routing.strategy_label',
  sessionAffinity: 'routing.affinity_label',
  requestRetry: 'routing.request_retry',
  maxRetryCredentials: 'routing.max_retry_credentials',
};

export function formatSettingValue(
  t: TFunction,
  field: keyof RoutingSettings,
  value: RoutingSettings[keyof RoutingSettings]
): string {
  if (field === 'preference') {
    const preference = typeof value === 'object' ? value : undefined;
    const mode = preference?.mode ?? 'off';
    const label = t(`routing.pref_${mode}`);
    if (mode === 'preferred' && preference?.preferred) return `${label} · ${preference.preferred}`;
    return label;
  }
  if (field === 'strategy') return t(`routing.strategy_${String(value).replace(/-/g, '_')}`);
  if (typeof value === 'boolean') return t(value ? 'routing.value_on' : 'routing.value_off');
  if (field === 'maxRetryCredentials' && value === 0) return t('routing.unlimited');
  return String(value);
}

export function preferenceChanges(
  t: TFunction,
  from: RoutingSettings[keyof RoutingSettings],
  to: RoutingSettings[keyof RoutingSettings],
  labels: Record<string, string> = {}
): string {
  const before = typeof from === 'object' ? from : undefined;
  const after = typeof to === 'object' ? to : undefined;
  const changes: string[] = [];
  const describe = (name: string, oldValue: string, newValue: string) => {
    if (oldValue !== newValue)
      changes.push(t('routing.change_setting', { name, from: oldValue, to: newValue }));
  };
  const title = (preference: RoutingSettings['preference']) => {
    const mode = preference?.mode ?? 'off';
    const key = preference?.preferred;
    return mode === 'preferred' && key
      ? t('routing.pref_preferred') + ' · ' + (labels[key] || key)
      : t(`routing.pref_${mode}`);
  };
  describe(t('routing.pref_label'), title(before), title(after));
  const value = (entry: string | number | boolean | undefined) => {
    if (entry === undefined) return t('routing.value_default');
    if (typeof entry === 'boolean') return t(entry ? 'routing.pref_free' : 'routing.pref_paid');
    if (typeof entry === 'string') return new Date(entry).toLocaleString();
    return String(entry);
  };
  const indexes = new Set([
    ...Object.keys(before?.accounts ?? {}),
    ...Object.keys(after?.accounts ?? {}),
  ]);
  for (const index of indexes) {
    for (const key of ['free', 'order', 'cost', 'remaining', 'reset-at', 'expires-at'] as const) {
      const name = t(`routing.pref_${key === 'free' ? 'free-first' : key}`);
      describe(
        (labels[index] || index) + ' · ' + name,
        value(before?.accounts?.[index]?.[key]),
        value(after?.accounts?.[index]?.[key])
      );
    }
  }
  return changes.join(' / ') || t('routing.pref_clear_all');
}

export function formatWeightValue(t: TFunction, value: number | null): string {
  return value === null ? t('routing.value_default') : String(value);
}
