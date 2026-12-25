import type { ProviderGroup, ProviderResource, NativeSection } from './types';
import type { ProviderKeyConfig } from '@/types';
import { isRecord } from '@/utils/helpers';

export type LiveModels = Readonly<Record<string, readonly string[]>>;

/** The gateway index of a key that relies on the models its upstream currently serves. */
export function liveModelIndex(resource: ProviderResource): string | null {
  if (resource.models.length > 0 || resource.disabled) return null;
  const source = (resource.raw as ProviderKeyConfig).source;
  const keys = source?.group.keys;
  if (source?.keyIndex === undefined || !Array.isArray(keys)) return null;
  const key: unknown = keys[source.keyIndex];
  return isRecord(key) && typeof key.auth_index === 'string' && key.auth_index
    ? key.auth_index
    : null;
}

export const neededLiveModels = (group: ProviderGroup | null): string[] => [
  ...new Set(
    (group?.nativeSections ?? []).flatMap((section) =>
      section.members.flatMap((member) => liveModelIndex(member) ?? [])
    )
  ),
];

/** Registered ids repeat every model under the connection prefix; show each model once. */
const withoutPrefix = (models: readonly string[], prefix: string | null) => [
  ...new Set(
    models.map((id) => (prefix && id.startsWith(`${prefix}/`) ? id.slice(prefix.length + 1) : id))
  ),
];

/** Show registered models for display and filtering. The stored configuration is untouched. */
export function withLiveModels(
  group: ProviderGroup | null,
  live: LiveModels
): ProviderGroup | null {
  if (!group?.nativeSections) return group;
  const overlay = (member: ProviderResource): ProviderResource => {
    const index = liveModelIndex(member);
    const registered = index ? live[index] : undefined;
    if (!registered?.length) return member;
    const models = withoutPrefix(registered, member.prefix);
    return { ...member, models, modelCount: models.length };
  };
  return {
    ...group,
    resources: group.resources.map(overlay),
    nativeSections: group.nativeSections.map((section): NativeSection => ({
      ...section,
      members: section.members.map(overlay),
    })),
  };
}
