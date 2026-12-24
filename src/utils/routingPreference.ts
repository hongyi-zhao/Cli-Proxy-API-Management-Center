import { PREFERENCE_MODES, type RoutingPreference, type RoutingProfile } from '@/types/routing';
import { isRecord } from './helpers';

const fields = ['order', 'cost', 'remaining', 'free', 'reset-at', 'expires-at'] as const;
const isIndex = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-f0-9]{16}$/i.test(value);

// The v8 merge API preserves null. Omit cleared values, keep explicit false and zero,
// and canonicalize account order so a document reorder does not create a draft.
export function normalizePreference(value: unknown): RoutingPreference | undefined {
  if (!isRecord(value)) return undefined;
  const mode = PREFERENCE_MODES.find((item) => item === value.mode) ?? 'off';
  const preference: RoutingPreference = { mode };
  if (isIndex(value.preferred)) preference.preferred = value.preferred;
  if (isRecord(value.accounts)) {
    for (const key of Object.keys(value.accounts).sort()) {
      const raw = value.accounts[key];
      if (!isIndex(key) || !isRecord(raw)) continue;
      const profile: RoutingProfile = {};
      for (const field of fields) {
        const entry = raw[field];
        if (field === 'free') {
          if (typeof entry === 'boolean') profile.free = entry;
        } else if (field === 'reset-at' || field === 'expires-at') {
          if (typeof entry === 'string' && Number.isFinite(Date.parse(entry)))
            profile[field] = entry;
        } else if (typeof entry === 'number' && Number.isFinite(entry)) profile[field] = entry;
      }
      if (Object.keys(profile).length) (preference.accounts ??= {})[key] = profile;
    }
  }
  return preference;
}

export function samePreference(a?: RoutingPreference, b?: RoutingPreference) {
  return (
    JSON.stringify(normalizePreference(a) ?? { mode: 'off' }) ===
    JSON.stringify(normalizePreference(b) ?? { mode: 'off' })
  );
}

export function preferencePatch(previous: RoutingPreference | undefined, next: RoutingPreference) {
  const accounts: Record<string, Record<string, unknown> | null> = {};
  for (const key of new Set([
    ...Object.keys(previous?.accounts ?? {}),
    ...Object.keys(next.accounts ?? {}),
  ])) {
    const before = previous?.accounts?.[key];
    const after = next.accounts?.[key];
    if (!after) {
      accounts[key] = null;
      continue;
    }
    const patch: Record<string, unknown> = {};
    for (const field of fields) {
      if (before?.[field] !== after[field]) patch[field] = after[field] ?? null;
    }
    if (Object.keys(patch).length) accounts[key] = patch;
  }
  return {
    mode: next.mode,
    ...(previous?.preferred !== next.preferred ? { preferred: next.preferred ?? null } : {}),
    ...(Object.keys(accounts).length ? { accounts } : {}),
  };
}

export function validProfile(profile: RoutingProfile) {
  const { order, cost, remaining } = profile;
  return (
    (order == null || (Number.isInteger(order) && order >= 1 && order <= 1_000_000)) &&
    (cost == null || (Number.isFinite(cost) && cost >= 0)) &&
    (remaining == null ||
      (Number.isFinite(remaining) &&
        remaining >= 0 &&
        remaining <= 100 &&
        Boolean(profile['reset-at']))) &&
    (['reset-at', 'expires-at'] as const).every(
      (field) => !profile[field] || Number.isFinite(Date.parse(profile[field]))
    )
  );
}

export function localTime(value?: string) {
  if (!value) return '';
  const stamp = new Date(value);
  if (!Number.isFinite(stamp.getTime())) return '';
  return new Date(stamp.getTime() - stamp.getTimezoneOffset() * 60000).toISOString().slice(0, 19);
}
