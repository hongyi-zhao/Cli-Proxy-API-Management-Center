import { expect, test } from 'bun:test';
import { claudeToResource } from '@/features/providers/adapters';
import { connectionCardSummary } from '@/features/providers/connectionCardSummary';
import { neededLiveModels, withLiveModels } from '@/features/providers/liveModels';
import { collectGroupModels } from '@/features/providers/resourceView';
import { memberModels, memberServesModel, neededKeyModels } from '@/features/routing/logic';
import { buildRoutingBoard } from '@/services/api/routing';
import type { NativeSection, ProviderGroup } from '@/features/providers/types';

const authIndex = '0123456789abcdef';
const setup = (models?: { name: string }[]) => {
  const source = {
    group: { name: 'relay', prefix: 'relay', models, keys: [{ auth_index: authIndex }] },
    groupIndex: 0,
    keyIndex: 0,
  };
  const member = claudeToResource({ apiKey: 'fixture', prefix: 'relay', models, source }, 0);
  const section: NativeSection = {
    source: { ...source, groups: [source.group] },
    name: 'relay',
    prefix: 'relay',
    keyCount: 1,
    members: [member],
  };
  return {
    id: 'claude',
    resources: [member],
    nativeSections: [section],
  } as unknown as ProviderGroup;
};
const registered = ['claude-a', 'relay/claude-a', 'claude-b', 'relay/claude-b'];

test('a key without a model list shows what the gateway registered', () => {
  const group = setup();
  expect(collectGroupModels(group)).toEqual([]);
  expect(neededLiveModels(group)).toEqual([authIndex]);
  const live = withLiveModels(group, { [authIndex]: registered })!;
  expect(collectGroupModels(live)).toEqual(['claude-a', 'claude-b']);
  expect(connectionCardSummary(live.nativeSections![0], new Map()).modelCount).toBe(2);
  // Editing still starts from the stored configuration, so nothing is written back.
  expect(live.resources[0].raw).toBe(group.resources[0].raw);
  expect(group.resources[0].models).toEqual([]);
});

test('an explicit model list is left alone', () => {
  const group = setup([{ name: 'claude-chosen' }]);
  expect(neededLiveModels(group)).toEqual([]);
  expect(collectGroupModels(withLiveModels(group, { [authIndex]: registered }))).toEqual([
    'claude-chosen',
  ]);
});

test('the routing board uses the same registered list instead of the built-in channel', () => {
  const board = buildRoutingBoard(
    {
      'api-keys': {
        claude: [{ prefix: 'relay', keys: [{ 'api-key': 'k', auth_index: authIndex }] }],
      },
    },
    []
  );
  const member = board.members[0];
  expect(neededKeyModels(board)).toEqual([authIndex]);
  expect(memberModels(member, { channels: {}, credentials: {} })).toBeNull();
  const models = memberModels(member, {
    channels: {},
    credentials: {},
    keys: { [authIndex]: registered },
  })!;
  expect(memberServesModel(member, models, 'relay/claude-a', false)).toBe(true);
  expect(memberServesModel(member, models, 'claude-old', false)).toBe(false);
});
