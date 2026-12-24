import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Modal } from '@/components/ui/Modal';
import { Select } from '@/components/ui/Select';
import { routingApi } from '@/services/api/routing';
import {
  PREFERENCE_MODES,
  type PreferenceCandidate,
  type RoutingProfile,
  type RoutingPreference,
} from '@/types/routing';
import { localTime, normalizePreference, validProfile } from '@/utils/routingPreference';
import styles from '../RoutingPage.module.scss';

interface PreferenceProps {
  labels?: Record<string, string>;
  value?: RoutingPreference;
  onChange: (value: RoutingPreference) => void;
  disabled?: boolean;
}

export function PreferenceControl(props: PreferenceProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const mode = props.value?.mode ?? 'off';
  return (
    <section className={styles.policySection}>
      <h3 className={styles.policyLabel}>{t('routing.pref_label')}</h3>
      <Button
        disabled={props.disabled}
        variant="secondary"
        fullWidth
        onClick={() => setOpen(true)}
        aria-label={t('routing.pref_label') + ' · ' + t(`routing.pref_${mode}`)}
      >
        {t(`routing.pref_${mode}`)}
      </Button>
      {open && <PreferenceDialog {...props} onClose={() => setOpen(false)} />}
    </section>
  );
}

function PreferenceDialog({
  value,
  labels,
  onChange,
  disabled,
  onClose,
}: PreferenceProps & { onClose: () => void }) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState<RoutingPreference>(value ?? { mode: 'off' });
  const nameOf = (row: PreferenceCandidate) =>
    [row.email || labels?.[row.index] || row.provider, row.prefix, row.index]
      .filter(Boolean)
      .join(' · ');
  const [rows, setRows] = useState<PreferenceCandidate[]>();
  const [failed, setFailed] = useState(false);
  const [search, setSearch] = useState('');
  useEffect(() => {
    let live = true;
    routingApi.preferenceCandidates().then(
      (items) => {
        if (live) setRows(items);
      },
      () => {
        if (live) setFailed(true);
      }
    );
    return () => {
      live = false;
    };
  }, []);
  const { mode, accounts = {}, preferred } = draft;
  const valid =
    Object.values(accounts).every(validProfile) &&
    (mode !== 'preferred' || rows?.some((row) => row.index === preferred && !row.disabled));
  const save = () => {
    if (!valid || disabled || (mode !== 'off' && !rows)) return;
    onChange(normalizePreference(draft) ?? { mode: 'off' });
    onClose();
  };
  const update = (index: string, profile: RoutingProfile) => {
    setDraft((current) => ({ ...current, accounts: { ...current.accounts, [index]: profile } }));
  };
  const editable = mode !== 'off' && mode !== 'preferred';
  const allRows = [...(rows ?? [])];
  const seen = new Set(allRows.map((row) => row.index));
  for (const index of Object.keys(accounts)) {
    if (!seen.has(index))
      allRows.push({ provider: t('routing.pref_missing'), index, disabled: true });
  }
  return (
    <Modal
      open
      onClose={onClose}
      width={640}
      title={t('routing.pref_label')}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button onClick={save} disabled={disabled || !valid || (mode !== 'off' && !rows)}>
            {t('routing.weight_apply')}
          </Button>
        </>
      }
    >
      <div className={styles.prefBody}>
        <Select
          fullWidth
          ariaLabel={t('routing.pref_label')}
          value={mode}
          options={PREFERENCE_MODES.map((key) => ({ value: key, label: t(`routing.pref_${key}`) }))}
          onChange={(next) => {
            setDraft({ ...draft, mode: next as RoutingPreference['mode'] });
            setSearch('');
          }}
        />
        <p className={styles.dialogHint}>{t('routing.pref_hint')}</p>
        {failed ? (
          <div role="alert" className={styles.dialogNotice}>
            {t('routing.pref_failed')}
          </div>
        ) : !rows ? (
          <span role="status">{t('common.loading')}</span>
        ) : null}
        {mode === 'preferred' && rows && (
          <Select
            fullWidth
            ariaLabel={t('routing.pref_preferred')}
            value={preferred ?? ''}
            placeholder={t('routing.pref_pick')}
            options={rows
              .filter((row) => !row.disabled)
              .map((row) => ({ value: row.index, label: nameOf(row) }))}
            onChange={(index) => setDraft({ ...draft, preferred: index })}
          />
        )}
        {editable && rows && (
          <>
            <p className={styles.dialogNotice}>
              {t(`routing.pref_help_${mode}`)}{' '}
              {mode !== 'ordered' && mode !== 'lowest-cost' && t('routing.pref_source')}
            </p>
            {allRows.length > 6 && (
              <Input
                type="search"
                label={t('routing.pref_search')}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            )}
            {allRows
              .filter((row) => nameOf(row).toLowerCase().includes(search.trim().toLowerCase()))
              .map((row) => {
                const profile = accounts[row.index] ?? {};
                const field = (key: 'cost' | 'order' | 'remaining') => (
                  <Input
                    label={t(`routing.pref_${key}`)}
                    type="number"
                    step={key === 'order' ? 1 : 'any'}
                    min={key === 'order' ? 1 : 0}
                    max={key === 'remaining' ? 100 : key === 'order' ? 1000000 : undefined}
                    value={profile[key] ?? ''}
                    onChange={(e) =>
                      update(row.index, {
                        ...profile,
                        [key]: e.target.value === '' ? undefined : e.target.valueAsNumber,
                      })
                    }
                  />
                );
                const dateField = (key: 'reset-at' | 'expires-at') => (
                  <Input
                    type="datetime-local"
                    step={1}
                    label={t(`routing.pref_${key}`)}
                    value={localTime(profile[key])}
                    onChange={(e) =>
                      update(row.index, {
                        ...profile,
                        [key]: e.target.value ? new Date(e.target.value).toISOString() : undefined,
                      })
                    }
                  />
                );
                const facts = [
                  row.remaining != null && t('routing.pref_remaining') + ' ' + row.remaining + '%',
                  row['reset-at'] &&
                    t('routing.pref_reset-at') + ' ' + new Date(row['reset-at']).toLocaleString(),
                  row['expires-at'] &&
                    t('routing.pref_expires-at') +
                      ' ' +
                      new Date(row['expires-at']).toLocaleString(),
                  row.free != null && t(row.free ? 'routing.pref_free' : 'routing.pref_paid'),
                  row['observed-at'] && new Date(row['observed-at']).toLocaleTimeString(),
                ]
                  .filter(Boolean)
                  .join(' · ');
                return (
                  <fieldset key={row.index} className={styles.prefRow}>
                    <legend>
                      {nameOf(row)} {row.disabled && t('routing.state_disabled')}
                    </legend>
                    {facts && <div className={styles.dialogHint}>{facts}</div>}
                    <div className={styles.prefFields}>
                      {mode === 'ordered' && field('order')}
                      {mode === 'lowest-cost' && field('cost')}
                      {mode === 'balanced' && field('remaining')}
                      {(mode === 'balanced' || mode === 'earliest-reset') && dateField('reset-at')}
                      {mode === 'earliest-expiry' && dateField('expires-at')}
                      {mode === 'free-first' && (
                        <Select
                          fullWidth
                          ariaLabel={t('routing.pref_free-first') + ' · ' + nameOf(row)}
                          value={String(profile.free ?? 'auto')}
                          options={[
                            { value: 'auto', label: t('routing.value_default') },
                            { value: 'true', label: t('routing.pref_free') },
                            { value: 'false', label: t('routing.pref_paid') },
                          ]}
                          onChange={(next) =>
                            update(row.index, {
                              ...profile,
                              free: next === 'auto' ? undefined : next === 'true',
                            })
                          }
                        />
                      )}
                    </div>
                    {Object.values(profile).some((v) => v != null) && (
                      <Button size="sm" variant="ghost" onClick={() => update(row.index, {})}>
                        {t('routing.pref_clear')}
                      </Button>
                    )}
                    {!validProfile(profile) && (
                      <div role="alert" className={styles.dialogNotice}>
                        {t('routing.pref_invalid')}
                      </div>
                    )}
                  </fieldset>
                );
              })}
          </>
        )}
        {mode === 'off' && (draft.preferred || Object.keys(accounts).length > 0) && (
          <Button variant="secondary" onClick={() => setDraft({ mode: 'off' })}>
            {t('routing.pref_clear_all')}
          </Button>
        )}
      </div>
    </Modal>
  );
}
