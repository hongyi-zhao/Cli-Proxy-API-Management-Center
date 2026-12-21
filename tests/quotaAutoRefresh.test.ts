import { afterEach, expect, mock, test } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { useQuotaActions } from '@/features/quota/hooks/useQuotaActions';
import { QUOTA_ADAPTERS, type QuotaCardState } from '@/features/quota/providers';
import { nextCodexCheck, quotaRefreshDelay } from '@/features/quota/refreshPolicy';
import { useNotificationStore, useQuotaStore } from '@/stores';

const initial = useQuotaStore.getState();
const notifications = useNotificationStore.getState();
const file = { name: 'test.json', type: 'codex' };
const cached = () => useQuotaStore.getState().codexQuota[file.name] as QuotaCardState | undefined;

afterEach(() => {
  useQuotaStore.setState(initial);
  useNotificationStore.setState(notifications);
});

function actions(disabled = false) {
  let result!: ReturnType<typeof useQuotaActions>;
  function Harness() {
    result = useQuotaActions(disabled);
    return null;
  }
  renderToStaticMarkup(createElement(Harness));
  return result;
}

test('load immediately on first view, reuse fresh results, catch up once after suspension', () => {
  const result = { status: 'success', checkedAt: 1000 } as const;
  expect(quotaRefreshDelay(undefined, 1000)).toBe(0);
  expect(quotaRefreshDelay(result, 1000)).toBe(60_000);
  expect(quotaRefreshDelay(result, 1500, 1300)).toBe(0);
  expect(quotaRefreshDelay(result, 60_999)).toBe(1);
  expect(quotaRefreshDelay(result, 61_000)).toBe(0);
  expect(quotaRefreshDelay(result, 999_000)).toBe(0);
  expect(quotaRefreshDelay(result, 500)).toBe(60_000);
});

test('Codex uses request starts, skips missed ticks and handles clock corrections', () => {
  const state = {
    status: 'success',
    checkedAt: 3200,
    nextCheckAt: nextCodexCheck(1000, 3200),
  } as const;
  expect(quotaRefreshDelay(state, 3200)).toBe(12800);
  expect(quotaRefreshDelay(state, 15999)).toBe(1);
  expect(quotaRefreshDelay(state, 16000)).toBe(0);
  expect(quotaRefreshDelay(state, 11000, 9000)).toBe(0);
  expect(quotaRefreshDelay(state, 10)).toBe(0);
  expect(nextCodexCheck(1000, 17000)).toBe(32000);
  expect(nextCodexCheck(2000, 1000)).toBe(16000);
});

test.each([401, 403, 429, 503])('limit retries after HTTP %d', (errorStatus) => {
  const result = { status: 'error', errorStatus, checkedAt: 1000 } as const;
  expect(quotaRefreshDelay(result, 1200, 1100)).toBe(errorStatus === 503 ? 0 : 299_800);
  expect(quotaRefreshDelay(result, 1000)).toBe(errorStatus === 503 ? 60_000 : 300_000);
});

test('automatic reads share cache across cards, stay silent and never redeem credits', async () => {
  const fetchQuota = mock(async () => ({ windows: [] }));
  const resetQuota = mock(async () => ({ status: 'success' as const }));
  const adapter = { ...QUOTA_ADAPTERS.codex, fetchQuota, resetQuota };
  const before = useNotificationStore.getState().notifications.length;
  const quotaPage = actions();
  const authFiles = actions();
  await Promise.all([quotaPage.readQuota(file, adapter), authFiles.readQuota(file, adapter)]);
  expect(cached()?.status).toBe('success');
  expect(cached()?.checkedAt).toBeGreaterThan(0);
  expect(cached()?.nextCheckAt).toBeGreaterThan(cached()!.checkedAt!);
  await authFiles.readQuota(file, adapter);
  expect(fetchQuota).toHaveBeenCalledTimes(1);
  expect(useNotificationStore.getState().notifications).toHaveLength(before);
  await authFiles.readQuota(file, adapter, (cached()?.checkedAt ?? 0) + 1);
  expect(fetchQuota).toHaveBeenCalledTimes(2);
  expect(useNotificationStore.getState().notifications).toHaveLength(before);
  expect(resetQuota).not.toHaveBeenCalled();
});

test('no queries for disabled credentials or disconnected panels', async () => {
  const fetchQuota = mock(async () => ({ windows: [] }));
  const adapter = { ...QUOTA_ADAPTERS.codex, fetchQuota };
  await actions(true).readQuota(file, adapter);
  await actions().readQuota({ ...file, disabled: true }, adapter);
  expect(fetchQuota).not.toHaveBeenCalled();
});

test.each(['file', 'session'])('a stale response cannot repopulate a cleared %s', async (scope) => {
  const previous = { status: 'success' as const, windows: [], checkedAt: 1 };
  useQuotaStore.setState({ codexQuota: { [file.name]: previous } });
  const adapter = { ...QUOTA_ADAPTERS.codex, fetchQuota: async () => ({ windows: [] }) };
  const pending = actions().readQuota(file, adapter);
  expect(cached()?.status).toBe('success');
  expect(cached()?.refreshing).toBe(true);
  useQuotaStore.getState().clearQuotaCache(scope === 'file' ? [file.name] : undefined);
  await pending;
  expect(cached()).toBeUndefined();
});

test('failed reads stay visible and do not start an immediate retry loop', async () => {
  const fetchQuota = mock(async () => {
    throw new Error('unavailable');
  });
  const adapter = { ...QUOTA_ADAPTERS.codex, fetchQuota };
  const { readQuota } = actions();
  await readQuota(file, adapter);
  await readQuota(file, adapter);
  expect(fetchQuota).toHaveBeenCalledTimes(1);
  expect(cached()?.status).toBe('error');
  expect(cached()?.error).toBe('unavailable');
});
