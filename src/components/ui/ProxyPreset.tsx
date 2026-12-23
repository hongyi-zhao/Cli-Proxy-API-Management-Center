import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Select } from './Select';

export function proxyPresets(page?: Pick<Document, 'querySelector'>) {
  const presets: Record<string, string> = { inherit: '', direct: 'direct' };
  for (const id of ['auto', 'http', 'socks5']) {
    const raw = page
      ?.querySelector('meta[name="upstream-proxy-' + id + '"]')
      ?.getAttribute('content');
    // Deployment-provided shortcuts are public, so they cannot hold credentials.
    if (!raw || !/^(?:https?|socks5h?):\/\/[\w.-]+:\d+$/.test(raw)) continue;
    try {
      if (new URL(raw).port !== '0') presets[id] = raw;
    } catch {
      continue;
    }
  }
  return presets;
}

export function ProxyPreset({
  value,
  onChange,
  disabled,
  overrideOnly,
}: {
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  overrideOnly?: boolean;
}) {
  const { t } = useTranslation();
  const presets = proxyPresets(typeof document === 'undefined' ? undefined : document);
  const [custom, setCustom] = useState<string | null>(null);
  const active = Object.keys(presets).find((key) => presets[key] === value.trim());
  const options = ['inherit', 'auto', 'direct', 'http', 'socks5', 'custom']
    .filter((id) => id === 'custom' || (id in presets && !(overrideOnly && id === 'inherit')))
    .map((id) => ({ value: id, label: t('proxyRoute.' + id) }));
  return (
    <Select
      ariaLabel={t('proxyRoute.label')}
      size="sm"
      disabled={disabled}
      value={
        custom === value || !active || (overrideOnly && active === 'inherit') ? 'custom' : active
      }
      options={options}
      onChange={(id) => {
        setCustom(id === 'custom' ? value : null);
        if (id in presets) onChange(presets[id]);
      }}
    />
  );
}
