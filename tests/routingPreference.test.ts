import { expect, test } from 'bun:test';
import { buildRoutingPlan, draftFromBoard, resolveRoute } from '../src/features/routing/logic';
import {
  buildRoutingBoard,
  buildRoutingConfigPatch,
  RoutingConflictError,
  readRoutingSettings,
} from '../src/services/api/routing';
import { PREFERENCE_MODES, type RoutingPreference } from '../src/types/routing';
import {
  normalizePreference,
  samePreference,
  validProfile,
  localTime,
} from '../src/utils/routingPreference';

const a = '1111111111111111',
  b = '2222222222222222';
const raw = { routing: { strategy: 'round-robin', 'session-affinity': true } };
const files = [
  { name: 'one.json', type: 'codex' },
  { name: 'two.json', type: 'codex' },
];
const base: RoutingPreference = {
  mode: 'preferred',
  preferred: a,
  accounts: { [a]: { cost: 0, free: false }, [b]: { order: 2 } },
};

test('all seven upstream preferences use the original config transaction and suppress fixed percentage predictions', () => {
  const board = buildRoutingBoard(raw, files);
  for (const mode of PREFERENCE_MODES) {
    const draft = draftFromBoard(board);
    const preference: RoutingPreference = mode === 'off' ? { mode } : { ...base, mode };
    draft.settings.preference = preference;
    const plan = buildRoutingPlan(board, draft);
    const preview = resolveRoute(board, draft, { channels: {}, credentials: {} }, null, 0);
    const shares = preview.tiers.flatMap((tier) => tier.members.map((member) => member.share));
    if (mode === 'off') {
      expect(shares).toEqual([50, 50]);
      expect(plan.changes.length).toBe(0);
      continue;
    }
    expect(shares).toEqual([null, null]);
    expect(plan.changes.length).toBe(1);
    const patch = buildRoutingConfigPatch(raw, board, plan);
    expect(patch).toEqual({ routing: { preference } });
    expect(readRoutingSettings(patch).preference).toEqual(preference);
  }
});

test('merge patch clears saved values without reverting unrelated settings or concurrent account edits', () => {
  const current = { routing: { preference: base } };
  const board = buildRoutingBoard(current, files);
  const draft = draftFromBoard(board);
  draft.settings.preference = { mode: 'lowest-cost', accounts: { [a]: { cost: 0 } } };
  const plan = buildRoutingPlan(board, draft);
  expect(
    buildRoutingConfigPatch(
      { ...current, routing: { ...current.routing, strategy: 'fill-first' } },
      board,
      plan
    )
  ).toEqual({
    routing: {
      preference: {
        mode: 'lowest-cost',
        preferred: null,
        accounts: { [a]: { free: null }, [b]: null },
      },
    },
  });
  expect(() =>
    buildRoutingConfigPatch({ routing: { preference: { ...base, preferred: b } } }, board, plan)
  ).toThrow(RoutingConflictError);
  expect(
    normalizePreference({
      mode: 'off',
      accounts: { [a]: null, [b]: { free: null } },
      preferred: null,
    })
  ).toEqual({ mode: 'off' });
  expect(
    samePreference(base, {
      ...base,
      accounts: { [b]: { order: 2 }, [a]: { free: false, cost: 0 } },
    })
  ).toBe(true);
});

test('the chooser shows account names and distinct masked key positions without exposing secrets', () => {
  const board = buildRoutingBoard(
    {
      'api-keys': {
        codex: [{ name: 'demo', keys: [{ auth_index: a, 'api-key': 'fixture-secret-material' }] }],
      },
    },
    [{ name: 'account.json', authIndex: b, email: 'account@example.org' }]
  );
  expect(board.credentialLabels?.[a]).toContain('demo · #1');
  expect(board.credentialLabels?.[b]).toBe('account@example.org');
  expect(JSON.stringify(board.credentialLabels)).not.toContain('secret');
});

test('manual values distinguish zero and unknown and require bounded windows', () => {
  const stamp = '2030-08-10T03:04:05Z';
  expect(validProfile({ cost: 0, remaining: 0, 'reset-at': stamp })).toBe(true);
  expect(validProfile({ remaining: 0 })).toBe(false);
  expect(validProfile({ remaining: 101, 'reset-at': stamp })).toBe(false);
  for (const profile of [
    { cost: -1 },
    { cost: NaN },
    { order: 1.5 },
    { order: 1000001 },
    { 'reset-at': '?' },
  ])
    expect(validProfile(profile)).toBe(false);
  expect(Date.parse(localTime(stamp))).toBe(Date.parse(stamp));
});
